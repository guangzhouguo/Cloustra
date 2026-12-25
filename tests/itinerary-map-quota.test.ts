import {afterEach,expect,it,vi} from 'vitest';
import {lookupTransfers} from '../src/server/travel/transit';
import {publicPage} from '../src/server/travel/public-page';
import type {TransferQuery} from '../src/shared/trip-services';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
const page=vi.mocked(publicPage);
afterEach(()=>{vi.resetAllMocks();vi.unstubAllEnvs();});
const taxi:TransferQuery={provider:'百度',from:'成都东站',to:'春熙路',taxi:true,date:'2027-04-10',time:'09:30'};

it('shares the Baidu geocoding window across trips and cancels queued calls without delaying driving',async()=>{
  vi.stubEnv('CLOUSTRA_MAP_PROVIDER','baidu');
  vi.stubEnv('CLOUSTRA_BAIDU_MAP_AK','sample-key');
  const starts:number[]=[],addresses:string[]=[];
  let drive=0;
  page.mockImplementation(async url=>{
    const address=new URL(url).searchParams.get('address');
    if(address){
      starts.push(performance.now());addresses.push(address);
      return JSON.stringify({status:0,result:{location:{lng:104+starts.length/100,lat:30.6},precise:1,confidence:99}});
    }
    drive++;return JSON.stringify({status:0,result:{routes:[{taxi_fee:25,duration:900}]}});
  });
  const signal=new AbortController().signal;
  const first=lookupTransfers([taxi],signal);
  const second=lookupTransfers([{...taxi,from:'成都南站',to:'宽窄巷子'}],signal);
  const stop=new AbortController();
  const cancelled=lookupTransfers([{...taxi,from:'不发送甲',to:'不发送乙'}],stop.signal);
  stop.abort();
  await first;
  expect(starts).toHaveLength(3);
  expect(drive).toBe(1);
  expect((await cancelled).transfers).toHaveLength(0);
  expect((await second).transfers[0].fare).toBe(25);
  expect(addresses).toEqual(['成都东站','春熙路','成都南站','宽窄巷子']);
  expect(starts[3]-starts[0]).toBeGreaterThanOrEqual(980);
});

it('stops a restricted map batch without repeatedly querying every new point',async()=>{
  vi.stubEnv('CLOUSTRA_MAP_PROVIDER','amap');
  vi.stubEnv('CLOUSTRA_AMAP_KEY','sample-key');
  page.mockResolvedValue(JSON.stringify({status:'0',infocode:'10010'}));
  const queries=Array.from({length:6},(_,i)=>({...taxi,from:'中山路'+i+'号',provider:'高德' as const}));
  const r=await lookupTransfers(queries,new AbortController().signal);
  // An immediate denial reaches queued reservations before they are sent.
  expect(page).toHaveBeenCalledTimes(1);
  expect(r.transferIssues).toHaveLength(6);
  expect(r.transferIssues?.every(i=>i.blocked&&i.reason.includes('工单'))).toBe(true);
});

it('paces bursts of Amap geocoding from multiple routes and preserves successful taxi prices',async()=>{
  vi.stubEnv('CLOUSTRA_MAP_PROVIDER','amap');
  vi.stubEnv('CLOUSTRA_AMAP_KEY','sample-key');
  const starts:number[]=[];
  page.mockImplementation(async url=>{
    if(new URL(url).pathname.endsWith('geocode/geo')){
      starts.push(performance.now());
      return JSON.stringify({status:'1',count:'1',geocodes:[{location:'104.0'+starts.length+',30.6',citycode:'028'}]});
    }
    return JSON.stringify({status:'1',route:{taxi_cost:35,paths:[{duration:900}]}});
  });
  const queries=Array.from({length:3},(_,i)=>({...taxi,from:'中山路'+i+'号',to:'人民路1号',provider:'高德' as const}));
  const out=await lookupTransfers(queries,new AbortController().signal);
  expect(starts).toHaveLength(4);
  expect(starts[3]-starts[0]).toBeGreaterThanOrEqual(980);
  expect(out.transfers.map(r=>r.fare)).toEqual([35,35,35]);
});
