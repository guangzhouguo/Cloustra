import type {PersonalModelGate} from './brain-inference/personal-model-gate.js';
import {chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {
 brainModelNotice,DEFAULT_MODEL_BASE_URL,modelIdSchema,modelServiceInput,officialModelBase,wireModel,cleanModelBase,
 modelConnectionChange,modelConnectionProbe,type ModelCatalog,type ModelConnection,type ModelChoice,type ModelTargets,
} from '../shared/model-service.js';
import {
 initialCollection,ModelOperationError,ModelStorage,modelFile,ensureSettingsDirectory,type ModelKeyStore,type ModelCollection,type SavedConnection,
} from './model-service-storage.js';
import type {UwView} from '../shared/uw.js';
import type {ButlerSettings} from '../shared/types.js';
import type {ModelEdit,SetupModel} from '../shared/model-setup.js';
import type {ModelCommand} from '../shared/model-management.js';
import {existsSync,lstatSync} from 'node:fs';
import {isIP} from 'node:net';
import {harnessRuntimeLabel} from './adapters/full-harness-profile.js';

export type {ModelConnection} from '../shared/model-service.js';
type Scope='butler'|'uw'|'browser'|'agent'|'room';
type AccountModels=Pick<import('./account-model-client.js').AccountModelClient,'view'|'refresh'|'prepareTurn'|'begin'|'close'>;
export interface ManagedInferenceSource {
 ensureIdentity?():Promise<void>;
 view():{model:string;revision:string;models:ModelChoice[];catalogState?:'loading'|'ready'|'unavailable'}|null;
 check():void;
 begin(input:{sessionId:string;agent:'deepseek-harness'|'room-router';invocationId:string;model:string}):Promise<{local?:true;connection?:ModelConnection;assertActive?:()=>Promise<void>;finish:(result:'completed'|'unknown')=>Promise<void>}>;
}
export interface ManagedModelTurn {connection:ModelConnection;assertActive:()=>Promise<void>;finish:(result:'completed'|'unknown')=>Promise<void>}
export type TextConnection=ModelConnection&Partial<Pick<ManagedModelTurn,'assertActive'|'finish'>>;
interface ModelServiceOptions {
 dataDir:string;
 legacyModel:string;
 keyStore?:ModelKeyStore;
 /** Authenticated server authority. Never accept this binding from a request. */
 requireKeeper:()=>Promise<string>;
 currentKeeper:()=>string|null;
}
function emptyCollection(model:string){
 return initialCollection({baseUrl:DEFAULT_MODEL_BASE_URL,model:wireModel(model,DEFAULT_MODEL_BASE_URL),apiKey:null,connectionRevision:'legacy'});
}
interface ModelWorkspace {
 targets:()=>ModelTargets;
 session:(threadId:string)=>{id:string;projectId:string}|null;
}
const failure=(message:string,status=409)=>new ModelOperationError(message,status);
function validateKey(value:string):string {const key=value.trim();if(!key||key.length>8192||/[\s\u0000-\u001f\u007f]/u.test(key))throw failure('API key 格式不正确。',400);return key;}

// Signed edits only rotate a saved HTTPS endpoint. Management can also
// create HTTPS connections, but must never probe a local endpoint.
function editableEndpoint(baseUrl:string){
 const url=new URL(baseUrl),host=url.hostname;
 return url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash&&
  !isIP(host)&&/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(host)&&
  !/\.(?:local|localhost|internal|lan|home|arpa)$/i.test(host)&&!/[?#\\]/.test(baseUrl);
}
const fingerprint=(value:string)=>createHash('sha256').update(value).digest('hex');
type ModelOwner={keeper:string;signer:string};
type OwnerGuard={owner:ModelOwner;check:()=>void};
export class ModelManagementError extends ModelOperationError {
 constructor(readonly code:'MODEL_BUSY'|'MODEL_MANAGED'|'MODEL_CHANGED'|'MODEL_ENDPOINT'){
  super(code,code==='MODEL_ENDPOINT'?400:409);
 }
}

/** SQLite has only signer fingerprints, binding revisions and local admission counts. Model connection secrets stay on the host. */
export class ModelService {
 private db:DatabaseSync;private closed=false;private changing=false;private configurationError=false;private managed=false;
 private lifecycle={busy:()=>false,invalidate:async()=>{}};
 private participants=new Set<{busy:()=>boolean;invalidate:()=>Promise<void>}>();
 private personalGate?:PersonalModelGate;
 private sourceGuard:()=>void=()=>{};
 private managedInference?:ManagedInferenceSource;
 private accountModels?:AccountModels;
 private managedTurns=new Set<string>();
 private generation=randomUUID();
 private workspace?:ModelWorkspace;
 private storageError?:ModelOperationError;
 private storage?:ModelStorage;
 private keeper?:string;
 private loading?:Promise<void>;
 private constructor(private options:ModelServiceOptions,private collection:ModelCollection){
  const {dataDir}=options;
  this.db=new DatabaseSync(join(dataDir,'model-service-bindings.sqlite'));
  this.db.exec(`PRAGMA journal_mode=WAL;
   CREATE TABLE IF NOT EXISTS bindings(scope TEXT NOT NULL,id TEXT NOT NULL,revision TEXT NOT NULL,PRIMARY KEY(scope,id));
   CREATE TABLE IF NOT EXISTS model_edit_signers(keeper TEXT PRIMARY KEY,signer TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS model_admissions(invocation TEXT PRIMARY KEY,connection TEXT NOT NULL,started INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS model_admissions_by_connection ON model_admissions(connection,started);`);
 }
 static async open(options:ModelServiceOptions):Promise<ModelService>{
  await ensureSettingsDirectory(options.dataDir);
  // Boot never touches a secret, the OS vault, or the network. The verified
  // owner loads an isolated collection separately from existing inference.
  const service=new ModelService(options,emptyCollection(options.legacyModel));
  if(process.platform!=='win32')await chmod(join(options.dataDir,'model-service-bindings.sqlite'),0o600);
  return service;
 }
 private forgetKeeper(){
  this.keeper=undefined;this.storage=undefined;this.storageError=undefined;
  this.configurationError=false;this.managed=false;this.generation=randomUUID();
  this.collection=emptyCollection(this.options.legacyModel);
 }
 private current(){
  if(!this.keeper)return false;
  try{if(!this.closed&&this.options.currentKeeper()===this.keeper)return true;}catch{/* Disconnected. */}
  this.forgetKeeper();return false;
 }
 private async identity(){
  try{
   const keeper=await this.options.requireKeeper();
   if(!this.closed&&keeper&&this.options.currentKeeper()===keeper)return keeper;
  }catch{/* Never expose authority errors or identity information. */}
  this.forgetKeeper();
  throw failure(brainModelNotice,403);
 }
 private async verify(keeper=this.keeper){
  const current=await this.identity();
  if(!keeper||keeper!==current||this.keeper!==current){
   if(this.keeper!==current)this.forgetKeeper();
   throw failure('主机身份已更改，请重新打开账号与密钥。',403);
  }
 }
 /** Coalesce concurrent loads, but a later request must prove custody again. */
 async ensureKeeper():Promise<void>{
  if(this.closed)throw failure(brainModelNotice,403);
  if(!this.loading)this.loading=this.loadKeeper().finally(()=>{this.loading=undefined;});
  await this.loading;
  if(!this.current())throw failure(brainModelNotice,403);
 }
 private async loadKeeper(){
  const keeper=await this.identity();
  if(this.keeper===keeper)return;
  this.forgetKeeper();
  const storage=new ModelStorage(this.options.dataDir,this.options.keyStore,keeper);
  let error:ModelOperationError|undefined;
  const saved=await storage.read().catch((cause:unknown)=>{
   error=cause instanceof ModelOperationError?cause:failure('模型配置无法读取，未改用其他账号。',503);
   return null;
  });
  if(this.closed||this.options.currentKeeper()!==keeper)throw failure(brainModelNotice,403);
  this.keeper=keeper;this.storage=storage;this.storageError=error;
  this.configurationError=!!error;this.managed=!!saved;
  if(saved)this.collection=saved;
 }
 async confirmKeeper(generation:string){
  await this.ensureKeeper();
  this.assertPersonalEdit();this.checkGeneration(generation);
 }
 private get profile(){this.current();return this.connection(this.collection.activeId);}
 private connection(id:string){
  const selected=this.collection.connections.find(c=>c.id===id);
  if(!selected)throw failure('模型连接已更改，请刷新后重试。');
  return selected;
 }
 configureWorkspace(workspace:ModelWorkspace){this.workspace=workspace;}
 private assignment(threadId?:string){
  if(!threadId||!this.current()||!this.collection.assignments.length||this.sourceView())return;
  const session=this.workspace?.session(threadId);
  if(!session)return;
  return this.collection.assignments.find(a=>a.scope==='session'&&a.targetId===session.id)
   ??this.collection.assignments.find(a=>a.scope==='project'&&a.targetId===session.projectId);
 }
 private selected(threadId?:string){
  const assignment=this.assignment(threadId);
  if(!assignment)return this.profile;
  const profile=this.connection(assignment.connectionId);
  return assignment.model?{...profile,model:wireModel(assignment.model,profile.baseUrl)}:profile;
 }
 private monthStart(){
  const now=new Date();
  return new Date(now.getFullYear(),now.getMonth(),1).getTime();
 }
 /** UW projects the local name only to callers on this host. */
 uwSource(threadId:string):UwView['modelSource']{
  const managed=this.sourceView();
  if(managed)return {scope:'managed',model:managed.model};
  if(!this.configured(threadId))return;
  const assignment=this.assignment(threadId);
  const profile=assignment?this.connection(assignment.connectionId):this.profile;
  const reminder=profile.monthlyReminder;
  const reached=reminder&&Number(this.db.prepare('SELECT COUNT(*) AS count FROM model_admissions WHERE connection=? AND started>=?').get(profile.id,this.monthStart())?.count)>=reminder;
  return {scope:assignment?.scope??'personal',name:profile.name,model:wireModel(assignment?.model??profile.model,profile.baseUrl),...(reached?{reminder:true}:{})};
 }
 private bindingRevision(scope:Scope,threadId?:string){
  const head=this.sourceView();
  const managed=(head?.account||scope==='uw'&&threadId)&&head;
  return managed?'managed:'+managed.revision:this.selected(threadId).connectionRevision;
 }
 configureLifecycle(lifecycle:{busy:()=>boolean;invalidate:()=>Promise<void>}){this.lifecycle=lifecycle;}
 configurePersonalGate(gate:PersonalModelGate){this.personalGate=gate;}
 configureSourceGuard(guard:()=>void){this.sourceGuard=guard;}
 configureManagedInference(source:ManagedInferenceSource){this.managedInference=source;}
 configureAccountModels(client:AccountModels){this.accountModels=client;}
 async refreshAccountModel(force=false){
  if(!this.closed&&!this.current()&&!this.managedInference?.view())await this.accountModels?.refresh(force);
 }
 // Explicit group or owner quota choices retain priority. A device that
 // owns the secret never routes back to itself through the account bridge.
 private sourceView(){
  const managed=this.managedInference?.view();
  if(managed)return {...managed,account:false};
  if(!this.accountModels||this.current())return null;
  const shared=this.accountModels.view();
  return shared?{...shared,account:true,catalogState:undefined}:null;
 }
 /** Only explicitly adapted entry points may use these methods. Legacy
  * snapshot/save/test remain fenced while a head is selected. */
 private assertManagedAvailable(){if(this.closed||this.changing)throw failure('模型配置正在更新，请稍后再试。');if(this.managedInference)this.managedInference.check();else this.sourceGuard();}
 validateManagedModel(model:string,threadId?:string){
  this.assertManagedAvailable();modelIdSchema.parse(model);
  if(!this.configured(threadId))throw failure(this.unavailableReason(threadId),503);
 }
 bindManaged(scope:Scope,id:string,threadId?:string){
  this.assertManagedAvailable();
  this.db.prepare('INSERT INTO bindings VALUES(?,?,?) ON CONFLICT(scope,id) DO NOTHING').run(scope,id,this.bindingRevision(scope,threadId));
  this.assertManagedBinding(scope,id,threadId);
 }
 /** Copilot is a single tool-free text request, not a running Agent body.
  * Its source keeps the original unknown receipt; local activity ends after
  * finish is reported, so an interrupted chat cannot lock unrelated settings. */
 async beginCopilotTextTurn(id:string,invocationId:string,check:()=>void):Promise<ManagedModelTurn>{
  z.string().uuid().parse(invocationId);
  if(!id.startsWith('copilot:')||!id.endsWith(':'+invocationId)||id.length>200)throw failure('小舱调用身份不正确。',400);
  // The account settings page runs on the keeper. Its success does not warm
  // this device's model catalog. Resolve it before choosing or binding a model.
  if(this.accountModels&&!this.current()&&!this.managedInference?.view()){
   if(this.closed||this.changing)throw failure('模型配置正在更新，请稍后再试。');
   await this.managedInference?.ensureIdentity?.();
   check();
   this.assertManagedAvailable();
   if(!this.managedInference?.view()){
    const keeper=this.options.currentKeeper();
    if(keeper){
     await this.ensureKeeper();
     check();
     if(!this.current()||this.keeper!==keeper||this.sourceView())throw failure('准备请求期间模型来源已变更，请重新发送。');
    }else{
     const revision=await this.accountModels.prepareTurn();
     check();
     const source=this.sourceView();
     if(!source?.account||source.revision!==revision)throw failure('账号模型已更改，请重新发送。');
    }
   }
  }
  const model=this.defaultModel();
  const sessionId=`harness:room:${id}`;
  if(this.managedTurns.has(sessionId))throw failure('本轮小舱请求仍在处理，请核对原回执。');
  this.bindManaged('room',id);
  const retire=()=>{this.managedTurns.delete(sessionId);if(!this.closed)this.db.prepare('DELETE FROM bindings WHERE scope=? AND id=?').run('room',id);};
  let turn:ManagedModelTurn;
  try{turn=await this.beginManagedTurn('room',id,model,invocationId);}catch(error){retire();throw error;}
  let finishing:Promise<void>|undefined;
  return {...turn,finish:result=>finishing??=(async()=>{try{await turn.finish(result);}finally{retire();}})()};
 }
 assertManagedBinding(scope:Scope,id:string,threadId?:string){this.assertManagedAvailable();if(!this.isCurrent(scope,id,threadId))throw failure('此任务属于之前的模型连接，请新建会话或任务。');}
 managedRevision(threadId?:string){this.assertManagedAvailable();return this.sourceView()?.revision??this.selected(threadId).connectionRevision;}
 managedContextRevision(){this.assertManagedAvailable();const head=this.sourceView();return head?.account?head.revision:this.profile.connectionRevision;}
 assertManagedAdmission(revision:string,threadId?:string){if(revision!==this.managedRevision(threadId))throw failure('准备请求期间模型来源已变更，请重新发送。');}
 inferenceInventory(){return {sessions:(this.db.prepare('SELECT scope,id FROM bindings').all()).map(row=>({id:`harness:${row.scope}:${row.id}`,agent:row.scope==='room'?'room-router':'deepseek-harness'})),inFlight:this.managedTurns.size};}
 async beginManagedTurn(scope:Scope,id:string,model:string,invocationId:string,threadId?:string):Promise<ManagedModelTurn>{
  this.assertManagedBinding(scope,id,threadId);this.validateManagedModel(model,threadId);
  if(!this.db.prepare('SELECT 1 FROM bindings WHERE scope=? AND id=?').get(scope,id))throw failure('原任务尚未登记，未调用模型。');
  const sessionId=`harness:${scope}:${id}`;if(this.managedTurns.has(sessionId))throw failure('原任务仍在执行或等待回执。');
  const source=this.managedInference,view=this.sourceView(),profile=this.selected(threadId),keeper=this.keeper;
  // New hosts accept the selected model without requiring catalog discovery.
  // Legacy hosts keep their advertised default; personal credentials stay untouched.
  const selected=view?(view.catalogState!==undefined||scope==='room'&&view.models.some(m=>m.id===model)?model:view.model):wireModel(model,profile.baseUrl);
  if(!view&&!profile.apiKey)throw failure('此连接没有可用的密钥，未改用其他账号。',503);
  const personal=view?null:Object.freeze({baseUrl:profile.baseUrl,model:selected,apiKey:profile.apiKey!,revision:profile.connectionRevision});
  this.managedTurns.add(sessionId);let lease:Awaited<ReturnType<ManagedInferenceSource['begin']>>|undefined;
  try{
   if(view?.account){
    this.sourceGuard();
    lease=await this.accountModels!.begin(selected);
    if(this.sourceView()?.revision!==view.revision||lease.connection?.revision!==view.revision)throw failure('账号模型已更改，请重新发送。');
    this.sourceGuard();
   }else lease=await source?.begin({sessionId,agent:scope==='room'?'room-router':'deepseek-harness',invocationId,model:selected});
   if(this.closed)throw failure('模型运行器已关闭。');
   if(threadId)this.assertManagedBinding(scope,id,threadId);
   if(!lease?.connection&&personal){
    await this.verify(keeper);
    if(this.sourceView())throw failure('模型来源已变更，未回退到 API Key。');
    this.assertManagedBinding(scope,id,threadId);
   }
   const connection=lease?.connection??personal;if(!connection)throw failure('主机没有返回本轮调用能力，未使用个人额度。');
   if(connection===personal){
    const invocation=createHash('sha256').update(JSON.stringify([sessionId,invocationId])).digest('hex');
    this.db.prepare('INSERT OR IGNORE INTO model_admissions VALUES(?,?,?)').run(invocation,profile.id,Date.now());
   }
   let finishing:Promise<void>|undefined;
   return {
    connection,
    assertActive:async()=>{
     if(finishing)throw failure('本轮调用已结束。');
     if(view?.account){
      this.sourceGuard();
      if(this.sourceView()?.revision!==view.revision)throw failure('账号模型已更改，请重新发送。');
     }
     if(lease?.assertActive)await lease.assertActive();else source?.check();
     if(connection===personal&&(!this.current()||this.keeper!==keeper))throw failure(brainModelNotice,403);
    },
    finish:result=>finishing??=(async()=>{
     await lease?.finish(result);
     // The account bridge revokes its local one-turn token even on an
     // interrupted stream. Only a managed quota lease has a pending receipt.
     if(result==='completed'||lease?.local||view?.account)this.managedTurns.delete(sessionId);
    })(),
   };
  }catch(error){if(lease){try{await lease.finish('completed');this.managedTurns.delete(sessionId);}catch{/* Retain unknown admission. */}}else this.managedTurns.delete(sessionId);throw error;}
 }
 registerLifecycle(lifecycle:{busy:()=>boolean;invalidate:()=>Promise<void>}){this.participants.add(lifecycle);return()=>{this.participants.delete(lifecycle);};}
 configured(threadId?:string){
  if(this.sourceView())return true;
  if(!this.current())return false;
  const profile=this.selected(threadId);
  return !this.configurationError&&!!profile.apiKey&&!profile.disabled;
 }
 unavailableReason(threadId?:string){
  if(!this.current())return brainModelNotice;
  if(this.configurationError)return '原模型配置暂不可用，请在云舱模型中检查安全存储。未切换账号。';
  if(this.selected(threadId).disabled)return '指定的模型连接已停用，请在云舱模型中重新启用或选择其他连接。未自动切换账号。';
  return '请在「设置 → 云舱模型」中填写 API 密钥。同一账号只需填写一次。';
 }
 /** Text-only adapters can use personal Messages connections, never managed Responses quotas. */
 textAvailable(purpose:'social'|'file-search'){
  try{
   this.assertAvailable();
   const head=this.sourceView();
   if(head)return head.account&&(purpose==='file-search'||'officialDeepSeek' in head&&head.officialDeepSeek===true);
   return this.configured()&&(purpose==='file-search'||officialModelBase(this.profile.baseUrl));
  }catch{return false;}
 }
 async textConnection(purpose:'social'|'file-search'):Promise<TextConnection>{
  if(!this.textAvailable(purpose))throw failure('此功能所需的模型连接暂不可用。',503);
  const head=this.sourceView();
  if(!head){
   const connection=await this.authorizedSnapshot();
   if(purpose==='social'&&!officialModelBase(connection.baseUrl))throw failure('请使用 DeepSeek 官方服务。');
   return Object.freeze({...connection,assertActive:async()=>{
    const current=await this.authorizedSnapshot();
    if(current.revision!==connection.revision||current.model!==connection.model)throw failure('模型连接已变化，请重试。');
   }});
  }
  if(!head.account)throw failure('模型来源已变化，请重试。');
  const turn=await this.accountModels!.begin(head.model);
  const assertActive=async()=>{
   await turn.assertActive();
   this.assertAvailable();
   const current=this.sourceView();
   if(!current?.account||current.revision!==head.revision||turn.connection.revision!==head.revision||
    !turn.connection.accountRelay||purpose==='social'&&!turn.connection.officialDeepSeek)throw failure('账号模型已变化，请重试。');
  };
  try{
   await assertActive();
   return Object.freeze({...turn.connection,assertActive,finish:turn.finish});
  }catch(error){await turn.finish('unknown');throw error;}
 }
 roomModelAvailable(){
  const head=this.sourceView();
  if(head)return !head.account||'officialDeepSeek' in head&&head.officialDeepSeek===true&&/^deepseek/i.test(head.model);
  return this.configured()&&/^deepseek/i.test(this.profile.model)&&new URL(this.profile.baseUrl).hostname==='api.deepseek.com';
 }
 roomDisambiguationModel(){
  const head=this.sourceView();
  if(head)return head.models.find(m=>/^deepseek/i.test(m.id))?.id;
  return this.configured()&&/^deepseek/i.test(this.profile.model)?this.profile.model:undefined;
 }
 defaultModel(threadId?:string){return this.sourceView()?.model??this.selected(threadId).model;}
 connectionRevision(){this.assertAvailable();return this.profile.connectionRevision;}
 assertAdmission(revision:string){this.assertAvailable();if(revision!==this.profile.connectionRevision)throw failure('准备请求期间模型连接已变更，请重新发送。');}
 assertAvailable(){this.sourceGuard();if(this.closed||this.changing)throw failure('模型配置正在更新，请稍后再试。');}
 publicSettings(canConfigure:boolean):ButlerSettings {
  const head=this.sourceView();if(head)return {model:head.model,baseUrl:'',credentialConfigured:true,runtime:harnessRuntimeLabel,modelService:{version:1,canConfigure:false,custody:head.account?'account':'managed',models:head.models}};
  if(!this.current())return {model:'',baseUrl:'',credentialConfigured:false,runtime:harnessRuntimeLabel,
   modelService:{version:1,canConfigure:false,custody:'required',models:[]}};
  const models=officialModelBase(this.profile.baseUrl)?[{id:'deepseek-flash',label:'DeepSeek Flash'},{id:'deepseek-v4-pro',label:'DeepSeek V4 Pro'}]:[{id:this.profile.model,label:this.profile.model}];
  if(!models.some(model=>model.id===this.profile.model))models.unshift({id:this.profile.model,label:this.profile.model});
  return {model:this.profile.model,baseUrl:this.profile.baseUrl,credentialConfigured:this.configured(),runtime:harnessRuntimeLabel,modelService:{version:1,canConfigure,models,...(canConfigure?{custody:'brain' as const,connectionManager:true as const,credentialSource:this.configurationError?'unavailable':this.managed?'application':'legacy',configurationError:this.configurationError}: {})}};
 }
 async authorizedSnapshot(model?:string):Promise<ModelConnection>{
  this.assertAvailable();
  const keeper=this.keeper;
  await this.ensureKeeper();
  this.assertAvailable();
  if(this.sourceView()||keeper&&keeper!==this.keeper)throw failure('模型来源已更改，未使用个人密钥。');
  if(!this.configured())throw failure(this.unavailableReason(),503);
  const parsed=modelIdSchema.parse(model??this.profile.model),effective=wireModel(parsed,this.profile.baseUrl);
  return Object.freeze({baseUrl:this.profile.baseUrl,model:effective,apiKey:this.profile.apiKey!,revision:this.profile.connectionRevision});
 }
 bind(scope:Scope,id:string){this.assertAvailable();this.db.prepare('INSERT INTO bindings VALUES(?,?,?) ON CONFLICT(scope,id) DO NOTHING').run(scope,id,this.profile.connectionRevision);this.assertBinding(scope,id);}
 isCurrent(scope:Scope,id:string,threadId?:string){return (this.db.prepare('SELECT revision FROM bindings WHERE scope=? AND id=?').get(scope,id)?.revision??'legacy')===this.bindingRevision(scope,threadId);}
 sameBinding(scope:Scope,id:string,referenceId:string){
  const revision=(taskId:string)=>this.db.prepare('SELECT revision FROM bindings WHERE scope=? AND id=?').get(scope,taskId)?.revision??'legacy';
  return revision(id)===revision(referenceId);
 }
 assertBinding(scope:Scope,id:string){this.assertAvailable();if(!this.isCurrent(scope,id))throw failure('此任务属于之前的模型连接，请新建会话或任务。');}
 private assertPersonalEdit(){
  if(!this.current())throw failure(brainModelNotice,403);
  if(this.sourceView())throw failure('当前使用主机或群组额度，个人模型绑定暂不生效。');
  this.assertAvailable();
  if(this.storageError)throw this.storageError;
 }
 private draft(value:unknown,previous:SavedConnection|null,name?:string):SavedConnection{
  const parsed=modelServiceInput.safeParse(value);
  if(!parsed.success)throw failure('模型地址、模型 ID 或 API key 格式不正确。',400);
  const input=parsed.data,baseUrl=cleanModelBase(input.baseUrl),model=wireModel(input.model,baseUrl);
  const sameAddress=!!previous&&cleanModelBase(previous.baseUrl)===baseUrl;
  if(!sameAddress&&!input.apiKey?.trim())throw failure('新建连接或更改服务地址后，请重新输入 API key。不会把原密钥发往新地址。',400);
  const apiKey=input.apiKey?.trim()?validateKey(input.apiKey):previous?.apiKey;
  if(!apiKey)throw failure('请先输入 API key。',400);
  return {id:previous?.id??randomUUID(),name:name??previous!.name,baseUrl,model,apiKey,disabled:previous?.disabled,monthlyReminder:previous?.monthlyReminder,
   connectionRevision:sameAddress&&apiKey===previous?.apiKey?previous.connectionRevision:randomUUID()};
 }
 private async checkOwnerStorage(storage:ModelStorage){
  if(this.managed){
   try{return await storage.assertUnchanged();}
   catch(error){
    if(error instanceof ModelOperationError&&error.status===409)throw new ModelManagementError('MODEL_CHANGED');
    throw error;
   }
  }
  // A first signed write must still be creating a new account file, even
  // after a slow keychain check. A separate legacy file is never adopted.
  if(!this.keeper||lstatSync(modelFile(this.options.dataDir,this.keeper),{throwIfNoEntry:false}))
   throw new ModelManagementError('MODEL_CHANGED');
 }
 private async commit(next:ModelCollection,guard?:()=>void,edit?:ModelOwner){
  const keeper=this.keeper,storage=this.storage;
  if(!storage||!this.current())throw failure(brainModelNotice,403);
  this.changing=true;
  try {
   if(this.managedTurns.size||this.lifecycle.busy()||[...this.participants].some(p=>p.busy())){
    if(edit)throw new ModelManagementError('MODEL_BUSY');
    throw failure('云舱、UW、网页助手或 Agent 还有任务，请结束或停止后保存。');
   }
   await this.lifecycle.invalidate();
   for(const participant of this.participants)await participant.invalidate();
   this.sourceGuard();
   if(this.closed||this.sourceView())throw failure('模型来源已更改。');
   await this.verify(keeper);
   guard?.();
   await storage.write(next,async()=>{
    await this.verify(keeper);
    if(edit)await this.checkOwnerStorage(storage);
    this.sourceGuard();
    if(this.closed||this.sourceView())throw failure('模型来源已更改。');
    guard?.();
   });
   if(!this.current()||this.keeper!==keeper)throw failure(brainModelNotice,403);
   this.collection=next;
   this.managed=true;
   this.generation=randomUUID();
   // Pin only after the successful encrypted write. This never grants
   // permission to use other secrets or writes to the Agent grant store.
   if(edit)this.db.prepare('INSERT OR IGNORE INTO model_edit_signers VALUES(?,?)').run(edit.keeper,edit.signer);
  }finally{this.changing=false;}
 }
 async retryStorage(){
  await this.ensureKeeper();this.assertAvailable();
  if(!this.storageError)return;
  this.changing=true;
  try{
   const keeper=this.keeper;
   const saved=await this.storage!.read();
   await this.verify(keeper);
   if(!saved)throw this.storageError;
   this.collection=saved;this.managed=true;this.configurationError=false;
   this.generation=randomUUID();this.storageError=undefined;
  }finally{this.changing=false;}
 }
 async save(value:unknown):Promise<ButlerSettings>{
  this.assertPersonalEdit();
  const profile=this.draft(value,this.profile);
  await this.commit({...this.collection,connections:this.collection.connections.map(c=>c.id===profile.id?profile:c)});
  return this.publicSettings(true);
 }
 private legacyPending(){
  return existsSync(modelFile(this.options.dataDir))||existsSync(join(this.options.dataDir,'deepseek-api-key'))
   ||'DEEPSEEK_API_KEY' in process.env||'MAC_BUTLER_DEEPSEEK_KEY_FILE' in process.env;
 }
 /** Even removing the last connection leaves a saved collection. Only a
  * pristine, never-saved profile is eligible for cross-device setup. */
 private assertBlankProfile(){
  const {connections,assignments,activeId}=this.collection,profile=connections[0];
  if(this.managed||this.configurationError||connections.length!==1||assignments.length||
     profile.id!==activeId||profile.connectionRevision!=='legacy'||profile.apiKey!==null||
     profile.disabled||profile.monthlyReminder||profile.baseUrl!==DEFAULT_MODEL_BASE_URL||
     this.legacyPending()||existsSync(modelFile(this.options.dataDir,this.keeper)))
   throw failure('已有模型设置，请在主机上管理。');
 }
 assertAccountModel(binding:{accountId:string;brainId:string}){
  this.assertPersonalEdit();
  if(this.keeper!==JSON.stringify([binding.accountId,binding.brainId]))throw failure(brainModelNotice,403);
 }
 initialSetupGeneration(binding:{accountId:string;brainId:string}){
  this.assertAccountModel(binding);
  if(this.configured())return null;
  this.assertBlankProfile();
  return this.generation;
 }
 setupTarget(binding:{accountId:string;brainId:string},allowEdit:boolean){
  // Older, edit-capable clients can also sign a replacement for an empty
  // default slot. Never relax the unsigned first-use protocol.
  if(allowEdit){
   this.assertAccountModel(binding);
   if(this.emptyOwnerSlot()){
    const {id:activeId,baseUrl,model}=this.profile;
    return {kind:'edit' as const,generation:this.generation,activeId,baseUrl,model};
   }
  }
  const generation=this.initialSetupGeneration(binding);
  const {activeId}=this.collection;
  if(generation)return {kind:'initial' as const,generation,activeId};
  if(!allowEdit||!this.editableProfile())return null;
  const {baseUrl,model}=this.profile;
  return {kind:'edit' as const,generation:this.generation,activeId,baseUrl,model};
 }
 private emptyOwnerSlot(){
  const {connections,assignments,activeId}=this.collection,profile=connections[0];
  return connections.length===1&&!assignments.length&&profile.id===activeId&&profile.apiKey===null&&
   !profile.disabled&&!profile.monthlyReminder&&!this.configurationError&&profile.baseUrl===DEFAULT_MODEL_BASE_URL&&
   (this.managed||profile.connectionRevision==='legacy'&&this.legacyPending()&&!existsSync(modelFile(this.options.dataDir,this.keeper)));
 }
 private editableProfile(){
  // A migrated binding can retain its original turn revision. Eligibility
  // comes from the keeper-authenticated encrypted collection, never a v1
  // file, environment variable or an unclaimed installation.
  const {apiKey,disabled,baseUrl,model}=this.profile;
  return this.managed&&!!apiKey&&!disabled&&editableEndpoint(baseUrl)&&
   !baseUrl.includes(apiKey)&&!model.includes(apiKey);
 }
 private ownerGuard(generation:string,publicKey:string,assertAuthorized:()=>void):OwnerGuard{
  const keeper=this.keeper!;
  const owner={keeper:fingerprint(keeper),signer:fingerprint(publicKey)};
  const check=()=>{
   assertAuthorized();
   if(!this.current()||this.keeper!==keeper)throw failure(brainModelNotice,403);
   if(generation!==this.generation)throw new ModelManagementError('MODEL_CHANGED');
   const pin=this.db.prepare('SELECT signer FROM model_edit_signers WHERE keeper=?').get(owner.keeper);
   if(pin&&pin.signer!==owner.signer)throw failure('主机授权已过期。',403);
  };
  return {owner,check};
 }
 async editActive(binding:{accountId:string;brainId:string},target:ModelEdit,value:{model:string;apiKey:string},
  publicKey:string,assertAuthorized:()=>void){
  this.assertAccountModel(binding);
  const edit=this.ownerGuard(target.generation,publicKey,assertAuthorized);
  const guard=()=>{
   edit.check();
   const profile=this.profile;
   if(!(this.editableProfile()||this.emptyOwnerSlot())||profile.id!==target.activeId||profile.baseUrl!==target.baseUrl||profile.model!==target.model)
    throw failure('模型配置已更改。');
  };
  guard();
  // draft() ordinarily permits retaining a key for a local edit. A remote
  // edit must always supply a fresh explicit value inside the sealed box.
  const apiKey=validateKey(value.apiKey);
  const profile=this.draft({baseUrl:target.baseUrl,model:value.model,apiKey},this.profile);
  if(profile.baseUrl.includes(apiKey)||profile.model.includes(apiKey)||this.profile.apiKey&&profile.model.includes(this.profile.apiKey))
   throw failure('模型地址、模型 ID 或 API key 格式不正确。',400);
  await this.commit({...this.collection,connections:this.collection.connections.map(c=>c.id===profile.id?profile:c)},guard,edit.owner);
 }
 async setupInitial(binding:{accountId:string;brainId:string},generation:string,model:SetupModel,apiKey:string,assertAuthorized:()=>void){
  assertAuthorized();
  if(this.initialSetupGeneration(binding)!==generation)throw failure('模型配置已更改。');
  const profile=this.draft({baseUrl:DEFAULT_MODEL_BASE_URL,model,apiKey},this.profile);
  await this.commit({...this.collection,connections:[profile]},()=>{
   assertAuthorized();
   this.checkGeneration(generation);
   this.assertBlankProfile();
  });
 }
 catalog():ModelCatalog{
  this.assertPersonalEdit();
  const stats=this.db.prepare('SELECT connection,COUNT(*) FILTER (WHERE started>=?) AS count,MAX(started) AS last FROM model_admissions GROUP BY connection').all(this.monthStart());
  const {activeId,assignments,connections}=this.collection;
  const legacyPending=this.legacyPending();
  return {custody:'brain',keeperDigest:createHash('sha256').update(this.keeper!).digest('hex'),legacyPending,generation:this.generation,activeId,storage:this.managed?this.storage!.storage():'external',assignments:assignments.map(a=>({...a})),
   connections:connections.map(({id,name,model,baseUrl,apiKey,monthlyReminder,disabled})=>{
    const stat=stats.find(row=>row.connection===id);
    return {id,name,model,baseUrl,monthlyReminder,disabled,configured:!!apiKey,turns:Number(stat?.count??0),lastUsedAt:stat?Number(stat.last):null};
   })};
 }
 targets():ModelTargets{
  this.assertPersonalEdit();
  return this.workspace?.targets()??{projects:[],sessions:[]};
 }
 private checkGeneration(generation:string){
  if(generation!==this.generation)throw failure('其他窗口已修改模型配置，请刷新后重试。');
 }
 private assertCatalogMetadata(collection:ModelCollection){
  // Model labels and URLs are returned in clear. Reject a key pasted into
  // those fields, including when a local record predates signed management.
  for(const {apiKey,baseUrl,name,model} of collection.connections){
   if(apiKey&&(baseUrl.includes(apiKey)||name.includes(apiKey)||model.includes(apiKey)))
    throw failure('请勿将 API key 填入名称、模型 ID 或服务地址。',400);
  }
 }
 managementTarget(binding:{accountId:string;brainId:string}){
  if(!this.current()||this.keeper!==JSON.stringify([binding.accountId,binding.brainId]))throw failure(brainModelNotice,403);
  if(this.sourceView())throw new ModelManagementError('MODEL_MANAGED');
  if(this.changing)throw new ModelManagementError('MODEL_BUSY');
  this.assertPersonalEdit();
  return {kind:'manage' as const,generation:this.generation};
 }
 // Only the signed account path uses this entry. Re-check the same ticket,
 // signer, source and storage after each wait before sending or persisting.
 async manage(binding:{accountId:string;brainId:string},generation:string,command:ModelCommand,
  publicKey:string,assertAuthorized:()=>void){
  this.managementTarget(binding);
  const guard=this.ownerGuard(generation,publicKey,assertAuthorized);
  const check=()=>{
   guard.check();
   this.managementTarget(binding);
  };
  const verify=async()=>{
   check();
   await this.checkOwnerStorage(this.storage!);
   check();
  };
  await verify();
  switch(command.kind){
   case 'catalog':
    this.assertCatalogMetadata(this.collection);
    return {kind:'catalog' as const,catalog:this.catalog()};
   case 'targets':return {kind:'targets' as const,targets:this.targets()};
   case 'test':{
    if(!editableEndpoint(command.probe.baseUrl))throw new ModelManagementError('MODEL_ENDPOINT');
    const result=await this.test(command.probe,verify);
    await verify();
    return {kind:'test' as const,result};
   }
   case 'change':{
    const {change}=command;
    if(change.action==='save'&&!editableEndpoint(change.baseUrl)&&(!change.connectionId||
      cleanModelBase(change.baseUrl)!==cleanModelBase(this.connection(change.connectionId).baseUrl)))
     throw new ModelManagementError('MODEL_ENDPOINT');
    const catalog=await this.change(change,guard);
    return {kind:'catalog' as const,catalog,changed:true as const};
   }
  }
 }
 async change(value:unknown,guard?:OwnerGuard):Promise<ModelCatalog>{
  this.assertPersonalEdit();
  const parsed=modelConnectionChange.safeParse(value);
  if(!parsed.success)throw failure('请检查名称、服务地址、模型 ID 和 API key。',400);
  const request=parsed.data;
  this.checkGeneration(request.generation);
  const existing=request.connectionId===null?null:this.connection(request.connectionId);
  const next=structuredClone(this.collection);
  switch(request.action){
   case 'save':{
    const previous=existing??(!this.profile.apiKey?this.profile:null);
    const saved=this.draft({baseUrl:request.baseUrl,model:request.model,apiKey:request.apiKey},previous,request.name);
    saved.monthlyReminder=request.monthlyReminder;
    if(next.connections.some(c=>c.id!==saved.id&&c.name===saved.name))throw failure('这个连接名称已在使用，请换个名称。');
    if(previous)next.connections=next.connections.map(c=>c.id===saved.id?saved:c);
    else {
     if(next.connections.length>=40)throw failure('本机最多保存 40 个模型连接。');
     next.connections.push(saved);
    }
    break;
   }
   case 'availability':{
    const profile=next.connections.find(c=>c.id===request.connectionId)!;
    if(!profile.apiKey)throw failure('请先配置此连接的 API key。');
    profile.disabled=request.disabled;
    break;
   }
   case 'activate':
    if(existing?.disabled)throw failure('请先启用这个模型连接。');
    if(!existing?.apiKey)throw failure('请先配置此连接的 API key。');
    next.activeId=existing.id;
    break;
   case 'remove':
    if(next.assignments.some(a=>a.connectionId===request.connectionId))throw failure('请先解除或调整这个连接的项目及会话绑定。');
    if(next.activeId===request.connectionId){
     if(next.connections.length>1)throw failure('请先指定另一个默认连接。');
     const empty=initialCollection({model:'deepseek-flash',baseUrl:DEFAULT_MODEL_BASE_URL,apiKey:null,connectionRevision:randomUUID()});
     Object.assign(next,empty);
    }else next.connections=next.connections.filter(c=>c.id!==request.connectionId);
    break;
   case 'assign':{
    const {scope,targetId,connectionId}=request;
    next.assignments=next.assignments.filter(a=>a.scope!==scope||a.targetId!==targetId);
    if(connectionId!==null){
     if(existing?.disabled)throw failure('请先启用这个模型连接。');
     if(!existing?.apiKey)throw failure('请先配置此连接的 API key。');
     const targets=this.targets();
     if(!(scope==='project'?targets.projects:targets.sessions).some(t=>t.id===targetId))throw failure('项目或会话不可用，请刷新后重试。');
     if(next.assignments.length>=1000)throw failure('本机最多保存 1000 个项目或会话绑定。');
     next.assignments.push({scope,targetId,connectionId,...(request.model?{model:request.model}:{})});
    }
    break;
   }
  }
  if(guard)this.assertCatalogMetadata(next);
  await this.commit(next,guard?.check,guard?.owner);
  return this.catalog();
 }
 async setDefaultModel(model:string){await this.authorizedSnapshot(model);await this.save({baseUrl:this.profile.baseUrl,model});}
 async test(value:unknown,beforeProbe?:()=>Promise<void>):Promise<{ok:boolean;message:string}>{
  const run=()=>this.testPersonal(value,beforeProbe);
  return this.personalGate?this.personalGate.run(run):run();
 }
 private async testPersonal(value:unknown,beforeProbe?:()=>Promise<void>):Promise<{ok:boolean;message:string}>{
  await this.verify();
  if(beforeProbe)await beforeProbe();
  this.assertPersonalEdit();
  const probe=modelConnectionProbe.safeParse(value);
  if(probe.success)this.checkGeneration(probe.data.generation);
  const profile=probe.success
   ?this.draft({baseUrl:probe.data.baseUrl,model:probe.data.model,apiKey:probe.data.apiKey},probe.data.connectionId?this.connection(probe.data.connectionId):null,'测试')
   :this.draft(value,this.profile);
  if(profile.disabled)throw failure('请先启用这个模型连接。');
  if(!profile.apiKey)throw failure('请输入 API key 后测试。',400);
  const base=profile.baseUrl.endsWith('/v1')?profile.baseUrl:profile.baseUrl+'/v1';
  try {
   const response=await fetch(base+'/messages',{method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','x-api-key':profile.apiKey,'anthropic-version':'2023-06-01'},body:JSON.stringify({model:profile.model,max_tokens:8,stream:false,thinking:{type:'disabled'},messages:[{role:'user',content:'Reply OK.'}]})});
   if(!response.ok){await response.body?.cancel();return {ok:false,message:response.status===401||response.status===403?'模型服务拒绝了凭据，请核对 API key。'
    :response.status===402?'服务提示支付或额度问题，请到服务商核对。未切换密钥。'
    :response.status===429?'请求受限，请稍后再试或到服务商核对额度。未切换密钥。'
    :'模型服务未接受测试请求，请核对地址和模型 ID。'};}
   const reader=response.body?.getReader();if(!reader)return {ok:false,message:'模型服务未返回有效回复。'};let bytes=0;const parts:Uint8Array[]=[];
   try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>65536)throw Error('Response too large');parts.push(part.value);}}finally{await reader.cancel().catch(()=>{});}
   const result=JSON.parse(Buffer.concat(parts).toString('utf8')) as {type?:unknown;content?:unknown};
   return result.type==='message'&&Array.isArray(result.content)?{ok:true,message:'连接成功，模型已响应。'}:{ok:false,message:'服务回复与 Messages 协议不匹配。'};
  }catch{return {ok:false,message:'模型连接测试未完成，请核对地址、网络和模型 ID。'};}
 }
 close(){if(!this.closed){this.closed=true;this.accountModels?.close();this.forgetKeeper();this.db.close();}}
}
