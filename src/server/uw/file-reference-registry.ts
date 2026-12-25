import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import type {FileOutputCursor} from '../adapters/codex.js';
import type {CodexReadSource} from '../adapters/codex-history-reader.js';
import type {SessionDetail} from '../../shared/types.js';
import type {UwDocuments} from './documents.js';
import {FileLibrary} from './file-library.js';
import {atomicHistoryJson} from './document-history.js';
interface Checkpoint {version:1;threadId:string;backfilled:boolean;cursor?:FileOutputCursor;deliveries?:FileOutputCursor|'complete'}
interface Options {directory:string;documents:UwDocuments;source:Pick<CodexReadSource,'read'|'fileThreads'|'fileOutputs'>;onChange:(threadId:string)=>void;enabled?:()=>boolean;provenance?:(path:string)=>Promise<string[]>}
/** Ingest producer events in the background. Catalogue reads never start ingestion. */
export class FileReferenceRegistry {
 private library:FileLibrary;
 private pending=new Set<string>();private dirty=new Set<string>();private stamps=new Map<string,string>();
 private worker:Promise<void>|undefined;private active:string|undefined;private closed=false;
 private documentsWorker:Promise<void>|undefined;private documentsDirty=false;
 private scanWorker:Promise<void>|undefined;
 private scanTimer:ReturnType<typeof setTimeout>|undefined;private interval:ReturnType<typeof setInterval>|undefined;
 constructor(private options:Options){this.library=new FileLibrary(options.documents,undefined,options.directory,false,options.provenance);}
 async observe(detail:SessionDetail){if(this.closed||this.options.enabled?.()===false||detail.session.provider!=='codex'||detail.session.archived)return;const result=await this.library.observe(detail);if(result.changed)this.options.onChange(detail.session.id);this.notify(detail.session.id);}
 start(){if(this.interval||this.closed)return;this.scan();this.interval=setInterval(()=>this.scan(),5000);this.interval.unref();}
 notify(threadId?:string){
  if(this.closed)return;
  if(threadId&&/^[0-9a-f-]{36}$/i.test(threadId)){if(this.active===threadId)this.dirty.add(threadId);else this.pending.add(threadId);this.drain();return;}
  if(!this.scanTimer){this.scanTimer=setTimeout(()=>{this.scanTimer=undefined;this.scan();},250);this.scanTimer.unref();}
 }
 notifyDocuments(threadId?:string){
  if(this.closed)return;if(threadId){this.notify(threadId);return;}
  this.documentsDirty=true;
  this.documentsWorker??=(async()=>{while(this.documentsDirty&&!this.closed){this.documentsDirty=false;const [saved,admitted]=await Promise.all([this.options.documents.library(),this.options.documents.sessionSources(undefined,{background:true})]);for(const owner of new Set([...saved,...admitted].map(file=>file.threadId)))this.notify(owner);}})().catch(()=>{}).finally(()=>{this.documentsWorker=undefined;});
 }
 private scan(){
  if(this.closed||this.scanWorker||this.options.enabled?.()===false)return;
  this.scanWorker=(async()=>{try{const threads=await this.options.source.fileThreads();if(this.closed)return;for(const {id,stamp} of threads)if(this.stamps.get(id)!==stamp){this.stamps.set(id,stamp);this.notify(id);}const present=new Set(threads.map(row=>row.id));for(const id of this.stamps.keys())if(!present.has(id))this.stamps.delete(id);this.drain();}catch{/* Keep previously registered metadata if the producer is temporarily unavailable. */}})().finally(()=>{this.scanWorker=undefined;});
 }
 private drain(){
  if(this.worker||this.closed||this.options.enabled?.()===false)return;
  this.worker=(async()=>{while(this.pending.size&&!this.closed&&this.options.enabled?.()!==false){const id=this.pending.values().next().value!;this.pending.delete(id);this.active=id;try{await this.consume(id);}catch{console.warn('Session file registration will retry after the next producer change.');this.stamps.delete(id);}finally{this.active=undefined;if(this.dirty.delete(id))this.pending.add(id);}await new Promise<void>(done=>setImmediate(done));}})().finally(()=>{this.worker=undefined;if(this.pending.size&&!this.closed)this.drain();});
 }
 private async checkpoint(threadId:string):Promise<Checkpoint>{
  try{const value=JSON.parse(await readFile(join(this.options.directory,threadId+'.cursor.json'),'utf8'));if(value.version!==1||value.threadId!==threadId||typeof value.backfilled!=='boolean')throw Error('Invalid file cursor');return value;}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return {version:1,threadId,backfilled:false};throw error;}
 }
 private async consume(threadId:string){
  const detail=await this.options.source.read(threadId,1,{metadataOnly:true});if(detail.session.archived||detail.session.id!==threadId||detail.session.provider!=='codex')return;
  const state=await this.checkpoint(threadId),path=join(this.options.directory,threadId+'.cursor.json');
  if(!state.cursor)state.deliveries='complete'; // Normal ingestion will cover every producer event.
  if(await this.library.enrichRegistered(threadId))this.options.onChange(threadId);
  if(!state.backfilled){const historical=await this.options.source.read(threadId,200,{fileReferences:true});if(historical.session.id!==threadId)throw Error('Mismatched registration source');const result=await this.library.observe(historical,[],true);state.backfilled=true;await atomicHistoryJson(path,state);if(result.changed)this.options.onChange(threadId);}
  let live=true;
  for(let n=0;n<5&&!this.closed&&this.options.enabled?.()!==false;n++){
   // A pre-delivery cursor needs one pass over old output links. Keep the live
   // cursor ahead of that work, with the same bounded batches and retry policy.
   if(!live){
    if(state.deliveries==='complete')return;
    const batch=await this.options.source.fileOutputs(threadId,state.deliveries,'delivery-links');
    const changed=await this.library.backfillDeliveries({session:detail.session,items:batch.items});
    state.deliveries=batch.more&&batch.cursor&&JSON.stringify(batch.cursor)!==JSON.stringify(state.deliveries)?batch.cursor:'complete';
    await atomicHistoryJson(path,state);if(changed)this.options.onChange(threadId);
    continue;
   }
   const batch=await this.options.source.fileOutputs(threadId,state.cursor);
   if(!batch.cursor||JSON.stringify(batch.cursor)===JSON.stringify(state.cursor)){live=false;continue;}
   const result=await this.library.observe({session:detail.session,items:batch.items},batch.paths);state.cursor=batch.cursor;
   await atomicHistoryJson(path,state);if(result.changed||result.hasReferences)this.options.onChange(threadId);
   live=batch.more;if(live)await new Promise<void>(done=>setImmediate(done));
  }
  if(live||state.deliveries!=='complete')this.pending.add(threadId);
 }
 async settled(){while(this.worker||this.documentsWorker||this.scanWorker)await Promise.all([this.worker,this.documentsWorker,this.scanWorker]);}
 async close(){this.closed=true;clearTimeout(this.scanTimer);clearInterval(this.interval);this.pending.clear();await Promise.all([this.worker,this.documentsWorker,this.scanWorker]);}
}
