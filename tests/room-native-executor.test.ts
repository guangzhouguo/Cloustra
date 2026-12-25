import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {CodexHistoryReader} from '../src/server/adapters/codex-history-reader';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {NativeRoomExecutor} from '../src/server/room-coordinator/native-executor';
import type {CodexControlsPort} from '../src/server/codex-control-routes';
import type {RoomTask} from '../src/shared/room-coordinator';
import type {SessionDetail} from '../src/shared/types';
import type {AppWorkspaceService} from '../src/server/app-workspace-service';
const cleanup:Array<()=>void>=[];
afterEach(()=>{for(const c of cleanup.splice(0).reverse())c();});
function fixture(options:Partial<ConstructorParameters<typeof NativeRoomExecutor>[0]>={}){
 const dir=mkdtempSync(join(tmpdir(),'room-native-'));cleanup.push(()=>rmSync(dir,{recursive:true,force:true}));const workspace=new WorkspaceStore(join(dir,'workspace.sqlite'));cleanup.push(()=>workspace.close());
 const p=workspace.createProjectDraft(randomUUID(),'room',['/test']),s=workspace.createSessionDraft(randomUUID(),p.id,'worker','/test');workspace.bindSession(s.id,'native');
 const main=workspace.ensureRoomMain(p.id);const task={roomId:main.id,appSessionId:s.id,nativeThreadId:'native',requestId:randomUUID(),turnId:null} as RoomTask;
 const actOnQueue=vi.fn(async()=>({threadId:'native',queueId:'ours',status:'deleted' as const}));
 const controls={list:async()=>({threadId:'native',items:[]}),queue:async()=>({threadId:'native',activeTurnId:'human',canSteer:false,items:[{id:'ours',clientUserMessageId:task.requestId,text:'task',imageCount:0,revision:'rev',owned:true,canSteer:false,canDelete:true}]}),actOnQueue} as unknown as CodexControlsPort;
 let items:SessionDetail['items']=[];let turn={id:'human',status:'inProgress' as const};const interrupt=vi.fn(async()=>{});
 const transport={list:()=>[],status:vi.fn(),send:vi.fn()} as any;
 const executor=new NativeRoomExecutor({workspace,app:{} as AppWorkspaceService,transport,controls,read:async()=>({session:{id:'native'},items,latestTurn:turn}) as unknown as SessionDetail,interrupt,...options});
 return {executor,task,dir,workspace,session:s,setItems(value:typeof items){items=value;},actOnQueue,interrupt,transport,controls,setTurn(v:any){turn=v;}};
}
it('cancels only its queued request without interrupting the unrelated active turn',async()=>{const f=fixture();await f.executor.stop(f.task,()=>{});expect(f.actOnQueue).toHaveBeenCalledWith('native',{queueId:'ours',action:'delete',expectedTurnId:'human',revision:'rev'});expect(f.interrupt).not.toHaveBeenCalled();});
it('uses the receipt turn when delivery raced with stop before task metadata persisted',async()=>{const f=fixture();f.transport.list=()=>[{requestId:f.task.requestId,threadId:'native',turnId:'owned',status:'running'}];f.setTurn({id:'owned',status:'inProgress'});await f.executor.stop(f.task,()=>{});expect(f.interrupt).toHaveBeenCalledWith('native','owned');});
it('does not interrupt a newer human turn',async()=>{const f=fixture();f.task.turnId='owned';f.transport.list=()=>[{requestId:f.task.requestId,threadId:'native',turnId:'owned',status:'completed'}];await f.executor.stop(f.task,()=>{});expect(f.interrupt).not.toHaveBeenCalled();expect(f.actOnQueue).not.toHaveBeenCalled();});

it('keeps cancellation pending when native submit is still resuming and has not reached the queue',async()=>{const f=fixture();f.transport.list=()=>[{requestId:f.task.requestId,threadId:'native',turnId:null,status:'submitting'}];f.controls.queue=async()=>({threadId:'native',activeTurnId:null,canSteer:false,items:[]});await expect(f.executor.stop(f.task,()=>{})).rejects.toThrow('停止结果待核对');expect(f.interrupt).not.toHaveBeenCalled();});

it('waits for the assigned turn and its actual final text, retaining live messages by item id',async()=>{
 const f=fixture(),reply=(id:string,text:string,phase?:'commentary'|'final')=>({id,turnId:'owned',text,role:'assistant' as const,kind:'agentMessage',timestamp:null,assistantPhase:phase});
 f.transport.list=()=>[{requestId:f.task.requestId,threadId:'native',turnId:null,status:'submitting'}];
 f.setTurn({id:'owned',status:'completed'});
 f.setItems([reply('wrong','another task')]);
 expect(await f.executor.observe(f.task)).toMatchObject({text:'',replies:[],repliesReady:false});
 f.transport.list=()=>[{requestId:f.task.requestId,threadId:'native',turnId:'owned',status:'completed'}];
 const note=reply('a',' Working… ','commentary');
 f.setItems([note]);
 expect(await f.executor.observe(f.task)).toMatchObject({text:'',replies:[{id:'a',text:' Working… ',phase:'commentary'}],repliesReady:false});
 const long='  '+ 'abc'.repeat(11000)+'  ';
 f.setItems([{...note,text:' Working… done '},reply('b',long,'final'),reply('c','　second\n','final'),
  {...reply('d','internal'),kind:'reasoning'}, {...reply('e','placeholder'),readWarning:'unreadable'},
  {...reply('f','other'),turnId:'foreign'}]);
 expect(await f.executor.observe(f.task)).toMatchObject({text:long+'\n　second\n',replies:[
  {id:'a',text:' Working… done ',phase:'commentary'},{id:'b',text:long,phase:'final'},{id:'c',text:'　second\n',phase:'final'}],repliesReady:true});
});
it('reads the full owned turn outside the display window without exposing tools or restricted replies',async()=>{
 const f=fixture(),home=f.dir;
 const state=new DatabaseSync(join(home,'state_5.sqlite')),history=new DatabaseSync(join(home,'thread_history_1.sqlite'));
 cleanup.push(()=>{state.close();history.close();});
 state.exec("CREATE TABLE threads(id TEXT PRIMARY KEY,archived INTEGER); INSERT INTO threads VALUES('native',0)");
 history.exec("CREATE TABLE thread_turns(thread_id TEXT,turn_id TEXT,status TEXT,rollout_ordinal INTEGER); INSERT INTO thread_turns VALUES('native','owned','completed',1); CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_id TEXT,item_type TEXT,item_json TEXT,rollout_ordinal INTEGER)");
 const put=history.prepare('INSERT INTO thread_items VALUES(?,?,?,?,?,?)'),long='  原文\n'+ 'x'.repeat(140000)+'\n';
 const add=(id:string,kind:string,body:unknown,n:number,thread='native',turn='owned')=>put.run(thread,turn,id,kind,JSON.stringify(body),n);
 add('q','userMessage',{content:[{type:'text',text:'上海周六有什么安排？'}]},0);
 add('1','agentMessage',{text:long,phase:'final_answer'},1);
 for(let i=0;i<220;i++)add('tool-'+i,'commandExecution',{text:'private'},i+2);
 add('2','agentMessage',{text:'other session'},223,'elsewhere');
 add('3','agentMessage',{text:'other turn'},224,'native','different');
 add('4','agentMessage',{text:'hidden',moderation:{moderated:true}},225);
 add('5','agentMessage',{text:'hidden',moderation:{display:{mode:'hide'}}},226);
 add('6','agentMessage',{text:'hidden',phase:'analysis'},227);
 add('7','agentMessage',{text:'part two'},228);
 put.run('native','owned','bad','agentMessage','{',229);
 const reader=new CodexHistoryReader({codexHome:home});
 try{
  const result=await reader.readWorkerTurn('native','owned');expect(result).toMatchObject({
   turn:{id:'owned',status:'completed'},replies:[{id:'1',text:long,phase:'final'},{id:'7',text:'part two'}],repliesReady:true});
  expect(await reader.readWorkerTurn('native',null)).toMatchObject({replies:[],repliesReady:false,background:[
   {id:'q',role:'user',text:'上海周六有什么安排？'},{id:'7',role:'assistant',text:'part two'}]});
  history.exec(`ALTER TABLE thread_turns ADD COLUMN final_agent_item_id TEXT; ALTER TABLE thread_turns ADD COLUMN rollout_end_ordinal INTEGER;
   CREATE TABLE thread_history_projection_state(thread_id TEXT PRIMARY KEY,next_rollout_ordinal INTEGER);
   UPDATE thread_turns SET final_agent_item_id='last',rollout_end_ordinal=235 WHERE turn_id='owned';
   INSERT INTO thread_history_projection_state VALUES('native',228)`);
  expect((await reader.readWorkerTurn('native','owned')).repliesReady).toBe(false);
  history.exec("UPDATE thread_history_projection_state SET next_rollout_ordinal=236");
  expect((await reader.readWorkerTurn('native','owned')).repliesReady).toBe(false);
  add('last','agentMessage',{text:'last part',phase:'final_answer'},234);
  const complete=await reader.readWorkerTurn('native','owned');
  expect(complete.repliesReady).toBe(true);expect(complete.replies.map(r=>r.id)).toEqual(['1','7','last']);
  history.exec("INSERT INTO thread_turns VALUES('native','empty','completed',237,NULL,240); UPDATE thread_history_projection_state SET next_rollout_ordinal=241");
  expect(await reader.readWorkerTurn('native','empty')).toMatchObject({replies:[],repliesReady:true});
 }finally{await reader.close();}
});

it('preserves the legacy native queue input when selected references exist',async()=>{
 const f=fixture();f.task.input='  保留原请求\n';
 f.transport.submit=vi.fn(async()=>({requestId:f.task.requestId}));
 const references=()=>[{sessionId:'source',messageId:'old',text:'历史中的原句'}];
 await f.executor.send(f.task,()=>{},references);
 expect(f.transport.submit).toHaveBeenCalledWith('native',{requestId:f.task.requestId,text:'  保留原请求\n'},'queue');
 expect(f.transport.send).not.toHaveBeenCalled();
});
