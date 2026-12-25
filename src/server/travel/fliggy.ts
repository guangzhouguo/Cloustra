import {connectionLabel} from '../../shared/trip-connection.js';
import {z} from 'zod';
import {airportMatch,airportTerminal,localMinute,localStamp} from '../../shared/trip-airports.js';
import {fareVariantKey} from '../../shared/trip-charges.js';
import {flyaiLink} from '../../shared/trip-links.js';
import {hotelOffer,hotelQuery,nightsBetween,withinCap,type HotelOffer,type HotelQuery} from '../../shared/trip-hotels.js';
import {serviceKey,serviceMinutes,serviceOffer,travelQuery,type TravelQuery,type ServiceOffer} from '../../shared/trip-services.js';
import {flightPort} from './flight-search.js';
import {fareTerms} from './fare-terms.js';
import {fliggyEnabled,searchFlyai} from './fliggy-search.js';
import {hotelCity} from './hotel-cities.js';
import {matchesTrain,railEndpoints} from './rail.js';
export {fliggyEnabled,FliggyRateLimit} from './fliggy-search.js';

// https://github.com/alibaba-flyai/flyai-skill/tree/main/skills/flyai/references
// The trial service also returns masked fields such as "2xx" and "¥5x".
const url=z.string().max(1024).refine(s=>{const u=URL.parse(s);return u!==null&&flyaiLink(u);});
const label=z.string().trim().min(1).max(80).regex(/^[^<>\p{Cc}\p{Cf}]+$/u);
const stamp=z.string().regex(/^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d(?::00)?$/);
const segment=z.object({
  depStationName:label,arrStationName:label,depStationCode:z.string().optional(),arrStationCode:z.string().optional(),
  depDateTime:stamp,arrDateTime:stamp,transportType:z.enum(['火车','飞机']),marketingTransportNo:label,
  marketingTransportName:label.nullish(),seatClassName:label,duration:z.union([z.string(),z.number()]),
  quantity:z.union([z.string(),z.number()]).nullish(),stopInfos:z.array(z.unknown()).max(0).nullish(),
  depTerm:label.or(z.literal('')).nullish(),arrTerm:label.or(z.literal('')).nullish(),
});
const cny=z.literal('CNY').optional();
const currency={currency:cny,currencyCode:cny,priceCurrency:cny};
const item=z.object({...currency,jumpUrl:url,journeys:z.tuple([z.object({
  journeyType:z.literal('直达'),segments:z.tuple([segment]),
})]),tags:z.array(label).nullish(),ticketPrice:z.unknown().optional(),adultPrice:z.unknown().optional(),price:z.unknown().optional()});
function amount(raw:unknown){
  if(typeof raw!=='number'&&typeof raw!=='string')return;
  const value=/^[¥￥]?([0-9]{1,6}(?:\.\d{1,2})?)$/u.exec(String(raw).trim())?.[1];
  if(value&&Number(value)>0)return Number(value);
}
type Segment=z.infer<typeof segment>;
type Route=Pick<ServiceOffer,'from'|'to'|'operator'|'fromZone'|'toZone'|'via'>;
async function search(q:TravelQuery,origin:string,destination:string,signal:AbortSignal,endpoint:(s:Segment)=>Route|undefined){
  const air=q.mode==='飞机';
  const rows=await searchFlyai(air?'search-flight':'search-train',[
    '--origin',origin,'--destination',destination,'--dep-date',q.date,'--journey-type','1','--sort-type','3',
  ],signal);
  const offers:ServiceOffer[]=[];
  for(const raw of rows){
    const row=item.safeParse(raw);
    if(!row.success)continue;
    const o=row.data,s=o.journeys[0].segments[0];
    if(s.transportType!==(air?'飞机':'火车')||s.depDateTime.slice(0,10)!==q.date)continue;
    if(/停运|开售|停售|无票|抢票|候补|预约|售罄|已售完|仅限|专享|会员|中转|过站|经停/.test((o.tags??[]).join(' ')+s.seatClassName))continue;
    if(s.quantity!=null&&(!/^\d{1,4}$/.test(String(s.quantity))||Number(s.quantity)<q.people))continue;
    if(!z.iso.date().safeParse(s.arrDateTime.slice(0,10)).success)continue;
    const route=endpoint(s);
    if(!route)continue;
    const rawPrice=o.ticketPrice??o.adultPrice??o.price;
    const price=amount(rawPrice);
    if(price===undefined&&!/^[¥￥]?\d*[xX]+$/u.test(String(rawPrice)))continue;
    const shown=price&&(s.quantity!=null||air&&q.people===1)?price:null;
    const singleFare=air&&shown&&[o.ticketPrice,o.adultPrice,o.price].every(p=>p==null||amount(p)===shown);
    const days=(Date.parse(s.arrDateTime.slice(0,10))-Date.parse(q.date))/86400000;
    const offer=serviceOffer.safeParse({...route,source:'飞猪',number:s.marketingTransportNo,url:o.jumpUrl,date:q.date,
      depart:s.depDateTime.slice(11,16),arrive:s.arrDateTime.slice(11,16),days,price:shown,
      ...singleFare&&fareTerms(o.tags??[]),
      seat:shown?s.seatClassName:'仅供时刻参考',policy:shown?'请在飞猪核实余量、税费和退改规则。':'未确认票价或余量，请在飞猪核实。'});
    const minutes=Number(/^(\d{1,5})(?:分钟)?$/.exec(String(s.duration))?.[1]);
    if(offer.success&&minutes>0&&serviceMinutes(offer.data)===minutes)offers.push(offer.data);
  }
  return offers;
}

export async function fliggyFlights(q:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  if(!fliggyEnabled()||q.mode!=='飞机'||!travelQuery.safeParse(q).success)return [];
  const a=flightPort(q.from),b=flightPort(q.to);
  if(!a||!b||a.city===b.city)return [];
  const start=airportTerminal(q.from),end=airportTerminal(q.to);
  return search(q,a.airport??a.city,b.airport??b.city,signal,s=>{
    if(start&&s.depTerm!==start||end&&s.arrTerm!==end)return;
    const dep=s.depStationCode,arr=s.arrStationCode;
    if(!dep||!arr||!a.codes.includes(dep)||!b.codes.includes(arr)||s.seatClassName!=='经济舱'||
      !s.marketingTransportName||!/^[A-Z\d]{2}\d{1,4}$/.test(s.marketingTransportNo))return;
    const fromZone=airportMatch(dep)?.zone,toZone=airportMatch(arr)?.zone;
    if(!fromZone||!toZone)return;
    const terminal=(t?:string|null)=>t&&/^T\d{1,2}[A-Z]?$/.test(t)?' '+t:'';
    return {from:dep+terminal(s.depTerm),to:arr+terminal(s.arrTerm),operator:s.marketingTransportName,fromZone,toZone,via:'直达'};
  });
}

// FlyAI search-flight --journey-type 2 returns a price for the combination.
// Never add two unrelated tickets, or assume a protected transfer or through baggage.
const minutes=z.union([z.string().regex(/^[1-9]\d{0,4}(?:分钟)?$/u).transform(s=>parseInt(s,10)),z.number().int().positive()]);
const airport=z.string().regex(/^[A-Z]{3}$/);
const connectionLeg=segment.omit({depStationName:true,arrStationName:true}).extend({...currency,
  transportType:z.literal('飞机'),seatClassName:z.literal('经济舱'),marketingTransportName:label,
  marketingTransportNo:z.string().regex(/^[A-Z\d]{2}\d{1,4}$/),
  depStationCode:airport,arrStationCode:airport,duration:minutes,
  quantity:z.union([z.string().regex(/^\d{1,4}$/).transform(Number),z.number().int().nonnegative()]),
});
const connection=item.extend({totalDuration:minutes.optional(),journeys:z.tuple([z.object({...currency,
  journeyType:z.literal('中转'),totalDuration:minutes,segments:z.tuple([connectionLeg,connectionLeg]),
})])});
type FlightLeg=z.infer<typeof connectionLeg>;
function connectionClock(s:FlightLeg){
  const a=airportMatch(s.depStationCode),b=airportMatch(s.arrStationCode);
  if(a?.airport!==s.depStationCode||b?.airport!==s.arrStationCode||a.city===b.city)return;
  const start=localMinute(s.depDateTime.slice(0,16).replace(' ','T'),a.zone);
  const end=localMinute(s.arrDateTime.slice(0,16).replace(' ','T'),b.zone);
  if(end-start!==s.duration)return;
  return {start,end,fromZone:a.zone,toZone:b.zone};
}
function connectionDetail(s:FlightLeg){
  const terminal=(name?:string|null)=>name&&/^[A-Z0-9]{1,4}$/.test(name)?' '+name:'';
  return s.marketingTransportNo+' '+s.depDateTime.slice(0,16)+' '+s.depStationCode+terminal(s.depTerm)+
    ' → '+s.arrDateTime.slice(0,16)+' '+s.arrStationCode+terminal(s.arrTerm);
}
export async function fliggyConnections(q:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  if(!fliggyEnabled()||q.mode!=='飞机'||!travelQuery.safeParse(q).success)return [];
  const a=flightPort(q.from),b=flightPort(q.to);
  if(!a||!b||a.city===b.city||q.date<localStamp(Math.floor(Date.now()/60000),a.zone).slice(0,10))return [];
  signal.throwIfAborted();
  const rows=await searchFlyai('search-flight',['--origin',a.airport??a.city,'--destination',b.airport??b.city,
    '--dep-date',q.date,'--journey-type','2','--sort-type','3'],signal);
  signal.throwIfAborted();
  const start=airportTerminal(q.from),end=airportTerminal(q.to);
  const offers=new Map<string,ServiceOffer>();
  for(const raw of rows){
    const o=connection.safeParse(raw).data;
    if(!o||/停运|开售|停售|无票|抢票|候补|预约|售罄|已售完|仅限|专享|会员|经停|跨机场|换机场/.test((o.tags??[]).join(' ')))continue;
    const [{segments:[s,t],totalDuration}]=o.journeys;
    const from=s.depStationCode,hub=s.arrStationCode,to=t.arrStationCode;
    if(!a.codes.includes(from)||!b.codes.includes(to)||hub!==t.depStationCode||
      start&&s.depTerm!==start||end&&t.arrTerm!==end||s.depDateTime.slice(0,10)!==q.date||
      Math.min(s.quantity,t.quantity)<q.people||o.totalDuration!==undefined&&o.totalDuration!==totalDuration)continue;
    const first=connectionClock(s),last=connectionClock(t);
    if(!first||!last||first.start*60000<=Date.now()||last.start<=first.end||last.end-first.start!==totalDuration)continue;
    const price=amount(o.ticketPrice??o.adultPrice);
    if(!price||[o.ticketPrice,o.adultPrice,o.price].some(v=>v!=null&&amount(v)!==price))continue;
    const days=(Date.parse(t.arrDateTime.slice(0,10))-Date.parse(q.date))/86400000;
    const wait=last.start-first.end,overnight=s.arrDateTime.slice(0,10)!==t.depDateTime.slice(0,10);
    const change=s.arrTerm&&t.depTerm&&s.arrTerm!==t.depTerm;
    const operator=[...new Set([s,t].map(leg=>leg.marketingTransportName.split('|').at(-1)!.trim()))].join(' + ');
    const offer=serviceOffer.safeParse({source:'飞猪',url:o.jumpUrl,date:q.date,price,seat:'经济舱',days,
      ...fareTerms(o.tags??[],false,true),
      number:s.marketingTransportNo+' + '+t.marketingTransportNo,operator,
      from:from+(start?' '+start:''),to:to+(end?' '+end:''),fromZone:first.fromZone,toZone:last.toZone,
      depart:s.depDateTime.slice(11,16),arrive:t.arrDateTime.slice(11,16),
      via:connectionLabel(hub,wait,overnight,!!change),
      policy:connectionDetail(s)+'。'+connectionDetail(t)+'。均为当地时间。请核实是否联程、转机时间、税费、托运及行李直挂。'
    }).data;
    if(!offer||serviceMinutes(offer)!==totalDuration)continue;
    const id=serviceKey(offer)+fareVariantKey(offer);
    if(price<(offers.get(id)?.price??Infinity))offers.set(id,offer);
  }
  return [...offers.values()];
}

export async function fliggyRail(q:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  if(!fliggyEnabled()||q.mode==='飞机'||!travelQuery.safeParse(q).success)return [];
  const {origin,destination}=await railEndpoints(q,signal);
  return search(q,origin.name,destination.name,signal,s=>{
    const from=s.depStationName.replace(/站$/u,''),to=s.arrStationName.replace(/站$/u,'');
    if(!origin.matches(from)||!destination.matches(to)||!matchesTrain(q.mode,s.marketingTransportNo))return;
    return {from,to,operator:'中国铁路'};
  });
}
const room=z.object({...currency,name:label,price:z.unknown(),detailUrl:url,cityName:label.optional(),
  checkInDate:z.iso.date().optional(),checkOutDate:z.iso.date().optional()});
export async function fliggyHotels(q:HotelQuery,signal:AbortSignal):Promise<HotelOffer[]>{
  if(!fliggyEnabled()||!hotelQuery.safeParse(q).success)return [];
  const city=hotelCity(q.city);
  if(!city)return [];
  const rows=await searchFlyai('search-hotel',['--dest-name',city,'--check-in-date',q.checkIn,'--check-out-date',q.checkOut,
    '--sort','price_asc'],signal);
  const offers:HotelOffer[]=[],multi=nightsBetween(q.checkIn,q.checkOut)>1;
  for(const raw of rows){
    const parsed=room.safeParse(raw);
    if(!parsed.success)continue;
    const r=parsed.data;
    if(r.cityName&&hotelCity(r.cityName)!==city||r.checkInDate&&r.checkInDate!==q.checkIn||r.checkOutDate&&r.checkOutDate!==q.checkOut)continue;
    // A bare price can stand for the whole stay. Only accept it for a single night.
    const nightly=typeof r.price==='string'?r.price.match(/^([¥￥]?\d{1,6}(?:\.\d{1,2})?)\s*\/(?:间\/)?晚$/u)?.[1]:undefined;
    if(multi&&!nightly)continue;
    const offer=hotelOffer.safeParse({source:'飞猪',url:r.detailUrl,name:r.name,nightly:amount(nightly??r.price),kind:'reference',
      detail:'所选日期的参考房价，人数、房间数、含税总价和整段余量请在飞猪核实。'});
    if(offer.success&&withinCap(q,offer.data))offers.push(offer.data);
  }
  return offers;
}
