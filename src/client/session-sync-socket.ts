import type {RemoteCall,RemoteJsonResult} from '../shared/remote/contracts';
import {sessionSyncTimeoutMs,SYNC_REQUEST_BYTES,SYNC_RESULT_BYTES,syncTransportSchema,syncReadSchema,syncChunkSchema,syncResultSchema,supportsSessionSync} from '../shared/session-sync-socket';
interface Pending {operation:string;parts:string[];bytes:number;resolve:(value:RemoteJsonResult)=>void;reject:(error:Error)=>void;clear:()=>void}
interface Connection {socket:WebSocket;operations:Set<string>;check:()=>void;pending:Map<string,Pending>;detach:()=>void;bytes:number;files:boolean}
let connection:Connection|undefined;
const lost=(canRefresh=false)=>Object.assign(Error('同步连接暂时中断，恢复后会自动补齐。'),{code:'SYNC_CONNECTION_LOST',canRefresh});
export function interruptedSyncRead(error:unknown):boolean {return error instanceof Error&&'canRefresh' in error&&error.canRefresh===true;}
/** This adapter shares the service watcher's connection and never reconnects or replays. */
export function attachSessionSyncSocket(socket:WebSocket,check:()=>void,onReady?:()=>void):()=>void {
 connection?.detach();const current:Connection={socket,check,operations:new Set(),pending:new Map(),detach,bytes:0,files:false};connection=current;
 function closed(event:CloseEvent){finish([1000,1001,1006].includes(event.code));}
 function detach(){finish(true);}
 function finish(canRefresh:boolean){
  current.operations.clear();current.files=false;if(connection===current)connection=undefined;
  socket.removeEventListener('message',receive);socket.removeEventListener('close',closed);
  for(const item of current.pending.values()){item.clear();item.reject(lost(canRefresh));}current.pending.clear();current.bytes=0;
 }
 function receive(event:MessageEvent){
  let raw:unknown;try{raw=JSON.parse(String(event.data));}catch{return;}
  try{
   check();const capability=syncTransportSchema.safeParse(raw);
   if(capability.success){current.operations=new Set(capability.data.operations);current.files=capability.data.files===true;onReady?.();return;}
   if(!raw||typeof raw!=='object'||!('type'in raw)||raw.type!=='sync.result')return;
   const id='id'in raw&&typeof raw.id==='string'?raw.id:'',item=current.pending.get(id);if(!item)return;
   const parsed=syncChunkSchema.safeParse(raw);
   if(!parsed.success||parsed.data.operation!==item.operation||parsed.data.index!==item.parts.length)throw Error('Invalid sync chunk');
   const chunk=parsed.data,bytes=new TextEncoder().encode(chunk.data).byteLength;
   item.bytes+=bytes;current.bytes+=bytes;
   if(item.bytes>SYNC_RESULT_BYTES||current.bytes>2*SYNC_RESULT_BYTES)throw Error('Sync result too large');
   item.parts.push(chunk.data);
   if(chunk.done){const result=syncResultSchema.parse(JSON.parse(item.parts.join('')));current.pending.delete(id);current.bytes-=item.bytes;item.clear();item.resolve({status:result.status,body:result.body});}
  }catch{socket.close(1008,'Invalid sync response');finish(false);}
 }
 socket.addEventListener('message',receive);socket.addEventListener('close',closed);return detach;
}
export function sessionSyncSocketReady():boolean {const current=connection;if(!current?.operations.size||current.socket.readyState!==1)return false;try{current.check();return true;}catch{return false;}}
/** Undefined means nothing was dispatched; callers may then use their original HTTPS path. */
export function tryReadSessionSocket(call:RemoteCall,csrfToken:string,signal?:AbortSignal):Promise<RemoteJsonResult>|undefined {
 if(!sessionSyncSocketReady()||!supportsSessionSync(call))return;
 const current=connection!;if(!current.operations.has(call.operation))return;
 signal?.throwIfAborted();current.check();
 const parsed=syncReadSchema.safeParse({type:'sync.read',id:crypto.randomUUID(),call,csrfToken});if(!parsed.success)return;
 const frame=parsed.data,payload=JSON.stringify(frame);
 if(new TextEncoder().encode(payload).byteLength>SYNC_REQUEST_BYTES||current.socket.bufferedAmount>262144)return;
 return new Promise((resolve,reject)=>{
  const fail=(error:Error)=>{const item=current.pending.get(frame.id);if(!item)return;current.pending.delete(frame.id);current.bytes-=item.bytes;item.clear();reject(error);try{if(current.socket.readyState===1)current.socket.send(JSON.stringify({type:'sync.cancel',id:frame.id}));}catch{}};
  const cancel=()=>fail(new DOMException('Read cancelled','AbortError'));
  // A slow read is not evidence that the shared connection or other Sessions failed.
  const timer=setTimeout(()=>fail(Object.assign(Error('本次读取超时，稍后自动同步。'),{code:'SYNC_READ_TIMEOUT'})),sessionSyncTimeoutMs(call.operation)+5000);
  current.pending.set(frame.id,{operation:call.operation,parts:[],bytes:0,resolve,reject,clear:()=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}});
  signal?.addEventListener('abort',cancel,{once:true});
  try{current.check();current.socket.send(payload);}catch{fail(lost());}
 });
}

export function sessionFilesSocketReady():boolean{return sessionSyncSocketReady()&&connection?.files===true;}
