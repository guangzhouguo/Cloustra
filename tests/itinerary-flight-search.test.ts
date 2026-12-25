import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {flightSearch} from '../src/server/travel/flight-search';
import {publicPage} from '../src/server/travel/public-page';
import {withTravelSettings} from '../src/server/travel/source-context';
import {serviceOffer,type TravelQuery} from '../src/shared/trip-services';

vi.mock('../src/server/travel/public-page',()=>({publicPage:vi.fn()}));
const key='synthetic-test-key',signal=new AbortController().signal;
beforeEach(()=>{vi.stubEnv('CLOUSTRA_SERPAPI_KEY',key);});
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks();});
const query:TravelQuery={mode:'飞机',from:'成都天府国际机场',to:'南京',date:'2026-12-25',people:2,bag:true};
const flight={
  departure_airport:{id:'TFU',time:'2026-12-25 08:05'},
  arrival_airport:{id:'NKG',time:'2026-12-25 10:10'},
  flight_number:'3U 6911',airline:'Sichuan Airlines',duration:125,travel_class:'Economy',
};
const direct={price:550,flights:[flight],type:'One way',booking_token:'private-token'};
const params={engine:'google_flights',currency:'CNY',outbound_date:query.date,adults:1,type:2};
const response={
  search_metadata:{status:'Success',google_flights_url:'https://invalid.example/?api_key='+key},
  search_parameters:params,best_flights:[direct],
};
const mock=(data:unknown)=>vi.mocked(publicPage).mockResolvedValueOnce(JSON.stringify(data));

it('skips unconfigured or unsupported searches before any network request',async()=>{
  expect(await flightSearch({...query,mode:'高铁'},signal)).toEqual([]);
  expect(await flightSearch({...query,from:'不明机场'},signal)).toEqual([]);
  vi.stubEnv('CLOUSTRA_SERPAPI_KEY',undefined);
  expect(await flightSearch(query,signal)).toEqual([]);
  expect(publicPage).not.toHaveBeenCalled();
});
it('requests one adult and returns normalized direct CNY fares and a fresh public airport/date link',async()=>{
  mock({...response,other_flights:[{...direct,price:499}]});
  const results=await flightSearch(query,signal);
  const [url,abort]=vi.mocked(publicPage).mock.calls[0];
  const request=new URL(url);
  expect(abort).toBe(signal);
  expect(request.origin+request.pathname).toBe('https://serpapi.com/search.json');
  expect(Object.fromEntries(request.searchParams)).toMatchObject({
    engine:'google_flights',type:'2',adults:'1',stops:'1',currency:'CNY',travel_class:'1',
    departure_id:'TFU',arrival_id:'NKG',outbound_date:query.date,api_key:key,
  });
  expect(results).toHaveLength(1);
  const row=serviceOffer.parse(results[0]);
  expect(row).toMatchObject({source:'Google Flights',number:'3U6911',price:499,depart:'08:05',arrive:'10:10',days:0,from:'TFU',to:'NKG'});
  const link=new URL(row.url);
  expect(link.origin+link.pathname).toBe('https://www.google.com/travel/flights');
  expect(link.searchParams.get('q')).toMatch(/TFU.*NKG.*2026-12-25/);
  expect(JSON.stringify(results)).not.toMatch(/synthetic-test-key|api_key|private-token|invalid.example/);
});
it('不将未说明的 API 票价当作已含税，行李费只读取所选报价明示的条款',async()=>{
  mock({...response,best_flights:[{...direct,extensions:['Taxes and fees included','1 checked bag included',key]}]});
  const result=await flightSearch(query,signal);
  expect(result).toMatchObject([{taxIncluded:true,bag:'含托运 1 件'}]);
  expect(JSON.stringify(result)).not.toContain(key);
  mock({...response,best_flights:[{...direct,extensions:['Taxes and fees included','1 checked bag included']}],
    other_flights:[{...direct,price:500,extensions:['Checked baggage for a fee','1 carry-on bag included']}]});
  const quotes=await flightSearch(query,signal);
  expect(quotes).toHaveLength(2);
  const [cheap,included]=quotes;
  expect(included).toMatchObject({price:550,taxIncluded:true,bag:'含托运 1 件'});
  expect(cheap).toMatchObject({price:500,bag:'不含免费托运'});
  expect(cheap.taxIncluded).toBeUndefined();
});

it('requests both airports only for an unrestricted city and checks the actual overnight leg',async()=>{
  const overnight={...flight,departure_airport:{id:'CTU',time:'2026-12-25 23:05'},arrival_airport:{id:'PVG',time:'2026-12-26 01:10'}};
  mock({...response,best_flights:[{...direct,flights:[overnight]}]});
  const results=await flightSearch({...query,from:'成都',to:'上海'},signal);
  const args=new URL(vi.mocked(publicPage).mock.calls[0][0]).searchParams;
  expect(args.get('departure_id')).toBe('CTU,TFU');expect(args.get('arrival_id')).toBe('SHA,PVG');
  expect(results).toMatchObject([{from:'CTU',to:'PVG',days:1}]);
});
it('rejects wrong dates, airports, indirect itineraries, unknown cabins, bad durations and missing prices',async()=>{
  const badLegs=[
    {...flight,departure_airport:{...flight.departure_airport,id:'CTU'}},
    {...flight,departure_airport:{...flight.departure_airport,time:'2026-12-24 08:05'}},
    {...flight,arrival_airport:{...flight.arrival_airport,id:'SHA'}},
    {...flight,duration:225},{...flight,travel_class:'Business'},{...flight,airline:key},
  ];
  mock({...response,best_flights:[...badLegs.map(f=>({...direct,flights:[f]})),
    {...direct,flights:[flight,flight]},{...direct,layovers:[{}]},{...direct,type:'Round trip'},{...direct,price:null}]});
  expect(await flightSearch(query,signal)).toEqual([]);
});
it('never forwards provider errors, unexpected currency or the authenticated request URL',async()=>{
  for(const bad of [{error:key},{...response,search_parameters:{...params,currency:'USD'}}]){
    mock(bad);
    await expect(flightSearch(query,signal)).rejects.toThrow(/^Google Flights 暂时无法核实。$/);
  }
  vi.mocked(publicPage).mockImplementationOnce(async url=>{throw Error(url);});
  await expect(flightSearch(query,signal)).rejects.toThrow(/^Google Flights 暂时无法核实。$/);
});
it('keeps application credentials request-local and exposes only safe diagnostic status codes',async()=>{
  expect(await withTravelSettings({},()=>flightSearch(query,signal))).toEqual([]);
  expect(publicPage).not.toHaveBeenCalled();
  for(const status of [401,403,429,500]){
    vi.mocked(publicPage).mockImplementationOnce(async url=>{throw Object.assign(Error(url),{httpStatus:status});});
    const result=withTravelSettings({CLOUSTRA_SERPAPI_KEY:'local-sample'},()=>flightSearch(query,signal));
    await expect(result).rejects.toThrow(/^Google Flights 暂时无法核实。$/);
    const error=await result.catch(e=>e);
    expect(error.httpStatus).toBe(status===500?undefined:status);
    expect(JSON.stringify(error)).not.toContain('local-sample');
    expect(new URL(vi.mocked(publicPage).mock.calls.at(-1)![0]).searchParams.get('api_key')).toBe('local-sample');
  }
});
it('checks time zones and international airport codes without sending a free-form location',async()=>{
  const eastbound={...flight,departure_airport:{id:'PVG',time:'2026-12-25 15:00'},
    arrival_airport:{id:'NRT',time:'2026-12-25 18:40'},duration:160};
  mock({...response,best_flights:[{...direct,flights:[eastbound]},
    {...direct,flights:[{...eastbound,duration:220}]},
    {...direct,flights:[{...eastbound,arrival_airport:{...eastbound.arrival_airport,id:'HND'}}]}]});
  const results=await flightSearch({...query,from:'上海浦东国际机场',to:'东京成田国际机场'},signal);
  expect(results).toMatchObject([{from:'PVG',to:'NRT',fromZone:'Asia/Shanghai',toZone:'Asia/Tokyo',days:0}]);
  expect(Object.fromEntries(new URL(vi.mocked(publicPage).mock.calls[0][0]).searchParams)).toMatchObject({departure_id:'PVG',arrival_id:'NRT'});
});
it('accepts an arrival on the previous civil day across the date line',async()=>{
  mock({...response,best_flights:[{...direct,flights:[{...flight,departure_airport:{id:'NRT',time:'2026-12-25 01:00'},
    arrival_airport:{id:'HNL',time:'2026-12-24 13:00'},duration:420}]}]});
  expect(await flightSearch({...query,from:'NRT',to:'HNL'},signal)).toMatchObject([{days:-1,fromZone:'Asia/Tokyo',toZone:'Pacific/Honolulu'}]);
});
