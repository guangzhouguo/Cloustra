import {comparisonKeys,hotelId,itineraryId,poorAlternative,similarity,tripScope} from './strategy-comparison';
import {comfortFactors,strategyOptions,type Strategy} from './strategy-options';
import {schedulePlan,ticketMode,validHotel,validTicket,type PlanLeg,type SuggestedPlan,type TripPlan} from '../../shared/trip-plan';
import {isUpcoming,searchKey,serviceKey,serviceMinutes,serviceExpired,type ServiceOffer,type TravelQuery,type TravelResponse,type TravelResult,type TransferQuery} from '../../shared/trip-services';
import {lodgingKey,nightsBetween,type HotelResult,type HotelOffer} from '../../shared/trip-hotels';
import {localStamp} from '../../shared/trip-airports';
import {addHotels,alignStays,hotelGroup,rankedHotels,setHotel} from './stays';
import {carryQuotes} from './planning';
import type {TravelPriority} from '../../shared/trip-preferences';
import {chargeItems,chargeScope,fareVariantKey} from '../../shared/trip-charges';
import {applyTransfers,clearStaleTransfers,clearTransfer,mappedLeg,transferFor} from './transfer-plans';
import {permittedOffer,preferenceConflict,preferenceNotes,preferencePenalty} from './travel-rules';
export {applyTransfers,transferFor,preferenceConflict};

export type Draft={splitAt?:number[];option:SuggestedPlan;draft:TripPlan;flexibleCheckout?:boolean;flexibleStart?:boolean;autoStays?:number[];accept?:(p:TripPlan)=>boolean};
export type Choice=Draft&{label:string;notes:string[];adjusted?:boolean;strategies?:Strategy[];excluded?:{infeasible:number;detours:number}};
export const transferModes=['步行','地铁','打车','公交','自驾','机场巴士'];
export function describeRoute(p:TripPlan,title='原路线'):Draft{
  const {origin,date,start,deadline,people,budget}=p;
  const legs=p.legs.map(({to,mode,travel,stay,buffer,at,bag,optional})=>({to,mode,travel,stay,buffer,at,bag,optional}));
  return {draft:p,option:{title,reason:'保留现有途经点和已关联订单，在可用班次中比较。',origin,date,start,deadline,people,budget,legs}};
}
// Never leave a previously selected service or its fixed time on a different route.
export function clearIncompatible(plan:TripPlan,previous:TripPlan){
  return clearStaleTransfers({...plan,legs:plan.legs.map((leg,i)=>{
    if(leg.charges&&(leg.entry||leg.charges.scope!==chargeScope(plan,i)))leg={...leg,charges:undefined};
    if(leg.lodging&&(leg.mode!=='住宿'||leg.entry||previous.legs[i]&&leg.to!==previous.legs[i].to))return {...leg,hotel:undefined,lodging:undefined,until:undefined};
    if(leg.hotel&&(!validHotel(leg,plan.people)||plan.date!==previous.date||leg.to!==previous.legs[i]?.to))
      return {...leg,hotel:undefined};
    const prior=previous.legs[i];
    if(prior&&(leg.pickup||leg.dropoff)){
      const moved=(i?plan.legs[i-1].to:plan.origin)!==(i?previous.legs[i-1]?.to:previous.origin);
      if(moved||leg.to!==prior.to||!['打车','公交','地铁','机场巴士'].includes(leg.mode))
        leg={...leg,pickup:undefined,dropoff:undefined};
    }
    if(!leg.ticket){
      if(!leg.entry&&prior&&leg.detail&&leg.detail===prior.detail&&(leg.to!==prior.to||leg.mode!==prior.mode||
          (i?plan.legs[i-1].to:plan.origin)!==(i?previous.legs[i-1]?.to:previous.origin)))
        return {...leg,detail:undefined};
      return leg;
    }
    if(plan.date===previous.date&&validTicket(plan,i))return leg;
    const o=leg.ticket.offer;
    return {...leg,ticket:undefined,at:!leg.entry&&leg.at===o.date+'T'+o.depart?'':leg.at,
      travel:!leg.entry&&leg.travel===serviceMinutes(o)?null:leg.travel};
  })},previous);
}
export function queryFor(p:TripPlan,i:number,existing?:ReturnType<typeof schedulePlan>['rows']):TravelQuery|undefined{
  const leg=p.legs[i],mode=ticketMode(leg.mode);
  if(!mode||leg.entry)return;
  const rows=existing??schedulePlan(p).rows,r=rows[i];
  const date=r.depart.slice(0,10)||leg.notBefore?.slice(0,10)||rows.slice(0,i).reverse().find(r=>r.leave)?.leave.slice(0,10)||p.date;
  if(!date||!r.from.trim()||!leg.to.trim())return;
  return {from:r.from.trim(),to:leg.to.trim(),date,mode,people:p.people,bag:leg.bag};
}
export function queriesFor(routes:Draft[],maps:boolean,limit=6,provider?:TransferQuery['provider']){
  const unique=new Map<string,TravelQuery>(),local=new Map<string,TransferQuery>();
  for(const {draft} of routes){
    const rows=schedulePlan(draft).rows;
    draft.legs.forEach((_,i)=>{
      const q=queryFor(draft,i,rows);
      if(q&&!unique.has(searchKey(q)))unique.set(searchKey(q),q);
      const t=maps&&transferFor(draft,i,provider,rows[i]);
      if(t)local.set(JSON.stringify(t),t);
    });
  }
  return {queries:[...unique.values()].slice(0,limit),transfers:[...local.values()].slice(0,limit)};
}

// The first search is based on estimated travel time. The actual arrival and
// transfer buffer may put the next service on another day. Stay inside the
// search budget and never substitute yesterday's timetable.
export function connectionQueries(choices:Choice[],searched:TravelQuery[],today:string){
  const used=new Set(searched.map(searchKey));
  const extra=new Map<string,TravelQuery>();
  for(const {draft} of choices){
    for(let i=1;i<draft.legs.length&&extra.size<6;i++){
      if(draft.legs[i].ticket||!draft.legs.slice(0,i).some(l=>l.ticket||l.transfer))continue;
      const q=queryFor(draft,i);
      if(q&&isUpcoming(q,today)&&!used.has(searchKey(q)))extra.set(searchKey(q),q);
    }
  }
  return [...extra.values()];
}

function prepared(leg:PlanLeg,from:string,prior?:PlanLeg):PlanLeg{
  if(leg.entry)return leg;
  // Legacy plans classified airport transfers as "other". Use the published NJU
  // connection only for matching endpoints, never for an unknown address.
  const next={...leg};
  if(next.mode==='住宿'||next.mode==='门票')next.travel??=0;
  if(next.travel===null&&!ticketMode(next.mode)){
    next.travel=next.mode==='步行'?20:60;
    next.detail=('接驳时长暂按 '+next.travel+' 分钟估算，请核实。'+(next.detail??'')).slice(0,260);
  }
  if(prior?.mode==='飞机'&&leg.mode==='飞机'&&!leg.buffer&&!prior.stay){
    next.buffer=120;
  }
  if(prior?.mode==='飞机'&&!ticketMode(leg.mode)){
    next.buffer=Math.max(leg.buffer,Math.max(0,(prior.bag?40:25)-prior.stay));
  }
  if(!['其他','地铁','公交'].includes(leg.mode))return next;
  if(/^(南京)?禄口(国际)?机场$/.test(from)&&leg.to==='南京南站')
    return {...next,mode:'地铁',travel:45,detail:'南京大学交通指引 · 禄口机场站乘 S1 号线往南京南站方向，到南京南站下车。'};
  if(from==='南京南站'&&/^南京大学[（(]?仙林校区[）)]?$/.test(leg.to))
    return {...next,mode:'地铁',travel:75,detail:'南京大学交通指引 · 乘 3 号线往林场方向，到大行宫换 2 号线往经天路方向，在南大仙林校区站下车。校内步行另计。'};
  return next;
}
export function prepareRoute(plan:TripPlan){
  const legs=plan.legs.map((l,i)=>{
    const next=prepared(clearTransfer(l),i?plan.legs[i-1].to:plan.origin,plan.legs[i-1]);
    if(!l.entry&&l.mode==='住宿'&&l.to==='酒店'&&i&&plan.legs[i-1].to.includes('酒店'))next.to=plan.legs[i-1].to;
    if(!l.entry&&l.hotel)next.hotel=undefined;
    if(!next.ticket||next.entry)return next;
    return {...next,ticket:undefined,at:''};
  });
  return {...plan,legs};
}
// For read-only comparisons, preserve the scheduled pickup and onward
// travel times even when a previous map price or transfer key has expired.
export function attachOffer(plan:TripPlan,i:number,query:TravelQuery,checkedAt:string,offer:ServiceOffer):TripPlan{
  return {...plan,legs:plan.legs.map((l,j)=>i!==j?l:{...l,at:offer.date+'T'+offer.depart,
    travel:serviceMinutes(offer),ticket:{offer,checkedAt,query},quotes:l.ticket&&serviceKey(l.ticket.offer)===serviceKey(offer)?l.quotes:[]})};
}
export function withOffer(plan:TripPlan,i:number,query:TravelQuery,checkedAt:string,offer:ServiceOffer):TripPlan{
  const next=clearStaleTransfers(attachOffer(plan,i,query,checkedAt,offer));
  return plan.legs.some(l=>l.quotes.length)?carryQuotes(next,plan):next;
}
export function usableOffers(plan:TripPlan,i:number,reply:TravelResponse){
  const rows=schedulePlan(plan).rows;
  const q=queryFor(plan,i,rows);
  if(!q)return;
  const match=reply.results.find(r=>searchKey(r.query)===searchKey(q));
  if(!match)return;
  const leg=plan.legs[i];
  const row=rows[i];
  const earliest=leg.at&&!leg.ticket?leg.at:row.depart;
  const offers=match.offers.filter(o=>o.date===q.date&&serviceMinutes(o)>0&&permittedOffer(plan,i,o)&&
    (leg.at&&!leg.ticket?o.date+'T'+o.depart===leg.at:o.date+'T'+o.depart>=earliest));
  return {...match,query:q,offers};
}
const byPrice=(a:ServiceOffer,b:ServiceOffer)=>(a.price??Infinity)-(b.price??Infinity)||a.days-b.days||a.arrive.localeCompare(b.arrive);
const arrival=(a:ServiceOffer,b:ServiceOffer)=>a.days-b.days||a.arrive.localeCompare(b.arrive)||byPrice(a,b);

// A middle-priced departure can be the only affordable one that connects.
// Score its next scheduled stop before pruning. A fixed service determines
// its own arrival, so all prefixes reaching it share this lookahead.
function onwardFare(seed:TripPlan,i:number,reply:TravelResponse){
  const j=seed.legs.findIndex((l,k)=>k>i&&(!!ticketMode(l.mode)||!!l.at||!!l.until));
  if(j<0&&!seed.deadline)return;
  const cache=new Map<ServiceOffer,number>();
  const services=new Map<string,ServiceOffer[]>();
  return (offer:ServiceOffer,result:Pick<TravelResult,'query'|'checkedAt'>)=>{
    if(cache.has(offer))return cache.get(offer)!;
    let plan=attachOffer(seed,i,result.query,result.checkedAt,offer);
    const end=j<0?plan.legs.length:j;
    if(reply.transfers?.length)for(let k=i+1;k<end;k++)plan=mappedLeg(plan,k,reply);
    const {rows,left}=schedulePlan(plan);
    const stop=plan.legs[j];
    let fare=0;
    if(j<0?(left??0)<0:(rows[j].margin??0)<0||rows[j].stay<0)fare=Infinity;
    else if(stop&&!stop.entry&&ticketMode(stop.mode)){
      const q=queryFor(plan,j,rows);
      if(!q)return Infinity;
      const key=searchKey(q);
      if(!services.has(key)){
        const onward=reply.results.find(r=>searchKey(r.query)===key);
        const pool=onward&&!serviceExpired(onward)?onward.offers:[];
        services.set(key,pool.filter(o=>o.price!==null&&o.date===q.date&&serviceMinutes(o)>0&&
          permittedOffer(plan,j,o)).sort(byPrice));
      }
      const earliest=rows[j].depart;
      const ticket=services.get(key)!.find(o=>stop.at?o.date+'T'+o.depart===stop.at:o.date+'T'+o.depart>=earliest);
      fare=ticket?.price??Infinity;
    }
    cache.set(offer,fare);
    return fare;
  };
}
type Path={plan:TripPlan;notes:string[]};
// A busy corridor can have ten departures in a few minutes. Do not let
// the first eight consume all the alternatives at a uniform fare.
function laterWindows(pool:ServiceOffer[]){
  const windows:ServiceOffer[]=[];
  let next=0;
  for(const o of [...pool].sort((a,b)=>a.depart.localeCompare(b.depart)||arrival(a,b))){
    const minute=Number(o.depart.slice(0,2))*60+Number(o.depart.slice(3));
    if(minute<next)continue;
    windows.push(o);
    if(windows.length===3)break;
    next=minute+30;
  }
  return windows;
}

// Keep a genuine time/price compromise even on crowded routes where
// neither the first eight nor the cheapest eight departures contain it.
// Only compare offers with the same outstanding charges.
function middleFare(pool:ServiceOffer[],amounts:Map<ServiceOffer,{pending:number;known:number}>){
  if(pool.length<=8)return [];
  const complete=Math.min(...pool.map(o=>amounts.get(o)!.pending));
  const candidates=pool.filter(o=>o.price!==null&&amounts.get(o)!.pending===complete);
  if(candidates.length<3)return [];
  const cost=(o:ServiceOffer)=>amounts.get(o)!.known;
  const time=(o:ServiceOffer)=>o.days*1440+Number(o.arrive.slice(0,2))*60+Number(o.arrive.slice(3));
  const fast=candidates.reduce((a,b)=>time(a)===time(b)?cost(a)<cost(b)?a:b:time(a)<time(b)?a:b);
  const cheap=candidates.reduce((a,b)=>cost(a)===cost(b)?time(a)<time(b)?a:b:cost(a)<cost(b)?a:b);
  const minutes=time(cheap)-time(fast),premium=cost(fast)-cost(cheap);
  if(minutes<=0||premium<=0)return [];
  const distance=(o:ServiceOffer)=>Math.hypot((time(o)-time(fast))/minutes,(cost(o)-cost(cheap))/premium);
  return candidates.filter(o=>cost(o)<cost(fast)&&time(o)<time(cheap))
    .sort((a,b)=>distance(a)-distance(b)||arrival(a,b)).slice(0,2);
}

function buildPaths(seed:TripPlan,reply:TravelResponse,flexibleStart=false,flexibleCheckout=false,splitAt?:number[]){
  let paths:Path[]=[{plan:seed,notes:[]}];
  const first=seed.legs.findIndex(l=>ticketMode(l.mode));
  const hotel=seed.legs.findLastIndex(l=>l.mode==='住宿');
  const inbound=hotel<0?-1:seed.legs.findIndex((l,i)=>i>hotel&&ticketMode(l.mode));
  for(let i=0;i<seed.legs.length;i++){
    const leg=seed.legs[i];
    if(leg.entry)continue;
    if(!ticketMode(leg.mode)){
      // A slower first-mile ride can make the earliest train unreachable.
      // Apply the returned local duration before building the next ticket pool.
      if(reply.transfers?.length)paths=paths.map(p=>({...p,plan:mappedLeg(p.plan,i,reply)}));
      continue;
    }
    // The two sellers quoted this specific pair. Do not mix a leg with
    // another ticket in the beam or turn an expired pair into a live price.
    if(splitAt?.some(j=>i===j||i===j+1)){
      if(!leg.ticket||serviceExpired(leg.ticket)||!validTicket(seed,i))return [];
      continue;
    }
    const next:Path[]=[];
    const onward=onwardFare(seed,i,reply);
    const amounts=new Map<ServiceOffer,{pending:number;known:number}>();
    for(const p of paths){
      const result=usableOffers(p.plan,i,reply);
      const all=result?.offers??[];
      const priced=all.filter(o=>o.price!==null);
      // Never splice the tax or bag allowance from one seller onto another
      // seller's base price. Prefer a complete offer for the same flight.
      // With a budget retain the cheapest in each completeness tier until
      // the whole-trip cost can be checked, then deduplicate itineraries.
      const best=new Map<string,ServiceOffer>();
      for(const o of priced.length?priced:all){
        if(!amounts.has(o)){
          const extra=result&&leg.mode==='飞机'&&o.price!==null?
            chargeItems(attachOffer(p.plan,i,result.query,result.checkedAt,o),i,true,false,false):undefined;
          amounts.set(o,{pending:extra?.unconfirmed??0,known:(o.price??Infinity)*seed.people+(extra?.added??0)});
        }
        const rate=amounts.get(o)!;
        const key=serviceKey(o)+(seed.budget===null?'':'/'+rate.pending);
        const previous=best.get(key),old=previous&&amounts.get(previous);
        const confirmed=leg.mode!=='飞机'&&previous&&/起价|席别待核/u.test(previous.seat)&&!/起价|席别待核/u.test(o.seat);
        if(!old||rate.pending<old.pending||rate.pending===old.pending&&
          (rate.known<old.known||rate.known===old.known&&confirmed))best.set(key,o);
      }
      const pool=[...best.values()];
      const middle=middleFare(pool,amounts);
      const windows=i===first&&pool.length>8?laterWindows(pool):[];
      const quickest=[...pool].sort(arrival).slice(0,8),cheapest=[...pool].sort(byPrice).slice(0,8);
      // A late but short flight can win once an early placeholder pickup
      // moves forward. Also retain tax-inclusive quotes in a field of teaser prices.
      const short=(flexibleStart&&i===first||flexibleCheckout&&i===inbound)?
        [...pool].sort((a,b)=>serviceMinutes(a)-serviceMinutes(b)||arrival(a,b)).slice(0,3):[];
      const inclusive=leg.mode==='飞机'?pool.filter(o=>o.price!==null).sort((a,b)=>
        amounts.get(a)!.pending-amounts.get(b)!.pending||amounts.get(a)!.known-amounts.get(b)!.known||arrival(a,b)).slice(0,3):[];
      // A daylight service can be neither the first nor the least expensive.
      const daytime=pool.filter(o=>o.days===0&&o.depart>='06:00'&&o.arrive<'23:00')
        .sort((a,b)=>serviceMinutes(a)-serviceMinutes(b)||arrival(a,b)).slice(0,3);
      const connecting=onward&&result&&pool.length>8?pool.map(o=>({o,cost:(o.price??Infinity)+onward(o,result)}))
        .filter(v=>Number.isFinite(v.cost)).sort((a,b)=>a.cost-b.cost||arrival(a.o,b.o)).slice(0,3).map(v=>v.o):[];
      for(const offer of new Set([...quickest,...cheapest,...connecting,...daytime,...short,...inclusive,...middle,...windows])){
        if(!result)continue;
        const plan=withOffer(p.plan,i,result.query,result.checkedAt,offer);
        next.push({plan,notes:p.notes});
      }
      if(!pool.length){
        const q=queryFor(p.plan,i);
        const raw=reply.results.find(r=>q&&searchKey(r.query)===searchKey(q))?.offers;
        const count=raw?.length;
        // A genuinely empty search can keep a visibly unpriced timetable.
        // Never turn a known forbidden departure into a suggested itinerary.
        if(raw?.length&&raw.every(o=>!permittedOffer(p.plan,i,o)))continue;
        const why=!q?'前段到达时间未定，无法确定查询日期':!result?'未获得 '+q.date+' 的查询结果':
          !count?result.notices.join(' ')||'票务网站没有返回可核实的当日班次':
          leg.at?'没有与固定出发时间 '+leg.at.slice(11)+' 一致的班次，可在下方换班':
          '已查到 '+count+' 条记录，均早于可出发时间 '+schedulePlan(p.plan).rows[i].depart.slice(11);
        next.push({plan:p.plan,notes:[...p.notes,'第 '+(i+1)+' 段 · '+why]});
      }
    }
    // Keep the beam bounded, with room for connections that avoid a red-eye or long wait.
    if(next.length>20){
      const scored=next.map(p=>{
        const t=schedulePlan(p.plan),ticket=p.plan.legs[i].ticket;
        const fare=onward&&ticket?onward(ticket.offer,ticket):0;
        // Ignore time spent at the destination, as in schedulePlan. A later
        // departure may save more door-to-door time than the earliest arrival.
        const slice=t.rows.slice(0,i+1);
        const risk=p.notes.length*3+slice.filter(r=>(r.margin??0)<0||r.stay<0).length;
        const slack=(k:number)=>Math.max(0,(slice[k]?.margin??0)-30);
        const shift=flexibleStart?slack(first):0;
        const checkout=flexibleCheckout&&hotel>=0?slice[hotel]?.leave?.slice(11):'';
        const room=checkout?Math.max(0,720-Number(checkout.slice(0,2))*60-Number(checkout.slice(3))):0;
        const duration=(slice[i].arriveAt??Infinity)-(slice[0].departAt??0)-shift-Math.min(slack(inbound),room)-
          slice.slice(0,-1).reduce((sum,r)=>sum+Math.max(0,r.stay),0);
        return {p,t,risk,duration,cost:t.subtotal+fare*seed.people,effort:comfortFactors(p.plan,t).effort};
      });
      const lowest=Math.min(...scored.map(v=>v.cost)),shortest=Math.min(...scored.map(v=>v.duration));
      const delta=(v:typeof scored[number])=>Math.hypot((v.cost-lowest)/Math.max(1,lowest),(v.duration-shortest)/Math.max(60,shortest));
      const balanced=Number.isFinite(lowest+shortest)?scored.sort((a,b)=>a.risk-b.risk||delta(a)-delta(b)).slice(0,2):[];
      const best=scored.sort((a,b)=>a.risk-b.risk||a.t.rows[i].arrive.localeCompare(b.t.rows[i].arrive)).slice(0,10);
      const cheap=scored.sort((a,b)=>a.risk-b.risk||a.cost-b.cost||a.t.subtotal-b.t.subtotal).slice(0,10);
      const clear=scored.sort((a,b)=>a.risk-b.risk||a.t.unconfirmed-b.t.unconfirmed||a.cost-b.cost).slice(0,3);
      const restful=scored.sort((a,b)=>a.risk-b.risk||a.effort-b.effort||a.duration-b.duration||a.cost-b.cost).slice(0,4);
      const fast=scored.sort((a,b)=>a.risk-b.risk||a.duration-b.duration||a.cost-b.cost).slice(0,4);
      paths=[...new Set([...best.slice(0,3),...cheap.slice(0,4),...clear,...restful,...fast,...balanced,...best,...cheap].map(v=>v.p))].slice(0,20);
    }else paths=next;
  }
  return paths;
}

// A flexible search starts early to find flights. Move the actual departure
// forward after ticket selection, leaving the check-in buffer plus 30 min.
// A fixed start, a linked order or an exact pickup is never rescheduled.
export function fitStart(p:TripPlan){
  const i=p.legs.findIndex(l=>!!ticketMode(l.mode));
  if(i<0||!p.legs[i].ticket||p.version||p.legs.slice(0,i+1).some(l=>l.entry||l.notBefore||l.until||l.pickup||l.dropoff||
    l.quotes.length)||p.legs.slice(0,i).some(l=>l.at||l.stay||l.travel===null))return p;
  const {rows}=schedulePlan(p),slack=(rows[i].margin??0)-30;
  if(slack<=0||rows[0].departAt===null)return p;
  // At an airport/station origin the first departure is itself fixed to
  // the ticket. Its margin is already included in departAt.
  const stamp=localStamp(rows[0].departAt-p.legs[0].buffer-(rows[0].margin??0)+slack,rows[0].fromZone);
  return stamp.startsWith(p.date+'T')?{...p,start:stamp.slice(11)}:p;
}

// Only synthesized round trips have flexible checkout. Move departure from
// the hotel forward to fit the flight, leaving an extra half hour and keeping
// the original checkout day. Never shift a user-set time or an imported stay.
export function fitCheckout(p:TripPlan):TripPlan{
  const i=p.legs.findLastIndex(l=>l.mode==='住宿');
  const stay=p.legs[i],j=p.legs.findIndex((l,k)=>k>i&&!!l.ticket);
  if(!stay?.until||stay.entry||j<i+2||p.legs.slice(i+1,j).some(l=>l.entry||l.at||l.notBefore||l.until||l.stay||
    l.quotes.length||!['打车','地铁','公交','机场巴士','步行'].includes(l.mode)))return p;
  const {rows}=schedulePlan(p);
  const slack=(rows[j].margin??0)-30;
  if(slack<=0||rows[i+1].departAt===null)return p;
  const time=localStamp(rows[i+1].departAt!-p.legs[i+1].buffer+slack,rows[i].toZone);
  const noon=stay.until.slice(0,10)+'T12:00';
  if(!time||stay.until>=noon)return p;
  return {...p,legs:p.legs.map((l,j)=>i===j?{...l,until:time>noon?noon:time}:l)};
}

function measure(draft:TripPlan,notes:string[]){
  const t=schedulePlan(draft);
  const tickets=draft.legs.filter(l=>!l.entry&&ticketMode(l.mode));
  const unpriced=tickets.filter(l=>!l.ticket||l.ticket.offer.price===null||serviceExpired(l.ticket)).length;
  const unscheduled=tickets.filter(l=>!l.ticket).length;
  const rooms=draft.legs.filter((l,i)=>l.mode==='住宿'&&t.rows[i].cost===null).length;
  const conflict=(t.left??0)<0||t.rows.some((r,i)=>{
    const stay=draft.legs[i].lodging;
    return (r.margin??0)<0||r.stay<0||!!stay&&stay.maxNight!==null&&r.room!==null&&r.cost!==null&&
      r.cost>stay.maxNight*stay.rooms*nightsBetween(stay.checkIn,stay.checkOut)+.005;
  })||
    (draft.budget!==null&&t.subtotal>draft.budget);
  const feasible=!conflict&&!unscheduled&&!t.unknown;
  const risk=unscheduled*12+unpriced*3+rooms*4+t.warnings.length*5+Number(t.unknown)*4+Number(notes.length>0);
  const duration=t.transitMinutes??Number.MAX_SAFE_INTEGER;
  const cost=t.missing===draft.legs.length?Infinity:t.subtotal;
  const preference=preferencePenalty(draft);
  // One pre-06:00 service carries the same planning penalty as another
  // transfer. Count local departures, not the time at the destination.
  const early=tickets.filter(l=>l.ticket&&l.ticket.offer.depart<'06:00').length;
  const {effort,directMinutes}=comfortFactors(draft,t);
  const comfort=effort+(t.walkMeters??0)/60;
  const changesKnown=draft.legs.every(l=>!['公交','地铁','机场巴士'].includes(l.mode)||l.transfer?.changes!==undefined);
  const comparable=feasible&&t.transitMinutes!==null&&!t.warnings.length&&!t.rows.some(r=>r.stale)&&
    !tickets.some(l=>l.ticket&&serviceExpired(l.ticket));
  const full=comparable&&!t.missing&&!draft.legs.some(l=>l.hotel&&(l.hotel.offer.kind==='reference'||serviceExpired(l.hotel)));
  return {t,unpriced,effort,directMinutes,risk,duration,cost,...comparisonKeys(draft,t),preference,comfort,feasible,changesKnown,early,comparable,full};
}

// A pickup or fee edit changes the comparison without changing the order
// or identity of the cards. Do not reuse the original search's winners.
export function visibleStrategies(choices:Choice[]):Strategy[][]{
  const scores=choices.map(c=>({...measure(c.draft,c.notes),draft:c.draft}));
  const usable=scores.filter(s=>s.comparable&&!preferenceConflict(s.draft)&&
    s.draft.legs.every((l,i)=>(!l.ticket||validTicket(s.draft,i))&&
      (!l.hotel||validHotel(l,s.draft.people)&&!serviceExpired(l.hotel))));
  const labels=strategyOptions(usable,tripScope);
  return scores.map(s=>labels.get(s)??[]);
}

// A strength is a strict advantage within the displayed options. Don't give a
// superlative for ties, missing prices, different room counts or party sizes.
export function choiceStrengths(choices:Choice[]):string[][]{
  const labels=choices.map(():string[]=>[]);
  if(choices.length<2||new Set(choices.map(c=>tripScope(c.draft))).size!==1)return labels;
  const scores=choices.map(c=>measure(c.draft,c.notes));
  if(!scores.every(s=>s.comparable))return labels;
  const highlight=(label:string,metric:(s:typeof scores[number])=>number)=>{
    const values=scores.map(metric),best=Math.min(...values);
    const i=values.indexOf(best);
    if(i===values.lastIndexOf(best)&&labels[i].length<2)labels[i].push(label);
  };
  if(scores.every(s=>s.full&&!s.t.unconfirmed))highlight('参考总价最低',s=>s.cost);
  highlight('用时最短',s=>s.duration);
  if(scores.every(s=>s.changesKnown))highlight('换乘最少',s=>s.t.changes);
  if(scores.every(s=>s.t.walkMeters!==null))highlight('步行最少',s=>s.t.walkMeters!);
  if(scores.some(s=>!s.early)&&choices.every(c=>c.draft.legs.some(l=>l.ticket)&&
    !c.draft.legs.some(l=>l.entry&&ticketMode(l.mode))))highlight('无凌晨班次',s=>s.early);
  return labels;
}

export type Priority=TravelPriority;
export function comparePlans(routes:Draft[],reply:TravelResponse,priority:Priority=routes[0]?.draft.preferences?.priority??'综合推荐',
  options:{candidates?:boolean}={}):Choice[]{
  const distinct=new Map<string,Ranked>();
  const staysToCompare:{draft:TripPlan;route:number;notes:string[]}[]=[];
  // Do not validate the same hotel inventory for every ticket combination.
  // Discard this cache with this pass, including on a new price response.
  const inventory=new Map<HotelResult,Map<string,HotelOffer[]>>();
  const rank=(group:HotelResult,to='')=>{
    if(!inventory.has(group))inventory.set(group,new Map());
    const properties=inventory.get(group)!;
    if(!properties.has(to))properties.set(to,rankedHotels(group,to));
    return properties.get(to)!;
  };
  function include(draft:TripPlan,route:number,notes:string[]){
    const {option,accept,flexibleCheckout,flexibleStart,autoStays}=routes[route];
    if(preferenceConflict(draft)||(!options.candidates&&accept&&!accept(draft)))return;
    const key=itineraryId(draft),old=distinct.get(key);
    const next={option,draft,flexibleCheckout,flexibleStart,autoStays,notes,route,...measure(draft,notes)};
    // An airport code and its long name can share a flight but differ in
    // whether a map query matched. Never discard the resolved version.
    if(old&&(Number(old.feasible)-Number(next.feasible)||next.risk-old.risk||
        next.t.missing-old.t.missing||Number(old.full)-Number(next.full)||next.t.unconfirmed-old.t.unconfirmed||
        (old.gaps===next.gaps?next.cost-old.cost:0)||next.duration-old.duration)>=0)return;
    distinct.set(key,next);
  }
  for(const [route,{draft,flexibleCheckout,flexibleStart,autoStays}] of routes.entries()){
    if(preferenceConflict(draft))continue;
    // Resolve a selected hotel's name before valuing the rides on either side.
    const initial=reply.transfers?.length&&draft.legs.some(l=>l.lodging)?addHotels(draft,reply,rank).plan:draft;
    for(const {plan:raw,notes} of buildPaths(initial,reply,flexibleStart,flexibleCheckout,routes[route].splitAt)){
      const timed=flexibleStart?fitStart(raw):raw;
      const aligned=alignStays(flexibleCheckout?fitCheckout(timed):timed,autoStays);
      const seed=addHotels(aligned,reply,rank);
      const all=[...seed.notes,...notes];
      const plan=applyTransfers(seed.plan,reply);
      if(plan.legs.some(l=>l.hotel&&!l.entry))staysToCompare.push({draft:plan,route,notes:all});
      include(plan,route,all);
    }
  }
  // Keep comparable hotels when local travel may change the cheapest overall
  // route. Never substitute an unconfirmed nightly teaser for a whole stay.
  if(new Set([...distinct.values()].filter(s=>s.feasible).map(s=>s.shape)).size<3||options.candidates||reply.transfers?.length||routes.some(r=>r.accept)){
    for(const {draft,route,notes} of staysToCompare){
      const stays=draft.legs.flatMap((l,i)=>l.hotel&&!l.entry?[i]:[]);
      if(stays.length!==1)continue;
      const i=stays[0],selected=draft.legs[i].hotel!,group=hotelGroup(draft,i,reply);
      if(!group)continue;
      const names=new Set([hotelId(selected.offer.name)]);
      for(const alt of rank(group,draft.legs[i].to)){
        const name=hotelId(alt.name);
        if(alt.kind!==selected.offer.kind||names.has(name))continue;
        names.add(name);
        const plan=applyTransfers(clearStaleTransfers(setHotel(draft,i,group,alt)),reply);
        include(plan,route,notes);
        if(names.size===3)break;
      }
    }
  }
  return pick([...distinct.values()],priority,options.candidates?9:3);
}

type Ranked=Draft&{notes:string[];route:number}&ReturnType<typeof measure>;
function pick(scored:Ranked[],priority:Priority,limit=3):Choice[]{
  const chosen:Ranked[]=[];
  const excluded={infeasible:0,detours:0};
  // Keep diagnostic candidates available during repricing. Once a viable
  // itinerary exists, never fill the final slots with known violations.
  if(limit===3&&scored.some(s=>s.feasible)){
    const count=scored.length;
    scored=scored.filter(s=>s.feasible);
    excluded.infeasible=count-scored.length;
  }
  const floors=new Map<string,{cost:number;time:number}>();
  const cohort=(s:Ranked)=>s.feasible+'|'+s.risk+'|'+s.scope+'|'+s.gaps;
  for(const s of scored){
    const floor=floors.get(cohort(s));
    floors.set(cohort(s),{cost:Math.min(floor?.cost??Infinity,s.cost),time:Math.min(floor?.time??Infinity,s.duration)});
  }
  const like=(a:Ranked,b:Ranked)=>a.scope===b.scope&&a.gaps===b.gaps;
  const cost=(a:Ranked,b:Ranked)=>like(a,b)?a.cost-b.cost:0;
  const fastest=(a:Ranked,b:Ranked)=>a.duration-b.duration||cost(a,b);
  const cheapest=(a:Ranked,b:Ranked)=>a.t.missing-b.t.missing||a.t.unconfirmed-b.t.unconfirmed||cost(a,b)||fastest(a,b);
  const balance=(s:Ranked)=>{
    const floor=floors.get(cohort(s))!;
    return (Number.isFinite(s.cost)?(s.cost-floor.cost)/Math.max(1,floor.cost):1)+
      (s.duration-floor.time)/Math.max(60,floor.time);
  };
  const balanced=(a:Ranked,b:Ranked)=>(like(a,b)?balance(a)-balance(b):0)||fastest(a,b);
  const scenic=(r:Ranked)=>Number(/沿途|观景|风景|风光|景观|观光|沿海/.test(r.option.reason+r.option.title+r.draft.legs.map(l=>l.detail).join('')));
  const ranks:Record<Priority,typeof balanced>={
    综合推荐:balanced,费用优先:cheapest,时间优先:fastest,
    少换乘:(a,b)=>Number(b.changesKnown)-Number(a.changesKnown)||a.t.changes-b.t.changes||balanced(a,b),
    少步行:(a,b)=>(a.t.walkMeters??Infinity)-(b.t.walkMeters??Infinity)||balanced(a,b),
    舒适优先:(a,b)=>Number(b.changesKnown)-Number(a.changesKnown)||a.effort-b.effort||(a.t.walkMeters!==null&&b.t.walkMeters!==null?a.comfort-b.comfort:0)||fastest(a,b),
    风景优先:(a,b)=>scenic(b)-scenic(a)||balanced(a,b),
  };
  const others=priority==='费用优先'?[fastest,balanced]:priority==='时间优先'?[cheapest,balanced]:[cheapest,fastest];
  const priorities=[ranks[priority],...others];
  // Keep the three objectives through map repricing as well as the final
  // selection. Existing preferences still determine the first card.
  const goals=strategyOptions(scored,tripScope);
  const reserve=new Set(['综合推荐','费用优先','时间优先','舒适优先'].includes(priority)?goals.keys():[]);
  const preferred=priority==='费用优先'?'价格优先':priority;
  for(let i=0;i<limit&&scored.length;i++){
    const rank=priorities[i%3];
    if(limit===3&&i>0&&chosen[0].feasible){
      const count=scored.length;
      scored=scored.filter(s=>reserve.has(s)||chosen.every(v=>!poorAlternative(s,v)));
      excluded.detours+=count-scored.length;
      if(!scored.length)break;
    }
    const overlap=new Map(scored.map(s=>[s,similarity(s,chosen)]));
    // A genuinely cheaper or faster departure wins its slot even when it
    // shares a route with the recommendation. Compare like-for-like costs.
    const improves=(s:Ranked)=>chosen.length>0&&chosen.every(v=>rank===fastest?s.t.missing<=v.t.missing&&s.duration<v.duration:
      like(s,v)&&(rank===cheapest?s.cost<v.cost:rank===balanced&&balance(s)<balance(v)));
    const first=(s:Ranked)=>i===0&&goals.get(s)?.some(g=>g===preferred)?1:0;
    scored.sort((a,b)=>first(b)-first(a)||Number(b.feasible)-Number(a.feasible)||a.risk-b.risk||
      (limit-i===reserve.size?Number(reserve.has(b))-Number(reserve.has(a)):0)||
      // Prefer complete prices for the first pair and every cost-first slot.
      // Otherwise allow a distinct route with a missing ride as the third alternative.
      (limit===3&&(i<2||priority==='费用优先')?Number(a.t.missing>0)-Number(b.t.missing>0):0)||
      (priority==='费用优先'||priority==='综合推荐'&&i===0?Number(a.startingRoom)-Number(b.startingRoom):0)||
      (priority==='费用优先'?a.t.unconfirmed-b.t.unconfirmed:0)||
      Number(improves(b))-Number(improves(a))||(improves(a)?rank(a,b):0)||
      overlap.get(a)!-overlap.get(b)!||a.t.missing-b.t.missing||
      a.preference-b.preference||rank(a,b)||a.effort-b.effort);
    const selected=scored.shift()!;
    reserve.delete(selected);
    chosen.push(selected);
  }
  return chosen.map(({draft,option,flexibleCheckout,flexibleStart,autoStays,notes,risk,cost,duration,gaps,t},i)=>{
    const prev=chosen.slice(0,i);
    const comparable=prev.filter(c=>c.gaps===gaps&&tripScope(c.draft)===tripScope(draft)&&
      (t.missing||c.full&&chosen[i].full));
    let label:string=priority;
    if(risk)label='需核对';
    else if(i){
      if(comparable.length&&cost<Math.min(...comparable.map(s=>s.cost)))
        label=t.missing||t.unconfirmed||comparable.some(s=>s.t.unconfirmed)?'已知费用较低':'总费用较低';
      else if(prev.every(c=>c.scope===chosen[i].scope&&duration<c.duration))label='用时较短';
      else if(chosen[i].changesKnown&&prev.every(c=>c.changesKnown&&t.changes<c.t.changes))label='换乘较少';
      else if(t.walkMeters!==null&&prev.every(c=>c.t.walkMeters!==null&&t.walkMeters!<c.t.walkMeters))label='步行较少';
      else if(draft.legs.some(l=>l.hotel&&prev.every(c=>!c.draft.legs.some(v=>v.hotel?.offer.name===l.hotel?.offer.name))))label='不同住宿';
      else if(!t.unconfirmed&&comparable.some(c=>!c.t.unconfirmed&&Number.isFinite(cost)&&cost===c.cost))label='同价 · 另一时段';
      else label=prev.some(c=>c.route===chosen[i].route)?'另一时段':'备选路线';
    }else if(priority==='费用优先'&&(t.missing||t.unconfirmed))label='费用待核';
    else if(priority==='少步行'&&t.walkMeters===null)label='步行待核';
    else if(priority==='风景优先'&&!scenic(chosen[i]))label='综合推荐';
    const strategies=goals.get(chosen[i]);
    return {label,draft,option,flexibleCheckout,flexibleStart,autoStays,...(strategies&&{strategies}),
      ...(chosen.length<3&&(excluded.infeasible||excluded.detours)?{excluded}:{}),notes:[...new Set([...notes,...preferenceNotes(draft)])]};
  });
}
export function rerank(choices:Choice[],priority:Priority='综合推荐'){
  const result=pick(choices.filter(c=>!preferenceConflict(c.draft)).map((c,route)=>({...c,route,...measure(c.draft,c.notes)})),priority);
  return result.map(c=>choices.some(v=>v.adjusted&&v.draft===c.draft)?{...c,adjusted:true,label:'已调整'}:c);
}

// Re-price an explicitly selected departure / hotel from this response only.
// An old offer is an identity hint, never a source of availability or price.
export function reselectChoice(previous:Choice,seed:Draft,market:TravelResponse,choices:Choice[],ranking:Priority){
  const fares=previous.draft.legs.flatMap(l=>l.ticket?[l.ticket]:[]);
  const stays=previous.draft.legs.flatMap(l=>l.hotel?[l.hotel]:[]);
  const sameService=(a:ServiceOffer,b:ServiceOffer)=>serviceKey(a)===serviceKey(b)&&fareVariantKey(a)===fareVariantKey(b);
  const group:TravelResponse={
    ...market,
    results:market.results.map(r=>{
      const booked=fares.filter(t=>searchKey(t.query)===searchKey(r.query));
      return booked.length?{...r,offers:r.offers.filter(o=>booked.some(t=>sameService(t.offer,o)))}:r;
    }),
    hotels:market.hotels?.map(r=>{
      const booked=stays.filter(h=>lodgingKey(h.query)===lodgingKey(r.query));
      return booked.length?{...r,offers:r.offers.filter(o=>booked.some(h=>h.offer.name===o.name&&h.offer.source===o.source&&h.offer.kind===o.kind))}:r;
    }),
  };
  const retained=comparePlans([seed],group,ranking).find(c=>previous.draft.legs.every((leg,i)=>{
    const next=c.draft.legs[i];
    return (!leg.ticket||next.ticket&&!serviceExpired(next.ticket)&&sameService(leg.ticket.offer,next.ticket.offer)&&
      (leg.ticket.offer.price===null||next.ticket.offer.price!==null))&&
      (!leg.hotel||next.hotel&&!serviceExpired(next.hotel)&&leg.hotel.offer.name===next.hotel.offer.name&&leg.hotel.offer.source===next.hotel.offer.source);
  }));
  if(!retained)return;
  const id=itineraryId(retained.draft);
  return [{...retained,adjusted:true,label:'已调整'},...choices.filter(c=>itineraryId(c.draft)!==id)].slice(0,3);
}
