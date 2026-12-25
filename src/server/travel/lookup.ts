import {currencyRate,currencies} from './currency-rate.js';
import {fareVariantKey} from '../../shared/trip-charges.js';
import {foreignRides,isForeignRide} from './foreign-rides.js';
import {providerResults} from './provider-results.js';
import {providerFailure} from './provider-diagnostics.js';
import type {ProviderResult} from '../../shared/trip-links.js';
import {lccFlights,supportsLcc} from './lcc-flights.js';
import {QuoteCache} from './quote-cache.js';
import {travelSetting} from './source-context.js';
import type {z} from 'zod';
import {fareSourceName,serviceMinutes,serviceOffer,serviceKey,searchKey,type TravelQuery,type TravelResult,type TravelResponse,type travelRequest,type ServiceOffer} from '../../shared/trip-services.js';
import {travelToday} from '../../shared/trip-dates.js';
import {hasOtherAirports,localStamp} from '../../shared/trip-airports.js';
import {lodgingKey,type HotelQuery,type HotelResult} from '../../shared/trip-hotels.js';
import {airSearchLink,tongcheng} from './tongcheng.js';
import {rail} from './rail.js';
import {qunarRail} from './qunar-rail.js';
import {fliggyEnabled,fliggyFlights,fliggyConnections,fliggyRail} from './fliggy.js';
import {googleFlightPage,supportsGooglePage} from './google-flight-page.js';
import {weather} from './weather.js';
import {flightPort,flightSearch} from './flight-search.js';
import {addFlightHistory} from './flight-history.js';
import {extraFlights,supportsExtra,supportsDeals,tripDeals,supportsGlobalDeals,globalDeals} from './flight-providers.js';
import {hotels} from './hotels.js';
import {separateFlightTickets} from './split-flights.js';
import {tourmindConnections} from './tourmind-connections.js';
import {tourmindEnabled} from './tourmind.js';
import {supportsTourmindFlights,tourmindFlights} from './tourmind-flights.js';
import {airportTerminal} from '../../shared/trip-airports.js';
import {lookupTransfers} from './transit.js';

type Source=(query:TravelQuery,signal:AbortSignal)=>Promise<ServiceOffer[]>;
type Provider=[label:string,load:Source,supplement?:boolean];
const googleEnabled=()=>!!travelSetting('CLOUSTRA_SERPAPI_KEY');
function sourcesFor(query:TravelQuery):Provider[]{
  const sources:Provider[]=[];
  if(query.mode!=='飞机'){
    sources.push(['携程火车票',rail],['去哪儿',qunarRail,true]);
    if(fliggyEnabled())sources.push(['飞猪',fliggyRail,true]);
    return sources;
  }
  if(airSearchLink(query))sources.push(['同程旅行',tongcheng]);
  if(fliggyEnabled())sources.push(['飞猪',fliggyFlights,true]);
  if(tourmindEnabled()&&supportsTourmindFlights(query))sources.push(['TourMind',tourmindFlights,true]);
  if(supportsDeals(query))sources.push(['Trip.com',tripDeals,true]);
  if(supportsGlobalDeals(query))sources.push(['Trip.com 国际站',globalDeals,true]);
  if(supportsExtra(query))sources.push(['春秋航空',extraFlights,true]);
  if(googleEnabled())sources.push(['Google Flights',flightSearch]);
  else if(supportsGooglePage(query))sources.push(['Google Flights',googleFlightPage,true]);
  return sources;
}
const checkedAt=()=>new Date().toISOString();
function departureDate(q:TravelQuery){
  const zone=q.mode==='飞机'&&flightPort(q.from)?.zone;
  return zone?localStamp(Math.floor(Date.now()/60000),zone).slice(0,10):travelToday();
}
export async function lookupRoute(query:TravelQuery,signal:AbortSignal,sources:Provider[],publish?:(v:TravelResult)=>void):Promise<TravelResult>{
  const partial=new Map<Provider,ServiceOffer[]>();
  const results=await providerResults(sources.map(source=>async()=>{
    const offers=await source[1](query,signal);
    if(publish&&!signal.aborted&&offers.length){
      partial.set(source,offers);
      const ready=sources.filter(v=>partial.has(v));
      const preview=mergeOffers(query,ready,ready.map(v=>({status:'fulfilled',value:partial.get(v)!})));
      if(preview.offers.some(o=>o.price!==null))publish(preview);
    }
    return offers;
  }),signal);
  return mergeOffers(query,sources,results);
}
function mergeOffers(query:TravelQuery,sources:Provider[],results:PromiseSettledResult<ServiceOffer[]>[]):TravelResult{
  const notices:string[]=[],empty:string[]=[],offers:ServiceOffer[]=[];
  const start=query.mode==='飞机'&&airportTerminal(query.from),end=query.mode==='飞机'&&airportTerminal(query.to);
  const providers:ProviderResult[]=sources.map(([name],i)=>({name,count:0,priced:0,failed:results[i].status==='rejected'}));
  const seen=new Map<string,{index:number;provider:ProviderResult}>();
  for(const [index,result] of results.entries()){
    const provider=providers[index],label=provider.name;
    if(result.status==='rejected'){
      const failure=providerFailure(label,result.reason);
      if(failure.issue)provider.issue=failure.issue;
      notices.push(failure.notice);
      continue;
    }
    let terminalMismatch=false,wrongDate=false,invalid=false;
    for(const raw of result.value){
      const parsed=serviceOffer.safeParse(raw);
      if(!parsed.success){invalid=true;continue;}
      const o=parsed.data;
      if(o.date!==query.date){wrongDate=true;continue;}
      if(!(serviceMinutes(o)>0)){invalid=true;continue;}
      if(start&&airportTerminal(o.from)!==start||end&&airportTerminal(o.to)!==end){terminalMismatch=true;continue;}
      const id=serviceKey(o)+fareVariantKey(o);
      const prior=seen.get(id);
      if(prior){
        const price=offers[prior.index].price;
        if(o.price!==null&&(price===null||o.price<price)){
          offers[prior.index]=o;
          if(price===null)prior.provider.priced++;
        }
        continue;
      }
      seen.set(id,{index:offers.length,provider});offers.push(o);
      provider.count++;
      if(o.price!==null)provider.priced++;
    }
    if(!provider.count){
      if(terminalMismatch)provider.issue='terminal';
      else if(wrongDate)provider.issue='date';
      else if(invalid)provider.issue='invalid';
      empty.push(label);
    }
  }
  const priced=offers.some(o=>o.price!==null);
  const missing=priced?empty.filter(label=>!sources.some(([name,,supplement])=>name===label&&supplement)):empty;
  const note=missing.length?[...new Set(missing)].join('、')+'没有可核对的当日结果。':'';
  if(!priced&&offers.length&&!offers.some(o=>o.foreign||o.historical)){
    notices.unshift('仅查到班次时刻，请在原站核对开售时间和余票。'+note);
  }else if(note){
    const tip=providers.some(p=>p.issue==='terminal')?'未能匹配指定航站楼，请核对航站楼后重查。':'可换日期或在原站核对。';
    notices.push(note+(priced?'':tip));
  }
  const order=(a:ServiceOffer,b:ServiceOffer)=>a.depart.localeCompare(b.depart)||(a.price??Infinity)-(b.price??Infinity);
  offers.sort(order);
  // Give each departure a slot, then prioritise another independent priced
  // seller over extra cabins and duplicate timetables. Sample across the day.
  if(offers.length>420){
    const first:ServiceOffer[]=[],unpriced:ServiceOffer[]=[],alternate:ServiceOffer[]=[],extra:ServiceOffer[]=[],schedules:ServiceOffer[]=[];
    const sellers=new Map<string,string>(),paired=new Set<string>();
    for(const o of offers){
      const key=serviceKey(o),seller=fareSourceName(o.source);
      if(!sellers.has(key)){
        (o.price===null?unpriced:first).push(o);
        sellers.set(key,seller);
      }else if(o.price===null)schedules.push(o);
      else if(!paired.has(key)&&sellers.get(key)!==seller){
        alternate.push(o);
        paired.add(key);
      }else extra.push(o);
    }
    const selected:ServiceOffer[]=[];
    for(const tier of [first,unpriced,alternate,extra,schedules]){
      const slots=420-selected.length;
      if(!slots)break;
      if(tier.length<=slots)selected.push(...tier);
      else for(let i=0;i<slots;i++)selected.push(tier[Math.round(i*(tier.length-1)/Math.max(1,slots-1))]);
    }
    offers.splice(0,offers.length,...selected.sort(order));
  }
  return {query,offers,providers,notices,checkedAt:checkedAt()};
}

async function searchServices(query:TravelQuery,signal:AbortSignal,publish?:((v:TravelResult)=>void),connectionsOnly=false):Promise<TravelResult>{
  if(query.date<departureDate(query))
    return {query,offers:[],notices:[query.date+' 出行日期已过，请改期后重新查票。'],checkedAt:checkedAt()};
  if(query.mode==='飞机'&&(!flightPort(query.from)||!flightPort(query.to)))
    return {query,offers:[],notices:['未识别机场，请填写城市、机场名或三字代码。'],checkedAt:checkedAt()};
  if(connectionsOnly){
    const providers:Provider[]=[];
    if(fliggyEnabled())providers.push(['飞猪中转',fliggyConnections]);
    if(tourmindEnabled()&&supportsTourmindFlights(query))providers.push(['TourMind 中转',tourmindConnections]);
    if(!providers.length||query.mode!=='飞机')return {query,offers:[],notices:['当前主机未启用中转比价。'],checkedAt:checkedAt()};
    const result=await lookupRoute(query,signal,providers,publish);
    if(signal.aborted||result.offers.some(o=>o.price!==null))return result;
    // Never query extra segments on a provider that refused or timed out.
    const sources=(result.providers??[]).filter(v=>!v.failed).map(v=>v.name==='飞猪中转'?fliggyFlights:tourmindFlights);
    if(!sources.length)return result;
    const failures=new Map<Source,ReturnType<typeof providerFailure>>();
    const nameOf=(source:Source)=>source===fliggyFlights?'飞猪':'TourMind';
    const extra=await separateFlightTickets(query,signal,sources,(source,error)=>{
      failures.set(source,providerFailure(nameOf(source)+'分段',error));
    });
    // Count each separately priced departure once across all retained pairs.
    // Do not report the sum as an offer from either seller.
    if(extra.hubs.length)for(const source of sources){
      const name=nameOf(source),failure=failures.get(source);
      const count=new Set(extra.pairs.flat().filter(o=>o.source===name).map(serviceKey)).size;
      result.providers?.push({name:name+'分段',count,priced:count,failed:!!failure&&!count,
        ...(!count&&failure?.issue&&{issue:failure.issue})});
    }
    if(failures.size)result.notices.unshift(...[...failures.values()].map(v=>v.notice));
    if(extra.pairs.length){
      result.splitTickets=extra.pairs;
      result.notices.push('分开购票的金额按两张独立机票相加，航司未确认联程保障。');
    }else if(extra.hubs.length&&!failures.size){
      result.notices.unshift(extra.failed?'部分分段查询未完成，请稍后重查。':'未查到两段都有价格且可衔接的分开购票组合，可换日期后重查。');
    }
    return result;
  }
  const sources=sourcesFor(query);
  const result=await lookupRoute(query,signal,sources,publish);
  if(!signal.aborted&&!result.offers.some(o=>o.price!==null)&&supportsLcc(query)){
    const backup=await lookupRoute(query,signal,[['LCCjp',lccFlights]]);
    result.providers?.push(...(backup.providers??[]));
    result.notices.push(...backup.notices);
    if(backup.offers.length){
      result.offers=[...backup.offers,...result.offers].slice(0,420);
      result.checkedAt=backup.checkedAt;
      result.notices.push(backup.offers.some(o=>o.price!==null)
        ?'LCCjp 报价为日元，人民币按参考汇率估算，实际结算以原站为准。'
        :'已取得 LCCjp 日元报价，暂未核实汇率，未计入全程费用。');
    }
  }
  await addFlightHistory(result,signal);
  if(!sources.length&&!result.offers.length)result.notices.push('当前公开航班来源未覆盖这条路线。');
  if(query.mode==='飞机'&&!googleEnabled()&&!supportsGooglePage(query)&&!result.offers.some(o=>o.price!==null))
    result.notices.push('主机未配置 Google Flights 扩展查询，请在原站核实票价。');
  if(query.mode==='飞机'&&!result.offers.some(o=>o.price!==null)){
    if(!googleEnabled()&&supportsGooglePage(query))
      result.notices.push('可在本机「设置 → 出行服务」测试国际机票来源或配置 SerpApi。');
    if([query.from,query.to].some(hasOtherAirports))result.notices.push('保留指定机场限制。如接受同城其他机场，请将机场改为城市后重新查价。');
  }
  return result;
}

async function searchStay(query:HotelQuery,signal:AbortSignal,publish?:(v:HotelResult)=>void):Promise<HotelResult>{
  const empty=(notice:string)=>({query,offers:[],notices:[notice],checkedAt:checkedAt()});
  try{
    // hotels() checks the local stay date, validates offers, filters the caps
    // and groups matching properties before truncating the result set.
    const result=await hotels(query,signal,publish);
    const noRate='没有可核实的本次住宿报价。';
    const notices=new Set(result.notices.filter(note=>!note.endsWith(noRate)));
    if(!result.offers.length&&!notices.size)notices.add(noRate);
    return {...result,notices:[...notices]};
  }catch{
    return empty(signal.aborted?'住宿查询超时，请重新查询。':'暂时无法核实住宿报价，请在原站查看。');
  }
}

// Concurrent readers share one search, including its deadline. A partial
// response is useful to those readers, but a later search gets a fresh chance.
function marketCache<T>(usable:(result:T)=>boolean){
  const cache=new QuoteCache<{complete:boolean;value:T}>(entry=>entry.complete&&usable(entry.value));
  const pending=new Map<string,{signal:AbortSignal;value?:T}>();
  const read=async(key:string,signal:AbortSignal,refresh:boolean,load:(s:AbortSignal,publish:(v:T)=>void)=>Promise<T>)=>{
    const entry=await cache.load(key,signal,refresh,async s=>{
      const deadline=AbortSignal.any([s,AbortSignal.timeout(18000)]);
      const job:{signal:AbortSignal;value?:T}={signal:deadline};
      pending.set(key,job);
      try{
        const value=await load(deadline,preview=>{if(!deadline.aborted)job.value=preview;});
        return {complete:!deadline.aborted,value};
      }finally{if(pending.get(key)===job)pending.delete(key);}
    });
    return entry.value;
  };
  return Object.assign(read,{peek(key:string){
    const active=pending.get(key);
    if(active)return !active.signal.aborted&&active.value?structuredClone(active.value):undefined;
    return cache.peek(key)?.value;
  }});
}
export class TravelCache {
  routes=marketCache<TravelResult>(r=>!!r.splitTickets?.length||r.offers.some(o=>o.price!==null));
  rooms=marketCache<HotelResult>(r=>r.offers.some(o=>o.kind==='exact'));
  forecasts=new QuoteCache<Awaited<ReturnType<typeof weather>>>(v=>!!v);
}
let pending=0;
export async function lookupTravel(input:z.infer<typeof travelRequest>,signal:AbortSignal,cache?:TravelCache):Promise<TravelResponse>{
  if(!input.previewOnly&&pending>=6)throw Object.assign(Error('查票请求较多，请稍后再试。'),{status:429});
  signal.throwIfAborted();
  const queries=[...new Map(input.queries.map(q=>[searchKey(q),q])).values()];
  const stays=[...new Map((input.hotels??[]).map(q=>[lodgingKey(q),q])).values()];
  const connections=[...new Map((input.transfers??[]).map(t=>[JSON.stringify(t),t])).values()];
  const until=AbortSignal.any([signal,AbortSignal.timeout(18000)]);
  const today=travelToday();
  const last=queries.filter(q=>q.date>=departureDate(q)).at(-1);
  const key=(...parts:unknown[])=>JSON.stringify([input.archive,today,...parts]);
  // A peek goes through the same archive and settings checks as a normal
  // search. It never contacts providers or returns an address or forecast.
  // Transfer combinations are quoted as a whole and must never populate a direct-only lookup.
  const routeKey=(q:TravelQuery)=>key(departureDate(q),searchKey(q),input.connectionsOnly??false);
  if(input.previewOnly){
    const results=queries.flatMap(q=>{
      const r=cache?.routes.peek(routeKey(q));
      return r?[{...r,query:q}]:[];
    });
    const hotels=stays.flatMap(q=>cache?.rooms.peek(key(lodgingKey(q)))??[]);
    return {results,hotels};
  }
  const fresh=!!input.refresh;
  const route=async(q:TravelQuery)=>{
    if(!cache)return searchServices(q,until,undefined,input.connectionsOnly);
    const result=await cache.routes(routeKey(q),signal,fresh,(s,notify)=>searchServices(q,s,notify,input.connectionsOnly));
    return {...result,query:q};
  };
  const room=(q:HotelQuery)=>cache?cache.rooms(key(lodgingKey(q)),signal,fresh,(s,notify)=>searchStay(q,s,notify)):searchStay(q,until);
  const forecastFor=(q:TravelQuery)=>{
    const load=(s:AbortSignal)=>weather(q.to,q.date,AbortSignal.any([s,AbortSignal.timeout(4500)]));
    return (cache?cache.forecasts.load(key(q.to,q.date),signal,fresh,load):load(until)).catch(()=>undefined);
  };
  pending++;
  try{
    const foreign=connections.filter(isForeignRide);
    const domestic=foreign.length?connections.filter(t=>!isForeignRide(t)):connections;
    const fx=async()=>{
      const codes=[...new Set(input.currencies)].filter(c=>currencies.includes(c));
      const rates=await Promise.all(codes.map(async currency=>{
        const rate=await currencyRate(currency,until);
        return rate?[{currency,...rate,source:'Frankfurter'}]:[];
      }));
      return rates.flat();
    };
    const [results,forecast,transfers,rooms,abroad,rates]=await Promise.all([
      Promise.all(queries.map(route)),
      last&&!input.connectionsOnly?forecastFor(last):undefined,
      lookupTransfers(domestic,until,today,input.compareDidi),
      Promise.all(stays.map(room)),
      foreign.length?foreignRides(foreign,until):undefined,
      input.currencies?fx():undefined,
    ]);
    signal.throwIfAborted();
    const merged=abroad?{
      transfers:[...transfers.transfers??[],...abroad.transfers??[]],
      transferIssues:[...transfers.transferIssues??[],...abroad.transferIssues??[]],
    }:transfers;
    return {results,...(forecast&&{weather:forecast}),...merged,...(input.hotels&&{hotels:rooms}),...(rates&&{rates})};
  }finally{pending--;}
}
