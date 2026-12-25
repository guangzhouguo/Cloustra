import {z} from 'zod';
import type {LocalMode,TransferQuery,TransferResult} from '../../shared/trip-services.js';

type Provider=NonNullable<TransferQuery['provider']>;
const number=z.union([z.number(),z.string().trim().regex(/^\d+(?:\.\d+)?$/)]).transform(Number).pipe(z.number().nonnegative());
const meters=number.pipe(z.number().max(2000000)).transform(Math.ceil).optional().catch(undefined);
const seconds=number.pipe(z.number().positive().max(86400));
const price=number.pipe(z.number().positive().max(100000)).nullable().catch(null);
// A zero taxi fare is unavailable, but a zero highway toll is actionable.
const tollAmount=number.pipe(z.number().max(100000)).optional().catch(undefined);
const taxiRoute=z.object({duration:seconds,distance:meters,tolls:tollAmount,toll:tollAmount,taxi_fee:price});
const amapDrive=z.object({taxi_cost:price,paths:z.array(z.unknown())});
const baiduRoutes=z.object({routes:z.array(z.unknown())});
const taxiSupplement=z.object({taxi:z.object({detail:z.array(z.object({total_price:price})).min(1)})});

// Only the dedicated end-to-end taxi estimate is comparable. In particular,
// never pick the cheapest of unqualified day/night prices or a bus segment.
function supplementaryFare(provider:Provider,data:unknown){
  if(provider==='高德')return z.object({taxi_cost:price}).safeParse(data).data?.taxi_cost??null;
  const items=taxiSupplement.safeParse(data).data?.taxi.detail;
  return items?.every(item=>item.total_price===items[0].total_price)?items[0].total_price:null;
}

export function taxiTollDetail(toll?:number){
  if(toll===undefined)return '夜间加价及通行费待核。';
  if(toll===0)return '所选路线通行费 ¥0，夜间加价待核。';
  return '路线过路费约 ¥'+toll+'，未另加，请核实是否已含。';
}

// The Amap price applies to the entire drive, Baidu associates a fare with each route.
// A toll is indicative only and may already be included in the quoted fare.
export function taxiRouteResult(query:TransferQuery,provider:Provider,data:unknown,supplement?:unknown):TransferResult|undefined{
  const amap=provider==='高德'?amapDrive.safeParse(data).data:undefined;
  const alternatives=provider==='百度'?(baiduRoutes.safeParse(data).data?.routes??[])
    .map(row=>taxiRoute.safeParse(row).data).filter(row=>row!==undefined):[];
  // If the first Baidu route has no price, use another quoted route in
  // provider order. Take its own duration, distance and toll together.
  const route=provider==='高德'?taxiRoute.safeParse(amap?.paths[0]).data:
    alternatives.find(row=>row.taxi_fee!==null)??alternatives[0];
  if(!route)return;
  const direct=amap?amap.taxi_cost:route.taxi_fee;
  const fare=direct??supplementaryFare(provider,supplement);
  const toll=amap?route.tolls:route.toll;
  const distance=route.distance?'约 '+(route.distance/1000).toFixed(1)+' 公里，':'';
  const detail=provider+(provider==='百度'&&route!==alternatives[0]?'备选路线':'')+'驾车参考 · '+distance+'按查询时路况估时，未计候车。'+
    (fare===null?'未取得出租车报价。':(direct===null?'公交规划中的出租车估价，':'')+'一辆车参考费 ¥'+fare+'，实际以叫车时为准。')+
    taxiTollDetail(toll);
  return {...query,provider,checkedAt:new Date().toISOString(),minutes:Math.ceil(route.duration/60),fare,detail,
    ...(route.distance&&{distanceMeters:route.distance}),...(toll!==undefined&&{toll}),changes:0};
}

const text=z.string().trim().min(1).max(100).regex(/^[^<>\p{Cc}]+$/u);
const stop=z.object({name:text});
const line=z.object({name:text,departure_stop:stop,arrival_stop:stop,type:z.string().optional().catch(undefined),via_num:meters});
const walk=z.object({distance:meters});
const transit=z.object({duration:seconds,cost:price,walking_distance:meters,segments:z.array(z.object({
  walking:z.unknown().optional(),bus:z.union([z.object({buslines:z.array(z.unknown())}),z.tuple([])]).optional(),
  railway:z.unknown().optional(),taxi:z.unknown().optional(),
})).min(1)});
const baiduStep=z.object({distance:meters,vehicle_info:z.object({type:number,detail:z.unknown().optional()})});
const baiduLine=z.object({name:text,type:number,on_station:text,off_station:text,stop_num:meters});
const ticketTotals=z.array(z.object({ticket_type:number.pipe(z.union([z.literal(0),z.literal(1)])),ticket_price:price})).min(1).max(2);
const baiduRoute=z.object({duration:seconds,price,price_detail:ticketTotals.optional().catch(undefined),
  steps:z.array(z.array(z.unknown()).min(1)).min(1)});
type Ride={mode:LocalMode;from:string;to:string;name:string;stops?:number};
type Path={duration:number;fare:number|null;rides:Ride[];walks:(number|undefined)[];total?:number};

// Amap v3 also emits railway:{via_stops:[],alters:[],spaces:[]} on walking
// and subway segments. A populated object or a nonempty list still counts.
function hasSegment(value:unknown):boolean{
  if(value==null||value==='')return false;
  if(Array.isArray(value))return value.length>0;
  if(typeof value!=='object')return true;
  return Object.values(value).some(v=>v!=null&&v!==''&&(!Array.isArray(v)||v.length>0));
}

function amapPath(value:unknown):Path|undefined{
  const row=transit.safeParse(value).data;
  if(!row)return;
  const rides:Ride[]=[],walks:Path['walks']=[];
  for(const step of row.segments){
    if(hasSegment(step.taxi)||hasSegment(step.railway))return;
    if(hasSegment(step.walking))walks.push(walk.safeParse(step.walking).data?.distance);
    const choice=Array.isArray(step.bus)?undefined:step.bus?.buslines[0];
    if(!choice)continue;
    const bus=line.safeParse(choice).data;
    if(!bus)return;
    // Route names can contain station destinations ("公交12路(…地铁站)").
    const name=bus.name.split(/[（(]/)[0];
    const description=(bus.type??'')+name;
    if(/轮渡|轮船|渡轮|长途汽车|火车/.test(description))return;
    const mode:LocalMode=/机场(?:巴士|大巴)|空港巴士/.test(description)?'机场巴士':
      /地铁|轨道交通|轻轨|机场快轨|机场快线|市域快线/.test(description)?'地铁':'公交';
    rides.push({mode,name:bus.name,from:bus.departure_stop.name,to:bus.arrival_stop.name,stops:bus.via_num});
  }
  return {duration:row.duration,fare:row.cost,rides,walks,total:row.walking_distance};
}

function baiduPath(value:unknown):Path|undefined{
  const row=baiduRoute.safeParse(value).data;
  if(!row)return;
  const rides:Ride[]=[],walks:Path['walks']=[];
  for(const alternatives of row.steps){
    // A step lists interchangeable services. Counting every item would invent transfers.
    const step=baiduStep.safeParse(alternatives[0]).data;
    if(!step)return;
    const {type,detail}=step.vehicle_info;
    if(type===5){walks.push(step.distance);continue;}
    if(type!==3)return;
    const bus=baiduLine.safeParse(detail).data;
    if(!bus||bus.type===8)return;
    const mode=[1,12,13,14].includes(bus.type)?'地铁':[2,4,7].includes(bus.type)?'机场巴士':'公交';
    rides.push({mode,name:bus.name,from:bus.on_station,to:bus.off_station,stops:bus.stop_num});
  }
  // Baidu reports totals per ticket category, not one ticket for each hop.
  // A partial breakdown, a repeated category or an airport shuttle cannot
  // establish a missing whole-route fare.
  const totals=row.price_detail;
  let fare=row.price;
  if(fare===null&&totals&&!rides.some(r=>r.mode==='机场巴士')){
    const needed=new Set(rides.map(r=>r.mode==='地铁'?1:0));
    if(totals.length===needed.size&&totals.every(t=>t.ticket_price!==null&&needed.delete(t.ticket_type))){
      const sum=totals.reduce((s,t)=>s+Math.round(t.ticket_price!*100),0)/100;
      if(sum>0&&sum<=100000)fare=sum;
    }
  }
  return {duration:row.duration,fare,rides,walks};
}

function option(query:TransferQuery,provider:Provider,path:Path):TransferResult|undefined{
  const {rides,walks}=path;
  if(!rides.length||rides.length>101)return;
  const modes=[...new Set(rides.map(r=>r.mode))],changes=rides.length-1;
  if(query.mode&&!modes.includes(query.mode)||modes.some(m=>query.avoid?.includes(m))||
    query.strategy==='不坐地铁'&&modes.includes('地铁')||query.maxChanges!==undefined&&changes>query.maxChanges)return;
  const known=walks.filter(d=>d!==undefined);
  const sum=known.reduce((a,b)=>a+b,0);
  const complete=known.length>0&&known.length===walks.length;
  const walkMeters=path.total===undefined?(complete?sum:undefined):Math.max(path.total,sum);
  if(walkMeters!==undefined&&walkMeters>2000000)return;
  const maxWalkMeters=complete&&(path.total??0)<=sum?Math.max(...known):walkMeters===0?0:undefined;
  // Total walking is a safe upper bound when the provider omits an individual step.
  if(query.maxWalk!==undefined&&(maxWalkMeters??walkMeters??Infinity)>query.maxWalk)return;
  const steps=rides.map(r=>r.from+'乘'+r.name+'至'+r.to+(r.stops?'（途经 '+r.stops+' 站）':'')).join('，');
  const prefix=provider+'路线参考 · '+(walkMeters===undefined?'':'步行 '+walkMeters+' 米，')+'换乘 '+changes+' 次。';
  const suffix=path.fare===null?'票价待核。':'';
  const detail=prefix+steps+suffix;
  return {...query,provider,modes,minutes:Math.ceil(path.duration/60),fare:path.fare,changes,walkMeters,maxWalkMeters,
    checkedAt:new Date().toISOString(),detail:detail.length<=240?detail:prefix+rides.map(r=>r.name).join(' → ').slice(0,180)+'…'+suffix};
}

function rank(t:TransferResult){
  switch(t.strategy){
    case '少换乘':return t.changes??Infinity;
    case '少步行':return t.walkMeters??Infinity;
    case '地铁优先':return t.modes?.includes('地铁')?0:1;
    case '时间优先':return t.minutes;
    case '费用优先':return t.fare??Infinity;
    default:return 0;
  }
}

export function transitRouteResult(query:TransferQuery,provider:Provider,data:unknown):TransferResult|undefined{
  const rows=provider==='高德'?z.object({transits:z.array(z.unknown())}).safeParse(data).data?.transits:
    baiduRoutes.safeParse(data).data?.routes;
  const choices:TransferResult[]=[];
  for(const row of rows??[]){
    const path=provider==='高德'?amapPath(row):baiduPath(row);
    const result=path&&option(query,provider,path);
    if(result)choices.push(result);
  }
  return choices.sort((a,b)=>rank(a)-rank(b))[0];
}
