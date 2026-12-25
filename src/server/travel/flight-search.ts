import {z} from 'zod';
import {fareVariantKey} from '../../shared/trip-charges.js';
import {serviceKey,serviceMinutes,type TravelQuery,type ServiceOffer} from '../../shared/trip-services.js';
import {publicPage} from './public-page.js';
import {airPort} from './tongcheng.js';
import {airportMatch} from '../../shared/trip-airports.js';
import {travelSetting} from './source-context.js';
import {fareTerms} from './fare-terms.js';

// https://serpapi.com/google-flights-api accepts comma-separated IATA airports.
export function flightPort(name:string){
  const exact=airportMatch(name);
  if(exact)return exact;
  const local=airPort(name);
  return local&&airportMatch(local.airport??(local.city==='CTU'?'成都':local.city==='SHA'?'上海':local.city));
}
const endpoint=z.object({
  id:z.string().regex(/^[A-Z]{3}$/),
  time:z.string().regex(/^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d$/),
});
const terms=z.array(z.string().max(200)).max(40).nullish().catch(null);
const direct=z.object({
  flights:z.tuple([z.object({
    departure_airport:endpoint,arrival_airport:endpoint,
    flight_number:z.string().trim().regex(/^[A-Z\d]{2}\s?\d{1,4}$/),
    airline:z.string().trim().min(1).max(80).regex(/^[\p{L}\p{M}\d &'.()+/-]+$/u),
    duration:z.number().int().positive(),travel_class:z.literal('Economy'),extensions:terms,
  })]),
  layovers:z.array(z.unknown()).max(0).optional(),
  extensions:terms,
  type:z.string().regex(/^one[ -]way$/i).optional(),
  price:z.number().positive().max(1000000),
});
const response=z.object({
  search_metadata:z.object({status:z.literal('Success')}),
  search_parameters:z.object({
    engine:z.literal('google_flights'),currency:z.literal('CNY'),outbound_date:z.iso.date(),
    adults:z.union([z.literal(1),z.literal('1')]).optional(),type:z.union([z.literal(2),z.literal('2')]).optional(),
    return_date:z.never().optional(),
  }),
  best_flights:z.array(z.unknown()).default([]),other_flights:z.array(z.unknown()).default([]),
  error:z.never().optional(),
});

export async function flightSearch(query:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  const key=travelSetting('CLOUSTRA_SERPAPI_KEY');
  if(!key||query.mode!=='飞机'||!z.iso.date().safeParse(query.date).success)return [];
  const a=flightPort(query.from),b=flightPort(query.to);
  if(!a||!b||a.city===b.city)return [];
  const start=a.codes,end=b.codes,date=query.date;
  const request=new URL('https://serpapi.com/search.json');
  request.search=new URLSearchParams({
    engine:'google_flights',departure_id:start.join(','),arrival_id:end.join(','),
    outbound_date:date,type:'2',stops:'1',adults:'1',travel_class:'1',hl:'en',currency:'CNY',api_key:key,
  }).toString();
  let data:z.infer<typeof response>;
  try{
    signal.throwIfAborted();
    data=response.parse(JSON.parse(await publicPage(request.href,signal)));
    signal.throwIfAborted();
  }catch(error){
    // Neither the authenticated URL nor an upstream error may reach the client.
    const status=error instanceof Error&&'httpStatus' in error?error.httpStatus:undefined;
    const safe=Error('Google Flights 暂时无法核实。');
    if(status===401||status===403||status===429)Object.assign(safe,{httpStatus:status});
    if(error instanceof Error&&error.name==='TimeoutError')safe.name='TimeoutError';
    throw safe;
  }
  if(data.search_parameters.outbound_date!==date)return [];
  const offers=new Map<string,ServiceOffer>();
  for(const raw of [...data.best_flights,...data.other_flights]){
    const parsed=direct.safeParse(raw);
    if(!parsed.success)continue;
    const {flights:[flight],price}=parsed.data;
    const {departure_airport:dep,arrival_airport:arr}=flight;
    if(!start.includes(dep.id)||!end.includes(arr.id)||dep.time.slice(0,10)!==date||flight.airline.includes(key))continue;
    const next=arr.time.slice(0,10);
    if(!z.iso.date().safeParse(next).success)continue;
    const days=(Date.parse(next)-Date.parse(date))/86400000;
    if(days< -1||days>2)continue;
    const fromZone=airportMatch(dep.id)?.zone,toZone=airportMatch(arr.id)?.zone;
    if(!fromZone||!toZone)continue;
    // Build a new public link from verified fields. Never reuse an API response URL or booking token.
    const url=new URL('https://www.google.com/travel/flights');
    url.search=new URLSearchParams({q:'One way nonstop flights from '+dep.id+' to '+arr.id+' on '+date,curr:'CNY',hl:'zh-CN'}).toString();
    const offer:ServiceOffer={
      source:'Google Flights',url:url.href,date,number:flight.flight_number.replace(/\s/,''),
      operator:flight.airline,from:dep.id,to:arr.id,depart:dep.time.slice(11),arrive:arr.time.slice(11),
      // A bare price from the API has no itemized tax evidence. Only read
      // unambiguous terms attached to this fare, never another flight's tags.
      days,fromZone,toZone,price,seat:'经济舱',policy:'单程 1 位成人参考价，同行余票、行李和退改请在原站核实。',
      // For direct flights the single segment and the fare describe the
      // same journey. A malformed list might hide an exclusion.
      ...parsed.data.extensions!==null&&flight.extensions!==null&&
        fareTerms([...(parsed.data.extensions??[]),...(flight.extensions??[])]),
    };
    if(serviceMinutes(offer)!==flight.duration)continue;
    const id=serviceKey(offer)+fareVariantKey(offer);
    if(price<(offers.get(id)?.price??Infinity))offers.set(id,offer);
  }
  return [...offers.values()].sort((a,b)=>a.price!-b.price!);
}
