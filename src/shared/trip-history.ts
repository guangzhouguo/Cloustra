import {z} from 'zod';
import {planRequest,type planReply} from './trip-plan.js';
import {tripCategories,type TripCategory,type TripEntry,type TripFields} from './itinerary.js';

export function classifyTrip(title:string,detail='',service=''):TripCategory {
  const words=title+' '+detail;
  if(/保险|意外险|退票险|取消险|延误险|旅行险|保障险/.test(words))return '保险';
  if(/酒店|旅店|宾馆|客栈|民宿|旅馆|青旅|入住日期|入住时间/.test(words))return '住宿';
  if(/接送机|接机|送机|租车|专车|包车|用车|取车/.test(words))return '用车';
  if(/火车|动车|高铁|乘车日期|(?:^|\s)[GDCZTK]\d{1,5}\b/i.test(words))return '火车';
  if(service||/机票|航班|航空|乘机/.test(words))return '机票';
  if(/门票|通票|入场券|景区|乐园|演出|展览|游览|游玩/.test(words))return '门票与活动';
  if(/ → | [—–-] /.test(title))return '其他交通';
  return '未分类';
}
export const categoryOf=(entry:TripFields)=>entry.booking?.category??classifyTrip(entry.title,entry.booking?.sourcePeriod,entry.booking?.service);
export const cancelledTrip=(entry:TripFields)=>/已取消|已退票|已退订|退款成功|已退款|已退单|交易关闭|全额退/.test(entry.booking?.status??'');
export const groupableTrip=(entry:TripFields)=>!!entry.start&&!cancelledTrip(entry)&&!entry.booking?.validity&&categoryOf(entry)!=='保险';
export const historyQuery=z.object({
  year:z.string().regex(/^(?:\d{4}|待核对)?$/),category:z.union([z.literal(''),z.enum(tripCategories)]),
  term:z.string().trim().max(80),status:z.enum(['all','cancelled','other']),
}).strict();
export type HistoryQuery=z.infer<typeof historyQuery>;
export const allHistory:HistoryQuery={year:'',category:'',term:'',status:'all'};
export function matchesHistory(entry:TripEntry,query:HistoryQuery) {
  if(query.year&&(query.year==='待核对'?!!entry.start:entry.start.slice(0,4)!==query.year))return false;
  if(query.category&&categoryOf(entry)!==query.category)return false;
  if(query.status!=='all'&&cancelledTrip(entry)!==(query.status==='cancelled'))return false;
  const haystack=[entry.title,entry.location,entry.booking?.service,entry.booking?.sourceTitle,entry.booking?.webTitle,entry.booking?.status].join(' ').toLocaleLowerCase();
  return query.term.toLocaleLowerCase().split(/\s+/).every(term=>haystack.includes(term));
}
export function orderedTrips(entries:TripEntry[],direction:'asc'|'desc') {
  return [...entries].sort((a,b)=>{
    if(!a.start||!b.start)return Number(!a.start)-Number(!b.start)||a.title.localeCompare(b.title,'zh-CN');
    const date=a.start.localeCompare(b.start);
    return (direction==='desc'?-date:date)||(a.time||'24:00').localeCompare(b.time||'24:00')||a.title.localeCompare(b.title,'zh-CN');
  });
}
export function countOrders(entries:TripEntry[]) {
  return new Set(entries.map(e=>e.booking?.orderKey??e.booking?.key??e.id)).size;
}
export const assistantRequest=z.discriminatedUnion('mode',[
  planRequest,
  z.object({mode:z.literal('organize'),requestId:z.string().uuid(),year:z.string().regex(/^(?:\d{4})?$/),offset:z.number().int().min(0).max(1000000)}).strict(),
  z.object({mode:z.literal('search'),requestId:z.string().uuid(),question:z.string().trim().min(1).max(350),today:z.string().regex(/^\d{4}-\d{2}-\d{2}$/)}).strict(),
]);
export interface TripSuggestion {title:string;reason?:string;entries:{id:string;updatedAt:string}[]}
export type AssistantResult=({mode:'plan'}&z.infer<typeof planReply>)|{mode:'search';query:HistoryQuery}|{mode:'organize';suggestions:TripSuggestion[];reviewIds:string[];scanned:number;total:number;offset:number};
