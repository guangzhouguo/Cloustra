import {afterEach,expect,it,vi} from 'vitest';
import {blankPlan,newLeg} from '../src/client/itinerary/planning';
import {comparePlans,describeRoute} from '../src/client/itinerary/service-plans';
import {lookupRoute} from '../src/server/travel/lookup';
import {tourmindPost} from '../src/server/travel/tourmind';
import {checkSource} from '../src/server/travel/source-check';
import {withTravelSettings} from '../src/server/travel/source-context';
import {lookupTransfers} from '../src/server/travel/transit';
import {didiEstimate} from '../src/server/travel/didi';
import {searchKey,serviceKey,type ServiceOffer,type TravelQuery} from '../src/shared/trip-services';
import {schedulePlan} from '../src/shared/trip-plan';
vi.mock('../src/server/travel/didi.js',()=>({didiEstimate:vi.fn()}));
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();vi.clearAllMocks();});
const signal=new AbortController().signal,date='2027-01-07';

it('isolates TourMind quotas, honours Retry-After, and disallows arbitrary operations or redirects',async()=>{
  vi.useFakeTimers({toFake:['Date']});
  const network=vi.fn().mockResolvedValueOnce(new Response('error',{status:429,headers:{'Retry-After':'95'}}))
    .mockResolvedValueOnce(Response.json({ok:true})).mockResolvedValueOnce(new Response('not json'));
  vi.stubGlobal('fetch',network);
  const flights=()=>tourmindPost('search_flights',{},signal);
  await expect(tourmindPost('create_order' as never,{},signal)).rejects.toThrow('不支持');
  await expect(flights()).rejects.toMatchObject({httpStatus:429});
  vi.setSystemTime(Date.now()+70000);
  await expect(flights()).rejects.toMatchObject({httpStatus:429});
  await expect(tourmindPost('search_hotels',{},signal)).resolves.toEqual({ok:true});
  expect(network).toHaveBeenCalledTimes(2);
  expect(network.mock.calls[0][0]).toBe('https://airxapi.hlzinterface.cn/skill/flight/v1/search_flights');
  expect(network.mock.calls[1][0]).toBe('https://api.tourmind.com/skill/toc/search_hotels');
  for(const [,request] of network.mock.calls)expect(request).toMatchObject({method:'POST',redirect:'error',credentials:'omit'});
  vi.setSystemTime(Date.now()+26000);
  await expect(flights()).rejects.toThrow('格式');
});

it('retains sellers of the same flight without duplicating the itinerary or mixing requested terminals',async()=>{
  const query:TravelQuery={mode:'飞机',from:'PVG T2',to:'NRT',date,people:2,bag:false};
  const base:ServiceOffer={source:'TourMind',url:'https://www.google.com/travel/flights',date,from:'PVG T2',to:'NRT T3',
    number:'IJ006',operator:'测试航空',depart:'12:00',arrive:'16:30',fromZone:'Asia/Shanghai',toZone:'Asia/Tokyo',
    days:0,price:520,seat:'经济舱',taxIncluded:true};
  const other={...base,source:'Google Flights',number:'IJ6',price:680};
  expect(serviceKey(base)).toEqual(serviceKey(other));
  for(const from of ['PVG','PVG T1'])expect(searchKey({...query,from})).not.toBe(searchKey(query));
  const result=await lookupRoute(query,signal,[['TourMind',async()=>[base]],['Google Flights',async()=>[
    other,{...other,from:'PVG',price:1},{...other,from:'PVG T1',price:2}]]]);
  expect(result.offers).toEqual([base,other]);
  const route=describeRoute({...blankPlan(date),people:2,origin:query.from,legs:[{...newLeg(query.to),mode:'飞机'}]});
  const chosen=comparePlans([route],{results:[result]});
  expect(chosen).toHaveLength(1);
  expect(schedulePlan(chosen[0].draft).subtotal).toEqual(1040);
});

it('prioritizes a second fully priced departure before filling a slot with a different, unpriced transfer',()=>{
  const q:TravelQuery={mode:'高铁',from:'上海虹桥站',to:'杭州东站',date,people:1,bag:false};
  const primary=describeRoute({...blankPlan(date),origin:q.from,legs:[newLeg(q.to)]});
  const secondary=describeRoute({...primary.draft,legs:[newLeg(q.to),{...newLeg('西湖'),mode:'打车',travel:30}]});
  const one:ServiceOffer={operator:'中国铁路',number:'G123',seat:'二等座',from:q.from,to:q.to,price:80,
    source:'携程',url:'https://m.ctrip.com/',date,depart:'10:00',arrive:'11:00',days:0};
  const two={...one,number:'G125',price:95,depart:'10:30',arrive:'11:40'};
  const results=[{query:q,offers:[one,two],checkedAt:new Date().toISOString(),notices:[]}];
  const options=comparePlans([primary,secondary],{results},'费用优先');
  expect(options.map(v=>schedulePlan(v.draft).missing)).toEqual([0,0,1]);
});

it('only checks the VariFlight tool list, without echoing credentials or purchasing prices',async()=>{
  const key='test-private-value';
  const network=vi.fn().mockResolvedValue(Response.json({jsonrpc:'2.0',id:1,result:{tools:[{name:'getFlightPriceByCities',description:key}]}}));
  vi.stubGlobal('fetch',network);
  const check=await withTravelSettings({CLOUSTRA_VARIFLIGHT_KEY:key},()=>checkSource('variflight',signal));
  expect(check.status).toBe('partial');
  expect(JSON.stringify(check)).not.toContain(key);
  expect(network).toHaveBeenCalledTimes(1);
  expect(JSON.parse(network.mock.calls[0][1].body).method).toBe('tools/list');
});

it('keeps DiDi opt-in separate and never adds two fares for the same ride',async()=>{
  const stop='北京南站',dest='北京西站';
  let fare:number|undefined=60;
  vi.stubGlobal('fetch',vi.fn(async(url:URL)=>{
    if(url.hostname!=='api.map.baidu.com')throw Error('unexpected provider');
    const address=url.searchParams.get('address');
    return Response.json({status:0,result:address?{city:'北京市',precise:1,name:address,
      location:{lat:39.9,lng:address===stop?116.3:116.4}}:
      url.pathname.endsWith('driving')?{routes:[{taxi_fee:fare,duration:900,distance:5000}]}:{}});
  }));
  const didi=vi.mocked(didiEstimate).mockResolvedValue({status:'ok',fare:50,message:'滴滴快车当前单车参考价 50 元。'});
  const ride=(allow:boolean,from=stop)=>withTravelSettings({CLOUSTRA_BAIDU_MAP_AK:'test-only',CLOUSTRA_DIDI_MCP_KEY:'test-only'},
    ()=>lookupTransfers([{provider:'百度',taxi:true,from,to:dest,date,time:'10:00'}],signal,undefined,allow));
  await ride(true,'北京市某街道');
  expect((await ride(false)).transfers[0]?.fare).toBe(60);
  expect(didi).not.toHaveBeenCalled();
  const compared=(await ride(true)).transfers[0];
  expect(compared.fare).toBe(60);
  expect(compared.detail).toContain('仅供对比');
  fare=undefined;
  const missing=(await ride(true)).transfers[0];
  expect(missing.fare).toBe(50);
  expect(missing.detail).toContain('百度驾车参考');
  expect(didi).toHaveBeenCalledTimes(2);
  expect(didi.mock.calls[0].slice(1,3)).toEqual([{name:stop,city:'北京市'},{name:dest,city:'北京市'}]);
});
