import type {SessionItem} from './types.js';
export interface HistorySearchHit {itemId:string;turnId?:string;role:SessionItem['role'];kind:string;timestamp:string|null;snippet:string;before:string|null}
export interface NativeHistorySearchPage {threadId:string;hits:HistorySearchHit[];nextCursor:string|null;scanned:number;partial:boolean}
export interface WorkspaceHistorySearchPage {sessionId:string;nativeThreadId:string|null;hits:HistorySearchHit[];nextCursor:string|null;scanned:number;source:'native'|'saved'|'unavailable';partial:boolean;note:string}
export interface HistorySearchTarget extends HistorySearchHit {requestId:string;sessionId:string;nativeThreadId:string;query:string}
/** Literal matching only; user text never becomes a regular expression or HTML. */
export function historySearchSnippet(text:string,query:string):string|null {
 const at=text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());if(at<0)return null;
 const start=Math.max(0,at-80);return (start?'…':'')+text.slice(start,start+400)+(start+400<text.length?'…':'');
}
export function searchableItemText(item:SessionItem):string {
 return [item.text,...(item.role==='user'?[item.sourceText??'']:[]),...(item.asyncQuestions??[]).map(q=>[q.title,...q.options??[]].join('\n')),...(item.activitySteps??[]).map(step=>[step.label,step.fileName??'',step.filePath??''].join(' '))].join('\n');
}
