import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import express from 'express';import type {Server} from 'node:http';
import {ChatGptCollaboration} from '../src/server/orchestration/chatgpt-collaboration.js';
import {chatGptMcpRoute} from '../src/server/orchestration/chatgpt-mcp.js';
import {SmartTaskService} from '../src/server/orchestration/smart-task-service.js';
import type {DshCall} from '../src/server/orchestration/dsh-lead-driver.js';
const cleanup:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
function fixture(fetcher?:typeof fetch){const dir=mkdtempSync(join(tmpdir(),'butler-chatgpt-'));let service=new ChatGptCollaboration(dir,fetcher);cleanup.push(async()=>{await service.close();rmSync(dir,{recursive:true,force:true});});return {get s(){return service;},async reopen(){await service.close();service=new ChatGptCollaboration(dir,fetcher);}};}
const choice={mode:'work' as const,transport:'handoff' as const};
const result={text:'独立分析：接口应保持向后兼容，先修复边界条件，再核对测试。',artifacts:[]};
it('persists a task-scoped handoff, immutable result and idempotent receipt across restart',async()=>{
 const f=fixture(),a=randomUUID(),b=randomUUID();f.s.register(a,'分析兼容性',choice);f.s.register(b,'另一任务',choice);f.s.start(a,'只分析提供的材料');
 const code=f.s.get(a).prompt.match(/交接码：([^\n]+)/)![1];expect(()=>f.s.authorize(b,code)).toThrow('CHATGPT_ACCESS_DENIED');f.s.authorize(a,code);
 const id=randomUUID(),before=f.s.submit(a,id,result,'manual');expect(f.s.submit(a,id,result,'manual')).toEqual(before);
 expect(()=>f.s.submit(a,id,{...result,text:'不同结果'},'manual')).toThrow('CHATGPT_REQUEST_CONFLICT');
 expect(()=>f.s.submit(a,randomUUID(),result,'manual')).toThrow('CHATGPT_RESULT_CLOSED');await f.reopen();expect(f.s.get(a)).toEqual(before);
 f.s.cancel(a);expect(()=>f.s.authorize(a,code)).toThrow('CHATGPT_ACCESS_DENIED');expect(f.s.get(a).result?.text).toBe(result.text);
});
it('never claims a trigger receipt is a result; explicitly retries unknown dispatch with the same idempotency key',async()=>{
 const calls:any[]=[];let fail=true;const f=fixture(async(_url,init)=>{calls.push(init);if(fail)throw Error('ACK lost');return new Response(JSON.stringify({conversation_url:'https://chatgpt.com/c/test',agent_trigger_run_id:'apirun_test'}));});
 f.s.configure({label:'测试工作区',agentId:'agtch_test',token:'secret-for-test-only'});expect(JSON.stringify(f.s.capabilities())).not.toContain('secret-for-test');const id=randomUUID();f.s.register(id,'核对材料',{mode:'work',transport:'workspace'});f.s.start(id,'独立处理');await f.s.waitForIdle();expect(f.s.get(id).status).toBe('unknown');await f.reopen();expect(calls).toHaveLength(1);
 fail=false;f.s.retry(id);await f.s.waitForIdle();expect(calls[0].headers['Idempotency-Key']).toBe(calls[1].headers['Idempotency-Key']);expect(calls[0].body).toBe(calls[1].body);expect(f.s.get(id)).toMatchObject({status:'waiting',result:null,runId:'apirun_test'});
});
it('keeps cancellation authoritative after a late official acknowledgement',async()=>{
 let done!:(v:Response)=>void;const f=fixture(()=>new Promise(r=>{done=r;}));f.s.configure({label:'测试',agentId:'agtch_test',token:'secret-for-test-only'});const id=randomUUID();f.s.register(id,'检查',{mode:'work',transport:'workspace'});f.s.start(id,'限定范围');f.s.cancel(id);done(new Response(JSON.stringify({conversation_url:'https://chatgpt.com/c/test'})));await f.s.waitForIdle();expect(f.s.get(id)).toMatchObject({status:'cancelled',result:null});
});
it('gates local MCP data by task code, rejects remote callers and never grants acceptance or file access',async()=>{
 const f=fixture(),id=randomUUID();f.s.register(id,'独立审查',choice);f.s.start(id,'限定范围');const code=f.s.get(id).prompt.match(/交接码：([^\n]+)/)![1];
 const app=express();app.use((req,res,next)=>{res.locals.accessMode=req.header('x-test-remote')?'public':'local';next();});app.use('/mcp',chatGptMcpRoute(f.s));const server:Server=app.listen(0,'127.0.0.1');await new Promise<void>(r=>server.once('listening',r));cleanup.push(()=>new Promise<void>(r=>server.close(()=>r())));const base='http://127.0.0.1:'+(server.address() as any).port;
 const call=async(method:string,params:unknown,remote=false)=>fetch(base+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',...(remote?{'x-test-remote':'1'}:{})},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})});
 expect((await call('tools/list',{},true)).status).toBe(403);const list=await (await call('tools/list',{})).json();expect(list.result.tools.map((t:any)=>t.name)).toEqual(['get_task','submit_result']);
 const bad=await (await call('tools/call',{name:'get_task',arguments:{taskId:id,accessCode:'x'.repeat(43)}})).json();expect(bad.result.isError).toBe(true);
 const receipt=await (await call('tools/call',{name:'submit_result',arguments:{taskId:id,accessCode:code,submissionId:randomUUID(),...result}})).json();expect(receipt.result.isError).toBeUndefined();expect(f.s.get(id).result?.origin).toBe('mcp');
});
it('pauses DSH without token polling, then sends ChatGPT material to Codex and accepts only the integrated answer',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'butler-chatgpt-flow-'));let expert:any=null;let created:any=null;let sequence=0;
 const host:any={capabilities:()=>({available:true}),create:(v:any)=>{created=v;expert={run:{id:'expert',control:{active:false,canResume:true,canAccept:false},status:'ready',finalReport:null},reportDigest:null,tasks:[],commands:[]};return expert;},detail:()=>expert,resume:()=>{sequence++;expert.run.control={active:false,canResume:false,canAccept:true};expert.run.status='completed';expert.run.finalReport='Codex 核查完成，保留独立分析中的限制。';expert.reportDigest='a'.repeat(64);},cancel:vi.fn(),accept:vi.fn()};
 const driver=vi.fn(async(c:DshCall)=>{c.dispatched();c.received({sessionId:c.id,completed:true,toolCalls:0,usage:[],incompleteUsage:true,text:JSON.stringify({action:c.phase==='plan'?'delegate':'finish',message:c.phase==='plan'?'请 ChatGPT 先分析，再由 Codex 核查。':'已完成核查与整合。'})});});
 const s=new SmartTaskService({dataDir:dir,model:'test',host,credential:async()=> 'test',leader:{driver,pollMs:1}});cleanup.push(async()=>{await s.close();rmSync(dir,{recursive:true,force:true});});
 const task=s.create({requestId:randomUUID(),objective:'分析接口兼容性',mode:'codex',collaboration:choice});s.action(task.id,{requestId:randomUUID(),action:'start'});await s.waitForIdle();expect(s.detail(task.id).leader).toMatchObject({status:'paused',canStart:false});expect(driver).toHaveBeenCalledTimes(1);expect(sequence).toBe(0);
 s.action(task.id,{requestId:randomUUID(),action:'chatgpt_result',result});expect(s.detail(task.id).leader?.canStart).toBe(true);s.action(task.id,{requestId:randomUUID(),action:'start'});await s.waitForIdle();expect(created.objective).toContain(result.text);expect(sequence).toBe(1);expect(driver).toHaveBeenCalledTimes(2);
 const done=s.detail(task.id);expect(done.status).toBe('completed');s.action(task.id,{requestId:randomUUID(),action:'acceptance',reason:'核对完成',decision:'accept',expectedRevision:0,digest:done.resultDigest});expect(s.detail(task.id).acceptance?.decision).toBe('accept');
});
