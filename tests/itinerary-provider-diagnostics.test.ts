import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {afterEach,expect,it,vi} from 'vitest';
import {TravelSources} from '../src/client/itinerary/TravelSources';
import {lookupRoute} from '../src/server/travel/lookup';
import {hotels} from '../src/server/travel/hotels';
import {tripHotels,tongchengHotels} from '../src/server/travel/hotel-pages';
import {GoogleFlightPageError} from '../src/server/travel/google-flight-page';
import {FliggyRateLimit} from '../src/server/travel/fliggy';
import {ProviderQueryError} from '../src/server/travel/provider-results';
import type {TravelQuery,ServiceOffer} from '../src/shared/trip-services';
import type {ProviderResult} from '../src/shared/trip-links';

vi.mock('../src/server/travel/hotel-pages.js',()=>({tripHotels:vi.fn(),tongchengHotels:vi.fn()}));
afterEach(()=>{vi.resetAllMocks();vi.unstubAllEnvs();});
const signal=new AbortController().signal;
const query:TravelQuery={mode:'飞机',from:'TFU T2',to:'PVG T1',date:'2099-01-03',people:4,bag:true};
const flight:ServiceOffer={date:query.date,from:query.from,to:query.to,source:'同程旅行',operator:'测试航空',url:'https://m.ly.com/',
  number:'XY102',seat:'经济舱',price:550,depart:'09:10',arrive:'11:45',days:0};
const html=(providers?:ProviderResult[])=>renderToStaticMarkup(createElement(TravelSources,{providers}));
const reject=(reason:unknown)=>async()=>{throw reason;};

it('distinguishes refusal, throttling, busy queues, browser failures and timeouts without echoing error text',async()=>{
  const secret='private-upstream-data';
  const glass=new GoogleFlightPageError('limited');
  glass.message=secret;
  const r=await lookupRoute(query,signal,[
    ['飞猪',reject(new FliggyRateLimit(403))],['TourMind',reject(Object.assign(Error(secret),{httpStatus:429}))],
    ['队列',reject(new ProviderQueryError('busy',secret))],['Google Flights',reject(glass)],
    ['航班',reject(Object.assign(Error(secret),{httpStatus:504}))],['同程旅行',async()=>[flight]],
  ]);
  expect(r.offers).toEqual([flight]);
  expect(r.providers?.map(p=>p.issue)).toEqual(['denied','limited','busy','limited','timeout',undefined]);
  const output=html(r.providers);
  for(const text of ['飞猪 · 访问被拒','TourMind · 查询受限','查询繁忙','超时','同程旅行 · 1 条有价'])expect(output).toContain(text);
  expect(JSON.stringify(r)+output).not.toContain(secret);
});

it('distinguishes a timetable from a rejected date, invalid payload, terminal constraint and an empty result',async()=>{
  const r=await lookupRoute(query,signal,[
    ['时刻表',async()=>[{...flight,price:null}]],['另一天',async()=>[{...flight,date:'2099-01-05'}]],
    ['无效',async()=>[{...flight,url:'https://private.example/'}]],['不符',async()=>[{...flight,to:'PVG T2'}]],
    ['为空',async()=>[]],
  ]);
  expect(r.offers).toHaveLength(1);
  expect(r.notices[0]).toContain('仅查到班次时刻');
  expect(r.providers?.map(p=>p.issue)).toEqual([undefined,'date','invalid','terminal',undefined]);
  const output=html(r.providers);
  for(const text of ['仅时刻','日期未核实','未通过核对','未匹配指定航站楼','暂无合适报价'])expect(output).toContain(text);
  expect(JSON.stringify(r)).not.toContain('private.example');
  const terminal=await lookupRoute(query,signal,[['不符',async()=>[{...flight,to:'PVG'}]]]);
  expect(terminal.notices[0]).toContain('请核对航站楼');
});

it('distinguishes unusable hotel rows from a real room cap and labels starting prices separately',async()=>{
  for(const k of ['CLOUSTRA_SERPAPI_KEY','CLOUSTRA_FLYAI_LIVE','CLOUSTRA_TOURMIND_LIVE'])vi.stubEnv(k,undefined);
  const stay={city:'拉萨',people:2,rooms:1,checkIn:'2099-01-03',checkOut:'2099-01-04',maxNight:500};
  const room={name:'示例酒店',url:'https://hk.trip.com/hotels/',kind:'reference' as const,source:'Trip.com',nightly:300};
  vi.mocked(tongchengHotels).mockResolvedValue([]);
  vi.mocked(tripHotels).mockResolvedValueOnce([{...room,url:'https://private.example/'}])
    .mockResolvedValueOnce([{...room,nightly:501}]).mockResolvedValueOnce([room]);
  const bad=await hotels(stay,signal);
  expect(bad.providers?.[0].issue).toBe('invalid');
  expect(bad.notices.join()).not.toContain('限价');
  const above=await hotels(stay,signal);
  expect(above.providers?.[0].issue).toBe('overCap');
  expect(above.notices[0]).toContain('调整日期或预算');
  const ref=await hotels(stay,signal);
  expect(html(ref.providers)).toContain('Trip.com · 1 条参考起价');
  expect(html(ref.providers)).not.toContain('tc-priced');
});

it('keeps older host counters readable, including historical and unconverted rates',()=>{
  const output=html(['Aviasales','LCCjp','旧版来源'].map(name=>({name,failed:name==='旧版来源',count:1,priced:0})));
  for(const text of ['仅历史参考价','汇率待核','暂不可用'])expect(output).toContain(text);
  expect(html()).toBe('');
});
