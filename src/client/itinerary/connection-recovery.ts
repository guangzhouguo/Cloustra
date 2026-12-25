import {airportMatch} from '../../shared/trip-airports';
import {schedulePlan,type TripPlan} from '../../shared/trip-plan';
import {searchKey,serviceExpired,type TravelQuery,type TravelResponse,type TravelResult} from '../../shared/trip-services';
import {describeRoute,queryFor,type Draft} from './service-plans';
import {applyTransfers} from './transfer-plans';
import {routeProblem} from './route-recovery';
import {compareTickets} from './quote-comparison';

// Only a new, flexible flight request may add a stop. Manual lookups, edits,
// linked orders and flights already part of a transfer keep their endpoints.
function eligible(p:TripPlan,i:number){
  const l=p.legs[i];
  return !p.version&&!p.preferences?.direct&&l.mode==='飞机'&&!l.ticket&&!l.at&&!l.entry&&
    !l.quotes.length&&!l.charges&&l.estimate===null&&
    !(p.legs[i-1]?.mode==='飞机'&&!p.legs[i-1].stay)&&!(p.legs[i+1]?.mode==='飞机'&&!l.stay);
}
// A published fare cannot prevent recovery if every validated departure
// conflicts with a pickup, check-in buffer or onward connection.
export function needsConnection(plan:TripPlan,index:number,result:TravelResult){
  if(!result.offers.some(o=>o.price!==null))return true;
  const priced=compareTickets(plan,index,result).filter(g=>!g.split&&g.offers.some(o=>o.price!==null));
  return priced.length>0&&priced.every(g=>g.conflict);
}

export function connectionRequests(routes:Draft[],market:TravelResponse,question:string){
  const pending=new Map<string,TravelQuery>();
  const text=question.normalize('NFKC').replace(/\s+/gu,'');
  if(/直飞|直达|不(?:要|能|接受|允许|想)?(?:中转|转机|换乘|经停|分开|分段)|保留|不改|指定|仅限|必须经|途经|途径|经由|经停|联程票|同一张票/u.test(text))return [];
  for(const {draft:p,accept} of routes){
    if(accept||p.legs.some(l=>l.entry))continue;
    for(const i of p.legs.keys()){
      if(!eligible(p,i))continue;
      const q=queryFor(p,i);
      if(!q||!airportMatch(q.from)||!airportMatch(q.to))continue;
      const key=searchKey(q),r=market.results.find(item=>searchKey(item.query)===key);
      if(!r||serviceExpired(r)||r.providers?.length&&r.providers.every(v=>v.failed))continue;
      if(!needsConnection(applyTransfers(p,market),i,r))continue;
      pending.set(key,q);
      if(pending.size===2)return [...pending.values()];
    }
  }
  return [...pending.values()];
}

function feasible(p:TripPlan){
  const t=schedulePlan(p);
  return !t.unknown&&!routeProblem(p,t)&&!t.rows.some((r,i)=>p.legs[i].lodging&&r.arrive.slice(0,10)!==p.legs[i].lodging!.checkIn);
}

// Keep a bounded set of genuinely different pairs, without turning their sum
// into a through fare. A whole-ticket result stays in its original market.
export function recoverConnections(routes:Draft[],market:TravelResponse,responses:TravelResult[]){
  const matches=new Map<string,TravelResult>();
  for(const r of responses){
    if(r.query.mode!=='飞机'||serviceExpired(r))continue;
    const key=searchKey(r.query);
    const original=market.results.find(item=>searchKey(item.query)===key);
    if(!original||serviceExpired(original))continue;
    matches.set(key,r);
  }
  const through=new Map<string,TravelResult>(),extra:Draft[]=[];
  for(const route of routes){
    if(route.accept||route.draft.legs.some(l=>l.entry))continue;
    const initial=applyTransfers(route.draft,market);
    let paths:Draft[]=[{...route,draft:initial}];
    for(let i=0;i<initial.legs.length;i++){
      if(!eligible(initial,i))continue;
      const candidates:{path:Draft;price:number;minutes:number;hub:string}[]=[];
      for(const path of paths){
        const index=i+(path.splitAt?.length??0);
        const q=queryFor(path.draft,index);
        if(!q)continue;
        const key=searchKey(q),r=matches.get(key);
        if(!r)continue;
        const original=market.results.find(v=>searchKey(v.query)===key)!;
        if(!needsConnection(path.draft,index,original))continue;
        const options=compareTickets(path.draft,index,r).filter(v=>!v.conflict);
        const offers=options.flatMap(v=>v.split?[]:v.offers.filter(o=>o.price!==null));
        if(offers.length){
          const seen=through.get(key)?.offers??[];
          through.set(key,{...r,offers:[...new Set([...seen,...offers])]});
          continue;
        }
        for(const option of options){
          const {splitDraft:draft,split}=option;
          if(!draft||!split)continue;
          const splitAt=[...path.splitAt??[],index];
          const expanded=describeRoute(draft,'分开购票 · 经 '+split.hub);
          expanded.option.reason='中转段需分开购票，前段延误可能导致后段误机。请核对入境、行李重托和再次值机要求。';
          const next={...path,...expanded,splitAt,accept:feasible,autoStays:path.autoStays?.map(j=>j>index?j+1:j)};
          const t=schedulePlan(draft);
          candidates.push({path:next,price:t.subtotal,minutes:t.transitMinutes??split.minutes,hub:split.hub});
        }
      }
      if(!candidates.length)continue;
      const cheap=candidates.sort((a,b)=>a.price-b.price||a.minutes-b.minutes);
      const fast=[...cheap].sort((a,b)=>a.minutes-b.minutes);
      const hubs=new Map<string,Draft>();
      for(const v of cheap)if(!hubs.has(v.hub))hubs.set(v.hub,v.path);
      paths=[...new Set([cheap[0].path,fast[0].path,...hubs.values(),...cheap.map(v=>v.path)])].slice(0,6);
    }
    extra.push(...paths.filter(p=>p.splitAt?.length));
    if(extra.length>=12)break;
  }
  return {routes:extra.slice(0,12),market:{...market,results:market.results.map(r=>{
    const via=through.get(searchKey(r.query));
    if(!via)return r;
    // A second draft may have a different departure window for the same
    // airports. Retain its direct departures without extending offer validity.
    return r.offers.some(o=>o.price!==null)?{...r,checkedAt:Date.parse(r.checkedAt)<Date.parse(via.checkedAt)?r.checkedAt:via.checkedAt,
      offers:[...r.offers,...via.offers],notices:[...new Set([...r.notices,...via.notices])]}:via;
  })},through:through.size};
}
