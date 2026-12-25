import {setImmediate} from 'node:timers/promises';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {apiPost} from '../src/client/api';
import {marketSearch} from '../src/client/itinerary/market-search';
import {lookupTravel,TravelCache} from '../src/server/travel/lookup';
import {withTravelSettings} from '../src/server/travel/source-context';
import {rail} from '../src/server/travel/rail';
import {qunarRail} from '../src/server/travel/qunar-rail';
import {tripHotels,tongchengHotels} from '../src/server/travel/hotel-pages';
import {lookupTransfers} from '../src/server/travel/transit';
import {weather} from '../src/server/travel/weather';
import {currencyRate} from '../src/server/travel/currency-rate';
import {travelRequest,type ServiceOffer,type TravelQuery,type TravelResponse} from '../src/shared/trip-services';
import type {HotelOffer} from '../src/shared/trip-hotels';

vi.mock('../src/client/api',()=>({apiPost:vi.fn()}));
vi.mock('../src/server/travel/rail.js',()=>({rail:vi.fn()}));
vi.mock('../src/server/travel/qunar-rail.js',()=>({qunarRail:vi.fn()}));
vi.mock('../src/server/travel/hotel-pages.js',()=>({tripHotels:vi.fn(),tongchengHotels:vi.fn()}));
vi.mock('../src/server/travel/transit.js',()=>({lookupTransfers:vi.fn()}));
vi.mock('../src/server/travel/weather.js',()=>({weather:vi.fn()}));
vi.mock('../src/server/travel/currency-rate.js',()=>({currencyRate:vi.fn(),currencies:['JPY']}));

const archive='a'.repeat(64),signal=new AbortController().signal;
const query:TravelQuery={mode:'高铁',from:'北京南站',to:'上海虹桥站',date:'2099-01-03',people:2,bag:false};
const train:ServiceOffer={source:'携程',url:'https://m.ctrip.com/',operator:'中国铁路',number:'G15',seat:'二等座',
  from:query.from,to:query.to,date:query.date,depart:'09:10',arrive:'13:45',days:0,price:550};
const stay={city:'拉萨',people:2,rooms:1,checkIn:query.date,checkOut:'2099-01-04',maxNight:500};
const room:HotelOffer={name:'示例酒店',url:'https://hk.trip.com/hotels/',kind:'exact',source:'Trip.com',nightly:300,total:300};
const market={queries:[query],hotels:[stay]},tickets={queries:[query],hotels:[]};
const body={archive,...market},empty={results:[],hotels:[]};
const preview=(cache:TravelCache,input=body)=>lookupTravel({...input,previewOnly:true},signal,cache);
const load=(cache:TravelCache,reader=signal,refresh=false)=>
  withTravelSettings({},()=>lookupTravel({...body,refresh},reader,cache));

function deferred<T>(){
  let resolve!:(value:T)=>void;
  const promise=new Promise<T>(done=>{resolve=done;});
  return {promise,resolve};
}
beforeEach(()=>{
  vi.stubEnv('CLOUSTRA_FLYAI_LIVE','0');
  vi.stubEnv('CLOUSTRA_TOURMIND_LIVE','0');
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(Error('unexpected provider request')));
  vi.mocked(rail).mockResolvedValue([train]);
  vi.mocked(qunarRail).mockResolvedValue([]);
  vi.mocked(tripHotels).mockResolvedValue([room]);
  vi.mocked(tongchengHotels).mockResolvedValue([]);
  vi.mocked(lookupTransfers).mockResolvedValue({transfers:[],transferIssues:[]});
});
afterEach(()=>{vi.useRealTimers();vi.resetAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();});

it('never starts ticket, room, weather, map or FX work on a preview miss, even with a paid source enabled',async()=>{
  const input=travelRequest.parse({...body,previewOnly:true,refresh:true,currencies:['JPY'],compareDidi:true,
    transfers:[{from:'北京南站',to:'北京站',date:query.date,time:'09:30',taxi:true}]});
  for(const cache of [undefined,new TravelCache()]){
    const response=await withTravelSettings({CLOUSTRA_SERPAPI_KEY:'fixture'},()=>lookupTravel(input,signal,cache));
    expect(response).toEqual(empty);
  }
  for(const source of [rail,qunarRail,tripHotels,tongchengHotels,weather,lookupTransfers,currencyRate,fetch])
    expect(source).not.toHaveBeenCalled();
});

it('publishes validated and capped partial groups by archive and request, then merges late cheaper sellers',async()=>{
  const cache=new TravelCache(),trains=deferred<ServiceOffer[]>(),rooms=deferred<HotelOffer[]>();
  vi.mocked(rail).mockResolvedValue([train,{...train,date:'2099-01-04',price:1}]);
  vi.mocked(tripHotels).mockResolvedValue([{...room,nightly:580,total:580},room]);
  vi.mocked(qunarRail).mockReturnValue(trains.promise);
  vi.mocked(tongchengHotels).mockReturnValue(rooms.promise);
  const pending=load(cache);
  await setImmediate();
  const first=await preview(cache);
  expect(first.results[0].offers).toEqual([train]);
  expect(first.results[0].providers).toMatchObject([{name:'携程火车票',priced:1}]);
  expect(first.hotels?.[0].offers).toEqual([room]);
  first.results[0].offers.length=0;
  first.hotels![0].offers.length=0;
  expect((await preview(cache)).results[0].offers).toEqual([train]);
  expect((await preview(cache)).hotels?.[0].offers).toEqual([room]);
  expect(await preview(cache,{...body,archive:'b'.repeat(64)})).toEqual(empty);
  expect(await preview(new TravelCache())).toEqual(empty);
  expect(await preview(cache,{...body,queries:[{...query,people:1},{...query,bag:true}],hotels:[{...stay,maxNight:200}]})).toEqual(empty);
  const lower={...train,source:'去哪儿',url:'https://www.qunar.com/',price:490};
  const cheaper={...room,source:'同程旅行',url:'https://m.ly.com/',nightly:270,total:270};
  trains.resolve([lower]);rooms.resolve([cheaper]);
  const final=await pending;
  expect(final.results[0].offers).toEqual([lower,train]);
  expect(final.hotels?.[0].offers).toEqual([cheaper,room]);
  expect(await preview(cache)).toEqual({results:final.results,hotels:final.hotels});
  for(const source of [rail,qunarRail,tripHotels,tongchengHotels,weather,lookupTransfers])expect(source).toHaveBeenCalledTimes(1);
  expect(fetch).not.toHaveBeenCalled();
});

it('shares pending progress until the last reader cancels, then ignores late completions',async()=>{
  const cache=new TravelCache(),a=new AbortController(),b=new AbortController();
  const trains=deferred<ServiceOffer[]>(),rooms=deferred<HotelOffer[]>();
  vi.mocked(qunarRail).mockReturnValue(trains.promise);
  vi.mocked(tongchengHotels).mockReturnValue(rooms.promise);
  const first=load(cache,a.signal),second=load(cache,b.signal);
  await setImmediate();
  a.abort();
  await expect(first).rejects.toMatchObject({name:'AbortError'});
  expect((await preview(cache)).results[0].offers).toEqual([train]);
  expect((await preview(cache)).hotels?.[0].offers).toEqual([room]);
  b.abort();
  await expect(second).rejects.toMatchObject({name:'AbortError'});
  expect(await preview(cache)).toEqual(empty);
  trains.resolve([train]);rooms.resolve([room]);
  await setImmediate();
  expect(await preview(cache)).toEqual(empty);
  expect(rail).toHaveBeenCalledTimes(1);
  expect(tripHotels).toHaveBeenCalledTimes(1);
});

it('drops previous ready prices as soon as refresh starts and keeps an empty refresh empty',async()=>{
  const cache=new TravelCache();
  await load(cache);
  expect((await preview(cache)).results[0].offers).toEqual([train]);
  const trains=deferred<ServiceOffer[]>(),rooms=deferred<HotelOffer[]>();
  vi.mocked(rail).mockReturnValue(trains.promise);
  vi.mocked(tripHotels).mockReturnValue(rooms.promise);
  const pending=load(cache,signal,true);
  expect(await preview(cache)).toEqual(empty);
  await setImmediate();
  expect(await preview(cache)).toEqual(empty);
  trains.resolve([]);rooms.resolve([]);
  await pending;
  expect(await preview(cache)).toEqual(empty);
});

const post=vi.mocked(apiPost);
const client=(marketPreview?:boolean,reader=signal)=>marketSearch({
  revision:1,archive,entries:[],sources:[],serviceSearch:true,serviceRefresh:true,marketPreview,
},reader,true,()=>reader.throwIfAborted());
const result=(price:number):TravelResponse=>({results:[{query,offers:[{...train,price}],checkedAt:new Date().toISOString(),notices:[]}]});

it('sends no probes to older hosts or for pending jobs without a progress subscriber',async()=>{
  vi.useFakeTimers();
  const slow=deferred<TravelResponse>(),progress=vi.fn();
  post.mockReturnValue(slow.promise);
  const old=client()(tickets,progress),quiet=client(true)(tickets);
  await vi.advanceTimersByTimeAsync(18000);
  expect(post).toHaveBeenCalledTimes(2);
  for(const [,request] of post.mock.calls)expect(request).not.toHaveProperty('previewOnly');
  slow.resolve(result(550));
  await Promise.all([old,quiet]);
  expect(progress).not.toHaveBeenCalled();
});

it('shares probes across subscribers, recovers from a failed probe and never promotes partial fares to final',async()=>{
  vi.useFakeTimers();
  const slow=deferred<TravelResponse>(),a=vi.fn(),b=vi.fn(),run=client(true);
  post.mockReturnValueOnce(slow.promise).mockRejectedValueOnce(Error('probe unavailable')).mockResolvedValueOnce(result(550));
  const first=run(tickets,a),second=run(tickets,b);
  await vi.advanceTimersByTimeAsync(3100);
  expect(post).toHaveBeenCalledTimes(3);
  expect(post.mock.calls[0][1]).toMatchObject({refresh:true});
  for(const [,request] of post.mock.calls.slice(1))expect(request).toEqual({archive,queries:[query],previewOnly:true});
  for(const progress of [a,b]){
    expect(progress).toHaveBeenCalledTimes(1);
    expect(progress.mock.calls[0][0].results[0].offers[0].price).toBe(550);
  }
  slow.resolve(result(490));
  for(const answer of await Promise.all([first,second,run(tickets)]))expect(answer.results[0].offers[0].price).toBe(490);
  await vi.advanceTimersByTimeAsync(18000);
  expect(post).toHaveBeenCalledTimes(3);
});

it('ignores a late probe once that ticket batch is final, even while hotels are pending',async()=>{
  vi.useFakeTimers();
  const trainJob=deferred<TravelResponse>(),hotelJob=deferred<TravelResponse>(),late=deferred<TravelResponse>(),progress=vi.fn();
  post.mockReturnValueOnce(trainJob.promise).mockReturnValueOnce(hotelJob.promise).mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce({results:[],hotels:[{query:stay,offers:[room],checkedAt:new Date().toISOString(),notices:[]}]});
  const pending=client(true)(market,progress);
  await vi.advanceTimersByTimeAsync(1100);
  expect(progress.mock.lastCall?.[0].hotels[0].offers).toEqual([room]);
  trainJob.resolve(result(490));
  await vi.advanceTimersByTimeAsync(0);
  expect(progress.mock.lastCall?.[0].results[0].offers[0].price).toBe(490);
  expect(post.mock.calls[2][3]?.aborted).toBe(true);
  late.resolve(result(550));
  await vi.advanceTimersByTimeAsync(0);
  expect(progress).toHaveBeenCalledTimes(2);
  hotelJob.resolve(empty);
  const final=await pending;
  expect(final.results[0].offers[0].price).toBe(490);
  expect(final.hotels).toEqual([]);
});

it('stops polling and suppresses late progress on client cancellation',async()=>{
  vi.useFakeTimers();
  const stop=new AbortController(),slow=deferred<TravelResponse>(),progress=vi.fn();
  post.mockReturnValue(slow.promise);
  const pending=client(true,stop.signal)(tickets,progress);
  await vi.advanceTimersByTimeAsync(1100);
  stop.abort();
  expect(post.mock.calls[1][3]?.aborted).toBe(true);
  slow.resolve(result(550));
  await expect(pending).rejects.toMatchObject({name:'AbortError'});
  await vi.advanceTimersByTimeAsync(18000);
  expect(progress).not.toHaveBeenCalled();
  expect(post).toHaveBeenCalledTimes(2);
});

it('shows a fast provider within 600ms and keeps a slow provider separate from the final answer',async()=>{
  vi.useFakeTimers();
  const slow=deferred<TravelResponse>(),progress=vi.fn();
  post.mockReturnValueOnce(slow.promise).mockResolvedValue(result(430));
  const pending=client(true)(tickets,progress);
  await vi.advanceTimersByTimeAsync(600);
  expect(progress.mock.calls[0][0].results[0].offers[0].price).toBe(430);
  expect(post.mock.calls[1][1]).toMatchObject({previewOnly:true});
  slow.resolve(result(395));
  expect((await pending).results[0].offers[0].price).toBe(395);
});
