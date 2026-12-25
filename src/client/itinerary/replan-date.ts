import {requestedDay,shiftStamp} from '../../shared/trip-dates';
import type {SuggestedPlan,TripPlan} from '../../shared/trip-plan';
import type {Draft} from './service-plans';

export function datedOption(option:SuggestedPlan,question:string,today:string):SuggestedPlan{
  const date=requestedDay(question,option.date,today);
  if(date===option.date)return option;
  return {...option,date,deadline:shiftStamp(option.deadline,option.date,date),
    legs:option.legs.map(l=>({...l,at:shiftStamp(l.at,option.date,date),notBefore:l.notBefore&&shiftStamp(l.notBefore,option.date,date),until:l.until&&shiftStamp(l.until,option.date,date)}))};
}

// An old service is never a fixed booking. Preserve user constraints and the
// number of nights in the itinerary, but re-query every unbooked ticket.
export function moveTripDate(p:TripPlan,date:string):TripPlan{
  if(!date||!p.date||p.date===date)return {...p,date};
  return {...p,date,deadline:shiftStamp(p.deadline,p.date,date),legs:p.legs.map(l=>l.entry?l:{
    ...l,ticket:undefined,hotel:undefined,quotes:[],
    notBefore:l.notBefore&&shiftStamp(l.notBefore,p.date,date),until:l.until&&shiftStamp(l.until,p.date,date),
    lodging:l.lodging&&{...l.lodging,checkIn:shiftStamp(l.lodging.checkIn,p.date,date),checkOut:shiftStamp(l.lodging.checkOut,p.date,date)},
    at:l.ticket?'':shiftStamp(l.at,p.date,date),
  })};
}
export function moveDraft({option,draft,flexibleCheckout}:Draft,date:string):Draft{
  const moved=moveTripDate(draft,date);
  return {draft:moved,flexibleCheckout,option:{...option,date,deadline:moved.deadline,
    legs:option.legs.map((l,i)=>({...l,at:moved.legs[i].at}))}};
}
