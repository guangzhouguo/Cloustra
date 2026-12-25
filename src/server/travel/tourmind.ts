import {readPage} from './public-page.js';
import {ProviderQueryError} from './provider-results.js';

// The two public search APIs live on separate hosts. Restrict requests to the
// read-only operations in TourMind's flight and hotel parameter guides.
const hotel='https://api.tourmind.com/skill/toc/';
const endpoints={
  search_flights:'https://airxapi.hlzinterface.cn/skill/flight/v1/search_flights',
  search_location:hotel+'search_location',
  search_hotels:hotel+'search_hotels',
  batch_query_room_rates:hotel+'batch_query_room_rates',
  query_ota_hotel_rates:hotel+'query_ota_hotel_rates',
};
type Operation=keyof typeof endpoints;
export const tourmindEnabled=()=>!process.env.VITEST||process.env.CLOUSTRA_TOURMIND_LIVE==='1';
const capacity=()=>({active:0,until:0,queue:new Set<()=>void>()});
const flight=capacity(),rooms=capacity();
export const tourmindLimitedUntil=(air:boolean)=>(air?flight:rooms).until;
const busy=()=>Object.assign(Error('TourMind 查询受限。'),{httpStatus:429});

async function enter(pool:ReturnType<typeof capacity>,signal:AbortSignal){
  signal.throwIfAborted();
  if(pool.until>Date.now())throw busy();
  if(pool.queue.size>=12)throw new ProviderQueryError('busy','TourMind 查询繁忙。');
  if(pool.active<3){pool.active++;return;}
  await new Promise<void>((resolve,reject)=>{
    const ready=()=>{signal.removeEventListener('abort',cancel);resolve();};
    const cancel=()=>{pool.queue.delete(ready);reject(signal.reason);};
    pool.queue.add(ready);
    signal.addEventListener('abort',cancel,{once:true});
  });
}
export async function tourmindPost(op:Operation,body:Record<string,unknown>,outer:AbortSignal):Promise<unknown>{
  if(!Object.hasOwn(endpoints,op))throw Error('不支持的查询操作。');
  const signal=AbortSignal.any([outer,AbortSignal.timeout(op==='batch_query_room_rates'?11000:8000)]);
  const pool=op==='search_flights'?flight:rooms;
  // A supplemental hotel channel comparison must not queue ahead of
  // a direct rate lookup when several stays share the same server slot.
  if(op==='query_ota_hotel_rates'&&pool.active>=3)throw new ProviderQueryError('busy','酒店比价繁忙。');
  await enter(pool,signal);
  try{
    signal.throwIfAborted();
    if(pool.until>Date.now())throw busy();
    const r=await fetch(endpoints[op],{
      method:'POST',redirect:'error',credentials:'omit',signal,
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
    });
    if(r.status!==200||!r.body){
      if(r.status===429){
        const wait=r.headers.get('Retry-After')??'';
        const until=/^\d+$/.test(wait)?Date.now()+Number(wait)*1000:Date.parse(wait);
        pool.until=Math.max(pool.until,Date.now()+60000,Number.isFinite(until)?until:0);
      }
      await r.body?.cancel();
      throw Object.assign(Error('TourMind 查询失败。'),{httpStatus:r.status});
    }
    const text=await readPage(r.body);
    signal.throwIfAborted();
    try{return JSON.parse(text);}catch{throw Error('TourMind 报价格式有误。');}
  }finally{
    const next=pool.queue.values().next().value;
    if(next){pool.queue.delete(next);next();}
    else pool.active--;
  }
}
