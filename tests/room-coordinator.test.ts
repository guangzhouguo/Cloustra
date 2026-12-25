import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {RoomCoordinatorService} from '../src/server/room-coordinator/service';
import {RoomMatcher} from '../src/server/room-coordinator/matcher';
import type {RoomExecutor,WorkerObservation} from '../src/server/room-coordinator/native-executor';
import type {RoomDecision,RoomTask} from '../src/shared/room-coordinator';
import type {CodexDelivery} from '../src/shared/codex-sync';
const clean:Array<()=>void|Promise<void>>=[];
afterEach(async()=>{for(const c of clean.splice(0).reverse())await c();});
function fixture(decisions:RoomDecision[],matcher?:RoomMatcher){
 const root=mkdtempSync(join(tmpdir(),'room-run-'));clean.push(()=>rmSync(root,{recursive:true,force:true}));const workspace=new WorkspaceStore(join(root,'workspace.sqlite'));clean.push(()=>workspace.close());
 const project=workspace.createProjectDraft(randomUUID(),'测试房间',['/test']);workspace.publishProject(project.id);
 const receipts=new Map<string,CodexDelivery>(),observations=new Map<string,WorkerObservation>();let loseResponse=false;
 const executor:RoomExecutor={
  async create(projectId,id,title){const s=workspace.createSessionDraft(id,projectId,title,'/test');workspace.bindSession(s.id,'native-'+s.id);workspace.publishSession(s.id);return workspace.getSession(s.id)!;},
  async observe(task){const o=observations.get(task.id);return o?{...o,receipt:o.receipt?.requestId===task.requestId?o.receipt:receipts.get(task.requestId)??null}:{receipt:receipts.get(task.requestId)??null,turn:null,pending:0,text:'',manual:false};},
  async send(task){const r:CodexDelivery={id:task.requestId,requestId:task.requestId,threadId:task.nativeThreadId!,text:task.input,status:'running',turnId:'turn-'+task.requestId,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),error:null};receipts.set(task.requestId,r);if(loseResponse)throw Error('response lost');return r;},
  async read(id){const s=workspace.getSession(id);if(!s)throw Error('missing');return {text:'原会话可见上下文',next:null};},
  async stop(task){const r=receipts.get(task.requestId);if(r)receipts.set(task.requestId,{...r,status:'interrupted'});},
 };
 const router={snapshot:()=>({model:'deepseek-test',revision:'r1'}),async run(){return {decision:decisions.shift()??{action:'reply' as const,text:'收到结果，等待验收'},model:'deepseek-test',connectionRevision:'r1',usage:{inputTokens:1,outputTokens:1}};}};
 const options={dataDir:join(root,'rooms'),workspace,executor,router,matcher,autoStart:false};let service=new RoomCoordinatorService(options);clean.push(()=>service.close());const main=service.ensure(project.id);
 return {workspace,project,main,receipts,observations,decisions,executor,router,get service(){return service;},lose(){loseResponse=true;},async restart(){await service.close();service=new RoomCoordinatorService(options);},async pump(){await service.tick();await service.tick();}};
}
const delegate=(sessionId:string|null=null):RoomDecision=>({action:'delegate',text:'交给执行会话',title:'检查文件',objective:'检查并报告结果',acceptance:'给出检查依据',sessionId});
it('persists the room worker limit and respects it for overlapping requests to open new sessions',async()=>{
 const f=fixture([],new RoomMatcher(async docs=>docs.map(()=>null)));
 const main=f.main.id;
 expect(f.service.view(main).room.executionSessionLimit).toBe(10);
 const setLimit=()=>({action:'set-execution-limit' as const,requestId:randomUUID(),revision:f.service.view(main).room.revision});
 await expect(f.service.action(main,{...setLimit(),executionSessionLimit:0},()=>{})).rejects.toThrow();
 const edit={...setLimit(),executionSessionLimit:1,expectedExecutionSessionLimit:10};
 const room=f.service.store.room(main);f.service.store.update(main,room.revision,{});
 await f.service.action(main,edit,()=>{});
 await expect(f.service.action(main,{...edit,requestId:randomUUID(),executionSessionLimit:2},()=>{})).rejects.toThrow('上限已更改');
 await f.restart();expect(f.service.view(main).room.executionSessionLimit).toBe(1);
 const texts=['新建会话整理上海行程','另开会话检查上海行程的雨天安排'];
 await Promise.all(texts.map(text=>f.service.send(main,{requestId:randomUUID(),text},()=>{})));
 for(let i=0;i<5;i++){
  await f.pump();
  f.service.store.db.exec("UPDATE effects SET due=0 WHERE kind IN ('route','wake')");
 }
 expect(f.workspace.directory().sessions.filter(s=>s.projectId===f.project.id&&s.agent==='codex')).toHaveLength(1);
 expect(f.service.view(main).tasks).toHaveLength(2);
 expect(new Set(f.service.view(main).tasks.map(t=>t.appSessionId)).size).toBe(1);
});
it('keeps immutable source questions and worker background on each reply across followups and history pages',async()=>{
 const f=fixture([],new RoomMatcher(async docs=>docs.map(()=>null)));
 const main=f.main.id,worker=await f.executor.create(f.project.id,randomUUID(),'沪上安排',()=>{});
 const q1={requestId:randomUUID(),text:'沪上安排：周六原计划去外滩。'};
 const q2={requestId:randomUUID(),text:'继续'};
 const answer=(id:string,text:string)=>{
  const t=f.service.store.task(id),r=f.receipts.get(t.requestId)!;
  f.observations.set(id,{receipt:{...r,status:'completed'},turn:{id:r.turnId!,status:'completed'},pending:0,text,manual:false});
 };
 await f.service.send(main,q1,()=>{});await f.pump();const first=f.service.view(main).tasks[0];
 await f.service.send(main,q2,()=>{});await f.pump();
 answer(first.id,'遇雨，外滩改去上博。');await f.pump();await f.pump();
 answer(first.id,'已按雨天计划安排去上博。');await f.pump();await f.restart();
 const items=f.service.history(main,'999999999',30).items.filter(i=>i.role==='assistant');
 expect(items.map(i=>i.roomReplyContext?.sourceMessageId)).toEqual([q1.requestId,q2.requestId]);
 expect(items[1].roomReplyContext).toMatchObject({sourceQuestion:q2.text,executorTitle:'沪上安排',appSessionId:worker.id});
 expect(items[1].roomReplyContext?.excerpts.map(e=>e.text)).toContain('遇雨，外滩改去上博。');
});
it('dispatches standalone work locally and resolves an unresolved reference without asking the user to select',async()=>{
 const f=fixture([],new RoomMatcher(async docs=>docs.map(()=>null)));
 f.router.snapshot=()=>({model:'owner-brain',revision:'r1'});
 const topic='设计一张西餐菜单';
 const another=f.workspace.importProject('other-room','另一个房间',['/other']);
 const foreign=await f.executor.create(another.id,randomUUID(),topic,()=>{});
 const music=await f.executor.create(f.project.id,randomUUID(),'弦乐编曲',()=>{});
 const weather=await f.executor.create(f.project.id,randomUUID(),'天气跟踪',()=>{});
 const send=async(text:string)=>{const requestId=randomUUID();await f.service.send(f.main.id,{requestId,text},()=>{});await f.pump();return requestId;};
 await send(topic);
 const [created]=f.service.view(f.main.id).tasks;
 expect(created).toMatchObject({state:'running',input:topic});
 expect([foreign.id,music.id,weather.id]).not.toContain(created.appSessionId);
 expect(f.workspace.getSession(created.appSessionId!)?.projectId).toBe(f.project.id);
 const receipt=f.receipts.get(created.requestId)!;
 f.observations.set(created.id,{receipt:{...receipt,status:'completed'},turn:{id:receipt.turnId!,status:'completed'},pending:0,text:'已完成',manual:false});
 await f.pump();
 await send('弦乐编曲，写一个乐句');
 expect([...f.receipts.values()].at(-1)?.threadId).toBe(music.nativeThreadId);
 const id=await send('把上次那份换掉');
 const view=f.service.view(f.main.id);
 expect(view.choices).toEqual([]);
 expect(view.tasks.find(t=>t.sourceMessageId===id)?.appSessionId).toBe(music.id);
 expect(view.tasks.find(t=>t.sourceMessageId===id)).toMatchObject({state:'queued',input:'把上次那份换掉'});
 expect(view.tasks.some(t=>t.appSessionId===foreign.id)).toBe(false);
 expect(f.receipts.size).toBe(2); // The selected worker is still running its earlier turn.
});
it('starts a separate worker when an independent request only partly overlaps a candidate and DeepSeek is unavailable',async()=>{
 const f=fixture([],new RoomMatcher(async docs=>docs.map(()=>null)));
 f.router.snapshot=()=>({model:'owner-brain',revision:'r1'});
 const existing=await f.executor.create(f.project.id,randomUUID(),'办公茶水文具',()=>{});
 await f.executor.create(f.project.id,randomUUID(),'外语教学',()=>{});
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'制作办公室文具和茶水的本月采购表'},()=>{});await f.pump();
 const view=f.service.view(f.main.id);
 expect(view.choices).toEqual([]);expect(view.tasks[0].state).toBe('running');expect(view.tasks[0].appSessionId).not.toBe(existing.id);
});
it('includes the confirmed reply to a retrieved past request when only the reply contains the needed fact',async()=>{
 const f=fixture([],new RoomMatcher(async docs=>docs.map(()=>null)));
 const worker=await f.executor.create(f.project.id,randomUUID(),'雨丘观测站',()=>{});
 const question='雨丘观测站的资料架放在哪间屋子？请查记录。';
 await f.service.send(f.main.id,{requestId:randomUUID(),text:question},()=>{});await f.pump();
 const first=f.service.view(f.main.id).tasks[0],receipt=f.receipts.get(first.requestId)!;
 const answer='档案原件记载在北楼 208 室。';
 f.observations.set(first.id,{receipt:{...receipt,status:'completed'},turn:{id:receipt.turnId!,status:'completed'},pending:0,text:answer,manual:false});
 await f.pump();
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'雨丘观测站之前确认的资料架位置是什么？'},()=>{});await f.pump();
 const references=f.service.references(worker.id,true);
 expect(references.map(r=>r.text)).toEqual(expect.arrayContaining([question,answer]));
});
it('refuses a direct planner answer without adding it to the conversation',async()=>{
 const f=fixture([{action:'reply',reason:'discussion-only',text:'路由器代答'}]);
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'你好'},()=>{});await f.pump();
 expect(f.service.view(f.main.id).detail.items.map(i=>i.text)).toEqual(['你好']);
 expect(f.service.view(f.main.id).failedRequests).toBe(1);
});
it('supplies project identity before delegating the first project inspection to a new session',async()=>{
 const f=fixture([delegate()]);let received:any;
 const run=f.router.run.bind(f.router);f.router.run=async function(context?:any){received=context;return run();};
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'讲下当前房间项目的功能，请先检查本项目'} ,()=>{});await f.pump();
 const state=JSON.parse(received.messages[0].content.split('\n').slice(1).join('\n'));
 expect(state.room.project).toEqual({id:f.project.id,name:'测试房间',roots:['/test']});
 const task=f.service.view(f.main.id).tasks[0];expect(task.state).toBe('running');
 expect(f.workspace.getSession(task.appSessionId!)?.projectId).toBe(f.project.id);
 expect(f.workspace.directory().sessions.filter(s=>s.agent==='codex')).toHaveLength(1);
});
it('delegates to a new original session once and replays the same message receipt',async()=>{
 const f=fixture([delegate()]),input={requestId:randomUUID(),text:'请检查文件'};await f.service.send(f.main.id,input,()=>{});await f.service.send(f.main.id,input,()=>{});await f.pump();const task=f.service.view(f.main.id).tasks[0];expect(task.state).toBe('running');expect(f.workspace.getSession(task.appSessionId!)?.nativeThreadId).toBe(task.nativeThreadId);expect(f.receipts.size).toBe(1);expect(f.service.view(f.main.id).tasks).toHaveLength(1);
 expect(f.service.read(f.main.id).usage).toMatchObject({lastInputTokens:null,lastOutputTokens:null,observedAt:null});
});
it('uses a selected existing session without copying it',async()=>{
 const f=fixture([]),worker=f.workspace.createSessionDraft(randomUUID(),f.project.id,'已存在','/test');f.workspace.bindSession(worker.id,'native-existing');
 // A separate router response is input, not an implementation mock.
 f.decisions.push(delegate(worker.id));
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'使用已存在会话检查'},()=>{});await f.pump();expect(f.service.view(f.main.id).tasks[0].appSessionId).toBe(worker.id);expect(f.receipts.values().next().value?.threadId).toBe('native-existing');
});
it('requires a reason before creating another session when this room has an existing executor',async()=>{
 const f=fixture([delegate()]);const worker=await f.executor.create(f.project.id,randomUUID(),'已有项目检查',()=>{});
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'请继续检查这个项目'},()=>{});await f.pump();
 expect(f.service.view(f.main.id).room.error).toContain('新建');
 expect(f.service.view(f.main.id).failedRequests).toBe(1);
 expect(f.service.view(f.main.id).tasks).toHaveLength(0);
 expect(f.workspace.directory().sessions.map(s=>s.id).sort()).toEqual([f.main.id,worker.id].sort());
});
it('refreshes the room directory if a worker becomes available during a new-session decision',async()=>{
 const f=fixture([delegate()]);const original=f.router.run;let workerId='';
 f.router.run=async()=>{
  if(!workerId){const worker=await f.executor.create(f.project.id,randomUUID(),'检查会话',()=>{});workerId=worker.id;f.decisions.push(delegate(workerId));}
  return original();
 };
 const requestId=randomUUID();await f.service.send(f.main.id,{requestId,text:'请检查项目'},()=>{});await f.service.tick();
 expect(f.service.view(f.main.id)).toMatchObject({pendingRequests:1,failedRequests:0,tasks:[]});
 f.service.store.db.prepare("UPDATE effects SET due=0 WHERE kind='route' AND id=?").run(requestId);
 await f.pump();
 expect(f.service.view(f.main.id).tasks[0]).toMatchObject({sourceMessageId:requestId,appSessionId:workerId,state:'running'});
 expect(f.workspace.directory().sessions).toHaveLength(2);
});
it('assigns a second task to its own session while a same-directory task is still running',async()=>{
 const f=fixture([delegate(),{action:'delegate',text:'安排独立研究',title:'资料研究',objective:'查资料',acceptance:'给出来源',sessionId:null,newSessionReason:'已有会话负责项目检查，本任务需要独立的研究上下文。'}]);
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查项目文件'},()=>{});await f.pump();
 const first=f.service.view(f.main.id).tasks[0];
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'另外单独查资料'},()=>{});await f.pump();
 const second=f.service.view(f.main.id).tasks.find(t=>t.id!==first.id)!;
 expect(second.state).toBe('queued');expect(second.appSessionId).toBeTruthy();
 expect(second.appSessionId).not.toBe(first.appSessionId);expect(second.nativeThreadId).toBeTruthy();
 expect(second).toHaveProperty('queueReason',expect.stringContaining('检查文件'));
 expect(f.receipts.size).toBe(1);
 const receipt=f.receipts.get(first.requestId)!;
 f.observations.set(first.id,{receipt:{...receipt,status:'completed'},turn:{id:receipt.turnId!,status:'completed'},pending:0,text:'已完成检查',manual:false});
 f.service.store.db.prepare("UPDATE effects SET due=0 WHERE kind='wake' AND id=?").run(second.id);
 await f.pump();
 expect(f.service.view(f.main.id).tasks.find(t=>t.id===second.id)?.state).toBe('running');
 expect(f.receipts.size).toBe(2);
});
it('retains the first request when an independent request arrives during routing',async()=>{
 const f=fixture([delegate()]);const worker=await f.executor.create(f.project.id,randomUUID(),'房间执行',()=>{});
 f.decisions.push(delegate(worker.id),delegate(worker.id));
 let entered!:()=>void,release!:()=>void;const started=new Promise<void>(r=>{entered=r;}),gate=new Promise<void>(r=>{release=r;});
 const original=f.router.run;let first=true;
 f.router.run=async()=>{if(first){first=false;entered();await gate;}return original();};
 const one=randomUUID(),two=randomUUID();await f.service.send(f.main.id,{requestId:one,text:'检查甲'},()=>{});
 const pending=f.service.tick();await started;
 await f.service.send(f.main.id,{requestId:two,text:'另一个任务，检查乙'},()=>{});release();await pending;await f.pump();await f.pump();
 expect(f.service.view(f.main.id).tasks.map(t=>t.sourceMessageId).sort()).toEqual([one,two].sort());
 expect(f.service.view(f.main.id).tasks.every(t=>t.appSessionId===worker.id)).toBe(true);
 expect(f.receipts.size).toBe(1);
});
it('reconciles a lost delivery response after restart without sending again',async()=>{
 const f=fixture([delegate()]);f.lose();await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();expect(f.service.view(f.main.id).tasks[0].state).toBe('unknown');await f.restart();await f.pump();expect(f.service.view(f.main.id).tasks[0].state).toBe('running');expect(f.receipts.size).toBe(1);
});
it('completes on the worker reply and accepts a legacy client acknowledgement idempotently',async()=>{
 const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();const task=f.service.view(f.main.id).tasks[0],receipt=f.receipts.get(task.requestId)!;
 f.observations.set(task.id,{receipt:{...receipt,status:'completed'},turn:{id:receipt.turnId!,status:'completed'},pending:0,text:'检查完成：2 个文件',manual:false});await f.pump();expect(f.service.view(f.main.id).tasks[0].state).toBe('completed');
 const v=f.service.view(f.main.id);await f.service.action(f.main.id,{requestId:randomUUID(),revision:v.room.revision,action:'accept',taskId:task.id},()=>{});expect(f.service.view(f.main.id).tasks[0].state).toBe('completed');
});
it('resumes accepted work in the original session with a fresh assignment',async()=>{
 const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();
 const task=f.service.view(f.main.id).tasks[0],receipt=f.receipts.get(task.requestId)!;
 f.observations.set(task.id,{receipt:{...receipt,status:'completed'},turn:{id:receipt.turnId!,status:'completed'},pending:0,text:'检查完成',manual:false});await f.pump();
 await f.service.action(f.main.id,{requestId:randomUUID(),revision:f.service.view(f.main.id).room.revision,action:'accept',taskId:task.id},()=>{});
 // The old assignment's cleanup can arrive after the next turn has started.
 f.service.store.db.prepare("UPDATE effects SET due=? WHERE kind='stop' AND id=?").run(Date.now()+60000,task.id);
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'按相同要求再核查一次',taskId:task.id},()=>{});await f.pump();
 const [resumed]=f.service.view(f.main.id).tasks;
 expect(resumed).toMatchObject({id:task.id,appSessionId:task.appSessionId,nativeThreadId:task.nativeThreadId,state:'running'});
 expect(resumed.assignmentId).not.toBe(task.assignmentId);
 expect(f.receipts.size).toBe(2);
 f.service.store.db.prepare("UPDATE effects SET due=0 WHERE kind='stop' AND id=?").run(task.id);
 await f.pump();
 expect(f.receipts.get(resumed.requestId)?.status).toBe('running');
});
it('pauses automatic work on human intervention and does not stop the human turn',async()=>{
 const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();const task=f.service.view(f.main.id).tasks[0],receipt=f.receipts.get(task.requestId)!;
 f.observations.set(task.id,{receipt,turn:{id:'human-turn',status:'inProgress'},pending:0,text:'人工继续',manual:true});await f.pump();expect(f.service.view(f.main.id).tasks[0].state).toBe('manual');
 await f.service.action(f.main.id,{requestId:randomUUID(),revision:f.service.view(f.main.id).room.revision,action:'stop',taskId:task.id},()=>{});await f.pump();expect(f.receipts.get(task.requestId)?.status).toBe('running');expect(f.service.view(f.main.id).tasks[0].state).toBe('stopped');
});
it('keeps independent new messages from fanning out to all existing tasks',async()=>{
 const f=fixture([delegate(),{...delegate(),newSessionReason:'话题不同'} as RoomDecision]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'执行检查'},()=>{});await f.pump();await f.service.send(f.main.id,{requestId:randomUUID(),text:'另外聊一个问题'},()=>{});await f.pump();expect(f.receipts.size).toBe(1);expect(f.service.view(f.main.id).detail.items.at(-1)?.text).toBe('另外聊一个问题');expect(f.service.view(f.main.id).tasks).toHaveLength(2);
});
it('keeps an in-flight task follow-up queued until its owned turn ends',async()=>{
 const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'执行检查'},()=>{});await f.pump();const task=f.service.view(f.main.id).tasks[0];
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'再检查第三个文件',taskId:task.id},()=>{});await f.pump();expect(f.service.view(f.main.id).room.error).toBe('');expect(f.receipts.size).toBe(1);
 const receipt=f.receipts.get(task.requestId)!;f.observations.set(task.id,{receipt:{...receipt,status:'completed'},turn:{id:receipt.turnId!,status:'completed'},pending:0,text:'第一轮完成',manual:false});await f.pump();
 expect(f.service.view(f.main.id).tasks[0].state).toBe('running');expect(f.receipts.size).toBe(2);
});
it('does not resurrect a task when stop arrives during native creation',async()=>{
 const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.service.tick();const task=f.service.view(f.main.id).tasks[0];
 const original=f.executor.create;f.executor.create=async(...args)=>{const s=await original(...args);await f.service.action(f.main.id,{requestId:randomUUID(),revision:f.service.view(f.main.id).room.revision,action:'stop',taskId:task.id},()=>{});return s;};
 await f.pump();expect(f.service.view(f.main.id).tasks[0].state).toBe('stopped');expect(f.receipts.size).toBe(0);
});
it('refuses another room worker before creating a ticket or sending work',async()=>{
 const f=fixture([]);const p=f.workspace.createProjectDraft(randomUUID(),'其他',['/other']),w=f.workspace.createSessionDraft(randomUUID(),p.id,'private','/other');f.workspace.bindSession(w.id,'foreign');f.decisions.push(delegate(w.id));
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();expect(f.service.view(f.main.id).tasks).toHaveLength(0);expect(f.service.view(f.main.id).room.error).toContain('当前房间');expect(f.receipts.size).toBe(0);
});
it('pauses on a direct user message even before a new native turn appears',async()=>{
 const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();const task=f.service.view(f.main.id).tasks[0];
 f.service.humanInput(task.nativeThreadId!,randomUUID());await f.pump();expect(f.service.view(f.main.id).tasks[0].state).toBe('manual');expect(f.receipts.size).toBe(1);
});
it('does not resurrect stopped work when an in-flight observation returns late',async()=>{
 const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();const task=f.service.view(f.main.id).tasks[0],original=f.executor.observe;let once=true;
 f.executor.observe=async t=>{const result=await original(t);if(once){once=false;await f.service.action(f.main.id,{requestId:randomUUID(),revision:f.service.view(f.main.id).room.revision,action:'stop',taskId:task.id},()=>{});}return {...result,receipt:{...f.receipts.get(task.requestId)!,status:'completed'},text:'迟到结果'};};
 await f.pump();expect(f.service.view(f.main.id).tasks[0].state).toBe('stopped');
});
it('keeps a concurrent human takeover when observation began under the old lease',async()=>{
 const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();const task=f.service.view(f.main.id).tasks[0],original=f.executor.observe;let once=true;
 f.executor.observe=async t=>{const result=await original(t);if(once){once=false;f.service.humanInput(task.nativeThreadId!,randomUUID());}return {...result,receipt:{...f.receipts.get(task.requestId)!,status:'completed'},text:'迟到结果'};};
 await f.pump();expect(f.service.view(f.main.id).tasks[0].state).toBe('manual');
});
it('discards an old routing decision when the user changes the request during inference',async()=>{
 const f=fixture([delegate(),{action:'reply',reason:'withdrawn',text:'上一条暂不执行'},delegate()]);let release!:()=>void,started!:()=>void;const entered=new Promise<void>(r=>{started=r;}),gate=new Promise<void>(r=>{release=r;}),original=f.router.run;let once=true;
 let revisedContext='';
 f.router.run=async(context?:{messages:Array<{content:string}>})=>{if(once){once=false;started();await gate;}else if(!revisedContext)revisedContext=context!.messages[0].content;return original();};
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'执行检查'},()=>{});const flight=f.service.tick();await entered;
 const next=randomUUID();await f.service.send(f.main.id,{requestId:next,text:'先别执行，我们讨论范围'},()=>{});release();await flight;await f.pump();
 expect(JSON.parse(revisedContext.split('\n').slice(1).join('\n')).laterRequests).toEqual([{id:next,taskId:null,text:'先别执行，我们讨论范围'}]);
 await f.pump();expect([...f.receipts.values()].map(x=>x.text)).toEqual(['先别执行，我们讨论范围']);expect(f.service.view(f.main.id).tasks).toHaveLength(1);
});

it('serializes two queued tasks for the same existing worker without mutual blocking',async()=>{const f=fixture([]);const w=await f.executor.create(f.project.id,randomUUID(),'worker',()=>{});f.decisions.push(delegate(w.id),delegate(w.id));await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查甲'},()=>{});await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查乙'},()=>{});await f.pump();expect(f.receipts.size).toBe(1);expect(f.service.view(f.main.id).tasks.map(t=>t.state).sort()).toEqual(['queued','running']);});
it('retries an unsettled stop effect until native cancellation is confirmed',async()=>{const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();const task=f.service.view(f.main.id).tasks[0];let calls=0;f.executor.stop=async()=>{calls++;if(calls===1)throw Error('停止结果待核对');};await f.service.action(f.main.id,{requestId:randomUUID(),revision:f.service.view(f.main.id).room.revision,action:'stop',taskId:task.id},()=>{});await f.service.tick();expect(f.service.view(f.main.id).tasks[0].stopRequested).toBe(true);await new Promise(r=>setTimeout(r,2100));await f.service.tick();expect(calls).toBe(2);expect(f.service.view(f.main.id).tasks[0].stopRequested).toBe(false);});

it('refuses delegation when an earlier user constraint is missing from bounded context',async()=>{const f=fixture([delegate()]);f.service.store.append(f.main.id,{id:randomUUID(),role:'user',text:'不得删除 original.txt。'+'甲'.repeat(10000),taskId:null});f.service.store.append(f.main.id,{id:randomUUID(),role:'assistant',text:'乙'.repeat(6000),taskId:null});await f.service.send(f.main.id,{requestId:randomUUID(),text:'按前面的约束执行'},()=>{});await f.pump();expect(f.receipts.size).toBe(0);expect(f.service.view(f.main.id).room.error).toContain('用户要求尚未完整载入');});
it('reads every part of an oversized old message before advancing its checkpoint',async()=>{const f=fixture([delegate()]);const source='必须保留 original.txt。'+'甲'.repeat(10000)+'不得删除 backup.txt。';f.service.store.append(f.main.id,{id:randomUUID(),role:'user',text:source,taskId:null});const parts:string[]=[];(f.router as any).summarize=async(text:string)=>{parts.push(JSON.parse(text).source.text);return '保留 original.txt 和 backup.txt，不得删除';};await f.service.send(f.main.id,{requestId:randomUUID(),text:'按前面的约束执行'},()=>{});await f.pump();expect(parts.join('')).toBe(source);expect(parts.length).toBeGreaterThan(1);expect(f.service.view(f.main.id).tasks[0].input).toBe('按前面的约束执行');expect(f.receipts.size).toBe(1);});

it('retains a completed delivery when a human starts a separate turn',async()=>{const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();const task=f.service.view(f.main.id).tasks[0],r=f.receipts.get(task.requestId)!;f.observations.set(task.id,{receipt:{...r,status:'completed'},turn:{id:r.turnId!,status:'completed'},pending:0,text:'完成',manual:false});await f.pump();f.service.humanInput(task.nativeThreadId!,randomUUID());expect(f.service.view(f.main.id).tasks[0].state).toBe('completed');});
it('refuses a worker moved to another project while observing before dispatch',async()=>{const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.service.tick();const original=f.executor.observe;f.executor.observe=async task=>{const o=await original(task);const p=f.workspace.createProjectDraft(randomUUID(),'other',['/other']);f.workspace.importSession({id:task.nativeThreadId!,provider:'codex',model:'gpt',title:task.title,cwd:'/other',updatedAt:new Date().toISOString(),archived:false,state:'idle',stateSource:'test',capabilities:{read:true,send:true,interrupt:true}},p.id);return o;};await f.service.tick();expect(f.receipts.size).toBe(0);expect(f.service.view(f.main.id).room.error).toContain('当前房间');});

it('can dispatch a follow-up after a completed human turn is explicitly handed back',async()=>{const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();const task=f.service.view(f.main.id).tasks[0];f.service.humanInput(task.nativeThreadId!,randomUUID());f.observations.set(task.id,{receipt:f.receipts.get(task.requestId)!,turn:{id:'human-done',status:'completed'},pending:0,text:'人工完成',manual:true});await f.service.action(f.main.id,{requestId:randomUUID(),revision:f.service.view(f.main.id).room.revision,action:'resume',taskId:task.id},()=>{});await f.service.send(f.main.id,{requestId:randomUUID(),text:'继续检查',taskId:task.id},()=>{});await f.pump();expect(f.receipts.size).toBe(2);expect(f.service.view(f.main.id).tasks[0].state).toBe('running');});

it('continues observing execution while another room waits for its model',async()=>{const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();const task=f.service.view(f.main.id).tasks[0],receipt=f.receipts.get(task.requestId)!;const p=f.workspace.createProjectDraft(randomUUID(),'second',['/second']),m=f.service.ensure(p.id);let entered!:()=>void,release!:()=>void;const began=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);f.router.run=async()=>{entered();await gate;return {decision:{action:'reply',text:'讨论'},model:'deepseek-test',connectionRevision:'r1',usage:{inputTokens:1,outputTokens:1}};};await f.service.send(m.id,{requestId:randomUUID(),text:'讨论'},()=>{});const first=f.service.tick();await began;f.observations.set(task.id,{receipt:{...receipt,status:'completed'},turn:{id:receipt.turnId!,status:'completed'},pending:0,text:'已完成',manual:false});await new Promise(r=>setTimeout(r,0));const second=f.service.tick();await new Promise(r=>setTimeout(r,30));const state=f.service.view(f.main.id).tasks[0].state;release();await Promise.all([first,second]);expect(state).toBe('completed');});

it('retries a failed owned turn using its latest baseline, not the preceding turn',async()=>{const f=fixture([delegate()]);await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();const task=f.service.view(f.main.id).tasks[0],r=f.receipts.get(task.requestId)!;f.service.store.saveTask({...task,baselineTurnId:'previous-turn'});f.observations.set(task.id,{receipt:{...r,status:'failed'},turn:{id:r.turnId!,status:'failed'},pending:0,text:'失败',manual:false});await f.pump();await f.service.action(f.main.id,{requestId:randomUUID(),revision:f.service.view(f.main.id).room.revision,action:'retry',taskId:task.id},()=>{});await f.pump();expect(f.receipts.size).toBe(2);expect(f.service.view(f.main.id).tasks[0].state).toBe('running');});

it('admits one room decision loop and refuses dispatch until its original model receipt is confirmed',async()=>{
 const f=fixture([delegate()]);let admits=0,releases=0;
 (f.router as any).begin=async(id:string)=>{expect(id).toBe(f.main.id);admits++;return {router:f.router,finish:async()=>{releases++;throw Error('original model receipt unknown');}};};
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();
 expect(admits).toBe(1);expect(releases).toBe(1);expect(f.receipts.size).toBe(0);expect(f.service.view(f.main.id).tasks).toHaveLength(0);expect(f.service.view(f.main.id).room.error).toContain('unknown');
});

it('keeps the personal context binding when rebinding a room under a managed source',async()=>{
 const f=fixture([delegate()]);
 f.router.snapshot=()=>({model:'head-model',revision:'owner-2',contextRevision:'r1'});
 const run=f.router.run;f.router.run=async()=>({...await run(),connectionRevision:'owner-2'});
 await f.service.action(f.main.id,{requestId:randomUUID(),revision:f.service.view(f.main.id).room.revision,action:'bind-model'},()=>{});
 expect(f.service.view(f.main.id).room.connectionRevision).toBe('r1');
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'继续'},()=>{});await f.pump();
 expect([...f.receipts.values()].map(r=>r.text)).toEqual(['继续']);
});

it('does not dispatch after its admitted source was revoked following the decision',async()=>{
 const f=fixture([delegate()]);(f.router as any).begin=async()=>({router:f.router,assertActive:async()=>{throw Error('revoked');},finish:async()=>{}});
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();expect(f.receipts.size).toBe(0);expect(f.service.view(f.main.id).room.error).toContain('revoked');
});

it('keeps a saved request pending across restart until the room reconnects',async()=>{
 const f=fixture([delegate()]);
 const input={requestId:randomUUID(),text:'等待重连后继续'};
 await f.service.send(f.main.id,input,()=>{});await f.restart();await f.pump();
 expect(f.service.view(f.main.id)).toMatchObject({pendingRequests:1,failedRequests:0,tasks:[]});
 f.service.authorize(f.main.id,()=>{});await f.pump();
 expect(f.service.view(f.main.id).tasks.map(t=>t.sourceMessageId)).toEqual([input.requestId]);
 expect(f.receipts.size).toBe(1);
});

it('queues an unsubmitted busy worker and retries the identical assignment',async()=>{
 const f=fixture([delegate()]),original=f.executor.send,ids:string[]=[];
 f.executor.send=async(task,guard)=>{
  ids.push(task.requestId);
  if(ids.length===1)throw Object.assign(Error('执行器忙'),{code:'ROOM_WORKER_BUSY'});
  return original(task,guard);
 };
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'排队测试'},()=>{});await f.pump();
 const task=f.service.view(f.main.id).tasks[0];expect(task.state).toBe('queued');expect(f.receipts.size).toBe(0);
 f.service.store.db.prepare("UPDATE effects SET due=0 WHERE kind='wake' AND id=?").run(task.id);await f.pump();
 expect(ids).toEqual([task.requestId,task.requestId]);expect(f.receipts.size).toBe(1);
});

it.each([false,true])('settles a reserved Server handoff before closing its room store (revoked: %s)',async revoked=>{
 const f=fixture([delegate()]);let savedGuard:()=>void;let drained=false;
 const send=f.executor.send.bind(f.executor);
 f.executor.send=async(task,guard)=>{
  savedGuard=guard;const receipt={...await send(task,guard),status:'submitting' as const,turnId:null};
  f.receipts.set(task.requestId,receipt);return receipt;
 };
 f.executor.settleSubmissions=async tasks=>{
  expect(tasks.some(t=>f.receipts.has(t.requestId))).toBe(true);
  if(revoked)expect(savedGuard).toThrow(/重新连接/);else savedGuard();
  drained=true;
 };
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'交接测试'},()=>{});await f.pump();
 if(revoked)f.service.revoke();
 await f.restart();expect(drained).toBe(true);f.executor.settleSubmissions=undefined;
});

it('relays the original input and worker replies verbatim, across follow-ups and restart',async()=>{
 const f=fixture([delegate()]);
 const input='  你好\n\n只发送这句。  ';
 await f.service.send(f.main.id,{requestId:randomUUID(),text:input},()=>{});await f.pump();
 const [task]=f.service.view(f.main.id).tasks,receipt=f.receipts.get(task.requestId)!;
 expect(receipt.text).toBe(input);
 const detail=()=>f.service.view(f.main.id).detail.items.map(i=>i.text);
 expect(detail()).toEqual([input]);
 const first={id:'m1',text:'正在查询\n',phase:'commentary' as const};
 const last={id:'m2',text:'**结果**\n\n[来源](https://example.org)  ',phase:'final' as const};
 const observed={receipt,turn:{id:receipt.turnId!,status:'inProgress' as const},pending:0,text:'',manual:false,replies:[first]};
 f.observations.set(task.id,observed);await f.pump();
 expect(detail()).toEqual([input,first.text]);
 f.observations.set(task.id,{...observed,turn:{id:receipt.turnId!,status:'completed'},receipt:{...receipt,status:'completed'},text:last.text,replies:[{...first,text:'查询完成'},last]});await f.pump();
 expect(detail()).toEqual([input,'查询完成',last.text]);
 expect(f.service.view(f.main.id).tasks[0].state).toBe('completed');
 await f.restart();f.service.authorize(f.main.id,()=>{});await f.pump();
 expect(detail()).toEqual([input,'查询完成',last.text]);
 f.decisions.push({action:'followup',taskId:task.id,text:'synthetic answer',instruction:'synthetic prompt'});
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'  继续\n'},()=>{});await f.pump();
 expect([...f.receipts.values()].at(-1)?.text).toBe('  继续\n');
 expect(f.service.view(f.main.id).tasks[0].appSessionId).toBe(task.appSessionId);
});

it('upgrades a legacy room without losing genuine chat or rewriting the worker answer on restart',async()=>{
 const f=fixture([delegate()]),room=f.main.id,store=f.service.store;
 const greeting=randomUUID(),question=randomUUID(),raw='  **天气** 5～15 °C\n\n  原始换行。  ';
 store.append(room,{id:greeting,role:'user',text:'你好',taskId:null});
 store.append(room,{id:'reply:'+greeting,role:'assistant',text:'旧版本实际回复的问候',taskId:null});
 await f.service.send(room,{requestId:question,text:'上海天气'},()=>{});await f.pump();
 const task=f.service.view(room).tasks[0],turn=f.receipts.get(task.requestId)!.turnId;
 const hash=createHash('sha256').update(JSON.stringify(['completed',turn,0,raw])).digest('hex');
 const key='result:'+task.id+':'+hash;
 store.saveTask({...task,state:'review',turnId:turn,result:raw,observedEvent:hash});
 store.append(room,{id:'reply:'+question,role:'assistant',text:'安排查询天气',taskId:null});
 store.append(room,{id:'queued:'+question,role:'assistant',text:'已排队',taskId:task.id});
 store.append(room,{id:key,role:'assistant',text:'已回报，等待验收',taskId:task.id});
 store.remove('room-migration','worker-transcript-v1');
 for(let reboot=0;reboot<2;reboot++){
  await f.restart();
  const expected=['你好','旧版本实际回复的问候','上海天气',raw];
  expect(f.service.view(room).detail.items.map(m=>m.text)).toEqual(expected);
  expect(f.service.history(room,String(Number.MAX_SAFE_INTEGER)).items.map(m=>m.text)).toEqual(expected);
  expect(f.service.store.get('room-legacy-summary',key)).toMatchObject({text:'已回报，等待验收'});
  expect(f.service.view(room).tasks[0].state).toBe('completed');
 }
});

it('keeps only the visible worker replies in the completed turn',async()=>{
 const f=fixture([delegate()]);
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'检查'},()=>{});await f.pump();
 const [task]=f.service.view(f.main.id).tasks,r=f.receipts.get(task.requestId)!;
 f.observations.set(task.id,{receipt:r,turn:{id:r.turnId!,status:'inProgress'},pending:0,manual:false,text:'',
  replies:[{id:'answer',text:'原回复',phase:'final'},{id:'temp',text:'临时可见文字',phase:'commentary'}],repliesReady:false});
 await f.pump();expect(f.service.read(f.main.id).items.at(-1)?.text).toBe('临时可见文字');
 f.observations.set(task.id,{receipt:{...r,status:'completed'},turn:{id:r.turnId!,status:'completed'},pending:0,manual:false,
  text:'原回复',replies:[{id:'earlier',text:'第一条',phase:'commentary'},{id:'answer',text:'原回复',phase:'final'}],repliesReady:true});
 await f.pump();expect(f.service.read(f.main.id).items.map(i=>i.text)).toEqual(['检查','第一条','原回复']);
});

it('delivers all independent registered sources before answers that only restate them',async()=>{
 const matcher=new RoomMatcher(async docs=>docs.map(()=>null)),f=fixture([],matcher);
 const main=f.main.id,worker=await f.executor.create(f.project.id,randomUUID(),'活动安排',()=>{});
 const facts:Array<{sessionId:string;messageId:string;text:string}>=[];
 for(const entry of ['灯光在北台','钥匙在南厅','桌布在西厢','花盆在庭院','纸张在茶室']){
  const q={requestId:randomUUID(),text:'请记录活动安排：'+entry+'。'};
  await f.service.send(main,q,()=>{});await f.pump();
  const task=f.service.view(main).tasks.find(t=>t.sourceMessageId===q.requestId)!;
  const receipt=f.receipts.get(task.requestId)!;
  f.observations.set(task.id,{receipt:{...receipt,status:'completed'},turn:{id:receipt.turnId!,status:'completed'},pending:0,text:'我记下了：'+entry+'。',manual:false});
  await f.pump();facts.push({sessionId:worker.id,messageId:q.requestId,text:q.text});
 }
 matcher.focused=()=>undefined;
 matcher.match=async()=>({sessionId:worker.id,route:'retrieval',ranked:[worker.id],references:facts});
 await f.service.send(main,{requestId:randomUUID(),text:'根据之前的五条记录整理交接'},()=>{});await f.pump();
 const refs=f.service.references(worker.id,true);
 expect(refs.map(r=>r.messageId)).toEqual(expect.arrayContaining(facts.map(f=>f.messageId)));
 expect(refs.length).toBeLessThanOrEqual(8);
});

it('persists evidence found while redirecting a proposed new session at the room limit',async()=>{
 const matcher=new RoomMatcher(async docs=>docs.map(()=>null)),f=fixture([],matcher);
 const main=f.main.id,w=await f.executor.create(f.project.id,randomUUID(),'布展记录',()=>{});
 const fact={sessionId:w.id,messageId:'lighting',text:'原始布灯约定是蓝色柔光。'};
 matcher.match=async(_query,_workers,_facts,_focus,_signal,reuseOnly)=>reuseOnly?
  {sessionId:w.id,ranked:[w.id],references:[fact],route:'retrieval'}:{sessionId:null,ranked:[w.id],references:[],route:'new'};
 await f.service.action(main,{action:'set-execution-limit',requestId:randomUUID(),revision:f.service.view(main).room.revision,executionSessionLimit:1},()=>{});
 await f.service.send(main,{requestId:randomUUID(),text:'另外开会话做布展方案。'},()=>{});await f.pump();
 expect(f.service.view(main).tasks[0].appSessionId).toBe(w.id);
 expect(f.service.references(w.id,true)).toContainEqual(fact);
});

it('keeps corroborating records when the focused worker can handle a substantive question',async()=>{
 const matcher=new RoomMatcher(async docs=>docs.map(()=>null)),f=fixture([],matcher);
 const main=f.main.id;
 const schedule=await f.executor.create(f.project.id,randomUUID(),'馆务',()=>{});
 const worker=await f.executor.create(f.project.id,randomUUID(),'布展',()=>{});
 const original={requestId:randomUUID(),text:'请记录琼湾馆务：演出签到地点在东厅。'};
 const prior={requestId:randomUUID(),text:'给琼湾布展记下签到时间为九点。'};
 for(const [sessionId,q] of [[schedule.id,original],[worker.id,prior]] as const){
  matcher.match=async()=>({sessionId,route:'retrieval',ranked:[sessionId],references:[]});
  await f.service.send(main,q,()=>{});await f.pump();
  const t=f.service.view(main).tasks.find(t=>t.sourceMessageId===q.requestId)!,r=f.receipts.get(t.requestId)!;
  f.observations.set(t.id,{receipt:{...r,status:'completed'},turn:{id:r.turnId!,status:'completed'},text:'已登记',manual:false,pending:0});await f.pump();
 }
 matcher.focused=()=>({sessionId:worker.id,route:'continuation',ranked:[worker.id],references:[]});
 await f.service.send(main,{requestId:randomUUID(),text:'琼湾的演出签到地点和时间是什么？'},()=>{});await f.pump();
 expect(f.service.references(worker.id,true).map(ref=>ref.messageId)).toContain(original.requestId);
});
it.each(['reply','question'])('resolves an earlier %s back to the original visible sources that worker used',async kind=>{
 const matcher=new RoomMatcher(async docs=>docs.map(()=>null)),f=fixture([],matcher);
 const main=f.main.id,a=await f.executor.create(f.project.id,randomUUID(),'排班',()=>{}),b=await f.executor.create(f.project.id,randomUUID(),'联络',()=>{});
 matcher.focused=()=>undefined;
 const original={requestId:randomUUID(),text:'请记录演出排班：陆今在梅园负责签到。'};
 const lookup={requestId:randomUUID(),text:'迎宾的人员找谁？'};
 async function ask(input:{text:string;requestId:string},worker:string,refs:import('../src/server/room-coordinator/matcher').RoomFact[],reply:string){
  matcher.match=async()=>({sessionId:worker,ranked:[worker],route:'retrieval',references:refs});
  await f.service.send(main,input,()=>{});await f.pump();
  const task=f.service.view(main).tasks.find(t=>t.sourceMessageId===input.requestId)!,receipt=f.receipts.get(task.requestId)!;
  f.observations.set(task.id,{receipt:{...receipt,status:'completed'},turn:{id:receipt.turnId!,status:'completed'},text:reply,pending:0,manual:false});
  await f.pump();return f.service.view(main).detail.items.find(i=>i.roomReplyContext?.sourceMessageId===input.requestId)!;
 }
 await ask(original,a.id,[],'收到。');
 const fact={sessionId:a.id,messageId:original.requestId,text:original.text};
 const derived=await ask(lookup,b.id,[fact],'这位迎宾负责人是陆今。');
 const edge=kind==='reply'?{messageId:derived.id,text:derived.text}:{messageId:lookup.requestId,text:lookup.text};
 const later=await ask({text:'那位迎宾负责人去哪里签到？',requestId:randomUUID()},b.id,[{sessionId:b.id,...edge}],'梅园。');
 expect(later.roomReplyContext?.excerpts).toContainEqual(expect.objectContaining({id:original.requestId,text:original.text}));
});

it('lets an independent worker start while another directory in its room is busy',async()=>{
 const f=fixture([]);
 function create(title:string){
  const dir=mkdtempSync(join(tmpdir(),'room-dir-'));clean.push(()=>rmSync(dir,{recursive:true,force:true}));
  return f.workspace.createSessionDraft(randomUUID(),f.project.id,title,dir);
 }
 const a=create('资料'),b=create('行程');
 f.workspace.bindSession(a.id,'native-'+a.id);f.workspace.publishSession(a.id);
 f.workspace.bindSession(b.id,'native-'+b.id);f.workspace.publishSession(b.id);
 f.decisions.push(delegate(a.id),delegate(b.id));
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'核对资料'},()=>{});await f.pump();
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'另一项任务，整理行程'},()=>{});await f.pump();
 expect([...f.receipts.values()].map(r=>r.text)).toEqual(['核对资料','另一项任务，整理行程']);
});

it('retains human control of one session without reserving its directory forever',async()=>{
 const f=fixture([]);
 const a=await f.executor.create(f.project.id,randomUUID(),'资料',()=>{});
 const b=await f.executor.create(f.project.id,randomUUID(),'行程',()=>{});
 f.decisions.push(delegate(a.id),delegate(b.id));
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'核对资料'},()=>{});await f.pump();
 const first=f.service.view(f.main.id).tasks[0];
 f.service.humanInput(a.nativeThreadId!,randomUUID());
 f.observations.set(first.id,{receipt:null,turn:{id:'manual',status:'completed'},manual:true,text:'',pending:0});
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'整理行程'},()=>{});await f.pump();
 expect(f.service.store.task(first.id).state).toBe('manual');
 expect([...f.receipts.values()].map(r=>r.text)).toEqual(['核对资料','整理行程']);
});

it.each(['busy','nested','pending','unknown'])('keeps the workspace lock for %s work',async kind=>{
 const f=fixture([]);
 const a=await f.executor.create(f.project.id,randomUUID(),'资料',()=>{});
 const b=f.workspace.createSessionDraft(randomUUID(),f.project.id,'行程',kind==='nested'?'/test/sub':'/test');
 f.workspace.bindSession(b.id,'native-'+b.id);f.workspace.publishSession(b.id);
 f.decisions.push(delegate(a.id),delegate(b.id));
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'核对资料'},()=>{});await f.pump();
 const first=f.service.view(f.main.id).tasks[0];
 if(kind!=='nested')f.service.humanInput(a.nativeThreadId!,randomUUID());
 f.observations.set(first.id,{receipt:null,turn:kind==='unknown'?null:{id:'manual',status:kind==='pending'?'completed':'inProgress'},manual:true,text:'',pending:kind==='pending'?1:0});
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'整理行程'},()=>{});await f.pump();
 expect([...f.receipts.values()].map(r=>r.text)).toEqual(['核对资料']);
});
