import {z} from 'zod';
import {flyaiLink,type ProviderResult} from './trip-links.js';

export const nightsBetween=(start:string,end:string)=>(Date.parse(end)-Date.parse(start))/86400000;
export const lodging=z.object({
  city:z.string().trim().min(1).max(64),checkIn:z.iso.date(),checkOut:z.iso.date(),
  rooms:z.number().int().min(1).max(99),maxNight:z.number().positive().max(1e6).nullable(),
}).strict();
export type Lodging=z.infer<typeof lodging>;
export const hotelQuery=lodging.extend({people:z.number().int().min(1).max(99)}).refine(q=>{
  const nights=nightsBetween(q.checkIn,q.checkOut);
  return nights>=1&&nights<=366&&q.rooms<=q.people;
});
export type HotelQuery=z.infer<typeof hotelQuery>;
const hosts=new Set(['www.google.com','hk.trip.com','m.ly.com','m.elong.com']);
export function hotelUrl(value:string){
  try{
    const u=new URL(value);
    return u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&(hosts.has(u.hostname)||flyaiLink(u));
  }catch{return false;}
}
// Optional supplier evidence. Old plans with a plain detail string stay valid.
// Never put room tokens, payment URLs or comparison offers in a saved stay.
const fact=z.string().trim().min(1).max(150).regex(/^[^<>\p{Cc}\p{Cf}]+$/u);
// A full street and numbered property are required for matching a map POI.
// Do not carry a guest's name, phone, unit or room into the lookup.
export const hotelStreet=z.string().max(60)
  .regex(/^[\p{Script=Han}0-9-]{2,35}(?:路|街|道|巷|弄)[\p{Script=Han}0-9-]{0,20}\d{1,5}(?:号|栋|幢|号楼)$/u)
  .refine(s=>!/(?:\d{6}|单元|室|电话|联系|住址|附近|对面|旁边)/u.test(s));
const roomTerms=z.strictObject({
  propertyId:z.string().regex(/^\d{1,18}$/u).optional(),
  area:fact.optional(),address:fact.optional(),room:fact.optional(),bed:fact.optional(),
  breakfasts:z.number().int().min(0).max(99).optional(),
  cancellation:z.enum(['nonrefundable','freeBefore','freeUnspecified']).optional(),
  deadline:z.iso.datetime({offset:true}).optional(),
});
export const hotelOffer=z.object({
  terms:roomTerms.optional(),
  source:z.string().trim().min(1).max(80),name:z.string().trim().min(1).max(150),url:z.string().max(2048).refine(hotelUrl),
  nightly:z.number().positive().max(1e6),total:z.number().positive().max(1e8).optional(),
  kind:z.enum(['exact','reference']),taxIncluded:z.boolean().optional(),detail:z.string().max(300).optional(),
}).strict();
export type HotelOffer=z.infer<typeof hotelOffer>;
export const hotelChoice=z.object({query:hotelQuery,offer:hotelOffer,checkedAt:z.string().datetime()}).strict().refine(({query:q,offer:o})=>
  o.kind==='reference'?o.total===undefined:o.total!==undefined&&Math.abs(o.total/q.rooms/nightsBetween(q.checkIn,q.checkOut)-o.nightly)<.00501);
export type HotelChoice=z.infer<typeof hotelChoice>;
// Supplemental OTA quotes have no guaranteed room equivalence. They are
// display-only, never a selectable HotelOffer or a candidate for budgeting.
export type HotelChannels={
  propertyId:string;currency:string;prices:{source:string;total:number}[];
  conversion?:{rate:number;asOf:string};
};
export type HotelResult={channels?:HotelChannels;providers?:ProviderResult[];query:HotelQuery;offers:HotelOffer[];notices:string[];checkedAt:string};
export const lodgingKey=(q:HotelQuery)=>JSON.stringify([q.city,q.checkIn,q.checkOut,q.rooms,q.people,q.maxNight]);
export const hotelTotal=(q:HotelQuery,o:HotelOffer)=>Math.round(100*(o.kind==='exact'&&o.total!==undefined?
  o.total:o.nightly*q.rooms*nightsBetween(q.checkIn,q.checkOut)))/100;
export const withinCap=(q:HotelQuery,o:HotelOffer)=>q.maxNight===null||
  (o.nightly<=q.maxNight&&hotelTotal(q,o)<=q.maxNight*q.rooms*nightsBetween(q.checkIn,q.checkOut)+.005);

// Match common traditional characters in property listings to mainland
// map labels. Keep the entire branch name, including text in parentheses.
const variants:Record<string,string>={
  灘:'滩',靜:'静',選:'选',臨:'临',鄰:'邻',銅:'铜',鴨:'鸭',齊:'齐',廟:'庙',
  張:'张',準:'准',級:'级',牀:'床',帶:'带',層:'层',費:'费',無:'无',飲:'饮',廳:'厅',麵:'面',
  條:'条',難:'难',齋:'斋',淺:'浅',澀:'涩',澁:'涩',烏:'乌',嵐:'岚',澤:'泽',
  樹:'树',間:'间',裏:'里',謐:'谧',閬:'阆',馬:'马',雞:'鸡',設:'设',計:'计',師:'师',鐘:'钟',楓:'枫',麥:'麦',動:'动',隱:'隐',陸:'陆',紀:'纪',環:'环',創:'创',燈:'灯',
  寶:'宝',寬:'宽',遠:'远',蘋:'苹',僑:'侨',經:'经',濟:'济',貴:'贵',衛:'卫',貓:'猫',優:'优',飛:'飞',藝:'艺',築:'筑',
  藍:'蓝',紅:'红',雙:'双',島:'岛',標:'标',鳳:'凤',櫻:'樱',吳:'吴',樺:'桦',
  慶:'庆',觀:'观',薩:'萨',達:'达',宮:'宫',龍:'龙',國:'国',際:'际',廣:'广',
  場:'场',賓:'宾',館:'馆',亞:'亚',麗:'丽',爾:'尔',頓:'顿',歡:'欢',悅:'悦',風:'风',園:'园',區:'区',門:'门',
  樓:'楼',橋:'桥',東:'东',銀:'银',鐵:'铁',華:'华',車:'车',雲:'云',陽:'阳',連:'连',鎖:'锁',興:'兴',
  棧:'栈',聖:'圣',羅:'罗',倉:'仓',別:'别',邊:'边',灣:'湾',縣:'县',莊:'庄',臺:'台',寧:'宁',長:'长',漢:'汉',廈:'厦',蘇:'苏',驛:'驿',
  鉑:'铂',濱:'滨',滬:'沪',湧:'涌',頤:'颐',遊:'游',壇:'坛',時:'时',來:'来',萬:'万',綠:'绿',誼:'谊',貿:'贸',騎:'骑',
  機:'机',樞:'枢',運:'运',體:'体',會:'会',學:'学',醫:'医',樂:'乐',蘭:'兰',貝:'贝',錦:'锦',凱:'凯',維:'维'};
export function hotelLabel(value:string){
  return value.normalize('NFKC').replace(/[\p{Script=Han}]/gu,ch=>variants[ch]??ch);
}
