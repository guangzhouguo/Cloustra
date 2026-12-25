import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {CodexHistoryReader} from '../src/server/adapters/codex-history-reader.js';
const cleanup:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
it('scans file change stamps in update order without reading session metadata',async()=>{
 const home=mkdtempSync(join(tmpdir(),'codex-file-stamps-'));
 cleanup.push(()=>rmSync(home,{recursive:true,force:true}));
 const state=new DatabaseSync(join(home,'state_5.sqlite'));
 cleanup.push(()=>state.close());
 // This view fails on access to the title, so the scan must project only the index fields.
 state.exec(`CREATE TABLE source(id TEXT PRIMARY KEY, updated_at_ms INTEGER, updated_at INTEGER, archived INTEGER);
  INSERT INTO source VALUES ('old',NULL,11,0),('new',12,1,0),('archived',13,2,1);
  CREATE VIEW threads AS SELECT *, abs(-9223372036854775808) AS title FROM source`);
 const reader=new CodexHistoryReader({codexHome:home});
 cleanup.push(()=>reader.close());
 expect(await reader.fileThreads()).toEqual([{id:'new',stamp:'12'},{id:'old',stamp:'11'}]);
});
it('compares state and projection revisions independently on the worker without reading any items',async()=>{
 const home=mkdtempSync(join(tmpdir(),'codex-change-stamps-'));
 cleanup.push(()=>rmSync(home,{recursive:true,force:true}));
 const state=new DatabaseSync(join(home,'state_5.sqlite')),history=new DatabaseSync(join(home,'thread_history_1.sqlite'));
 cleanup.push(()=>{state.close();history.close();});
 const reader=new CodexHistoryReader({codexHome:home});
 cleanup.push(()=>reader.close());
 state.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE threads(id TEXT PRIMARY KEY,updated_at_ms INTEGER,archived INTEGER,name TEXT);
  INSERT INTO threads VALUES('a',12,0,'A'),('b',12,0,'B')`);
 history.exec(`PRAGMA journal_mode=WAL;
  CREATE TABLE thread_history_projection_state(thread_id TEXT PRIMARY KEY,next_rollout_ordinal INTEGER,items_revision TEXT);
  INSERT INTO thread_history_projection_state VALUES('a',12,'first'),('b',12,'first')`);
 expect(await reader.changedThreads('state')).toBeNull();
 expect(await reader.changedThreads('history')).toBeNull();
 expect(await reader.changedThreads('history')).toEqual([]);
 expect(await reader.changedThreads('state')).toEqual([]);
 history.exec("UPDATE thread_history_projection_state SET items_revision='second' WHERE thread_id='a'");
 state.exec("UPDATE threads SET archived=1 WHERE id='b'");
 expect(await reader.changedThreads('history')).toEqual(['a']);
 expect(await reader.changedThreads('state')).toEqual(['b']);
 state.exec("UPDATE threads SET name='New' WHERE id='a'");
 expect(await reader.changedThreads('state')).toEqual(['a']);
 history.exec("DELETE FROM thread_history_projection_state WHERE thread_id='b'");
 expect(await reader.changedThreads('history')).toEqual(['b']);
 history.exec('DROP TABLE thread_history_projection_state');
 expect(await reader.changedThreads('history')).toBeNull();
 history.exec("CREATE TABLE thread_history_projection_state(thread_id TEXT PRIMARY KEY,next_rollout_ordinal INTEGER)");
 expect(await reader.changedThreads('history')).toBeNull();
 history.exec("INSERT INTO thread_history_projection_state VALUES('added',1)");
 expect(await reader.changedThreads('history')).toEqual(['added']);
 expect(await reader.changedThreads('state')).toEqual([]);
 const worker=(reader as unknown as {background:{worker:import('node:worker_threads').Worker}}).background.worker;
 await worker.terminate();
 expect(await reader.changedThreads('state')).toBeNull();
 expect(await reader.changedThreads('history')).toBeNull();
 expect(await reader.changedThreads('history')).toEqual([]);
});

it('reads fresh question state off the network thread and coalesces concurrent reads of the same session',async()=>{
 const home=mkdtempSync(join(tmpdir(),'codex-history-reader-'));cleanup.push(()=>rmSync(home,{recursive:true,force:true}));
 const state=new DatabaseSync(join(home,'state_5.sqlite')),history=new DatabaseSync(join(home,'thread_history_1.sqlite'));
 cleanup.push(()=>{state.close();history.close();});
 const id='11111111-1111-4111-8111-111111111111';
 state.exec(`CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,cwd TEXT,updated_at INTEGER,archived INTEGER);INSERT INTO threads VALUES('${id}','Fixture','/fixture',1,0)`);
 history.exec(`CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,rollout_ordinal INTEGER,status TEXT);CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_id TEXT,rollout_ordinal INTEGER,updated_at_ordinal INTEGER,item_type TEXT,item_json TEXT,created_at_ms INTEGER);INSERT INTO thread_turns VALUES('${id}','turn',1,'inProgress')`);
 const insert=history.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?,?,?,?)');
 insert.run(id,'turn','q',1,1,'agentMessage',JSON.stringify({type:'agentMessage',id:'q',delivery:'async',questions:[{title:'Choose?',options:['A','B']}],text:''}),1);
 const reader=new CodexHistoryReader({codexHome:home});cleanup.push(()=>reader.close());
 let ticks=0;const timer=setInterval(()=>ticks++,5);cleanup.push(()=>clearInterval(timer));
 expect(typeof reader.read).toBe('function');
 expect(await reader.refreshAvailability()).toBe(true);expect(reader.available()).toBe(true);
 expect((await reader.list({limit:1})).items[0].id).toBe(id);
 expect((await reader.read(id,1,{metadataOnly:true})).session.id).toBe(id);
 expect(await reader.fileThreads()).toEqual([{id,stamp:'1'}]);
 expect((await reader.fileOutputs(id)).items).toHaveLength(1);
 expect((await reader.readNotificationState(id)).latestTurn?.status).toBe('inProgress');
 expect((await reader.readTurnStatus(id,'turn')).status).toBe('inProgress');
 expect((await reader.readTurn(id,'turn')).status).toBe('inProgress');
 expect(await reader.readReceipt(id,'missing')).toBeNull();
 await expect(reader.readHistoryPage('missing')).rejects.toMatchObject({status:404});
 await expect(reader.searchHistoryPage(id,{query:''})).rejects.toMatchObject({status:400});
 const first=reader.readInteractionHistory(id),second=reader.readInteractionHistory(id);
 expect(first).toBe(second);
 const detail=await first;expect(ticks).toBeGreaterThan(0);expect(detail.session.id).toBe(id);expect(detail.items[0].asyncQuestions?.[0].title).toBe('Choose?');
 history.exec("UPDATE thread_turns SET status='completed'");
 expect((await reader.readInteractionHistory(id)).latestTurn?.status).toBe('completed');
 await expect(reader.readInteractionHistory('missing')).rejects.toThrow();
 expect((await reader.readInteractionHistory(id)).session.id).toBe(id);
 const worker=(reader as unknown as {worker:import('node:worker_threads').Worker}).worker;
 await worker.terminate();
 expect((await reader.read(id,1,{metadataOnly:true})).session.id).toBe(id);
 await reader.close();await expect(reader.readInteractionHistory(id)).rejects.toThrow();
});
it('does not queue an interactive read behind slow background file-index SQLite work',async()=>{
 const home=mkdtempSync(join(tmpdir(),'codex-history-lanes-'));cleanup.push(()=>rmSync(home,{recursive:true,force:true}));
 const state=new DatabaseSync(join(home,'state_5.sqlite')),history=new DatabaseSync(join(home,'thread_history_1.sqlite'));
 cleanup.push(()=>{state.close();history.close();});
 const id='11111111-1111-4111-8111-111111111111';
 state.exec(`CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,cwd TEXT,updated_at INTEGER,archived INTEGER);INSERT INTO threads VALUES('${id}','Fixture','/fixture',1,0)`);
 history.exec(`CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,rollout_ordinal INTEGER,status TEXT);
 CREATE VIEW thread_items AS SELECT '${id}' AS thread_id,'turn' AS turn_id,'file' AS item_id,1 AS rollout_ordinal,1 AS updated_at_ordinal,'agentMessage' AS item_type,'{"text":"file"}' AS item_json
 WHERE (WITH RECURSIVE work(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM work WHERE n<5000000) SELECT max(n) FROM work)>0`);
 const reader=new CodexHistoryReader({codexHome:home});cleanup.push(()=>reader.close());
 await reader.refreshAvailability();await reader.fileThreads();
 let finished=false;const background=reader.fileOutputs(id).then(value=>{finished=true;return value;});
 await new Promise(resolve=>setTimeout(resolve,30));
 expect((await reader.read(id,1,{metadataOnly:true})).session.id).toBe(id);
 expect(finished).toBe(false);
 expect((await background).items).toHaveLength(1);
});

it('still reads current image-upload permissions when a busy foreground history worker fails',async()=>{
 const home=mkdtempSync(join(tmpdir(),'codex-image-permissions-'));cleanup.push(()=>rmSync(home,{recursive:true,force:true}));
 const id='11111111-1111-4111-8111-111111111111';
 const state=new DatabaseSync(join(home,'state_5.sqlite')),history=new DatabaseSync(join(home,'thread_history_1.sqlite'));
 cleanup.push(()=>{state.close();history.close();});
 state.exec(`CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,cwd TEXT,archived INTEGER);
  INSERT INTO threads VALUES('${id}','fixture','/fixture',0)`);
 history.exec(`CREATE VIEW thread_turns AS SELECT '${id}' AS thread_id,'slow' AS turn_id,'completed' AS status,1 AS rollout_ordinal
  WHERE (WITH RECURSIVE work(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM work WHERE n<5000000) SELECT max(n) FROM work)>0`);
 const reader=new CodexHistoryReader({codexHome:home});cleanup.push(()=>reader.close());
 await reader.refreshAvailability();
 expect((await reader.read(id,1,{metadataOnly:true})).session.archived).toBe(false);
 state.prepare('UPDATE threads SET archived=1 WHERE id=?').run(id);
 const historyRead=reader.readTurnStatus(id,'slow').catch(error=>error);
 const permissionRead=reader.read(id,1,{metadataOnly:true}).catch(error=>error);
 const worker=(reader as unknown as {worker:import('node:worker_threads').Worker}).worker;
 await worker.terminate();
 expect(await historyRead).toBeInstanceOf(Error);
 expect(await permissionRead).toMatchObject({session:{id,archived:true}});
});

it('keeps UW question verification available when the indexing worker restarts',async()=>{
 const home=mkdtempSync(join(tmpdir(),'codex-uw-isolation-'));
 cleanup.push(()=>rmSync(home,{recursive:true,force:true}));
 const id='11111111-1111-4111-8111-111111111111';
 const state=new DatabaseSync(join(home,'state_5.sqlite'));
 const history=new DatabaseSync(join(home,'thread_history_1.sqlite'));
 cleanup.push(()=>{state.close();history.close();});
 state.exec(`CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,cwd TEXT,updated_at INTEGER,archived INTEGER);
  INSERT INTO threads VALUES('${id}','fixture','/fixture',1,0)`);
 history.exec(`CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,rollout_ordinal INTEGER,status TEXT);
  CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_id TEXT,rollout_ordinal INTEGER,updated_at_ordinal INTEGER,item_type TEXT,item_json TEXT,created_at_ms INTEGER);
  INSERT INTO thread_turns VALUES('${id}','t',1,'completed')`);
 history.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?,?,?,?)').run(id,'t','prompt',1,1,'agentMessage',JSON.stringify({type:'agentMessage',id:'prompt',delivery:'async',questions:[{title:'Which file?',options:['A','B']}],text:''}),1);
 const reader=new CodexHistoryReader({codexHome:home});cleanup.push(()=>reader.close());
 await reader.fileThreads();
 const indexing=(reader as unknown as {background:{worker:import('node:worker_threads').Worker}}).background.worker;
 const stopping=indexing.terminate();
 const catalog=reader.readInteractionHistory(id,'background').catch(error=>error);
 const active=reader.readInteractionHistory(id).catch(error=>error);
 const thumbnails=reader.read(id,200,{fileReferences:'visible-window'}).catch(error=>error);
 await stopping;
 expect(await active).toMatchObject({session:{id},items:[{asyncQuestions:[{title:'Which file?'}]}]});
 expect(await catalog).toBeInstanceOf(Error);
 expect(await thumbnails).toMatchObject({session:{id}});
 await reader.close();
 await expect(reader.readInteractionHistory(id)).rejects.toThrow();
});

it('contains a stalled transcript timeout and lets another session and a receipt finish independently',async()=>{
 const {Worker}=await import('node:worker_threads');
 const {vi}=await import('vitest');
 const home=mkdtempSync(join(tmpdir(),'codex-stalled-body-'));cleanup.push(()=>rmSync(home,{recursive:true,force:true}));
 const state=new DatabaseSync(join(home,'state_5.sqlite')),history=new DatabaseSync(join(home,'thread_history_1.sqlite'));
 cleanup.push(()=>{state.close();history.close()});
 const id='11111111-1111-4111-8111-111111111111',slow='22222222-2222-4222-8222-222222222222';
 state.exec(`CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,cwd TEXT,updated_at INTEGER,archived INTEGER);INSERT INTO threads VALUES('${id}','Fixture','/fixture',1,0)`);
 history.exec(`CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,rollout_ordinal INTEGER,status TEXT);CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_id TEXT,rollout_ordinal INTEGER,updated_at_ordinal INTEGER,item_type TEXT,item_json TEXT,created_at_ms INTEGER);INSERT INTO thread_turns VALUES('${id}','turn',1,'completed')`);
 const reader=new CodexHistoryReader({codexHome:home});cleanup.push(()=>reader.close());
 // Simulate a worker blocked inside SQLite. All other workers use the real fixture.
 let blocked:InstanceType<typeof Worker>|undefined;
 const post=Worker.prototype.postMessage;
 const spy=vi.spyOn(Worker.prototype,'postMessage').mockImplementation(function(this:InstanceType<typeof Worker>,...args:Parameters<typeof post>){
  if(args[0]?.args?.[0]===slow)blocked=this;
  if(this!==blocked)post.apply(this,args);
 });
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
 try{
  const slowRead=reader.read(slow,100);
  expect(reader.read(slow,100)).toBe(slowRead);
  const failed=slowRead.catch(e=>e);
  await vi.advanceTimersByTimeAsync(2000);
  const second=reader.read(id,100).catch(e=>e);
  const receipt=reader.readTurnStatus(id,'turn').catch(e=>e);
  await vi.advanceTimersByTimeAsync(28000);
  expect(await failed).toBeInstanceOf(Error);
  expect(await receipt).toMatchObject({status:'completed'});
  expect(await second).toMatchObject({session:{id}});
  expect((await reader.read(id,100)).session.id).toBe(id);
 }finally{spy.mockRestore();vi.useRealTimers()}
});

it('keeps receipts and turn status readable when a session directory worker fails',async()=>{
 const {Worker}=await import('node:worker_threads');
 const {vi}=await import('vitest');
 const home=mkdtempSync(join(tmpdir(),'codex-list-isolation-'));cleanup.push(()=>rmSync(home,{recursive:true,force:true}));
 const id='11111111-1111-4111-8111-111111111111';
 const state=new DatabaseSync(join(home,'state_5.sqlite')),history=new DatabaseSync(join(home,'thread_history_1.sqlite'));
 cleanup.push(()=>{state.close();history.close()});
 state.exec(`CREATE TABLE threads(id TEXT PRIMARY KEY,title TEXT,cwd TEXT,updated_at INTEGER,archived INTEGER);
  INSERT INTO threads VALUES('${id}','Fixture','/fixture',1,0)`);
 history.exec(`CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,rollout_ordinal INTEGER,status TEXT);
  CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_id TEXT,item_type TEXT,item_json TEXT);
  INSERT INTO thread_turns VALUES('${id}','turn',1,'completed')`);
 history.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?)').run(id,'turn','prompt','userMessage',
   JSON.stringify({type:'userMessage',clientId:'sent',content:[{type:'text',text:'hello'}]}));
 const reader=new CodexHistoryReader({codexHome:home});cleanup.push(()=>reader.close());
 let blocked:InstanceType<typeof Worker>|undefined;
 const post=Worker.prototype.postMessage;
 const spy=vi.spyOn(Worker.prototype,'postMessage').mockImplementation(function(this:InstanceType<typeof Worker>,...args:Parameters<typeof post>){
   if(args[0]?.method==='list')blocked=this;
   if(this!==blocked)post.apply(this,args);
 });
 try {
   const list=reader.list().catch(e=>e);
   const receipt=reader.readReceipt(id,'sent').catch(e=>e);
   const status=reader.readTurnStatus(id,'turn').catch(e=>e);
   await blocked!.terminate();
   expect(await list).toBeInstanceOf(Error);
   expect(await receipt).toMatchObject({threadId:id,turnId:'turn',item:{clientId:'sent'}});
   expect(await status).toMatchObject({status:'completed'});
 }finally{spy.mockRestore()}
 expect((await reader.list()).items[0].id).toBe(id);
});

it('keeps a display lane for the selected session, drops cancelled switches and lets older pages finish',async()=>{
 const {Worker}=await import('node:worker_threads');
 const {vi}=await import('vitest');
 const home=mkdtempSync(join(tmpdir(),'codex-priority-'));cleanup.push(()=>rmSync(home,{recursive:true,force:true}));
 const reader=new CodexHistoryReader({codexHome:home});cleanup.push(()=>reader.close());
 const posted:{worker:InstanceType<typeof Worker>;id:number;name:string}[]=[];
 const spy=vi.spyOn(Worker.prototype,'postMessage').mockImplementation(function(this:InstanceType<typeof Worker>,value){
  const data=value as {id:number;args:string[]};
  posted.push({worker:this,id:data.id,name:data.args[0]});
 });
 const finish=async(index:number)=>{
  const {worker,id}=posted[index];worker.emit('message',{id,value:{}});
  await new Promise(resolve=>setImmediate(resolve));
 };
 try{
  const work=['a','b','c'].map(id=>reader.readHistoryPage(id,{}).catch(()=>null));
  expect(posted.map(p=>p.name)).toEqual(['a','b']);
  const first=reader.readRecent('a',20);
  expect(posted[2]?.name).toBe('a');
  const controller=new AbortController();
  const abandoned=reader.readRecent('d',20,controller.signal);
  const selected=reader.readRecent('e',20);
  controller.abort();
  await expect(abandoned).rejects.toMatchObject({name:'AbortError'});
  await finish(2);
  expect(posted[3]?.name).toBe('e');
  await finish(0);
  expect(posted[4]?.name).toBe('c');
  await finish(1);await finish(3);await finish(4);
  await Promise.all([first,selected,...work]);
 }finally{spy.mockRestore();}
});
