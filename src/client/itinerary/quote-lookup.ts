import {useEffect,useRef,useState} from 'react';
import type {TripPlan} from '../../shared/trip-plan';
import {needsConnection} from './connection-recovery';
import type {Itinerary} from '../../shared/itinerary';
import {airportMatch} from '../../shared/trip-airports';
import {travelToday} from '../../shared/trip-dates';
import type {HotelQuery,HotelResult} from '../../shared/trip-hotels';
import {isUpcoming,searchKey,serviceExpired,type TravelQuery,type TravelResponse,type TravelResult} from '../../shared/trip-services';
import {apiPost,captureAccessCheck,errorText,getAccessSignal} from '../api';
import {marketSearch} from './market-search';

type Results={tickets?:TravelResult;connections?:TravelResult;stay?:HotelResult};
const priced=(r?:TravelResult)=>!!r?.splitTickets?.length||r?.offers.some(o=>o.price!==null);
const usable=(r?:TravelResult|HotelResult)=>!!r&&!serviceExpired(r)&&(r.offers.length>0||'splitTickets' in r&&!!r.splitTickets?.length);
type State=Results&{running:boolean;via:boolean;warning?:string;previous?:boolean};
type Search={plan:TripPlan;index:number;q?:TravelQuery;hotel?:HotelQuery;direct:boolean};

export function useQuoteLookup(data:Itinerary,input:Search,active:boolean){
  const [round,setRound]=useState(0);
  const [state,setState]=useState<State>({running:true,via:false});
  const pending=useRef<AbortController|null>(null);
  const [clock,tick]=useState(0);
  const {tickets,connections,stay}=state;
  useEffect(()=>{
    const now=Date.now();
    const next=Math.min(...[tickets,connections,stay].map(v=>v?Date.parse(v.checkedAt)+900000:0).filter(ms=>ms>now));
    if(!Number.isFinite(next))return;
    const id=setTimeout(()=>tick(n=>n+1),Math.min(900010,next-now+20));
    return ()=>clearTimeout(id);
  },[tickets,connections,stay,clock]);
  // A focus refresh, a manual quote or a renamed website must not issue a new search.
  // The parent keys this component by archive, leg and the exact query criteria.
  useEffect(()=>{
    if(!active||!data.archive||data.access==='shared')return;
    const {q,hotel}=input;
    if(!q&&!hotel||q&&!isUpcoming(q,travelToday()))return;
    const controller=new AbortController();
    pending.current=controller;
    const signal=AbortSignal.any([controller.signal,getAccessSignal()]);
    const check=captureAccessCheck(signal);
    const refresh=round>0;
    const search=marketSearch(data,signal,refresh,check);
    const canConnect=!!(q?.mode==='飞机'&&data.connectionSearch&&!input.direct&&airportMatch(q.from)&&airportMatch(q.to));
    let mainDone=false,viaDone=false,started=false;
    const latest:Results={};
    let warning='';
    let timer:ReturnType<typeof setTimeout>|undefined;
    const publish=()=>{
      if(signal.aborted)return;
      try{check();}catch{controller.abort();return;}
      const via=started&&!viaDone,running=!mainDone||via;
      const snapshot={...latest};
      setState(old=>{
        const got=priced(snapshot.tickets)||priced(snapshot.connections)||usable(snapshot.stay);
        const keep=!got&&(priced(old.tickets)&&usable(old.tickets)||priced(old.connections)&&usable(old.connections)||usable(old.stay));
        return {...(keep?{tickets:old.tickets,connections:old.connections,stay:old.stay}:snapshot),running,via,
          previous:!!keep,warning:warning||(keep&&!running?'新查询暂未取得价格，保留上次仍有效的报价。':'')};
      });
    };
    const transfer=async()=>{
      if(!q||!canConnect||started||signal.aborted||latest.tickets&&!needsConnection(input.plan,input.index,latest.tickets))return;
      started=true;
      publish();
      try{
        const response=await apiPost<TravelResponse>('/api/itinerary/services',{
          archive:data.archive,queries:[q],transfers:[],connectionsOnly:true,...(refresh&&data.serviceRefresh&&{refresh:true}),
        },20000,signal);
        check();
        const r=response.results.find(v=>searchKey(v.query)===searchKey(q));
        if(r&&!serviceExpired(r))latest.connections=r;
      }catch{
        if(!signal.aborted)warning='中转报价暂时无法核实。';
      }finally{
        viaDone=true;
        publish();
      }
    };
    const read=(value:TravelResponse)=>{
      const r=value.results[0],h=value.hotels?.[0];
      if(r&&(!priced(latest.tickets)||priced(r)))latest.tickets=r;
      if(h&&(!usable(latest.stay)||usable(h)))latest.stay=h;
      publish();
    };
    async function run(){
      // Allow a slower source to finish while looking for actual one-stop
      // combinations. Never synthesize a through fare by adding two tickets.
      if(canConnect)timer=setTimeout(()=>void transfer(),3900);
      try{
        const reply=await search({queries:q?[q]:[],hotels:hotel?[hotel]:[]},read);
        check();
        read(reply);
        void transfer();
      }catch(err){
        if(!signal.aborted)warning=errorText(err);
      }finally{
        clearTimeout(timer);
        mainDone=true;
        publish();
      }
    }
    // Avoid duplicate work in StrictMode and on rapid leg switches.
    const start=setTimeout(()=>{if(!signal.aborted)void run();},0);
    setState(old=>({...old,running:true,via:false,previous:!!(old.tickets||old.stay||old.connections),warning:''}));
    return ()=>{clearTimeout(start);clearTimeout(timer);controller.abort();if(pending.current===controller)pending.current=null;};
  },[active,round,input.direct,data.archive,data.access,data.marketPreview,data.connectionSearch,data.serviceRefresh]);
  function stop(){
    pending.current?.abort();
    setState(old=>({...old,running:false,via:false,warning:'已停止查价。'}));
  }
  return {...state,stop,refresh:()=>setRound(n=>n+1)};
}
