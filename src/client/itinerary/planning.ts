import type {TripEntry} from '../../shared/itinerary';
import {hotelLabel} from '../../shared/trip-hotels';
import {categoryOf,groupableTrip} from '../../shared/trip-history';
import {orderTimes,routePair,schedulePlan,type PlanLeg,type SuggestedPlan,type TripPlan} from '../../shared/trip-plan';

export function newLeg(to=''):PlanLeg{
  return {to,mode:'高铁',travel:null,buffer:0,at:'',stay:0,bag:false,estimate:null,quotes:[]};
}
export function blankPlan(date:string):TripPlan{
  return {id:crypto.randomUUID(),version:0,date,start:'08:00',origin:'',people:1,budget:null,deadline:'',legs:[newLeg()]};
}
export function fromOrder(e:TripEntry):TripPlan{
  const plan=blankPlan(e.start);
  const pair=[e.location,e.title].map(v=>v.split(/\s*(?:→|->|至|—|–|\s-\s)\s*/)).find(parts=>parts.length===2&&parts.every(Boolean));
  const [origin,to]=pair??['',e.location||e.title];
  const mode=categoryOf(e),times=orderTimes(e);
  return {...plan,origin:origin.slice(0,100),start:e.time||plan.start,
    legs:[{...newLeg(to.slice(0,100)),...times,mode:mode==='机票'?'飞机':mode==='住宿'?'住宿':mode==='门票与活动'?'门票':mode==='火车'?'高铁':'其他',
      entry:{id:e.id,updatedAt:e.updatedAt}}]};
}
export function suggestPlan(base:TripPlan,option:SuggestedPlan):TripPlan|undefined{
  const {origin,date,start,deadline,budget,people,legs}=option;
  const next={...base,origin,date,start,deadline,budget,people,legs:legs.map(l=>({...newLeg(),...l}))};
  let cursor=0;
  for(const stop of base.legs.slice(0,-1)){
    if(stop.optional||!stop.to.trim())continue;
    const pos=next.legs.findIndex((l,i)=>i>=cursor&&l.to.trim()===stop.to.trim());
    if(pos<0)return;
    next.legs[pos].optional=false;
    cursor=pos+1;
  }
  // Only transfer a link if exactly one new segment matches both ends and mode.
  for(const [i,old] of base.legs.entries()){
    if(!old.entry)continue;
    const hits=next.legs.filter((_,j)=>routePair(next,j)===routePair(base,i));
    if(hits.length!==1||hits[0].entry||people!==base.people)return;
    Object.assign(hits[0],{...old,stay:hits[0].stay});
  }
  const before=schedulePlan(base).rows,after=schedulePlan(next).rows;
  for(const [i,leg] of next.legs.entries()){
    if(leg.entry)continue;
    const old=base.legs[i];
    if(old&&sameSegment(base,next,i,before[i].depart,after[i].depart)){
      // A model suggestion has no verified transfer, even for identical stops.
      if(!old.transfer||old.transfer.amount===undefined)leg.estimate=old.estimate;
      leg.pickup=old.pickup;
      leg.dropoff=old.dropoff;
      leg.quotes=old.quotes;
    }
  }
  return next;
}
function sameSegment(prior:TripPlan,next:TripPlan,i:number,before:string,after:string){
  const old=prior.legs[i],leg=next.legs[i];
  return old&&prior.date===next.date&&prior.people===next.people&&routePair(prior,i)===routePair(next,i)
    &&before===after&&old.travel===leg.travel&&old.at===leg.at
    &&(!['住宿','门票'].includes(leg.mode)||old.stay===leg.stay);
}
export function carryQuotes(next:TripPlan,prior?:TripPlan){
  if(!prior)return next;
  const before=schedulePlan(prior).rows,after=schedulePlan(next).rows;
  return {...next,legs:next.legs.map((leg,i)=>{
    const old=prior.legs[i];
    const same=old&&sameSegment(prior,next,i,before[i].depart,after[i].depart)
      &&leg.ticket?.offer.number===old.ticket?.offer.number;
    return {...leg,quotes:same?old.quotes:[]};
  })};
}
export function attachOrder(leg:PlanLeg,entry:TripEntry):PlanLeg{
  const times=orderTimes(entry);
  return {...leg,entry:{id:entry.id,updatedAt:entry.updatedAt},at:times.at||leg.at,travel:times.travel??leg.travel};
}
export function possibleOrders(plan:TripPlan,index:number,entries:TripEntry[]){
  const leg=plan.legs[index],row=schedulePlan(plan).rows[index];
  const date=leg.lodging?.checkIn||leg.ticket?.query.date||row.depart.slice(0,10)||plan.date;
  const used=new Set(plan.legs.flatMap(l=>l.entry?[l.entry.id]:[]));
  const property=(name:string)=>hotelLabel(name).replace(/\s+/gu,'').toLowerCase();
  const service=(value:string)=>value.normalize('NFKC').toUpperCase().replace(/\s+/gu,'');
  const normalized=(v:string)=>v.replace(/\s|机场|车站|站|市/g,'').toLowerCase();
  const from=normalized(row.from),to=normalized(plan.legs[index].to);
  if(!from||!to)return [];
  return entries.filter(e=>{
    if(e.start!==date||!groupableTrip(e)||used.has(e.id))return false;
    const category=categoryOf(e);
    if(leg.mode==='住宿'){
      if(category!=='住宿'||leg.lodging&&e.end&&leg.lodging.checkOut!==e.end)return false;
      // A generic stop such as “市区酒店” should not conceal an existing
      // reservation at the actual selected branch. Preserve all qualifiers.
      if(leg.hotel)return [e.title,e.location,e.booking?.sourceTitle,e.booking?.webTitle].some(v=>
        !!v&&property(v)===property(leg.hotel!.offer.name));
    }else if(category==='住宿')return false;
    if(leg.ticket){
      const {offer}=leg.ticket;
      if(e.time&&e.time!==offer.depart)return false;
      if(['机票','火车'].includes(category)&&category!==(leg.mode==='飞机'?'机票':'火车'))return false;
      if(e.booking?.service){
        if(service(e.booking.service)!==service(offer.number))return false;
        if(e.time&&category===(leg.mode==='飞机'?'机票':'火车'))return true;
      }
    }
    const text=normalized(e.title+' '+e.location);
    return text.includes(to)&&(text.indexOf(from)>=0&&text.indexOf(from)<text.lastIndexOf(to)||category==='住宿');
  });
}
