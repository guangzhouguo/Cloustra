import type {BrowserJob} from '../shared/browser';
/** Loaded messages are immutable turn records. Preserve them on live refresh;
 * a disjoint recent window exposes its cursor so the user can fill the gap. */
export function mergeBrowserDisplay(previous:BrowserJob|null,next:BrowserJob):BrowserJob {
 if(previous?.id!==next.id||!previous.messagePage||!next.messagePage)return next;
 const ids=new Set(previous.messages?.map(row=>row.id)),overlap=next.messages?.some(row=>ids.has(row.id));
 return {...next,messages:[...new Map([...(previous.messages??[]),...(next.messages??[])].map(row=>[row.id,row])).values()].sort((a,b)=>(a.sequence??0)-(b.sequence??0)),messagePage:overlap?previous.messagePage:next.messagePage,displayLimited:previous.displayLimited||next.displayLimited};
}
export function prependBrowserDisplay(current:BrowserJob,page:BrowserJob):BrowserJob {
 if(current.id!==page.id)throw Error('网页会话来源不匹配。');
 return {...current,messages:[...new Map([...(page.messages??[]),...(current.messages??[])].map(row=>[row.id,row])).values()].sort((a,b)=>(a.sequence??0)-(b.sequence??0)),messagePage:page.messagePage,displayLimited:current.displayLimited||page.displayLimited};
}
