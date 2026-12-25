import {fareCurrencies,globalFareLink} from './trip-flight-links.js';
import {z} from 'zod';
import {flyaiLink,type ProviderResult} from './trip-links.js';
import {airportMatch,airportTerminal,localMinute,localStamp} from './trip-airports.js';
import {hotelQuery,hotelStreet,type HotelResult} from './trip-hotels.js';

const clock=z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const place=z.string().trim().min(1).max(100);
const mode=z.enum(['飞机','高铁','火车']);
export const travelQuery=z.object({mode,from:place,to:place,date:z.iso.date(),people:z.number().int().min(1).max(99),bag:z.boolean()}).strict();
export type TravelQuery=z.infer<typeof travelQuery>;
export function isUpcoming(q:TravelQuery,today:string){
  const zone=q.mode==='飞机'?airportMatch(q.from)?.zone:undefined;
  return q.date>=(zone&&zone!=='Asia/Shanghai'?localStamp(Math.floor(Date.now()/60000),zone).slice(0,10):today);
}
const localMode=z.enum(['地铁','公交','机场巴士']);
export type LocalMode=z.infer<typeof localMode>;
export const transferQuery=z.object({
  // Local evidence only. Never send these fields as map search parameters.
  fromHotel:hotelStreet.optional(),toHotel:hotelStreet.optional(),
  from:place,to:place,date:z.iso.date(),time:clock,taxi:z.boolean().optional(),
  provider:z.enum(['高德','百度']).optional(),
  strategy:z.enum(['推荐','少换乘','少步行','地铁优先','不坐地铁','时间优先','费用优先']).optional(),
  mode:localMode.optional(),avoid:z.array(localMode).max(3).optional(),
  maxWalk:z.number().int().min(0).max(100000).optional(),maxChanges:z.number().int().min(0).max(99).optional(),
}).strict();
export type TransferQuery=z.infer<typeof transferQuery>;
// Fare is for a single vehicle or one passenger. Waiting for a taxi is budgeted separately.
export type TransferResult=TransferQuery&{
  international?:boolean;
  detail:string;minutes:number;fare:number|null;checkedAt?:string;
  distanceMeters?:number;toll?:number;walkMeters?:number;maxWalkMeters?:number;changes?:number;modes?:LocalMode[];
};
export type TransferIssue={query:TransferQuery;reason:string;blocked?:boolean;endpoint?:'from'|'to';candidates?:string[]};
export const travelRequest=z.object({connectionsOnly:z.literal(true).optional(),previewOnly:z.literal(true).optional(),currencies:z.array(z.string().regex(/^[A-Z]{3}$/)).min(1).max(12).optional(),compareDidi:z.literal(true).optional(),refresh:z.boolean().optional(),archive:z.string().regex(/^[a-f0-9]{64}$/),queries:z.array(travelQuery).max(6),hotels:z.array(hotelQuery).max(6).optional(),transfers:z.array(transferQuery).max(6).optional()}).strict().refine(r=>!r.connectionsOnly||
  r.queries.length===1&&r.queries[0].mode==='飞机'&&!r.transfers?.length&&!r.hotels?.length&&!r.currencies&&!r.compareDidi,
  '中转比价一次只查询一段航线。');

const zone=z.string().max(64).refine(value=>{
  try{new Intl.DateTimeFormat('en',{timeZone:value});return true;}catch{return false;}
});
const sources=new Set(['flights.ch.com','hk.trip.com','m.ly.com','m.ctrip.com','kyfw.12306.cn','flights.ctrip.com','www.12306.cn','www.ceair.com','www.csair.com','www.sichuanair.com','www.airchina.com.cn','www.qunar.com','www.fliggy.com','www.google.com']);
export function bookingUrl(value:string){
  try{
    const url=new URL(value);
    if(url.protocol!=='https:'||url.username||url.password||url.port)return false;
    if(url.hostname==='www.trip.com')return globalFareLink(value);
    if(url.hostname==='dsk.ne.jp')return /^https:\/\/dsk\.ne\.jp\/[A-Z]{3}-[A-Z]{3}\/\d{8}\/$/.test(value);
    if(url.hostname==='train.qunar.com')return /^\/train\/tickets\/[a-z]+-to-[a-z]+\/\d{4}-\d{2}-\d{2}$/.test(url.pathname)&&!url.search&&!url.hash;
    if(url.hostname==='www.aviasales.com')return /^https:\/\/www\.aviasales\.com\/search\/[A-Z]{3}\d{4}[A-Z]{3}1$/.test(value);
    return sources.has(url.hostname)||flyaiLink(url);
  }catch{return false;}
}
export const serviceOffer=z.object({
  source:place,url:z.string().max(1024).refine(bookingUrl),date:z.iso.date(),number:z.string().trim().min(2).max(24),
  operator:place,from:place,to:place,depart:clock,arrive:clock,days:z.number().int().min(-1).max(7),fromZone:zone.optional(),toZone:zone.optional(),
  price:z.number().positive().max(1000000).nullable(),seat:place,via:place.optional(),
  bag:place.optional(),policy:z.string().max(200).optional(),taxIncluded:z.boolean().optional(),
  foreign:z.strictObject({currency:z.enum(fareCurrencies),amount:z.number().positive().max(10000000),
    rate:z.number().positive().max(1000).optional(),asOf:z.iso.date().optional()}).optional(),
  historical:z.object({seenOn:z.iso.date(),price:z.number().positive().max(1000000)}).strict().optional(),
}).strict().refine(o=>{
  const lcc=o.source==='LCCjp';
  const international=o.source==='Trip.com 国际站';
  if(lcc||international||o.foreign||globalFareLink(o.url)||o.url.startsWith('https://dsk.ne.jp/')){
    const fx=o.foreign;
    if(!fx||o.historical||Math.round(fx.amount*100)/100!==fx.amount)return false;
    if(international){
      if(!globalFareLink(o.url)||o.url!=='https://www.trip.com/flights/airport-'+o.from.toLowerCase()+'-'+o.to.toLowerCase()+'/?curr='+fx.currency)return false;
      if((fx.currency==='JPY'||fx.currency==='KRW')&&!Number.isInteger(fx.amount))return false;
    }else if(!lcc||fx.currency!=='JPY'||!Number.isInteger(fx.amount)||(fx.rate??0)>1||
      o.url!=='https://dsk.ne.jp/'+o.from+'-'+o.to+'/'+o.date.replaceAll('-','')+'/')return false;
    return fx.rate!==undefined?!!fx.asOf&&o.price===Math.round(fx.amount*fx.rate*100)/100:
      fx.asOf===undefined&&o.price===null;
  }
  const history=o.source==='Aviasales'||o.url.startsWith('https://www.aviasales.com/');
  return history?o.source==='Aviasales'&&o.price===null&&!!o.historical&&
    o.url==='https://www.aviasales.com/search/'+o.from+o.date.slice(8)+o.date.slice(5,7)+o.to+'1':!o.historical;
},'请核对航线、外币换算及历史参考价。');
export type ServiceOffer=z.infer<typeof serviceOffer>;
export const ticketChoice=z.object({query:travelQuery,checkedAt:z.string().datetime(),offer:serviceOffer}).strict()
  .refine(({query,offer})=>!offer.foreign||query.mode==='飞机'&&offer.date===query.date&&
    !!airportMatch(query.from)?.codes.includes(offer.from)&&!!airportMatch(query.to)?.codes.includes(offer.to),
  '外币报价与指定的航线或日期不符。')
  .refine(({query,offer})=>!offer.historical||query.mode==='飞机'&&query.people===1&&query.date===offer.date&&
    !!airportMatch(query.from)?.codes.includes(offer.from)&&!!airportMatch(query.to)?.codes.includes(offer.to),
  '历史参考价仅适用于该日期的单成人航线。');
export type TicketChoice=z.infer<typeof ticketChoice>;
export type SplitTicket=[ServiceOffer,ServiceOffer];
export type TravelResult={splitTickets?:SplitTicket[];providers?:ProviderResult[];query:TravelQuery;checkedAt:string;offers:ServiceOffer[];notices:string[]};
export type TravelResponse={rates?:{currency:string;rate:number;asOf:string;source:string}[];results:TravelResult[];hotels?:HotelResult[];weather?:Weather;transfers?:TransferResult[];transferIssues?:TransferIssue[]};
export function serviceMinutes(o:ServiceOffer){
  if(o.fromZone||o.toZone){
    if(!o.fromZone||!o.toZone)return NaN;
    const date=new Date(Date.parse(o.date)+o.days*86400000).toISOString().slice(0,10);
    return localMinute(date+'T'+o.arrive,o.toZone)-localMinute(o.date+'T'+o.depart,o.fromZone);
  }
  const time=(s:string)=>Number(s.slice(0,2))*60+Number(s.slice(3));
  return o.days*1440+time(o.arrive)-time(o.depart);
}
// Share results between airport aliases without broadening a fixed airport
// to a whole city. Include the party and baggage in the lookup identity.
export function searchKey(q:TravelQuery){
  const endpoint=(name:string)=>q.mode==='飞机'?[airportMatch(name)?.codes??name.trim(),airportTerminal(name)]:name.trim();
  return JSON.stringify([q.mode,endpoint(q.from),endpoint(q.to),q.date,q.people,q.bag]);
}
// Airlines pad numeric flight numbers differently across sellers (IJ006 / IJ6).
// Railway identifiers can be all digits or start with a single letter.
export function serviceNumber(o:ServiceOffer){
  return /^(?:[A-Z]{2}|[A-Z]\d|\d[A-Z])\s?\d{1,4}$/.test(o.number)&&o.operator!=='中国铁路'&&
    (o.fromZone||o.toZone||o.seat.includes('舱'))?o.number.slice(0,2)+Number(o.number.slice(2)):o.number;
}
export const serviceKey=(o:ServiceOffer)=>JSON.stringify([o.date,serviceNumber(o),o.depart,o.arrive,o.days]);
// Localised storefronts are separate quotes, but not independent sellers.
export const fareSourceName=(source:string)=>source==='Trip.com 国际站'?'Trip.com':source;
export function serviceExpired(t:{checkedAt:string},now=Date.now()){
  const age=now-Date.parse(t.checkedAt);
  return !Number.isFinite(age)||age<0||age>=15*60000;
}

export type Weather={place:string;date:string;low:number;high:number;description:string;rain:number|null};
