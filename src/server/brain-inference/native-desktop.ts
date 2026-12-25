import {codexGuideConfig} from '../guide-runtime.js';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {inferenceDatabase} from './database.js';
import type {NativeReturnPolicy} from './native-route-registry.js';
import {NativeLocalInferenceIngress,type NativeLocalInferenceBinding} from './native-local-ingress.js';
import {z} from 'zod';
import {GroupSupplyUnavailable,type OwnerInferencePolicy} from '../../shared/brain-inference.js';
import type {OwnerInferenceDevice,DeviceInferenceTurn} from './device.js';
import {SentRequestError,type CodexNotification,type CodexRequestOptions} from '../codex-bridge-core.js';

type Rpc={request:<T>(method:string,params?:unknown,options?:CodexRequestOptions)=>Promise<T>;runtimeIdentity:()=>string;coordinated?:()=>boolean;registerRoute?:(id:string,base:string)=>Promise<void>;routeProof?:(id:string,base:string)=>Promise<boolean>;restorePersonalRoute?:(id:string,base:string)=>Promise<boolean>};
type Thread={id:string;runtime:string;policy:string};
type DeviceChoice={accountId:string;policy:OwnerInferencePolicy};
type Turn={threadId:string;turnId:string;invocationId:string;model:string;state:string};
const object=(value:unknown):Record<string,any>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,any>:{};
const fail=()=>Object.assign(Error('原生会话的推理连接需要恢复。请核对设备当前选择的额度来源。'),{status:409});
function checkGroupProvider(params:Record<string,any>,base:string){
 const config=object(params.config);
 if(params.modelProvider&&params.modelProvider!=='openai'||config.model_provider&&config.model_provider!=='openai'||config.openai_base_url&&config.openai_base_url!==base||Object.keys(config).some(key=>key==='model_providers'||key.startsWith('model_providers.'))||params.predictionMode)throw fail();
}
const localHistoryRequired=()=>Object.assign(Error('旧会话的本机归属尚未确认。请在本机来源新建会话，原会话可继续查看历史。'),{status:409});
const sends=new Set(['thread/start','thread/fork','thread/queue/add','thread/queue/start','thread/queue/update','turn/steer','turn/start','thread/settings/update']);
// Only retain routing metadata. Permissions and named permission profiles stay
// in the original native process; this adapter does not serialize/replace them.
const sourceThread=z.object({thread:z.object({id:z.string().min(1).max(256)}),model:z.string().min(1),modelProvider:z.literal('openai'),cwd:z.string().min(1)});
/** Adapts the existing desktop RPC. Never starts a replacement native process,
 * copies credentials, or sends a message on behalf of the user. */
export class NativeDesktopInference {
 private db;
 private ingress:NativeLocalInferenceIngress;
 private live=new Map<string,DeviceInferenceTurn>();
 private pending=new Map<string,Promise<NativeLocalInferenceBinding>>();
 private settling=new Map<string,Promise<void>>();
 private adopting=new Map<string,Promise<void>>();
 private recovering:Promise<void>|null=null;
 private timer:ReturnType<typeof setInterval>|undefined;
 private closed=false;
 private returnPolicyIdentity='';
 private pendingLegacyEligibility=new Set<string>();
 private markers=new Map<string,Promise<void>>();
 constructor(private o:{directory:string;guideEntry?:string;recordReturnPolicy?:(id:string,base:string,policy:NativeReturnPolicy)=>Promise<void>;ordinaryWorkspaceThread?:(id:string)=>boolean;sessionAffiliation?:(id:string)=>'room'|'ordinary'|null;device:Pick<OwnerInferenceDevice,'isManaged'|'policy'|'assertPersonal'|'catalog'|'begin'|'reconcileFinished'>&Partial<Pick<OwnerInferenceDevice,'identity'|'sourceIdentity'|'nativeHostSelection'|'ordinaryNativeHistory'|'nativeHistoryMatchesOwner'|'followsDeviceSelection'>>;rpc:Rpc}){
  this.db=inferenceDatabase(o.directory,'native-desktop.sqlite');
  this.db.exec('CREATE TABLE IF NOT EXISTS threads(id TEXT PRIMARY KEY,runtime TEXT NOT NULL,policy TEXT NOT NULL); CREATE TABLE IF NOT EXISTS turns(threadId TEXT NOT NULL,turnId TEXT NOT NULL,invocationId TEXT NOT NULL,model TEXT NOT NULL,state TEXT NOT NULL,PRIMARY KEY(threadId,turnId));');
  this.db.exec('CREATE TABLE IF NOT EXISTS native_device_sources(threadId TEXT PRIMARY KEY,identity TEXT NOT NULL,pinned INTEGER NOT NULL)');
  this.db.exec('CREATE TABLE IF NOT EXISTS native_room_sources(threadId TEXT PRIMARY KEY,identity TEXT NOT NULL,brainId TEXT NOT NULL)');
  this.db.exec(`BEGIN;
   CREATE TABLE IF NOT EXISTS native_supply_refusals(invocationId TEXT PRIMARY KEY);
   INSERT OR IGNORE INTO native_supply_refusals SELECT invocationId FROM turns WHERE state='unavailable';
   UPDATE turns SET state='released' WHERE state='unavailable';
   UPDATE turns SET state='unknown' WHERE state='active';
   COMMIT;`);
  this.ingress=new NativeLocalInferenceIngress({endpointFile:join(o.directory,'endpoint.json'),resolve:input=>this.admit(input)});
 }
 private thread(id:string){return this.db.prepare('SELECT * FROM threads WHERE id=?').get(id) as Thread|undefined;}
 private turn(threadId:string,turnId:string){return this.db.prepare('SELECT * FROM turns WHERE threadId=? AND turnId=?').get(threadId,turnId) as Turn|undefined;}
 private sourceIdentity(){return this.o.device.sourceIdentity?.()??this.o.device.identity?.();}
 private roomThread(id:unknown):boolean{
  if(typeof id!=='string')return false;
  return this.o.sessionAffiliation?.(id)==='room'||!!this.db.prepare('SELECT 1 FROM native_room_sources WHERE threadId=?').get(id);
 }
 private roomOwner(){
  const receiver=this.sourceIdentity();
  if(!receiver?.brainId)throw fail();
  return {identity:receiver.accountId+':'+receiver.hostId,brainId:receiver.brainId};
 }
 private bindRoom(id:string,expected?:{identity:string;brainId:string}){
  const {identity,brainId}=this.roomOwner();
  if(expected&&(identity!==expected.identity||brainId!==expected.brainId))throw fail();
  const record=this.db.prepare('SELECT identity,brainId FROM native_room_sources WHERE threadId=?').get(id);
  if(record){if(record.identity!==identity||record.brainId!==brainId)throw fail();return;}
  const native=this.db.prepare('SELECT identity FROM native_device_sources WHERE threadId=?').get(id);
  if(native&&native.identity!==identity)throw fail();
  if(this.thread(id)){
   const owned=native?this.o.device.nativeHistoryMatchesOwner?.(id):this.o.device.ordinaryNativeHistory?.(id,true);
   if(!owned)throw fail();
  }
  this.db.exec('SAVEPOINT bind_native_room');
  try{
   this.db.prepare('INSERT INTO native_room_sources VALUES(?,?,?)').run(id,identity,brainId);
   this.db.exec('RELEASE bind_native_room');
  }catch(error){this.db.exec('ROLLBACK TO bind_native_room; RELEASE bind_native_room');throw error;}
 }
 private ordinaryHistory(id:string){
  if(!this.o.ordinaryWorkspaceThread?.(id))return false;
  return this.o.sessionAffiliation?.(id)==='ordinary'?this.o.device.ordinaryNativeHistory?.(id,true):this.o.device.ordinaryNativeHistory?.(id);
 }
 private writeMarker(id:string,base:string,rule:NativeReturnPolicy){
  const selected=this.o.device.policy(),owner=this.sourceIdentity();
  const write=(this.markers.get(id)??Promise.resolve()).catch(()=>{}).then(async()=>{
   const current=this.o.device.policy(),receiver=this.sourceIdentity();
   if(this.closed||selected?.revision!==current?.revision||owner?.accountId!==receiver?.accountId||owner?.hostId!==receiver?.hostId)throw fail();
   await this.o.recordReturnPolicy?.(id,base,rule);
  }).finally(()=>{if(this.markers.get(id)===write)this.markers.delete(id);});
  this.markers.set(id,write);return write;
 }
 private async publishDeviceBinding(id:string,base:string){
  await this.o.rpc.registerRoute?.(id,base);
  await this.recordDeviceEligibility(id,base);
 }
 private async recordDeviceEligibility(id:string,base:string){
  if(!this.o.recordReturnPolicy)return;
  if(this.roomThread(id)){await this.writeMarker(id,base,'pinned');return;}
  const receiver=this.sourceIdentity(),record=this.db.prepare('SELECT identity,pinned FROM native_device_sources WHERE threadId=?').get(id);
  const sameReceiver=!!receiver;
  const legacy=sameReceiver&&!record&&this.o.ordinaryWorkspaceThread?.(id);
  // This marker lets the native GUI release this Mac's own routing override
  // when Cloustra exits. It does not authorize a model call or a cloud user.
  // A thread routed by this Mac's own source follows the desktop: when Cloustra
  // exits the native GUI resumes its own endpoint. Only threads served by another
  // account/host stay pinned. Legacy threads keep their post-release deferral.
  const followsDevice=this.o.sessionAffiliation?.(id)==='ordinary'||
   (record?!record.pinned:sameReceiver&&(legacy?this.ordinaryHistory(id):true));
  await this.writeMarker(id,base,followsDevice?'device':'pinned');
  if(legacy&&!followsDevice)this.pendingLegacyEligibility.add(id);
  else this.pendingLegacyEligibility.delete(id);
 }
 private async refreshDeviceEligibility(){
  if(!this.o.recordReturnPolicy)return;
  const receiver=this.sourceIdentity(),policy=this.o.device.policy();
  const key=receiver&&policy?.mode!=='personal'&&policy?.state==='active'?JSON.stringify([receiver.accountId,receiver.hostId,policy.revision]):'';
  if(!key||key===this.returnPolicyIdentity){this.returnPolicyIdentity=key;return;}
  const rows=this.db.prepare('SELECT id FROM threads').all();
  if(rows.length){
   const base=await this.ingress.listen();
   for(const {id} of rows)await this.recordDeviceEligibility(String(id),base);
  }
  this.returnPolicyIdentity=key;
 }
 private usesOrdinarySelection(id:string){
  return this.o.rpc.coordinated?.()===true&&this.o.device.followsDeviceSelection?.()===true&&
   this.o.sessionAffiliation?.(id)==='ordinary'&&!this.roomThread(id);
 }
 // Only the current route matters. Old session/account/pool bindings are ignored.
 private requestSource(_id:string,policy=this.o.device.policy(),_receiver=this.sourceIdentity()){
  if(policy?.sharedHost)return {poolId:policy.sharedHost.poolId,ownerBrainId:undefined};
  return policy?.mode==='group-pool'?{poolId:policy.poolId,ownerBrainId:policy.brainId}:null;
 }
 /** Publish the next-turn rule read by the native transport before it sends.
  * Unloading a previously bound runtime can then happen lazily on that same thread. */
 async publishDeviceSource(policy:OwnerInferencePolicy){
  const receiver=this.sourceIdentity();
  if(!this.o.recordReturnPolicy)return;
  if(!receiver||receiver.hostId!==policy.deviceId||policy.state!=='active')throw fail();
  const rows=this.db.prepare(`SELECT t.id,s.pinned FROM threads t LEFT JOIN native_device_sources s ON s.threadId=t.id
   WHERE NOT EXISTS(SELECT 1 FROM turns w WHERE w.threadId=t.id AND w.state!='released'
    AND (w.state!='terminal' OR ?))`).all(Number(policy.mode!=='personal'));
  if(!rows.length)return;
  const base=await this.ingress.listen();
  for(let offset=0;offset<rows.length;offset+=32){
   const batch=await Promise.allSettled(rows.slice(offset,offset+32).map(async row=>{
    const id=String(row.id);
    if(this.roomThread(id)){await this.writeMarker(id,base,'pinned');return;}
    const localOrdinary=this.o.sessionAffiliation?.(id)==='ordinary';
    if(row.pinned===1&&!localOrdinary)return;
    const ordinary=localOrdinary||row.pinned===0||this.ordinaryHistory(id);
    if(ordinary)await this.writeMarker(id,base,policy.mode==='personal'?'return':'device');
   }));
   const failed=batch.find(result=>result.status==='rejected');
   if(failed?.status==='rejected')throw failed.reason;
  }
 }
 /** Use the verified original desktop process on the designated device.
  * Only the native runtime handles its configured provider and credentials. */
 private async prepareNativeHost(id:string|undefined,selection:string){
  const runtime=this.runtime();
  const current=()=>{
   if(!this.o.rpc.coordinated?.()||this.runtime()!==runtime||this.o.device.nativeHostSelection?.()!==selection||
      id&&!this.usesOrdinarySelection(id))throw fail();
  };
  const checkLogin=async()=>{
   current();
   const login=object(await this.o.rpc.request('account/read',{refreshToken:false}));
   current();
   if(object(login.account).type!=='chatgpt')throw Error('本人主机的原生 Codex 需要已登录的 ChatGPT 订阅。');
  };
  await checkLogin();
  if(id&&this.thread(id)){
   const hostId=this.sourceIdentity()?.hostId;
   const record=this.db.prepare('SELECT identity FROM native_device_sources WHERE threadId=?').get(id);
   if(!hostId||record&&!String(record.identity).endsWith(':'+hostId))throw fail();
   if(!await this.restoreLocalThread(id,current))throw fail();
   await checkLogin();
  }
  return current;
 }
 private async restoreLocalThread(id:string,checkNativeHost?:()=>void){
  if(this.roomThread(id))return false;
  const policy=this.o.device.policy(),identity=this.sourceIdentity();
  if(!policy||!checkNativeHost&&policy.mode!=='personal'||policy.state!=='active'||!policy.deviceId||policy.deviceId!==identity?.hostId||!this.thread(id))return false;
  checkNativeHost?.();
  // The original native turn has ended at `terminal`. Its cloud receipt can
  // still be reconciled from the turns table after restoring the native route.
  if(this.db.prepare("SELECT 1 FROM turns WHERE threadId=? AND state NOT IN ('released','terminal')").get(id))throw fail();
  const base=await this.ingress.listen();
  const live=this.o.device.policy();
  checkNativeHost?.();
  if(live?.mode!==policy.mode||live.revision!==policy.revision||live.deviceId!==identity.hostId)throw fail();
  await this.writeMarker(id,base,'return');
  checkNativeHost?.();
  if(this.o.device.policy()?.revision!==policy.revision)throw fail();
  if(!await this.o.rpc.restorePersonalRoute?.(id,base))throw fail();
  const current=this.o.device.policy(),receiver=this.sourceIdentity();
  checkNativeHost?.();
  if(current?.mode!==policy.mode||current.state!=='active'||current.revision!==policy.revision||current.deviceId!==identity.hostId||
     receiver?.accountId!==identity.accountId||receiver.hostId!==identity.hostId)throw fail();
  this.db.exec('BEGIN IMMEDIATE');
  try{
   this.db.prepare('DELETE FROM threads WHERE id=?').run(id);
   this.db.prepare('DELETE FROM native_device_sources WHERE threadId=?').run(id);
   this.db.exec('COMMIT');
  }catch(error){this.db.exec('ROLLBACK');throw error;}
  return true;
 }
 async restoreLocalSources(){
  for(const {id} of this.db.prepare('SELECT id FROM threads').all()){
   try{await this.restoreLocalThread(String(id));}catch{/* The original route remains fenced while its runtime is busy or unavailable. */}
  }
 }
 bindingStatus(id:string):{source:'owner-brain'|'group-pool';binding:'same-process'|'needs-restore'}|undefined{
  const thread=this.thread(id);
  if(!thread){
   if(!this.closed&&this.o.rpc.coordinated?.()&&this.roomThread(id))return {source:'owner-brain',binding:'needs-restore'};
   return;
  }
  const group=!this.roomThread(id)&&!!this.o.device.policy()?.sharedHost;
  return {source:group?'group-pool':'owner-brain',binding:!this.closed&&thread.runtime===this.o.rpc.runtimeIdentity()?'same-process':'needs-restore'};
 }
 async settingsCatalog(id:string){
  const room=this.roomThread(id),ordinary=!room&&this.o.sessionAffiliation?.(id)==='ordinary';
  await this.o.device.isManaged(room?'owner-brain':ordinary?'native-desktop':undefined);
  const host=ordinary&&this.o.device.nativeHostSelection?.();
  if(host)return null;
  // Model choices describe the next request. Reading the picker must not try
  // to unload, rebind, or restore the currently running native session.
  const selected=this.o.device.policy();
  if(ordinary&&selected?.deviceId){
   if(selected.mode==='personal')return null;
   if(selected.sharedHost)return this.groupSettingsCatalog(false);
   if(selected.mode==='owner-brain')return this.ownerSettingsCatalog();
   if(selected.mode==='group-pool')return this.groupSettingsCatalog(!!selected.brainId);
  }
  if(room){
   if(this.thread(id))this.bindRoom(id);
   const catalog=await this.o.device.catalog('owner-brain');if(catalog?.source!=='owner-brain')throw fail();return catalog;
  }
  const policy=this.o.device.policy();
  if(this.thread(id))await this.restoreLocalThread(id);
  if(!this.thread(id)){
   if(policy?.sharedHost)return this.groupSettingsCatalog(false);
   if(policy?.mode==='owner-brain'&&policy.deviceId)return this.ownerSettingsCatalog();
   if(policy?.mode!=='group-pool'||!policy.brainId&&!policy.deviceId)return null;
   this.requestSource('',policy);
   return this.groupSettingsCatalog(!!policy.brainId);
  }
  // A native restart does not change the durable source of this thread.
  // An unavailable Mini must not expose the receiver's personal catalog.
  const pool=this.requestSource(id,policy);
  if(pool)return this.groupSettingsCatalog(!!pool.ownerBrainId);
  return this.ownerSettingsCatalog();
 }
 private async ownerSettingsCatalog(){
  const catalog=await this.o.device.catalog('owner-brain');
  if(!catalog||catalog.source!=='owner-brain'&&!(catalog.source==='group-pool'&&catalog.ownerSubscription===true))throw fail();
  return catalog;
 }
 private async groupSettingsCatalog(ownerPinned:boolean){
  const catalog=await this.o.device.catalog('group-pool');
  if(catalog?.source!=='group-pool'||ownerPinned&&catalog.ownerSubscription!==true)throw fail();
  return catalog;
 }
 inventory(){
  return {sessions:(this.db.prepare('SELECT id FROM threads').all() as Array<{id:string}>).map(({id})=>({id,agent:'codex-native'})),inFlight:Number(this.db.prepare("SELECT count(*) AS n FROM turns WHERE state!='released'").get()!.n)};
 }
 /** Listening after a backend restart restores the exact URL held by the
  * still-running original process, without touching its turn or tools. */
 async start(){
  const threads=this.db.prepare('SELECT id FROM threads').all() as Array<{id:string}>;
  if(threads.length){
   const base=await this.ingress.listen(),local=this.o.device.policy();
   if(local?.mode==='personal'&&local.deviceId&&local.state==='active'){await this.restoreLocalSources();for(const {id} of threads)if(this.roomThread(id))await this.publishDeviceBinding(id,base);}
   else for(const {id} of threads)await this.publishDeviceBinding(id,base);
  }
  if(!this.timer){this.timer=setInterval(()=>void this.reconcile().catch(()=>{}),10000);this.timer.unref();}
  await this.reconcile();
 }
 private runtime(){const value=this.o.rpc.runtimeIdentity();if(!value||this.closed)throw fail();return value;}
 private checkedThread(id:string){const thread=this.thread(id);if(!thread||thread.runtime!==this.runtime())throw fail();return thread;}
 private async verifyThread(id:string){
  const thread=this.thread(id);if(!thread)throw fail();
  if(this.o.rpc.coordinated?.()){
   const runtime=this.runtime(),base=await this.ingress.listen();
   if(!await this.o.rpc.routeProof?.(id,base)||runtime!==this.runtime())throw fail();
   if(thread.runtime!==runtime)this.db.prepare('UPDATE threads SET runtime=? WHERE id=?').run(runtime,id);
  }else this.checkedThread(id);
 }
 private async adoptChild(id:string){
  if(this.thread(id))return;const existing=this.adopting.get(id);if(existing)return existing;
  const work=(async()=>{
   const read=object(await this.o.rpc.request('thread/read',{threadId:id,includeTurns:false})),thread=object(read.thread);
   const parent=object(object(object(thread.source).subAgent).thread_spawn).parent_thread_id??(this.o.rpc.coordinated?.()?thread.forkedFromId:undefined);
   if(thread.id!==id||typeof parent!=='string'||!this.thread(parent))throw fail();
   const room=this.roomThread(parent);await this.o.device.isManaged(room?'owner-brain':undefined);
   const owner=room?this.roomOwner():undefined;
   if(room)this.bindRoom(parent,owner);
   // Adopt the verified parent's group selection only. The child's thread ID
   // gets its own lease, provider history scope, request IDs and permissions.
   const inherited=room?null:this.requestSource(parent);
   if(!room)for(const [key,lease] of this.live){
    if(key.startsWith(parent+':')&&lease.policy&&JSON.stringify(this.requestSource('',lease.policy))!==JSON.stringify(inherited))throw fail();
   }
   await this.verifyThread(parent);const runtime=this.runtime();
   if(this.o.rpc.coordinated?.()&&!await this.o.rpc.routeProof?.(id,await this.ingress.listen()))throw fail();
   // This is the actual already-running child, not a copy of parent permissions.
   const original=sourceThread.parse(this.o.rpc.coordinated?.()?{thread,model:thread.model,modelProvider:thread.modelProvider,cwd:thread.cwd}:await this.o.rpc.request('thread/resume',{threadId:id,excludeTurns:true}));
   if(original.thread.id!==id||runtime!==this.runtime()||!room&&JSON.stringify(inherited)!==JSON.stringify(this.requestSource(parent)))throw fail();
   this.db.exec('BEGIN IMMEDIATE');
   try{
    if(room){this.bindRoom(parent,owner);this.bindRoom(id,owner);}
    this.db.prepare('INSERT OR IGNORE INTO threads VALUES(?,?,?)').run(id,runtime,JSON.stringify(original));
    this.db.exec('COMMIT');
   }catch(error){this.db.exec('ROLLBACK');throw error;}
  })().finally(()=>this.adopting.delete(id));this.adopting.set(id,work);return work;
 }
 private async settleRecordedTerminals(threadId:string|null=null){
  const rows=this.db.prepare("SELECT threadId,turnId FROM turns WHERE state='terminal' AND (? IS NULL OR threadId=?)").all(threadId,threadId) as Pick<Turn,'threadId'|'turnId'>[];
  for(const row of rows){
   if(this.closed)return;
   if(!this.pending.has(row.threadId+':'+row.turnId))await this.settle(row.threadId,row.turnId);
  }
 }
 /** Recover only terminal evidence from native history. A timeout, missing
  * turn, transport disconnect or active turn cannot release a lease. */
 async reconcile(){
  if(this.closed)return;if(this.recovering)return this.recovering;
  this.recovering=(async()=>{
   await this.settleRecordedTerminals();
   await this.refreshDeviceEligibility();
   const ids=this.db.prepare("SELECT DISTINCT threadId FROM turns WHERE state IN ('active','unknown')").all() as Array<{threadId:string}>;
   for(const {threadId} of ids){
    if(this.closed)return;let cursor:string|undefined;
    for(let page=0;page<5;page++){
     const result=object(await this.o.rpc.request('thread/turns/list',{threadId,limit:100,sortDirection:'desc',itemsView:'notLoaded',...cursor?{cursor}:{}}));
     if(!Array.isArray(result.data))break;
     for(const turn of result.data)await this.onEvent({method:'turn/completed',params:{threadId,turn}});
     if(typeof result.nextCursor!=='string'||!result.nextCursor||result.nextCursor===cursor)break;cursor=result.nextCursor;
    }
   }
  })().finally(()=>{this.recovering=null;});return this.recovering;
 }
 async route<T>(method:string,value:unknown,options:CodexRequestOptions|undefined,send:(params:unknown,nativeBaseUrl?:string)=>Promise<T>):Promise<T>{
  if(method!=='thread/resume'&&!sends.has(method))return send(object(value));
  // A plain resume joins an already loaded runtime to read its native settings.
  // It must not adopt a new supply, unload an active turn, or require that supply
  // to be online. Future-turn settings likewise belong to the loaded native
  // runtime. Cold loading and explicit resume selectors still use routing.
  const snapshot=object(value);
  const settingsRead=method==='thread/resume'&&snapshot.excludeTurns===true&&Object.keys(snapshot).every(key=>key==='threadId'||key==='excludeTurns');
  if((settingsRead||method==='thread/settings/update')&&!options?.requireManagedRoute&&typeof snapshot.threadId==='string'){
   let cursor:string|undefined;const seen=new Set<string>();
   for(let page=0;page<100;page++){
    const loaded=object(await this.o.rpc.request('thread/loaded/list',cursor?{cursor}:{}));
    if(!Array.isArray(loaded.data))break;
    if(loaded.data.includes(snapshot.threadId))return send(snapshot);
    if(typeof loaded.nextCursor!=='string'||!loaded.nextCursor||seen.has(loaded.nextCursor))break;
    cursor=loaded.nextCursor;seen.add(cursor);
   }
  }
  const steer=object(value),steered=method==='turn/steer'&&typeof steer.threadId==='string'&&typeof steer.expectedTurnId==='string'
   ?this.live.get(steer.threadId+':'+steer.expectedTurnId):undefined;
  if(steered?.sourceDevice){
   let base:string;
   try{
    const binding=this.nativeBinding({threadId:steer.threadId,turnId:steer.expectedTurnId},steered);
    await binding.assertRoute!();binding.assertSource!();
    base=await this.ingress.listen();checkGroupProvider(steer,base);
   }catch(error){throw new SentRequestError(error instanceof Error?error.message:'原轮次已结束。','not-sent');}
   return this.o.rpc.coordinated?.()?send(steer,base):send(steer);
  }
  // A personal turn has no managed lease. Starting to adopt its thread here
  // would try to unload the task receiving the input. The native steer RPC
  // atomically matches expectedTurnId and cannot create a turn.
  if(method==='turn/steer'&&typeof steer.threadId==='string'&&typeof steer.expectedTurnId==='string'&&steer.expectedTurnId.length>0&&
     Array.isArray(steer.input)&&Object.keys(steer).every(k=>['threadId','expectedTurnId','input','clientUserMessageId'].includes(k))&&
     !options?.inferenceSource&&!options?.requireManagedRoute&&!options?.collaborationSession&&this.o.rpc.coordinated?.()&&
     !this.thread(steer.threadId)&&!this.roomThread(steer.threadId)&&this.o.sessionAffiliation?.(steer.threadId)==='ordinary')return send(steer);
  let params=object(value),create=false,runtime='',managedBase:string|undefined,groupSource:ReturnType<NativeDesktopInference['requestSource']>=null;
  const room=options?.collaborationSession===true||this.roomThread(params.threadId);
  let adoptingOriginal=false,roomIdentity:{identity:string;brainId:string}|undefined;
  try{
   let parent=typeof params.threadId==='string'?this.thread(params.threadId):undefined;
   const ordinary=!room&&options?.inferenceSource!=='group-pool'&&(typeof params.threadId==='string'
    ?this.o.sessionAffiliation?.(params.threadId)==='ordinary':method==='thread/start'&&options?.ordinaryWorkspaceSession===true);
   await this.o.device.isManaged(room?'owner-brain':ordinary?'native-desktop':undefined);
   // Resolve the read-only glossary only after the loaded-thread check.
   // Never turn a hot join into a settings change or affect the route policy.
   const guide=ordinary&&options?.ordinaryWorkspaceSession&&(method==='thread/start'||settingsRead)
    &&!options.requireManagedRoute?this.o.guideEntry:undefined;
   const withGuide=()=>guide?{...params,config:{...object(params.config),...codexGuideConfig(guide)}}:params;
   const host=ordinary&&this.o.device.nativeHostSelection?.();
   if(host){
    if(params.config!=null||params.modelProvider!=null||params.predictionMode!=null)throw fail();
    const assertCurrent=await this.prepareNativeHost(params.threadId,host);
    assertCurrent();
    return send(withGuide());
   }
   if(room){
    if(options?.inferenceSource==='group-pool')throw fail();
    roomIdentity=this.roomOwner();
    if(parent)this.bindRoom(parent.id);
   }
   const policy=this.o.device.policy(),deviceOwner=room||policy?.mode==='owner-brain'&&!!policy.deviceId;
   if(parent&&!options?.inferenceSource&&await this.restoreLocalThread(parent.id))parent=undefined;
   // Reads of history do not bind a thread. A cold original can load on the
   // same ID only through the proxy that owns native loading and permissions.
   const adoptablePool=!room&&policy?.mode==='group-pool'&&(policy.brainId||policy.deviceId)
    ?this.requestSource('',policy):null;
   const privatePool=adoptablePool?.ownerBrainId?adoptablePool:null;
   if(!room&&options?.inferenceSource==='owner-brain'&&policy?.mode==='group-pool'&&!privatePool)throw fail();
   if(options?.inferenceSource==='group-pool'&&policy?.mode!=='group-pool')throw fail();
   if(!parent&&(adoptablePool||deviceOwner)&&typeof params.threadId==='string'&&sends.has(method)&&method!=='thread/start'){
    if(!this.o.rpc.coordinated?.())throw fail();
    try{await this.o.rpc.request('thread/resume',{threadId:params.threadId,excludeTurns:true},{requireManagedRoute:true});}
    catch(error){
     // The resume can be uncertain while this message itself has yet to be dispatched.
     if(error instanceof SentRequestError&&error.delivery==='unknown')throw new SentRequestError('额度路由尚未完成切换，本条消息未发送。','not-sent');
     throw error;
    }
    parent=this.thread(params.threadId);if(!parent)throw fail();
   }
   if(method==='thread/resume'&&options?.inferenceSource==='owner-brain'&&(!this.o.rpc.coordinated?.()||!parent&&!privatePool&&!deviceOwner))throw fail();
   if(method==='thread/resume'&&!parent&&(adoptablePool||deviceOwner)){
    if(!this.o.rpc.coordinated?.()||typeof params.threadId!=='string')throw fail();
    const catalog=await this.o.device.catalog(!room&&policy?.sharedHost?'group-pool':deviceOwner?'owner-brain':'group-pool');
    if(!catalog||privatePool&&!catalog.ownerSubscription||catalog.catalogState===undefined&&params.model&&!catalog.models.some(m=>m.id===params.model))throw fail();
    managedBase=await this.ingress.listen();checkGroupProvider(params,managedBase);
    create=true;adoptingOriginal=true;runtime=this.runtime();groupSource=adoptablePool;
   }else if(method==='thread/start'||method==='thread/fork'){
    const source=!!options?.inferenceSource||!!parent;
    if(source||policy?.mode==='owner-brain'||policy?.mode==='group-pool'){
     const group=!room&&(policy?.mode==='group-pool'||!!policy?.sharedHost);
     if(parent&&!room)this.requestSource(params.threadId,policy);
     groupSource=room?null:this.requestSource('',policy);
     if(method==='thread/fork'){if(!parent)throw fail();await this.verifyThread(params.threadId);if(params.predictionMode)throw fail();}
     const catalog=await this.o.device.catalog(group?'group-pool':'owner-brain');if(!catalog||privatePool&&!catalog.ownerSubscription)throw fail();
     const original=parent?sourceThread.parse(await this.o.rpc.request('thread/resume',{threadId:params.threadId,excludeTurns:true})):null;
     const model=params.model??(original?.model??catalog.models[0]?.id);
     if(catalog.catalogState===undefined&&!catalog.models.some(m=>m.id===model)||params.modelProvider&&params.modelProvider!=='openai')throw fail();
     const base=await this.ingress.listen();runtime=this.runtime();if(group||room)checkGroupProvider(params,base);
     params={...params,model,modelProvider:'openai',config:{...object(params.config),openai_base_url:base}};create=true;if(this.o.rpc.coordinated?.())managedBase=base;
    }else this.o.device.assertPersonal();
   }else if(parent){
    const selectedPool=room?null:this.requestSource(params.threadId);
    const base=await this.ingress.listen();if(room||privatePool||selectedPool)checkGroupProvider(params,base);await this.o.rpc.registerRoute?.(params.threadId,base);
    if(this.o.rpc.coordinated?.())managedBase=base;else this.checkedThread(params.threadId);
    if(sends.has(method)){
     await this.reconcile();
     const catalog=await this.o.device.catalog(selectedPool?'group-pool':'owner-brain');if(!catalog||catalog.catalogState===undefined&&params.model&&!catalog.models.some(m=>m.id===params.model))throw fail();
    }
   }else if(sends.has(method)){
    this.o.device.assertPersonal();
   }
   if(!parent&&!create&&!managedBase&&(!policy||policy.mode==='personal'))params=withGuide();
  }catch(error){if(error instanceof SentRequestError)throw error;throw new SentRequestError(error instanceof Error?error.message:'原生推理连接尚未确认。','not-sent');}
  const result=await (managedBase?send(params,managedBase):send(params));
  // A failure here is an uncertain original creation. It must NOT be marked
  // not-sent or automatically retried with a second native thread.
  if(create){
   const original=sourceThread.parse(result);if(runtime!==this.runtime())throw fail();
   if(adoptingOriginal){
    if(original.thread.id!==params.threadId||!managedBase||!await this.o.rpc.routeProof?.(original.thread.id,managedBase)||runtime!==this.runtime())throw fail();
    const current=room?null:this.requestSource('');
    const active=this.o.device.policy();
    if(!room&&(groupSource?JSON.stringify(current)!==JSON.stringify(groupSource):!active?.deviceId||active.mode!=='owner-brain'||active.state!=='active'))throw fail();
   }
   this.db.exec('BEGIN IMMEDIATE');
   try{
    if(room)this.bindRoom(original.thread.id,roomIdentity);
    const existing=adoptingOriginal&&this.thread(original.thread.id);
    if(existing){
     if(existing.runtime!==runtime)throw fail();
    }else{
     this.db.prepare('INSERT INTO threads VALUES(?,?,?)').run(original.thread.id,runtime,JSON.stringify(original));
     const identity=this.sourceIdentity();
     if(identity)this.db.prepare('INSERT OR REPLACE INTO native_device_sources VALUES(?,?,?)').run(original.thread.id,identity.accountId+':'+identity.hostId,Number(!!options?.inferenceSource&&!options.deviceSelection));
    }
    this.db.exec('COMMIT');
   }catch(error){this.db.exec('ROLLBACK');throw error;}
   await this.publishDeviceBinding(original.thread.id,await this.ingress.listen());
  }
  if(managedBase&&!create&&typeof params.threadId==='string')await this.verifyThread(params.threadId);
  return result;
 }
 async admit(input:{threadId:string;turnId:string;model:string}):Promise<NativeLocalInferenceBinding>{
  if(!this.thread(input.threadId))await this.adoptChild(input.threadId);
  const key=input.threadId+':'+input.turnId;
  const prior=this.live.get(key);
  if(prior?.sourceDevice){
   const recorded=this.turn(input.threadId,input.turnId);
   if(recorded?.model!==input.model||recorded.state!=='active')throw fail();
   const binding=this.nativeBinding(input,prior);await binding.assertRoute!();binding.assertSource!();return binding;
  }
  const room=this.roomThread(input.threadId);
  await this.o.device.isManaged(room?'owner-brain':prior?undefined:'admission');
  const policy=this.o.device.policy(),receiver=this.sourceIdentity();
  if(room)this.bindRoom(input.threadId);
  if(!room&&policy?.mode==='personal'&&policy.deviceId&&policy.state==='active'){
   if(this.usesOrdinarySelection(input.threadId))throw fail();
   const pinned=receiver?.hostId===policy.deviceId&&this.db.prepare('SELECT 1 FROM native_device_sources WHERE threadId=? AND pinned=1 AND identity=?').get(input.threadId,receiver.accountId+':'+receiver.hostId);
   if(!pinned)throw localHistoryRequired();
  }
  const selectedPool=room?null:this.requestSource(input.threadId,policy,receiver);
  const choice=!room&&policy&&receiver&&this.usesOrdinarySelection(input.threadId)?{accountId:receiver.accountId,policy}:undefined;
  await this.verifyThread(input.threadId);
  const existing=this.pending.get(key);
  const saved=this.turn(input.threadId,input.turnId);
  if(saved?.state==='released'&&saved.model===input.model&&this.db.prepare(
   'SELECT 1 FROM native_supply_refusals WHERE invocationId=?').get(saved.invocationId))throw new GroupSupplyUnavailable();
  if(saved&&saved.model!==input.model||saved&&['terminal','released','unknown'].includes(saved.state))throw fail();
  if(existing)return existing;
  const live=this.live.get(key);if(live)return this.nativeBinding(input,live);
  const work=this.acquire(input,key,selectedPool?'group-pool':'owner-brain',choice).finally(()=>this.pending.delete(key));this.pending.set(key,work);return work;
 }
 private async acquire(input:{threadId:string;turnId:string;model:string},key:string,source:'group-pool'|'owner-brain',choice?:DeviceChoice):Promise<NativeLocalInferenceBinding>{
  await this.settleRecordedTerminals(input.threadId);
  const current=object(await this.o.rpc.request('thread/turns/list',{threadId:input.threadId,limit:1,sortDirection:'desc',itemsView:'notLoaded'}));
  if(!Array.isArray(current.data)||current.data[0]?.id!==input.turnId||current.data[0]?.status!=='inProgress')throw fail();
  await this.verifyThread(input.threadId);
  if(this.turn(input.threadId,input.turnId))throw fail();
  const invocationId=randomUUID();
  this.db.prepare("INSERT INTO turns VALUES(?,?,?,?,'active')").run(input.threadId,input.turnId,invocationId,input.model);
  let lease:DeviceInferenceTurn;
  try{lease=await this.o.device.begin({sessionId:input.threadId,agent:'codex-native',invocationId,model:input.model,requiredSource:source});}
  catch(error){
   if(error instanceof GroupSupplyUnavailable){
    this.db.exec('SAVEPOINT refuse_native_turn');
    try{
     this.db.prepare('INSERT OR IGNORE INTO native_supply_refusals VALUES(?)').run(invocationId);
     this.db.prepare("UPDATE turns SET state='released' WHERE invocationId=?").run(invocationId);
     this.db.exec('RELEASE refuse_native_turn');
    }catch(cause){this.db.exec('ROLLBACK TO refuse_native_turn; RELEASE refuse_native_turn');throw cause;}
   }else this.db.prepare("UPDATE turns SET state='unknown' WHERE invocationId=? AND state='active'").run(invocationId);
   throw error;
  }
  try{
   if(choice){
    const expected=choice.policy,actual=lease.policy;
    if(lease.sourceDevice?.accountId!==choice.accountId||lease.sourceDevice.hostId!==expected.deviceId||
       actual.deviceId!==expected.deviceId||actual.revision!==expected.revision||actual.mode!==expected.mode||
       actual.poolId!==expected.poolId||actual.brainId!==expected.brainId||this.sourceIdentity()?.accountId!==choice.accountId)throw fail();
   }
   if(this.roomThread(input.threadId)){this.bindRoom(input.threadId);if(lease.policy.mode!=='owner-brain'||lease.policy.brainId!==this.sourceIdentity()?.brainId)throw fail();}
   else this.requestSource(input.threadId,lease.policy,this.sourceIdentity());
  }catch(error){
   try{
    await lease.finish('completed');
    this.db.prepare("UPDATE turns SET state='released' WHERE threadId=? AND turnId=?").run(input.threadId,input.turnId);
   }catch{
    this.db.prepare("UPDATE turns SET state='unknown' WHERE threadId=? AND turnId=?").run(input.threadId,input.turnId);
   }
   throw error;
  }
  this.live.set(key,lease);
  if(this.closed||this.turn(input.threadId,input.turnId)?.state!=='active'){
   await this.settle(input.threadId,input.turnId);throw fail();
  }
  return this.nativeBinding(input,lease);
 }
 private nativeBinding({threadId,turnId}:{threadId:string;turnId:string},lease:DeviceInferenceTurn):NativeLocalInferenceBinding{
  if(!lease.connection)throw fail();
  const runtime=this.runtime();
  const assertCurrent=()=>{if(this.closed||this.live.get(threadId+':'+turnId)!==lease||this.o.rpc.runtimeIdentity()!==runtime)throw fail();};
  const assertRoute=async()=>{assertCurrent();await this.verifyThread(threadId);assertCurrent();};
  const assertSource=()=>{
   if(this.turn(threadId,turnId)?.state!=='active')throw fail();
   const current=this.o.device.policy();
   if(lease.sourceDevice){
    const receiver=this.sourceIdentity();
    if(receiver?.accountId!==lease.sourceDevice.accountId||receiver.hostId!==lease.sourceDevice.hostId)throw fail();
   }else if(this.roomThread(threadId)){
    this.bindRoom(threadId);
    if(lease.policy.mode!=='owner-brain'||lease.policy.brainId!==this.sourceIdentity()?.brainId)throw fail();
   }else if(current?.state==='draining'){
    const serving=lease.policy;
    if(current.servingRevision!==serving.revision||current.mode!==serving.mode||current.brainId!==serving.brainId||current.poolId!==serving.poolId)throw fail();
    this.requestSource(threadId,serving);
   }else this.requestSource(threadId,current);
  };
  return {threadId,turnId,connection:lease.connection,respond:lease.respond,assertRoute,assertCurrent,assertSource,
   assertActive:async signal=>{await lease.assertActive(signal);await assertRoute();assertSource();}};
 }
 async onEvent(event:CodexNotification){
  if(this.closed||event.method!=='turn/completed')return;
  const p=object(event.params),turn=object(p.turn);
  if(typeof p.threadId!=='string'||typeof turn.id!=='string'||!['completed','interrupted','failed'].includes(turn.status)||!this.thread(p.threadId))return;
  const row=this.turn(p.threadId,turn.id);
  if(!row){this.db.prepare("INSERT INTO turns VALUES(?,?,?,?,'released')").run(p.threadId,turn.id,randomUUID(),'');this.ingress.revoke(p.threadId,turn.id);return;}
  if(row.state==='released')return;
  this.db.prepare("UPDATE turns SET state='terminal' WHERE threadId=? AND turnId=?").run(p.threadId,turn.id);
  this.ingress.revoke(p.threadId,turn.id);
  // An admission in flight observes the durable terminal flag when it returns.
  if(!this.pending.has(p.threadId+':'+turn.id))await this.settle(p.threadId,turn.id);
 }
 private async settle(threadId:string,turnId:string){
  const key=threadId+':'+turnId,previous=this.settling.get(key);if(previous)return previous;
  const task=(async()=>{
   const row=this.turn(threadId,turnId);if(!row||row.state==='released')return;
   const lease=this.live.get(key);
   if(row.state!=='terminal'){await lease?.finish('unknown');return;}
   try{if(lease)await lease.finish('completed');else await this.o.device.reconcileFinished(threadId,'codex-native',[row.invocationId]);
    this.db.prepare("UPDATE turns SET state='released' WHERE threadId=? AND turnId=?").run(threadId,turnId);this.live.delete(key);
   }catch{
    // Keep the exact receipt for reconciliation.
    return;
   }
   const policy=this.o.device.policy();
   if(policy?.state==='active'&&policy.mode==='personal'&&this.o.device.followsDeviceSelection?.()){
    await this.restoreLocalThread(threadId).catch(()=>{});
   }
   if(this.pendingLegacyEligibility.has(threadId)&&policy?.state==='active'&&policy.mode!=='personal'&&this.sourceIdentity()){
    try{await this.recordDeviceEligibility(threadId,await this.ingress.listen());}
    catch{this.returnPolicyIdentity='';} // Retry on the next reconciliation, independently of the settled lease.
   }
  })().finally(()=>this.settling.delete(key));this.settling.set(key,task);return task;
 }
 async close(){
  if(this.closed)return;this.closed=true;if(this.timer)clearInterval(this.timer);await this.ingress.close();
  await this.recovering?.catch(()=>{});await Promise.allSettled(this.adopting.values());
  await Promise.allSettled(this.pending.values());await Promise.allSettled(this.settling.values());
  for(const lease of this.live.values())await lease.finish('unknown').catch(()=>{});
  await Promise.allSettled(this.markers.values());this.db.close();
 }
}
