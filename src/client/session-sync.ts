import type {WorkspaceAgent} from '../shared/agent-workspace';
import type { SessionDetail, SessionItem } from '../shared/types';
import { CODEX_RECENT_LIMIT, sessionItemKey, type SessionSyncResponse } from '../shared/session-sync';
import { apiGet } from './api';

interface SessionSyncState { cursor:string; detail:SessionDetail }

/** Preserve equal subtrees so unchanged messages, images and disclosures keep
 * their identities across snapshots and small native updates. */
export function reuseSyncValue<T>(before:T, after:T):T {
  if (Object.is(before,after)) return before;
  if (!before || !after || typeof before!=='object' || typeof after!=='object' || Array.isArray(before)!==Array.isArray(after)) return after;
  if (Array.isArray(after)) {
    const previous=before as unknown as unknown[];
    const next=after.map((value,index)=>reuseSyncValue(previous[index],value));
    return (previous.length===next.length && next.every((value,index)=>value===previous[index]) ? before : next) as T;
  }
  const previous=before as Record<string,unknown>, next=after as Record<string,unknown>;
  const keys=Object.keys(next);
  let equal=Object.keys(previous).length===keys.length;
  const shared:Record<string,unknown>={};
  for (const key of keys) {
    const value=reuseSyncValue(previous[key],next[key]);
    Object.defineProperty(shared,key,{value,enumerable:true,writable:true,configurable:true});
    if (!Object.hasOwn(previous,key) || value!==previous[key]) equal=false;
  }
  return (equal ? before : shared) as T;
}

function invalid():never { throw new Error('会话同步记录不完整，正在重新读取。'); }
function validateScope(detail:SessionDetail,threadId:string,provider:WorkspaceAgent):void {
  if (!detail || detail.session?.id!==threadId || detail.session.provider!==provider) invalid();
}
function keyedItems(items:SessionItem[]):Map<string,SessionItem> {
  if (!Array.isArray(items)) invalid();
  const rows=new Map<string,SessionItem>();
  for (const item of items) {
    if (!item || typeof item.id!=='string' || typeof item.text!=='string' || (item.turnId!==undefined && typeof item.turnId!=='string')) invalid();
    const key=sessionItemKey(item);
    if (rows.has(key)) invalid();
    rows.set(key,item);
  }
  return rows;
}
function reconcileDetail(previous:SessionDetail|undefined,next:SessionDetail):SessionDetail {
  if (!previous) return next;
  const old=keyedItems(previous.items);
  const items=next.items.map(item=>reuseSyncValue(old.get(sessionItemKey(item)),item)!);
  const sameItems=items.length===previous.items.length && items.every((item,index)=>item===previous.items[index]);
  const {items:oldItems,...oldMeta}=previous, {items:newItems,...newMeta}=next;
  const meta=reuseSyncValue(oldMeta,newMeta);
  return sameItems && meta===oldMeta ? previous : {...meta,items:sameItems ? previous.items : items};
}

export function applySessionSync(previous:SessionSyncState|null,response:SessionSyncResponse,threadId:string,provider:WorkspaceAgent='codex'):SessionSyncState {
  if (!response || typeof response.cursor!=='string' || !response.cursor) invalid();
  if (previous) validateScope(previous.detail,threadId,provider);
  if (response.type==='unchanged') {
    if (!previous || previous.cursor!==response.cursor) invalid();
    return previous;
  }
  if (response.type==='snapshot') {
    validateScope(response.detail,threadId,provider);keyedItems(response.detail.items);
    return {cursor:response.cursor,detail:reconcileDetail(previous?.detail,response.detail)};
  }
  if (response.type!=='delta' || !previous || response.baseCursor!==previous.cursor) invalid();
  validateScope(response.meta as SessionDetail,threadId,provider);
  if (!Array.isArray(response.order) || !Array.isArray(response.removed) || new Set(response.order).size!==response.order.length || new Set(response.removed).size!==response.removed.length) invalid();
  const rows=keyedItems(previous.detail.items), upserts=keyedItems(response.upserts);
  for (const key of response.removed) {
    if (typeof key!=='string' || response.order.includes(key) || upserts.has(key)) invalid();
    rows.delete(key);
  }
  for (const [key,item] of upserts) {
    if (!response.order.includes(key)) invalid();
    rows.set(key,reuseSyncValue(rows.get(key),item)!);
  }
  for (const {key,from,text} of response.appends??[]) {
    const item=rows.get(key);
    if (!item || upserts.has(key) || item.text.length!==from || typeof text!=='string' || !text) invalid();
    rows.set(key,{...item,text:item.text+text});
  }
  if (rows.size!==response.order.length) invalid();
  const items=response.order.map(key=>{if(typeof key!=='string' || !rows.has(key)) invalid();return rows.get(key)!;});
  return {cursor:response.cursor,detail:reconcileDetail(previous.detail,{...response.meta,items})};
}

/** Each selected session owns a reader. Failed deltas lose only their cursor;
 * a complete replacement is bounded to one attempt and never clears the UI. */
export function createSessionSyncReader(threadId:string,read:(path:string,signal:AbortSignal)=>Promise<unknown>=apiGet,provider:WorkspaceAgent='codex') {
  let state:SessionSyncState|null=null;
  let cursor:string|undefined;
  let generation=0;
  const path=`${provider!=='codex'?'/api/workspace/sessions':'/api/apps/codex/sessions'}/${encodeURIComponent(threadId)}/sync?limit=${provider==='codex'?CODEX_RECENT_LIMIT:100}`;
  return {
    get cursor(){return cursor;},
    apply:(response:unknown):SessionDetail=>{
      try{
        const next=applySessionSync(state,response as SessionSyncResponse,threadId,provider);
        state=next;cursor=next.cursor;generation++;return next.detail;
      }catch(error){cursor=undefined;throw error;}
    },
    read:async(signal:AbortSignal):Promise<SessionDetail>=>{
    const current=++generation;
    const valid=()=>{signal.throwIfAborted();if(current!==generation)throw new DOMException('Read superseded','AbortError');};
    for (let attempt=0;attempt<2;attempt++) {
      valid();
      const requestedCursor=cursor;
      let response:unknown;
      try {response=await read(`${path}${requestedCursor ? `&cursor=${encodeURIComponent(requestedCursor)}` : ''}`,signal);}
      catch(error) {if(!signal.aborted&&current===generation)cursor=undefined;throw error;}
      valid();
      try {
        // An uncursored read must establish a complete base.
        if (!requestedCursor && (response as SessionSyncResponse)?.type!=='snapshot') invalid();
        const next=applySessionSync(state,response as SessionSyncResponse,threadId,provider);
        state=next;cursor=next.cursor;
        return next.detail;
      } catch(error) {cursor=undefined;if (!requestedCursor || attempt===1) throw error;}
    }
    return invalid();
  }};
}

interface SyncSchedulerOptions {
  run:(signal:AbortSignal)=>Promise<void>;
  active?:()=>boolean;
  intervalMs?:number|null|(()=>number|null);
  debounceMs?:number;
}
/** A burst has one read and, if needed, one trailing read. Notifications never
 * abort useful work; only disposing this resource cancels its current read. */
export function createSyncScheduler({run,active=()=>true,intervalMs=5000,debounceMs=200}:SyncSchedulerOptions) {
  let disposed=false, running=false, trailing=false;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let scheduledNotification=false;
  let controller:AbortController|undefined;
  const schedule=(delay:number,notification=false)=>{clearTimeout(timer);scheduledNotification=notification;timer=setTimeout(()=>{timer=undefined;scheduledNotification=false;void execute();},delay);};
  const interval=()=>typeof intervalMs==='function'?intervalMs():intervalMs;
  const execute=async()=>{
    if (disposed) return;
    if (!active()) {const delay=interval();if(delay!==null)schedule(delay);return;}
    if (running) {trailing=true;return;}
    running=true;trailing=false;controller=new AbortController();
    try {await run(controller.signal);}
    catch {/* Readers report their own errors; a failure must retain fallback recovery. */}
    finally {
      running=false;controller=undefined;
      const delay=interval();
      if (!disposed&&(trailing||delay!==null)) schedule(trailing ? debounceMs : delay!,trailing);
    }
  };
  return {
    trigger:(immediate=false)=>{
      if (disposed) return;
      if (running) {trailing=true;return;}
      if (immediate) {clearTimeout(timer);timer=undefined;void execute();}
      else if (!scheduledNotification) schedule(debounceMs,true);
    },
    stop:()=>{disposed=true;clearTimeout(timer);controller?.abort();},
  };
}
