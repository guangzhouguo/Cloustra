import {accessSync,constants,realpathSync,statSync} from 'node:fs';
import {basename,isAbsolute} from 'node:path';
import {sessionAgents} from '../shared/agent-workspace.js';
import {sessionTurn} from './session-context.js';
import {desktopEnrollment} from './workspace-imports.js';
import {EMPTY_SESSION_USAGE,type SessionSummary,type SessionDetail,type SessionTurn} from '../shared/types.js';
import type {AppWorkspaceSession,ManagedSessionAgent} from '../shared/agent-workspace.js';
import type {WorkspaceStore} from './agent-workspace.js';
import {isAgentWritable,isAntigravityModel,type AgentConnection,type AgentMessage,type ManagedLinkOptions,type ZCodeTurnSettings} from '../shared/agent-connection.js';
import {desktopError} from './zcode-desktop.js';
import type {DesktopRuntime} from './desktop-runtime.js';

const fail=(message:string,status=409)=>Object.assign(new Error(message),{status});
const active=(state?:string)=>state==='running'||state==='needs_attention';

type Binding=ReturnType<WorkspaceStore['desktopBinding']>;
// Native modes must pass the route's per-request authorization, even on a resumed chat.
const explicitAccess=(access:Binding['zcodeAccess'])=>access!==undefined&&access!=='default'&&access!=='read-only';
type DesktopEntry={id:string;title:string;cwd:string};
export type DesktopSelection={local:true;folderSessionId?:string;antigravityWorkspace?:string};
function writableDirectory(cwd:string){
  try{
    if(!isAbsolute(cwd)||realpathSync(cwd)!==cwd||!statSync(cwd).isDirectory())return false;
    accessSync(cwd,constants.W_OK|constants.X_OK);
    return true;
  }catch{return false;}
}

export class DesktopWorkspace {
  connection(refresh=false):Promise<AgentConnection>{
    return this.runtime.connection?.(refresh)??Promise.resolve({state:'unavailable',models:[]});
  }
  async stop(id:string){
    const {binding,record}=this.current(id);
    const owned=this.isBusy(id)&&this.runtime.ownsTurn?.(binding.id,record.cwd);
    if(!this.runtime.stop||(!owned&&(!this.canWrite(binding,record)||!this.isBusy(id)&&!active(this.observed.get(id)))))throw fail('会话没有正在运行的任务。');
    await this.runtime.stop(binding.id,record.cwd);
  }
  // Key in-flight turns by the stable room session, even while the first
  // desktop prompt replaces the provisional id with the actual native id.
  // Only one command may be awaiting native acknowledgement. A verified
  // follow-up can join a running turn, but archive must wait for all receipts.
  private dispatching=new Set<string>();
  private executing=new Map<string,number>();
  private isBusy(id:string){return this.dispatching.has(id)||this.executing.has(id);}
  private observed=new Map<string,string>();
  private live=new Map<string,{controller:AbortController;count:number;source?:string}>();
  constructor(private agent:ManagedSessionAgent,private store:WorkspaceStore,private runtime:DesktopRuntime,private changed:(id:string)=>void,private progress?:(id:string)=>void){}
  private creationScope(projectId:string){
    if(!this.runtime.canCreateIn)return {};
    const cwd=this.store.getProject(projectId)?.roots[0];
    return {canCreateHere:!!cwd&&this.runtime.canCreateIn(cwd)};
  }
  private alternateWorkspace(projectId:string){
    if(this.agent!=='antigravity')return;
    const grant=this.runtime.creationWorkspace?.(projectId);
    if(!grant||!basename(grant.cwd)||!writableDirectory(grant.cwd)||!this.runtime.canCreateIn?.(grant.cwd))return;
    const room=this.store.getProject(projectId);
    if(!room||room.collaboration||room.roots[0]===grant.cwd||this.store.displayProjectId(projectId)!==projectId)return;
    return grant;
  }
  linkOptions(projectId:string){
    const project=this.store.getProject(projectId);
    if(!project?.roots[0]||project.collaboration)throw fail('请在普通项目房间中关联会话。');
    const bound=this.store.boundDesktopIds(this.agent),available=this.runtime.available();
    const sessions=available?this.runtime.list(project.roots[0]).filter(row=>!bound.has(row.id)).slice(0,200):[];
    return {available,sessions,...this.creationScope(projectId)};
  }
  // The picker only accepts a desktop ID. Paths, owners and room membership
  // are always resolved on this host, including on a retry after a stale list.
  private localCatalog(projectId:string){
    const {directory,bound,enrolled}=desktopEnrollment(this.agent,this.store);
    const rooms=new Map(directory.projects.filter(p=>!p.collaboration&&!p.systemGroup).map(p=>[p.id,p]));
    if(!rooms.has(projectId))throw fail('请在普通项目房间中关联会话。');
    const entries=new Map<string,DesktopEntry|null>();
    for(const row of this.runtime.imports?.()??[]){
      if(!sessionAgents[this.agent].sourceId.test(row.id))continue;
      const prior=enrolled.get(row.id);
      const blocked=bound.has(row.id)&&(!prior?.desktopLinked||prior.archived||prior.cwd!==row.cwd||!rooms.has(prior.projectId));
      entries.set(row.id,entries.has(row.id)||!isAbsolute(row.cwd)||blocked?null:row);
    }
    return {entries,enrolled,rooms};
  }
  localOptions(projectId:string):ManagedLinkOptions{
    if(!this.runtime.imports)return this.linkOptions(projectId);
    const available=this.runtime.available();
    const sessions:ManagedLinkOptions['sessions']=[];
    const projects:ManagedLinkOptions['projects']=[];
    if(available){
      const {entries,enrolled,rooms}=this.localCatalog(projectId);
      const folders=new Set<string>();
      for(const row of entries.values()){
        if(!row)continue;
        const {id,cwd}=row,folder=basename(cwd)||cwd,prior=enrolled.get(id);
        if(this.agent==='zcode'&&!folders.has(cwd)){
          folders.add(cwd);
          if(writableDirectory(cwd))projects.push({id,folder,title:prior?.title??row.title});
        }
        if(prior?.projectId===projectId||prior?.linkedProjectIds?.includes(projectId))continue;
        sessions.push({id,folder,title:prior?.title??row.title,...prior?{workspaceSessionId:prior.id,projectName:rooms.get(prior.projectId)?.name}:{}});
      }
    }
    const grant=available?this.alternateWorkspace(projectId):undefined;
    return {available,scope:'all' as const,sessions,projects,...this.creationScope(projectId),
      ...(grant?{antigravityWorkspace:{id:grant.id,folder:basename(grant.cwd)}}:{})};
  }
  private current(id:string,mode:'active'|'history'='active'){
    const record=this.store.managedSession(id,mode);
    if(record?.agent!==this.agent)throw fail('会话与所选 Agent 不匹配。');
    return {record,binding:this.store.desktopBinding(id,this.agent)};
  }
  busyForArchive(id:string){return this.isBusy(id)||active(this.observed.get(id));}
  private canWrite(binding:Binding,record:AppWorkspaceSession,linked=binding.linked){
    if(binding.creating)return false;
    if(!this.runtime.writable)return this.runtime.available();
    return linked?this.runtime.writable(binding.id,record.cwd,record.id):this.runtime.writable(undefined,record.cwd);
  }
  writable(id:string){
    const {record,binding}=this.current(id);
    return this.canWrite(binding,record);
  }
  private refresh(id:string,current=this.current(id)){
    const {binding,record}=current;
    if(!binding.creating||!binding.requestId||this.isBusy(id)||!this.runtime.recover)return current;
    try{
      const source=binding.candidate?this.runtime.recover(binding.id,record.cwd,binding.requestId,binding.candidate):
        this.runtime.recover(binding.id,record.cwd,binding.requestId);
      if(!source)return current;
      this.store.finishDesktop(id,record.cwd,this.agent,source,binding.requestId);
    }catch{return current;} // Absent or conflicting evidence never permits another create.
    this.update(id,'unknown');
    return this.current(id);
  }
  async createLinked(requestId:string,projectId:string,title:string,cwd:string,source:string|undefined,check:()=>void,selection?:DesktopSelection,model?:string,reasoningLevel?:string,access?:ZCodeTurnSettings['access']){
    const {store,runtime}=this;
    if((model!==undefined||reasoningLevel!==undefined||access!==undefined)&&(source!==undefined||
       (this.agent==='antigravity'?(!model||!isAntigravityModel(model)||reasoningLevel!==undefined||access!==undefined):reasoningLevel!==undefined&&!model)))
      throw fail('会话与所选 Agent 不匹配。',400);
    if(!runtime.available())throw fail('会话来源不可用。',503);
    if(access!==undefined){
      // A published receipt can be replayed. A failed creation must still prove native support.
      const prior=store.sessionCreatedBy(requestId);
      if(prior?.agent!==this.agent||!store.desktopBinding(prior.id,this.agent).published){
        const status=await this.connection();
        check();
        if(!runtime.desktop||!isAgentWritable(status)||status.desktop!=='resume'||!status.canCreate||
          (!status.zcodeModes&&explicitAccess(access)))throw desktopError('SETTINGS');
      }
    }
    const folderSessionId=selection?.folderSessionId;
    const selected=source??folderSessionId;
    const workspace=selection?.antigravityWorkspace;
    if(workspace){
      // Refresh before reserving a request ID, including replays of a published draft.
      await this.connection();
      check();
      const grant=this.alternateWorkspace(projectId);
      if(!selection?.local||selected||grant?.id!==workspace)throw fail('所选 Agent 项目或会话已改变，请刷新候选列表后重试。');
      // Only the new session receives this cwd. The room and other sessions keep their roots.
      cwd=grant.cwd;
    }
    if(folderSessionId&&(!selection?.local||source||!runtime.imports||this.agent!=='zcode'))throw fail('请在主机上选择 ZCode 项目。');
    if(selection?.local&&selected&&runtime.imports){
      const entry=this.localCatalog(projectId).entries.get(selected);
      if(!entry||!runtime.list(entry.cwd).some(row=>row.id===selected))throw fail('所选 Agent 项目或会话已改变，请刷新候选列表后重试。');
      cwd=entry.cwd;
      check();
      if(source){
        const id=store.linkDesktopSession(requestId,projectId,title,cwd,source,this.agent);
        this.changed(id);
        return this.result(id);
      }
      if(!writableDirectory(cwd))throw fail('项目工作目录不可用。');
    }
    if(!cwd)throw fail('此项目尚未提供工作目录。');
    const record=store.createSessionDraft(requestId,projectId,title,cwd,undefined,undefined,{agent:this.agent,sessionId:source,folderSessionId,model,reasoningLevel,access});
    const binding=store.desktopBinding(record.id,this.agent);
    if(!binding.published){
      if(this.isBusy(binding.id))throw fail('会话正在处理，请稍后再试。');
      this.dispatching.add(binding.id);
      try{
        if(source){
          if(!runtime.list(cwd).some(s=>s.id===source)||store.boundDesktopIds(this.agent).has(source))throw fail('此会话不可关联或已在房间中。');
        }else {await runtime.create(binding.id,cwd);check();}
        check();
        // create() performs a fresh sidecar handshake before publication.
        if(workspace&&this.alternateWorkspace(projectId)?.id!==workspace)throw fail('所选 Agent 项目或会话已改变，请刷新候选列表后重试。');
        if(folderSessionId&&(!writableDirectory(cwd)||!runtime.list(cwd).some(row=>row.id===folderSessionId)||store.displayProjectId(projectId)!==projectId))throw fail('所选 Agent 项目或会话已改变，请刷新候选列表后重试。');
        store.publishSession(record.id);
        this.changed(record.id);
      }finally{this.dispatching.delete(binding.id);}
    }
    return this.result(record.id);
  }
  private result(id:string){
    const connected=this.writable(id);
    return {session:this.store.displaySession(id)!,connected,note:connected?'':'可查看已有会话。'};
  }
  // A history snapshot may inform the directory, but is never a command
  // receipt or a lock. Do not resurrect running badges from an older process.
  private activeSnapshots=new Map<string,AbortController>();
  private settling=new Map<string,{timer:ReturnType<typeof setTimeout>;receipt:boolean}>();
  private clearSettlement(id:string){
    clearTimeout(this.settling.get(id)?.timer);
    this.settling.delete(id);
  }
  // The desktop index or the send receipt may settle before the transcript.
  // Keep just this room subscribed, with a final read even if no revision fires.
  private awaitTranscript(id:string,receipt=false){
    if(this.settling.has(id))return;
    const timer=setTimeout(()=>{
      this.stopFollowing(id);
      try{
        if(receipt)this.update(id,'idle');
        else this.read(id,1);
      }catch{this.changed(id);}
    },6000);
    timer.unref();
    this.settling.set(id,{timer,receipt});
  }
  stopFollowing(id:string){this.activeSnapshots.get(id)?.abort();}
  // Keep the existing subscription for an observed native run when the user
  // changes rooms. Locally submitted runs already have their own receipt.
  private follow(id:string){
    if(this.activeSnapshots.has(id)||this.isBusy(id)||!this.runtime.observe)return;
    const controller=new AbortController();
    this.activeSnapshots.set(id,controller);
    const timeout=setTimeout(()=>{controller.abort();this.changed(id);},30*60_000);
    timeout.unref();
    controller.signal.addEventListener('abort',()=>{
      clearTimeout(timeout);
      this.clearSettlement(id);
      this.activeSnapshots.delete(id);
    },{once:true});
    try{this.watch(id,controller.signal);}catch{controller.abort();}
  }
  close(){
    for(const controller of this.activeSnapshots.values())controller.abort();
  }
  catalogSession(record:AppWorkspaceSession):AppWorkspaceSession{
    const summary=record.summary;
    if(!this.runtime.readsTurnState||!summary||summary.state!=='running'||this.isBusy(record.id))return record;
    if(this.activeSnapshots.has(record.id)||active(this.observed.get(record.id)))return record;
    return {...record,summary:{...summary,state:'unknown',latestTurn:null}};
  }
  private summary(record:AppWorkspaceSession,binding:Binding,state:string,updatedAt=record.updatedAt,turn?:SessionTurn|null):SessionSummary{
    const writable=!record.archived&&this.canWrite(binding,record);
    const previous=record.summary;
    const last=previous?.latestTurn?.status==='completed'?previous.latestTurn:previous?.lastCompletedTurn;
    const latest=state==='running'&&turn?.status==='inProgress'||state==='idle'&&turn?.status==='completed'?turn:undefined;
    return {id:record.id,provider:this.agent,title:record.title,cwd:record.cwd,model:null,updatedAt,archived:record.archived,
      ...(latest?{latestTurn:latest}:{}),...(this.runtime.readsTurnState&&last&&state==='running'?{lastCompletedTurn:last}:{}),
      state,stateSource:this.agent,capabilities:{read:true,send:writable&&!active(state),interrupt:!!this.runtime.stop&&active(state)&&(writable||this.isBusy(record.id)&&!!this.runtime.ownsTurn?.(binding.id,record.cwd))}};
  }
  private publish(summary:SessionSummary){
    this.store.updateManagedSummary(summary.id,summary);
    this.changed(summary.id);
  }
  private advances(record:AppWorkspaceSession,turn?:SessionTurn|null){
    const prior=record.summary?.lastCompletedTurn;
    const floor=Math.max(prior?.ordinal??-1,record.summary?.latestTurn?.ordinal??-1);
    return turn?.status==='completed'&&turn.id!==prior?.id&&(turn.ordinal??-1)>floor;
  }
  private update(id:string,state:string,receipt=false){
    const {record,binding}=this.current(id);
    let turn:SessionTurn|null|undefined;
    // Settle even if the client left the room before the reply arrived.
    if(this.runtime.readsTurnState&&binding.linked&&state==='idle'){
      try{turn=this.runtime.history(binding.id,record.cwd,1,id).latestTurn;}catch{/* Receipt is independent of history availability. */}
      if(record.summary?.state==='running'&&!this.advances(record,turn)){
        // Publishing idle with a previous turn would consume the pending
        // completion before the new reply can update unread and push state.
        turn=undefined;
        if(receipt){
          this.follow(id);
          if(this.activeSnapshots.has(id)){this.awaitTranscript(id,true);return;}
        }
      }
    }
    if(state!=='running')this.activeSnapshots.get(id)?.abort();
    this.publish(this.summary(record,binding,state,new Date().toISOString(),turn));
  }
  private projectTurn(record:AppWorkspaceSession,summary:SessionSummary){
    if(!this.runtime.readsTurnState||!record.desktopLinked||record.archived||this.dispatching.has(record.id))return;
    const previous=record.summary;
    const before=previous?.latestTurn,after=summary.latestTurn;
    const fresh=summary.state==='running'&&this.catalogSession(record).summary?.state!=='running';
    const id=record.id;
    if(this.settling.get(id)?.receipt&&!this.advances(record,after))return;
    if(summary.state==='running'){
      this.clearSettlement(id);
      this.follow(id);
    }else if(this.activeSnapshots.has(id)&&!after&&['unknown','idle'].includes(summary.state)){
      this.awaitTranscript(id);
      return;
    }else this.stopFollowing(id);
    if(!fresh&&previous?.state===summary.state&&before?.id===after?.id&&before?.status===after?.status&&before?.completedAt===after?.completedAt)return;
    // Opening a history cannot promote it in recency order. A steer target
    // belongs only to this detail request and is added after projection.
    if(before||after||summary.state==='running'||previous?.state==='running')this.publish(summary);
  }
  watch(id:string,signal:AbortSignal){
    if(signal.aborted)return;
    const {record,binding}=this.refresh(id);
    if(!this.runtime.observe)return;
    const live=this.live.get(id)??{controller:new AbortController(),count:0};
    this.live.set(id,live);
    live.count++;
    signal.addEventListener('abort',()=>{
      if(--live.count)return;
      this.live.delete(id);
      this.observed.delete(id);
      live.controller.abort();
    },{once:true});
    // Unbound room subscriptions attach when the first prompt is acknowledged.
    if(binding.linked)this.observe(id,binding.id,record.cwd);
  }
  private observe(id:string,source:string,cwd:string){
    const live=this.live.get(id);
    if(!this.runtime.observe||live?.source===source)return;
    const notify=(state:string,updated?:'history')=>{
      if(this.live.get(id)!==live)return;
      try{
        const {record,binding}=this.current(id);
        if(record.cwd!==cwd||binding.id!==source||!binding.linked)return;
        const settling=this.settling.get(id)?.receipt;
        if(this.runtime.readsTurnState&&(updated==='history'||settling&&['idle','unknown'].includes(state))){
          // A disk invalidation has no lifecycle information of its own.
          // Reuse the same verified history projection as an open detail.
          if(settling&&state==='idle')this.observed.delete(id);
          this.read(id,1);
          this.progress?.(id);
          return;
        }
        // The owner's idle snapshot can precede the acknowledged local
        // receipt. Only that receipt knows whether the send succeeded.
        if(state==='unknown'&&this.isBusy(id)||state==='idle'&&this.runtime.readsTurnState&&this.executing.has(id))state='running';
        this.observed.set(id,state);
        if(record.summary?.state!==state)this.update(id,state);
        else (this.progress??this.changed)(id);
      }catch{if(!this.settling.has(id))this.stopFollowing(id);}
    };
    if(live){
      this.runtime.observe(source,cwd,notify,live.controller.signal);
      live.source=source;
    }else this.runtime.observe(source,cwd,notify);
  }
  read(id:string,limit=100):SessionDetail{
    const current=this.current(id,'history');
    // Reading an archive must not recover a desktop reservation or subscribe
    // to a live execution channel.
    const {record:original,binding}=current.record.archived?current:this.refresh(id,current);
    let record=original;
    if(!record.archived&&binding.linked)this.observe(id,binding.id,record.cwd);
    const {desktopActivity,latestTurn,antigravityTitle,...data}=this.runtime.history(binding.id,record.cwd,Math.min(200,Math.max(1,limit)),record.id);
    if(this.agent==='antigravity'&&binding.linked&&!record.archived&&data.coverage!=='unknown'&&
       antigravityTitle&&antigravityTitle!==record.antigravityTitle){
      const updated=this.store.observeAntigravityTitle(id,binding.id,record.cwd,antigravityTitle);
      if(updated){record=updated;this.changed(id);}
    }
    const observed=this.observed.get(id),saved=record.summary?.state;
    // Desktop-originated runs may have no local submission. Use the phase from
    // this snapshot only, never persist a second send lock in busy or observed.
    const nativeActivity=binding.linked&&!record.archived&&desktopActivity&&observed!=='needs_attention'
      ?{threadId:record.id,turnId:null,phase:desktopActivity.phase,observedAt:desktopActivity.observedAt}:undefined;
    const running=!!nativeActivity||(this.isBusy(id)||binding.linked&&latestTurn?.status==='inProgress')&&observed!=='needs_attention';
    const state=running?'running':observed??(binding.linked&&latestTurn?.status==='completed'?'idle':
      binding.creating||active(saved)?'unknown':saved??'idle');
    const session=this.summary(record,binding,state,record.updatedAt,binding.linked?latestTurn:undefined);
    this.projectTurn(record,session);
    if(nativeActivity&&!this.dispatching.has(id)&&this.runtime.steerTarget){
      const target=this.runtime.steerTarget(binding.id,record.cwd);
      if(target)session.capabilities.steerTarget=target;
    }
    const draft=this.agent==='zcode'&&!binding.linked&&binding.initialModel?
      {model:binding.initialModel,reasoningLevel:binding.initialReasoning}:undefined;
    const access=binding.linked&&(binding.zcodeAccess==='autonomous'||binding.zcodeAccess==='full')?undefined:binding.zcodeAccess;
    return {...data,...(session.latestTurn?{latestTurn:session.latestTurn}:{}),...(nativeActivity?{nativeActivity}:{}),...(this.agent==='antigravity'&&!binding.linked&&binding.initialModel?{antigravityModel:binding.initialModel}:{}),...(draft?{zcodeModel:draft}:{}),...(access?{zcodeAccess:access}:{}),session,usage:EMPTY_SESSION_USAGE,observedAt:new Date().toISOString(),
      workspace:{sessionId:id,projectId:this.store.displayProjectId(record.projectId),source:'live'}};
  }
  history(id:string){
    this.current(id,'history');
    return {threadId:id,items:[],nextCursor:null,hasMore:false,observedAt:new Date().toISOString()};
  }
  async sendMessage(id:string,message:AgentMessage,check:()=>void,resolveImages?:(id:string,requestId:string,ids:string[])=>Promise<string[]>){
    check();
    const {record,binding}=this.current(id);
    if(binding.creating)throw fail('未确认发送结果，请刷新会话后核对。');
    const {steerTarget}=message;
    if(steerTarget&&(!binding.linked||!this.runtime.steerTarget||message.model!==undefined||message.zcodeSettings))
      throw fail('当前执行回合已变化，请刷新后再发送。');
    if(!steerTarget&&this.runtime.writable&&(!binding.linked||!this.canWrite(binding,record))){
      const status=await this.connection();
      check();
      if(!isAgentWritable(status)||!binding.linked&&status.desktop!=='shared'&&!status.canCreate)
        throw Object.assign(fail('会话尚未连接 Agent。'),{delivery:'not-sent'});
    }
    const {text,attachmentIds,zcodeSettings}=message;
    if(zcodeSettings&&(this.agent!=='zcode'||message.model!==undefined))throw fail('会话与所选 Agent 不匹配。');
    const explicit=explicitAccess(binding.zcodeAccess);
    if(!binding.linked&&explicit&&zcodeSettings?.access===undefined)throw desktopError('SETTINGS');
    const effectiveSettings=binding.zcodeAccess&&!explicit&&zcodeSettings?.access===undefined
      ?{...zcodeSettings,access:binding.zcodeAccess}:zcodeSettings;
    let {requestId}=message;
    let reserved=false,linked=binding.linked;
    if(this.dispatching.has(id)||this.observed.get(id)==='needs_attention'||!steerTarget&&this.busyForArchive(id))
      throw fail('会话正在处理，请稍后再试。');
    const validate=()=>{
      check();
      const current=this.current(id);
      if(current.binding.id!==binding.id||current.record.cwd!==record.cwd||current.binding.linked!==binding.linked||
        current.binding.creating!==reserved||reserved&&current.binding.requestId!==requestId||
        binding.linked&&!this.runtime.desktop&&!this.runtime.list(record.cwd).some(s=>s.id===binding.id))
        throw fail('会话与当前文件夹不匹配或已不可用。');
      if(steerTarget){
        if(this.runtime.steerTarget?.(binding.id,record.cwd)!==steerTarget)throw fail('当前执行回合已变化，请刷新后再发送。');
      }else if(this.runtime.writable&&!this.canWrite(binding,record,linked))
        throw Object.assign(fail('会话尚未连接 Agent。'),{delivery:'not-sent'});
    };
    validate();
    this.dispatching.add(id);
    try{
      if(attachmentIds?.length&&(!requestId||!resolveImages))throw fail('图片尚未准备好。');
      const images=attachmentIds?.length?await resolveImages!(id,requestId!,attachmentIds):undefined;
      if(attachmentIds?.length)validate();
      const firstDesktopTurn=this.runtime.desktop&&!binding.linked;
      if(firstDesktopTurn){
        // Older CLI-created threads are keyed by sess_<room id>. Never fork
        // them into empty desktop sessions if resume or history lookup fails.
        const history=this.runtime.history(binding.id,record.cwd,1,record.id);
        linked=history.totalItems!==0||history.items.length>0||history.coverage!=='visible';
        if(linked)validate(); // Creation permission alone cannot resume a legacy thread.
        requestId=this.store.reserveDesktop(id,record.cwd,this.agent,requestId,linked);
        reserved=true;
      }
      // A legacy conversation under the provisional ID must keep its own model.
      const creating=firstDesktopTurn&&!linked;
      const model=message.model??(creating?binding.initialModel:undefined);
      const reasoningLevel=creating&&model===binding.initialModel?binding.initialReasoning:undefined;
      let result:Awaited<ReturnType<DesktopRuntime['send']>>;
      try{
        const turn=sessionTurn(this.agent,binding.id,requestId,text,images);
        result=await this.runtime.send(turn.sessionId,record.cwd,turn.input.text,validate,{workspaceId:id,requestId:turn.requestId,images:turn.input.images,model,guide:turn.guide,
          ...(steerTarget?{steerTarget}:{}),
          ...(creating&&this.agent==='antigravity'?{rememberCandidate:candidate=>
            this.store.rememberDesktopCandidate(id,record.cwd,this.agent,requestId!,candidate)}:{}),
          ...(reasoningLevel?{reasoningLevel}:{}),...(effectiveSettings?{zcodeSettings:effectiveSettings}:{}),
          ...(this.runtime.desktop?{title:record.title,linked}:{}),...(firstDesktopTurn?{recoverable:true}:{})});
      }catch(error){
        const e=error as {delivery?:string;status?:number;deliveryUnknown?:boolean}|undefined;
        if(firstDesktopTurn&&e&&!e.deliveryUnknown&&e.delivery!=='unknown'&&(e.delivery==='not-sent'||e.status&&e.status>=400&&e.status<500&&e.status!==408))
          this.store.finishDesktop(id,record.cwd,this.agent,null,requestId);
        throw error;
      }
      if(this.runtime.desktop){
        try{
          if(linked&&result?.sessionId&&result.sessionId!==binding.id)throw fail('会话与所选 Agent 不匹配。');
          if(firstDesktopTurn){
            if(!result?.sessionId)throw fail('会话与所选 Agent 不匹配。');
            this.store.finishDesktop(id,record.cwd,this.agent,result.sessionId,requestId);
          }
        }catch{
          // The desktop already saw this prompt. A bad or conflicting id must
          // never be presented as a refusal the client can safely resubmit.
          void result?.finished.catch(()=>{});
          throw Object.assign(fail('未确认发送结果，请刷新会话后核对。',502),{delivery:'unknown'});
        }
      }
      if(!result){this.update(id,'idle');return;}
      if(this.settling.has(id))this.stopFollowing(id);
      this.executing.set(id,(this.executing.get(id)??0)+1);
      // A desktop observer may still lack an index row on subsequent turns.
      // Keep refreshing the active room until this native turn settles.
      const timer=this.progress?setInterval(()=>{
        if(firstDesktopTurn||result.pollProgress||!this.live.get(id)?.source)this.progress?.(id);
      },1500):undefined;
      timer?.unref();
      const finish=(ok:boolean,lost=false)=>{
        clearInterval(timer);
        const left=(this.executing.get(id)??1)-1;
        if(left){this.executing.set(id,left);return;}
        this.executing.delete(id);
        this.observed.delete(id);
        try{this.update(id,lost?'delivery_unknown':ok?'idle':result.failure?.()||'failed',ok);}catch{/* Workspace closed while the desktop completed. */}
      };
      void result.finished.then(finish,()=>finish(false,true));
      // A late archive must not turn an acknowledged prompt into a new retry.
      try{
        this.update(id,'running');
        if(firstDesktopTurn||binding.linked)this.observe(id,result.sessionId??binding.id,record.cwd);
      }catch{/* The session may have been archived during dispatch. */}
      return result;
    }finally{this.dispatching.delete(id);}
  }
}
