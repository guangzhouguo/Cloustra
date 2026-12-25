import {TaskFacade} from '../src/server/orchestration/task-facade.js';
import {acceptanceBackend} from '../src/server/acceptance/backend.js';
import {afterEach,expect,it,vi} from 'vitest';
import {createHash,randomUUID} from 'node:crypto';
import {readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {p13Fixture} from './helpers/p13-code.js';
import {CodeWorkspace,codeTestSourceEvidence,codeTreeHash} from '../src/server/orchestration/code-workspace.js';
import {codeHash} from '../src/server/orchestration/code-contract.js';
import {CodeProductService,type CodeProfile} from '../src/server/orchestration/code-product.js';
import {developmentTrace} from '../src/server/orchestration/dsh-development-trace.js';
import type {DshCall} from '../src/server/orchestration/dsh-lead-driver.js';
import type {DshDevelopmentPlan} from '../src/shared/dsh-development.js';
import type {CodeProductDetail} from '../src/shared/code-product.js';
import type {OrchestrationStore} from '../src/server/orchestration/store.js';
const cleanup:(()=>void|Promise<void>)[]=[];afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
function fixture(){const f=p13Fixture();cleanup.push(()=>{f.store.close();rmSync(f.directory,{recursive:true,force:true});});return f;}
const plan:DshDevelopmentPlan={version:1,complexity:'simple',rationale:'One file can be implemented directly.',harnessId:'codex',strategy:'direct',mainGoal:'Export main=1.',workers:[],evaluation:[{id:'behavior',criterion:'main exports 1',method:'A test must assert the main export.'}]};
const receive=(call:DshCall,value:unknown)=>{call.dispatched();call.received({sessionId:call.id,text:JSON.stringify(value),completed:true,toolCalls:0,incompleteUsage:false,usage:[]});};

it('shows actual assertions to DS while preserving an uncovered criterion despite a genuinely passing host test',async()=>{
 const f=fixture(),{version:_version,workspaceRoot:_root,...contract}=f.contract,profile:CodeProfile={...contract,workers:{},id:'direct',label:'Trace test',workerProvider:'codex'};
 const driver=vi.fn(async(call:DshCall)=>{
  if(call.phase==='plan'){receive(call,{action:'delegate',message:'Implement main=1 and run tests.',plan});return;}
  const evidence=JSON.parse(call.prompt.slice(call.prompt.lastIndexOf('\n')+1));
  expect(evidence.expert.testEvidence).toEqual([expect.objectContaining({ref:'stage:test:main:real',passed:true,exitCode:0,finalMain:true,finalTreeMatch:true,sourceRefs:['test-source:tests.test.mjs']})]);
  expect(evidence.expert.testSources).toEqual([expect.objectContaining({path:'tests.test.mjs',protected:true,unchanged:true,startLine:1,endLine:1,totalLines:1,truncated:false,text:'import assert from "node:assert/strict"; assert.equal(1,1);\n'})]);
  expect(call.prompt).toContain('不把整个文件 passed 当成每条验收项都被覆盖');
  receive(call,{action:'blocked',message:'The test does not check the requested export.',review:{checks:[{id:'behavior',status:'unknown',evidenceRefs:['stage:test:main:real','final:'+evidence.expertDigest],explanation:'The sole assertion is 1 === 1; main and edge cases are not tested.'}]}});
 });
 const options={dataDir:join(f.directory,'product'),codexBin:process.execPath,model:'test',profiles:[profile],leader:{model:'test',driver,pollMs:1},sessionOptions:()=>({adapterFactory:(store:OrchestrationStore)=>(command:any,lease:any)=>({
  start:async()=>{},createThread:async()=> 'thread',resumeThread:async()=>{},interrupt:async()=>{},close:async()=>{},reconcile:async()=>({kind:'not_found' as const}),
  runTurn:async(request:any,accepted:(id:string)=>Promise<void>)=>{expect(product.detail(created.id).commands.at(-1)?.acknowledged).toBeNull();await accepted('turn');const scope={runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:command.id};store.planRun(scope,{requestId:'plan',mode:'direct',reason:'DS direct',acceptance:'Tests',ownWork:'main.mjs'});
   const w=new CodeWorkspace(store,scope),before=w.read('main.mjs');w.write('write','main.mjs',before.contentHash,'export const main=1;\n');expect(w.test('real')).toMatchObject({passed:true,exitCode:0});w.finalize({summary:'Implemented',tests:'Real host test',limits:'Fixture assertion only'});store.complete(scope,{requestId:'done',report:'main=1',ownContribution:'main.mjs',acceptedResultIds:[]});return {threadId:request.threadId,turnId:'turn',status:'completed' as const,text:JSON.stringify({status:'completed',summary:'Done'})};}
 })})};
 let product=new CodeProductService(options);cleanup.push(()=>product.close());
 const p=product.preview({requestId:randomUUID(),profileId:'direct',objective:'Implement main=1',decisionPolicy:'dsh-v1',developmentMode:'dsh-plan-v1'}),created=product.create({requestId:randomUUID(),previewId:p.id,contractHash:p.contractHash});
 expect(product.developmentTrace(created.id)?.criteria).toEqual([]);expect(driver).not.toHaveBeenCalled();
 await product.action(created.id,{requestId:randomUUID(),action:'execute'});await product.leader!.waitForIdle();
 const done=product.detail(created.id),trace=product.developmentTrace(created.id,done)!;
 expect(done.leader?.status,JSON.stringify(done.leader)).toBe('blocked');expect(done.commands).toEqual([expect.objectContaining({acknowledged:true})]);
 expect(trace).toMatchObject({artifact:{verified:true,digest:done.final!.digest,treeHash:done.final!.treeHash},reviewCurrent:true,criteria:[{id:'behavior',reviewStatus:'unknown',coverageSource:'model-review',testRefs:['stage:test:main:real'],artifactRefs:['final:'+done.final!.digest],missingRefs:[]}],tests:[{passed:true,exitCode:0,finalMain:true,finalTreeMatch:true}],sources:[{path:'tests.test.mjs',protected:true,unchanged:true,available:true,truncated:false}]});
 expect(JSON.stringify(trace)).not.toContain('assert.equal');expect(JSON.stringify(trace)).not.toContain(f.directory);expect(JSON.stringify(trace)).not.toContain('stdout');expect(trace.sources[0]).not.toHaveProperty('text');
 const leader=done.leader;await product.close();product=new CodeProductService(options);expect(product.developmentTrace(created.id)).toEqual(trace);expect(product.detail(created.id).leader).toEqual(leader);expect(driver).toHaveBeenCalledTimes(2);
 await expect(product.action(created.id,{requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:done.final!.digest,decision:'accept',reason:'Tests are green'})).rejects.toThrow();
 expect(done.canRequestChanges).toBeUndefined();await expect(product.action(created.id,{requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:done.final!.digest,decision:'request_changes',reason:'Unknown semantic evidence'})).rejects.toThrow('DSH_NOT_COMPLETED');
 writeFileSync(join(options.dataDir,'workspaces',p.id,'workspaces/main/main.mjs'),'export const main=2;\n');
 const drift=product.developmentTrace(created.id)!;expect(drift).toMatchObject({artifact:{verified:false},reviewCurrent:false,criteria:[{reviewStatus:'unknown'}],tests:[{finalMain:false,finalTreeMatch:false,sourceRefs:[]}],sources:[]});expect(product.detail(created.id).leader).toEqual(leader);expect(driver).toHaveBeenCalledTimes(2);
});

it('binds source hashes to final main test selections, excludes stale/worker/unknown receipts, and refuses drift',()=>{
 const f=fixture(),root=join(f.contract.workspaceRoot,'workspaces/main'),final={contractHash:codeHash(f.contract),treeHash:codeTreeHash(root,f.contract)};
 const value={state:'completed',treeHash:final.treeHash,passed:true,selection:{check:'unit',files:['/private/secret','../outside']}};
 const tests=[{key:'test:main:ok',value},{key:'test:worker:ok',value},{key:'test:main:old',value:{...value,treeHash:'old'}},{key:'test:main:lost',value:{...value,state:'unknown'}}];
 const bundle=codeTestSourceEvidence(f.contract,final,tests),text=readFileSync(join(root,'tests.test.mjs'),'utf8');
 expect(bundle.refsByTest).toEqual({'stage:test:main:ok':['test-source:tests.test.mjs']});expect(bundle.sources[0]).toMatchObject({sha256:createHash('sha256').update(text).digest('hex'),protected:true,unchanged:true,baselineHash:createHash('sha256').update(text).digest('hex')});
 writeFileSync(join(root,'main.mjs'),'changed');expect(()=>codeTestSourceEvidence(f.contract,final,tests)).toThrow('CODE_FINAL_TREE_CHANGED');
});

it('reports truncated assertion snippets and baseline mismatch without inventing complete coverage',()=>{
 const f=fixture(),root=join(f.contract.workspaceRoot,'workspaces/main'),text='// padding\n'.repeat(1000)+'assert.equal(secretBoundary, true);\n';writeFileSync(join(root,'tests.test.mjs'),text);
 const final={contractHash:codeHash(f.contract),treeHash:codeTreeHash(root,f.contract)},bundle=codeTestSourceEvidence(f.contract,final,[{key:'test:main:long',value:{state:'completed',treeHash:final.treeHash,passed:true}}]);
 expect(bundle.sources[0]).toMatchObject({startLine:1,totalLines:1001,truncated:true,available:true,unchanged:false});expect(bundle.sources[0].text!.length).toBe(8000);expect(bundle.sources[0].text).not.toContain('secretBoundary');expect(bundle.sources[0].sha256).toBe(createHash('sha256').update(text).digest('hex'));
});

it('retains model failed/unknown/history statuses and exact refs separately from execution facts',()=>{
 const final={digest:'d',treeHash:'tree',verified:true,ownFiles:[],integrated:[]},evaluation=['passed','failed','unknown'].map(id=>({id,criterion:id,method:'unit'}));
 const detail={final,leader:{developmentPlan:{...plan,evaluation},developmentReview:{expertDigest:'d',checks:evaluation.map(e=>({id:e.id,status:e.id,evidenceRefs:['stage:test:main:current','stage:test:main:old','expert-report','invented'],explanation:'x'.repeat(1000)}))}}} as unknown as CodeProductDetail;
 const receipts=[{key:'test:main:old',value:{state:'completed',passed:false,exitCode:1,treeHash:'old'}},{key:'test:worker:ok',value:{state:'completed',passed:true,exitCode:0,treeHash:'tree'}},{key:'test:main:current',value:{state:'unknown',treeHash:'tree'}}],empty={sources:[],refsByTest:{},sourcesOmitted:0},refs=['stage:test:main:current','stage:test:main:old','expert-report'];
 const current=developmentTrace(detail,receipts,empty,refs);expect(current.reviewCurrent).toBe(true);expect(current.criteria.map(c=>c.reviewStatus)).toEqual(['passed','failed','unknown']);expect(current.criteria[0]).toMatchObject({testRefs:['stage:test:main:current','stage:test:main:old'],artifactRefs:[],missingRefs:['invented']});expect(current.criteria[0].explanation).toHaveLength(500);expect(current.tests).toMatchObject([{passed:false,exitCode:1,finalTreeMatch:false},{passed:true,finalMain:false},{passed:null,exitCode:null}]);
 expect(developmentTrace({...detail,final:{...final,verified:false}},receipts,empty,refs)).toMatchObject({reviewCurrent:false,criteria:[{reviewStatus:'passed'},{reviewStatus:'failed'},{reviewStatus:'unknown'}]});
 expect(developmentTrace({...detail,leader:{...detail.leader!,developmentReview:{...detail.leader!.developmentReview!,expertDigest:'older'}}},receipts,empty,refs).reviewCurrent).toBe(false);
});

it('fits serialized source metadata by explicitly omitting sources while keeping the original context',async()=>{
 const {dshReviewContext}=await import('../src/server/orchestration/dsh-review-context.js');
 const sources=Array.from({length:16},(_,i)=>({ref:'test-source:tests/'+i+'.test.ts',path:'tests/'+i+'.test.ts',sha256:'a'.repeat(64),protected:false,baselineHash:null,unchanged:null,startLine:1,endLine:1,totalLines:1,truncated:false,available:true,text:'assert.equal(value, 1);'}));
 const payload={expertDigest:'b'.repeat(64),contract:{kept:'x'.repeat(59000)},expert:{report:'Report',truncated:false,testSources:sources,testSourcesOmitted:0,testEvidence:[{ref:'stage:test:main:unit',sourceRefs:sources.map(s=>s.ref),finalMain:true,finalTreeMatch:true}]}};
 const out=dshReviewContext('',payload),sent=JSON.parse(out.prompt);expect(out.prompt.length).toBeLessThanOrEqual(60000);expect(sent.contract).toEqual(payload.contract);expect(out.reviewSourceEvidence!.sourcesOmitted).toBeGreaterThan(0);expect(out.reviewSourceEvidence!.sources.length+out.reviewSourceEvidence!.sourcesOmitted).toBe(16);expect(sent.expert.testEvidence[0].sourceRefs).toEqual(out.reviewSourceEvidence!.sources.map(s=>s.ref));expect(payload.expert.testSources[0].text).toBe('assert.equal(value, 1);');
});

it.each([{valid:false,led:true},{valid:true,led:true},{valid:false,led:false},{valid:true,led:false}])('applies enrolled artifact declarations after actual final-tree tests (%j)',async({valid,led})=>{
 const f=fixture(),{version:_version,workspaceRoot:_root,...contract}=f.contract;
 const profile:CodeProfile={...contract,workers:{},id:'artifact',label:'Declared artifact',workerProvider:'codex',artifactRequirements:{version:1,subjects:[{id:'subject',kind:'git-commit',value:'c'.repeat(40)}],artifacts:[{id:'report',path:'main.mjs',writer:'main',requiredKeys:['facts','sourceRevision'],allowedKeys:['facts','sourceRevision'],identityFields:[{field:'sourceRevision',subjectId:'subject'}]}],tests:[{path:'tests.test.mjs',role:'entry',artifactIds:['report']}]}};
 const driver=vi.fn(async(call:DshCall)=>{
  const context=JSON.parse(call.prompt.slice(call.prompt.lastIndexOf('\n')+1));
  expect(context.planningContract.subjects).toEqual(profile.artifactRequirements!.subjects);
  expect(context.planningContract.workspaceBaseline).toBe(contract.baseline);
  if(call.phase==='plan'){receive(call,{action:'delegate',message:'Implement the registered report.',plan:{...plan,evaluation:plan.evaluation.map(e=>({...e,requirementIds:['report']}))}});return;}
  expect(context.expert.artifactChecks[0]).toMatchObject({id:'report',status:valid?'passed':'failed',code:valid?'ARTIFACT_DECLARATION_SATISFIED':'ARTIFACT_IDENTITY_MISMATCH'});
  receive(call,{action:'finish',message:'The model claims every criterion passed.',review:{checks:[{id:'behavior',status:'passed',evidenceRefs:['stage:test:main:real'],explanation:'Model statement cannot override a deterministic failure.'}]}});
 });
 const options={dataDir:join(f.directory,'declared-product'),codexBin:process.execPath,model:'test',profiles:[profile],leader:{model:'test',driver,pollMs:1},sessionOptions:()=>({adapterFactory:(store:OrchestrationStore)=>(command:any,lease:any)=>({
  start:async()=>{},createThread:async()=> 'thread',resumeThread:async()=>{},interrupt:async()=>{},close:async()=>{},reconcile:async()=>({kind:'not_found' as const}),
  runTurn:async(request:any,accepted:(id:string)=>Promise<void>)=>{await accepted('turn');const scope={runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:command.id};store.planRun(scope,{requestId:'plan',mode:'direct',reason:'DS direct',acceptance:'Report declaration',ownWork:'main.mjs'});const w=new CodeWorkspace(store,scope),before=w.read('main.mjs');w.write('write','main.mjs',before.contentHash,JSON.stringify({facts:[],sourceRevision:valid?'c'.repeat(40):contract.baseline}));expect(w.test('real')).toMatchObject({passed:true,exitCode:0});w.finalize({summary:'Written',tests:'Real fixed tests',limits:'Only declaration shape/identity is checked'});store.complete(scope,{requestId:'done',report:'Written',ownContribution:'main.mjs',acceptedResultIds:[]});return {threadId:request.threadId,turnId:'turn',status:'completed' as const,text:JSON.stringify({status:'completed',summary:'Done'})};}
 })})};
 const product=new CodeProductService(options);cleanup.push(()=>product.close());const preview=product.preview({requestId:randomUUID(),profileId:'artifact',objective:'Write declared report',...(led?{decisionPolicy:'dsh-v1',developmentMode:'dsh-plan-v1'}:{executionMode:'direct'})}),created=product.create({requestId:randomUUID(),previewId:preview.id,contractHash:preview.contractHash});
 expect(created.initializationError).toBeNull();
 await product.action(created.id,{requestId:randomUUID(),action:'execute'});if(led)await product.leader!.waitForIdle();else await vi.waitFor(()=>expect(product.detail(created.id).active).toBe(false));const done=product.detail(created.id);
 expect(done.final?.verified).toBe(true);expect(done.artifactChecks?.[0].status).toBe(valid?'passed':'failed');if(led){expect(done.leader?.status).toBe(valid?'completed':'blocked');expect(driver).toHaveBeenCalledTimes(2);}else{expect(driver).not.toHaveBeenCalled();const accept={requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:done.final!.digest,decision:'accept',reason:'Review declared artifact'};if(valid)await expect(product.action(created.id,accept)).resolves.toMatchObject({acceptance:{decision:'accept'}});else{await expect(product.action(created.id,accept)).rejects.toThrow('CODE_ARTIFACT_REQUIREMENTS_FAILED');await expect(product.action(created.id,{...accept,requestId:randomUUID(),decision:'request_changes',reason:'Correct the declared identity'})).resolves.toMatchObject({acceptance:{decision:'request_changes'}});}return;}
 if(!valid){expect(done.leader?.failure?.code).toBe('DSH_ARTIFACT_REQUIREMENTS_FAILED');await expect(product.action(created.id,{requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:done.final!.digest,decision:'accept',reason:'Model passed'})).rejects.toThrow('DSH_NOT_COMPLETED');const requestId=randomUUID();await product.action(created.id,{requestId,action:'revalidate'});await product.action(created.id,{requestId,action:'revalidate'});expect(product.detail(created.id).leader?.revalidations).toHaveLength(1);expect(driver).toHaveBeenCalledTimes(2);
 const rejected=product.detail(created.id);expect(rejected.canRequestChanges).toBe(true);expect(rejected.canRevise).toBe(false);
 const facade=new TaskFacade({code:product}),task=facade.get('code:'+created.id);expect(task.resultChecks).toEqual(expect.arrayContaining([expect.objectContaining({status:'failed'})]));expect(task.actions).not.toContain('accept');expect(task.actions).toContain('request_changes');expect(acceptanceBackend({code:product}).source({kind:'code',id:created.id}).canReview).toBe(false);
 const feedback={requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:done.final!.digest,decision:'request_changes',reason:'Correct sourceRevision to the registered subject'};
 await expect(product.action(created.id,{...feedback,digest:'a'.repeat(64)})).rejects.toThrow('CODE_ACCEPTANCE_STALE');
 await product.action(created.id,feedback);const saved=product.detail(created.id);expect(saved.acceptance).toMatchObject({revision:1,decision:'request_changes',reason:feedback.reason});expect(saved.leader).toEqual(rejected.leader);expect(driver).toHaveBeenCalledTimes(2);
 await expect(product.revise(created.id,{requestId:randomUUID(),digest:done.final!.digest,expectedRevision:1,feedbackRevision:1})).rejects.toThrow('CODE_REVISION_PROJECT_REQUIRED');
 }
});
