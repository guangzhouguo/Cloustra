import {afterEach,expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {WorkspaceStore} from '../src/server/agent-workspace';
import type {SessionDetail} from '../src/shared/types';
import type {CodexSidebar} from '../src/shared/codex-sidebar';

const roots:string[]=[];const stores:WorkspaceStore[]=[];
afterEach(()=>{for(const store of stores.splice(0))store.close();for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function fixture(){const root=mkdtempSync(join(tmpdir(),'workspace-mapping-'));roots.push(root);const file=join(root,'workspace.sqlite');const store=new WorkspaceStore(file);stores.push(store);return {file,store};}
function detail(id='native-a',observedAt='2026-10-17T12:00:00Z',revision=2):SessionDetail{return {
 session:{id,provider:'codex',title:'相同名称',cwd:'/project',model:'native-model',updatedAt:observedAt,archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:true,interrupt:true}},
 items:[{id:'item-1',turnId:'turn-1',role:'assistant',text:revision===2?'完成的回复':'较早的回复',revision,kind:'agentMessage',timestamp:observedAt}],
 coverage:'partial',coverageNote:'部分历史',totalItems:20,observedAt,
 usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'test',note:''},
};}

it('keeps distinct App identities for same-name projects and sessions, then restores mappings after restart',()=>{
 const {file,store}=fixture();
 const first=store.importProject('codex:p1','相同项目',['/a'],'p1');
 const second=store.importProject('codex:p2','相同项目',['/a'],'p2');
 expect(first.id).not.toBe(second.id);
 const a=store.importSession({...detail().session,cwd:'/a'},first.id);
 const b=store.importSession({...detail('native-b').session,cwd:'/a'},second.id);
 expect(a.id).not.toBe(b.id);expect(a.id).not.toBe('native-a');
 expect(store.importSession({...detail().session,cwd:'/a'},first.id).id).toBe(a.id);
 store.close();stores.splice(stores.indexOf(store),1);
 const reopened=new WorkspaceStore(file);stores.push(reopened);
 expect(reopened.settings('native-a')).toMatchObject({sessionId:a.id,projectId:first.id,agent:'codex'});
 expect(reopened.settings('native-b').projectId).toBe(second.id);
});

it('retains a local draft identity when Codex is bound later and rejects rebinding',()=>{
 const {store}=fixture();
 const project=store.createProjectDraft('create-p','论文',['/papers']);
 expect(store.createProjectDraft('create-p','论文',['/papers']).id).toBe(project.id);
 store.bindProject(project.id,'native-project');
 const session=store.createSessionDraft('create-s',project.id,'修改论文','/papers');
 expect(store.createSessionDraft('create-s',project.id,'修改论文','/papers').id).toBe(session.id);
 store.bindSession(session.id,'native-thread');
 expect(store.settings('native-thread')).toMatchObject({sessionId:session.id,projectId:project.id,title:'修改论文'});
 expect(()=>store.bindSession(session.id,'different-thread')).toThrow();
 expect(()=>store.createSessionDraft('create-s',project.id,'其他要求','/papers')).toThrow();
});

it('deduplicates native history, preserves older pages and rejects stale message revisions',()=>{
 const {store}=fixture();store.capture(detail());store.capture(detail());
 store.capturePage({threadId:'native-a',items:[{id:'older',turnId:'earlier-turn',role:'user',kind:'userMessage',text:'旧消息',timestamp:'2026-10-16T12:00:00Z'}],nextCursor:null,hasMore:false,observedAt:'2026-10-17T12:00:01Z'});
 store.capture(detail('native-a','2026-10-17T11:59:00Z',1));
 expect(store.savedMessages('native-a')).toHaveLength(2);
 expect(store.savedMessages('native-a').find(item=>item.id==='item-1')?.text).toBe('完成的回复');
 expect(store.savedSnapshot('native-a')?.coverage).toBe('partial');
 expect(store.savedSnapshot('native-a')?.observedAt).toBe('2026-10-17T12:00:00Z');
 expect(store.savedPages('native-a')).toMatchObject([{nextCursor:null,hasMore:false,items:[{id:'older'}]}]);
});

it('saves collaboration preferences per session with revision checks and no cross-session changes',()=>{
 const {store}=fixture();store.capture(detail());store.capture(detail('native-b'));
 const before=store.settings('native-a');
 const next=store.updateSettings('native-a',{revision:before.revision,collaboration:'execute_wait_reply'});
 expect(next.collaboration).toBe('execute_wait_reply');expect(next.revision).not.toBe(before.revision);
 expect(store.settings('native-b').collaboration).toBe('no_execute');
 expect(()=>store.updateSettings('native-a',{revision:before.revision,collaboration:'execute_reply'})).toThrow();
 expect(()=>store.updateSettings('native-a',{revision:next.revision,agent:'zcode'})).toThrow();
 expect(store.settings('native-a').agent).toBe('codex');
});

it('reconciles a native import arriving before its creation receipt without duplicating the published mapping',()=>{
 const {store}=fixture();
 const draft=store.createProjectDraft('create-p','论文',['/papers']);
 const native=store.importProject('codex:p','论文',['/papers'],'p');
 store.bindProject(draft.id,'p');
 expect(store.createProjectDraft('create-p','论文',['/papers']).id).toBe(native.id);
 const session=store.createSessionDraft('create-s',native.id,'修改论文','/papers');
 const imported=store.importSession(detail().session,native.id);
 store.bindSession(session.id,'native-a');
 expect(store.settings('native-a').sessionId).toBe(imported.id);
 expect(store.createSessionDraft('create-s',native.id,'修改论文','/papers').id).toBe(imported.id);
 expect(()=>store.importProject('codex:p','其他',['/x'],'other')).toThrow();
});

it.each(['antigravity','zcode'] as const)('keeps both rooms of a linked %s session out of collaboration merges',agent=>{
 const {store}=fixture();
 const owner=store.importProject('codex:origin','Owner',['/source'],'origin');
 const target=store.importProject('codex:room','Target',['/room'],'room');
 const source=agent==='zcode'?'sess_'+randomUUID():randomUUID();
 const id=store.linkDesktopSession(randomUUID(),owner.id,'Original','/source',source,agent);
 expect(store.linkDesktopSession(randomUUID(),target.id,'Original','/source',source,agent)).toBe(id);
 const shared=store.createProjectDraft(randomUUID(),'Shared',['/shared'],true);
 store.publishProject(shared.id);
 for(const nativeId of ['origin','room']){
  expect(()=>store.bindProject(shared.id,nativeId)).toThrow(/普通项目房间/);
  expect(store.getSession(id)).toMatchObject({projectId:owner.id,linkedProjectIds:[target.id]});
  expect(store.getProject(shared.id)?.nativeProjectId).toBeNull();
 }
 const ordinary=store.createProjectDraft(randomUUID(),'Ordinary',['/room']);
 store.publishProject(ordinary.id);
 store.bindProject(ordinary.id,'room');
 expect(store.getSession(id)).toMatchObject({projectId:owner.id,linkedProjectIds:[ordinary.id],cwd:'/source'});
 expect(store.desktopBinding(id,agent).id).toBe(source);
});

it('uses one fallback App project regardless of whether detail, creation or sidebar arrives first',()=>{
 for(const first of ['detail','sidebar','create']){
  const {store}=fixture(),thread=detail().session;
  const sidebar={sections:[{projects:[{id:'workspace:/project',source:'workspace-fallback',name:'project',rootPaths:['/project'],threads:[thread]}],threads:[]}]} as unknown as CodexSidebar;
  let expected:string;
  if(first==='sidebar'){store.importSidebar(sidebar);expected=store.settings(thread.id).projectId;}
  else if(first==='create')expected=store.importProject('cwd:/project','project',['/project']).id;
  else expected=store.importSession(thread).projectId;
  store.importSidebar(sidebar);store.capture(detail());
  expect(store.settings(thread.id).projectId).toBe(expected);
 }
});

it('repairs an explicitly mapped legacy project without replacing App or thread identities',()=>{
 const {store}=fixture();
 const legacy=store.importProject('codex:legacy','论文',['/project'],'legacy');
 const existing=store.importSession(detail().session,legacy.id);
 const draft=store.createSessionDraft('retry-session',legacy.id,'测试','/project');store.publishSession(draft.id);
 const sidebar={sections:[{projects:[{id:'legacy',nativeProjectId:'native-project',source:'codex-project',name:'论文',rootPaths:['/project'],threads:[detail().session]}],threads:[]}]} as unknown as CodexSidebar;
 store.importSidebar(sidebar);
 expect(store.getProject(legacy.id)).toMatchObject({id:legacy.id,nativeProjectId:'native-project'});
 expect(store.getSession(existing.id)).toMatchObject({id:existing.id,projectId:legacy.id,nativeThreadId:'native-a'});
 expect(store.getSession(draft.id)).toMatchObject({id:draft.id,projectId:legacy.id,nativeThreadId:null});
 expect(store.createSessionDraft('retry-session',legacy.id,'测试','/project').id).toBe(draft.id);
 expect(store.importProject('codex:native-project','论文',['/project'],'native-project').id).toBe(legacy.id);
 expect(store.directory().projects).toHaveLength(1);
});

it('merges an already imported native alias while keeping both App project references usable',()=>{
 const {store}=fixture();
 const legacy=store.importProject('codex:legacy','论文',['/project'],'legacy');
 const canonical=store.importProject('codex:native-project','论文',['/project'],'native-project');
 const existing=store.importSession(detail().session,canonical.id);
 const draft=store.createSessionDraft('retry-session',canonical.id,'测试','/project');store.publishSession(draft.id);
 store.importSidebar({sections:[{projects:[{id:'legacy',nativeProjectId:'native-project',source:'codex-project',name:'论文',rootPaths:['/project'],threads:[]}],threads:[]}]} as unknown as CodexSidebar);
 expect(store.getProject(legacy.id)).toMatchObject({id:legacy.id,nativeProjectId:'native-project'});
 expect(store.getProject(canonical.id)?.id).toBe(legacy.id);
 expect(store.getSession(existing.id)).toMatchObject({id:existing.id,projectId:legacy.id,nativeThreadId:'native-a'});
 expect(store.createSessionDraft('retry-session',canonical.id,'测试','/project').id).toBe(draft.id);
 expect(store.createSessionDraft('retry-session',legacy.id,'测试','/project').id).toBe(draft.id);
 expect(store.directory().projects).toHaveLength(1);
});

it('keeps a verified native rename in the App directory and saved snapshot when older reads arrive',()=>{
 const {store}=fixture();const before=detail();store.capture(before);
 const id=store.settings('native-a').sessionId;
 store.renameNativeSession('native-a','新名称');
 store.importSession(before.session);
 store.capture({...before,observedAt:'2099-01-01T00:00:00Z'});
 expect(store.getSession(id)).toMatchObject({title:'新名称',summary:{title:'新名称'}});
 expect(store.savedSnapshot('native-a')?.session.title).toBe('新名称');
});

it('keeps native deletions durable and rejects late imports without dropping other sessions',()=>{
 const {file,store}=fixture();store.capture(detail());store.capture(detail('native-b'));
 const id=store.settings('native-a').sessionId;
 const page={threadId:'native-a',items:detail().items,nextCursor:null,hasMore:false,observedAt:'2026-10-17T12:00:01Z'};
 store.capturePage(page,'before');store.deleteNativeSession('native-a');
 expect(store.getSession(id)).toBeNull();expect(store.savedSnapshot('native-a')).toBeNull();
 expect(store.savedMessages('native-a')).toEqual([]);expect(store.savedPages('native-a')).toEqual([]);expect(store.savedPage('native-a','before')).toBeNull();
 store.close();stores.splice(stores.indexOf(store),1);const reopened=new WorkspaceStore(file);stores.push(reopened);
 reopened.capture(detail());reopened.capturePage(page,'before');
 reopened.importSidebar({sections:[{projects:[],threads:[detail().session,detail('native-b').session]}]} as unknown as CodexSidebar);
 expect(reopened.directory().sessions.map(session=>session.nativeThreadId)).toEqual(['native-b']);
 expect(reopened.savedMessages('native-a')).toEqual([]);expect(()=>reopened.importSession(detail().session)).toThrow(/删除/);
 const project=reopened.importProject('cwd:/another','another',['/another']);
 const draft=reopened.createSessionDraft('late-create',project.id,'old','/another');
 expect(()=>reopened.bindSession(draft.id,'native-a')).toThrow(/删除/);
});


it('advances identical observation watermarks without rewriting payloads and rejects intermediate stale content after restart',()=>{
 const {file,store}=fixture(),first=detail();store.capture(first);
 const db=new DatabaseSync(file);
 try{
  db.exec(`CREATE TABLE payload_writes(kind TEXT);
   CREATE TRIGGER count_message_payload AFTER UPDATE OF body ON messages BEGIN INSERT INTO payload_writes VALUES('message'); END;
   CREATE TRIGGER count_snapshot_payload AFTER UPDATE OF detail ON snapshots BEGIN INSERT INTO payload_writes VALUES('snapshot'); END;`);
  db.exec("CREATE TRIGGER track_summary AFTER UPDATE OF summary ON sessions BEGIN INSERT INTO payload_writes VALUES('summary'); END;");
  const fresh={...first,observedAt:'2026-10-17T12:00:10Z'};
  for(let i=6;i<=10;i++)store.capture({...first,observedAt:`2026-10-17T12:00:${String(i).padStart(2,'0')}Z`});
  store.capture(fresh);
  expect(db.prepare('SELECT * FROM payload_writes').all()).toEqual([]);
  expect(store.savedSnapshot('native-a')?.observedAt).toBe(fresh.observedAt);
  store.close();const reopened=new WorkspaceStore(file);stores.push(reopened);
  const stale={...first,observedAt:'2026-10-17T12:00:05Z',items:[{...first.items[0],text:'stale same revision'}]};
  reopened.capture(stale);
  expect(reopened.savedMessages('native-a')[0].text).toBe(first.items[0].text);
  expect(reopened.savedSnapshot('native-a')).toMatchObject({observedAt:fresh.observedAt,items:first.items});
  const changed={...stale,observedAt:'2026-10-17T12:00:20Z',items:[{...first.items[0],text:'new same revision'}]};
  reopened.capture(changed);
  expect(reopened.savedMessages('native-a')[0].text).toBe('new same revision');
  expect(reopened.savedSnapshot('native-a')?.items[0].text).toBe('new same revision');
  expect(db.prepare('SELECT kind FROM payload_writes ORDER BY rowid').all().map(r=>r.kind)).toEqual(['message','snapshot']);
 }finally{db.close();}
});

it('retains per-item freshness across partial snapshots and upgrades existing snapshot rows without observation metadata',()=>{
 const {file,store}=fixture(),first=detail();store.capture(first);store.close();
 const legacy=new DatabaseSync(file);
 try{legacy.exec('DROP TABLE IF EXISTS workspace_observations');}finally{legacy.close();}
 const reopened=new WorkspaceStore(file);stores.push(reopened);
 expect(reopened.savedSnapshot('native-a')?.observedAt).toBe(first.observedAt);
 reopened.capture({...first,observedAt:'2026-10-17T12:00:10Z'});
 reopened.capture({...first,items:[],observedAt:'2026-10-17T12:00:20Z'});
 reopened.capturePage({threadId:'native-a',items:[{...first.items[0],text:'stale page'}],observedAt:'2026-10-17T12:00:05Z',hasMore:false,nextCursor:null});
 expect(reopened.savedMessages('native-a')[0].text).toBe(first.items[0].text);
 reopened.capturePage({threadId:'native-a',items:first.items,observedAt:'2026-10-17T12:00:30Z',hasMore:false,nextCursor:null});
 reopened.capture({...first,items:[{...first.items[0],text:'stale detail'}],observedAt:'2026-10-17T12:00:25Z'});
 expect(reopened.savedMessages('native-a')[0].text).toBe(first.items[0].text);
});
