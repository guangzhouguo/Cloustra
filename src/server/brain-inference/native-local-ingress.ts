import {privatePath,secureDirectory} from '../../shared/private-files.mjs';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {randomBytes} from 'node:crypto';
import {ProviderInferenceRejected,InferenceRequestStopped,stoppedInferenceEvent} from './provider-rejection.js';
import {constants,openSync,readFileSync,fstatSync,closeSync,writeFileSync,existsSync} from 'node:fs';
import {dirname} from 'node:path';
import {localInferenceBodyBytes,inferenceTooLarge,readInferenceBytes} from '../../shared/inference-request-body.js';
import {disconnectedInferenceReader,inferenceResponseTimeoutMs,waitForInferenceDrain,type InferenceResponder} from './bridge.js';
import {GroupSupplyUnavailable,GroupContextRejected,groupContextRejectionCode,GroupQueueBlocked} from '../../shared/brain-inference.js';
import type {ModelConnection} from '../../shared/model-service.js';

export interface NativeLocalInferenceBinding {
 threadId:string;
 turnId:string;
 connection:ModelConnection;
 respond?:InferenceResponder;
 assertRoute?:()=>Promise<void>;
 assertCurrent?:()=>void;
 assertSource?:()=>void;
 assertActive:(signal?:AbortSignal)=>Promise<void>;
}
type LiveBinding=NativeLocalInferenceBinding&{requests:Set<AbortController>};
const reject=(status:number)=>Object.assign(Error('原生会话的推理来源尚未确认；未使用其他额度。'),{status});
function loopback(value:string){
 const url=new URL(value);
 if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||url.username||url.password||url.search||url.hash||!url.pathname.endsWith('/v1'))throw reject(403);
 return url;
}
/** Public, process-scoped transport option. Does not replace the provider,
 * login, user configuration, permission policy or original signed executable. */
export function nativeLocalInferenceArgs(baseUrl:string){loopback(baseUrl);return ['-c','openai_base_url='+JSON.stringify(baseUrl)];}
const bindingKey=(threadId:string,turnId:string)=>threadId+'\u0000'+turnId;
let ingressSeq=0;
function ingressTrace(stage:string,detail:Record<string,unknown>){try{console.warn('[ingress] '+(++ingressSeq)+' '+stage+' '+JSON.stringify(detail));}catch{}}
function turnMetadata(value:unknown){
 if(typeof value!=='string'||value.length>16384)throw reject(403);
 try{const parsed=JSON.parse(value);if(typeof parsed?.turn_id!=='string'||!parsed.turn_id||parsed.turn_id.length>256)throw reject(403);return parsed.turn_id as string;}catch{throw reject(403);}
}
/** Inference-only ingress for an authenticated original native process. A
 * trusted native RPC observer must bind each original turn before dispatch.
 * Possession of a native account header is deliberately NOT admission.
 *
 * This does not launch, migrate, resume, or stop a desktop thread.
 */
export class NativeLocalInferenceIngress {
 private bindings=new Map<string,LiveBinding>();
 private resolving=new Map<string,{turnId:string;model:string;promise:Promise<LiveBinding>}>();
 private revoked=new Map<string,string>();
 private active=new Set<Promise<void>>();
 private base='';
 private listening:Promise<string>|null=null;
 private closed=false;
 private path='/'+randomBytes(32).toString('base64url')+'/v1';
 private server=createServer((req,res)=>{
  const task=this.handle(req,res).finally(()=>this.active.delete(task));this.active.add(task);
  void task.catch(()=>res.destroy());
 });
 constructor(private options:{endpointFile?:string;resolve?:(input:{threadId:string;turnId:string;model:string})=>Promise<NativeLocalInferenceBinding>}={}){
  this.server.on('upgrade',(_req,socket)=>socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
 }
 listen():Promise<string>{
  if(this.closed)return Promise.reject(reject(503));
  if(this.listening)return this.listening;
  let port=0;
  if(this.options.endpointFile){
   let fd:number|undefined;
   try{
    fd=openSync(this.options.endpointFile,constants.O_RDONLY|constants.O_NOFOLLOW);const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size>2048||stat.nlink!==1||!privatePath(this.options.endpointFile,stat))throw reject(503);
    const saved=JSON.parse(readFileSync(fd,'utf8'));
    if(!Number.isInteger(saved.port)||saved.port<1024||saved.port>65535||!/^\/[A-Za-z0-9_-]{43}\/v1$/.test(saved.path))throw reject(503);
    port=saved.port;this.path=saved.path;
   }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')return Promise.reject(error);}
   finally{if(fd!==undefined)closeSync(fd);}
  }
  const savedPort=port;
  this.listening=new Promise((resolve,rejectListen)=>{
   this.server.once('error',rejectListen);
   this.server.listen(port,'127.0.0.1',()=>{
    this.server.off('error',rejectListen);const bound=(this.server.address() as {port:number}).port;
    try{if(this.options.endpointFile&&!savedPort){const directory=dirname(this.options.endpointFile);if(!existsSync(directory))secureDirectory(directory);if(!privatePath(directory))throw reject(503);writeFileSync(this.options.endpointFile,JSON.stringify({port:bound,path:this.path}),{flag:'wx',mode:0o600});}}
    catch(error){this.server.close();rejectListen(error);return;}
    this.base=`http://127.0.0.1:${bound}${this.path}`;resolve(this.base);
   });
  });return this.listening;
 }
 bind(input:NativeLocalInferenceBinding){
  if(this.closed||!this.base||!input.threadId||input.threadId.length>256||!input.turnId||input.turnId.length>256||this.bindings.has(bindingKey(input.threadId,input.turnId))){
   ingressTrace('bind-reject',{threadId:input.threadId,turnId:input.turnId,duplicate:this.bindings.has(bindingKey(input.threadId,input.turnId))});
   throw reject(409);
  }
  loopback(input.connection.baseUrl);
  // Owner request: the source's connection fields are accepted as provided.
  this.bindings.set(bindingKey(input.threadId,input.turnId),{...input,connection:Object.freeze({...input.connection}),requests:new Set()});
 }
 revoke(threadId:string,turnId:string){
  this.revoked.set(threadId,turnId);
  const key=bindingKey(threadId,turnId),binding=this.bindings.get(key);if(!binding||binding.turnId!==turnId)return;
  this.bindings.delete(key);for(const request of binding.requests)request.abort();
 }
 private async resolveBinding(threadId:string,turnId:string,model:string){
  ingressTrace('resolve-enter',{threadId,turnId,model,bound:this.bindings.has(bindingKey(threadId,turnId)),resolving:this.resolving.has(bindingKey(threadId,turnId)),revoked:this.revoked.get(threadId)});
  const key=bindingKey(threadId,turnId),current=this.bindings.get(key);if(current)return current;
  if(!this.options.resolve||this.closed||this.revoked.get(threadId)===turnId)throw reject(403);
  const old=this.resolving.get(key);
  if(old){if(old.model!==model)throw reject(409);return old.promise;}
  const promise=this.options.resolve({threadId,turnId,model}).then(input=>{
   // The source decides which model it serves, so a differing name is not fatal
   // here; the request is forwarded with the source's own connection.
   if(this.closed||this.revoked.get(threadId)===turnId||input.threadId!==threadId||input.turnId!==turnId)throw reject(403);
   this.bind(input);return this.bindings.get(key)!;
  }).finally(()=>{if(this.resolving.get(key)?.promise===promise)this.resolving.delete(key);});
  this.resolving.set(key,{turnId,model,promise});return promise;
 }
 private async handle(req:IncomingMessage,res:ServerResponse){
  // No incoming header collection is ever passed to a downstream request,
  // logger, exception, binding, or persistent store. Only the trusted binding's
  // short-lived Cloustra capability is sent to the existing inference bridge.
  delete req.headers.authorization;delete req.headers.cookie;delete req.headers['chatgpt-account-id'];
  ingressTrace('request',{method:req.method});
  let binding:LiveBinding|undefined,controller:AbortController|undefined;
  const disconnected=()=>controller?.abort(disconnectedInferenceReader());res.once('close',disconnected);
  const reply=(status:number,message='原生推理连接暂不可用；请核对原任务状态，未切换额度或重新生成。',stopped?:InferenceRequestStopped)=>{
   if(res.destroyed)return;
   if(res.headersSent){res.end(stopped?stoppedInferenceEvent(stopped):'event: error\ndata: '+JSON.stringify({type:'error',message})+'\n\n');return;}
   res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
   res.end(JSON.stringify({error:{type:'cloustra_native_source_error',message}}));
  };
  try{
   if(this.closed||!this.base)throw reject(503);
   if(req.method!=='POST'||req.url!==this.path+'/responses'||req.headers.host!==new URL(this.base).host||req.headers.origin!==undefined)throw reject(403);
   const threadId=req.headers['thread-id'],turnId=turnMetadata(req.headers['x-codex-turn-metadata']);
   if(typeof threadId!=='string'||!threadId||threadId.length>256)throw reject(403);
   const bytes=await readInferenceBytes(req,localInferenceBodyBytes,true);let body;
   try{body=JSON.parse(bytes.toString());if(!body||typeof body!=='object'||Array.isArray(body))throw reject(400);}catch{throw reject(400);}
   if(typeof body.model!=='string'||!body.model)throw reject(400);
   const trace=body.client_metadata?.['x-codex-turn-metadata'];
   if(trace!==undefined&&turnMetadata(trace)!==turnId||body.client_metadata?.turn_id!=null&&body.client_metadata.turn_id!==turnId)throw reject(403);
   if(res.destroyed)throw disconnectedInferenceReader();
   controller=new AbortController();
   let abortListener:()=>void=()=>{};
   try{binding=await Promise.race([this.resolveBinding(threadId,turnId,body.model),new Promise<never>((_resolve,rejectWait)=>{abortListener=()=>rejectWait(reject(503));controller!.signal.addEventListener('abort',abortListener,{once:true});})]);}
   finally{controller.signal.removeEventListener('abort',abortListener);}
   // Fixed bindings serve one model. A native resolver also serves the runtime's
   // compaction model through the same admitted endpoint.
   if(!this.options.resolve&&binding.connection.model!==body.model)throw reject(409);
   const live=binding;
   const {signal}=controller;
   const assertLocal=()=>{
    if(res.destroyed)throw disconnectedInferenceReader();
    if(signal.aborted||this.bindings.get(bindingKey(threadId,turnId))!==live)throw reject(403);
    live.assertCurrent?.();
   };
   live.requests.add(controller);assertLocal();
   if(live.respond){
    // The shared bridge verifies this turn's lease. The native route is
    // an additional boundary, including after a queued lease or socket drain.
    try{await live.respond(body,res,{signal,assertLocal,assertSource:live.assertSource,assertActive:live.assertRoute??(()=>live.assertActive(signal))});}
    catch(error){
     if(error instanceof ProviderInferenceRejected||error instanceof InferenceRequestStopped){reply(error.status,error.message,error instanceof InferenceRequestStopped?error:undefined);return;}
     const status=(error as {status?:number}).status;
     if(status&&[429,500,502,503,504].includes(status)){reply(status,`主机推理服务返回 HTTP ${status}，本轮尚未取得回复。`);return;}
     throw error;
    }
    return;
   }
   await live.assertActive(signal);assertLocal();
   const response=await fetch(live.connection.baseUrl+'/responses',{method:'POST',headers:{'Content-Type':'application/json','Accept':'text/event-stream',Authorization:'Bearer '+live.connection.apiKey},body:bytes,signal:controller.signal,redirect:'error'});
   assertLocal();
   if(!response.ok){
    await response.body?.cancel();
    const rejected=ProviderInferenceRejected.fromHeader(response.headers.get('X-Cloustra-Provider-Rejection'),response.headers.get('X-Cloustra-Provider-Rejection-Code'));
    if(rejected&&response.status===rejected.status){reply(rejected.status,rejected.message);return;}
    const stopped=InferenceRequestStopped.fromHeader(response.headers.get('X-Cloustra-Request-Stopped'));
    if(stopped&&response.status===stopped.status){reply(stopped.status,stopped.message);return;}
    if(response.status===400&&response.headers.get('X-Cloustra-Rejection')===groupContextRejectionCode)throw new GroupContextRejected();
    if([429,500,502,503,504].includes(response.status)){
     reply(response.status,`主机推理服务返回 HTTP ${response.status}，本轮尚未取得回复。`);return;
    }
    throw reject(response.status>=400&&response.status<600?response.status:502);
   }
   if(!response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')||!response.body){await response.body?.cancel();throw reject(502);}
   const reader=response.body.getReader(),deadline=performance.now()+inferenceResponseTimeoutMs;
   try{
    for(;;){const chunk=await reader.read();assertLocal();if(res.destroyed)return;
     if(!res.headersSent)res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
     if(chunk.done){res.end();return;}
     if(!res.write(chunk.value))await waitForInferenceDrain(res,signal,deadline);
    }
   }finally{await reader.cancel().catch(()=>{});}
  }catch(error){ingressTrace('error',{status:(error as {status?:number})?.status,thread:req.headers['thread-id'],message:(error as Error)?.message?.slice(0,140)});if((error as {status?:number}).status===413){reply(413,inferenceTooLarge().message);return;}if(error instanceof GroupContextRejected||error instanceof GroupQueueBlocked||error instanceof GroupSupplyUnavailable){reply(error.status,error.message);return;}reply([400,403,409,413,415,429,500,502,503,504].includes((error as {status:number})?.status)?(error as {status:number}).status:503);}
  finally{res.off('close',disconnected);if(controller){binding?.requests.delete(controller);controller.abort();}}
 }
 async close(){
  if(this.closed)return;this.closed=true;
  for(const [threadId,binding] of this.bindings)this.revoke(threadId,binding.turnId);
  await this.listening?.catch(()=>{});this.server.closeAllConnections();
  await new Promise<void>(resolve=>this.server.close(()=>resolve()));await Promise.allSettled(this.active);
 }
}
