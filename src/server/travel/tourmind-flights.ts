import {z} from 'zod';
import {checkedAllowance,coversCheckedBag} from '../../shared/trip-charges.js';
import {airportMatch,airportTerminal,localMinute,localStamp} from '../../shared/trip-airports.js';
import {serviceKey,serviceMinutes,serviceOffer,travelQuery,type ServiceOffer,type TravelQuery} from '../../shared/trip-services.js';
import {flightPort} from './flight-search.js';
import {tourmindPost} from './tourmind.js';

// https://github.com/tourmind-com/Tourmind-Booking-Skills/blob/main/skills/flight-booking-ai/references/parameter_guide.md
// Anonymous search only. An offer_id is neither a verified fare nor a public booking URL.
const money=z.string().regex(/^\d{1,8}(?:\.\d{1,2})?$/).transform(v=>Math.round(Number(v)*100));
const minutes=z.number().int().positive().max(24*60);
const airport=z.string().regex(/^[A-Z]{3}$/);
const stamp=z.string().regex(/^\d{4}-\d\d-\d\d[ T](?:[01]\d|2[0-3]):[0-5]\d(?::00)?$/);
const code=z.string().regex(/^[A-Z0-9]{2}$/);
const terminal=z.string().trim().max(12).nullish().transform(v=>v?.match(/^T?(\d{1,2}[A-Z]?)$/)?.[1]);
const route={departure_airport:airport,arrival_airport:airport,duration_minutes:minutes};
const flight=z.object({
  currency:z.literal('CNY'),total_price:money,adult_tax:money,adult_fare:money,
  adults:z.number().int().positive(),children:z.literal(0),infants:z.literal(0),
  journeys:z.tuple([z.object({...route,index:z.number().int(),transfer_count:z.literal(0)})]),
  segments:z.tuple([z.object({...route,index:z.number().int(),group:z.number().int(),
    cabin_class:z.literal('Y'),airline:code,flight_no:z.string().regex(/^\d{1,4}$/),available_seats:z.number().int().positive(),
    departure_time:stamp,arrival_time:stamp,departure_terminal:terminal,arrival_terminal:terminal,
  })]),
  baggage:z.array(z.object({segment_index:z.number().int(),passenger_type:z.string(),type:z.string(),
    pieces:z.number().int().min(0).max(20),weight_kg:z.number().int().min(0).max(200),
  })).max(50).nullish(),
});
const response=z.object({code:z.literal(0),data:z.object({offers:z.array(z.unknown()).max(50),total:z.number().int().nonnegative()})});

function routeFor(q:TravelQuery){
  if(!travelQuery.safeParse(q).success||q.mode!=='飞机')return;
  const start=flightPort(q.from),end=flightPort(q.to);
  if(!start||!end||start.city===end.city)return;
  const today=localStamp(Math.floor(Date.now()/60000),start.zone).slice(0,10);
  const latest=(Number(today.slice(0,4))+1)+today.slice(4);
  if(!today||q.date<today||q.date>latest)return;
  return {start,end};
}
export const supportsTourmindFlights=(q:TravelQuery)=>!!routeFor(q);

// A carrier can report the subtraction of local clock readings for both
// its segment and its journey. Match this exact representation only when
// distinct flight numbers at distinct times exhibit the same discrepancy.
// Repeated prices for one flight do not provide independent evidence.
type ClockCandidate={offer:ServiceOffer;key:string};
function clockCandidate(o:ServiceOffer,reported:number,elapsed:number){
  if(!(elapsed>0&&elapsed<=1440)||!o.fromZone||!o.toZone||o.fromZone===o.toZone)return;
  const arrival=new Date(Date.parse(o.date)+o.days*86400000).toISOString().slice(0,10);
  const from=o.date+'T'+o.depart,to=arrival+'T'+o.arrive;
  const wall=(Date.parse(to+'Z')-Date.parse(from+'Z'))/60000;
  if(wall!==reported)return;
  // A repeated clock in a DST fold cannot establish an unambiguous instant.
  for(const [stamp,zone] of [[from,o.fromZone],[to,o.toZone]]){
    const instant=localMinute(stamp,zone);
    if([30,60,90,120].some(n=>localStamp(instant+n,zone)===stamp))return;
  }
  return [o.operator,o.from.slice(0,3),o.to.slice(0,3),reported,elapsed].join('|');
}

export async function tourmindFlights(q:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  const route=routeFor(q);
  if(!route)return [];
  signal.throwIfAborted();
  const {start,end}=route;
  const fromTerminal=airportTerminal(q.from)?.slice(1),toTerminal=airportTerminal(q.to)?.slice(1);
  const raw=await tourmindPost('search_flights',{
    trip_type:'one_way',flight_type:'direct',cabin_class:'Y',adults:q.people,children:0,infants:0,
    legs:[{departure:start.airport??start.city,arrival:end.airport??end.city,departure_date:q.date}],
  },signal);
  signal.throwIfAborted();
  const data=response.safeParse(raw).data?.data;
  if(!data||data.total<data.offers.length)throw Error('TourMind 暂时无法核实航班。');
  const offers=new Map<string,ServiceOffer>();
  const clocks:ClockCandidate[]=[];
  const retain=(o:ServiceOffer)=>{
    const id=serviceKey(o);
    // Prefer an included 20 kg bag on the same flight. If the airline only
    // quoted a base fare, keep it with the checked-bag fee unresolved.
    const previous=offers.get(id);
    const covered=q.bag&&coversCheckedBag(o.bag),wasCovered=q.bag&&coversCheckedBag(previous?.bag);
    if(!previous||(covered!==wasCovered?covered:o.price!<previous.price!))offers.set(id,o);
  };
  for(const row of data.offers){
    const f=flight.safeParse(row).data;
    if(!f||f.adults!==q.people||f.adult_fare<=0||(f.adult_fare+f.adult_tax)*q.people!==f.total_price)continue;
    const j=f.journeys[0],s=f.segments[0],dep=s.departure_airport,arr=s.arrival_airport;
    if(s.available_seats<q.people||!Number(s.flight_no)||s.group!==j.index||s.duration_minutes!==j.duration_minutes||
      j.departure_airport!==dep||j.arrival_airport!==arr||!start.codes.includes(dep)||!end.codes.includes(arr)||
      fromTerminal&&s.departure_terminal!==fromTerminal||toTerminal&&s.arrival_terminal!==toTerminal||
      s.departure_time.slice(0,10)!==q.date)continue;
    const fromZone=airportMatch(dep)?.zone,toZone=airportMatch(arr)?.zone;
    const arrivalDate=s.arrival_time.slice(0,10);
    if(!fromZone||!toZone||!z.iso.date().safeParse(arrivalDate).success||
      localMinute(q.date+'T'+s.departure_time.slice(11,16),fromZone)*60000<=Date.now())continue;
    const rules=f.baggage?.filter(b=>b.segment_index===s.index&&b.passenger_type==='adult'&&b.type==='checked');
    const checked=rules?.length===1?rules[0]:undefined;
    const allowance=checked&&checkedAllowance(checked.pieces,checked.weight_kg);
    const url=new URL('https://www.google.com/travel/flights');
    url.search=new URLSearchParams({q:'One way nonstop flights from '+dep+' to '+arr+' on '+q.date,curr:'CNY',hl:'zh-CN'}).toString();
    const price=(f.adult_fare+f.adult_tax)/100;
    const o=serviceOffer.safeParse({
      source:'TourMind',date:q.date,number:s.airline+s.flight_no,operator:s.airline,seat:'经济舱',via:'直达',
      from:dep+(s.departure_terminal?' T'+s.departure_terminal:''),to:arr+(s.arrival_terminal?' T'+s.arrival_terminal:''),
      fromZone,toZone,days:(Date.parse(arrivalDate)-Date.parse(q.date))/86400000,
      depart:s.departure_time.slice(11,16),arrive:s.arrival_time.slice(11,16),
      price,taxIncluded:true,url:url.href,
      bag:allowance??(checked?'不含免费托运':undefined),
      policy:'TourMind 单程参考价，余量和退改待核。链接仅供在 Google Flights 对照航线，价格可能不同。',
    }).data;
    if(!o)continue;
    const elapsed=serviceMinutes(o);
    if(elapsed===s.duration_minutes){retain(o);continue;}
    const key=clockCandidate(o,s.duration_minutes,elapsed);
    if(key)clocks.push({offer:o,key});
  }
  for(const {offer,key} of clocks){
    if(!clocks.some(c=>c.key===key&&c.offer.depart!==offer.depart&&
      Number(c.offer.number.slice(2))!==Number(offer.number.slice(2))))continue;
    retain({...offer,policy:'供应商给出的时长未考虑时差，已按两地时区计算。请在原站核实时刻、余票与退改规则。Google Flights 仅供对照航线。'});
  }
  return [...offers.values()];
}
