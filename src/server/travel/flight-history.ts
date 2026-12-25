import {travelSetting} from './source-context.js';
import {z} from 'zod';
import {airportMatch,localStamp} from '../../shared/trip-airports.js';
import {serviceMinutes,serviceOffer,type ServiceOffer,type TravelResult} from '../../shared/trip-services.js';
import {publicPage} from './public-page.js';

// Travelpayouts Data API, not the live Flight Search API. The one-way link
// encodes DDMM, cabin and adult count. The cached amount must never set price.
// https://support.travelpayouts.com/hc/en-us/articles/203956163-Aviasales-Data-API
// https://support.travelpayouts.com/hc/en-us/articles/5711895629714-Aviasales-affiliate-links
const iata=z.string().regex(/^[A-Z]{3}$/);
const currency=z.string().regex(/^cny$/i);
const cached=z.object({
  origin:iata,destination:iata,origin_airport:iata,destination_airport:iata,
  airline:z.string().regex(/^[A-Z0-9]{2}$/),flight_number:z.string().regex(/^\d{1,4}$/),
  departure_at:z.iso.datetime({offset:true}),return_at:z.literal('').nullish(),transfers:z.literal(0),
  duration_to:z.number().int().positive().max(24*60),duration:z.number().optional(),
  duration_back:z.literal(0).nullish(),return_transfers:z.literal(0).nullish(),
  price:z.number().positive().max(1000000),currency:currency.optional(),
  link:z.string().regex(/^\/search\/[A-Z]{3}\d{4}[A-Z]{3}1\?/).max(4096),
});
const response=z.object({success:z.literal(true),currency:currency.optional(),data:z.array(z.unknown()).max(30),error:z.null().optional()});
const domestic=(zone:string)=>zone==='Asia/Shanghai'||zone==='Asia/Urumqi';

function priceDate(link:URL,now:number){
  const dates=link.searchParams.getAll('search_date');
  if(dates.length!==1||!/^\d{8}$/.test(dates[0]))return;
  const d=dates[0],day=d.slice(4)+'-'+d.slice(2,4)+'-'+d.slice(0,2);
  if(!z.iso.date().safeParse(day).success)return;
  // search_date has day precision. Show the source day, never the fetch time,
  // and reject days outside the provider's stated 48-hour history window.
  const age=Date.parse(new Date(now).toISOString().slice(0,10))-Date.parse(day);
  if(age>=0&&age<=2*86400000)return day;
}

export async function historicalOffer(result:TravelResult,signal:AbortSignal):Promise<ServiceOffer|undefined>{
  const q=result.query,start=airportMatch(q.from),end=airportMatch(q.to);
  if(!start||!end||start.city===end.city||domestic(start.zone)&&domestic(end.zone))return;
  const request=new URL('https://api.travelpayouts.com/aviasales/v3/prices_for_dates');
  request.search=new URLSearchParams({origin:start.airport??start.city,destination:end.airport??end.city,
    departure_at:q.date,one_way:'true',direct:'true',currency:'cny',limit:'30'}).toString();
  const data=response.parse(JSON.parse(await publicPage(request.href,signal)));
  signal.throwIfAborted();
  const now=Date.now(),day=q.date.slice(8)+q.date.slice(5,7);
  for(const candidate of data.data){
    const row=cached.safeParse(candidate).data;
    if(!row||row.duration!==undefined&&row.duration!==row.duration_to)continue;
    const from=row.origin_airport,to=row.destination_airport;
    if(!start.codes.includes(from)||!end.codes.includes(to)||![start.city,from].includes(row.origin)||![end.city,to].includes(row.destination))continue;
    const link=URL.parse(row.link,'https://www.aviasales.com');
    if(!link||link.pathname!=='/search/'+row.origin+day+row.destination+'1')continue;
    const currencies=link.searchParams.getAll('expected_price_currency');
    if(currencies.some(v=>!currency.safeParse(v).success)||!currencies.length&&!data.currency&&!row.currency)continue;
    const seenOn=priceDate(link,now);
    const fromZone=airportMatch(from)?.zone,toZone=airportMatch(to)?.zone;
    if(!seenOn||!fromZone||!toZone)continue;
    const minute=Date.parse(row.departure_at)/60000;
    if(!Number.isInteger(minute)||minute*60000<=now)continue;
    const d=localStamp(minute,fromZone),a=localStamp(minute+row.duration_to,toZone);
    if(!a||d.slice(0,10)!==q.date||!row.departure_at.endsWith('Z')&&row.departure_at.slice(0,16)!==d)continue;
    const days=(Date.parse(a.slice(0,10))-Date.parse(q.date))/86400000;
    const number=row.airline+row.flight_number,depart=d.slice(11),arrive=a.slice(11);
    if(result.offers.some(o=>o.number===number&&(o.from!==from||o.to!==to||o.depart!==depart||o.arrive!==arrive||o.days!==days)))continue;
    const offer=serviceOffer.safeParse({
      source:'Aviasales',date:q.date,number,operator:row.airline,from,to,depart,arrive,days,fromZone,toZone,price:null,
      historical:{seenOn,price:row.price},seat:'经济舱 · 历史参考',via:'直飞记录',bag:'行李额度及费用待核',
      policy:'近 48 小时单成人历史记录，未计入小计。请在原站确认当日执飞、税费、余票与退改。',
      url:'https://www.aviasales.com/search/'+from+day+to+'1',
    }).data;
    if(offer&&serviceMinutes(offer)===row.duration_to)return offer;
  }
}

// Called after normal providers finish, keeping their choices and latency intact
// unless the user enabled the fallback and no dated quote was found.
export async function addFlightHistory(result:TravelResult,signal:AbortSignal){
  if(!travelSetting('CLOUSTRA_TRAVELPAYOUTS_TOKEN')||signal.aborted||result.query.mode!=='飞机'||
    result.query.people!==1||result.offers.some(o=>o.price!==null)||result.offers.length>=420)return;
  try{
    const offer=await historicalOffer(result,AbortSignal.any([signal,AbortSignal.timeout(3000)]));
    if(!offer)return;
    result.offers.unshift(offer);
    result.providers?.push({name:'Aviasales',count:1,priced:0,failed:false});
    result.notices.push('Aviasales 仅有历史参考价，未计入全程费用。');
  }catch{
    result.providers?.push({name:'Aviasales',count:0,priced:0,failed:true});
    result.notices.push('Aviasales 历史记录暂不可用。');
  }
}
