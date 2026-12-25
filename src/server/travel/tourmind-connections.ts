import {connectionLabel} from '../../shared/trip-connection.js';
import {z} from 'zod';
import {airportMatch,airportTerminal,localMinute} from '../../shared/trip-airports.js';
import {checkedAllowance,coversCheckedBag} from '../../shared/trip-charges.js';
import {serviceKey,serviceMinutes,serviceOffer,type ServiceOffer,type TravelQuery} from '../../shared/trip-services.js';
import {flightPort} from './flight-search.js';
import {supportsTourmindFlights} from './tourmind-flights.js';
import {tourmindEnabled,tourmindPost} from './tourmind.js';

// https://github.com/tourmind-com/Tourmind-Booking-Skills/blob/main/skills/flight-booking-ai/references/parameter_guide.md#flight-search
// Read one combined offer. Never join separate tickets, keep offer IDs or use a protected operation.
const money=z.string().regex(/^\d{1,8}(?:\.\d{1,2})?$/).transform(v=>Math.round(Number(v)*100));
const airport=z.string().regex(/^[A-Z]{3}$/);
const stamp=z.string().regex(/^\d{4}-\d\d-\d\d[ T](?:[01]\d|2[0-3]):[0-5]\d(?::00)?$/).transform(v=>v.slice(0,16).replace(' ','T'));
const terminal=z.string().trim().max(12).nullish().transform(v=>v?.match(/^T?(\d{1,2}[A-Z]?)$/)?.[1]);
const route={index:z.number().int().nonnegative(),departure_airport:airport,arrival_airport:airport,duration_minutes:z.number().int().positive()};
const segment=z.object({...route,group:z.number().int(),cabin_class:z.literal('Y'),available_seats:z.number().int().positive(),
  airline:z.string().regex(/^[A-Z\d]{2}$/),flight_no:z.string().regex(/^\d{1,4}$/).refine(n=>Number(n)>0),
  departure_time:stamp,arrival_time:stamp,departure_terminal:terminal,arrival_terminal:terminal,
});
const flight=z.object({currency:z.literal('CNY'),total_price:money,adult_tax:money,adult_fare:money,
  adults:z.number().int().positive(),children:z.literal(0),infants:z.literal(0),
  journeys:z.tuple([z.object({...route,transfer_count:z.literal(1)})]),segments:z.tuple([segment,segment]),
  baggage:z.array(z.object({segment_index:z.number().int(),passenger_type:z.string(),type:z.string(),
    pieces:z.number().int().min(0).max(20),weight_kg:z.number().int().min(0).max(200),
  })).max(50).nullish(),
});
const response=z.object({code:z.literal(0),data:z.object({offers:z.array(z.unknown()).max(50),total:z.number().int().nonnegative()})});
type Leg=z.infer<typeof segment>;
function commonBag(f:z.infer<typeof flight>){
  const [a,b]=f.segments.map(s=>{
    const rules=f.baggage?.filter(r=>r.segment_index===s.index&&r.passenger_type==='adult'&&r.type==='checked');
    return rules?.length===1?rules[0]:undefined;
  });
  if(!a||!b)return;
  if(!a.pieces&&!a.weight_kg||!b.pieces&&!b.weight_kg)return '不含免费托运';
  return checkedAllowance(Math.min(a.pieces,b.pieces),Math.min(a.weight_kg,b.weight_kg));
}
const place=(port:string,t?:string)=>port+(t?' T'+t:'');
const number=(s:Leg)=>s.airline+s.flight_no;
function detail(s:Leg){
  return number(s)+' 经济舱 '+s.departure_time.replace('T',' ')+' '+place(s.departure_airport,s.departure_terminal)+
    ' → '+s.arrival_time.replace('T',' ')+' '+place(s.arrival_airport,s.arrival_terminal);
}
export async function tourmindConnections(q:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  if(!tourmindEnabled()||!supportsTourmindFlights(q))return [];
  signal.throwIfAborted();
  const start=flightPort(q.from)!,end=flightPort(q.to)!;
  const fromTerminal=airportTerminal(q.from)?.slice(1),toTerminal=airportTerminal(q.to)?.slice(1);
  const raw=await tourmindPost('search_flights',{
    trip_type:'one_way',flight_type:'transfer',cabin_class:'Y',adults:q.people,children:0,infants:0,
    legs:[{departure:start.airport??start.city,arrival:end.airport??end.city,departure_date:q.date}],
  },signal);
  signal.throwIfAborted();
  const data=response.safeParse(raw).data?.data;
  if(!data||data.total<data.offers.length)throw Error('TourMind 暂时无法核实中转航班。');
  const offers=new Map<string,ServiceOffer>();
  for(const row of data.offers){
    const f=flight.safeParse(row).data;
    if(!f||f.adults!==q.people||f.adult_fare<=0||(f.adult_fare+f.adult_tax)*q.people!==f.total_price)continue;
    const [a,b]=f.segments,j=f.journeys[0],from=a.departure_airport,to=b.arrival_airport,hub=a.arrival_airport;
    if(a.index===b.index||a.group!==j.index||b.group!==j.index||Math.min(a.available_seats,b.available_seats)<q.people||
      from!==j.departure_airport||to!==j.arrival_airport||!start.codes.includes(from)||!end.codes.includes(to)||
      a.departure_time.slice(0,10)!==q.date||hub!==b.departure_airport||from===hub||to===hub||
      fromTerminal&&a.departure_terminal!==fromTerminal||toTerminal&&b.arrival_terminal!==toTerminal)continue;
    const dep=airportMatch(from),via=airportMatch(hub),arr=airportMatch(to);
    if(dep?.airport!==from||via?.airport!==hub||arr?.airport!==to)continue;
    const depart=localMinute(a.departure_time,dep.zone),arrive=localMinute(b.arrival_time,arr.zone);
    const land=localMinute(a.arrival_time,via.zone),takeoff=localMinute(b.departure_time,via.zone);
    const wait=takeoff-land;
    if(depart*60000<=Date.now()||wait<=0||land-depart!==a.duration_minutes||arrive-takeoff!==b.duration_minutes||
      arrive-depart!==j.duration_minutes)continue;
    const date=b.arrival_time.slice(0,10),overnight=a.arrival_time.slice(0,10)!==b.departure_time.slice(0,10);
    const change=a.arrival_terminal&&b.departure_terminal&&a.arrival_terminal!==b.departure_terminal;
    const url=new URL('https://www.google.com/travel/flights');
    url.search=new URLSearchParams({q:'One way flights from '+from+' to '+to+' via '+hub+' on '+q.date,curr:'CNY',hl:'zh-CN'}).toString();
    const price=(f.adult_fare+f.adult_tax)/100;
    const o=serviceOffer.safeParse({
      source:'TourMind',date:q.date,number:number(a)+' + '+number(b),operator:[...new Set([a.airline,b.airline])].join(' + '),
      seat:'经济舱',from:place(from,a.departure_terminal),to:place(to,b.arrival_terminal),fromZone:dep.zone,toZone:arr.zone,
      days:(Date.parse(date)-Date.parse(q.date))/86400000,depart:a.departure_time.slice(11),arrive:b.arrival_time.slice(11),
      via:connectionLabel(hub,wait,overnight,!!change),
      price,taxIncluded:true,bag:commonBag(f),url:url.href,
      policy:detail(a)+'。'+detail(b)+'。均为当地时间。请核实是否联程、转机时间及行李直挂。Google Flights 仅供对照航线。',
    }).data;
    if(!o||serviceMinutes(o)!==j.duration_minutes)continue;
    const id=serviceKey(o),previous=offers.get(id);
    const covered=q.bag&&coversCheckedBag(o.bag),wasCovered=q.bag&&coversCheckedBag(previous?.bag);
    if(!previous||(covered!==wasCovered?covered:price<previous.price!))offers.set(id,o);
  }
  return [...offers.values()];
}
