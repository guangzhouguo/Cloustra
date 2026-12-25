import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import express from 'express';
import {resolveLeadPolicy} from '../src/server/orchestration/lead-policy.js';
import {summarizeCost,dshCost} from '../src/server/orchestration/cost-ledger.js';
import {TaskFacade} from '../src/server/orchestration/task-facade.js';
import {agentTaskRoutes} from '../src/server/orchestration/agent-task-routes.js';
import {SmartTaskService} from '../src/server/orchestration/smart-task-service.js';
import {CodeProductService} from '../src/server/orchestration/code-product.js';
import type {DshCall} from '../src/server/orchestration/dsh-lead-driver.js';
import {p13Fixture} from './helpers/p13-code.js';
import {isAllowedPublicRequest} from '../src/server/public-policy.js';
import {GptPlanService} from '../src/server/orchestration/gpt-plan.js';
import {gptPlanBackend} from '../src/server/orchestration/gpt-plan-backend.js';
import {CodeWorkspace} from '../src/server/orchestration/code-workspace.js';
const closes:(()=>Promise<unknown>|void)[]=[];
afterEach(async()=>{for(const close of closes.splice(0).reverse())await close();});
function fixture(action='finish'){
 const directory=mkdtempSync(join(tmpdir(),'agent-facade-'));
 const host={capabilities:()=>({available:true}),create:vi.fn(),list:()=>[]};
 const driver=vi.fn(async(call:DshCall)=>{call.dispatched();call.received({sessionId:call.id,text:JSON.stringify({action,message:'已根据材料完成整理。'}),completed:true,toolCalls:0,incompleteUsage:false,usage:[{inputTokens:30,cacheReadTokens:10,cacheWriteTokens:2,outputTokens:5,totalTokens:47}]});});
 let smart=new SmartTaskService({dataDir:directory,model:'test',host:host as any,credential:async()=> 'test-only',leader:{driver}});
 const services={orchestration:{...host,get smart(){return smart;}} as any};
 const facade=new TaskFacade(services);
 closes.push(async()=>{await smart.close();rmSync(directory,{recursive:true,force:true});});
 return {facade,services,directory,driver,host,get smart(){return smart;},async reopen(){await smart.close();smart=new SmartTaskService({dataDir:directory,model:'test',host:host as any,credential:async()=> 'test-only',leader:{driver}});}};
}
it('keeps automatic text under DSH and preserves explicit deep and code leads',()=>{
 expect(resolveLeadPolicy({kind:'text',objective:'总结这段会议材料'})).toMatchObject({mode:'fast',agent:'dsh-deepseek'});
 expect(resolveLeadPolicy({kind:'code',objective:'改写代码'}).agent).toBe('codex');
 expect(resolveLeadPolicy({kind:'text',objective:'跨文件诊断兼容性'}).agent).toBe('dsh-deepseek');
 expect(resolveLeadPolicy({kind:'text',objective:'总结材料',requiresVerification:true})).toMatchObject({agent:'dsh-deepseek',expertPolicy:'codex'});
 expect(resolveLeadPolicy({kind:'text',objective:'比较材料',leadMode:'fast',expertPolicy:'codex'})).toMatchObject({agent:'dsh-deepseek',expertPolicy:'codex'});
 expect(()=>resolveLeadPolicy({kind:'code',objective:'test',leadMode:'fast'})).toThrow();
 expect(()=>resolveLeadPolicy({kind:'text',objective:'test',leadMode:'deep',expertPolicy:'deepseek'})).toThrow();
});
it('keeps a GPT plan and its native execution under one canonical identity without allowing child actions',async()=>{
 const f=fixture(),plans=new GptPlanService(join(f.directory,'plans'),gptPlanBackend(f.smart));closes.push(()=>plans.close());
 plans.configure({text:true,profileIds:[],maxTasksPerDay:2});const facade=new TaskFacade({...f.services,plans});
 const plan={version:1,title:'核对资料',objective:'整理所给会议记录',target:{kind:'text',expert:'deepseek'},steps:[{id:'summary',instruction:'概括原文',dependsOn:[]}],acceptance:['内容有原文依据']};
 const created=await facade.create({kind:'plan',requestId:randomUUID(),plan});await f.smart.waitForIdle();
 const child=plans.detail(created.native.id).revisions[0].taskId!;
 expect(facade.canonicalId('text:'+child)).toBe(created.id);expect(facade.list().tasks.map(t=>t.id)).toEqual([created.id]);
 expect(facade.get(created.id)).toMatchObject({status:'submitted',leadAgent:'dsh-deepseek',cost:{totalKnownTokens:94,chatgpt:{unknown:true}}});
 await expect(facade.action('text:'+child,{requestId:randomUUID(),action:'cancel'})).rejects.toThrow('TASK_ACTION_REQUIRES_PARENT');
 await expect(facade.create({kind:'plan',requestId:randomUUID(),plan},false)).rejects.toThrow('LEAD_SELECTION_LOCAL_ONLY');
});
it('reads an explicit private archive without executors and refuses every archived mutation',async()=>{
 const f=fixture(),file=join(f.directory,'archives.json'),id='archive-4337-old-run';
 writeFileSync(file,JSON.stringify({version:1,records:[{id,kind:'text',objective:'旧任务',result:'历史结果',status:'accepted',updatedAt:1,sourcePort:4337}]}),{mode:0o600});
 const facade=new TaskFacade({},undefined,undefined,file);expect(facade.list().tasks).toMatchObject([{id:'legacy:'+id,archived:true,actions:[],cost:{unknown:true,totalEstimatedUsd:null}}]);
 for(const action of ['start','pause','cancel','accept','request_changes'])await expect(facade.action('legacy:'+id,{requestId:randomUUID(),action})).rejects.toThrow('TASK_ARCHIVE_READ_ONLY');
 chmodSync(file,0o644);expect(()=>facade.list()).toThrow('TASK_ARCHIVE_UNSAFE');expect(f.driver).not.toHaveBeenCalled();
});
it('deduplicates receipts, keeps unknown prices, and counts cached input only once',()=>{
 const call={key:'request-1',provider:'codex' as const,inputTokens:100,cachedInputTokens:80,outputTokens:20,estimatedUsd:null};
 const cost=summarizeCost([call,call],{chatgpt:true});
 expect(cost).toMatchObject({totalKnownTokens:120,totalEstimatedUsd:null,unknown:true,codex:{requests:1,inputTokens:100,cachedInputTokens:80,outputTokens:20},chatgpt:{unknown:true}});
 expect(summarizeCost([{...call,estimatedUsd:.1}]).totalEstimatedUsd).toBe(.1);
 expect(summarizeCost([{...call,inputTokens:null}])).toMatchObject({totalKnownTokens:20,unknown:true});
 expect(summarizeCost([call,{...call,outputTokens:25}]).unknown).toBe(true);
});
it('preserves task identity across lost acknowledgements/restart and gates acceptance on the exact result',async()=>{
 const f=fixture(),input={requestId:randomUUID(),kind:'text',objective:'总结给出的材料：确认会议待办。',leadMode:'auto'};
 const first=await f.facade.create(input);expect(first).toMatchObject({leadAgent:'dsh-deepseek',historical:false,status:'created'});expect(f.driver).not.toHaveBeenCalled();
 expect((await f.facade.create(input)).id).toBe(first.id);
 await f.reopen();expect((await f.facade.create(input)).id).toBe(first.id);
 const start={requestId:randomUUID(),action:'start'};await f.facade.action(first.id,start);await f.smart.waitForIdle();await f.facade.action(first.id,start);
 const task=f.facade.get(first.id);expect(task).toMatchObject({status:'submitted',cost:{totalKnownTokens:47,totalEstimatedUsd:null,unknown:true,dsh:{inputTokens:42,cachedInputTokens:10,outputTokens:5}}});expect(f.driver).toHaveBeenCalledTimes(1);
 expect(dshCost(first.id,f.smart.detail(first.native.id).leader)).toHaveLength(1);
 await expect(f.facade.action(first.id,{requestId:randomUUID(),action:'accept',digest:'b'.repeat(64),expectedRevision:0,reason:'已核对'})).rejects.toThrow('SMART_STALE_ACCEPTANCE');
 const accepted=await f.facade.action(first.id,{requestId:randomUUID(),action:'accept',digest:task.digest,expectedRevision:0,reason:'已核对'});expect(accepted.status).toBe('accepted');
 expect(f.facade.list().tasks.map(t=>t.id)).toEqual([first.id]);expect(f.facade.events(first.id).events.length).toBeGreaterThan(1);
});
it('enforces no expert in fast mode even if the model attempts delegation',async()=>{
 const f=fixture('delegate'),task=await f.facade.create({requestId:randomUUID(),kind:'text',objective:'总结资料',leadMode:'fast',expertPolicy:'none'});
 await f.facade.action(task.id,{requestId:randomUUID(),action:'start'});await f.smart.waitForIdle();
 expect(f.facade.get(task.id).status).toBe('failed');expect(f.host.create).not.toHaveBeenCalled();expect(f.driver).toHaveBeenCalledTimes(1);
});
it('creates deep text without registering a competing DSH lead',async()=>{
 const f=fixture(),task=await f.facade.create({requestId:randomUUID(),kind:'text',objective:'分析跨文件兼容性',leadMode:'deep'});
 expect(task).toMatchObject({leadAgent:'codex',status:'created'});expect(f.smart.detail(task.native.id).leader).toBeUndefined();expect(f.driver).not.toHaveBeenCalled();
});
it('uses the existing enrolled code contract with Codex lead, admission budget and no DSH task',async()=>{
 const f=p13Fixture();closes.push(()=>{f.store.close();rmSync(f.directory,{recursive:true,force:true});});const {version:_v,workspaceRoot:_w,...contract}=f.contract;
 const code=new CodeProductService({dataDir:join(f.directory,'product'),codexBin:process.execPath,model:'test',profiles:[{...contract,id:'enrolled',label:'登记项目',workerProvider:'codex'}],leader:{model:'test',driver:async()=>{throw Error('Must not call DSH for code');}}});closes.push(()=>code.close());
 const facade=new TaskFacade({code}),input={requestId:randomUUID(),kind:'code',profileId:'enrolled',objective:'修复合同范围内的问题',leadMode:'deep'};
 const task=await facade.create(input);expect(task.leadAgent).toBe('codex');expect(code.capabilities().mainAgent).toBe('codex');expect(code.detail(task.native.id).leader).toBeUndefined();expect(task.cost.budget.kind).toBe('admission');expect(facade.contract(task.id)?.contract.workers).toEqual({});
 expect((await facade.create(input)).id).toBe(task.id);await expect(facade.create({...input,requestId:randomUUID(),profileId:'other'})).rejects.toThrow('CODE_PROFILE_DENIED');
});
it('persists a pause at the dispatch boundary and resumes only after a new explicit start',async()=>{
 const f=p13Fixture();closes.push(()=>{f.store.close();rmSync(f.directory,{recursive:true,force:true});});const {version:_v,workspaceRoot:_w,...contract}=f.contract;let starts=0;
 const options:ConstructorParameters<typeof CodeProductService>[0]={dataDir:join(f.directory,'pause-product'),codexBin:process.execPath,model:'test',profiles:[{...contract,workers:{},id:'direct',label:'Pause fixture',workerProvider:'codex'}],sessionOptions:()=>({adapterFactory:store=>(command,lease)=>({
  start:async()=>{starts++;},createThread:async()=> 'thread',resumeThread:async()=>{},interrupt:async()=>{},close:async()=>{},reconcile:async()=>({kind:'not_found'}),
  runTurn:async(request,accepted)=>{await accepted('turn');const scope={runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:command.id};store.planRun(scope,{requestId:'plan',mode:'direct',reason:'Direct execution',acceptance:'Fixture evidence',ownWork:'main.mjs'});const w=new CodeWorkspace(store,scope),before=w.read('main.mjs');w.write('write','main.mjs',before.contentHash,'export const main=1;\n');const state=w.state();store.codeAccess(scope,(_r,_c,put)=>put('test:main:unit',{state:'completed',treeHash:state.treeHash,passed:true}));w.finalize({summary:'Implemented',tests:'Synthetic receipt',limits:'Unit fixture'});store.complete(scope,{requestId:'done',report:'完成 main.mjs',ownContribution:'main',acceptedResultIds:[]});return {threadId:request.threadId,turnId:'turn',status:'completed',text:JSON.stringify({status:'completed',summary:'Done'})};}
 })})};
 let code=new CodeProductService(options);closes.push(()=>code.close());let facade=new TaskFacade({code});const task=await facade.create({requestId:randomUUID(),kind:'code',profileId:'direct',objective:'Implement main'});
 const started=facade.action(task.id,{requestId:randomUUID(),action:'start'}),paused=facade.action(task.id,{requestId:randomUUID(),action:'pause'});await Promise.all([started,paused]);
 await expect.poll(()=>code.detail(task.native.id).active).toBe(false);expect(starts).toBe(0);expect(code.detail(task.native.id).paused).toBe(true);
 await code.close();code=new CodeProductService(options);facade=new TaskFacade({code});expect(facade.get(task.id)).toMatchObject({status:'awaiting',actions:expect.arrayContaining(['start'])});expect(starts).toBe(0);
 await facade.action(task.id,{requestId:randomUUID(),action:'start'});await expect.poll(()=>facade.get(task.id).status).toBe('submitted');expect(starts).toBe(1);expect(facade.evidence(task.id)).toMatchObject({verified:true,files:[{path:'main.mjs',after:'export const main=1;\n'}]});
});
it('allows only paired access and prevents phone lead overrides or recovery-shaped actions',async()=>{
 const f=fixture(),app=express();app.use((req,res,next)=>{res.locals.accessMode=req.headers['test-local']==='yes'?'local':'public';if(req.headers['test-paired']==='yes')res.locals.publicSession={id:'paired'};next();});app.use('/api/agent-tasks',agentTaskRoutes(f.facade));
 const server=app.listen(0,'127.0.0.1');closes.push(()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());}));await new Promise<void>(r=>server.once('listening',r));const base='http://127.0.0.1:'+(server.address() as any).port+'/api/agent-tasks';
 expect((await fetch(base)).status).toBe(403);
 expect((await fetch(base+'?summary=true')).status).toBe(403);
 const headers={'test-paired':'yes','content-type':'application/json'},caps=await(await fetch(base+'/capabilities',{headers})).json();expect(caps.leadModes).toEqual(['auto']);
 const input={requestId:randomUUID(),kind:'text',objective:'总结资料'};
 expect((await fetch(base,{method:'POST',headers,body:JSON.stringify({...input,leadMode:'fast'})})).status).toBe(403);
 const created=await fetch(base,{method:'POST',headers,body:JSON.stringify(input)});expect(created.status).toBe(201);const task=await created.json();
 const summary=await(await fetch(base+'?summary=true',{headers})).json();expect(summary).toMatchObject({projection:'summary-v1',tasks:[{id:task.id,status:'created'}]});expect(summary.tasks[0]).not.toHaveProperty('cost');
 expect((await fetch(base+'/'+task.id+'/actions',{method:'POST',headers,body:JSON.stringify({requestId:randomUUID(),action:'reconcile'})})).status).toBe(400);
 expect(isAllowedPublicRequest('GET','/api/agent-tasks/'+task.id)).toBe(true);expect(isAllowedPublicRequest('POST','/api/agent-tasks/'+task.id+'/credentials')).toBe(false);
});
it('lists only summaries and shares native reads within one detail response without caching later requests',()=>{
 const id=randomUUID(),digest='a'.repeat(64);let reads=0,report='First verified result';
 const code={taskSummaries:()=>[{kind:'code',id,title:'Task card',workType:'code',source:'butler',state:'review',stage:'等待验收',updatedAt:1,startedAt:0,finishedAt:1,version:digest,localActionRequired:false}],detail:()=>{reads++;return {id,preview:{objective:'Full private objective',profileId:'test',contractHash:digest,contract:{workers:{}},workerProvider:'codex'},status:'completed',active:false,commands:[],tasks:[],diffs:[],stages:[],final:{verified:true,digest,treeHash:'tree'},report,acceptance:null};}} as unknown as CodeProductService;
 const facade=new TaskFacade({code});
 const list=facade.listSummary();expect(reads).toBe(0);expect(list).toMatchObject({projection:'summary-v1',tasks:[{id:'code:'+id,objective:'Task card',status:'submitted',stage:'等待验收'}]});expect(JSON.stringify(list)).not.toContain('Full private objective');
 expect(facade.snapshot('code:'+id)).toMatchObject({task:{result:report},evidence:{verified:true}});expect(reads).toBe(1);
 report='Changed result';expect(facade.snapshot('code:'+id).task.result).toBe(report);expect(reads).toBe(2);
});

it.each(['text','code'] as const)('keeps a stopped %s collaboration visible before any executor was allocated',kind=>{
 const id='a'.repeat(32),parent:any={id,title:'Stopped before dispatch',kind,state:'stopped',stage:'Stopped',createdAt:1,updatedAt:2,cancelPending:false,executions:[{kind,nativeId:'collaboration:super:'+id+':2',createdAt:1,finishedAt:2,result:null,digest:null,collaboration:{participants:[{kind,nativeId:null}]}}]};
 const forbidden=vi.fn(()=>{throw Error('No executor was allocated');});
 const facade=new TaskFacade({superagent:{list:()=>[parent],detail:()=>parent} as any,code:{taskSummaries:()=>[],detail:forbidden} as any});
 expect(facade.list().tasks).toMatchObject([{id:'super:'+id,kind,status:'cancelled',runs:[],actions:[]}]);
 expect(facade.snapshot('super:'+id)).toMatchObject({task:{kind,status:'cancelled',runs:[]},contract:null,evidence:{files:[],verified:false}});
 expect(facade.contract('super:'+id)).toBeNull();expect(facade.evidence('super:'+id)).toMatchObject({files:[],verified:false});expect(forbidden).not.toHaveBeenCalled();
});
it('projects a Super Agent code contract and evidence through its real executor, never its flow identifier',async()=>{
 const f=p13Fixture();closes.push(()=>{f.store.close();rmSync(f.directory,{recursive:true,force:true});});const {version:_v,workspaceRoot:_w,...contract}=f.contract;
 const code=new CodeProductService({dataDir:join(f.directory,'super-projection'),codexBin:process.execPath,model:'test',profiles:[{...contract,id:'enrolled',label:'Registered project',workerProvider:'codex'}]});closes.push(()=>code.close());
 const native=await new TaskFacade({code}).create({requestId:randomUUID(),kind:'code',profileId:'enrolled',objective:'Existing code task'}),id='b'.repeat(32);
 for(const collaborative of [true,false]){
  const parent:any={id,title:'Parent code task',kind:'code',state:'review',stage:'Review',createdAt:1,updatedAt:2,cancelPending:false,executions:[{kind:'code',nativeId:collaborative?'collaboration:super:'+id+':0':native.native.id,createdAt:1,finishedAt:2,result:'Existing result',digest:'c'.repeat(64),...(collaborative?{collaboration:{participants:[{kind:'code',nativeId:native.native.id}]}}:{})}]};
  const facade=new TaskFacade({code,superagent:{list:()=>[parent],detail:()=>parent} as any});
  expect(facade.list().tasks).toMatchObject([{id:'super:'+id,kind:'code',runs:[native.native.id]}]);
  expect(facade.contract('super:'+id)?.id).toBe(code.detail(native.native.id).preview.id);expect(facade.evidence('super:'+id)).toMatchObject({files:[],verified:false});
  const contractId=code.detail(native.native.id).preview.id,reads=vi.spyOn(code,'detail');
  try{
   expect(facade.snapshot('super:'+id)).toMatchObject({task:{kind:'code',runs:[native.native.id]},contract:{id:contractId},evidence:{files:[],verified:false}});
   expect(reads).toHaveBeenCalledTimes(1);
  }finally{reads.mockRestore();}
 }
});


it('opts new text into DS decisions without keyword routing, calls on reads, or changing legacy request replay',async()=>{
 const f=fixture(),oldInput={requestId:randomUUID(),kind:'text',objective:'分析跨文件兼容性',leadMode:'deep'};
 const old=await f.facade.create(oldInput);
 const input={requestId:randomUUID(),kind:'text',objective:oldInput.objective,decisionPolicy:'dsh-v1'};
 const task=await f.facade.create(input);
 expect(f.facade.capabilities(true)).toMatchObject({decisionPolicy:'dsh-v1',decisionKinds:['text']});
 expect(task).toMatchObject({decisionPolicy:'dsh-v1',leadAgent:'dsh-deepseek',historical:false,status:'created'});
 expect(f.facade.get(old.id)).toMatchObject({leadAgent:'codex',historical:false});expect(f.facade.get(old.id).decisionPolicy).toBeUndefined();
 f.facade.snapshot(task.id);f.facade.list();expect(f.driver).not.toHaveBeenCalled();expect(f.host.create).not.toHaveBeenCalled();
 await f.reopen();expect((await f.facade.create(input)).id).toBe(task.id);expect((await f.facade.create(oldInput)).id).toBe(old.id);
 await expect(f.facade.create({...input,objective:'changed'})).rejects.toThrow('SMART_REQUEST_CONFLICT');
 await expect(f.facade.create({...oldInput,leadMode:'auto',decisionPolicy:'dsh-v1'})).rejects.toThrow('SMART_REQUEST_CONFLICT');
 const start={requestId:randomUUID(),action:'start'};await f.facade.action(task.id,start);await f.smart.waitForIdle();await f.facade.action(task.id,start);
 expect(f.driver.mock.calls.map(([call])=>call.phase)).toEqual(['plan','review']);expect(f.driver.mock.calls[0][0].prompt).toContain('用户选择 auto');
 expect(f.facade.get(task.id)).toMatchObject({status:'submitted',result:'已根据材料完成整理。'});
});

it('delegates DS text once, exposes the DS final result, and accepts only its exact digest after restart',async()=>{
 const f=fixture(),expertId=randomUUID(),expertDigest='a'.repeat(64),resume=vi.fn();
 f.host.create.mockReturnValue({run:{id:expertId}});
 Object.assign(f.host,{resume,detail:()=>({run:{id:expertId,status:'completed',finalReport:'Codex 专家原始结论',updatedAt:1,acceptance:null,control:{active:false,canAccept:true,canResume:false,canReconcile:false,settled:true}},reportDigest:expertDigest,tasks:[],commands:[]})});
 f.driver.mockImplementation(async(call:DshCall)=>{call.dispatched();call.received({sessionId:call.id,text:JSON.stringify({action:call.phase==='plan'?'delegate':'finish',message:call.phase==='plan'?'请独立核查兼容性':'DeepSeek 根据专家证据给出的最终交付'}),completed:true,toolCalls:0,incompleteUsage:false,usage:[]});});
 const task=await f.facade.create({requestId:randomUUID(),kind:'text',objective:'核对材料中的兼容性结论',decisionPolicy:'dsh-v1',requiresVerification:true});
 expect(f.smart.detail(task.native.id)).toMatchObject({requiresVerification:true,decisionPolicy:'dsh-v1'});
 await f.reopen();const start={requestId:randomUUID(),action:'start'};await f.facade.action(task.id,start);await f.smart.waitForIdle();
 expect(f.driver).toHaveBeenCalledTimes(2);expect(f.host.create).toHaveBeenCalledTimes(1);expect(resume).toHaveBeenCalledTimes(1);
 expect(f.driver.mock.calls[0][0].prompt).toContain('用户选择 codex');expect(f.smart.detail(task.native.id).executionContract).toMatchObject({requiresVerification:true,verificationExecutor:'codex'});
 const done=f.facade.get(task.id);expect(done).toMatchObject({status:'submitted',result:'DeepSeek 根据专家证据给出的最终交付'});expect(done.digest).not.toBe(expertDigest);
 await expect(f.facade.action(task.id,{requestId:randomUUID(),action:'accept',digest:expertDigest,expectedRevision:0,reason:'Wrong source'})).rejects.toThrow('SMART_STALE_ACCEPTANCE');
 const acceptance={requestId:randomUUID(),action:'accept',digest:done.digest,expectedRevision:0,reason:'已核查最终交付'};
 await f.facade.action(task.id,acceptance);await f.reopen();await f.facade.action(task.id,acceptance);
 expect(f.facade.get(task.id)).toMatchObject({status:'accepted',acceptance:{digest:done.digest,revision:1}});expect(f.driver).toHaveBeenCalledTimes(2);expect(resume).toHaveBeenCalledTimes(1);
});

it('enforces the independent verification requirement instead of accepting a DS-only finish',async()=>{
 const f=fixture(),task=await f.facade.create({requestId:randomUUID(),kind:'text',objective:'核查所给材料',decisionPolicy:'dsh-v1',requiresVerification:true});
 await f.facade.action(task.id,{requestId:randomUUID(),action:'start'});await f.smart.waitForIdle();
 expect(f.facade.get(task.id)).toMatchObject({status:'failed',result:null});expect(f.host.create).not.toHaveBeenCalled();expect(f.driver).toHaveBeenCalledTimes(1);
 f.host.capabilities=()=>({available:false});
 await expect(f.facade.create({requestId:randomUUID(),kind:'text',objective:'核查材料',decisionPolicy:'dsh-v1',requiresVerification:true})).rejects.toMatchObject({code:'EXECUTOR_UNAVAILABLE'});
});

it('rejects conflicting DS selections and unavailable decision kinds without falling back to a direct executor',async()=>{
 const f=fixture(),input={requestId:randomUUID(),kind:'text',objective:'整理材料',decisionPolicy:'dsh-v1'};
 for(const selection of [{leadMode:'fast'},{leadMode:'deep'},{expertPolicy:'none'},{expertPolicy:'codex'}])await expect(f.facade.create({...input,...selection})).rejects.toThrow('DSH_DECISION_SELECTION_CONFLICT');
 for(const local of [true,false]){
  const disabled=new TaskFacade({});expect(disabled.capabilities(local)).toMatchObject({decisionPolicy:'dsh-v1',decisionKinds:[]});
  await expect(disabled.create(input,local)).rejects.toThrow('DSH_DECISION_UNAVAILABLE');
 }
 await expect(f.facade.create({...input,kind:'code',profileId:'not-installed'})).rejects.toThrow('DSH_DECISION_UNAVAILABLE');
 expect(f.driver).not.toHaveBeenCalled();expect(f.host.create).not.toHaveBeenCalled();
});

it('accepts the bounded DS decision protocol through paired mobile access but refuses executor overrides',async()=>{
 const f=fixture(),app=express();app.use((req,res,next)=>{res.locals.accessMode='public';if(req.headers['test-paired']==='yes')res.locals.publicSession={id:'paired'};next();});app.use('/api/agent-tasks',agentTaskRoutes(f.facade));
 const server=app.listen(0,'127.0.0.1');closes.push(()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());}));await new Promise<void>(r=>server.once('listening',r));const base='http://127.0.0.1:'+(server.address() as any).port+'/api/agent-tasks';
 const headers={'test-paired':'yes','content-type':'application/json'},input={requestId:randomUUID(),kind:'text',objective:'分析材料',decisionPolicy:'dsh-v1'};
 expect((await fetch(base,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)})).status).toBe(403);
 expect(await(await fetch(base+'/capabilities',{headers})).json()).toMatchObject({decisionPolicy:'dsh-v1',decisionKinds:['text'],leadModes:['auto']});
 const response=await fetch(base,{method:'POST',headers,body:JSON.stringify(input)});expect(response.status).toBe(201);const task=await response.json();expect(task).toMatchObject({decisionPolicy:'dsh-v1',leadAgent:'dsh-deepseek'});
 for(const override of [{leadMode:'deep'},{expertPolicy:'none'},{executionMode:'direct'},{developmentMode:'dsh-plan-v1'},{model:'arbitrary'},{decisionPolicy:'future-policy'}])expect((await fetch(base,{method:'POST',headers,body:JSON.stringify({...input,requestId:randomUUID(),...override})})).status).toBe(400);
 expect(f.driver).not.toHaveBeenCalled();expect(f.host.create).not.toHaveBeenCalled();
});


it('freezes available experts for new DS tasks and never dispatches an unavailable Codex',async()=>{
 const f=fixture('delegate');f.host.capabilities=()=>({available:false});
 const input={requestId:randomUUID(),kind:'text',objective:'分析所给材料',decisionPolicy:'dsh-v1'},task=await f.facade.create(input);
 expect(f.smart.detail(task.native.id)).toMatchObject({decisionCapabilities:{codex:false},mainAgent:'dsh-deepseek'});
 // A later capability change must not rewrite the registered leader seed.
 f.host.capabilities=()=>({available:true});await f.reopen();expect((await f.facade.create(input)).id).toBe(task.id);
 await f.facade.action(task.id,{requestId:randomUUID(),action:'start'});await f.smart.waitForIdle();
 expect(f.driver.mock.calls[0][0].prompt).toContain('用户选择 deepseek');expect(f.driver.mock.calls[0][0].prompt).toContain('"availableExperts":[]');
 expect(f.facade.get(task.id)).toMatchObject({status:'failed',result:null});expect(f.host.create).not.toHaveBeenCalled();expect(f.driver).toHaveBeenCalledTimes(1);
});

it('rejects unconfigured DS services while still allowing exact existing request reconciliation',async()=>{
 const f=fixture(),input={requestId:randomUUID(),kind:'text',objective:'整理材料',decisionPolicy:'dsh-v1'},task=await f.facade.create(input);
 // Capabilities can become unavailable without invalidating a persisted request receipt.
 const caps=f.smart.capabilities();vi.spyOn(f.smart,'capabilities').mockReturnValue({...caps,decisionPolicy:undefined});
 expect(f.facade.capabilities(true)).toMatchObject({decisionPolicy:'dsh-v1',decisionKinds:[]});
 expect((await f.facade.create(input)).id).toBe(task.id);
 await expect(f.facade.create({...input,requestId:randomUUID()})).rejects.toThrow('DSH_DECISION_UNAVAILABLE');
 await expect(f.facade.create({...input,objective:'different'})).rejects.toThrow('SMART_REQUEST_CONFLICT');
 expect(f.driver).not.toHaveBeenCalled();
});

it('projects terminal feedback without a nonfunctional stop action and prepares one version-bound followup',async()=>{
 const f=fixture(),task=await f.facade.create({requestId:randomUUID(),kind:'text',objective:'给出通知草稿',leadMode:'fast'});
 await f.facade.action(task.id,{requestId:randomUUID(),action:'start'});await f.smart.waitForIdle();
 const delivered=f.facade.get(task.id);
 await f.facade.action(task.id,{requestId:randomUUID(),action:'request_changes',digest:delivered.digest,expectedRevision:0,reason:'日期改为周五'});
 const source=f.facade.get(task.id);expect(source.actions).not.toContain('cancel');
 const request={requestId:randomUUID(),digest:source.digest,expectedRevision:1,supplement:'日期改为周五，地点为会议室。'};
 const next=f.facade.prepareContinuation(task.id,request);expect(f.facade.prepareContinuation(task.id,request).id).toBe(next.id);
 expect(next.status).toBe('created');expect(next.executionContract).toEqual(source.executionContract);
 expect(f.facade.get(task.id)).toMatchObject({result:delivered.result,acceptance:{decision:'request_changes'},continuation:{followupTaskId:next.id}});
 expect(f.driver).toHaveBeenCalledTimes(1);
 expect(()=>f.facade.prepareContinuation(task.id,{...request,requestId:randomUUID(),digest:'0'.repeat(64)})).toThrow('SMART_STALE_CONTINUATION');
 expect(next.continuation?.supplement).toBe(request.supplement);
 await f.facade.action(next.id,{requestId:randomUUID(),action:'start'});await f.smart.waitForIdle();
 const final=f.facade.get(next.id);await f.facade.action(next.id,{requestId:randomUUID(),action:'accept',digest:final.digest,expectedRevision:0,reason:'已核对补充'});
 expect(f.facade.get(task.id)).toMatchObject({result:delivered.result,digest:delivered.digest,acceptance:{decision:'request_changes'},continuation:{latestTaskId:next.id,latestStatus:'accepted'}});
});
it('preserves rejected structured output while preventing every unified accept path',async()=>{
 const f=fixture(),task=await f.facade.create({requestId:randomUUID(),kind:'text',objective:'仅交付 JSON',leadMode:'fast',outputContract:{version:1,format:'json'}});
 await f.facade.action(task.id,{requestId:randomUUID(),action:'start'});await f.smart.waitForIdle();
 const result=f.facade.get(task.id);expect(result.result).toBe('已根据材料完成整理。');
 expect(result.resultChecks).toMatchObject([{id:'json',status:'failed'}]);expect(result.actions).not.toContain('accept');expect(result.actions).toContain('request_changes');
 await expect(f.facade.action(task.id,{requestId:randomUUID(),action:'accept',digest:result.digest,expectedRevision:0,reason:'模型说通过'})).rejects.toThrow('RESULT_CONTRACT_FAILED');
 await f.facade.action(task.id,{requestId:randomUUID(),action:'request_changes',digest:result.digest,expectedRevision:0,reason:'保留原记录，改为严格 JSON'});
 expect(f.facade.get(task.id).acceptance?.decision).toBe('request_changes');expect(f.driver).toHaveBeenCalledTimes(1);
});

it('presents needs_input questions as a continuation source without treating them as failed delivery or offering unsupported feedback',async()=>{
 const f=fixture();f.driver.mockImplementation(async(call:DshCall)=>{call.dispatched();call.received({sessionId:call.id,text:JSON.stringify({action:'needs_input',message:'请提供日期',questions:[{id:'date',question:'活动日期？'}]}),completed:true,toolCalls:0,incompleteUsage:false,usage:[]});});
 const task=await f.facade.create({requestId:randomUUID(),kind:'text',objective:'按补充信息交付 JSON 通知',leadMode:'fast',outputContract:{version:1,format:'json'}});
 await f.facade.action(task.id,{requestId:randomUUID(),action:'start'});await f.smart.waitForIdle();
 const d=f.facade.get(task.id);expect(d).toMatchObject({status:'awaiting',questions:[{id:'date'}],continuation:{canContinue:true}});
 expect(d.resultChecks).toBeUndefined();expect(d.actions).not.toContain('request_changes');expect(d.actions).not.toContain('accept');expect(f.driver).toHaveBeenCalledTimes(1);
});
