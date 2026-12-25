type Scope='directory'|'session'|'documents'|'session-deleted';
interface Subscription {scope:Scope;threadId:string;callback:(threadId?:string)=>void;legacySessionEvents?:()=>boolean}
const subscriptions=new Set<Subscription>();

export function subscribeSyncEvents(scope:Scope,threadId:string,callback:(threadId?:string)=>void):()=>void {
  const subscription={scope,threadId,callback};subscriptions.add(subscription);
  return ()=>{subscriptions.delete(subscription);};
}
export function dispatchSyncEvent(value:unknown):void {
  if (!value || typeof value!=='object') return;
  const event=value as {type?:unknown;app?:unknown;threadId?:unknown};
  const scope=event.type==='directory.changed'?'directory':event.type==='session.deleted'&&event.app==='codex'&&typeof event.threadId==='string'?'session-deleted':event.type==='session.changed' && event.app==='codex' ? 'session' : event.type==='documents.changed' ? 'documents' : undefined;
  if (!scope || (event.threadId!==undefined && typeof event.threadId!=='string')) return;
  for (const item of subscriptions) if ((item.scope===scope || scope==='session'&&item.legacySessionEvents?.()) && (!event.threadId || item.threadId==='*' || item.threadId===event.threadId)) item.callback(event.threadId as string|undefined);
}
export function dispatchSyncReconnect(includeDirectory=true):void {
  for (const item of subscriptions) if(item.scope!=='session-deleted'&&(includeDirectory||item.scope!=='directory'))item.callback();
}

export function subscribeDirectoryChanges(refresh:()=>void,hasDirectoryEvents:()=>boolean):()=>void {
  const item:Subscription={scope:'directory',threadId:'*',callback:refresh,legacySessionEvents:()=>!hasDirectoryEvents()};
  subscriptions.add(item);
  return ()=>{subscriptions.delete(item);};
}
