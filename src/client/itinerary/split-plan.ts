import {schedulePlan,type PlanLeg,type TripPlan} from '../../shared/trip-plan';
import {searchKey,serviceExpired,serviceMinutes,type ServiceOffer,type SplitTicket,type TravelResult} from '../../shared/trip-services';
import {checkSplit,type CheckedSplit} from '../../shared/trip-split';
import {newLeg} from './planning';
import {queryFor} from './service-plans';
import {clearTransfer} from './transfer-plans';
import {permittedOffer} from './travel-rules';

type Preview={draft:TripPlan;split:CheckedSplit;conflict?:never}|{draft?:never;split?:CheckedSplit;conflict:string};

// The quote and the planner must agree on exactly the same two tickets.
// Keep the first departure constraints and the final stay on their own sides
// of the interchange. No manual amount for the former route may move to it.
export function splitPlan(plan:TripPlan,index:number,result:Pick<TravelResult,'query'|'checkedAt'>,
  pair:SplitTicket,now=Date.now()):Preview{
  if(serviceExpired(result,now))return {conflict:'报价已过期，请重新查价'};
  const original=plan.legs[index];
  if(!original||original.entry||original.mode!=='飞机')return {conflict:'这段行程已变更或已关联订单'};
  const before=schedulePlan(plan).rows;
  const q=queryFor(plan,index,before);
  if(!q||searchKey(q)!==searchKey(result.query))return {conflict:'行程条件已改变，请重新查价'};
  const split=checkSplit(q,pair,now);
  if(!split)return {conflict:'该组合无法核实，请重新查价'};
  if(plan.legs.length>=16)return {split,conflict:'行程已达 16 段上限，无法再添加中转'};
  const [first,last]=pair;
  if(plan.preferences?.direct||!permittedOffer(plan,index,first)||!permittedOffer(plan,index,last))
    return {split,conflict:'与出行方式或航班偏好不符'};
  if(original.at&&!original.ticket&&original.at!==first.date+'T'+first.depart)
    return {split,conflict:'与固定出发时间不符'};

  const flight=(offer:ServiceOffer,from:string,to:string,buffer:number):PlanLeg=>({
    ...newLeg(to),mode:'飞机',at:offer.date+'T'+offer.depart,bag:q.bag,travel:serviceMinutes(offer),buffer,
    ticket:{query:{...q,from,to,date:offer.date},checkedAt:result.checkedAt,offer},
  });
  const legs=plan.legs.slice();
  legs.splice(index,1,
    {...flight(first,q.from,split.hub,original.buffer),notBefore:original.notBefore,
      detail:'分开购票，前段延误可能导致后段误机。请核对入境、行李重托和再次值机要求。'},
    {...flight(last,split.hub,original.to,split.buffer),stay:original.stay,
      until:original.until,optional:original.optional});
  const draft={...plan,legs};
  const times=schedulePlan(draft);
  const start=times.rows[index];
  if((start.margin??0)<0)return {split,conflict:'早于可出发时间，预留不足 '+(-start.margin!)+' 分钟'};
  if(index&&start.margin===null&&!original.notBefore)return {split,conflict:'前段到达时间待核，暂不能确认衔接'};
  if(times.rows.slice(index).some(r=>r.stay<0||(r.margin??0)<0||
    r.departAt!==null&&!Number.isFinite(r.departAt)||r.arriveAt!==null&&!Number.isFinite(r.arriveAt)))
    return {split,conflict:'无法衔接后续行程'};
  if((times.left??0)<0)return {split,conflict:'晚于要求的到达时间'};

  for(let i=index+2;i<legs.length;i++){
    const row=times.rows[i],l=legs[i];
    if(l.lodging&&row.arrive&&row.arrive.slice(0,10)!==l.lodging.checkIn)
      return {split,conflict:'抵达日期与住宿日期不符，请先调整入住安排'};
    // Inserting a flight shifts indices, not order identities. Keep the
    // original durations, but drop quotes tied to a changed pickup time.
    if(l.entry||row.depart===before[i-1].depart)continue;
    const next=row.stale?clearTransfer(l,true):l;
    legs[i]={...next,quotes:[],charges:row.stale?undefined:next.charges};
  }
  if(plan.budget!==null&&schedulePlan(draft).subtotal>plan.budget)
    return {split,conflict:'已知全程费用超过预算'};
  return {draft,split};
}
