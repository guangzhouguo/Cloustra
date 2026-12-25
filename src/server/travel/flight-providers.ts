import {fareCurrencies} from '../../shared/trip-flight-links.js';
import {currencyRate} from './currency-rate.js';
import {parse,type DefaultTreeAdapterMap} from 'parse5';
import {z} from 'zod';
import {airportMatch,localStamp,localMinute} from '../../shared/trip-airports.js';
import {travelToday} from '../../shared/trip-dates.js';
import {serviceKey,serviceMinutes,type ServiceOffer,type TravelQuery} from '../../shared/trip-services.js';
import {flightPort} from './flight-search.js';
import {publicPage} from './public-page.js';

const china='Asia/Shanghai';
const dayDiff=(a:string,b:string)=>(Date.parse(b.slice(0,10))-Date.parse(a.slice(0,10)))/86400000;
function endpoints(q:TravelQuery){
  if(q.mode!=='飞机'||!z.iso.date().safeParse(q.date).success)return;
  const start=flightPort(q.from),end=flightPort(q.to);
  if(start&&end&&start.city!==end.city)return {start,end};
}
// Airport-specific route pages use a JSON-LD @id reference in place of
// the full Airport node. Reject inconsistent inline codes and off-site refs.
const airport=z.object({
  iataCode:z.string().regex(/^[A-Z]{3}$/).optional(),
  '@id':z.string().regex(/^https:\/\/(?:hk|www)\.trip\.com\/flights\/#airport\/[A-Z]{3}$/).optional(),
}).transform(a=>a.iataCode&&a['@id']&&!a['@id'].endsWith('/'+a.iataCode)?undefined:a.iataCode??a['@id']?.slice(-3));
const flight=z.object({
  '@type':z.literal('Flight'),'@id':z.string(),isNonstop:z.literal(true),
  flightNumber:z.string().regex(/^[A-Z\d]{2}\d{1,4}$/),
  provider:z.object({name:z.string().trim().min(1).max(80),iataCode:z.string().length(2)}),
  departureAirport:airport,arrivalAirport:airport,departureTime:z.iso.datetime(),arrivalTime:z.iso.datetime(),
  estimatedFlightDuration:z.string(),
  offers:z.object({'@type':z.literal('Offer'),price:z.number().positive().max(1000000),priceCurrency:z.enum(['CNY',...fareCurrencies]),
    url:z.string(),availability:z.literal('https://schema.org/InStock'),validFrom:z.iso.date(),priceValidUntil:z.iso.date()}),
});
const slugs=new Map(`
SHA:shanghai BJS:beijing CTU:chengdu CAN:guangzhou SZX:shenzhen CKG:chongqing LXA:lhasa HGH:hangzhou YIW:yiwu
XMN:xiamen NKG:nanjing WUH:wuhan SYX:sanya HAK:haikou KMG:kunming TSN:tianjin XIY:xi-an KHG:kashgar
KWE:guiyang LJG:lijiang URC:urumqi HRB:harbin DLC:dalian TAO:qingdao CSX:changsha CGO:zhengzhou
HKG:hong-kong MFM:macau TPE:taipei TYO:tokyo OSA:osaka SPK:sapporo SEL:seoul FUK:fukuoka NGO:nagoya
SIN:singapore BKK:bangkok KUL:kuala-lumpur MNL:manila HKT:phuket HAN:hanoi SGN:ho-chi-minh-city
SFO:san-francisco LAX:los-angeles NYC:new-york SEA:seattle HNL:honolulu YVR:vancouver LON:london PAR:paris
SYD:sydney MEL:melbourne DXB:dubai BER:berlin FRA:frankfurt AMS:amsterdam ROM:rome MAD:madrid
`.trim().split(/\s+/).map(item=>item.split(':') as [string,string]));
function dealsRoute(q:TravelQuery){
  const route=endpoints(q);
  if(!route)return;
  const a=route.start.city,b=route.end.city;
  const origin=slugs.get(a),destination=slugs.get(b);
  const pair=a.toLowerCase()+'-'+b.toLowerCase();
  // Avoid guessing a URL slug or picking an airport for a multi-airport city.
  const airports=route.start.codes.length===1&&route.end.codes.length===1
    ?'airport-'+route.start.codes[0].toLowerCase()+'-'+route.end.codes[0].toLowerCase()+'/':undefined;
  const path=origin&&destination?origin+'-to-'+destination+'/airfares-'+pair+'/':airports;
  if(!path)return;
  const link=(part:string)=>'https://hk.trip.com/flights/'+part+'?curr=CNY';
  const abroad=[route.start,route.end].some(p=>p.zone!==china&&p.zone!=='Asia/Urumqi');
  return {...route,url:link(path),alternate:abroad&&airports&&airports!==path?link(airports):undefined};
}
export const supportsDeals=(q:TravelQuery)=>!!dealsRoute(q);

// Query a single regional currency and an explicit airport pair. No city
// expansion, no free-form text, and no repeated request on a refusal.
type Currency=typeof fareCurrencies[number];
const zoneCurrency:Record<string,Currency>={
  'Europe/London':'GBP','Asia/Hong_Kong':'HKD','Asia/Macau':'HKD','Asia/Tokyo':'JPY','Asia/Seoul':'KRW',
  'Asia/Singapore':'SGD','Asia/Bangkok':'THB','Pacific/Auckland':'NZD','Europe/Zurich':'CHF',
  'America/Vancouver':'CAD','America/Toronto':'CAD','America/Montreal':'CAD','America/Edmonton':'CAD',
};
function globalRoute(q:TravelQuery){
  const route=endpoints(q);
  if(!route)return;
  const {start,end}=route;
  if(start.codes.length!==1||end.codes.length!==1)return;
  const zone=[start.zone,end.zone].find(z=>z!==china&&z!=='Asia/Urumqi');
  if(!zone)return;
  const currency:Currency=zoneCurrency[zone]??(zone.startsWith('Europe/')?'EUR':zone.startsWith('Australia/')?'AUD':'USD');
  const pair=(start.codes[0]+'-'+end.codes[0]).toLowerCase();
  return {...route,currency,url:'https://www.trip.com/flights/airport-'+pair+'/?curr='+currency};
}
export const supportsGlobalDeals=(q:TravelQuery)=>(!process.env.VITEST||process.env.CLOUSTRA_GLOBAL_DEALS_LIVE==='1')&&!!globalRoute(q);
export async function globalDeals(q:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  const route=globalRoute(q);
  if(!route)return [];
  const {offers}=await readDeals(route,q,signal,route.currency);
  if(!offers.length)return [];
  const rate=await currencyRate(route.currency,signal);
  return offers.map(o=>{
    const amount=o.price!;
    const converted=rate?Math.round(amount*rate.rate*100)/100:null;
    return {...o,source:'Trip.com 国际站',price:converted,
      foreign:{currency:route.currency,amount,...rate},
      policy:'单人单程公开特价，未确认余票、行李额或附加费。'+(rate?'按 Frankfurter 参考汇率折算。':'汇率待核，暂不计入合计。')};
  });
}

// The public route page lists selected deals only. Round trips, calendar minima
// and journeys with multiple sectors also have Flight nodes in the same graph.
export async function tripDeals(q:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  const route=dealsRoute(q);
  if(!route)return [];
  const started=performance.now();
  const primary=await readDeals(route,q,signal);
  // City and airport pages list different selected dates. Only supplement a
  // genuine city result, never a refusal or a challenge. Share the time budget.
  const remaining=Math.floor(9500-(performance.now()-started));
  if(primary.offers.length||!primary.recognized||!route.alternate||remaining<1000)return primary.offers;
  const limit=AbortSignal.any([signal,AbortSignal.timeout(remaining)]);
  return (await readDeals({...route,url:route.alternate},q,limit)).offers;
}
async function readDeals(route:Pick<NonNullable<ReturnType<typeof dealsRoute>>,'start'|'end'|'url'>,q:TravelQuery,signal:AbortSignal,currency:Currency|'CNY'='CNY'){
  const {url,start,end}=route;
  const origin=new URL(url).origin;
  const html=await publicPage(url,signal),today=travelToday();
  signal.throwIfAborted();
  const deals=new Map<string,ServiceOffer>();
  let recognized=false;
  for(const match of html.matchAll(/<script\b[^>]*\btype=["']application\/ld\+json["'][^>]*>([^<]*)<\/script>/gi)){
    let graph:unknown;
    try{graph=JSON.parse(match[1])?.['@graph'];}catch{continue;}
    if(!Array.isArray(graph))continue;
    for(const row of graph){
      const f=flight.safeParse(row).data;
      if(!f||f.offers.priceCurrency!==currency||
        [row.departureAirport,row.arrivalAirport].some(a=>a['@id']&&!a['@id'].startsWith(origin+'/flights/#airport/')))continue;
      if(!f['@id'].startsWith(url.split('?')[0]+'#flight-')||!f.flightNumber.startsWith(f.provider.iataCode))continue;
      const from=f.departureAirport,to=f.arrivalAirport;
      if(!from||!to||!start.codes.includes(from)||!end.codes.includes(to))continue;
      const offer=f.offers,link=URL.parse(offer.url);
      if(offer.validFrom>today||offer.priceValidUntil<today||link?.origin!==origin)continue;
      const p=link.searchParams;
      if(currency!=='CNY'&&(p.get('dairportcode')!==from||p.get('aairportcode')!==to||
        link.hash||!/^\/flights\/[a-z-]+\/tickets-[a-z]{3}-[a-z]{3}\/$/.test(link.pathname)))continue;
      if(link.username||link.password||p.has('rdate')&&p.get('rdate')!==''||
        ['flighttype','ddate','recentviewflt','recentviewprice','dairportcode','aairportcode'].some(k=>p.getAll(k).length>1)||
        (p.has('dairportcode')&&p.get('dairportcode')!==from)||(p.has('aairportcode')&&p.get('aairportcode')!==to)||
        p.get('flighttype')!=='s'||p.get('recentviewflt')?.toUpperCase()!==f.flightNumber
        ||Number(p.get('recentviewprice'))!==offer.price)continue;
      // On Trip.com the JSON-LD timestamps encode both displayed airport
      // clocks using UTC+8. Check against the link date AND the published duration.
      const d=localStamp(Date.parse(f.departureTime)/60000,china);
      if(!d||p.get('ddate')!==d.slice(0,10))continue;
      const date=d.slice(0,10);
      const a=localStamp(Date.parse(f.arrivalTime)/60000,china);
      const span=/^PT(?:(\d{1,2})H)?(?:(\d{1,2})M)?$/.exec(f.estimatedFlightDuration);
      const fromZone=airportMatch(from)?.zone,toZone=airportMatch(to)?.zone;
      if(!fromZone||!toZone||!span||!a)continue;
      const item:ServiceOffer={source:'Trip.com',date,number:f.flightNumber,operator:f.provider.name,from,to,
        depart:d.slice(11),arrive:a.slice(11),fromZone,toZone,days:dayDiff(d,a),price:offer.price,
        seat:'单程特价 · 舱位待核',policy:'近期公开特价，余量、附加条件及退改待原站核实',url};
      const duration=serviceMinutes(item);
      if(!(duration>0)||duration!==Number(span[1]||0)*60+Number(span[2]||0))continue;
      recognized=true;
      if(date!==q.date)continue;
      const key=serviceKey(item);
      if(offer.price<(deals.get(key)?.price??Infinity))deals.set(key,item);
    }
  }
  return {offers:[...deals.values()],recognized};
}

// Spring Airlines publishes a seasonal timetable rather than bookable fares.
// Limit requests to routes on which we can interpret the published clock.
const springCities=new Set(['TYO','OSA','HKG','MFM','CAN','CKG','SZX','CTU','SYX','XMN']);
function springRoute(q:TravelQuery){
  const route=endpoints(q);
  if(!route)return;
  const a=route.start.city,b=route.end.city;
  if(a==='SHA'&&springCities.has(b)||b==='SHA'&&springCities.has(a))return route;
}
export const supportsExtra=(q:TravelQuery)=>!!springRoute(q);
type Element=DefaultTreeAdapterMap['element'];
type Node=DefaultTreeAdapterMap['node'];
function descendants(node:Node,tag:string):Element[]{
  const result:Element[]=[],stack=[node];
  while(stack.length){
    const el=stack.pop()!;
    if('tagName' in el){
      if(['script','style','template','noscript'].includes(el.tagName))continue;
      if(el.tagName===tag){result.push(el);continue;}
    }
    if('childNodes' in el)for(let i=el.childNodes.length-1;i>=0;i--)stack.push(el.childNodes[i]);
  }
  return result;
}
function visibleText(cell:Element){
  const values:string[]=[],stack:Node[]=[cell];
  while(stack.length){
    const el=stack.pop()!;
    if(el.nodeName==='#text'&&'value' in el)values.push(el.value);
    else if('childNodes' in el)for(let i=el.childNodes.length-1;i>=0;i--)stack.push(el.childNodes[i]);
  }
  return values.join(' ').trim().replace(/\s+/g,' ');
}
export async function extraFlights(q:TravelQuery,signal:AbortSignal):Promise<ServiceOffer[]>{
  const route=springRoute(q);
  if(!route)return [];
  const {start,end}=route,pair=start.city+'-'+end.city;
  const page=await publicPage('https://flights.ch.com/flight-date/'+pair+'/',signal);
  signal.throwIfAborted();
  const results=new Map<string,ServiceOffer>();
  for(const row of descendants(parse(page),'tr')){
    const cells=descendants(row,'td');
    if(cells.length!==6)continue;
    const [,clocks,,number,week,period]=cells.map(visibleText);
    const times=clocks.match(/^(\d\d:\d\d) \(起飞\) (\d\d:\d\d) \(到达\)$/);
    const dates=period.match(/^(\d{4}-\d\d-\d\d) \(开始\) (\d{4}-\d\d-\d\d) \(结束\)$/);
    if(!times||!dates||!/^9C\d{3,4}$/.test(number)||!/^周[一二三四五六日](?: 周[一二三四五六日])*$/.test(week))continue;
    const ports=descendants(cells[2],'a').map(el=>el.attrs.find(a=>a.name==='href')?.value
      .match(/^https:\/\/flights\.ch\.com\/flight-date\/airport-([A-Z]{3})\/$/)?.[1]);
    const [from,to]=ports;
    if(ports.length!==2||!from||!to||!start.codes.includes(from)||!end.codes.includes(to))continue;
    const fromZone=airportMatch(from)?.zone,toZone=airportMatch(to)?.zone;
    if(!fromZone||!toZone)continue;
    // The Chinese timetable lists Beijing time, even at international airports.
    // Convert both instants to their local clocks before matching the user's date.
    for(const offset of [-1,0,1]){
      const day=new Date(Date.parse(q.date)+offset*86400000);
      const date=day.toISOString().slice(0,10);
      if(date<dates[1]||date>dates[2]||!week.includes('周'+'日一二三四五六'[day.getUTCDay()]))continue;
      const begin=localMinute(date+'T'+times[1],china);
      const finish=localMinute(date+'T'+times[2],china)+(times[2]<times[1]?1440:0);
      const depart=localStamp(begin,fromZone),arrive=localStamp(finish,toZone);
      if(!arrive||depart.slice(0,10)!==q.date||finish<=begin||finish-begin>720)continue;
      const item:ServiceOffer={source:'春秋航空',operator:'春秋航空',number,date:q.date,from,to,fromZone,toZone,
        depart:depart.slice(11),arrive:arrive.slice(11),days:dayDiff(depart,arrive),price:null,
        seat:'仅供时刻参考',policy:'航司计划班期，按当地时间显示。实际执飞、票价及余量请在原站核实。',
        url:'https://flights.ch.com/'+pair+'.html?FDate='+q.date};
      if(serviceMinutes(item)===finish-begin)results.set(serviceKey(item),item);
    }
  }
  return [...results.values()];
}
