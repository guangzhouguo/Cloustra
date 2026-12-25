import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {lookupTravel,TravelCache} from '../src/server/travel/lookup';
import {tourmindConnections} from '../src/server/travel/tourmind-connections';
import {tourmindEnabled} from '../src/server/travel/tourmind';
import {fliggyConnections,fliggyEnabled,fliggyFlights} from '../src/server/travel/fliggy';
import {travelRequest,type ServiceOffer,type TravelQuery} from '../src/shared/trip-services';

// Advertise competing sources even in an unconfigured test environment.
const other=vi.hoisted(()=>vi.fn(async()=>[]));
vi.mock('../src/server/travel/fliggy.js',()=>({
  fliggyEnabled:vi.fn(()=>true),fliggyConnections:vi.fn(),fliggyFlights:vi.fn(),fliggyRail:other,FliggyRateLimit:class extends Error{},
}));
vi.mock('../src/server/travel/tongcheng.js',()=>({airSearchLink:()=>true,airPort:()=>undefined,tongcheng:other}));
vi.mock('../src/server/travel/flight-search.js',async original=>({...await original<object>(),flightSearch:other}));
vi.mock('../src/server/travel/google-flight-page.js',()=>({supportsGooglePage:()=>true,googleFlightPage:other,GoogleFlightPageError:class extends Error{}}));
vi.mock('../src/server/travel/tourmind.js',()=>({tourmindEnabled:vi.fn(()=>true)}));
vi.mock('../src/server/travel/tourmind-connections.js',()=>({tourmindConnections:vi.fn(async()=>[])}));
vi.mock('../src/server/travel/tourmind-flights.js',()=>({supportsTourmindFlights:()=>true,tourmindFlights:other}));
vi.mock('../src/server/travel/flight-providers.js',()=>({
  supportsDeals:()=>true,supportsGlobalDeals:()=>true,supportsExtra:()=>true,tripDeals:other,globalDeals:other,extraFlights:other,
}));
vi.mock('../src/server/travel/lcc-flights.js',()=>({supportsLcc:()=>true,lccFlights:other}));
vi.mock('../src/server/travel/flight-history.js',()=>({addFlightHistory:other}));
vi.mock('../src/server/travel/weather.js',()=>({weather:other}));
vi.mock('../src/server/travel/hotels.js',()=>({hotels:other}));

const query:TravelQuery={mode:'飞机',from:'TFU',to:'KIX',date:'2027-01-19',people:1,bag:false};
const request={archive:'a'.repeat(64),queries:[query]};
const connecting={...request,connectionsOnly:true} as const;
const via:ServiceOffer={source:'飞猪',number:'HU7448 + HU473',operator:'海南航空',date:query.date,from:'TFU',to:'KIX',
  fromZone:'Asia/Shanghai',toZone:'Asia/Tokyo',depart:'17:40',arrive:'11:15',days:1,via:'经 PEK 转机 · 停留 11小时50分',
  seat:'经济舱',price:1200,url:'https://www.fliggy.com/'};
const direct:ServiceOffer={...via,number:'HU1234',depart:'08:00',arrive:'13:00',days:0,via:'直达',price:1600};
const signal=new AbortController().signal;

beforeEach(()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date('2026-12-16T00:00:00Z'));
  vi.stubGlobal('fetch',vi.fn().mockRejectedValue(Error('unexpected network request')));
  vi.mocked(fliggyFlights).mockResolvedValue([direct]);
  vi.mocked(fliggyConnections).mockResolvedValue([via]);
});
afterEach(()=>{
  const network=fetch;
  vi.useRealTimers();vi.unstubAllGlobals();vi.clearAllMocks();
  expect(network).not.toHaveBeenCalled();
});

it('allows a single flight for connection search and preview, rejecting otherwise valid mixed requests',()=>{
  expect(travelRequest.parse(connecting)).toEqual(connecting);
  expect(travelRequest.safeParse({...connecting,previewOnly:true}).success).toBe(true);
  for(const extra of [
    {queries:[]},{queries:[query,query]},{queries:[{...query,mode:'高铁'}]},{queries:[{...query,mode:'火车'}]},
    {hotels:[{city:'大阪',checkIn:query.date,checkOut:'2027-01-21',people:1,rooms:1,maxNight:500}]},
    {transfers:[{from:'成都东站',to:'天府机场',date:query.date,time:'10:00',taxi:true}]},
    {currencies:['JPY']},{compareDidi:true},
  ]){
    expect(travelRequest.safeParse({...request,...extra}).success).toBe(true);
    expect(travelRequest.safeParse({...connecting,...extra}).success).toBe(false);
    expect(travelRequest.safeParse({...connecting,...extra,previewOnly:true}).success).toBe(false);
  }
});

it('queries both complete-itinerary providers before considering separate tickets',async()=>{
  const {results,weather}=await lookupTravel(connecting,signal);
  expect(results).toMatchObject([{query,offers:[via],providers:[{name:'飞猪中转',priced:1,count:1,failed:false},{name:'TourMind 中转',priced:0,count:0,failed:false}]}]);
  expect(weather).toBeUndefined();
  expect(tourmindConnections).toHaveBeenCalledExactlyOnceWith(query,expect.any(AbortSignal));
  expect(fliggyConnections).toHaveBeenCalledExactlyOnceWith(query,expect.any(AbortSignal));
  expect(fliggyFlights).not.toHaveBeenCalled();
  expect(other).not.toHaveBeenCalled();
});

it('isolates both preview and cached fares between connecting and direct lookups, including refresh',async()=>{
  const cache=new TravelCache();
  const preview=async(input:typeof request|typeof connecting)=> (await lookupTravel({...input,previewOnly:true},signal,cache)).results;
  expect(await preview(connecting)).toEqual([]);
  expect(fliggyConnections).not.toHaveBeenCalled();
  expect((await lookupTravel(connecting,signal,cache)).results[0].offers).toEqual([via]);
  expect(await preview(request)).toEqual([]);
  expect(fliggyFlights).not.toHaveBeenCalled();
  expect(other).not.toHaveBeenCalled();
  expect((await lookupTravel(request,signal,cache)).results[0].offers).toEqual([direct]);
  expect((await preview(connecting))[0].offers).toEqual([via]);
  expect((await preview(request))[0].offers).toEqual([direct]);
  expect((await lookupTravel(connecting,signal,cache)).results[0].offers).toEqual([via]);
  expect(fliggyConnections).toHaveBeenCalledTimes(1);
  const fresh={...via,price:1300};
  vi.mocked(fliggyConnections).mockResolvedValueOnce([fresh]);
  await lookupTravel({...connecting,refresh:true},signal,cache);
  expect((await preview(connecting))[0].offers).toEqual([fresh]);
  expect((await lookupTravel(request,signal,cache)).results[0].offers).toEqual([direct]);
  expect(fliggyFlights).toHaveBeenCalledTimes(1);
  expect(fliggyConnections).toHaveBeenCalledTimes(2);
});

it('skips departures already past in the origin time zone and disabled sources',async()=>{
  vi.setSystemTime(new Date('2026-12-16T16:30:00Z')); // Dec 17 in Chengdu
  const past=await lookupTravel({...connecting,queries:[{...query,date:'2026-12-16'}]},signal);
  expect(past.results[0]).toMatchObject({offers:[],notices:[expect.stringContaining('日期已过')]});
  vi.mocked(fliggyEnabled).mockReturnValueOnce(false);
  vi.mocked(tourmindEnabled).mockReturnValueOnce(false);
  const disabled=await lookupTravel(connecting,signal);
  expect(disabled.results[0]).toMatchObject({offers:[],notices:[expect.stringContaining('未启用')]});
  expect(fliggyConnections).not.toHaveBeenCalled();
  expect(fliggyFlights).not.toHaveBeenCalled();
  expect(other).not.toHaveBeenCalled();
});

it('does not substitute or cache direct fares when the connection search fails',async()=>{
  const cache=new TravelCache();
  vi.mocked(tourmindEnabled).mockReturnValueOnce(false);
  vi.mocked(fliggyConnections).mockRejectedValueOnce(new Error('private provider details'));
  const failed=await lookupTravel(connecting,signal,cache);
  expect(failed.results[0]).toMatchObject({offers:[],providers:[{name:'飞猪中转',failed:true}]});
  expect(JSON.stringify(failed)).not.toContain('private provider details');
  expect((await lookupTravel({...connecting,previewOnly:true},signal,cache)).results).toEqual([]);
  expect((await lookupTravel(connecting,signal,cache)).results[0].offers).toEqual([via]);
  expect(fliggyFlights).not.toHaveBeenCalled();
  expect(other).not.toHaveBeenCalled();
});

it('keeps the full second-source fare, without issuing split queries on a failed platform',async()=>{
  vi.mocked(fliggyConnections).mockRejectedValueOnce(new Error('unavailable'));
  vi.mocked(tourmindConnections).mockResolvedValueOnce([{...via,source:'TourMind',taxIncluded:true}]);
  const {results}=await lookupTravel(connecting,signal);
  expect(results[0].offers[0].source).toBe('TourMind');
  expect(results[0].splitTickets).toBeUndefined();
  expect(fliggyFlights).not.toHaveBeenCalled();
  expect(other).not.toHaveBeenCalled();
});

it('isolates two independent tickets from direct search, avoids unconfirmed totals and reuses complete pairs only',async()=>{
  const cache=new TravelCache();
  vi.mocked(fliggyConnections).mockResolvedValue([]);
  const actual={...query,people:4,bag:true};
  const input={...connecting,queries:[actual]};
  const link=(id:string)=>'https://router.feizhu.com/multi/webview?url=https%3A%2F%2Frouter.feizhu.com%2Fws%2F'+id;
  const first:ServiceOffer={...direct,source:'飞猪',url:link('A1'),number:'XY101',from:'TFU T2',to:'PVG T2',depart:'12:30',arrive:'15:20',
    fromZone:'Asia/Shanghai',toZone:'Asia/Shanghai',via:'直达',price:440,seat:'经济舱'};
  const last:ServiceOffer={...first,url:link('B2'),number:'XY200',from:'PVG T2',to:'KIX T1',depart:'19:05',arrive:'22:00',
    toZone:'Asia/Tokyo',price:2751.1};
  vi.mocked(fliggyFlights).mockImplementation(async q=>q.to==='PVG'?[first]:q.from==='PVG'?[last]:[]);
  const r=(await lookupTravel(input,signal,cache)).results[0];
  expect(r.offers).toHaveLength(0);
  expect(r.splitTickets).toEqual([[first,last]]);
  expect(r.providers).toContainEqual({name:'飞猪分段',priced:2,count:2,failed:false});
  for(const [q] of vi.mocked(fliggyFlights).mock.calls)expect(q).toMatchObject({date:query.date,people:4,bag:true,mode:'飞机'});
  expect((await lookupTravel({...input,previewOnly:true},signal,cache)).results[0].splitTickets).toEqual([[first,last]]);
  expect((await lookupTravel({...input,connectionsOnly:undefined,previewOnly:true},signal,cache)).results).toHaveLength(0);
  expect((await lookupTravel({...input,queries:[{...actual,people:3}],previewOnly:true},signal,cache)).results).toHaveLength(0);
});

it('keeps split search failures distinct from an empty through fare and stops calling the blocked supplier',async()=>{
  vi.mocked(fliggyConnections).mockResolvedValue([]);
  vi.mocked(fliggyFlights).mockRejectedValue(Object.assign(Error('sensitive detail'),{httpStatus:429}));
  const r=(await lookupTravel(connecting,signal)).results[0];
  expect(r.providers).toContainEqual({name:'飞猪中转',priced:0,count:0,failed:false});
  expect(r.providers).toContainEqual({name:'飞猪分段',priced:0,count:0,failed:true,issue:'limited'});
  expect(r.notices[0]).toContain('飞猪分段暂时限制查询');
  expect(JSON.stringify(r)).not.toContain('sensitive detail');
  expect(fliggyFlights).toHaveBeenCalledTimes(1);
});
