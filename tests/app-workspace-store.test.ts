import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkspaceStore} from '../src/server/agent-workspace';
import type {SessionDetail,SessionSummary} from '../src/shared/types';
import {SessionAttentionStore} from '../src/client/session-attention';
const roots:string[]=[],stores:WorkspaceStore[]=[];
afterEach(()=>{stores.splice(0).forEach(s=>s.close());roots.splice(0).forEach(r=>rmSync(r,{recursive:true,force:true}));});
function setup(){const root=mkdtempSync(join(tmpdir(),'app-catalog-'));roots.push(root);const file=join(root,'workspace.sqlite');const store=new WorkspaceStore(file);stores.push(store);return {store,file};}
const native=(id='native-1'):SessionSummary=>({id,provider:'codex',title:'修改论文',cwd:'/papers',model:'gpt',updatedAt:'2026-10-18T01:00:00Z',archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:true,interrupt:true}});
it('lists App projects and unbound sessions durably without a native catalog',()=>{
 const {store,file}=setup();const p=store.createProjectDraft('p','论文',['/papers']);store.publishProject(p.id);
 const s=store.createSessionDraft('s',p.id,'修改论文','/papers');store.publishSession(s.id);
 expect(store.directory().sessions).toMatchObject([{id:s.id,nativeThreadId:null,agent:'codex'}]);
 store.close();const reopened=new WorkspaceStore(file);stores.push(reopened);
 expect(reopened.directory().projects).toMatchObject([{id:p.id,name:'论文'}]);
 expect(reopened.getSession(s.id)).toMatchObject({id:s.id,projectId:p.id});
});
it('preserves published App identities when native import wins the binding race',()=>{
 const {store}=setup();const p=store.createProjectDraft('p','论文',['/papers']);store.publishProject(p.id);
 const importedP=store.importProject('codex:np','论文',['/papers'],'np');
 const s=store.createSessionDraft('s',p.id,'修改论文','/papers');store.publishSession(s.id);
 const importedS=store.importSession(native(),importedP.id);
 store.bindProject(p.id,'np');store.bindSession(s.id,'native-1');
 expect(store.getProject(importedP.id)?.id).toBe(p.id);
 expect(store.getSession(importedS.id)?.id).toBe(s.id);
 expect(store.directory().projects).toHaveLength(1);expect(store.directory().sessions).toHaveLength(1);
 expect(store.settings('native-1').sessionId).toBe(s.id);
 expect(store.createSessionDraft('s',p.id,'修改论文','/papers').id).toBe(s.id);
 expect(()=>store.bindSession(s.id,'wrong')).toThrow();
});
it('retains imported records across empty refreshes and exposes latest archive/search state',()=>{
 const {store}=setup();const first=store.importSession(native());store.importSidebar({sections:[]} as never);
 expect(store.directory().sessions[0].id).toBe(first.id);
 store.importSession({...native(),archived:true,updatedAt:'2026-10-18T02:00:00Z'});
 expect(store.directory().sessions[0]).toMatchObject({archived:true,title:'修改论文',summary:{state:'idle'}});
 expect(store.getSession('missing')).toBeNull();
});
it('keeps unpublished failed native drafts out of the App catalog',()=>{
 const {store}=setup();const p=store.createProjectDraft('p','pending',['/pending']);
 store.createSessionDraft('s',p.id,'pending','/pending');
 expect(store.directory()).toMatchObject({projects:[],sessions:[]});
});
it('retains an imported empty project as an App project',()=>{
 const {store}=setup();const p=store.importProject('cwd:/empty','空项目',['/empty']);
 expect(store.directory().projects.map(row=>row.id)).toEqual([p.id]);
});
it('removes only the grouping, preserves all sessions and execution bindings through restart, and restores it',()=>{
 const {store,file}=setup(),p=store.importProject('codex:removed','论文',['/papers'],'removed');
 const live=store.importSession(native(),p.id),archived=store.importSession({...native('native-archived'),archived:true},p.id);
 const pending=store.createSessionDraft('pending',p.id,'待连接','/papers');store.publishSession(pending.id);
 store.capture(conversation());const before=store.savedSnapshot('native-1');
 expect(store.removeProject(p.id)).toEqual({projectId:p.id,removed:true,preservedSessions:3});
 const removed=store.directory();expect(removed.projects).toMatchObject([{name:'未分组',systemGroup:'ungrouped',roots:[],nativeProjectId:null}]);
 const group=removed.projects[0].id;expect(removed.sessions.map(s=>s.projectId)).toEqual([group,group,group]);
 expect(removed.sessions.find(s=>s.id===archived.id)?.archived).toBe(true);
 expect(store.getSession(pending.id)).toMatchObject({projectId:p.id,cwd:'/papers',nativeThreadId:null});
 expect(store.getSession(live.id)?.nativeThreadId).toBe('native-1');expect(store.savedSnapshot('native-1')).toEqual(before);
 store.importProject('codex:removed','论文',['/papers'],'removed');expect(store.directory().projects.map(p=>p.id)).toEqual([group]);
 expect(store.removeProject(p.id).preservedSessions).toBe(3);
 expect(()=>store.removeProject(group)).toThrow(/系统分组/);expect(()=>store.restoreProject(group)).toThrow(/系统分组/);
 expect(()=>store.createSessionDraft('invalid',group,'invalid','/')).toThrow();
 store.close();const reopened=new WorkspaceStore(file);stores.push(reopened);expect(reopened.directory().projects[0].id).toBe(group);
 expect(reopened.restoreProject(p.id)).toEqual({projectId:p.id,removed:false,preservedSessions:3});
 expect(reopened.directory().projects.map(p=>p.id)).toEqual([p.id]);expect(reopened.directory().sessions.every(s=>s.projectId===p.id)).toBe(true);
});
it.each([true,false])('carries removed state across native binding identity reconciliation (published=%s)',published=>{
 const {store}=setup(),own=store.createProjectDraft('own','论文',['/papers']);if(published)store.publishProject(own.id);
 const imported=store.importProject('codex:native','论文',['/papers'],'native');
 store.removeProject(published?imported.id:own.id);store.bindProject(own.id,'native');
 store.importSession(native(),published?imported.id:own.id);
 expect(store.directory().projects.some(p=>p.systemGroup!=='ungrouped')).toBe(false);
 expect(store.directory().sessions[0].projectId).toBe(store.directory().projects[0]?.id);
 const canonical=store.getProject(own.id)!;expect(canonical).not.toBeNull();
 const requestedProjectId=published?imported.id:own.id;
 expect(store.restoreProject(requestedProjectId)).toMatchObject({requestedProjectId,projectId:canonical.id,removed:false});
 expect(store.directory().projects.map(p=>p.id)).toEqual([canonical.id]);
});
it('does not resurrect removed projects when the native sidebar repairs an explicit legacy mapping',()=>{
 const {store}=setup(),legacy=store.importProject('codex:legacy','论文',['/papers'],'legacy'),duplicate=store.importProject('codex:native','论文',['/papers'],'native');
 store.removeProject(duplicate.id);
 store.importSidebar({sections:[{projects:[{id:'legacy',nativeProjectId:'native',source:'codex-project',name:'论文',rootPaths:['/papers'],threads:[native()]}],threads:[]}]} as never);
 expect(store.directory().projects).toMatchObject([{systemGroup:'ungrouped'}]);
 expect(store.restoreProject(duplicate.id).projectId).toBe(legacy.id);expect(store.directory().projects[0].id).toBe(legacy.id);
});
it.each([
 ['codex-project','workspace-fallback'],
 ['workspace-fallback','codex-project'],
] as const)('keeps retained sessions ungrouped when native directory changes from %s to %s without hiding another session at the same cwd',(beforeSource,afterSource)=>{
 const {store}=setup(),retained={...native(),state:'inProgress' as const,latestTurn:{id:'turn-1',status:'inProgress' as const,ordinal:1}};
 const sidebar=(source:'codex-project'|'workspace-fallback',threads:SessionSummary[])=>({sections:[{projects:[{id:source==='codex-project'?'legacy':'fallback',source,name:source==='codex-project'?'原生项目':'目录项目',rootPaths:['/papers'],threads}],threads:[]}]});
 store.importSidebar(sidebar(beforeSource,[retained]) as never);
 const record=store.directory().sessions[0],original=store.getProject(record.projectId)!;
 store.removeProject(original.id);
 const ungrouped=store.directory().projects[0].id;
 const refreshed={...retained,title:'更新后的保留会话',archived:true,state:'idle' as const,latestTurn:{id:'turn-1',status:'completed' as const,ordinal:1}};
 store.importSidebar(sidebar(afterSource,[refreshed,native('same-cwd-other-thread')]) as never);
 const directory=store.directory(),saved=store.getSession(record.id)!;
 expect(saved).toMatchObject({projectId:original.id,cwd:'/papers',nativeThreadId:retained.id,title:'更新后的保留会话',archived:true,summary:{latestTurn:{id:'turn-1',status:'completed'}}});
 expect(directory.sessions.find(s=>s.id===record.id)?.projectId).toBe(ungrouped);
 expect(directory.projects.some(p=>p.id===original.id)).toBe(false);
 const other=directory.sessions.find(s=>s.nativeThreadId==='same-cwd-other-thread')!;
 expect(other.projectId).not.toBe(ungrouped);expect(directory.projects.find(p=>p.id===other.projectId)?.systemGroup).toBeUndefined();
 expect(directory.projects.some(p=>p.id===other.projectId)).toBe(true);
 expect(store.restoreProject(original.id)).toMatchObject({projectId:original.id,removed:false,preservedSessions:1});
 expect(store.directory().sessions.find(s=>s.id===record.id)?.projectId).toBe(original.id);
});
it('does not create an empty fallback shell when its only native thread belongs to a removed project',()=>{
 const {store}=setup(),retained=native();
 store.importSidebar({sections:[{projects:[{id:'legacy',source:'codex-project',name:'原生项目',rootPaths:['/papers'],threads:[retained]}],threads:[]}]} as never);
 const session=store.directory().sessions[0],original=store.getProject(session.projectId)!;
 store.removeProject(original.id);
 store.importSidebar({sections:[{projects:[{id:'fallback',source:'workspace-fallback',name:'目录项目',rootPaths:['/papers'],threads:[{...retained,title:'更新的保留会话'}]}],threads:[]}]} as never);
 const directory=store.directory();
 expect(directory.projects).toMatchObject([{name:'未分组',systemGroup:'ungrouped'}]);expect(directory.projects).toHaveLength(1);
 expect(directory.sessions).toMatchObject([{id:session.id,projectId:directory.projects[0].id,title:'更新的保留会话'}]);
 expect(store.getSession(session.id)?.projectId).toBe(original.id);
 // A genuinely empty native project is still a saved project, irrespective of cwd.
 store.importSidebar({sections:[{projects:[{id:'empty-native',source:'codex-project',name:'空原生项目',rootPaths:['/papers'],threads:[]}],threads:[]}]} as never);
 expect(store.directory().projects.find(p=>p.nativeProjectId==='empty-native')?.name).toBe('空原生项目');
 // An existing fallback can still own another saved session omitted by this refresh.
 const fallback=store.importProject('cwd:/papers','已有目录项目',['/papers']),other=store.importSession(native('unseen-fallback-thread'),fallback.id);
 store.importSidebar({sections:[{projects:[{id:'fallback',source:'workspace-fallback',name:'目录项目',rootPaths:['/papers'],threads:[retained]}],threads:[]}]} as never);
 expect(store.directory().projects.some(p=>p.id===fallback.id)).toBe(true);expect(store.getSession(other.id)?.projectId).toBe(fallback.id);
});
function conversation():SessionDetail{
 return {session:{...native(),state:'inProgress'},latestTurn:{id:'turn-1',status:'inProgress',ordinal:1},
  items:[{id:'message-1',role:'assistant',kind:'agentMessage',text:'正在处理',timestamp:null}],
  coverage:'complete',coverageNote:'fixture',totalItems:1,observedAt:'2026-10-18T01:00:01Z',
  usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'fixture',note:''}};
}
it('keeps the session spinner running when conversation refreshes interleave with catalog refreshes',()=>{
 const {store}=setup(),detail=conversation(),attention=new SessionAttentionStore();
 const sidebarSummary={...detail.session,latestTurn:detail.latestTurn};
 const current=()=>store.directory().sessions[0].summary!;
 for(let i=0;i<3;i++){
  store.importSession(sidebarSummary);
  attention.observe([current()],detail.observedAt);
  expect(attention.indicator(current())).toBe('running');
  // Codex puts the current turn on the detail, outside detail.session.
  store.capture({...detail,observedAt:`2026-10-18T01:00:0${i+2}Z`});
  expect(current().latestTurn).toEqual({id:'turn-1',status:'inProgress',ordinal:1});
  expect(attention.indicator(current())).toBe('running');
 }
});
it.each(['completed','interrupted','failed','unknown'] as const)('stops the session spinner on a captured %s turn before the next catalog refresh',status=>{
 const {store}=setup(),detail=conversation(),attention=new SessionAttentionStore();
 store.importSession({...detail.session,latestTurn:detail.latestTurn});
 attention.observe([store.directory().sessions[0].summary!],detail.observedAt);
 store.capture({...detail,latestTurn:{id:'turn-1',status,ordinal:1}});
 const current=store.directory().sessions[0].summary!;
 expect(current.latestTurn).toEqual({id:'turn-1',status,ordinal:1});
 expect(attention.indicator(current)).toBe(status==='completed'?'unread':undefined);
});
it('does not retain a stale summary turn when a conversation explicitly has no known turn',()=>{
 const {store}=setup(),detail=conversation();
 store.capture({...detail,session:{...detail.session,latestTurn:detail.latestTurn},latestTurn:null});
 expect(store.directory().sessions[0].summary?.latestTurn).toBeNull();
});
it('retains summary-only turn metadata from detail sources that omit the top-level turn',()=>{
 const {store}=setup(),detail=conversation();
 store.capture({...detail,session:{...detail.session,latestTurn:detail.latestTurn},latestTurn:undefined});
 expect(store.directory().sessions[0].summary?.latestTurn).toEqual({id:'turn-1',status:'inProgress',ordinal:1});
});
it.each(['completed','interrupted','failed'] as const)('does not restart a %s turn when an older running response arrives last',status=>{
 const {store}=setup(),detail=conversation(),attention=new SessionAttentionStore();
 store.importSession({...detail.session,latestTurn:detail.latestTurn});
 attention.observe([store.directory().sessions[0].summary!],detail.observedAt);
 store.capture({...detail,latestTurn:{id:'turn-1',status,ordinal:1},observedAt:'2026-10-18T01:00:03Z'});
 store.capture(detail);
 let current=store.directory().sessions[0].summary!;
 expect(current.latestTurn).toEqual({id:'turn-1',status,ordinal:1});
 expect(attention.indicator(current)).toBe(status==='completed'?'unread':undefined);
 // Sidebar imports use the same lifecycle ordering, but metadata may still advance.
 store.importSession({...detail.session,title:'更新的标题',updatedAt:'2026-10-18T01:00:04Z',latestTurn:detail.latestTurn});
 current=store.directory().sessions[0].summary!;
 expect(current.title).toBe('更新的标题');
 expect(current.latestTurn?.status).toBe(status);
});
it('does not let a delayed older turn replace the current turn or block a genuinely new task',()=>{
 const {store}=setup(),detail=conversation(),attention=new SessionAttentionStore();
 store.capture({...detail,latestTurn:{id:'turn-1',status:'completed',ordinal:1}});
 store.capture({...detail,latestTurn:{id:'turn-2',status:'inProgress',ordinal:2}});
 store.capture({...detail,latestTurn:{id:'turn-1',status:'completed',ordinal:1}});
 const current=store.directory().sessions[0].summary!;
 expect(current.latestTurn).toEqual({id:'turn-2',status:'inProgress',ordinal:2});
 expect(attention.indicator(current)).toBe('running');
});
it.each([
 {id:'turn-1',status:'completed',ordinal:1},
 {id:'turn-2',status:'inProgress',ordinal:2},
] as const)('accepts lifecycle progress $id/$status even when detail metadata is older',latestTurn=>{
 const {store}=setup(),detail=conversation();
 store.importSession({...detail.session,title:'当前标题',cwd:'/current',archived:true,updatedAt:'2026-10-18T01:00:03Z',latestTurn:detail.latestTurn});
 store.capture({...detail,latestTurn,observedAt:'2026-10-18T01:00:04Z'});
 expect(store.directory().sessions[0]).toMatchObject({
  title:'当前标题',cwd:'/current',archived:true,updatedAt:'2026-10-18T01:00:03Z',
  summary:{title:'当前标题',cwd:'/current',archived:true,updatedAt:'2026-10-18T01:00:03Z',latestTurn},
 });
});

it('keeps a room display name across imports, reopen, removal and undo without moving its chats',()=>{
 const {store,file}=setup();
 const p=store.importProject('codex:sample','同名',['/papers'],'sample');
 const other=store.importProject('codex:other','同名',['/other'],'other');
 const s=store.importSession(native(),p.id);
 const order=store.directory().projectOrderRevision;
 const input={name:'My room',expectedName:'同名'};
 expect(store.renameProject(p.id,input)).toEqual({projectId:p.id,name:input.name});
 expect(store.renameProject(p.id,input)).toEqual({projectId:p.id,name:input.name});
 expect(()=>store.renameProject(p.id,{...input,name:'Stale'})).toThrow(/名称已变化/);
 expect(store.importProject('codex:sample','Source',['/papers'],'sample')).toEqual({...p,name:input.name});
 expect(store.importProject('codex:other','Updated',['/other'],'other')).toEqual({...other,name:'Updated'});
 store.removeProject(p.id);
 expect(()=>store.renameProject(p.id,{expectedName:input.name,name:'Hidden'})).toThrow();
 store.restoreProject(p.id);
 const collaboration=store.createProjectDraft('team','同名',['/team'],true);
 store.publishProject(collaboration.id);
 expect(()=>store.renameProject(collaboration.id,input)).toThrow();
 store.removeProject(collaboration.id);
 store.close();const reopened=new WorkspaceStore(file);stores.push(reopened);
 expect(reopened.directory().projectOrderRevision).toBe(order);
 expect(reopened.getProject(p.id)).toEqual({...p,name:input.name});
 expect(reopened.getSession(s.id)).toMatchObject({projectId:p.id,cwd:s.cwd,nativeThreadId:s.nativeThreadId,title:s.title});
});
it('preserves a custom room name when a later desktop binding merges two project identities',()=>{
 const {store}=setup();
 const local=store.createProjectDraft('app','Local',['/papers']);store.publishProject(local.id);
 const imported=store.importProject('codex:np','Native',['/papers'],'np');
 store.renameProject(imported.id,{expectedName:'Native',name:'Custom'});
 store.bindProject(local.id,'np');
 expect(store.getProject(local.id)).toMatchObject({name:'Custom',nativeProjectId:'np'});
 expect(store.importProject('codex:np','Native',['/papers'],'np').name).toBe('Custom');
});
