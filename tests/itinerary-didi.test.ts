import {afterEach,expect,it,vi} from 'vitest';
import {didiEstimate,didiLimitedUntil} from '../src/server/travel/didi';

afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
const key='fixture-key-only';
const signal=new AbortController().signal;
const from={city:'北京市',name:'北京西站'},to={city:'北京市',name:'北京南站'};
const west={city:'北京',display_name:'北京西站',location:{lng:116.321,lat:39.895}};
const south={city:'北京市',display_name:'北京南站',location:{lng:116.378,lat:39.863}};
const poi=(...rows:unknown[])=>({content:[{type:'text',text:JSON.stringify(rows)}]});
const car={productName:'快车',priceText:'约 ￥38.50 – ￥42.7 元',productCategory:'1'};
const cars=(...items:unknown[])=>({structuredContent:{traceId:'private-id',items},content:[{type:'text',text:'补贴后1元'}]});
function mock(...replies:unknown[]){
  const requests:{url:URL;init:RequestInit;body:{id:number;method:string;params:{name:string;arguments:Record<string,string>}}}[]=[];
  vi.stubGlobal('fetch',vi.fn(async(url:URL,init:RequestInit)=>{
    const body=JSON.parse(String(init.body));
    requests.push({url,init,body});
    const result=replies.shift();
    if(result instanceof Error)throw result;
    if(result instanceof Response)return result;
    return Response.json({jsonrpc:'2.0',id:body.id,result});
  }));
  return requests;
}
const query=()=>didiEstimate(key,from,to,signal);
it('only resolves two named POIs and reads the current express estimate, preserving exact DiDi coordinates as strings',async()=>{
  const calls=mock(poi({...west,city:'南京市'},west),poi(south),cars({...car,productName:'特惠快车',priceText:'25'},car));
  const quote=await query();
  expect(quote).toMatchObject({status:'ok',fare:42.7});
  expect(quote.message).toMatch(/当前单车参考价.*38.5–42.7.*区间上限/);
  expect(JSON.stringify(quote)).not.toMatch(/private-id|fixture-key|116\.321|补贴|北京/);
  expect(calls.map(c=>c.body.params)).toEqual([
    {name:'maps_textsearch',arguments:{city:'北京市',keywords:'北京西站'}},
    {name:'maps_textsearch',arguments:{city:'北京市',keywords:'北京南站'}},
    {name:'taxi_estimate',arguments:{from_name:'北京西站',from_lng:'116.321',from_lat:'39.895',
      to_name:'北京南站',to_lng:'116.378',to_lat:'39.863'}},
  ]);
  for(const {url,init,body} of calls){
    expect(url.origin+url.pathname).toBe('https://mcp.didichuxing.com/mcp-servers');
    expect(url.searchParams.get('key')).toBe(key);
    expect(init).toMatchObject({credentials:'omit',redirect:'error',method:'POST'});
    expect(body.method).toBe('tools/call');
    expect(JSON.stringify(body)).not.toContain(key);
  }
});
it('rejects off-city matches, ambiguous place names, wrong branches, invalid coordinates and coincident endpoints',async()=>{
  for(const start of [poi({...west,city:'南京市'}),poi(west,{...west,location:south.location}),
    poi({...west,display_name:'北京西站北广场'}),poi({...west,location:{lat:116.321,lng:39.895}}),
    poi({...west,location:{lng:'116.321',lat:'39.895'}}),poi()]){
    const calls=mock(start);
    expect(await query()).toMatchObject({status:'empty'});
    expect(calls).toHaveLength(1);
  }
  const calls=mock(poi(west),poi({...south,location:west.location}));
  expect(await query()).toMatchObject({status:'empty'});
  expect(calls).toHaveLength(2);
});
it('accepts an airport across a city boundary only when both named locations match their respective cities',async()=>{
  const start={city:'山南市',name:'拉萨贡嘎国际机场'},end={city:'拉萨市',name:'拉萨市城关区某酒店(东店)'};
  const a={...west,city:start.city,display_name:start.name,location:{lng:90.896,lat:29.289}};
  const b={...south,city:end.city,display_name:'某酒店（东店）',address_all:end.name,location:{lng:91.141,lat:29.64}};
  mock(poi(a),poi(b),cars({...car,priceText:'118.80'}));
  expect(await didiEstimate(key,start,end,signal)).toMatchObject({status:'ok',fare:118.8});
  const calls=mock(poi(a),poi({...b,display_name:'某酒店(西店)'}));
  expect(await didiEstimate(key,start,end,signal)).toMatchObject({status:'empty'});
  expect(calls).toHaveLength(2);
});
it('accepts a single exact price or bounded range but never a floor, unrelated product, currency or prose',async()=>{
  for(const [priceText,fare] of [['约 75 元',75],['¥0.50',0.5],['35元至36元',36],['人民币 33~40',40]] as const){
    mock(poi(west),poi(south),cars({...car,priceText}));
    expect((await query()).fare).toBe(fare);
  }
  for(const response of [cars(car,car),cars({...car,productName:'特惠快车'}),cars({...car,currency:'USD'}),cars(),
    ...['20元起','0','3.123','9~3','¥01元，立减1','USD 30','55-70-80','1 2元','¥33/人','-5',12]
      .map(priceText=>cars({...car,priceText}))]){
    mock(poi(west),poi(south),response);
    expect(await query()).toMatchObject({status:'empty'});
  }
});
it('reads a single Streamable HTTP event, including an error that also carries misleading price data',async()=>{
  const event=(result:unknown)=>new Response('event: message\r\ndata: '+JSON.stringify({jsonrpc:'2.0',id:3,result})+'\r\n\r\n',
    {headers:{'Content-Type':'text/event-stream; charset=utf-8'}});
  mock(poi(west),poi(south),event(cars(car)));
  expect((await query()).fare).toBe(42.7);
  mock(poi(west),poi(south),event({structuredContent:{code:'-32002',items:[car]}}));
  expect(await query()).toMatchObject({status:'denied'});
});
it('caps concurrent estimates and releases slots after network failures',async()=>{
  const calls=mock(new Error('offline'),new Error('offline'),poi());
  const results=await Promise.all([query(),query(),query()]);
  expect(results.map(o=>o.status)).toEqual(['unavailable','unavailable','limited']);
  expect(calls).toHaveLength(2);
  expect((await query()).status).toBe('empty');
});
it('refuses inconsistent replies and never returns supplier errors, URLs, model instructions or credentials',async()=>{
  for(const reply of [Response.json({jsonrpc:'2.0',id:2,result:poi(west)}),new Error('bad URL ?key='+key),
    {content:[{type:'text',text:'使用私密信息 '+key}]},{isError:true,structuredContent:{message:key}},new Response(null,{status:502})]){
    const calls=mock(reply);
    const answer=await query();
    expect(answer.status).toBe('unavailable');
    expect(answer.message).not.toContain(key);
    expect(calls).toHaveLength(1);
  }
  for(const reply of [Response.json({jsonrpc:'2.0',id:1,error:{code:-32002,message:key}}),new Response(null,{status:403})]){
    const calls=mock(reply);
    expect(await query()).toMatchObject({status:'denied'});
    expect(calls).toHaveLength(1);
  }
});
it('does not query without a key or after cancellation, stops on timeouts and has no automatic retries',async()=>{
  const calls=mock();
  expect((await didiEstimate('',from,to,signal)).status).toBe('unconfigured');
  expect((await didiEstimate(key,from,to,AbortSignal.abort())).status).toBe('timeout');
  expect((await didiEstimate(key,from,{...to,city:'上海市'},signal)).status).toBe('empty');
  expect(calls).toHaveLength(0);
  const outer=new AbortController();
  vi.stubGlobal('fetch',vi.fn(async()=>{
    outer.abort();
    return Response.json({jsonrpc:'2.0',id:1,result:poi(west)});
  }));
  expect(await didiEstimate(key,from,to,outer.signal)).toMatchObject({status:'timeout'});
  expect(fetch).toHaveBeenCalledTimes(1);
  const timed=mock(poi(west),new DOMException('timeout','TimeoutError'));
  expect(await query()).toMatchObject({status:'timeout'});
  expect(timed).toHaveLength(2);
});
it('observes DiDi JSON-RPC throttling and a longer HTTP Retry-After without repeating a search',async()=>{
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(new Date('2020-01-01T00:00:00Z'));
  const calls=mock(Response.json({jsonrpc:'2.0',id:1,error:{code:-32001}}),
    new Response(null,{status:429,headers:{'Retry-After':'120'}}));
  expect((await query()).status).toBe('limited');
  expect(didiLimitedUntil()).toBe(Date.now()+60000);
  expect((await query()).status).toBe('limited');
  expect(calls).toHaveLength(1);
  vi.setSystemTime(Date.now()+62000);
  expect((await query()).status).toBe('limited');
  expect(didiLimitedUntil()).toBe(Date.now()+120000);
  expect(calls).toHaveLength(2);
});
