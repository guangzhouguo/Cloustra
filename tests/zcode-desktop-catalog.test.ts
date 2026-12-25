import {afterEach,expect,it} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ZCodeAdapter} from '../src/server/adapters/zcode';

const cleanup:Array<()=>void>=[];
afterEach(()=>{while(cleanup.length)cleanup.pop()!();});
function fixture(){
 const home=realpathSync(mkdtempSync(join(tmpdir(),'zcode-catalog-'))),cwd=join(home,'project');
 cleanup.push(()=>rmSync(home,{force:true,recursive:true}));
 mkdirSync(cwd);mkdirSync(join(home,'v2'));mkdirSync(join(home,'cli/db'),{recursive:true});
 const indexPath=join(home,'v2/tasks-index.sqlite'),historyPath=join(home,'cli/db/db.sqlite');
 const index=new DatabaseSync(indexPath),history=new DatabaseSync(historyPath);
 cleanup.push(()=>{index.close();history.close();});
 index.exec(`CREATE TABLE tasks(workspace_key TEXT,workspace_path TEXT,workspace_identity TEXT,host_id TEXT,
   task_id TEXT,title TEXT,updated_at INTEGER,archived INTEGER,deleted INTEGER,cli_deleted INTEGER,PRIMARY KEY(workspace_key,task_id))`);
 history.exec(`CREATE TABLE session(id TEXT PRIMARY KEY,title TEXT,directory TEXT,time_updated INTEGER,parent_id TEXT,time_archived INTEGER,time_deleted INTEGER,task_type TEXT);
   CREATE TABLE message(id TEXT PRIMARY KEY,session_id TEXT,time_created INTEGER,time_updated INTEGER,sequence INTEGER,data TEXT);
   CREATE TABLE part(id TEXT PRIMARY KEY,message_id TEXT,session_id TEXT,time_created INTEGER,time_updated INTEGER,sequence INTEGER,data TEXT)`);
 const add=(id:string,type='interactive')=>{
  index.prepare('INSERT INTO tasks VALUES(?,?,NULL,?,?,?,1000,0,0,NULL)').run(cwd,cwd,'local',id,'Desktop '+id);
  history.prepare('INSERT INTO session VALUES(?,?,?,1000,NULL,NULL,NULL,?)').run(id,'CLI '+id,cwd,type);
 };
 return {adapter:new ZCodeAdapter({zcodeHome:home}),cwd,home,index,history,indexPath,historyPath,add};
}

it('imports only unambiguous local desktop conversations also present in the matching CLI directory',()=>{
 const {adapter,index,history,cwd,home,add}=fixture();
 expect(adapter.desktopCatalogAvailable()).toBe(true);
 add('sess_ok');add('session_fork','fork');add('sess_parent','workflow_parent');
 index.exec("UPDATE tasks SET workspace_identity='' WHERE task_id='session_fork'");
 const invalid=['remote','other','identity','archived','deleted','cli_deleted','child','archived_cli','deleted_cli','missing','hidden','ambiguous','bad'];
 for(const name of invalid)add('sess_'+name);
 add('sess_sub','subagent');add('sess_flow','workflow_child');add('../invalid');
 index.prepare("UPDATE tasks SET workspace_path=? WHERE task_id='sess_other'").run(home);
 index.exec(`UPDATE tasks SET host_id='remote' WHERE task_id='sess_remote';
   UPDATE tasks SET workspace_identity='foreign' WHERE task_id='sess_identity';
   UPDATE tasks SET archived=1 WHERE task_id='sess_archived';
   UPDATE tasks SET deleted=1 WHERE task_id='sess_deleted';
   UPDATE tasks SET cli_deleted=1 WHERE task_id='sess_cli_deleted';
   UPDATE tasks SET host_id=NULL WHERE task_id='sess_bad';
   DELETE FROM tasks WHERE task_id='sess_missing';
   INSERT INTO tasks SELECT 'alt',workspace_path,NULL,'local',task_id,title,updated_at,0,0,0 FROM tasks WHERE task_id='sess_ambiguous'`);
 history.exec(`UPDATE session SET time_archived=1 WHERE id='sess_archived_cli';
   UPDATE session SET time_deleted=1 WHERE id='sess_deleted_cli';
   UPDATE session SET parent_id='sess_ok' WHERE id='sess_child';
   DELETE FROM session WHERE id='sess_hidden'`);
 const expected=['sess_ok','sess_parent','session_fork'].map(id=>({id,title:'Desktop '+id}));
 expect(adapter.importSessions()).toEqual(expected.map(row=>({...row,cwd})));
 expect(adapter.localSessions(cwd)).toEqual(expected);
 expect(adapter.localSessions(home)).toEqual([]);
 for(const name of invalid)expect(adapter.desktopSnapshot('sess_'+name,cwd)).toBeNull();
 expect(adapter.desktopSnapshot('sess_ok',home)).toBeNull();
 for(const {id} of expected)expect(adapter.localState(id,cwd)).toBe('ready');
});

it('tracks message and in-place part changes with an opaque, stable, read-only per-session snapshot',()=>{
 const {adapter,indexPath,historyPath,history,index,cwd,add}=fixture();
 add('sess_a');add('sess_b');
 const read=()=>adapter.desktopSnapshot('sess_a',cwd);
 const initial=read();
 expect(initial).toEqual(expect.any(String));expect(read()).toEqual(initial);
 history.exec("INSERT INTO message VALUES('m','sess_a',1,1,1,'{}')");
 const message=read();expect(message).not.toBe(initial);
 history.exec("INSERT INTO part VALUES('p','m','sess_a',1,1,1,'private text')");
 const part=read();expect(part).not.toBe(message);expect(part).not.toContain('private text');
 history.exec("UPDATE part SET data='updated text',time_updated=2 WHERE id='p'");
 const edited=read();expect(edited).not.toBe(part);
 history.exec("UPDATE part SET data=data||' stream' WHERE id='p'");
 const streamed=read();expect(streamed).not.toBe(edited);
 history.exec("UPDATE session SET time_updated=4 WHERE id='sess_b'");
 expect(read()).toBe(streamed);
 const before=[readFileSync(indexPath),readFileSync(historyPath)];
 adapter.importSessions();adapter.localSessions(cwd);read();
 expect([readFileSync(indexPath),readFileSync(historyPath)]).toEqual(before);
 index.exec("UPDATE tasks SET deleted=1 WHERE task_id='sess_a'");
 expect(read()).toBeNull();
});

function turnFixture(){
 const {adapter,history,cwd,add}=fixture(),id='sess_turn',request=randomUUID();
 add(id);
 const message=history.prepare('INSERT INTO message VALUES(?,?,1000,5000,?,?)');
 const part=history.prepare('INSERT INTO part VALUES(?,?,?,1000,5000,?,?)');
 const prompt={role:'user',anchor:{turnId:'native',sourceCommandId:request},semantics:{kind:'user_prompt',uiVisibility:'visible'}};
 const reply={role:'assistant',anchor:{turnId:'native'},parentID:'prompt',semantics:{kind:'assistant_response',uiVisibility:'visible'},
   finish:'stop',time:{completed:3000}};
 message.run('prompt',id,7,JSON.stringify(prompt));
 part.run('question','prompt',id,1,JSON.stringify({type:'text',text:'question'}));
 message.run('answer',id,13,JSON.stringify(reply));
 part.run('visible','answer',id,1,JSON.stringify({type:'text',text:'answer'}));
 part.run('end','answer',id,2,JSON.stringify({type:'step-finish',reason:'stop'}));
 const read=(active?:string)=>adapter.nativeHistory(id,cwd,1,'workspace',active)?.latestTurn;
 return {adapter,id,cwd,history,request,prompt,reply,read,message,part};
}

it('uses native message order and completion time independently of visible page size, edits and task metadata',()=>{
 const {adapter,id,cwd,history,read,request}=turnFixture();
 const terminal={id:'answer',status:'completed',ordinal:13,completedAt:'1970-01-01T00:00:03.000Z'};
 expect(read()).toEqual(terminal);
 expect(adapter.history(id,200).latestTurn).toEqual(terminal);
 expect(read(request)).toEqual({id:'prompt',status:'inProgress',ordinal:7});
 expect(read(randomUUID())).toBeUndefined();
 history.exec("UPDATE part SET time_updated=6000 WHERE id='visible'");
 expect(read()).toEqual(terminal);
 expect(adapter.nativeHistory(id,cwd,1)?.items).toMatchObject([{id:'visible',role:'assistant',turnId:terminal.id}]);
 expect(adapter.history(id,200).items[0]).not.toHaveProperty('turnId');
});

it('does not mark tools, commentary, failed, hidden or ambiguous native messages as final answers',()=>{
 const {id,history,reply,read,message,part}=turnFixture();
 for(const patch of [{finish:'tool-calls'},{finish:undefined},{finish:'completed'},{time:{}},{time:{completed:500}},
  {error:{}},{parentID:'different'},{anchor:{turnId:'other'}},{semantics:{...reply.semantics,kind:'timeline_event'}},
  {semantics:{...reply.semantics,uiVisibility:'hidden'}}]){
  history.prepare("UPDATE message SET data=? WHERE id='answer'").run(JSON.stringify({...reply,...patch}));
  expect(read()).toBeUndefined();
 }
 history.prepare("UPDATE message SET data=? WHERE id='answer'").run(JSON.stringify(reply));
 for(const data of ['broken',JSON.stringify({type:'step-finish',reason:'tool-calls'}),JSON.stringify({type:'text',text:'not done'})]){
  history.prepare("UPDATE part SET data=? WHERE id='end'").run(data);
  expect(read()).toBeUndefined();
 }
 history.prepare("UPDATE part SET data=? WHERE id='end'").run(JSON.stringify({type:'step-finish',reason:'stop'}));
 part.run('tool','answer',id,3,JSON.stringify({type:'tool',state:{status:'running'}}));
 expect(read()).toBeUndefined();
 history.exec("DELETE FROM part WHERE id='tool'");
 expect(read()).toBeDefined();
 message.run('next',id,14,JSON.stringify({...reply,finish:undefined}));
 expect(read()).toBeUndefined();
 history.exec("UPDATE message SET sequence=13 WHERE id='next'");
 expect(read()).toBeUndefined();
});

it('fails closed when either database is missing or the index cannot establish local ownership',()=>{
 const {adapter,home,cwd,index,add}=fixture();
 add('sess_old');
 index.exec('ALTER TABLE tasks DROP COLUMN host_id');
 expect(adapter.desktopCatalogAvailable()).toBe(false);
 expect(adapter.localSessions(cwd)).toEqual([]);
 expect(adapter.desktopSnapshot('sess_old',cwd)).toBeNull();
 const missing=new ZCodeAdapter({zcodeHome:join(home,'missing')});
 expect(missing.desktopCatalogAvailable()).toBe(false);
 expect(missing.importSessions()).toEqual([]);
 expect(missing.desktopSnapshot('sess_old',cwd)).toBeNull();
 expect(existsSync(join(home,'missing'))).toBe(false);
});

it('projects exact command ID candidates only on visible user parts of a bound native conversation',()=>{
 const {adapter,cwd,home,history,index,add}=fixture();
 const id='sess_active',other='sess_other',workspace=randomUUID(),request=randomUUID(),next=randomUUID(),foreign=randomUUID();
 add(id);add(other);
 const image=join(cwd,'photo.png');writeFileSync(image,'fixture');
 const message=history.prepare('INSERT INTO message VALUES(?,?,1,1,?,?)');
 const part=history.prepare('INSERT INTO part VALUES(?,?,?,1,1,?,?)');
 const send=(seq:number,role:string,sourceCommandId:unknown,session=id,visibility='visible')=>{
  message.run('m'+seq,session,seq,JSON.stringify({role,anchor:{sourceCommandId},semantics:{uiVisibility:visibility}}));
  part.run('t'+seq,'m'+seq,session,1,JSON.stringify({type:'text',text:'Same message'}));
 };
 send(1,'user',request+'-extra');
 send(2,'user','not-a-request');
 send(3,'user',undefined);
 const read=()=>adapter.nativeHistory(id,cwd,200,workspace)!.items;
 expect(read().every(row=>!row.clientRequestId)).toBe(true);
 send(4,'user',request);
 part.run('picture','m4',id,2,JSON.stringify({type:'file',mime:'image/png',url:image,
  source:{type:'file',path:image},metadata:{storageKind:'local_ref'}}));
 part.run('private','m4',id,3,JSON.stringify({type:'text',text:'hidden',synthetic:true}));
 part.run('tool','m4',id,4,JSON.stringify({type:'tool',tool:'Read',state:{status:'completed'}}));
 send(5,'assistant',request);
 send(6,'user',foreign,other);
 send(7,'user',request,id,'hidden');
 send(8,'user',next);
 const items=read();
 expect(items.map(row=>row.id)).toEqual(['t1','t2','t3','t4','picture','tool','t5','t8']);
 expect(items.filter(row=>row.clientRequestId).map(row=>[row.id,row.clientRequestId])).toEqual([
  ['t4',request],['picture',request],['t8',next]
 ]);
 expect(items.find(row=>row.id==='picture')?.imageSources?.[0].path).toBe(image);
 expect(JSON.stringify(items)).not.toContain(foreign);
 for(const rows of [adapter.history(id,200).items,adapter.nativeHistory(id,cwd,200)!.items,
   adapter.history(other,200).items])
  expect(rows.every(row=>!row.clientRequestId)).toBe(true);
 expect(adapter.nativeHistory(id,cwd,1,workspace)?.items).toMatchObject([{id:'t8',clientRequestId:next}]);
 expect(adapter.nativeHistory(id,home,200,workspace)).toBeUndefined();
 index.prepare('UPDATE tasks SET archived=1 WHERE task_id=?').run(id);
 expect(adapter.nativeHistory(id,cwd,200,workspace)).toBeUndefined();
});
