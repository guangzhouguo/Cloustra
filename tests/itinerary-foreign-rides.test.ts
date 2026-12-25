import {normalizeForeignTransit} from "../src/client/itinerary/foreign-transit";
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {afterEach,expect,it,vi} from 'vitest';
import {ForeignRide} from '../src/client/itinerary/ForeignRide';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {mappedLeg,transferFor} from '../src/client/itinerary/transfer-plans';
import {currencyRate} from '../src/server/travel/currency-rate';
import {foreignRides,isForeignRide} from '../src/server/travel/foreign-rides';
import {exactForeignFare,foreignMapUrl,rideContext} from '../src/shared/foreign-rides';
import {schedulePlan,tripPlan} from '../src/shared/trip-plan';
import type {TransferQuery} from '../src/shared/trip-services';

vi.mock('../src/server/travel/currency-rate.js',()=>({currencyRate:vi.fn()}));
vi.mock('../src/client/api',()=>({apiPost:vi.fn()}));
const fx=vi.mocked(currencyRate);
afterEach(()=>fx.mockReset());
const date='2027-01-12';
const q:TransferQuery={date,time:'14:00',from:'大阪关西国际机场',to:'新大阪站',taxi:true,provider:'高德'};
const signal=new AbortController().signal;

it('recognizes international airports and hotel cities without claiming ordinary mainland rides',()=>{
  for(const from of ['HKG','韩国仁川机场','伦敦希思罗机场','巴黎市区酒店','大阪关西国际机场T1'])
    expect(isForeignRide({...q,from})).toBe(true);
  for(const from of ['成都天府机场','上海虹桥站','北京首都机场','义乌市后宅街道','乌鲁木齐'])
    expect(isForeignRide({...q,from,to:'酒店'})).toBe(false);
  expect(rideContext({...q,to:'大阪市区酒店'})).toMatchObject({currency:'JPY'});
  expect(rideContext({...q,to:'东京成田机场'})?.fares).toHaveLength(0);
});
it('sends no points to exchange services and never invents a door-to-door price from a station tariff',async()=>{
  const rides=[{...q,to:'大阪市区酒店'},{...q,to:'新大阪站前酒店'}, {...q,time:'23:10'},
    {...q,from:'新大阪站',to:'关西国际机场'},{...q,from:'大阪关西机场T2',to:'难波OCAT',taxi:false}];
  const reply=await foreignRides(rides,signal);
  expect(reply.transfers).toHaveLength(0);
  expect(reply.transferIssues).toHaveLength(rides.length);
  expect(fx).not.toHaveBeenCalled();
  const result=await foreignRides([q],signal);
  expect(result.transferIssues?.[0].reason).toContain('暂无可核对的汇率');
  expect(result.transfers).toHaveLength(0);
  expect(fx).toHaveBeenCalledWith('JPY',signal);
});
it('converts a one-vehicle published taxi fare once, then applies the group vehicle count',async()=>{
  fx.mockResolvedValue({rate:0.045,asOf:'2026-12-15'});
  const p={...blankPlan(date),origin:q.from,start:q.time,people:5,legs:[{...newLeg(q.to),mode:'打车' as const}]};
  const result=await foreignRides([transferFor(p,0,'高德')!,{...q,to:'天王寺站'}],signal);
  expect(fx).toHaveBeenCalledTimes(1);
  const t=result.transfers![0];
  expect(t).toMatchObject({fare:1146.6,minutes:60,international:true});
  expect(t.provider).toBeUndefined();
  expect(t.detail).toMatch(/官网.*2,260.*Frankfurter/);
  const resolved=mappedLeg(p,0,result);
  expect(tripPlan.safeParse(resolved).success).toBe(true);
  expect(schedulePlan(resolved)).toMatchObject({subtotal:2293.2,estimated:2293.2,missing:0});
});
it('matches only published stop-and-terminal pairs and respects transport restrictions',()=>{
  const oc={...q,from:'关西机场T1',to:'难波 OCAT',taxi:false};
  expect(exactForeignFare(oc)).toMatchObject({mode:'机场巴士',minutes:50});
  expect(exactForeignFare({...oc,from:oc.to,to:oc.from})).toMatchObject({minutes:48});
  expect(exactForeignFare({...oc,mode:'地铁'})).toBeUndefined();
  expect(exactForeignFare({...oc,maxWalk:200})).toBeUndefined();
  expect(exactForeignFare({...oc,from:'关西机场'})).toBeUndefined();
  expect(exactForeignFare({...oc,to:'难波站'})).toBeUndefined();
  const hk={...oc,from:'香港机场',to:'九龙站'};
  expect(exactForeignFare(hk)).toMatchObject({minutes:22,currency:'HKD',row:{fare:105}});
  expect(exactForeignFare({...hk,avoid:['地铁']})).toBeUndefined();
  expect(exactForeignFare({...oc,from:'希思罗机场T3',to:'伦敦帕丁顿站'})).toMatchObject({minutes:15,currency:'GBP'});
});
it('creates safe parameterized maps URLs without forwarding Amap pins, times or dates',()=>{
  const req={...q,to:'大阪 Hotel A&B#5'};
  const url=new URL(foreignMapUrl(req,'transit')!);
  expect(url.origin+url.pathname).toBe('https://www.google.com/maps/dir/');
  expect(Object.fromEntries(url.searchParams)).toEqual({api:'1',origin:q.from,destination:req.to,travelmode:'transit'});
  for(const to of ['高德坐标(120.55,30.02)','120.55,30.02',''])expect(foreignMapUrl({...q,to},'driving')).toBeUndefined();
});
it('only shows public reference prices before the map disclosure is accepted',()=>{
  const plan={...blankPlan(date),origin:q.from,legs:[{...newLeg('大阪市区酒店'),mode:'打车' as const}]};
  const markup=renderToStaticMarkup(createElement(ForeignRide,{plan,i:0,archive:'a'.repeat(64),disabled:false,onEstimate:()=>{}}));
  expect(markup).toContain('23,320 JPY');
  expect(markup).toContain('查询参考汇率');
  expect(markup).toContain('同意在打开 Google 地图');
  expect(markup).not.toContain('www.google.com');
  expect(fx).not.toHaveBeenCalled();
});

it('distinguishes airport express transfers from a mainland rail ticket, preserving explicit rail and terminal constraints',()=>{
  const route={...blankPlan(date),origin:'大阪关西国际机场',legs:[{...newLeg('南海难波站'),mode:'火车' as const}]};
  const q='2人从大阪关西国际机场到南海难波站，乘坐普通机场急行。';
  const express=normalizeForeignTransit(route,q);
  expect(express.legs).toMatchObject([{mode:'公交',travel:43}]);
  const query=transferFor(express,0)!;
  expect(exactForeignFare(query)).toMatchObject({minutes:43,row:{fare:970}});
  expect(exactForeignFare({...query,from:'关西机场T2'})).toBeUndefined();
  expect(exactForeignFare({...query,to:'大阪难波站'})).toBeUndefined();
  for(const preference of ['乘坐Rapi:t','指定列车','特急','坐高铁','地铁'])
    expect(normalizeForeignTransit(route,preference)).toBe(route);
  const pinned={...route,legs:[{...route.legs[0],at:date+'T11:00'}]};
  expect(normalizeForeignTransit(pinned,q)).toBe(pinned);
});

it('keeps a genuine airport walk and only collapses the station access for matching airports',()=>{
  const walk={...newLeg('东京成田机场 站'),mode:'步行' as const,travel:13};
  const route={...blankPlan(date),origin:'东京成田机场',legs:[walk,{...newLeg('东京站'),mode:'火车' as const,buffer:5}]};
  const q='1月15号从东京成田机场到东京站，比较公共交通和打车。';
  const express=normalizeForeignTransit(route,q);
  expect(express.legs).toMatchObject([{mode:'公交',travel:60,buffer:18}]);
  expect(exactForeignFare(transferFor(express,0)!)).toMatchObject({currency:'JPY',row:{fare:3140}});
  const retained={...route,legs:[{...walk,to:'其他站'},route.legs[1]]};
  expect(normalizeForeignTransit(retained,q)).toBe(retained);
});

it('converts precise station fares without map consent by requesting only currency codes',async()=>{
  const {apiPost}=await import('../src/client/api');
  const {fetchTransfers}=await import('../src/client/itinerary/transfer-queries');
  const data={serviceSearch:true,archive:'a'.repeat(64),travelCosts:true} as Parameters<typeof fetchTransfers>[0];
  const request={from:'香港国际机场',to:'香港站',time:'11:00',date:'2027-01-12'};
  vi.mocked(apiPost).mockResolvedValueOnce({results:[],rates:[{currency:'HKD',rate:.9,asOf:'2026-12-15'}]});
  const result=await fetchTransfers(data,[request,{...request,to:'不明确的私人住址'}],new AbortController().signal);
  expect(vi.mocked(apiPost).mock.calls.at(-1)?.[1]).toEqual({archive:data.archive,queries:[],currencies:['HKD']});
  expect(result.transfers).toMatchObject([{international:true,fare:108}]);
});

it('matches a named airport station and domestic airport express after an international flight without losing buffers',()=>{
  const flight={...newLeg('大阪关西国际机场（KIX）'),mode:'飞机' as const,buffer:180};
  const walk={...newLeg('关西机场站（南海电铁）'),mode:'步行' as const,buffer:60};
  const rail={...newLeg('南海难波站'),mode:'火车' as const,buffer:15,detail:'乘坐空港急行，无需乘坐特急Rapi:t。'};
  const p={...blankPlan(date),origin:'上海浦东国际机场（PVG）',legs:[flight,walk,rail]};
  const text='1月11号，1人从上海浦东机场飞大阪关西国际机场，接着到南海难波站，乘机场急行。';
  const route=normalizeForeignTransit(p,text);
  expect(route.legs).toMatchObject([flight,{mode:'公交',to:'南海难波站',travel:43,buffer:95}]);
  expect(exactForeignFare({date,time:'16:00',from:route.legs[0].to,to:route.legs[1].to,mode:'公交'}))
    .toMatchObject({currency:'JPY',row:{fare:970}});
  expect(p.legs).toEqual([flight,walk,rail]);
  for(const to of ['关西机场站','関西空港駅（南海電鉄）','关西机场站 (Nankai)']){
    const aliases={...p,legs:[flight,{...walk,to},rail]};
    expect(normalizeForeignTransit(aliases,text).legs).toHaveLength(2);
  }
  const bad=[
    ...['成田机场站','关西机场站（JR）','关西机场站（特急）','关西机场T2站','关西机场站前酒店'].map(to=>[flight,{...walk,to},rail]),
    ...['上海浦东国际机场（PVG）','关西机场 T2'].map(to=>[{...flight,to},walk,rail]),
    ...['乘特急Rapi:t','乘 JR 关空快速','HARUKA'].map(detail=>[flight,walk,{...rail,detail}]),
    [flight,{...walk,stay:15},rail],[flight,walk,{...rail,to:'大阪难波站'}],[flight,walk,{...rail,mode:'机场巴士' as const}],
  ];
  for(const legs of bad){
    const input={...p,legs};
    expect(normalizeForeignTransit(input,text)).toBe(input);
  }
});

it('does not mistake a warning about the limited express for an actual request to take it',()=>{
  const walk={...newLeg('关西机场站（南海电铁）'),mode:'步行' as const,buffer:0};
  const rail={...newLeg('南海难波站'),mode:'火车' as const,buffer:10};
  const trip=(detail:string)=>({...blankPlan(date),origin:'大阪关西国际机场（KIX）',legs:[walk,{...rail,detail}]});
  const question='12月25日，2人从大阪关西国际机场到南海难波站，乘坐普通机场急行。';
  const warning='乘机场急行。注意不要乘坐JR列车或需另购特急券的Rapi:t特急，具体站台待核。';
  expect(normalizeForeignTransit(trip(warning),question).legs).toMatchObject([{mode:'公交',travel:43,buffer:30}]);
  const changed=trip(warning+'改乘特急Rapi:t。');
  expect(normalizeForeignTransit(changed,question)).toBe(changed);
});
