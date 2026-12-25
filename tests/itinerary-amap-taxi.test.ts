import {afterEach,expect,it,vi} from 'vitest';
import {amapTaxiSearch,checkAmapTaxi} from '../src/server/travel/amap-taxi';
import {lookupTransfers,testMapConnection} from '../src/server/travel/transit';
import {withTravelSettings} from '../src/server/travel/source-context';
import type {TransferQuery} from '../src/shared/trip-services';

afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
const key='sample-only-fixture';
const signal=new AbortController().signal;
const startPoint={name:'贡嘎国际机场-地面A1停车场-网约车上车点',longitude:'90.896266',latitude:'29.288397'};
const endPoint={name:'拉萨瑞吉度假酒店',longitude:'91.141012',latitude:'29.645828'};
const from={name:'拉萨贡嘎国际机场',city:'山南市',location:'90.907599,29.294506'};
const to={name:endPoint.name,city:'拉萨市',location:'91.141020,29.645980'};
const j={from,to,departure:'2027-01-07 13:55'};
const query:TransferQuery={provider:'高德',taxi:true,from:from.name,to:to.name,date:'2027-01-07',time:'13:55'};
const car={name:'出租车',minPrice:'171.5',maxPrice:187.2};
const plan=(cars:unknown[]=[{name:'经济',minPrice:69,maxPrice:203},car],origin=startPoint)=>({
  cardScene:'amap_car_plan',businessData:'private-preview',modelInput:{
    headerTitle:'广告补贴 ¥1',startPoint:origin,endPoint,transportTypeInfoList:cars},
});
const select=(points:unknown[])=>({cardScene:'amap_car_point',cardSubScene:'start_point',businessData:'private-point',modelInput:{points}});
const error=(code:number,message:string)=>({isError:true,structuredContent:{code,message}});
const fallback=error(10003,'参数缺失或非法');
function mock(steps:unknown[],drive?:number){
  const calls:Record<string,unknown>[]=[];
  const requests:{host:string;path:string;key:string|null;method?:string;tool?:string;redirect?:RequestRedirect;credentials?:RequestCredentials}[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:URL,options:RequestInit)=>{
    const body=options.body?JSON.parse(String(options.body)):{};
    requests.push({host:url.hostname,path:url.pathname,key:url.searchParams.get('key'),method:body.method,tool:body.params?.name,
      redirect:options.redirect,credentials:options.credentials});
    if(url.hostname==='restapi.amap.com'){
      const geo=url.searchParams.get('address');
      if(geo){
        const p=geo===from.name||geo==='北京南站'?from:to;
        return Response.json({status:'1',geocodes:[{formatted_address:p.name,location:p.location,city:p.city,
          citycode:geo.startsWith('北京')?'010':p===from?'0893':'0891',level:'兴趣点'}]});
      }
      if(url.pathname.endsWith('/driving'))return Response.json({status:'1',route:{taxi_cost:drive,paths:[{duration:3380,tolls:15,distance:60300}]}});
      return Response.json({status:'1',route:{transits:[{cost:'2'}]}});
    }
    if(url.hostname!=='mcp.amap.com')throw Error('unexpected host');
    const reply=(result:unknown)=>Response.json({id:body.id,jsonrpc:'2.0',result});
    if(body.method==='initialize')return reply({protocolVersion:'2025-06-18'});
    if(body.method==='notifications/initialized')return new Response(null,{status:202});
    calls.push(body.params.arguments);
    const next=steps.shift();
    if(next instanceof Error)throw next;
    if(next instanceof Response)return next;
    return reply(next&&typeof next==='object'&&'isError' in next?next:{
      isError:false,content:[{type:'text',text:'错误价格 ¥1'}],structuredContent:{entities:[next]},
    });
  }));
  return {calls,requests};
}

it('uses only the read-only Amap preview after both taxi fields were missing, verifies the unique airport pickup and prices one car',async()=>{
  const {requests,calls}=mock([fallback,select([startPoint]),plan()]);
  const result=await withTravelSettings({CLOUSTRA_AMAP_KEY:key},()=>lookupTransfers([query,query],signal));
  expect(result.transfers).toHaveLength(2);
  expect(result.transfers[0]).toMatchObject({fare:187.2,minutes:57,distanceMeters:60300,toll:15});
  expect(result.transfers[0].detail).toMatch(/出租车.*171.5–187.2.*区间上限.*当前参考.*A1停车场/);
  expect(JSON.stringify(result)).not.toMatch(/private-|sample-only|报价未|未取得出租车报价/);
  expect(requests.every(r=>r.redirect==='error'&&r.credentials==='omit'&&r.key===key)).toBe(true);
  expect(requests.filter(r=>r.method).map(r=>r.tool??r.method)).toEqual([
    'initialize','notifications/initialized','get_taxi_service','get_taxi_service','get_taxi_service',
  ]);
  expect(calls[0]).toMatchObject({origin:from.name,origin_city:'山南市',destination:to.name,destination_city:'拉萨市',
    departure_time:j.departure,arrival_time:'',businessData:''});
  expect(calls[1]).toMatchObject({departure_time:'',businessData:''});
  expect(calls[2]).toMatchObject({origin:startPoint.name,departure_time:'',businessData:'private-point'});
});

it('keeps priced drives, map activation, mismatched providers and ordinary transit separate from the taxi service',async()=>{
  const {requests}=mock([],181);
  await withTravelSettings({CLOUSTRA_AMAP_KEY:key},async()=>{
    const result=await lookupTransfers([query,{...query,provider:'百度'},{...query,taxi:false}],signal);
    expect(result.transfers[0].fare).toBe(181);
    expect(result.transferIssues?.[0].reason).toContain('地图来源');
  });
  expect(requests.every(r=>r.host==='restapi.amap.com')).toBe(true);
  const diagnostic=mock([]);
  await testMapConnection('高德',key,signal);
  expect(diagnostic.requests.every(r=>r.host==='restapi.amap.com')).toBe(true);
  expect(diagnostic.requests.some(r=>r.path.endsWith('driving'))).toBe(true);
});

it('requires the final plan to retain the exact pickup selected from the provider',async()=>{
  mock([select([startPoint]),plan([car],{...startPoint,name:startPoint.name.replace('A1','B2')})]);
  expect((await amapTaxiSearch(key,signal)(j)).fare).toBeUndefined();
});

it('does not commit an ambiguous choice, a different terminal, an unrelated hotel or a remote pickup',async()=>{
  const {calls}=mock([select([startPoint,{...startPoint,name:startPoint.name.replace('A1','B2')}]),
    plan([car],{...startPoint,longitude:'109'}),plan(),plan()]);
  const taxi=amapTaxiSearch(key,signal);
  expect(await taxi(j)).toMatchObject({status:'empty',endpoint:'from',candidates:[startPoint.name,expect.stringContaining('B2')]});
  expect(calls).toHaveLength(1);
  expect((await taxi({...j,departure:'2027-01-07 17:20'})).fare).toBeUndefined();
  expect((await taxi({...j,from:{...from,name:from.name+'T2'}})).fare).toBeUndefined();
  expect((await taxi({...j,to:{...to,name:'拉萨瑞吉度假酒店(南分店)'}})).fare).toBeUndefined();
});

it('accepts a real economy price range when taxi is absent, without substituting other tiers, reversed ranges or unrelated text',async()=>{
  mock([plan([{name:'经济',minPrice:55,maxPrice:'75.90'}]),plan([{name:'商务',minPrice:50,maxPrice:70},
    {...car,minPrice:200},{...car,minPrice:0},{...car,maxPrice:'80元'}]),{...plan(),cardScene:'amap_car_abnormal'}]);
  const taxi=amapTaxiSearch(key,signal);
  expect(await taxi(j)).toMatchObject({status:'ok',fare:75.9,message:expect.stringMatching(/经济.*按出发时间/)});
  expect((await taxi({...j,departure:'2027-01-07 12:30'})).fare).toBeUndefined();
  expect((await taxi({...j,departure:'2027-01-07 12:31'})).fare).toBeUndefined();
});

it('does not repeat a denial or leak upstream data and stops a cancelled diagnostic before sending anything',async()=>{
  const {calls}=mock([error(50401,'INVALID_USER_KEY '+key),plan()]);
  const taxi=amapTaxiSearch(key,signal);
  expect(await taxi(j)).toMatchObject({status:'denied',message:expect.stringMatching(/未授权/)});
  expect(await taxi({...j,departure:'2027-01-07 20:10'})).toMatchObject({status:'denied'});
  expect(calls).toHaveLength(1);
  const offline=mock([Error('sample-only-fixture private-point')]);
  expect(await checkAmapTaxi(key,AbortSignal.abort())).toMatchObject({status:'timeout'});
  expect(offline.requests).toHaveLength(0);
  const r=await checkAmapTaxi(key,signal);
  expect(r.status).toBe('unavailable');
  expect(JSON.stringify(r)).not.toMatch(/private-|sample-only/);
});

it('observes map tool rate limits for later requests instead of falling back to a current fare',async()=>{
  const {calls}=mock([error(10003,'请求频率受限'),plan()]);
  expect(await amapTaxiSearch(key,signal)(j)).toMatchObject({status:'limited'});
  expect(await checkAmapTaxi(key,signal)).toMatchObject({status:'limited'});
  expect(calls).toHaveLength(1);
});
