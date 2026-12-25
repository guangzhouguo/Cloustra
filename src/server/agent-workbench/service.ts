import {sessionTurn,sessionReference,codexTurnInput} from '../session-context.js';
import {codexGuideConfig} from '../guide-runtime.js';
import {PublicData,publicPageTool} from '../codex-team/public-data.js';
import type {CollectionSpec,WorkerReport} from '../../shared/codex-team.js';
import {serverPermissionModeSchema,serverModelSettings} from '../../shared/agent-workbench.js';
import {codexCatalogModels,type CodexSessionDefaults} from '../codex-session-defaults.js';
import type {SessionCreationOptions,SessionCreationSettings} from '../../shared/codex-settings.js';
import {codexPermissionPreset} from '../codex-permissions.js';
import {directIdSchema} from '../../shared/direct-protocol.js';
import {visibleTurnReplies} from '../../shared/session-replies.js';
import {readServerAccount} from './account.js';
import {serverLastCompletedTurn} from '../../shared/server-last-reply.js';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,statSync} from 'node:fs';
import {join,isAbsolute} from 'node:path';
import {serverConversationItems,serverCreateSchema,serverSendSchema,serverAnswerSchema,serverSettingsSchema,type ServerCreate,type ServerSend,type ServerAnswer,type ServerCatalog,type ServerDirectory,type ServerSession,type ServerPrompt,type ServerMessage} from '../../shared/agent-workbench.js';
import {CodexServerBusyError,type ServerRpc,type RpcEvent} from './connection.js';
import {EMPTY_SESSION_USAGE,type SessionDetail} from '../../shared/types.js';
import type {CodexDelivery,CodexSendRequest,DeliveryStatus} from '../../shared/codex-sync.js';
import {CodexServerStore} from './store.js';
import {generatedImageMessage,type NativeGeneratedImage} from './images.js';
import {object,projectNativeItem} from './items.js';
import {applyNativeNotification} from './events.js';
import {parseNativePrompt,type NativePrompt} from './prompts.js';
import {probeNativeCapabilities,unavailableCapabilities} from './capabilities.js';
import {serverThreadPermissions,serverTurnPermissions} from './permissions.js';
import type {ServerSettingsInput,ServerPermissionMode} from '../../shared/agent-workbench.js';
import type {OwnedCodexInference} from '../brain-inference/owned-codex.js';
const problem=(message:string,status=409)=>Object.assign(Error(message),{status});
export {CodexServerBusyError};
const fingerprint=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
// Items cross the wire as unknown; items.ts validates against the versioned protocol.
type NativeTurn={id:string;status:string;items?:unknown[];itemsView?:'notLoaded'|'summary'|'full';error?:{message?:string}|null};
type ModelPage={data:{id:string;model:string;displayName:string;isDefault:boolean;defaultReasoningEffort:string;supportedReasoningEfforts:{reasoningEffort:string}[];hidden?:boolean}[];nextCursor?:string|null};
type ThreadReply={thread:{id:string;turns?:NativeTurn[]}};
type Approval=NativePrompt&{wireId:string|number;sessionId:string;turnId:string;rpc:ServerRpc};
type TurnReferenceContext=()=>Record<string,{kind:'untrusted';value:string;name?:string}>;
type ResumeReceipt={requestId:string;expectedTurnId:string;turnId?:string;status:DeliveryStatus;error:string|null};
type ResumeTurn=Pick<ServerSend,'requestId'|'model'|'effort'|'inferenceSource'>&{resumeTurnId:string};
// Empty turns have no user item. Store their control receipts with the session
// in the same transaction as the request ID, outside the paginated transcript.
type StoredSession=ServerSession&{
 resumes?:ResumeReceipt[];
 lastStart?:Pick<ServerSend,'model'|'effort'|'inferenceSource'>&{summaryOnly?:true};
};
function publicSession({resumes:_,lastStart:__,...session}:StoredSession):ServerSession{return session;}
// Our managed sends contain one optional text part followed by registered local images.
function historyUserKey(wire:Record<string,unknown>){
 if(!Array.isArray(wire.content)||!wire.content.length)return;
 const parts=[];
 for(const value of wire.content){
  const part=object(value);
  if(part.type==='text'&&typeof part.text==='string')parts.push(['text',part.text]);
  else if(part.type==='localImage'&&typeof part.path==='string')parts.push(['localImage',part.path]);
  else return;
 }
 return JSON.stringify(parts);
}
function submittedUserKey(message:ServerMessage){
 const images=message.imageSources??[];
 if(message.attachmentIds?.length&&message.attachmentIds.length!==images.length)return;
 return JSON.stringify([...(message.text.trim()?[['text',message.text]]:[]),...images.map(image=>['localImage',image.path])]);
}
function matchHistoryUsers(messages:ServerMessage[],turnId:string,items:unknown[]){
 const users=items.map(object).filter(item=>item.type==='userMessage'&&typeof item.id==='string'&&item.id);
 const remaining=new Set(messages.filter(m=>m.role==='user'&&m.delivery&&(!m.turnId||m.turnId===turnId)&&(!m.steerTurnId||
  m.steerTurnId===turnId&&(m.turnId||m.delivery.status==='submitting'||m.delivery.status==='delivery_unknown'))));
 const matches=new Map<Record<string,unknown>,ServerMessage>();
 function bind(item:Record<string,unknown>,message:ServerMessage){matches.set(item,message);remaining.delete(message);}
 for(const item of users){
  const id=item.clientId??item.clientUserMessageId??item.id;
  const message=[...remaining].find(m=>m.id===id);
  if(message)bind(item,message);
 }
 const unidentified=users.filter(item=>!matches.has(item)&&!item.clientId&&!item.clientUserMessageId);
 const keys=unidentified.map(historyUserKey);
 for(const [index,item] of unidentified.entries()){
  const key=keys[index];
  const candidates=[...remaining].filter(m=>(m.turnId===turnId||m.steerTurnId===turnId)&&key!==undefined&&submittedUserKey(m)===key);
  // An ACK already proves the turn. An unacknowledged steer additionally needs
  // one possible receipt and one matching native input in this turn.
  const confirmed=candidates.find(m=>m.turnId===turnId);
  if(confirmed)bind(item,confirmed);
  else if(candidates.length===1&&keys.indexOf(key)===keys.lastIndexOf(key))bind(item,candidates[0]);
 }
 // Older single-input snapshots may omit the original prompt's content.
 if(users.length===1&&unidentified.length===1&&!matches.size){
  const known=[...remaining].filter(m=>m.turnId===turnId||m.steerTurnId===turnId);
  if(known.length===1&&known[0].turnId===turnId&&!known[0].steerTurnId)bind(users[0],known[0]);
 }
 return matches;
}
/** App-owned Sessions. Native IDs are private bindings, never inferred from titles or imported. */
export class CodexServerService {
 private readonly publicData:PublicData;
 private pageReads=new Map<string,Set<AbortController>>();
 private endReads(id:string){for(const c of this.pageReads.get(id)??[])c.abort();this.pageReads.delete(id);}
 private sessions=new Map<string,StoredSession>();private versions=new Map<string,number>();private inFlight=new Map<string,string>();private approvals=new Map<string,Approval>();private loaded=new Set<string>();
 private generations=new WeakMap<ServerRpc,string>();
 private connected:ServerCatalog={connected:false,account:'unavailable',models:[],error:''};private connecting:{source?:'owner-brain'|'group-pool';result:Promise<ServerCatalog>}|null=null;
 private catalogKeys=new Map<string,string>();
 private dirty=new Set<string>();private flushTimer:ReturnType<typeof setTimeout>|null=null;private unsubscribe:()=>void;private closed=false;
 private preparingSource:Promise<void>|null=null;
 private recovering=new Map<string,Promise<void>>();private recoveryPending=new Set<string>();private recoveryTimer:ReturnType<typeof setInterval>;
 private routed=new Map<string,{rpc:ServerRpc;source?:ServerCatalog['source'];unsubscribe:()=>void}>();private dispatching=new Map<string,Promise<void>>();private finishing=new Map<string,Promise<void>>();private finishQueued=new Map<string,'completed'|'unknown'>();
 constructor(private options:{archivedSessionIds?:()=>ReadonlySet<string>;isArchived?:(id:string)=>boolean;guideEntry?:string;personalWorkspace?:(sessionId:string)=>boolean;explicitLocal?:()=>boolean;followsDeviceSource?:(sessionId:string)=>boolean;collaborationSession?:(sessionId:string,projectId:string|null)=>boolean;sessionDefaults?:()=>CodexSessionDefaults|undefined;newSessionPermissionMode?:ServerPermissionMode;rpc:ServerRpc;inference?:Pick<OwnedCodexInference,'begin'|'remember'|'ready'|'finish'>&Partial<Pick<OwnedCodexInference,'reconcileFinished'|'allowSteer'|'canSteer'>>;inferenceEnabled?:(requiredSource?:'owner-brain'|'group-pool')=>boolean|Promise<boolean>;inferenceCatalog?:(requiredSource?:'owner-brain'|'group-pool')=>Promise<ServerCatalog|null>;store:CodexServerStore;directory:string;projects:()=>{id:string;name:string;roots:string[]}[];onChange?:(id:string)=>void;onDirectoryChange?:(id:string)=>void;onDeliveryChange?:(id:string)=>void;documentInputs?:(id:string,request:CodexSendRequest)=>Promise<{images:string[];writableRoots:string[]}>;onTurnComplete?:(id:string)=>void}){
  this.publicData=new PublicData(join(options.directory,'public-records'));
  for(const s of options.store.all() as StoredSession[]){
   if('usage' in s)delete s.usage; // Older snapshots may still carry session counters.
   s.pending=[];
   const pendingSteers=s.messages.filter(m=>m.steerTurnId&&!m.turnId&&m.delivery?.status==='submitting');
   for(const m of pendingSteers){m.delivery!.status='delivery_unknown';m.delivery!.error='补充输入送达情况待核实。';}
   if(pendingSteers.length)options.store.save(s);
   if(s.approvalState?.pending.length){s.approvalState.expired+=s.approvalState.pending.length;s.approvalState.pending=[];options.store.save(s);}
   if(s.state==='sending'||s.state==='running'){
    s.state='unknown';s.error='服务正在恢复原任务连接。';
    for(const m of s.messages)if(m.delivery&&['submitting','running'].includes(m.delivery.status)){m.delivery.status='delivery_unknown';m.delivery.error=s.error;}
    for(const r of s.resumes??[])if(['submitting','running'].includes(r.status)){r.status='delivery_unknown';r.error=s.error;}
    options.store.save(s);
   }
   this.sessions.set(s.id,s);if(s.state==='unknown'||s.inferenceSource||options.inference&&s.messages.some(m=>m.delivery))this.recoveryPending.add(s.id);
  }
  this.unsubscribe=options.rpc.onEvent(event=>this.event(event));
  this.recoveryTimer=setInterval(()=>{for(const s of this.sessions.values())if(s.state==='unknown'||this.recoveryPending.has(s.id))void this.recover(s.id);},2500);this.recoveryTimer.unref();
 }
 account(){return readServerAccount(this.options.rpc);}
 async capabilities(id:string){const s=this.get(id);if(this.sessionSource(s)&&!this.routed.has(id))return unavailableCapabilities();return probeNativeCapabilities(this.rpc(id),s.cwd,s.nativeThreadId);}
 catalog():ServerCatalog{return {...structuredClone(this.connected),conditionalSettings:true};}
 teamReceipt(id:string,requestId:string){
  const s=this.get(id),user=s.messages.find(m=>m.role==='user'&&m.id===requestId);
  const final=user?.delivery?.status==='completed'&&user.turnId
    ?s.messages.findLast(m=>m.role==='assistant'&&m.turnId===user.turnId&&m.assistantPhase!=='commentary'&&m.text.trim()):undefined;
  return {state:s.state,error:s.error,status:user?.delivery?.status,output:final?.text,
    pending:user?.turnId===s.turnId?s.pending[0]?.title:undefined};
 }
 collectionArtifact(id:string,name:string){return this.publicData.artifact(id,name);}
 certifyCollection(id:string,report:WorkerReport){
  const s=this.get(id);if(!s.research)throw problem('会话没有登记采集字段。');
  return this.publicData.certify(id,s.research,report,s.cwd);
 }
 completedFollowUp(id:string,after:string){
  const s=this.get(id);
  if(s.state!=='completed'||!s.turnId)return;
  const anchor=s.messages.findIndex(m=>m.role==='user'&&m.id===after&&['completed','failed','interrupted'].includes(m.delivery?.status??''));
  if(anchor<0||s.messages[anchor].turnId===s.turnId)return;
  const user=s.messages.slice(anchor+1).find(m=>m.role==='user'&&m.turnId===s.turnId&&m.delivery?.status==='completed');
  const final=s.messages.findLast(m=>m.role==='assistant'&&m.turnId===s.turnId&&m.assistantPhase!=='commentary'&&m.text.trim());
  if(user&&final)return {id:user.id,output:final.text,input:user.text};
 }
 projectRoot(id:string){const root=this.options.projects().find(p=>p.id===id)?.roots[0];if(!root||!isAbsolute(root))throw problem('登记的项目不可用。');return root;}
 private wordHistoryChecks=new Map<string,number>();
 wordReceipt(id:string,requestId:string){
  const s=this.sessions.get(id),user=s?.messages.find(m=>m.id===requestId&&m.role==='user'&&m.wordReply);
  if(!s||!user?.delivery)return;
  // After a disconnect/restart, reconcile the existing turn from native history without re-sending it.
  if(s.nativeThreadId&&(user.delivery.status==='delivery_unknown'||user.delivery.status==='running'&&!this.loaded.has(id))){
   if(Date.now()-(this.wordHistoryChecks.get(id)??0)>15000){
    this.wordHistoryChecks.set(id,Infinity);
    void this.sync(id).catch(()=>{}).finally(()=>this.wordHistoryChecks.set(id,Date.now()));
   }
  }
  const final=user.delivery.status==='completed'&&user.turnId?s.messages.findLast(m=>m.role==='assistant'&&m.turnId===user.turnId&&m.completedItem&&m.assistantPhase!=='commentary'):undefined;
  return {status:user.delivery.status,error:user.delivery.error,output:final?.text};
 }

 directory():ServerDirectory{
  const archived=this.options.archivedSessionIds?.();
  return {capabilities:{collaboration:1,collaborationFrame:1,steer:1,stopTurn:1,resumeInterruptedTurn:1,history:true},catalog:this.catalog(),projects:this.options.projects().map(({id,name})=>({id,name})),sessions:[...this.sessions.values()]
    .filter(s=>!archived?.has(s.id)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))
    .map(session=>{
      const {messages,pending,replyItemIds,...s}=publicSession(session),pausedTurnId=this.pausedTurn(session);
      return {...s,pendingCount:pending.length,...pausedTurnId?{pausedTurnId}:{}};
    })};
 }
 session(id:string):ServerSession{return this.history(id);}
 turnReplies(id:string,turnId:string|null){
  const s=this.get(id),replies=visibleTurnReplies(s.messages,turnId);
  if(!turnId||s.replyBoundaryTurnId!==turnId||!s.replyItemIds)return replies;
  const byId=new Map(replies.map(reply=>[reply.id,reply]));
  return s.replyItemIds.flatMap(id=>{const reply=byId.get(id);return reply?[reply]:[];});
 }
 private recordReplyBoundary(s:ServerSession,turn:NativeTurn){
  if(turn.status!=='completed'||!Array.isArray(turn.items))return;
  if(turn.itemsView==='full'){
   // The terminal snapshot may replace draft IDs or order them differently
   // from live deltas. Keep the canonical sequence while preserving the
   // original Server timeline for the native session UI.
   const ids=new Set<string>();
   for(const value of turn.items){
    const item=object(value);
    if(item.type==='agentMessage'&&typeof item.id==='string')ids.add(item.id);
   }
   s.replyItemIds=[...ids];
   s.replyBoundaryTurnId=turn.id;
  }else if(turn.itemsView===undefined&&this.turnReplies(s.id,turn.id).some(reply=>reply.phase!=='commentary')){
   if(s.replyBoundaryTurnId!==turn.id)delete s.replyItemIds;
   s.replyBoundaryTurnId=turn.id;
  }
 }
 async refreshWorkerReplies(id:string,turnId:string){
  const s=this.get(id);
  if(s.state!=='completed'||s.turnId!==turnId||s.replyBoundaryTurnId===turnId||!s.nativeThreadId)return;
  const rpc=this.rpc(id);
  if(this.sessionSource(s)&&!this.routed.has(id))return;
  // Some completion notifications intentionally omit the items. Read the
  // latest full turn once its history is available; another turn cannot qualify.
  const page=await rpc.request<{data:NativeTurn[]}>('thread/turns/list',{
   threadId:s.nativeThreadId,limit:1,sortDirection:'desc',itemsView:'full',
  }).catch(()=>null);
  let turn=page?.data?.[0];
  if(turn?.id!==turnId||turn.status!=='completed'||turn.itemsView!=='full'||!Array.isArray(turn.items)){
   // Older workers may supply the complete items only through thread/read.
   const history=await rpc.request<ThreadReply>('thread/read',{threadId:s.nativeThreadId,includeTurns:true}).catch(()=>null);
   const latest=history?.thread?.id===s.nativeThreadId?history.thread.turns?.at(-1):undefined;
   if(latest?.id!==turnId||latest.status!=='completed'||!Array.isArray(latest.items)||
     latest.itemsView!==undefined&&latest.itemsView!=='full')return;
   turn={...latest,itemsView:'full'};
  }
  if(this.closed||s.state!=='completed'||s.turnId!==turnId||this.rpc(id)!==rpc||!turn.items)return;
  for(const item of turn.items)if(object(item).type==='agentMessage')this.item(s,item,turnId,true);
  this.recordReplyBoundary(s,turn);this.changed(s);
 }
 history(id:string,before?:string,limit=150):ServerSession{
  const s=this.get(id),end=before===undefined?s.messages.length:s.messages.findIndex(m=>m.id===before);
  if(end<0||!Number.isInteger(limit)||limit<1||limit>200)throw problem('历史边界无效，请重新读取。',400);
  const archived=this.options.isArchived?.(id),pausedTurnId=this.pausedTurn(s);
  const start=Math.max(0,end-limit);return structuredClone({...publicSession(s),...archived?{archived:true}:{},...pausedTurnId?{pausedTurnId}:{},canSteer:!archived&&this.canSteer(s),messages:s.messages.slice(start,end).map((m,i)=>({...m,ordinal:start+i})),history:{before:start?s.messages[start].id:null,total:s.messages.length}});
 }
 private collaborationSession(session:ServerSession){return this.options.collaborationSession?.(session.id,session.projectId)===true;}
 private sessionSource(session:ServerSession){
  if(this.collaborationSession(session))return 'owner-brain';
  return this.followsDeviceSource(session.id)||this.options.explicitLocal?.()?undefined:session.inferenceSource;
 }
 sourceForSession(id:string,requested?:'owner-brain'|'group-pool'){return this.sendSource(this.get(id),requested);}
 followsDeviceSource(id:string){return this.options.followsDeviceSource?.(id)===true;}
 private sendSource(session:ServerSession,requested?:'owner-brain'|'group-pool'){
  if(this.collaborationSession(session)){
   if(requested==='group-pool')throw problem('协作项目的会话需要使用本人的主机额度。');
   return 'owner-brain';
  }
  if(requested&&!this.followsDeviceSource(session.id))return session.inferenceSource??requested;
  return requested??this.sessionSource(session);
 }
 private sourceInput(id:string,value:ServerSend):ServerSend{
  const input=value,session=this.get(id);
  const source=this.sendSource(session,input.inferenceSource);
  return source?{...input,inferenceSource:source}:input;
 }
 renameSession(id:string,title:string){
  const session=this.get(id);
  if(session.title===title)return;
  this.options.store.save({...session,title});
  session.title=title;
  this.versions.set(id,(this.versions.get(id)??0)+1);
  this.publish(id);
 }
 hasSession(id:string){return this.sessions.has(id);}
 private rpc(id:string){return this.routed.get(id)?.rpc??this.options.rpc;}
 inferenceInventory(){
  const sessions=[...this.sessions.values()].map(s=>{
   const nativeThreadId=s.nativeThreadId&&directIdSchema.safeParse(s.nativeThreadId).success?s.nativeThreadId:undefined;
   return {id:s.id,agent:'codex',...nativeThreadId?{nativeThreadId}:{}};
  });
  return {sessions,inFlight:[...this.sessions.values()].filter(s=>['sending','running','unknown'].includes(s.state)||this.finishing.has(s.id)).length,ready:!!this.options.inference&&[...this.sessions.values()].every(s=>this.options.inference!.ready(s.id,s.nativeThreadId))};}
 private recover(id:string,nativeOnly=false):Promise<void>{
  const old=this.recovering.get(id);if(old)return old;
  if(this.closed||this.dispatching.has(id)||this.finishing.has(id))return Promise.resolve();
  const work=(async()=>{
   const s=this.get(id);await this.sync(id,!nativeOnly);
   // A device refresh preparing its process cannot await its own catalog or leases.
   // Leave those checks queued for the recovery timer.
   if(this.closed||nativeOnly)return;
   if(!this.connected.connected)await this.connect(this.sessionSource(s));
   if(this.connected.connected&&!['unknown','sending','running'].includes(s.state))this.recoveryPending.delete(id);else this.recoveryPending.add(id);
  })().catch(()=>{if(!this.closed)this.recoveryPending.add(id);/* Retry read-only recovery, never turn/start. */}).finally(()=>this.recovering.delete(id));
  this.recovering.set(id,work);return work;
 }
 async prepareInferenceSource(sessionId?:string,includeCold=false){
  if(this.closed)throw problem('原 Codex 服务已关闭。');
  if(this.preparingSource)throw new CodexServerBusyError('原 Codex 来源正在准备。');
  const assertIdle=()=>{
   if(this.closed)throw problem('原 Codex 服务已关闭。');
   if(this.approvals.size)throw new CodexServerBusyError('原 Codex 会话正在等待确认。');
   if(this.finishing.size||this.dispatching.size||[...this.sessions.values()].some(s=>['sending','running','unknown'].includes(s.state)))throw new CodexServerBusyError('原 Codex 轮次尚未结束。');
  };
  this.preparingSource=(async()=>{
   for(const s of this.sessions.values()){
    if(!this.recovering.has(s.id)&&(s.state==='unknown'||this.recoveryPending.has(s.id)))await this.recover(s.id,sessionId===undefined);
   }
   assertIdle();
   for(const s of this.sessions.values()){
    if(!s.nativeThreadId||this.routed.has(s.id))continue;
    const cold=!this.loaded.has(s.id);
    const recoverMissing=includeCold||sessionId===s.id;
    if(cold&&(!recoverMissing||this.options.inference?.ready(s.id,s.nativeThreadId)))continue;
    const original=await this.options.rpc.request<ThreadReply>('thread/resume',{
     threadId:s.nativeThreadId,excludeTurns:true,...cold?{cwd:s.cwd,...serverThreadPermissions(s.permissionMode)}:{},
    });
    if(original.thread?.id!==s.nativeThreadId)throw problem('无法核对原 Server 会话的权限。');
    this.options.inference?.remember(s.id,original);
   }
   // Resuming a thread can deliver a native approval or a turn notification.
   assertIdle();
   const rpc=this.options.rpc as ServerRpc&{reset?:()=>Promise<void>};if(!rpc.reset)throw problem('原 Codex 进程不支持安全释放。');await rpc.reset();this.loaded.clear();
  })();
  try{await this.preparingSource;}finally{this.preparingSource=null;}
 }

 fileContext(id:string){const s=this.get(id);return {sessionId:s.id,cwd:s.cwd,projectRoots:this.options.projects().find(p=>p.id===s.projectId)?.roots??[s.cwd]};}
 catalogSession(id:string):{summary:SessionDetail['session'];pendingInteractionCount:number;pausedTurnId?:string}{
  const s=this.get(id),pausedTurnId=this.pausedTurn(s);
  const status=s.state==='running'?'inProgress':s.state==='completed'?'completed':s.state==='failed'?(pausedTurnId?'interrupted':'failed'):'unknown';
  const latestTurn=s.turnId?{id:s.turnId,status} as const:null;
  return {summary:{id:s.id,provider:'codex',title:s.title,cwd:s.cwd,model:s.model||null,updatedAt:s.updatedAt,archived:false,state:s.state,stateSource:'codex-server',latestTurn,lastCompletedTurn:serverLastCompletedTurn(s,true)??null,capabilities:{read:true,send:true,interrupt:true}},pendingInteractionCount:s.pending.length,...pausedTurnId?{pausedTurnId}:{}};
 }
 fileDetail(id:string):SessionDetail{
  const s=this.get(id),{summary,pausedTurnId}=this.catalogSession(id);return {session:summary,items:serverConversationItems({...s,pausedTurnId,messages:s.messages.slice(-200)}),coverage:s.messages.length>200?'partial':'complete',coverageNote:'Codex Server 会话',totalItems:s.messages.length,observedAt:s.updatedAt,usage:EMPTY_SESSION_USAGE};
 }
 private assertWritable(id:string){
  if(this.options.isArchived?.(id))throw problem('已归档会话不能连接执行。');
 }
 settings(id:string,value:ServerSettingsInput,catalog=this.connected){
  this.assertWritable(id);
  const input=serverSettingsSchema.parse(value),s=this.get(id),model=catalog.models.find(m=>m.id===input.model);
  if(input.ifCurrent&&(s.model!==input.ifCurrent.model||s.effort!==input.ifCurrent.effort))return this.session(id);
  if(!(catalog.source&&catalog.catalogState!==undefined)&&(!model||!model.efforts.includes(input.effort)))throw problem('模型或思考强度不可用，请刷新模型目录。');
  // The active turn owns its submitted model and effort. These preferences apply to subsequent turns.
  s.model=input.model;s.effort=input.effort;if(input.permissionMode!==undefined)s.permissionMode=input.permissionMode;this.changed(s);return this.session(id);
 }
 deliveries(id:string,requestIds?:string[]):CodexDelivery[]{return this.get(id).messages.filter(m=>m.role==='user'&&m.delivery&&(!requestIds||requestIds.includes(m.id))).map(m=>({id:m.id,requestId:m.id,threadId:id,text:m.text,attachmentIds:m.attachmentIds,turnId:m.turnId??null,...m.delivery!}));}
 private receiptStatus(s:StoredSession,turnId:string|null,status:DeliveryStatus,error:string|null=null){
  for(const m of s.messages)if(m.delivery&&(turnId?m.turnId===turnId:m.id===this.inFlight.get(s.id))){m.delivery.status=status;m.delivery.error=error;m.delivery.updatedAt=new Date().toISOString();}
  const control=s.resumes?.find(r=>turnId?r.turnId===turnId:r.requestId===this.inFlight.get(s.id));
  if(control){control.status=status;control.error=error;}
 }
 async sendDocument(id:string,request:CodexSendRequest,authorization?:(()=>Promise<unknown>)|{note:string;prompt:string;beforeDispatch?:()=>Promise<unknown>},referenceContext?:TurnReferenceContext,delegatedSource?:'owner-brain'|'group-pool'){
  const word=typeof authorization==='object'?authorization:undefined;
  const beforeDispatch=typeof authorization==='function'?authorization:word?.beforeDispatch;
  await beforeDispatch?.();
  const s=this.get(id),hash=fingerprint({id,document:request}),prior=this.options.store.receipt(request.requestId);
  this.checkRequestSource(id,request.requestId,hash);
  if(prior){if(prior.sessionId!==id||prior.fingerprint!==hash)throw problem('发送编号已用于其他内容。');return this.deliveries(id,[request.requestId])[0];}
  const source=this.sendSource(s,delegatedSource);
  const current=source?await this.requiredCatalog(source):await this.options.inferenceCatalog?.();
  const catalog=current??(this.connected.source||!this.connected.connected?await this.connect():this.catalog());
  if(!catalog.connected||catalog.account==='unavailable')throw problem(catalog.error||'请先连接已登录的 Codex Server。');
  const preserve=catalog.source&&catalog.catalogState!==undefined&&s.model&&s.effort;
  const settings=preserve?{model:s.model,effort:s.effort}:this.sessionModel(s,catalog);
  const inputs=word?undefined:await this.options.documentInputs?.(id,request);
  if(request.attachmentIds?.length&&!inputs)throw problem('文件图片尚未接入此 Server。');
  if(source||catalog.ownerSubscription&&!this.options.inference?.ready(id,s.nativeThreadId))await this.prepareInferenceSource(id);
  await beforeDispatch?.();
  this.submit(id,{...source?{inferenceSource:source}:{},requestId:request.requestId,text:request.text,attachmentIds:request.attachmentIds,...settings},hash,inputs,beforeDispatch,catalog,referenceContext,word?.prompt);
  return this.deliveries(id,[request.requestId])[0];
 }
 private get(id:string){const s=this.sessions.get(id);if(!s)throw problem('Codex Server 会话不存在。',404);return s;}
 private publish(id:string){
  const s=this.get(id),key=JSON.stringify([s.title,s.projectId,s.nativeThreadId,s.turnId,s.state,s.model,s.pending.length,this.pausedTurn(s)]);
  if(this.catalogKeys.get(id)!==key){
   this.catalogKeys.set(id,key);this.options.onDirectoryChange?.(id);
  }
  this.options.onChange?.(id);
 }
 private changed(s:ServerSession,immediate=true){
  this.versions.set(s.id,(this.versions.get(s.id)??0)+1);s.updatedAt=new Date().toISOString();this.dirty.add(s.id);
  if(immediate){this.flush();this.options.onDeliveryChange?.(s.id);}else if(!this.flushTimer)this.flushTimer=setTimeout(()=>this.flush(),150);
 }
 private flush(){if(this.flushTimer)clearTimeout(this.flushTimer);this.flushTimer=null;const changed=[...this.dirty];
  for(const id of changed)this.options.store.save(this.get(id));
  this.dirty.clear();
  for(const id of changed)this.publish(id);}
 private async requiredCatalog(requiredSource:'owner-brain'|'group-pool'){
  const catalog=await this.options.inferenceCatalog?.(requiredSource);
  const verifiedOwnerPool=requiredSource==='owner-brain'&&catalog?.source==='group-pool'&&catalog.ownerSubscription===true;
  if(!catalog||catalog.source!==requiredSource&&!verifiedOwnerPool)throw problem(requiredSource==='group-pool'?'所选共享额度池尚未就绪。':'主机额度尚未接通，没有调用触角个人额度。');
  return catalog;
 }
 async connect(requiredSource?:'owner-brain'|'group-pool'):Promise<ServerCatalog>{
  while(this.connecting){
   if(this.connecting.source===requiredSource)return this.connecting.result;
   await this.connecting.result;
  }
  const result=(async()=>{
   try{
    const source=requiredSource?await this.requiredCatalog(requiredSource):await this.options.inferenceCatalog?.();
    if(source){this.connected=source;return this.catalog();}
    const account=await this.options.rpc.request<{account?:{type?:string}|null}>('account/read',{refreshToken:false});
    const models:ServerCatalog['models']=[];let cursor:string|null=null;
    do {const response:ModelPage=await this.options.rpc.request<ModelPage>('model/list',{limit:100,...(cursor?{cursor}: {})});
     for(const m of response.data??[])if(!m.hidden&&!models.some(x=>x.id===m.model))models.push({id:m.model,name:m.displayName??m.model,isDefault:!!m.isDefault,defaultEffort:m.defaultReasoningEffort,efforts:m.supportedReasoningEfforts.map(x=>x.reasoningEffort)});
     const next:string|null=response.nextCursor??null;if(next===cursor)break;cursor=next;
    }while(cursor&&models.length<500);
    this.connected={connected:true,account:account.account?.type==='chatgpt'?'chatgpt':account.account?.type==='apiKey'?'apiKey':'unavailable',models,error:account.account?'':'请先在主机 Codex 登录；这里会沿用同一登录。'};
   }catch(error){this.connected={connected:false,account:'unavailable',models:[],error:error instanceof Error?error.message:'Codex Server 连接失败。'};}
   return this.catalog();
  })().finally(()=>{this.connecting=null;});
  this.connecting={source:requiredSource,result};return result;
 }
 async sessionOptions(source:'owner-brain'|'group-pool'):Promise<SessionCreationOptions>{
  const catalog=await this.requiredCatalog(source);
  const permissions=serverPermissionModeSchema.options.map(mode=>{
   const {id,label,description}=codexPermissionPreset(mode);return {id,label,description};
  });
  const defaults=this.options.sessionDefaults?.()??{...serverModelSettings({model:'',effort:''},catalog.models),permissionMode:this.options.newSessionPermissionMode??'workspace'};
  return {models:catalog.connected&&catalog.account!=='unavailable'?codexCatalogModels(catalog.models):[],permissions,defaults};
 }
 create(value:ServerCreate,bindingOrResearch?:{id:string;settings?:SessionCreationSettings;inferenceSource?:'owner-brain'|'group-pool'}|CollectionSpec,origin:'user'|'team'='user'){
  const binding=bindingOrResearch&&'id' in bindingOrResearch?bindingOrResearch:undefined;
  const research=bindingOrResearch&&'segments' in bindingOrResearch?bindingOrResearch:undefined;
  const input=serverCreateSchema.parse(value),hash=fingerprint({create:input,...binding?{binding}:{},...origin==='team'||research?{origin,research}:{}}),prior=this.options.store.receipt(input.requestId);
  if(prior){if(prior.fingerprint!==hash)throw problem('创建编号已用于其他内容。');return this.session(prior.sessionId);}
  const project=input.projectId?this.options.projects().find(p=>p.id===input.projectId):null;
  if(input.projectId&&!project)throw problem('项目不可用，请重新选择。');
  const id=binding?.id??randomUUID();if(this.sessions.has(id))throw problem('会话编号已经绑定。');const cwd=project?.roots[0]??join(this.options.directory,'files',id);
  if(!isAbsolute(cwd))throw problem('项目目录无效。');
  if(!project?.roots.length)mkdirSync(cwd,{recursive:true,mode:0o700});
  if(!statSync(cwd).isDirectory())throw problem('项目目录不可用。');
  const defaults=origin==='user'&&!research?this.options.sessionDefaults?.():undefined;
  const permissionMode=origin==='user'&&!research?binding?.settings?.permissionMode??defaults?.permissionMode??this.options.newSessionPermissionMode:undefined;
  const s:ServerSession={permissionMode,...this.options.guideEntry&&origin==='user'&&!research&&!binding?.inferenceSource?{productGuide:true as const}:{},...research?{research}:{}, ...binding?{inferenceSource:binding.inferenceSource}:{},id,title:input.title,projectId:input.projectId,cwd,nativeThreadId:null,state:'idle',turnId:null,model:binding?.settings?.model??defaults?.model??'',effort:binding?.settings?.effort??defaults?.effort??'',messages:[],pending:[],error:'',updatedAt:new Date().toISOString()};
  this.options.store.reserve(input.requestId,hash,s);this.sessions.set(id,s);this.publish(id);return this.session(id);
 }
 private sendFingerprint(id:string,value:ServerSend,input:ServerSend){
  const hash=fingerprint({id,send:input}),prior=this.options.store.receipt(input.requestId);
  if(!prior||prior.sessionId!==id||prior.fingerprint===hash||value.inferenceSource||!this.collaborationSession(this.get(id)))return hash;
  // A previously accepted room send may have recorded the then-current device default.
  // Returning that exact receipt cannot dispatch it again or change its original source.
  const {inferenceSource,...original}=input;
  for(const source of [undefined,this.get(id).inferenceSource]){
   if(fingerprint({id,send:source?{...original,inferenceSource:source}:original})===prior.fingerprint)return prior.fingerprint;
  }
  return hash;
 }
 private pausedTurn(s:StoredSession){
  if(s.state!=='failed'||!s.turnId||!s.nativeThreadId||s.pending.length||s.research)return;
  if(s.resumes?.some(r=>r.turnId===s.turnId&&r.status==='interrupted'))return s.turnId;
  const user=s.messages.findLast(m=>m.role==='user'&&m.turnId===s.turnId&&m.delivery&&!m.steerTurnId);
  if(user?.delivery?.status==='interrupted'&&!user.wordReply)return s.turnId;
 }
 continuationReceipt(id:string,requestId:string){
  const receipt=this.get(id).resumes?.find(r=>r.requestId===requestId);
  if(receipt)return {requestId,status:receipt.status,error:receipt.error};
 }
 // A definitive refusal before the new turn started can be retried by an
 // explicit click. An uncertain write or a failed native turn cannot.
 private retryableResume(s:StoredSession,requestId:string,expectedTurnId:string){
  if(this.pausedTurn(s)===expectedTurnId)return s.resumes?.find(r=>
   r.requestId===requestId&&r.expectedTurnId===expectedTurnId&&!r.turnId&&r.status==='failed');
 }
 private resuming=new Map<string,Promise<void>>();
 async continueTurn(id:string,expectedTurnId:string,{requestId}:{requestId:string},authorize:()=>void){
  authorize();this.assertWritable(id);
  const s=this.get(id);
  const key=JSON.stringify([id,expectedTurnId,requestId]);
  if(!this.resuming.has(key)&&(!this.continuationReceipt(id,requestId)||this.retryableResume(s,requestId,expectedTurnId))){
   const start=this.resumeInterrupted(s,expectedTurnId,requestId,authorize).finally(()=>this.resuming.delete(key));
   this.resuming.set(key,start);
  }
  await this.resuming.get(key);
  authorize();
  const receipt=this.continuationReceipt(id,requestId);
  if(!receipt||!s.resumes?.some(r=>r.requestId===requestId&&r.expectedTurnId===expectedTurnId))throw problem('发送编号已用于其他内容或轮次。');
  return receipt;
 }
 private async resumeInterrupted(s:StoredSession,expectedTurnId:string,requestId:string,authorize:()=>void){
  const {id,nativeThreadId}=s;
  const check=()=>{
   authorize();this.assertWritable(id);
   const reserved=s.state==='sending'&&this.inFlight.get(id)===requestId;
   if(!nativeThreadId||s.nativeThreadId!==nativeThreadId||!reserved&&this.pausedTurn(s)!==expectedTurnId)throw problem('这个回合已结束或更换。');
  };
  check();
  // A quick click can arrive between the terminal event and release of the
  // completed turn's connection. Finish that handoff before claiming it again.
  await this.dispatching.get(id);
  await this.finishing.get(id);
  await this.recovering.get(id);
  check();
  const {model,effort,inferenceSource}=s.lastStart??s;
  const input:ResumeTurn={requestId,model,effort,resumeTurnId:expectedTurnId,inferenceSource:this.sendSource(s,inferenceSource)};
  await this.prepareTurn(id,input,fingerprint({id,resume:input}),async()=>check(),s.lastStart?.summaryOnly?{summaryOnly:true}:undefined);
  await this.dispatching.get(id);
 }
 async sendRequest(id:string,value:ServerSend,beforeDispatch?:()=>Promise<unknown>,team?:{summaryOnly:boolean}){
  this.assertWritable(id);
  const request=serverSendSchema.parse(value);
  if(request.expectedTurnId)return this.steer(id,request,request.expectedTurnId,beforeDispatch);
  const input=this.sourceInput(id,request),hash=team?fingerprint({id,send:input,team}):this.sendFingerprint(id,value,input);
  return this.prepareTurn(id,input,hash,beforeDispatch,team);
 }
 private async prepareTurn(id:string,input:ServerSend|ResumeTurn,hash:string,beforeDispatch?:()=>Promise<unknown>,team?:{summaryOnly:boolean}){
  const prior=this.options.store.receipt(input.requestId);
  this.checkRequestSource(id,input.requestId,hash);
  if(prior){
   if(prior.sessionId!==id||prior.fingerprint!==hash)throw problem('发送编号已用于其他内容。');
   if(!('resumeTurnId' in input&&this.retryableResume(this.get(id),input.requestId,input.resumeTurnId)))return this.session(id);
  }
  let sourceCatalog:ServerCatalog|undefined;
  if(!input.inferenceSource){
   await beforeDispatch?.();
   sourceCatalog=await this.options.inferenceCatalog?.()??undefined;
   if(!sourceCatalog&&this.connected.source&&this.options.explicitLocal?.())sourceCatalog=await this.connect();
   const threadId=this.get(id).nativeThreadId;
   if(sourceCatalog?.ownerSubscription&&!this.options.inference?.ready(id,threadId)){await beforeDispatch?.();await this.prepareInferenceSource(id);}
  }
  if(input.inferenceSource){
   await beforeDispatch?.();
   this.get(id);this.checkRequestSource(id,input.requestId,hash,true);
   try{
    const catalog=await this.requiredCatalog(input.inferenceSource);
    await beforeDispatch?.();sourceCatalog=catalog;await this.prepareInferenceSource(id);
   }catch(error){
    await beforeDispatch?.();
    if(error instanceof CodexServerBusyError||'resumeTurnId' in input)throw error;
    return this.rejectSourceSend(id,input,hash,error);
   }
  }
  // Team workers own independent workspaces and never inherit a document's writable roots.
  const inputs=team||'resumeTurnId' in input?undefined:await this.options.documentInputs?.(id,input);
  if('attachmentIds' in input&&input.attachmentIds?.length&&!inputs)throw problem('附件尚未接入此 Server。');
  await beforeDispatch?.();
  return this.submit(id,input,hash,inputs,beforeDispatch,sourceCatalog,undefined,undefined,team?.summaryOnly);
 }
 private canSteer(s:StoredSession){
  if(this.closed||s.state!=='running'||!s.turnId||!s.nativeThreadId||s.pending.length||this.finishing.has(s.id)||!this.loaded.has(s.id))return false;
  const primary=this.inFlight.get(s.id),routed=this.routed.get(s.id);
  if(!this.collaborationSession(s)||routed?.source!=='owner-brain'||!primary)return false;
  if(!s.messages.some(m=>m.id===primary&&m.turnId===s.turnId)&&!s.resumes?.some(r=>r.requestId===primary&&r.turnId===s.turnId))return false;
  return this.options.inference?.canSteer?.(s.id)??!!this.options.inference?.allowSteer;
 }
 private async steer(id:string,input:ServerSend,turnId:string,beforeDispatch?:()=>Promise<unknown>){
  await beforeDispatch?.();
  const s=this.get(id),hash=fingerprint({id,steer:input});
  const received=()=>{
   this.checkRequestSource(id,input.requestId,hash);
   const prior=this.options.store.receipt(input.requestId);
   if(prior&&(prior.sessionId!==id||prior.fingerprint!==hash))throw problem('发送编号已用于其他内容或轮次。');
   return !!prior;
  };
  if(received())return this.session(id);
  const routed=this.routed.get(id),rpc=routed?.rpc??this.options.rpc;
  const assertTurn=()=>{
   if(!this.canSteer(s)||s.turnId!==turnId||!s.nativeThreadId||this.routed.get(id)!==routed)throw problem('原轮次已结束、正在恢复或等待确认，请刷新会话。');
   if(input.inferenceSource&&input.inferenceSource!==routed?.source)throw problem('补充输入需要使用原轮次已授权的额度来源。');
   return s.nativeThreadId;
  };
  assertTurn();
  const inputs=input.attachmentIds?.length?await this.options.documentInputs?.(id,input):undefined;
  if(input.attachmentIds?.length&&inputs?.images.length!==input.attachmentIds.length)throw problem('附件尚未接入此 Server。');
  await beforeDispatch?.();
  if(received())return this.session(id);
  const threadId=assertTurn(),now=new Date().toISOString();
  const message:ServerMessage={id:input.requestId,role:'user',text:input.text,attachmentIds:input.attachmentIds,steerTurnId:turnId,
   ...inputs?.images.length?{imageSources:inputs.images.map((path,index)=>({id:input.requestId+':'+index,name:'图片 '+(index+1),path}))}:{},
   delivery:{status:'submitting',createdAt:now,updatedAt:now,error:null}};
  s.messages.push(message);
  try{this.options.store.reserve(input.requestId,hash,s);}catch(error){s.messages.pop();throw error;}
  let sent=false,withdraw:(()=>void)|undefined;
  try{
   if(routed)withdraw=this.options.inference?.allowSteer?.(id);
   sent=true;
   const result=await rpc.request<{turnId:string}>('turn/steer',{threadId,expectedTurnId:turnId,clientUserMessageId:input.requestId,
    input:[...input.text.trim()?[{type:'text',text:input.text,text_elements:[]}]:[],...(inputs?.images??[]).map(path=>({type:'localImage',path}))]});
   if(result.turnId!==turnId)throw problem('原轮次没有返回匹配的补充输入回执。');
   message.turnId=turnId;
   const original=s.messages.find(m=>m.turnId===turnId&&m.delivery&&!m.steerTurnId);
   message.delivery!.status=original?.delivery?.status??'accepted';
  }catch(error){
   const rejected=!sent||!!(error as {rpcRejected?:boolean})?.rpcRejected;
   if(rejected)withdraw?.();
   if(!message.turnId){message.delivery!.status=rejected?'failed':'delivery_unknown';message.delivery!.error=error instanceof Error?error.message:'补充输入送达情况待核实。';}
  }
  message.delivery!.updatedAt=new Date().toISOString();
  if(!this.closed)this.changed(s);
  return this.session(id);
 }
 private checkRequestSource(id:string,requestId:string,hash:string,bind=false){
  if(!this.options.store.sourceMatches(requestId,id,hash,bind))throw problem('发送编号已绑定原内容与推理来源，不能删除或更改来源要求。');
 }
 private rejectSourceSend(id:string,input:ServerSend,hash:string,error:unknown){
  const s=this.get(id),prior=this.options.store.receipt(input.requestId);
  if(prior){if(prior.sessionId!==id||prior.fingerprint!==hash)throw problem('发送编号已用于其他内容。');return this.session(id);}
  if(this.closed||this.preparingSource||['sending','running','unknown'].includes(s.state)||this.finishing.has(id)||this.dispatching.has(id))throw error;
  // A rejected head-only request retains its source requirement on replay, including after restart.
  const now=new Date().toISOString(),message=error instanceof Error?error.message:'主机额度尚未接通。';
  s.state='failed';s.turnId=null;s.error=message;
  s.messages.push({id:input.requestId,role:'user',text:input.text,attachmentIds:input.attachmentIds,delivery:{status:'failed',createdAt:now,updatedAt:now,error:message}});
  this.options.store.reserve(input.requestId,hash,s);this.changed(s);return this.session(id);
 }
 send(id:string,value:ServerSend){
  const request=serverSendSchema.parse(value);if(request.expectedTurnId)throw problem('本轮补充输入需要通过已授权的发送入口。');
  const input=this.sourceInput(id,request);if(input.attachmentIds?.length)throw problem('附件需要通过已注册输入发送。');return this.submit(id,input,this.sendFingerprint(id,value,input));
 }
 private submit(id:string,input:ServerSend|ResumeTurn,hash:string,inputs?:{images:string[];writableRoots:string[]},beforeDispatch?:()=>Promise<unknown>,sourceCatalog?:ServerCatalog,referenceContext?:TurnReferenceContext,wordPrompt?:string,summaryOnly=false){
  const s=this.get(id),prior=this.options.store.receipt(input.requestId);
  this.checkRequestSource(id,input.requestId,hash);
  const retry=prior&&'resumeTurnId' in input&&this.retryableResume(s,input.requestId,input.resumeTurnId);
  if(prior){
   if(prior.sessionId!==id||prior.fingerprint!==hash)throw problem('发送编号已用于其他内容。');
   if(!retry)return this.session(id);
  }
  this.assertWritable(id);
  if(this.closed)throw problem('原 Codex 服务已关闭。');
  if(this.preparingSource)throw new CodexServerBusyError('原 Codex 来源正在准备。');
  if(['sending','running','unknown'].includes(s.state)||this.finishing.has(id)||this.recovering.has(id)||this.options.inference&&this.dispatching.has(id))throw new CodexServerBusyError('正在恢复原任务连接，请稍候。');
  const catalog=sourceCatalog??this.connected;
  if(!catalog.connected||catalog.account==='unavailable')throw problem('请先连接已登录的 Codex Server。');
  const model=catalog.models.find(m=>m.id===input.model);if(!(catalog.source&&catalog.catalogState!==undefined)&&(!model||!model.efforts.includes(input.effort)))throw problem('模型或思考强度不可用，请刷新模型目录。');
  if('resumeTurnId' in input){
   if(this.pausedTurn(s)!==input.resumeTurnId)throw problem('这个回合已结束或更换。');
   if(retry){retry.status='submitting';retry.error=null;}
   else (s.resumes??=[]).push({requestId:input.requestId,expectedTurnId:input.resumeTurnId,status:'submitting',error:null});
  }else{
   s.model=input.model;s.effort=input.effort;
   s.lastStart={model:input.model,effort:input.effort,inferenceSource:input.inferenceSource??catalog.source,...summaryOnly?{summaryOnly:true as const}:{}};
   const now=new Date().toISOString();s.messages.push({id:input.requestId,role:'user',...wordPrompt?{wordReply:true as const}:{},text:input.text,attachmentIds:input.attachmentIds,...inputs?.images.length?{imageSources:inputs.images.map((path,index)=>({id:input.requestId+':'+index,name:'图片 '+(index+1),path}))}:{},delivery:{status:'submitting',createdAt:now,updatedAt:now,error:null}});
  }
  s.state='sending';s.error='';s.turnId=null;s.replyBoundaryTurnId=null;delete s.replyItemIds;s.pending=[];
  if(retry)this.options.store.save(s);else this.options.store.reserve(input.requestId,hash,s);
  this.inFlight.set(id,input.requestId);this.publish(id);this.options.onDeliveryChange?.(id);
  const handoff=Promise.resolve().then(()=>this.deliver(s,input,catalog,inputs,beforeDispatch,referenceContext,wordPrompt,summaryOnly)).catch(()=>{});
  this.dispatching.set(id,handoff);return this.session(id);
 }
 private preparingThreads=new Map<string,Promise<string>>();
 private sessionModel(s:ServerSession,catalog:ServerCatalog){
  const settings=serverModelSettings(s,catalog.models);
  if(!settings.model)throw problem('当前来源没有可用模型，请刷新模型目录。');
  if(!catalog.models.find(m=>m.id===settings.model)?.efforts.includes(settings.effort))throw problem('此会话的模型或思考强度当前不可用，请在会话设置中重新选择。');
  return settings;
 }
 private personalGuide(s:ServerSession){
  return !s.research&&!this.collaborationSession(s)&&
   (s.productGuide||this.options.personalWorkspace?.(s.id));
 }
 private ensureThread(s:ServerSession,{model,effort}:Pick<ServerSession,'model'|'effort'>,permissionMode:ServerSession['permissionMode']):Promise<string>{
  const preparing=this.preparingThreads.get(s.id);if(preparing)return preparing;
  const task=(async()=>{
   const permissions=serverThreadPermissions(permissionMode);
   // Team, research, collaborative and managed inference workers keep their existing tools.
   const guide=this.options.guideEntry&&!this.routed.has(s.id)&&!s.inferenceSource&&this.personalGuide(s)
    ?codexGuideConfig(this.options.guideEntry):undefined;
   if(!s.nativeThreadId){
    const reply=await this.rpc(s.id).request<ThreadReply>('thread/start',{cwd:s.cwd,model,...permissions,ephemeral:false,historyMode:'legacy',
     config:{model_reasoning_effort:effort,...guide},...s.research?{dynamicTools:[publicPageTool]}:{}});
    if(!reply.thread?.id)throw Error('Codex 未返回原生会话编号。');
    this.rememberPolicy(s.id,reply);
    s.nativeThreadId=reply.thread.id;this.loaded.add(s.id);this.changed(s);
    await this.rpc(s.id).request('thread/name/set',{threadId:s.nativeThreadId,name:s.title}).catch(()=>{});
   }else if(!this.loaded.has(s.id)){
    const reply=await this.rpc(s.id).request<ThreadReply>('thread/resume',{threadId:s.nativeThreadId,cwd:s.cwd,...permissions,...guide?{config:guide}:{}});
    if(reply.thread?.id!==s.nativeThreadId)throw problem('Codex 未确认此会话。');
    this.rememberPolicy(s.id,reply);this.loaded.add(s.id);
   }
   return s.nativeThreadId!;
  })().finally(()=>this.preparingThreads.delete(s.id));
  this.preparingThreads.set(s.id,task);return task;
 }
 async voiceBinding(id:string){
  this.assertWritable(id);
  const s=this.get(id);
  if(this.closed||this.preparingSource||this.sessionSource(s)||s.inferenceSource||this.routed.has(id)||await this.options.inferenceEnabled?.())throw problem('此会话的额度来源尚不支持 Codex 实时语音。');
  const catalog=this.connected.connected?this.connected:await this.connect();
  if(!catalog.connected||catalog.source||catalog.account==='unavailable')throw problem('请先连接已登录的 Codex Server。');
  if(this.closed||this.preparingSource||this.routed.has(id))throw problem('会话正在切换额度来源，暂时无法开始语音。');
  const threadId=await this.ensureThread(s,this.sessionModel(s,catalog),s.permissionMode);
  return {threadId,rpc:this.options.rpc};
 }
 submissionHandoff(sessionId:string,requestId:string){
  if(this.inFlight.get(sessionId)===requestId)return this.dispatching.get(sessionId);
 }
 private async deliver(s:StoredSession,input:ServerSend|ResumeTurn,catalog:ServerCatalog,inputs?:{images:string[];writableRoots:string[]},beforeDispatch?:()=>Promise<unknown>,referenceContext?:TurnReferenceContext,wordPrompt?:string,summaryOnly=false){
  const permissionMode=s.permissionMode,requireOwnerPool=catalog.ownerSubscription===true;
  const requiredSource=input.inferenceSource??(requireOwnerPool?'group-pool':undefined);
  let submitted=false,ownerBound=false,stale=false;
  try{
   if(this.options.inference&&await this.options.inferenceEnabled?.(requiredSource)!==false){
    const rpc=await this.options.inference.begin({sessionId:s.id,nativeThreadId:s.nativeThreadId,invocationId:input.requestId,model:input.model,...requiredSource?{requiredSource}:{},...this.collaborationSession(s)?{collaborationSession:true as const}:{},...requireOwnerPool?{requireOwnerPool:true,...!input.inferenceSource?{followDeviceSource:true as const}:{}}:{}});
    if(rpc){ownerBound=true;this.routed.set(s.id,{rpc,source:requiredSource??catalog.source,unsubscribe:rpc.onEvent(event=>this.event(event,s.id))});if(s.nativeThreadId)this.loaded.add(s.id);}
   }
   if(requiredSource&&!ownerBound)throw problem('此任务仅允许使用主机额度；主机推理尚未接通，没有调用触角个人额度。');
   await beforeDispatch?.();
   await this.ensureThread(s,input,permissionMode);
   await beforeDispatch?.();
   let content:Record<string,unknown>;
   if('resumeTurnId' in input){
    // A cold or routed runtime can have newer state than our last notification.
    // Verify the exact interrupted turn on the connection that will resume it.
    const latest=await this.rpc(s.id).request<{data:NativeTurn[]}>('thread/turns/list',{threadId:s.nativeThreadId,sortDirection:'desc',limit:1,itemsView:'notLoaded'});
    await beforeDispatch?.();
    stale=latest.data?.[0]?.id!==input.resumeTurnId||latest.data[0].status!=='interrupted'||s.state!=='sending'||s.pending.length>0;
    if(stale)throw problem('这个回合已结束或更换。');
    content={input:[],turnTrigger:'resume_interrupted_task'};
   }else{
    // Official turn/start.additionalContext keeps untrusted source data separate
    // from the user's input. Resolve it after the final authorization check.
    const turn=sessionTurn('codex',s.nativeThreadId!,input.requestId,input.text,inputs?.images);
    const references=referenceContext?.();
    const additionalContext=this.personalGuide(s)
     ?{...references,'cloustra.product':{kind:'application',value:sessionReference(turn.guide)}}
     :references;
    content={input:codexTurnInput(turn,wordPrompt),...additionalContext?{additionalContext}:{},clientUserMessageId:turn.requestId};
   }
   submitted=true;
   const reply=await this.rpc(s.id).request<{turn:NativeTurn}>('turn/start',{threadId:s.nativeThreadId,...content,...(wordPrompt?{environments:[],approvalPolicy:'never',sandboxPolicy:{type:'readOnly',networkAccess:false}}:serverTurnPermissions(permissionMode,inputs?.writableRoots)),...summaryOnly?{environments:[]}:{},model:input.model,effort:input.effort});
   if(this.inFlight.get(s.id)!==input.requestId)return;
   if(!reply.turn?.id||'resumeTurnId' in input&&reply.turn.id===input.resumeTurnId)throw Error('Codex 未返回任务编号。');
   // A fast completion event can arrive before the turn/start response.
   if(s.state==='sending'){
    s.turnId=reply.turn.id;s.state=reply.turn.status==='inProgress'?'running':reply.turn.status==='completed'?'completed':'failed';
    if(s.state==='completed'&&reply.turn.itemsView==='full'&&Array.isArray(reply.turn.items)){
     for(const item of reply.turn.items)this.item(s,item,reply.turn.id);
     this.recordReplyBoundary(s,reply.turn);
    }
   }
   const resume=s.resumes?.find(r=>r.requestId===input.requestId),message=s.messages.find(m=>m.id===input.requestId);
   if(resume)resume.turnId=reply.turn.id;
   else if(message)message.turnId=reply.turn.id;
   if((resume??message?.delivery)?.status==='submitting')this.receiptStatus(s,reply.turn.id,reply.turn.status==='interrupted'?'interrupted':s.state==='completed'?'completed':s.state==='failed'?'failed':'running',s.error||null);
   this.changed(s);
  }catch(error){
   if(this.closed||this.inFlight.get(s.id)!==input.requestId)return;
   // A started/completed notification can precede a lost RPC response.
   if('resumeTurnId' in input&&s.resumes?.some(r=>r.requestId===input.requestId&&r.turnId))return;
   s.state=!submitted||error&&typeof error==='object'&&'rpcRejected' in error?'failed':'unknown';if(this.options.inference)this.recoveryPending.add(s.id);
   if('resumeTurnId' in input&&s.state==='failed'&&!stale&&!s.turnId)s.turnId=input.resumeTurnId;
   s.error=error instanceof Error?error.message:'正在恢复发送状态。';this.receiptStatus(s,null,s.state==='failed'?'failed':'delivery_unknown',s.error);this.changed(s);
   this.finishQueued.set(s.id,s.state==='failed'?'completed':'unknown');
  }finally{
   this.dispatching.delete(s.id);const result=this.finishQueued.get(s.id);if(result){this.finishQueued.delete(s.id);this.finishInference(s,result);}
  }
 }
 private rememberPolicy(id:string,value:unknown){try{this.options.inference?.remember(id,value);}catch{/* Unsupported native policies remain unqualified; never broaden permissions. */}}
 private finishInference(s:ServerSession,result:'completed'|'unknown'){
  if(!this.options.inference)return;if(this.dispatching.has(s.id)){this.finishQueued.set(s.id,result);return;}if(this.finishing.has(s.id))return;
  const task=(async()=>{
   if(result==='completed'&&s.nativeThreadId&&!this.routed.has(s.id))this.rememberPolicy(s.id,await this.options.rpc.request('thread/resume',{threadId:s.nativeThreadId,excludeTurns:true}));
   if(result==='completed'&&s.turnId&&this.routed.has(s.id))await this.refreshWorkerReplies(s.id,s.turnId);
   await this.options.inference!.finish(s.id,result);
  })().catch(()=>{this.recoveryPending.add(s.id);if(!['completed','failed'].includes(s.state)){s.state='unknown';s.error='正在恢复原任务连接。';this.receiptStatus(s,s.turnId,'delivery_unknown',s.error);}}).finally(()=>{
   const routed=this.routed.get(s.id);routed?.unsubscribe();if(routed)this.loaded.delete(s.id);this.routed.delete(s.id);this.finishing.delete(s.id);this.changed(s);
  });this.finishing.set(s.id,task);
 }
 private upsert(s:ServerSession,message:ServerMessage){
  const existing=s.messages.find(m=>m.id===message.id&&m.role===message.role&&(message.role!=='assistant'||m.turnId===message.turnId));
  if(existing)Object.assign(existing,message);else s.messages.push(message);
 }
 private item(s:ServerSession,value:unknown,turnId:string,completed=false){
  const item=object(value);if(typeof item.id!=='string'||!item.id||typeof item.type!=='string')return;
  if(item.type==='imageGeneration')this.upsert(s,generatedImageMessage(item as unknown as NativeGeneratedImage,turnId,this.options.directory));
  else if(item.type==='userMessage'){
   const text=projectNativeItem(item,turnId)?.text??'';
   // The protocol may use a different item ID; bind the one locally submitted user item for this turn.
   const clientId=item.clientId??item.clientUserMessageId??item.id;
   const local=s.messages.find(m=>m.role==='user'&&(m.id===clientId||m.id===item.id)&&(!m.turnId||m.turnId===turnId)&&(!m.steerTurnId||m.steerTurnId===turnId))||
    s.messages.find(m=>m.role==='user'&&m.turnId===turnId&&m.text===text)||
    (!s.messages.some(m=>m.steerTurnId===turnId)?s.messages.find(m=>m.role==='user'&&m.turnId===turnId):undefined);
   if(local){local.turnId??=turnId;if(local.steerTurnId&&local.delivery&&['submitting','delivery_unknown'].includes(local.delivery.status)){local.delivery.status='running';local.delivery.error=null;}}else this.upsert(s,{id:item.id,role:'user',text,turnId});
  }else {const message=projectNativeItem(item,turnId);if(message)this.upsert(s,{...message,...completed&&message.role==='assistant'?{completedItem:true as const}:{}});}
 }
 private approvalState(s:ServerSession,expired=0){
  s.approvalState={expired:(s.approvalState?.expired??0)+expired,pending:[...this.approvals.entries()].filter(([,a])=>a.sessionId===s.id).map(([id,a])=>{let generation=this.generations.get(a.rpc);if(!generation){generation=randomUUID();this.generations.set(a.rpc,generation);}return {id,kind:a.prompt.kind,turnId:a.turnId,connectionGeneration:generation};})};
 }
 private clearPending(s:ServerSession){this.endReads(s.id);const count=s.pending.length;for(const [id,a] of this.approvals)if(a.sessionId===s.id)this.approvals.delete(id);s.pending=[];this.approvalState(s,count);}
 private event(event:RpcEvent,ownerId?:string){
  if(this.closed)return;
  if(event.method==='$disconnected'){
   const source=ownerId?this.routed.get(ownerId)?.rpc:this.options.rpc;if(source)this.generations.delete(source);
   if(ownerId){const s=this.get(ownerId);this.clearPending(s);this.changed(s);if(['sending','running'].includes(s.state)){s.state='unknown';s.error='本轮 Codex 连接中断，正在自动重连。';this.receiptStatus(s,s.turnId,'delivery_unknown',s.error);this.finishInference(s,'unknown');this.changed(s);}return;}
   const message=typeof event.params.message==='string'?event.params.message:'Codex Server 连接已断开，正在自动重连。';
   // The idle personal process is retired when switching to the head. Its exit
   // cannot disconnect a separately routed invocation or its model catalog.
   if(!this.connected.source){this.connected.connected=false;this.connected.error=message;}
   for(const s of this.sessions.values()){if(this.routed.has(s.id))continue;this.loaded.delete(s.id);this.clearPending(s);if(s.state==='sending'||s.state==='running'){s.state='unknown';s.error=message;this.receiptStatus(s,null,'delivery_unknown',s.error);this.changed(s);}}return;
  }
  const p=event.params,s=[...this.sessions.values()].find(s=>s.nativeThreadId===p.threadId&&s.nativeThreadId!==null);
  if(ownerId&&s?.id!==ownerId){if(event.id!==undefined)this.routed.get(ownerId)?.rpc.reject(event.id,'Thread does not belong to this invocation');return;}
  const source=ownerId?this.routed.get(ownerId)?.rpc:this.options.rpc;
  if(s&&source!==this.rpc(s.id)){if(event.id!==undefined)source?.reject(event.id,'Session not owned by this connection');return;}
  if(event.id!==undefined){
   if(!s||!source){source?.reject(event.id,'Session not owned by this connection');return;}
   if([...this.approvals.values()].some(a=>a.rpc===source&&a.wireId===event.id))return;
   const id=randomUUID(),turnId=String(p.turnId??s.turnId??'');
   if(p.turnId&&s.turnId&&p.turnId!==s.turnId){source.reject(event.id,'Request belongs to an inactive turn');return;}
   // Word needs no interactive tools. Refuse an unexpected RPC; never forward it as an approval.
   const owner=s.messages.findLast(m=>m.role==='user'&&(p.turnId?m.turnId===p.turnId:false))??(s.state==='sending'?s.messages.find(m=>m.id===this.inFlight.get(s.id)):undefined);
   if(owner?.wordReply){
    if(event.method==='item/commandExecution/requestApproval'||event.method==='item/fileChange/requestApproval')source.respond(event.id,{decision:'decline'});
    else source.reject(event.id,'This Word task takes a snapshot and returns JSON; interactive tools are unavailable.');
    return;
   }
   if(event.method==='item/tool/call'&&p.tool===publicPageTool.name&&s.research){
    const wire=event.id,turn=p.turnId;
    if(s.state!=='running'||!turn||s.turnId!==turn){source.reject(wire,'Tool turn is no longer active');return;}
    const pending=this.pageReads.get(s.id)??new Set<AbortController>();
    if(pending.size>=4){source.reject(wire,'请分批读取公开页面（每批至多 4 个）。');return;}
    const controller=new AbortController();pending.add(controller);this.pageReads.set(s.id,pending);
    const respond=(success:boolean,value:unknown)=>{if(!this.closed&&this.rpc(s.id)===source&&s.state==='running'&&s.turnId===turn)source.respond(wire,{success,contentItems:[{type:'inputText',text:JSON.stringify(value)}]});};
    void this.publicData.capture(s.id,s.research,p.arguments,AbortSignal.any([controller.signal,AbortSignal.timeout(20000)]))
      .then(v=>respond(true,v),e=>respond(false,{error:e instanceof Error?e.message:'明细页读取失败'})).catch(()=>{}).finally(()=>pending.delete(controller));
    return;
   }
   try{const parsed=parseNativePrompt(id,event.method,p);this.approvals.set(id,{...parsed,wireId:event.id,sessionId:s.id,turnId,rpc:source});s.pending.push(parsed.prompt);this.approvalState(s);this.changed(s);}
   catch{source.reject(event.id,'This client does not support the requested method or schema');}
   return;
  }
  if(!s)return;
  if(event.method==='serverRequest/resolved'){for(const [id,a] of this.approvals)if(a.sessionId===s.id&&a.rpc===source&&a.wireId===p.requestId){this.approvals.delete(id);s.pending=s.pending.filter(prompt=>prompt.id!==id);this.approvalState(s);this.changed(s);}return;}
  if(applyNativeNotification(s,event.method,p)){this.changed(s,false);return;}
  const turn=p.turn as NativeTurn|undefined,turnId=String(p.turnId??turn?.id??s.turnId??'');
  const knownPastTurn=()=>s.messages.some(m=>m.role==='user'&&m.turnId===turn?.id&&m.delivery&&['completed','failed','interrupted'].includes(m.delivery.status))||
    s.resumes?.some(r=>r.turnId===turn?.id&&['completed','failed','interrupted'].includes(r.status));
  if(event.method==='turn/started'&&turn&&knownPastTurn())return;
  if((event.method==='turn/started'||event.method==='turn/completed')&&turn?.id&&!knownPastTurn()){
   const receipt=s.resumes?.find(r=>r.requestId===this.inFlight.get(s.id));
   if(receipt&&!receipt.turnId&&receipt.expectedTurnId!==turn.id&&receipt.status==='submitting')receipt.turnId=turn.id;
  }
  if(event.method==='turn/started'&&turn){s.turnId=turn.id;s.state='running';for(const m of s.messages)if(m.role==='user'&&!m.turnId&&m.id===this.inFlight.get(s.id))m.turnId=turn.id;this.receiptStatus(s,turn.id,'running');}
  if(event.method==='item/agentMessage/delta'&&typeof p.itemId==='string'&&typeof p.delta==='string'){
   const old=s.messages.find(m=>m.id===p.itemId&&m.role==='assistant'&&m.turnId===turnId);if(old?.displayRestricted)return;
   s.error='';this.upsert(s,{id:p.itemId,role:'assistant',kind:'agentMessage',text:(old?.text??'')+p.delta,turnId});this.changed(s,false);return;
  }
  if((event.method==='item/started'||event.method==='item/completed')&&p.item)this.item(s,p.item,turnId,event.method==='item/completed');
  if(event.method==='turn/completed'&&turn){
   for(const item of Array.isArray(turn.items)?turn.items:[])this.item(s,item,turn.id,turn.status==='completed');
   const status=turn.status==='completed'?'completed':turn.status==='interrupted'?'interrupted':'failed';
   const error=turn.error?.message??(turn.status==='interrupted'?'任务已停止。':'');
   const stale=s.turnId!==null&&s.turnId!==turn.id||s.state==='sending'&&!s.turnId&&knownPastTurn();
   this.receiptStatus(s,turn.id,status,error||null);
   if(stale){this.changed(s,false);return;}
   this.recordReplyBoundary(s,turn);
   s.turnId=turn.id;s.state=status==='completed'?'completed':'failed';s.error=error;this.clearPending(s);this.options.onTurnComplete?.(s.id);
   this.finishInference(s,'completed');
  }
  if(event.method==='error'){s.error=(p.willRetry?'连接重试中 · ':'')+String((p.error as {message?:string}|undefined)?.message??'任务发生错误。');}
  if(['turn/started','turn/completed','item/started','item/completed','error'].includes(event.method))this.changed(s);
 }
 async sync(id:string,reconcileInference=true){
  const s=this.get(id);if(!s.nativeThreadId){
   // thread ID is saved before turn/start, so this proves no Agent turn was submitted.
   if(s.state==='unknown'&&!this.dispatching.has(id)){
    s.state='failed';s.error='连接中断，消息尚未提交。';
    for(const m of s.messages)if(m.delivery&&['submitting','delivery_unknown'].includes(m.delivery.status)){m.delivery.status='failed';m.delivery.error=s.error;}
    this.changed(s);
   }
   if(reconcileInference)await this.options.inference?.reconcileFinished?.(id,s.messages.filter(m=>m.role==='user'&&m.delivery?.status==='failed').map(m=>m.id));
   return this.session(id);
  }
  const version=this.versions.get(id)??0;
  const result=await this.rpc(id).request<ThreadReply>('thread/read',{threadId:s.nativeThreadId,includeTurns:true});
  if(this.closed)return structuredClone(publicSession(s));
  if(result.thread.id!==s.nativeThreadId)throw problem('原生会话不匹配。');
  if((this.versions.get(id)??0)!==version)return this.session(id);
  // A lost acknowledgement can only be recovered from the immediate next
  // native turn. Never resend an unconfirmed resume or bind a later user send.
  const turns=result.thread.turns??[];
  for(const r of s.resumes??[]){
   if(!r.turnId&&r.status==='delivery_unknown'){
    const index=turns.findIndex(t=>t.id===r.expectedTurnId&&t.status==='interrupted');
    const next=index>=0?turns[index+1]:undefined;
    if(next&&next.itemsView!=='notLoaded'&&next.itemsView!=='summary'&&Array.isArray(next.items)&&!next.items.some(item=>object(item).type==='userMessage'))r.turnId=next.id;
   }
   const turn=r.turnId&&turns.find(t=>t.id===r.turnId);
   if(turn)this.receiptStatus(s,turn.id,turn.status==='inProgress'?'running':turn.status==='completed'?'completed':turn.status==='interrupted'?'interrupted':'failed',turn.error?.message??null);
  }
  for(const turn of result.thread.turns??[]){
   if(turn.itemsView==='notLoaded'||turn.itemsView==='summary'||!Array.isArray(turn.items))continue;
   // Persisted history can assign different item IDs from live notifications.
   // Replace the authoritative turn as a group, retaining our submission IDs.
   const matches=matchHistoryUsers(s.messages,turn.id,turn.items);
   const matched=new Set(matches.values());
   const bound=s.messages.filter(m=>m.turnId===turn.id&&m.role==='user');
   const first=s.messages.findIndex(m=>m.turnId===turn.id||matched.has(m));
   s.messages=s.messages.filter(m=>m.turnId!==turn.id&&!matched.has(m));
   const start=s.messages.length;
   for(const item of turn.items){
    const wire=object(item);
    if(wire.type!=='userMessage'){this.item(s,item,turn.id,turn.status==='completed');continue;}
    const local=matches.get(wire);
    if(local){local.turnId=turn.id;s.messages.push(local);}
    else {const native=projectNativeItem(wire,turn.id);if(native)s.messages.push(native);}
   }
   // An incomplete native snapshot cannot erase a local submission or its
   // original turn ID. Keep both for the next receipt check after a restart.
   const missing=bound.filter(m=>m.delivery&&!s.messages.includes(m,start));
   if(missing.length)s.messages.splice(start,0,...missing);
   this.receiptStatus(s,turn.id,turn.status==='inProgress'?'running':turn.status==='completed'?'completed':turn.status==='interrupted'?'interrupted':'failed',turn.error?.message??null);
   if(first>=0){const restored=s.messages.splice(start);s.messages.splice(Math.min(first,s.messages.length),0,...restored);}
  }
  const last=result.thread.turns?.at(-1);
  if(last&&s.state!=='sending'){
   // Keep an uncertain write pending until native history confirms its turn.
   const unresolved=s.messages.some(m=>m.role==='user'&&!m.turnId&&!m.steerTurnId&&(!m.delivery||['submitting','delivery_unknown'].includes(m.delivery.status)))||
     s.resumes?.some(r=>!r.turnId&&r.status==='delivery_unknown');
   if(!unresolved){
    this.recordReplyBoundary(s,last);
    s.turnId=last.id;s.state=last.status==='inProgress'?'running':last.status==='completed'?'completed':'failed';s.error=last.error?.message??'';if(s.state!=='running')this.clearPending(s);}
  }
  if(reconcileInference&&this.options.inference?.reconcileFinished&&!this.routed.has(id)&&!this.dispatching.has(id)&&!this.finishing.has(id)){
   const ended=new Set((result.thread.turns??[]).filter(t=>['completed','failed','interrupted'].includes(t.status)).map(t=>t.id));
   const ids=s.messages.filter(m=>m.role==='user'&&m.delivery&&!m.steerTurnId&&(m.turnId?ended.has(m.turnId):m.delivery.status==='failed')).map(m=>m.id);
   for(const r of s.resumes??[])if(r.turnId?ended.has(r.turnId):r.status==='failed')ids.push(r.requestId);
   await this.options.inference.reconcileFinished(id,ids);
  }
  if(this.closed)return structuredClone(publicSession(s));
  this.changed(s);return this.session(id);
 }
 async stop(id:string,expectedTurnId?:string){this.assertWritable(id);const s=this.get(id);if(expectedTurnId&&s.turnId!==expectedTurnId)throw problem('这个回合已结束或更换。');if(!s.nativeThreadId||!s.turnId||!['running','unknown'].includes(s.state))throw problem('当前没有可停止的原生任务。');await this.rpc(id).request('turn/interrupt',{threadId:s.nativeThreadId,turnId:s.turnId});return this.session(id);}
 answer(id:string,value:ServerAnswer){
  this.assertWritable(id);
  const input=serverAnswerSchema.parse(value),s=this.get(id),a=this.approvals.get(input.promptId);
  if(!a||a.sessionId!==id)throw problem('问题已结束或不属于当前 Session。');
  if(a.rpc!==this.rpc(id))throw problem('原审批连接已结束，请等待当前请求。');
  const result=a.answer(input);a.rpc.respond(a.wireId,result);
  this.approvals.delete(input.promptId);s.pending=s.pending.filter(p=>p.id!==input.promptId);this.approvalState(s);this.changed(s);return this.session(id);
 }
 close(){if(this.closed)return;this.closed=true;clearInterval(this.recoveryTimer);for(const id of this.pageReads.keys())this.endReads(id);this.unsubscribe();for(const item of this.routed.values()){item.unsubscribe();item.rpc.close();}this.flush();this.options.rpc.close();this.options.store.close();}
}
