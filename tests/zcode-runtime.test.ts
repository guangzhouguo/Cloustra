import {fixtureOwner} from './fixtures/zcode-owner/transport';
import {randomUUID} from 'node:crypto';
import {afterEach,expect,it} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {HostZCode} from '../src/server/zcode-runtime';

const folders:string[]=[];
afterEach(()=>{for(const folder of folders.splice(0))rmSync(folder,{recursive:true,force:true});});

function setup(){
  const home=realpathSync(mkdtempSync(join(process.platform==='darwin'?'/private/tmp':tmpdir(),'zc-')));folders.push(home);
  const cwd=join(home,'project'),root=join(home,'.zcode','cli','db'),cli=join(home,'fixture.cjs');
  mkdirSync(cwd);mkdirSync(root,{recursive:true});
  const db=new DatabaseSync(join(root,'db.sqlite'));
  db.exec("CREATE TABLE session (id TEXT PRIMARY KEY,title TEXT,directory TEXT,time_updated INTEGER,parent_id TEXT,time_archived INTEGER,time_deleted INTEGER,task_type TEXT)");
  db.exec(`CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,time_updated INTEGER,sequence INTEGER,data TEXT);
    CREATE TABLE part(id TEXT PRIMARY KEY,message_id TEXT,session_id TEXT,time_created INTEGER,time_updated INTEGER,sequence INTEGER,data TEXT)`);
  const insert=db.prepare('INSERT INTO session VALUES(?,?,?,123,NULL,NULL,NULL,?)');
  insert.run('sess_saved','saved',cwd,'interactive');insert.run('sess_other','other',home,'interactive');insert.run('sess_child','child',cwd,'subagent');
  insert.run('sess_cli','cli only',cwd,'interactive');insert.run('sess_remote','remote',cwd,'interactive');db.close();
  mkdirSync(join(home,'.zcode','v2'));
  const index=new DatabaseSync(join(home,'.zcode','v2','tasks-index.sqlite'));
  index.exec(`CREATE TABLE tasks(workspace_key TEXT,workspace_path TEXT,workspace_identity TEXT,host_id TEXT,
    task_id TEXT,title TEXT,updated_at INTEGER,archived INTEGER,deleted INTEGER,cli_deleted INTEGER,PRIMARY KEY(workspace_key,task_id))`);
  const task=index.prepare('INSERT INTO tasks VALUES(?,?,NULL,?,?,?,123,0,0,0)');
  task.run(cwd,cwd,'local','sess_saved','saved');task.run(home,home,'local','sess_other','other');
  task.run(cwd,cwd,'local','sess_child','child');task.run(cwd,cwd,'ssh','sess_remote','remote');index.close();
  writeFileSync(cli,"throw Error('independent process')");
  return {home,cwd,runtime:new HostZCode(home,()=>cli,fixtureOwner(home))};
}
const file='./fixtures/zcode-owner/index.mjs';
const {listen}=await import(/* @vite-ignore */ file);
it('retains folder-specific top-level history and never turns a missing binding into a new task',async()=>{
 const {home,cwd,runtime}=setup();
 expect(runtime.list(cwd)).toEqual([{id:'sess_saved',title:'saved'}]);
 expect(runtime.imports()).toHaveLength(2);
 const calls:string[]=[];
 const close=await listen(home,async(r:{op:string})=>{
  calls.push(r.op);throw Object.assign(Error(),{code:'SESSION',delivery:'not-sent'});
 });
 try{
  for(const id of ['sess_other','sess_child']){
   expect(()=>runtime.history(id,cwd,100)).toThrow();
   await expect(runtime.send(id,cwd,'用户消息',()=>{})).rejects.toMatchObject({delivery:'not-sent'});
  }
  await expect(runtime.send('sess_saved',cwd,'消息',()=>{throw Error('access revoked');})).rejects.toThrow('access revoked');
  await expect(runtime.send('sess_saved',cwd,'消息',()=>{},{linked:false})).rejects.toMatchObject({delivery:'not-sent'});
  expect(calls).toEqual(['send']);
 }finally{await close();}
});
it('requires a grant and model, rechecks the same native identity and reports lost replies conservatively',async()=>{
 const {home,cwd,runtime}=setup();
 let granted=false;
 const close=await listen(home,async(r:{op:string})=>{
  if(!granted)throw Object.assign(Error(),{code:'DENIED',delivery:'not-sent'});
  if(r.op==='status')return {models:[]};
  return {id:'sess_changed',accepted:true};
 });
 try{
  expect(await runtime.connection()).toMatchObject({desktop:'history',state:'unavailable'});
  granted=true;
  expect(await runtime.connection(true)).toMatchObject({state:'model-required'});
  await expect(runtime.create('sess_new',cwd)).rejects.toMatchObject({delivery:'not-sent'});
  await expect(runtime.send('sess_saved',cwd,'消息',()=>{})).rejects.toMatchObject({delivery:'unknown'});
 }finally{await close();}
});
it('keeps image paths on the host, scopes stop to the active session, and distinguishes failure from acceptance',async()=>{
 const {home,cwd,runtime}=setup();
 const id='sess_saved',calls:string[]=[];
 let result='interrupted';
 const close=await listen(home,async(r:{op:string;id:string;text:string})=>{
  calls.push(r.op);
  expect(r.id).toBe(id);
  if(r.op==='send'){
   expect(r.text).toContain('/fixture/scoped.png');
   return {id,operation:{sessionId:id,commandId:'cmd'},accepted:true};
  }
  if(r.op==='stop')return {stopped:true};
  if(r.op==='state')return {state:'running',executionId:'active'};
  return {state:result};
 });
 try{
  for(const outcome of ['interrupted','failed','unknown']){
   result=outcome;
   const turn=await runtime.send(id,cwd,'消息',()=>{},{images:['/fixture/scoped.png']});
   if(outcome==='interrupted'){
    const controller=new AbortController();
    await new Promise<void>(resolve=>runtime.observe(id,cwd,()=>resolve(),controller.signal));
    await runtime.stop(id,cwd);controller.abort();
   }
   expect(await turn.finished).toBe(false);
   expect(turn.failure()).toBe(outcome==='unknown'?'delivery_unknown':outcome);
  }
  expect(calls.filter(op=>op==='stop')).toHaveLength(1);
 }finally{await close();}
});
it('only repeats the wait on temporary disconnect and accepts a legacy desktop ID',async()=>{
 const {home,cwd,runtime}=setup();
 const id='session_'+randomUUID(),calls:string[]=[];
 let first=true;
 const close=await listen(home,async(r:{op:string;id:string})=>{
  calls.push(r.op);
  if(r.op==='send')return {id,operation:{sessionId:id,commandId:'same'},accepted:true};
  if(first){first=false;throw Object.assign(Error(),{code:'FAILED'});}
  return {state:'completed'};
 });
 try{
  const result=await runtime.send(id,cwd,'test',()=>{},{linked:true});
  expect(await result.finished).toBe(true);
  expect(calls).toEqual(['send','wait','wait']);
 }finally{await close();}
});

it('does not discover an old extension even if its socket is live and reports a configured model',async()=>{
 const {home,cwd}=setup();
 const runtime=new HostZCode(home,()=>undefined);
 const calls:string[]=[];
 const close=await listen(home,async({op}:{op:string})=>{
  calls.push(op);
  return {models:[{id:'fixture/model',name:'Fixture'}]};
 });
 const controller=new AbortController();
 try{
  expect(await runtime.connection()).toEqual({state:'unavailable',desktop:'history',models:[]});
  expect(await runtime.connection(true)).toMatchObject({state:'unavailable',desktop:'history'});
  expect(runtime.writable()).toBe(false);
  expect(runtime.list(cwd)).toEqual([{id:'sess_saved',title:'saved'}]);
  runtime.observe('sess_saved',cwd,()=>{},controller.signal);
  expect(runtime.recover('sess_saved',cwd,randomUUID())).toBeUndefined();
  await expect(runtime.create('sess_new',cwd)).rejects.toMatchObject({delivery:'not-sent'});
  await expect(runtime.send('sess_saved',cwd,'fixture',()=>{})).rejects.toMatchObject({delivery:'not-sent'});
  await expect(runtime.open('sess_saved',cwd)).rejects.toMatchObject({delivery:'not-sent'});
  await expect(runtime.stop('sess_saved',cwd)).rejects.toMatchObject({delivery:'not-sent'});
  expect(calls).toEqual([]);
 }finally{controller.abort();await close();}
});
