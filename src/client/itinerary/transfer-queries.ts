import {exactForeignFare,foreignTransfer} from '../../shared/foreign-rides';
import {pinProblem} from '../../shared/trip-map-pin';
import {airportTerminal} from '../../shared/trip-airports';
import {cityHubQuery,cityStopReason,stopCity} from '../../shared/trip-stop-city';
import {apiPost} from '../api';
import type {TransferQuery,TravelResponse} from '../../shared/trip-services';
import type {Itinerary} from '../../shared/itinerary';

export function transferId(q:TransferQuery){
  return JSON.stringify([q.from,q.to,q.date,q.time,q.taxi??false,q.mode,q.strategy,q.avoid,q.maxWalk,q.maxChanges,q.provider,...(q.fromHotel||q.toHotel?[q.fromHotel,q.toHotel]:[])]);
}

// A previous edit can shift the same day's time. Only location suggestions
// may survive a time shift. Never reuse a fare from another time or direction.
export function transferIssue(reply:TravelResponse,q:TransferQuery,mapped:boolean,checkout?:TransferQuery){
  const issues=reply.transferIssues??[];
  const id=transferId(q);
  const issue=issues.find(v=>transferId(v.query)===id)??(mapped?undefined:
    issues.find(v=>!v.blocked&&v.endpoint&&v.candidates?.length&&transferId({...v.query,time:q.time})===id));
  if(!issue||issue.blocked||issue.endpoint!=='to'||issue.candidates?.length||!checkout||
    !q.provider||q.provider!==checkout.provider||q.to!==checkout.from)return issue;
  // The selected hotel's checkout lookup sometimes has the only branch
  // suggestions. The user still needs to choose one before any requery.
  const reverse=issues.find(v=>v.endpoint==='from'&&!v.blocked&&v.candidates?.length&&transferId(v.query)===transferId(checkout));
  return reverse?{...issue,candidates:reverse.candidates!.slice(0,3)}:issue;
}
// The outbound batch usually completes before the return date is known.
// Keep only public station names for this planning run, never a request,
// coordinates, personal address, transfer time or price.
const hubsByRun=new WeakMap<AbortSignal,Map<string,string[]>>();
function hubKey(data:Itinerary,q:TransferQuery){
  if(q.provider!=='高德'||q.provider!==data.mapProvider)return;
  const endpoint=stopCity(q.from)?'from':'to',city=stopCity(q[endpoint]);
  if(!city||![city,city+'市'].includes(q[endpoint].trim()))return;
  const other=endpoint==='from'?q.to:q.from;
  const hub=cityHubQuery(city,other);
  if(!hub)return;
  return {endpoint,city,key:JSON.stringify([data.archive,data.access,q.provider,city,hub.airport,airportTerminal(other),
    hub.exclude,q.taxi??false,q.mode])} as const;
}
function rememberHubs(data:Itinerary,signal:AbortSignal,requests:TransferQuery[],response:TravelResponse){
  for(const issue of response.transferIssues??[]){
    const labels=issue.candidates;
    if(issue.blocked||!labels?.length||labels.length>3||!requests.some(q=>transferId(q)===transferId(issue.query)))continue;
    const hub=hubKey(data,issue.query);
    if(!hub||hub.endpoint!==issue.endpoint||!labels.every(s=>s.startsWith(hub.city)&&
      /^[\p{Script=Han}A-Za-z0-9·() -]{2,60}(?:站|\(地铁站\))$/u.test(s)&&!/[0-9]{7}/u.test(s)))continue;
    if(!hubsByRun.has(signal)){
      hubsByRun.set(signal,new Map());
      signal.addEventListener('abort',()=>hubsByRun.delete(signal),{once:true});
    }
    hubsByRun.get(signal)!.set(hub.key,[...labels]);
  }
}
// Only explicit consent for the displayed provider may enable this function.
// Limit the number of batches and preserve the successful legs on partial failures.
export async function fetchTransfers(data:Itinerary,queries:TransferQuery[],signal:AbortSignal,refresh=false,compareDidi=false):Promise<TravelResponse>{
  const reply:TravelResponse={results:[],transfers:[],transferIssues:[]};
  if(!data.archive||!data.serviceSearch)return reply;
  // An exact local tariff needs only the conversion table. Never send an
  // unapproved address, even to the host's map route handler.
  if(queries.every(q=>!q.provider)&&data.travelCosts){
    const matches=queries.flatMap(q=>{
      const match=exactForeignFare(q);
      return match?[{q,match}]:[];
    });
    const currencies=[...new Set(matches.map(({match})=>match.currency))];
    if(!currencies.length)return reply;
    const response=await apiPost<TravelResponse>('/api/itinerary/services',{archive:data.archive,queries:[],currencies},9000,signal)
      .catch(():TravelResponse=>({results:[]}));
    signal.throwIfAborted();
    for(const {q,match} of matches){
      const rate=response.rates?.find(r=>r.currency===match.currency&&Number.isFinite(r.rate)&&r.rate>0);
      if(rate)reply.transfers!.push(foreignTransfer(q,match,rate));
      else reply.transferIssues!.push({query:q,reason:'暂无可用汇率，未计入小计。'});
    }
    return reply;
  }
  if(!data.mapSearch||!data.mapProvider)return reply;
  signal.throwIfAborted();
  if(refresh)hubsByRun.delete(signal);
  const pins=data.mapProvider==='高德'&&data.amapPins===true;
  const unique=[...new Map(queries.filter(q=>q.provider===data.mapProvider).map(q=>[transferId(q),q])).values()].slice(0,18).filter(query=>{
    // Older hosts reject unknown request fields. Never silently strip the
    // building check and accept a different branch under the same name.
    if(!data.hotelMapMatch&&(query.fromHotel||query.toHotel)){
      reply.transferIssues!.push({query,endpoint:query.fromHotel?'from':'to',
        reason:'当前主机无法核对酒店门牌，请确认酒店上下车点再查。'});
      return false;
    }
    const reason=pinProblem(query.from,pins)??pinProblem(query.to,pins);
    if(reason)reply.transferIssues!.push({query,reason});
    const hub=!reason&&!refresh&&hubKey(data,query);
    if(hub){
      const labels=hubsByRun.get(signal)?.get(hub.key);
      if(labels){
        reply.transferIssues!.push({query,endpoint:hub.endpoint,candidates:[...labels],reason:cityStopReason(hub.city,hub.endpoint,true)});
        return false;
      }
    }
    return !reason;
  });
  const jobs=[];
  for(let i=0;i<unique.length;i+=6){
    const transfers=unique.slice(i,i+6);
    jobs.push(apiPost<TravelResponse>('/api/itinerary/services',{archive:data.archive,queries:[],transfers,
      ...(compareDidi&&data.didiSearch&&transfers.some(t=>t.taxi)&&{compareDidi:true}),...(refresh&&data.serviceRefresh&&{refresh:true})},24000,signal)
      .catch(():TravelResponse=>({results:[],transferIssues:transfers.map(query=>({query,reason:'地图请求未完成，请稍后重查本段。'}))})));
  }
  const responses=await Promise.all(jobs);
  signal.throwIfAborted();
  for(const batch of responses){
    if(!refresh)rememberHubs(data,signal,unique,batch);
    for(const result of batch.transfers??[]){
      if(data.travelCosts)reply.transfers!.push(result);
      else{const {toll,international,...legacy}=result;reply.transfers!.push(legacy);}
    }
    reply.transferIssues!.push(...batch.transferIssues??[]);
  }
  return reply;
}
