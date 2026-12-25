import {fixtureOwner} from './fixtures/zcode-owner/transport';
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,writeFileSync,rmSync,realpathSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {HostZCode} from '../src/server/zcode-runtime';
const paths:string[]=[],stop:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const fn of stop.splice(0))await fn();for(const p of paths.splice(0))rmSync(p,{recursive:true,force:true});});
function setup(){
 const home=realpathSync(mkdtempSync(join(process.platform==='darwin'?'/private/tmp':tmpdir(),'zc-')));paths.push(home);
 const cwd=join(home,'room');mkdirSync(cwd);
 const executable=join(home,'fake.cjs');writeFileSync(executable,"throw Error('unexpected CLI')");
 mkdirSync(join(home,'.zcode/cli/db'),{recursive:true});
 const db=new DatabaseSync(join(home,'.zcode/cli/db/db.sqlite'));
 db.exec('CREATE TABLE session (id TEXT PRIMARY KEY,title TEXT,directory TEXT,time_updated INTEGER,parent_id TEXT,time_archived INTEGER,time_deleted INTEGER,task_type TEXT)');
 db.close();
 const runtime=new HostZCode(home,()=>executable,fixtureOwner(home));
 return {home,cwd,runtime};
}
const load=(name:string)=>import('./fixtures/zcode-owner/'+name+'.mjs');
it('never treats an installed CLI as a shared desktop',async()=>{
 const {runtime}=setup();
 expect(await runtime.connection()).toEqual({state:'unavailable',models:[]});
 expect(runtime.writable()).toBe(false);
});
it('requires a local project with exactly one matching primary root',async()=>{
 const {home,cwd}=setup();
 const {lookupProject}=await load('projects');
 mkdirSync(join(home,'.zcode/v2'),{recursive:true});
 const db=new DatabaseSync(join(home,'.zcode/v2/tasks-index.sqlite'));
 try{
  db.exec("CREATE TABLE projects(project_id TEXT,host_id TEXT,deleted INTEGER);CREATE TABLE project_roots(project_id TEXT,root_path TEXT,is_primary INTEGER)");
  const add=(id:string,host:string,primary=1,deleted=0)=>{
   db.prepare('INSERT INTO projects VALUES(?,?,?)').run(id,host,deleted);
   db.prepare('INSERT INTO project_roots VALUES(?,?,?)').run(id,cwd,primary);
  };
  add('remote','ssh');add('other','local',0);add('archived','local',1,1);
  expect(lookupProject(cwd,home)).toBeUndefined();
  add('match','local');expect(lookupProject(cwd,home)).toBe('match');
  add('duplicate','local');expect(lookupProject(cwd,home)).toBeUndefined();
 }finally{db.close();}
});
it('uses the desktop owner for the first and following turns with one durable native identity',async()=>{
 const {home,cwd,runtime}=setup();
 const {listen}=await load('index');
 const id='sess_'+randomUUID(),operation={sessionId:id,commandId:randomUUID()};
 const request=vi.fn(async(r:any)=>{
  if(r.op==='status')return {models:[{id:'z/m',name:'Desktop'}]};
  if(r.op==='wait')return {state:'completed'};
  if(r.op==='stop')return {stopped:true};
  if(r.op==='open')return {opened:true};
  if(r.op==='state')return {state:'running',executionId:'live-exec'};
  return {id,operation,accepted:true};
 });
 stop.push(await listen(home,request));
 const connection=await runtime.connection();
 expect(connection).toMatchObject({desktop:'shared',state:'ready',models:[{id:'z/m'}]});
 const local='sess_'+randomUUID();
 await runtime.create(local,cwd);
 expect(request.mock.calls.some(([r])=>r.op==='create')).toBe(false);
 const r1=randomUUID();
 const first=await runtime.send(local,cwd,'one',()=>{},{requestId:r1,title:'Desktop',linked:false});
 expect(first.sessionId).toBe(id);
 expect(await first.finished).toBe(true);
 const second=await runtime.send(id,cwd,'two',()=>{},{requestId:randomUUID(),linked:true,model:'z/m'});
 expect(await second.finished).toBe(true);
 expect(request.mock.calls.map(([r])=>r).filter(r=>['send','create'].includes(r.op))).toMatchObject([
  {op:'create',cwd,requestId:r1,text:'one',title:'Desktop'},{op:'send',id,cwd,text:'two',model:'z/m'}
 ]);
 const controller=new AbortController(),changed=vi.fn();
 runtime.observe(id,cwd,changed,controller.signal);
 await vi.waitFor(()=>expect(changed).toHaveBeenCalledWith('running'));
 await runtime.stop(id,cwd);
 controller.abort();
 expect(request).toHaveBeenCalledWith(expect.objectContaining({op:'stop',cwd,id,executionId:'live-exec'}));
});
it('keeps a disconnected desktop draft safe and does not send into a new session',async()=>{
 const {runtime,cwd}=setup();
 await expect(runtime.send('sess_old',cwd,'one',()=>{},{linked:true})).rejects.toMatchObject({delivery:'not-sent'});
});
it('upgrades an initial read to a live watch and drops late events on disconnect',async()=>{
 const {home,cwd,runtime}=setup();
 const {listen}=await load('index');
 const initial=vi.fn(),live=vi.fn(),controller=new AbortController();
 const id='sess_watch';
 let release!:()=>void;
 const pending=new Promise<void>(resolve=>{release=resolve;});
 const request=vi.fn(async()=>{await pending;return {state:'running'};});
 stop.push(await listen(home,request));
 runtime.observe(id,cwd,initial);
 runtime.observe(id,cwd,live,controller.signal);
 runtime.observe(id,cwd,initial);
 await vi.waitFor(()=>expect(request).toHaveBeenCalledTimes(1));
 release();
 await vi.waitFor(()=>expect(live).toHaveBeenCalledWith('running'));
 controller.abort();
 expect(initial).not.toHaveBeenCalled();
});
it('exercises an existing owner socket using an isolated protocol fixture',async()=>{
 const {home,cwd,runtime}=setup();
 const {listen}=await load('index');
 const {handleSessionRequest}=await load('sessions');
 const id='sess_'+randomUUID();
 const project={kind:'app',projectId:'project',sourceServerId:'local'};
 const session={kind:'app',sessionId:id,workspacePath:cwd,project};
 const operation={session,sessionId:id,commandId:'command'};
 const summary={session,status:'idle',availableActions:['sendToSession']};
 const sessions={
  listProjects:async()=>({projects:[{project}]}),
  readSession:async()=>({view:'summary',summary}),
  createSession:vi.fn(async({requestId})=>({session,requestId,operation,creation:'created',firstInput:'accepted'})),
  sendToSession:vi.fn(async({requestId})=>({session,requestId,operation,admission:'accepted'})),
  waitSessions:async()=>({operations:[{operation,status:'completed'}]}),
  openSession:vi.fn(async()=>({status:'opened'}))
 };
 const ctx={sessions,models:{list:async()=>[{id:'z/m',label:'Model'}]}};
 stop.push(await listen(home,(req:unknown)=>handleSessionRequest(ctx,req,()=>project.projectId)));
 const provisional='sess_'+randomUUID();
 await runtime.create(provisional,cwd);
 const requestId=randomUUID();
 const first=await runtime.send(provisional,cwd,'one',()=>{},{requestId,linked:false,recoverable:true});
 const db=new DatabaseSync(join(home,'.zcode/cli/db/db.sqlite'));
 db.prepare("INSERT INTO session VALUES(?,?,?,1,NULL,NULL,NULL,'interactive')").run(id,'Chat',cwd);
 db.close();
 const restarted=new HostZCode(home,()=>undefined,fixtureOwner(home));
 expect(restarted.recover(provisional,cwd,requestId)).toBe(id);
 expect(restarted.recover(provisional,cwd,randomUUID())).toBeUndefined();
 expect(restarted.recover(provisional,home,requestId)).toBeUndefined();
 expect(restarted.recover('sess_wrong',cwd,requestId)).toBeUndefined();
 expect(await first.finished).toBe(true);
 const followUp=await runtime.send(first.sessionId,cwd,'two',()=>{},{linked:true});
 expect(await followUp.finished).toBe(true);
 await runtime.open(followUp.sessionId,cwd);
 expect(sessions.createSession).toHaveBeenCalledTimes(1);
 expect(sessions.createSession).toHaveBeenCalledWith(expect.objectContaining({project,prompt:'one'}));
 expect(sessions.sendToSession).toHaveBeenCalledWith(expect.objectContaining({session,prompt:'two'}));
 expect(sessions.openSession).toHaveBeenCalledWith({session});
});
