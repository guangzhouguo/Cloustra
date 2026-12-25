import {uiText} from '../language';
import {exactForeignFare,isForeignRide} from '../../shared/foreign-rides';
import {completeShuttles} from './shuttle-connections';
import {setCharge} from '../../shared/trip-charges';
import {normalizeForeignTransit} from './foreign-transit';
import {useEffect,useMemo,useRef,useState,type FormEvent} from 'react';
import {modes,orderTimes,planContext,schedulePlan,tripPlan,type PlanLeg,type TripPlan} from '../../shared/trip-plan';
import {groupableTrip,orderedTrips,type AssistantResult} from '../../shared/trip-history';
import type {Itinerary} from '../../shared/itinerary';
import {computerStorageKey} from '../computer-scope';
import {ApiResponseError,apiPost,captureAccessCheck,errorText,getAccessSignal} from '../api';
import {Icon} from '../icons';
import type {TravelResponse} from '../../shared/trip-services';
import {lodgingKey} from '../../shared/trip-hotels';
import {hotelQueries,setHotel,prepareStays} from './stays';
import {railReturn,airAlternatives,directIntent,pinReturn,roundIntent,returnsToOrigin} from './round-trip';
import {isUpcoming,searchKey,serviceExpired} from '../../shared/trip-services';
import {TravelPreferences,defaultsFor} from './TravelPreferences';
import {PlanningPreview,type Preview} from './PlanningPreview';
import {marketSearch} from './market-search';
import {explicitRoute,matchesSpecified,wantsEarlyArrival,normalizeStops,compareLocalRides} from './explicit-route';
import {recoverRides} from './ride-recovery';
import {connectionRequests,recoverConnections} from './connection-recovery';
import {recoverRoutes} from './route-recovery';
import {fetchTransfers,transferId} from './transfer-queries';
import {clearTransfer,mappedLeg} from './transfer-plans';
import {checkoutTransfer} from './hotel-transfer';
import {shareConfirmedPickup} from './shared-pickup';
import {canSharePickup,type TransferEdit} from './TransferEditor';
import {TripChoices} from './TripChoices';
import {type Priority,rerank,reselectChoice,preferenceConflict,transferFor,clearIncompatible,comparePlans,connectionQueries,describeRoute,prepareRoute,queriesFor,queryFor,withOffer,type Choice,type Draft} from './service-plans';
import {nextOccurrence,travelToday} from '../../shared/trip-dates';
import {datedOption,moveDraft,moveTripDate} from './replan-date';
import {attachOrder,carryQuotes,newLeg,possibleOrders,suggestPlan} from './planning';

type Props={
  initial:TripPlan;searchOnOpen?:boolean;favorite:string;data:Itinerary;ready:boolean;active:boolean;close:()=>void;
  save:(plan:TripPlan)=>Promise<void>;
};
function usePlannerModel(data:Itinerary){
  const key=data.astraLowPlanning&&data.archive&&data.access!=='shared'?computerStorageKey('cloustra.travel.planner.v1.'+data.archive):undefined;
  const [choice,setChoice]=useState<{key:string;astra:boolean}>();
  const preferred=useMemo(()=>{
    try{return !!key&&localStorage.getItem(key)!=='default';}catch{return true;}
  },[key]);
  if(!key)return;
  return {astra:choice?.key===key?choice.astra:preferred,select(value:string){
    setChoice({key,astra:value==='astra-low'});
    try{localStorage.setItem(key,value);}catch{/* Use the in-memory selection. */}
  }};
}
const inputNumber=(v:string)=>v===''?null:Number(v);
const orderLabel=(v:string)=>v.replace('T',' ');
export default function TripPlanner({initial,searchOnOpen,favorite,data,ready,active,close,save}:Props){
  const [plan,setPlan]=useState(()=>{
    const defaults=!initial.version&&!initial.preferences&&data.access!=='shared'?defaultsFor(data.archive):undefined;
    const seed=defaults?{...initial,preferences:defaults}:initial;
    if(!favorite)return seed;
    const legs=initial.legs.slice();
    const place={...newLeg(favorite),stay:60,mode:'其他' as const};
    if(!initial.version)legs[0]=place;
    else legs.push(place);
    return {...seed,legs};
  }),[question,setQuestion]=useState(''),[error,setError]=useState(''),[hint,setHint]=useState('');
  const [suggestions,setSuggestions]=useState<Choice[]>([]),[undo,setUndo]=useState<TripPlan>();
  const [preview,setPreview]=useState<Preview>();
  const [priority,setPriority]=useState<Priority>('综合推荐');
  const [selected,setSelected]=useState(0),[reply,setReply]=useState<TravelResponse>({results:[]});
  const [past,setPast]=useState<{routes:Draft[];date:string}>();
  const [consent,setConsent]=useState<Itinerary['mapProvider']>();
  const planner=usePlannerModel(data);
  const plannerName=planner?.astra?uiText('GPT-6.3 Astra 低档'):uiText('小舱');
  const [compareDidi,setCompareDidi]=useState(false);
  const flexibleSearch=useRef(false);
  const maps=!!data.mapSearch&&!!consent&&consent===data.mapProvider;
  useEffect(()=>{setConsent(undefined);setCompareDidi(false);},[data.archive,data.mapProvider,data.mapSearch,data.didiSearch]);
  const input=useRef<HTMLTextAreaElement>(null),routes=useRef<Draft[]>([]);
  const [continuing,setContinuing]=useState(false);
  const [busy,setBusy]=useState(false);
  const pending=useRef<AbortController|null>(null),pinned=useRef(false);
  useEffect(()=>{
    if(!active||!ready)pending.current?.abort();
    return ()=>pending.current?.abort();
  },[active,ready,data.archive,data.mapProvider,data.mapSearch,data.astraLowPlanning]);
  const disabled=!ready||busy||!active;
  const patch=(fields:Partial<TripPlan>)=>{setPast(undefined);setSuggestions([]);setHint('');setPlan(p=>clearIncompatible({...p,...fields},p));setError('');};
  const update=(i:number,fields:Partial<PlanLeg>)=>patch({legs:plan.legs.map((leg,j)=>i===j?{...leg,...fields}:leg)});
  const base=planContext(plan);
  const linked=plan.legs.some(l=>l.entry);
  const original=data.plans?.find(p=>p.id===plan.id);
  const stale=!!plan.version&&original?.version!==plan.version;
  const rows=schedulePlan(plan);
  const orders=orderedTrips(data.entries.filter(groupableTrip),'desc');
  const locked=(i:number)=>!!plan.version&&!!plan.legs[i]?.entry&&initial.legs.some(l=>l.entry?.id===plan.legs[i].entry?.id);
  function choose(i:number,choices=suggestions){
    setUndo(undo??plan);setSelected(i);setPlan(choices[i].draft);setError('');
  }
  useEffect(()=>{
    if(!searchOnOpen)return;
    const id=setTimeout(()=>void ask('lookup'),0);
    return ()=>clearTimeout(id);
  },[]);
  function adoptPreview(index:number){
    const controller=pending.current;
    if(!preview||!controller||controller.signal.aborted||!ready||!active||stale)return;
    const {choices,reply,routes:seeds,ranking}=preview;
    const choice=choices[index];
    if(!choice||choice.draft.legs.some(l=>l.ticket&&serviceExpired(l.ticket)||l.hotel&&serviceExpired(l.hotel)))return;
    controller.abort();
    pending.current=null;
    setBusy(false);setPreview(undefined);setPast(undefined);setContinuing(false);
    pinned.current=true;routes.current=seeds;setPriority(ranking);setSuggestions(choices);setReply(reply);choose(index,choices);
    setHint('已停止补查。当前方案尚未保存，可继续核对或重新查询。');
  }
  async function ask(action:'plan'|'refresh'|'lookup'|'redate'='plan'){
    if(disabled||pending.current||(action==='plan'&&!question.trim()&&!base))return;
    const today=travelToday();
    if(action==='redate'&&(!past||past.date<today||linked))return;
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,getAccessSignal()]);
    const check=captureAccessCheck(signal);
    pending.current=controller;setBusy(true);setError('');setPreview(undefined);
    const refresh=action==='refresh',preference=plan.preferences?.priority??'综合推荐';
    const ranking=refresh?priority:action==='plan'&&preference==='综合推荐'&&wantsEarlyArrival(question)?'时间优先':preference;
    const search=marketSearch(data,signal,refresh,check);
    const prepare=(r:Draft)=>({
      ...r,autoStays:r.autoStays??r.draft.legs.flatMap((l,i)=>l.mode==='住宿'&&(!l.lodging||r.flexibleCheckout)?[i]:[]),
      draft:prepareStays(prepareRoute(r.draft),action==='plan'?question:''),
    });
    const tickets=(seeds:Draft[])=>queriesFor(seeds,false,18).queries.filter(q=>isUpcoming(q,today));
    function show(seeds:Draft[],prices:TravelResponse,ranked?:Choice[]){
      check();
      if(!prices.results.some(r=>r.offers.length)&&!prices.hotels?.some(h=>h.offers.length)&&!prices.transfers?.length)return;
      const choices=(ranked??comparePlans(seeds,prices,ranking)).filter(c=>{
        const accept=seeds.find(r=>r.option===c.option)?.accept;
        return (!accept||accept(c.draft))&&c.draft.legs.some(l=>l.ticket||l.hotel||l.transfer);
      }).slice(0,3);
      if(choices.length)setPreview({choices,routes:seeds,reply:{...prices},ranking});
    }
    let note='',canRecover=false;
    try{
      let valid:Draft[]=[];
      const previous=refresh&&(pinned.current||suggestions[selected]?.adjusted)?suggestions[selected]:undefined;
      if(refresh)valid=routes.current.filter(r=>!r.splitAt).map(r=>r.option===previous?.option?{...r,draft:previous.draft}:r);
      else if(action==='lookup')valid=[describeRoute(plan)];
      else if(action==='redate'&&past)valid=past.routes.map(route=>moveDraft(route,past.date));
      else{
        setHint(uiText('{0}正在安排路线、停留与换乘…',plannerName));
        const startFrom=undo&&question.trim()&&!continuing&&suggestions.length&&!linked?{...undo,preferences:plan.preferences}:plan;
        const startingBase=planContext(startFrom);
        canRecover=!continuing&&!linked&&!startingBase&&!startFrom.version&&!startFrom.origin&&!startFrom.legs.some(l=>l.to||l.at);
        const intent=roundIntent(question,today,startFrom);
        const alternatives=intent&&!continuing?airAlternatives(startFrom,intent).map(r=>data.travelCosts&&canRecover?{...r,flexibleStart:intent.flexible,draft:completeShuttles(r.draft)}:r):[];
        const direct=!intent&&!continuing?directIntent(question,today,startFrom):undefined;
        const local=canRecover&&!intent?compareLocalRides(question,today,startFrom):[];
        const specified=canRecover&&!intent&&!local.length?explicitRoute(question,today,startFrom):undefined;
        const rail=canRecover&&!intent&&!local.length&&!specified?railReturn(question,today,startFrom):[];
        // A strict station/airport request and a dated rail return can start
        // ticket searches now. No draft address or map query is sent here.
        const explicitTicket=specified&&queryFor(specified.draft,0)?specified:undefined;
        const early=(alternatives.length?alternatives.slice(0,2):rail.length?rail:explicitTicket?[explicitTicket]:direct?[direct]:
          !continuing&&!question.trim()&&startingBase?[describeRoute(startFrom)]:[])
          .filter(r=>r.draft.date>=today&&!preferenceConflict(r.draft)).map(prepare);
        let planning=true,delay:ReturnType<typeof setTimeout>|undefined;
        if(early.length&&data.serviceSearch){
          // Speculation only uses the usual ticket / accommodation fields.
          // Wait for the definitive route before requesting map locations.
          const queries=tickets(early),hotels=data.hotelSearch?hotelQueries(early):[];
          const offer=(prices:TravelResponse)=>{if(planning&&!signal.aborted)show(early,prices);};
          if(queries.length||hotels.length){
            setHint(uiText('{0}正在规划，同时查询已确认区间的价格…',plannerName));
            // A fast assistant response already contains the exact route.
            // Give it one short head start to avoid speculative dispatches.
            delay=setTimeout(()=>{
              if(planning&&!signal.aborted)
                void search({queries,hotels},offer).then(offer).catch(()=>{/* The main search checks access and reports errors. */});
            },150);
          }
        }
        try{
          const result=await apiPost<AssistantResult>('/api/itinerary/assistant',{mode:'plan',...planner?.astra&&{planner:'astra-low'},preferences:plan.preferences,requestId:crypto.randomUUID(),archive:data.archive,
            question:question.trim()||'按表单里的路线规划，补齐在途时间和必要的接驳，保留途经点与停留时长。',today,base:startingBase},105000,signal);
          check();
          if(result.mode!=='plan')throw Error('请更新所选主机后再使用智能规划。');
          valid=result.options.flatMap(raw=>{
            const option=linked?raw:datedOption(raw,question,today);
            const next=suggestPlan(startFrom,option);
            const draft=next&&pinReturn(intent?{...next,people:intent.people}:next,question,today);
            if(!draft)return [];
            if(!canRecover)return [{option,draft}];
            const normalized=normalizeForeignTransit(normalizeStops(draft,question),question);
            const omitted=normalized.legs.length<draft.legs.length&&['住宿','门票'].includes(draft.legs.at(-1)!.mode)&&
              !['住宿','门票'].includes(normalized.legs.at(-1)!.mode);
            return [{option:omitted?{...option,reason:'按指定终点核对全程交通与换乘。'}:option,draft:normalized}];
          });
          if(local.length)valid=local;
          else if(specified){
            // A station/airport pair provided by the user is authoritative. Keep
            // a model route when it already describes precisely the requested leg.
            const p=specified.draft;
            const exact=valid.find(({draft})=>matchesSpecified(draft,p,question));
            valid=exact?[{...exact,draft:{...exact.draft,preferences:p.preferences}}]:[specified];
          }
          if(!valid.length&&direct&&!result.question)valid=[direct];
          if(!valid.length&&rail.length)valid=rail;
          if(!valid.length&&!alternatives.length){setHint(result.question||'未找到能保留必经点和关联订单的方案，请核对地点和人数。');return;}
        }catch(reason){
          if(signal.aborted||reason instanceof ApiResponseError&&[401,403].includes(reason.status))throw reason;
          check();
          const unavailable=planner?.astra?uiText('Astra 低档未完成规划。{0}',errorText(reason))+' ':uiText('小舱暂不可用，');
          if(alternatives.length)note=unavailable+uiText('已按往返要求直接查价。');
          else if(specified||direct){valid=[(specified??direct)!];note=unavailable+uiText('已按明确的起终点直接规划。');}
          else if(rail.length||local.length){valid=rail.length?rail:local;note=unavailable+uiText('已按指定的出行方式直接查价。');}
          else{
            if(question.trim()||!base||!base.legs.some(l=>l.mode==='飞机'||l.mode==='高铁'||l.mode==='火车'))throw reason;
            note=unavailable+uiText('已按表单直接查票。');
            valid=[describeRoute(plan)];
          }
        }finally{
          planning=false;clearTimeout(delay);
          // The next search immediately replays matching batches against
          // the accepted route. Drop the speculative UI in the same render.
          if(pending.current===controller)setPreview(undefined);
        }
        if(intent&&alternatives.length){
          // Do not let an incomplete one-way response outrank a whole return.
          valid=valid.filter(r=>r.draft.date===intent.date&&r.draft.legs.some(l=>l.mode==='住宿')&&
            returnsToOrigin(r.draft.legs.at(-1)!.to,intent.origin));
          // A synthesized return must respect the same party-wide cap as the
          // assistant's plans. A nightly room limit is not a trip budget.
          const budget=valid.find(r=>r.draft.budget!==null)?.draft.budget??startFrom.budget;
          valid.push(...alternatives.map(r=>({...r,draft:{...r.draft,budget},option:{...r.option,budget}})));
        }
      }
      valid=valid.map(r=>({...r,draft:{...r.draft,preferences:r.draft.preferences??plan.preferences}}));
      const conflicts=valid.map(r=>preferenceConflict(r.draft));
      valid=valid.filter((_,i)=>!conflicts[i]);
      if(!valid.length){setSuggestions([]);setHint('');setError((conflicts.find(Boolean)??'没有可用路线。')+'请调整偏好或修改路线。');return;}
      // Keep past plans editable. Never silently change an explicit date, an
      // existing plan or the dates of any of its linked orders.
      const current=valid.filter(r=>r.draft.date>=today||queriesFor([r],false).queries.some(q=>isUpcoming(q,today)));
      if(!current.length&&valid.length&&valid.some(r=>r.draft.legs.some(l=>!l.entry&&['飞机','高铁','火车'].includes(l.mode)))){
        const first=valid[0].draft;
        setPast({routes:valid,date:nextOccurrence(first.date,today)});
        setSuggestions([]);setHint('');setUndo(undo??plan);setPlan(first);
        return;
      }
      setPast(undefined);
      if(current.length)valid=current;
      valid=valid.map(prepare);
      const queries=tickets(valid),hotels=hotelQueries(valid);
      const searched=[...queries],lodgings=new Set(hotels.map(lodgingKey));
      const done=new Set<string>();
      const publicFares=data.travelCosts&&valid.some(({draft})=>draft.legs.some((l,i)=>
        ['地铁','公交','机场巴士','打车'].includes(l.mode)&&isForeignRide({from:i?draft.legs[i-1].to:draft.origin,to:l.to})));
      let market:TravelResponse={results:[]};
      if(data.serviceSearch){
        if(queries.length||hotels.length){
          setHint(hotels.length?'正在分段比价，核对去返日期、房量和住宿总额…':'正在按指定日期和站点查航班、车次与票面价…');
          if(hotels.length&&!data.hotelSearch)note+='请更新主机以自动比较住宿。';
        }
        // The first ride to a station has a fixed departure. Only later rides
        // depend on the actual service or a hotel selected during comparison.
        const first=maps||publicFares?valid.flatMap(({draft})=>{
          const q=transferFor(draft,0,maps?consent:undefined);
          if(!q||!maps&&!exactForeignFare(q)||draft.legs[1]?.lodging||done.has(transferId(q))||done.size>=6)return [];
          done.add(transferId(q));return [q];
        }):[];
        const progress=(prices:TravelResponse)=>show(valid,prices);
        const prices=search({queries,hotels:data.hotelSearch?hotels:[]},progress);
        if(first.length){
          const [tickets,local]=await Promise.all([prices.then(v=>{progress(v);return v;}),fetchTransfers(data,first,signal,refresh,compareDidi)]);
          market={...tickets,transfers:local.transfers,transferIssues:local.transferIssues};
        }else market=await prices;
      }else if(queries.length||hotels.length)note+='请更新主机以查询具体班次和价格。';
      check();
      const allowConnections=refresh?flexibleSearch.current:canRecover;
      let viaCount=0;
      if(allowConnections&&data.serviceSearch&&data.connectionSearch){
        const missing=connectionRequests(valid,market,question);
        if(missing.length){
          show(valid,market);
          setHint('尚无可衔接的直飞报价，正在核对中转班次和分开购票的衔接时间…');
          const via=await Promise.all(missing.map(async q=>{
            try{
              const v=await apiPost<TravelResponse>('/api/itinerary/services',{
                archive:data.archive,queries:[q],transfers:[],connectionsOnly:true,...refresh&&data.serviceRefresh&&{refresh:true},
              },20000,signal);
              return v.results.find(r=>searchKey(r.query)===searchKey(q));
            }catch{signal.throwIfAborted();}
          }));
          check();
          const recovered=recoverConnections(valid,market,via.flatMap(r=>r?[r]:[]));
          market=recovered.market;
          viaCount=recovered.routes.length;
          if(viaCount)valid=valid.concat(recovered.routes);
          if(!recovered.through&&!viaCount)note+=via.some(r=>!r)?'部分中转查询未完成。':'本次补查未新增可衔接的中转报价。';
        }
      }
      let scope=valid;
      const candidates=()=>comparePlans(scope,market,ranking,{candidates:true});
      const needCandidates=maps||publicFares||hotels.length>0||valid.some(r=>r.draft.legs.some((l,i)=>i>0&&queryFor(r.draft,i)));
      let choices=needCandidates?candidates():comparePlans(valid,market,ranking);
      async function reconcileDates(){
        if(!data.serviceSearch)return;
        const onward=connectionQueries(choices,searched,today);
        if(onward.length){
          searched.push(...onward);
          setHint('正在按实际到达日期补查后续班次…');
          try{
            if(scope===valid)show(valid,market,choices);
            const extra=await search({queries:onward,hotels:[]});
            check();
            market={...market,results:[...market.results,...extra.results],weather:market.weather??extra.weather};
            choices=candidates();
          }catch(reason){
            if(signal.aborted)throw reason;
            note+='后续班次补查暂不可用。';
          }
        }
        if(!data.hotelSearch||!hotels.length)return;
        const changed=hotelQueries(choices,lodgings);
        if(!changed.length)return;
        changed.forEach(q=>lodgings.add(lodgingKey(q)));
        setHint('正在按实际抵达日期重新核对住宿晚数与报价…');
        try{
          if(scope===valid)show(valid,market,choices);
          const extra=await search({queries:[],hotels:changed});
          check();
          market.hotels=[...market.hotels??[],...extra.hotels??[]];
          choices=candidates();
        }catch(reason){
          if(signal.aborted)throw reason;
          note+='抵达日期变化，住宿需重新核价。';
        }
      }
      // Share the existing first-mile batch and two comparison passes with recovery.
      const transferLimit=6+2*18;
      const mapBlock=()=>market.transferIssues?.find(issue=>issue.blocked);
      async function priceConnections(){
        await reconcileDates();
        if(!maps&&!publicFares||!data.serviceSearch)return;
        // The first transfer can change all later departure times. Only query new slots.
        for(let pass=0;pass<2&&!mapBlock();pass++){
          const fresh=queriesFor(choices,true,18,maps?consent:undefined).transfers.filter(t=>(maps||exactForeignFare(t))&&!done.has(transferId(t))).slice(0,transferLimit-done.size);
          if(!fresh.length)break;
          fresh.forEach(t=>done.add(transferId(t)));
          setHint(pass?'正在按最新接驳时间检查后续换乘…':'正在核对各条候选路线的接驳与打车费…');
          if(scope===valid)show(valid,market,choices);
          const local=await fetchTransfers(data,fresh,signal,refresh,compareDidi);
          check();
          market.transfers=[...market.transfers??[],...local.transfers??[]];
          market.transferIssues=[...market.transferIssues??[],...local.transferIssues??[]];
          choices=candidates();
          if(local.transfers?.length)await reconcileDates();
        }
      }
      if(needCandidates)await priceConnections();
      check();
      if(canRecover&&data.serviceSearch){
        const originals=viaCount?valid.filter(r=>!r.splitAt):valid;
        const recovery=recoverRoutes(originals,choices,{question,maps:maps&&!mapBlock(),today,searched});
        const extra=recovery.extra.length?recovery.extra:recoverRides(originals,choices,market,question,maps?consent:undefined);
        const reason=recovery.extra.length?recovery.reason:'接驳缺价',more=recovery.queries;
        if(extra.length){
          // Keep the original preview usable. Don't mix speculative changes
          // into it until all required tickets and transfers are verified.
          show(valid,market);
          setHint('原方案'+reason+'，正在补查备选路线…');
          if(more.length){
            searched.push(...more);
            const additions=await search({queries:more,hotels:[]});
            check();
            market={...market,results:[...market.results,...additions.results]};
          }
          scope=extra;
          choices=candidates();
          await priceConnections();
          check();
          const confirmed=comparePlans(extra,market,ranking);
          if(confirmed.length){
            valid=valid.concat(extra.filter(r=>confirmed.some(c=>c.option===r.option)));
            note+='原方案'+reason+'，已按新报价重新规划。';
          }else note+='原方案'+reason+'，补查后仍未找到符合条件的有价替代路线。';
        }
      }
      const blocked=mapBlock();
      if(blocked)note+=blocked.reason+'本次不再补查地图。';
      else if(done.size&&!market.transfers?.length)note+='接驳估价待核。';
      if(needCandidates||scope!==valid)choices=comparePlans(valid,market,ranking);
      if(!choices.length){setSuggestions([]);setHint('');setError('没有符合当前偏好和时段的可用方案。请核对限用方式、步行、换乘与出发时间。');return;}
      flexibleSearch.current=allowConnections;
      pinned.current=false;
      if(previous){
        const seed=valid.find(r=>r.option===previous.option);
        const retained=seed&&reselectChoice(previous,seed,market,choices,ranking);
        if(retained){pinned.current=true;choices=retained;note+='已按新报价保留所选方案。';}
        else note+='未查到与原选择匹配的有效报价，已展开新方案，请重新核对。';
      }
      setPriority(ranking);setSuggestions(choices);setReply(market);routes.current=valid;choose(0,choices);
      setContinuing(false);
      const fares=market.results.flatMap(r=>r.offers);
      const priced=fares.filter(o=>o.price!==null).length;
      const historical=fares.filter(o=>o.historical).length;
      const rates=market.hotels?.reduce((n,r)=>n+r.offers.length,0)??0;
      const pairs=choices.filter(c=>valid.some(v=>v.splitAt&&c.option===v.option)).length;
      if(pairs)note+='分开购票需分别核对余票、行李和误机风险。';
      const summary=[pairs&&pairs+' 套分开购票方案',priced&&priced+' 条交通报价',historical&&historical+' 条历史参考价',fares.length>priced+historical&&(fares.length-priced-historical)+' 条仅有时刻',rates&&rates+' 条住宿报价'].filter(Boolean).join('、');
      setHint(note+(summary?'查到 '+summary+'。':''));
    }catch(reason){
      if(pending.current===controller){
        setHint('');
        if(!signal.aborted)setError(errorText(reason)+' 仍可使用下方表单安排路线。');
      }
    }finally{
      controller.abort();
      if(pending.current===controller){pending.current=null;setPreview(undefined);setBusy(false);}
    }
  }
  function insert(index:number){
    const legs=plan.legs.slice();legs.splice(index,0,newLeg());patch({legs});
  }
  const editTransfer:TransferEdit=async(i,fields,lookup,includeReturn,includeCheckout,includePeers)=>{
    const leg=plan.legs[i];
    if(disabled||pending.current||!leg||leg.entry)return;
    const changed=leg.mode!==fields.mode||leg.pickup!==fields.pickup||leg.dropoff!==fields.dropoff;
    const value=changed?{...clearTransfer(leg),...fields,travel:null,detail:undefined,estimate:null}:leg;
    let draft:TripPlan={...plan,legs:plan.legs.map((v,j)=>j===i?value:v)};
    const conflict=preferenceConflict(draft);
    if(conflict){setError(conflict);return;}
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,getAccessSignal()]);
    const check=captureAccessCheck(signal);
    pending.current=controller;setBusy(true);setError('');
    try{
      let alternatives=suggestions;
      let advice='接驳已调整，请补充本段在途时间与全员估价。';
      if(lookup&&maps){
        const q=transferFor(draft,i,consent);
        if(!q)throw Error('请核对接驳两端的地址、出发时间及上一段到达时间。');
        setHint(includePeers?'正在按各方案的出发时间补查接驳…':'只重查第 '+(i+1)+' 段接驳，保留其他班次与订单…');
        const result=await fetchTransfers(data,[q],signal,true,compareDidi);
        check();
        const fresh=[result];
        const matched=mappedLeg(draft,i,result);
        setReply(old=>({...old,transferIssues:[...old.transferIssues?.filter(x=>transferId(x.query)!==transferId(q))??[],...result.transferIssues??[]]}));
        const prior=schedulePlan(plan).rows[i];
        const issue=result.transferIssues?.find(v=>transferId(v.query)===transferId(q));
        if(matched===draft||issue?.blocked||issue?.endpoint||
          prior.cost!==null&&schedulePlan(matched).rows[i].cost===null){
          // An unsuccessful retry must not invalidate the selected route,
          // its connections or a manual estimate. Keep the edit box open.
          setHint((issue?.reason??'本次未查到可用估价。')+'已保留原路线和费用。');
          return;
        }else{
          draft=matched;
          advice='已重算本段及后续时间，请核对换乘余量。';
          // A second, independently timed quote may fail even when the first succeeds.
          const second=async(next:TripPlan,j:number,back:ReturnType<typeof transferFor>,label:string)=>{
            if(back){
              setHint('正在按确认的地点核对'+label+'…');
              try{
                const more=await fetchTransfers(data,[back],signal,true,compareDidi);
                check();
                setReply(old=>({...old,transferIssues:[...old.transferIssues?.filter(x=>transferId(x.query)!==transferId(back))??[],...more.transferIssues??[]]}));
                fresh.push(more);
                const priced=mappedLeg(next,j,more);
                if(priced!==next&&!more.transferIssues?.some(x=>x.endpoint||x.blocked)&&
                  (schedulePlan(draft).rows[j].cost===null||schedulePlan(priced).rows[j].cost!==null)&&!preferenceConflict(priced)){
                  draft=priced;
                  advice+=label+'已更新。';
                  return;
                }
              }catch{check();}
            }
            advice+=label+'暂未更新，请核对地点及时间。';
          };
          if(includeCheckout&&fields.dropoff){
            const out=checkoutTransfer(draft,i,fields.dropoff,consent);
            if(out)await second(out.next,out.j,out.back,'离店接驳');
            else advice+='离店接驳条件不符，已保留原安排。';
          }
          if(includeReturn&&i===0&&fields.pickup&&canSharePickup(plan)){
            const j=draft.legs.length-1,last=draft.legs[j];
            const reverse={...clearTransfer(last),dropoff:fields.pickup,estimate:null,detail:undefined,travel:null};
            const next={...draft,legs:draft.legs.map((l,k)=>k===j?reverse:l)};
            await second(next,j,transferFor(next,j,consent),'返程接驳');
          }
          if(includePeers&&i===0&&consent&&fields.pickup&&!preferenceConflict(draft)){
            const shared=await shareConfirmedPickup(suggestions,selected,draft,consent,!!includeReturn,fresh,async queries=>{
              const more=await fetchTransfers(data,queries,signal,true,compareDidi);
              check();
              return more;
            });
            check();
            alternatives=shared.result;
            if(shared.updated)advice+='另有 '+shared.updated+' 套已按同一上车点重算。';
            if(shared.skipped)advice+=shared.skipped+' 套未查到适用价格或时间冲突，保留原安排。';
            if(shared.requestedReturns)advice+='其他方案的返程已补查 '+shared.returns+' / '+shared.requestedReturns+' 套。';
          }
        }
      }
      draft=clearIncompatible(draft,plan);
      const error=preferenceConflict(draft);
      if(error)throw Error(error);
      const list=alternatives.map((c,j)=>j===selected?{...c,draft,label:'已调整',adjusted:true}:c);
      setSuggestions(list);choose(selected,list);setHint(advice);
    }catch(e){if(!signal.aborted){setError(errorText(e));setHint('');}}
    finally{if(pending.current===controller){pending.current=null;setBusy(false);if(controller.signal.aborted)setHint('');}}
  };
  function move(i:number,offset:number){
    const legs=plan.legs.slice();const [item]=legs.splice(i,1);if(offset)legs.splice(i+offset,0,item);
    patch({legs});
  }
  async function submit(event?:FormEvent){
    event?.preventDefault();
    if(disabled||stale)return;
    setError('');
    const result=tripPlan.safeParse(plan);
    if(!result.success){setError('请检查地点、日期、人数和每段用时。'+result.error.issues[0].message);return;}
    const conflict=preferenceConflict(result.data);
    if(conflict){setError(conflict);return;}
    const next=carryQuotes(result.data,initial);
    if(initial.legs.some((leg,i)=>leg.quotes.length&&!next.legs[i]?.quotes.length)&&!window.confirm(uiText('时间、人数或区间发生变化，受影响的旧报价会移除。保存计划？')))return;
    try{await save(next);}catch(reason){setError(errorText(reason));}
  }
  const comparing=!!suggestions.length&&!continuing;
  // Keep the form mounted when the first keystroke invalidates a comparison.
  const [manualOpen,setManualOpen]=useState(()=>!!(initial.version||favorite||initial.origin||initial.legs.some(l=>l.to||l.entry)));
  useEffect(()=>{if(comparing)setManualOpen(false);},[comparing]);
  return <section className={'tp-editor trip-paper'+(comparing?' tp-comparing':'')} aria-label={uiText('智能规划')}>
    <header className="tp-head"><h2><Icon name="spark"/> {plan.version?uiText('调整行程'):uiText('规划新行程')}</h2><button className="trip-text" onClick={close}>{uiText('返回行程')}</button></header>
    {favorite&&<p role="status">{uiText('已把收藏放在行程末尾，请把作品标题改成具体地点，再按需要上移。')}</p>}
    <label className="tp-field">{continuing?uiText('继续调整当前方案'):uiText('告诉小舱你的出行要求')}
      <textarea ref={input} value={question} maxLength={1100} rows={2} disabled={busy} placeholder={continuing?uiText('例如，保留这班飞机，落地后改为打车，比较一下抵达时间。'):uiText('例如，12 月 25 日从成都到南京大学仙林校区，1 人托运行李，比较飞机和高铁。')} onChange={e=>{setQuestion(e.target.value);setHint('');}}/>
    </label>
    <TravelPreferences compact={comparing&&suggestions.length>1} archive={data.access==='shared'?undefined:data.archive} value={plan.preferences} disabled={disabled}
      onChange={preferences=>{patch({preferences});setPriority(preferences?.priority??'综合推荐');}}/>
    <div className="tp-head tp-planning">
      <div className="tp-instructions">
        <details><summary>{uiText('查价会发送哪些信息？')}</summary>
          <small>{planner?.astra?uiText('GPT-6.3 Astra 使用主机的个人 Codex 额度，接收出行要求、路线和出行偏好。'):uiText('小舱接收出行要求、路线和出行偏好。')}{uiText('请勿填写证件或支付信息。按日期、城市或站点查票，铁路可查去哪儿。灵活新行程在直飞缺价或赶不上时会补查中转，可能按不同中转机场分段询价。飞猪查询机票、列车与酒店时还会发送匿名设备标识和运行环境信息。国际及港澳台航线可通过独立的 Chrome 临时窗口向 Google Flights 查询机场代码、日期和单人经济舱票价。若主机启用 Aviasales，可发送机场代码及日期补查历史参考价格，历史价格不计入小计。TourMind 查机票使用机场或城市代码、日期和成人数。酒店比价使用城市、入住与退房日期、人数和间数。启用高德时，主机会用酒店报价中的公开分店地址核对接驳地点。Trip.com 国际站按航线查询公开机票。境外固定费率只对匹配的站点估算，汇率服务不接收地点。天气仅使用城市中心坐标。')}</small>
        </details>
        {data.mapSearch&&data.mapProvider?<label className="tp-check"><input type="checkbox" disabled={disabled} checked={maps} onChange={e=>{setConsent(e.target.checked?data.mapProvider:undefined);setCompareDidi(false);}}/>{uiText('本次允许向')}{data.mapProvider}{uiText('发送接驳地点、时间和偏好查价')}{data.mapProvider==='高德'&&uiText('（含高德打车，不下单）')}</label>:
          <details><summary>{uiText('地图查价未启用 · 可手填接驳费')}</summary><small>{uiText('请在本机的「管家 → 设置 → 出行服务」配置高德或百度地图密钥，也可从本机旧配置验证恢复。然后重新打开行程。仍可查看路线、手填全员价格或查询机票、火车票和酒店。')}</small></details>}
        {maps&&data.didiSearch&&<label className="tp-check"><input type="checkbox" disabled={disabled} checked={compareDidi} onChange={e=>setCompareDidi(e.target.checked)}/>{uiText('另将打车起终点和城市发给滴滴，比对当前快车估价。仅在地图缺价时计入，不会下单')}</label>}
      </div>
      <div className="tp-planners">
        {!busy&&base&&data.serviceSearch&&!comparing&&<button type="button" className="button" disabled={disabled} onClick={()=>void ask('lookup')}>{uiText('按表单直接查班次')}</button>}
        {planner&&<select aria-label={uiText('规划模型')} title={uiText('规划模型')} disabled={disabled} value={planner.astra?'astra-low':'default'}
          onChange={e=>{planner.select(e.target.value);setError('');setHint('');}}>
          <option value="astra-low">{uiText('GPT-6.3 Astra · 低档')}</option>
          <option value="default">{uiText('小舱默认模型')}</option>
        </select>}
        {busy?<button type="button" className="button" onClick={()=>pending.current?.abort()}>{uiText('停止规划')}</button>:
            <button type="button" className="button primary" disabled={disabled||(!question.trim()&&!base)} onClick={()=>void ask()}>{uiText('让小舱规划')}</button>
          }
      </div>
    </div>
    {past&&<section className="tc-redate" aria-label={uiText('修改查票日期')}>
      <h3>{uiText('出行日期已过')}</h3>
      <p>{past.routes[0].draft.date}{uiText(' 已过，无法查询当天可购的票价。')}{linked?uiText('本计划有关联订单，请先核对订单日期。'):uiText('已保留路线与停留安排，保存前不会改动原计划。')}</p>
      {!linked&&<div className="tc-row">
        <label>{uiText('新的出行日期')}<input type="date" min={travelToday()} value={past.date} disabled={busy} onChange={e=>setPast({...past,date:e.target.value})}/></label>
        <button type="button" className="button primary" disabled={disabled||stale||!past.date||past.date<travelToday()} onClick={()=>void ask('redate')}>{uiText('按新日期查票')}</button>
      </div>}
    </section>}
    {hint&&<p className="tp-progress" role="status">{uiText(hint)}</p>}
    {error&&<p role="alert" className="trip-feedback">{uiText(error)}</p>}
    {stale&&<p role="alert">{uiText('计划在其他设备已变更，请返回行程重新打开。')}</p>}
    {preview&&busy&&<PlanningPreview value={preview} disabled={!active||!ready||stale} adopt={adoptPreview}/>}
    {!preview&&!!suggestions.length&&<TripChoices archive={data.access==='shared'?undefined:data.archive} amapPins={data.amapPins} provider={maps?consent:undefined} editTransfer={editTransfer} choices={suggestions} current={selected} reply={reply} onSelect={i=>{pinned.current=true;choose(i);}}
      disabled={disabled||stale} onSave={()=>void submit()} onRefresh={()=>void ask('refresh')}
      onAsk={text=>{setQuestion(text??'');setContinuing(true);input.current?.focus();input.current?.scrollIntoView({block:'center'});}}
      priority={priority} onRank={next=>{
        // Once the user has selected a different offer, re-order the visible
        // itineraries without discarding that choice or a verified transfer.
        const fixed=suggestions.some(s=>s.adjusted);
        const list=fixed?rerank(suggestions,next):comparePlans(routes.current,reply,next);
        if(!list.length)return;
        pinned.current=false;setPriority(next);setSuggestions(list);choose(0,list);
      }}
      onCharge={data.travelCosts?(i,key,value)=>{
        const draft=setCharge(plan,i,key,value);
        const list=suggestions.map((c,j)=>j===selected?{...c,draft,label:'已调整',adjusted:true}:c);
        setSuggestions(list);choose(selected,list);
      }:undefined}
      onEstimate={(i,estimate)=>{
        const draft=clearIncompatible({...plan,legs:plan.legs.map((l,j)=>j===i?{...l,estimate,transfer:l.transfer&&{...l.transfer,amount:undefined}}:l)},plan);
        const list=suggestions.map((c,j)=>j===selected?{...c,draft,label:'已调整',adjusted:true}:c);
        setSuggestions(list);choose(selected,list);
      }}
      onHotel={(i,group,offer)=>{
        const draft=clearIncompatible(setHotel(plan,i,group,offer),plan);
        const list=suggestions.map((c,j)=>j===selected?{...c,draft,label:'已调整',adjusted:true}:c);
        setSuggestions(list);choose(selected,list);
      }}
      onSwitch={(i,offer)=>{
        const query=queryFor(plan,i);
        const result=reply.results.find(r=>r.offers.includes(offer));
        if(!query||!result)return;
        const draft=clearIncompatible(withOffer(plan,i,query,result.checkedAt,offer),plan);
        const conflict=preferenceConflict(draft);
        if(conflict){setError(conflict);return;}
        const list=suggestions.map((c,j)=>j!==selected?c:{...c,draft,label:'已调整',adjusted:true,notes:c.notes.filter(n=>!n.startsWith('第 '+(i+1)+' 段'))});
        setSuggestions(list);choose(selected,list);
      }}/>}
    <details className="tp-manual" open={manualOpen} onToggle={e=>setManualOpen(e.currentTarget.open)}>
      <summary>{comparing?uiText('手动修改路线和时间'):uiText('手动填写行程')}</summary>
      {comparing&&base&&data.serviceSearch&&<button className="trip-text" type="button" disabled={disabled} onClick={()=>void ask('lookup')}>{uiText('按表单直接查班次')}</button>}
      <form onSubmit={submit}>
      <fieldset disabled={disabled}>
        <div className="tp-head"><h3>{uiText('路线和时间')}</h3>{undo&&<button className="trip-text" type="button" onClick={()=>{setPlan(undo);setPast(undefined);setUndo(undefined);setSuggestions([]);setHint('');}}>{uiText('撤销采用')}</button>}</div>
        <div className="tp-grid">
          <label>{uiText('出发地')}<input required maxLength={100} disabled={locked(0)} value={plan.origin} onChange={e=>patch({origin:e.target.value})} placeholder={uiText('城市、地址或车站')}/></label>
          <label>{uiText('出行日期')}<input type="date" required value={plan.date} onChange={e=>patch(moveTripDate(plan,e.target.value))}/></label>
          <label>{uiText('最早出发')}<input type="time" required value={plan.start} onChange={e=>patch({start:e.target.value})}/></label>
          <label>{uiText('出行人数')}<input type="number" min="1" max="99" required disabled={linked&&!!plan.version} value={plan.people||''} onChange={e=>patch({people:Number(e.target.value)})}/></label>
          <label>{uiText('全员预算（元）')}<input type="number" min="0" max="10000000" step="0.01" value={plan.budget??''} placeholder={uiText('选填')} onChange={e=>patch({budget:inputNumber(e.target.value)})}/></label>
          <label>{uiText('最晚抵达')}<input type="datetime-local" value={plan.deadline} onChange={e=>patch({deadline:e.target.value})}/></label>
        </div>
        <p className="tp-help">{uiText('航班按各机场当地时间显示，跨时区自动换算。途经点默认必去，只经过时停留填 0。每段先预留进站或值机时间，再计算在途和到达后的净停留。')}</p>
        {plan.legs.map((leg,i)=>{
          const isLast=i===plan.legs.length-1;
          const entry=data.entries.find(e=>e.id===leg.entry?.id);
          const times=entry&&orderTimes(entry);
          const staleOrder=leg.entry&&(!entry||!groupableTrip(entry)||leg.entry.updatedAt!==entry.updatedAt);
          const hits=possibleOrders(plan,i,orders);
          const fixed=locked(i),nextFixed=locked(i+1);
          return <section key={i} className="tp-segment" aria-label={uiText('第 ')+(i+1)+uiText(' 段')}>
            <div className="tp-head"><h4>{uiText('第 ')}{i+1}{uiText(' 段 · ')}{rows.rows[i].from||uiText('待填起点')} → {leg.to||uiText('待填地点')}</h4>
              <div className="trip-actions">
                {i>0&&<button className="trip-text" disabled={fixed||nextFixed||locked(i-1)} type="button" onClick={()=>move(i,-1)}>{uiText('上移')}</button>}
                {!isLast&&<button className="trip-text" disabled={fixed||nextFixed||locked(i+2)} type="button" onClick={()=>move(i,1)}>{uiText('下移')}</button>}
                {plan.legs.length>1&&<button type="button" className="trip-text" disabled={!!leg.entry||nextFixed} onClick={()=>move(i,0)}>{uiText('移除地点')}</button>}
              </div></div>
            <div className="tp-grid">
              <label>{isLast?uiText('目的地'):uiText('途经点 ')+(i+1)}<input required maxLength={100} disabled={fixed||nextFixed} value={leg.to} onChange={e=>update(i,{to:e.target.value})} placeholder={uiText('城市、景点或车站')}/></label>
              <label>{uiText('方式')}<select value={leg.mode} disabled={fixed} onChange={e=>update(i,{mode:e.target.value as PlanLeg['mode'],bag:false})}>{modes.map(m=><option key={m}>{m}</option>)}</select></label>
              <label>{uiText('在途（分钟）')}<input type="number" min="0" max="44640" disabled={times?.travel!=null} value={leg.travel??''} onChange={e=>update(i,{travel:inputNumber(e.target.value)})} placeholder={uiText('待确认')}/></label>
              <label>{uiText('出发前预留（分钟）')}<input type="number" min="0" max="44640" value={leg.buffer||''} placeholder="0" onChange={e=>update(i,{buffer:Number(e.target.value)})}/></label>
              <label>{uiText('到达后停留（分钟）')}<input disabled={!!leg.until} type="number" min="0" max="527040" value={(leg.until?rows.rows[i].stay:leg.stay)||''} placeholder="0" onChange={e=>update(i,{stay:Number(e.target.value)})}/></label>
              <label>{uiText('全员')}{leg.entry?uiText('费用'):uiText('估价')}{uiText('（元）')}<input type="number" step="0.01" min="0" max="10000000" value={leg.estimate??''} onChange={e=>update(i,{estimate:inputNumber(e.target.value),transfer:leg.transfer&&{...leg.transfer,amount:undefined}})} placeholder={uiText('选填')}/></label>
              <label>{uiText('固定出发时间')}<input type="datetime-local" disabled={!!times?.at} value={leg.at} onChange={e=>update(i,{at:e.target.value})}/></label>
              {leg.notBefore&&<label>{uiText('本段最早出发')}<input type="datetime-local" value={leg.notBefore} onChange={e=>update(i,{notBefore:e.target.value})}/></label>}
              {leg.mode==='住宿'&&!leg.entry&&<label>{uiText('离店时间')}<input type="datetime-local" value={leg.until??''} onChange={e=>update(i,{until:e.target.value,hotel:undefined,
                lodging:leg.lodging&&e.target.value?{...leg.lodging,checkOut:e.target.value.slice(0,10)}:leg.lodging})}/></label>}
              {leg.lodging&&<>{(['city','checkIn','checkOut','rooms','maxNight'] as const).map(key=>{
                const text={city:'住宿城市',checkIn:'入住日期',checkOut:'退房日期',rooms:'房间数',maxNight:'每间每晚均价上限（元）'}[key];
                const numeric=key==='rooms'||key==='maxNight';
                return <label key={key}>{text}<input type={numeric?'number':key==='city'?'text':'date'} required={key!=='maxNight'}
                  min={numeric?1:undefined} max={key==='rooms'?plan.people:undefined} step={key==='maxNight'?'0.01':undefined}
                  value={leg.lodging![key]??''} onChange={e=>update(i,{hotel:undefined,lodging:{...leg.lodging!,[key]:numeric?inputNumber(e.target.value):e.target.value},
                  ...(key==='checkOut'&&e.target.value&&leg.until?{until:e.target.value+leg.until.slice(10)}:{})})}/></label>;
              })}</>}
              {!isLast&&!leg.entry&&<label className="tp-check"><input type="checkbox" checked={!!leg.optional} onChange={e=>update(i,{optional:e.target.checked})}/>{uiText('顺路再去，允许略过')}</label>}
              {leg.mode==='飞机'&&<label className="tp-check"><input type="checkbox" checked={leg.bag} onChange={e=>update(i,{bag:e.target.checked})}/>{uiText('需要托运行李（按每人 1 件 20 公斤核对）')}</label>}
            </div>
            {leg.ticket&&<small>{uiText('已选 ')}{leg.ticket.offer.operator} {leg.ticket.offer.number}{uiText(' · 更改区间、人数、日期或班次后需重新核价。')}</small>}
            {leg.detail&&<label className="tp-field">{uiText('接驳说明')}<input maxLength={260} value={leg.detail} onChange={e=>update(i,{detail:e.target.value})}/></label>}
            {!!(orders.length||leg.entry)&&<label className="tp-field">{uiText('关联已导入订单')}{hits.length>0&&!leg.entry?uiText(' · 有 ')+hits.length+uiText(' 个可能相符的候选'):''}
              <select value={leg.entry?.id??''} onChange={e=>{
                const order=orders.find(o=>o.id===e.target.value);
                if(leg.entry&&!order&&!window.confirm(uiText('解除关联后可以调整本段，原始订单会保留。')))return;
                update(i,order?attachOrder(leg,order):{entry:undefined});
              }}>
                <option value="">{uiText('不关联')}</option>
                {leg.entry&&(!entry||!groupableTrip(entry))&&<option value={leg.entry.id}>{uiText('原记录已移除或取消，请解除关联')}</option>}
                {[...hits,...orders.filter(o=>!hits.includes(o))].filter(o=>!plan.legs.some((l,j)=>j!==i&&l.entry?.id===o.id)).map(o=><option key={o.id} value={o.id}>{hits.includes(o)?uiText('候选 · '):''}{o.start} {o.time} {o.title} {o.location} {o.booking?.status}</option>)}
              </select>
            </label>}
            {staleOrder&&<p role="alert">{uiText('关联记录已变化，请解除后重新核对。')}</p>}
            {leg.entry&&!staleOrder&&<small>{uiText('保留来源订单的时间与区间，修改计划不会改签或退票。')}</small>}
            <div className="tp-head"><small>{rows.rows[i].depart?orderLabel(rows.rows[i].depart)+uiText(' 出发'):uiText('出发待确认')} · {rows.rows[i].arrive?orderLabel(rows.rows[i].arrive)+uiText(' 到达'):uiText('到达待确认')}</small>
              <button type="button" className="trip-text" disabled={plan.legs.length>=16||fixed} onClick={()=>insert(i)}>{uiText('＋ 在这段前加途经点')}</button></div>
          </section>;
        })}
        <div className="trip-actions"><button type="button" className="button" disabled={plan.legs.length>=16} onClick={()=>insert(plan.legs.length)}>{uiText('＋ 追加下一段')}</button>
          <button type="button" className="trip-text" disabled={!base} onClick={e=>{e.currentTarget.closest('.tp-editor')?.scrollIntoView({block:'start'});void ask();}}>{uiText('用上面的路线让小舱规划')}</button></div>
        <div className="tp-foot"><div>{rows.warnings.map(w=><p className="tp-alert" key={w}>{w}</p>)}<small>{rows.unknown?uiText('部分用时待确认，计划仅作草稿。'):uiText('请核实班次、换乘和实际票价。')}</small></div>
          <button type="submit" disabled={stale} className="button primary">{rows.warnings.length?uiText('保留冲突并保存草稿'):uiText('保存计划')}</button></div>
      </fieldset>
      </form>
    </details>
  </section>;
}
