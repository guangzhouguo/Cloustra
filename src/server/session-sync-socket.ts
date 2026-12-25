import type {HostConnectionDiagnostic} from '../shared/connection-diagnostic.js';
import {isAllowedPublicRequest} from './public-policy.js';
import {remoteContract} from '../shared/remote/registry.js';
import {timingSafeEqual} from 'node:crypto';
import {WebSocket,type RawData} from 'ws';
import {sessionSyncTimeoutMs,SESSION_SYNC_OPERATIONS,SYNC_REQUEST_BYTES,SYNC_RESULT_BYTES,SYNC_CHUNK_CHARS,syncReadSchema,syncCancelSchema} from '../shared/session-sync-socket.js';
import type {ExecuteRemote,RemoteContext} from './remote/types.js';
interface Authorization {accessMode:RemoteContext['accessMode'];csrfToken:string}
const matches=(a:string,b:string)=>{const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);};
const denied=()=>({status:403,body:{error:'手机授权已失效，请刷新界面。'}});
/** Bound only after the same Origin, pairing, preview and Cookie checks as /events. */
export function bindSessionSyncSocket(socket:WebSocket,options:{authorize:()=>Authorization|null;execute:ExecuteRemote;onDiagnostic?:(record:HostConnectionDiagnostic)=>void}){
 const pending=new Map<string,AbortController>();
 const authorize=()=>{try{return options.authorize();}catch{return null;}};
 const stop=()=>{for(const controller of pending.values())controller.abort();pending.clear();socket.off('message',receive);socket.off('close',stop);socket.off('error',stop);};
 const receive=(data:RawData,binary:boolean)=>{
  if(binary)return;const bytes=Array.isArray(data)?Buffer.concat(data):Buffer.from(data as ArrayBuffer);
  if(bytes.length>SYNC_REQUEST_BYTES){socket.close(1008,'Sync request too large');return;}
  let raw:unknown;try{raw=JSON.parse(bytes.toString());}catch{return;}
  if(!raw||typeof raw!=='object'||!('type'in raw))return;
  if(raw.type==='sync.cancel'){
   const cancel=syncCancelSchema.safeParse(raw);
   if(cancel.success){const controller=pending.get(cancel.data.id);pending.delete(cancel.data.id);controller?.abort();}
   return;
  }
  if(raw.type!=='sync.read')return;
  const parsed=syncReadSchema.safeParse(raw);
  if(!parsed.success||pending.has(parsed.data.id)){socket.close(1008,'Invalid sync request');return;}
  const started=performance.now();let executedAt:number|undefined,status:number|undefined,sent=false;
  const frame=parsed.data,controller=new AbortController(),auth=authorize();pending.set(frame.id,controller);
  const authorized=()=>{const fresh=authorize();return !!auth&&!!fresh&&fresh.accessMode===auth.accessMode&&matches(frame.csrfToken,fresh.csrfToken);};
  const contract=remoteContract(frame.call.operation)!;
  const path=contract.path.replace(/:([A-Za-z]+)/g,(_,name:string)=>encodeURIComponent(frame.call.params[name]));
  const allowed=()=>authorized()&&(auth?.accessMode!=='public'||isAllowedPublicRequest('GET',path));
  const context:RemoteContext={accessMode:auth?.accessMode??'public',csrfToken:auth?.csrfToken??'',signal:controller.signal,assertAuthorized(){if(!allowed())throw Object.assign(Error('手机授权已失效，请刷新界面。'),{status:403});}};
  const abort=new Promise<never>((_,reject)=>controller.signal.addEventListener('abort',()=>reject(new DOMException('Read cancelled','AbortError')),{once:true}));
  let timer:ReturnType<typeof setTimeout>;
  const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error('Read timed out')),sessionSyncTimeoutMs(frame.call.operation));});
  void (async()=>{
   let result:{status:number;body?:unknown};
   try{const outcome=allowed()?await Promise.race([options.execute(frame.call,context),abort,deadline]):null;result=outcome?.kind==='json'?{status:outcome.status,body:outcome.body}:outcome?{status:400,body:{error:'此内容需要文件传输。'}}:denied();}
   catch{result={status:503,body:{error:'同步暂未完成，稍后自动重试。'}};}
   executedAt=performance.now();status=result.status;
   if(controller.signal.aborted)return;
   if(!authorized())result=denied();status=result.status;
   let text:string;try{text=JSON.stringify(result);}catch{status=503;text=JSON.stringify({status,body:{error:'同步内容暂不可用。'}});}
   if(Buffer.byteLength(text)>SYNC_RESULT_BYTES){status=413;text=JSON.stringify({status,body:{error:'同步内容过多，请缩小读取范围。'}});}
   for(let offset=0,index=0;offset<text.length;offset+=SYNC_CHUNK_CHARS,index++){
    controller.signal.throwIfAborted();
    // A partial reply must never finish after authorization is revoked.
    if(offset>0&&!authorized()){socket.close(1008,'Sync authorization expired');return;}
    if(socket.readyState!==WebSocket.OPEN)return;
    if(socket.bufferedAmount>524288){socket.close(1013,'Sync connection busy');return;}
    const payload=JSON.stringify({type:'sync.result',id:frame.id,operation:frame.call.operation,index,done:offset+SYNC_CHUNK_CHARS>=text.length,data:text.slice(offset,offset+SYNC_CHUNK_CHARS)});
    await Promise.race([new Promise<void>((resolve,reject)=>socket.send(payload,error=>error?reject(error):resolve())),abort,deadline]);
   }
   sent=true;
  })().catch(()=>{/* Disconnect/cancel/deadline ends this read; never replay. */}).finally(()=>{
   const ended=performance.now(),bounded=(value:number)=>Math.min(86400000,Math.max(0,Math.round(value)));
   try{options.onDiagnostic?.({event:'sync-read',operation:frame.call.operation as HostConnectionDiagnostic['operation'],requestId:frame.id,elapsedMs:bounded(ended-started),executionMs:bounded((executedAt??ended)-started),sendMs:bounded(executedAt===undefined?0:ended-executedAt),...(status===undefined?{}:{status}),outcome:controller.signal.aborted?'cancelled':sent&&(status??500)<400?'ok':'failed',bufferedBytes:Math.min(1073741824,Math.max(0,socket.bufferedAmount))});}catch{}
   clearTimeout(timer!);if(pending.get(frame.id)===controller)pending.delete(frame.id);controller.abort();
  });
 };
 socket.on('message',receive);socket.on('close',stop);socket.on('error',stop);
 socket.send(JSON.stringify({type:'sync.transport',version:1,operations:SESSION_SYNC_OPERATIONS,files:true}));
 return stop;
}
