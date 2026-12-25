import {Worker} from 'node:worker_threads';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import type {CodexAdapter} from './codex.js';

export type CodexHistoryPriority='interactive'|'background';
type Method=keyof CodexAdapter;
type Args<M extends Method>=Parameters<CodexAdapter[M]>;
type Result<M extends Method>=Awaited<ReturnType<CodexAdapter[M]>>;
export type CodexReadSource=Omit<CodexAdapter,'fileThreads'|'fileOutputs'|'changedThreads'> & {
 fileThreads():Result<'fileThreads'>|Promise<Result<'fileThreads'>>;
 fileOutputs(...args:Args<'fileOutputs'>):Result<'fileOutputs'>|Promise<Result<'fileOutputs'>>;
};
interface Pending {resolve:(value:unknown)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}
/** All native-history SQLite/JSON work stays off the host's heartbeats and RPC
 * thread, including notification checks, file ingestion and receipt reads.
 * Only overlapping identical reads coalesce; completed reads are never cached. */
export class CodexHistoryReader {
 private worker:Worker|null=null;
 private pending=new Map<number,Pending>();
 private flights=new Map<string,Promise<unknown>>();
 private sequence=0;
 private closed=false;
 private availableValue=false;
 private availabilityChecked=0;
 private background:CodexHistoryReader|null=null;
 private directory:CodexHistoryReader|null=null;
 private metadata:CodexHistoryReader|null=null;
 private questions:CodexHistoryReader|null=null;
 private previews:CodexHistoryReader|null=null;
 // At most one outstanding transcript per worker. Timers start on dispatch,
 // so a stalled worker cannot expire queued jobs or a different session's read.
 private transcripts:{reader:CodexHistoryReader;thread?:string;display?:boolean}[]=[];
 private waiting:{thread:string;display:boolean;detach:()=>void;run:(reader:CodexHistoryReader)=>Promise<void>;reject:(error:Error)=>void}[]=[];
 private dispatch(){
  if(this.closed)return;
  while(this.waiting.length){
   // Keep one slot free for display reads. Earlier pages can run alongside
   // the live tail of the same thread, never ahead of a queued switch.
   const eligible=(job:typeof this.waiting[number])=>!this.transcripts.some(slot=>slot.thread===job.thread&&slot.display===job.display);
   let index=this.waiting.findIndex(job=>job.display&&eligible(job));
   if(index<0&&this.transcripts.filter(slot=>slot.thread!==undefined&&!slot.display).length<2)
    index=this.waiting.findIndex(job=>!job.display&&eligible(job));
   if(index<0)return;
   let slot=this.transcripts.find(slot=>slot.thread===undefined);
   if(!slot){
    if(this.transcripts.length>=3)return;
    slot={reader:new CodexHistoryReader(this.options,'transcript')};
    this.transcripts.push(slot);
   }
   const [job]=this.waiting.splice(index,1);
   job.detach();
   slot.thread=job.thread;slot.display=job.display;
   void job.run(slot.reader).finally(()=>{slot.thread=undefined;this.dispatch()});
  }
 }
 constructor(private options:{codexHome?:string}={},private lane:'foreground'|'background'|'directory'|'metadata'|'questions'|'previews'|'transcript'='foreground'){}
 private start():Worker {
  if(this.worker)return this.worker;
  const js=new URL('./codex-history-worker.js',import.meta.url);
  const entry=existsSync(js)?js:new URL('./codex-history-worker.ts',import.meta.url);
  const worker=new Worker(entry,{workerData:{codexHome:this.options.codexHome??join(homedir(),'.codex')},execArgv:entry.pathname.endsWith('.ts')?['--import','tsx']:[]});
  this.worker=worker;
  worker.on('message',(message:{id:number;value?:unknown;error?:string;status?:number})=>{
   if(this.worker!==worker)return;
   const item=this.pending.get(message.id);if(!item)return;
   this.pending.delete(message.id);clearTimeout(item.timer);
   if(Object.hasOwn(message,'value'))item.resolve(message.value);
   else item.reject(Object.assign(Error(message.error??'本地历史暂不可读取。'),{status:message.status??503}));
   if(!this.pending.size)worker.unref();
  });
  worker.on('error',()=>this.fail(worker));
  worker.on('exit',()=>this.fail(worker));
  return worker;
 }
 private fail(worker:Worker){
  if(this.worker!==worker)return;
  this.worker=null;
  for(const item of this.pending.values()){clearTimeout(item.timer);item.reject(Error('历史问题读取暂未完成，稍后自动重试。'));}
  this.pending.clear();void worker.terminate();
 }
 private request<M extends Method>(method:M,args:Args<M>,signal?:AbortSignal):Promise<Result<M>>{
  if(signal?.aborted)return Promise.reject(signal.reason);
  if(this.closed)return Promise.reject(Error('历史读取已关闭。'));
  // Directory scans can involve hundreds of sessions. Keep foreground receipt
  // and turn-status lookups independent, including when a list worker restarts.
  if(this.lane==='foreground'&&method==='list'){
   this.directory??=new CodexHistoryReader(this.options,'directory');
   return this.directory.request(method,args);
  }
  // Settings and uploads only need the current indexed thread row. A slow
  // history scan (or its worker restarting) must not interrupt this point read.
  if(this.lane==='foreground'&&method==='read'&&(args as Args<'read'>)[2]?.metadataOnly){
   this.metadata??=new CodexHistoryReader(this.options,'metadata');
   return this.metadata.request(method,args);
  }
  // A visible document should survive a timeout or restart of the bulk indexer.
  if(this.lane==='foreground'&&method==='read'&&(args as Args<'read'>)[2]?.fileReferences==='visible-window'){
   this.previews??=new CodexHistoryReader(this.options,'previews');
   return this.previews.request(method,args);
  }
  // Keep file indexing and polling independent of interactive history reads.
  if(this.lane==='foreground'&&(['changedThreads','fileThreads','fileOutputs','readNotificationState','readInteractionHistory'].includes(method)
    ||method==='read'&&(args as Args<'read'>)[2]?.fileReferences)){
   this.background??=new CodexHistoryReader(this.options,'background');
   return this.background.request(method,args);
  }
  // Cancellable reads are already coalesced in shareSessionReads. Do not
  // let one consumer cancel an independent caller's queue entry.
  const key=signal?'display:'+ ++this.sequence:JSON.stringify([method,args]);
  const previous=this.flights.get(key);if(previous)return previous as Promise<Result<M>>;
  const work=new Promise<unknown>((resolve,reject)=>{
   if(this.lane==='foreground'&&['read','readHistoryPage','searchHistoryPage','readTurn','readWorkerTurn'].includes(method)){
    const display=method==='read'&&(args as Args<'read'>)[2]?.recent===true;
    const job={
     thread:String(args[0]),display,reject,
     detach:()=>signal?.removeEventListener('abort',cancel),
     run:async(reader:CodexHistoryReader)=>{
      try{resolve(await reader.request(method,args))}catch(error){reject(error)}
     }
    };
    const cancel=()=>{
     const index=this.waiting.indexOf(job);
     if(index<0)return;
     this.waiting.splice(index,1);
     reject(signal?.reason);
    };
    signal?.addEventListener('abort',cancel,{once:true});
    this.waiting.push(job);
    this.dispatch();
    return;
   }
   const worker=this.start(),request=++this.sequence;worker.ref();
   const timer=setTimeout(()=>this.fail(worker),30000);
   this.pending.set(request,{resolve,reject,timer});
   try{worker.postMessage({id:request,method,args});}catch{this.fail(worker);}
  }).finally(()=>{if(this.flights.get(key)===work)this.flights.delete(key);});
  this.flights.set(key,work);return work as Promise<Result<M>>;
 }
 // Applications has a synchronous status contract. Keep a worker-observed
 // availability snapshot here, never open SQLite while constructing that UI.
 available(){if(!this.closed&&Date.now()-this.availabilityChecked>5000)void this.refreshAvailability().catch(()=>{});return this.availableValue;}
 async refreshAvailability(){this.availabilityChecked=Date.now();this.availableValue=await this.request('available',[]);return this.availableValue;}
 list(...args:Args<'list'>){return this.request('list',args);}
 changedThreads(...args:Args<'changedThreads'>){return this.request('changedThreads',args);}
 readRecent(id:string,limit:number,signal?:AbortSignal){
  return this.request('read',[id,limit,{recent:true}],signal);
 }
 read(...args:Args<'read'>){return this.request('read',args);}
 readNotificationState(...args:Args<'readNotificationState'>){return this.request('readNotificationState',args);}
 readHistoryPage(...args:Args<'readHistoryPage'>){return this.request('readHistoryPage',args);}
 searchHistoryPage(...args:Args<'searchHistoryPage'>){return this.request('searchHistoryPage',args);}
 readInteractionHistory(id:string,priority:CodexHistoryPriority='interactive'){
  // User choices must still reach the original question if an unrelated file
  // scan times out. Catalog counters use the existing background worker.
  if(!this.closed&&this.lane==='foreground'&&priority==='interactive'){
   this.questions??=new CodexHistoryReader(this.options,'questions');
   return this.questions.request('readInteractionHistory',[id]);
  }
  return this.request('readInteractionHistory',[id]);
 }
 readReceipt(...args:Args<'readReceipt'>){return this.request('readReceipt',args);}
 readTurnStatus(...args:Args<'readTurnStatus'>){return this.request('readTurnStatus',args);}
 readWorkerTurn(...args:Args<'readWorkerTurn'>){return this.request('readWorkerTurn',args);}
 readTurn(...args:Args<'readTurn'>){return this.request('readTurn',args);}
 fileThreads(...args:Args<'fileThreads'>){return this.request('fileThreads',args);}
 fileOutputs(...args:Args<'fileOutputs'>){return this.request('fileOutputs',args);}
 async close(){
  this.closed=true;
  for(const job of this.waiting.splice(0)){job.detach();job.reject(Error('历史读取已关闭。'));}
  const worker=this.worker;if(worker)this.fail(worker);
  await Promise.all([worker?.terminate(),this.background?.close(),this.directory?.close(),this.metadata?.close(),this.questions?.close(),this.previews?.close(),
   ...this.transcripts.map(slot=>slot.reader.close())]);
 }
}
