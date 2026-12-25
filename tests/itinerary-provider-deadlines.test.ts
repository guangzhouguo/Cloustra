import {setImmediate} from 'node:timers/promises';
import {afterEach,expect,it,vi} from 'vitest';
import {publicPage} from '../src/server/travel/public-page';
import {lookupRoute,lookupTravel,TravelCache} from '../src/server/travel/lookup';
import {hotels} from '../src/server/travel/hotels';
import {tripHotels,tongchengHotels} from '../src/server/travel/hotel-pages';
import type {TravelQuery,ServiceOffer} from '../src/shared/trip-services';
import type {HotelOffer} from '../src/shared/trip-hotels';

vi.mock('../src/server/travel/hotel-pages.js',()=>({tripHotels:vi.fn(),tongchengHotels:vi.fn()}));
afterEach(()=>{vi.restoreAllMocks();vi.resetAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();});
const signal=new AbortController().signal;
const query:TravelQuery={mode:'高铁',from:'北京南站',to:'上海虹桥站',date:'2099-01-03',people:1,bag:false};
const train:ServiceOffer={date:query.date,from:query.from,to:query.to,source:'携程',operator:'中国铁路',url:'https://m.ctrip.com/',
  number:'G15',seat:'二等座',price:550,depart:'09:10',arrive:'13:45',days:0};
const stay={city:'拉萨',people:2,rooms:1,checkIn:'2099-01-03',checkOut:'2099-01-04',maxNight:500};
const room:HotelOffer={name:'示例酒店',url:'https://hk.trip.com/hotels/',kind:'exact',source:'Trip.com',nightly:300,total:300};
const timeout=()=>new DOMException('internal detail','TimeoutError');
const slow=()=>new Promise<never>(()=>{});

it('retains settled train offers on a deadline even if a second provider ignores abort and one throws synchronously',async()=>{
  const deadline=new AbortController();
  const result=lookupRoute(query,deadline.signal,[['携程',async()=>[train]],['慢站',slow],['坏站',()=>{throw Error('internal detail');}]]);
  await setImmediate();
  deadline.abort(timeout());
  const v=await result;
  expect(v.offers).toEqual([train]);
  expect(v.providers?.map(p=>p.failed)).toEqual([false,true,true]);
  expect(v.notices).toContain('慢站查询超时，请稍后重查。');
  expect(v.providers?.[1].issue).toBe('timeout');
  expect(v.notices).toContain('坏站暂时无法核实，请在原站查看。');
  expect(JSON.stringify(v)).not.toContain('internal detail');
});

it('delivers a completed hotel quote to both active readers when one site times out and retries on the next request',async()=>{
  vi.stubEnv('CLOUSTRA_SERPAPI_KEY',undefined);
  const clock=new AbortController();
  const spy=vi.spyOn(AbortSignal,'timeout').mockReturnValue(clock.signal);
  vi.mocked(tripHotels).mockResolvedValue([room]);
  vi.mocked(tongchengHotels).mockImplementationOnce(slow).mockResolvedValue([]);
  const cache=new TravelCache(),request={queries:[],hotels:[stay],archive:'a'.repeat(64)};
  const load=()=>lookupTravel(request,signal,cache);
  const pending=Promise.all([load(),load()]);
  await setImmediate();
  clock.abort(timeout());
  spy.mockRestore();
  for(const r of await pending){
    expect(r.hotels?.[0].offers).toEqual([room]);
    expect(r.hotels?.[0].notices.join()).toContain('同程旅行查询超时');
    expect(r.hotels?.[0].providers?.find(p=>p.name==='同程旅行')?.issue).toBe('timeout');
  }
  expect(tripHotels).toHaveBeenCalledTimes(1);
  await load();await load();
  expect(tripHotels).toHaveBeenCalledTimes(2);
  expect(tongchengHotels).toHaveBeenCalledTimes(2);
});

it('does not expose completed hotel quotes after cancellation',async()=>{
  const stop=new AbortController();
  vi.stubEnv('CLOUSTRA_SERPAPI_KEY',undefined);
  vi.mocked(tripHotels).mockResolvedValue([room]);
  vi.mocked(tongchengHotels).mockImplementationOnce(slow);
  const pending=hotels(stay,stop.signal);
  await setImmediate();
  stop.abort();
  await expect(pending).rejects.toMatchObject({name:'AbortError'});
});

const rail='https://train.qunar.com/train/tickets/beijingnan-to-shanghaihongqiao/2099-01-03';
it('recovers one transient public railway GET without multiplying requests across parallel legs or renewing its deadline',async()=>{
  const request=vi.fn().mockResolvedValueOnce(new Response('down',{status:503})).mockResolvedValueOnce(new Response('down',{status:502}))
    .mockResolvedValueOnce(new Response('ok'));
  vi.stubGlobal('fetch',request);
  const first=publicPage(rail,signal);
  await expect(publicPage(rail.replace('01-03','01-04'),signal)).rejects.toMatchObject({httpStatus:502});
  await expect(first).resolves.toBe('ok');
  expect(request).toHaveBeenCalledTimes(3);
  const [original,,retry]=request.mock.calls;
  expect(retry[0].href).toBe(rail);
  expect(retry[1]).toEqual({credentials:'omit',redirect:'error',signal:original[1].signal});
});

it('never replays a rate limit, access denial, API, credential-bearing query or Retry-After',async()=>{
  const page='https://m.ly.com/travel/flight/CTU-NKG?date=2099-01-03';
  const request=vi.fn();
  vi.stubGlobal('fetch',request);
  for(const [url,status] of [[page+'&token=fixture',502],['https://serpapi.com/search.json',503],
    ['https://restapi.amap.com/v3/geocode/geo',504],[page,401],[page,403],[page,429]] as const){
    request.mockResolvedValueOnce(new Response(null,{status}));
    await expect(publicPage(url,signal)).rejects.toMatchObject({httpStatus:status});
  }
  request.mockResolvedValueOnce(new Response(null,{status:503,headers:{'Retry-After':'1'}}));
  await expect(publicPage('https://kyfw.12306.cn/otn/resources/js/framework/station_name.js',signal)).rejects.toMatchObject({httpStatus:503});
  expect(request).toHaveBeenCalledTimes(7);
});

it('cancels a deferred retry when the user stops or a parallel lookup receives a refusal',async()=>{
  const request=vi.fn().mockResolvedValueOnce(new Response(null,{status:502})).mockResolvedValueOnce(new Response(null,{status:504}))
    .mockResolvedValueOnce(new Response(null,{status:429}));
  vi.stubGlobal('fetch',request);
  const stop=new AbortController();
  const pending=publicPage('https://flights.ch.com/flight-date/SHA-NKG/',stop.signal);
  await setImmediate();
  stop.abort();
  await expect(pending).rejects.toMatchObject({name:'AbortError'});
  const link='https://m.ctrip.com/html5/trains/beijing-shanghai/?dDate=2099-01-03';
  const first=publicPage(link,signal);
  await setImmediate();
  await expect(publicPage(link,signal)).rejects.toMatchObject({httpStatus:429});
  await expect(first).rejects.toMatchObject({httpStatus:504});
  expect(request).toHaveBeenCalledTimes(3);
});
