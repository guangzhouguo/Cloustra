import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {RoomCoordinatorService} from '../src/server/room-coordinator/service';
import {RoomMatcher} from '../src/server/room-coordinator/matcher';
import type {RoomExecutor} from '../src/server/room-coordinator/native-executor';
import type {RoomDecision} from '../src/shared/room-coordinator';
import type {CodexDelivery} from '../src/shared/codex-sync';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0))await close();});
function fixture(){
 const root=mkdtempSync(join(tmpdir(),'room-auto-route-')),workspace=new WorkspaceStore(join(root,'workspace.sqlite'));
 const project=workspace.importProject('auto','Room',[root]);
 const receipts=new Map<string,CodexDelivery>(),sent:string[]=[];
 let decision:RoomDecision={action:'ask',text:'请选择一个会话'},unavailable=false,calls=0;
 const executor:RoomExecutor={
  async create(projectId,id,title,guard){guard();const s=workspace.createSessionDraft(id,projectId,title,root);workspace.bindSession(s.id,'native-'+s.id);workspace.publishSession(s.id);return workspace.getSession(s.id)!;},
  async send(task,guard){guard();sent.push(task.input);const r:CodexDelivery={id:task.requestId,requestId:task.requestId,threadId:task.nativeThreadId!,text:task.input,status:'running',turnId:'turn-'+task.requestId,createdAt:'now',updatedAt:'now',error:null};receipts.set(task.requestId,r);return r;},
  async observe(task){const receipt=receipts.get(task.requestId);return {receipt:receipt?{...receipt,status:'completed'}:null,turn:receipt?{id:receipt.turnId!,status:'completed'}:null,pending:0,text:receipt?'原回复':'',manual:false};},
  async read(){return {text:'原会话历史',next:null};},async stop(){},
 };
 const router={snapshot:()=>({model:'deepseek-test',revision:'r1'}),async run(){calls++;if(unavailable)throw Error('DeepSeek offline');return {decision,model:'deepseek-test',connectionRevision:'r1',usage:{inputTokens:0,outputTokens:0}};}};
 const options={dataDir:join(root,'rooms'),workspace,executor,router,matcher:new RoomMatcher(async docs=>docs.map(()=>null)),autoStart:false};
 let service=new RoomCoordinatorService(options);const main=service.ensure(project.id);
 cleanup.push(async()=>{await service.close();workspace.close();rmSync(root,{recursive:true,force:true});});
 return {workspace,project,main,executor,sent,receipts,get service(){return service;},get calls(){return calls;},setDecision(d:RoomDecision){decision=d;},offline(){unavailable=true;},async restart(){await service.close();service=new RoomCoordinatorService(options);},async pump(){for(let i=0;i<5;i++)await service.tick();}};
}
it.each(['ask','offline'] as const)('automatically resolves a local ambiguity when DS returns %s',async mode=>{
 const f=fixture(),a=await f.executor.create(f.project.id,randomUUID(),'上海天气',()=>{});
 const b=await f.executor.create(f.project.id,randomUUID(),'上海行程',()=>{});
 if(mode==='offline')f.offline();
 const text='  查一下上海\n',requestId=randomUUID();
 await f.service.send(f.main.id,{requestId,text},()=>{});await f.pump();
 expect(f.calls).toBe(1);expect(f.service.view(f.main.id).choices).toEqual([]);
 expect(f.sent).toEqual([text]);expect(f.service.view(f.main.id).failedRequests).toBe(0);
 expect([a.id,b.id]).toContain(f.service.view(f.main.id).tasks[0].appSessionId);
});
it('recovers a persisted choice once, waits for authorization, and preserves the exact original text',async()=>{
 const f=fixture(),worker=await f.executor.create(f.project.id,randomUUID(),'上海天气',()=>{});
 const requestId=randomUUID(),text='  查一下上海\n';
 await f.service.send(f.main.id,{requestId,text},()=>{});
 for(const e of f.service.store.routeEffects())f.service.store.complete(e);
 f.service.store.set('room-choice',requestId,{roomId:f.main.id,messageId:requestId,question:'请选择',candidates:[{id:worker.id,title:worker.title}]});
 await f.restart();await f.pump();expect(f.sent).toEqual([]);
 expect(f.service.view(f.main.id).choices).toEqual([]);expect(f.service.view(f.main.id).pendingRequests).toBe(1);
 f.service.authorize(f.main.id,()=>{});await f.pump();expect(f.sent).toEqual([text]);
 await f.restart();f.service.authorize(f.main.id,()=>{});await f.pump();expect(f.sent).toEqual([text]);
 expect(f.service.view(f.main.id).detail.items.filter(m=>m.role==='user').map(m=>m.text)).toEqual([text]);
});
it('does not replay a stale choice whose request already has a durable decision',async()=>{
 const f=fixture();await f.executor.create(f.project.id,randomUUID(),'上海天气',()=>{});
 const requestId=randomUUID(),text='上海天气';await f.service.send(f.main.id,{requestId,text},()=>{});await f.pump();
 const choice={roomId:f.main.id,messageId:requestId,question:'请选择',candidates:[]};f.service.store.set('room-choice',requestId,choice);
 await f.restart();f.service.authorize(f.main.id,()=>{});await f.pump();
 expect(f.sent).toEqual([text]);expect(f.service.view(f.main.id).choices).toEqual([]);
});
it('honors a stop issued after legacy recovery and never resurrects the cancelled queue on restart',async()=>{
 const f=fixture();await f.executor.create(f.project.id,randomUUID(),'上海天气',()=>{});
 const requestId=randomUUID();await f.service.send(f.main.id,{requestId,text:'上海天气'},()=>{});
 for(const e of f.service.store.routeEffects())f.service.store.complete(e);
 f.service.store.set('room-choice',requestId,{roomId:f.main.id,messageId:requestId,question:'请选择',candidates:[]});
 await f.restart();
 await f.service.action(f.main.id,{requestId:randomUUID(),revision:f.service.view(f.main.id).room.revision,action:'stop'},()=>{});
 await f.pump();await f.restart();f.service.authorize(f.main.id,()=>{});await f.pump();
 expect(f.sent).toEqual([]);expect(f.service.view(f.main.id).pendingRequests).toBe(0);
});
it('recovers an earlier choice before later ordinary requests already in the durable queue',async()=>{
 const f=fixture();await f.executor.create(f.project.id,randomUUID(),'上海天气',()=>{});await f.executor.create(f.project.id,randomUUID(),'南京天气',()=>{});
 const requestId=randomUUID();await f.service.send(f.main.id,{requestId,text:'上海天气'},()=>{});
 for(const e of f.service.store.routeEffects())f.service.store.complete(e);
 f.service.store.set('room-choice',requestId,{roomId:f.main.id,messageId:requestId,question:'请选择',candidates:[]});
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'南京天气'},()=>{});
 await f.restart();f.service.authorize(f.main.id,()=>{});await f.pump();
 expect(f.sent).toEqual(['上海天气','南京天气']);
});
it('preserves withdrawal while recovering a legacy choice and does not dispatch the withdrawn text',async()=>{
 const f=fixture();await f.executor.create(f.project.id,randomUUID(),'上海天气',()=>{});
 const requestId=randomUUID(),text='上海天气';await f.service.send(f.main.id,{requestId,text},()=>{});
 for(const e of f.service.store.routeEffects())f.service.store.complete(e);
 f.service.store.set('room-choice',requestId,{roomId:f.main.id,messageId:requestId,question:'请选择',candidates:[]});
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'取消上一条消息'},()=>{});
 f.setDecision({action:'reply',reason:'withdrawn'});
 await f.restart();f.service.authorize(f.main.id,()=>{});await f.pump();
 expect(f.sent).not.toContain(text);expect(f.service.view(f.main.id).choices).toEqual([]);
 expect(f.service.store.triggers.disposition(requestId)?.decisionId).toBeTruthy();
});
it('keeps a short continuation on its focused task while the initial worker is still being created',async()=>{
 const f=fixture(),first={requestId:randomUUID(),text:'新建会话整理木管乐器清单'};
 await f.service.send(f.main.id,first,()=>{});await f.service.tick();
 expect(f.service.view(f.main.id).tasks[0]).toMatchObject({appSessionId:null,state:'queued'});
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'继续'},()=>{});await f.pump();
 expect(f.service.view(f.main.id).tasks).toHaveLength(1);expect(f.sent).toEqual([first.text,'继续']);
});

it('keeps the current subject and its revisions across restarts when older work uses the same vocabulary',async()=>{
 const f=fixture();
 const old=await f.executor.create(f.project.id,randomUUID(),'去年会务',()=>{});
 const active=await f.executor.create(f.project.id,randomUUID(),'本次接待',()=>{});
 async function send(text:string){
  const requestId=randomUUID();
  await f.service.send(f.main.id,{requestId,text},()=>{});await f.pump();
  const task=f.service.view(f.main.id).tasks.find(t=>t.input===text)!;
  return {id:requestId,worker:task.appSessionId,refs:f.service.references(task.appSessionId!,true).map(r=>r.messageId)};
 }
 const stale=await send('去年会务：两位司机各要提前十分钟到站。两趟车都是夜班，司机叫陈衡与王峰。给他们写一句提醒。');
 const order=await send('本次接待的桦林班车有两趟。蓝车10:10从桂门去展馆，司机云川；黄车11:00从井桥去礼堂，司机明玉。');
 expect(order.worker).toBe(active.id);
 const change=await send('桦林班车的黄车推迟十五分钟，司机不变。请给出最新时刻。');
 expect(change.worker).toBe(active.id);expect(change.refs).toContain(order.id);
 await f.restart();f.service.authorize(f.main.id,()=>{});
 const next=await send('按刚才两趟车的安排，两位司机各要提前十分钟到站。给他们写一句提醒。');
 expect(next.worker).toBe(active.id);expect(next.refs).not.toContain(stale.id);
 expect(next.refs).toEqual(expect.arrayContaining([order.id,change.id]));
 expect(f.sent.at(-1)).toBe('按刚才两趟车的安排，两位司机各要提前十分钟到站。给他们写一句提醒。');
 const switched=await send('去年会务：整理上次的夜班车。');
 expect(switched.worker).toBe(old.id);
 const resumed=await send('回到本次接待的桦林班车。哪一班的发车时间改过？');
 expect(resumed.worker).toBe(active.id);
 const root=f.service.store.db.prepare('SELECT topicId FROM room_memory WHERE messageId=?').get(resumed.id);
 expect(root?.topicId).toBe(order.id);
 expect(resumed.refs).toEqual(expect.arrayContaining([order.id,change.id]));
});
it('carries a worker-only answer into a continuation',async()=>{
 const f=fixture(),worker=await f.executor.create(f.project.id,randomUUID(),'桥梁归档',()=>{});
 const requestId=randomUUID();
 await f.service.send(f.main.id,{requestId,text:'桥梁归档：查明桁架登记号，告诉我登记号。'},()=>{});await f.pump();
 await f.service.send(f.main.id,{requestId:randomUUID(),text:'桁架登记号按刚才查到的写到回执里。'},()=>{});await f.pump();
 const refs=f.service.references(worker.id,true);
 expect(refs.some(r=>r.messageId===requestId)).toBe(true);
 expect(refs.some(r=>r.text==='原回复')).toBe(true);
});

it('resumes a named topic after a switch and retrieves each topic’s changes independently of its executor',async()=>{
 const f=fixture();
 const send=async(text:string)=>{
  const requestId=randomUUID();
  await f.service.send(f.main.id,{requestId,text},()=>{});await f.pump();
  const task=f.service.view(f.main.id).tasks.find(t=>t.input===text)!;
  const root=f.service.store.db.prepare('SELECT topicId FROM room_memory WHERE messageId=?').get(requestId)?.topicId;
  const facts=f.service.references(task.appSessionId!,true);
  return {id:requestId,worker:task.appSessionId,root,refs:facts.map(r=>r.messageId)};
 };
 const first=await send('另开会话记录杭州松桥摄影组的排期：碰面在北楼，雨天改去古桥。');
 const edit=await send('松桥摄影组的雨天地点更正为桂堂，集合点沿用。');
 const second=await send('另开会话记录杭州松桥写作组的排期：碰面在南楼，雨天改去芳厅。');
 const change=await send('松桥写作组的雨天地点改为荷苑，集合点沿用。');
 for(let i=0;i<7;i++)await send('松桥写作组今天的第'+i+'份通知用哪个标题？');
 await f.restart();f.service.authorize(f.main.id,()=>{});
 const pair=await send('汇总松桥摄影组和松桥写作组最新的雨天去处，分别写一句。');
 expect(pair.worker).toBe(second.worker);
 expect(pair.refs).toEqual(expect.arrayContaining([first.id,edit.id,second.id,change.id]));
 const back=await send('松桥摄影组的最新雨天地点在哪里？');
 expect(back.worker).toBe(first.worker);expect(back.root).toBe(first.id);
 expect(back.refs).toContain(edit.id);
 expect(back.refs).not.toContain(change.id);
 expect(f.calls).toBe(0);
});

it('keeps the original owner when a later instruction also needs a separate topic as evidence',async()=>{
 const f=fixture();
 const send=async(text:string)=>{
  const requestId=randomUUID();
  await f.service.send(f.main.id,{requestId,text},()=>{});await f.pump();
  const task=f.service.view(f.main.id).tasks.find(t=>t.input===text)!;
  return {id:requestId,worker:task.appSessionId,refs:f.service.references(task.appSessionId!,true).map(r=>r.messageId)};
 };
 const policy=await send('另开会话登记上海展览组的规则：下雨就去西厅，签到地点东门。');
 const change=await send('上海展览组的雨天去处改为中庭，签到照旧。');
 const desk=await send('另开会话记录联络处的通知格式：日期在前，活动地点在后，署名夏宁。');
 const result=await send('联络处给上海展览组写一份阵雨通知。按规定格式写清当天活动地点。');
 expect(result.worker).toBe(desk.worker);
 expect(result.refs).toEqual(expect.arrayContaining([policy.id,change.id,desk.id]));
 expect(f.sent.at(-1)).toBe('联络处给上海展览组写一份阵雨通知。按规定格式写清当天活动地点。');
});

it('binds a terse correction without the name to the current topic even when the worker is reused',async()=>{
 const f=fixture();
 const room=f.service.store.room(f.main.id);
 f.service.store.update(f.main.id,room.revision,{executionSessionLimit:1});
 const ask=async(text:string)=>{
  const requestId=randomUUID();
  await f.service.send(f.main.id,{requestId,text},()=>{});await f.pump();
  const task=f.service.view(f.main.id).tasks.find(t=>t.input===text)!;
  return {id:requestId,worker:task.appSessionId,refs:f.service.references(task.appSessionId!,true)};
 };
 const first=await ask('另开会话记录青石展团的入口：周六走西门。');
 const amendment=await ask('改为北门');
 const next=await ask('另开会话记录半月乐团的入口：周日走南门。');
 expect(next.worker).toBe(first.worker);
 const askAgain=await ask('青石展团改去哪个入口了？');
 expect(askAgain.refs.find(r=>r.messageId===amendment.id)?.topicId).toBe(first.id);
 expect(askAgain.refs.map(r=>r.messageId)).not.toContain(next.id);
});

it('separates similar new registrations without requiring an explicit new-session command',async()=>{
 const f=fixture();
 const ask=async(text:string)=>{
  const requestId=randomUUID();
  await f.service.send(f.main.id,{requestId,text},()=>{});await f.pump();
  const task=f.service.view(f.main.id).tasks.find(t=>t.input===text)!;
  return {id:requestId,worker:task.appSessionId,refs:f.service.references(task.appSessionId!,true).map(r=>r.messageId)};
 };
 const a=await ask('记住沪东晨风跑团的活动：晴天去庭院，雨天改去西门。');
 const edit=await ask('改为北门');
 const b=await ask('记住沪东晨风剧团的活动：晴天去学校，雨天改去礼堂。');
 expect(b.worker).not.toBe(a.worker);
 expect(b.refs).not.toContain(edit.id);
 const change=await ask('改为操场');
 const again=await ask('记住沪东晨风跑团的集合时间：周日十二时。');
 expect(again.worker).toBe(a.worker);
 const pair=await ask('汇总晨风跑团和晨风剧团的最新雨天安排。');
 expect(pair.refs).toEqual(expect.arrayContaining([a.id,b.id,edit.id,change.id,again.id]));
 expect(f.service.view(f.main.id).choices).toEqual([]);
});

it('keeps a burst of followups behind the worker binding and ahead of the next topic',async()=>{
 const f=fixture();
 const prompts=['记住南溪灯会的开场：七点开始。','改为八点','记住南溪晚宴的开场：九点开始。','改为十点','分别列出南溪灯会和南溪晚宴的新时间。'];
 const inputs=prompts.map(text=>({requestId:randomUUID(),text}));
 for(const input of inputs)await f.service.send(f.main.id,input,()=>{});
 for(let n=0;n<12;n++){
  f.service.store.db.exec("UPDATE effects SET due=0 WHERE kind='wake'");
  await f.pump();
 }
 const tasks=inputs.map(input=>f.service.view(f.main.id).tasks.find(t=>t.sourceMessageId===input.requestId)!);
 expect(tasks[0].appSessionId).not.toBe(tasks[2].appSessionId);
 expect(tasks.map(t=>t.appSessionId)).toEqual([tasks[0].appSessionId,tasks[0].appSessionId,...Array(3).fill(tasks[2].appSessionId)]);
 expect(f.service.references(tasks[4].appSessionId!,true).map(r=>r.messageId)).toEqual(expect.arrayContaining([inputs[1].requestId,inputs[3].requestId]));
 expect(f.sent).toEqual(prompts);
});
