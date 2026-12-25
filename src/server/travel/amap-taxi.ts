import {z} from 'zod';
import type {TravelCheck} from '../../shared/travel-sources.js';
import {hotelLabel} from '../../shared/trip-hotels.js';
import {readPage} from './public-page.js';

// https://github.com/AMap-Web/amap-ride-hailing-skill/blob/main/references/tool-contracts.md
// The only tool call this client can issue is a fare preview. Session/context
// values never cross requests, go into a saved trip or reach the model.
type Check=Omit<TravelCheck,'checkedAt'>;
type Preview=Check&{fare?:number;endpoint?:'from'|'to';candidates?:string[]};
type Place={name:string;location:string;city:string};
type Journey={from:Place;to:Place;departure:string};
const version='2025-06-18';
const messages={
  denied:'高德打车未授权，请核对高德 Web 服务 Key 与打车服务权限。',
  limited:'高德打车查询频率或额度受限，请稍后再试。',
  timeout:'高德打车估价超时，请稍后重查。',
  unavailable:'高德打车暂时无法核实估价。',
  empty:'高德打车未返回可核实的出租车或经济车型估价。',
};
type Failure=keyof typeof messages;
class Issue extends Error{
  constructor(readonly status:Failure){super(messages[status]);}
}
let retryAt=0;
const problem=z.object({code:z.union([z.string(),z.number()]).optional(),message:z.string().optional()});
// 10003 can indicate invalid time, lack of capacity, authorization or quota.
// Classify by the actual error, never return supplier text or fetch exceptions.
function reject(value:unknown):never{
  const {code,message=''}=problem.safeParse(value).data??{};
  if(String(code)==='429'||/频率|配额|额度|限流|次数超限|rate.?limit/i.test(message))throw new Issue('limited');
  if(['401','403','50401','INVALID_USER_KEY'].includes(String(code))||
    /未授权|鉴权|权限|INVALID_USER_KEY|unauthorized/i.test(message))throw new Issue('denied');
  if(/无可用车辆|暂无司机|超出服务区/.test(message))throw new Issue('empty');
  throw new Issue('unavailable');
}
const coord=z.union([z.string().regex(/^\d+(\.\d+)?$/),z.number()]).transform(Number).pipe(z.number().positive());
const point=z.object({
  name:z.string().trim().min(2).max(100).regex(/^[^<>\p{Cc}]+$/u),
  longitude:coord.pipe(z.number().max(180)),latitude:coord.pipe(z.number().max(90)),
});
const money=coord.pipe(z.number().max(100000).refine(n=>Math.abs(n*100-Math.round(n*100))<1e-7));
const car=z.object({name:z.enum(['出租车','经济']),minPrice:money,maxPrice:money}).refine(p=>p.maxPrice>=p.minPrice);
const scene=z.object({
  cardScene:z.string(),cardSubScene:z.string().optional(),businessData:z.string().max(16384).optional(),
  modelInput:z.object({startPoint:z.unknown().optional(),endPoint:z.unknown().optional(),points:z.array(z.unknown()).max(20).optional(),
    transportTypeInfoList:z.array(z.unknown()).max(40).optional()}),
});
const clean=(s:string)=>hotelLabel(s).replace(/[\s()·-]/gu,'').replace('国际机场','机场');
function matches(expected:Place,raw:unknown){
  const p=point.safeParse(raw).data;
  if(!p)return;
  const [x,y]=expected.location.split(',').map(Number);
  const meters=111320*Math.hypot((x-p.longitude)*Math.cos(y*Math.PI/180),y-p.latitude);
  const name=clean(expected.name),actual=clean(p.name);
  const city=clean(expected.city),short=name.startsWith(city)?name.slice(city.length):
    city.endsWith('市')&&name.startsWith(city.slice(0,-1))?name.slice(city.length-1):name;
  const airport=name.endsWith('机场');
  if(!(meters<=(airport?2000:350)))return;
  // A terminal/gate or a particular hotel branch must retain its identity.
  // Airport pick-up lots can sit well away from the geocoded building.
  const airportName=actual.match(/^(.{2,}机场)(?:.*(?:上车点|上客区|落客区|下车点))?$/)?.[1];
  if(airport&&airportName&&name.endsWith(airportName))return p.name;
  const equivalent=(n:string)=>n.length>=2&&(actual===n||actual.startsWith(n)&&/^[东西南北正0-9]{1,3}号?门$/.test(actual.slice(n.length)));
  const withoutDistrict=(s:string)=>s.replace(/^[^区县]{1,9}[区县]/,'');
  if(equivalent(name)||equivalent(short)||equivalent(withoutDistrict(short))||
    short.length>=2&&withoutDistrict(actual)===short)return p.name;
}
function quote(j:Journey,plan:z.infer<typeof scene>['modelInput'],scheduled:boolean):Preview{
  const a=matches(j.from,plan.startPoint),b=matches(j.to,plan.endPoint);
  if(!a||!b||a===b)return {status:'empty',message:'高德打车的上下车点与地图定位未能对应，请补全地址。'};
  const cars=plan.transportTypeInfoList?.flatMap(c=>car.safeParse(c).data??[])??[];
  const chosen=cars.find(c=>c.name==='出租车')??cars[0];
  if(!chosen||cars.filter(c=>c.name===chosen.name).length!==1)throw new Issue('empty');
  const {name,minPrice,maxPrice}=chosen;
  const price=minPrice===maxPrice?'¥'+maxPrice:'¥'+minPrice+'–'+maxPrice+'，按区间上限估算';
  const when=scheduled?'按出发时间查询':j.departure?'当前参考，未取得出行时段估价':'当前参考';
  const pickup=a!==j.from.name?'上车点为'+a.slice(0,44)+'。':'';
  return {status:'ok',fare:maxPrice,message:'高德打车 · '+name+'单车估价 '+price+'（'+when+'）。'+pickup+'实际以叫车时为准。'};
}

type Slot=(signal:AbortSignal)=>Promise<void>;
export function amapTaxiSearch(key:string,outer:AbortSignal,slot?:Slot){
  const endpoint=new URL('https://mcp.amap.com/rest/amap_car/dev/mcp');
  endpoint.searchParams.set('key',key);
  let session='',id=0,blocked:Failure|undefined,ready:Promise<void>|undefined;
  async function rpc(method:'initialize'|'notifications/initialized'|'tools/call',params:unknown,signal:AbortSignal){
    if(blocked)throw new Issue(blocked);
    await slot?.(signal);
    signal.throwIfAborted();
    if(blocked)throw new Issue(blocked);
    if(retryAt>Date.now())throw new Issue('limited');
    const requestId=method==='notifications/initialized'?undefined:++id;
    const response=await fetch(endpoint,{method:'POST',redirect:'error',credentials:'omit',signal,
      headers:{'Content-Type':'application/json',Accept:'application/json, text/event-stream',
        ...(method!=='initialize'&&{'MCP-Protocol-Version':version}),...(session&&{'Mcp-Session-Id':session})},
      body:JSON.stringify({jsonrpc:'2.0',id:requestId,method,params})});
    if(!response.ok||!requestId||!response.body){
      await response.body?.cancel();
      if(!requestId&&response.status===202)return;
      if(response.status===429){
        const wait=response.headers.get('Retry-After')??'';
        const end=/^\d+$/.test(wait)?Date.now()+Number(wait)*1000:Date.parse(wait);
        if(Number.isFinite(end))retryAt=Math.max(retryAt,end);
      }
      reject({code:response.status});
    }
    const text=await readPage(response.body);
    signal.throwIfAborted();
    const data=JSON.parse(text);
    if(data?.error)reject(data.error);
    if(data?.jsonrpc!=='2.0'||data.id!==requestId||!data.result)throw new Issue('unavailable');
    if(method==='initialize'){
      if(data.result.protocolVersion!==version)throw new Issue('unavailable');
      session=response.headers.get('mcp-session-id')??'';
    }
    return data.result;
  }
  async function init(signal:AbortSignal){
    await rpc('initialize',{protocolVersion:version,capabilities:{},clientInfo:{name:'Cloustra',version:'1.0'}},signal);
    await rpc('notifications/initialized',{},signal);
  }
  async function plan(j:Journey,signal:AbortSignal):Promise<Preview>{
    ready??=init(signal);
    await ready;
    let origin=j.from.name,destination=j.to.name,departure=j.departure,businessData='';
    const selected=new Set<string>();
    for(;;){
      const r=await rpc('tools/call',{name:'get_taxi_service',arguments:{
        agent_name:'Cloustra',origin,destination,origin_city:j.from.city,destination_city:j.to.city,
        departure_time:departure,arrival_time:'',vehicle_type:[],vehicle_brands:[],price_range:['',''],price_reference:'',
        power_source:'',vehicle_body:[],incar_environment:[],driver_requirements:[],route_requirements:[],waypoints:[],businessData,
      }},signal);
      const data=r.structuredContent;
      if(r.isError||!Array.isArray(data?.entities)||data.entities.length!==1){
        // Distant departure dates can be outside the reservation window.
        // Only this specific parameter rejection permits one current estimate.
        if(!businessData&&departure&&String(data?.code)==='10003'&&data.message==='参数缺失或非法'){
          departure='';continue;
        }
        reject(data);
      }
      const entity=scene.parse(data.entities[0]);
      if(entity.cardScene==='amap_car_plan'){
        const latest=entity.modelInput;
        if(selected.has('from')&&point.safeParse(latest.startPoint).data?.name!==origin||
          selected.has('to')&&point.safeParse(latest.endPoint).data?.name!==destination)throw new Issue('empty');
        return quote(j,latest,!!departure);
      }
      const endpoint=entity.cardSubScene==='start_point'?'from':entity.cardSubScene==='end_point'?'to':undefined;
      if(entity.cardScene!=='amap_car_point'||!endpoint||selected.has(endpoint))throw new Issue('empty');
      const points=entity.modelInput.points??[];
      const choices=points.flatMap(p=>matches(j[endpoint],p)??[]);
      if(choices.length!==1||!entity.businessData){
        const labels=points.flatMap(p=>point.safeParse(p).data?.name??[]);
        const candidates=[...new Set(labels)].slice(0,3);
        return {status:'empty',message:'请在调整接驳中确认高德打车的'+(endpoint==='from'?'上车':'下车')+'位置。',endpoint,candidates};
      }
      selected.add(endpoint);
      if(endpoint==='from')origin=choices[0];else destination=choices[0];
      businessData=entity.businessData;
    }
  }
  const jobs=new Map<string,Promise<Preview>>();
  async function run(j:Journey):Promise<Preview>{
    const signal=AbortSignal.any([outer,AbortSignal.timeout(7000)]);
    try{
      if(!key.trim())throw new Issue('denied');
      signal.throwIfAborted();
      return await plan(j,signal);
    }catch(e){
      const status=signal.aborted||e instanceof Error&&e.name==='TimeoutError'?'timeout':e instanceof Issue?e.status:'unavailable';
      if(status==='limited'&&retryAt<=Date.now())retryAt=Date.now()+60000;
      if(status==='limited'||status==='denied')blocked=status;
      return {status,message:messages[status]};
    }
  }
  return (j:Journey)=>{
    const cacheKey=JSON.stringify(j);
    if(!jobs.has(cacheKey))jobs.set(cacheKey,run(j));
    return jobs.get(cacheKey)!;
  };
}

export async function checkAmapTaxi(key:string,signal:AbortSignal):Promise<Check>{
  const {status,message}=await amapTaxiSearch(key,signal)({
    from:{city:'成都市',name:'青羊区成都博物馆',location:'104.063783,30.657859'},
    to:{city:'成都市',name:'成都杜甫草堂博物馆',location:'104.029346,30.658475'},departure:'',
  });
  return {status,message:'成都博物馆至成都杜甫草堂博物馆。'+message};
}
