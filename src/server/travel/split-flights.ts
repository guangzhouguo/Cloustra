import {airportMatch} from '../../shared/trip-airports.js';
import {serviceKey,type ServiceOffer,type SplitTicket,type TravelQuery} from '../../shared/trip-services.js';
import {checkSplit,type CheckedSplit} from '../../shared/trip-split.js';
import {providerResults} from './provider-results.js';

// Bounded search hints only. A gateway never replaces a requested airport.
// Do not introduce an international border on a mainland domestic trip.
export function transferHubs(q:TravelQuery){
  const a=airportMatch(q.from),b=airportMatch(q.to);
  if(!a||!b||a.city===b.city||q.mode!=='飞机')return [];
  const zones=[a.zone,b.zone],has=(s:string)=>zones.includes('Asia/'+s);
  const region=(r:string)=>zones.some(z=>z.startsWith(r+'/'));
  let candidates:string[]=[];
  if(zones.every(z=>z==='Asia/Shanghai'))candidates=['CKG','WUH','XIY','CAN'];
  else if(has('Shanghai')){
    if(has('Tokyo')||has('Seoul'))candidates=['PVG','HKG','PEK'];
    else if(region('Europe')||region('America'))candidates=['PEK','PVG','HKG'];
    else candidates=['CAN','HKG','PVG'];
  }else if(a.zone!==b.zone){
    if(region('Asia')&&region('America'))candidates=['ICN','NRT','SFO'];
    else if(region('Asia')&&region('Europe'))candidates=['DXB','DOH','IST'];
    else if(region('Asia'))candidates=['HKG','SIN','BKK'];
    else if(region('Europe'))candidates=['FRA','AMS','LHR'];
    else if(region('America'))candidates=['DFW','ORD','ATL'];
  }
  return candidates.filter(c=>{
    const hub=airportMatch(c);
    return hub?.airport===c&&hub.city!==a.city&&hub.city!==b.city;
  }).slice(0,2);
}
type Direct=(q:TravelQuery,s:AbortSignal)=>Promise<ServiceOffer[]>;

// Query at most two hubs. For each, check inbound inventory first. Each
// adapter enforces the requested party and currency on both actual flights.
export async function separateFlightTickets(q:TravelQuery,signal:AbortSignal,sources:Direct[],onFailure?:(source:Direct,error:unknown)=>void){
  const hubs=transferHubs(q);
  const found=new Map<string,CheckedSplit>();
  let failed=false;
  const stopped=new Set<Direct>();
  async function load(part:TravelQuery){
    const enabled=sources.filter(fn=>!stopped.has(fn));
    const results=await providerResults(enabled.map(fn=>()=>fn(part,signal)),signal);
    return results.flatMap((r,i)=>{
      if(r.status==='fulfilled')return r.value.filter(o=>o.price!==null&&o.date===part.date);
      // Do not retry an inaccessible provider for any subsequent search leg.
      stopped.add(enabled[i]);failed=true;
      onFailure?.(enabled[i],r.reason);
      return [];
    });
  }
  for(const hub of hubs){
    if(signal.aborted||stopped.size===sources.length)break;
    const starts=await load({...q,to:hub});
    if(!starts.length||signal.aborted)continue;
    // Search the onward flight on the local arrival date. Allow next-day
    // departures when a first flight itself crosses midnight.
    const day=Math.min(...starts.map(o=>o.days));
    const date=new Date(Date.parse(q.date)+day*86400000).toISOString().slice(0,10);
    const ends=await load({...q,from:hub,date});
    for(const first of starts)for(const last of ends){
      const match=checkSplit(q,[first,last]);
      if(!match||match.hub!==hub)continue;
      const key=serviceKey(first)+'/'+serviceKey(last);
      if(match.price<(found.get(key)?.price??Infinity))found.set(key,match);
    }
  }
  const byPrice=(a:CheckedSplit,b:CheckedSplit)=>a.price-b.price||a.minutes-b.minutes;
  const ranked=[...found.values()].sort(byPrice);
  // Preserve later departures even if many early connections are cheaper.
  const departures=new Set<string>(),best:SplitTicket[]=[],other:SplitTicket[]=[];
  for(const {legs} of ranked){
    const key=serviceKey(legs[0]);
    (departures.has(key)?other:best).push(legs);
    departures.add(key);
  }
  return {pairs:[...best,...other].slice(0,36),hubs,failed:failed||signal.aborted};
}
