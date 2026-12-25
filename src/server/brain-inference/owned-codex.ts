import {receiverLaunch,type CodexReceiver} from './receiver.js';
import {mkdirSync} from 'node:fs';
import {CodexServerConnection,type ServerRpc} from '../agent-workbench/connection.js';
import {inferenceDatabase} from './database.js';import {codexBrainRuntime} from './agent-adapters.js';
import {originalCodexPolicy,resumeOriginalCodexThread} from './codex-thread-binding.js';
import type {OwnerInferenceDevice,DeviceInferenceTurn} from './device.js';
type OwnedRpc=ServerRpc&{reset?:()=>Promise<void>};
type Input={sessionId:string;nativeThreadId:string|null;invocationId:string;model:string;requiredSource?:'owner-brain'|'group-pool';requireOwnerPool?:boolean;followDeviceSource?:true;collaborationSession?:true};
const fail=(message:string)=>Object.assign(Error(message),{status:409});
/** One owned native runtime per admitted turn. Original threads, sandbox and
 * approvals remain local; no head-side Agent or textual tool translation. */
export class OwnedCodexInference {
 private db;private active=new Map<string,{turn:DeviceInferenceTurn;rpc:OwnedRpc|null;nativeThreadId:string|null}>();private starting=new Set<string>();private starts=new Set<Promise<ServerRpc|null>>();private finishing=new Map<string,Promise<void>>();private closed=false;private closing?:Promise<void>;
 constructor(private o:{directory:string;home:string;executable:()=>CodexReceiver|string|null;device:Pick<OwnerInferenceDevice,'begin'>&Partial<Pick<OwnerInferenceDevice,'reconcileFinished'|'identity'|'sourceIdentity'>>;create?:(options:ConstructorParameters<typeof CodexServerConnection>[0])=>OwnedRpc}){
  this.db=inferenceDatabase(o.directory,'owned-codex-policy.sqlite');this.db.exec('CREATE TABLE IF NOT EXISTS policies(sessionId TEXT PRIMARY KEY,value TEXT NOT NULL);');
 }
 remember(sessionId:string,value:unknown){const saved=originalCodexPolicy(value);this.db.prepare('INSERT INTO policies VALUES(?,?) ON CONFLICT(sessionId) DO UPDATE SET value=excluded.value').run(sessionId,JSON.stringify(saved));}
 ready(sessionId:string,nativeThreadId:string|null){if(!nativeThreadId)return true;const row=this.db.prepare('SELECT value FROM policies WHERE sessionId=?').get(sessionId);if(!row)return false;try{return originalCodexPolicy(JSON.parse(String(row.value))).thread.id===nativeThreadId;}catch{return false;}}
 async reconcileFinished(sessionId:string,invocationIds:string[]){
  await this.finishing.get(sessionId);
  if(this.active.has(sessionId)||this.starting.has(sessionId))throw fail('原 Codex 轮次仍在执行。');
  await this.o.device.reconcileFinished?.(sessionId,'codex',invocationIds);
 }
 begin(input:Input):Promise<ServerRpc|null>{
  if(this.closed||this.starting.has(input.sessionId)||this.active.has(input.sessionId))return Promise.reject(fail('原 Codex 轮次尚未释放。'));
  this.starting.add(input.sessionId);const work=this.start(input).finally(()=>{this.starting.delete(input.sessionId);this.starts.delete(work);});this.starts.add(work);return work;
 }
 private assertOpen(){if(this.closed)throw fail('原 Codex 运行器已关闭。');}
 private async start(input:Input):Promise<ServerRpc|null>{
  const admittedEngine=input.collaborationSession?this.o.executable():null;
  if(input.collaborationSession&&!admittedEngine)throw fail('这台设备缺少协作楼执行组件。请安装本机 Codex 后重启云舱，或安装云舱完整版。');
  let turn:DeviceInferenceTurn|undefined,rpc:OwnedRpc|null=null;
  try{
   turn=await this.o.device.begin({sessionId:input.sessionId,agent:'codex',invocationId:input.invocationId,model:input.model,...input.requiredSource?{requiredSource:input.requiredSource}:{}});
   this.assertOpen();
   const receiver=this.o.device.sourceIdentity?.()??this.o.device.identity?.();
   const roomHost=input.collaborationSession?this.roomHost(input,turn,receiver):null;
   const follow=!roomHost&&!!turn.sourceDevice&&(!input.requiredSource||input.followDeviceSource);
   if(follow&&(receiver?.accountId!==turn.sourceDevice!.accountId||receiver.hostId!==turn.sourceDevice!.hostId))throw fail('原任务所属设备已变化。');
   if(follow&&!this.ready(input.sessionId,input.nativeThreadId))throw fail('无法恢复此设备上的原 Codex 线程。');
   if(turn.policy.mode!=='personal'&&!turn.connection)throw fail('所选额度来源未返回有效的推理连接。');
   if(turn.connection){
    const engine=admittedEngine??this.o.executable();
    if(!engine)throw fail('此设备尚未安装可用的受控 Server 引擎；未调用个人引擎。');
    if(!this.ready(input.sessionId,input.nativeThreadId))throw fail('原 Codex 线程权限尚未核对，未新建替代会话。');
    const config=codexBrainRuntime(turn.connection),env={...process.env,CODEX_HOME:this.o.home};
    for(const key of ['CLOUSTRA_SOURCE_AUTHORIZE_URL','CLOUSTRA_SOURCE_CAPABILITY'])delete (env as NodeJS.ProcessEnv)[key];
    for(const key of ['OPENAI_API_KEY','CODEX_API_KEY','CODEX_ACCESS_TOKEN','OPENAI_FEDERATION_RULE_ID','OPENAI_IDENTITY_TOKEN_FILE','OPENAI_WORKLOAD_IDENTITY_CONTEXT'])delete (env as NodeJS.ProcessEnv)[key];
    // Do not call prepareCodexServerHome: a receiving device needs no model login
    // and the ephemeral capability must never become a persistent auth file.
    mkdirSync(this.o.home,{recursive:true,mode:0o700});
    const launch=receiverLaunch(typeof engine==='string'?{kind:'app-server',executable:engine}:engine,config.args);
    rpc=(this.o.create??(options=>new CodexServerConnection(options)))({...launch,env,systemProxy:()=>undefined});
    await rpc.request('account/login/start',config.login);
    this.assertOpen();
    if(input.nativeThreadId){const saved=this.db.prepare('SELECT value FROM policies WHERE sessionId=?').get(input.sessionId)!;await resumeOriginalCodexThread(rpc,JSON.parse(String(saved.value)),'owned','idle');}
    this.assertOpen();
   }
   // Execution stays on this receiver; the next admitted turn follows its current host.
   this.active.set(input.sessionId,{turn,rpc,nativeThreadId:input.nativeThreadId});return rpc;
  }catch(error){let result:'completed'|'unknown'='completed';try{await rpc?.reset?.();}catch{result='unknown';}finally{rpc?.close();}await turn?.finish(result);throw error;}
 }
 private roomHost(input:Input,turn:DeviceInferenceTurn,receiver:ReturnType<OwnerInferenceDevice['sourceIdentity']>|undefined){
  if(!receiver?.brainId||input.requiredSource!=='owner-brain'||!turn.connection||turn.policy.mode!=='owner-brain'||
     turn.policy.state!=='active'||turn.policy.brainId!==receiver.brainId)throw fail('协作会话尚未接通本人的主机额度。');
  // Historical collaboration_hosts rows are not routing or authorization state.
  // device.begin() admits the current turn; active turns retain their own lease.
  return {accountId:receiver.accountId,hostId:receiver.hostId,brainId:receiver.brainId};
 }
 canSteer(sessionId:string){
  const active=this.active.get(sessionId);return !!active?.rpc&&!!active.turn.allowSteer;
 }
 allowSteer(sessionId:string){
  const active=this.active.get(sessionId);
  if(!active?.rpc||!active.turn.allowSteer)throw fail('原轮次的推理连接尚不支持运行中补充输入。');
  return active.turn.allowSteer();
 }
 finish(sessionId:string,result:'completed'|'unknown'){
  const old=this.finishing.get(sessionId);if(old)return old;
  const work=this.finishTurn(sessionId,result).finally(()=>this.finishing.delete(sessionId));this.finishing.set(sessionId,work);return work;
 }
 private async finishTurn(sessionId:string,result:'completed'|'unknown'){
  const active=this.active.get(sessionId);if(!active)return;
  // Removal happens after all awaits; a fast next send cannot steal the thread.
  try{
   if(active.rpc){
    if(result==='completed'){
     const saved=this.db.prepare('SELECT value FROM policies WHERE sessionId=?').get(sessionId);
     const id=active.nativeThreadId??(saved?originalCodexPolicy(JSON.parse(String(saved.value))).thread.id:null);
     if(id)this.remember(sessionId,await active.rpc.request('thread/resume',{threadId:id,excludeTurns:true}));
    }
    await active.rpc.reset?.();active.rpc.close();
   }
   await active.turn.finish(result);
  }catch(error){active.rpc?.close();await active.turn.finish('unknown').catch(()=>{});throw error;}
  finally{this.active.delete(sessionId);}
 }
 close(){if(this.closing)return this.closing;this.closed=true;return this.closing=(async()=>{await Promise.allSettled(this.starts);await Promise.allSettled([...this.active.keys()].map(id=>this.finish(id,'unknown')));this.db.close();})();}
}
