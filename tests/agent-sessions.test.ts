import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import express from 'express';
import {SessionObservations} from '../src/server/orchestration/session-observations.js';
import {OrchestrationStore} from '../src/server/orchestration/store.js';
import {OrchestrationRuntime} from '../src/server/orchestration/runtime.js';
import {runSessions,guideRun} from '../src/server/orchestration/agent-sessions.js';
import {TaskFacade} from '../src/server/orchestration/task-facade.js';
import {agentTaskRoutes} from '../src/server/orchestration/agent-task-routes.js';
import {isAllowedPublicRequest} from '../src/server/public-policy.js';
import type {AgentActivity,AgentSession} from '../src/shared/agent-session.js';
const cleanups:(()=>void|Promise<void>)[]=[];
afterEach(async()=>{for(const f of cleanups.splice(0).reverse())await f();});

it('collects public summaries incrementally, replaces them with completed items, and ignores raw reasoning and other sessions',()=>{
 const items=new Map<string,AgentActivity>(),collector=new SessionObservations(v=>items.set(v.id,v));
 const emit=(method:string,p:Record<string,unknown>)=>collector.observe({method,params:{threadId:'thread',turnId:'turn',...p},sequence:1},'thread','turn');
 emit('item/reasoning/summaryTextDelta',{itemId:'r',summaryIndex:0,delta:'先检查'});emit('item/reasoning/summaryTextDelta',{itemId:'r',summaryIndex:0,delta:'测试'});
 expect(items.get('r:summary:0')?.text).toBe('先检查测试');
 emit('item/completed',{item:{id:'r',type:'reasoning',summary:['检查后发现测试范围不足'],content:[{text:'raw-private'}],encryptedContent:'secret'}});
 emit('item/reasoning/summaryTextDelta',{itemId:'r',summaryIndex:0,delta:'late'});
 emit('item/reasoning/textDelta',{itemId:'raw',delta:'raw-private'});
 emit('item/agentMessage/delta',{threadId:'other',itemId:'alien',delta:'foreign'});
 emit('item/agentMessage/delta',{turnId:'other',itemId:'alien',delta:'foreign'});
 emit('item/started',{item:{id:'tool',type:'mcpToolCall',tool:'code_test',status:'inProgress',arguments:{secret:'sensitive'}}});
 expect([...items.values()]).toHaveLength(2);expect(items.get('r:summary:0')).toMatchObject({text:'检查后发现测试范围不足',complete:true});
 expect(JSON.stringify([...items.values()])).not.toMatch(/raw-private|secret|sensitive|foreign|late/);
});
it('bounds stream storage and does not let diagnostic failures change execution',()=>{
 const output:AgentActivity[]=[],c=new SessionObservations(v=>output.push(v));
 for(let i=0;i<200;i++)c.observe({method:'item/agentMessage/delta',params:{threadId:'t',turnId:'u',itemId:'item'+i,delta:'x'.repeat(7000)},sequence:i},'t','u');
 expect(output.every(v=>v.text.length<=6000&&v.truncated)).toBe(true);expect(output.reduce((n,v)=>n+v.text.length,0)).toBeLessThanOrEqual(128000);
 const bad=new SessionObservations(()=>{throw Error('diagnostics');});expect(()=>bad.observe({method:'item/plan/delta',params:{threadId:'t',turnId:'u',itemId:'p',delta:'Plan'},sequence:1},'t','u')).not.toThrow();
});
it('recognizes only marked completed commentary and keeps simultaneous worker summaries separate',()=>{
 const streams=[new Map<string,AgentActivity>(),new Map<string,AgentActivity>()];
 const collectors=streams.map(output=>new SessionObservations(v=>output.set(v.id,v)));
 const emit=(threadId:string,phase:string,value:string)=>collectors.forEach((c,index)=>c.observe({method:'item/completed',params:{threadId,turnId:'turn',item:{id:'same-native-item',type:'agentMessage',phase,text:value}},sequence:1},'worker-'+index,'turn'));
 emit('worker-0','commentary','[进度摘要] MEMBER 仅修改 member.mjs');
 emit('worker-1','commentary','[进度摘要] COUNT 仅修改 count.mjs');
 expect(streams[0].get('same-native-item:message')).toMatchObject({kind:'message',summarySource:'agent-progress',text:'[进度摘要] MEMBER 仅修改 member.mjs',complete:true});
 expect(JSON.stringify([...streams[0].values()])).not.toContain('COUNT');
 expect(JSON.stringify([...streams[1].values()])).not.toContain('MEMBER');
 emit('worker-0','final_answer','[进度摘要] final output is not public commentary');
 expect(streams[0].get('same-native-item:message')).not.toHaveProperty('summarySource');
 emit('worker-0','commentary','ordinary message');
 expect(streams[0].get('same-native-item:message')).not.toHaveProperty('summarySource');
 emit('worker-0','commentary','[进度摘要]  ');
 expect(streams[0].get('same-native-item:message')).not.toHaveProperty('summarySource');
});
function runtimeFixture({lostAck=false,unsupported=false}={}){
 const dir=mkdtempSync(join(tmpdir(),'agent-session-')),file=join(dir,'state.sqlite');let now=Date.now(),store=new OrchestrationStore(file,{now:()=>now});
 const runId=store.createRun({objective:'Check supplied text'}).id;
 let release!:()=>void,accepted!:()=>void,observe:((v:AgentActivity)=>void)|undefined;
 const wait=new Promise<void>(r=>release=r),started=new Promise<void>(r=>accepted=r),steer=vi.fn(async()=>{if(lostAck)throw Object.assign(Error('lost ACK'),{code:'RPC_TIMEOUT'});});
 const runtime=new OrchestrationRuntime(store,()=>({start:async()=>{},createThread:async()=> 'owned',resumeThread:async()=>{},close:async()=>{},interrupt:async()=>{},reconcile:async()=>({kind:'not_found'}),observeSession:listener=>observe=listener,...(!unsupported?{steer}:{}),
  runTurn:async(request,onAccepted)=>{await onAccepted('turn');accepted();await wait;return {threadId:request.threadId,turnId:'turn',status:'completed',text:JSON.stringify({status:'waiting',summary:'Done'})};}
 }),{maxBatches:1});
 const done=runtime.drain(runId);cleanups.push(async()=>{release();await done;await runtime.stop();store.close();rmSync(dir,{recursive:true,force:true});});
 return {runId,runtime,started,steer,get store(){return store;},expireLease:()=>{now+=60000;},observe:(v:AgentActivity)=>observe?.(v),finish:async()=>{release();await done;},reopen:async()=>{release();await done;store.close();store=new OrchestrationStore(file,{now:()=>now});}};
}
it.each([false,true])('steers only the bound active turn, persists receipts and never replays lost ACKs (lost=%s)',async lostAck=>{
 const f=runtimeFixture({lostAck});await f.started;const command=f.store.snapshot(f.runId).commands[0],input={requestId:randomUUID(),commandId:command.id,text:'先核查测试范围'};
 const before=f.store.snapshot(f.runId),session=runSessions(f.store,f.runId,f.runtime)[0];expect(session).toMatchObject({threadId:'owned',guidance:{mode:'active-turn',commandId:command.id}});
 f.observe({id:'summary',threadId:'owned',turnId:'turn',kind:'summary',text:'检查范围',at:1,complete:true});
 f.observe({id:'progress',threadId:'owned',turnId:'turn',kind:'message',summarySource:'agent-progress',text:'[进度摘要] 根据补充要求检查边界',at:2,complete:true});
 f.observe({id:'alien',threadId:'other',turnId:'turn',kind:'summary',text:'wrong session',at:1,complete:true});
 const receipt=await f.runtime.guide(f.runId,input);expect(receipt.state).toBe(lostAck?'unknown':'delivered');
 expect(f.steer).toHaveBeenCalledWith('owned','turn',input.text,input.requestId);
 expect(await f.runtime.guide(f.runId,input)).toEqual(receipt);expect(f.steer).toHaveBeenCalledTimes(1);
 await expect(f.runtime.guide(f.runId,{...input,text:'changed'})).rejects.toMatchObject({code:'GUIDANCE_REQUEST_CONFLICT'});
 await expect(f.runtime.guide(f.runId,{...input,requestId:randomUUID(),commandId:'foreign'})).rejects.toMatchObject({code:'GUIDANCE_TURN_UNAVAILABLE'});
 expect(f.store.snapshot(f.runId)).toEqual(before);expect(f.store.codeRecords(f.runId)).toEqual([]);
 await f.reopen();expect(await guideRun(f.store,f.runId,input)).toEqual(receipt);expect(f.steer).toHaveBeenCalledTimes(1);
 expect(runSessions(f.store,f.runId)[0]).toMatchObject({guidance:{mode:'unavailable'},turns:[{activities:[{text:'检查范围'},{summarySource:'agent-progress'}],guidance:[{state:receipt.state}]}]});
 expect(runSessions(f.store,f.runId)[0].turns[0].activities[1]).toMatchObject({kind:'message',summarySource:'agent-progress',text:'[进度摘要] 根据补充要求检查边界'});
 await expect(guideRun(f.store,f.runId,{...input,requestId:randomUUID()})).rejects.toMatchObject({code:'GUIDANCE_TURN_UNAVAILABLE'});
});
it('does not advertise unsupported adapters or send after cancellation',async()=>{
 const unsupported=runtimeFixture({unsupported:true});await unsupported.started;expect(runSessions(unsupported.store,unsupported.runId,unsupported.runtime)[0].guidance.mode).toBe('unavailable');
 const f=runtimeFixture();await f.started;const command=f.store.snapshot(f.runId).commands[0];f.store.requestUiCancel(f.runId,{requestId:randomUUID(),reason:'Stop'});
 await expect(f.runtime.guide(f.runId,{requestId:randomUUID(),commandId:command.id,text:'late'})).rejects.toMatchObject({code:'GUIDANCE_TURN_UNAVAILABLE'});expect(f.steer).not.toHaveBeenCalled();
});
it('treats a crash between dispatch and receipt as unknown without replaying it',async()=>{
 const f=runtimeFixture();await f.started;const command=f.store.snapshot(f.runId).commands[0],input={requestId:randomUUID(),commandId:command.id,text:'补充'};
 f.store.beginSessionGuidance(f.runId,input);await f.reopen();expect((await guideRun(f.store,f.runId,input)).state).toBe('unknown');expect(f.steer).not.toHaveBeenCalled();
});
it('fences guidance when the controller lease has expired, before recording or sending',async()=>{
 const f=runtimeFixture();await f.started;const command=f.store.snapshot(f.runId).commands[0];f.expireLease();
 await expect(f.runtime.guide(f.runId,{requestId:randomUUID(),commandId:command.id,text:'late controller'})).rejects.toMatchObject({code:'STALE_LEASE'});
 expect(f.steer).not.toHaveBeenCalled();expect(f.store.sessionGuidance(f.runId)).toEqual([]);await f.runtime.stop();await f.finish();
});
it('does not expose historical reconciliation adapters as live steerable turns',async()=>{
 const f=runtimeFixture();await f.started;await f.runtime.stop();await f.finish();
 let release!:(v:any)=>void,entered!:()=>void;const wait=new Promise<any>(r=>release=r),started=new Promise<void>(r=>entered=r),steer=vi.fn();
 const runtime=new OrchestrationRuntime(f.store,()=>({start:async()=>{},createThread:async()=> 'unused',resumeThread:async()=>{},close:async()=>{},interrupt:async()=>{},steer,runTurn:async()=>{throw Error('Never start');},reconcile:async()=>{entered();return wait;}}),{reconcileOnly:true});
 const done=runtime.drain(f.runId);await started;
 try{
  const view=runSessions(f.store,f.runId,runtime);expect(view[0].status).toBe('acked');expect(view[0].guidance.mode).toBe('unavailable');
  await expect(runtime.guide(f.runId,{requestId:randomUUID(),commandId:view[0].turns[0].id,text:'Do not inject into a recovered process'})).rejects.toMatchObject({code:'GUIDANCE_TURN_UNAVAILABLE'});expect(steer).not.toHaveBeenCalled();
 }finally{release({kind:'running'});await done;await runtime.stop();}
});
function facadeFixture(){
 const id=randomUUID(),guide=vi.fn(async(_id,input)=>({id:input.requestId,commandId:input.commandId,text:input.text,state:'delivered'}));
 const session:AgentSession={id:'owned',label:'主 Agent',provider:'Codex',role:'main',objective:'Fixture',status:'acked',threadId:'owned',turns:[{id:'command',turnId:'turn',status:'acked',createdAt:1,output:null,activities:[],guidance:[]}],guidance:{mode:'active-turn',commandId:'command'}};
 const code={taskSummaries:()=>[],agentSessions:(target:string)=>{if(target!==id)throw Error('foreign');return [session];},guide} as any;
 return {id,guide,facade:new TaskFacade({code}),code};
}
it('resolves guidance through parent-owned native sessions and refuses historical plan revisions',async()=>{
 const f=facadeFixture(),parent=randomUUID(),old=randomUUID(),plan={id:parent,revisions:[{revision:1,taskId:old,plan:{title:'Plan',target:{kind:'code'}}},{revision:2,taskId:f.id,plan:{title:'Plan',target:{kind:'code'}}}]};
 const ownSession=f.code.agentSessions(f.id)[0];f.code.agentSessions=()=>[ownSession];
 const facade=new TaskFacade({code:f.code,plans:{taskRecords:()=>[plan],detail:()=>plan} as any}),view=facade.sessions('plan:'+parent);
 expect(view.sessions).toHaveLength(2);expect(view.sessions[0].guidance.mode).toBe('unavailable');
 const input={requestId:randomUUID(),sessionId:view.sessions[1].id,commandId:'command',text:'Focus tests'};
 await facade.guidance('plan:'+parent,input);expect(f.guide).toHaveBeenCalledWith(f.id,expect.objectContaining({text:'Focus tests'}));
 await expect(facade.guidance('code:'+f.id,input)).rejects.toMatchObject({code:'GUIDANCE_PARENT_REQUIRED'});
 await expect(facade.guidance('plan:'+parent,{...input,sessionId:view.sessions[0].id})).rejects.toMatchObject({code:'GUIDANCE_SESSION_UNAVAILABLE'});
 await expect(facade.guidance('plan:'+parent,{...input,commandId:'foreign'})).rejects.toMatchObject({code:'GUIDANCE_COMMAND_INVALID'});
 (plan as any).cancelled=true;await expect(facade.guidance('plan:'+parent,input)).rejects.toMatchObject({code:'GUIDANCE_SESSION_UNAVAILABLE'});
});
it('authorizes paired users with strict input and exposes only explicit remote routes',async()=>{
 const f=facadeFixture(),app=express();app.use((req,res,next)=>{res.locals.accessMode='public';if(req.headers['test-paired']==='yes')res.locals.publicSession={id:'fixture'};next();});app.use('/api/agent-tasks',agentTaskRoutes(f.facade));
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));cleanups.push(()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());}));
 const path='/api/agent-tasks/code:'+f.id,base='http://127.0.0.1:'+(server.address() as any).port;
 expect((await fetch(base+path+'/sessions')).status).toBe(403);
 const view=await (await fetch(base+path+'/sessions',{headers:{'test-paired':'yes'}})).json();
 const body={requestId:randomUUID(),sessionId:view.sessions[0].id,commandId:'command',text:'Focus tests'};
 const post=(value:unknown)=>fetch(base+path+'/guidance',{method:'POST',headers:{'content-type':'application/json','test-paired':'yes'},body:JSON.stringify(value)});
 expect((await post({...body,threadId:'arbitrary',model:'other'})).status).toBe(400);expect(f.guide).not.toHaveBeenCalled();expect((await post(body)).status).toBe(200);
 expect(isAllowedPublicRequest('GET',path+'/sessions')).toBe(true);expect(isAllowedPublicRequest('POST',path+'/guidance')).toBe(true);expect(isAllowedPublicRequest('POST',path+'/sessions')).toBe(false);
});
