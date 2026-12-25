import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {CodexSidebarReader} from '../src/server/adapters/codex-sidebar';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {AppWorkspaceService} from '../src/server/app-workspace-service';
import type {CodexSidebar} from '../src/shared/codex-sidebar';
import type {SessionSummary} from '../src/shared/types';
import {UNGROUPED_PROJECT_ID} from '../src/shared/agent-workspace';

const cleanups:Array<()=>void>=[];
afterEach(()=>cleanups.splice(0).forEach(fn=>fn()));
function thread(title:string,overrides:Partial<SessionSummary>={}):SessionSummary{
 return {id:randomUUID(),provider:'codex',title,cwd:join(tmpdir(),'private-source'),model:null,updatedAt:new Date().toISOString(),
  archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:true,interrupt:true},...overrides};
}
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'codex-room-link-'));
 const store=new WorkspaceStore(join(dir,'workspace.sqlite'));
 cleanups.push(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 const room=(name:string,collaboration=false)=>{
  const p=store.createProjectDraft(randomUUID(),name,[join(dir,name)],collaboration);
  store.publishProject(p.id);return p;
 };
 const target=room('Target'),owner=room('Owner');
 const sidebar:CodexSidebar={sections:[{id:'all',kind:'threads',name:'All',projects:[],threads:[]}],
  preferences:{grouping:'project',chatSort:'updated_at',projectSort:'updated_at',pinnedSort:'updated_at'},
  total:0,loaded:0,partial:false,observedAt:new Date().toISOString(),source:'codex-local-state',note:''};
 const read=vi.fn(async()=>{throw Error('Must not read the conversation or start a new thread');});
 const readSidebar=vi.fn(async()=>sidebar),onChange=vi.fn();
 const service=new AppWorkspaceService({store,read,readSidebar,onChange});
 const link=(sourceSessionId:string)=>({requestId:randomUUID(),agent:'codex',sourceSessionId,projectId:target.id,title:'Link'});
 return {dir,store,room,target,owner,sidebar,section:sidebar.sections[0],read,readSidebar,onChange,service,link};
}

it('lists eligible native threads once without paths and preserves the original workspace identity on link and replay',async()=>{
 const {target,owner,section,store,read,readSidebar,onChange,service,link}=fixture();
 const known=thread('已有会话'),other=thread('未导入'),existing=store.importSession(known,owner.id);
 section.projects.push({id:'source',name:'Native',source:'codex-project',rootPaths:[other.cwd],threads:[known,other],count:2});
 section.threads.push(known,other);
 const options=await service.codexLinkOptions(target.id);
 expect(options.available).toBe(true);
 expect(options.sessions).toHaveLength(2);
 expect(options.sessions).toContainEqual({id:known.id,title:known.title,workspaceSessionId:existing.id,projectName:owner.name});
 expect(options.sessions).toContainEqual({id:other.id,title:other.title,projectName:'Native'});
 expect(JSON.stringify(options)).not.toContain('private-source');
 expect(store.directory().sessions).toHaveLength(1);
 const request=link(known.id),result=await service.createSession(request);
 expect(result).toMatchObject({connected:true,note:'',session:{id:existing.id,projectId:owner.id,nativeThreadId:known.id,cwd:known.cwd,title:known.title,linkedProjectIds:[target.id]}});
 expect((await service.codexLinkOptions(target.id)).sessions.map(s=>s.id)).toEqual([other.id]);
 readSidebar.mockRejectedValue(Error('offline'));
 await expect(service.createSession(request)).resolves.toEqual(result);
 await expect(service.createSession({...request,title:'changed'})).rejects.toMatchObject({status:409});
 expect(readSidebar).toHaveBeenCalledTimes(3);
 expect(read).not.toHaveBeenCalled();
 expect(onChange).toHaveBeenCalledTimes(1);
 expect(store.directory().sessions).toHaveLength(1);
});

it('enrolls only the selected native summary, tolerates a concurrent replay and never starts another Codex session',async()=>{
 const {store,service,section,target,link,read,onChange}=fixture();
 const selected=thread('原始会话'),unselected=thread('其他');
 section.threads.push(selected,unselected);
 const request=link(selected.id);
 const [a,b]=await Promise.all([service.createSession(request),service.createSession(request)]);
 expect(a).toEqual(b);
 expect(a).toMatchObject({connected:true,note:'',session:{nativeThreadId:selected.id,projectId:target.id,cwd:selected.cwd,title:selected.title}});
 expect(store.directory().sessions).toHaveLength(1);
 expect(store.hasNativeSession(unselected.id)).toBe(false);
 expect(onChange).toHaveBeenCalledTimes(1);
 expect(read).not.toHaveBeenCalled();
 await expect(service.createSession(link(selected.id))).rejects.toMatchObject({status:409});
});

it('prevents stale, hidden and cross-scope bindings even through a duplicate sidebar entry',async()=>{
 const {store,service,section,room,owner,target,link,readSidebar}=fixture();
 const collab=room('Collaboration',true),removed=room('Removed');
 const hidden=thread('hidden'),archived=thread('archived',{archived:true}),deleted=thread('deleted'),local=thread('already here');
 const stale=thread('stale'),notCodex=thread('other',{provider:'zcode'}),bad=thread('invalid',{id:'bogus'});
 const alreadyArchived=thread('old'),unreadable=thread('denied',{capabilities:{read:false,send:false,interrupt:false}});
 store.importSession(hidden,collab.id);
 store.importSession(local,target.id);
 store.importSession(stale,removed.id);
 store.importSession({...alreadyArchived,archived:true},owner.id);
 store.removeProject(removed.id);store.deleteNativeSession(deleted.id);
 const blocked=[hidden,archived,deleted,local,stale,notCodex,bad,alreadyArchived,unreadable];
 section.threads.push(...blocked);
 expect((await service.codexLinkOptions(target.id)).sessions).toEqual([]);
 for(const value of blocked)await expect(service.createSession(link(value.id))).rejects.toThrow();
 readSidebar.mockClear();
 for(const id of [collab.id,removed.id,UNGROUPED_PROJECT_ID]){
  await expect(service.codexLinkOptions(id)).rejects.toThrow();
  await expect(service.createSession({...link(randomUUID()),projectId:id})).rejects.toThrow();
 }
 expect(readSidebar).not.toHaveBeenCalled();
});

it('rejects conflicting or pinned copies of inaccessible sources and keeps host paths out of picker labels',async()=>{
 const {store,service,section,room,target}=fixture();
 const hidden=room('Shared',true);
 store.bindProject(hidden.id,'collaboration');
 const pinned=thread('private'),ambiguous=thread('conflict');
 const regular=thread('ordinary'),namedAfterPath=thread(regular.cwd);
 section.projects.push(
  {id:'collaboration',name:hidden.name,source:'codex-project',rootPaths:hidden.roots,threads:[pinned],count:1},
  {id:'ordinary',name:regular.cwd,source:'codex-project',rootPaths:[regular.cwd],threads:[regular,namedAfterPath,ambiguous],count:3}
 );
 section.threads.push(pinned,{...ambiguous,cwd:join(tmpdir(),'other')});
 const {sessions}=await service.codexLinkOptions(target.id);
 expect(sessions).toEqual([{id:regular.id,title:regular.title},{id:namedAfterPath.id,title:'Codex'}]);
});

it('checks host authority again after loading and rejects a thread which disappeared before submission',async()=>{
 const {section,service,store,target,link,onChange}=fixture();
 const old=thread('原会话');
 section.threads.push(old);
 expect((await service.codexLinkOptions(target.id)).sessions).toHaveLength(1);
 const request=link(old.id);
 const check=vi.fn().mockImplementationOnce(()=>{}).mockImplementation(()=>{throw Error('revoked');});
 await expect(service.createSession(request,check)).rejects.toThrow('revoked');
 section.threads.length=0;
 await expect(service.createSession(request)).rejects.toMatchObject({status:409});
 expect(store.directory().sessions).toEqual([]);
 expect(onChange).not.toHaveBeenCalled();
});

it('works without a native sidebar for existing authorized bindings only',async()=>{
 const {store,owner,target,read,link}=fixture();
 const service=new AppWorkspaceService({store,read});
 expect(await service.codexLinkOptions(target.id)).toEqual({available:false,sessions:[]});
 const known=thread('Saved');
 const saved=store.importSession(known,owner.id);
 expect(await service.codexLinkOptions(target.id)).toMatchObject({available:true,sessions:[{id:known.id,workspaceSessionId:saved.id}]});
 await expect(service.createSession(link(randomUUID()))).rejects.toMatchObject({status:409});
 expect((await service.createSession(link(known.id))).session.id).toBe(saved.id);
});

it.each(['pinned','custom','list','connection'])('keeps original host project restrictions in the %s sidebar',async mode=>{
 const {dir,store,room,target,service,readSidebar,link}=fixture();
 const hidden=room('Collaboration',true),removed=room('Removed');
 store.bindProject(hidden.id,'hidden-native');store.bindProject(removed.id,'removed-native');
 store.removeProject(removed.id);
 const ids=[randomUUID(),randomUUID(),randomUUID()];
 const db=new DatabaseSync(join(dir,'state_5.sqlite'));
 try{
  db.exec("CREATE TABLE threads(id TEXT,title TEXT,cwd TEXT,project_id TEXT,is_pinned INT,thread_section_id TEXT); CREATE TABLE thread_sections(id TEXT,name TEXT); INSERT INTO thread_sections VALUES ('work','Work')");
  const insert=db.prepare('INSERT INTO threads VALUES(?,?,?,?,?,?)');
  for(const [i,project] of [null,'removed-native','ordinary-native'].entries()){
   insert.run(ids[i],'Title '+i,dir,project,Number(mode==='pinned'),mode==='custom'?'work':null);
  }
 }finally{db.close();}
 const state={
  'local-projects':{legacy:{name:'Shared'},'removed-native':{name:'Old'},'ordinary-native':{name:'Ordinary'}},
  'app-server-project-id-by-legacy-project-id-by-host':{['local:'+dir]:{legacy:'hidden-native'}},
  // The first thread has a legacy assignment only. For the second the
  // desktop has switched projects but the native index is still restricted.
  'thread-project-assignments':{
   [ids[0]]:{projectKind:'local',projectId:'legacy'},
   [ids[1]]:{projectKind:'local',projectId:'ordinary-native'}
  },
  'electron-persisted-atom-state':{'flat-project-sidebar-preferences-v1':{mode}}
 };
 writeFileSync(join(dir,'.codex-global-state.json'),JSON.stringify(state));
 const reader=new CodexSidebarReader({codexHome:dir});
 readSidebar.mockImplementation(()=>reader.read({archived:'all'}));
 const sidebar=await reader.read();
 const rows=sidebar.sections.find(section=>section.kind===(mode==='pinned'||mode==='custom'?mode:'threads'))?.threads;
 expect(rows).toHaveLength(3);
 expect(JSON.stringify(rows)).not.toMatch(/hidden-native|removed-native|legacy/);
 expect((await service.codexLinkOptions(target.id)).sessions.map(s=>s.id)).toEqual([ids[2]]);
 for(const id of ids.slice(0,2))await expect(service.createSession(link(id))).rejects.toMatchObject({status:409});
 expect(store.directory().sessions).toEqual([]);
});
