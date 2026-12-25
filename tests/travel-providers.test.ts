import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {bookingUrl,serviceKey,type ServiceOffer,type TravelQuery} from '../src/shared/trip-services';
import {hotelUrl} from '../src/shared/trip-hotels';
import {lookupRoute,lookupTravel} from '../src/server/travel/lookup';
import {fliggyFlights,fliggyHotels,fliggyRail,FliggyRateLimit} from '../src/server/travel/fliggy';
import {rail} from '../src/server/travel/rail';
import {qunarRail} from '../src/server/travel/qunar-rail';
import {tripHotels} from '../src/server/travel/hotel-pages';

vi.mock(import('../src/server/travel/fliggy.js'),async original=>({...await original(),fliggyEnabled:()=>true,fliggyFlights:vi.fn(),fliggyHotels:vi.fn(),fliggyRail:vi.fn()}));
vi.mock('../src/server/travel/rail.js',()=>({rail:vi.fn()}));
vi.mock('../src/server/travel/qunar-rail.js',()=>({qunarRail:vi.fn()}));
vi.mock('../src/server/travel/hotel-pages.js',()=>({tripHotels:vi.fn(),tongchengHotels:async()=>[]}));
vi.mock('../src/server/travel/weather.js',()=>({weather:async()=>undefined}));
vi.mock(import('../src/server/travel/flight-providers.js'),async original=>({...await original(),tripDeals:async()=>[],extraFlights:async()=>[]}));
vi.mock(import('../src/server/travel/tongcheng.js'),async original=>({...await original(),tongcheng:async()=>[]}));

const signal=new AbortController().signal;
const date='2030-02-05';
const train:TravelQuery={mode:'高铁',date,from:'广州东站',to:'香港西九龙站',people:1,bag:false};
const flight:TravelQuery={...train,mode:'飞机',from:'HND',to:'CTS'};
const address='https://train.qunar.com/train/tickets/guangzhoudong-to-hkwestkowloon/'+date;
const link='https://router.feizhu.com/multi/webview?url='+encodeURIComponent('https://router.feizhu.com/ws/kx2-Y');
const service:ServiceOffer={source:'去哪儿',operator:'中国铁路',number:'G6551',date,from:'广州东',to:'香港西九龙',
  depart:'07:25',arrive:'09:07',days:0,price:215,seat:'二等座',url:address};
const input={archive:'a'.repeat(64),queries:[train,train,flight],hotels:[
  {city:'上海',checkIn:date,checkOut:'2030-02-06',rooms:1,people:2,maxNight:400},
]};
beforeEach(()=>{
  vi.stubEnv('CLOUSTRA_SERPAPI_KEY',undefined);
  vi.mocked(fliggyFlights).mockResolvedValue([{...service,operator:'AIRDO',from:'HND',to:'CTS',number:'HD031',seat:'经济舱',source:'飞猪',url:link,price:749}]);
  vi.mocked(fliggyRail).mockResolvedValue([{...service,source:'飞猪',url:link,price:null}]);
  vi.mocked(rail).mockRejectedValue(Error('HTTP 500'));
  vi.mocked(qunarRail).mockResolvedValue([service]);
  vi.mocked(tripHotels).mockResolvedValue([]);
  vi.mocked(fliggyHotels).mockResolvedValue([{name:'测试酒店',nightly:299,kind:'reference',source:'飞猪',url:link}]);
});
afterEach(()=>{vi.resetAllMocks();vi.unstubAllEnvs();});

it('runs all enabled platforms, deduplicates searches and reports unpriced and unavailable sources separately',async()=>{
  const {results,hotels}=await lookupTravel(input,signal);
  expect(qunarRail).toHaveBeenCalledTimes(1);
  expect(results[0].offers.map(o=>o.price)).toEqual([215,null]);
  expect(results[0].providers).toEqual([
    {name:'携程火车票',priced:0,count:0,failed:true},{name:'去哪儿',priced:1,count:1,failed:false},{name:'飞猪',priced:0,count:1,failed:false},
  ]);
  expect(results[1].offers).toMatchObject([{source:'飞猪',number:'HD031',price:749}]);
  expect(hotels?.[0].offers).toMatchObject([{source:'飞猪',nightly:299,kind:'reference'}]);
  expect(hotels?.[0].providers).toContainEqual({name:'飞猪',count:1,priced:1,references:1,failed:false});
});

it('retains valid alternatives and surfaces the provider pause without reporting a sold-out route',async()=>{
  vi.mocked(fliggyRail).mockRejectedValue(new FliggyRateLimit());
  vi.mocked(fliggyHotels).mockRejectedValue(new FliggyRateLimit());
  const {results,hotels}=await lookupTravel(input,signal);
  expect(results[0].offers).toEqual([service]);
  for(const r of [results[0],hotels![0]]){
    expect(r.notices.join('')).toContain('飞猪暂时限制查询');
    expect(r.providers?.find(p=>p.name==='飞猪')).toMatchObject({failed:true,issue:'limited'});
  }
});

it('keeps a late train and the cheapest prices when duplicate sellers exceed the response limit',async()=>{
  const rows=Array.from({length:300},(_,i)=>({...service,number:'G'+(100+i),depart:i===299?'23:59':'07:25',days:i===299?1:0}));
  const {offers}=await lookupRoute(train,signal,[
    ['携程火车票',async()=>rows.map(o=>({...o,price:230,source:'携程火车票',url:'https://m.ctrip.com/'}))],
    ['去哪儿',async()=>rows],
  ]);
  expect(offers).toHaveLength(420);
  expect(new Set(offers.map(serviceKey)).size).toBe(300);
  expect(offers.filter(o=>o.price===215)).toHaveLength(300);
  expect(offers.at(-1)?.depart).toBe('23:59');
});

it('allows only the exact rail ticket path and FlyAI short links for the new providers',()=>{
  expect(bookingUrl(address)).toBe(true);
  expect(hotelUrl(address)).toBe(false);
  expect(bookingUrl(address+'?goto=x')).toBe(false);
  expect(bookingUrl(address.replace('/train/tickets','/out'))).toBe(false);
  for(const check of [bookingUrl,hotelUrl]){
    expect(check(link)).toBe(true);
    for(const bad of [link+'#other',link+'&url=bad',link.replace('https:','http:'),link.replace('router.feizhu.com%2F','attacker.invalid%2F'),link.replace('/multi/','/wrong/'),link.replace('https://','https://name@')])expect(check(bad)).toBe(false);
  }
});
