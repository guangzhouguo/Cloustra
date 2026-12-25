import {z} from 'zod';
import type {TravelCheck} from '../../shared/travel-sources.js';
import {readPage} from './public-page.js';

// https://mcp.didichuxing.com/api — the public MCP accepts stateless tools/call.
// Both coordinates must be obtained from DiDi for this request. Never retain
// trace IDs, accept links from the response or make a follow-up order call.
type Place={name:string;city:string};
type Estimate=Omit<TravelCheck,'checkedAt'>&{fare?:number};
const messages={
  unconfigured:'请先配置滴滴个人 MCP Key。',
  limited:'滴滴估价查询受限，请稍后重试。',
  denied:'滴滴估价未获授权，请核对个人 MCP Key。',
  timeout:'滴滴估价超时或已取消。',
  unavailable:'滴滴暂时无法核实估价。',
  empty:'滴滴未返回可核实的快车估价。',
};
type Failure=keyof typeof messages;
class Issue extends Error{
  constructor(readonly status:Failure){super(messages[status]);}
}
let retryAt=0,active=0;
export const didiLimitedUntil=()=>retryAt;
function fail(code:unknown,wait?:string|null):never{
  if(code===429||code===-32001){
    const until=wait&&/^\d+$/.test(wait)?Date.now()+Number(wait)*1000:Date.parse(wait??'');
    retryAt=Math.max(retryAt,Date.now()+60000,Number.isFinite(until)?until:0);
    throw new Issue('limited');
  }
  if(code===401||code===403||code===-32002)throw new Issue('denied');
  throw new Issue('unavailable');
}

const result=z.object({isError:z.boolean().optional(),content:z.unknown().optional(),structuredContent:z.unknown().optional()});
const envelope=z.object({jsonrpc:z.literal('2.0'),id:z.number(),error:z.object({code:z.number()}).optional(),result:result.optional()});
const status=z.object({code:z.union([z.number(),z.string().regex(/^-?\d+$/)]).transform(Number)});
type Call={name:'maps_textsearch';arguments:{keywords:string;city:string}}|
  {name:'taxi_estimate';arguments:{from_lng:string;from_lat:string;from_name:string;to_lng:string;to_lat:string;to_name:string}};
async function call(url:URL,id:1|2|3,params:Call,signal:AbortSignal){
  signal.throwIfAborted();
  if(retryAt>Date.now())throw new Issue('limited');
  const r=await fetch(url,{method:'POST',credentials:'omit',redirect:'error',signal,
    headers:{'Content-Type':'application/json; charset=utf-8',Accept:'application/json, text/event-stream'},
    body:JSON.stringify({jsonrpc:'2.0',method:'tools/call',id,params})});
  if(!r.ok||!r.body){
    await r.body?.cancel();
    fail(r.status,r.headers.get('Retry-After'));
  }
  let text=await readPage(r.body);
  signal.throwIfAborted();
  if(r.headers.get('Content-Type')?.startsWith('text/event-stream')){
    text=text.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5)).join('\n');
  }
  const data=envelope.parse(JSON.parse(text));
  if(data.id!==id)throw new Issue('unavailable');
  if(data.error)fail(data.error.code);
  const code=status.safeParse(data.result?.structuredContent).data?.code;
  if(!data.result||data.result.isError||code)fail(code);
  return data.result;
}

const city=z.string().trim().regex(/^[\p{Script=Han}]{2,20}(?:市|自治州|地区|盟)$/u);
const label=z.string().trim().min(2).max(100).regex(/^[^<>\p{Cc}\p{Cf}]+$/u);
const place=z.object({name:label,city});
const points=z.array(z.object({display_name:label,city:z.string(),address_all:z.string().optional(),
  location:z.unknown()})).max(100);
const coords=z.object({lng:z.number().min(72).max(136),lat:z.number().min(3).max(55)});
const content=z.tuple([z.object({type:z.literal('text'),text:z.string()})]);
const clean=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,'');
function match(p:Place,raw:unknown){
  const key=(s:string)=>{const name=clean(s);return name.startsWith(p.city)?name.slice(p.city.length):name;};
  const target=key(p.name);
  const candidates=points.parse(JSON.parse(content.parse(raw)[0].text)).filter(row=>{
    if(clean(row.city).replace(/市$/u,'')!==p.city.replace(/市$/u,''))return false;
    const name=key(row.display_name);
    return name.length>=2&&(name===target||!!row.address_all&&key(row.address_all)===target&&target.endsWith(name));
  });
  const point=candidates.length===1?coords.safeParse(candidates[0].location).data:undefined;
  if(!point)return;
  return {name:candidates[0].display_name,lng:String(point.lng),lat:String(point.lat)};
}

const cars=z.object({items:z.array(z.object({
  productName:z.string(),priceText:z.unknown(),currency:z.unknown().optional(),currencyCode:z.unknown().optional(),
})).max(100)});
function price(raw:unknown):Estimate{
  const rows=cars.parse(raw).items.filter(c=>c.productName==='快车');
  const item=rows[0];
  if(rows.length!==1||typeof item.priceText!=='string'||item.priceText.length>60||
    [item.currency,item.currencyCode].some(c=>c!==undefined&&c!=='CNY'))throw new Issue('empty');
  const value=item.priceText.normalize('NFKC').trim();
  const range=/^(?:约\s*)?(?:(?:¥|人民币|CNY)\s*)?(\d{1,5}(?:\.\d{1,2})?)\s*元?(?:\s*(?:[-–—~]|至)\s*(?:¥\s*)?(\d{1,5}(?:\.\d{1,2})?)\s*元?)?$/u.exec(value);
  if(!range)throw new Issue('empty');
  const min=Number(range[1]),fare=Number(range[2]??range[1]);
  if(!min||fare<min)throw new Issue('empty');
  const amount=min===fare?'¥'+fare:'¥'+min+'–'+fare+'，按区间上限估算';
  return {status:'ok',fare,message:'滴滴快车当前单车参考价 '+amount+'，实际以叫车时为准。'};
}

export async function didiEstimate(key:string,from:Place,to:Place,outer:AbortSignal):Promise<Estimate>{
  const signal=AbortSignal.any([outer,AbortSignal.timeout(7000)]);
  try{
    signal.throwIfAborted();
    if(!key.trim())throw new Issue('unconfigured');
    const a=place.safeParse(from).data,b=place.safeParse(to).data;
    if(!a||!b||clean(a.name)===clean(b.name)||a.city!==b.city&&a.name.includes('机场')===b.name.includes('机场'))
      return {status:'empty',message:'滴滴估价需要可核对的城市和上下车地点。'};
    if(active>=2)throw new Issue('limited');
    const url=new URL('https://mcp.didichuxing.com/mcp-servers');
    url.searchParams.set('key',key.trim());
    const locate=async(p:Place,id:1|2)=>match(p,(await call(url,id,{
      name:'maps_textsearch',arguments:{keywords:p.name,city:p.city},
    },signal)).content);
    active++;
    try{
      const start=await locate(a,1);
      if(!start)return {status:'empty',message:'滴滴未能唯一定位上车点，请核对具体地点。'};
      const end=await locate(b,2);
      if(!end||start.lat===end.lat&&start.lng===end.lng)
        return {status:'empty',message:'滴滴未能唯一定位下车点，请核对具体地点。'};
      const quoted=await call(url,3,{name:'taxi_estimate',arguments:{
        from_name:start.name,from_lng:start.lng,from_lat:start.lat,to_name:end.name,to_lng:end.lng,to_lat:end.lat,
      }},signal);
      return price(quoted.structuredContent);
    }finally{active--;}
  }catch(error){
    const status=signal.aborted||error instanceof Error&&error.name==='TimeoutError'?'timeout':
      error instanceof Issue?error.status:'unavailable';
    return {status,message:messages[status]};
  }
}
