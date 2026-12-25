import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {ItineraryStore,itineraryHandlers} from '../src/server/itinerary';
import type {RemoteContext} from '../src/server/remote/types';
import {lookupRoute,lookupTravel} from '../src/server/travel/lookup';
import {flightSearch} from '../src/server/travel/flight-search';
import {tripDeals,extraFlights} from '../src/server/travel/flight-providers';
import {tripHotels,tongchengHotels} from '../src/server/travel/hotel-pages';
import {tongcheng} from '../src/server/travel/tongcheng';
import {weather} from '../src/server/travel/weather';
import {publicPage} from '../src/server/travel/public-page';
import {transit} from '../src/server/travel/transit';
import type {Itinerary} from '../src/shared/itinerary';
import type {ServiceOffer,TravelQuery,TravelResponse} from '../src/shared/trip-services';
import type {HotelOffer,HotelQuery} from '../src/shared/trip-hotels';

vi.mock(import('../src/server/travel/tongcheng.js'),async original=>({...await original(),tongcheng:vi.fn()}));
vi.mock(import('../src/server/travel/flight-search.js'),async original=>({...await original(),flightSearch:vi.fn()}));
vi.mock(import('../src/server/travel/flight-providers.js'),async original=>({...await original(),tripDeals:vi.fn(),extraFlights:vi.fn()}));
vi.mock('../src/server/travel/hotel-pages.js',()=>({tripHotels:vi.fn(),tongchengHotels:vi.fn()}));
vi.mock('../src/server/travel/weather.js',()=>({weather:vi.fn()}));
vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));

const query:TravelQuery={mode:'飞机',from:'成都',to:'南京',date:'2026-12-16',people:1,bag:false};
const flight:ServiceOffer={source:'同程旅行',url:'https://m.ly.com/',operator:'测试航空',number:'AB1234',date:query.date,
  from:'成都天府',to:'南京禄口',depart:'09:10',arrive:'11:15',days:0,price:540,seat:'经济舱'};
const other={...flight,source:'Google Flights',url:'https://www.google.com/travel/flights',price:500};
const input={archive:'a'.repeat(64),queries:[query,query]};
const signal=new AbortController().signal;
const transfer={from:'南京南站',to:'南京站',date:query.date,time:'15:30'};
const databases:DatabaseSync[]=[];
beforeEach(()=>{
  vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(new Date('2026-12-14T00:00:00Z'));
  vi.stubEnv('CLOUSTRA_SERPAPI_KEY',undefined);
  vi.stubEnv('CLOUSTRA_AMAP_KEY',undefined);
  vi.mocked(tongcheng).mockResolvedValue([flight]);
  vi.mocked(flightSearch).mockResolvedValue([other]);
  vi.mocked(tripDeals).mockResolvedValue([]);
  vi.mocked(extraFlights).mockResolvedValue([]);
  vi.mocked(tripHotels).mockResolvedValue([]);
  vi.mocked(tongchengHotels).mockResolvedValue([]);
  vi.mocked(weather).mockResolvedValue(undefined);
});
afterEach(()=>{
  for(const db of databases.splice(0))db.close();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it('discards wrong-day, nonpositive duration and unsafe results but preserves an unpriced timetable',async()=>{
  const timetable={...flight,price:null};
  const result=await lookupRoute(query,signal,[
    ['日期不符',async()=>[{...flight,date:'2026-12-17'},{...flight,arrive:'09:10'},{...flight,url:'https://unknown.example/'}]],
    ['仅时刻',async()=>[timetable]],
  ]);
  expect(result.offers).toEqual([timetable]);
  expect(result.notices).toHaveLength(1);
  expect(result.notices[0]).toContain('日期不符');
  const empty=await lookupRoute(query,signal,[['未查到',async()=>[]]]);
  expect(empty.offers).toEqual([]);
  expect(empty.notices[0]).toContain('未查到');
});

it('deduplicates repeated queries and exact source rows while retaining other sellers and seat classes',async()=>{
  vi.stubEnv('CLOUSTRA_SERPAPI_KEY','fixture');
  const cabin={...flight,price:1200,seat:'商务舱'};
  vi.mocked(tongcheng).mockResolvedValue([flight,flight,cabin]);
  const {results}=await lookupTravel(input,signal);
  expect(results).toHaveLength(1);
  expect(results[0].offers).toEqual([other,flight,cabin]);
  expect(results[0].notices).toEqual([]);
  expect(tongcheng).toHaveBeenCalledTimes(1);
  expect(flightSearch).toHaveBeenCalledTimes(1);
});

it.each([true,false])('retains the successful source and hides provider errors, Tongcheng failing=%s',async failed=>{
  vi.stubEnv('CLOUSTRA_SERPAPI_KEY','fixture');
  vi.mocked(failed?tongcheng:flightSearch).mockRejectedValue(Error('private upstream information'));
  vi.mocked(weather).mockRejectedValue(Error('offline'));
  const response=await lookupTravel(input,signal);
  expect(response.results[0].offers).toEqual([failed?other:flight]);
  expect(response.results[0].notices).toHaveLength(1);
  expect(response.results[0].notices[0]).toContain(failed?'同程旅行':'Google Flights');
  expect(JSON.stringify(response)).not.toContain('private upstream');
  expect(response.weather).toBeUndefined();
});

it('propagates cancellation to a pending provider and does not publish partial results',async()=>{
  const controller=new AbortController();
  let pending:AbortSignal|undefined;
  vi.mocked(tongcheng).mockImplementationOnce((_,s)=>new Promise((_,reject)=>{
    pending=s;
    s.addEventListener('abort',()=>reject(s.reason),{once:true});
  }));
  const result=lookupTravel(input,controller.signal);
  controller.abort();
  await expect(result).rejects.toMatchObject({name:'AbortError'});
  expect(pending?.aborted).toBe(true);
  expect(flightSearch).not.toHaveBeenCalled();
  expect((await lookupTravel(input,signal)).results[0].offers).toEqual([flight]);
});

function fixture(){
  const db=new DatabaseSync(':memory:');databases.push(db);
  const host={registration:'https://cloud.example/computers/'+randomUUID(),accountId:randomUUID()};
  const store=new ItineraryStore(db);
  const handlers=itineraryHandlers(()=>store,()=>undefined,undefined,()=>host);
  async function call<T=Itinerary>(sessionId:string,operation='itinerary.list',body?:unknown){
    const context:RemoteContext={accessMode:sessionId==='local'?'local':'public',signal,csrfToken:'fixture',assertAuthorized(){},
      principal:{computerId:'test',sessionId,origin:'https://cloud.example',preview:false}};
    const result=await handlers[operation]({operation,params:{},query:{},body},context);
    return (result as {body:T}).body;
  }
  return {call,host};
}

it('rejects shared access and stale archives before any external lookup and still permits the owner',async()=>{
  const {call}=fixture();
  const phone=randomUUID(),archive=(await call('local')).archive!;
  const {code}=await call<{code:string}>('local','itinerary.device',{action:'issue',requestId:randomUUID()});
  await call(phone,'itinerary.device',{action:'view',code});
  expect((await call(phone)).access).toBe('shared');
  await expect(call(phone,'itinerary.services',{...input,archive})).rejects.toMatchObject({status:403});
  await expect(call('local','itinerary.services',input)).rejects.toMatchObject({status:409});
  expect(tongcheng).not.toHaveBeenCalled();
  expect(weather).not.toHaveBeenCalled();
  const ok=await call<TravelResponse>('local','itinerary.services',{...input,archive});
  expect(ok.results[0].offers).toEqual([flight]);
});

it('permits public travel queries without borrowing host environment keys',async()=>{
  vi.stubEnv('CLOUSTRA_AMAP_KEY','unbound-fixture');
  vi.stubEnv('CLOUSTRA_SERPAPI_KEY','unbound-fixture');
  const {call}=fixture();
  const {archive,mapProvider}=await call('local');
  expect(mapProvider).toBeUndefined();
  const result=await call<TravelResponse>('local','itinerary.services',{...input,archive});
  expect(result.results[0].offers).toEqual([flight]);
  expect(flightSearch).not.toHaveBeenCalled();
});

it('rechecks ownership before returning a result after the account changes',async()=>{
  const {call,host}=fixture();
  const archive=(await call('local')).archive!;
  vi.mocked(tongcheng).mockImplementationOnce(async()=>{host.accountId=randomUUID();return [flight];});
  await expect(call('local','itinerary.services',{...input,archive})).rejects.toMatchObject({status:403});
});

it('queries same-city Amap public transit for the specified time, with steps, fare and rounded minutes',async()=>{
  expect(await transit(transfer,signal)).toBeUndefined();
  expect(publicPage).not.toHaveBeenCalled();
  vi.stubEnv('CLOUSTRA_AMAP_KEY','fixture');
  const geocode=(location:string)=>JSON.stringify({status:'1',geocodes:[{location,citycode:'025'}]});
  vi.mocked(publicPage).mockResolvedValueOnce(geocode('118.80,31.97')).mockResolvedValueOnce(geocode('118.80,32.09'))
    .mockResolvedValueOnce(JSON.stringify({status:'1',route:{transits:[{duration:'1501',cost:'4',segments:[
      {walking:{distance:'80'}},{bus:{buslines:[{name:'地铁1号线',departure_stop:{name:'南京南站'},arrival_stop:{name:'南京站'},via_num:'12'}]}},
    ]}]}}));
  const result=await transit(transfer,signal);
  expect(result).toMatchObject({...transfer,minutes:26,fare:4,detail:expect.stringContaining('南京南站乘地铁1号线至南京站（途经 12 站）')});
  const urls=vi.mocked(publicPage).mock.calls.map(([url])=>new URL(url));
  expect(urls.slice(0,2).map(u=>u.searchParams.get('address'))).toEqual([transfer.from,transfer.to]);
  expect(urls[2].origin+urls[2].pathname).toBe('https://restapi.amap.com/v3/direction/transit/integrated');
  expect(Object.fromEntries(urls[2].searchParams)).toMatchObject({city:'025',time:transfer.time,date:transfer.date,
    origin:'118.80,31.97',destination:'118.80,32.09'});
  expect(JSON.stringify(result)).not.toContain('fixture');
});

it('stops before looking up directions for ambiguous or different-city endpoints',async()=>{
  vi.stubEnv('CLOUSTRA_AMAP_KEY','fixture');
  const a={location:'118.80,31.97',citycode:'025'},b={location:'121.42,31.19',citycode:'021'};
  for(const geocodes of [[a,b],[b]]){
    vi.mocked(publicPage).mockResolvedValueOnce(JSON.stringify({status:'1',geocodes:[a]}))
      .mockResolvedValueOnce(JSON.stringify({status:'1',geocodes}));
    expect(await transit(transfer,signal)).toBeUndefined();
  }
  expect(publicPage).toHaveBeenCalledTimes(4);
});

it('reports a past day without sending it to ticket, map or weather providers, including on older clients',async()=>{
  vi.stubEnv('CLOUSTRA_SERPAPI_KEY','fixture');
  vi.stubEnv('CLOUSTRA_AMAP_KEY','fixture');
  const date='2026-01-27';
  const {results}=await lookupTravel({...input,queries:[{...query,date}],transfers:[{...transfer,date}]},signal);
  expect(results[0].notices.join('')).toContain('出行日期已过');
  expect(results[0].offers).toEqual([]);
  for(const fn of [publicPage,tongcheng,flightSearch,weather])expect(fn).not.toHaveBeenCalled();
  const mixed=await lookupTravel({...input,queries:[{...query,date},query]},signal);
  expect(mixed.results.map(r=>r.offers.length)).toEqual([0,2]);
  expect(flightSearch).toHaveBeenCalledTimes(1);
  expect(tongcheng).toHaveBeenCalledTimes(1);
  expect(weather).toHaveBeenCalledTimes(1);
});

it('deduplicates optional-source rows and combines empty notices without querying domestic-only sites abroad',async()=>{
  const abroad={...query,from:'上海浦东',to:'东京成田'};
  const ticket={...flight,from:'PVG',to:'NRT',fromZone:'Asia/Shanghai',toZone:'Asia/Tokyo',source:'Trip.com',url:'https://hk.trip.com/'};
  vi.mocked(tripDeals).mockResolvedValueOnce([ticket,ticket]);
  const run=()=>lookupTravel({...input,queries:[abroad,abroad]},signal);
  const found=await run();
  expect(found.results[0].offers).toEqual([ticket]);
  expect(found.results[0].notices).toEqual([]);
  expect(tongcheng).not.toHaveBeenCalled();
  for(const fn of [tripDeals,extraFlights])expect(fn).toHaveBeenCalledTimes(1);
  const absent=(await run()).results[0];
  expect(absent.offers).toEqual([]);
  expect(absent.notices.filter(n=>n.includes('没有可核对'))).toHaveLength(1);
  expect(absent.notices.join('')).toContain('Google Flights');
  expect(flightSearch).not.toHaveBeenCalled();
  expect(publicPage).not.toHaveBeenCalled();
});

it('uses the departure airport date for past protection instead of the host time zone',async()=>{
  vi.setSystemTime(new Date('2026-12-14T15:30:00Z')); // Dec 15 in Tokyo, Dec 14 in Shanghai.
  const out={...query,from:'PVG',to:'NRT',date:'2026-12-14'};
  const back={...out,from:'NRT',to:'PVG'};
  const {results}=await lookupTravel({...input,queries:[out,back]},signal);
  expect(results[0].notices.join('')).not.toContain('日期已过');
  expect(results[1].notices.join('')).toContain('日期已过');
  for(const fn of [extraFlights,tripDeals]){
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(out,expect.any(AbortSignal));
  }
});

const hotel:HotelQuery={city:'拉萨',checkIn:'2027-01-08',checkOut:'2027-02-15',rooms:2,people:4,maxNight:500};
it('accepts hotel-only requests and keeps both nightly and whole-stay budgets across deduplicated queries',async()=>{
  const room:HotelOffer={source:'Trip.com',url:'https://hk.trip.com/hotels/1',name:'测试酒店',kind:'exact',nightly:380,total:30000};
  vi.mocked(tripHotels).mockResolvedValue([room,room,{...room,nightly:501,url:room.url+'2'},{...room,total:39000,url:room.url+'3'}]);
  const {results,hotels}=await lookupTravel({...input,queries:[],hotels:[hotel,hotel]},signal);
  expect(results).toEqual([]);
  expect(hotels).toMatchObject([{query:hotel,offers:[room],notices:[]}]);
  for(const fn of [tripHotels,tongchengHotels])expect(fn).toHaveBeenCalledTimes(1);
  for(const fn of [publicPage,tongcheng,tripDeals,extraFlights,weather])expect(fn).not.toHaveBeenCalled();
});
it('returns one hotel no-result notice and excludes expired stays from all provider calls',async()=>{
  const stay={...hotel,checkIn:'2026-12-12',checkOut:'2026-12-15'};
  const {results,hotels}=await lookupTravel({...input,hotels:[stay,hotel]},signal);
  expect(results[0].offers).toEqual([flight]);
  expect(hotels?.[0].notices.join('')).toContain('入住日期已过');
  expect(hotels?.[1].notices).toEqual(['没有可核实的本次住宿报价。']);
  for(const fn of [tripHotels,tongchengHotels])expect(fn).toHaveBeenCalledTimes(1);
});

it('partitions live prices by archive and conditions, retains original timestamps and lets a manual refresh replace cached results',async()=>{
  const {TravelCache}=await import('../src/server/travel/lookup');
  const cache=new TravelCache();
  const one=await lookupTravel(input,signal,cache);
  vi.setSystemTime(Date.now()+5000);
  vi.mocked(tongcheng).mockResolvedValue([{...flight,price:590}]);
  expect((await lookupTravel(input,signal,cache)).results).toEqual(one.results);
  expect(tongcheng).toHaveBeenCalledTimes(1);
  const fresh=await lookupTravel({...input,refresh:true},signal,cache);
  expect(fresh.results[0].offers[0].price).toBe(590);
  expect(fresh.results[0].checkedAt).not.toBe(one.results[0].checkedAt);
  await lookupTravel({...input,archive:'c'.repeat(64)},signal,cache);
  await lookupTravel({...input,queries:[{...query,people:2}]},signal,cache);
  await lookupTravel({...input,queries:[{...query,bag:true}]},signal,cache);
  expect(tongcheng).toHaveBeenCalledTimes(5);
});
