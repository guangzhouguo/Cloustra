import {isManagedSessionAgent,isSessionAgent,type WorkspaceAgent} from '../shared/agent-workspace';
import type {NativeFrame,NativeWatch} from '../shared/native-body';
import {NativeBody,isNativePreview,nativeBase} from './native-body';
import type {SessionDetail} from '../shared/types';
import {createSessionSyncReader} from './session-sync';

type Read=(path:string,signal:AbortSignal)=>Promise<unknown>;
type Flight={controller:AbortController;subscribers:Set<AbortSignal>;promise:Promise<SessionDetail>};
type Listener={update:(detail:SessionDetail,readyToPaint?:boolean)=>void;lost:()=>void};
type Entry={flushPreview?:()=>void;native?:NativeBody;base?:SessionDetail;reader:ReturnType<typeof createSessionSyncReader>;detail?:SessionDetail;at:number;revision:number;bytes:number;flight?:Flight;needsSave?:boolean;listeners?:Set<Listener>;stopLive?:()=>void;stopReady?:()=>void;resumable?:boolean;recoverBy?:number;reconnect?:ReturnType<typeof setTimeout>;liveGeneration?:number};
type Watch=(id:string,cursor:string,update:(response:unknown)=>void,lost:(reason?:'disconnect')=>void,native?:NativeWatch)=>(()=>void)|undefined;
export function isRunningSession(detail?:SessionDetail|null){
 if(!detail||detail.session.archived||detail.workspace?.source==='saved')return false;
 if(isManagedSessionAgent(detail.session.provider))return detail.session.state==='running';
 return (detail.latestTurn??detail.session.latestTurn)?.status==='inProgress'||
  (!detail.latestTurn&&!detail.session.latestTurn&&detail.session.state==='inProgress');
}
function retainedWindow(entry:Entry,base:SessionDetail){
 const detail=entry.detail;
 if(entry.base!==base||!detail)return;
 if(detail===base||entry.native?.cursor&&nativeBase(detail)===base)return detail;
}
/** Shared recent data only. Each view still owns its scroll, older pages and drafts. */
export class SessionRepository {
 private values=new Map<string,Entry>();
 constructor(private options:{read:Read;keepRunning?:(id:string)=>boolean;provider?:(id:string)=>WorkspaceAgent;maxEntries?:number;maxBytes?:number;freshMs?:number;check?:()=>void;save?:(detail:SessionDetail)=>void;watch?:Watch;onLiveReady?:(callback:()=>void)=>()=>void}){}
 remember(detail:SessionDetail){this.options.check?.();if(detail.session.provider!=='deepseek'&&!isSessionAgent(detail.session.provider))return;const id=detail.session.id,prior=this.values.get(id);if(prior?.flight||prior?.stopLive)return;const entry=prior??{reader:createSessionSyncReader(id,this.options.read,detail.session.provider as WorkspaceAgent),at:0,revision:0,bytes:0};entry.detail=detail;entry.at=Date.now();entry.bytes=JSON.stringify(detail).length*2;this.values.set(id,entry);this.prune();}
 peek(id:string,flush=true){
  this.options.check?.();
  const entry=this.values.get(id);
  if(flush&&!entry?.listeners?.size)entry?.flushPreview?.();
  return entry?.detail;
 }
 invalidate(id?:string){for(const [key,entry] of this.values)if((!id||key===id)&&!entry.stopLive){entry.at=0;entry.revision++;}}
 private release(entry:Entry){
  clearTimeout(entry.reconnect);entry.reconnect=undefined;
  entry.liveGeneration=(entry.liveGeneration??0)+1;
  entry.stopLive?.();entry.stopLive=undefined;
  entry.stopReady?.();entry.stopReady=undefined;
 }
 remove(id:string){
  const entry=this.values.get(id);if(!entry)return;
  this.values.delete(id);entry.flight?.controller.abort();this.release(entry);
 }
 pauseBackground(){
  for(const entry of this.values.values())if(!entry.listeners?.size&&entry.stopLive)this.release(entry);
 }
 clear(){for(const id of this.values.keys())this.remove(id);}
 live(id:string){const entry=this.values.get(id);return !!(entry?.stopLive||entry?.reconnect);}
 watch(id:string,update:Listener['update'],lost:Listener['lost']):()=>void {
  this.options.check?.();
  const entry=this.entry(id);
  if(!entry.listeners?.size)entry.flushPreview?.();
  let displayed:SessionDetail|undefined;
  const listener:Listener={lost,update:(detail,ready)=>{
   if(detail!==displayed){displayed=detail;update(detail,ready);}
  }};
  // A switch can replay from memory without calling read(). Keep that entry hot.
  this.values.delete(id);this.values.set(id,entry);
  entry.listeners??=new Set();entry.listeners.add(listener);
  entry.stopReady??=this.options.onLiveReady?.(()=>this.connect(id,entry));
  if(entry.detail)listener.update(entry.detail,true);
  this.connect(id,entry);
  // Returning while the body socket is reopening should not start a competing
  // snapshot. Only a previously subscribed cursor gets the reconnect grace.
  if(entry.resumable&&entry.stopReady&&entry.reader.cursor&&!entry.stopLive&&!entry.flight&&!entry.reconnect)this.waitForLive(entry);
  return()=>{
   if(!entry.listeners?.delete(listener)||entry.listeners.size||this.values.get(id)!==entry)return;
   // Reuse the already authorized body stream. Never start a background read
   // or subscribe to an unvisited session just because the directory is busy.
   entry.flushPreview?.();
   if(!entry.stopLive||!isRunningSession(entry.detail)||!this.options.keepRunning?.(id))this.release(entry);
   this.prune();
  };
 }
 private entry(id:string){
  let entry=this.values.get(id);
  if(!entry){entry={reader:createSessionSyncReader(id,this.options.read,this.options.provider?.(id)),at:0,revision:0,bytes:0};this.values.set(id,entry);}
  return entry;
 }
 private recover(entry:Entry){
  clearTimeout(entry.reconnect);
  entry.reconnect=undefined;entry.recoverBy=undefined;entry.resumable=false;entry.at=0;
  for(const listener of entry.listeners??[])listener.lost();
 }
 private waitForLive(entry:Entry){
  clearTimeout(entry.reconnect);
  // Repeated switches or handshakes without an applied update share one budget.
  entry.recoverBy??=Date.now()+1200;
  entry.reconnect=setTimeout(()=>this.recover(entry),Math.max(0,entry.recoverBy-Date.now()));
 }
 private connect(id:string,entry:Entry){
  if(this.values.get(id)!==entry||!entry.listeners?.size||entry.stopLive||entry.flight||!entry.reader.cursor||!this.options.watch)return;
  try{this.options.check?.();}catch{return;}
  const generation=entry.liveGeneration=(entry.liveGeneration??0)+1;
  const current=()=>this.values.get(id)===entry&&entry.liveGeneration===generation;
  const reconcileBackground=()=>{
   if(entry.listeners?.size||!current())return;
   if(!isRunningSession(entry.detail)||!this.options.keepRunning?.(id))this.release(entry);
   this.prune();
  };
  const native=entry.base?.session.provider==='codex'?(entry.native??=new NativeBody(id)):undefined;
  let previous:NativeFrame|undefined,paint:number|undefined,deferred=false;
  const cancel=()=>{deferred=false;if(paint!==undefined)cancelAnimationFrame(paint);paint=undefined;};
  const publish=(notify=true)=>{
   cancel();
   if(!native||!entry.base)return;
   const next=native.project(entry.base);
   if(next===entry.detail)return;
   entry.detail=next;entry.at=Date.now();
   if(notify)for(const listener of entry.listeners??[])listener.update(next,true);
  };
  const flush=(notify=true)=>{
   if(paint===undefined&&!deferred)return;
   try{this.options.check?.();publish(notify);}catch{cancel();entry.native=undefined;}
  };
  const lost=(reason?:'disconnect')=>{
   if(!current())return;
   flush();
   entry.liveGeneration=generation+1;entry.stopLive?.();entry.stopLive=undefined;entry.at=0;entry.revision++;
   // An unmounted session has no recovery poll. Rejoin with its cursor on demand.
   if(!entry.listeners?.size){this.release(entry);return;}
   // A transport close preserves the applied cursor. A rejected delta needs an immediate read.
   if(reason==='disconnect'&&entry.reader.cursor&&entry.stopReady)this.waitForLive(entry);
   else this.recover(entry);
  };
  const stop=this.options.watch(id,entry.reader.cursor,response=>{
   if(!current())return;
   try{
    this.options.check?.();
    const base=entry.reader.apply(response);
    entry.recoverBy=undefined;entry.at=Date.now();previous=undefined;
    // A resumed cursor may be acknowledged without a new window. In particular
    // avoid rebuilding and serializing a large provisional answer on re-entry.
    const retained=retainedWindow(entry,base);
    if(retained){
     // A listener can subscribe before the first HTTP result is ready.
     // A new reply can begin before history acknowledges the previous
     // turn. Project its first deferred text before deciding to unsubscribe.
     if(paint!==undefined||(deferred&&!isRunningSession(retained)))publish();
     else for(const listener of entry.listeners??[])listener.update(retained,true);
     reconcileBackground();
     return;
    }
    cancel();entry.base=base;
    const detail=native?.project(base)??base;
    if(detail!==entry.detail){entry.detail=detail;entry.bytes=JSON.stringify(detail).length*2;entry.needsSave=true;}
    if(!isNativePreview(detail)&&entry.needsSave&&detail.latestTurn?.status!=='inProgress'){this.options.save?.(detail);entry.needsSave=false;}
    for(const listener of entry.listeners??[])listener.update(detail,true);
    reconcileBackground();
   }catch{lost();}
  },lost,native?{after:native.cursor,receive:frame=>{
   if(!current()||!entry.base)return;
   try{
    this.options.check?.();
    // Commit every offset now. Only a run of text for one item or byte
    // counters for one running command may share a render.
    const same=previous&&previous.turnId===frame.turnId&&previous.epoch===frame.epoch&&(
     frame.kind==='append'&&previous.kind==='append'&&previous.id===frame.id||
     frame.kind==='item'&&previous.kind==='item'&&frame.item.id===previous.item.id&&
     frame.item.kind==='commandExecution'&&previous.item.kind==='commandExecution'&&
     frame.item.activityStatus==='inProgress'&&previous.item.activityStatus==='inProgress');
    if(!native.receive(frame))return;
    entry.recoverBy=undefined;
    previous=frame;
    if(!entry.listeners?.size&&frame.kind!=='turn'&&frame.kind!=='reset'){
     // Keep offsets current without projecting or rendering hidden replies.
     deferred=true;
     if(frame.kind==='item'||frame.kind==='append')this.prune();
     return;
    }
    if(same&&typeof requestAnimationFrame==='function'){
     paint??=requestAnimationFrame(()=>{
      paint=undefined;
      if(!current())return;
      try{this.options.check?.();publish();}catch{entry.native=undefined;lost();}
     });
    }else publish();
    if(!entry.listeners?.size&&frame.kind==='reset')this.prune();
   }catch{flush();entry.native=undefined;lost();}
  }}:undefined);
  if(!current()){cancel();stop?.();return;}
  if(stop){
   clearTimeout(entry.reconnect);entry.reconnect=undefined;entry.resumable=true;
   entry.flushPreview=()=>flush(false);
   entry.stopLive=()=>{
    entry.flushPreview=undefined;
    // Keep the cached view aligned with its applied cursor on a selection
    // change. Removal and revocation must throw away pending work entirely.
    if(this.values.get(id)===entry)flush(false);else cancel();
    stop();
   };
  }
 }
 async read(id:string,signal:AbortSignal):Promise<SessionDetail>{
  signal.throwIfAborted();this.options.check?.();
  const entry=this.entry(id);
  if(!entry.listeners?.size)entry.flushPreview?.();
  // LRU is shared by project and embedded views, not reset on view changes.
  this.values.delete(id);this.values.set(id,entry);
  const deliver=(detail:SessionDetail)=>{
   if(!isNativePreview(detail)&&entry.needsSave&&entry.detail===detail){
    this.options.save?.(detail);entry.needsSave=false;
   }
   return detail;
  };
  if(entry.detail&&(entry.stopLive||entry.reconnect||Date.now()-entry.at<(this.options.freshMs??1500)))return deliver(entry.detail);
  if(!entry.flight||entry.flight.controller.signal.aborted){
   const controller=new AbortController(),subscribers=new Set<AbortSignal>(),current=entry,revision=entry.revision;
   const promise=current.reader.read(controller.signal).then(detail=>{
    controller.signal.throwIfAborted();this.options.check?.();
    if(this.values.get(id)!==current)throw new DOMException('Session removed','AbortError');
    const retained=retainedWindow(current,detail);
    current.base=detail;detail=retained??current.native?.project(detail)??detail;
    if(current.detail!==detail){current.detail=detail;current.needsSave=true;current.bytes=JSON.stringify(detail).length*2;}
    current.recoverBy=undefined;current.at=current.revision===revision?Date.now():0;return detail;
   }).finally(()=>{if(current.flight?.promise===promise)current.flight=undefined;this.connect(id,current);this.prune();});
   entry.flight={controller,subscribers,promise};
  }
  const flight=entry.flight;flight.subscribers.add(signal);
  return new Promise<SessionDetail>((resolve,reject)=>{
   const release=()=>{signal.removeEventListener('abort',abort);flight.subscribers.delete(signal);};
   const abort=()=>{release();if(!flight.subscribers.size)flight.controller.abort();reject(new DOMException('Read cancelled','AbortError'));};
   signal.addEventListener('abort',abort,{once:true});
   flight.promise.then(detail=>{release();if(signal.aborted)abort();else resolve(detail);},error=>{release();reject(error);});
  }).then(deliver);
 }
 private prune(){
  const size=(entry:Entry)=>entry.bytes+(entry.native?.textBytes??0);
  let bytes=0;for(const entry of this.values.values())bytes+=size(entry);
  // Within the same byte/entry limits retain recent active turns first.
  for(const active of [false,true]){
   for(const [id,entry] of this.values){
    if(this.values.size<=(this.options.maxEntries??32)&&bytes<=(this.options.maxBytes??12*1024*1024))return;
    if(entry.flight||entry.listeners?.size)continue;
    if(active!==isRunningSession(entry.detail))continue;
    bytes-=size(entry);this.remove(id);
   }
  }
 }
}
