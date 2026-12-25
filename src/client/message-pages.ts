import type {Bootstrap,ChatMessage} from '../shared/types';
export interface MessagePage {items:ChatMessage[];before:string|null;hasMore:boolean}
/** Keep loaded immutable messages when notifications refresh the recent window.
 * A disjoint recent window keeps its cursor so loading older fills that gap. */
export function mergeMessagePage(previous:Bootstrap|null,next:Bootstrap):Bootstrap {
 if(!previous?.messagePage||!next.messagePage)return next;
 const oldIds=new Set(previous.messages.map(row=>row.id)),overlap=next.messages.some(row=>oldIds.has(row.id));
 const messages=[...new Map([...previous.messages,...next.messages].map(row=>[row.id,row])).values()].sort((a,b)=>(a.sequence??0)-(b.sequence??0));
 return {...next,messages,messagePage:overlap?previous.messagePage:next.messagePage};
}
export function prependMessagePage(current:Bootstrap,page:MessagePage):Bootstrap {
 const messages=[...new Map([...page.items,...current.messages].map(row=>[row.id,row])).values()].sort((a,b)=>(a.sequence??0)-(b.sequence??0));
 return {...current,messages,messagePage:{before:page.before,hasMore:page.hasMore}};
}
