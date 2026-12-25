import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,mkdirSync,rmSync,realpathSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {CodexWorkspaceService} from '../src/server/codex-workspace';
import {HostAntigravity} from '../src/server/antigravity-runtime';
import {AppWorkspaceService} from '../src/server/app-workspace-service';
import {createAgentWorkspaceHandlers} from '../src/server/agent-workspace-routes';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {matchRemoteCall} from '../src/shared/remote/registry';
import type {DesktopRuntime} from '../src/server/desktop-runtime';
import {CodexRpcError,SentRequestError} from '../src/server/codex-bridge';
import type {SessionDetail} from '../src/shared/types';
import {workspaceDirectoryPage} from '../src/server/workspace-display';
const close:Array<()=>void>=[];afterEach(()=>close.splice(0).forEach(fn=>fn()));
function fixture(){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'app-lifecycle-'))),cwd=join(root,'project');mkdirSync(cwd);
 const store=new WorkspaceStore(join(root,'workspace.sqlite'));let online=false,starts=0,unknown=false;
 let project={id:'np',name:'论文',roots:[{path:cwd}]};const nativeId=randomUUID();
 const startParams:unknown[]=[],names:string[]=[];
 const native=new CodexWorkspaceService({dataDir:root,workspace:store,creationModels:async()=>[{id:'a',model:'a',displayName:'Model A',description:'',defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low',description:''}]}],bridge:{status:async()=>({state:online?'ready':'unavailable',canSend:online,reason:'offline'}),request:async(method:string,params:any)=>{
  if(method==='permissionProfile/list'&&params.cwd===cwd)return {data:[{id:':read-only',allowed:true},{id:':danger-full-access',allowed:false}]};
  if(method==='project/create'){project={...project,name:params.name,roots:params.roots};return {project};}
  if(method==='project/read'){if(params.projectId!==project.id)throw new CodexRpcError(-32602,`project not found: ${params.projectId}`);return {project};}
  if(method==='thread/start'){starts++;startParams.push(params);if(unknown)throw new SentRequestError('lost receipt','unknown');return {thread:{id:nativeId}};}
  if(method==='thread/name/set'){names.push(params.name);return {};}
  throw Error(method);
 }} as any});
 const detail:SessionDetail={session:{id:nativeId,provider:'codex',title:'讨论',cwd,model:'gpt',updatedAt:new Date().toISOString(),archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:true,interrupt:true}},items:[{id:'1',role:'assistant',kind:'agentMessage',text:'保留的回复',timestamp:'2026-10-18T01:00:00Z'}],coverage:'partial',coverageNote:'部分历史',totalItems:10,observedAt:'2026-10-18T01:00:00Z',usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'test',note:''}};
 const options={store,native,home:root,read:async()=>{if(!online)throw Error('source offline');return structuredClone(detail);},readSidebar:async()=>{if(!online)throw Error('offline');return {sections:[]} as any;}};
 const service=new AppWorkspaceService(options);
 close.push(()=>{native.close();store.close();rmSync(root,{recursive:true,force:true});});
 return {root,cwd,store,service,options,detail,nativeId,startParams,names,projectId:(id:string)=>{project.id=id;},online:()=>{online=true;},offline:()=>{online=false;},unknown:()=>{unknown=true;},starts:()=>starts};
}
it('validates project choices before saving, then binds the same selected model, effort and permission after reconnect',async()=>{
 const f=fixture();f.online();
 writeFileSync(join(f.root,'codex-session-defaults.json'),JSON.stringify({model:'host-model',effort:'high',permissionMode:'workspace'}),{mode:0o600});
 const project=await f.service.createProject({requestId:randomUUID(),name:'论文',path:f.cwd,createDirectory:false});
 const settings={model:'a',effort:'low',permissionMode:'read-only' as const},input={requestId:randomUUID(),projectId:project.id,title:'新讨论',settings};
 const options=await f.service.sessionOptions(project.id);
 expect(options.defaults).toMatchObject({model:'host-model',permissionMode:'workspace'});
 expect(options.permissions.map(p=>p.id)).toEqual(['read-only']);
 for(const invalid of [{...settings,effort:'high'},{...settings,permissionMode:'full-access'},{...settings,model:'missing'}]){
  await expect(f.service.createSession({...input,settings:invalid})).rejects.toMatchObject({status:400});
 }
 expect(f.store.sessionCreatedBy(input.requestId)).toBeNull();
 vi.spyOn(f.options.native,'createSession').mockRejectedValueOnce(new SentRequestError('offline','not-sent'));
 const pending=await f.service.createSession(input);expect(pending.connected).toBe(false);
 const reopened=new WorkspaceStore(join(f.root,'workspace.sqlite'));
 try{
  const restarted=new AppWorkspaceService({...f.options,store:reopened});
  expect((await restarted.connect(pending.session.id)).session.nativeThreadId).toBe(f.nativeId);
  expect((await restarted.createSession(input)).session.id).toBe(pending.session.id);
  await expect(restarted.createSession({...input,settings:{permissionMode:'read-only'}})).rejects.toMatchObject({status:409});
  expect(f.startParams).toEqual([expect.objectContaining({model:'a',config:{model_reasoning_effort:'low'},permissions:':read-only',approvalPolicy:'on-request',allowProviderModelFallback:false})]);
 }finally{reopened.close();}
});
it('creates App records while Codex is disconnected and binds the same IDs once connected',async()=>{
 const f=fixture(),requestId=randomUUID();
 const p=await f.service.createProject({requestId,name:'论文',path:f.cwd,createDirectory:false});
 const input={requestId:randomUUID(),projectId:p.id,title:'讨论',agent:'codex' as const};
 const first=await f.service.createSession(input);expect(first.connected).toBe(false);expect(first.session.nativeThreadId).toBeNull();
 const saved=await f.service.list();expect(saved.projects[0].id).toBe(p.id);expect(saved.sessions[0].id).toBe(first.session.id);
 f.online();const bound=await f.service.connect(first.session.id);
 expect(bound.session).toMatchObject({id:first.session.id,projectId:p.id,nativeThreadId:f.nativeId});expect(bound.connected).toBe(true);
 const restarted=new AppWorkspaceService(f.options);
 expect((await restarted.createSession(input)).session.id).toBe(first.session.id);
 await restarted.connect(first.session.id);expect(f.starts()).toBe(1);
 expect((await f.service.createProject({requestId,name:'论文',path:f.cwd,createDirectory:false})).id).toBe(p.id);
});
it('connects a retained unbound session in its original project and cwd without reviving the removed grouping or touching files',async()=>{
 const f=fixture(),p=await f.service.createProject({requestId:randomUUID(),name:'论文',path:f.cwd,createDirectory:false});
 const pending=await f.service.createSession({requestId:randomUUID(),projectId:p.id,title:'保留讨论',agent:'codex'});
 const sentinel=join(f.cwd,'keep.txt');writeFileSync(sentinel,'原始项目文件');
 expect(f.service.removeProject(p.id)).toEqual({projectId:p.id,removed:true,preservedSessions:1});
 const list=await f.service.list(),ungrouped=list.projects[0];expect(ungrouped.systemGroup).toBe('ungrouped');
 await expect(f.service.createSession({requestId:randomUUID(),projectId:ungrouped.id,title:'invalid'})).rejects.toThrow();
 f.online();const connected=await f.service.connect(pending.session.id);
 expect(connected.session.projectId).toBe(ungrouped.id);
 expect(connected.connected).toBe(true);expect(f.store.getSession(pending.session.id)).toMatchObject({projectId:p.id,cwd:f.cwd,nativeThreadId:f.nativeId});
 expect((await f.service.list()).projects).toMatchObject([{systemGroup:'ungrouped'}]);
 const detail=await f.service.read(pending.session.id);expect(detail.items[0].text).toBe('保留的回复');expect(detail.workspace?.projectId).toBe(ungrouped.id);expect(readFileSync(sentinel,'utf8')).toBe('原始项目文件');
 expect(f.service.restoreProject(p.id).removed).toBe(false);expect((await f.service.list()).projects[0].id).toBe(p.id);
});
it('retains an unbound App session after an uncertain native create and never duplicates it on retry',async()=>{
 const f=fixture();f.online();f.unknown();const p=await f.service.createProject({requestId:randomUUID(),name:'论文',path:f.cwd,createDirectory:false});
 const result=await f.service.createSession({requestId:randomUUID(),projectId:p.id,title:'讨论',agent:'codex'});
 expect(result.connected).toBe(false);expect((await f.service.list()).sessions).toHaveLength(1);
 await expect(f.service.connect(result.session.id)).rejects.toThrow();expect(f.starts()).toBe(1);
});
it('reconnects the saved App session after explicit legacy project mapping repair, including its retryable receipt',async()=>{
 const f=fixture();f.online();
 const project=f.store.importProject('codex:legacy','论文',[f.cwd],'legacy');
 const input={requestId:randomUUID(),projectId:project.id,title:'测试',agent:'codex' as const};
 const failed=await f.service.createSession(input);
 expect(failed.connected).toBe(false);expect(failed.note).toContain('项目');expect(f.starts()).toBe(0);
 f.options.readSidebar=async()=>({sections:[{projects:[{id:'legacy',nativeProjectId:'np',source:'codex-project',name:'论文',rootPaths:[f.cwd],threads:[]}],threads:[]}]} as any);
 const recovered=await f.service.connect(failed.session.id);
 expect(recovered).toMatchObject({connected:true,session:{id:failed.session.id,projectId:project.id,nativeThreadId:f.nativeId}});
 expect(f.store.getProject(project.id)?.nativeProjectId).toBe('np');
 expect((await f.service.createSession(input)).session.id).toBe(failed.session.id);
 expect((await new AppWorkspaceService(f.options).connect(failed.session.id)).session.nativeThreadId).toBe(f.nativeId);
 expect(f.starts()).toBe(1);expect(f.store.directory().sessions).toHaveLength(1);expect(f.store.directory().projects).toHaveLength(1);
});
it('never retries an uncertain native thread creation when its project mapping is repaired',async()=>{
 const f=fixture();f.online();f.unknown();f.projectId('legacy');
 const project=f.store.importProject('codex:legacy','论文',[f.cwd],'legacy');
 const failed=await f.service.createSession({requestId:randomUUID(),projectId:project.id,title:'测试',agent:'codex'});
 expect(failed.connected).toBe(false);expect(f.starts()).toBe(1);
 f.projectId('np');f.options.readSidebar=async()=>({sections:[{projects:[{id:'legacy',nativeProjectId:'np',source:'codex-project',name:'论文',rootPaths:[f.cwd],threads:[]}],threads:[]}]} as any);
 await expect(f.service.connect(failed.session.id)).rejects.toMatchObject({status:409});
 expect(f.starts()).toBe(1);expect(f.store.getSession(failed.session.id)?.nativeThreadId).toBeNull();
});
it('reads persisted conversation after the native source fails, with honest saved provenance and no executable state',async()=>{
 const f=fixture();f.online();f.store.capture(f.detail);const own=f.store.settings(f.nativeId).sessionId;
 expect((await f.service.read(own)).workspace?.source).toBe('live');f.offline();
 const saved=await f.service.read(own);expect(saved.items[0].text).toBe('保留的回复');
 expect(saved.workspace).toMatchObject({sessionId:own,source:'saved'});expect(saved.session.capabilities.send).toBe(false);
 expect(saved.nativeActivity).toBeNull();expect(saved.coverage).toBe('partial');
 expect((await f.service.list()).sessions[0].id).toBe(own);
});
it('rejects unavailable agents and unknown App identities instead of falling through to Codex',async()=>{
 const f=fixture();const p=await f.service.createProject({requestId:randomUUID(),name:'论文',path:f.cwd,createDirectory:false});
 await expect(f.service.createSession({requestId:randomUUID(),projectId:p.id,title:'讨论',agent:'zcode'})).rejects.toThrow();
 await expect(f.service.connect(randomUUID())).rejects.toMatchObject({status:404});expect(f.starts()).toBe(0);
});
it('keeps saved history when an unreadable native response reports no items',async()=>{
 const f=fixture();f.store.capture(f.detail);
 f.store.capture({...f.detail,items:[],coverage:'unknown',totalItems:null,observedAt:'2026-10-18T03:00:00Z'});
 expect(f.store.savedSnapshot(f.nativeId)?.items[0]?.text).toBe('保留的回复');
});
it('reopens previously read older pages when the native source disappears',async()=>{
 const f=fixture();f.store.capture(f.detail);const own=f.store.settings(f.nativeId).sessionId;
 let online=true;const service=new AppWorkspaceService({...f.options,readHistory:async()=>{if(!online)throw Error('offline');return {threadId:f.nativeId,items:[{id:'old',role:'user' as const,kind:'userMessage',text:'更早内容',timestamp:'2026-10-17T00:00:00Z'}],nextCursor:null,hasMore:false,observedAt:'2026-10-18T01:00:00Z'};}});
 await service.history(own,'saved-boundary',100);online=false;
 expect((await service.history(own,'saved-boundary',100)).items[0].text).toBe('更早内容');
 await expect(service.history(own,'unread-boundary',100)).rejects.toThrow();
});
it('pages every saved record under the direct envelope and retains oversized public content via an App-bound download',async()=>{
 const f=fixture();const items=Array.from({length:140},(_,i)=>({id:'saved-'+i,role:'assistant' as const,kind:'agentMessage',text:'字'.repeat(26000),timestamp:null}));
 items[70]={...items[70],text:'完整'.repeat(2*1024*1024)};
 f.store.capture({...f.detail,items,historyPage:{before:null,hasMore:false},totalItems:items.length});const own=f.store.settings(f.nativeId).sessionId;
 const detail=await f.service.read(own,200);expect(Buffer.byteLength(JSON.stringify(detail))).toBeLessThan(4*1024*1024);
 const seen=[...detail.items];let before=detail.historyPage?.before;
 while(before){const page=await f.service.history(own,before,200);expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(4*1024*1024);seen.unshift(...page.items);before=page.nextCursor;}
 expect(seen.map(item=>item.id)).toEqual(items.map(item=>item.id));expect(new Set(seen.map(i=>i.id)).size).toBe(140);
 const large=seen.find(i=>i.id==='saved-70') as any;expect(large.recordUrl).toContain('/api/workspace/sessions/'+own+'/record');
 const url=new URL(large.recordUrl,'https://fixture.test');const record=await f.service.savedRecord(own,url.searchParams.get('source')!,url.searchParams.get('revision')!);
 expect(record.items.find((i:any)=>i.id==='saved-70')?.text).toBe(items[70].text);
 expect(JSON.stringify(record)).not.toContain('imageSources');
 await expect(f.service.savedRecord(randomUUID(),url.searchParams.get('source')!,url.searchParams.get('revision')!)).rejects.toMatchObject({status:404});
 const other=f.store.importSession({...f.detail.session,id:randomUUID()});
 await expect(f.service.history(other.id,detail.historyPage!.before!,200)).rejects.toMatchObject({status:404});
 f.store.capture({...f.detail,items:[...items,{...items[0],id:'new'}],observedAt:'2099-01-01T00:00:00Z'});
 await expect(f.service.history(own,detail.historyPage!.before!,200)).rejects.toMatchObject({status:409});
});
it('bounds oversized saved display metadata with an explicit full public record link',async()=>{
 const f=fixture();f.store.capture({...f.detail,coverageNote:'元'.repeat(3*1024*1024)});const own=f.store.settings(f.nativeId).sessionId;
 const saved=await f.service.read(own);expect(Buffer.byteLength(JSON.stringify(saved))).toBeLessThan(4*1024*1024);expect(saved.workspace?.recordUrl).toContain('/record?source=snapshot');
 const url=new URL(saved.workspace!.recordUrl!,'https://fixture.test'),source=await f.service.savedRecord(own,'snapshot',url.searchParams.get('revision')!);expect('coverageNote' in source&&source.coverageNote.length).toBe(3*1024*1024);
});
it('downloads the complete catalog record for an oversized session in a removed project',async()=>{
 const f=fixture(),title='保留标题'.repeat(70000);
 const record=f.store.importSession({...f.detail.session,title});
 f.service.removeProject(record.projectId);
 const directory=workspaceDirectoryPage(await f.service.list(),{pages:'true'}),shown=directory.sessions.find(item=>item.id===record.id)!;
 expect(shown.projectId).not.toBe(record.projectId);expect(shown.recordUrl).toContain('source=catalog');
 const url=new URL(shown.recordUrl!,'https://fixture.test');
 const full=f.service.catalogRecord('session',record.id,url.searchParams.get('revision')!);
 expect(full).toMatchObject({title,projectId:shown.projectId,cwd:f.cwd});
 expect(f.store.getSession(record.id)?.projectId).toBe(record.projectId);
 f.service.restoreProject(record.projectId);
 expect(()=>f.service.catalogRecord('session',record.id,url.searchParams.get('revision')!)).toThrow('App 记录已更新');
});
it('returns UW pending counts under the App session identity without changing native binding or saved history',async()=>{
 const {CodexPendingCounts}=await import('../src/server/codex-pending-counts');
 const f=fixture();f.online();
 const p=await f.service.createProject({requestId:randomUUID(),name:'计数',path:f.cwd,createDirectory:false});
 const connected=await f.service.createSession({requestId:randomUUID(),projectId:p.id,title:'讨论',agent:'codex'});
 await f.service.read(connected.session.id);
 let now=0,waiting=true;
 const counts=new CodexPendingCounts({list:async id=>({threadId:id,items:waiting?[{id:'question',threadId:id,turnId:null,kind:'question',title:'确认',blocking:false}]:[]})},()=>now);
 const service=new AppWorkspaceService({...f.options,pendingCounts:counts});
 await counts.refresh([f.nativeId]);
 const shown=(await service.list()).sessions.find(s=>s.id===connected.session.id)!;
 expect(shown).toMatchObject({id:connected.session.id,nativeThreadId:f.nativeId,pendingInteractionCount:1});
 expect(f.store.getSession(connected.session.id)?.pendingInteractionCount).toBeUndefined();
 now+=5001;waiting=false;await counts.refresh([f.nativeId]);
 expect((await service.list()).sessions.find(s=>s.id===connected.session.id)?.pendingInteractionCount).toBe(0);
});

it('searches exact bound native history and binds continuations to query and App session identity',async()=>{
 const f=fixture();f.online();const project=await f.service.createProject({requestId:randomUUID(),name:'search',path:f.cwd,createDirectory:false});const session=(await f.service.createSession({requestId:randomUUID(),projectId:project.id,title:'search'})).session;
 const seen:any[]=[];const service=new AppWorkspaceService({...f.options,searchNative:async(id:string,input:any)=>{seen.push({id,input});return {threadId:id,hits:[{itemId:'old',turnId:'turn',role:'assistant' as const,kind:'agentMessage',timestamp:null,snippet:'target in the original history',before:input.before??null}],nextCursor:input.before?null:'native-page',scanned:200,partial:false};}});
 const first=await service.search(session.id,{query:'target',limit:100});expect(first.source).toBe('native');expect(first.hits[0].itemId).toBe('old');expect(first.nextCursor).toBeTruthy();await service.search(session.id,{query:'target',before:first.nextCursor!,limit:100});expect(seen[1]).toMatchObject({id:f.nativeId,input:{before:'native-page'}});
 await expect(service.search(session.id,{query:'other',before:first.nextCursor!})).rejects.toMatchObject({status:400});expect(seen).toHaveLength(2);expect(f.starts()).toBe(1);
});
it('searches older host-saved pages with honest partial coverage and a usable original-record locator',async()=>{
 const f=fixture();f.online();const project=await f.service.createProject({requestId:randomUUID(),name:'saved',path:f.cwd,createDirectory:false});const session=(await f.service.createSession({requestId:randomUUID(),projectId:project.id,title:'saved'})).session;
 f.store.capture(f.detail);f.store.capturePage({threadId:f.nativeId,items:[{id:'old-saved',turnId:'old-turn',role:'user',kind:'userMessage',text:'saved target history',timestamp:null}],nextCursor:null,hasMore:false,observedAt:'2026-10-17T01:00:00Z'},'old-boundary');
 const service=new AppWorkspaceService({...f.options,searchNative:async()=>{throw Object.assign(Error('native offline'),{status:503});}});let before:string|undefined;const hits:any[]=[];
 do{const page=await service.search(session.id,{query:'target',before,limit:1});expect(page.partial).toBe(true);expect(page.source).toBe('saved');hits.push(...page.hits);before=page.nextCursor??undefined;}while(before);
 expect(hits.map(hit=>hit.itemId)).toEqual(['old-saved']);const history=await service.history(session.id,hits[0].before,100);expect(history.items[0].id).toBe('old-saved');
});
it('locates original leaves in oversized saved groups and bounds expanded search continuations',async()=>{
 const f=fixture();f.online();const project=await f.service.createProject({requestId:randomUUID(),name:'saved-groups',path:f.cwd,createDirectory:false});const session=(await f.service.createSession({requestId:randomUUID(),projectId:project.id,title:'saved'})).session;
 const leaves=Array.from({length:220},(_,i)=>({id:'leaf-'+i,turnId:'old-turn',role:'assistant' as const,kind:'agentMessage',assistantPhase:'commentary' as const,text:'saved needle '+(i<15?'x'.repeat(25000):'small'),timestamp:null}));
 f.store.capturePage({threadId:f.nativeId,items:[{id:'group',role:'tool',kind:'activityGroup',text:'group',timestamp:null,activityItems:leaves}],nextCursor:null,hasMore:false,observedAt:'now'},'group-boundary');
 const service=new AppWorkspaceService({...f.options,searchNative:async()=>{throw Error('offline');}});const first=await service.search(session.id,{query:'needle',limit:200});expect(first.hits).toHaveLength(200);expect(first.scanned).toBe(200);expect(first.nextCursor).toBeTruthy();const second=await service.search(session.id,{query:'needle',limit:200,before:first.nextCursor!});expect(second.hits).toHaveLength(20);
 const hit=second.hits.find(h=>h.itemId==='leaf-0')!;expect(hit).toBeTruthy();const page=await service.history(session.id,hit.before!,100);expect(page.items.some(item=>item.id==='leaf-0'&&item.text.includes('saved needle'))).toBe(true);expect(page.items.every(item=>!item.activityItems)).toBe(true);
});

it('exposes live native activity in the directory without changing the recorded turn',async()=>{
 const f=fixture();f.online();
 f.detail.session.stateSource='persisted';f.detail.session.latestTurn={id:randomUUID(),status:'inProgress'};
 const bound=f.store.importSession(f.detail.session);
 const service=new AppWorkspaceService({...f.options,nativeActivity:{inspect:async()=>new Map([[f.nativeId,'inactive' as const]])}});
 const entry=(await service.list()).sessions.find(s=>s.id===bound.id)!;
 expect(entry).toMatchObject({nativeRunState:'inactive',summary:{latestTurn:{status:'inProgress'}}});
 expect(f.store.getSession(bound.id)?.nativeRunState).toBeUndefined();
});

it('uses the edited draft title on first native connection while keeping the original creation receipt',async()=>{
 const f=fixture(),project=await f.service.createProject({requestId:randomUUID(),name:'论文',path:f.cwd,createDirectory:false});
 const input={requestId:randomUUID(),projectId:project.id,title:'初稿'};
 const pending=await f.service.createSession(input);expect(pending.connected).toBe(false);
 await f.service.renameSession(pending.session.id,{expectedTitle:input.title,title:'终稿'});
 f.online();
 const opened=await f.service.connect(pending.session.id);
 expect(opened.session).toMatchObject({id:pending.session.id,nativeThreadId:f.nativeId,title:'终稿'});
 expect((await f.service.createSession(input)).session.title).toBe('终稿');
 expect(f.names).toEqual(['终稿']);expect(f.starts()).toBe(1);
});

it('browses folders on the host without exposing files, dot folders, symlinks or paths outside home',async()=>{
 const f=fixture();mkdirSync(join(f.cwd,'子目录'));mkdirSync(join(f.cwd,'.hidden'));
 const {symlinkSync}=await import('node:fs');
 symlinkSync(tmpdir(),join(f.cwd,'link'));
 writeFileSync(join(f.cwd,'memo.txt'),'test');
 expect(await f.service.folders('project')).toMatchObject({folders:['子目录'],path:'project'});
 for(const path of ['../','project/link','project/.hidden','/tmp','project/memo.txt'])await expect(f.service.folders(path)).rejects.toThrow();
});
it('keeps a room ZCode session separate from Codex across replays, reads and sends',async()=>{
 const f=fixture();f.online();
 const project=await f.service.createProject({requestId:randomUUID(),name:'资料',path:f.cwd,createDirectory:false});
 const send=vi.fn(async()=>{}),create=vi.fn(async()=>{});
 const resolveImages=vi.fn(async()=>['/fixture/scoped.png']);
 const service=new AppWorkspaceService({...f.options,resolveImages,zcode:{available:()=>true,create,send,list:()=>[],history:()=>({items:[],totalItems:0,coverage:'visible',coverageNote:''})}});
 const input={requestId:randomUUID(),projectId:project.id,title:'整理',agent:'zcode'};
 const {session}=await service.createSession(input);
 expect(session).toMatchObject({agent:'zcode',projectId:project.id,cwd:f.cwd,nativeThreadId:null});
 expect((await service.createSession(input)).session.id).toBe(session.id);
 expect(create).toHaveBeenCalledTimes(1);
 expect((await service.read(session.id)).session.provider).toBe('zcode');
 await service.sendManaged('zcode',session.id,{text:'hello'});
 expect(send).toHaveBeenCalledWith('sess_'+session.id,f.cwd,'hello',expect.any(Function),expect.any(Object));
 const message={text:'attachment',requestId:randomUUID(),attachmentIds:[randomUUID()]};
 await service.sendManaged('zcode',session.id,message);
 await service.sendManaged('zcode',session.id,message);
 expect(resolveImages).toHaveBeenCalledWith(session.id,message.requestId,message.attachmentIds);
 expect(send).toHaveBeenCalledTimes(2);
 expect(send).toHaveBeenLastCalledWith('sess_'+session.id,f.cwd,message.text,expect.any(Function),expect.objectContaining({images:['/fixture/scoped.png']}));
 await expect(service.sendManaged('zcode',session.id,{...message,text:'different'})).rejects.toThrow();
 const snapshot=await service.sync(session.id,100);
 expect(snapshot).toMatchObject({type:'snapshot',detail:{session:{id:session.id,provider:'zcode'}}});
 expect(f.starts()).toBe(0);
 await expect(service.createSession({...input,agent:'codex'})).rejects.toThrow();
 await expect(service.createSession({...input,requestId:randomUUID(),mode:'server'})).rejects.toThrow();
 await expect(service.createSession({...input,requestId:randomUUID(),zcodeSessionId:'sess_'+randomUUID()})).rejects.toThrow();
});

it('links only sessions in the selected folder, keeps the binding across restarts and blocks concurrent sends',async()=>{
 const f=fixture(),source='sess_'+randomUUID();
 const project=await f.service.createProject({requestId:randomUUID(),name:'项目',path:f.cwd,createDirectory:false});
 let resolve!:(ok:boolean)=>void;const promise=new Promise<boolean>(done=>{resolve=done;});const finish={promise,resolve};
 const runtime={available:()=>true,create:vi.fn(),stop:vi.fn(async()=>{}),send:vi.fn(async()=>({finished:finish.promise})),
  list:(cwd:string)=>cwd===f.cwd?[{id:source,title:'已有'}]:[],
  history:vi.fn(()=>({items:f.detail.items,totalItems:1,coverage:'visible' as const,coverageNote:''}))};
 const service=new AppWorkspaceService({...f.options,zcode:runtime});
 expect(service.linkOptions('zcode',project.id).sessions).toEqual([{id:source,title:'已有'}]);
 const request={projectId:project.id,requestId:randomUUID(),agent:'zcode',title:'已有',zcodeSessionId:source};
 const {session}=await service.createSession(request);
 // Both current and pre-registry clients must bind the same source on replay.
 const {zcodeSessionId,...generic}=request;
 expect((await service.createSession({...generic,sourceSessionId:zcodeSessionId})).session.id).toBe(session.id);
 for(const input of [{...request,sourceSessionId:source},{...generic,sourceSessionId:'../outside'},{...generic,agent:'codex',sourceSessionId:source}])
  await expect(service.createSession(input)).rejects.toThrow();
 expect(runtime.create).not.toHaveBeenCalled();
 expect(service.linkOptions('zcode',project.id).sessions).toEqual([]);
 expect(f.store.displaySession(session.id)?.desktopLinked).toBe(true);
 expect(JSON.stringify(f.store.directory())).not.toContain(source);
 await expect(service.createSession({...request,requestId:randomUUID()})).rejects.toThrow();
 const reopened=new AppWorkspaceService({...f.options,zcode:runtime});
 expect((await reopened.read(session.id)).items).toEqual(f.detail.items);
 expect(runtime.history).toHaveBeenCalledWith(source,f.cwd,100,session.id);
 await reopened.sendManaged('zcode',session.id,{text:'继续'});
 await expect(reopened.sendManaged('zcode',session.id,{text:'重复'})).rejects.toThrow();
 expect(runtime.send).toHaveBeenCalledTimes(1);
 expect((await reopened.read(session.id)).session.state).toBe('running');
 await reopened.stopManaged('zcode',session.id);
 expect(runtime.stop).toHaveBeenCalledWith(source,f.cwd);
 finish.resolve(true);
 await finish.promise;
 expect((await reopened.read(session.id)).session.state).toBe('idle');
});

it('persists the desktop id from the first prompt without changing the creation receipt or opening another session',async()=>{
 const f=fixture(),source='sess_'+randomUUID();
 const project=await f.service.createProject({requestId:randomUUID(),name:'项目',path:f.cwd,createDirectory:false});
 let finish!:(ok:boolean)=>void,notify!:(state:string)=>void;
 const finished=new Promise<boolean>(resolve=>finish=resolve),progress=vi.fn();
 const runtime={desktop:true,available:()=>true,create:vi.fn(async()=>{}),stop:vi.fn(async()=>{}),
  observe:vi.fn((_id:string,_cwd:string,changed:(state:string)=>void)=>{notify=changed;}),
  send:vi.fn(async()=>({sessionId:source,finished})),
  list:vi.fn(()=>[] as {id:string;title:string}[]),
  history:vi.fn((id:string)=>({items:id===source?f.detail.items:[],totalItems:id===source?1:0,coverage:'visible' as const,coverageNote:''}))};
 const service=new AppWorkspaceService({...f.options,zcode:runtime,onSessionChanged:progress});
 const request={requestId:randomUUID(),projectId:project.id,title:'整理',agent:'zcode'};
 const {session}=await service.createSession(request),id=session.id;
 expect(session.desktopLinked).toBeUndefined();
 expect(f.store.directory().sessions.find(row=>row.id===id)?.desktopLinked).toBeUndefined();
 expect(runtime.send).not.toHaveBeenCalled();
 await service.sendManaged('zcode',id,{text:'hello'});
 expect(runtime.send).toHaveBeenCalledWith('sess_'+id,f.cwd,'hello',expect.any(Function),expect.objectContaining({title:request.title,linked:false}));
 expect(f.store.desktopBinding(id,'zcode')).toMatchObject({id:source,linked:true,published:true});
 expect(f.store.displaySession(id)?.desktopLinked).toBe(true);
 expect(f.store.directory().sessions.find(row=>row.id===id)?.desktopLinked).toBe(true);
 expect(JSON.stringify([f.store.displaySession(id),f.store.directory()])).not.toContain(source);
 expect(runtime.observe).toHaveBeenCalledWith(source,f.cwd,expect.any(Function));
 expect((await service.read(id)).session.state).toBe('running');
 notify('needs_attention');
 expect((await service.read(id)).session).toMatchObject({state:'needs_attention',capabilities:{interrupt:true,send:false}});
 await expect(service.sendManaged('zcode',id,{text:'重复'})).rejects.toThrow();
 await service.stopManaged('zcode',id);
 expect(runtime.stop).toHaveBeenCalledWith(source,f.cwd);
 finish(true);await finished;
 const store=new WorkspaceStore(join(f.root,'workspace.sqlite'));
 try{
  const again=new AppWorkspaceService({...f.options,store,zcode:runtime,onSessionChanged:progress});
  expect((await again.createSession(request)).session.id).toBe(id);
  expect(runtime.create).toHaveBeenCalledTimes(1);
  expect((await again.read(id)).items).toEqual(f.detail.items);
  expect(runtime.history).toHaveBeenCalledWith(source,f.cwd,100,id);
  notify('running');
  expect((await again.read(id)).session).toMatchObject({state:'running',capabilities:{interrupt:true,send:false}});
  await again.stopManaged('zcode',id);
  expect(runtime.stop).toHaveBeenCalledTimes(2);
  progress.mockClear();notify('running');expect(progress).toHaveBeenCalledWith(id);
  notify('needs_attention');
  await expect(again.sendManaged('zcode',id,{text:'正在等待确认'})).rejects.toThrow();
  expect(runtime.send).toHaveBeenCalledTimes(1);
  notify('idle');
  await again.sendManaged('zcode',id,{text:'继续'});
  expect(runtime.send).toHaveBeenLastCalledWith(source,f.cwd,'继续',expect.any(Function),expect.objectContaining({linked:true}));
  runtime.list.mockReturnValue([{id:source,title:'已有'}]);
  expect(again.linkOptions('zcode',project.id).sessions).toEqual([]);
  await expect(again.createSession({...request,sourceSessionId:source,requestId:randomUUID()})).rejects.toThrow();
  again.closeDeliveries();
 }finally{store.close();}
 service.closeDeliveries();
});

it('keeps one desktop observer through first binding until the last workspace subscriber leaves',async()=>{
 const f=fixture(),project=await f.service.createProject({requestId:randomUUID(),name:'项目',path:f.cwd,createDirectory:false});
 const source='sess_'+randomUUID(),progress=vi.fn();
 const observe=vi.fn((_source:string,_cwd:string,_notify:(state:string)=>void,_signal?:AbortSignal)=>{});
 let finish!:(ok:boolean)=>void;
 const finished=new Promise<boolean>(done=>finish=done);
 const runtime={desktop:true,available:()=>true,create:vi.fn(),observe,list:()=>[],
  history:()=>({items:[],totalItems:0,coverage:'visible' as const,coverageNote:''}),
  send:vi.fn(async()=>({sessionId:source,finished}))};
 const service=new AppWorkspaceService({...f.options,zcode:runtime,onSessionChanged:progress});
 const {session:{id}}=await service.createSession({projectId:project.id,requestId:randomUUID(),agent:'zcode',title:'已有'});
 const a=new AbortController(),b=new AbortController(),next=new AbortController();
 service.watchManaged(id,a.signal);service.watchManaged(id,b.signal);
 expect(observe).not.toHaveBeenCalled();
 vi.useFakeTimers();
 try{
  await service.sendManaged('zcode',id,{text:'hello'});
  progress.mockClear();
  await vi.advanceTimersByTimeAsync(1500);
  expect(progress).toHaveBeenCalledWith(id);
  finish(true);await finished;
  progress.mockClear();
  await vi.advanceTimersByTimeAsync(3000);
  expect(progress).not.toHaveBeenCalled();
 }finally{finish(true);vi.useRealTimers();}
 await service.read(id);
 expect(observe).toHaveBeenCalledTimes(1);
 const [actual,cwd,notify,signal]=observe.mock.calls[0];
 expect([actual,cwd]).toEqual([source,f.cwd]);
 a.abort();
 expect(signal?.aborted).toBe(false);
 notify('running');
 expect((await service.read(id)).session.state).toBe('running');
 b.abort();
 expect(signal?.aborted).toBe(true);
 service.watchManaged(id,next.signal);
 expect(observe).toHaveBeenCalledTimes(2);
 progress.mockClear();notify('idle');expect(progress).not.toHaveBeenCalled();
 observe.mock.calls[1][2]('idle');
 expect(progress).toHaveBeenCalledWith(id);
 next.abort();
 expect(observe.mock.calls[1][3]?.aborted).toBe(true);
 service.closeDeliveries();
});

it('does not create a desktop conversation when an old CLI session has history',async()=>{
 const f=fixture(),project=await f.service.createProject({requestId:randomUUID(),name:'项目',path:f.cwd,createDirectory:false});
 const runtime={desktop:true,available:()=>true,create:vi.fn(),list:()=>[],history:()=>({items:f.detail.items,totalItems:1,coverage:'visible' as const,coverageNote:''}),
  send:vi.fn(async(id:string)=>({sessionId:id,finished:Promise.resolve(true)})).mockRejectedValueOnce(Object.assign(Error('old session unavailable'),{status:409}))};
 const service=new AppWorkspaceService({...f.options,zcode:runtime});
 const {session}=await service.createSession({projectId:project.id,requestId:randomUUID(),agent:'zcode',title:'已有'});
 await expect(service.sendManaged('zcode',session.id,{text:'hello'})).rejects.toThrow();
 expect(runtime.send).toHaveBeenCalledWith('sess_'+session.id,f.cwd,'hello',expect.any(Function),expect.objectContaining({linked:true}));
 expect(f.store.displaySession(session.id)?.desktopLinked).toBeUndefined();
 await service.sendManaged('zcode',session.id,{text:'resume'});
 expect(runtime.send).toHaveBeenLastCalledWith('sess_'+session.id,f.cwd,'resume',expect.any(Function),expect.objectContaining({linked:true}));
 expect(f.store.displaySession(session.id)?.desktopLinked).toBe(true);
 service.closeDeliveries();
});

it.each(['duplicate','invalid','unconfirmed'])('does not fork or adopt another room after a %s desktop creation receipt',async mode=>{
 const f=fixture(),source='sess_'+randomUUID(),other=join(f.root,'other');
 mkdirSync(other);
 const first=await f.service.createProject({requestId:randomUUID(),name:'项目',path:f.cwd,createDirectory:false});
 const second=await f.service.createProject({requestId:randomUUID(),name:'另一项目',path:other,createDirectory:false});
 const runtime={desktop:true,available:()=>true,create:vi.fn(),list:(cwd:string)=>cwd===other?[{id:source,title:'已有'}]:[],
  history:()=>({items:[],totalItems:0,coverage:'visible' as const,coverageNote:''}),
  send:vi.fn(async()=>{
   if(mode==='unconfirmed')throw Object.assign(Error('lost receipt'),{status:502,delivery:'unknown'});
   return {sessionId:mode==='duplicate'?source:'../invalid',finished:Promise.resolve(true)};
  })};
 const service=new AppWorkspaceService({...f.options,zcode:runtime});
 const existing=await service.createSession({requestId:randomUUID(),projectId:second.id,agent:'zcode',title:'已有',sourceSessionId:source});
 const {session:{id}}=await service.createSession({requestId:randomUUID(),projectId:first.id,agent:'zcode',title:'整理'});
 expect((await service.sendManaged('zcode',id,{text:'hello'})).status).toBe('delivery_unknown');
 expect(f.store.desktopBinding(existing.session.id,'zcode').id).toBe(source);
 expect(f.store.displaySession(id)?.desktopLinked).toBeUndefined();
 expect((await service.read(id)).session.capabilities.send).toBe(false);
 const again=new AppWorkspaceService({...f.options,zcode:runtime});
 await expect(again.sendManaged('zcode',id,{text:'next'})).rejects.toThrow();
 expect(runtime.send).toHaveBeenCalledTimes(1);
 again.closeDeliveries();service.closeDeliveries();
});

it.each(['read','watch','legacy','resume'])('recovers the first desktop binding by request id through %s without sending twice',async mode=>{
 const f=fixture(),project=await f.service.createProject({requestId:randomUUID(),name:'项目',path:f.cwd,createDirectory:false});
 const requestId=randomUUID(),source='session_'+randomUUID();
 let receipt:string|undefined;
 const runtime={desktop:true,available:()=>true,create:vi.fn(),list:()=>[],observe:vi.fn(),recover:vi.fn(()=>receipt),
  history:vi.fn((id:string)=>{
   const items=id===source||mode==='legacy'||mode==='resume'&&id===receipt?f.detail.items:[];
   return {items,totalItems:items.length,coverage:'visible' as const,coverageNote:''};
  }),send:vi.fn(async()=>{throw Object.assign(Error('lost reply'),{status:502,delivery:'unknown'});})};
 const options={...f.options,zcode:runtime,roomDataDir:f.root};
 const service=new AppWorkspaceService(options);
 const {session:{id}}=await service.createSession({requestId:randomUUID(),projectId:project.id,agent:'zcode',title:'整理'});
 const provisional='sess_'+id;
 expect((await service.sendManaged('zcode',id,{requestId,text:'hello'})).status).toBe('delivery_unknown');
 expect(runtime.send).toHaveBeenCalledWith(provisional,f.cwd,'hello',expect.any(Function),expect.objectContaining({requestId,recoverable:true,linked:mode==='legacy'}));
 service.closeDeliveries();
 const store=new WorkspaceStore(join(f.root,'workspace.sqlite'));
 const abort=new AbortController();
 try{
  const again=new AppWorkspaceService({...options,store});
  expect((await again.read(id)).session).toMatchObject({state:'unknown',capabilities:{send:false}});
  expect(runtime.recover).toHaveBeenCalledWith(provisional,f.cwd,requestId);
  expect(JSON.stringify(store.directory())).not.toContain(requestId);
  receipt=mode==='legacy'?source:'../invalid';
  expect((await again.read(id)).session.state).toBe('unknown');
  expect(store.desktopBinding(id,'zcode').linked).toBe(false);
  receipt=mode==='legacy'||mode==='resume'?provisional:source;
  if(mode==='watch'){
   again.watchManaged(id,abort.signal);
   expect(runtime.observe).toHaveBeenCalledWith(receipt,f.cwd,expect.any(Function),expect.any(AbortSignal));
  }
  expect((await again.read(id)).items).toEqual(f.detail.items);
  expect(store.desktopBinding(id,'zcode')).toMatchObject({id:receipt,linked:true,creating:false});
  expect(store.displaySession(id)?.desktopLinked).toBe(true);
  // A recovered binding is not a delivery acknowledgement. A replay after
  // restart must consult the persisted receipt, even for deterministic IDs.
  expect((await again.sendManaged('zcode',id,{requestId,text:'hello'})).status).toBe('delivery_unknown');
  again.closeDeliveries();
  expect(runtime.send).toHaveBeenCalledTimes(1);
  expect(runtime.recover).toHaveBeenCalledTimes(3);
 }finally{abort.abort();store.close();}
});

it('does not recover during dispatch or treat a lost turn result as a reported failure',async()=>{
 const f=fixture(),project=await f.service.createProject({requestId:randomUUID(),name:'项目',path:f.cwd,createDirectory:false});
 let allow!:()=>void,lose!:(e:Error)=>void;
 const gate=new Promise<void>(resolve=>allow=resolve),finished=new Promise<boolean>((_resolve,reject)=>lose=reject);
 const runtime={desktop:true,available:()=>true,create:vi.fn(),list:()=>[],recover:vi.fn(),history:()=>({items:[],totalItems:0,coverage:'visible' as const,coverageNote:''}),
  send:vi.fn(async()=>{await gate;return {sessionId:'sess_'+randomUUID(),finished,failure:()=> 'failed'};})};
 const service=new AppWorkspaceService({...f.options,zcode:runtime});
 const {session:{id}}=await service.createSession({requestId:randomUUID(),projectId:project.id,agent:'zcode',title:'整理'});
 const send=service.sendManaged('zcode',id,{text:'hello'});
 await Promise.resolve();await service.read(id);
 expect(runtime.recover).not.toHaveBeenCalled();
 allow();const accepted=await send;
 expect(runtime.send).toHaveBeenCalledWith('sess_'+id,f.cwd,'hello',expect.any(Function),expect.objectContaining({requestId:accepted.requestId}));
 lose(Error('disconnected'));await finished.catch(()=>{});
 expect((await service.read(id)).session.state).toBe('delivery_unknown');
 expect(service.managedDeliveries(id)[0].status).toBe('delivery_unknown');
 service.closeDeliveries();
});

it('releases a desktop reservation only on clear refusal and rejects stale imports after binding',async()=>{
 const f=fixture(),source='sess_'+randomUUID();
 const project=await f.service.createProject({requestId:randomUUID(),name:'项目',path:f.cwd,createDirectory:false});
 const runtime={desktop:true,available:()=>true,create:vi.fn(),list:()=>[],
  history:()=>({items:[],totalItems:0,coverage:'visible' as const,coverageNote:''}),
  send:vi.fn(async()=>({sessionId:source,finished:Promise.resolve(true)})).mockRejectedValueOnce(Object.assign(Error('offline'),{status:503,delivery:'not-sent'}))};
 const service=new AppWorkspaceService({...f.options,zcode:runtime});
 const stale=f.store.createSessionDraft(randomUUID(),project.id,'stale',f.cwd,undefined,undefined,{sessionId:source});
 const {session:{id}}=await service.createSession({requestId:randomUUID(),projectId:project.id,agent:'zcode',title:'整理'});
 const message={requestId:randomUUID(),text:'hello'};
 await expect(service.sendManaged('zcode',id,message)).rejects.toThrow();
 expect((await service.sendManaged('zcode',id,message)).status).toBe('accepted');
 expect(runtime.send).toHaveBeenCalledTimes(2);
 expect(f.store.desktopBinding(id,'zcode').id).toBe(source);
 expect(()=>f.store.publishSession(stale.id)).toThrow();
 expect(f.store.desktopBinding(stale.id,'zcode').published).toBe(false);
 service.closeDeliveries();
});

it('registers import discovery and execution together and never falls back to native on driver replacement',async()=>{
 const f=fixture();
 const driver={read:vi.fn(),history:vi.fn(),connection:vi.fn(async()=>({state:'ready' as const,models:[]}))};
 const apply=vi.fn(),imports=vi.fn(()=>({items:[],partial:false,apply}));
 f.service.registerManaged('zcode',driver,imports);
 expect((await f.service.list()).capabilities?.importAgents).toEqual(['codex','zcode']);
 await expect(f.service.connection('zcode',true)).resolves.toMatchObject({state:'ready'});
 expect(driver.connection).toHaveBeenCalledWith(true);
 await f.service.importCatalog(undefined,'zcode');
 const request={agent:'zcode',projectKeys:[],sessionIds:['sess_1']};
 await f.service.importSelection(request);
 expect(imports).toHaveBeenCalledTimes(2);
 expect(apply).toHaveBeenCalledWith(request);
 f.service.registerManaged('zcode',{read:vi.fn(),history:vi.fn()});
 expect((await f.service.list()).capabilities?.importAgents).toEqual(['codex']);
 await expect(f.service.importSelection(request)).rejects.toThrow();
 expect(apply).toHaveBeenCalledTimes(1);
 expect(f.starts()).toBe(0);
});

it('checks readiness on explicit reconnect without replacing an offline workspace binding',async()=>{
 const f=fixture(),service=f.service;
 const project=await service.createProject({requestId:randomUUID(),name:'项目',path:f.cwd,createDirectory:false});
 const source='sess_'+randomUUID();
 const {id}=f.store.createSessionDraft(randomUUID(),project.id,'Chat',f.cwd,undefined,undefined,{sessionId:source});
 f.store.publishSession(id);
 const legacy={read:vi.fn(),history:vi.fn()};
 service.registerManaged('zcode',legacy);
 expect((await service.connect(id)).connected).toBe(false);
 const connection=vi.fn().mockResolvedValueOnce({state:'model-required',models:[]})
  .mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce({state:'ready',models:[]})
  .mockResolvedValue({state:'ready',desktop:'shared',models:[]});
 service.registerManaged('zcode',{...legacy,connection});
 for(let i=0;i<3;i++){
  expect(await service.connect(id)).toMatchObject({connected:false,session:{id},note:expect.any(String)});
  expect(f.store.desktopBinding(id,'zcode')).toMatchObject({id:source,published:true});
 }
 expect(await service.connect(id)).toMatchObject({connected:true,session:{id}});
 expect(connection.mock.calls).toEqual([[true],[true],[true],[true]]);
 const authorize=vi.fn().mockImplementationOnce(()=>{}).mockImplementationOnce(()=>{throw Error('denied');});
 await expect(service.connect(id,authorize)).rejects.toThrow('denied');
 expect(f.starts()).toBe(0);
});

it('scopes resume to validated bindings, including reconnect, interrupt and history refresh during a turn',async()=>{
 const f=fixture(),source='sess_'+randomUUID(),changed=vi.fn();
 const project=await f.service.createProject({requestId:randomUUID(),name:'项目',path:f.cwd,createDirectory:false});
 let finish!:(ok:boolean)=>void,notify!:(state:string)=>void,available=true;
 const finished=new Promise<boolean>(done=>finish=done);
 const runtime={
  desktop:true,available:()=>true,create:vi.fn(),stop:vi.fn(),list:()=>[{id:source,title:'已有'}],
  writable:vi.fn((id?:string,cwd?:string)=>available&&id===source&&cwd===f.cwd),
  connection:vi.fn(async()=>({state:'ready' as const,desktop:'resume' as const,models:[]})),
  history:()=>({items:f.detail.items,totalItems:f.detail.items.length,coverage:'visible' as const,coverageNote:''}),
  observe:vi.fn((_id:string,_cwd:string,onChange:(state:string)=>void)=>{notify=onChange;}),
  send:vi.fn<DesktopRuntime['send']>(async()=>({sessionId:source,finished,failure:()=>'interrupted'}))
 };
 const service=new AppWorkspaceService({...f.options,zcode:runtime,onSessionChanged:changed});
 const watch=new AbortController();
 try{
  const result=await service.createSession({requestId:randomUUID(),agent:'zcode',projectId:project.id,title:'已有',sourceSessionId:source});
  const {id}=result.session;
  expect(result.connected).toBe(true);
  expect((await service.connect(id)).connected).toBe(true);
  expect(runtime.writable).toHaveBeenCalledWith(source,f.cwd,id);
  service.watchManaged(id,watch.signal);
  expect((await service.read(id)).session.capabilities.send).toBe(true);
  const request={text:'继续',requestId:randomUUID()};
  const accepted=await service.sendManaged('zcode',id,request);
  expect(accepted.status).toBe('accepted');
  expect(await service.sendManaged('zcode',id,request)).toEqual(accepted);
  await expect(service.sendManaged('zcode',id,{text:'重复'})).rejects.toMatchObject({status:409});
  expect(runtime.send).toHaveBeenCalledTimes(1);
  expect(runtime.send).toHaveBeenCalledWith(source,f.cwd,request.text,expect.any(Function),expect.objectContaining({linked:true}));
  changed.mockClear();
  notify('unknown'); // a history revision does not end the turn
  expect(changed).toHaveBeenCalledWith(id);
  expect(f.store.getSession(id)?.summary).toMatchObject({state:'running',capabilities:{send:false,interrupt:true}});
  expect((await service.read(id)).session.capabilities).toMatchObject({send:false,interrupt:true});
  await service.stopManaged('zcode',id);
  expect(runtime.stop).toHaveBeenCalledWith(source,f.cwd);
  finish(false);await finished;
  expect(service.managedDeliveries(id)).toContainEqual(expect.objectContaining({requestId:request.requestId,status:'interrupted'}));
  available=false;
  expect((await service.connect(id)).connected).toBe(false);
  expect((await service.read(id)).session.capabilities.send).toBe(false);
  await expect(service.sendManaged('zcode',id,{text:'不可用'})).rejects.toMatchObject({status:409});
  expect(runtime.send).toHaveBeenCalledTimes(1);
  expect(runtime.create).not.toHaveBeenCalled();
 }finally{finish(false);watch.abort();service.closeDeliveries();}
});

it('requires explicit creation support before a resume transport can submit a first turn and bind its reserved ID once',async()=>{
 const f=fixture(),project=await f.service.createProject({requestId:randomUUID(),name:'项目',path:f.cwd,createDirectory:false});
 let canCreate=false;
 const requestId=randomUUID();
 const runtime={
  desktop:true,available:()=>true,create:vi.fn(),list:()=>[],
  writable:vi.fn((id?:string,cwd?:string,workspaceId?:string)=>id===undefined?canCreate:cwd===f.cwd&&id==='sess_'+workspaceId),
  connection:async()=>({state:'ready' as const,desktop:'resume' as const,models:[],...(canCreate?{canCreate}:{})}),
  history:()=>({items:[],totalItems:0,coverage:'visible' as const,coverageNote:''}),
  send:vi.fn<DesktopRuntime['send']>(async (id,_cwd,_text,check)=>{check();return {sessionId:id,finished:Promise.resolve(true)};})
 };
 const service=new AppWorkspaceService({...f.options,zcode:runtime});
 const {id}=f.store.createSessionDraft(randomUUID(),project.id,'旧空白',f.cwd,undefined,undefined,{agent:'zcode'});
 f.store.publishSession(id);
 const message={text:'first',requestId};
 try{
  expect((await service.connect(id)).connected).toBe(false);
  expect((await service.read(id)).session.capabilities.send).toBe(false);
  await expect(service.sendManaged('zcode',id,message)).rejects.toMatchObject({status:409});
  expect(runtime.send).not.toHaveBeenCalled();
  expect(f.store.desktopBinding(id,'zcode').creating).toBe(false);
  canCreate=true;
  const input={requestId:randomUUID(),projectId:project.id,title:'新建',agent:'zcode'};
  const fresh=await service.createSession(input);
  expect(fresh.connected).toBe(true);
  const other=fresh.session.id;
  f.store.reserveDesktop(other,f.cwd,'zcode');
  expect((await service.connect(other)).connected).toBe(false);
  expect((await service.createSession(input)).connected).toBe(false);
  await expect(service.sendManaged('zcode',other,{text:'pending'})).rejects.toMatchObject({status:409});
  expect((await service.connect(id)).connected).toBe(true);
  let authorized=true;
  runtime.send.mockImplementationOnce(async (_source,_cwd,_text,check)=>{authorized=false;check();});
  await expect(service.sendManaged('zcode',id,message,()=>{
   if(!authorized)throw Object.assign(Error('revoked'),{status:403});
  })).rejects.toMatchObject({status:403});
  expect(f.store.desktopBinding(id,'zcode')).toMatchObject({creating:false,linked:false});
  const first=await service.sendManaged('zcode',id,message);
  expect((await service.sendManaged('zcode',id,message)).id).toBe(first.id);
  expect(runtime.send).toHaveBeenCalledTimes(2); // One refusal before dispatch and one successful submission.
  expect(runtime.send).toHaveBeenLastCalledWith('sess_'+id,f.cwd,message.text,expect.any(Function),expect.objectContaining({workspaceId:id,requestId,linked:false,recoverable:true}));
  expect(f.store.desktopBinding(id,'zcode')).toMatchObject({id:'sess_'+id,linked:true,creating:false});
  canCreate=false;
  expect((await service.connect(id)).connected).toBe(true);
 }finally{service.closeDeliveries();}
});

function localDesktopFixture(){
 const f=fixture(),cwd=join(f.root,'desktop-project');mkdirSync(cwd);
 const room=f.store.importProject('codex:room','GPT Room',[f.cwd],'room');
 const office=f.store.importProject('codex:office','Office',[f.root],'office');
 const source='sess_'+randomUUID(),sibling='sess_'+randomUUID();
 const rows=[{id:source,title:'Original',cwd},{id:sibling,title:'Sibling',cwd}];
 const runtime={available:()=>true,imports:vi.fn(()=>rows),list:(path:string)=>rows.filter(r=>r.cwd===path).map(({id,title})=>({id,title})),
  create:vi.fn(async(_id:string,_path:string)=>{}),send:vi.fn(),history:vi.fn(()=>({items:[],totalItems:0,coverage:'visible' as const,coverageNote:''}))};
 const service=new AppWorkspaceService({...f.options,zcode:runtime});
 const request={requestId:randomUUID(),projectId:room.id,agent:'zcode',title:'Linked',zcodeSessionId:source};
 return {...f,service,runtime,room,office,source,sibling,rows,cwd,request};
}

it('allows local cross-folder linking and preserves a single ZCode binding when another room references it',async()=>{
 const {service,store,room,office,runtime,request,source,cwd,root}=localDesktopFixture();
 const local=(value:unknown)=>service.createSession(value,undefined,true);
 expect(service.linkOptions('zcode',room.id)).toEqual({available:true,sessions:[]});
 expect(runtime.imports).not.toHaveBeenCalled();
 const catalog=service.linkOptions('zcode',room.id,true);
 expect(catalog).toMatchObject({scope:'all',sessions:[{id:source,folder:'desktop-project'},{title:'Sibling'}],projects:[{id:source,folder:'desktop-project',title:'Original'}]});
 expect(JSON.stringify(catalog)).not.toContain(root);
 const {session}=await local(request);
 expect(session).toMatchObject({cwd,projectId:room.id,title:'Linked',desktopLinked:true});
 expect((await local(request)).session.id).toBe(session.id);
 expect(service.linkOptions('zcode',room.id,true).sessions.map(row=>row.id)).not.toContain(source);
 expect(service.linkOptions('zcode',office.id,true).sessions[0]).toMatchObject({id:source,title:'Linked',workspaceSessionId:session.id,projectName:'GPT Room'});
 const reference={...request,projectId:office.id,requestId:randomUUID(),title:'Keep original'};
 await expect(service.createSession({...reference,requestId:randomUUID()})).rejects.toMatchObject({status:409});
 const result=await local(reference);
 expect(result.session).toEqual({...session,linkedProjectIds:[office.id]});
 expect((await local(reference)).session).toEqual(result.session);
 await expect(local({...reference,title:'Different'})).rejects.toMatchObject({status:409});
 await expect(local({...reference,requestId:randomUUID()})).rejects.toMatchObject({status:409});
 await expect(local({...reference,zcodeSessionId:undefined})).rejects.toMatchObject({status:409});
 expect(service.linkOptions('zcode',office.id,true).sessions.map(row=>row.id)).not.toContain(source);
 expect(store.directory().sessions).toEqual([result.session]);
 expect(store.desktopBinding(session.id,'zcode')).toMatchObject({id:source,linked:true});
 await service.read(session.id);
 expect(runtime.history).toHaveBeenCalledWith(source,cwd,100,session.id);
 expect(runtime.create).not.toHaveBeenCalled();
 store.removeProject(office.id);
 expect(store.displaySession(session.id)).toMatchObject({id:session.id,cwd,projectId:room.id});
 expect(store.displaySession(session.id)?.linkedProjectIds).toBeUndefined();
 await expect(local(reference)).rejects.toMatchObject({status:409});
 store.restoreProject(office.id);
 const reopened=new WorkspaceStore(join(root,'workspace.sqlite'));
 try{
  expect(reopened.getSession(session.id)?.linkedProjectIds).toEqual([office.id]);
  expect(reopened.desktopBinding(session.id,'zcode').id).toBe(source);
 }finally{reopened.close();}
});

function localAntigravityFixture(){
 const f=localDesktopFixture(),runtime=new HostAntigravity(f.root);
 const source=randomUUID(),rows=[{id:source,title:'Original',cwd:f.cwd}];
 vi.spyOn(runtime,'available').mockReturnValue(true);
 const imports=vi.spyOn(runtime,'imports').mockReturnValue(rows);
 const list=vi.spyOn(runtime,'list').mockImplementation(path=>rows.filter(r=>r.cwd===path).map(({id,title})=>({id,title})));
 const service=new AppWorkspaceService({...f.options,antigravity:runtime});
 close.unshift(()=>service.closeDeliveries());
 const request={requestId:randomUUID(),projectId:f.room.id,agent:'antigravity',title:'Linked',sourceSessionId:source};
 return {...f,service,runtime,request,source,rows,imports,list};
}

it('links a local Antigravity conversation across folders and rooms with a single read-only native binding',async()=>{
 const {service,runtime,request,store,source,room,office,root,cwd,detail}=localAntigravityFixture();
 const create=vi.spyOn(runtime,'create'),send=vi.spyOn(runtime,'send');
 const history=vi.spyOn(runtime,'history').mockReturnValue({items:detail.items,totalItems:1,coverage:'visible',coverageNote:''});
 const catalog=service.linkOptions('antigravity',room.id,true);
 expect(catalog).toMatchObject({scope:'all',projects:[],sessions:[{id:source,title:'Original',folder:'desktop-project'}]});
 expect(JSON.stringify(catalog)).not.toContain(root);
 const {session,connected}=await service.createSession(request,undefined,true);
 expect(connected).toBe(false);
 expect(session).toMatchObject({agent:'antigravity',cwd,projectId:room.id,desktopLinked:true});
 expect((await service.createSession(request,undefined,true)).session.id).toBe(session.id);
 expect(store.desktopBinding(session.id,'antigravity')).toMatchObject({id:source,linked:true});
 const second=await service.createSession({...request,requestId:randomUUID(),projectId:office.id},undefined,true);
 expect(second.session).toMatchObject({id:session.id,cwd,linkedProjectIds:[office.id]});
 expect(store.directory().sessions).toHaveLength(1);
 expect(service.linkOptions('antigravity',office.id,true).sessions).toEqual([]);
 expect(await service.read(session.id)).toMatchObject({items:detail.items,session:{capabilities:{read:true,send:false,interrupt:false}}});
 expect(history).toHaveBeenCalledWith(source,cwd,100,session.id);
 await expect(service.sendManaged('antigravity',session.id,{text:'Do not dispatch'})).rejects.toMatchObject({status:409});
 expect(send).not.toHaveBeenCalled();
 expect(create).not.toHaveBeenCalled();
});

it('offers Antigravity originals across folders only with a current account grant on the connected host',async()=>{
 const {service,store,room,request,source,imports,options,cwd}=localAntigravityFixture();
 let valid=true;
 const publicAccess={accountIdentity:(id?:string)=>valid&&id==='trusted'?{accountId:'user',sessionId:'session'}:null};
 const execute=createRemoteDispatcher(createAgentWorkspaceHandlers({service,workspace:store,read:options.read,publicAccess}));
 const context={accessMode:'public' as const,publicSessionId:'trusted',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
 const catalog=matchRemoteCall('GET','/api/workspace/projects/'+room.id+'/antigravity')!;
 const submit=matchRemoteCall('POST','/api/workspace/sessions',request)!;
 for(const other of [{...context,publicSessionId:'paired'},{...context,accessMode:'remote' as const}]){
  expect(await execute(catalog,other)).toMatchObject({status:200,body:{sessions:[]}});
 }
 expect(imports).not.toHaveBeenCalled();
 const principal={computerId:randomUUID(),sessionId:'trusted',origin:'https://host.test',preview:false};
 expect(await execute(catalog,{...context,publicSessionId:undefined,principal})).toMatchObject({status:200,body:{scope:'all',sessions:[{id:source}]}});
 valid=false;
 expect(await execute(submit,context)).toMatchObject({status:409});
 expect(store.directory().sessions).toEqual([]);
 valid=true;
 const authorized=matchRemoteCall('POST','/api/workspace/sessions',{...request,requestId:randomUUID()})!;
 expect(await execute(authorized,context)).toMatchObject({status:200,body:{session:{cwd,agent:'antigravity',desktopLinked:true,projectId:room.id}}});
 expect(store.directory().sessions).toHaveLength(1);
});

it('rejects remote cross-folder Antigravity links, stale sources and new conversations',async()=>{
 const {service,store,room,request,imports,list,rows,options}=localAntigravityFixture();
 const execute=createRemoteDispatcher(createAgentWorkspaceHandlers({service,workspace:store,read:options.read}));
 const context={csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
 const catalog=matchRemoteCall('GET','/api/workspace/projects/'+room.id+'/antigravity')!;
 for(const accessMode of ['remote','public'] as const){
  const principal={...context,accessMode};
  expect(await execute(catalog,principal)).toMatchObject({status:200,body:{available:true,sessions:[]}});
  const submit=matchRemoteCall('POST','/api/workspace/sessions',{...request,requestId:randomUUID()})!;
  expect(await execute(submit,principal)).toMatchObject({status:409});
 }
 expect(imports).not.toHaveBeenCalled();
 const fresh={...request,sourceSessionId:undefined,requestId:randomUUID()};
 await expect(service.createSession({...fresh,folderSessionId:'sess_'+randomUUID()},undefined,true)).rejects.toThrow();
 await expect(service.createSession(fresh,undefined,true)).rejects.toThrow();
 expect(await execute(catalog,{...context,accessMode:'local'})).toMatchObject({status:200,body:{scope:'all',sessions:[{id:request.sourceSessionId}]}});
 list.mockReturnValueOnce([]);
 await expect(service.createSession(request,undefined,true)).rejects.toMatchObject({status:409});
 rows.length=0;
 await expect(service.createSession(request,undefined,true)).rejects.toMatchObject({status:409});
 expect(store.directory().sessions).toEqual([]);
});

it('creates a fresh ZCode session in a locally selected indexed directory without binding the source ID',async()=>{
 const {service,store,room,runtime,request,source,sibling,cwd,rows}=localDesktopFixture();
 const local=(value:unknown)=>service.createSession(value,undefined,true);
 await local(request);
 await local({...request,requestId:randomUUID(),zcodeSessionId:sibling});
 expect(service.linkOptions('zcode',room.id,true)).toMatchObject({sessions:[],projects:[{id:source,folder:'desktop-project',title:'Linked'}]});
 const fresh={projectId:room.id,requestId:randomUUID(),agent:'zcode',title:'New',folderSessionId:source};
 await expect(service.createSession(fresh)).rejects.toMatchObject({status:403});
 for(const extra of [{cwd},{folderSessionId:cwd},{zcodeSessionId:source},{sourceSessionId:sibling},{agent:'codex'},{agent:'antigravity'},{folderSessionId:'sess_stale'}])
  await expect(local({...fresh,...extra})).rejects.toThrow();
 expect(runtime.create).not.toHaveBeenCalled();
 const {session}=await local(fresh);
 expect(session).toMatchObject({projectId:room.id,cwd,title:'New'});
 expect(store.desktopBinding(session.id,'zcode')).toMatchObject({id:'sess_'+session.id,linked:false});
 expect(runtime.create).toHaveBeenCalledWith('sess_'+session.id,cwd);
 expect((await local(fresh)).session.id).toBe(session.id);
 await expect(local({...fresh,folderSessionId:sibling})).rejects.toMatchObject({status:409});
 expect(runtime.create).toHaveBeenCalledTimes(1);
 runtime.create.mockImplementationOnce(async()=>{rows.length=0;});
 await expect(local({...fresh,requestId:randomUUID()})).rejects.toMatchObject({status:409});
 expect(store.directory().sessions).toHaveLength(3);
});

it('rejects ambiguous, changed, hidden, or unapproved ZCode sources without accepting user paths',async()=>{
 const {service,store,request,room,office,rows,runtime,cwd,root,source}=localDesktopFixture();
 const local=(value:unknown)=>service.createSession(value,undefined,true);
 rows.push({...rows[0],cwd:root});
 await expect(local(request)).rejects.toMatchObject({status:409});
 rows.pop();
 await expect(service.createSession(request,()=>{throw Error('revoked');},true)).rejects.toThrow('revoked');
 expect(store.directory().sessions).toHaveLength(0);
 const {session}=await local(request);
 const another={...request,projectId:office.id,requestId:randomUUID()};
 rows[0].cwd=root;
 await expect(local(another)).rejects.toMatchObject({status:409});
 rows[0].cwd=cwd;
 store.removeProject(room.id);
 await expect(local(another)).rejects.toMatchObject({status:409});
 store.restoreProject(room.id);
 rmSync(cwd,{recursive:true});
 await expect(local({...another,zcodeSessionId:undefined,folderSessionId:source})).rejects.toMatchObject({status:409});
 expect(runtime.create).not.toHaveBeenCalled();
 expect(store.directory().sessions).toEqual([session]);
});

it('limits global ZCode options and project selection to local authorized requests at the workspace route',async()=>{
 const {service,store,room,request,source,runtime,options,cwd}=localDesktopFixture();
 const execute=createRemoteDispatcher(createAgentWorkspaceHandlers({service,workspace:store,read:options.read}));
 const context={accessMode:'local' as const,csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
 const list=matchRemoteCall('GET','/api/workspace/projects/'+room.id+'/zcode')!;
 const submit=(body:unknown)=>matchRemoteCall('POST','/api/workspace/sessions',body)!;
 const fresh={...request,zcodeSessionId:undefined,folderSessionId:source};
 for(const accessMode of ['remote','public'] as const){
  const principal={...context,accessMode};
  expect(await execute(list,principal)).toEqual({kind:'json',status:200,body:{available:true,sessions:[]}});
  expect(await execute(submit(fresh),principal)).toMatchObject({status:403});
  expect(await execute(submit({...request,requestId:randomUUID()}),principal)).toMatchObject({status:409});
 }
 expect(runtime.imports).not.toHaveBeenCalled();
 expect(await execute(list,{...context,assertAuthorized(){throw Object.assign(Error('denied'),{status:403});}})).toMatchObject({status:403});
 expect(runtime.imports).not.toHaveBeenCalled();
 expect(await execute(list,context)).toMatchObject({status:200,body:{scope:'all',projects:[{id:source,folder:'desktop-project'}]}});
 expect(await execute(submit(fresh),context)).toMatchObject({status:200,body:{session:{cwd,projectId:room.id}}});
 expect(await execute(submit({...request,requestId:randomUUID()}),context)).toMatchObject({status:200,body:{session:{cwd,desktopLinked:true}}});
});

it('uses the original desktop folder even when a GPT room lacks a root and keeps collaboration rooms excluded',async()=>{
 const {service,store,request,source,cwd}=localDesktopFixture();
 const empty=store.importProject('codex:empty','Empty',[],'empty');
 const shared=store.createProjectDraft(randomUUID(),'Shared',[cwd],true);
 store.publishProject(shared.id);
 expect(()=>service.linkOptions('zcode',shared.id,true)).toThrow();
 await expect(service.createSession({...request,projectId:shared.id},undefined,true)).rejects.toMatchObject({status:400});
 expect(service.linkOptions('zcode',empty.id,true).sessions[0].id).toBe(source);
 const {session}=await service.createSession({...request,projectId:empty.id},undefined,true);
 expect(session).toMatchObject({projectId:empty.id,desktopLinked:true,cwd});
 expect(store.getProject(empty.id)?.roots).toEqual([]);
});

it('disambiguates identically named ZCode directories with distinct example titles without exposing their paths',()=>{
 const {service,source,rows,room,root}=localDesktopFixture();
 const other=join(root,'other','desktop-project'),id='sess_'+randomUUID();
 mkdirSync(other,{recursive:true});
 rows.push({id,title:'Other project',cwd:other});
 const catalog=service.linkOptions('zcode',room.id,true);
 expect(catalog).toMatchObject({projects:[
  {id:source,folder:'desktop-project',title:'Original'},
  {id,folder:'desktop-project',title:'Other project'}
 ]});
 expect(JSON.stringify(catalog)).not.toContain(root);
});

it('persists the ZCode creation model across restart, applying it only to a genuinely new first turn',async()=>{
 const f=localDesktopFixture();
 const model='host/selected',reasoningLevel='high',request={requestId:randomUUID(),agent:'zcode',projectId:f.room.id,title:'New session',folderSessionId:f.source,model,reasoningLevel};
 const send=vi.fn(async(sessionId:string,_cwd:string,_text:string,_check:()=>void,_options?:{model?:string;reasoningLevel?:string;linked?:boolean})=>
  ({sessionId,finished:Promise.resolve(true)}));
 const runtime={...f.runtime,desktop:true,send,writable:()=>true,
  connection:async()=>({state:'ready' as const,desktop:'resume' as const,canCreate:true,models:[]})};
 const service=new AppWorkspaceService({...f.options,zcode:runtime});
 for(const invalid of [{...request,model:undefined},{...request,agent:'antigravity',folderSessionId:undefined},{...request,agent:'codex',folderSessionId:undefined},
  {...f.request,model},{...f.request,zcodeSessionId:undefined,sourceSessionId:f.source,model}])
  await expect(service.createSession(invalid,undefined,true)).rejects.toThrow();
 expect(f.store.directory().sessions).toHaveLength(0);
 const {session}=await service.createSession(request,undefined,true);
 expect(session.cwd).toBe(f.cwd);
 expect(runtime.create).toHaveBeenCalledTimes(1);
 const reopened=new WorkspaceStore(join(f.root,'workspace.sqlite'));
 const again=new AppWorkspaceService({...f.options,store:reopened,zcode:runtime});
 const message={text:'First',requestId:randomUUID()};
 try{
  expect((await again.createSession(request,undefined,true)).session.id).toBe(session.id);
  for(const changed of [{model:undefined,reasoningLevel:undefined},{model:'host/another'},{reasoningLevel:undefined},{reasoningLevel:'low'}])
   await expect(again.createSession({...request,...changed},undefined,true)).rejects.toMatchObject({status:409});
  expect(runtime.create).toHaveBeenCalledTimes(1);
  send.mockRejectedValueOnce(Object.assign(Error('refused'),{status:409,delivery:'not-sent'}));
  await expect(again.sendManaged('zcode',session.id,message)).rejects.toMatchObject({status:409});
  await again.sendManaged('zcode',session.id,message);
  await again.sendManaged('zcode',session.id,{text:'Second',requestId:randomUUID()});
  expect(send.mock.calls.map(call=>[call[4]?.linked,call[4]?.model,call[4]?.reasoningLevel])).toEqual([
   [false,model,reasoningLevel],[false,model,reasoningLevel],[true,undefined,undefined]
  ]);
  expect(reopened.desktopBinding(session.id,'zcode').linked).toBe(true);
 }finally{again.closeDeliveries();reopened.close();}
});

it('keeps ZCode creation access scoped to its session across binding, replay and restart',async()=>{
 const f=localDesktopFixture();
 const request={requestId:randomUUID(),agent:'zcode',projectId:f.room.id,title:'New session',access:'read-only'};
 const send=vi.fn<DesktopRuntime['send']>(async sessionId=>({sessionId,finished:Promise.resolve(true)}));
 const runtime={...f.runtime,desktop:true,send,writable:()=>true,
  connection:async()=>({state:'ready' as const,desktop:'resume' as const,canCreate:true,models:[]})};
 const service=new AppWorkspaceService({...f.options,roomDataDir:f.root,zcode:runtime});
 const {session}=await service.createSession(request);
 expect((await service.read(session.id)).zcodeAccess).toBe('read-only');
 const first={text:'First',requestId:randomUUID()};
 await service.sendManaged('zcode',session.id,first);
 service.closeDeliveries();
 const reopened=new WorkspaceStore(join(f.root,'workspace.sqlite'));
 const again=new AppWorkspaceService({...f.options,roomDataDir:f.root,store:reopened,zcode:runtime});
 try{
  expect((await again.createSession(request)).session.id).toBe(session.id);
  for(const access of ['default',undefined])
   await expect(again.createSession({...request,access})).rejects.toMatchObject({status:409});
  expect((await again.read(session.id)).zcodeAccess).toBe('read-only');
  await again.sendManaged('zcode',session.id,first);
  const model={model:'host/selected',reasoningLevel:'high'};
  await again.sendManaged('zcode',session.id,{text:'Change model',requestId:randomUUID(),zcodeSettings:model});
  await again.sendManaged('zcode',session.id,{text:'Once',requestId:randomUUID(),zcodeSettings:{access:'default'}});
  await again.sendManaged('zcode',session.id,{text:'Legacy',requestId:randomUUID()});
  const other=await again.createSession({...request,requestId:randomUUID(),access:undefined});
  expect((await again.read(other.session.id)).zcodeAccess).toBeUndefined();
  await again.sendManaged('zcode',other.session.id,{text:'Unrelated',requestId:randomUUID()});
  expect(send.mock.calls.map(call=>call[4]?.zcodeSettings)).toEqual([
   {access:'read-only'},{...model,access:'read-only'},{access:'default'},{access:'read-only'},undefined
  ]);
 }finally{again.closeDeliveries();reopened.close();}
});

it('only accepts creation access on new native ZCode sessions',async()=>{
 const f=localDesktopFixture();
 const request={requestId:randomUUID(),agent:'zcode',projectId:f.room.id,title:'New session',access:'default'};
 const runtime={...f.runtime,desktop:true,connection:async()=>({state:'ready' as const,desktop:'resume' as const,canCreate:true,models:[]})};
 const service=new AppWorkspaceService({...f.options,zcode:runtime});
 for(const invalid of [{agent:'codex'},{agent:'antigravity'},{access:'full-access'},{sourceSessionId:f.source},{zcodeSessionId:f.source}])
  await expect(service.createSession({...request,...invalid},undefined,true)).rejects.toThrow();
 await expect(f.service.createSession(request)).rejects.toThrow();
 const shared=new AppWorkspaceService({...f.options,zcode:{...runtime,connection:async()=>({state:'ready' as const,desktop:'shared' as const,models:[]})}});
 await expect(shared.createSession(request)).rejects.toMatchObject({code:'SETTINGS'});
 runtime.create.mockRejectedValueOnce(Error('offline'));
 await expect(service.createSession(request)).rejects.toThrow('offline');
 await expect(shared.createSession(request)).rejects.toMatchObject({code:'SETTINGS'});
 expect(f.store.directory().sessions).toHaveLength(0);
 const {session}=await service.createSession(request);
 expect((await service.read(session.id)).zcodeAccess).toBe('default');
});

it('does not apply a new room model when an older native conversation already occupies the reserved ID',async()=>{
 const f=localDesktopFixture();
 const send=vi.fn(async(sessionId:string)=>({sessionId,finished:Promise.resolve(true)}));
 const runtime={...f.runtime,desktop:true,send,writable:()=>true,
  connection:async()=>({state:'ready' as const,desktop:'resume' as const,canCreate:true,models:[]}),
  history:()=>({items:f.detail.items,totalItems:1,coverage:'visible' as const,coverageNote:''})};
 const service=new AppWorkspaceService({...f.options,zcode:runtime});
 try{
  const {session}=await service.createSession({requestId:randomUUID(),agent:'zcode',projectId:f.room.id,title:'Legacy',model:'host/selected',reasoningLevel:'high'});
  await service.sendManaged('zcode',session.id,{requestId:randomUUID(),text:'Resume'});
  expect(send).toHaveBeenCalledWith('sess_'+session.id,session.cwd,'Resume',expect.any(Function),expect.objectContaining({linked:true,model:undefined}));
  expect(send.mock.calls[0]).not.toContainEqual(expect.objectContaining({reasoningLevel:'high'}));
 }finally{service.closeDeliveries();}
});

it('allows draft ZCode titles but never reports a local rename while the first native turn is being created or archived',async()=>{
 const f=localDesktopFixture();
 const rename=vi.fn();
 const runtime={...f.runtime,desktop:true,rename,connection:async()=>({state:'ready' as const,desktop:'resume' as const,canCreate:true,models:[]})};
 const service=new AppWorkspaceService({...f.options,zcode:runtime});
 close.unshift(()=>service.closeDeliveries());
 const create=()=>service.createSession({requestId:randomUUID(),agent:'zcode',projectId:f.room.id,title:'Draft'});
 const {session}=await create(),{id,cwd}=session;
 await service.renameSession(id,{expectedTitle:'Draft',title:'First'});
 f.store.reserveDesktop(id,cwd,'zcode');
 await expect(service.renameSession(id,{expectedTitle:'First',title:'Late'})).rejects.toMatchObject({status:409});
 expect(f.store.getSession(id)?.title).toBe('First');
 const other=(await create()).session;
 f.store.setSessionArchived(other,true);
 await expect(service.renameSession(other.id,{expectedTitle:'Draft',title:'Late'})).rejects.toMatchObject({status:409});
 expect(rename).not.toHaveBeenCalled();
});

it('confirms a linked ZCode rename on the original desktop before publishing it to all rooms',async()=>{
 const {runtime,request,options,store,cwd,source,office}=localDesktopFixture();
 const rename=vi.fn(async(_id:string,_cwd:string,_title:string,check:()=>void,_workspaceId?:string)=>{check();});
 const service=new AppWorkspaceService({...options,zcode:{...runtime,rename}});
 close.unshift(()=>service.closeDeliveries());
 const {session:{id}}=await service.createSession(request,undefined,true);
 await service.createSession({...request,projectId:office.id,requestId:randomUUID()},undefined,true);
 const input={expectedTitle:request.title,title:'只测试看看'};
 const denied=()=>{throw Error('revoked');};
 await expect(service.renameSession(id,input,denied)).rejects.toThrow('revoked');
 await expect(service.renameSession(id,{...input,expectedTitle:'stale'})).rejects.toThrow();
 expect(rename).not.toHaveBeenCalled();
 rename.mockRejectedValueOnce(Error('unconfirmed'));
 await expect(service.renameSession(id,input)).rejects.toThrow('unconfirmed');
 expect(store.getSession(id)?.title).toBe(request.title);
 rename.mockImplementationOnce(async()=>{
  expect(store.getSession(id)?.title).toBe(request.title);
  await expect(service.renameSession(id,{...input,title:'conflict'})).rejects.toThrow();
 });
 await expect(service.renameSession(id,input)).resolves.toMatchObject({threadId:id,title:input.title,status:'renamed'});
 expect(rename).toHaveBeenLastCalledWith(source,cwd,input.title,expect.any(Function),id);
 expect(store.getSession(id)).toMatchObject({title:input.title,linkedProjectIds:[office.id]});
 expect(store.creationTitle(id)).toBe(request.title);
 expect(runtime.send).not.toHaveBeenCalled();
 expect(runtime.create).not.toHaveBeenCalled();
});

it('checks the active host account for a linked ZCode rename including a previously saved alias',async()=>{
 const {runtime,request,options,store,source,cwd}=localDesktopFixture();
 let allowed=true;
 const publicAccess={accountIdentity:(id?:string)=>allowed&&id==='trusted'?{accountId:'owner',sessionId:'owner-session'}:null};
 const rename=vi.fn(async(_id:string,_cwd:string,_title:string,check:()=>void)=>check());
 const service=new AppWorkspaceService({...options,zcode:{...runtime,rename}});
 close.unshift(()=>service.closeDeliveries());
 const {session:{id}}=await service.createSession(request,undefined,true);
 const execute=createRemoteDispatcher(createAgentWorkspaceHandlers({service,workspace:store,read:options.read,publicAccess}));
 const context={accessMode:'public' as const,publicSessionId:'trusted',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}};
 const call=(title:string)=>matchRemoteCall('POST','/api/workspace/sessions/'+id+'/rename',{title,expectedTitle:request.title})!;
 const change=call('新名称');
 expect(await execute(change,{...context,publicSessionId:'paired'})).toMatchObject({status:403});
 expect(rename).not.toHaveBeenCalled();
 rename.mockImplementationOnce(async(_id,_cwd,_title,check)=>{allowed=false;check();});
 expect(await execute(change,context)).toMatchObject({status:403});
 expect(store.getSession(id)?.title).toBe(request.title);
 allowed=true;
 expect(await execute(call(request.title),context)).toMatchObject({status:200,body:{title:request.title}});
 expect(rename).toHaveBeenLastCalledWith(source,cwd,request.title,expect.any(Function),id);
 expect(await execute(change,context)).toMatchObject({status:200,body:{title:'新名称'}});
 expect(await execute(change,context)).toMatchObject({status:200,body:{title:'新名称'}});
 expect(rename).toHaveBeenCalledTimes(3);
});
it('reuses the original creation name on native reconnect after a room rename',async()=>{
 const f=fixture();f.online();
 const requestId=randomUUID();
 const project=await f.service.createProject({requestId,name:'Original',path:f.cwd,createDirectory:false});
 const create=vi.spyOn(f.options.native,'createProject').mockRejectedValueOnce(new SentRequestError('offline','not-sent'));
 const pending=await f.service.createSession({requestId:randomUUID(),projectId:project.id,title:'Chat'});
 expect(pending.connected).toBe(false);
 f.service.renameProject(project.id,{name:'Renamed',expectedName:'Original'});
 expect((await f.service.connect(pending.session.id)).connected).toBe(true);
 expect(create.mock.calls.map(([input])=>input.name)).toEqual(['Original','Original']);
 expect(f.store.getProject(project.id)?.name).toBe('Renamed');
});
