import {z} from 'zod';
import {charges,chargeItems} from './trip-charges.js';
import {tripPreferences} from './trip-preferences.js';
import {airportMatch,localMinute,localStamp} from './trip-airports.js';
import {hotelChoice,lodging,lodgingKey,hotelTotal,hotelStreet,nightsBetween,withinCap} from './trip-hotels.js';
import type {TripEntry} from './itinerary.js';
import {ticketChoice,serviceMinutes,serviceExpired} from './trip-services.js';
import {tripQuote,bestQuoteTotal} from './trip-quotes.js';

export const modes=['高铁','火车','飞机','自驾','地铁','公交','打车','机场巴士','步行','其他','住宿','门票'] as const;
export type TripMode=typeof modes[number];
const place=z.string().trim().min(1,'请填写起点、途经点和目的地。').max(100);
const date=z.iso.date();
const clock=z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const instant=z.union([z.literal(''),z.string().refine(v=>v.length===16&&v[10]==='T'&&date.safeParse(v.slice(0,10)).success&&clock.safeParse(v.slice(11)).success)]);
const money=z.number().min(0).max(10000000).nullable();
const duration=z.number().int().min(0).max(60*24*31);
const timing={
  origin:place,date,start:clock,deadline:instant,people:z.number().int().min(1).max(99),budget:money,
};
const segment={to:place,detail:z.string().trim().max(260).optional(),mode:z.enum(modes),travel:duration.nullable(),stay:z.number().int().min(0).max(366*1440),buffer:duration,at:instant,notBefore:instant.optional(),until:instant.optional(),bag:z.boolean(),optional:z.boolean().optional()};
const schedule=z.object({...timing,legs:z.array(z.object(segment).strict()).min(1).max(16)}).strict();
export const suggestedPlan=schedule.extend({title:z.string().trim().min(1).max(32),reason:z.string().trim().max(180)});
export type SuggestedPlan=z.infer<typeof suggestedPlan>;
export const planReply=z.object({options:z.array(suggestedPlan).max(3),question:z.string().max(180).optional()}).strict()
  .refine(v=>v.options.length||v.question?.trim());
export const archiveKey=z.string().regex(/^[a-f0-9]{64}$/);
export const planRequest=z.object({mode:z.literal('plan'),planner:z.literal('astra-low').optional(),preferences:tripPreferences.optional(),requestId:z.string().uuid(),archive:archiveKey,today:date,
  question:z.string().trim().min(1).max(1100),base:schedule.optional()}).strict();
// A transfer belongs to one party, departure and pair of stops. An optional
// amount tells an automatic estimate apart from an explicit user override.
const metres=z.number().int().min(0).max(2000000).optional();
const transfer=z.object({
  toll:z.number().nonnegative().max(100000).optional(),international:z.literal(true).optional(),
  key:z.string().max(2048),amount:money.optional(),originalTravel:duration.nullable(),
  provider:z.enum(['高德','百度']).optional(),checkedAt:z.string().datetime().optional(),
  walkMeters:metres,maxWalkMeters:metres,changes:z.number().int().min(0).max(100).optional(),
  modes:z.array(z.enum(['公交','地铁','机场巴士'])).max(3).optional(),
  vehicles:z.number().int().min(1).max(99).optional(),wait:z.number().int().min(0).max(180).optional(),
}).strict();
const leg=z.object({...segment,estimate:money,charges:charges.optional(),pickup:place.optional(),dropoff:place.optional(),transfer:transfer.optional(),ticket:ticketChoice.optional(),lodging:lodging.optional(),hotel:hotelChoice.optional(),entry:z.object({id:z.string().uuid(),updatedAt:z.string().datetime()}).strict().optional(),
  quotes:z.array(tripQuote).max(20).refine(list=>new Set(list.map(q=>q.id)).size===list.length,'请移除重复的报价。')}).strict();
const planFields=z.object({...timing,preferences:tripPreferences.optional(),id:z.string().uuid(),version:z.number().int().min(0).max(2147483646),
  legs:z.array(leg).min(1).max(16)}).strict();
export const tripPlan=planFields.refine(p=>p.legs.every(l=>!l.hotel||validHotel(l,p.people)),'住宿条件已变化，请重新查价。').refine(p=>p.legs.every((l,i)=>!l.ticket||validTicket(p,i)),'请按最新的行程条件重新查询班次。').refine(p=>{
  const links=p.legs.flatMap(l=>l.entry?[l.entry.id]:[]);
  return new Set(links).size===links.length;
},'同一订单记录只能关联一个行程段。');
export type TripPlan=z.infer<typeof planFields>;
export type PlanLeg=TripPlan['legs'][number];

export const ticketMode=(mode:TripMode)=>mode==='火车'||mode==='高铁'||mode==='飞机'?mode:undefined;
export function validTicket(plan:Pick<TripPlan,'legs'|'origin'|'people'>,i:number){
  const leg=plan.legs[i];
  if(!leg.ticket||leg.entry)return false;
  const {offer,query}=leg.ticket;
  // Older plans stored all rail tickets as 高铁, including legs marked 火车.
  return (query.mode===ticketMode(leg.mode)||leg.mode==='火车'&&query.mode==='高铁')&&query.from===(i?plan.legs[i-1].to:plan.origin)&&query.to===leg.to
    &&query.people===plan.people&&query.bag===leg.bag&&offer.date===query.date
    &&leg.at===offer.date+'T'+offer.depart&&leg.travel===serviceMinutes(offer)&&leg.travel>0;
}
export function validHotel(leg:PlanLeg,people:number){
  const h=leg.hotel;
  return !!(leg.mode==='住宿'&&leg.lodging&&h&&!leg.entry&&lodgingKey({...leg.lodging,people})===lodgingKey(h.query)
    &&withinCap(h.query,h.offer));
}
// Only a structured public hotel listing can supply address evidence. A
// user-entered place, an order, a room description or a landmark cannot.
export function transferHotelStreet(leg:PlanLeg|undefined,people:number){
  if(!leg?.hotel||!validHotel(leg,people))return;
  const {offer:o}=leg.hotel;
  const id=o.terms?.propertyId,address=o.terms?.address;
  if(o.kind!=='exact'||!id||!address)return;
  if(o.source==='TourMind'&&o.url.startsWith('https://www.google.com/travel/hotels?')||
    o.source==='Trip.com'&&o.url.startsWith('https://hk.trip.com/hotels/detail/?')&&new URL(o.url).searchParams.get('hotelId')===id)
    return hotelStreet.safeParse(address.normalize('NFKC').replace(/(栋|幢|号楼)\d{1,4}室$/u,'$1')).data;
}
export function transferKey(plan:TripPlan,i:number,depart:string){
  const l=plan.legs[i],prefs=plan.preferences;
  const from=!l.pickup?transferHotelStreet(plan.legs[i-1],plan.people):undefined;
  const to=!l.dropoff&&l.to===plan.legs[i+1]?.to?transferHotelStreet(plan.legs[i+1],plan.people):undefined;
  return JSON.stringify([i?plan.legs[i-1].to:plan.origin,l.to,l.mode,l.bag,depart,plan.people,l.pickup,l.dropoff,
    plan.legs[i-1]?.hotel?.offer.name,plan.legs[i+1]?.hotel?.offer.name,
    prefs?.cars,prefs?.taxiWait,prefs?.largeBags,prefs?.priority,prefs?.maxWalk,prefs?.maxTransfers,
    prefs?.preferred,prefs?.only,prefs?.excluded,prefs?.inbound?.preferred,prefs?.inbound?.only,prefs?.inbound?.excluded,...(from||to?[from,to]:[])]);
}
export function planContext(plan:TripPlan){
  const {origin,date,start,deadline,people,budget}=plan;
  const legs=plan.legs.map(({to,mode,travel,stay,buffer,at,bag,optional,notBefore,until})=>({to,mode,travel,stay,buffer,at,bag,...(notBefore&&{notBefore}),...(until&&{until}),...(optional&&{optional})}));
  return schedule.safeParse({origin,date,start,deadline,people,budget,legs}).data;
}

// Historical orders without station metadata retain their original civil clock.
const minute=(s:string)=>Date.parse(s+':00Z')/60000;

// One through fare for consecutive subway legs. Skip the estimate if either
// part is booked, has its own quote, or involves a stop outside the system.
// https://im.nju.edu.cn/_mediafile/im/_upload/article/files/9e/d3/4fcd1c194871b2d78abe9f993ffe/652a1f07-c306-4e4a-99e7-7d1e0103442c.pdf#page=5
function campusMetro(plan:TripPlan,i:number){
  const a=plan.legs[i],b=plan.legs[i+1];
  return !!a&&!!b&&a.to==='南京南站'&&/^(南京)?禄口(国际)?机场$/.test(i?plan.legs[i-1].to:plan.origin)
    &&/^南京大学[（(]?仙林校区[）)]?$/.test(b.to)&&!a.stay&&!b.at&&b.buffer<=20
    &&[a,b].every(l=>l.mode==='地铁'&&!l.quotes.length&&!l.entry&&l.estimate===null);
}
export function schedulePlan(plan:TripPlan){
  const firstFlight=plan.legs.findIndex(l=>l.mode==='飞机');
  const startZone=firstFlight<0?'Asia/Shanghai':plan.legs[firstFlight].ticket?.offer.fromZone??
    airportMatch(firstFlight?plan.legs[firstFlight-1].to:plan.origin)?.zone??'Asia/Shanghai';
  let zone=startZone;
  const startMinute=localMinute(plan.date+'T'+plan.start,startZone);
  let next:number|null=Number.isFinite(startMinute)?startMinute:null;
  const stamp=(m:number|null,z:string)=>m===null?'':localStamp(m,z);
  const rows=plan.legs.map((item,i)=>{
    const from=i?plan.legs[i-1].to:plan.origin;
    const flight=item.mode==='飞机',offer=item.ticket?.offer;
    const fromZone=flight?offer?.fromZone??airportMatch(from)?.zone??zone:zone;
    const toZone=flight?offer?.toZone??airportMatch(item.to)?.zone??fromZone:fromZone;
    zone=toZone;
    const floor=item.notBefore?localMinute(item.notBefore,fromZone):null;
    const ready=next===null?null:next+item.buffer;
    const earliest=ready===null?floor:floor===null?ready:Math.max(ready,floor);
    const at=item.at?localMinute(item.at,fromZone):earliest;
    const wait=item.mode==='打车'&&!item.entry?plan.preferences?.taxiWait??0:0;
    const end=at===null||item.travel===null?null:at+item.travel+wait;
    const margin=earliest!==null&&at!==null&&item.at?at-earliest:null;
    next=item.until?localMinute(item.until,toZone):end===null?null:end+item.stay;
    const stay=next!==null&&end!==null?next-end:item.stay;
    const checked=item.entry?undefined:bestQuoteTotal(item.quotes,item.mode==='飞机'&&item.bag);
    const price=item.ticket&&validTicket(plan,i)&&!serviceExpired(item.ticket)?item.ticket.offer.price:null;
    const hotel=item.hotel&&validHotel(item,plan.people)&&!serviceExpired(item.hotel)?item.hotel:undefined;
    const room=hotel?hotelTotal(hotel.query,hotel.offer):null;
    const reference=checked===undefined&&price!==null;
    const metro=campusMetro(plan,i)?'through':campusMetro(plan,i-1)?'included':undefined;
    const depart=stamp(at,fromZone);
    const transfer=item.transfer;
    const stale=!!transfer&&(transfer.key!==transferKey(plan,i,depart)||
      (!!transfer.checkedAt&&serviceExpired({checkedAt:transfer.checkedAt})));
    const automatic=!!transfer&&transfer.amount!==undefined&&transfer.amount===item.estimate;
    const estimate=automatic&&stale?null:item.estimate;
    const baseCost=checked??room??(reference?Math.round(price!*plan.people*100)/100:metro==='through'?12*plan.people:metro?0:
      estimate??(item.mode==='步行'?0:null));
    const mapped=automatic&&!stale&&estimate!==null&&checked===undefined;
    const estimated=checked===undefined&&!item.entry&&(reference?!!item.ticket?.offer.foreign:room===null||hotel?.offer.kind==='reference');
    const extras=chargeItems(plan,i,reference,checked===undefined&&room!==null,mapped);
    const cost=baseCost===null?null:Math.round((baseCost+extras.added)*100)/100;
    return {from,depart,mapped,estimated,stale,wait,extras,baseCost,arrive:stamp(end,toZone),leave:stamp(next,toZone),margin,cost,reference,metro,
      fromZone,toZone,departAt:at,arriveAt:end,stay,room:checked===undefined?room:null};
  });
  const last=rows.at(-1)!;
  const arrival=last.arrive;
  const left=plan.deadline&&arrival?localMinute(plan.deadline,zone)-last.arriveAt!:null;
  const warnings=rows.flatMap((r,i)=>{
    const result:string[]=[];
    if(r.margin!==null&&r.margin<0)result.push('第 '+(i+1)+' 段衔接少 '+(-r.margin)+' 分钟');
    if(r.stay<0)result.push('第 '+(i+1)+' 段抵达晚于预定离开时间');
    if((r.departAt!==null&&!Number.isFinite(r.departAt))||(r.arriveAt!==null&&!Number.isFinite(r.arriveAt)))
      result.push('第 '+(i+1)+' 段当地时间无效，请核对夏令时');
    const stay=plan.legs[i].lodging;
    if(stay&&stay.maxNight!==null&&r.room!==null&&r.cost!==null&&r.cost>stay.maxNight*stay.rooms*nightsBetween(stay.checkIn,stay.checkOut)+.005)
      result.push('第 '+(i+1)+' 段含附加费用后超过每间每晚房价上限。');
    if(stay&&stay.checkOut<=stay.checkIn)result.push('第 '+(i+1)+' 段退房应晚于入住，请调整日期');
    if(stay&&r.arrive&&r.arrive.slice(0,10)!==stay.checkIn)result.push('第 '+(i+1)+' 段入住日期与到达日期不同，请确认留房');
    return result;
  });
  const night=(s:string)=>s&&(s.slice(11)>='22:30'||s.slice(11)<'06:00');
  if(rows.some((r,i)=>['地铁','公交','机场巴士'].includes(plan.legs[i].mode)&&(night(r.depart)||night(r.arrive))))
    warnings.push('夜间接驳需核实首末班车，可改选白天的班次或打车。');
  if(plan.start&&plan.date&&!Number.isFinite(startMinute))warnings.push('出发地的当地时间无效，请核对夏令时或日期。');
  if(left!==null&&left<0)warnings.push('预计迟到 '+(-left)+' 分钟');
  const total=(subset:typeof rows)=>subset.reduce((sum,row)=>sum+Math.round((row.cost??0)*100),0)/100;
  const subtotal=total(rows);
  const baseSum=(subset:typeof rows)=>subset.reduce((sum,r)=>sum+Math.round((r.baseCost??0)*100),0)/100;
  const mapCost=baseSum(rows.filter((r,i)=>r.mapped&&!plan.legs[i].transfer?.international));
  const estimated=baseSum(rows.filter(r=>r.estimated));
  const quoted=baseSum(rows.filter(r=>!r.estimated));
  const added=rows.reduce((sum,r)=>sum+Math.round(r.extras.added*100),0)/100;
  const unconfirmed=rows.reduce((sum,r)=>sum+r.extras.unconfirmed,0);
  let walkMeters:number|null=0,changes=0,aboard=false;
  for(const [i,leg] of plan.legs.entries()){
    const t=rows[i].stale?undefined:leg.transfer;
    if(walkMeters!==null){
      if(t?.walkMeters!==undefined)walkMeters+=t.walkMeters;
      else if(['步行','地铁','公交','机场巴士'].includes(leg.mode))walkMeters=null;
    }
    if(leg.mode!=='步行'){
      const ride=leg.mode!=='住宿'&&leg.mode!=='门票'&&leg.mode!=='其他';
      if(ride)changes+=(aboard?1:0)+(t?.changes??0);
      aboard=ride;
    }
    if(leg.stay||leg.until)aboard=false;
  }
  const over=plan.budget!==null&&subtotal>plan.budget;
  if(over)warnings.push('已知费用超预算 ¥'+Number((subtotal-plan.budget!).toFixed(2)));
  const elapsed=arrival&&Number.isFinite(startMinute)&&rows.every(r=>Number.isFinite(r.stay))?last.arriveAt!-startMinute:null;
  const transitMinutes=elapsed===null?null:Math.max(0,elapsed-rows.slice(0,-1).reduce((total,r)=>total+Math.max(r.stay,0),0));
  return {rows,arrival,elapsed,transitMinutes,left,warnings,subtotal,estimated,quoted,mapCost,added,unconfirmed,walkMeters,changes,reference:mapCost>0||rows.some(r=>r.reference||r.room!==null),missing:rows.filter(r=>r.cost===null).length,unknown:rows.some(r=>!r.arrive)};
}
export function orderTimes(entry:TripEntry){
  const at=entry.start&&entry.time?entry.start+'T'+entry.time:'';
  const endTime=entry.booking?.endTime;
  const minutes=at&&endTime?minute((entry.end||entry.start)+'T'+endTime)-minute(at):null;
  return {at,travel:minutes!==null&&minutes>0&&minutes<=44640?minutes:null};
}
export function routePair(plan:TripPlan,i:number){
  return [i?plan.legs[i-1].to:plan.origin,plan.legs[i].to,plan.legs[i].mode].map(v=>v.trim()).join('\n');
}
export function planTitle(p:{origin:string;legs:{to:string}[]}){
  return [p.origin,...p.legs.map(l=>l.to)].filter((v,i,a)=>!i||v!==a[i-1]).join(' → ');
}
