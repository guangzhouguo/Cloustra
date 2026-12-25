import {z} from 'zod';
import {archiveKey,tripPlan,type TripPlan} from './trip-plan.js';
import type {AssistantResult} from './trip-history.js';

export interface TripSource {id:string; name:string; url:string; archived?:boolean}
export const tripSources:readonly TripSource[]=[
  {id:'rail12306',name:'铁路 12306',url:'https://www.12306.cn/index/'},
  {id:'ctrip',name:'携程',url:'https://www.ctrip.com/'},
];

export function tripWebsite(input:string):string|null {
  const text=input.trim();
  if(!text||text.length>2048||/[\s\\\u0000-\u001f]/u.test(text))return null;
  const explicit=/^https?:\/\//i.test(text);
  if(!explicit&&!/^[^/:?#]+\.[^/:?#]+(?::\d+)?(?:[/?#]|$)/u.test(text))return null;
  try{
    const url=new URL(explicit?text:'https://'+text);
    return ['http:','https:'].includes(url.protocol)&&url.hostname&&!url.username&&!url.password?url.href:null;
  }catch{return null;}
}

export function tripDate(value:string):boolean {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const date=new Date(value+'T12:00:00Z');
  return Number.isFinite(date.valueOf())&&date.toISOString().slice(0,10)===value;
}

const date=z.string().refine(tripDate,'请填写有效的日期。');
const clock=z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/,'请核对时间。');
const fingerprint=z.string().regex(/^[a-f0-9]{64}$/);
export const tripCategories=['机票','火车','住宿','用车','门票与活动','保险','其他交通','未分类'] as const;
export type TripCategory=typeof tripCategories[number];
const booking=z.object({
  key:fingerprint,
  orderKey:fingerprint.optional(),
  category:z.enum(tripCategories).optional(),
  sourceTitle:z.string().max(320).optional(),
  sourcePeriod:z.string().max(320).optional(),
  webTitle:z.string().max(320).optional(),
  webPeriod:z.string().max(320).optional(),
  webStatus:z.string().max(48).optional(),
  fileStatus:z.string().max(48).optional(),
  status:z.string().trim().max(48),
  endTime:clock.optional(),
  service:z.string().max(24).optional(),
  validity:z.literal(true).optional(),
  extra:z.string().max(320).optional(),
}).strict();
export const tripFields=z.object({
  title:z.string().trim().min(1,'请填写行程名称。').max(160),
  start:z.union([z.literal(''),date]),
  time:z.string().regex(/^(?:|(?:[01]\d|2[0-3]):[0-5]\d)$/,'请核对出发时间。'),
  end:z.union([z.literal(''),date]),
  location:z.string().trim().max(240),
  booking:booking.optional(),
}).strict().refine(value=>!!value.start||!!(value.booking?.sourceTitle||value.booking?.webTitle),'请填写有效的行程日期。')
  .refine(value=>!value.end||!!value.start&&value.end>=value.start,'结束日期早于开始日期。');
export type TripFields=z.infer<typeof tripFields>;
export type BookedTrip=TripFields&{booking:z.infer<typeof booking>};
export interface TripEntry extends TripFields {id:string;sourceId:string;updatedAt:string}
export interface TripGroup {id:string;title:string;entryIds:string[]}
export interface Itinerary {revision:number;astraLowPlanning?:true;serviceSearch?:boolean;connectionSearch?:boolean;marketPreview?:boolean;amapPins?:boolean;hotelMapMatch?:true;travelCosts?:boolean;serviceRefresh?:boolean;hotelSearch?:boolean;mapSearch?:boolean;didiSearch?:true;mapProvider?:'高德'|'百度';plans?:TripPlan[];archive?:string;access?:'account'|'local'|'device'|'shared';canManageDevices?:true;accountLogin?:string;sources:TripSource[];entries:TripEntry[];groups?:TripGroup[];independent?:string[];lastReview?:{year:string;proposal:Extract<AssistantResult,{mode:'organize'}>}}
export const tripDeviceRequest=z.discriminatedUnion('action',[
  z.object({action:z.literal('issue'),requestId:z.string().uuid()}).strict(),
  z.object({action:z.literal('view'),code:z.string().regex(/^\d{8}$/)}).strict(),
  z.object({action:z.literal('disconnect')}).strict(),
  z.object({action:z.literal('revoke')}).strict(),
]);
export const tripReference=z.object({id:z.string().uuid(),updatedAt:z.string().datetime()}).strict();
export const emptyTrip:TripFields={title:'',start:'',end:'',time:'',location:''};
const sourceId=z.string().min(1).max(80);
export const itineraryChange=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('save-plan'),archive:archiveKey,plan:tripPlan}).strict(),
  z.object({kind:z.literal('delete-plan'),archive:archiveKey,id:z.string().uuid(),version:z.number().int().positive()}).strict(),
  z.object({kind:z.literal('group'),title:z.string().trim().min(1).max(80),entries:z.array(tripReference).min(2).max(40)}).strict(),
  z.object({kind:z.literal('ungroup'),id:z.string().uuid()}).strict(),
  z.object({kind:z.literal('keep-separate'),entries:z.array(tripReference).min(1).max(40)}).strict(),
  z.object({kind:z.literal('reconsider'),id:z.string().uuid()}).strict(),
  z.object({kind:z.literal('import-ctrip'),items:z.array(tripFields.refine(item=>!!item.booking,'缺少携程订单标识。')).min(1).max(500)}).strict(),
  z.object({kind:z.literal('source'),name:z.string().trim().max(80),url:z.string().max(2048).refine(value=>!!tripWebsite(value),'请输入有效的网址。')}).strict(),
  z.object({kind:z.literal('archive'),sourceId}).strict(),
  z.object({kind:z.literal('save'),sourceId,fields:tripFields,importKey:z.string().regex(/^[a-f0-9]{64}$/).optional()}).strict(),
  z.object({kind:z.literal('remove'),id:z.string().uuid()}).strict(),
]);
export const itineraryRequest=z.object({requestId:z.string().uuid(),change:itineraryChange}).strict();
export type ItineraryChange=z.infer<typeof itineraryChange>;
