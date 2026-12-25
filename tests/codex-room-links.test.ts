import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach,expect,it} from 'vitest';
import {WorkspaceStore} from '../src/server/agent-workspace.js';
import {UNGROUPED_PROJECT_ID} from '../src/shared/agent-workspace.js';
import type {SessionSummary} from '../src/shared/types.js';
import type {CodexSidebar} from '../src/shared/codex-sidebar.js';

const cleanup:Array<()=>void>=[];
afterEach(()=>{while(cleanup.length)cleanup.pop()!();});
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'codex-room-link-')),file=join(dir,'workspace.sqlite');
 cleanup.push(()=>rmSync(dir,{force:true,recursive:true}));
 const open=()=>{const db=new WorkspaceStore(file);cleanup.push(()=>db.close());return db;};
 const store=open(),owner=store.importProject('codex:origin','Original',['/source'],'origin');
 const target=store.importProject('codex:room','Target',['/room'],'room');
 const thread:SessionSummary={id:randomUUID(),provider:'codex',cwd:'/source',title:'Native title',model:'gpt',
  updatedAt:'2026-12-22T11:20:00Z',archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:false,interrupt:false}};
 const request=randomUUID(),title='Link request';
 return {open,store,owner,target,thread,request,title};
}

it('references the original workspace session and keeps its only execution binding and request receipt after restart',()=>{
 const {open,store,owner,target,thread,request,title}=fixture();
 const native=store.importSession(thread,owner.id);
 const before=store.settings(thread.id);
 expect(store.codexLinkReplay(request,target.id,title,thread.id)).toBeUndefined();
 const linked=store.linkCodexSession(request,target.id,title,thread.id);
 expect(linked).toMatchObject({...native,linkedProjectIds:[target.id]});
 expect(store.settings(thread.id)).toEqual(before);
 expect(store.createdNativeSession(thread.id)).toBe(false);
 expect(store.sessionCreatedBy(request)).toBeNull();
 expect(store.directory().sessions).toEqual([linked]);
 expect(store.getProject(target.id)?.roots).toEqual(['/room']);
 expect(store.linkCodexSession(request,target.id,title,thread.id)).toEqual(linked);
 expect(()=>store.linkCodexSession(randomUUID(),target.id,title,thread.id)).toThrow();
 expect(()=>store.linkCodexSession(randomUUID(),owner.id,title,thread.id)).toThrow();
 expect(()=>store.linkCodexSession(request,target.id,'other',thread.id)).toThrow();
 expect(()=>store.codexLinkReplay(request,target.id,title,randomUUID())).toThrow();
 expect(()=>store.createSessionDraft(request,target.id,title,'/room')).toThrow();
 const draftId=randomUUID();
 store.createSessionDraft(draftId,target.id,title,'/room');
 expect(()=>store.codexLinkReplay(draftId,target.id,title,thread.id)).toThrow();
 const third=store.importProject('codex:third','Third',['/new']);
 expect(()=>store.linkCodexSession(request,third.id,title,thread.id)).toThrow();
 store.linkCodexSession(randomUUID(),third.id,title,thread.id);
 store.renameNativeSession(thread.id,'Renamed');
 store.close();
 const reopened=open();
 expect(reopened.codexLinkReplay(request,target.id,title,thread.id)).toMatchObject({id:native.id,projectId:owner.id,title:'Renamed'});
 expect(reopened.getSession(native.id)?.linkedProjectIds?.sort()).toEqual([target.id,third.id].sort());
 expect(reopened.directory().sessions).toHaveLength(1);
});

it('enrolls only the requested native session and pins the selected room across sidebar and detail refreshes',()=>{
 const {store,thread,target,request,title}=fixture();
 expect(()=>store.linkCodexSession(request,target.id,title,thread.id)).toThrow();
 expect(store.directory().sessions).toHaveLength(0);
 const row=store.linkCodexSession(request,target.id,title,thread.id,thread);
 expect(row).toMatchObject({title:thread.title,cwd:thread.cwd,nativeThreadId:thread.id,projectId:target.id});
 expect(store.getSession(row.id)?.linkedProjectIds).toBeUndefined();
 expect(store.linkCodexSession(request,target.id,title,thread.id)).toEqual(row);
 expect(store.createdNativeSession(thread.id)).toBe(false);
 const updated={...thread,title:'Updated in Codex',updatedAt:'2026-12-23T12:00:00Z'};
 const sidebar:CodexSidebar={sections:[{id:'projects',kind:'projects',name:'Projects',threads:[],projects:[
  {id:'origin',name:'Source',source:'codex-project',rootPaths:['/source'],count:2,threads:[updated,{...thread,id:randomUUID()}]}
 ]}],total:2,loaded:2,partial:false,source:'codex-local-state',observedAt:updated.updatedAt,note:'',
  preferences:{grouping:'project',chatSort:'updated_at',projectSort:'updated_at',pinnedSort:'updated_at'}};
 store.refreshSidebar(sidebar);
 store.importSession(updated);
 expect(store.directory().sessions).toEqual([expect.objectContaining({id:row.id,projectId:target.id,title:updated.title,cwd:thread.cwd})]);
 expect(store.nativeSessionAffiliation(thread.id)).toBe('ordinary');
 expect(store.getProject(target.id)?.roots).toEqual(['/room']);
});

it('imports a selected native project without moving the room already hosting its conversation',()=>{
 const {store,thread,target,request,title}=fixture();
 const linked=store.linkCodexSession(request,target.id,title,thread.id,thread);
 const sibling=store.importSession({...thread,id:randomUUID(),title:'Unrelated'},target.id);
 const sidebar:CodexSidebar={sections:[{id:'projects',kind:'projects',name:'Projects',threads:[],projects:[
  {id:'other',name:'Source',source:'codex-project',rootPaths:[thread.cwd],count:1,threads:[thread]}
 ]}],total:1,loaded:1,partial:false,source:'codex-local-state',observedAt:thread.updatedAt,note:'',
  preferences:{grouping:'project',chatSort:'updated_at',projectSort:'updated_at',pinnedSort:'updated_at'}};
 store.updateTownLayout({revision:0,layout:{version:1,assignments:{[target.id]:'research'},windows:[],columns:2,positions:{}}});
 store.refreshSidebar(sidebar);
 expect(store.projectForNative('other')).toBeNull();
 expect(store.getSession(linked.id)?.linkedProjectIds).toBeUndefined();
 for(const buildingId of ['library','office'] as const){
  store.importSidebar(sidebar,{buildingId});
  const project=store.projectForNative('other')!;
  expect(store.townLayout().layout?.assignments).toMatchObject({[target.id]:'research',[project.id]:buildingId});
  expect(store.codexLinkReplay(request,target.id,title,thread.id)).toMatchObject({
   id:linked.id,projectId:target.id,linkedProjectIds:[project.id],nativeThreadId:thread.id,cwd:thread.cwd
  });
  expect(store.getSession(sibling.id)?.linkedProjectIds).toBeUndefined();
  expect(store.directory().sessions).toHaveLength(2);
 }
});

it('allows only visible ordinary rooms and readable, non-archived native Codex threads',()=>{
 const {store,thread,owner,target,request,title}=fixture();
 const shared=store.createProjectDraft(randomUUID(),'Shared',['/room'],true);
 store.publishProject(shared.id);
 const hidden=store.createProjectDraft(randomUUID(),'Hidden',['/hidden']);
 for(const roomId of [shared.id,hidden.id,UNGROUPED_PROJECT_ID,randomUUID()])
  expect(()=>store.linkCodexSession(request,roomId,title,thread.id,thread)).toThrow();
 for(const invalid of [{id:randomUUID()},{provider:'zcode' as const},{cwd:''},{archived:true},{capabilities:{...thread.capabilities,read:false}}])
  expect(()=>store.linkCodexSession(request,target.id,title,thread.id,{...thread,...invalid})).toThrow();
 expect(()=>store.linkCodexSession(request,target.id,title,'not-a-thread',{...thread,id:'not-a-thread'})).toThrow();
 expect(store.directory().sessions).toEqual([]);
 store.importSession(thread,shared.id);
 expect(()=>store.linkCodexSession(request,target.id,title,thread.id,thread)).toThrow();
 const archived={...thread,id:randomUUID(),archived:true};
 store.importSession(archived,owner.id);
 expect(()=>store.linkCodexSession(request,target.id,title,archived.id)).toThrow();
 const unreadable={...thread,id:randomUUID(),capabilities:{...thread.capabilities,read:false}};
 store.importSession(unreadable,owner.id);
 expect(()=>store.linkCodexSession(request,target.id,title,unreadable.id)).toThrow();
});

it('withdraws references when either room is removed or a thread is archived, without changing its original execution authority',()=>{
 const {store,owner,target,thread,request,title}=fixture();
 const row=store.importSession(thread,owner.id);
 expect(()=>store.linkCodexSession(request,target.id,title,thread.id,{...thread,cwd:'/changed'})).toThrow();
 store.linkCodexSession(request,target.id,title,thread.id);
 for(const room of [target,owner]){
  store.removeProject(room.id);
  expect(store.getSession(row.id)?.linkedProjectIds).toBeUndefined();
  expect(store.getSession(row.id)?.projectId).toBe(owner.id);
  expect(()=>store.codexLinkReplay(request,target.id,title,thread.id)).toThrow();
  expect(()=>store.linkCodexSession(randomUUID(),target.id,title,thread.id)).toThrow();
  store.restoreProject(room.id);
  expect(store.getSession(row.id)?.linkedProjectIds).toEqual([target.id]);
 }
 store.importSession({...thread,archived:true},target.id);
 expect(store.getSession(row.id)).toMatchObject({projectId:owner.id,archived:true});
 expect(store.getSession(row.id)?.linkedProjectIds).toBeUndefined();
 expect(()=>store.codexLinkReplay(request,target.id,title,thread.id)).toThrow();
 store.importSession(thread,target.id);
 expect(store.getSession(row.id)?.linkedProjectIds).toEqual([target.id]);
 store.deleteNativeSession(thread.id);
 expect(store.getSession(row.id)).toBeNull();
 expect(()=>store.linkCodexSession(randomUUID(),target.id,title,thread.id,thread)).toThrow();
 expect(()=>store.linkCodexSession(request,target.id,title,thread.id)).toThrow();
 expect(store.directory().sessions).toEqual([]);
});

it('protects a linked native owner against late creation bindings and follows a valid identity merge',()=>{
 const {store,owner,target,thread,request,title}=fixture();
 const row=store.importSession(thread,owner.id);
 store.linkCodexSession(request,target.id,title,thread.id);
 const shared=store.createProjectDraft(randomUUID(),'Shared',[thread.cwd],true);
 store.publishProject(shared.id);
 const cross=store.createSessionDraft(randomUUID(),shared.id,'Other',thread.cwd);
 store.publishSession(cross.id);
 expect(()=>store.bindSession(cross.id,thread.id)).toThrow();
 expect(store.nativeSessionAffiliation(thread.id)).toBe('ordinary');
 expect(store.getSession(cross.id)?.nativeThreadId).toBeNull();
 const moved=store.createSessionDraft(randomUUID(),owner.id,'Moved','/another');
 expect(()=>store.bindSession(moved.id,thread.id)).toThrow();
 const canonical=store.createSessionDraft(randomUUID(),owner.id,thread.title,thread.cwd);
 store.publishSession(canonical.id);
 store.bindSession(canonical.id,thread.id);
 expect(store.codexLinkReplay(request,target.id,title,thread.id)).toMatchObject({
  id:canonical.id,projectId:owner.id,nativeThreadId:thread.id,linkedProjectIds:[target.id]
 });
 expect(store.getSession(row.id)?.id).toBe(canonical.id);
 expect(store.directory().sessions.filter(s=>s.nativeThreadId===thread.id)).toHaveLength(1);
});

it('keeps room aliases canonical and rolls back a late merge into a collaboration project',()=>{
 const {store,owner,target,thread,request,title}=fixture();
 const native=store.importSession(thread,owner.id);
 store.linkCodexSession(request,target.id,title,thread.id);
 const canonical=store.createProjectDraft(randomUUID(),'Canonical',['/room']);
 store.publishProject(canonical.id);
 store.bindProject(canonical.id,'room');
 expect(store.getSession(native.id)?.linkedProjectIds).toEqual([canonical.id]);
 expect(store.codexLinkReplay(request,target.id,title,thread.id)?.id).toBe(native.id);
 const shared=store.createProjectDraft(randomUUID(),'Shared',['/source'],true);
 store.publishProject(shared.id);
 expect(()=>store.bindProject(shared.id,'origin')).toThrow();
 expect(store.nativeSessionAffiliation(thread.id)).toBe('ordinary');
 expect(store.getSession(native.id)?.projectId).toBe(owner.id);
 expect(store.getSession(native.id)?.linkedProjectIds).toEqual([canonical.id]);
});
