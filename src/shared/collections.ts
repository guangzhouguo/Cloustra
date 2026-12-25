import {z} from 'zod';
import type {TripEntry} from './itinerary.js';

export const collectionHome='https://www.douyin.com/user/self?showTab=favorite_collection&showSubTab=video';
const numericId=/^[1-9]\d{5,22}$/;
export function collectionWork(value:string){
  try{
    const url=new URL(value,'https://www.douyin.com');
    if(url.origin!=='https://www.douyin.com'||url.username||url.password)return;
    const path=/^\/(video|note)\/([1-9]\d{5,22})\/?$/.exec(url.pathname);
    const modal=url.searchParams.get('modal_id');
    if(path&&modal&&path[2]!==modal)return;
    if(!path&&!/^\/(?:$|user\/[^/]+\/?$|discover\/?$|jingxuan\/?$|search\/)/.test(url.pathname))return;
    const id=path?.[2]??modal;
    if(!id||!numericId.test(id))return;
    const kind=path?.[1]==='note'?'note':'video';
    return {id,url:'https://www.douyin.com/'+kind+'/'+id};
  }catch{return;}
}
export const collectionSource=z.object({
  url:z.string().max(180).refine(url=>collectionWork(url)?.url===url,'需要抖音作品的原始链接。'),
  title:z.string().trim().min(1).max(500),author:z.string().trim().max(120).default(''),
  excerpt:z.string().trim().max(1200).default(''),savedDate:z.string().trim().max(48).default(''),
}).strict();
export type CollectionSource=z.infer<typeof collectionSource>;
export const collectionTopics=['旅行','美食','生活','学习','科技','文娱','运动','其他'] as const;
export type CollectionTopic=typeof collectionTopics[number];
export interface CollectionLabels {topic:CollectionTopic;city:string;evidence:string}
export interface CollectionItem extends CollectionSource,CollectionLabels {
  id:string;origin:'favorites'|'page';addedAt:string;later:boolean;seen:boolean;wantToGo:boolean;visited:boolean;
  openedAt:string;tripId:string;cityEdited:boolean;
}
export const syncCoverage=z.enum(['partial','end','empty']);
export type Coverage=z.infer<typeof syncCoverage>;
export interface CollectionSync {at:string;coverage:Coverage;recognized:number;skipped:number}
export interface CollectionsPage {
  archive:string;access:'account'|'local'|'device'|'shared';canSync:boolean;canManageDevices:boolean;accountLogin?:string;
  items:CollectionItem[];total:number;matches:number;offset:number;cities:string[];topics:string[];sync?:CollectionSync;
}
export const collectionFilters=z.object({
  q:z.string().trim().max(160).optional(),topic:z.enum(collectionTopics).optional(),city:z.string().trim().max(50).optional(),
  state:z.enum(['later','seen','unopened','unknown-city','want-to-go','visited']).optional(),trip:z.string().uuid().optional(),
  sort:z.enum(['recent','earliest','title']).optional(),offset:z.string().regex(/^\d{1,7}$/).optional(),
}).strict();
export type CollectionFilters=z.infer<typeof collectionFilters>;
export const collectionChange=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('import'),origin:z.enum(['favorites','page']),items:z.array(collectionSource).min(1).max(40)}).strict(),
  z.object({kind:z.literal('sync'),coverage:syncCoverage,recognized:z.number().int().nonnegative(),skipped:z.number().int().nonnegative()}).strict(),
  z.object({kind:z.literal('edit'),id:z.string().regex(numericId),later:z.boolean().optional(),seen:z.boolean().optional(),
    wantToGo:z.boolean().optional(),visited:z.boolean().optional(),opened:z.literal(true).optional(),city:z.string().trim().max(50).optional(),tripId:z.union([z.literal(''),z.string().uuid()]).optional()}).strict(),
]);
export type CollectionChange=z.infer<typeof collectionChange>;
export const collectionRequest=z.object({requestId:z.string().uuid(),archive:z.string().regex(/^[a-f0-9]{64}$/),change:collectionChange}).strict();
export const collectionOrganize=z.object({requestId:z.string().uuid(),archive:z.string().regex(/^[a-f0-9]{64}$/),ids:z.array(z.string().regex(numericId)).min(1).max(24)}).strict();
export interface CollectionResult {added:number;updated:number;unchanged:number}

// An explicit city in the record is usable even when no map service is available.
// Cities outside the initial vocabulary can also come from routes, edits or a cited model result.
const commonCities='北京 上海 广州 深圳 成都 重庆 杭州 南京 苏州 武汉 西安 长沙 昆明 大理 丽江 贵阳 桂林 厦门 福州 泉州 青岛 济南 天津 沈阳 大连 哈尔滨 长春 郑州 洛阳 开封 太原 大同 石家庄 呼和浩特 乌鲁木齐 西宁 兰州 银川 拉萨 合肥 黄山 南昌 景德镇 海口 三亚 南宁 珠海 佛山 东莞 宁波 温州 绍兴 嘉兴 无锡 常州 扬州 南通 徐州 烟台 威海 秦皇岛 张家界 西双版纳 香港 澳门 台北 东京 大阪 京都 首尔 曼谷 新加坡 巴黎 伦敦 纽约'.split(' ');
const topics:[CollectionTopic,RegExp][]=[['美食',/美食|菜谱|餐厅|咖啡|面馆|蛋糕|烘焙|小吃/],['旅行',/攻略|景区|酒店|旅行|旅游|徒步|周末游/],['科技',/编程|数码|人工智能|软件|电脑/],['运动',/健身|跑步|游泳|瑜伽|训练/],['学习',/教程|学习|读书|课程|英语/],['文娱',/电影|音乐|动漫|演出/],['生活',/收纳|家居|穿搭|装修/]];
function cityNames(value:string){return commonCities.filter(name=>value.includes(name));}
export function tripDestinations(entry:TripEntry):string[]{
  const explicit=entry.location.trim();
  const text=explicit||entry.title;
  const route=text.split(/\s*(?:→|⇄|往返|至|—|–|\s-\s)\s*/);
  if(route.length===1&&text.includes('到')){
    const parts=text.split('到');
    if(parts.length===2&&parts.every(part=>cityNames(part).length===1))route.splice(0,1,...parts);
  }
  const place=route.at(-1)?.trim()??'';
  const known=cityNames(place);
  if(known.length)return known.length===1?known:[];
  const short=(explicit||route.length>1?place:'').replace(/市$/,'').trim();
  return /^[\p{L}][\p{L} ·-]{0,24}$/u.test(short)?[short]:[];
}
export function labelCollection(source:CollectionSource,destinations:readonly string[]):CollectionLabels{
  const text=[source.title,source.excerpt].filter(Boolean).join(' ');
  const matches=[...new Set([...cityNames(text),...destinations.filter(v=>v.length>1&&text.includes(v))])];
  const city=matches.length===1?matches[0]:'';
  const sourceText=city&&[source.title,source.excerpt].find(line=>line.includes(city));
  const index=sourceText?sourceText.indexOf(city):0;
  return {topic:topics.find(([,matcher])=>matcher.test(text))?.[0]??(city?'旅行':'其他'),city,
    evidence:sourceText?sourceText.slice(Math.max(0,index-22),index+city.length+35):''};
}
