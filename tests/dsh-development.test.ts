import {afterEach,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {chmodSync,mkdirSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {p13Fixture} from './helpers/p13-code.js';
import {OrchestrationStore} from '../src/server/orchestration/store.js';
import {CodeProductService,type CodeProfile} from '../src/server/orchestration/code-product.js';
import {CodeWorkspace} from '../src/server/orchestration/code-workspace.js';
import {validateDevelopmentPlan,validateDevelopmentReview} from '../src/server/orchestration/dsh-development.js';
import type {DshDevelopmentPlan,DshDevelopmentScope} from '../src/shared/dsh-development.js';
import type {DshCall} from '../src/server/orchestration/dsh-lead-driver.js';
import type {EconomicsPolicy} from '../src/shared/code-economics.js';
import {DshLeadService} from '../src/server/orchestration/dsh-lead.js';
import {SuperagentService} from '../src/server/orchestration/superagent/service.js';
import {superBackend} from '../src/server/orchestration/superagent/backend.js';
import {TaskFacade} from '../src/server/orchestration/task-facade.js';
import type {SmartTaskService} from '../src/server/orchestration/smart-task-service.js';

const cleanup:(()=>void|Promise<void>)[]=[];
afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
const plan:DshDevelopmentPlan={version:1,complexity:'simple',rationale:'Only main.mjs needs implementation; avoid unnecessary delegation.',harnessId:'codex',strategy:'direct',mainGoal:'Implement main=1 and run the final tests.',workers:[],evaluation:[{id:'behavior',criterion:'main exports 1',method:'Inspect the exact changed file and final test receipt.'}]};
const scope:DshDevelopmentScope={version:1,harnesses:[{id:'codex',label:'Codex'}],workerSlots:['fix','verify'],workerWriteFiles:{fix:['fix.mjs'],verify:['verify.mjs']},maxParallelWorkers:2};
function receive(call:DshCall,value:unknown){call.dispatched();call.received({sessionId:call.id,text:JSON.stringify(value),completed:true,toolCalls:0,incompleteUsage:false,usage:[]});}
function fixture(){const f=p13Fixture();cleanup.push(()=>{f.store.close();rmSync(f.directory,{recursive:true,force:true});});return f;}

it('rejects invented executors, duplicate/unauthorized slots, invalid strategy counts and unbounded evaluation',()=>{
 expect(validateDevelopmentPlan(plan,scope)).toEqual(plan);
 for(const bad of [{...plan,harnessId:'uninstalled'},{...plan,workers:[{slot:'outside',goal:'write'}]},{...plan,strategy:'parallel-workers'},
  {...plan,strategy:'serial-workers',workers:[{slot:'fix',goal:'one'},{slot:'fix',goal:'two'}]},
  {...plan,evaluation:[...plan.evaluation,...plan.evaluation]}])expect(()=>validateDevelopmentPlan(bad,scope)).toThrow();
 const parallel={...plan,strategy:'parallel-workers',workers:[{slot:'fix',goal:'one'},{slot:'verify',goal:'two'}]};
 expect(validateDevelopmentPlan(parallel,scope).workers).toHaveLength(2);
 expect(()=>validateDevelopmentPlan(parallel,{...scope,maxParallelWorkers:1})).toThrow();
 expect(()=>validateDevelopmentPlan(parallel,{...scope,workerWriteFiles:{fix:['same.mjs'],verify:['same.mjs']}})).toThrow();
});
it('requires every evaluation item, exact current artifact digest, and real evidence references',()=>{
 const digest='a'.repeat(64),review={expertDigest:digest,checks:[{id:'behavior',status:'passed',evidenceRefs:['final:'+digest],explanation:'Verified'}]};
 expect(validateDevelopmentReview(review,plan,digest,['final:'+digest],true)).toEqual(review);
 expect(validateDevelopmentReview({checks:review.checks},plan,digest,['final:'+digest],true)).toEqual(review);
 for(const bad of [{...review,expertDigest:'b'.repeat(64)},{...review,checks:[]},{...review,checks:[{...review.checks[0],id:'invented'}]},
  {...review,checks:[{...review.checks[0],status:'unknown'}]},{...review,checks:[{...review.checks[0],evidenceRefs:['invented']}]}])expect(()=>validateDevelopmentReview(bad,plan,digest,['final:'+digest],true)).toThrow();
});

it('requires original guidance plus passed final-tree test evidence before acceptance',()=>{
 const digest='a'.repeat(64),g='guidance:request',test='stage:test:main:final',old='stage:test:main:old';
 const requirements={complete:true,requiredRefs:[g],verificationRefs:[test]},refs=[g,test,old,'expert-report'];
 const review=(evidenceRefs:string[])=>({checks:[{id:'behavior',status:'passed',evidenceRefs,explanation:'Checked supplement against final behavior test'}]});
 expect(validateDevelopmentReview(review([g,test]),plan,digest,refs,true,requirements).checks).toHaveLength(1);
 for(const evidence of [[test],[g],[g,old],[g,'expert-report']])expect(()=>validateDevelopmentReview(review(evidence),plan,digest,refs,true,requirements)).toThrow();
 expect(()=>validateDevelopmentReview(review([g,test]),plan,digest,refs,true,{...requirements,complete:false})).toThrow();
 expect(()=>validateDevelopmentReview(review([g,test]),plan,digest,refs,true,{...requirements,requiredRefs:[g,'guidance:other']})).toThrow();
 expect(()=>validateDevelopmentReview({checks:[{id:'behavior',status:'unknown',evidenceRefs:[g],explanation:'Delivery alone cannot prove implementation'}]},plan,digest,refs,false,requirements)).not.toThrow();
});

it.each(['invalid-plan','missing-review','unknown-review','partial-review'] as const)('blocks %s without silently succeeding or repeating model calls',async failure=>{
 const f=fixture();let complete=false;
 const execute=vi.fn(async()=>{complete=true;});
 const driver=vi.fn(async(call:DshCall)=>{if(call.phase==='plan')receive(call,{action:'delegate',message:'Implement',plan:failure==='invalid-plan'?{...plan,harnessId:'not-installed'}:failure==='partial-review'?{...plan,evaluation:[...plan.evaluation,{id:'host-result',criterion:'Tests pass',method:'Final test receipt'}]}:plan});
  else {if(failure==='partial-review')expect(call.prompt).toContain('["behavior","host-result"]');receive(call,{action:'finish',message:'Done',...(failure==='missing-review'?{}:{review:{checks:[failure==='partial-review'?{id:'host-result',status:'passed',evidenceRefs:['final:'+'a'.repeat(64)],explanation:'Tests passed, but behavior was not reviewed'}:{id:'behavior',status:'unknown',evidenceRefs:[],explanation:'Insufficient evidence'}]}})});}
 });
 const service=new DshLeadService({dataDir:join(f.directory,'lead'),model:'test',driver,pollMs:1},{execute,cancel:async()=>{},evidence:()=>({state:complete?'completed':'ready',digest:complete?'a'.repeat(64):null,context:{},evidenceRefs:['final:'+'a'.repeat(64)]})});cleanup.push(()=>service.close());
 const id=randomUUID();service.register(id,{kind:'code',objective:'Implement',preference:'codex',context:{},development:scope});service.start(id,randomUUID());await service.waitForIdle();
 expect(service.get(id).status).toBe('blocked');if(failure==='unknown-review')expect(service.get(id).developmentReview?.checks[0].status).toBe('unknown');expect(service.get(id).answer).toBeNull();expect(execute).toHaveBeenCalledTimes(failure==='invalid-plan'?0:1);expect(driver).toHaveBeenCalledTimes(failure==='invalid-plan'?1:2);expect(()=>service.assertAcceptedEvidence(id)).toThrow();
});

it.each(['full','minimal','guidance','superagent','superagent-memory','unified'] as const)('delivers the actual DSH plan to Codex via %s, reviews exact artifacts, and survives restart',async entry=>{
 const contextMode=entry==='full'?'full':'minimal';
 const f=fixture(),{version:_v,workspaceRoot:_w,...contract}=f.contract;
 const profile:CodeProfile={...contract,workers:{},id:'direct',label:'Development fixture',workerProvider:'codex'};
 const memoryRequested=entry==='superagent-memory',sourceId=randomUUID();
 const memoryLoad=vi.fn(async()=>({sessionId:sourceId,complete:true,note:'synthetic',revision:'memory-1',observedAt:new Date().toISOString(),messages:[{id:'constraint',role:'user' as const,text:'约束[数据]：必须保留迁移前的数据文件。',timestamp:null}]}));
 const superOptions={autoStart:false,...(memoryRequested?{memoryProvider:{list:()=>[{id:sourceId,title:'指定项目约束',binding:'project-source'}],load:memoryLoad}}:{})};
 const inputs:string[]=[];
 const guidanceId=randomUUID(),guidanceText='运行中补充：main 必须导出 1；请依据最终测试核验。';
 const driver=vi.fn(async(call:DshCall)=>{
  if(call.phase==='plan'){if(memoryRequested)expect(call.prompt).toContain('保留迁移前的数据文件');receive(call,{action:'delegate',message:'DSH-HANDOFF: implement main=1',plan});}
  else {const evidence=JSON.parse(call.prompt.slice(call.prompt.lastIndexOf('\n')+1));expect(evidence.plan).toEqual(plan);expect(evidence.expert.handoff.plan).toEqual(plan);expect(evidence.expert.changedFiles[0].after).toContain('export const main=1');expect(evidence.expert.testEvidence[0].passed).toBe(true);expect(evidence.expert.testBaseline[0].unchanged).toBe(true);expect(evidence.expert.testBaseline[0].baselineHash).toBe(evidence.expert.testBaseline[0].currentHash);expect(evidence.expert.evidenceRefs).toContain('test-baseline');expect(evidence.expert).not.toHaveProperty('workerExecution');expect(evidence.evidenceRefs.some((ref:string)=>ref.startsWith('worker-overlap:')||ref.startsWith('worker-execution:'))).toBe(false);
   if(entry==='guidance'){expect(evidence.expert.guidance).toMatchObject({complete:true,total:1,entries:[{ref:'guidance:'+guidanceId,text:guidanceText,state:'delivered',delivery:'active-turn',threadId:'thread',turnId:'turn'}]});expect(evidence.evidenceRefs).toContain('guidance:'+guidanceId);expect(call.prompt).toContain('送达不等于落实');}
   receive(call,{action:'finish',message:'DeepSeek checked the implementation and test evidence.',review:{checks:[{id:'behavior',status:'passed',evidenceRefs:['final:'+evidence.expertDigest,'diff:main.mjs',...(entry==='guidance'?['guidance:'+guidanceId,'stage:test:main:synthetic']:[])],explanation:'The changed file exports 1 and the final test passed.'}]}});}
 });
 const options={dataDir:join(f.directory,'product'),codexBin:process.execPath,model:'test',profiles:[profile],leader:{model:'test',driver,pollMs:1},sessionOptions:()=>({adapterFactory:(store:OrchestrationStore)=>(command:any,lease:any)=>({
  start:async()=>{},createThread:async()=> 'thread',resumeThread:async()=>{},interrupt:async()=>{},close:async()=>{},reconcile:async()=>({kind:'not_found' as const}),
  runTurn:async(request:any,accepted:(id:string)=>Promise<void>)=>{inputs.push(request.input);await accepted('turn');const toolScope={runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:command.id};
   if(entry==='guidance'){store.beginSessionGuidance(lease.runId,{requestId:guidanceId,commandId:command.id,text:guidanceText});store.finishSessionGuidance(lease.runId,guidanceId,'delivered');}
   expect(()=>store.planRun(toolScope,{requestId:'bad-plan',mode:'delegated',reason:'Wrong',acceptance:'Tests',ownWork:'main'})).toThrow('Use the persisted DSH strategy');
   store.planRun(toolScope,{requestId:'plan',mode:'direct',reason:'Follow DSH',acceptance:'Tests',ownWork:'main.mjs'});
   const w=new CodeWorkspace(store,toolScope),before=w.read('main.mjs');w.write('write','main.mjs',before.contentHash,'export const main=1;\n');
   const state=w.state();store.codeAccess(toolScope,(_r,_c,put)=>put('test:main:synthetic',{state:'completed',treeHash:state.treeHash,passed:true}));
   w.finalize({summary:'Implemented main',tests:'Synthetic receipt for integration test',limits:'Adapter stub'});store.complete(toolScope,{requestId:'done',report:'main=1',ownContribution:'Implemented main',acceptedResultIds:[]});
   return {threadId:request.threadId,turnId:'turn',status:'completed' as const,text:JSON.stringify({status:'completed',summary:'Done'})};}
 })})};
 let product=new CodeProductService(options);cleanup.push(()=>product.close());
 const economics:EconomicsPolicy={version:1,contextMode,tokenLimit:100000,maxRequests:4,elapsedMsLimit:60000,reserveTokens:{codex:1000,deepseek:1000},...(contextMode==='minimal'?{receiptMode:'compact-v1',planningMode:'contract-v1'}:{})};
 let superagent:SuperagentService|undefined,superId:string|undefined,nativeId:string;
 const requestId=randomUUID();
 if(entry.startsWith('superagent')){
  superagent=new SuperagentService(join(f.directory,'super'),superBackend({leader:product.leader} as SmartTaskService,product),superOptions);
  cleanup.push(()=>superagent!.close());
  const preview=superagent.preview({requestId:randomUUID(),profileId:'direct',objective:'Implement main=1',kind:'code',collaborationMode:'dsh-development',...(memoryRequested?{memoryMode:'sourced-v1',memorySessionId:sourceId}:{})});
  expect((preview.contract as any).developmentMode).toBe('dsh-plan-v1');expect(driver).not.toHaveBeenCalled();
  const created=superagent.create({requestId,previewId:preview.id,hash:preview.hash});superId=created.id;
  expect(superagent.create({requestId,previewId:preview.id,hash:preview.hash}).id).toBe(superId);expect(driver).not.toHaveBeenCalled();
  await superagent.pump();nativeId=superagent.detail(superId).collaboration!.participants[0].nativeId!;
 }else if(entry==='unified'){
  const facade=new TaskFacade({code:product}),create={requestId:randomUUID(),kind:'code',profileId:'direct',objective:'Implement main=1',decisionPolicy:'dsh-v1'};
  const task=await facade.create(create);nativeId=task.native.id;
  expect(task).toMatchObject({decisionPolicy:'dsh-v1',leadAgent:'dsh-deepseek',historical:false,status:'created'});
  expect(facade.capabilities(false)).toMatchObject({decisionPolicy:'dsh-v1',decisionKinds:['code']});
  facade.snapshot(task.id);expect((await facade.create(create)).id).toBe(task.id);expect(driver).not.toHaveBeenCalled();expect(inputs).toHaveLength(0);
  await facade.action(task.id,{requestId,action:'start'});
 }else{
  const preview=product.preview({requestId:randomUUID(),profileId:'direct',objective:'Implement main=1',developmentMode:'dsh-plan-v1',economics});
  nativeId=product.create({requestId:randomUUID(),previewId:preview.id,contractHash:preview.contractHash}).id;expect(driver).not.toHaveBeenCalled();
  await product.action(nativeId,{requestId,action:'execute'});
 }
 const d={id:nativeId};await product.leader!.waitForIdle();
 const done=product.detail(d.id);expect(done.leader?.status,JSON.stringify(done.leader)).toBe('completed');expect(done.final?.verified).toBe(true);expect(inputs).toHaveLength(1);
 expect(inputs[0]).toContain('DSH-HANDOFF: implement main=1');expect(inputs[0]).toContain('Only main.mjs needs implementation');expect(inputs[0]).toContain('behavior');
 expect(done.economics?.calls[0].inputChars).toBe(inputs[0].length);expect(driver).toHaveBeenCalledTimes(2);
 if(superagent){
  await superagent.pump();const detail=superagent.detail(superId!);expect(detail).toMatchObject({state:'review',canAccept:true,collaboration:{mode:'dsh-development',validation:'passed',development:{status:'completed',developmentPlan:plan}}});
  expect(detail.collaboration!.checks.some(c=>c.id==='dsh:behavior'&&c.status==='passed')).toBe(true);expect(detail.collaboration!.participants).toHaveLength(1);
  if(memoryRequested){expect(detail.memory).toHaveLength(1);expect(detail.memory![0].routing.actual).toBe('dsh-development');}
  expect(product.detail(d.id).acceptance).toBeNull();await superagent.close();
 }else await product.action(d.id,{requestId,action:'execute'});
 expect(inputs).toHaveLength(1);
 const leader=done.leader;await product.close();product=new CodeProductService(options);expect(product.detail(d.id).leader).toEqual(leader);
 if(entry==='unified')expect(new TaskFacade({code:product}).get('code:'+d.id)).toMatchObject({decisionPolicy:'dsh-v1',leadAgent:'dsh-deepseek',historical:false,status:'submitted'});
 if(superagent){
  superagent=new SuperagentService(join(f.directory,'super'),superBackend({leader:product.leader} as SmartTaskService,product),superOptions);
  await superagent.pump();expect(inputs).toHaveLength(1);expect(driver).toHaveBeenCalledTimes(2);expect(superagent.detail(superId!).canAccept).toBe(true);if(memoryRequested)expect(memoryLoad).toHaveBeenCalledTimes(1);
  await superagent.action(superId!,{requestId:randomUUID(),action:'accept',digest:done.final!.digest,reason:'Checked'});expect(superagent.detail(superId!).state).toBe('accepted');
 }else await product.action(d.id,{requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:done.final!.digest,decision:'accept',reason:'Checked'});
 expect(product.detail(d.id).acceptance?.decision).toBe('accept');expect(readFileSync(join(f.source,'main.mjs'),'utf8')).toBe('export const main=0;\n');
});

it('enforces persisted slot assignment, serial order, strategy and immutable handoff at the store boundary',()=>{
 const f=fixture(),store=new OrchestrationStore(join(f.directory,'fresh.sqlite'));cleanup.push(()=>store.close());
 const contract:typeof f.contract={...f.contract,workers:{...f.contract.workers,verify:{...f.contract.workers.fix,writeFiles:[]}}};
 // Use two enrolled slots with disjoint files; this test exercises dispatch, not file operations.
 contract.workers.verify.writeFiles=['verify.mjs'];contract.readFiles=[...contract.readFiles,'verify.mjs'];
 const run=store.createRun({objective:'Two stages',coordinationPolicy:'adaptive-v1',codeContract:contract});
 const serial:DshDevelopmentPlan={...plan,strategy:'serial-workers',workers:[{slot:'fix',goal:'First implementation'},{slot:'verify',goal:'Second implementation'}]};
 const receipt=store.registerCodeHandoff(run.id,'Execute two stages',serial);expect(store.registerCodeHandoff(run.id,'Execute two stages',serial)).toEqual(receipt);
 expect(()=>store.registerCodeHandoff(run.id,'Different instructions',serial)).toThrow('immutable');expect(store.snapshot(run.id).run.limits.maxParallelWorkers).toBe(1);
 const lease=store.acquireLease(run.id,'owner',300000),c=store.schedule(lease,[],[{role:'main',dedupeKey:'main',input:'Code'}])[0];store.claimCommand(lease,c.id);store.bindThread(lease,c.id,'thread');store.beginSubmission(lease,c.id);store.ackCommand(lease,c.id,'turn');
 const toolScope={runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:c.id};store.planRun(toolScope,{requestId:'plan',mode:'delegated',reason:'DSH serial',acceptance:'Tests',ownWork:'Integration'});
 const delegate=(slot:string)=>store.delegate(toolScope,{requestId:randomUUID(),taskKey:slot,capability:'analysis',instruction:'Executor detail',acceptance:'Tests'});
 expect(()=>delegate('verify')).toThrow('earlier DSH tasks');expect(()=>delegate('unregistered')).toThrow('not assigned by DSH');
 expect(delegate('fix').instruction).toContain('First implementation');expect(()=>store.complete(toolScope,{requestId:'done',report:'Done',ownContribution:'Main',acceptedResultIds:[]})).toThrow('Every DSH-assigned slot');
 expect(()=>store.codeAccess(toolScope,(_r,_c,put)=>put('dsh-handoff',{}))).toThrow('Only the host');
});

it('returns a verified code candidate to the original executor and publishes only the second review',async()=>{
 const f=fixture(),{version:_v,workspaceRoot:_w,...contract}=f.contract;
 const inputs:string[]=[],threads:string[]=[],digests:string[]=[];
 let nativeId='';
 const product=new CodeProductService({dataDir:join(f.directory,'correction'),codexBin:process.execPath,model:'controlled',profiles:[{...contract,id:'module',label:'Registered modules',workerProvider:'codex'}],
  leader:{model:'test',pollMs:1,driver:async call=>{
   if(call.phase==='plan'){receive(call,{action:'delegate',message:'Implement directly',plan});return;}
   const evidence=JSON.parse(call.prompt.slice(call.prompt.lastIndexOf('\n')+1));
   expect(facade.get('code:'+nativeId).result).toBeNull();expect(product.cardContent(nativeId).result).toBeNull();
   digests.push(evidence.expertDigest);const accepted=digests.length===2;
   const test=evidence.expert.testEvidence.find((v:{finalMain:boolean})=>v.finalMain);
   expect(evidence.evidenceRefs).toContain('test-source:tests.test.mjs');
   receive(call,{action:accepted?'finish':'blocked',message:accepted?'Reviewed delivery':'Change the worker module value to 2',review:{checks:[{
    id:'behavior',status:accepted?'passed':'failed',evidenceRefs:['diff:worker.mjs','final:'+evidence.expertDigest,test.ref,'test-source:tests.test.mjs'],explanation:'Checked the module in the final tree',
   }]}});
  }},sessionOptions:()=>({adapterFactory:store=>(command,lease)=>({
   start:async()=>{},createThread:async()=>'original-thread',resumeThread:async()=>{},interrupt:async()=>{},close:async()=>{},reconcile:async()=>({kind:'not_found'}),
   runTurn:async(request,ack)=>{
    inputs.push(request.input);threads.push(request.threadId);
    const turn='turn-'+inputs.length;await ack(turn);
    const scope={runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:command.id},w=new CodeWorkspace(store,scope);
    if(inputs.length===1)store.planRun(scope,{requestId:'plan',mode:'direct',reason:'Both modules fit one executor',acceptance:'Run the registered checks',ownWork:'Implement the modules'});
    expect(w.state().slot.writeFiles).toContain('worker.mjs');
    w.write(command.id,'worker.mjs',w.read('worker.mjs').contentHash,'export const worker='+inputs.length+';\n');
    expect(w.test(command.id).passed).toBe(true);
    w.finalize({summary:'Updated the module',tests:'Frozen test passed',limits:'Controlled fixture'});
    store.complete(scope,{requestId:command.id,report:'Candidate '+inputs.length,ownContribution:'Updated and tested worker.mjs',acceptedResultIds:[]});
    return {threadId:request.threadId,turnId:turn,status:'completed',text:'{"status":"completed","summary":"Candidate submitted"}'};
   },
  })})});
 cleanup.push(()=>product.close());
 const facade=new TaskFacade({code:product});
 const task=await facade.create({requestId:randomUUID(),kind:'code',profileId:'module',objective:'Update the worker module'});nativeId=task.native.id;
 const preview=product.detail(nativeId).preview;
 expect(preview.planningContract?.artifacts.find(a=>a.path==='worker.mjs')?.writers).toEqual(['main','fix']);
 expect(preview.planning?.slots.find(s=>s.actor==='main')?.writeFiles).toContain('worker.mjs');
 await facade.action(task.id,{requestId:randomUUID(),action:'start'});await product.leader!.waitForIdle();
 const d=product.detail(nativeId);
 expect(d.leader?.status,JSON.stringify({failure:d.leader?.failure,err:d.lastError,commands:d.commands})).toBe('completed');
 expect(threads).toEqual(['original-thread','original-thread']);expect(inputs[1]).toContain('Change the worker module value to 2');
 expect(new Set(digests).size).toBe(2);expect(d.leader?.reviewedDigest).toBe(d.final?.digest);
 expect(facade.get(task.id).result).toBe('Reviewed delivery');expect(product.cardContent(nativeId).result).toBe('Reviewed delivery');
 await product.action(nativeId,{requestId:randomUUID(),action:'acceptance',decision:'accept',digest:d.final!.digest,expectedRevision:0,reason:'Checked the second review'});
},20000);
it('rejects development mode when DSH is unavailable without changing legacy previews',()=>{
 const f=fixture(),{version:_v,workspaceRoot:_w,...contract}=f.contract,product=new CodeProductService({dataDir:join(f.directory,'product'),codexBin:process.execPath,model:'test',profiles:[{...contract,id:'p',label:'Legacy',workerProvider:'codex'}]});cleanup.push(()=>product.close());
 expect(()=>product.preview({requestId:randomUUID(),profileId:'p',objective:'Fix',developmentMode:'dsh-plan-v1'})).toThrow('DSH_DEVELOPMENT_UNAVAILABLE');
 expect(product.preview({requestId:randomUUID(),profileId:'p',objective:'Fix'}).developmentMode).toBeUndefined();
});


it('keeps DS code decisions inside enrolled scopes and preserves unmarked previews and request hashes',async()=>{
 const f=fixture(),{version:_v,workspaceRoot:_w,...contract}=f.contract,driver=vi.fn(async()=>{});
 const options={dataDir:join(f.directory,'decisions'),codexBin:process.execPath,model:'test',profiles:[{...contract,id:'enrolled',label:'Decision scope',workerProvider:'codex' as const}],leader:{model:'test',driver}};
 let product=new CodeProductService(options);cleanup.push(()=>product.close());let facade=new TaskFacade({code:product});
 const oldInput={requestId:randomUUID(),kind:'code',profileId:'enrolled',objective:'Implement within contract',leadMode:'auto'},old=await facade.create(oldInput);
 const input={...oldInput,requestId:randomUUID(),decisionPolicy:'dsh-v1',requiresVerification:true},task=await facade.create(input);
 expect(product.detail(task.native.id).preview).toMatchObject({decisionPolicy:'dsh-v1',developmentMode:'dsh-plan-v1',requiresVerification:true,mainAgent:'dsh-deepseek',contract:{workers:contract.workers}});
 expect(product.detail(old.native.id).preview).toMatchObject({executionMode:'direct',contract:{workers:{}}});expect(facade.get(old.id).decisionPolicy).toBeUndefined();
 expect(facade.get(task.id)).toMatchObject({decisionPolicy:'dsh-v1',leadAgent:'dsh-deepseek',historical:false});
 await expect(facade.create({...input,profileId:'unregistered',requestId:randomUUID()})).rejects.toThrow('CODE_PROFILE_DENIED');
 await expect(facade.create({...input,objective:'different target'})).rejects.toThrow('REQUEST_CONFLICT');
 await expect(facade.create({...oldInput,decisionPolicy:'dsh-v1'})).rejects.toThrow('REQUEST_CONFLICT');
 await product.close();product=new CodeProductService(options);facade=new TaskFacade({code:product});
 expect((await facade.create(oldInput)).id).toBe(old.id);expect((await facade.create(input)).id).toBe(task.id);
 facade.snapshot(task.id);expect(driver).not.toHaveBeenCalled();
 for(const override of [{executionMode:'direct'},{leadMode:'deep'},{leadMode:'auto'},{expertPolicy:'none'}])expect(()=>product.preview({requestId:randomUUID(),profileId:'enrolled',objective:'Implement',decisionPolicy:'dsh-v1',developmentMode:'dsh-plan-v1',...override})).toThrow();
});


it.each(['missing','not-executable','directory'] as const)('does not offer or bill DS code decisions with a %s Codex executable',async kind=>{
 const f=fixture(),{version:_v,workspaceRoot:_w,...contract}=f.contract,codexBin=join(f.directory,'codex-probe'),driver=vi.fn(async()=>{});
 if(kind==='not-executable')writeFileSync(codexBin,'#!/bin/sh\nexit 0\n',{mode:0o600});
 if(kind==='directory')mkdirSync(codexBin,{mode:0o700});
 const product=new CodeProductService({dataDir:join(f.directory,'unavailable-product'),codexBin,model:'test',profiles:[{...contract,id:'p',label:'Executable probe',workerProvider:'codex'}],leader:{model:'test',driver}});cleanup.push(()=>product.close());
 const facade=new TaskFacade({code:product});expect(facade.capabilities(true)).toMatchObject({decisionPolicy:'dsh-v1',decisionKinds:[]});
 await expect(facade.create({requestId:randomUUID(),kind:'code',profileId:'p',objective:'Implement',decisionPolicy:'dsh-v1'})).rejects.toThrow('CODE_EXECUTOR_UNAVAILABLE');
 expect(product.taskSummaries()).toEqual([]);expect(driver).not.toHaveBeenCalled();
 // Native explicit preview behavior remains unchanged by the opt-in policy.
 expect(product.preview({requestId:randomUUID(),profileId:'p',objective:'Legacy explicit preview',executionMode:'direct'}).executionMode).toBe('direct');
});

it('rechecks the DS code executor at creation and start while preserving exact preview and creation replay',async()=>{
 const f=fixture(),{version:_v,workspaceRoot:_w,...contract}=f.contract,codexBin=join(f.directory,'codex-probe');
 writeFileSync(codexBin,'#!/bin/sh\nexit 0\n',{mode:0o700});
 const driver=vi.fn(async(call:DshCall)=>receive(call,{action:'blocked',message:'Synthetic probe; do not execute expert'}));
 const product=new CodeProductService({dataDir:join(f.directory,'executable-product'),codexBin,model:'test',profiles:[{...contract,id:'p',label:'Executable probe',workerProvider:'codex'}],leader:{model:'test',driver}});cleanup.push(()=>product.close());
 const previewInput={requestId:randomUUID(),profileId:'p',objective:'Implement',decisionPolicy:'dsh-v1',developmentMode:'dsh-plan-v1'},preview=product.preview(previewInput);
 chmodSync(codexBin,0o600);expect(product.preview(previewInput).id).toBe(preview.id);
 const create={requestId:randomUUID(),previewId:preview.id,contractHash:preview.contractHash};expect(()=>product.create(create)).toThrow('CODE_EXECUTOR_UNAVAILABLE');expect(product.taskSummaries()).toEqual([]);
 chmodSync(codexBin,0o700);const task=product.create(create);expect(task.initializationError).toBeNull();expect(driver).not.toHaveBeenCalled();
 chmodSync(codexBin,0o600);expect(product.create(create).id).toBe(task.id);
 const start={requestId:randomUUID(),action:'execute'};await expect(product.action(task.id,start)).rejects.toThrow('CODE_EXECUTOR_UNAVAILABLE');expect(driver).not.toHaveBeenCalled();
 chmodSync(codexBin,0o700);await product.action(task.id,start);await product.leader!.waitForIdle();expect(driver).toHaveBeenCalledTimes(1);expect(product.detail(task.id).leader?.status).toBe('blocked');
 const otherPreview=product.preview({...previewInput,requestId:randomUUID()}),other=product.create({requestId:randomUUID(),previewId:otherPreview.id,contractHash:otherPreview.contractHash});
 chmodSync(codexBin,0o600);
 await expect(product.action(task.id,start)).resolves.toMatchObject({id:task.id,leader:{status:'blocked'}});
 await expect(product.action(other.id,start)).rejects.toThrow('DSH_REQUEST_CONFLICT');
 await expect(product.action(task.id,{requestId:start.requestId,action:'cancel',reason:'Different request content'})).rejects.toThrow('DSH_REQUEST_CONFLICT');
 await expect(product.action(other.id,{requestId:randomUUID(),action:'execute'})).rejects.toThrow('CODE_EXECUTOR_UNAVAILABLE');
 expect(driver).toHaveBeenCalledTimes(1);expect(product.detail(other.id).leader?.status).toBe('ready');
});

it('requires a separate registered test for each parallel assignment and freezes evidence methods',()=>{
 const workers=[{slot:'fix',goal:'Fix'},{slot:'verify',goal:'Verify'}];
 const parallel={...plan,strategy:'parallel-workers',workers};
 const common={fix:['suite'],verify:['suite']};
 expect(()=>validateDevelopmentPlan(parallel,{...scope,workerTestFiles:common})).toThrow();
 expect(validateDevelopmentPlan(parallel,{...scope,workerTestFiles:{fix:['suite','fix'],verify:['suite','verify']}})).toMatchObject({workers});
 const method='revision-file:docs/report.md',criterion={...plan.evaluation[0],requiredProof:method};
 const bound={...plan,evaluation:[criterion]};
 expect(()=>validateDevelopmentPlan(bound,{...scope,allowedProofs:['browser-interaction']})).toThrow();
 expect(validateDevelopmentPlan(bound,{...scope,allowedProofs:[method]}).evaluation[0].requiredProof).toBe(method);
 const same='revision-file:identical:docs/report.md',stage='stage:test:main:css';
 const check=(status:'passed'|'failed'|'unknown',ref:string)=>({checks:[{id:criterion.id,status,evidenceRefs:[ref],explanation:'Recorded evidence'}]});
 const digest='b'.repeat(64);
 expect(()=>validateDevelopmentReview(check('failed',same),bound,digest,[same],false)).toThrow();
 expect(validateDevelopmentReview(check('passed',same),bound,digest,[same],true).checks[0].status).toBe('passed');
 const layout={...plan,evaluation:[{...criterion,requiredProof:'browser-interaction'}]};
 expect(()=>validateDevelopmentReview(check('passed',stage),layout,digest,[stage],true)).toThrow();
 expect(validateDevelopmentReview(check('unknown',stage),layout,digest,[stage],false).checks[0].status).toBe('unknown');
});

it('freezes eight model criteria plus one immutable file criterion only for the versioned each-executor policy',()=>{
 const proposal={...plan,sharedFileRead:'each-executor',evaluation:Array.from({length:8},(_,i)=>({...plan.evaluation[0],id:'check'+i}))};
 const frozen=validateDevelopmentPlan(proposal,scope,'planning');
 expect(frozen.evaluation).toHaveLength(9);
 expect(validateDevelopmentPlan(frozen,scope,'frozen')).toEqual(frozen);
 expect(()=>validateDevelopmentPlan(frozen,scope,'planning')).toThrow();
 expect(()=>validateDevelopmentPlan({...frozen,evaluation:frozen.evaluation.slice(0,8)},scope,'frozen')).toThrow();
 expect(()=>validateDevelopmentPlan({...proposal,evaluation:[{...plan.evaluation[0],id:'host.shared-file-read'}]},scope,'planning')).toThrow();
 expect(()=>validateDevelopmentPlan(plan,scope,'planning')).toThrow();
 expect(()=>validateDevelopmentPlan(proposal,scope)).toThrow();
 const gateway={...scope,workerSharedFileTools:false};
 expect(()=>validateDevelopmentPlan({...proposal,strategy:'single-worker',workers:[{slot:'fix',goal:'Run'}]},gateway,'planning')).toThrow();
 expect(validateDevelopmentPlan(proposal,gateway,'planning').strategy).toBe('direct');
 expect(validateDevelopmentPlan({...proposal,sharedFileRead:'as-needed'},scope,'planning').evaluation).toHaveLength(8);
});
