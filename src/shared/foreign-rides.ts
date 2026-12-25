import {airportMatch,airportTerminal} from './trip-airports.js';
import {hotelCity,providerIds} from './trip-hotel-cities.js';
import {isMapPin} from './trip-map-pin.js';
import type {TransferQuery,TransferResult} from './trip-services.js';

type Endpoints=Pick<TransferQuery,'from'|'to'>;
type RideKind='rail'|'taxi'|'bus';
export type ForeignFare={
  kind:RideKind;label:string;fare:number;url:string;note:string;
  // Only exact, independently priced endpoints with a known duration
  // can participate in the automatic comparison.
  stops?:string[];minutes?:number;backMinutes?:number;terminals?:string[];outboundOnly?:boolean;
};
const taxi='https://www.kansai-airport.or.jp/access/to-airport/taxi';
const nrt='https://www.jreast.co.jp/en/multi/nex/tickets/';
const hk='https://www.mtr.com.hk/en/customer/tickets/tf_index.html';
const paris='https://www.iledefrance-mobilites.fr/titres-et-tarifs/detail/ticket-paris-region-aeroports';
const airportFare=(code:string):ForeignFare=>({kind:'rail',label:code==='CDG'?'RER B · 巴黎大区机场票':'14 号线 · 巴黎大区机场票',fare:14,url:paris,note:'2026 年全价单程，不含市区巴士或酒店接送。'});
// Public tariffs are planning references only. Prices in the airport's
// currency, per adult or vehicle. Never price a hotel as a city-centre stop.
export const foreignFareDate='2026-12-15';
const tariffs:Record<string,ForeignFare[]>={
  KIX:[
    // Ordinary Airport Express service, not the Rapi:t limited express.
    // https://kensaku.nankai.co.jp/ and https://www.kansai-airport.or.jp/en/access/from-airport/train
    {kind:'rail',label:'南海电铁普通机场急行 · 南海难波站',fare:970,url:'https://www.nankai.co.jp/traffic/kix/kix_dia.html',
      note:'关西机场站至南海难波站约 43 分钟。T2 需额外接驳，不含特急票。',minutes:43,
      stops:['南海难波站','南海難波站','南海難波駅','南海なんば駅','Nankai Namba Station']},

    {kind:'bus',label:'机场巴士 · 难波 OCAT',fare:1400,url:'https://www.kate.co.jp/en/timetable/detail/OC',
      note:'T1 去程约 50 分钟，返程约 48 分钟。难波站与 OCAT 不同。',minutes:50,backMinutes:48,
      stops:['难波OCAT','難波OCAT','大阪难波OCAT','Namba OCAT','难波OCAT巴士总站'],terminals:['T1']},
    {kind:'taxi',label:'出租车 · 大阪中央区',fare:23320,url:taxi,note:'机场出发约 50 分钟，含参考通行费 2,260 日元。夜间另加价。'},
    {kind:'taxi',label:'出租车 · 新大阪站',fare:25480,url:taxi,note:'机场出发约 60 分钟，含参考通行费 2,260 日元。夜间另加价。',
      minutes:60,stops:['新大阪站','新大阪駅','Shin-Osaka Station'],outboundOnly:true},
    {kind:'taxi',label:'出租车 · 天王寺站',fare:21970,url:taxi,note:'机场出发约 50 分钟，含参考通行费 2,260 日元。夜间另加价。',
      minutes:50,stops:['天王寺站','天王寺駅','Tennoji Station'],outboundOnly:true},
  ],
  NRT:[{kind:'rail',label:'成田特快 N’EX · 东京站',fare:3140,url:nrt,note:'普通车厢最快约 53 分钟，按 60 分钟估算，另核旺季附加费。',minutes:60,stops:['东京站','東京站','東京駅','Tokyo Station']},
    {kind:'rail',label:'成田特快 N’EX · 新宿站',fare:3330,url:nrt,note:'普通车厢，实际时长及旺季附加费另核。'}],
  // Times from https://www.mtr.com.hk/en/customer/services/timetable_index.html
  HKG:[{stop:'香港站',fare:120,minutes:24},{stop:'九龙站',fare:105,minutes:22},{stop:'青衣站',fare:73,minutes:14}]
    .map(({stop,fare,minutes})=>({kind:'rail',label:'港铁机场快线 · '+stop,fare,minutes,stops:[stop,stop.replace('九龙','九龍')],url:hk,
      note:'成人八达通单程，站间约 '+minutes+' 分钟，未计往返优惠。'})),
  // https://www.heathrowexpress.com/docs/hex-accessible-travel-policy---2025.pdf
  LHR:[{kind:'rail',label:'希思罗快线 · 帕丁顿站',fare:26,url:'https://www.heathrowexpress.com/ticket-fares',
      minutes:15,terminals:['T2','T3'],stops:['帕丁顿站','伦敦帕丁顿站','London Paddington','Paddington Station'],
      note:'标准单程，T2、T3 约 15 分钟，T5 约 21 分钟。'},
    {kind:'taxi',label:'黑色出租车 · 伦敦尤斯顿站',fare:56,url:'https://www.heathrow.com/transport-and-directions/by-rail-or-train/euston',
      note:'从尤斯顿出发参考区间为 56 至 105 英镑，此处仅列下限。'}],
  CDG:[airportFare('CDG')],ORY:[airportFare('ORY')],
  JFK:[{kind:'taxi',label:'黄色出租车 · 曼哈顿',fare:70,url:'https://www.nyc.gov/assets/tlc/downloads/pdf/rule_book_current_chapter_58.pdf#page=60',
    note:'仅基础车费，另付道路通行费、税费、高峰等附加费。'}],
};
const currencies:Record<string,string>={
  'Asia/Hong_Kong':'HKD','Asia/Tokyo':'JPY','Asia/Seoul':'KRW','Asia/Taipei':'TWD','Asia/Singapore':'SGD',
  'Asia/Bangkok':'THB','Asia/Dubai':'AED','Asia/Kuala_Lumpur':'MYR','Asia/Kolkata':'INR',
  'Europe/London':'GBP','Europe/Paris':'EUR','Europe/Berlin':'EUR','Europe/Rome':'EUR','Europe/Madrid':'EUR',
  'Europe/Amsterdam':'EUR','Europe/Brussels':'EUR','Europe/Vienna':'EUR','Europe/Zurich':'CHF',
  'America/New_York':'USD','America/Los_Angeles':'USD','America/Chicago':'USD','America/Denver':'USD',
  'America/Toronto':'CAD','America/Vancouver':'CAD','Australia/Sydney':'AUD','Australia/Melbourne':'AUD',
};
function zone(place:string){
  const port=airportMatch(place);
  // Bare Latin words are not reliable evidence of an overseas airport.
  if(port&&(port.airport||!/^[a-z]+$/i.test(place)))return port.zone;
  const city=hotelCity(place);
  return city?providerIds(city)?.zone??'Asia/Shanghai':undefined;
}
const outside=(z?:string)=>!!z&&z!=='Asia/Shanghai'&&z!=='Asia/Urumqi';
export function isForeignRide({from,to}:Endpoints){
  return outside(zone(from))||outside(zone(to));
}
export function rideContext(q:Endpoints){
  const a=zone(q.from),b=zone(q.to);
  if(!outside(a)&&!outside(b))return;
  const reverse=!airportMatch(q.from)?.airport;
  const airport=reverse?q.to:q.from,stop=reverse?q.from:q.to;
  const code=airportMatch(airport)?.airport;
  const currency=currencies[(outside(a)?a:b)!];
  const fares=code&&(!a||!b||a===b)&&!airportMatch(stop)?.airport?tariffs[code]??[]:[];
  return {currency,fares,reverse,airport,stop};
}
function normalized(s:string){
  return s.normalize('NFKC').trim().replace(/[()\s]/gu,'').toLowerCase();
}
// Recognise a walk to this airport's rail station only. Do not make the
// station a general airport alias or pass its operator to flight lookups.
export function airportStationAccess(airport:string,station:string){
  const code=airportMatch(airport)?.airport;
  if(!code||!tariffs[code]?.some(row=>row.kind==='rail'&&row.minutes))return false;
  const label=station.normalize('NFKC').replace(/\s+/gu,'');
  const name=code==='KIX'?label.replace(/\((?:南海电铁|南海電鐵|南海電鉄|南海線|南海线|Nankai)\)$/iu,''):label;
  if(!/[站駅]$/u.test(name))return false;
  const place=name.slice(0,-1),terminal=airportTerminal(place);
  return airportMatch(place)?.airport===code&&(!terminal||terminal===airportTerminal(airport));
}
export function exactForeignFare(q:TransferQuery){
  const context=rideContext(q);
  if(!context||!context.currency||q.maxWalk!==undefined&& !q.taxi)return;
  const {fares,reverse,airport,stop,currency}=context;
  const terminal=airportTerminal(airport);
  for(const row of fares){
    if(!row.minutes||!row.stops?.some(s=>normalized(s)===normalized(stop))||reverse&&row.outboundOnly)continue;
    if(row.terminals&&(!terminal||!row.terminals.includes(terminal)))continue;
    if(row.kind==='rail'&&terminal&&(
      airportMatch(airport)?.airport==='KIX'&&terminal!=='T1'||
      airportMatch(airport)?.airport==='NRT'&&!['T1','T2'].includes(terminal)))continue;
    if(!!q.taxi!==(row.kind==='taxi'))continue;
    const mode=row.kind==='taxi'?undefined:row.kind==='bus'?'机场巴士' as const:'公交' as const;
    if(mode&&(q.mode&&q.mode!==mode||q.avoid?.includes(mode)||
      row.kind==='rail'&&(q.strategy==='不坐地铁'||q.avoid?.includes('地铁'))))continue;
    // No overnight taxi premiums or assumed last trains. Only daytime
    // reference times are used, with no claim of live availability.
    if(q.time<'07:00'||q.time>='21:00')continue;
    return {row,currency,mode,minutes:reverse?row.backMinutes??row.minutes:row.minutes};
  }
}

// https://developers.google.com/maps/documentation/urls/get-started
export function foreignMapUrl(q:Endpoints,mode:'transit'|'driving'){
  if(!isForeignRide(q)||[q.from,q.to].some(s=>!s.trim()||isMapPin(s)||/[<>\p{Cc}]|高德坐标/u.test(s)))return;
  const params=new URLSearchParams({api:'1',origin:q.from,destination:q.to,travelmode:mode});
  const url='https://www.google.com/maps/dir/?'+params;
  return url.length<=2048?url:undefined;
}


export function foreignTransfer(query:TransferQuery,match:NonNullable<ReturnType<typeof exactForeignFare>>,
  quote:{rate:number;asOf:string}):TransferResult{
  const {row,currency,mode,minutes}=match;
  const {provider:_,...local}=query;
  const source=row.kind==='bus'?'关西机场交通':row.kind==='taxi'?'关西机场':currency==='HKD'?'港铁':currency==='GBP'?'希思罗快线':row.label.includes('成田')?'JR 东日本':'南海电铁';
  const detail=source+'官网 · '+foreignFareDate+' 参考费率 · '+row.label+'，'+
    (query.taxi?'每车':'每位成人')+row.fare+' '+currency+'。'+row.note+
    ' Frankfurter '+quote.asOf+'，1 '+currency+' ≈ '+Number(quote.rate.toPrecision(6))+' 元。另核班次、候车与步行。';
  return {...local,international:true,minutes,detail,fare:Math.round(row.fare*quote.rate*100)/100,
    checkedAt:new Date().toISOString(),...(mode&&{modes:[mode],changes:0})};
}
