import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {WorkspaceStore} from '../src/server/agent-workspace.js';
import {AppWorkspaceService} from '../src/server/app-workspace-service.js';
import type {CodexSidebar} from '../src/shared/codex-sidebar.js';
import type {SessionDetail,SessionSummary} from '../src/shared/types.js';
import {createAgentWorkspaceHandlers} from '../src/server/agent-workspace-routes.js';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher.js';
import {matchRemoteCall,classifyRemoteRoute} from '../src/shared/remote/registry.js';
import {RemoteReceipts} from '../src/server/remote/receipts.js';
import {randomUUID} from 'node:crypto';
import {isAllowedPublicRequest} from '../src/server/public-policy.js';

const close:Array<()=>void>=[];afterEach(()=>close.splice(0).forEach(fn=>fn()));
const first='11111111-1111-4111-8111-111111111111',second='22222222-2222-4222-8222-222222222222',later='33333333-3333-4333-8333-333333333333';
function thread(id:string,title=id):SessionSummary{return {id,provider:'codex',title,cwd:'/papers',model:'gpt',updatedAt:'2026-10-26T00:00:00Z',archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:true,interrupt:true}};}
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'selective-import-')),file=join(root,'workspace.sqlite'),store=new WorkspaceStore(file);
 const sidebar:CodexSidebar={sections:[{id:'projects',name:'项目',kind:'projects',projects:[{id:'p',name:'论文',rootPaths:['/papers'],source:'codex-project',threads:[thread(first,'讨论一'),thread(second,'讨论二')],count:2}],threads:[]}],total:2,loaded:2,partial:false,observedAt:'2026-10-26',source:'codex-local-state',note:'原生目录',preferences:{grouping:'project',chatSort:'updated_at',projectSort:'manual',pinnedSort:'manual'}};
 const options={store,readSidebar:async()=>structuredClone(sidebar),read:async(id:string):Promise<SessionDetail>=>({session:thread(id),items:[{id:'reply',role:'assistant',text:'记录',kind:'agentMessage',timestamp:null}],coverage:'complete',coverageNote:'',totalItems:1,observedAt:'2026-10-26',usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'fixture',note:''}})};
 const service=new AppWorkspaceService(options);close.push(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 return {file,root,store,sidebar,options,service};
}
it('imports old GPT sessions into the chosen building atomically and reuses their original identities',async()=>{
 const f=fixture();
 await f.service.importSelection({projectKeys:[],sessionIds:[first],buildingId:'research'});
 const directory=f.store.directory(),project=directory.projects[0],session=directory.sessions[0];
 expect(directory.sessions.map(s=>s.nativeThreadId)).toEqual([first]);
 expect(f.store.townLayout().layout?.assignments[project.id]).toBe('research');
 f.store.capture(await f.options.read(first));
 const result=await f.service.importSelection({projectKeys:['codex:p'],sessionIds:[first,second],buildingId:'library'});
 expect(result).toMatchObject({importedProjects:0,importedSessions:1,completed:true});
 expect(f.store.directory().projects).toHaveLength(1);
 expect(f.store.directory().sessions.find(s=>s.nativeThreadId===first)?.id).toBe(session.id);
 expect(f.store.savedSnapshot(first)?.items[0].text).toBe('记录');
 expect(f.store.townLayout().layout?.assignments[project.id]).toBe('library');
 expect((await f.service.list()).capabilities).toMatchObject({townImport:true});
});
it('places ungrouped and empty native projects in a custom building without enrolling siblings',async()=>{
 const f=fixture(),buildingId=randomUUID();
 f.store.updateTownLayout({revision:0,layout:{version:1,assignments:{},windows:[],columns:2,positions:{},buildings:{[buildingId]:{name:'旧资料',kind:'library',x:500,y:700}}}});
 f.sidebar.sections[0].threads=[{...thread(later),cwd:'/loose'}];
 await f.service.importSelection({projectKeys:['codex:p'],sessionIds:[later],buildingId});
 const dir=f.store.directory();expect(dir.projects).toHaveLength(2);expect(dir.sessions.map(s=>s.nativeThreadId)).toEqual([later]);
 expect(Object.values(f.store.townLayout().layout!.assignments)).toEqual([buildingId,buildingId]);
});
it('rolls back the whole import if an existing native project belongs to a collaboration room',async()=>{
 const f=fixture();await f.service.importSelection({projectKeys:[],sessionIds:[first]});
 const project=f.store.directory().projects[0],db=new DatabaseSync(f.file);
 db.prepare('UPDATE projects SET collaboration=1 WHERE id=?').run(project.id);db.close();
 const before=f.store.directory();f.sidebar.sections[0].projects[0].name='不应覆盖的标题';
 await expect(f.service.importSelection({projectKeys:['codex:p'],sessionIds:[second],buildingId:'office'})).rejects.toMatchObject({status:409});
 expect(f.store.directory().projects).toEqual(before.projects);expect(f.store.directory().sessions).toEqual(before.sessions);expect(f.store.townLayout()).toEqual({revision:0,layout:null});
});
it.each(['post-office','69f0df80-2cb8-4ff5-96ec-8cc045fe0a81','82f3b52e-d786-4c4e-9a80-f2a5f9a64219', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'])('rejects unavailable or special building %s without importing records',async buildingId=>{
 const f=fixture();
 await expect(f.service.importSelection({projectKeys:[],sessionIds:[first],buildingId})).rejects.toBeTruthy();
 expect(f.store.directory().sessions).toEqual([]);expect(f.store.directory().projects).toEqual([]);expect(f.store.directory().importState?.completed).toBe(false);
});
it('keeps a fresh App empty when its Agent has existing projects and tasks',async()=>{
 const f=fixture(),directory=await f.service.list();
 expect(directory.projects).toEqual([]);expect(directory.sessions).toEqual([]);
 expect(directory.importState).toEqual({completed:false});
 const catalog=await f.service.importCatalog();expect(catalog.items.filter(row=>row.kind==='session')).toHaveLength(2);
 expect(f.store.directory().projects).toEqual([]);expect(f.store.directory().sessions).toEqual([]);
});
it('imports one selected child and its project without siblings, and never subscribes to future tasks',async()=>{
 const f=fixture();await f.service.importSelection({projectKeys:[],sessionIds:[first]});
 let directory=await f.service.list();expect(directory.projects).toMatchObject([{name:'论文',nativeProjectId:'p'}]);expect(directory.sessions.map(s=>s.nativeThreadId)).toEqual([first]);
 const id=directory.sessions[0].id;expect(f.store.settings(first).sessionId).toBe(id);
 f.sidebar.sections[0].projects[0].threads=[{...thread(first,'新标题'),updatedAt:'2099-01-01'},thread(second),thread(later)];
 directory=await new AppWorkspaceService(f.options).list();expect(directory.sessions).toHaveLength(1);expect(directory.sessions[0]).toMatchObject({id,title:'新标题'});
 const again=await f.service.importSelection({projectKeys:['codex:p'],sessionIds:[first]});expect(again.importedSessions).toBe(0);
 expect(f.store.directory().sessions).toHaveLength(1);
});
it('persists skipping initialization without enrolling any tasks on restart or native refresh',async()=>{
 const f=fixture();await f.service.importSelection({projectKeys:[],sessionIds:[]});
 f.store.close();const reopened=new WorkspaceStore(f.file);close.unshift(()=>reopened.close());
 const service=new AppWorkspaceService({...f.options,store:reopened}),directory=await service.list();
 expect(directory.importState).toEqual({completed:true});expect(directory.projects).toEqual([]);expect(directory.sessions).toEqual([]);
 reopened.refreshSidebar(f.sidebar);expect(reopened.directory().sessions).toEqual([]);
});
it('does not enroll unknown conversations when native history is viewed',async()=>{
 const f=fixture();f.store.captureKnown(await f.options.read(first));
 expect(f.store.directory().sessions).toEqual([]);expect(f.store.savedSnapshot(first)).toBeNull();
 await f.service.importSelection({projectKeys:[],sessionIds:[first]});
 f.store.captureKnown(await f.options.read(first));expect(f.store.savedSnapshot(first)?.items[0].text).toBe('记录');
 f.store.captureKnown(await f.options.read(second));expect(f.store.directory().sessions).toHaveLength(1);expect(f.store.savedSnapshot(second)).toBeNull();
});
it('preserves existing installations and their saved IDs without presenting first-run setup',async()=>{
 const f=fixture(),project=f.store.importProject('codex:p','旧项目',['/papers'],'p'),session=f.store.importSession(thread(first),project.id);
 f.store.capture(await f.options.read(first));f.store.close();
 const legacy=new DatabaseSync(f.file);legacy.exec('DROP TABLE IF EXISTS workspace_import_state');legacy.close();
 const reopened=new WorkspaceStore(f.file);close.unshift(()=>reopened.close());
 const directory=await new AppWorkspaceService({...f.options,store:reopened}).list();
 expect(directory.importState).toEqual({completed:true});expect(directory.sessions).toHaveLength(1);expect(directory.sessions[0].id).toBe(session.id);expect(directory.projects[0].id).toBe(project.id);
 expect(reopened.savedSnapshot(first)?.items[0].text).toBe('记录');
});
it('rejects stale or unauthorized selections atomically and allows skipping while an Agent is offline',async()=>{
 const f=fixture();await expect(f.service.importSelection({projectKeys:['codex:p'],sessionIds:[first,'missing']})).rejects.toMatchObject({status:409});
 expect(f.store.directory().projects).toEqual([]);
 await expect(f.service.importSelection({projectKeys:[],sessionIds:[first]},()=>{throw Object.assign(Error('denied'),{status:403});})).rejects.toMatchObject({status:403});
 expect(f.store.directory().sessions).toEqual([]);
 const offline=new AppWorkspaceService({...f.options,readSidebar:async()=>{throw Error('offline');}});
 await expect(offline.importCatalog()).rejects.toMatchObject({status:503});
 await offline.importSelection({projectKeys:[],sessionIds:[]});expect(f.store.directory().importState).toEqual({completed:true});
});
it('imports an explicitly selected directory-based project without importing its unselected tasks',async()=>{
 const f=fixture();f.sidebar.sections[0].projects[0].source='workspace-fallback';
 await f.service.importSelection({projectKeys:['cwd:/papers'],sessionIds:[]});
 expect(f.store.directory().projects).toMatchObject([{name:'论文',roots:['/papers']}]);expect(f.store.directory().sessions).toEqual([]);
});
it('keeps the selected project binding when a pinned section repeats the same native conversation',async()=>{
 const f=fixture();f.sidebar.sections.unshift({id:'pinned',name:'置顶',kind:'pinned',projects:[],threads:[thread(first)]});
 await f.service.importSelection({projectKeys:[],sessionIds:[first]});
 const directory=f.store.directory();expect(directory.projects).toHaveLength(1);expect(directory.projects[0].nativeProjectId).toBe('p');expect(directory.sessions[0].projectId).toBe(directory.projects[0].id);
});
it('never implicitly imports projects during a connection of an App-owned session',async()=>{
 const f=fixture(),project=f.store.createProjectDraft('own-project','App 项目',['/papers']);f.store.publishProject(project.id);
 const session=f.store.createSessionDraft('own-session',project.id,'App 会话','/papers');f.store.publishSession(session.id);
 const native={createProject:async()=>({id:'app-native-project'}),createSession:async()=>({id:later})} as any;
 await new AppWorkspaceService({...f.options,native}).connect(session.id);
 expect(f.store.directory().projects.map(p=>p.name)).toEqual(['App 项目']);expect(f.store.directory().sessions.map(s=>s.nativeThreadId)).toEqual([later]);
});
it('pages the complete candidate inventory without writing App projects or selecting hidden rows',async()=>{
 const f=fixture();f.sidebar.sections[0].projects[0].threads=Array.from({length:225},(_,i)=>thread(`candidate-${i}`));
 const rows=[];let cursor:string|null|undefined;
 do{const page=await f.service.importCatalog(cursor??undefined);rows.push(...page.items);cursor=page.nextCursor;}while(cursor);
 expect(rows.filter(r=>r.kind==='session')).toHaveLength(225);expect(new Set(rows.map(r=>r.id)).size).toBe(226);expect(f.store.directory().projects).toEqual([]);
});
it('recovers an import receipt without rerunning enrollment and exposes the same guarded public/direct contract',async()=>{
 const f=fixture(),receipts=new RemoteReceipts(join(f.root,'receipts.sqlite'));close.unshift(()=>receipts.close());
 const execute=createRemoteDispatcher(createAgentWorkspaceHandlers({workspace:f.store,service:f.service,read:f.options.read}),receipts);
 const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.test',preview:false};
 const ctx={accessMode:'public' as const,csrfToken:'fixture',principal,signal:new AbortController().signal,assertAuthorized(){}};
 const call={...matchRemoteCall('POST','/api/workspace/imports',{projectKeys:[],sessionIds:[first],buildingId:'research'})!,requestId:randomUUID()};
 for(const method of ['GET','POST']){expect(isAllowedPublicRequest(method,'/api/workspace/imports')).toBe(true);expect(classifyRemoteRoute(method,'/api/workspace/imports')).toBe('business');}
 const result=await execute(call,ctx);expect(result).toMatchObject({status:200,body:{importedProjects:1,importedSessions:1,completed:true}});
 expect(await receipts.lookup(principal,call.requestId)).toEqual(result);
 const snapshot=f.store.townLayout(),room=f.store.directory().projects[0].id;expect(snapshot.layout!.assignments[room]).toBe('research');
 f.store.updateTownLayout({revision:snapshot.revision,layout:{...snapshot.layout!,assignments:{[room]:'school'}}});
 expect(await execute(call,ctx)).toEqual(result);expect(f.store.directory().sessions).toHaveLength(1);expect(f.store.townLayout().layout!.assignments[room]).toBe('school');
 const settings=matchRemoteCall('GET',`/api/workspace/codex/sessions/${second}/settings`)!;
 expect((await execute(settings,ctx)).status).toBe(404);expect(f.store.directory().sessions).toHaveLength(1);
});

it.each(['zcode','antigravity'] as const)('imports %s into a building from its own catalog, preserves native bindings, and rejects stale or mixed selections',async agent=>{
 const {options,store}=fixture();
 const prefix=agent==='zcode'?'sess_':'';
 const source=prefix+first,other=prefix+second;
 const records=[{id:source,title:'笔记',cwd:'/books'},{id:other,title:'未选择',cwd:'/books'}];
 const runtime={available:()=>true,imports:()=>records,create:async()=>{throw Error('must not start a new session');},
   list:()=>records,send:async()=>{},history:(id:string)=>({items:[{id,role:'assistant' as const,text:'旧记录',kind:'agentMessage',timestamp:null}],totalItems:1,coverage:'visible' as const,coverageNote:''})};
 const service=new AppWorkspaceService({...options,readSidebar:async()=>{throw Error('GPT offline');},[agent]:runtime});
 const catalog=await service.importCatalog(undefined,agent);
 expect(catalog.items.filter(s=>s.kind==='session').map(s=>s.id)).toEqual([source,other]);
 expect(store.directory().sessions).toHaveLength(0);
 const input={agent,projectKeys:[],sessionIds:[source],buildingId:'research'};
 await expect(service.importSelection({...input,sessionIds:[source,agent==='zcode'?first:'sess_'+first]})).rejects.toMatchObject({status:409});
 await expect(service.importSelection({...input,buildingId:'post-office'})).rejects.toMatchObject({status:409});
 expect(store.directory().projects).toHaveLength(0);
 expect(await service.importSelection(input)).toMatchObject({importedProjects:1,importedSessions:1});
 const session=store.directory().sessions[0];
 expect(session).toMatchObject({agent,nativeThreadId:null,cwd:'/books'});
 expect(store.desktopBinding(session.id,agent).id).toBe(source);
 expect((await service.read(session.id)).items[0].id).toBe(source);
 expect(store.townLayout().layout!.assignments[session.projectId]).toBe('research');
 store.renameWorkspaceSession(session.id,session.title,'已改名的笔记');
 const refreshed=await service.importCatalog(undefined,agent);
 expect(refreshed.items.filter(s=>s.kind==='session')).toMatchObject([
  {id:source,title:'已改名的笔记',imported:true},
  {id:other,title:'未选择',imported:false},
 ]);
 expect(records[0].title).toBe('笔记');
 expect(await service.importSelection({...input,buildingId:'office'})).toMatchObject({importedProjects:0,importedSessions:0});
 expect(store.townLayout().layout!.assignments[session.projectId]).toBe('office');
 expect(store.directory().sessions).toMatchObject([{id:session.id,title:'已改名的笔记'}]);
 expect(store.desktopBinding(session.id,agent).id).toBe(source);
 expect((await service.importCatalog(undefined,agent)).items.find(s=>s.id===source)).toMatchObject({title:'已改名的笔记',imported:true});
 records.pop();
 await expect(service.importSelection({...input,sessionIds:[other]})).rejects.toMatchObject({status:409});
});
