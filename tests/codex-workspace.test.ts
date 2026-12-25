import {mkdtemp,mkdir,rm,realpath,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {afterEach,it,expect,vi} from 'vitest';
import {CodexWorkspaceService} from '../src/server/codex-workspace';
import {CodexRpcError,SentRequestError} from '../src/server/codex-bridge';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {secureDirectory} from '../src/shared/private-files.mjs';
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{vi.restoreAllMocks();for(const cleanup of cleanups.splice(0))await cleanup();});
async function fixture(){
 const root=await realpath(await mkdtemp(join(tmpdir(),'butler-workspace-')));secureDirectory(root);const cwd=join(root,'project');await mkdir(cwd);
 const calls:Array<{method:string;params:any}>=[];let project={id:'p',name:'已有项目',roots:[{path:cwd}]};
 let failStart=false;let started=0;
 const bridge={status:async()=>({state:'ready',canSend:true}),request:async(method:string,params:any)=>{
  calls.push({method,params});
  if(method==='project/list')return {data:[project],nextCursor:null};
  if(method==='project/read'){if(params.projectId!==project.id)throw new CodexRpcError(-32602,`project not found: ${params.projectId}`);return {project};}
  if(method==='project/create'){project={id:'new-p',name:params.name,roots:params.roots};return {project};}
  if(method==='thread/start'){started++;if(failStart)throw new SentRequestError('lost response','unknown');return {thread:{id:'11111111-1111-4111-8111-111111111111'}};}
  if(method==='thread/name/set')return {};
  throw Error(method);
 }};
 const workspace=new WorkspaceStore(join(root,'workspace.sqlite'));
 const changed=vi.fn();
 const service=new CodexWorkspaceService({dataDir:root,bridge:bridge as any,home:root,workspace,onChange:changed});
 cleanups.push(async()=>{service.close();workspace.close();await rm(root,{recursive:true,force:true});});
 return {service,workspace,calls,cwd,root,bridge,changed,unknown:()=>{failStart=true;},started:()=>started};
}
it('creates a native project with an explicit local directory and persistent idempotency',async()=>{
 const f=await fixture(),input={requestId:randomUUID(),name:'新项目',path:join(f.root,'new'),createDirectory:true};
 const first=await f.service.createProject(input),again=await f.service.createProject(input);
 expect(first).toEqual(again);expect(first).toMatchObject({id:'new-p',name:'新项目',roots:[{path:input.path}]});
 expect(f.calls.filter(c=>c.method==='project/create')).toEqual([{method:'project/create',params:{name:input.name,roots:[{path:input.path}],idempotencyKey:input.requestId}}]);
 const reopened=new CodexWorkspaceService({dataDir:f.root,bridge:f.bridge as any,home:f.root});
 try{expect(await reopened.createProject(input)).toEqual(first);}finally{reopened.close();}
 await expect(f.service.createProject({...input,name:'不同参数'})).rejects.toMatchObject({status:409});
});
it('creates one real session in the chosen project without sending a task or changing permissions',async()=>{
 const f=await fixture(),input={requestId:randomUUID(),projectId:'p',title:'新讨论'};
 const request=vi.spyOn(f.bridge,'request');
 const [first,second]=await Promise.all([f.service.createSession(input),f.service.createSession(input)]);
 expect(request).toHaveBeenCalledWith('thread/start',expect.anything(),{ordinaryWorkspaceSession:true});
 expect(first).toEqual(second);expect(first).toMatchObject({id:'11111111-1111-4111-8111-111111111111',projectId:'p',cwd:f.cwd,title:'新讨论'});
 expect(f.started()).toBe(1);
 expect(f.calls.find(c=>c.method==='thread/start')?.params).toEqual({cwd:f.cwd,projectId:'p',ephemeral:false,serviceName:'mac-butler'});
 expect(f.calls.some(c=>c.method==='turn/start'||c.method==='thread/queue/add')).toBe(false);
 expect(f.workspace.settings(first.id)).toMatchObject({title:'新讨论',agent:'codex'});
 expect(f.workspace.settings(first.id).projectId).toBe(f.workspace.projectForNative('p')?.id);
});
it('creates an owner-configured full-access thread once, without sending a turn',async()=>{
 const f=await fixture();
 const {readNewSessionPermissionMode}=await import('../src/server/codex-permissions');
 expect(readNewSessionPermissionMode(f.root)).toBeUndefined();
 await writeFile(join(f.root,'session-defaults.json'),JSON.stringify({permissionMode:'full-access'}));
 const newSessionPermissionMode=readNewSessionPermissionMode(f.root);
 const configured=new CodexWorkspaceService({dataDir:f.root,bridge:f.bridge as any,newSessionPermissionMode});
 try{
  const input={requestId:randomUUID(),projectId:'p',title:'新会话'};
  const first=await configured.createSession(input);
  expect(await configured.createSession(input)).toEqual(first);
  expect(f.calls.filter(c=>c.method==='thread/start').map(c=>c.params)).toEqual([
   {cwd:f.cwd,projectId:'p',ephemeral:false,serviceName:'mac-butler',sandbox:'danger-full-access',approvalPolicy:'never',approvalsReviewer:'user'}
  ]);
  expect(f.calls.some(c=>c.method==='turn/start')).toBe(false);
 }finally{configured.close();}
});
it('does not create another session after a lost creation response',async()=>{
 const f=await fixture();f.unknown();const input={requestId:randomUUID(),projectId:'p'};
 await expect(f.service.createSession(input)).rejects.toThrow();
 await expect(f.service.createSession(input)).rejects.toMatchObject({status:409});expect(f.started()).toBe(1);
});
it('allows only the explicit project identity correction on a retryable receipt, with all other inputs unchanged',async()=>{
 const f=await fixture(),input={requestId:randomUUID(),projectId:'legacy',title:'测试'};
 f.workspace.importProject('codex:legacy','已有项目',[f.cwd],'legacy');
 await expect(f.service.createSession(input)).rejects.toMatchObject({delivery:'not-sent'});
 // A matching name and directory alone do not prove these are the same project.
 f.workspace.importProject('codex:p','已有项目',[f.cwd],'p');
 await expect(f.service.createSession({...input,projectId:'p'})).rejects.toMatchObject({status:409});
 f.workspace.importSidebar({sections:[{projects:[{id:'legacy',nativeProjectId:'p',source:'codex-project',name:'已有项目',rootPaths:[f.cwd],threads:[]}],threads:[]}]} as any);
 await expect(f.service.createSession({...input,projectId:'p',title:'不同任务'})).rejects.toMatchObject({status:409});
 await expect(f.service.createSession({...input,projectId:'p',cwd:f.cwd})).rejects.toMatchObject({status:409});
 expect(f.started()).toBe(0);
 const corrected={...input,projectId:'p'};
 const [created,concurrent]=await Promise.all([f.service.createSession(corrected),f.service.createSession(corrected)]);
 expect(created).toMatchObject({projectId:'p',cwd:f.cwd});expect(concurrent.id).toBe(created.id);expect(f.started()).toBe(1);
 const reopened=new CodexWorkspaceService({dataDir:f.root,bridge:f.bridge as any,workspace:f.workspace,home:f.root});
 try{expect((await reopened.createSession(corrected)).id).toBe(created.id);}finally{reopened.close();}
 expect(f.started()).toBe(1);
});
it('validates native project identity and local folder before creating a session',async()=>{
 const f=await fixture();await expect(f.service.createSession({requestId:randomUUID(),projectId:'other'})).rejects.toThrow();
 await expect(f.service.createProject({requestId:randomUUID(),name:'x',path:'relative',createDirectory:true})).rejects.toThrow();
 expect(f.started()).toBe(0);expect(f.calls.some(c=>c.method==='project/create')).toBe(false);
});
it('rechecks durable creation after a slow connection probe so overlapping calls cannot create twice',async()=>{
 const f=await fixture();let probes=0,release!:()=>void;
 f.bridge.status=async()=>{if(++probes===2)await new Promise<void>(resolve=>{release=resolve;});return {state:'ready',canSend:true};};
 const input={requestId:randomUUID(),cwd:f.cwd};
 const first=f.service.createSession(input),second=f.service.createSession(input);
 const a=await first;release();expect(await second).toEqual(a);expect(f.started()).toBe(1);
});

it('retains native project reads when the App mirror is unavailable',async()=>{
 const f=await fixture();vi.spyOn(f.workspace,'importProject').mockImplementation(()=>{throw Error('mirror unavailable');});
 await expect(f.service.projects()).resolves.toMatchObject({projects:[{id:'p',name:'已有项目'}]});
});
it('lists native project candidates without silently enrolling them in App',async()=>{
 const f=await fixture();await f.service.projects();
 expect(f.workspace.directory().projects).toEqual([]);expect(f.workspace.directory().sessions).toEqual([]);
});
it('finishes native naming and notification despite a failed mapping bind, then repairs the same receipt on retry',async()=>{
 const f=await fixture(),input={requestId:randomUUID(),projectId:'p',title:'保留会话名称'};
 const bind=vi.spyOn(f.workspace,'bindSession').mockImplementation(()=>{throw Error('mirror unavailable');});
 const created=await f.service.createSession(input);
 expect(created.warning).toContain('同步');
 expect(f.calls.filter(call=>call.method==='thread/name/set')).toEqual([{method:'thread/name/set',params:{threadId:created.id,name:input.title}}]);
 expect(f.changed).toHaveBeenCalled();
 bind.mockRestore();const recovered=await f.service.createSession(input);
 expect(recovered.id).toBe(created.id);expect(recovered.warning).toBeUndefined();expect(f.started()).toBe(1);
 expect(f.workspace.settings(created.id).title).toBe(input.title);
});

async function forkFixture(){
 const f=await fixture(),source=randomUUID(),id=randomUUID(),original=f.bridge.request;
 let failFork=false,failName=false,active=false,mismatch=false,unsupported=false;
 f.bridge.request=async(method,params)=>{
  if(method==='thread/read'){f.calls.push({method,params});return {thread:{id:mismatch?id:source,name:'原讨论',status:{type:active?'active':'idle'}}} as any;}
  if(method==='thread/fork'){f.calls.push({method,params});if(unsupported)throw new CodexRpcError(-32601,'method not found');if(failFork)throw new SentRequestError('response lost','unknown');return {thread:{id,forkedFromId:source,cwd:f.cwd,projectId:'p'}} as any;}
  if(method==='thread/name/set'&&failName){f.calls.push({method,params});throw new SentRequestError('rename lost','unknown');}
  return original(method,params);
 };
 return {...f,source,id,failFork:()=>{failFork=true;},failName:()=>{failName=true;},active:(v:boolean)=>{active=v;},mismatch:()=>{mismatch=true;},unsupported:()=>{unsupported=true;}};
}
it('forks native history once without sending messages, overriding permissions, or loading full history',async()=>{
 const f=await forkFixture(),input={requestId:randomUUID()};
 const [a,b]=await Promise.all([f.service.forkSession(f.source,input),f.service.forkSession(f.source,input)]);
 expect(a).toEqual(b);expect(a).toMatchObject({id:f.id,forkedFromId:f.source,cwd:f.cwd,title:'原讨论 · 分支',projectId:'p'});
 expect(f.calls.filter(c=>c.method==='thread/fork')).toEqual([{method:'thread/fork',params:{threadId:f.source,ephemeral:false,excludeTurns:true}}]);
 expect(f.calls.find(c=>c.method==='thread/read')?.params).toEqual({threadId:f.source,includeTurns:false});
 expect(f.calls.some(c=>['turn/start','thread/start','thread/queue/add'].includes(c.method))).toBe(false);
 await expect(f.service.forkSession(randomUUID(),input)).rejects.toMatchObject({status:409});
});
it('does not fork twice after an unknown response, including after service restart',async()=>{
 const f=await forkFixture(),input={requestId:randomUUID()};f.failFork();
 await expect(f.service.forkSession(f.source,input)).rejects.toMatchObject({delivery:'unknown'});
 const reopened=new CodexWorkspaceService({dataDir:f.root,bridge:f.bridge as any});
 try{await expect(reopened.forkSession(f.source,input)).rejects.toMatchObject({status:409});}finally{reopened.close();}
 expect(f.calls.filter(c=>c.method==='thread/fork')).toHaveLength(1);
});
it('retains the new fork identity when naming fails and replays it after restart',async()=>{
 const f=await forkFixture(),input={requestId:randomUUID()};f.failName();
 const created=await f.service.forkSession(f.source,input);expect(created.warning).toContain('分支已创建');
 const reopened=new CodexWorkspaceService({dataDir:f.root,bridge:f.bridge as any});
 try{expect(await reopened.forkSession(f.source,input)).toEqual(created);}finally{reopened.close();}
 expect(f.calls.filter(c=>c.method==='thread/fork')).toHaveLength(1);
});
it('refuses an active or mismatched source before forking and permits retry after it becomes idle',async()=>{
 const f=await forkFixture(),input={requestId:randomUUID()};f.active(true);
 await expect(f.service.forkSession(f.source,input)).rejects.toThrow('正在执行');expect(f.calls.some(c=>c.method==='thread/fork')).toBe(false);
 f.active(false);expect((await f.service.forkSession(f.source,input)).id).toBe(f.id);
 f.mismatch();await expect(f.service.forkSession(f.source,{requestId:randomUUID()})).rejects.toThrow('身份未确认');
 expect(f.calls.filter(c=>c.method==='thread/fork')).toHaveLength(1);
});
it('reports an older native host without a fork method explicitly',async()=>{
 const f=await forkFixture();f.unsupported();
 await expect(f.service.forkSession(f.source,{requestId:randomUUID()})).rejects.toMatchObject({status:501});
});

async function managedFixture(){
 const f=await fixture(),id=randomUUID();let name='Original',deleted=false,active=false,lost=false;
 f.bridge.request=async(method,params)=>{
  f.calls.push({method,params});
  if(method==='thread/read'){if(deleted)throw new CodexRpcError(-32600,'not found');return {thread:{id,name,status:{type:active?'active':'idle'}}} as any;}
  if(method==='thread/name/set'){name=params.name;return {} as any;}
  if(method==='thread/delete'){deleted=true;if(lost)throw new SentRequestError('lost','unknown');return {} as any;}
  throw Error(method);
 };
 return {...f,id,active:(v:boolean)=>{active=v;},lose:()=>{lost=true;},name:()=>name,deleted:()=>deleted};
}
it('renames the exact native session, verifies the title and reuses a durable request receipt',async()=>{
 const f=await managedFixture(),input={requestId:randomUUID(),title:'  新名称  '};
 const [a,b]=await Promise.all([f.service.renameSession(f.id,input),f.service.renameSession(f.id,input)]);
 expect(a).toEqual(b);expect(a).toEqual({threadId:f.id,status:'renamed',title:'新名称'});expect(f.name()).toBe('新名称');
 expect(f.calls.filter(c=>c.method==='thread/name/set')).toEqual([{method:'thread/name/set',params:{threadId:f.id,name:'新名称'}}]);
 await expect(f.service.renameSession(randomUUID(),input)).rejects.toMatchObject({status:409});
 for(const title of ['', 'x\ncommand','x'.repeat(201)])await expect(f.service.renameSession(f.id,{requestId:randomUUID(),title})).rejects.toThrow();
});
it('requires explicit confirmation, refuses active deletion and deletes only the specified native session once',async()=>{
 const f=await managedFixture(),input={requestId:randomUUID(),confirmed:true as const};
 await expect(f.service.deleteSession(f.id,{requestId:randomUUID()} as any)).rejects.toThrow();expect(f.deleted()).toBe(false);
 f.active(true);await expect(f.service.deleteSession(f.id,input)).rejects.toThrow('正在执行');expect(f.deleted()).toBe(false);
 f.active(false);const [a,b]=await Promise.all([f.service.deleteSession(f.id,input),f.service.deleteSession(f.id,input)]);
 expect(a).toEqual(b);expect(a).toEqual({threadId:f.id,status:'deleted'});expect(f.calls.filter(c=>c.method==='thread/delete')).toEqual([{method:'thread/delete',params:{threadId:f.id}}]);
 const reopened=new CodexWorkspaceService({dataDir:f.root,bridge:f.bridge as any});try{expect(await reopened.deleteSession(f.id,input)).toEqual(a);}finally{reopened.close();}
});
it('does not replay a deletion when the native response is lost',async()=>{
 const f=await managedFixture(),input={requestId:randomUUID(),confirmed:true as const};f.lose();
 await expect(f.service.deleteSession(f.id,input)).rejects.toMatchObject({delivery:'unknown'});
 await expect(f.service.deleteSession(f.id,input)).rejects.toMatchObject({status:409});expect(f.calls.filter(c=>c.method==='thread/delete')).toHaveLength(1);
});
it('serializes conflicting operations on the same session and rejects a rename with a mismatched readback',async()=>{
 const f=await managedFixture();let finish!:()=>void;const request=f.bridge.request;
 f.bridge.request=async(method,params)=>{if(method==='thread/name/set')await new Promise<void>(r=>{finish=r;});return request(method,params);};
 const rename=f.service.renameSession(f.id,{requestId:randomUUID(),title:'updated'});
 while(!finish)await new Promise(r=>setTimeout(r,0));
 await expect(f.service.deleteSession(f.id,{requestId:randomUUID(),confirmed:true})).rejects.toThrow('其他操作');finish();await rename;expect(f.deleted()).toBe(false);
 f.bridge.request=async(method,params)=>method==='thread/read'?{thread:{id:randomUUID(),name:'wrong'}} as any:request(method,params);
 await expect(f.service.renameSession(f.id,{requestId:randomUUID(),title:'next'})).rejects.toMatchObject({status:502});
});

it('mirrors native fork identity in the App workspace and repairs a failed bind without forking again',async()=>{
 const f=await forkFixture(),input={requestId:randomUUID()};
 const bind=vi.spyOn(f.workspace,'bindSession').mockImplementation(()=>{throw Error('mirror unavailable');});
 const first=await f.service.forkSession(f.source,input);expect(first.warning).toContain('App');
 bind.mockRestore();const replay=await f.service.forkSession(f.source,input);
 expect(replay.warning).toBeUndefined();expect(f.workspace.settings(replay.id)).toMatchObject({title:'原讨论 · 分支'});
 expect(f.workspace.settings(replay.id).projectId).toBe(f.workspace.projectForNative('p')?.id);
 expect(f.calls.filter(call=>call.method==='thread/fork')).toHaveLength(1);
});

it('mirrors native rename and deletion into App rows, including a cached deletion receipt',async()=>{
 const f=await managedFixture();
 const project=f.workspace.importProject('codex:p','project',[f.cwd],'p');
 const row=f.workspace.createSessionDraft(randomUUID(),project.id,'Original',f.cwd);f.workspace.bindSession(row.id,f.id);
 await f.service.renameSession(f.id,{requestId:randomUUID(),title:'新的名称'});
 expect(f.workspace.settings(f.id).title).toBe('新的名称');
 const input={requestId:randomUUID(),confirmed:true as const};
 const remove=vi.spyOn(f.workspace,'deleteNativeSession').mockImplementation(()=>{throw Error('mirror unavailable');});
 await f.service.deleteSession(f.id,input);remove.mockRestore();await f.service.deleteSession(f.id,input);
 expect(f.workspace.getSession(row.id)).toBeNull();expect(f.calls.filter(call=>call.method==='thread/delete')).toHaveLength(1);
});

it('does not roll back a later App title when an older native rename receipt is replayed',async()=>{
 const f=await managedFixture(),project=f.workspace.importProject('codex:p','project',[f.cwd],'p');
 const row=f.workspace.createSessionDraft(randomUUID(),project.id,'Original',f.cwd);f.workspace.bindSession(row.id,f.id);
 const first={requestId:randomUUID(),title:'first'};
 await f.service.renameSession(f.id,first);
 await f.service.renameSession(f.id,{requestId:randomUUID(),title:'second'});
 await f.service.renameSession(f.id,first);
 expect(f.name()).toBe('second');expect(f.workspace.settings(f.id).title).toBe('second');
 expect(f.calls.filter(call=>call.method==='thread/name/set')).toHaveLength(2);
});

it('passes the collaboration creation scope to the bridge and preserves the existing owner-only creation receipt',async()=>{
 const f=await fixture(),start=vi.spyOn(f.bridge,'request'),input={requestId:randomUUID(),projectId:'p',title:'房间'};
 const first=await f.service.createSession(input,{inferenceSource:'owner-brain',collaborationSession:true});
 const call=start.mock.calls.find(([method])=>method==='thread/start') as unknown[];
 expect(call[2]).toEqual({inferenceSource:'owner-brain',collaborationSession:true});
 expect((await f.service.createSession(input,{inferenceSource:'owner-brain'})).id).toBe(first.id);
 expect(f.started()).toBe(1);
});

it('resolves a native workspace creation from the original collaboration project even without a room entry hint',async()=>{
 const f=await fixture(),project=f.workspace.createProjectDraft(randomUUID(),'协作项目',[f.cwd],true);
 f.workspace.publishProject(project.id);f.workspace.bindProject(project.id,'p');
 const start=vi.spyOn(f.bridge,'request'),input={requestId:randomUUID(),projectId:'p',title:'办公区入口'};
 await f.service.createSession(input);
 const call=start.mock.calls.find(([method])=>method==='thread/start') as unknown[];
 expect(call[2]).toEqual({inferenceSource:'owner-brain',collaborationSession:true});
});

it('offers only the bundled read-only guide on new personal workspaces without overriding instructions, permissions or model settings',async()=>{
 const f=await fixture();
 const service=new CodexWorkspaceService({dataDir:f.root,home:f.root,workspace:f.workspace,bridge:f.bridge as any,
  guideEntry:join(f.root,'guide-stdio.js')});
 try{
  const input={requestId:randomUUID(),projectId:'p',title:'示例'};
  await service.createSession(input,{settings:{model:'test',effort:'low',permissionMode:'read-only'}});
  const start=f.calls.find(c=>c.method==='thread/start')!.params;
  expect(start.config).toMatchObject({model_reasoning_effort:'low','mcp_servers.cloustra_guide.command':process.execPath,
   'mcp_servers.cloustra_guide.args':[join(f.root,'guide-stdio.js')],'mcp_servers.cloustra_guide.required':false,
   'mcp_servers.cloustra_guide.enabled_tools':['cloustra_help'],
   'mcp_servers.cloustra_guide.omit_tools_from':['deferred','code_mode']});
  expect(start).not.toHaveProperty('developerInstructions');
  expect(start).not.toHaveProperty('baseInstructions');
  expect(JSON.stringify(start.config)).not.toContain('credential');
  await service.createSession({...input,requestId:randomUUID()},{collaborationSession:true,inferenceSource:'owner-brain'});
  expect(JSON.stringify(f.calls.filter(c=>c.method==='thread/start')[1].params)).not.toContain('cloustra_guide');
  await service.createSession({...input,requestId:randomUUID()},{inferenceSource:'group-pool'});
  expect(JSON.stringify(f.calls.filter(c=>c.method==='thread/start')[2].params)).not.toContain('cloustra_guide');
 }finally{service.close();}
});
