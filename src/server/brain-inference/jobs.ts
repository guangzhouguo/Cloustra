import {createHash,randomUUID} from 'node:crypto';import type {DatabaseSync} from 'node:sqlite';
import {inferenceEnvelope,scopedReservationEnvelope,scopedReservationProof,type InferenceEnvelope,type InferenceReceipt,type InferenceState,type InferenceFailure} from '../../shared/brain-inference.js';
import {UnsupportedInferenceOption,modelCapacityFailure} from './provider-rejection.js';
import {nativeTransportDiagnostic,retryableTlsHandshake} from './transport-diagnostics.js';
import {fuelUsage} from '../../shared/group-inference.js';
import {brainCanonical} from '../../shared/brain-messages.js';import {inferenceDatabase} from './database.js';
import {setTimeout as wait} from 'node:timers/promises';
import {Readable} from 'node:stream';
import type {ReadableStream as NodeWebStream} from 'node:stream/web';
const fail=(message:string,status=409)=>Object.assign(Error(message),{status});
type Row={id:string;accountId:string;hostId:string;sessionId:string;requestId:string;fingerprint:string;envelope:string;body:string;state:InferenceState;seq:number};
type ReceiptRow=Pick<Row,'id'|'state'|'envelope'|'fingerprint'>;
type Worker={controller:AbortController;stopped:Promise<void>;confirmCancel:boolean};
type QueuedJob=Pick<Row,'id'|'accountId'|'hostId'|'sessionId'>&{agent:string;parallel:number};
const cancelledBeforeAdmission='cancelled-before-admission';

function insertMissingCancellation(db:DatabaseSync,e:InferenceEnvelope){
 db.prepare("INSERT INTO jobs(id,accountId,hostId,sessionId,requestId,fingerprint,envelope,body,state) VALUES(?,?,?,?,?,?,?,'{}','cancelled') ON CONFLICT(accountId,requestId) DO NOTHING")
  .run(randomUUID(),e.accountId,e.hostId,e.sessionId,e.requestId,cancelledBeforeAdmission,brainCanonical(e));
}
/** Record an actual cancellation, without starting a worker or changing any existing job.
 * The caller must authorize the original envelope before entering this synchronous transaction. */
export function recordUnsubmittedNativeCancellation(db:DatabaseSync,envelope:InferenceEnvelope){
 const e=inferenceEnvelope.parse(envelope);
 if(e.group||e.agent!=='codex-native'||!e.invocationId)throw fail('缺少原生轮次绑定。');
 insertMissingCancellation(db,e);
 const binding=brainCanonical(e);
 const row=db.prepare('SELECT id,state,envelope,fingerprint FROM jobs WHERE accountId=? AND requestId=?').get(e.accountId,e.requestId);
 if(row?.envelope!==binding||row.state!=='cancelled'||row.fingerprint!==cancelledBeforeAdmission)throw fail('原请求已经受理或绑定信息不一致。');
 return {id:String(row.id),state:'cancelled' as const,cursor:0,events:[],hasMore:false};
}
const nativeFailureCodes=new Set(['native_upstream_rejected','native_response_incompatible','native_response_frame_too_large','native_stream_interrupted','native_response_empty','native_request_uncertain','native_request_timeout','native_connect_failed','native_connect_timeout','native_tls_error','native_proxy_unavailable','native_network_unavailable','native_auth_unavailable','native_signed_out','native_account_changed','streaming_only','invalid_model','invalid_body','invalid_request','unsupported_operation']);
type NativeRejection=InferenceFailure & {transport?:ReturnType<typeof nativeTransportDiagnostic>};
async function rejectedResponse(response:Response):Promise<NativeRejection>{
 const failure:NativeRejection={code:'native_response_rejected',status:response.status},reader=response.body?.getReader();if(!reader)return failure;
 const parts:Uint8Array[]=[];let size=0;
 try{for(;;){const chunk=await reader.read();if(chunk.done)break;size+=chunk.value.length;if(size>16384)return failure;parts.push(chunk.value);}const error=JSON.parse(Buffer.concat(parts).toString()).error;if(typeof error?.code==='string'&&nativeFailureCodes.has(error.code)){failure.code=error.code;const transport=nativeTransportDiagnostic(error.transport);if(transport)failure.transport=transport;}}catch{/* Never retain upstream text or credentials in diagnostics. */}finally{await reader.cancel().catch(()=>{});}return failure;
}
/** One owner-head service process. Submitted work is never replayed after a crash. */
export class InferenceJobs {
 private db:DatabaseSync;private running=new Map<string,Promise<void>>();private workers=new Map<string,Worker>();
 private runningSessions=new Set<string>();private serialRunning=false;private closed=false;private closeWork?:Promise<void>;
 private readers=new Map<string,Set<()=>void>>();private admitted=new Set<string>();
 constructor(private o:{directory:string;authorize:(envelope:InferenceEnvelope)=>Promise<unknown>;stream:(actor:string,body:unknown,signal:AbortSignal,envelope:InferenceEnvelope)=>Promise<Response>;responseStopped?:(signal:AbortSignal)=>Promise<boolean>;authorizeScopedReservation?:(envelope:InferenceEnvelope,revision:number)=>Promise<unknown>}){
  this.db=inferenceDatabase(o.directory,'owner-inference-jobs.sqlite');this.db.exec(`CREATE TABLE IF NOT EXISTS jobs(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,accountId TEXT NOT NULL,hostId TEXT NOT NULL,sessionId TEXT NOT NULL,requestId TEXT NOT NULL,fingerprint TEXT NOT NULL,envelope TEXT NOT NULL,body TEXT NOT NULL,state TEXT NOT NULL,UNIQUE(accountId,requestId));
   CREATE TABLE IF NOT EXISTS events(jobId TEXT NOT NULL,cursor INTEGER NOT NULL,data TEXT NOT NULL,PRIMARY KEY(jobId,cursor));
   CREATE TABLE IF NOT EXISTS usage(jobId TEXT PRIMARY KEY,value TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS failures(jobId TEXT PRIMARY KEY,value TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS transport_attempts(jobId TEXT NOT NULL,attempt INTEGER NOT NULL,failure TEXT NOT NULL,PRIMARY KEY(jobId,attempt));
   CREATE TABLE IF NOT EXISTS queue_cursor(id INTEGER PRIMARY KEY,hostId TEXT NOT NULL,sessionId TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS session_cursor(hostId TEXT PRIMARY KEY,sessionId TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS inference_jobs_state_host_session ON jobs(state,hostId,sessionId);
   UPDATE jobs SET state='unknown' WHERE state IN ('submitted','streaming');
   UPDATE jobs SET state='unknown' WHERE state='queued' AND json_extract(envelope,'$.group') IS NOT NULL;`);
  queueMicrotask(()=>this.pump());
 }
 private row(envelope:InferenceEnvelope){
  return this.db.prepare('SELECT id,state,envelope,fingerprint FROM jobs WHERE accountId=? AND requestId=?')
   .get(envelope.accountId,envelope.requestId) as ReceiptRow|undefined;
 }
 private same(row:ReceiptRow,e:InferenceEnvelope){if(row.envelope!==brainCanonical(e))throw fail('请求编号已绑定其他设备、Session 或来源。');}
 state(id:string){const row=this.db.prepare('SELECT id,state FROM jobs WHERE id=?').get(id);if(!row)throw fail('推理回执不存在。',404);return row as {id:string;state:InferenceState};}
 private async authorized(e:InferenceEnvelope){if(this.closed)throw fail('主机推理服务已关闭。',503);await this.o.authorize(e);if(this.closed)throw fail('主机推理服务已关闭。',503);}
 async submit(envelope:InferenceEnvelope,body:unknown,authorizedByGateway=false){
  const e=inferenceEnvelope.parse(envelope);
  if(e.group)throw fail('旧群池执行协议已移除。',410);
  if(!authorizedByGateway)await this.authorized(e);
  if(this.closed)throw fail('主机推理服务已关闭。',503);
  const text=brainCanonical(body),fingerprint=createHash('sha256').update(text).digest('hex');
  let old=this.row(e);
  if(!old){
   // A concurrent reservation fence may win this insert. Only a newly
   // admitted job can wake the worker.
   const insert=this.db.prepare("INSERT INTO jobs(id,accountId,hostId,sessionId,requestId,fingerprint,envelope,body,state) VALUES(?,?,?,?,?,?,?,?,'queued') ON CONFLICT(accountId,requestId) DO NOTHING")
    .run(randomUUID(),e.accountId,e.hostId,e.sessionId,e.requestId,fingerprint,brainCanonical(e),text);
   old=this.row(e)!;
   if(insert.changes){this.admitted.add(old.id);this.pump();}
  }
  this.same(old,e);if(old.fingerprint!==fingerprint&&!(old.state==='cancelled'&&old.fingerprint===cancelledBeforeAdmission))throw fail('同一推理请求不能更改内容。');
  return this.receipt(old,0);
 }
 /** A proven-ended scoped turn can fence its exact pre-submit reservation.
  * The insert never changes existing work, including a concurrent admission. */
 async resolveScopedReservation(envelope:InferenceEnvelope,input:unknown){
  const e=scopedReservationEnvelope.parse(envelope),{revision,fingerprint,jobId}=scopedReservationProof.parse(input);
  if(e.brainId!==e.headId)throw fail('原主机绑定不匹配。',403);
  if(this.closed||!this.o.authorizeScopedReservation)throw fail('主机无法核对此轮预留请求。',503);
  const grant=await this.o.authorizeScopedReservation(e,revision);
  if(!grant||typeof grant!=='object'||!('authorized' in grant)||grant.authorized!==true)throw fail('原轮次未获核准。',403);
  if(this.closed)throw fail('主机推理服务已关闭。',503);
  let row=this.row(e);
  if(!row&&!jobId){
   this.db.prepare("INSERT INTO jobs(id,accountId,hostId,sessionId,requestId,fingerprint,envelope,body,state) VALUES(?,?,?,?,?,?,?,'{}','cancelled') ON CONFLICT(accountId,requestId) DO NOTHING")
    .run(randomUUID(),e.accountId,e.hostId,e.sessionId,e.requestId,fingerprint,brainCanonical(e));
   row=this.row(e);
  }
  if(!row||jobId&&row.id!==jobId)throw fail('原推理回执编号不匹配。');
  this.same(row,e);
  if(row.fingerprint!==fingerprint)throw fail('原请求内容已变化。');
  return {id:row.id,state:row.state};
 }
 /** A local refusal before any upstream request is terminal. Bind it to the hub's
  * original receipt so a network retry cannot lose or replace an earlier job. */


 private receipt(row:ReceiptRow,after:number):InferenceReceipt{const events:Array<{cursor:number;data:string}>=[];let bytes=0;for(const value of this.db.prepare('SELECT cursor,data FROM events WHERE jobId=? AND cursor>? ORDER BY cursor').iterate(row.id,after)){const data=String(value.data);if(events.length&&bytes+data.length>512*1024)break;events.push({cursor:Number(value.cursor),data});bytes+=data.length;}const failure=this.db.prepare('SELECT value FROM failures WHERE jobId=?').get(row.id);const usage=this.db.prepare('SELECT value FROM usage WHERE jobId=?').get(row.id);return {...usage?{usage:JSON.parse(String(usage.value))}:{},id:row.id,state:row.state,cursor:events.at(-1)?.cursor??after,events,hasMore:Number(this.db.prepare('SELECT COALESCE(MAX(cursor),0) AS n FROM events WHERE jobId=?').get(row.id)!.n)>(events.at(-1)?.cursor??after),...failure?{failure:JSON.parse(String(failure.value))}:{}};}




 async poll(envelope:InferenceEnvelope,after:number,authorizedByGateway=false){
  const e=inferenceEnvelope.parse(envelope);if(!Number.isSafeInteger(after)||after<0)throw fail('事件游标不正确。',400);
  if(!authorizedByGateway)await this.authorized(e);
  const row=this.row(e);if(!row)throw fail('推理请求不存在。',404);this.same(row,e);
  return this.receipt(row,after);
 }

 async cancel(envelope:InferenceEnvelope,authorizedByGateway=false){const e=inferenceEnvelope.parse(envelope);if(!authorizedByGateway)await this.authorized(e);const row=this.row(e);
  if(!row){if(e.agent==='codex-native'&&e.invocationId&&!e.group)return recordUnsubmittedNativeCancellation(this.db,e);throw fail('推理请求不存在。',404);}
  this.same(row,e);
  if(row.state==='queued')this.set(row.id,'cancelled');
  else if(['submitted','streaming'].includes(row.state)){
   const worker=this.workers.get(row.id);
   const ownedServer=e.agent==='codex'&&!!e.invocationId&&!e.group;
   const nativeSubscription=e.agent==='codex-native'&&!e.group;
   if(worker&&(ownedServer||nativeSubscription)&&this.o.responseStopped){
    // Stop the actual active reader. Preserve unknown billing; a cancellation
    // becomes terminal only after the worker unwinds and its helper is gone.
    worker.confirmCancel=true;worker.controller.abort();
    const timer=new AbortController();
    try{await Promise.race([worker.stopped,wait(5000,undefined,{signal:timer.signal}).then(()=>{throw fail('原模型执行仍在停止。',503);})]);}
    finally{timer.abort();}
    if(!authorizedByGateway)await this.authorized(e);
   }else{
    this.set(row.id,'unknown');worker?.controller.abort();
   }
  }
  return this.receipt({...row,...this.state(row.id)},0);
 }
 private wake(id:string){for(const done of this.readers.get(id)??[])done();}
 private set(id:string,state:InferenceState){this.db.prepare('UPDATE jobs SET state=? WHERE id=?').run(state,id);this.wake(id);}
 private failure(id:string,value:InferenceFailure){this.db.prepare('INSERT OR IGNORE INTO failures VALUES(?,?)').run(id,JSON.stringify(value));}
 private queued(){
  const last=this.db.prepare('SELECT hostId FROM queue_cursor WHERE id=1').get();
  // Rank indexed queue keys before reading any job metadata.
  return this.db.prepare(`SELECT j.seq FROM jobs j LEFT JOIN session_cursor c ON c.hostId=j.hostId
   WHERE j.state='queued'
   ORDER BY CASE WHEN j.hostId>? THEN 0 ELSE 1 END,j.hostId,
    CASE WHEN j.sessionId>COALESCE(c.sessionId,'') THEN 0 ELSE 1 END,j.sessionId,j.seq
   `).all(last?.hostId??'') as {seq:number}[];
 }
 private pump(){
  if(this.closed)return;
  const queuedJob=this.db.prepare(`SELECT id,accountId,hostId,sessionId,json_extract(envelope,'$.agent') agent,
   CASE WHEN json_extract(envelope,'$.headId') IS NULL THEN 1 ELSE 0 END parallel
   FROM jobs WHERE seq=? AND state='queued'`);
  for(const {seq} of this.queued()){
   const job=queuedJob.get(seq) as QueuedJob|undefined;
   if(!job)continue;
   const session=JSON.stringify([job.accountId,job.hostId,job.agent,job.sessionId]);
   if(this.runningSessions.has(session)||!job.parallel&&this.serialRunning)continue;
   this.runningSessions.add(session);
   if(!job.parallel)this.serialRunning=true;
   const work=this.work(job.id).finally(()=>{
    this.running.delete(job.id);
    this.runningSessions.delete(session);
    if(!job.parallel)this.serialRunning=false;
    this.pump();
   });
   this.running.set(job.id,work);
   void work.catch(()=>{});
  }
 }
 private async stream(row:Row,e:InferenceEnvelope,signal:AbortSignal){
  const body=JSON.parse(row.body),tools=body.tools??[],localToolsOnly=Array.isArray(tools)&&tools.every((t:unknown)=>t&&typeof t==='object'&&'type' in t&&['function','custom'].includes(String(t.type)));
  for(let attempt=1;;attempt++){
   signal.throwIfAborted();
   // work() authorized this dequeue. Only a retry crosses another network wait.

   signal.throwIfAborted();
   const response=await this.o.stream(e.accountId,body,signal,e);if(response.ok)return response;
   const failure=await rejectedResponse(response);
   this.db.prepare('INSERT INTO transport_attempts VALUES(?,?,?)').run(row.id,attempt,JSON.stringify(failure));
   // Nothing has been streamed to the executing Agent, so it cannot have run
   // a tool from this attempt. Never retry hosted tools, auth, or quota denial.
   // Only setup/connect failures prove no POST was sent. A response-header
   // timeout or uncertain response may have consumed quota; never replay it.
   const retryConnect=attempt<3&&['native_network_unavailable','native_connect_failed','native_connect_timeout'].includes(failure.code);
   const retryTls=attempt<2&&failure.code==='native_tls_error'&&retryableTlsHandshake(failure.transport);
   if(!e.group&&localToolsOnly&&(retryConnect||retryTls)&&failure.status===503){await wait(250*attempt,undefined,{signal});continue;}

   // Detailed evidence stays on the supplying host; old clients receive the
   // same terminal receipt and cannot reinterpret it as permission to retry.
   this.failure(row.id,{code:failure.code,status:failure.status});throw fail('主机模型连接暂不可用。',502);
  }
 }
 private async work(id:string){
   const row=this.db.prepare("SELECT * FROM jobs WHERE id=? AND state='queued'").get(id) as Row|undefined;
   if(!row)return;
   const e=inferenceEnvelope.parse(JSON.parse(row.envelope));try{if(!this.admitted.delete(id))await this.authorized(e);}catch{this.set(row.id,'cancelled');return;}if(this.state(row.id).state!=='queued')return;
   this.db.prepare('INSERT INTO queue_cursor VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET hostId=excluded.hostId,sessionId=excluded.sessionId').run(row.hostId,row.sessionId);
   // This durable transition precedes every network operation which could consume quota.
   this.db.prepare("INSERT INTO session_cursor VALUES(?,?) ON CONFLICT(hostId) DO UPDATE SET sessionId=excluded.sessionId").run(row.hostId,row.sessionId);this.set(row.id,'submitted');const controller=new AbortController();let signalStopped!:()=>void;const stopped=new Promise<void>(resolve=>{signalStopped=resolve;});
   const worker={controller,stopped,confirmCancel:false};this.workers.set(row.id,worker);
   let stream:Readable|undefined;
   try{
    const response=await this.stream(row,e,controller.signal);
    if(!response.body)throw fail('主机未返回推理事件。',502);
    // Read the first bytes immediately. While a batch is being authorized,
    // the binary stream coalesces available deltas under bounded backpressure.
    stream=Readable.fromWeb(response.body as NodeWebStream<Uint8Array>,{highWaterMark:65536,signal:controller.signal});
    let cursor=0,buffer='',terminal:InferenceState|undefined;const decoder=new TextDecoder();
    const commit=(bytes:Buffer)=>{
     const state=this.state(row.id).state;if(state==='unknown')throw fail('推理已中止。');
     for(let offset=0;offset<bytes.length;offset+=65536)this.db.prepare('INSERT INTO events VALUES(?,?,?)').run(row.id,++cursor,Buffer.from(bytes.subarray(offset,offset+65536)).toString('base64'));
     if(state==='submitted')this.set(row.id,'streaming');
     buffer+=decoder.decode(bytes,{stream:true});let boundary:number;while((boundary=buffer.search(/\r?\n\r?\n/))>=0){const event=buffer.slice(0,boundary);buffer=buffer.slice(boundary+(buffer[boundary]==='\r'?4:2));const data=event.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');try{const parsed=JSON.parse(data),type=parsed.type;const u=parsed.response?.usage;if(u){const checked=fuelUsage.safeParse({inputTokens:u.input_tokens,outputTokens:u.output_tokens,cachedInputTokens:u.input_tokens_details?.cached_tokens??0});if(checked.success)this.db.prepare('INSERT OR IGNORE INTO usage VALUES(?,?)').run(row.id,JSON.stringify(checked.data));}const capacity=modelCapacityFailure(parsed);if(capacity)this.failure(row.id,{code:capacity,status:503});if(type==='response.completed')terminal='completed';if(type==='response.failed'||type==='response.incomplete'||type==='error')terminal='failed';}catch{/* SSE comments and empty keepalives are not model output. */}}
     // The terminal event ends a Responses request; HTTP EOF may arrive later.
     // Publish its state in the same synchronous step as the event so a native
     // reader can immediately continue with its next tool-result request.
     if(terminal)this.set(row.id,terminal);
     this.wake(row.id);
    };
    for await(const chunk of stream){controller.signal.throwIfAborted();commit(chunk);if(terminal)break;}
    if(!terminal){controller.signal.throwIfAborted();this.set(row.id,'unknown');}
   }catch(error){
    stream?.destroy();
    if(error instanceof UnsupportedInferenceOption){
     this.failure(row.id,{code:error.code,status:400});
     this.set(row.id,'failed');
    }
    else if(worker.confirmCancel&&await this.o.responseStopped?.(controller.signal).catch(()=>false))this.set(row.id,'cancelled');
    else{this.failure(row.id,{code:'inference_transport_or_authorization_failed'});this.set(row.id,'unknown');}
   }finally{signalStopped();stream?.destroy();this.workers.delete(row.id);}
 }
 close(){return this.closeWork??=this.stop();}
 private async stop(){
  this.closed=true;
  for(const id of this.readers.keys())this.wake(id);
  for(const worker of this.workers.values())worker.controller.abort();
  await Promise.allSettled(this.running.values());
  this.db.exec("UPDATE jobs SET state='unknown' WHERE state IN ('submitted','streaming')");
  this.db.close();
 }
}
