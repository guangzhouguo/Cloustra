import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';import {DatabaseSync} from 'node:sqlite';
import {OrchestrationService} from '../src/server/orchestration/service.js';
import {chooseSmartRoute} from '../src/shared/smart-task.js';
import {smartUsage} from '../src/server/orchestration/smart-task-service.js';
const clean:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const close of clean.splice(0).reverse())await close();});
const response=(extra:any={})=>new Response(JSON.stringify({id:'response-1',model:'test-ds',usage:{prompt_tokens:30,prompt_cache_hit_tokens:10,completion_tokens:5,total_tokens:35},choices:[{finish_reason:'stop',message:{content:'三项待办：整理材料、确认范围、提交结果。'}}],...extra}),{status:200});
function fixture(fetcher:typeof fetch=vi.fn(async()=>response()) as any){
 const dir=mkdtempSync(join(tmpdir(),'butler-smart-'));let nativeStarts=0;
 const factory=()=>({start:async()=>{nativeStarts++;throw Error('TEST_NATIVE_STOP');},createThread:async()=>'',resumeThread:async()=>{},reconcile:async()=>({kind:'not_found' as const}),interrupt:async()=>{},close:async()=>{},runTurn:async()=>{throw Error('UNEXPECTED');}});
 const options={dataDir:dir,adapterFactory:factory,smart:{model:'test-ds',credential:async()=> 'test-key',fetch:fetcher}};
 let host=new OrchestrationService(options);clean.push(async()=>{await host.close();rmSync(dir,{recursive:true,force:true});});
 return {dir,get host(){return host;},get smart(){return host.smart!;},get nativeStarts(){return nativeStarts;},async reopen(){await host.close();host=new OrchestrationService(options);}};
}
const create=()=>({requestId:randomUUID(),objective:'将提供的文字整理成三条待办：整理材料；确认范围；提交结果。',mode:'auto' as const});
const start=()=>({requestId:randomUUID(),action:'start'});
it('routes conservatively without a model and honours manual choices',()=>{
 expect(chooseSmartRoute('总结以下会议记录：周五交付。','auto')).toMatchObject({provider:'deepseek',modelCalls:0});
 for(const objective of ['总结架构设计中的安全审计问题','分析两个复杂方案','读取 https://example.com 并总结','总结'+'x'.repeat(6000)])expect(chooseSmartRoute(objective,'auto').provider).toBe('codex');
 expect(chooseSmartRoute('整理材料','codex').provider).toBe('codex');expect(chooseSmartRoute('复杂分析','deepseek').provider).toBe('deepseek');
 expect(smartUsage({prompt_tokens:30,completion_tokens:5,total_tokens:35})).toMatchObject({cachedInputTokens:null});expect(smartUsage({prompt_tokens:30,completion_tokens:5,total_tokens:36})).toBeNull();
});
it('executes DeepSeek once without Codex; persists result, usage, immutable acceptance and request dedup',async()=>{
 const post=vi.fn(async(_input:unknown,_init?:RequestInit)=>response()),f=fixture(post as any),input=create(),task=f.smart.create(input);
 expect(f.smart.create(input).id).toBe(task.id);expect(post).not.toHaveBeenCalled();
 expect(()=>f.smart.create({...input,objective:'不同输入'})).toThrow('SMART_REQUEST_CONFLICT');
 const op=start();f.smart.action(task.id,op);await f.smart.waitForIdle();f.smart.action(task.id,op);
 let d=f.smart.detail(task.id);expect(d.status).toBe('completed');expect(d.usage?.totalTokens).toBe(35);expect(f.nativeStarts).toBe(0);expect(post).toHaveBeenCalledTimes(1);
 expect(()=>f.smart.action(task.id,start())).toThrow('SMART_ALREADY_DISPATCHED');
 const accept={requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:d.resultDigest,decision:'accept',reason:'内容符合提供的材料'};
 f.smart.action(task.id,accept);expect(()=>f.smart.action(task.id,{...accept,requestId:randomUUID()})).toThrow('SMART_STALE_ACCEPTANCE');
 await f.reopen();d=f.smart.detail(task.id);expect(d.acceptance?.revision).toBe(1);expect(d.events.some(e=>e.type==='acceptance')).toBe(true);expect(post).toHaveBeenCalledTimes(1);
 const body=JSON.parse(String(post.mock.calls[0]![1]?.body));expect(body).toMatchObject({model:'test-ds',max_tokens:4096});expect(body).not.toHaveProperty('tools');
});
it('retains unknown results across restart without retry or handoff',async()=>{
 const post=vi.fn(async()=>{throw Error('network reset');}),f=fixture(post as any),task=f.smart.create(create());f.smart.action(task.id,start());await f.smart.waitForIdle();
 expect(f.smart.detail(task.id).status).toBe('unknown');await f.reopen();
 expect(()=>f.smart.action(task.id,start())).toThrow('SMART_ALREADY_DISPATCHED');expect(()=>f.smart.action(task.id,{requestId:randomUUID(),action:'handoff',reason:'try Codex'})).toThrow('SMART_HANDOFF_UNAVAILABLE');expect(post).toHaveBeenCalledTimes(1);
 f.smart.action(task.id,{requestId:randomUUID(),action:'cancel',reason:'结束等待'});expect(f.smart.detail(task.id).status).toBe('cancelled');
});
it('marks a crashed dispatch unknown at startup and keeps ready tasks unexecuted',async()=>{
 const post=vi.fn(async()=>response()),f=fixture(post as any),task=f.smart.create(create()),ready=f.smart.create(create());
 await f.host.close();const db=new DatabaseSync(join(f.dir,'smart-tasks.sqlite'));db.prepare('UPDATE smart_tasks SET body=? WHERE id=?').run(JSON.stringify({...task,status:'running',startedAt:Date.now()}),task.id);db.close();await f.reopen();
 expect(f.smart.detail(task.id).status).toBe('unknown');expect(f.smart.detail(ready.id).status).toBe('ready');expect(post).not.toHaveBeenCalled();
});
it('cancellation wins over a late response and reserves one active DeepSeek request',async()=>{
 let resolve!:(r:Response)=>void;const post=vi.fn(()=>new Promise<Response>(r=>{resolve=r;})),f=fixture(post as any),task=f.smart.create(create());f.smart.action(task.id,start());await vi.waitFor(()=>expect(post).toHaveBeenCalledTimes(1));
 const other=f.smart.create(create());expect(()=>f.smart.action(other.id,start())).toThrow('SMART_BUSY');
 f.smart.action(task.id,{requestId:randomUUID(),action:'cancel',reason:'只停止此任务'});resolve(response());await f.smart.waitForIdle();
 expect(f.smart.detail(task.id)).toMatchObject({status:'cancelled',answer:null,usage:{totalTokens:35}});expect(f.smart.detail(other.id).status).toBe('ready');
});
it('creates an explicit Codex handoff without running it or losing DeepSeek evidence',async()=>{
 const f=fixture(),task=f.smart.create(create());f.smart.action(task.id,start());await f.smart.waitForIdle();
 const op={requestId:randomUUID(),action:'handoff',reason:'需要进一步分析'},handed=f.smart.action(task.id,op);
 expect(handed.codexRunId).toBeTruthy();expect(handed.answer).toContain('三项待办');expect(f.nativeStarts).toBe(0);expect(f.smart.action(task.id,op).codexRunId).toBe(handed.codexRunId);expect(f.host.list()).toHaveLength(1);
 f.smart.action(task.id,start());await f.host.waitForIdle();expect(f.nativeStarts).toBe(1);
});
it('rejects incomplete output, keeps missing usage unknown, and never trusts model tool requests',async()=>{
 const f=fixture(vi.fn(async()=>response({usage:{},choices:[{finish_reason:'length',message:{content:'truncated',tool_calls:[{}]}}]})) as any),task=f.smart.create(create());f.smart.action(task.id,start());await f.smart.waitForIdle();expect(f.smart.detail(task.id)).toMatchObject({status:'failed',answer:null,usage:null});
 expect(()=>f.smart.create({...create(),credential:'inject'})).toThrow();expect(()=>f.smart.action(task.id,{...start(),model:'arbitrary'})).toThrow();
});
