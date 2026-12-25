import {hotelLabel,hotelChoice,hotelQuery,hotelTotal,lodgingKey,nightsBetween,withinCap,type HotelOffer,type HotelQuery,type HotelResult} from '../../shared/trip-hotels';
import {hotelLocation} from '../../shared/trip-hotel-cities';
import {schedulePlan,type TripPlan} from '../../shared/trip-plan';
import {serviceExpired,type TravelResponse} from '../../shared/trip-services';
import {clearTransfer} from './transfer-plans';
import type {Draft} from './service-plans';

export const offsetDay=(day:string,delta:number)=>new Date(Date.parse(day)+delta*86400000).toISOString().slice(0,10);
const countValue=(n:string)=>n==='两'?2:Number(n)||'零一二三四五六七八九'.indexOf(n);
function parseRooms(text:string,people:number){
  const q=text.normalize('NFKC').replace(/\s+/g,'');
  // “一个房间日均” describes a rate. “订一个房间” explicitly changes the booking.
  const requested=q.match(/(?:订|要|住|共|订购|开)([1-9]\d?|[一二两三四五六七八九])(?:个房间|间)/)?.[1];
  const bare=q.match(/([1-9]\d?|[一二两三四五六七八九])(?:个房间|间(?:房|客房)?)/);
  const unit=bare&&/^[一1]$/.test(bare[1])&&/^(?:每|一天|一晚|日均|平均|价格|房价|限价|不超|别超|\d+元)/.test(q.slice(bare.index!+bare[0].length));
  const count=requested??(!unit?bare?.[1]:undefined);
  const occupancy=q.match(/(?<!\d)(每|[1-9]\d?|[一二两三四五六七八九])个?人(?:住)?(?:一|1)(?:个房间|间)/)?.[1];
  const perRoom=occupancy==='每'?1:occupancy?countValue(occupancy):2;
  const rooms=count&&!occupancy?countValue(count):Math.ceil(people/perRoom);
  const rates=q.replace(/房间,(?=\d+元)/,'房间').replace(/总(?:价|额|共|计|预算|费用)|全程|合计|一共/g,',');
  const cap=rates.match(/(?<!\d)(\d{2,6}(?:\.\d{1,2})?)(?:元|块)?(?:\/间\/?晚|\/晚\/间|\/间夜|每间每晚|每晚每间)/)
    ??rates.match(/(?:每间|每晚|每夜|单间|[一1]间|房价|房费|房间|住宿|酒店|均价|日均)[^。,;\d]{0,20}(\d{2,6}(?:\.\d{1,2})?)(?:元|块|以内|以下|每|\/|$|[。;,])/);
  return {rooms:Math.min(rooms,people),maxNight:cap?Number(cap[1]):null,explicit:!!(occupancy||count)};
}
export function roomSettings(text:string,people:number){
  const {rooms,maxNight}=parseRooms(text,people);
  return {rooms,maxNight};
}
function cityName(input:string){
  const place=input.replace(/（.*?）|\(.*?\)/gu,'').trim();
  const specific=place.match(/^([\p{Script=Han}]{2,6}?)(?:市区|市中心|市|城区|中心|附近|车站|国际机场|机场|酒店|宾馆)/u);
  return hotelLocation(place)?.city??specific?.[1]??(/^[\p{L} .-]{2,32}$/u.test(place)&&!['酒店','住宿','宾馆','客栈'].includes(place)?place:'');
}
export function prepareStays(p:TripPlan,text:string){
  const {explicit,...settings}=parseRooms(text,p.people);
  const t=schedulePlan(p);
  return {...p,legs:p.legs.map((leg,i)=>{
    if(leg.mode!=='住宿'||leg.entry)return leg;
    // A model can append the activity label to the same hotel stop. Keep
    // the feeder adjacent to its hotel so both map directions use the branch.
    const prevStop=p.legs[i-1]?.to;
    if(!p.version&&!leg.hotel&&prevStop&&leg.to.replace(/[（(]住宿[）)]$/u,'')===prevStop&&leg.to!==prevStop)
      leg={...leg,to:prevStop};
    if(leg.lodging){
      const lodging={...leg.lodging};
      if(settings.maxNight!==null)lodging.maxNight=settings.maxNight;
      if(explicit)lodging.rooms=settings.rooms;
      return {...leg,lodging,hotel:undefined};
    }
    const r=t.rows[i];
    const prev=cityName(r.from);
    const city=cityName(leg.to)||prev;
    const checkIn=r.arrive.slice(0,10)||r.depart.slice(0,10)||t.rows.slice(0,i).reverse().find(v=>v.leave)?.leave.slice(0,10)||p.date;
    if(!city||!checkIn)return leg;
    const end=r.leave.slice(0,10);
    const checkOut=end>checkIn?end:offsetDay(checkIn,1);
    return {...leg,lodging:{city,checkIn,checkOut,...settings}};
  })};
}
// Revisit inferred dates after matching the flights, especially overnight
// arrivals. A manually supplied or already booked date is never moved.
export function alignStays(plan:TripPlan,auto:number[]=[]){
  if(!auto.length)return plan;
  const {rows}=schedulePlan(plan);
  const legs=plan.legs.map((l,i)=>{
    if(!auto.includes(i)||!l.lodging||l.entry)return l;
    const checkIn=rows[i].arrive.slice(0,10);
    if(!checkIn)return l;
    const checkOut=l.until?l.until.slice(0,10):offsetDay(checkIn,nightsBetween(l.lodging.checkIn,l.lodging.checkOut));
    if(checkIn===l.lodging.checkIn&&checkOut===l.lodging.checkOut)return l;
    return {...l,lodging:{...l.lodging,checkIn,checkOut},hotel:undefined};
  });
  return {...plan,legs};
}
export function hotelQueries(routes:Draft[],searched?:ReadonlySet<string>){
  const queries=new Map<string,HotelQuery>();
  for(const {draft:p} of routes)for(const l of p.legs){
    if(!l.lodging||l.entry||l.mode!=='住宿')continue;
    const q={...l.lodging,people:p.people};
    const valid=hotelQuery.safeParse(q);
    if(!valid.success)continue;
    const key=lodgingKey(valid.data);
    if(!searched?.has(key))queries.set(key,valid.data);
    if(queries.size===6)return [...queries.values()];
  }
  return [...queries.values()];
}
export function hotelGroup(p:TripPlan,i:number,reply:TravelResponse){
  const l=p.legs[i];
  if(!l.lodging||l.entry||l.mode!=='住宿')return;
  const k=lodgingKey({...l.lodging,people:p.people});
  return reply.hotels?.find(g=>lodgingKey(g.query)===k);
}
export function requestedArea(place:string,city:string){
  const target=hotelLocation(city),stop=hotelLocation(place);
  if(target?.area)return target.area;
  if(stop&&stop.city===target?.city)return stop.area;
  const clean=hotelLabel(place).replace(/\s+/gu,'').replace(/\(住宿\)$/u,'');
  const near=clean.match(/^(.+?)(?:附近|周边|周邊|商圈)(?:的)?(?:酒店|宾馆|住宿|民宿|客栈|旅馆)?$/u)?.[1];
  if(!near)return;
  const prefix=hotelLabel(target?.city??city).replace(/市$/u,'');
  const area=near.startsWith(prefix)?near.slice(prefix.length).replace(/^市(?=.{2})/u,''):near;
  if(!area||/^(?:市?区|市?中心|市内|城区|市中心区|中心城区|市区|当地|车站|火车站|地铁站|机场|酒店|住宿|目的地)$/u.test(area))return;
  return /^(?:[东南西北]站|大学|广场|公园|老街)$/u.test(area)?near:area;
}
// Do not infer a location from a property name, amenities or a room view.
// Legacy Trip.com results predate the structured location fields.
const aliases:Record<string,RegExp>={
  四条:/(?<!\p{Script=Latin})shij[oō](?!\p{Script=Latin})/iu,难波:/\bnamba\b/iu,心斋桥:/\bshinsaibashi\b/iu,
  外滩:/\bthe bund\b/iu,新宿:/\bshinjuku\b/iu,涩谷:/\bshibuya\b/iu,西湖:/\bwest lake\b/iu,
};
export function matchesArea(o:HotelOffer,area:string){
  const parts=o.detail?.split(' · ');
  const legacy=!o.terms&&o.source==='Trip.com'&&parts&&parts.length>=3?parts[0]:undefined;
  const target=hotelLabel(area).replace(/\s+/gu,'');
  if(!target)return false;
  const alias=Object.hasOwn(aliases,target)?aliases[target]:undefined;
  return [o.terms?.area,o.terms?.address,legacy].some(field=>{
    if(!field)return false;
    const location=hotelLabel(field);
    // 北外滩 and 前滩 are separate from the Bund. Only accept a distinct
    // tag for the requested landmark if the supplier returns both.
    const compact=location.replace(/\s+/gu,'');
    return (target==='外滩'?/(?<![北南西东])外滩/u.test(compact):compact.includes(target))||!!alias?.test(location);
  });
}
export function rankedHotels(r:HotelResult,place=''){
  if(serviceExpired(r))return [];
  // City-wide search pages can put airport properties first. Keep them in
  // the manual selector, but never auto-pick them for a downtown itinerary.
  const downtown=/市区|市中心|市區|市內|城区|城區|downtown/i.test(place);
  const airport=/机场|機場|空港|\bairport\b/i;
  // An empty place is an explicit request for all city offers (for diagnostics).
  const area=place?requestedArea(place,r.query.city):undefined;
  return r.offers.filter(o=>withinCap(r.query,o)&&hotelChoice.safeParse({query:r.query,offer:o,checkedAt:r.checkedAt}).success&&
    (!area||matchesArea(o,area))&&
    (!downtown||!airport.test(o.name+' '+(o.detail?.split(' · ',1)[0]??'')))).sort((a,b)=>
    Number(b.kind==='exact')-Number(a.kind==='exact')||hotelTotal(r.query,a)-hotelTotal(r.query,b));
}
export function setHotel(p:TripPlan,i:number,group:HotelResult,offer:HotelOffer){
  const old=p.legs[i].hotel;
  const moved=old&&(old.query.city!==group.query.city||hotelLabel(old.offer.name)!==hotelLabel(offer.name));
  return {...p,legs:p.legs.map((l,j)=>{
    if(i===j)return {...l,hotel:{query:group.query,offer,checkedAt:group.checkedAt},quotes:[]};
    // A selected door or pin belongs to one branch. Retain the independent
    // station/airport end, and never transfer a branch-specific taxi quote.
    if(!moved||l.entry||!['打车','公交','地铁','机场巴士'].includes(l.mode))return l;
    if(j===i-1&&l.to===p.legs[i].to&&l.dropoff)return {...clearTransfer(l),dropoff:undefined,estimate:null,detail:undefined};
    if(j===i+1&&l.pickup)return {...clearTransfer(l),pickup:undefined,estimate:null,detail:undefined};
    return l;
  })};
}
export function addHotels(p:TripPlan,reply:TravelResponse,rank=rankedHotels){
  const notes:string[]=[];
  for(const [i,l] of p.legs.entries()){
    if(!l.lodging||l.mode!=='住宿'||l.entry)continue;
    const g=hotelGroup(p,i,reply);
    const offer=g&&rank(g,l.to)[0];
    if(g&&offer){p=setHotel(p,i,g,offer);continue;}
    if(l.hotel)p={...p,legs:p.legs.map((leg,j)=>i===j?{...leg,hotel:undefined}:leg)};
    const area=requestedArea(l.to,l.lodging.city);
    const why=g&&serviceExpired(g)?'房价已过期，请重新查询。':
      area&&g&&rank(g).length?'现有报价未能确认位于'+area+'附近，请手动核对酒店位置。':
      g&&rank(g).length?'仅查到机场附近的酒店，请手动核对市区位置。':
      g?.offers.length&&g.offers.every(o=>!withinCap(g.query,o))?'没有符合每间每晚限价的酒店':
      g?.notices.join(' ')||'未取得可核实房价';
    notes.push(l.lodging.city+'住宿 · '+why);
  }
  return {plan:p,notes};
}
