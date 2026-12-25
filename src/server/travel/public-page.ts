import {globalFareLink} from '../../shared/trip-flight-links.js';
import {setTimeout as delay} from 'node:timers/promises';
import {travelSetting} from './source-context.js';
import {Agent,get} from 'node:https';
import type {IncomingMessage} from 'node:http';
import {Readable} from 'node:stream';
import {humanBrowserUpstream} from '../browser/upstream.js';

const allowed=new Set(['flights.ch.com','hk.trip.com','m.ly.com','m.ctrip.com','train.qunar.com','kyfw.12306.cn','api.open-meteo.com','restapi.amap.com','api.map.baidu.com','serpapi.com']);
// Permit the host's existing loopback proxy only for the two public Trip.com
// pages. No passenger details, map addresses, credentials or arbitrary URLs.
function publicTripQuery(u:URL){
  if(u.hostname!=='hk.trip.com'||u.hash)return false;
  if(u.pathname==='/hotels/list')return /^\?checkin=\d{4}-\d{2}-\d{2}&checkout=\d{4}-\d{2}-\d{2}&curr=CNY&adult=\d{1,2}&city=\d+&roomQuantity=\d{1,2}$/.test(u.search);
  return /^\/flights\/(?:airport-[a-z]{3}-[a-z]{3}|[a-z-]+-to-[a-z-]+\/airfares-[a-z]{3}-[a-z]{3})\/$/.test(u.pathname)&&u.search==='?curr=CNY';
}
function unavailable(error:unknown){
  const cause=error instanceof TypeError?error.cause:undefined;
  return cause&&typeof cause==='object'&&'code' in cause&&
    ['ECONNREFUSED','ENETUNREACH','EHOSTUNREACH','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT'].includes(String(cause.code));
}
async function throughHost(u:URL,signal:AbortSignal,proxy:string){
  const agent=new Agent({proxyEnv:{HTTPS_PROXY:proxy,NO_PROXY:process.env.no_proxy??process.env.NO_PROXY}});
  try{
    const response=await new Promise<IncomingMessage>((resolve,reject)=>{
      get(u,{agent,signal,headers:{'Accept-Encoding':'identity'}},resolve).on('error',reject);
    });
    if(response.statusCode!==200){
      response.destroy();
      throw Object.assign(Error('网站未返回结果。'),{httpStatus:response.statusCode});
    }
    return await readPage(Readable.toWeb(response) as ReadableStream<Uint8Array>);
  }finally{agent.destroy();}
}

// Only anonymous, fixed-format timetable and hotel GETs may be replayed.
// In particular no map keys, API requests, user-supplied locations, challenge
// redirects or Trip.com upstream requests are eligible.
function retryablePage(u:URL){
  if(u.hash)return false;
  const path=u.pathname+u.search;
  switch(u.hostname){
    case 'kyfw.12306.cn':return path==='/otn/resources/js/framework/station_name.js';
    case 'm.ctrip.com':return /^\/html5\/trains\/[a-z]+-[a-z]+\/\?dDate=\d{4}-\d{2}-\d{2}$/.test(path);
    case 'train.qunar.com':return /^\/train\/tickets\/[a-z]+-to-[a-z]+\/\d{4}-\d{2}-\d{2}$/.test(path);
    case 'flights.ch.com':return /^\/flight-date\/[A-Z]{3}-[A-Z]{3}\/$/.test(path);
    case 'm.ly.com':return /^\/travel\/flight\/[A-Z]{3}-[A-Z]{3}\?date=\d{4}-\d{2}-\d{2}$/.test(path)||
      /^\/travel\/hotel\/\d+\?checkIn=\d{4}-\d{2}-\d{2}&checkOut=\d{4}-\d{2}-\d{2}$/.test(path);
    default:return false;
  }
}
// One additional attempt per origin per request window across all users.
// Keep only the hostname, never any part of a traveller's search criteria.
const retryAfter=new Map<string,number>();
function reserveRetry(host:string,r:Response){
  const hint=r.headers.get('Retry-After');
  const now=Date.now(),until=retryAfter.get(host)??0;
  if(hint!==null||[401,403,429].includes(r.status)){
    const retry=hint&&/^\d+$/.test(hint)?now+Number(hint)*1000:Date.parse(hint??'');
    retryAfter.set(host,Math.max(until,now+60000,Number.isFinite(retry)?retry:0));
    return;
  }
  if(![502,503,504].includes(r.status)||until>now)return;
  const reservation=now+10500;
  retryAfter.set(host,reservation);
  return reservation;
}

/** Providers build the path from validated station codes. No cookies or user-supplied hosts. */
export async function publicPage(url:string,signal:AbortSignal):Promise<string>{
  const u=new URL(url);
  const referenceRate=url==='https://api.frankfurter.dev/v1/latest?base=JPY&symbols=CNY'||url==='https://api.frankfurter.dev/v2/rates?base=CNY';
  const dataAPI=u.origin==='https://api.travelpayouts.com'&&u.pathname==='/aviasales/v3/prices_for_dates';
  if(u.protocol!=='https:'||u.port||u.username||u.password||(!allowed.has(u.hostname)&&!dataAPI&&!referenceRate&&!globalFareLink(url)))throw Error('不支持的查询来源。');
  const token=dataAPI&&travelSetting('CLOUSTRA_TRAVELPAYOUTS_TOKEN');
  if(dataAPI&&!token)throw Error('Aviasales 尚未授权。');
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(10500)]);
  deadline.throwIfAborted();
  let response:Response;
  try{
    response=await fetch(u,{redirect:'error',credentials:'omit',signal:deadline,
      ...(token&&{headers:{'X-Access-Token':token}})});
  }catch(error){
    // A response, redirect, TLS failure or user cancellation is final.
    if(deadline.aborted||!publicTripQuery(u)||!unavailable(error))throw error;
    const upstream=humanBrowserUpstream(),proxy=upstream&&new URL(upstream);
    if(!proxy||proxy.username||proxy.password)throw error;
    return throughHost(u,deadline,proxy.origin);
  }
  const retry=!response.ok&&retryablePage(u)&&reserveRetry(u.hostname,response);
  if(retry){
    // Same URL, direct connection and original deadline. No recursive retry.
    await response.body?.cancel();
    await delay(350,undefined,{signal:deadline});
    deadline.throwIfAborted();
    // A parallel lookup may have received a refusal in the meantime.
    if(retryAfter.get(u.hostname)===retry){
      response=await fetch(u,{redirect:'error',credentials:'omit',signal:deadline});
      if(!response.ok)reserveRetry(u.hostname,response);
    }
  }
  if(!response.ok||!response.body){await response.body?.cancel();throw Object.assign(Error('网站未返回结果。'),{httpStatus:response.status});}
  return readPage(response.body);
}
export async function readPage(body:ReadableStream<Uint8Array>){
  const reader=body.getReader(),decoder=new TextDecoder();
  let result='',size=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)return result+decoder.decode();
      size+=value.byteLength;
      if(size>6*1024*1024)throw Error('查询结果过大。');
      result+=decoder.decode(value,{stream:true});
    }
  }finally{await reader.cancel().catch(()=>{});}
}
