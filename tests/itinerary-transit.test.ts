import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {publicPage} from '../src/server/travel/public-page';
import {transit} from '../src/server/travel/transit';
import {transferQuery} from '../src/shared/trip-services';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
const get=vi.mocked(publicPage),signal=new AbortController().signal;
const request={from:'南京南站',to:'南京站',date:'2027-01-08',time:'14:30',taxi:true};
const start={location:'118.80,31.97',citycode:'025'},end={location:'118.80,32.09',citycode:'025'};
const geocode=(...geocodes:typeof start[])=>JSON.stringify({status:'1',geocodes});
function stub(route:unknown){
  get.mockResolvedValueOnce(geocode(start)).mockResolvedValueOnce(geocode(end))
    .mockResolvedValueOnce(JSON.stringify({status:'1',route}));
}
beforeEach(()=>{vi.stubEnv('CLOUSTRA_AMAP_KEY','fixture');});
afterEach(()=>{vi.resetAllMocks();vi.unstubAllEnvs();});

it('requests the driving estimate only for an explicit taxi and returns CNY per car for the whole leg',async()=>{
  stub({taxi_cost:'58.50',paths:[{duration:'1501',tolls:'12'},{duration:'1200'}]});
  const result=await transit(transferQuery.parse(request),signal);
  expect(result).toMatchObject({...request,fare:58.5,minutes:26,detail:expect.stringContaining('一辆车')});
  expect(JSON.stringify(result)).not.toContain('fixture');
  expect(get).toHaveBeenCalledTimes(3);
  const url=new URL(get.mock.calls[2][0]);
  expect(url.origin+url.pathname).toBe('https://restapi.amap.com/v3/direction/driving');
  expect(Object.fromEntries(url.searchParams)).toEqual({origin:start.location,destination:end.location,extensions:'all',key:'fixture'});
});
// Isolate each response. Nine sequential routes share the host's geocoding
// window and together exceed a single unit test's five-second deadline.
it.each([undefined,null,0,'','-1','待核实',[],false].map(taxi_cost=>({taxi_cost})))(
  'preserves duration and never substitutes a toll or bus fare for taxi_cost=$taxi_cost',async({taxi_cost})=>{
    stub({taxi_cost,paths:[{duration:600,tolls:'15',cost:'18'}]});
    expect(await transit(request,signal)).toMatchObject({minutes:10,fare:null});
  });
it('rejects an estimate without a driving route',async()=>{
  stub({taxi_cost:60,paths:[]});
  expect(await transit(request,signal)).toBeUndefined();
});
it('requires a configured key and unambiguous same-city endpoints before looking up a taxi',async()=>{
  vi.stubEnv('CLOUSTRA_AMAP_KEY',undefined);
  expect(await transit(request,signal)).toBeUndefined();
  expect(get).not.toHaveBeenCalled();
  vi.stubEnv('CLOUSTRA_AMAP_KEY','fixture');
  for(const destination of [geocode(start,end),geocode({...end,citycode:'021'})]){
    get.mockResolvedValueOnce(geocode(start)).mockResolvedValueOnce(destination);
    expect(await transit(request,signal)).toBeUndefined();
  }
  expect(get).toHaveBeenCalledTimes(4);
});
it('keeps ordinary public transit queries separate from taxi fares',async()=>{
  stub({taxi_cost:50,transits:[{duration:1200,cost:'2',segments:[{bus:{buslines:[{
    name:'1号线',departure_stop:{name:'南京南站'},arrival_stop:{name:'南京站'},
  }]}}]}]});
  expect(await transit({...request,taxi:false},signal)).toMatchObject({fare:2,minutes:20});
  expect(new URL(get.mock.calls[2][0]).pathname).toBe('/v3/direction/transit/integrated');
});
