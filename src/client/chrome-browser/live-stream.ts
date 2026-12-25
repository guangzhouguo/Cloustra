import {BinaryAssembler,decodeBinaryFrame} from '../../shared/direct-binary-frames';
import {DirectBufferBudget} from '../../shared/direct-frames';
import {BROWSER_STREAM_LIMITS,decodeBrowserData,type BrowserStreamData,type BrowserStreamScope} from '../../shared/browser-stream';
import {openRemoteBrowserSocket} from '../remote-transport';
import type {BrowserDataSocket} from '../remote-transport-types';
import {BrowserAssetCache} from './asset-cache';
import {BrowserResourceVerifier,verifiedBrowserChunks,type VerifiedBrowserResource} from './resource-integrity';
import type {BrowserResourceReference} from '../../shared/browser-stream';
type BrowserStreamCache=Pick<BrowserAssetCache,'hashes'|'remember'|'readVerified'|'dispose'>;
import {captureAccessCheck} from '../api';

export interface BrowserStreamMetrics {transport:string;frames:number;bytes:number;packets:number;resourceBytes:number;cachedBytes:number;cacheMisses:number}
export function readBrowserStream(scope:BrowserStreamScope,resume:{afterRevision:number;cursor:number;version?:number},handlers:{onData(value:BrowserStreamData):void;onMetrics?(value:BrowserStreamMetrics):void},signal:AbortSignal,open:()=>BrowserDataSocket=openRemoteBrowserSocket,options:{cache?:BrowserStreamCache|null}={}):Promise<void>{
 signal.throwIfAborted();const socket=open(),subscriptionId=crypto.randomUUID(),budget=new DirectBufferBudget(BROWSER_STREAM_LIMITS.queuedBytes),documents=new BinaryAssembler(budget,2,BROWSER_STREAM_LIMITS.packetBytes+12),resources=new BinaryAssembler(budget,2,BROWSER_STREAM_LIMITS.packetBytes+12);
 const metrics:BrowserStreamMetrics={transport:(socket as BrowserDataSocket&{transport?:string}).transport??'test',frames:0,bytes:0,packets:0,resourceBytes:0,cachedBytes:0,cacheMisses:0};
 const completed=[0,0],pending=new Map<number,Uint8Array>(),assets=options.cache===null?undefined:options.cache??(typeof window!=='undefined'?new BrowserAssetCache(captureAccessCheck(signal)):undefined),verifier=new BrowserResourceVerifier();let receiverScope=scope,last=0,ended=false,opened=false,charged=0,applying=false;
 return new Promise<void>((resolve,reject)=>{
  let diskReadable=true;const cacheTimers=new Set<ReturnType<typeof setTimeout>>();
  const optionalRead=<T>(work:Promise<T>,ms:number):Promise<T|undefined>=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>{cacheTimers.delete(timer);diskReadable=false;resolve(undefined);},ms);cacheTimers.add(timer);void work.then(value=>{clearTimeout(timer);cacheTimers.delete(timer);resolve(value);},error=>{clearTimeout(timer);cacheTimers.delete(timer);reject(error);});});
  const close=(error?:unknown)=>{if(ended)return;ended=true;clearTimeout(timer);for(const timer of cacheTimers)clearTimeout(timer);cacheTimers.clear();signal.removeEventListener('abort',abort);assets?.dispose();documents.clear();resources.clear();verifier.reset();hostQueue=[];hostActive.clear();lookups=[];budget.release(charged);charged=0;pending.clear();socket.onmessage=socket.onopen=socket.onerror=socket.onclose=null;socket.close();error?reject(error):resolve();};
  const abort=()=>close(),timer=setTimeout(()=>close(Object.assign(Error('浏览器数据连接未就绪，请重新连接。'),{status:504})),10000);
  const ack=()=>socket.send(JSON.stringify({type:'browser.ack',subscriptionId,bytes:metrics.bytes}));
  const ready=()=>{if(opened||ended)return;opened=true;void (async()=>{const haveHashes=(assets?await optionalRead(assets.hashes(),50)??[]:[]).slice(-BROWSER_STREAM_LIMITS.cacheHashes);if(!ended)socket.send(JSON.stringify({type:'browser.subscribe',subscriptionId,scope,...resume,...(haveHashes.length?{haveHashes}:{})}));})().catch(close);};
  let hostQueue:string[]=[],lookups:Array<{data:BrowserStreamData;reference:BrowserResourceReference;cursor:number}>=[],lookupActive=0;const hostActive=new Set<string>();
  const drainHost=()=>{while(!ended&&hostActive.size<8&&hostQueue.length){const id=hostQueue.shift()!;hostActive.add(id);socket.send(JSON.stringify({type:'browser.resource',subscriptionId,id}));}};
  const requestResource=(id:string)=>{if(hostActive.has(id)||hostQueue.includes(id))return;if(hostQueue.length>=1024)throw Error('Browser resource request budget');hostQueue.push(id);drainHost();};
  const resourceDone=(id:string)=>{hostActive.delete(id);drainHost();};
  const current=(data:BrowserStreamData)=>!ended&&data.scope.documentId===receiverScope.documentId;
  const displayResource=(data:BrowserStreamData,cursor:number,value:VerifiedBrowserResource)=>{if(!current(data))return;for(const event of verifiedBrowserChunks(value))handlers.onData({...data,payload:{kind:'preview',cursor,event}});};
  const drainLookups=()=>{while(!ended&&lookupActive<2&&lookups.length){const job=lookups.shift()!;lookupActive++;void(async()=>{const value=assets&&diskReadable?await optionalRead(assets.readVerified(job.reference),100):undefined;if(!current(job.data))return;if(value){metrics.cachedBytes+=job.reference.size;displayResource(job.data,job.cursor,value);}else{metrics.cacheMisses++;requestResource(job.reference.id);}handlers.onMetrics?.({...metrics});})().catch(error=>{if(!signal.aborted)close(error);}).finally(()=>{lookupActive--;drainLookups();});}};
  const lookup=(data:BrowserStreamData,reference:BrowserResourceReference,cursor:number)=>{if(lookups.length>=1024)throw Error('Browser resource lookup budget');lookups.push({data,reference,cursor});drainLookups();};
  const apply=async()=>{
   if(applying||ended)return;applying=true;
   try{while(!ended&&pending.has(last+1)){
    const bytes=pending.get(last+1)!;pending.delete(last+1);charged-=bytes.length;budget.release(bytes.length);const decoded=decodeBrowserData(bytes);last++;
    if(decoded.seq!==last)throw Error('Browser sequence mismatch');
    if(decoded.subscriptionId!==subscriptionId||decoded.scope.tabId!==receiverScope.tabId||decoded.scope.leaseId!==receiverScope.leaseId)continue;
    if(decoded.payload.kind==='navigation'){receiverScope=decoded.scope;verifier.reset();hostQueue=[];hostActive.clear();lookups=[];}
    else if(decoded.scope.documentId!==receiverScope.documentId)continue;
    clearTimeout(timer);metrics.packets++;
    if(decoded.payload.kind==='resource-ref')lookup(decoded,decoded.payload.resource,decoded.payload.cursor);
    else if(decoded.payload.kind==='resource-missing')resourceDone(decoded.payload.id);
    else if(decoded.payload.kind==='preview'&&decoded.payload.event.kind==='resource'){
     const event=decoded.payload.event,data=event.data;metrics.resourceBytes+=data.length/4*3-(data.endsWith('==')?2:data.endsWith('=')?1:0);const value=verifier.accept(event);
     if(value){displayResource(decoded,decoded.payload.cursor,value);resourceDone(event.id);void assets?.remember(value).then(cached=>{if(cached&&current(decoded)&&value.resource.sha256)socket.send(JSON.stringify({type:'browser.cached',subscriptionId,sha256:value.resource.sha256}));}).catch(error=>{if(!ended&&!signal.aborted)close(error);});}
    }else{
     handlers.onData(decoded);if(decoded.payload.kind==='snapshot'&&decoded.payload.snapshot.asset){const {kind,...reference}=decoded.payload.snapshot.asset;lookup(decoded,reference,0);}
    }
    if(ended)return;handlers.onMetrics?.({...metrics});if(decoded.payload.kind==='error')throw Object.assign(Error(decoded.payload.message),{status:decoded.payload.status});
   }}catch(error){if(signal.aborted)close();else close(error);}finally{applying=false;}
  };
  signal.addEventListener('abort',abort,{once:true});socket.onopen=ready;
  socket.onmessage=({data})=>{if(ended||typeof data==='string')return;
   try{
    signal.throwIfAborted();const frame=decodeBinaryFrame(data),lane=frame.streamId%2;if(frame.kind!=='browser')throw Error('Invalid browser frame');metrics.frames++;metrics.bytes+=data.length;
    if(frame.streamId<=completed[lane]){ack();return;}
    const value=(lane?resources:documents).accept(data);ack();if(!value)return;completed[lane]=value.streamId;
    const seq=Math.floor(value.streamId/2);if(seq<=last)return;if(pending.has(seq))return;budget.reserve(value.bytes.length);charged+=value.bytes.length;pending.set(seq,value.bytes);
    void apply();
   }catch(error){if(signal.aborted)close();else close(error);}
  };
  socket.onerror=()=>close(Object.assign(Error('浏览器数据连接已中断。'),{status:502}));
  socket.onclose=({code})=>close(signal.aborted?undefined:Object.assign(Error(code===4009?'网页已更新。':'浏览器数据连接已断开。'),{status:code===4009?409:code===4001?403:code===4010?410:502}));
  if(socket.readyState===1)queueMicrotask(ready);if(signal.aborted)abort();
 });
}
