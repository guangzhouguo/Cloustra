import {schedulePlan,validHotel,type PlanLeg,type TripPlan} from '../../shared/trip-plan';
import {pinProblem} from '../../shared/trip-map-pin';
import type {TransferQuery} from '../../shared/trip-services';
import {clearTransfer,hotelAddress,transferFor} from './transfer-plans';

const local=(leg:PlanLeg)=>['打车','公交','地铁','机场巴士'].includes(leg.mode);
// Sharing must never displace a chosen stop, booking, manual price or time.
export function canShareStop(leg:PlanLeg|undefined,field:'pickup'|'dropoff'){
  return !!leg&&local(leg)&&!leg[field]&&!leg.entry&&!leg.at&&!leg.ticket&&!leg.charges&&
    !leg.quotes.length&&(leg.estimate===null||leg.transfer?.amount===leg.estimate);
}

export function canShareCheckout(plan:TripPlan,i:number){
  const arrival=plan.legs[i],stay=plan.legs[i+1],departure=plan.legs[i+2];
  // Use the same strict adjacency as transferFor and setHotel. A repeated
  // city, branch name or a later stay at this hotel is not enough.
  return !!arrival&&!arrival.entry&&local(arrival)&&!!stay&&stay.to===arrival.to&&
    validHotel(stay,plan.people)&&!!hotelAddress(stay)&&canShareStop(departure,'pickup');
}

// Called after the first lookup succeeds. Build a fresh query from the
// revised timeline, with the departure's own mode, buffer and destination.
export function checkoutTransfer(plan:TripPlan,i:number,dropoff:string|undefined,provider:TransferQuery['provider']){
  if(!provider||!dropoff?.trim()||dropoff.length>100||pinProblem(dropoff,provider==='高德')||
    !canShareCheckout(plan,i)||plan.legs[i].dropoff!==dropoff)return;
  const j=i+2,leg=plan.legs[j],stay=plan.legs[i+1];
  const departure={...clearTransfer(leg),pickup:dropoff,travel:null,estimate:null,detail:undefined};
  const next={...plan,legs:plan.legs.map((l,k)=>k===j?departure:l)};
  const {rows}=schedulePlan(next);
  const back=transferFor(next,j,provider,rows[j]);
  if(!back||back.from!==dropoff||back.date!==stay.lodging?.checkOut||rows[i+1].stay<0)return;
  return {next,j,back};
}
