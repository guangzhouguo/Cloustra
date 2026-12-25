import {afterEach,expect,it,vi} from 'vitest';
import {sameStop} from '../src/client/itinerary/saved-stops';
import {canSharePickup} from '../src/client/itinerary/TransferEditor';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {lookupTransfers} from '../src/server/travel/transit';
import {withTravelSettings} from '../src/server/travel/source-context';
import {publicPage} from '../src/server/travel/public-page';
import type {TransferQuery} from '../src/shared/trip-services';
import type {PlanLeg} from '../src/shared/trip-plan';

vi.mock('../src/server/travel/public-page.js',()=>({publicPage:vi.fn()}));
const page=vi.mocked(publicPage);
afterEach(()=>{page.mockReset();});
const query:TransferQuery={from:'武汉',to:'武汉天河国际机场',provider:'高德',date:'2027-05-02',time:'10:00',taxi:true};
const run=(...queries:TransferQuery[])=>withTravelSettings({CLOUSTRA_AMAP_KEY:'fixture-only'},()=>
  lookupTransfers(queries,new AbortController().signal,'2026-12-16'));
const station={name:'汉口站',cityname:'武汉市',adname:'江汉区',typecode:'150200',location:'114.25,30.62'};
const metro={...station,name:'江汉路(地铁站)',typecode:'150500',address:'2号线;6号线',location:'114.29,30.58'};
const result=(pois:unknown[])=>JSON.stringify({status:'1',pois,count:pois.length});

it('shares a city-only POI query across outbound and inbound anchors and never routes an unconfirmed point',async()=>{
  page.mockResolvedValue(result([
    {...station,name:'天河机场站'}, {...station,name:'成都东站',cityname:'成都市'},
    {...station,name:'宾馆',typecode:'100103'}, {...station,name:'武汉站(东进站口)',typecode:'150202'},
    {...metro,name:'在建(地铁站)',address:'(规划)2号线'}, {...station,name:'fixture-only站'},
    {...station,name:'失效站',location:'0,0'}, {...station,name:'外链https://example.org站'},
    station,station,{...station,name:'武汉站'},{...station,name:'武昌站'},metro,
  ]));
  const out=await run(query,{...query,from:'武汉天河机场',to:'武汉市',taxi:false},{...query,to:'武汉站'});
  expect(page).toHaveBeenCalledOnce();
  const url=new URL(page.mock.calls[0][0]);
  expect(url.origin+url.pathname).toBe('https://restapi.amap.com/v3/place/text');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({city:'武汉市',citylimit:'true',types:'150200|150500'});
  expect(decodeURIComponent(url.search)).not.toMatch(/机场|武汉站|keywords|address|2027/);
  expect(out.transfers).toHaveLength(0);
  expect(out.transferIssues?.map(i=>i.endpoint)).toEqual(['from','to','from']);
  const first=['武汉市江汉路(地铁站)','武汉市汉口站','武汉站'];
  expect(out.transferIssues?.map(i=>i.candidates)).toEqual([first,first,['武汉市汉口站','武汉市江汉路(地铁站)','武汉市武昌站']]);
  expect(JSON.stringify(out)).not.toMatch(/fixture-only|114\.25|114\.29/);
});

it('ranks airport-line stations for each specific Chengdu airport over the same public city results',async()=>{
  const cityname='成都市';
  page.mockResolvedValue(result([
    {...station,name:'成都东站',cityname},
    {...metro,cityname,name:'春熙路(地铁站)',address:'2号线;3号线'},
    {...metro,cityname,name:'世纪城(地铁站)',address:'18号线;1号线'},
    {...metro,cityname,name:'太平园(地铁站)',address:'3号线;10号线'},
  ]));
  const out=await run({...query,from:'成都',to:'成都天府机场T2'},{...query,from:'成都双流国际机场',to:'成都市'});
  expect(page).toHaveBeenCalledOnce();
  expect(out.transferIssues?.map(i=>i.candidates?.[0])).toEqual(['成都市世纪城(地铁站)','成都市太平园(地铁站)']);
  expect(out.transfers).toHaveLength(0);
});

it('keeps a single POI as a suggestion and only prices the location chosen on a later request',async()=>{
  page.mockResolvedValueOnce(result([metro]));
  const first=await run(query);
  expect(first.transfers).toEqual([]);
  expect(first.transferIssues?.[0].candidates).toEqual(['武汉市江汉路(地铁站)']);
  const from=first.transferIssues![0].candidates![0];
  page.mockImplementation(async url=>{
    const u=new URL(url),address=u.searchParams.get('address');
    if(address)return JSON.stringify({status:1,geocodes:[{location:address===from?metro.location:'114.2,30.77',
      citycode:'027',formatted_address:address,level:address===from?'公交地铁站点':'兴趣点'}]});
    if(u.pathname.endsWith('driving')&&u.searchParams.get('origin')===metro.location)
      return JSON.stringify({status:1,route:{taxi_cost:76,paths:[{duration:2400}]}});
    throw Error('unexpected request');
  });
  const chosen=await run({...query,from});
  expect(chosen.transfers[0]).toMatchObject({from,fare:76});
  expect(page.mock.calls.filter(([u])=>new URL(u).pathname.endsWith('place/text'))).toHaveLength(1);
});

it('never assumes an unspecified, different, foreign or ambiguous city and requires explicit Amap consent',async()=>{
  const out=await run({...query,provider:undefined},{...query,provider:'百度'},{...query,to:'成都东站'},
    {...query,to:'上海浦东机场'},{...query,to:'东京成田机场'},{...query,from:'成都',to:'成都机场'},
    {...query,from:'市中心'},{...query,to:'武汉市'},{...query,to:'家'},{...query,to:'武汉市某地址88号'},
    {...query,from:'北京',to:'上海虹桥站'},{...query,from:'成都',to:'高德坐标(104.05,30.65)'},
    {...query,to:'武汉天河机场（TFU）'},{...query,date:'2024-02-13'});
  expect(page).not.toHaveBeenCalled();
  expect(out.transfers).toHaveLength(0);
  expect(out.transferIssues?.every(i=>!i.candidates)).toBe(true);
});

it('keeps manual entry available after a search error and leaves repeated blocked legs unpriced',async()=>{
  page.mockResolvedValue(JSON.stringify({status:'0',infocode:'10003',info:'fixture-only'}));
  const out=await run(query,{...query,from:query.to,to:query.from});
  expect(page).toHaveBeenCalledOnce();
  expect(out.transfers).toHaveLength(0);
  expect(out.transferIssues?.every(i=>i.blocked&&i.reason.includes('日额度'))).toBe(true);
  expect(JSON.stringify(out)).not.toContain('fixture-only');
});

it('offers voluntary return sharing for equivalent city labels but protects bookings, manual choices and prices',()=>{
  const canShare=(change:Partial<PlanLeg>)=>canSharePickup({...blankPlan(query.date),origin:'武汉',
    legs:[{...newLeg(query.to),mode:'打车'},{...newLeg('武汉市'),mode:'地铁',...change}]});
  expect(canShare({})).toBe(true);
  for(const change of [{dropoff:'武汉大学'},{estimate:28},{at:'2027-05-03T09:30'},{to:'武汉站'},{mode:'飞机'},
    {entry:{id:'order',updatedAt:'2026-12-16T05:20:00Z'}}] as Partial<PlanLeg>[])expect(canShare(change)).toBe(false);
  expect(sameStop('武汉市','武汉')).toBe(true);
  for(const v of ['武汉站','武汉市中心','武昌区','武汉市区酒店','武汉市东湖街道','武汉天河机场'])
    expect(sameStop('武汉',v)).toBe(false);
});
