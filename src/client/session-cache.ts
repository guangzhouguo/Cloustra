import {isNativePreview,nativeBase} from './native-body';
import type {SessionDetail,SessionHistoryPage} from '../shared/types';
import {apiGet} from './api';
import {applicationSessionPath,type LocalApplicationId} from './application-routing';
import {createSessionSyncReader,reuseSyncValue} from './session-sync';
import type {ConversationPosition} from './conversation-scroll';
import {SessionHistoryPages} from './session-history-pages';
import {isRunningSession} from './session-repository';
import {sessionItemKey} from '../shared/session-sync';

type Read=(path:string,signal:AbortSignal)=>Promise<unknown>;
const mountedLimit=6;
export interface CachedSession {
  key:string;
  app:LocalApplicationId;
  id:string;
  detail:SessionDetail|null;
  /** Bounded recent snapshot only: use this for persisted offline history. */
  liveDetail?:SessionDetail;
  recentBase?:SessionDetail;
  history?:SessionHistoryPages;
  reader:ReturnType<typeof createSessionSyncReader>|null;
  position?:ConversationPosition;
  bytes:number;
}
interface Options {maxEntries?:number;maxBytes?:number;read?:Read;recent?:{peek:(id:string,flush?:boolean)=>SessionDetail|undefined;read:(id:string,signal:AbortSignal)=>Promise<SessionDetail>;watch?:(id:string,update:(detail:SessionDetail,readyToPaint?:boolean)=>void,lost:()=>void)=>()=>void;live?:(id:string)=>boolean}}

/** Page memory only. Readers and mounted history panes share these same rows;
 * drafts and actionable controls deliberately have separate lifetimes. */
export class SessionCache {
  private values=new Map<string,CachedSession>();
  private activeKey='';
  private bytes=0;
  private readonly maxBytes:number;
  private readSource:Read;
  private older=new Map<CachedSession,{promise:Promise<SessionDetail>;controller:AbortController;subscribers:Map<AbortSignal,()=>void>}>();
  constructor(private options:Options={}) {
    this.readSource=options.read??apiGet;
    this.maxBytes=options.maxBytes??12*1024*1024;
  }
  peek(app:LocalApplicationId,id:string):CachedSession|undefined {return this.values.get(`${app}:${id}`);}
  entries():CachedSession[] {return [...this.values.values()];}
  // Keep the original DOM budget independent of retained history and scroll.
  mountedEntries(app:LocalApplicationId,id?:string|null):CachedSession[] {
    const panes=this.entries().slice(-mountedLimit);
    const selected=id&&this.peek(app,id);
    // During a render the selection can change before activate() runs.
    if(selected&&!panes.includes(selected)){panes.shift();panes.push(selected);}
    return panes;
  }
  private shared(entry:CachedSession,flush=true){
    const saved=this.options.recent?.peek(entry.id,flush);
    return saved?.session.provider===entry.app&&saved.session.id===entry.id?saved:undefined;
  }
  activate(app:LocalApplicationId,id:string):CachedSession {
    const key=`${app}:${id}`;
    const previous=this.values.get(this.activeKey);
    // Charge a streamed preview once on departure, never on every token.
    if(previous&&previous.key!==key){
      if(previous.liveDetail&&isNativePreview(previous.liveDetail))this.measure(previous);
      if(previous.bytes>this.maxBytes)this.remove(previous.app,previous.id);
    }
    const entry=this.values.get(key)??{key,app,id,detail:null,reader:app==='codex'?createSessionSyncReader(id,this.readSource):null,bytes:0};
    this.activeKey=key;this.values.delete(key);this.values.set(key,entry);
    const saved=this.shared(entry);
    if(saved&&saved!==entry.liveDetail)this.accept(entry,saved);
    this.prune();return entry;
  }
  remove(app:LocalApplicationId,id:string):void {const key=`${app}:${id}`,entry=this.values.get(key);if(entry){this.older.get(entry)?.controller.abort();this.older.delete(entry);this.bytes-=entry.bytes;this.values.delete(key);}if(this.activeKey===key)this.activeKey='';}
  clear():void {for(const {app,id} of this.values.values())this.remove(app,id);}
  rename(app:LocalApplicationId,id:string,title:string):void {const entry=this.peek(app,id);if(entry?.detail){entry.detail={...entry.detail,session:{...entry.detail.session,title}};this.measure(entry);this.prune();}}
  getScroll=(scope:string):ConversationPosition|undefined=>this.values.get(scope)?.position;
  setScroll=(scope:string,position:ConversationPosition):void=>{const entry=this.values.get(scope);if(entry)entry.position=position;};
  live(entry:CachedSession):boolean{return !!this.options.recent?.live?.(entry.id);}
  watch(entry:CachedSession,update:(detail:SessionDetail)=>void,lost:()=>void):()=>void {
    if(!this.options.recent)return()=>{};
    // The shared repository already batches consecutive text. Other readers
    // can still send unbatched transient views, so coalesce only those here.
    let frame:number|undefined,pending:SessionDetail|undefined;
    const cancel=()=>{
      if(frame!==undefined)cancelAnimationFrame(frame);
      frame=undefined;pending=undefined;
    };
    const stop=this.options.recent?.watch?.(entry.id,(detail,readyToPaint)=>{
      if(this.values.get(entry.key)!==entry)return;
      if(detail.session.id!==entry.id||detail.session.provider!==entry.app)return;
      if(!readyToPaint&&isNativePreview(detail)&&detail.latestTurn?.status==='inProgress'&&typeof requestAnimationFrame==='function'){
        pending=detail;
        if(frame===undefined)frame=requestAnimationFrame(()=>{
          const latest=pending;
          pending=undefined;frame=undefined;
          if(!latest||this.values.get(entry.key)!==entry)return;
          // A newer snapshot, eviction or workspace change can win the frame.
          try{
            if(this.options.recent?.peek(entry.id)===latest)update(this.accept(entry,latest));
          }catch{lost();}
        });
        return;
      }
      cancel();
      update(this.accept(entry,detail));
    },()=>{cancel();if(this.values.get(entry.key)===entry)lost();});
    return ()=>{cancel();stop?.();};
  }
  async read(entry:CachedSession,signal:AbortSignal):Promise<SessionDetail> {
    const result=this.options.recent?await this.options.recent.read(entry.id,signal):entry.reader?await entry.reader.read(signal):await this.readSource(applicationSessionPath(entry.app,entry.id),signal) as SessionDetail;
    signal.throwIfAborted();
    if(result?.session?.id!==entry.id||result.session.provider!==entry.app)throw new Error('会话来源不匹配，请刷新后重试。');
    if(this.values.get(entry.key)!==entry)throw new DOMException('Session no longer retained','AbortError');
    return this.accept(entry,result);
  }
  private accept(entry:CachedSession,result:SessionDetail):SessionDetail {
    // A resumed subscription immediately echoes the cached window. Reuse its
    // already merged pages, including the currently visible activity rows.
    if(entry.liveDetail===result&&entry.detail)return entry.detail;
    if(entry.liveDetail!==result){
      const base=nativeBase(result)??result;
      if(entry.app==='codex'&&base.historyPage){
        entry.history??=new SessionHistoryPages();
        if(entry.recentBase!==base)entry.history.recent(base);
      }else entry.history=undefined;
      entry.recentBase=base;
      entry.liveDetail=result;
    }
    return this.store(entry,entry.history?entry.history.detail(result):result);
  }
  async loadOlder(entry:CachedSession,signal:AbortSignal):Promise<SessionDetail> {
    signal.throwIfAborted();
    if(this.values.get(entry.key)!==entry)throw new DOMException('Session no longer retained','AbortError');
    const history=entry.history,before=history?.before;
    if(entry.app!=='codex'||!history||!before||!entry.liveDetail)throw new Error('此会话没有可加载的更早历史。');
    let pending=this.older.get(entry);
    if(!pending||pending.controller.signal.aborted){
      const controller=new AbortController(),subscribers=new Map<AbortSignal,()=>void>();
      const promise=Promise.resolve().then(async()=>{
        controller.signal.throwIfAborted();
        const page=await this.readSource(`${applicationSessionPath(entry.app,entry.id)}/history?${new URLSearchParams({before,limit:'100'})}`,controller.signal) as SessionHistoryPage;
        controller.signal.throwIfAborted();
        if(this.values.get(entry.key)!==entry||entry.history!==history)throw new DOMException('Session no longer retained','AbortError');
        history.older(entry.id,before,page);
        return this.store(entry,history.detail(entry.liveDetail!));
      }).finally(()=>{
        for(const [signal,abort] of subscribers)signal.removeEventListener('abort',abort);
        if(this.older.get(entry)?.promise===promise)this.older.delete(entry);
      });
      pending={promise,controller,subscribers};this.older.set(entry,pending);
    }
    const flight=pending;
    if(!flight.subscribers.has(signal)){
      const abort=()=>{if([...flight.subscribers.keys()].every(signal=>signal.aborted))flight.controller.abort();};
      flight.subscribers.set(signal,abort);signal.addEventListener('abort',abort,{once:true});
    }
    const detail=await flight.promise;signal.throwIfAborted();return detail;
  }
  private store(entry:CachedSession,result:SessionDetail):SessionDetail {
    let detail=result;
    if(entry.detail){
      const {items:previousItems,...previousMeta}=entry.detail,{items:incoming,...nextMeta}=result;
      const previous=new Map(previousItems.map(item=>[sessionItemKey(item),item]));
      const items=incoming.map(item=>reuseSyncValue(previous.get(sessionItemKey(item)),item)!);
      const same=items.length===previousItems.length&&items.every((item,index)=>item===previousItems[index]);
      const meta=reuseSyncValue(previousMeta,nextMeta);
      detail=same&&meta===previousMeta?entry.detail:{...meta,items:same?previousItems:items};
    }
    if(detail!==entry.detail){
      entry.detail=detail;
      if(entry.key!==this.activeKey||!entry.liveDetail||!isNativePreview(entry.liveDetail))this.measure(entry);
      this.prune();
    }
    return detail;
  }
  private measure(entry:CachedSession):void {
    // Serialized UTF-16 bytes estimate the retained payload, not DOM heap size.
    const {detail,liveDetail}=entry;
    const bytes=detail?(JSON.stringify(detail).length+(liveDetail===detail?0:JSON.stringify(liveDetail)?.length??0))*2:0;
    this.bytes+=bytes-entry.bytes;entry.bytes=bytes;
  }
  private prune():void {
    const maxEntries=this.options.maxEntries??16;
    // Evict oldest idle views first, then running views. The current selection
    // remains readable even if its own payload exceeds the cache budget.
    for(const includeRunning of [false,true]){
      for(const [key,entry] of this.values){
        if(this.values.size<=maxEntries&&this.bytes<=this.maxBytes)return;
        if(key===this.activeKey)continue;
        // Checking activity must not build a preview for each hidden tab.
        if(!includeRunning&&entry.bytes<=this.maxBytes&&isRunningSession(this.shared(entry,false)??entry.detail))continue;
        this.remove(entry.app,entry.id);
      }
    }
  }
}
