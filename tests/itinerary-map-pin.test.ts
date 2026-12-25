import {afterEach,expect,it,vi} from 'vitest';
import {amapLocation,mapInput,pinProblem} from '../src/shared/trip-map-pin';
import {lookupTransfers} from '../src/server/travel/transit';
import {withTravelSettings} from '../src/server/travel/source-context';
import {publicPage} from '../src/server/travel/public-page';
import {didiEstimate} from '../src/server/travel/didi';
import {fetchTransfers} from '../src/client/itinerary/transfer-queries';
import {apiPost} from '../src/client/api';
import type {TransferQuery} from '../src/shared/trip-services';
import type {Itinerary} from '../src/shared/itinerary';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
vi.mock('../src/server/travel/didi.js',()=>({didiEstimate:vi.fn()}));
vi.mock('../src/client/api',()=>({apiPost:vi.fn()}));
const page=vi.mocked(publicPage);
const signal=new AbortController().signal;
const pin='高德坐标(104.065,30.658)';
const q:TransferQuery={from:pin,to:'成都东站',taxi:true,date:'2099-01-07',time:'10:55',provider:'高德'};
const lookup=(queries:TransferQuery[])=>withTravelSettings({CLOUSTRA_AMAP_KEY:'mock',CLOUSTRA_DIDI_MCP_KEY:'mock'},
  ()=>lookupTransfers(queries,signal,undefined,true));
const json=(body:object)=>JSON.stringify({status:1,...body});
afterEach(()=>{vi.resetAllMocks();});

it('retains a pasted picker longitude first, accepting Chinese punctuation but never inferring a coordinate system',()=>{
  expect(mapInput('104.065， 30.658')).toEqual(pin);
  expect(amapLocation(pin)).toEqual('104.065,30.658');
  for(const raw of ['30.2,104.3','0.5,0.2','入口 高德坐标(120.3,30.1)','高德坐标(120.3,30.1)XXX','180.0,40.0','120.1234567,28.123']){
    expect(pinProblem(raw,true)).toContain('经度');
  }
  expect(mapInput(' 义乌市后宅街道 ')).toBe('义乌市后宅街道');
});
it('uses the pin for both directions, not a reverse-geocoded centroid, and skips DiDi even with ride comparison enabled',async()=>{
  page.mockImplementation(async url=>{
    const {pathname,searchParams:p}=new URL(url);
    if(pathname.endsWith('/regeo')&&p.get('location')==='104.065,30.658'){
      return json({regeocode:{addressComponent:{city:'成都市',citycode:'028',adcode:'510104'},location:'104.1,30.7'}});
    }
    if(pathname.endsWith('/geo')&&p.get('address')==='成都东站')
      return json({geocodes:[{city:'成都市',level:'兴趣点',citycode:'028',location:'104.14,30.6'}]});
    if(pathname.endsWith('/driving')&&[p.get('origin'),p.get('destination')].sort().join('|')==='104.065,30.658|104.14,30.6')
      return json({route:{taxi_cost:28,paths:[{duration:1380}]}});
    throw Error('unexpected endpoint');
  });
  const result=await lookup([q,{...q,from:q.to,to:q.from}]);
  expect(result.transfers?.map(t=>t.fare)).toEqual([28,28]);
  expect(page.mock.calls.filter(([url])=>url.includes('/regeo'))).toHaveLength(1);
  expect(didiEstimate).not.toHaveBeenCalled();
});
it('keeps coordinates out of legacy requests, malformed lookups and providers without explicit consent',async()=>{
  const baidu={...q,provider:'百度' as const};
  await lookup([{...q,provider:undefined},{...q,from:'高德坐标(140.7,120.1)'}]);
  await withTravelSettings({CLOUSTRA_BAIDU_MAP_AK:'mock'},()=>lookupTransfers([baidu],signal));
  expect(page).not.toHaveBeenCalled();
  const data={serviceSearch:true,mapSearch:true,archive:'a'.repeat(64),mapProvider:'高德'} as Itinerary;
  const result=await fetchTransfers(data,[q],signal);
  expect(result.transferIssues?.[0].reason).toContain('不支持');
  await fetchTransfers({...data,mapProvider:'百度'},[baidu],signal);
  expect(apiPost).not.toHaveBeenCalled();
});
it('rejects an unverified pin or an unsupported region before asking for a fare',async()=>{
  page.mockImplementation(async url=>url.includes('/regeo')?json({regeocode:{addressComponent:{adcode:'810000',citycode:'0852'}}}):
    json({geocodes:[{citycode:'028',location:'104.14,30.6'}]}));
  const result=await lookup([q]);
  expect(result.transfers).toHaveLength(0);
  expect(result.transferIssues?.[0].endpoint).toBe('from');
  expect(page.mock.calls.some(([url])=>url.includes('direction/'))).toBe(false);
});
