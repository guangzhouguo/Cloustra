import {nativeCollaborationReport} from '../../shared/native-collaboration.js';
import {localInferenceBodyBytes,readInferenceBytes,InferenceCapacityRejected,capacityRejectionCode,InferenceSizeError,inferenceTooLarge} from '../../shared/inference-request-body.js';
import {createServer,type Server,type IncomingMessage,type ServerResponse} from 'node:http';
import {once} from 'node:events';
import {ProviderInferenceRejected,InferenceRequestStopped,isProviderRejectionStatus,stoppedInferenceEvent} from './provider-rejection.js';
import {TerminalInferenceEvents} from './terminal-events.js';
import {temporaryInferenceReadFailure} from './hub.js';
import {createHash,randomBytes,randomUUID} from 'node:crypto';import {setTimeout as wait} from 'node:timers/promises';import {z} from 'zod';
import {GroupContextRejected,groupContextRejectionCode,scopedReservationReceipt} from '../../shared/brain-inference.js';
import {inferenceDatabase} from './database.js';import {brainCanonical} from '../../shared/brain-messages.js';import type {ModelConnection} from '../../shared/model-service.js';
const bindingSchema=z.object({sessionId:z.string().min(1).max(256),agent:z.string().min(1).max(64),invocationId:z.string().uuid(),sourceRevision:z.number().int().nonnegative(),headId:z.string().uuid().optional(),modelId:z.string().min(1).max(200).optional(),model:z.string().min(1).max(200)}).strict();
export type InferenceBinding=z.infer<typeof bindingSchema>;
const receipt=z.object({authorizedHostPage:z.literal(true).optional(),longPoll:z.literal(true).optional(),id:z.string().min(1),state:z.enum(['queued','submitted','streaming','completed','failed','cancelled','unknown']),cursor:z.number().int().nonnegative(),events:z.array(z.object({cursor:z.number().int().positive(),data:z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/)})),hasMore:z.boolean().optional(),failure:z.object({code:z.string(),status:z.number().int().optional()}).optional()});
const fail=(message:string,status=409)=>Object.assign(Error(message),{status});
type NativeSteering={canSteerNative?:()=>boolean;readers:Map<string,Set<AbortController>>;admission?:Promise<void>;ownedGrants?:Set<{requestId:string}>};
type BoundCapability={value:InferenceBinding;controller:AbortController;steering?:NativeSteering};
const hashBody=(body:Record<string,unknown>)=>createHash('sha256').update(brainCanonical(body)).digest('hex');
function nativeSettingsHash(body:Record<string,unknown>){
 const {input,client_metadata,...settings}=body;
 return createHash('sha256').update(brainCanonical(settings)).update('\n');
}
const nativeKey=(body:Record<string,unknown>,input=body.input)=>nativeSettingsHash(body).update(brainCanonical(input)).digest('hex');
function *skippedNativeKeys(body:Record<string,unknown>,previousCount:number){
 const input=body.input as unknown[];
 if(input.length<=previousCount+1)return;
 const hash=nativeSettingsHash(body).update('[');
 for(let i=0;i<input.length-1;i++){
  if(i)hash.update(',');
  hash.update(brainCanonical(input[i]));
  if(i+1>previousCount)yield hash.copy().update(']').digest('hex');
 }
}
function userContent(value:unknown){
 if(!value||typeof value!=='object')return false;
 const part=value as Record<string,unknown>;
 const present=(key:string)=>typeof part[key]==='string'&&part[key].length>0;
 switch(part.type){
  case 'input_text':return present('text');
  case 'input_image':return present('image_url')||present('file_id');
  case 'input_file':return present('file_id')||present('file_data')||present('file_url');
  default:return false;
 }
}
function nativeTurnId(body:Record<string,unknown>){
 const turn=(body.client_metadata as {turn_id?:unknown}|undefined)?.turn_id;
 return typeof turn==='string'&&turn?turn:null;
}
function appendsNativeInput(body:Record<string,unknown>,count:number,key:string,originalTurn:unknown){
 const input=body.input;
 if(!Array.isArray(input)||!Number.isSafeInteger(count)||count<1||input.length<=count)return false;
 const additions=input.slice(count);
 const turn=nativeTurnId(body);
 if(originalTurn&&turn!==originalTurn)return false;
 if(!additions.every(item=>{
  if(item?.type==='agent_message'){
   const report=nativeCollaborationReport(item);
   return !!report&&report.turnId===turn&&turn===originalTurn;
  }
  return item?.role==='user'&&(item.type===undefined||item.type==='message')&&Array.isArray(item.content)&&item.content.length&&item.content.every(userContent);
 }))return false;
 // Compare the whole prior request except native per-attempt telemetry.
 return nativeKey(body,input.slice(0,count))===key;
}
export interface InferenceDeliveryGuard {signal:AbortSignal;assertLocal:()=>void;assertSource?:()=>void;assertActive:()=>Promise<void>}
export type InferenceResponder=(body:Record<string,unknown>,res:ServerResponse,guard:InferenceDeliveryGuard)=>Promise<void>;
const invalidCapability=()=>fail('调用能力已失效。',403);
class ReaderStopped extends Error {
 constructor(message:string,readonly status:number){super(message);}
}
export const disconnectedInferenceReader=()=>new ReaderStopped('原响应读取连接已关闭，可按原请求恢复读取。',499);
const abortFailure=(signal:AbortSignal)=>signal.reason instanceof ReaderStopped?signal.reason:invalidCapability();
export const inferenceResponseTimeoutMs=10*60_000;
/** A stalled reader can reconnect to its reservation. Only its socket expires. */
export async function waitForInferenceDrain(res:ServerResponse,signal:AbortSignal,deadline:number,now=()=>performance.now()){
 const remaining=Math.ceil(deadline-now());
 const expire=()=>{res.destroy();throw fail('模型响应读取超时，正在恢复连接。',504);};
 if(remaining<=0)expire();
 const timeout=new AbortController();
 const timer=setTimeout(()=>timeout.abort(),remaining);timer.unref();
 try{
  await once(res,'drain',{signal:AbortSignal.any([signal,timeout.signal])});
  if(now()>=deadline)expire();
 }catch(error){
  if(timeout.signal.aborted)expire();
  if(signal.aborted)throw abortFailure(signal);
  throw error;
 }finally{clearTimeout(timer);}
}
function whileConnected<T>(work:Promise<T>,signal:AbortSignal):Promise<T>{
 return new Promise<T>((resolve,reject)=>{
  const abort=()=>reject(abortFailure(signal));
  signal.addEventListener('abort',abort,{once:true});
  work.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  if(signal.aborted)abort();
 });
}
/** A turn-scoped API endpoint, not a second Agent loop. Request IDs survive transport retries. */
export class OwnerInferenceBridge {
 private db;private server:Server;private base='';private closed=false;private bindings=new Map<string,BoundCapability>();private submitting=new Map<string,Promise<unknown>>();private active=new Set<Promise<void>>();
 constructor(private o:{directory:string;authorize:(binding:InferenceBinding,signal?:AbortSignal)=>Promise<unknown>;call:(operation:'submit'|'poll'|'cancel'|'receipt'|'resolve-scoped-reservation',input:any,signal?:AbortSignal)=>Promise<unknown>;pollMs?:number;now?:()=>number}){
  this.db=inferenceDatabase(o.directory,'owner-inference-caller.sqlite');this.db.exec('CREATE TABLE IF NOT EXISTS requests(invocationId TEXT NOT NULL,fingerprint TEXT NOT NULL,requestId TEXT NOT NULL,binding TEXT NOT NULL,completed INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(invocationId,fingerprint));');
  if(!this.db.prepare('PRAGMA table_info(requests)').all().some(column=>column.name==='completed'))this.db.exec('ALTER TABLE requests ADD COLUMN completed INTEGER NOT NULL DEFAULT 0');
  const columns=this.db.prepare('PRAGMA table_info(requests)').all();
  for(const [name,type] of [['jobId','TEXT'],['nativeKey','TEXT'],['inputCount','INTEGER'],['successorKey','TEXT'],['successorCount','INTEGER'],['rejectionCode','TEXT'],['nativeTurnId','TEXT']]){
   if(!columns.some(column=>column.name===name))this.db.exec('ALTER TABLE requests ADD COLUMN '+name+' '+type);
  }
  this.db.exec('CREATE TABLE IF NOT EXISTS superseded_native_inputs(invocationId TEXT NOT NULL,nativeKey TEXT NOT NULL,PRIMARY KEY(invocationId,nativeKey))');
  this.db.exec('CREATE TABLE IF NOT EXISTS retired_invocations(invocationId TEXT PRIMARY KEY,retiredAt TEXT NOT NULL,settled INTEGER NOT NULL DEFAULT 0);');
  if(!this.db.prepare('PRAGMA table_info(retired_invocations)').all().some(column=>column.name==='settled'))this.db.exec('ALTER TABLE retired_invocations ADD COLUMN settled INTEGER NOT NULL DEFAULT 0');
  this.server=createServer((req,res)=>{const task=this.handle(req,res).finally(()=>this.active.delete(task));this.active.add(task);void task.catch(()=>res.destroy());});
  // 426 tells the native provider to use HTTP immediately, without failed WS retries.
  this.server.on('upgrade',(_req,socket)=>socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));
 }
 async listen(){if(this.base)return;if(this.closed)throw fail('推理桥已关闭。',503);await new Promise<void>((resolve,reject)=>{this.server.once('error',reject);this.server.listen(0,'127.0.0.1',()=>resolve());});this.base='http://127.0.0.1:'+(this.server.address() as {port:number}).port+'/v1';}
 // The live original-turn lease is authoritative, including during human approval.
 // Every request rechecks it; finish/revoke removes the in-memory capability.
 /** Only the host managing this original app-server turn may authorize a replacement generation. */
 allowOwnedSteer(token:string){
  const binding=this.capability(token),grants=binding.steering?.ownedGrants;
  if(!grants)throw invalidCapability();
  const pending=this.db.prepare('SELECT requestId FROM requests WHERE invocationId=? AND completed=0').get(binding.value.invocationId);
  // During tool execution there is no active generation to replace.
  const grant=pending?{requestId:String(pending.requestId)}:undefined;
  if(grant)grants.add(grant);
  return ()=>{if(grant)grants.delete(grant);};
 }
 bind(input:InferenceBinding,allowSteering:boolean|(()=>boolean)=false):ModelConnection{
  if(!this.base||this.closed)throw fail('推理桥尚未就绪。',503);
  const value=bindingSchema.parse(input);
  if(this.db.prepare('SELECT 1 FROM retired_invocations WHERE invocationId=?').get(value.invocationId))throw fail('原任务已结束。');
  let steering:NativeSteering|undefined;
  if(allowSteering===true&&value.agent==='codex'&&!value.modelId){
   steering={readers:new Map(),ownedGrants:new Set()};
  }else if(allowSteering&&value.agent==='codex-native'){
   steering={readers:new Map(),canSteerNative:typeof allowSteering==='function'?allowSteering:undefined};
  }
  const token=randomBytes(32).toString('base64url');
  this.bindings.set(token,{value,controller:new AbortController(),steering});
  return Object.freeze({baseUrl:this.base,apiKey:token,model:value.model,revision:(value.modelId?'group-':'owner-')+value.sourceRevision,protocol:'responses'});
 }
 /** Completion of the native turn is not proof that an interrupted upstream
  * request completed. Keep its lease until the original receipt is reconciled. */
 confirmed(invocationId:string){return !this.db.prepare('SELECT 1 FROM requests WHERE invocationId=? AND completed=0 LIMIT 1').get(invocationId);}
 hasRequests(invocationId:string){return !!this.db.prepare('SELECT 1 FROM requests WHERE invocationId=? LIMIT 1').get(invocationId);}
 revoke(invocationId:string){for(const [key,binding] of this.bindings)if(binding.value.invocationId===invocationId){this.bindings.delete(key);binding.controller.abort();}}
 /** Called only after the executing Agent has ended the original turn. Retiring
  * its capability is separate from claiming the upstream generation completed.
  * Unknown receipts remain in the journal; no model or tool call is replayed. */
 async retire(invocationId:string){
  this.db.prepare('INSERT OR IGNORE INTO retired_invocations(invocationId,retiredAt) VALUES(?,?)').run(invocationId,new Date().toISOString());
  this.revoke(invocationId);
  if(this.db.prepare('SELECT 1 FROM retired_invocations WHERE invocationId=? AND settled=1').get(invocationId))return;
  const rows=this.db.prepare('SELECT requestId,binding FROM requests WHERE invocationId=? AND completed=0').all(invocationId);
  for(const row of rows){
   await this.submitting.get(String(row.requestId))?.catch(()=>{});
   const b=bindingSchema.parse(JSON.parse(String(row.binding))),{model,...binding}=b,input={...binding,requestId:String(row.requestId)};
   let state,cancellationRequested=false;try{state=receipt.parse(await this.o.call(b.modelId?'receipt':'poll',{...input,after:0}));}catch(error){
    const status=(error as {status?:number}).status;
    if(status===404)continue;
    // Older gateways collapse a missing head receipt and transport loss into 503.
    // Only retirement of a proven-ended native turn may ask the head to fence the same request.
    if(status!==503||b.agent!=='codex-native'||b.modelId)throw error;
    state=receipt.parse(await this.o.call('cancel',input));cancellationRequested=true;
   }
   this.acceptReceipt(input.requestId,state.id);
   if(!['completed','failed','cancelled'].includes(state.state)){
    if(!cancellationRequested){state=receipt.parse(await this.o.call('cancel',input));this.acceptReceipt(input.requestId,state.id);}
    if(!['unknown','completed','failed','cancelled'].includes(state.state))throw fail('正在停止原模型请求。');
   }
   if(['completed','failed','cancelled'].includes(state.state))this.db.prepare('UPDATE requests SET completed=1 WHERE requestId=?').run(input.requestId);
  }
  this.db.prepare('UPDATE retired_invocations SET settled=1 WHERE invocationId=?').run(invocationId);
 }
 /** Stop new reservations first. Only terminal, matching receipts (or no reservations)
  * allow the scheduler to isolate this invocation; uncertainty never triggers a cancel. */
 async confirmForIsolation(binding:InferenceBinding,resolutionRevision?:number){
  const {invocationId,model,...source}=binding;
  this.db.prepare('INSERT OR IGNORE INTO retired_invocations(invocationId,retiredAt) VALUES(?,?)').run(invocationId,new Date().toISOString());
  this.revoke(invocationId);
  const rows=this.db.prepare('SELECT requestId,binding,fingerprint,jobId FROM requests WHERE invocationId=? AND completed=0').all(invocationId);
  for(const row of rows){
   const requestId=String(row.requestId);
   if(row.binding!==brainCanonical(binding)||this.submitting.has(requestId))return false;
   const input={...source,invocationId,requestId};
   const state=resolutionRevision===undefined
    ? receipt.parse(await this.o.call('poll',{...input,after:Number.MAX_SAFE_INTEGER}))
    : scopedReservationReceipt.parse(await this.o.call('resolve-scoped-reservation',{
       ...input,revision:resolutionRevision,fingerprint:String(row.fingerprint),...row.jobId?{jobId:String(row.jobId)}:{}
      }));
   this.acceptReceipt(requestId,state.id);
   if(!['completed','failed','cancelled'].includes(state.state))return false;
   this.db.prepare('UPDATE requests SET completed=1 WHERE requestId=?').run(requestId);
  }
  return this.confirmed(invocationId);
 }
 async settle(invocationId:string){
  this.revoke(invocationId);const deadline=Date.now()+10000;
  for(;;){
   if(this.closed)return false;const rows=this.db.prepare('SELECT requestId,binding FROM requests WHERE invocationId=? AND completed=0').all(invocationId);let pending=false;
   for(const row of rows){
    const value=bindingSchema.parse(JSON.parse(String(row.binding)));if(!value.modelId)await this.o.authorize(value);
    const state=receipt.parse(await this.o.call(value.modelId?'receipt':'poll',{requestId:String(row.requestId),invocationId:value.invocationId,sessionId:value.sessionId,agent:value.agent,sourceRevision:value.sourceRevision,...value.headId?{headId:value.headId}:{},...value.modelId?{modelId:value.modelId}:{},after:0}));
    this.acceptReceipt(String(row.requestId),state.id);
    if(state.state==='unknown')return false;
    if(['completed','failed','cancelled'].includes(state.state))this.db.prepare('UPDATE requests SET completed=1 WHERE requestId=?').run(row.requestId);
    else pending=true;
   }
   if(!pending)return true;if(Date.now()>=deadline)return false;await wait(this.o.pollMs??150);
  }
 }
 private acceptReceipt(requestId:string,jobId:string){
  const row=this.db.prepare('SELECT jobId FROM requests WHERE requestId=?').get(requestId);
  if(!row||(row.jobId&&row.jobId!==jobId))throw fail('原推理回执编号不匹配。',502);
  if(!row.jobId)this.db.prepare('UPDATE requests SET jobId=? WHERE requestId=?').run(jobId,requestId);
 }
 /** Retry only receipt transport reads, within the response's idle budget.
  * The reservation and cursor stay fixed; this never repeats generation. */
 private async readReceipt(input:Record<string,unknown>,signal:AbortSignal,deadline:number){
  const now=this.o.now??(()=>performance.now());let attempts=0;
  for(;;){
   if(signal.aborted)throw abortFailure(signal);
   const remaining=Math.ceil(deadline-now());
   if(remaining<=0)throw fail('模型响应读取超时，可按原请求恢复读取。',504);
   const timeout=new AbortController(),timer=setTimeout(()=>timeout.abort(),remaining);timer.unref();
   const readSignal=AbortSignal.any([signal,timeout.signal]);
   try{
    const result=await whileConnected(this.o.call('poll',input,readSignal),readSignal);
    if(now()>=deadline)throw fail('模型响应读取超时，可按原请求恢复读取。',504);
    return result;
   }catch(error){
    if(signal.aborted)throw abortFailure(signal);
    if(timeout.signal.aborted||now()>=deadline)throw fail('模型响应读取超时，可按原请求恢复读取。',504);
    if(!temporaryInferenceReadFailure(error)){
     const status=(error as {status?:number}).status;
     throw fail('模型连接暂不可用，可按原请求恢复读取。',status&&status>=400&&status<=599?status:503);
    }
   }finally{clearTimeout(timer);}
   await wait(Math.min((this.o.pollMs??250)*2**Math.min(attempts++,2),1000,deadline-now()),undefined,{signal});
  }
 }
 private async reconcilePrevious(value:InferenceBinding,fingerprint:string,key:string|null,body:Record<string,unknown>,authorize:()=>Promise<void>,signal:AbortSignal,deadline:number,steering?:NativeSteering){
  const binding=brainCanonical(value);
  if(key&&this.db.prepare('SELECT 1 FROM superseded_native_inputs WHERE invocationId=? AND nativeKey=?').get(value.invocationId,key))throw fail('这次生成已由当前轮次的补充消息替代。');
  const rows=this.db.prepare('SELECT * FROM requests WHERE invocationId=? AND completed=0 AND fingerprint<>? AND (nativeKey IS NULL OR nativeKey IS NOT ?)').all(value.invocationId,fingerprint,key);
  for(const row of rows){
   if(row.binding!==binding)throw fail('原任务的来源或所属已改变。');
   const requestId=String(row.requestId);
   const granted=()=>steering?.canSteerNative?.()!==false&&
    (!steering?.ownedGrants||[...steering.ownedGrants].some(grant=>grant.requestId===requestId));
   const steer=!!steering&&granted()&&typeof row.nativeKey==='string'&&appendsNativeInput(body,Number(row.inputCount),row.nativeKey,row.nativeTurnId);
   if(row.successorKey&&(!steer||row.successorKey!==key&&!appendsNativeInput(body,Number(row.successorCount),String(row.successorKey),row.nativeTurnId)))throw fail('先前的生成已被同轮补充消息替代。');
   await authorize();
   const {model,...source}=value,input={...source,requestId};
   if(steer&&this.submitting.has(requestId))await whileConnected(this.submitting.get(requestId)!.catch(()=>{}),signal);
   const current=await this.readReceipt({...input,after:Number.MAX_SAFE_INTEGER},signal,deadline);
   await authorize();let state=receipt.parse(current);this.acceptReceipt(requestId,state.id);
   if(steer&&granted()&&['queued','submitted','streaming'].includes(state.state)){
    this.db.prepare('UPDATE requests SET successorKey=?,successorCount=? WHERE requestId=?').run(key,(body.input as unknown[]).length,requestId);
    for(const reader of steering!.readers.get(requestId)??[])reader.abort(new ReaderStopped('当前读取已由同轮补充消息接替。',409));
    const cancelled=await whileConnected(this.o.call('cancel',input),signal);
    await authorize();state=receipt.parse(cancelled);this.acceptReceipt(requestId,state.id);
    if(['completed','cancelled','failed'].includes(state.state))return requestId;
   }
   // An interrupted admission may have already stopped the prior generation.
   // Release that fence only in the transaction reserving the proven successor.
   if(row.successorKey){
    if(['completed','cancelled','failed'].includes(state.state))return requestId;
   }else if(state.state==='completed'){
    this.db.prepare('UPDATE requests SET completed=1 WHERE requestId=? AND successorKey IS NULL').run(requestId);
   }
  }
 }
 private reserve(value:InferenceBinding,fingerprint:string,key:string|null,count:number|null,predecessor:string|undefined,body:Record<string,unknown>){
  if(this.db.prepare('SELECT 1 FROM retired_invocations WHERE invocationId=?').get(value.invocationId))throw fail('原任务已结束。',403);
  const binding=brainCanonical(value);
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const original=this.db.prepare('SELECT binding FROM requests WHERE invocationId=? LIMIT 1').get(value.invocationId);
   if(original&&original.binding!==binding)throw fail('原任务的来源或所属已改变。');
   const row=this.db.prepare('SELECT * FROM requests WHERE invocationId=? AND (fingerprint=? OR nativeKey=?)').get(value.invocationId,fingerprint,key);
   if(row?.rejectionCode===capacityRejectionCode)throw new InferenceCapacityRejected();
   if(row?.rejectionCode===groupContextRejectionCode)throw new GroupContextRejected();
   if(row?.successorKey)throw fail('这次生成已由当前轮次的补充消息替代。');
   if(row){this.db.exec('COMMIT');return {requestId:String(row.requestId),submit:false};}
   if(predecessor){
    const preceding=this.db.prepare('SELECT inputCount FROM requests WHERE requestId=? AND invocationId=? AND successorKey IS NOT NULL').get(predecessor,value.invocationId);
    if(!preceding)throw fail('原推理绑定已变化。');
    const tombstone=this.db.prepare('INSERT OR IGNORE INTO superseded_native_inputs VALUES(?,?)');
    for(const skipped of skippedNativeKeys(body,Number(preceding.inputCount)))tombstone.run(value.invocationId,skipped);
    this.db.prepare('UPDATE requests SET completed=1,successorKey=?,successorCount=? WHERE requestId=?').run(key,count,predecessor);
   }
   if(this.db.prepare('SELECT 1 FROM requests WHERE invocationId=? AND completed=0 LIMIT 1').get(value.invocationId))throw fail('本轮原推理尚未确认完成；不能通过更改请求内容重新生成。');
   const requestId=randomUUID();
   this.db.prepare('INSERT INTO requests(invocationId,fingerprint,requestId,binding,nativeKey,inputCount,nativeTurnId) VALUES(?,?,?,?,?,?,?)').run(value.invocationId,fingerprint,requestId,binding,key,count,nativeTurnId(body));
   this.db.exec('COMMIT');return {requestId,submit:true};
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 private capability(token:string){
  const binding=this.bindings.get(token);
  if(this.closed||token.length!==43||!binding)throw invalidCapability();
  return binding;
 }
 private async authorizeCapability(binding:BoundCapability,signal:AbortSignal){
  if(signal.aborted)throw abortFailure(signal);
  try{await whileConnected(this.o.authorize(binding.value,signal),signal);}
  catch(error){
   if(!signal.aborted&&(error as {status?:number}).status===403)this.revoke(binding.value.invocationId);
   throw error;
  }
  if(signal.aborted)throw abortFailure(signal);
  if(this.closed||this.db.prepare('SELECT 1 FROM retired_invocations WHERE invocationId=?').get(binding.value.invocationId))throw invalidCapability();
 }
 /** Both transports pass JSON only after enforcing their input and expansion limits.
  * Reservations and receipts always belong to the capability's original turn. */
 respond(token:string,body:Record<string,unknown>,res:ServerResponse,guard?:InferenceDeliveryGuard){
  const task=this.stream(token,body,res,guard).catch(error=>{if(error instanceof z.ZodError)throw fail('主机事件格式不正确。',502);throw error;}).finally(()=>this.active.delete(task));
  this.active.add(task);return task;
 }
 private async stream(token:string,body:Record<string,unknown>,res:ServerResponse,guard?:InferenceDeliveryGuard){
  const binding=this.capability(token),value=binding.value;
  if(body.model!==value.model)throw fail('模型与本轮绑定不一致。');
  const disconnected=new AbortController(),onClose=()=>disconnected.abort(disconnectedInferenceReader());
  res.once('close',onClose);
  const signal=AbortSignal.any([binding.controller.signal,disconnected.signal,...(guard?[guard.signal]:[])]);
  let readers:Set<AbortController>|undefined,readerId:string|undefined;
  const checkLocal=()=>{
   if(this.closed||this.bindings.get(token)!==binding)throw invalidCapability();
   if(res.destroyed)throw disconnectedInferenceReader();
   if(signal.aborted)throw abortFailure(signal);
   guard?.assertLocal();
  };
  const now=this.o.now??(()=>performance.now());
  let deadline=now()+inferenceResponseTimeoutMs;
  let admitted=false;
  const authorize=async()=>{
   checkLocal();
   if(!admitted){
    await this.authorizeCapability(binding,signal);
    if(guard)await whileConnected(guard.assertActive(),signal);
    checkLocal();guard?.assertSource?.();admitted=true;
   }
  };
  try{
   await authorize();
   const fingerprint=hashBody(body);
   const canSteer=binding.steering?.ownedGrants || (guard && binding.steering?.canSteerNative?.()!==false);
   const steering=canSteer?binding.steering:undefined;
   // Serialize admission only within this native turn. Streaming never holds
   // the lock, and another session has its own capability.
   const count=(steering||value.agent==='codex-native')&&Array.isArray(body.input)?body.input.length:null;
   const key=count!==null?nativeKey(body):null;
   let unlock:(()=>void)|undefined;
   if(steering){
    while(steering.admission)await whileConnected(steering.admission,signal);
    steering.admission=new Promise<void>(resolve=>{unlock=resolve;});
   }
   let requestId:string,submit:boolean;
   try{
    const predecessor=await this.reconcilePrevious(value,fingerprint,key,body,authorize,signal,deadline,steering);
    checkLocal();
    ({requestId,submit}=this.reserve(value,fingerprint,key,count,predecessor,body));
    if(submit&&steering?.ownedGrants?.size){
     const previous=predecessor&&this.db.prepare('SELECT inputCount FROM requests WHERE requestId=?').get(predecessor);
     let appendedInputs=previous?(body.input as {role?:string}[]).slice(Number(previous.inputCount)).filter(item=>item.role==='user').length:0;
     for(const grant of steering.ownedGrants){
      if(grant.requestId!==predecessor)steering.ownedGrants.delete(grant);
      else if(appendedInputs>0){steering.ownedGrants.delete(grant);appendedInputs--;}
      else grant.requestId=requestId;
     }
    }
    if(steering){
     readerId=requestId;readers=steering.readers.get(requestId)??new Set();
     readers.add(disconnected);steering.readers.set(requestId,readers);
    }
   }finally{if(unlock&&steering){delete steering.admission;unlock();}}
   const {model,...bound}=value,input={...bound,requestId};
   let current:unknown;
   if(submit){
    const task=this.o.call('submit',{...input,body}).catch(error=>{
     if(!this.closed&&(error instanceof GroupContextRejected||error instanceof InferenceCapacityRejected)){
      this.db.prepare('UPDATE requests SET completed=1,rejectionCode=? WHERE requestId=? AND jobId IS NULL').run(error instanceof InferenceCapacityRejected?capacityRejectionCode:groupContextRejectionCode,requestId);
     }
     throw error;
    }).finally(()=>this.submitting.delete(requestId));
    this.submitting.set(requestId,task);
    try{current=await whileConnected(task,signal);}catch(error){checkLocal();if(error instanceof GroupContextRejected||error instanceof InferenceSizeError||[401,403].includes((error as {status?:number}).status??0))throw error;/* A lost submit may only be polled. */}
   }else{
    const pending=this.submitting.get(requestId);
    if(pending)try{await whileConnected(pending,signal);}catch(error){checkLocal();if(error instanceof GroupContextRejected||error instanceof InferenceSizeError||[401,403].includes((error as {status?:number}).status??0))throw error;}
   }
   let cursor=0,empty=true;const terminalEvents=new TerminalInferenceEvents();
   for(;;){
    if(!current){
     checkLocal();
     current=await this.readReceipt({...input,after:cursor},signal,deadline);
    }
    // The admitted host connection carries every page. Cancellation and local
    // capability revocation are signals, never fresh membership queries.
    const state=receipt.parse(current);current=undefined;
    checkLocal();this.acceptReceipt(requestId,state.id);
    // A stopped worker cannot resume. Reject before replaying its partial
    // events, otherwise each reconnect opens another apparently live stream.
    if((state.state==='unknown'||state.state==='failed')&&state.failure?.status===413)throw inferenceTooLarge();
    // A local transport failure is not an upstream rejection. Both are terminal
    // once the provider worker has stopped; retries cannot resume that receipt.
    if((state.state==='unknown'||state.state==='failed')&&state.failure?.status&&
       ['native_upstream_rejected','invalid_model','unsupported_reasoning_effort'].includes(state.failure.code)&&
       isProviderRejectionStatus(state.failure.status))throw new ProviderInferenceRejected(state.failure.status,state.failure.code);
    if(state.state==='unknown'||state.state==='failed'&&empty&&!state.events.length)throw new InferenceRequestStopped(state.failure?.code);
    if(state.state==='cancelled')throw new InferenceRequestStopped('native_cancelled');
    if(state.state==='failed'&&state.failure?.code==='native_model_overloaded')throw new InferenceRequestStopped('native_model_overloaded');
    for(const event of state.events){
     if(event.cursor!==cursor+1)throw fail('事件游标发生回退。',502);
     checkLocal();
     empty=false;cursor=event.cursor;
     // This bounds silence, not total generation time. Empty polls cannot
     // extend the budget; only newly delivered events count as progress.
     deadline=now()+inferenceResponseTimeoutMs;
     for(const bytes of terminalEvents.write(Buffer.from(event.data,'base64'))){
      if(!res.headersSent)res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
      if(!res.write(bytes))await waitForInferenceDrain(res,signal,deadline,now);
     }
    }
    checkLocal();
    if(['completed','failed'].includes(state.state)&&!state.hasMore){
     if(empty)throw fail('原推理没有可回传的事件。',502);
     if(state.state==='completed')this.db.prepare('UPDATE requests SET completed=1 WHERE requestId=? AND successorKey IS NULL').run(requestId);
     const tail=terminalEvents.finish();if(tail.length){if(!res.headersSent)res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});res.write(tail);}
     res.end();return;
    }
    if(now()>=deadline)throw fail('模型响应读取超时，可按原请求恢复读取。',504);
    if(!state.hasMore&&!(state.longPoll&&!state.events.length))try{await wait(this.o.pollMs??150,undefined,{signal});}catch(error){checkLocal();throw error;}
   }
  }finally{
   res.off('close',onClose);readers?.delete(disconnected);
   if(readers?.size===0&&readerId&&binding.steering?.readers.get(readerId)===readers)binding.steering.readers.delete(readerId);
  }
 }
 private async handle(req:IncomingMessage,res:ServerResponse){
  const disconnected=new AbortController(),onClose=()=>disconnected.abort(disconnectedInferenceReader());res.once('close',onClose);
  try{
   if(this.closed||req.headers.host!==new URL(this.base).host||req.headers.origin!==undefined||req.method!=='POST'||!['/v1/responses','/v1/authorize'].includes(req.url??''))throw fail('推理桥不接受此来源或操作。',403);
   const auth=req.headers.authorization??'',token=auth.startsWith('Bearer ')?auth.slice(7):'',binding=this.capability(token);
   const signal=AbortSignal.any([binding.controller.signal,disconnected.signal]);
   if(signal.aborted||res.destroyed)throw invalidCapability();
   if(req.url==='/v1/authorize'){await this.authorizeCapability(binding,signal);req.resume();res.writeHead(204,{'Cache-Control':'no-store'});res.end();return;}
   const bytes=await readInferenceBytes(req,localInferenceBodyBytes,false);
   let body:Record<string,unknown>;
   try{body=z.record(z.string(),z.unknown()).parse(JSON.parse(bytes.toString()));}catch{throw fail('推理内容格式不正确。',400);}
   await this.respond(token,body,res);
  }catch(error){
   if(res.destroyed||res.writableEnded)return;
   const status=error instanceof z.ZodError?502:(error as {status?:number}).status??503;
   const message=error instanceof z.ZodError?'主机事件格式不正确。':(error as Error).message;
   if(res.headersSent){res.end(error instanceof InferenceRequestStopped?stoppedInferenceEvent(error):'event: error\ndata: '+JSON.stringify({type:'error',message})+'\n\n');return;}
   if(error instanceof GroupContextRejected)res.setHeader('X-Cloustra-Rejection',groupContextRejectionCode);
   if(error instanceof InferenceRequestStopped)res.setHeader('X-Cloustra-Request-Stopped',error.code);
   if(error instanceof ProviderInferenceRejected){
    res.setHeader('X-Cloustra-Provider-Rejection',String(error.upstreamStatus));
    if(error.optionCode)res.setHeader('X-Cloustra-Provider-Rejection-Code',error.optionCode);
   }
   res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify({error:{message,type:'cloustra_source_error'}}));
  }finally{res.off('close',onClose);}
 }
 async close(){if(this.closed)return;this.closed=true;for(const b of this.bindings.values())b.controller.abort();this.bindings.clear();this.server.closeAllConnections();await new Promise<void>(r=>this.server.close(()=>r()));await Promise.allSettled(this.active);this.db.close();}
}
