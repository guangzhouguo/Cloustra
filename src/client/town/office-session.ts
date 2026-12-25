export interface OfficeNotificationRequest {
 id:number;
 sessionId:string;
 openUw?:'chat'|'gpt';
}
export const OFFICE_OPEN='cloustra-office-open',OFFICE_IMPORT='cloustra-office-import',OFFICE_READY='cloustra-office-ready',OFFICE_ACTIVE='cloustra-office-active',OFFICE_FOCUS='cloustra-office-focus';
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
export function officeSessionId(search:string):string|null {const ids=new URLSearchParams(search).getAll('officeSession');return ids.length===1&&uuid(ids[0])?ids[0]:null;}
export function officeSessionUrl(href:string,id:string):string {
 if(!uuid(id))throw Error('会话编号无效。');
 const url=new URL(href);url.search='';url.hash='';url.searchParams.set('app','codex');url.searchParams.set('workspaceSession',id);url.searchParams.set('officeSession',id);return url.href;
}

export const OFFICE_SEARCH_TARGET='cloustra-office-search-target',OFFICE_SEARCH_CONSUMED='cloustra-office-search-consumed';
export function validHistorySearchTarget(value:unknown):value is import('../../shared/history-search').HistorySearchTarget {const t=value as any;return !!t&&uuid(t.sessionId)&&uuid(t.nativeThreadId)&&uuid(t.requestId)&&typeof t.query==='string'&&!!t.query.trim()&&t.query.length<=200&&typeof t.itemId==='string'&&!!t.itemId&&t.itemId.length<=4096&&(t.turnId===undefined||typeof t.turnId==='string'&&t.turnId.length<=4096)&&['user','assistant','tool','system'].includes(t.role)&&typeof t.kind==='string'&&t.kind.length<=100&&typeof t.snippet==='string'&&t.snippet.length<=1000&&(t.timestamp===null||typeof t.timestamp==='string'&&t.timestamp.length<=100)&&(t.before===null||typeof t.before==='string'&&!!t.before&&t.before.length<=16384);}
