import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex} from '@noble/hashes/utils.js';
import {airportMatch,airportTerminal,localStamp} from '../../shared/trip-airports';
import {flyaiLink} from '../../shared/trip-links';
import {hotelLocation} from '../../shared/trip-hotel-cities';
import {hotelLabel,hotelQuery,hotelUrl,lodgingKey,nightsBetween,type HotelOffer,type HotelQuery} from '../../shared/trip-hotels';
import {schedulePlan,ticketMode,validHotel,validTicket,type TripPlan} from '../../shared/trip-plan';
import {bookingUrl,searchKey,serviceExpired,serviceKey,type ServiceOffer,type TravelQuery,type TravelResponse} from '../../shared/trip-services';
import {quoteSites} from './quote-sources';

type Link={title:string;url:string;hint:string;direct:boolean};
export type Reservation={
  index:number;mode:string;title:string;when:string;terms:string;source?:string;reference:number|null;
  pendingFees?:number;startingRate?:boolean;marker?:string;linked:boolean;past:boolean;expired:boolean;target?:Link;alternative?:Link;
};
const fingerprint=(parts:unknown[])=>bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(parts))));
const tidy=(name:string)=>hotelLabel(name).trim().replace(/\s+/gu,'').toLowerCase();
const dated=(url:URL,key:string,value:string)=>url.searchParams.getAll(key).length===1&&url.searchParams.get(key)===value;

const airport=(s:string)=>airportMatch(s)??airportMatch(s+'机场');
export function sameAirport(a:string,b:string){
  const left=airport(a),right=airport(b);
  const one=airportTerminal(a),two=airportTerminal(b);
  return !!left&&left.codes.length===1&&right?.codes.length===1&&left.codes[0]===right.codes[0]&&(!one||!two||one===two);
}

// Only recognise provider actions we actually receive. A public search URL,
// a stale quote or an itinerary supplied by a model is not a checkout link.
export function flightCheckout(q:TravelQuery,o:ServiceOffer):Link|undefined{
  if(!bookingUrl(o.url)||o.date!==q.date||o.price===null||q.mode!=='飞机')return;
  const u=new URL(o.url);
  if(o.source==='飞猪'&&flyaiLink(u))return {title:'去飞猪订机票',url:u.href,hint:'请在飞猪核对航班、日期和人数',direct:true};
  if(o.source!=='同程旅行'||u.origin!=='https://m.ly.com'||u.pathname!=='/ft/touch/book15'||u.hash)return;
  const fields=['tt','dcn','acn','dcc','acc','dac','aac','dd','depDateTime','fn','pt','dct','an','cn','baby','cabin'];
  if(u.searchParams.size!==fields.length||fields.some(k=>!u.searchParams.get(k))||
    !Object.entries({dd:q.date,depDateTime:q.date+' '+o.depart,fn:o.number,an:String(q.people),tt:'1',dct:'1',pt:'0',cn:'0',baby:'0',cabin:'0'})
      .every(([k,v])=>dated(u,k,v)))return;
  const same=(place:string,shown:string,side:'d'|'a')=>{
    const code=u.searchParams.get(side+'ac')!,city=u.searchParams.get(side+'cc')!,name=u.searchParams.get(side+'cn')!;
    const requested=airportMatch(place),actual=airport(shown);
    const t=airportTerminal(place),v=airportTerminal(shown);
    return requested?.codes.includes(code)&&actual?.codes.includes(code)&&(!t||!v||t===v)&&
      (city==='SIA'?'XIY':city)===requested.city&&
      (airportMatch(name)?.city===requested.city||city==='YIW'&&/^金华市?$/u.test(name)||city==='KHG'&&name==='喀什地区'||
        city==='AAT'&&name==='阿勒泰地区'||city==='JHG'&&name==='西双版纳傣族自治州');
  };
  if(!same(q.from,o.from,'d')||!same(q.to,o.to,'a'))return;
  return {title:'去同程订机票',url:u.href,hint:'已带入航班、日期和人数，请核对舱位',direct:true};
}

export function hotelCheckout(q:HotelQuery,o:HotelOffer):Link|undefined{
  if(!hotelUrl(o.url))return;
  const u=new URL(o.url);
  if(o.source==='飞猪'&&flyaiLink(u))return {title:'去飞猪订酒店',url:u.href,hint:'请在飞猪核对日期、间数和房型',direct:true};
  if(u.hash||!/^\d{1,16}$/.test(u.searchParams.get('hotelId')??''))return;
  if(o.source==='同程旅行'&&u.origin==='https://m.elong.com'&&u.pathname==='/hotel/hoteldetail'&&u.searchParams.size===1)
    return {title:'去同程订酒店',url:u.href,hint:'酒店详情页，需重选日期、人数和间数',direct:true};
  if(o.source==='Trip.com'&&u.origin==='https://hk.trip.com'&&u.pathname==='/hotels/detail/'&&u.searchParams.size===6&&
    Object.entries({checkin:q.checkIn,checkout:q.checkOut,adult:String(q.people),roomquantity:String(q.rooms),curr:'CNY'}).every(([k,v])=>dated(u,k,v)))
    return {title:'去 Trip.com 订酒店',url:u.href,hint:'已带入住退日期、人数和间数，请选择房型',direct:true};
}

function ticketLinks(q:TravelQuery,o:ServiceOffer|undefined,market:TravelResponse|undefined,now:number):Link[]{
  const sites=quoteSites(q.mode,q.from,q.to,q.date,[]);
  const first=sites[0];
  if(q.mode!=='飞机')return [{title:'去 12306 购票',url:first.url,direct:false,
    hint:first.prefill?'已带入站点和日期，请选择车次和席别':'请在 12306 选择站点、日期和车次'}];
  const links:Link[]=[];
  if(o){
    const selected=flightCheckout(q,o);
    if(selected)links.push(selected);
    else{
      const group=market?.results.find(r=>!serviceExpired(r,now)&&searchKey(r.query)===searchKey(q));
      const match=group?.offers.find(x=>x.source!==o.source&&serviceKey(x)===serviceKey(o)&&
        sameAirport(x.from,o.from)&&sameAirport(x.to,o.to)&&!!flightCheckout(q,x));
      if(match)links.push({...flightCheckout(q,match)!,hint:'同班另一来源，报价和退改条件需在该平台重新确认'});
    }
  }
  if(first.prefill)links.push({title:'去携程选航班',url:first.url,direct:false,hint:'已带入'+first.prefill+'，请核对机场和航班号'});
  const google=sites.find(s=>s.name==='Google Flights');
  if(google?.prefill)links.push({title:'搜索航班',url:google.url,direct:false,hint:'通过 Google 航班选择售票方，人数和价格需复核'});
  if(!links.length)links.push({title:'去携程查机票',url:first.url,direct:false,hint:'请重新选择航线、日期和人数'});
  return links;
}

function stayLinks(q:HotelQuery,o:HotelOffer|undefined,market:TravelResponse|undefined,now:number):Link[]{
  const links:Link[]=[];
  if(o){
    const selected=hotelCheckout(q,o);
    if(selected)links.push(selected);
    else{
      const group=market?.hotels?.find(h=>!serviceExpired(h,now)&&lodgingKey(h.query)===lodgingKey(q));
      const match=group?.offers.find(h=>h.source!==o.source&&tidy(h.name)===tidy(o.name)&&!!hotelCheckout(q,h));
      if(match)links.push({...hotelCheckout(q,match)!,hint:'其他平台同名酒店，请核对分店、房型和实际价格'});
    }
    if(o.source==='TourMind'&&hotelUrl(o.url)){
      const url=new URL(o.url);
      if(url.origin==='https://www.google.com'&&url.pathname==='/travel/hotels'&&url.searchParams.size===5&&!url.hash&&
        dated(url,'q',(hotelLocation(q.city)?.city??q.city)+' '+o.name)&&dated(url,'dates',q.checkIn+','+q.checkOut)&&dated(url,'adults',String(q.people/q.rooms))&&
        dated(url,'curr','CNY')&&dated(url,'hl','zh-CN'))
        links.push({title:'搜索这家酒店',url:url.href,hint:'Google 酒店按单间人数搜索，需重选间数和房型',direct:false});
    }
  }
  const sites=quoteSites('住宿','',q.city,q.checkIn,[],q);
  const site=sites.find(s=>s.name==='Trip.com')??sites[0];
  links.push({title:'去'+site.name+'选酒店',url:site.url,hint:site.prefill?'已带入'+site.prefill+'，需重选酒店':'请重新选择城市、日期和房间',direct:false});
  return links;
}

export function reservations(p:TripPlan,market?:TravelResponse,now=Date.now()):Reservation[]{
  const {rows}=schedulePlan(p);
  return p.legs.flatMap((l,i):Reservation[]=>{
    const mode=ticketMode(l.mode);
    if(!mode&&l.mode!=='住宿')return [];
    const r=rows[i],linked=!!l.entry;
    const ticket=validTicket(p,i)?l.ticket:undefined,hotel=validHotel(l,p.people)?l.hotel:undefined;
    const expired=!!(ticket&&serviceExpired(ticket,now)||hotel&&serviceExpired(hotel,now));
    const date=ticket?.query.date??(mode?r.depart.slice(0,10):l.lodging?.checkIn)??'';
    const past=!!date&&(date<localStamp(Math.floor(now/60000),r.fromZone).slice(0,10)||
      !!ticket&&r.departAt!==null&&r.departAt<=Math.floor(now/60000));
    const stay=l.lodging&&hotelQuery.safeParse({...l.lodging,people:p.people}).data;
    const o=ticket?.offer,h=hotel?.offer;
    const title=mode?(o?o.number+' · ':'')+r.from+' → '+l.to:h?.name??l.to;
    const when=mode?(o?date+' '+o.depart+'–'+o.arrive+(o.days?' ('+(o.days>0?'+':'')+o.days+'天)':''):date||'日期待确认'):
      stay?stay.checkIn+' 至 '+stay.checkOut+' · '+nightsBetween(stay.checkIn,stay.checkOut)+' 晚':'入住日期待确认';
    const terminal=o&&mode==='飞机'&&[airportTerminal(o.from),airportTerminal(o.to)].some(Boolean)?
      [o.from,o.to].join(' → '):undefined;
    const terms=[terminal,p.people+' 人',o?.seat,l.bag&&mode==='飞机'&&'需托运',stay&&stay.rooms+' 间'].filter(Boolean).join(' · ');
    const query=ticket?.query??(mode&&date&&r.from&&l.to?{mode,from:r.from,to:l.to,date,people:p.people,bag:l.bag}:undefined);
    const links=linked||past?[]:query?ticketLinks(query,expired?undefined:o,market,now):stay?stayLinks(stay,expired?undefined:h,market,now):[];
    // Keep no order identifiers, full names, addresses or booking links in storage.
    // A reprice of the same product keeps its mark, a change of service does not.
    const marker=o||h?fingerprint([p.id,l.mode,i,p.people,date,o&&[serviceKey(o),o.from,o.to,o.seat,l.bag],
      h&&[tidy(h.name),stay?.city,stay?.checkOut,stay?.rooms]]):undefined;
    return [{index:i,mode:l.mode,title,when,terms,marker,linked,past,expired,source:o?.source??h?.source,
      ...(r.extras.unconfirmed?{pendingFees:r.extras.unconfirmed}:{}),...(h?.kind==='reference'?{startingRate:true}:{}),
      reference:expired||linked?null:r.cost,target:links[0],alternative:links[1]}];
  });
}

// Use integer cents and compare a whole party/stay only. Inputs and
// differences are ephemeral. They never alter an offer or mark it paid.
export function checkoutDelta(input:string,reference:number){
  const amount=input.normalize('NFKC').trim();
  if(!/^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/u.test(amount)||Number(amount)<=0||!Number.isFinite(reference))return;
  return (Math.round(Number(amount)*100)-Math.round(reference*100))/100;
}
