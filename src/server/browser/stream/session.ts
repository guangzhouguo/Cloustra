import type {BrowserStreamRead,BrowserStreamScope,BrowserStreamPayload} from '../../../shared/browser-stream.js';
import {browserStreamControlSchema,encodeBrowserData,BROWSER_STREAM_LIMITS} from '../../../shared/browser-stream.js';
import {splitBinary} from '../../../shared/direct-binary-frames.js';
import {DailyPreviewAssembler} from '../../../shared/daily-chrome-preview-wire.js';

export interface BrowserStreamReader {currentScope?():BrowserStreamScope;read(afterRevision:number,cursor:number,version?:number):BrowserStreamRead;subscribe(fn:()=>void):()=>void;resource?(id:string):Iterable<Extract<import('../../../shared/daily-chrome-preview.js').DailyPreviewData,{kind:'resource'}>>}
export interface BrowserStreamWire {
 send(frame:Uint8Array,priority:'document'|'resource'):Promise<void>;
 bufferedBytes():number;onMessage(fn:(value:unknown)=>void):()=>void;onClose(fn:()=>void):()=>void;close(code?:number,reason?:string):void;
 reserve?(bytes:number):void;release?(bytes:number):void;
}
export interface BrowserStreamSource {open(scope:BrowserStreamScope,guard:()=>void):BrowserStreamReader}

/** Read-only continuous state. User actions keep their existing deduplicated
 * domain receipts and are never replayed by subscribing or resuming. */
export function bindBrowserStream(wire:BrowserStreamWire,source:BrowserStreamSource,isAuthorized:()=>boolean){
 let closed=false,subscriptionId='',scope:BrowserStreamScope|undefined,reader:BrowserStreamReader|undefined,offSource=()=>{},offMessage=()=>{},offClose=()=>{};
 let pumping=false,dirty=false,afterRevision=0,cursor=0,version:number|undefined,seq=0,sentBytes=0,ackedBytes=0,lastState='',resume:()=>void=()=>{};
 const fragments=new DailyPreviewAssembler();let reserved=0;
 const haveHashes=new Set<string>(),wanted=new Set<string>();
 const authorized=()=>{try{return isAuthorized();}catch{return false;}};
 const stop=()=>{if(closed)return;closed=true;clearInterval(timer);offSource();offMessage();offClose();fragments.clear();resume();wire.release?.(reserved);reserved=0;};
 const guard=()=>{if(closed)throw new DOMException('Stream closed','AbortError');if(!authorized()){wire.close(4001,'Access expired');stop();throw Error('Access expired');}};
 const send=async(payload:BrowserStreamPayload)=>{
  guard();if(!scope)return;const packet=encodeBrowserData({type:'browser.data',subscriptionId,seq:++seq,scope,payload});
  wire.reserve?.(packet.length);reserved+=packet.length;
  const resource=payload.kind==='preview'&&payload.event.kind==='resource';
  try{for(const frame of splitBinary('browser',seq*2+(resource?1:0),packet,BROWSER_STREAM_LIMITS.frameBytes)){
    while(!closed&&(sentBytes-ackedBytes+frame.length>BROWSER_STREAM_LIMITS.windowBytes||wire.bufferedBytes()>BROWSER_STREAM_LIMITS.windowBytes)){
     guard();await new Promise<void>(r=>{resume=r;const timer=setTimeout(r,25);timer.unref?.();});
    }
    guard();sentBytes+=frame.length;await wire.send(frame,payload.kind==='preview'&&payload.event.kind==='resource'?'resource':'document');
   }}finally{if(!closed){reserved-=packet.length;wire.release?.(packet.length);}}
 };
 const pump=async()=>{
  if(pumping||!reader||closed)return;pumping=true;
  try{while(dirty&&!closed){dirty=false;guard();const value=reader.read(afterRevision,cursor,version);
    if(!scope||value.scope.tabId!==scope.tabId||value.scope.leaseId!==scope.leaseId)throw Object.assign(Error('Browser ownership changed'),{status:409});
    if(value.scope.documentId!==scope.documentId){scope=value.scope;afterRevision=0;cursor=0;version=undefined;fragments.clear();wanted.clear();lastState='';await send({kind:'navigation',tabs:value.tabs});dirty=true;continue;}
    if(value.snapshot){await send({kind:'snapshot',version:value.version,snapshot:value.snapshot});afterRevision=value.snapshot.revision;version=value.version;}
    else if(value.changes.length){await send({kind:'delta',version:value.version,changes:value.changes});afterRevision=value.changes.at(-1)!.revision;}
    const state=JSON.stringify(value.tabs);if(lastState!==state){await send({kind:'state',tabs:value.tabs});lastState=state;}
    if(value.preview.reset)fragments.clear();
    for(const [index,item] of value.preview.events.entries()){if(reader.currentScope&&reader.currentScope().documentId!==scope.documentId){dirty=true;break;}const event=fragments.read(item);if(!event)continue;const at=value.preview.cursor-value.preview.events.length+index+1;
     if(event.kind==='resource'&&event.sha256&&haveHashes.has(event.sha256)){
      if(event.offset+event.data.length/4*3-(event.data.endsWith('==')?2:event.data.endsWith('=')?1:0)>=event.size){const {kind,data,offset,...resource}=event;await send({kind:'resource-ref',cursor:at,resource:{...resource,sha256:event.sha256}});}
     }else await send({kind:'preview',cursor:at,event});
    }
    cursor=value.preview.cursor;if(value.preview.more)dirty=true;
    for(const id of wanted){wanted.delete(id);guard();try{let found=false;for(const event of reader.resource?.(id)??[]){found=true;if(reader.currentScope&&reader.currentScope().documentId!==scope.documentId){dirty=true;break;}await send({kind:'preview',cursor,event});}if(!found)await send({kind:'resource-missing',id});}catch(error){if((error as {status?:number}).status===409&&reader.currentScope&&reader.currentScope().documentId!==scope.documentId){dirty=true;break;}throw error;}}
   }}catch(error){if(!closed){const status=(error as {status?:number}).status??502;try{await send({kind:'error',status,message:status===409?'网页已更新，请读取新页面。':'页面数据连接需要恢复。'});}catch{/* Auth/transport already closed. */}wire.close(status===409?4009:1013,'Browser stream ended');stop();}}
  finally{pumping=false;}
 };
 const wake=()=>{dirty=true;void pump();};
 const timer=setInterval(()=>{if(!closed&&!authorized()){wire.close(4001,'Access expired');stop();}},1000);timer.unref();
 offClose=wire.onClose(stop);
 offMessage=wire.onMessage(raw=>{
  if(closed||typeof(raw as any)?.type!=='string'||!(raw as any).type.startsWith('browser.'))return;
  try{guard();const message=browserStreamControlSchema.parse(raw);
   if(message.type==='browser.subscribe'){
    if(subscriptionId)throw Error('Already subscribed');subscriptionId=message.subscriptionId;scope=message.scope;afterRevision=message.afterRevision;cursor=message.cursor;version=message.version;
    for(const hash of message.haveHashes??[])haveHashes.add(hash);reader=source.open(scope,guard);offSource=reader.subscribe(wake);wake();return;
   }
   if(message.subscriptionId!==subscriptionId)throw Error('Wrong browser subscription');
   if(message.type==='browser.close'){wire.close(1000,'Browser closed');stop();return;}
   if(message.type==='browser.cached'){haveHashes.delete(message.sha256);haveHashes.add(message.sha256);while(haveHashes.size>256)haveHashes.delete(haveHashes.values().next().value!);return;}
   if(message.type==='browser.resource'){if(wanted.size>=8)throw Error('Resource requests exceeded');wanted.add(message.id);wake();return;}
   if(message.bytes<ackedBytes||message.bytes>sentBytes)throw Error('Browser acknowledgement');ackedBytes=message.bytes;resume();
  }catch(error){if(!closed){const status=(error as {status?:number}).status;wire.close(status===403?4001:status===409?4009:status===410?4010:status&&status>=500?1013:1008,'Browser subscription changed');stop();}}
 });return stop;
}
