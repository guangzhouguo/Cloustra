import {interfaceLanguage, uiText} from '../language';
import {useEffect,useMemo,useRef,useState} from 'react';
import {airportMatch,localStamp} from '../../shared/trip-airports';
import {hotelLocation,providerIds} from '../../shared/trip-hotel-cities';
import {hotelTotal,lodgingKey,withinCap,type HotelChoice,type HotelQuery} from '../../shared/trip-hotels';
import {schedulePlan,validTicket,validHotel,type TripPlan} from '../../shared/trip-plan';
import {searchKey,serviceExpired,serviceKey,type TicketChoice,type TravelQuery,type TravelResponse} from '../../shared/trip-services';
import type {TripWatchStatus} from '../../shared/trip-background';
import {apiPost,captureAccessCheck,getAccessSignal,isLocalContentAccess} from '../api';
import {documentSurfaceVisible,watchDocumentSurface} from '../app-surface-visibility';
import {computerStorageKey} from '../computer-scope';
import atlas from './route-atlas.json';
import './trip-alerts.css';

const interval=15*60000;
const money=(value:number)=>'¥'+value.toLocaleString(interfaceLanguage(),{maximumFractionDigits:2});
type Target={i:number;ticket:TicketChoice}|{i:number;hotel:HotelChoice};
type Schedule=ReturnType<typeof schedulePlan>;

// The watch must never forward free-form endpoints, street addresses, hotel
// names or saved order data. Require a locally recognised station or city.
function stop(input:string,flight:boolean){
  const name=input.trim();
  if(flight)return airportMatch(name)?name:undefined;
  const short=name.replace(/(?:高铁|火车)?站$/u,'');
  const city=short.replace(/[东西南北]$/u,'');
  if(Object.hasOwn(atlas.rail,short+'站')||short==='香港西九龙'||
    [city,short].some(s=>providerIds(s)||Object.hasOwn(atlas.cities,s)))return name;
}

export function watchTargets(plan:TripPlan,schedule:Schedule,rooms:boolean,now:number){
  const targets:Target[]=[];
  for(const [i,l] of plan.legs.entries()){
    if(l.entry)continue;
    const at=schedule.rows[i].departAt;
    if(l.ticket&&at!==null&&at*60000>now&&validTicket(plan,i)){
      const q=l.ticket.query;
      if(stop(q.from,q.mode==='飞机')&&stop(q.to,q.mode==='飞机'))targets.push({i,ticket:l.ticket});
    }else if(rooms&&l.hotel&&validHotel(l,plan.people)){
      const city=hotelLocation(l.hotel.query.city)?.city;
      const today=localStamp(Math.floor(now/60000),city&&providerIds(city)?.zone||'Asia/Shanghai').slice(0,10);
      if(city&&l.hotel.query.checkIn>=today)targets.push({i,hotel:{...l.hotel,query:{...l.hotel.query,city}}});
    }
  }
  return targets;
}

export function watchBatches(targets:Target[]){
  const routes=new Map<string,TravelQuery>(),stays=new Map<string,HotelQuery>();
  for(const t of targets){
    if('ticket' in t)routes.set(searchKey(t.ticket.query),t.ticket.query);
    else{
      // A price increase above the original cap is still worth reporting.
      const q={...t.hotel.query,maxNight:null};
      stays.set(lodgingKey(q),q);
    }
  }
  const queries=[...routes.values()],hotels=[...stays.values()];
  const batches=[];
  while(queries.length||hotels.length)batches.push({queries:queries.splice(0,6),hotels:hotels.splice(0,6)});
  return batches;
}

function compare(old:number|null,current:number){
  if(old===null)return '新查到 '+money(current);
  const cents=Math.round(current*100)-Math.round(old*100);
  return money(current)+(cents===0?'，与保存时相同':(cents>0?'，比保存时涨 ':'，比保存时降 ')+money(Math.abs(cents)/100));
}
function hotelId(url:string){return new URL(url).searchParams.get('hotelId');}
export function watchMessage(target:Target,replies:TravelResponse[],now:number){
  const number='第 '+(target.i+1)+' 段 · ';
  if('ticket' in target){
    const {query,offer:s}=target.ticket;
    const label=number+s.number+' · '+s.source+'　';
    const row=replies.flatMap(r=>r.results).find(r=>searchKey(r.query)===searchKey(query));
    if(!row)return label+'复查未完成';
    if(serviceExpired(row,now))return label+'查询结果已过期';
    const same=row.offers.filter(o=>o.number===s.number&&o.date===s.date&&o.source===s.source&&o.from===s.from&&o.to===s.to);
    const current=same.find(o=>serviceKey(o)===serviceKey(s)&&o.seat===s.seat&&o.taxIncluded===s.taxIncluded&&
      o.bag===s.bag&&o.via===s.via&&o.policy===s.policy&&o.operator===s.operator&&o.fromZone===s.fromZone&&o.toZone===s.toZone);
    if(!current&&same.length&&same.every(o=>serviceKey(o)!==serviceKey(s)))return label+'时刻与保存时不同，请到原站核实';
    if(current?.price==null)return label+'暂无同班次、同席别报价';
    return label+'每人 '+compare(s.price,current.price);
  }
  const {query,offer:s}=target.hotel;
  const label=number+s.name+' · '+s.source+'　';
  const row=replies.flatMap(r=>r.hotels??[]).find(r=>lodgingKey(r.query)===lodgingKey({...query,maxNight:null}));
  if(!row)return label+'复查未完成';
  if(serviceExpired(row,now))return label+'查询结果已过期';
  const current=row.offers.find(o=>o.name===s.name&&o.source===s.source&&o.kind===s.kind&&o.detail===s.detail&&hotelId(o.url)===hotelId(s.url));
  if(!current)return label+'暂无相同条件房价';
  return label+(s.kind==='exact'?'全程 ':'每间每晚参考 ')+
    (s.kind==='exact'?compare(hotelTotal(query,s),hotelTotal(query,current)):compare(s.nightly,current.nightly))+
    (withinCap(query,current)?'':'，超过原房价上限');
}

type Props={plan:TripPlan;schedule:Schedule;archive:string;rooms:boolean;active:boolean;search:()=>void;edit:()=>void};
type Status={at:number;replies:TravelResponse[];failed:boolean};
function readWatch(key:string,version:number){
  try{
    const value=JSON.parse(localStorage.getItem(key)??'null');
    if(value?.version===version&&Number.isFinite(value.at)&&value.at>=0&&value.at<=Date.now())return value.at as number;
  }catch{/* Browser storage unavailable. No automatic opt-in. */}
}
function writeWatch(key:string,version:number,at?:number){
  try{
    if(at===undefined)localStorage.removeItem(key);
    else localStorage.setItem(key,JSON.stringify({version,at}));
    return true;
  }catch{return false;}
}

function BackgroundWatch({plan,archive,active,foreground,change}:{plan:TripPlan;archive:string;active:boolean;foreground:boolean;change:(on:boolean)=>void}){
  const [state,setState]=useState<TripWatchStatus>();
  const [busy,setBusy]=useState(false),[failed,setFailed]=useState(false);
  const current=useRef<AbortController|null>(null);
  const {id,version}=plan;
  async function request(action:'status'|'start'|'stop'){
    current.current?.abort();
    const controller=new AbortController();
    current.current=controller;
    const signal=AbortSignal.any([controller.signal,getAccessSignal()]);
    const check=captureAccessCheck(signal);
    if(action!=='status')setBusy(true);
    try{
      const result=await apiPost<TripWatchStatus>('/api/itinerary/background',{archive,id,version,action},8000,signal);
      check();
      setState(result);change(!!result.until);setFailed(false);
    }catch{
      if(!signal.aborted)setFailed(true);
    }finally{if(current.current===controller){current.current=null;setBusy(false);}}
  }
  useEffect(()=>{
    if(!active)return;
    void request('status');
    const timer=setInterval(()=>{if(!current.current)void request('status');},state?.checking?4000:60000);
    return ()=>{clearInterval(timer);current.current?.abort();current.current=null;};
  },[active,archive,id,version,state?.checking]);
  if(!state?.count&&!state?.until)return null;
  const time=(at:number)=>new Date(at).toLocaleString(interfaceLanguage(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  return <div className="ta-background">
    <label><input type="checkbox" checked={!!state.until} disabled={!active||busy||foreground&&!state.until}
      onChange={e=>void request(e.currentTarget.checked?'start':'stop')}/>{uiText('本机后台追价 · ')}{state.count}{uiText(' 段')}</label>
    <small>{foreground&&!state.until?uiText('请先关闭上面的前台关注。'):''}{uiText('关闭页面仍可每 30 分钟复查，最多 24 小时。计划修改、删除或主机服务重启后停止。降价或重新查到报价会写入「到期与价格提醒」。')}</small>
    <details><summary>{uiText('后台会查询哪些信息？')}</summary>
      <small>{uiText('仅查已保存且未关联订单的未来班次和确切房价，交通和住宿各最多 6 段。按上述查价范围使用已配置的平台，可能消耗查询额度。不传送接驳地址、酒店名和订单，不会下单。报价不保证余票或房态。')}</small>
    </details>
    {state.until&&<small role="status">{uiText('截至 ')}{time(state.until)} · {state.checking?uiText('正在复查…'):state.checked?uiText('上次复查 ')+time(state.checked)+' · '+state.summary:state.next&&state.next>Date.now()+60000?uiText('下一次复查 ')+time(state.next):uiText('等待本机复查')}{state.checked&&Date.now()-state.checked>=interval?uiText(' · 结果已过期'):''}</small>}
    {failed&&<p role="alert">{uiText('未能确认后台状态，请检查主机连接或三份计划的关注上限。')}<button className="trip-text" disabled={busy||!active} onClick={()=>void request('status')}>{uiText('重新核对')}</button></p>}
  </div>;
}

export function TripAlerts({plan,schedule,archive,rooms,active,search,edit}:Props){
  const key=computerStorageKey('cloustra.travel.watch.v1.'+archive+'.'+plan.id);
  const card=useRef<HTMLElement>(null);
  const [now,setNow]=useState(Date.now);
  const [background,setBackground]=useState(false);
  const [visible,setVisible]=useState(false);
  const [last,setLast]=useState(()=>readWatch(key,plan.version));
  const [persistent,setPersistent]=useState(true),[busy,setBusy]=useState(false);
  const [status,setStatus]=useState<Status>();
  const request=useRef<AbortController|null>(null);
  const enabled=last!==undefined;
  useEffect(()=>{
    const host=card.current?.ownerDocument??document;
    const sync=(shown:boolean)=>{
      if(!active||!shown)request.current?.abort();
      else setNow(Date.now());
      setVisible(active&&shown);
    };
    sync(documentSurfaceVisible(host));
    return watchDocumentSurface(host,sync);
  },[active]);
  useEffect(()=>{
    const changed=(event:StorageEvent)=>{
      if(event.key!==null&&event.key!==key)return;
      request.current?.abort();setStatus(undefined);setLast(readWatch(key,plan.version));
    };
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[key,plan.version]);
  const upcoming=schedule.rows.some(r=>r.departAt!==null&&r.departAt*60000>now);
  useEffect(()=>{
    if(!visible||!active||!upcoming&&!enabled)return;
    const timer=setInterval(()=>setNow(Date.now()),60000);
    return ()=>clearInterval(timer);
  },[visible,active,upcoming,enabled]);
  const targets=useMemo(()=>watchTargets(plan,schedule,rooms,now),[plan,schedule,rooms,now]);
  // A saved plan is immutable within its archive / plan / version key.
  // Minute ticks and identical focus reloads must not interrupt an in-flight request.
  const selected=targets.map(t=>t.i).join(',');
  useEffect(()=>{
    if(!visible||!active||background||last===undefined||!targets.length)return;
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,getAccessSignal()]);
    const check=captureAccessCheck(signal);
    async function refresh(){
      if(!card.current||!documentSurfaceVisible(card.current.ownerDocument)||signal.aborted)return;
      const replies:TravelResponse[]=[];
      let failed=false;
      request.current=controller;
      setBusy(true);
      try{
        for(const batch of watchBatches(targets)){
          check();
          try{replies.push(await apiPost<TravelResponse>('/api/itinerary/services',{archive,...batch},24000,signal));}
          catch{failed=true;}
        }
        check();
        const at=Date.now();
        setStatus({at,replies,failed});setNow(at);setLast(at);
        setPersistent(writeWatch(key,plan.version,at));
      }catch{/* Access or page changed. Never display another archive's reply. */}
      finally{if(request.current===controller){request.current=null;setBusy(false);}}
    }
    const timer=setTimeout(()=>void refresh(),Math.max(0,last+interval-Date.now()));
    return ()=>{clearTimeout(timer);controller.abort();};
  },[active,visible,archive,key,last,plan.version,selected,background]);
  const next=schedule.rows.findIndex((r,i)=>r.departAt!==null&&r.departAt*60000>now&&plan.legs[i].mode!=='住宿');
  const row=schedule.rows[next];
  const soon=row?.departAt!=null&&row.departAt*60000-now<=86400000;
  const tight=schedule.rows.findIndex((r,i)=>i>0&&r.margin!==null&&r.margin>=0&&r.margin<15&&r.departAt!==null&&r.departAt*60000>now);
  if(!soon&&tight<0&&!targets.length&&!enabled)return null;
  const weather=status?.replies.find(r=>r.weather)?.weather;
  const expired=status&&now-status.at>=interval;
  return <section ref={card} className="trip-paper ta-watch" aria-label={uiText('行程提醒')}>
    <h2>{uiText('行程提醒')}</h2>
    {soon&&<p>{uiText('下一程 · ')}{plan.legs[next].ticket?.offer.number??plan.legs[next].mode}{uiText('，计划于当地 ')}{row.depart.slice(5).replace('T',' ')}{uiText(' 出发。')}{plan.legs[next].buffer>0?uiText('预留 ')+plan.legs[next].buffer+uiText(' 分钟准备。'):''}</p>}
    {tight>=0&&<p className="tp-alert">{uiText('第 ')}{tight+1}{uiText(' 段扣除准备时间后只余 ')}{schedule.rows[tight].margin}{uiText(' 分钟。')}<button className="trip-text" onClick={edit} disabled={!active}>{uiText('调整接驳')}</button></p>}
    {(!!targets.length||enabled)&&<>
      <label><input type="checkbox" checked={enabled} disabled={(!active||background)&&!enabled} onChange={e=>{
        const at=e.currentTarget.checked?0:undefined;
        request.current?.abort();setStatus(undefined);setLast(at);setPersistent(writeWatch(key,plan.version,at));
      }}/>{uiText('关注本计划票价与房价')}</label>
      <small>{uiText('仅在本页前台每 15 分钟复查已选班次和酒店。查票使用站点、日期、人数和行李要求，查房使用城市、住期、人数及间数，天气使用城市中心。保留原订单和预算，修改计划后需重新开启。')}</small>
      {isLocalContentAccess()&&plan.version>0&&<BackgroundWatch plan={plan} archive={archive} active={active&&visible} foreground={enabled} change={setBackground}/>}
      {!persistent&&<small>{uiText('浏览器未能保存此设置。')}</small>}
      {background&&enabled&&<small>{uiText('主机正在后台追价，已暂停前台复查。')}</small>}
      {enabled&&!targets.length&&<small>{uiText('已无可复查的未出发班次或住宿。')}</small>}
      {enabled&&targets.length>0&&<>
        {busy?<small role="status">{uiText('正在复查 ')}{targets.length}{uiText(' 段…')}</small>:last>0&&<small>{uiText('上次复查 ')}{new Date(last).toLocaleTimeString(interfaceLanguage(),{hour:'2-digit',minute:'2-digit'})}{expired?uiText(' · 结果已过期'):''}</small>}
        {status&&!expired&&<>
          {status.failed&&<p className="tp-alert">{uiText('部分查询未完成，会在下轮重试。')}</p>}
          {targets.map(t=><p key={t.i}>{watchMessage(t,status.replies,now)}</p>)}
          {weather&&<p>{weather.place} {weather.date.slice(5)}{uiText(' 预报 · ')}{weather.description}，{weather.low}–{weather.high}℃{weather.rain!==null?uiText('，降水概率 ')+weather.rain+'%':''}</p>}
        </>}
        <button className="trip-text" disabled={!active||busy} onClick={search}>{uiText('重新查价并规划 →')}</button>
      </>}
    </>}
  </section>;
}
