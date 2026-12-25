import {codexGuideConfig} from './guide-runtime.js';
import {createCodexWorkspaceHandlers} from './remote/codex.js';
import {createRemoteDispatcher} from './remote/dispatcher.js';
import {bindRemoteHttp} from './remote/http.js';
import {CODEX_CONTRACTS,projectSchema,sessionSchema,forkSchema,renameSchema,deleteSchema} from '../shared/remote/codex.js';
import {mkdirSync} from 'node:fs';
import {mkdir,realpath,stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute,join,resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {z} from 'zod';
import {Router} from 'express';
import type {CodexBridge} from './codex-platform.js';
import {CodexRpcError,SentRequestError} from './codex-bridge-core.js';
import {serverThreadPermissions} from './agent-workbench/permissions.js';
import {readCodexSessionDefaults} from './codex-session-defaults.js';
import {allowedPermissionOptions,nativeCodexPermissionParams} from './codex-permissions.js';
import type {CreatedSession,CreateProjectInput,CreateSessionInput,ForkSessionInput,ForkedSession,RenameSessionInput,DeleteSessionInput,SessionActionResult,WorkspaceProject,WorkspaceProjects} from '../shared/codex-workspace.js';
import type {CodexModelOption,CodexPermissionMode,SessionCreationOptions,SessionCreationSettings} from '../shared/codex-settings.js';
import type {WorkspaceStore} from './agent-workspace.js';

const opaque=z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/u);
const pathSchema=z.string().trim().min(1).max(4096).regex(/^[^\u0000-\u001f\u007f]+$/u);
const nativeProject=z.object({id:opaque,name:opaque,roots:z.array(z.object({path:pathSchema})).max(100)});
const failure=(message:string,status=409)=>Object.assign(new Error(message),{status});

/** Native writes go through the same app-server as Codex, never its private database. */
export class CodexWorkspaceService {
  private db:DatabaseSync;
  private inFlight=new Map<string,Promise<unknown>>();
  private home:string;
  private mirrorFailed=false;
  private changing=new Set<string>();
  nativeMiniSupported(){return typeof this.options.bridge.runtimeIdentity==='function';}
  constructor(private options:{guideEntry?:string;newSessionPermissionMode?:CodexPermissionMode;creationModels?:(source?:'owner-brain'|'group-pool')=>Promise<CodexModelOption[]>;dataDir:string;bridge:Pick<CodexBridge,'status'|'request'> & Partial<Pick<CodexBridge,'runtimeIdentity'>>;home?:string;onChange?:()=>void;onDelete?:(threadId:string)=>void;workspace?:WorkspaceStore}) {
    mkdirSync(options.dataDir,{recursive:true,mode:0o700});this.home=options.home??homedir();
    this.db=new DatabaseSync(join(options.dataDir,'codex-workspace.sqlite'));
    this.db.exec('CREATE TABLE IF NOT EXISTS creations(id TEXT PRIMARY KEY, input TEXT NOT NULL, state TEXT NOT NULL, result TEXT)');
  }
  async drain(){await Promise.allSettled([...this.inFlight.values()]);}
  close(){this.db.close();}
  private mirror<T>(write:()=>T):T|undefined{
    try{const result=write();this.mirrorFailed=false;return result;}catch{
      if(!this.mirrorFailed)console.warn('App workspace mirror unavailable; native creation receipts are retained.');
      this.mirrorFailed=true;return undefined;
    }
  }
  async sessionOptions(cwd:string,source?:'owner-brain'|'group-pool'):Promise<SessionCreationOptions>{
    await this.ready();
    const defaults=readCodexSessionDefaults(this.options.dataDir)??{permissionMode:this.options.newSessionPermissionMode};
    const [models,permissions]=await Promise.all([
      this.options.creationModels?.(source).catch(()=>[])??[],
      allowedPermissionOptions(this.options.bridge,cwd).catch(()=>[]),
    ]);
    return {models,permissions,defaults};
  }
  private recordSession(input:CreateSessionInput,result:CreatedSession,mode?:'native',settings?:SessionCreationSettings):boolean{
    const workspace=this.options.workspace;if(!workspace)return true;
    return this.mirror(()=>{
      const project=result.projectId?workspace.projectForNative(result.projectId):workspace.importProject(`cwd:${result.cwd}`,result.cwd.split(/[\\/]/).filter(Boolean).at(-1)||'未分组项目',[result.cwd]);
      if(!project)throw Error('Project mapping not yet available');
      const draft=workspace.createSessionDraft(input.requestId,project.id,input.title||'新会话',result.cwd,mode,settings);
      workspace.bindSession(draft.id,result.id);return true;
    })===true;
  }
  private async ready(){if(!(await this.options.bridge.status()).canSend)throw failure('电脑尚未连接，请稍后创建。',503);}
  private async directory(path:string,create=false){
    const expanded=path==='~'?this.home:path.startsWith('~/')?join(this.home,path.slice(2)):path;
    if(!isAbsolute(expanded))throw failure('请填写这台电脑上的完整文件夹路径。',400);
    const target=resolve(expanded);
    try{
      if(create)await mkdir(target,{recursive:true,mode:0o700});
      if(!(await stat(target)).isDirectory())throw failure('工作目录必须是文件夹。',400);
      return await realpath(target);
    }catch{throw failure('无法使用此文件夹，请检查路径和访问权限。',400);}
  }
  async projects():Promise<WorkspaceProjects>{
    await this.ready();const projects:WorkspaceProject[]=[];let cursor:string|null=null;const seen=new Set<string>();
    do{
      const next:{data:unknown[];nextCursor:string|null}=await this.options.bridge.request<{data:unknown[];nextCursor:string|null}>('project/list',{limit:100,cursor});
      projects.push(...z.array(nativeProject).parse(next.data));cursor=next.nextCursor;
      if(projects.length>=1000||cursor&&seen.has(cursor))break;
      if(cursor)seen.add(cursor);
    }while(cursor);
    // Reading candidates is not permission to enroll new App projects.
    for(const project of projects)if(this.options.workspace?.hasSidebarProject(`codex:${project.id}`,project.id))this.mirror(()=>this.options.workspace?.importProject(`codex:${project.id}`,project.name,project.roots.map(root=>root.path),project.id));
    return {projects,defaultDirectory:join(this.home,'Projects')};
  }
  private async once<T>(kind:string,id:string,input:unknown,run:()=>Promise<T>):Promise<T>{
    const encoded=JSON.stringify({kind,input});const saved=this.db.prepare('SELECT input,state,result FROM creations WHERE id=?').get(id);
    const sameInput=(receipt:{input:unknown;state:unknown;result:unknown})=>{
      if(receipt.input===encoded)return true;
      // Only a definitely retryable receipt can adopt an explicitly repaired project binding.
      if(kind!=='session'||receipt.state!=='retryable'||receipt.result)return false;
      const previous=JSON.parse(String(receipt.input)) as {kind:string;input:CreateSessionInput};
      if(previous.kind!=='session'||!previous.input.projectId)return false;
      const nativeId=this.options.workspace?.resolveNativeProjectId(previous.input.projectId);
      return !!nativeId&&JSON.stringify({kind,input:{...previous.input,projectId:nativeId}})===encoded;
    };
    if(saved&&!sameInput(saved as {input:unknown;state:unknown;result:unknown}))throw failure('这次创建的内容已变化，请重新打开创建窗口。');
    const pending=this.inFlight.get(id);if(pending)return pending as Promise<T>;
    if(saved?.result)return JSON.parse(String(saved.result)) as T;
    if(saved&&saved.state!=='retryable'&&kind!=='project')throw failure('操作结果尚未确认，请先刷新列表核对，避免重复操作。');
    await this.ready();
    // Recheck after the asynchronous connection probe, before starting a mutation.
    const latest=this.db.prepare('SELECT input,state,result FROM creations WHERE id=?').get(id);
    if(latest&&!sameInput(latest as {input:unknown;state:unknown;result:unknown}))throw failure('这次创建的内容已变化，请重新打开创建窗口。');
    if(this.inFlight.has(id))return this.inFlight.get(id) as Promise<T>;
    if(latest?.result)return JSON.parse(String(latest.result)) as T;
    if(latest&&latest.state!=='retryable'&&kind!=='project')throw failure('操作结果尚未确认，请先刷新列表核对，避免重复操作。');
    this.db.prepare("INSERT INTO creations(id,input,state) VALUES(?,?,'pending') ON CONFLICT(id) DO UPDATE SET input=excluded.input,state='pending'").run(id,encoded);
    const promise=(async()=>{
      try{const result=await run();this.db.prepare("UPDATE creations SET state='done',result=? WHERE id=?").run(JSON.stringify(result),id);this.options.onChange?.();return result;}
      catch(error){const retryable=kind==='project'||error instanceof CodexRpcError||error instanceof SentRequestError&&error.delivery==='not-sent'||(error as {status?:number}).status===400;
        this.db.prepare('UPDATE creations SET state=? WHERE id=?').run(retryable?'retryable':'unknown',id);throw error;}
      finally{this.inFlight.delete(id);}
    })();this.inFlight.set(id,promise);return promise;
  }
  async createProject(value:CreateProjectInput):Promise<WorkspaceProject>{
    const input=projectSchema.parse(value);
    const result=await this.once('project',input.requestId,input,async()=>{
      const path=await this.directory(input.path,input.createDirectory);
      this.mirror(()=>this.options.workspace?.createProjectDraft(input.requestId,input.name,[path]));
      const response=await this.options.bridge.request<{project:unknown}>('project/create',{name:input.name,roots:[{path}],idempotencyKey:input.requestId});
      const project=nativeProject.parse(response.project);
      return project;
    });
    this.mirror(()=>{
      const draft=this.options.workspace?.createProjectDraft(input.requestId,input.name,result.roots.map(root=>root.path));
      if(draft)this.options.workspace!.bindProject(draft.id,result.id);
    });
    return result;
  }
  private async change<T>(id:string,run:()=>Promise<T>):Promise<T>{
    if(this.changing.has(id))throw new SentRequestError('此会话正在处理其他操作，请稍后重试。','not-sent');
    this.changing.add(id);try{return await run();}finally{this.changing.delete(id);}
  }
  private async nativeAction(method:string,params:unknown){
    try{return await this.options.bridge.request(method,params);}
    catch(error){if(error instanceof CodexRpcError&&error.code===-32601)throw Object.assign(new CodexRpcError(error.code,'此主机的 Codex 尚不支持此会话操作，请更新后重试。'),{status:501});throw error;}
  }
  async renameSession(threadId:string,value:RenameSessionInput):Promise<SessionActionResult>{
    z.string().uuid().parse(threadId);const input=renameSchema.parse(value);
    const result=await this.once<SessionActionResult>('rename',input.requestId,{threadId,...input},()=>this.change(threadId,async()=>{
      await this.nativeAction('thread/name/set',{threadId,name:input.title});
      const result=await this.options.bridge.request<{thread:{id:string;name:string}}>('thread/read',{threadId,includeTurns:false});
      if(result.thread?.id!==threadId||result.thread.name!==input.title)throw failure('名称保存结果尚未确认，请刷新会话列表核对。',502);
      this.mirror(()=>this.options.workspace?.renameNativeSession(threadId,input.title));
      return {threadId,status:'renamed',title:input.title};
    }));
    return result;
  }
  async deleteSession(threadId:string,value:DeleteSessionInput):Promise<SessionActionResult>{
    z.string().uuid().parse(threadId);const input=deleteSchema.parse(value);
    const result=await this.once<SessionActionResult>('delete',input.requestId,{threadId,...input},()=>this.change(threadId,async()=>{
      let source:{id:string;status?:{type:string}};
      try{source=(await this.options.bridge.request<{thread:typeof source}>('thread/read',{threadId,includeTurns:false})).thread;}
      catch{throw new SentRequestError('会话暂时无法核对，请刷新列表后重试。','not-sent');}
      if(source?.id!==threadId)throw new SentRequestError('会话身份未确认，请刷新后重试。','not-sent');
      if(source.status?.type==='active')throw new SentRequestError('此会话正在执行，请先结束任务再删除。','not-sent');
      await this.nativeAction('thread/delete',{threadId});
      return {threadId,status:'deleted'};
    }));
    this.mirror(()=>this.options.workspace?.deleteNativeSession(threadId));this.options.onDelete?.(threadId);return result;
  }
  async forkSession(threadId:string,value:ForkSessionInput):Promise<ForkedSession>{
    z.string().uuid().parse(threadId);const input=forkSchema.parse(value);
    const result=await this.once<ForkedSession>('fork',input.requestId,{threadId,...input},()=>this.change(threadId,async()=>{
      // Read native metadata only; do not hydrate or resend the source conversation.
      let source:{id:string;name?:string|null;preview?:string;status?:{type:string}};
      try{source=(await this.options.bridge.request<{thread:typeof source}>('thread/read',{threadId,includeTurns:false})).thread;}
      catch{throw new SentRequestError('原会话暂时无法读取，请刷新后重试。','not-sent');}
      if(source?.id!==threadId)throw new SentRequestError('原会话身份未确认，请刷新后重试。','not-sent');
      if(source.status?.type==='active')throw new SentRequestError('原会话正在执行，请等待当前回合结束后创建分支。','not-sent');
      let response:{thread:{id:string;forkedFromId?:string|null;cwd:string;projectId?:string|null};cwd?:string};
      try{response=await this.options.bridge.request('thread/fork',{threadId,ephemeral:false,excludeTurns:true});}
      catch(error){
        if(error instanceof CodexRpcError&&error.code===-32601)throw Object.assign(new CodexRpcError(error.code,'此主机的 Codex 尚不支持会话分支，请更新后重试。'),{status:501});
        throw error;
      }
      const id=z.string().uuid().parse(response.thread?.id);
      if(id===threadId||response.thread.forkedFromId!==threadId)throw failure('分支结果尚未确认，请刷新会话列表核对。',502);
      const cwd=pathSchema.parse(response.cwd??response.thread.cwd);
      const title=((source.name||source.preview||'会话').trim().slice(0,190)+' · 分支');
      const result:ForkedSession={id,forkedFromId:threadId,cwd,projectId:response.thread.projectId??null,title};
      // Save the new identity before naming it; a lost naming response must not fork again.
      this.db.prepare("UPDATE creations SET state='done',result=? WHERE id=?").run(JSON.stringify(result),input.requestId);
      try{await this.options.bridge.request('thread/name/set',{threadId:id,name:title});}
      catch{result.warning='分支已创建，名称暂未同步。';}
      return result;
    }));
    const workspace=this.options.workspace;
    if(workspace&&result.projectId&&!this.mirror(()=>workspace.projectForNative(result.projectId!))){
      try{
        const response=await this.options.bridge.request<{project:unknown}>('project/read',{projectId:result.projectId});
        const project=nativeProject.parse(response.project);
        if(project.id===result.projectId)this.mirror(()=>workspace.importProject(`codex:${project.id}`,project.name,project.roots.map(root=>root.path),project.id));
      }catch{} // The durable native receipt remains usable while its App mapping recovers.
    }
    return this.recordSession({...input,title:result.title},result)?result:{...result,warning:[result.warning,'分支已创建，App 记录暂未同步；原创建回执已保留。'].filter(Boolean).join(' ')};
  }
  async createSession(value:CreateSessionInput,options?:{inferenceSource?:'owner-brain'|'group-pool';settings?:SessionCreationSettings;collaborationSession?:true}):Promise<CreatedSession>{
    const input=sessionSchema.parse(value);
    const settings=options?.settings,source=options?.inferenceSource?{inferenceSource:options.inferenceSource,...options.collaborationSession?{collaborationSession:true as const}:{}}:undefined;
    const collaboration=source?.collaborationSession||!!input.projectId&&this.options.workspace?.projectForNative(input.projectId)?.collaboration;
    if(collaboration&&source?.inferenceSource==='group-pool')throw failure('协作项目的会话需要使用本人的主机额度。');
    const route=collaboration?{inferenceSource:'owner-brain' as const,collaborationSession:true as const}:source?{...source,deviceSelection:true as const}:undefined;
    const result=await this.once('session',input.requestId,{...input,...source?{inferenceSource:source.inferenceSource}:{},...settings?{settings}:{}},async()=>{
      let path=input.cwd,ownProjectId:string|undefined;
      if(input.projectId){
        const response=await this.options.bridge.request<{project:unknown}>('project/read',{projectId:input.projectId}).catch(()=>{throw new SentRequestError('项目暂时无法读取，请稍后重试。','not-sent');});
        const project=nativeProject.parse(response.project);
        if(project.id!==input.projectId)throw failure('项目已变化，请重新选择。',400);
        if(path&&!project.roots.some(root=>root.path===path))throw failure('工作目录不属于所选项目。',400);
        path=path??project.roots[0]?.path;
        ownProjectId=this.mirror(()=>this.options.workspace?.importProject(`codex:${project.id}`,project.name,project.roots.map(root=>root.path),project.id).id);
      }
      if(!path)throw failure('请先为项目选择工作目录。',400);
      const cwd=await this.directory(path);
      const workspace=this.options.workspace;
      if(workspace&&!ownProjectId&&!input.projectId)ownProjectId=this.mirror(()=>workspace.importProject(`cwd:${cwd}`,cwd.split(/[\\/]/).filter(Boolean).at(-1)||'未分组项目',[cwd]).id);
      const projectId=ownProjectId;
      const draft=workspace&&projectId?this.mirror(()=>workspace.createSessionDraft(input.requestId,projectId,input.title||'新会话',cwd,source?'native':undefined,settings)):undefined;
      const defaults=readCodexSessionDefaults(this.options.dataDir);
      const model=settings?.model??defaults?.model,effort=settings?.effort??defaults?.effort;
      const profile=settings?.permissionMode??defaults?.permissionMode,mode=this.options.newSessionPermissionMode;
      const permissions=profile?nativeCodexPermissionParams(profile):mode?{...serverThreadPermissions(mode),approvalsReviewer:'user'}:{};
      const project=projectId&&workspace?.getProject(projectId);
      const ordinary=project&&!project.collaboration&&!collaboration;
      const options=ordinary?{...route,ordinaryWorkspaceSession:true as const}:route;
      const saveSettings=!!(model||profile||mode);
      // Thread-scoped, read-only vocabulary for personal sessions only. Never
      // attach the privileged Session MCP or replace other configured servers.
      const guide=ordinary&&source?.inferenceSource!=='group-pool'&&this.options.guideEntry;
      const config={...model?{model_reasoning_effort:effort}:{},...guide?codexGuideConfig(guide):{}};
      const response=await this.options.bridge.request<{thread:{id:string}}>('thread/start',{
        cwd,...input.projectId?{projectId:input.projectId}:{},ephemeral:false,serviceName:'mac-butler',
        ...(model?{model,allowProviderModelFallback:false}:{}),...(model||guide?{config}:{}),
        ...permissions,
      },options);
      const id=z.string().uuid().parse(response.thread?.id);
      // A workspace draft can be renamed while the desktop is disconnected.
      const result:CreatedSession={id,cwd,projectId:input.projectId??null,title:draft?.title||input.title||'新会话'};
      // Record the identity before either follow-up. A crash must not create a
      // second thread or leave a receipt claiming its settings were saved.
      const unconfirmed='会话已创建，初始设置的保存结果待确认。请在会话设置中核对。';
      this.db.prepare("UPDATE creations SET state='done',result=? WHERE id=?")
        .run(JSON.stringify(saveSettings?{...result,warning:unconfirmed}:result),input.requestId);
      if(input.title||saveSettings){
        try{await this.options.bridge.request('thread/name/set',{threadId:id,name:result.title});}
        catch{return {...result,warning:saveSettings?'会话已创建，名称和初始设置尚未确认。请在会话设置中核对。':'会话已创建，名称暂未同步。'};}
      }
      if(saveSettings){
        // Naming materializes the empty native thread. Only then can a
        // settings update persist the effective policy without starting a turn.
        const permissionUpdate=profile?nativeCodexPermissionParams(profile):mode?{approvalPolicy:serverThreadPermissions(mode).approvalPolicy}:{};
        try{
          await this.options.bridge.request('thread/settings/update',{
            threadId:id,...(model?{model,effort}:{}),...permissionUpdate,
          });
        }catch{return {...result,warning:unconfirmed};}
      }
      return result;
    });
    // This also repairs a cached creation receipt without starting another native thread.
    return this.recordSession(input,result,source?'native':undefined,settings)?result:{...result,warning:[result.warning,'会话已创建，App 记录暂未同步；原创建回执已保留。'].filter(Boolean).join(' ')};
  }
}
export function codexWorkspaceRoutes(service?:CodexWorkspaceService){
 const router=Router(),handlers=createCodexWorkspaceHandlers(service);
 bindRemoteHttp(router,createRemoteDispatcher(handlers),(_req,res)=>({accessMode:res.locals.accessMode??'local',csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}}),CODEX_CONTRACTS.filter(contract=>Object.hasOwn(handlers,contract.operation)),'/api/apps/codex');
 return router;
}
