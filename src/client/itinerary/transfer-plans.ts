import {hotelCity,providerIds} from '../../shared/trip-hotel-cities';
import {hotelLabel} from '../../shared/trip-hotels';
import {schedulePlan,transferHotelStreet,transferKey,type PlanLeg,type TripPlan} from '../../shared/trip-plan';
import type {LocalMode,TransferQuery,TransferResult,TravelResponse} from '../../shared/trip-services';
import {allowed,rulesFor} from './travel-rules';

type Provider=TransferQuery['provider'];
const publicTransit:LocalMode[]=['地铁','公交','机场巴士'];
const localMode=(mode:PlanLeg['mode']):mode is LocalMode=>publicTransit.some(m=>m===mode);
export const hotelAddress=(leg:PlanLeg|undefined)=>{
  if(!leg?.hotel||leg.entry)return;
  const {query:{city},offer:{name}}=leg.hotel;
  const prefix=hotelLabel(city),label=hotelLabel(name);
  const known=hotelCity(prefix);
  // Only mainland directory entries have a Tongcheng city ID. Keep the original
  // offer for display and booking, and use the full branch name for map queries.
  const mainland=known&&providerIds(known)?.tongcheng?known:undefined;
  const value=mainland?(label.startsWith(mainland)?label:prefix+label):(label.startsWith(prefix)?name:city+name);
  if(value.length<=100)return value;
};
export function transferFor(plan:TripPlan,i:number,provider?:Provider,row=schedulePlan(plan).rows[i]):TransferQuery|undefined{
  const l=plan.legs[i];
  if(!l||l.entry||!row?.depart||(!localMode(l.mode)&&l.mode!=='打车'))return;
  const next=plan.legs[i+1];
  const from=l.pickup?.trim()||hotelAddress(plan.legs[i-1])||row.from;
  const to=l.dropoff?.trim()||(next?.to===l.to?hotelAddress(next)??l.to:l.to);
  if(!from.trim()||!to.trim()||from===to)return;
  const query:TransferQuery={from,to,date:row.depart.slice(0,10),time:row.depart.slice(11),...provider&&{provider}};
  if(provider==='高德'){
    const evidence=(stay:PlanLeg|undefined,point:string)=>{
      if(!stay?.hotel||hotelAddress(stay)!==point)return;
      const city=hotelCity(stay.hotel.query.city);
      if(city&&providerIds(city)?.tongcheng)return transferHotelStreet(stay,plan.people);
    };
    const start=!l.pickup&&evidence(plan.legs[i-1],from);
    const end=!l.dropoff&&next?.to===l.to&&evidence(next,to);
    if(start)query.fromHotel=start;
    if(end)query.toHotel=end;
  }
  if(l.mode==='打车')return {...query,taxi:true};
  const prefs=plan.preferences;
  const rules=rulesFor(plan,i);
  const avoid=publicTransit.filter(m=>!allowed(m,rules));
  const priority=prefs?.priority;
  if(avoid.length)query.avoid=avoid;
  if(rules.only?.includes(l.mode)||l.mode==='机场巴士')query.mode=l.mode;
  if(avoid.includes('地铁'))query.strategy='不坐地铁';
  else if(rules.preferred?.includes('地铁'))query.strategy='地铁优先';
  else if(priority==='少步行'||priority==='少换乘'||priority==='时间优先'||priority==='费用优先')query.strategy=priority;
  if(rules.excluded?.includes('步行'))query.maxWalk=0;
  else if(prefs?.maxWalk!==undefined)query.maxWalk=prefs.maxWalk;
  if(prefs?.maxTransfers!==undefined)query.maxChanges=prefs.maxTransfers;
  return query;
}

function matches(query:TransferQuery,t:TransferResult){
  return !!t.taxi===!!query.taxi&&t.from===query.from&&t.to===query.to&&t.date===query.date&&t.time===query.time&&
    t.fromHotel===query.fromHotel&&t.toHotel===query.toHotel&&t.strategy===query.strategy&&t.mode===query.mode&&t.maxWalk===query.maxWalk&&t.maxChanges===query.maxChanges&&
    String(t.avoid??[])===String(query.avoid??[]);
}

export function clearTransfer(l:PlanLeg,keepTravel=false):PlanLeg{
  if(!l.transfer)return l;
  const {transfer,...leg}=l;
  return {...leg,estimate:leg.estimate===transfer.amount?null:leg.estimate,
    travel:keepTravel?leg.travel:transfer.originalTravel,detail:undefined};
}
// Clear in travel order. Reverting a mapped duration changes downstream
// departure times, even for an otherwise unchanged route.
export function clearStaleTransfers(plan:TripPlan,previous?:TripPlan):TripPlan{
  if(!plan.legs.some(l=>l.transfer))return plan;
  const legs=plan.legs.slice();
  const next={...plan,legs};
  let rows=schedulePlan(next).rows;
  for(const [i,l] of legs.entries()){
    if(!l.transfer)continue;
    const before=previous?.legs[i];
    const edited=before?.transfer===l.transfer&&before.travel!==l.travel;
    if(l.entry||edited||rows[i].stale){
      legs[i]=clearTransfer(l,edited||!!l.entry);
      if(legs[i].travel!==l.travel)rows=schedulePlan(next).rows;
    }else if(l.transfer.amount!==undefined&&l.transfer.amount!==l.estimate)
      legs[i]={...l,transfer:{...l.transfer,amount:undefined}};
  }
  return next;
}

export function mappedLeg(plan:TripPlan,i:number,reply:TravelResponse):TripPlan{
  const l=plan.legs[i];
  if(!reply.transfers?.length||(!localMode(l.mode)&&l.mode!=='打车'))return plan;
  const base=transferFor(plan,i);
  if(!base)return plan;
  const amap=transferFor(plan,i,'高德');
  const t=reply.transfers.find(r=>matches(r.provider==='高德'&&amap?amap:base,r));
  if(!t)return plan;
  const q=base;
  const {provider,checkedAt,walkMeters,maxWalkMeters,changes,modes}=t;
  const mode=t.taxi?'打车':modes?.find(m=>m===l.mode)??modes?.[0]??(t.detail.includes('地铁')?'地铁':'公交');
  const wait=t.taxi?plan.preferences?.taxiWait??0:0;
  const vehicles=t.taxi?Math.max(plan.preferences?.cars??1,Math.ceil(plan.people/4)):undefined;
  const fee=t.fare===null?null:Math.round(t.fare*(vehicles??plan.people)*100)/100;
  const automatic=l.estimate===null||l.transfer?.amount===l.estimate;
  const estimate=automatic?fee:l.estimate;
  const suffix=[vehicles?'按 '+vehicles+' 辆估算':'',wait?'另计候车 '+wait+' 分钟':'',!automatic?'沿用手填费用':''].filter(Boolean).join('，');
  const detail=(suffix?suffix+'。'+t.detail:t.detail).slice(0,260);
  const originalTravel=l.transfer?l.transfer.originalTravel:l.travel;
  const changed:PlanLeg={...l,mode,travel:t.minutes,detail,estimate};
  const next={...plan,legs:plan.legs.map((v,j)=>i===j?changed:v)};
  changed.transfer={key:transferKey(next,i,q.date+'T'+q.time),amount:automatic?estimate:undefined,
    originalTravel,provider,checkedAt,...(t.international&&{international:true as const}),...(t.toll!==undefined&&t.taxi&&{toll:t.toll}),walkMeters,maxWalkMeters,changes,modes,vehicles,wait};
  return next;
}
export function applyTransfers(plan:TripPlan,reply:TravelResponse){
  if(!reply.transfers?.length)return clearStaleTransfers(plan);
  for(const i of plan.legs.keys())plan=mappedLeg(plan,i,reply);
  return clearStaleTransfers(plan);
}
