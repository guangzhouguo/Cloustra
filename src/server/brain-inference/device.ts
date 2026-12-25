import {join} from 'node:path';import {z} from 'zod';
import {inferenceDatabase} from './database.js';
import {OwnerInferenceBridge,type InferenceBinding,type InferenceResponder} from './bridge.js';
import {ownerInferenceDeviceState,ownerInferencePolicy,invocationLease,modelCatalogState,type OwnerInferencePolicy} from '../../shared/brain-inference.js';
import type {ModelConnection} from '../../shared/model-service.js';
import {brainCanonical} from '../../shared/brain-messages.js';

export interface DeviceInferenceSession {id:string;agent:string;nativeThreadId?:string}
export interface DeviceInferenceInventory {revision:string;ready:boolean;groupReady?:boolean;deviceSources?:1;inFlight:number;reason:string;engines:string[];sessions:DeviceInferenceSession[];scopedSessions?:DeviceInferenceSession[]}
export interface DeviceInferenceTurn {allowSteer?:()=>()=>void;local?:true;sourceDevice?:{accountId:string;hostId:string};policy:OwnerInferencePolicy;connection?:ModelConnection;respond?:InferenceResponder;assertActive:(signal?:AbortSignal)=>Promise<void>;finish:(result:'completed'|'unknown')=>Promise<void>}
type State=z.infer<typeof ownerInferenceDeviceState>;
type RequiredSource='owner-brain'|'group-pool';
function usesOwnerSubscription(state:State|null){
 return !!state?.policy.sharedHost&&state.policy.sharedHost.providerAccountId===state.accountId;
}
function scopedHead(state:State,source?:RequiredSource){
 if(source!=='owner-brain'||state.policy.mode==='owner-brain'&&!state.policy.sharedHost)return;
 const {brainId,hostId,policy}=state;
 if(policy.mode==='group-pool'&&(policy.deviceId!==hostId||policy.brainId&&policy.brainId!==brainId))
  throw fail('本任务指定本人主机订阅，当前账号的额度池不能覆盖此来源。');
 if(!brainId||policy.state!=='active'||policy.deviceId&&policy.deviceId!==hostId)throw fail('此设备尚未接通本人主机订阅。');
 return brainId;
}
function scopedDrain(state:State){
 const {policy,brainId}=state;
 return !!brainId&&policy.mode==='personal'&&policy.state==='draining'&&
  policy.pending?.mode==='group-pool'&&policy.pending.brainId===brainId;
}
const catalogSchema=z.object({authorized:z.literal(true),available:z.literal(true),ownedCodexSteer:z.boolean().optional(),catalogState:modelCatalogState.optional(),models:z.array(z.object({id:z.string().min(1),label:z.string(),efforts:z.array(z.string()).nonempty(),defaultEffort:z.string()}))}).refine(c=>c.catalogState!==undefined||c.models.length>0);
const fail=(message:string,status=409)=>Object.assign(Error(message),{status});
/** This lives on the executing device, not in the head's task runtime. The hub
 * supplies account identity; local callers cannot assert an account or head. */
export class OwnerInferenceDevice {
 private nativeOwnerSteer=false;
 private db;private bridge:OwnerInferenceBridge;private state:State|null=null;private observedAt=0;private observedStamp:string|null=null;private closed=false;
 private refreshing:Promise<void>|null=null;private observing:Promise<void>|null=null;private timer:ReturnType<typeof setInterval>|undefined;
 private restoring:Promise<void>|null=null;private publishing:Promise<void>=Promise.resolve();private publishedRoute='';private routeEpoch=0;private heartbeats=new Set<Promise<void>>();private instantDeviceSources=false;private appliedStamp:string|null=null;private appliedRevision:number|null=null;
 private chatAdmissionPoolId?:string;private sharedHostRouting=false;
 private accountEpoch=0;private localChoice='';private deviceSources=false;private scopedTurnIsolation=false;private scopedReservationResolution=false;private unusedAdmissionRelease=false;private groupProtocol=false;private groupReadiness=false;private capabilityIdentity='';private capabilityAt=0;
 private modelCatalog:z.infer<typeof catalogSchema>|null=null;private disabledAt:number|null=null;
 constructor(private o:{directory:string;paired?:()=>boolean;connectorStamp?:()=>string|null;call:(operation:string,input:unknown,signal?:AbortSignal)=>Promise<unknown>;inventory:()=>DeviceInferenceInventory;transitionInventory?:()=>Promise<DeviceInferenceInventory>;prepare?:(policy:OwnerInferencePolicy)=>Promise<void>;restoreLocal?:()=>Promise<void>;publishDeviceSource?:(policy:OwnerInferencePolicy)=>Promise<void>;now?:()=>number}){
  this.db=inferenceDatabase(o.directory,'owner-inference-device.sqlite');
  this.db.exec('CREATE TABLE IF NOT EXISTS device_state(id INTEGER PRIMARY KEY CHECK(id=1),value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS device_turns(invocationId TEXT PRIMARY KEY,binding TEXT NOT NULL,state TEXT NOT NULL,identity TEXT NOT NULL); CREATE TABLE IF NOT EXISTS isolated_scoped_turns(invocationId TEXT PRIMARY KEY);');
  this.db.exec('CREATE TABLE IF NOT EXISTS finished_native_turns(invocationId TEXT PRIMARY KEY)');
  this.db.exec("CREATE TABLE IF NOT EXISTS local_device_choice(id INTEGER PRIMARY KEY CHECK(id=1),value TEXT NOT NULL); UPDATE device_turns SET state=CASE WHEN json_extract(binding,'$.agent') IN ('deepseek-harness','room-router') THEN 'released' ELSE 'local-unknown' END WHERE state='local-active'");
  this.localChoice=String(this.db.prepare('SELECT value FROM local_device_choice WHERE id=1').get()?.value??'');
  const saved=this.db.prepare('SELECT value FROM device_state WHERE id=1').get();if(saved)this.state=ownerInferenceDeviceState.parse(JSON.parse(String(saved.value)));
  // A crash does not release the hub lease and must never cause a new model call.
  this.db.exec("UPDATE device_turns SET state='unknown' WHERE state IN ('acquiring','active')");
  this.bridge=new OwnerInferenceBridge({directory:join(o.directory,'caller'),authorize:(b,signal)=>this.authorize(b,signal),call:(op,v,signal)=>o.call(op,v,signal)});
 }
 private now(){return (this.o.now??Date.now)();}
 /** Read the connector-authenticated account directory without changing model or runtime state. */
 async registeredBrain(){
  if(this.closed||this.o.paired?.()===false)return null;
  const result=ownerInferenceDeviceState.pick({accountId:true,hostId:true,brainId:true}).strip().safeParse(await this.o.call('device-state',{}));
  return result.success?result.data:null;
 }
 identity(){return !this.closed&&this.state&&this.observedStamp!==null&&this.observedStamp===this.connectorStamp()?{accountId:this.state.accountId,hostId:this.state.hostId,brainId:this.state.brainId}:null;}
 /** A restored local quota choice is not a live account identity. Join discovery
  * before a new model request, but never follow a changed account or policy. */
 async ensureModelIdentity(){
  if(this.identity())return;
  const previous=this.state,epoch=this.routeEpoch,stamp=this.connectorStamp();
  try{await this.refresh(undefined,false);}
  catch{throw fail('暂时无法读取模型连接。请确认账号主机在线后重试。',503);}
  const current=this.state;
  if(!current||!this.identity())throw fail('暂时无法读取模型连接。请确认账号主机在线后重试。',503);
  if(epoch!==this.routeEpoch||stamp!==this.connectorStamp()||previous&&(
     previous.accountId!==current.accountId||previous.hostId!==current.hostId||previous.brainId!==current.brainId||
     previous.policy.mode!==current.policy.mode||previous.policy.revision!==current.policy.revision))
   throw fail('准备请求期间模型来源已变更，请重新发送。');
 }
 private connectorStamp(){return this.o.connectorStamp?this.o.connectorStamp():this.o.paired?.()===false?null:'paired';}
 private localKey(state:State,stamp:string|null){
  return stamp&&state.policy.deviceId===state.hostId&&state.policy.state==='active'&&state.policy.mode==='personal'
   ?JSON.stringify([state.accountId,state.hostId,state.policy.revision,stamp]):'';
 }
 private localState(){
  const state=this.state;
  return !this.closed&&state&&this.localChoice&&this.localChoice===this.localKey(state,this.connectorStamp())?state:null;
 }
 followsDeviceSelection(){return this.instantDeviceSources&&!!this.state&&this.state.policy.deviceId===this.state.hostId&&this.appliedStamp===this.connectorStamp();}
 /** An ordinary native Office request may use this very process only while the
  * authenticated device, selected supplier and current account head all agree. */
 nativeHostSelection(){
  const identity=this.identity(),policy=this.state?.policy;
  if(!identity||!this.followsDeviceSelection()||policy?.mode!=='owner-brain'||policy.sharedHost||policy.state!=='active'||
     policy.deviceId!==identity.hostId||policy.brainId!==identity.hostId||identity.brainId!==identity.hostId||
     policy.revision!==this.appliedRevision)return null;
  return JSON.stringify([identity.accountId,identity.hostId,policy.revision,this.observedStamp]);
 }
 explicitLocal(){return !!this.localState();}
 /** A local claim can change the cloud account without rotating the device connector. */
 accountLinked(){
  this.accountEpoch++;
  this.routeEpoch++;this.observing=null;this.refreshing=null;this.modelCatalog=null;
  this.observedStamp=null;this.appliedStamp=null;this.appliedRevision=null;this.disabledAt=null;
  this.localChoice='';this.db.prepare('DELETE FROM local_device_choice WHERE id=1').run();
 }
 sourceIdentity(){
  const local=this.localState();
  return local?{accountId:local.accountId,hostId:local.hostId,brainId:local.brainId}:this.identity();
 }
 private ownedNativeHistory(sessionId:string,allowCurrentHead:boolean){
  const receiver=this.sourceIdentity();if(!receiver)return null;
  const rows=this.db.prepare(`SELECT identity,state,json_extract(binding,'$.headId') AS headId FROM device_turns
   WHERE json_extract(binding,'$.sessionId')=? AND json_extract(binding,'$.agent')='codex-native'`).all(sessionId);
  return rows.every(row=>row.identity===receiver.accountId+':'+receiver.hostId&&
   (row.headId===null||allowCurrentHead&&row.headId===receiver.brainId))?rows:null;
 }
 ordinaryNativeHistory(sessionId:string,allowCurrentHead=false){
  const rows=this.ownedNativeHistory(sessionId,allowCurrentHead);
  return !!rows?.length&&rows.every(row=>row.state==='released');
 }
 nativeHistoryMatchesOwner(sessionId:string){return this.ownedNativeHistory(sessionId,true)!==null;}
 policy(){return this.state?structuredClone(this.state.policy):null;}
 adopted(){return !!this.state;}
 private assertDiscovered(){if(this.closed||!this.state&&(this.o.paired?.()??true)&&(this.disabledAt===null||this.now()-this.disabledAt>=15000))throw fail('尚未确认账号推理来源；没有调用个人模型。');}
 async isManaged(source?:RequiredSource|'native-desktop'|'admission'){
  if(this.localState())return true;
  // begin() reads the current model catalog before acquiring the turn.
  if(source==='admission'){if(!this.identity())await this.observeState();}else await this.refresh(source,false);
  return this.adopted();
 }
 assertPersonal(){this.assertDiscovered();if(this.localState())return;if(this.state?.policy.mode==='personal'&&this.state.policy.deviceId&&this.state.policy.state==='active')throw fail('本机来源尚未核对当前配对。');if(this.state&&(this.state.policy.mode!=='personal'||this.state.policy.state!=='active'||!this.identity()))throw fail('当前账号已启用或正在切换主机来源，此入口尚未适配；没有调用个人模型。');}
 checkManaged(){this.assertDiscovered();if(this.localState())return;if(this.state?.policy.mode==='personal'&&this.state.policy.deviceId&&this.state.policy.state==='active')throw fail('本机来源尚未核对当前配对。');if(this.state&&(!this.identity()||this.state.policy.state!=='active'||this.state.policy.mode!=='personal'&&!this.modelCatalog))throw fail('推理来源正在切换、离线或未完成核对；没有调用个人模型。');}
 managedView(){const models=this.modelCatalog?.models;if(!this.state||!this.identity()||this.state.policy.mode==='personal'||this.state.policy.state!=='active'||!models)return null;return {model:models[0]?.id??'',catalogState:this.modelCatalog?.catalogState,revision:(this.state.policy.mode==='group-pool'?'group-':'owner-')+this.state.policy.revision,models:models.map(({id,label})=>({id,label}))};}
 private async readCatalog(headId?:string){
  const epoch=this.routeEpoch,selected=this.state,stamp=this.connectorStamp();
  const raw=await this.o.call('supply',headId&&selected?{headId,sourceRevision:selected.policy.revision}:{});
  if(this.closed||epoch!==this.routeEpoch||!stamp||stamp!==this.connectorStamp()||stamp!==this.observedStamp||
     selected?.accountId!==this.state?.accountId||selected?.hostId!==this.state?.hostId||selected?.brainId!==this.state?.brainId||
     selected?.policy.revision!==this.state?.policy.revision)throw fail('设备的额度来源已更新。');
  const status=z.object({authorized:z.boolean(),available:z.boolean(),reason:z.string().max(1500).optional()}).safeParse(raw);
  if(status.success&&(!status.data.authorized||!status.data.available))throw fail(status.data.reason||'主机模型供给暂不可用，请检查主机连接；未使用个人额度。');
  const parsed=catalogSchema.safeParse(raw);if(!parsed.success)throw fail('主机模型目录不完整，请刷新连接；未使用个人额度。');
  const data=parsed.data;if(data.models.some(m=>!m.efforts.includes(m.defaultEffort)))throw fail('主机模型能力尚未核对。');
  if(!headId)this.modelCatalog=data;
  return data;
 }
 async catalog(requiredSource?:RequiredSource){
  if(!requiredSource&&this.localState())return null;
  await this.refresh(requiredSource,false);
  if(requiredSource==='group-pool' && (!this.state?.policy.sharedHost || this.state.policy.state!=='active')){
   throw fail('设备的共享额度池已变化，请重新打开本次任务。');
  }
  if(requiredSource==='owner-brain'){
   if(!this.state||this.state.policy.state!=='active')throw fail('主机额度尚未接通，未使用个人额度。');
  }else if(!this.state||this.state.policy.mode==='personal'||this.state.policy.state!=='active')return null;
  const headId=scopedHead(this.state,requiredSource);
  // Explicit catalog reads refresh the provider view; model requests and output pages reuse it.
  const {models,catalogState}=await this.readCatalog(headId);
  const group=!headId&&!!this.state.policy.sharedHost;
  return {connected:true,catalogState,account:'chatgpt' as const,...group&&usesOwnerSubscription(this.state)?{ownerSubscription:true as const}:{},source:group?'group-pool' as const:'owner-brain' as const,error:'',models:models.map((m,i)=>({id:m.id,name:m.label,efforts:m.efforts,defaultEffort:m.defaultEffort,isDefault:i===0}))};
 }
 private ledgerIdentity(){return this.state?this.state.accountId+':'+this.state.hostId:null;}
 outstanding(){return Number(this.db.prepare("SELECT COUNT(*) AS n FROM device_turns WHERE identity=? AND state!='released'").get(this.ledgerIdentity())!.n);}
 private transitionOutstanding(){
  return Number(this.db.prepare(`SELECT count(*) AS n FROM device_turns
   WHERE identity=? AND state!='released' AND NOT (state='unknown' AND invocationId IN (SELECT invocationId FROM isolated_scoped_turns))`).get(this.ledgerIdentity())!.n);
 }
 private async isolateFinishedScopedTurns(state:State){
  const {policy,hostId,accountId,brainId}=state;
  if(!this.scopedTurnIsolation||!scopedDrain(state))return;
  const rows=this.db.prepare(`SELECT binding FROM device_turns WHERE identity=? AND state='unknown'
   AND json_extract(binding,'$.headId')=? AND json_extract(binding,'$.agent')='codex'
   AND json_extract(binding,'$.sourceRevision')=? AND json_extract(binding,'$.modelId') IS NULL
   AND invocationId NOT IN (SELECT invocationId FROM isolated_scoped_turns)`).all(accountId+':'+hostId,brainId!,policy.servingRevision!);
  for(const row of rows){
   try{
    const binding=JSON.parse(String(row.binding)) as InferenceBinding;
    if(!await this.bridge.confirmForIsolation(binding))continue;
    const {model,...lease}=binding;
    const noRequests=this.scopedReservationResolution&&!this.bridge.hasRequests(lease.invocationId);
    const raw=await this.o.call('isolate-scoped-turn',{...lease,revision:policy.revision,...noRequests?{noRequests:true}:{}});
    const ack=z.object({invocationId:z.literal(lease.invocationId),revision:z.literal(policy.revision)});
    if(noRequests){
     const verified=ack.extend({accountId:z.literal(accountId),lease:invocationLease.extend({state:z.enum(['released','unknown'])})}).strict().parse(raw);
     const {state:leaseState,...confirmed}=verified.lease;
     if(brainCanonical(confirmed)!==brainCanonical({...lease,hostId}))throw fail('准入回执与原轮次不一致。');
     if(leaseState==='released'){
      this.db.prepare("UPDATE device_turns SET state='released' WHERE invocationId=? AND state='unknown' AND identity=? AND binding=?").run(lease.invocationId,accountId+':'+hostId,row.binding);
      continue;
     }
    }else ack.strict().parse(raw);
    this.db.prepare('INSERT OR IGNORE INTO isolated_scoped_turns VALUES(?)').run(lease.invocationId);
   }catch{/* Keep this turn outstanding and let independent invocations reconcile. */}
  }
 }
 private save(state:State){
  if(this.state&&(this.state.accountId!==state.accountId||this.state.hostId!==state.hostId)){
   this.accountEpoch++;
   const old=this.ledgerIdentity();
   for(const row of this.db.prepare("SELECT invocationId FROM device_turns WHERE identity=? AND state!='released'").all(old)){
    const id=String(row.invocationId);
    this.bridge.revoke(id);
   }
   // Keep the original account's receipts recoverable if it signs back in.
   this.db.prepare(`UPDATE device_turns SET state=CASE state WHEN 'local-active' THEN 'local-unknown' ELSE 'unknown' END
    WHERE identity=? AND state IN ('acquiring','active','local-active')`).run(old);
   this.appliedStamp=null;this.appliedRevision=null;this.publishedRoute='';
  }
  if(this.state?.accountId===state.accountId&&this.state.hostId===state.hostId&&state.policy.revision<this.state.policy.revision)throw fail('收到过期的推理来源。');
  if(this.state?.accountId!==state.accountId||this.state.hostId!==state.hostId||this.state.brainId!==state.brainId||
     this.state.policy.revision!==state.policy.revision||this.observedStamp!==this.connectorStamp()){
   this.modelCatalog=null;this.refreshing=null;
  }
  this.observedStamp=this.connectorStamp();
  this.db.prepare('INSERT INTO device_state VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(JSON.stringify(state));this.state=state;this.observedAt=this.now();
 }
 private adopt(state:State,stamp:string|null){
  this.save(state);
  const choice=this.localKey(state,stamp);
  if(choice!==this.localChoice){
   this.db.prepare('INSERT INTO local_device_choice VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(choice);
   this.localChoice=choice;
  }
  this.appliedStamp=stamp;
  this.appliedRevision=state.policy.deviceId===state.hostId&&state.policy.state==='active'?state.policy.revision:null;
 }
 private publishRoute(state:State,stamp:string|null){
  const key=JSON.stringify([state.accountId,state.hostId,state.policy.revision,stamp]);
  const epoch=this.accountEpoch;
  const current=()=>!this.closed&&epoch===this.accountEpoch&&stamp===this.connectorStamp()&&this.state?.accountId===state.accountId&&this.state.hostId===state.hostId&&this.state.policy.revision===state.policy.revision;
  const work=this.publishing.catch(()=>{}).then(async()=>{
   if(!current())throw fail('设备的额度来源已更新。');
   if(this.publishedRoute===key)return;
   await this.o.publishDeviceSource?.(state.policy);
   if(!current())throw fail('设备的额度来源已更新。');
   this.publishedRoute=key;
  });
  this.publishing=work;return work;
 }
 private restoreLocalRoutes(force=false){
  if(this.restoring)return this.restoring;
  const work=Promise.resolve().then(()=>{if(force||this.localState())return this.o.restoreLocal?.();}).finally(()=>{this.restoring=null;});
  this.restoring=work;return work;
 }
 async applySourceChange(accountId:string,hostId:string,revision:number){
  const stamp=this.connectorStamp(),accountEpoch=this.accountEpoch;
  if(this.closed||!stamp)throw fail('设备接入身份已变化。',403);
  const state=ownerInferenceDeviceState.parse(await this.o.call('device-state',{}));
  if(this.closed||accountEpoch!==this.accountEpoch||stamp!==this.connectorStamp()||state.accountId!==accountId||state.hostId!==hostId||state.policy.deviceId!==hostId)throw fail('设备接入身份已变化。',403);
  if(state.policy.revision!==revision||state.policy.state!=='active')throw fail('设备的额度来源已更新。');
  if(this.appliedStamp!==stamp||this.appliedRevision!==revision||this.state?.accountId!==accountId||this.state?.hostId!==hostId){
   this.adopt(state,stamp);
   this.routeEpoch++;this.observing=null;this.refreshing=null;this.modelCatalog=null;
  }
  await this.publishRoute(state,stamp);
  if(this.localState())void this.restoreLocalRoutes().catch(()=>{});
  return {applied:true as const,revision};
 }
 async refresh(source?:RequiredSource|'native-desktop',force=true){
  const epoch=this.routeEpoch;
  if(force||!this.identity())await this.observeState();
  const policy=this.state?.policy;
  if(epoch!==this.routeEpoch||!policy||policy.state!=='active'||policy.mode==='personal'||
     source==='owner-brain'&&!!policy.sharedHost||source==='native-desktop'&&this.nativeHostSelection())return;
  if(this.modelCatalog&&!force)return;
  if(this.refreshing)return this.refreshing;
  const work=this.readCatalog().then(()=>{}).catch(error=>{
   if(epoch!==this.routeEpoch)return;
   if(this.refreshing===work)this.modelCatalog=null;
   throw error;
  }).finally(()=>{this.heartbeats.delete(work);if(this.refreshing===work)this.refreshing=null;});
  this.heartbeats.add(work);this.refreshing=work;return work;
 }
 private async observeState(){
  if(this.closed)throw fail('触角推理连接已关闭。',503);if(this.observing)return this.observing;
  const epoch=this.routeEpoch;
  const work=(async()=>{
   if(this.o.paired?.()===false){if(this.state)throw fail('原账号设备连接已断开，未切回个人来源。');return;}
   const stamp=this.connectorStamp(),raw=await this.o.call('device-state',{});
   if(epoch!==this.routeEpoch)return;
   if(stamp!==this.connectorStamp())throw fail('设备接入身份已变化。');
   if(z.object({enabled:z.literal(false)}).strict().safeParse(raw).success){if(this.state)throw fail('已接入的账号来源暂不可用，未切回个人来源。');this.disabledAt=this.now();return;}
   this.disabledAt=null;const state=ownerInferenceDeviceState.parse(raw);
   // The initial discovery response has a legacy policy shape. Preserve an
   // already confirmed local choice while observing the very same revision.
   const previous=this.localState();
   if(previous&&previous.accountId===state.accountId&&previous.hostId===state.hostId&&
      previous.policy.revision===state.policy.revision&&state.policy.mode==='personal'&&state.policy.state==='active')state.policy.deviceId=state.hostId;
   this.save(state);await this.bridge.listen();
   if(epoch!==this.routeEpoch)return;
   const identity=JSON.stringify([state.accountId,state.hostId,state.policy.poolId??null]);
   const missingCapability=!this.instantDeviceSources||!this.sharedHostRouting||
    (state.policy.state==='draining'&&(!this.scopedTurnIsolation||!this.scopedReservationResolution));
   if(this.capabilityIdentity!==identity||missingCapability&&this.now()-this.capabilityAt>30000){
    this.chatAdmissionPoolId=undefined;this.sharedHostRouting=false;this.instantDeviceSources=false;this.deviceSources=false;this.groupProtocol=false;this.groupReadiness=false;this.nativeOwnerSteer=false;this.scopedTurnIsolation=false;this.scopedReservationResolution=false;this.unusedAdmissionRelease=false;
    try{
     const caps=z.object({chatAdmissionPoolId:z.string().uuid().optional(),protocol:z.union([z.literal(0),z.literal(1)]),sharedHostRouting:z.literal(1).optional(),instantDeviceSources:z.boolean().optional(),groupReadiness:z.boolean().optional(),nativeOwnerSteer:z.boolean().optional(),deviceSources:z.literal(1).optional(),groupQueueWait:z.boolean().optional(),groupQueueDiagnostics:z.boolean().optional(),scopedTurnIsolation:z.boolean().optional(),scopedReservationResolution:z.boolean().optional(),unusedAdmissionRelease:z.boolean().optional()}).parse(await this.o.call('group-capabilities',{}));
     if(epoch!==this.routeEpoch)return;
     this.instantDeviceSources=caps.instantDeviceSources===true&&caps.deviceSources===1;
     this.chatAdmissionPoolId=caps.chatAdmissionPoolId;this.sharedHostRouting=caps.sharedHostRouting===1;
     this.deviceSources=caps.deviceSources===1;this.groupProtocol=caps.protocol===1;this.groupReadiness=caps.groupReadiness===true;
     this.nativeOwnerSteer=caps.nativeOwnerSteer===true;
     this.scopedTurnIsolation=caps.scopedTurnIsolation===true;
     this.scopedReservationResolution=this.scopedTurnIsolation&&caps.scopedReservationResolution===true;
     this.unusedAdmissionRelease=caps.unusedAdmissionRelease===true;
    }catch{/* Optional capability discovery never changes the authoritative source. */}
    this.capabilityIdentity=identity;this.capabilityAt=this.now();
   }
   if(state.policy.mode==='group-pool'&&!this.groupProtocol)throw fail('当前网关没有群供给能力，未调用个人模型。');
   if(epoch!==this.routeEpoch)return;
   if(this.instantDeviceSources&&state.policy.deviceId===state.hostId&&state.policy.state==='active'){
    this.adopt(state,stamp);await this.publishRoute(state,stamp);if(epoch!==this.routeEpoch)return;
   }
   const inventory=state.policy.state==='draining'&&this.o.transitionInventory?await this.o.transitionInventory():this.o.inventory();
   if(epoch!==this.routeEpoch)return;
   const {groupReady,deviceSources,...legacyInventory}=inventory;
   const instant=this.instantDeviceSources&&deviceSources===1;
   const applied=instant&&state.policy.deviceId===state.hostId&&state.policy.state==='active'&&
    this.appliedStamp===stamp&&this.appliedRevision===state.policy.revision;
   const policy=ownerInferencePolicy.parse(await this.o.call('observe',{
    ...legacyInventory,admissionProtocol:1,
    ...this.sharedHostRouting?{sharedHostRouting:1}:{},
    ...this.deviceSources&&deviceSources?{deviceSources}:{},
    ...this.groupReadiness&&groupReady!==undefined?{groupReady}:{},
    ...this.groupProtocol?{groupProtocol:1}:{},
    ...instant?{instantDeviceSources:1}:{},
    ...applied?{appliedRevision:state.policy.revision}:{},
    inFlight:Math.max(inventory.inFlight,this.scopedTurnIsolation?this.transitionOutstanding():this.outstanding())
   }));
   if(epoch!==this.routeEpoch)return;
   if(stamp!==this.connectorStamp())throw fail('设备接入身份已变化。');
   this.adopt({...state,policy},stamp);
   if(this.localState())await this.restoreLocalRoutes();
   if(epoch!==this.routeEpoch)return;
   if(policy.mode==='personal'||policy.state!=='active')this.modelCatalog=null;
   const groupTransition=policy.pending?.mode!=='owner-brain'&&(policy.mode==='group-pool'||policy.pending?.mode==='group-pool');
   const personalCancellation=policy.mode==='personal'&&policy.pending?.mode==='personal'&&this.groupReadiness&&inventory.groupReady===true;
   const outstanding=()=>this.scopedTurnIsolation?this.transitionOutstanding():this.outstanding();
   if(!inventory.inFlight&&policy.state==='draining'&&outstanding()) {
    const before=outstanding();
    await this.isolateFinishedScopedTurns({...state,policy});
    // The hub still has this heartbeat's original busy count. Report again before preparing.
    if(epoch!==this.routeEpoch||outstanding()!==before)return;
   }
   const deviceChoice=policy.deviceId===state.hostId&&inventory.deviceSources===1&&inventory.groupReady;
   if(policy.state==='draining'&&(deviceChoice||personalCancellation||(groupTransition?(inventory.groupReady??inventory.ready):inventory.ready))&&!inventory.inFlight&&!outstanding()){
    await this.o.prepare?.(policy);
    // A new session/turn may have arrived while the owned runtimes drained.
    const current=this.o.transitionInventory?await this.o.transitionInventory():this.o.inventory();if(epoch!==this.routeEpoch||brainCanonical(current)!==brainCanonical(inventory)||outstanding())return;
    const prepared=await this.o.call('prepared',{revision:policy.revision});
    const applied=z.object({policy:ownerInferencePolicy}).safeParse(prepared);
    if(applied.success&&epoch===this.routeEpoch)this.adopt({...state,policy:applied.data.policy},stamp);
   }
  })().catch(error=>{if(epoch!==this.routeEpoch)return;this.observedAt=0;this.disabledAt=null;if([401,403].includes((error as {status?:number}).status??0)){this.observedStamp=null;this.modelCatalog=null;}throw error;}).finally(()=>{
   this.heartbeats.delete(work);if(this.observing===work)this.observing=null;
  });this.observing=work;this.heartbeats.add(work);return work;
 }
 start(){if(this.timer||this.closed)return;void this.refresh().catch(()=>{});this.timer=setInterval(()=>void this.observeState().then(()=>this.refresh(undefined,false)).catch(()=>{}),15000);this.timer.unref();}
 private localLease(binding:InferenceBinding){
  if(this.closed)throw fail('触角推理连接已关闭。',503);
  if(this.observedStamp!==this.connectorStamp())throw fail('原设备接入身份已变化。',403);
  const row=this.db.prepare('SELECT binding,state,identity FROM device_turns WHERE invocationId=?').get(binding.invocationId);
  if(!row||row.state!=='active'||row.binding!==brainCanonical(binding)||!this.state||row.identity!==this.state.accountId+':'+this.state.hostId)throw fail('本轮调用能力已失效。',403);
  return this.state.hostId;
 }
 private async authorize(binding:InferenceBinding,signal?:AbortSignal){
  // The authenticated route and exact local invocation were established at begin.
  // Gateway forwarding uses that route; response pages do not probe its membership.
  signal?.throwIfAborted();this.localLease(binding);
 }
 async begin(request:Omit<InferenceBinding,'sourceRevision'|'headId'|'modelId'>&{requiredSource?:RequiredSource}):Promise<DeviceInferenceTurn>{
  const {requiredSource,...input}=request;
  const local=!requiredSource&&this.localState();
  if(!local&&!this.identity())await this.observeState();
  if(!local)await this.refresh(requiredSource,false);
  const state=local||this.state;if(!state)throw fail('账号推理准入尚未启用。');
  if(!local&&!this.identity())throw fail('设备接入身份已变化。',403);
  const p=state.policy,inventory=this.o.inventory(),headId=scopedHead(state,requiredSource),group=!headId&&p.mode==='group-pool';
  if(requiredSource==='group-pool' && !p.sharedHost)throw fail('设备已切离共享额度池，本轮尚未开始。');
  if(headId&&!inventory.scopedSessions?.some(s=>s.id===input.sessionId&&s.agent===input.agent))throw fail('此原 Session 尚未完成主机额度接入；未使用个人额度。');
  if(p.state!=='active'||group)throw fail('原 Agent 尚未接入，或正在等待来源切换；未使用个人额度。');
  const epoch=this.accountEpoch;
  const catalog=headId?await this.readCatalog(headId):this.modelCatalog;
  if(this.accountEpoch!==epoch)throw fail('设备接入身份已变化。',403);
  if((headId||p.mode!=='personal')&&(!catalog||catalog.catalogState===undefined&&!catalog.models.some(m=>m.id===input.model)))throw fail('所选模型不在已验证的主机目录内。');
  const value={...input,sourceRevision:p.revision,...headId?{headId}:{}},binding=brainCanonical(value),identity=state.accountId+':'+state.hostId;
  const {model:ignoredModel,...checkedLease}=value;invocationLease.parse({...checkedLease,hostId:state.hostId});
  if(this.db.prepare('SELECT 1 FROM device_turns WHERE invocationId=?').get(input.invocationId))throw fail('此任务已有准入记录，正在恢复原任务状态。');
  if(this.db.prepare(`SELECT 1 FROM device_turns WHERE identity=? AND state!='released'
    AND json_extract(binding,'$.sessionId')=? AND json_extract(binding,'$.agent')=?
    AND NOT (state='unknown' AND json_extract(binding,'$.sourceRevision')!=?
      AND invocationId IN (SELECT invocationId FROM finished_native_turns)) LIMIT 1`).get(identity,input.sessionId,input.agent,p.revision))
   throw fail('此会话仍在恢复原轮次，未开始新的模型请求。');
  if(!requiredSource&&p.mode==='personal'&&this.localState()===state){
   const id=input.invocationId,stamp=this.connectorStamp(),accountEpoch=this.accountEpoch;
   this.db.prepare("INSERT INTO device_turns VALUES(?,?,'local-active',?)").run(id,binding,identity);
   return {local:true,policy:structuredClone(p),...this.followsDeviceSelection()?{sourceDevice:{accountId:state.accountId,hostId:state.hostId}}:{},assertActive:async()=>{
    const row=this.db.prepare('SELECT state FROM device_turns WHERE invocationId=?').get(id);
    if(this.closed||row?.state!=='local-active'||stamp!==this.connectorStamp()||identity!==this.ledgerIdentity()||
       this.accountEpoch!==accountEpoch)throw fail('原设备上的本机轮次已结束或接入身份已变化。');
   },finish:async result=>{
    if(!this.closed)this.db.prepare("UPDATE device_turns SET state=? WHERE invocationId=? AND state IN ('local-active','local-unknown')").run(result==='completed'||['deepseek-harness','room-router'].includes(input.agent)?'released':'local-unknown',id);
   }};
  }
  this.db.prepare("INSERT INTO device_turns VALUES(?,?,'acquiring',?)").run(input.invocationId,binding,identity);
  let localState='acquiring';
  try{
   const {model,...lease}=value;const accepted=z.object({policy:ownerInferencePolicy,groupQueued:z.boolean().optional(),lease:invocationLease.extend({state:z.literal('active')})}).parse(await this.o.call('lease-acquire',lease));
   if(this.accountEpoch!==epoch)throw fail('设备接入身份已变化。',403);
   if(brainCanonical(accepted.policy)!==brainCanonical(p)||brainCanonical(accepted.lease)!==brainCanonical({...lease,hostId:state.hostId,state:'active'}))throw fail('准入回执与原来源不一致。');
   const activated=this.db.prepare("UPDATE device_turns SET state='active' WHERE invocationId=? AND binding=? AND identity=? AND state='acquiring'").run(input.invocationId,binding,identity);
   if(!activated.changes)throw fail('此轮准入已核对，迟到的回执不能重新启动任务。');
   localState='active';
   const canSteerNative=input.agent==='codex-native'&&catalog?.ownedCodexSteer===true;
   const canSteerOwned=input.agent==='codex'&&catalog?.ownedCodexSteer===true;
   const connection=headId||p.mode!=='personal'?this.bridge.bind(value,canSteerOwned||canSteerNative):undefined;
   return {
    policy:headId?{mode:'owner-brain',brainId:headId,state:'active',revision:p.revision}:structuredClone(p),connection,
    ...!headId&&this.instantDeviceSources&&p.deviceId===state.hostId?{sourceDevice:{accountId:state.accountId,hostId:state.hostId}}:{},
    ...connection&&canSteerOwned?{allowSteer:()=>this.bridge.allowOwnedSteer(connection.apiKey)}:{},
    respond:connection&&input.agent==='codex-native'?this.bridge.respond.bind(this.bridge,connection.apiKey):undefined,
    assertActive:signal=>this.authorize(value,signal),finish:result=>this.finish(input.invocationId,result)
   };
  }catch(error){
   const finalState='unknown';
   this.db.prepare('UPDATE device_turns SET state=? WHERE invocationId=? AND state=? AND binding=? AND identity=?').run(finalState,input.invocationId,localState,binding,identity);
   throw error;
  }
 }
 private async finish(id:string,result:'completed'|'unknown'){
  const row=this.db.prepare('SELECT * FROM device_turns WHERE invocationId=?').get(id);if(!row||row.state==='released')return;
  const binding=JSON.parse(String(row.binding)) as InferenceBinding;
  if(!this.state||row.identity!==this.state.accountId+':'+this.state.hostId)throw fail('原任务所属账号已变化。',403);
  // A terminal retry can read the original receipt after its live grant has expired.
  if(row.state==='unknown'&&result==='completed'){
   await this.reconcileFinished(binding.sessionId,binding.agent,[id]);
   return;
  }

  this.bridge.revoke(id);let final:'completed'|'unknown'='unknown';
  if(result==='completed')try{if(await this.bridge.settle(id))final='completed';}catch{/* Recovery polls the original receipt after reconnect. */}
  if(row.identity!==this.ledgerIdentity()||this.observedStamp!==this.connectorStamp())throw fail('原任务所属账号已变化。',403);
  this.db.prepare("UPDATE device_turns SET state='unknown' WHERE invocationId=?").run(id);
  const {model,...input}=binding;await this.o.call('lease-release',{...input,result:final});
  this.db.prepare('UPDATE device_turns SET state=? WHERE invocationId=?').run(final==='completed'?'released':'unknown',id);

  if(result==='completed'&&final==='unknown')throw fail('模型连接已中断，正在自动恢复原任务状态。');
 }
 /** The caller proves these invocations ended using the original native thread,
  * or a locally persisted rejection before turn/start. No timeout alone is proof. */
 async reconcileFinished(sessionId:string,agent:string,invocationIds:string[]){
  const remote:Array<{id:string;headId?:string}>=[];
  for(const id of invocationIds){
   const row=this.db.prepare("SELECT state,identity,binding FROM device_turns WHERE invocationId=? AND state!='released'").get(id);
   if(!row)continue;
   const source=JSON.parse(String(row.binding)) as InferenceBinding;
   if(source.sessionId!==sessionId||source.agent!==agent)continue;
   if(row.state==='local-unknown'){
    if(!this.state||row.identity!==this.state.accountId+':'+this.state.hostId)throw fail('原任务所属账号已变化。',403);
    this.db.prepare("UPDATE device_turns SET state='released' WHERE invocationId=? AND state='local-unknown'").run(id);
   }else if(row.state==='local-active')throw fail('原设备上的本机轮次仍在执行。');
   else remote.push({id,headId:source.headId});
  }
  if(!remote.length)return;
  // Recovery reads the original receipt; it does not need today's model catalog.
  await this.observeState();
  let firstError:unknown;
  for(const {id} of remote){
   try{
    const row=this.db.prepare('SELECT * FROM device_turns WHERE invocationId=?').get(id);if(!row||row.state==='released')continue;
    const binding=JSON.parse(String(row.binding)) as InferenceBinding;
    if(binding.sessionId!==sessionId||binding.agent!==agent)continue;
    if(row.state!=='unknown')throw fail('原任务仍在执行。');
    const state=this.state;
    if(!state||row.identity!==state.accountId+':'+state.hostId)throw fail('原任务所属账号已变化。',403);
    // Record proven native completion separately from an unresolved provider
    // receipt. A changed route may admit a new turn without replaying the old one.
    if(agent==='codex-native'&&binding.sourceRevision!==state.policy.revision&&
       !this.db.prepare('SELECT 1 FROM finished_native_turns WHERE invocationId=?').get(id)){
     const {model,...input}=binding;
     try{
      const raw=await this.o.call('lease-release',{...input,result:'unknown',nativeEnded:true});
      const ended=invocationLease.extend({state:z.literal('unknown')}).parse(raw);
      if(brainCanonical(ended)!==brainCanonical({...input,hostId:state.hostId,state:'unknown'}))throw fail('准入回执与原轮次不一致。');
      if(row.identity!==this.ledgerIdentity()||this.observedStamp!==this.connectorStamp())throw fail('原任务所属账号已变化。',403);
      this.db.prepare('INSERT OR IGNORE INTO finished_native_turns VALUES(?)').run(id);
     }catch(error){if((error as {status?:number}).status!==400)throw error;/* Older gateways retain original recovery. */}
    }
    if(scopedDrain(state)&&agent==='codex'&&binding.headId===state.brainId&&
       binding.sourceRevision===state.policy.servingRevision&&!binding.modelId&&this.bridge.hasRequests(id)){
     // Only this entry point carries proof that the original native turn ended.
     const revision=this.scopedReservationResolution?state.policy.revision:undefined;
     if(!await this.bridge.confirmForIsolation(binding,revision))throw fail('原模型请求尚未结束。');
    }else await this.bridge.retire(id);
    const {model,...input}=binding,noRequests=this.unusedAdmissionRelease&&!this.bridge.hasRequests(id);
    if(row.identity!==this.ledgerIdentity()||this.observedStamp!==this.connectorStamp())throw fail('原任务所属账号已变化。',403);
    const raw=await this.o.call('lease-release',{...input,result:'completed',...noRequests?{noRequests:true}:{}});
    const released=invocationLease.extend({state:z.literal('released')}).parse(raw);
    if(brainCanonical(released)!==brainCanonical({...input,hostId:state.hostId,state:'released'}))throw fail('准入回执与原轮次不一致。');
    this.db.prepare("UPDATE device_turns SET state='released' WHERE invocationId=? AND state='unknown' AND identity=? AND binding=?").run(id,row.identity,row.binding);

   }catch(error){firstError??=error;}
  }
  if(firstError)throw firstError;
 }
 async close(){if(this.closed)return;this.closed=true;if(this.timer)clearInterval(this.timer);await Promise.allSettled(this.heartbeats);await this.publishing.catch(()=>{});await this.restoring?.catch(()=>{});await this.bridge.close();this.db.close();}
}
