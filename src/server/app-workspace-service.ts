import {randomUUID} from 'node:crypto';
import {isAgentWritable,type AgentMessage,type AgentConnection,type ManagedLinkOptions,type ZCodeTurnSettings} from '../shared/agent-connection.js';
import {DesktopWorkspace,type DesktopSelection} from './desktop-workspace.js';
import type {DesktopRuntime} from './desktop-runtime.js';
import {workspaceFolders} from './workspace-folders.js';
import {AUTO_COLLABORATION_ROOM_PATH} from '../shared/collaboration.js';
import type {CodexServerService} from './agent-workbench/service.js';
import {serverConversationItems} from '../shared/agent-workbench.js';
import {searchWorkspaceHistory,type HistorySearchInput} from './workspace-history-search.js';
import type {NativeHistorySearchPage} from '../shared/history-search.js';
import {LiveWorkspaceDirectory} from './workspace-directory-live.js';
import {displayDirectoryProject,displayDirectorySession,publicSavedSource,savedDisplayPage,savedCursor,savedCursorPrefix,workspaceRevision} from './workspace-display.js';
import {presentSessionDetail,presentSessionItems} from './session-presentation.js';
import {mkdir,realpath,stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute,join,resolve} from 'node:path';
import {archivedSummary,type WorkspaceStore} from './agent-workspace.js';
import type {CodexWorkspaceService} from './codex-workspace.js';
import type {CodexSidebar} from '../shared/codex-sidebar.js';
import type {SessionDetail,SessionHistoryPage} from '../shared/types.js';
import type {AppWorkspaceConnection,AppWorkspaceDirectory,AppWorkspaceSession,WorkspaceProjectOrder} from '../shared/agent-workspace.js';
import {SessionSync} from './session-sync.js';
import {ManagedDeliveryService} from './managed-delivery.js';
import {importAgents,isManagedSessionAgent,type ManagedSessionAgent,needsNativeRunState} from '../shared/agent-workspace.js';
import {NATIVE_ACTIVITY_CACHE_MS,type CodexCatalogActivity} from './codex-catalog-activity.js';
import type {CodexPendingCounts} from './codex-pending-counts.js';
import {collectionPage} from './remote/collection.js';
import {codexRoomCandidates} from './codex-room-link.js';
import {codexImports,desktopImports,type ImportSource} from './workspace-imports.js';
import type {ImportAgent,WorkspaceImportCatalog,WorkspaceImportResult} from '../shared/agent-workspace.js';
import {workspaceArchiveInput,workspaceImportInput,workspaceProjectRenameInput,workspaceRenameInput} from '../shared/remote/workspace.js';

import {appProjectInput,appSessionInput} from '../shared/remote/workspace.js';
import type {WorkspaceAgent} from '../shared/agent-workspace.js';
import {creationSelectionError,type SessionCreationOptions} from '../shared/codex-settings.js';
export interface ManagedSessionDriver {
 catalogSession?(record:AppWorkspaceSession):AppWorkspaceSession;
 stopFollowing?(id:string):void;
 close?():void;
 createLinked?(requestId:string,projectId:string,title:string,cwd:string,source:string|undefined,check:()=>void,selection?:DesktopSelection,model?:string,reasoningLevel?:string,access?:ZCodeTurnSettings['access']):Promise<AppWorkspaceConnection>;
 localOptions?:DesktopWorkspace['localOptions'];
 linkOptions?(projectId:string):{available:boolean;sessions:{id:string;title:string}[]};
 connection?(refresh:boolean):Promise<AgentConnection>;
 writable?(id:string):boolean;
 busyForArchive?(id:string):boolean;
 sendMessage?(id:string,message:AgentMessage,check:()=>void,resolveImages?:Options['resolveImages']):Promise<{finished:Promise<boolean>;failure?:()=>string;turnId?:string}|void>;
 stop?(id:string):Promise<void>;
 watch?(id:string,signal:AbortSignal):void;
 read(id:string,limit?:number):SessionDetail|Promise<SessionDetail>;
 history(id:string,before:string,limit?:number):SessionHistoryPage|Promise<SessionHistoryPage>;
}
export {appProjectInput,appSessionInput} from '../shared/remote/workspace.js';
const fail=(message:string,status=409)=>Object.assign(new Error(message),{status});
interface Options {
  sessionImages?:Pick<import('./session-images.js').SessionImages,'projectManaged'>;
  onDeliveryChanged?:(id:string)=>void;
  zcode?:DesktopRuntime;
  antigravity?:DesktopRuntime;
  resolveImages?:(threadId:string,requestId:string,ids:string[])=>Promise<string[]>;
  store:WorkspaceStore;roomDataDir?:string;codexServer?:CodexServerService;native?:CodexWorkspaceService;home?:string;
  deviceSource?:()=>Promise<'personal'|'owner-brain'|'group-pool'>;
  sessionReadRevision?:(id:string)=>number;
  readCaptured?:boolean;
  read:(nativeId:string,limit?:number,signal?:AbortSignal)=>Promise<SessionDetail>;
  readSidebar?:()=>Promise<CodexSidebar>;
  searchNative?:(nativeId:string,input:HistorySearchInput)=>Promise<NativeHistorySearchPage>;
  readHistory?:(nativeId:string,before:string,limit:number)=>Promise<SessionHistoryPage>;
  present?:(detail:SessionDetail,deferImages?:boolean,signal?:AbortSignal)=>Promise<SessionDetail>;
  onChange?:()=>void;
  onSessionChanged?:(id:string)=>void;
  pendingCounts?:CodexPendingCounts;
  nativeActivity?:Pick<CodexCatalogActivity,'inspect'>;
  nativePending?:(id:string)=>boolean;
  readNativeForArchive?:(id:string)=>Promise<Pick<SessionDetail,'session'|'latestTurn'>>;
}
/** App records exist independently of the executing adapter. */
export class AppWorkspaceService {
  private liveDirectory=new LiveWorkspaceDirectory((directory,ids)=>this.loadLiveDirectory(directory,ids));
  private activeRecheck?:{ids:string[];at:number};
  invalidateLiveDirectory(ids?:Iterable<string>){this.liveDirectory.invalidate(ids);}
  readDirectoryUpdate(after:string){
    // A reconnect may bring the same cursor after a terminal event was lost.
    // Recheck only confirmed active native rows, on demand and once per cache window.
    if(this.activeRecheck&&Date.now()>=this.activeRecheck.at){
      this.liveDirectory.invalidate(this.activeRecheck.ids);
      this.activeRecheck=undefined;
    }
    return this.liveDirectory.update(after);
  }
  private syncFlight:Promise<void>|null=null;
  private flightRevision=0;
  private syncAt=0;
  private nativeRevision=0;
  invalidateNativeDirectory(){this.nativeRevision++;this.syncAt=0;this.liveDirectory.invalidate();}
  private syncState={available:false,note:'App 已保存的项目与会话'};
  private connecting=new Map<string,Promise<AppWorkspaceConnection>>();
  private snapshots:SessionSync;
  private imports=new Map<ImportAgent,()=>ImportSource|Promise<ImportSource>>();
  linkOptions(agent:ImportAgent,projectId:string,local=false):ManagedLinkOptions{
    const driver=this.managed.get(agent);
    if(local&&driver?.localOptions)return driver.localOptions(projectId);
    return driver?.linkOptions?.(projectId)??{available:false,sessions:[]};
  }
  async zcodeModels(projectId:string){
    const project=this.options.store.getProject(projectId);
    if(!project?.roots[0]||project.collaboration)throw fail('请在普通项目房间中关联会话。');
    const runtime=this.options.zcode;
    if(!runtime?.available()||!runtime.creationModels)return [];
    return runtime.creationModels();
  }
  async connection(agent:WorkspaceAgent,refresh=false):Promise<AgentConnection>{
    return this.managed.get(agent)?.connection?.(refresh)??{state:'unavailable',models:[]};
  }
  private execution(agent:WorkspaceAgent,id:string){
    const record=this.get(id),driver=this.managed.get(agent);
    if(!driver||isManagedSessionAgent(agent)&&!this.options.store.managedSession(id)||record.id!==id||record.agent!==agent||record.nativeThreadId||record.archived)throw fail('会话与所选 Agent 不匹配。');
    return driver;
  }
  async stopManaged(agent:WorkspaceAgent,id:string){
    const driver=this.execution(agent,id);
    if(!driver.stop)throw fail('当前 Agent 不支持停止任务。');
    await driver.stop(id);
  }
  private receipts?:ManagedDeliveryService;
  private deliveryStore(){
    return this.receipts??=new ManagedDeliveryService(
      this.options.roomDataDir?join(this.options.roomDataDir,'managed-deliveries.sqlite'):':memory:',
      id=>this.options.onDeliveryChanged?.(id));
  }
  closeDeliveries(){this.receipts?.close();for(const driver of this.managed.values())driver.close?.();}
  boundProvider(id:string){
    return this.options.store.managedSession(id,'history')?.agent;
  }
  watchManaged(id:string,signal:AbortSignal){
    if(signal.aborted)return;
    const record=this.options.store.managedSession(id,'history');
    if(record&&!record.archived)this.managed.get(record.agent)?.watch?.(id,signal);
  }
  managedDeliveries(id:string,requestIds?:string[]){
    if(!this.boundProvider(id))throw fail('会话与所选 Agent 不匹配。');
    return this.deliveryStore().list(id,requestIds);
  }
  async sendManaged(agent:WorkspaceAgent,id:string,message:AgentMessage,check=()=>{}){
    check();
    if(this.renaming.has(id))throw fail('会话正在处理，请稍后再试。');
    const driver=this.execution(agent,id);
    if(!isManagedSessionAgent(agent)||!driver.sendMessage)throw fail('当前 Agent 不支持发送消息。');
    const input={...message,requestId:message.requestId??randomUUID()};
    return this.deliveryStore().submit(agent,id,input,async()=>{
      check();
      if(this.execution(agent,id)!==driver)throw fail('会话与所选 Agent 不匹配。');
      return driver.sendMessage!(id,input,check,this.options.resolveImages);
    });
  }
  private managed=new Map<WorkspaceAgent,ManagedSessionDriver>();
  private managedSnapshots:SessionSync;
  registerManaged(agent:ManagedSessionAgent|'deepseek',driver:ManagedSessionDriver,imports?:()=>ImportSource|Promise<ImportSource>){
    this.managed.set(agent,driver);
    if(isManagedSessionAgent(agent)){
      if(imports)this.imports.set(agent,imports);
      else this.imports.delete(agent);
    }
  }
  constructor(private options:Options){
    this.imports.set('codex',async()=>codexImports(await this.importSource(),options.store));
    for(const agent of importAgents.filter(isManagedSessionAgent)){
      const runtime=options[agent];
      if(!runtime)continue;
      const driver=new DesktopWorkspace(agent,options.store,runtime,id=>{this.invalidateLiveDirectory([id]);options.onChange?.();options.onSessionChanged?.(id);},options.onSessionChanged);
      this.registerManaged(agent,driver,runtime.imports?()=>desktopImports(agent,runtime.imports!(),options.store):undefined);
    }
    this.managedSnapshots=new SessionSync({revision:options.sessionReadRevision,read:(id,limit,signal)=>this.read(id,limit,signal)});
    this.snapshots=new SessionSync({revision:options.sessionReadRevision,read:(nativeId,limit,signal)=>this.read(options.store.settings(nativeId).sessionId,limit,signal)});
  }
  private get(id:string){const value=this.options.store.getSession(id);if(!value)throw fail('App 会话不存在。',404);return value;}
  renameProject(id:string,value:unknown,assertAuthorized=()=>{}){
    const input=workspaceProjectRenameInput.parse(value);
    assertAuthorized();
    const result=this.options.store.renameProject(id,input);
    this.options.onChange?.();
    return result;
  }
  removeProject(id:string,assertAuthorized=()=>{}){assertAuthorized();const result=this.options.store.removeProject(id);this.options.onChange?.();return result;}
  restoreProject(id:string,assertAuthorized=()=>{}){assertAuthorized();const result=this.options.store.restoreProject(id);this.options.onChange?.();return result;}
  reorderProjects(input:WorkspaceProjectOrder,assertAuthorized=()=>{}){assertAuthorized();const result=this.options.store.reorderProjects(input);this.options.onChange?.();return result;}
  async list(mode?:'live'):Promise<AppWorkspaceDirectory>{
    return mode==='live'?this.liveDirectory.snapshot(true):this.loadDirectory(false);
  }
  private async loadLiveDirectory(current?:AppWorkspaceDirectory,ids?:Set<string>):Promise<AppWorkspaceDirectory>{
    // A native sidebar invalidation may also change project membership and aliases.
    if(!current||!ids?.size||this.syncAt===0)return this.loadDirectory(true);
    // A completed history mirror can commit without a directory notification.
    // Do not carry an old active projection forward under an unrelated new cursor.
    const affected=current.sessions.filter(s=>s.nativeRunState==='active'||ids.has(s.id)||!!s.nativeThreadId&&ids.has(s.nativeThreadId));
    const resolved=new Set(affected.flatMap(s=>s.nativeThreadId?[s.id,s.nativeThreadId]:[s.id]));
    if([...ids].some(id=>!resolved.has(id)))return this.loadDirectory(true);
    const rows:AppWorkspaceSession[]=[];
    for(const session of affected){
      const row=this.options.store.displaySession(session.id);
      // Deletion, rebinding or moving may add/remove a project or system group.
      if(!row||row.id!==session.id||row.projectId!==session.projectId)return this.loadDirectory(true);
      rows.push(row);
    }
    const changes=await this.decorateSessions(rows,true);
    const updated=new Map(changes.map(row=>[row.id,row]));
    let sessions=current.sessions.map(row=>updated.get(row.id)??row);
    if(affected.some((row,i)=>row.updatedAt!==changes[i].updatedAt)){
      const order=this.options.store.directorySessionOrder(),byId=new Map(sessions.map(row=>[row.id,row]));
      if(order.length!==byId.size||order.some(id=>!byId.has(id)))return this.loadDirectory(true);
      sessions=order.map(id=>byId.get(id)!);
    }
    return {...current,sessions,observedAt:new Date().toISOString()};
  }
  private async loadDirectory(display:boolean):Promise<AppWorkspaceDirectory>{
    if(this.syncFlight&&this.flightRevision!==this.nativeRevision)await this.syncFlight;
    if(!this.syncFlight&&Date.now()-this.syncAt>=3000){
      const revision=this.flightRevision=this.nativeRevision;
      this.syncFlight=(async()=>{
        try{
          if(!this.options.readSidebar)throw Error('unavailable');
          const sidebar=await this.options.readSidebar();this.options.store.refreshSidebar(sidebar);
          this.syncState={available:true,note:sidebar.partial?'已保存项目；部分 Agent 绑定暂不可读取。':'项目和会话由 App 保存，仅同步已连接的 Agent 绑定。'};
        }catch{this.syncState={available:false,note:'暂时无法同步 Agent 目录，显示 App 已保存的项目和会话。'};}
        finally{if(revision===this.nativeRevision)this.syncAt=Date.now();}
      })().finally(()=>{this.syncFlight=null;});
    }
    await this.syncFlight;
    const directory=this.options.store.directory();
    return {...directory,projects:display?directory.projects.map(displayDirectoryProject):directory.projects,sessions:await this.decorateSessions(directory.sessions,display),
      capabilities:{projectRemoval:false,...directory.capabilities,directoryEvents:true,townImport:true,importAgents:[...this.imports.keys()],nativeMini:this.options.native?.nativeMiniSupported?.()===true,...(this.managed.has('deepseek')?{roomCoordinator:true}:{})},sync:this.syncState};
  }
  private async decorateSessions(sessions:AppWorkspaceSession[],display:boolean):Promise<AppWorkspaceSession[]>{
    const pending=this.options.pendingCounts;
    pending?.refreshCatalog(sessions.flatMap(s=>s.agent==='codex'&&!s.archived&&s.nativeThreadId&&s.executionDriver!=='codex-server'
      ?[{id:s.nativeThreadId,updatedAt:s.summary?.updatedAt??s.updatedAt,state:s.summary?.state,latestTurn:s.summary?.latestTurn}]:[]));
    const activity=await this.options.nativeActivity?.inspect(sessions);
    const active:string[]=[];
    const result=sessions.map(session=>{
      let decorated=this.managed.get(session.agent)?.catalogSession?.(session)??session;
      if(session.executionDriver==='codex-server'&&this.options.codexServer?.hasSession(session.id)){
        const catalog=this.options.codexServer.catalogSession(session.id);
        decorated={...session,updatedAt:catalog.summary.updatedAt,...catalog,...(session.archived?{summary:archivedSummary(catalog.summary),pendingInteractionCount:0,pausedTurnId:undefined}:{})};
      }else{
        const count=session.agent==='codex'&&!session.archived&&session.nativeThreadId?pending?.get(session.nativeThreadId):undefined;
        if(needsNativeRunState(session)){
          decorated={...decorated,nativeRunState:activity?.get(session.nativeThreadId!)??'unknown'};
          if(display&&decorated.nativeRunState==='active')active.push(session.id);
        }
        if(count!==undefined)decorated={...decorated,pendingInteractionCount:count};
      }
      return display?displayDirectorySession(decorated,session):decorated;
    });
    if(display)this.activeRecheck=active.length?{ids:active,at:Date.now()+NATIVE_ACTIVITY_CACHE_MS}:undefined;
    return result;
  }
  private async importSource():Promise<CodexSidebar>{
    try{if(!this.options.readSidebar)throw Error('unavailable');return await this.options.readSidebar();}
    catch{throw fail('暂时无法读取 Agent 的项目与会话，请连接主机后重试。',503);}
  }
  async codexLinkOptions(projectId:string){
    const store=this.options.store,room=store.codexLinkRoom(projectId);
    const sidebar=this.options.readSidebar?await this.importSource():undefined;
    const sessions=Array.from(codexRoomCandidates(store,room,sidebar).values(),entry=>entry.option);
    return {available:!!sidebar||sessions.length>0,sessions};
  }
  private async linkExistingCodex(requestId:string,projectId:string,title:string,threadId:string,assertAuthorized:()=>void):Promise<AppWorkspaceConnection>{
    const store=this.options.store,room=store.codexLinkRoom(projectId);
    const replay=()=>store.codexLinkReplay(requestId,room,title,threadId);
    const result=(id:string)=>({session:store.displaySession(id)!,connected:true,note:''});
    const existing=replay();
    if(existing)return result(existing.id);
    const sidebar=this.options.readSidebar?await this.importSource():undefined;
    assertAuthorized();
    // A concurrent retry may have completed while the sidebar was loading.
    const completed=replay();
    if(completed)return result(completed.id);
    const candidate=codexRoomCandidates(store,room,sidebar).get(threadId);
    if(!candidate)throw fail('所选 Codex 会话已改变或不可关联，请刷新后重试。');
    const record=store.linkCodexSession(requestId,room,title,threadId,candidate.summary);
    this.invalidateLiveDirectory();
    this.options.onChange?.();
    return result(record.id);
  }
  private loadImports(agent:ImportAgent='codex'){
    const load=this.imports.get(agent);
    if(!load)throw fail('此主机不支持所选会话来源。');
    return load();
  }
  async importCatalog(cursor?:string,agent:ImportAgent='codex'):Promise<WorkspaceImportCatalog>{
    const source=await this.loadImports(agent);
    return {...collectionPage('workspace-imports-'+agent,source.items,cursor),partial:source.partial,note:source.partial?'仅显示 Agent 当前可读取的部分目录，不会导入未列出的任务。':'选择要导入的项目或会话。未选择的任务会留在 Agent 中。'};
  }
  async importSelection(value:unknown,assertAuthorized=()=>{}):Promise<WorkspaceImportResult>{
    assertAuthorized();const input=workspaceImportInput.parse(value),store=this.options.store;
    if(!input.projectKeys.length&&!input.sessionIds.length){assertAuthorized();store.completeImport();this.options.onChange?.();return {importedProjects:0,importedSessions:0,completed:true};}
    const source=await this.loadImports(input.agent);assertAuthorized();
    const before=store.directory();
    source.apply(input);this.options.onChange?.();const after=store.directory();
    return {importedProjects:Math.max(0,after.projects.length-before.projects.length),importedSessions:Math.max(0,after.sessions.length-before.sessions.length),completed:true};
  }
  folders(path='',offset=0){return workspaceFolders(this.options.home??homedir(),path,offset);}
  async createProject(value:unknown,assertAuthorized=()=>{}){
    assertAuthorized();
    const input=appProjectInput.parse(value),home=this.options.home??homedir();
    const expanded=input.path==='~'?home:input.path.startsWith('~/')?join(home,input.path.slice(2)):input.path;
    let cwd:string;
    if(input.path===AUTO_COLLABORATION_ROOM_PATH){
      if(!input.collaboration||!input.createDirectory||!this.options.roomDataDir)throw fail('此入口不能创建协作房间。',400);
      const root=join(await realpath(this.options.roomDataDir),'paired-room-projects');
      const folder=join(root,input.requestId);
      for(const path of [root,folder]){
        assertAuthorized();
        try{await mkdir(path,{mode:0o700});}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
        if(await realpath(path)!==path||!(await stat(path)).isDirectory())throw fail('房间目录已变更，请重新核对。');
      }
      cwd=folder;
    }else{
      if(!isAbsolute(expanded))throw fail('请填写目标电脑上的完整文件夹路径。',400);
      try{const target=resolve(expanded);if(input.createDirectory)await mkdir(target,{recursive:true,mode:0o700});if(!(await stat(target)).isDirectory())throw Error('not directory');cwd=await realpath(target);}catch{throw fail('无法使用此文件夹，请检查路径和访问权限。',400);}
    }
    assertAuthorized();
    const record=this.options.store.createProjectDraft(input.requestId,input.name,[cwd],input.collaboration);
    this.options.store.publishProject(record.id);if(record.collaboration)this.options.store.placeCollaborationRoom(record.id);this.options.onChange?.();return this.options.store.getProject(record.id)!;
  }
  async sessionOptions(projectId:string,mode?:'native'|'server'):Promise<SessionCreationOptions>{
    const project=this.options.store.getProject(projectId);
    if(!project?.roots[0])throw fail('项目工作目录不可用。',404);
    const selection=project.collaboration?'owner-brain':await this.options.deviceSource?.()??'personal';
    const source=selection==='personal'?undefined:selection;
    if(project.collaboration&&source&&mode!=='native'){
      if(!this.options.codexServer)throw fail('协作执行组件尚未就绪。',503);
      return this.options.codexServer.sessionOptions(source);
    }
    if(!this.options.native)throw fail('GPT 连接尚未就绪。',503);
    return this.options.native.sessionOptions(project.roots[0],source);
  }
  async createSession(value:unknown,assertAuthorized=()=>{},local=false):Promise<AppWorkspaceConnection>{
    assertAuthorized();
    const input=appSessionInput.parse(value),store=this.options.store;
    const project=store.getProject(input.projectId);if(!project)throw fail('App 项目不存在。',404);
    if(input.agent==='codex'&&input.sourceSessionId){
      return this.linkExistingCodex(input.requestId,project.id,input.title,input.sourceSessionId,assertAuthorized);
    }
    const driver=this.managed.get(input.agent);
    const selection:DesktopSelection|undefined=local&&driver?.localOptions&&(input.sourceSessionId||input.folderSessionId||input.antigravityWorkspace)
      ?{local:true,folderSessionId:input.folderSessionId,antigravityWorkspace:input.antigravityWorkspace}:undefined;
    if(input.folderSessionId&&!selection)throw fail('请在主机上选择 ZCode 项目。',403);
    if(input.antigravityWorkspace&&!selection)throw fail('此房间与 Antigravity 的授权文件夹不一致。',403);
    const cwd=project.roots[0];if(!cwd&&!selection)throw fail('此项目尚未提供工作目录。');
    if(isManagedSessionAgent(input.agent)){
      if(project.collaboration)throw fail('请在普通项目房间中使用此 Agent。',400);
      if(!driver?.createLinked)throw fail('此主机不支持所选会话来源。',503);
      return driver.createLinked(input.requestId,project.id,input.title,cwd,input.sourceSessionId,assertAuthorized,selection,input.model,input.reasoningLevel,input.access);
    }
    if(input.mode==='server'&&!project.collaboration)throw fail('Server 模式请在协作楼房间中创建。');
    if(input.settings&&!store.sessionCreatedBy(input.requestId)){
      const error=creationSelectionError(input.settings,await this.sessionOptions(project.id,input.mode));
      assertAuthorized();
      if(error)throw fail(error,400);
    }
    const record=store.createSessionDraft(input.requestId,project.id,input.title,cwd,project.collaboration&&input.mode==='native'?'native':undefined,input.settings);
    // Missing mode retains the old-client contract. New clients explicitly
    // select native or Server; neither choice migrates an existing Session.
    if(project.collaboration&&input.mode!=='native')store.bindServerSession(record.id);
    store.publishSession(record.id);this.options.onChange?.();
    try{return await this.connect(record.id,assertAuthorized);}catch(error){return {session:store.displaySession(record.id)!,connected:false,note:error instanceof Error?error.message:'会话已保存，Agent 暂未连接。'};}
  }
  async archiveSession(id:string,value:unknown,assertAuthorized=()=>{}):Promise<AppWorkspaceSession>{
    assertAuthorized();
    const {archived}=workspaceArchiveInput.parse(value);
    const {store,codexServer,nativePending,pendingCounts,readNativeForArchive,nativeActivity}=this.options;
    const record=this.get(id),threadId=record.nativeThreadId;
    const busy=()=>fail('会话仍在运行或有待处理的消息，请稍后再归档。');
    if(record.id!==id||this.connecting.has(id)||this.renaming.has(id))throw fail('会话绑定正在变化，请刷新后重试。');
    let summary=record.summary;
    if(threadId&&record.archived!==archived&&readNativeForArchive){
      // Check just the source identity and latest turn. An offline source
      // leaves the saved catalog and the host's delivery journal in force.
      const latest=await readNativeForArchive(threadId).catch(()=>undefined);
      assertAuthorized();
      if(latest){
        if(latest.session.id!==threadId||latest.session.provider!=='codex')throw fail('原会话身份不匹配。');
        if(!archived&&latest.session.archived)throw fail('请先在 Codex 中恢复原会话。');
        if(latest.latestTurn)summary={...latest.session,latestTurn:latest.latestTurn};
      }
    }
    if(archived&&!record.archived){
      if(threadId){
        if(summary?.latestTurn?.status==='inProgress'&&summary.stateSource==='persisted'){
          const activity=await nativeActivity?.inspect([{...record,summary}]);
          if(activity?.get(threadId)!=='inactive')throw busy();
          summary=null;
        }
        if(nativePending?.(threadId)||pendingCounts?.get(threadId))throw busy();
      }else if(record.executionDriver==='codex-server'&&codexServer?.hasSession(id)){
        const catalog=codexServer.catalogSession(id);
        if(catalog.pendingInteractionCount||catalog.summary.state==='unknown')throw busy();
        summary=catalog.summary;
      }else if(isManagedSessionAgent(record.agent)){
        const driver=this.managed.get(record.agent);
        if(driver?.busyForArchive?.(id)||store.desktopBinding(id,record.agent).creating||this.receipts?.hasPendingForArchive(id))throw busy();
        // The live driver and journal are authoritative after a desktop restart.
        if(driver?.busyForArchive)summary=null;
      }
      if(summary?.latestTurn?.status==='inProgress'||summary&&['inProgress','running','sending','needs_attention'].includes(summary.state))throw busy();
    }
    assertAuthorized();
    if(store.setSessionArchived(record,archived)){
      if(archived)this.managed.get(record.agent)?.stopFollowing?.(id);
      this.invalidateLiveDirectory([id]);
      this.options.onSessionChanged?.(threadId??id);
      this.options.onChange?.();
    }
    return displayDirectorySession(store.displaySession(id)!);
  }
  private renaming=new Set<string>();
  async renameSession(id:string,value:unknown,checkDesktop=()=>{}){
    const {title,expectedTitle}=workspaceRenameInput.parse(value);
    const record=this.get(id);
    if(record.id!==id||record.archived||record.nativeThreadId||this.connecting.has(id))throw fail('会话绑定正在变化，请刷新后重试。');
    const server=record.executionDriver==='codex-server'?this.options.codexServer:undefined;
    if(server?.hasSession(id)&&server.session(id).projectId!==record.projectId)throw fail('会话项目不匹配。');
    // The first native turn reserves the ID before publishing a binding.
    // It already carries a title and must not race a local-only draft edit.
    const {store,zcode}=this.options;
    const desktop=record.agent==='zcode'?store.desktopBinding(id,'zcode'):undefined;
    if(desktop&&(desktop.creating||this.renaming.has(id)||this.managed.get(record.agent)?.busyForArchive?.(id)))
      throw fail('会话正在处理，请稍后再试。');
    if(desktop?.linked){
      checkDesktop();
      // A replay of a completed edit is idempotent. Explicitly saving the
      // current name is also how older Cloustra-only labels can be synced.
      if(record.title===title&&expectedTitle!==title)return {threadId:id,title,status:'renamed' as const};
      if(record.title!==expectedTitle)throw fail('名称已在其他窗口修改，请重新打开会话菜单。');
      if(!zcode?.rename)throw fail('未确认 ZCode 原会话改名结果，请刷新后核对。');
      const source=desktop.id;
      const check=()=>{
        checkDesktop();
        const current=this.get(id),binding=store.desktopBinding(id,'zcode');
        if(current.id!==id||current.archived||current.projectId!==record.projectId||current.cwd!==record.cwd||
           current.title!==expectedTitle||!binding.linked||binding.creating||binding.id!==source)
          throw fail('会话绑定正在变化，请刷新后重试。');
      };
      this.renaming.add(id);
      try{check();await zcode.rename(source,record.cwd,title,check,id);check();}
      finally{this.renaming.delete(id);}
    }
    this.options.store.renameWorkspaceSession(id,expectedTitle,title);
    if(server?.hasSession(id))server.renameSession(id,title);
    this.invalidateLiveDirectory([id]);this.options.onChange?.();this.options.onSessionChanged?.(id);
    return {threadId:id,title,status:'renamed' as const};
  }
  async connect(id:string,assertAuthorized=()=>{}):Promise<AppWorkspaceConnection>{
    assertAuthorized();
    const record=this.get(id),store=this.options.store,native=this.options.native;
    if(record.archived)throw fail('已归档会话不能连接执行。');
    if(record.executionDriver==='codex-server'){
      if(!this.options.codexServer)throw fail('协作执行组件尚未就绪。',503);
      const server=this.options.codexServer;
      const collab=store.getProject(record.projectId)?.collaboration===true;
      const selection=collab?'owner-brain':await this.options.deviceSource?.()??'personal';
      // Replay creation with its original binding and title. Only the display name changes.
      const source=server.hasSession(id)?server.session(id).inferenceSource:selection==='personal'?undefined:selection;
      assertAuthorized();
      if(this.get(id).archived)throw fail('已归档会话不能连接执行。');
      const settings=store.creationSettings(id);
      const created=server.create({requestId:store.creationId(id,'session'),projectId:record.projectId,title:store.creationTitle(id)},{id:record.id,...settings?{settings}:{},...source?{inferenceSource:source}:{}});
      const current=this.get(id);
      if(created.title!==current.title)server.renameSession(id,current.title);
      const effective=collab?'owner-brain':server.sourceForSession(id)??selection;
      const names={personal:'本机额度','group-pool':'共享额度池','owner-brain':'主机额度'};
      return {session:store.displaySession(id)!,connected:true,note:'任务在此设备执行，使用'+names[effective]+'。'};
    }
    const driver=this.managed.get(record.agent);
    if(driver){
      // A saved binding can outlive its provider. Refresh explicitly without
      // creating a new session, replaying a message or losing a pending draft.
      const desktop=isManagedSessionAgent(record.agent);
      const status=driver.connection?await this.connection(record.agent,true).catch(()=>undefined):undefined;
      assertAuthorized();
      if(this.execution(record.agent,id)!==driver)throw fail('会话与所选 Agent 不匹配。');
      const connected=desktop
        ?isAgentWritable(status)&&(status?.desktop==='shared'||!!record.desktopLinked||!!status?.canCreate)
          &&(driver.writable?.(id)??status?.desktop==='shared')
        :!driver.connection||status?.state==='ready';
      return {session:store.displaySession(id)!,connected,note:connected?'':'会话已保存在 App。连接所选 Agent 后，即可在这里继续对话。'};
    }
    if(record.agent!=='codex')throw fail('所选 Agent 尚未接入执行接口。');
    if(record.nativeThreadId)return {session:store.displaySession(record.id)!,connected:true,note:''};
    const pending=this.connecting.get(record.id);if(pending)return pending;
    if(!native)throw fail('会话已保存在 App，Codex 连接尚未就绪。',503);
    const work=(async()=>{
      // Refresh explicit legacy project mappings before using a saved native binding.
      if(this.options.readSidebar)try{store.refreshSidebar(await this.options.readSidebar());}catch{}
      let project=store.getProject(this.get(record.id).projectId);if(!project)throw fail('App 项目不存在。',404);
      if(!project.nativeProjectId){
        const result=await native.createProject({requestId:store.creationId(project.id,'project'),name:store.creationProjectName(project.id),path:project.roots[0],createDirectory:false});
        assertAuthorized();store.bindProject(project.id,result.id);project=store.getProject(project.id)!;
      }
      assertAuthorized();
      const source=project.collaboration?{inferenceSource:'owner-brain' as const,collaborationSession:true as const}:undefined;
      const settings=store.creationSettings(record.id);
      const result=await native.createSession({requestId:store.creationId(record.id,'session'),projectId:project.nativeProjectId!,cwd:record.cwd,title:store.creationTitle(record.id)},settings?{...source,settings}:source);
      assertAuthorized();store.bindSession(record.id,result.id);this.options.onChange?.();
      return {session:store.displaySession(record.id)!,connected:true,note:result.warning??''};
    })().finally(()=>{this.connecting.delete(record.id);});
    this.connecting.set(record.id,work);return work;
  }
  async read(id:string,limit=100,signal?:AbortSignal):Promise<SessionDetail>{
    signal?.throwIfAborted();
    const record=this.get(id),driver=this.managed.get(record.agent);
    if(record.executionDriver==='codex-server'){
      if(!this.options.codexServer)throw fail('协作执行组件尚未就绪。',503);
      const detail=this.options.codexServer.fileDetail(id);
      return {...detail,session:record.archived?archivedSummary(detail.session):detail.session,workspace:{sessionId:id,projectId:this.options.store.displayProjectId(record.projectId),source:'live'}};
    }
    if(driver){
      const detail=await driver.read(id,limit);
      if(detail.session.id!==id||detail.session.provider!==record.agent)throw fail('托管会话身份不匹配。');
      if(!isManagedSessionAgent(record.agent))return detail;
      const imageTurns=record.agent==='antigravity'&&detail.items.some(item=>item.role==='user'&&item.text.includes('./.cloustra-images-'))
        ?this.deliveryStore().antigravityImages(id,detail.items):undefined;
      const candidates=detail.items.flatMap(item=>item.role==='user'&&item.clientRequestId?[item.clientRequestId]:[]);
      const known=candidates.length?this.deliveryStore().historyRequests(record.agent,id,candidates):undefined;
      const displayed={...detail,session:record.archived?archivedSummary(detail.session):detail.session,items:detail.items.map(item=>{
        const withImages=item.role==='user'?imageTurns?.get(item.id):undefined;
        if(withImages)return withImages;
        if(!item.clientRequestId||item.role==='user'&&known?.has(item.clientRequestId))return item;
        const {clientRequestId,...rest}=item;
        return rest;
      })};
      return record.agent==='antigravity'&&this.options.sessionImages?this.options.sessionImages.projectManaged(displayed,signal):displayed;
    }
    if(!record.nativeThreadId)throw fail('会话已保存，连接 Agent 后开始对话。');
    let detail:SessionDetail,source:'live'|'saved'='live',recordUrl:string|undefined;
    try{
      detail=await this.options.read(record.nativeThreadId,limit,signal);
      signal?.throwIfAborted();
      if(detail.coverage==='unknown'&&detail.totalItems===null&&!detail.items.length)throw Error('source unreadable');
    }catch(error){
      signal?.throwIfAborted();
      const saved=this.options.store.savedSnapshot(record.nativeThreadId);if(!saved)throw error;
      // Saved cursors hash the projected source; retain its complete image
      // descriptors so the later history/download projection has the same hash.
      source='saved';detail=await this.projectSaved(saved,false,signal);signal?.throwIfAborted();
      const page=savedDisplayPage(record,'snapshot',detail,limit);
      if(Buffer.byteLength(JSON.stringify({...detail,items:[]}))>256*1024){
        recordUrl=`/api/workspace/sessions/${record.id}/record?source=snapshot&revision=${workspaceRevision(detail)}`;
        const {id,provider,archived,updatedAt}=detail.session;
        detail={...detail,session:{id,provider,archived,updatedAt,title:detail.session.title.slice(0,2000),cwd:detail.session.cwd.slice(0,4096),model:detail.session.model?.slice(0,4096)??null,state:'unknown',stateSource:'app-saved',capabilities:{read:true,send:false,interrupt:false}},coverageNote:detail.coverageNote.slice(0,16000),latestTurn:null,usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'app-saved',note:'保存记录的元信息较大，请下载完整会话记录查看。'}};
      }
      detail={...detail,items:page.items,historyPage:{before:page.nextCursor,hasMore:page.hasMore}};
      detail={...detail,nativeActivity:null,session:{...detail.session,state:'unknown',stateSource:'app-saved',capabilities:{read:true,send:false,interrupt:false,reason:'显示 App 已保存的记录，等待 Agent 恢复连接。'}}};
    }
    if(detail.session.id!==record.nativeThreadId||detail.session.provider!==record.agent)throw fail('Agent 返回的会话身份不匹配。');
    if(source==='live'&&!this.options.readCaptured)this.options.store.mirrorLive(detail);
    if(this.options.store.isNativeSessionArchived(record.nativeThreadId))detail={...detail,session:archivedSummary(detail.session),nativeActivity:null};
    return {...detail,workspace:{sessionId:record.id,projectId:this.options.store.displayProjectId(record.projectId),source,...(recordUrl?{recordUrl}:{})}};
  }
  private async projectSaved<T extends SessionDetail|SessionHistoryPage>(source:T,deferImages=false,signal?:AbortSignal):Promise<T>{
    if('session' in source)return publicSavedSource(this.options.present?await this.options.present(source,deferImages,signal):presentSessionDetail(source)) as T;
    const projected=this.options.present?await this.options.present({session:{id:source.threadId,provider:'codex'},items:source.items} as SessionDetail):{items:presentSessionItems(source.items)};
    return publicSavedSource({...source,items:projected.items});
  }
  catalogRecord(kind:'project'|'session',id:string,revision:string){
    const record=kind==='project'?this.options.store.getProject(id):this.options.store.displaySession(id);
    if(!record)throw fail('App 记录不存在。',404);
    if(workspaceRevision(record)!==revision)throw fail('App 记录已更新，请刷新后读取。');
    return record;
  }
  async savedRecord(id:string,sourceKey:string,revision:string):Promise<SessionDetail|SessionHistoryPage>{
    const record=this.get(id);if(!record.nativeThreadId)throw fail('会话尚未连接 Agent。',404);
    const saved=sourceKey==='snapshot'?this.options.store.savedSnapshot(record.nativeThreadId):this.options.store.savedPageReference(record.nativeThreadId,sourceKey);
    if(!saved)throw fail('此保存记录不属于当前会话。',404);
    const source=await this.projectSaved(saved);
    if(workspaceRevision(source)!==revision)throw fail('保存记录已更新，请刷新后读取。');
    return source;
  }
  resumeNative(nativeId:string,limit:number,cursor:string){return this.snapshots.resumeNative(nativeId,limit,cursor);}
  hasNativeBaseline(nativeId:string,limit:number,cursor:string){return this.snapshots.hasLiveBaseline(nativeId,limit,cursor);}
  async sync(id:string,limit:number,cursor?:string,textAppends?:boolean,signal?:AbortSignal){const record=this.get(id);if(record.executionDriver==='codex-server'||this.managed.has(record.agent))return this.managedSnapshots.read(id,limit,cursor,textAppends,signal);if(!record.nativeThreadId)throw fail('会话尚未连接 Agent。');return this.snapshots.read(record.nativeThreadId,limit,cursor,textAppends,signal);}
  async search(id:string,input:HistorySearchInput){
    const record=this.get(id),value=await searchWorkspaceHistory({record,store:this.options.store,searchNative:record.agent==='codex'?this.options.searchNative:undefined,project:source=>this.projectSaved(source)},input);
    const current=this.get(id);if(current.nativeThreadId!==record.nativeThreadId||current.agent!==record.agent)throw fail('会话绑定已改变，请重新搜索。');
    return value;
  }
  async history(id:string,before:string,limit:number){
    const record=this.get(id),driver=this.managed.get(record.agent);if(record.executionDriver==='codex-server'){if(!this.options.codexServer)throw fail('协作执行组件尚未就绪。',503);const s=this.options.codexServer.history(id,before,limit);return {threadId:id,items:serverConversationItems(s),nextCursor:s.history?.before??null,hasMore:!!s.history?.before,observedAt:s.updatedAt};}if(driver)return driver.history(id,before,limit);if(!record.nativeThreadId)throw fail('会话尚未连接 Agent。');
    if(before.startsWith(savedCursorPrefix)){
      const cursor=savedCursor(before,record),source=await this.savedRecord(id,cursor.source,cursor.revision);
      return {threadId:record.nativeThreadId,observedAt:source.observedAt,...savedDisplayPage(record,cursor.source,source,limit,cursor.end,cursor.expanded)};
    }
    let page:SessionHistoryPage;
    try{if(!this.options.readHistory)throw fail('暂时无法读取更早历史。',503);page=await this.options.readHistory(record.nativeThreadId,before,limit);}
    catch(error){const saved=this.options.store.savedPage(record.nativeThreadId,before);if(!saved)throw error;const source=await this.projectSaved(saved);return {threadId:record.nativeThreadId,observedAt:source.observedAt,...savedDisplayPage(record,workspaceRevision(before),source,limit)};}
    if(page.threadId!==record.nativeThreadId)throw fail('历史记录来源不匹配。');
    await this.options.store.capturePageAsync(page,before);return page;
  }
}
