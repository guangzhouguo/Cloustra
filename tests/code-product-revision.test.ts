import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,realpathSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import express from 'express';
import {CodeProductService,type CodeProductOptions,type CodeProfile} from '../src/server/orchestration/code-product.js';
import {CodeWorkspace} from '../src/server/orchestration/code-workspace.js';
import {projectGit} from '../src/server/orchestration/code-project.js';
import {TaskFacade} from '../src/server/orchestration/task-facade.js';
import {agentTaskRoutes} from '../src/server/orchestration/agent-task-routes.js';
import type {DshCall} from '../src/server/orchestration/dsh-lead-driver.js';
import type {CodeProductDetail} from '../src/shared/code-product.js';

// These integration fixtures create real Git workspaces and run host checks in child processes.
vi.setConfig({testTimeout:20000});

const cleanup:(()=>void|Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
const feedback='在原报告旁内嵌展示 Markdown，并保留报告的全部结论。';
const originalReport='# Original report\n\nOriginal evidence and limitations must survive.\n';
function receive(call:DshCall,value:unknown){call.dispatched();call.received({sessionId:call.id,text:JSON.stringify(value),completed:true,toolCalls:0,incompleteUsage:false,usage:[]});}

/** Real product/session/workspace ledgers; model/adapter outputs and check executables are isolated test doubles. */
function fixture(report=originalReport,project=true){
 const directory=realpathSync(mkdtempSync(join(tmpdir(),'code-revision-'))),source=join(directory,'source');mkdirSync(source);
 cleanup.push(()=>rmSync(directory,{recursive:true,force:true}));
 const put=(path:string,text:string)=>{mkdirSync(join(source,path,'..'),{recursive:true});writeFileSync(join(source,path),text);};
 for(const [path,text] of Object.entries({'package.json':'{"name":"revision-fixture","type":"module"}\n','package-lock.json':'{}\n','tsconfig.json':'{}\n','vitest.config.ts':'export default {};\n','.gitignore':'node_modules/\n','src/value.ts':'export const value=0;\n','tests/value.test.ts':'// selected fixture test\n'}))put(path,text);
 if(!project)put('tests/legacy.test.mjs','import assert from "node:assert/strict"; assert.equal(1,1);\n');
 projectGit(source,['init','-q']);projectGit(source,['add','.']);projectGit(source,['-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','original project']);
 // These executables exercise the registered host-check path without using real model/network services.
 put('node_modules/typescript/package.json','{"type":"module"}');put('node_modules/typescript/bin/tsc',"console.log('fixture typecheck passed');");
 put('node_modules/vitest/vitest.mjs',"console.log('fixture selected unit tests passed');");
 const baseline=projectGit(source,['rev-parse','HEAD']).trim();
 const profile:CodeProfile={id:'project',label:'Revision project',workerProvider:'codex',sourceRepo:source,baseline,project:{version:1,kind:'node-typescript',followHead:true,instructions:'Keep evidence and do not touch the source checkout.'},readFiles:['**'],testFiles:[],main:{goal:'Implement the project request',writeFiles:['src/**','tests/**','docs/**'],testFiles:[],requiredOutputFields:['summary','tests','limits']},workers:{}};
 if(!project){delete profile.project;profile.readFiles=['src/value.ts','tests/legacy.test.mjs','docs/report.md'];profile.testFiles=['tests/legacy.test.mjs'];profile.main.writeFiles=['src/value.ts','docs/report.md'];profile.main.testFiles=['tests/legacy.test.mjs'];}
 const inputs:{id:string;text:string}[]=[];let losePlan=false;
 const driver=vi.fn(async(call:DshCall)=>{
  if(call.phase==='plan'){
   if(losePlan){call.dispatched();throw Error('Synthetic lost provider acknowledgement');}
   receive(call,{action:'delegate',message:'Apply the saved feedback; restore the attached original report and keep its limitations.',plan:{version:1,complexity:'simple',rationale:'The enrolled project has one executor.',harnessId:'codex',strategy:'direct',mainGoal:'Preserve the original report and implement the saved feedback.',workers:[],evaluation:[{id:'revision',criterion:'Saved feedback is implemented',method:'Inspect final files and current host checks'},{id:'report',criterion:'The original report is byte-identical',method:'Compare the verified final file to the previous version',requiredProof:'revision-file:docs/report.md'}]}});
  }else{
   const evidence=JSON.parse(call.prompt.slice(call.prompt.lastIndexOf('\n')+1));
   receive(call,{action:'finish',message:'Saved feedback implemented; the original report is retained.',review:{checks:[{id:'revision',status:'passed',evidenceRefs:['final:'+evidence.expertDigest,'stage:test:main:unit'],explanation:'The changed source belongs to the freshly tested final tree.'},{id:'report',status:'passed',evidenceRefs:['revision-file:identical:docs/report.md'],explanation:'The host compared the full file bytes.'}]}});
  }
 });
 const options:CodeProductOptions={dataDir:join(directory,'product'),codexBin:process.execPath,model:'test',profiles:[profile],leader:{model:'test',driver,pollMs:1},sessionOptions:id=>({adapterFactory:store=>(command,lease)=>({
  start:async()=>{},createThread:async()=> 'thread-'+id,resumeThread:async()=>{},interrupt:async()=>{},close:async()=>{},reconcile:async()=>({kind:'not_found'}),
  runTurn:async(request,accepted)=>{
   inputs.push({id,text:request.input});await accepted('turn-'+id);
   const scope={runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:command.id},w=new CodeWorkspace(store,scope),isRevision=inputs.length>1;
   store.planRun(scope,{requestId:'plan',mode:'direct',reason:'One project executor',acceptance:'Fresh host checks and retained report',ownWork:'docs/report.md and src/value.ts'});
   const before=w.read('docs/report.md');w.write('report','docs/report.md',before.contentHash,report);
   if(isRevision){const value=w.read('src/value.ts');w.write('revision','src/value.ts',value.contentHash,'export const value=1;\n');}
   if(project){expect(w.test('typecheck',{check:'typecheck'})).toMatchObject({state:'completed',passed:true});expect(w.test('unit',{check:'unit',files:['tests/value.test.ts']})).toMatchObject({state:'completed',passed:true});}
   else expect(w.test('unit')).toMatchObject({state:'completed',passed:true});
   w.finalize({summary:isRevision?'Updated the result using saved feedback':'Created the original report',tests:'Synthetic host-check executables',limits:'Isolated adapter fixture; no live model'});
   store.complete(scope,{requestId:'done',report:isRevision?'Feedback implemented and original report preserved':'Original report delivered with explicit limitations',ownContribution:'Implemented and checked final files',acceptedResultIds:[]});
   return {threadId:request.threadId,turnId:'turn-'+id,status:'completed',text:JSON.stringify({status:'completed',summary:'Fixture delivery'})};
  },
 })})};
 let product=new CodeProductService(options);cleanup.push(()=>product.close());
 return {directory,source,profile,baseline,inputs,driver,put,options,get product(){return product;},get facade(){return new TaskFacade({code:product});},losePlan(){losePlan=true;},
  async reopen(){await product.close();product=new CodeProductService(options);},
  async original(){const facade=new TaskFacade({code:product}),task=await facade.create({requestId:randomUUID(),kind:'code',profileId:'project',objective:'Inspect the main functionality and write a report',leadMode:'deep'});await facade.action(task.id,{requestId:randomUUID(),action:'start'});await product.waitForExecution(task.native.id);const d=product.detail(task.native.id);expect(d.status).toBe('completed');expect(d.final?.verified).toBe(true);return d;},
  async saved(d:CodeProductDetail,accepted=false){const feedbackDetail=await product.action(d.id,{requestId:randomUUID(),action:'acceptance',digest:d.final!.digest,expectedRevision:0,decision:'request_changes',reason:feedback});if(accepted)return product.action(d.id,{requestId:randomUUID(),action:'acceptance',digest:d.final!.digest,expectedRevision:1,decision:'accept',reason:'Original report confirmed'});return feedbackDetail;},
 };
}
const savedInput=(d:CodeProductDetail)=>({requestId:randomUUID(),digest:d.final!.digest,expectedRevision:d.acceptance?.revision??0,feedbackRevision:1});

describe('multi-step revision and replay',()=>{
 let f:ReturnType<typeof fixture>,delivered:CodeProductDetail;
 // Give original delivery and the subsequent revision separate default test
 // deadlines. Each case still creates a fresh, fully executed original.
 beforeEach(async()=>{f=fixture();delivered=await f.original();});
it('uses saved feedback after later acceptance, freezes the new HEAD and retains the complete prior delivery in a real successor',async()=>{
 const original=await f.saved(delivered,true),history=structuredClone(original.acceptanceHistory);
 f.put('src/new-baseline.ts','export const current=1;\n');projectGit(f.source,['add','src/new-baseline.ts']);projectGit(f.source,['-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','unrelated later baseline']);
 const currentHead=projectGit(f.source,['rev-parse','HEAD']).trim();f.put('src/value.ts','unsaved user work\n');
 const task=await f.facade.action('code:'+original.id,{action:'revise',...savedInput(original)});
 expect(task.id).not.toBe('code:'+original.id);expect(task.decisionPolicy).toBe('dsh-v1');
 expect(task.revisionOf).toEqual({taskId:'code:'+original.id,feedbackRevision:1,digest:original.final!.digest});
 expect(f.facade.get('code:'+original.id)).toMatchObject({revisionTaskId:task.id,acceptanceFeedback:[{revision:1,reason:feedback,digest:original.final!.digest,revisionTaskId:task.id}]});
 const successor=f.product.detail(task.native.id);expect(successor.preview.contract.baseline).toBe(currentHead);expect(successor.preview.contract.main.writeFiles).toEqual(original.preview.contract.main.writeFiles);
 expect(successor.preview.objective).toContain(feedback);expect(successor.preview.objective).toContain('Original report delivered with explicit limitations');expect(successor.preview.objective).toContain(JSON.stringify(originalReport));
 await f.product.leader!.waitForIdle();const done=f.product.detail(task.native.id);expect(done.leader?.status,JSON.stringify(done.leader)).toBe('completed');expect(done.final?.verified).toBe(true);
 const evidence=f.facade.evidence(task.id);
 expect(evidence.trace?.revisionFiles).toEqual([{path:'docs/report.md',previousSha256:expect.stringMatching(/^[a-f0-9]{64}$/),currentSha256:expect.any(String),status:'identical'}]);
 expect(evidence.trace!.revisionFiles![0].previousSha256).toBe(evidence.trace!.revisionFiles![0].currentSha256);
 expect(JSON.parse(f.driver.mock.calls.at(-1)![0].prompt.split('\n').at(-1)!).evidenceRefs).toContain('revision-file:identical:docs/report.md');
 expect(done.diffs.find(d=>d.state==='final-verified')?.files).toEqual(expect.arrayContaining([expect.objectContaining({path:'docs/report.md',after:originalReport}),expect.objectContaining({path:'src/value.ts',after:'export const value=1;\n'})]));
 const preserved=f.product.detail(original.id);expect(preserved.acceptanceHistory).toEqual(history);expect(preserved.acceptance).toEqual(original.acceptance);
 expect(f.inputs).toHaveLength(2);expect(f.driver).toHaveBeenCalledTimes(2);expect(readFileSync(join(f.source,'src/value.ts'),'utf8')).toBe('unsaved user work\n');
});

it('persists a fresh reason once and reuses one successor for the same request and saved review after restart',async()=>{
 const original=delivered,input={requestId:randomUUID(),digest:original.final!.digest,expectedRevision:0,reason:feedback};
 const first=await f.product.revise(original.id,input);await f.product.leader!.waitForIdle();
 expect(f.product.detail(original.id).acceptanceHistory).toEqual([{revision:1,decision:'request_changes',digest:input.digest,reason:feedback}]);
 expect(f.product.taskSummaries().find(t=>t.id===original.id)?.stage).toBe('修改意见已有后续任务，请查看修改进展');
 const [same,review]=await Promise.all([f.product.revise(original.id,input),f.product.revise(original.id,{...savedInput(f.product.detail(original.id)),requestId:randomUUID()})]);
 expect([same.id,review.id]).toEqual([first.id,first.id]);expect(f.inputs).toHaveLength(2);
 await f.reopen();expect((await f.product.revise(original.id,input)).id).toBe(first.id);expect((await f.product.revise(original.id,savedInput(f.product.detail(original.id)))).id).toBe(first.id);
 expect(f.product.list()).toHaveLength(2);expect(f.product.detail(original.id).acceptanceHistory).toHaveLength(1);expect(f.driver).toHaveBeenCalledTimes(2);
});

it('allows a paired exact revision request, denies unauthenticated access and arbitrary execution overrides, and recovers a lost HTTP ACK once',async()=>{
 const original=await f.saved(delivered,true),app=express();let drop=true;
 app.use((req,res,next)=>{res.locals.accessMode=req.headers['test-local']==='yes'?'local':'public';if(req.headers['test-paired']==='yes')res.locals.publicSession={id:'paired'};
  const json=res.json.bind(res);res.json=((body:unknown)=>{if(drop&&req.method==='POST'&&req.path.endsWith('/actions')&&res.statusCode===200){drop=false;res.destroy();return res;}return json(body);}) as typeof res.json;next();});
 app.use('/api/agent-tasks',agentTaskRoutes(f.facade));const server=app.listen(0,'127.0.0.1');cleanup.push(()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());}));await new Promise<void>(r=>server.once('listening',r));
 const base='http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/agent-tasks',headers={'test-paired':'yes','content-type':'application/json'},path=base+'/code:'+original.id+'/actions',input={action:'revise',...savedInput(original)};
 expect((await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)})).status).toBe(403);
 expect(await(await fetch(base+'/capabilities',{headers})).json()).toMatchObject({revisionPolicy:'code-project-v1'});
 for(const extra of [{profileId:'outside'},{model:'arbitrary'},{leadMode:'deep'},{executionMode:'direct'}])expect((await fetch(path,{method:'POST',headers,body:JSON.stringify({...input,...extra})})).status).toBe(400);
 await expect(fetch(path,{method:'POST',headers,body:JSON.stringify(input)})).rejects.toThrow();await f.product.leader!.waitForIdle();
 const response=await fetch(path,{method:'POST',headers,body:JSON.stringify(input)});expect(response.status).toBe(200);const task=await response.json();expect(task.id).not.toBe('code:'+original.id);
 expect(f.product.list()).toHaveLength(2);expect(f.inputs).toHaveLength(2);expect(f.driver).toHaveBeenCalledTimes(2);expect(f.product.detail(original.id).acceptance).toEqual(original.acceptance);
});
});

it('verifies the restored report even when a later HEAD already contains it and the successor diff omits it',async()=>{
 const f=fixture(),original=await f.saved(await f.original());
 f.put('docs/report.md',originalReport);projectGit(f.source,['add','docs/report.md']);
 projectGit(f.source,['-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','Include prior report']);
 const successor=await f.product.revise(original.id,savedInput(original));await f.product.leader!.waitForIdle();
 const d=f.product.detail(successor.id);
 expect(d.leader?.status).toBe('completed');
 expect(d.diffs.find(diff=>diff.state==='final-verified')?.files.map(file=>file.path)).not.toContain('docs/report.md');
 expect(d.revisionFiles).toMatchObject([{path:'docs/report.md',status:'identical'}]);
});

it('deduplicates simultaneous new request IDs selecting the same immutable saved review',async()=>{
 const f=fixture(),original=await f.saved(await f.original()),a=savedInput(original),b={...a,requestId:randomUUID()};
 const [first,second]=await Promise.all([f.product.revise(original.id,a),f.product.revise(original.id,b)]);
 expect(first.id).toBe(second.id);await f.product.leader!.waitForIdle();expect(f.product.list()).toHaveLength(2);expect(f.inputs).toHaveLength(2);expect(f.driver).toHaveBeenCalledTimes(2);
});

it('resumes the same prepared revision after creation failed before a child existed, including restart',async()=>{
 const f=fixture(),original=await f.saved(await f.original()),input=savedInput(original);
 const create=vi.spyOn(f.product,'create').mockImplementationOnce(()=>{throw Object.assign(Error('Synthetic admission interruption'),{code:'CODE_PROFILE_CHANGED',status:409});});
 await expect(f.product.revise(original.id,input)).rejects.toThrow('CODE_REVISION_EXECUTION_UNCONFIRMED');expect(f.product.list()).toHaveLength(1);expect(f.driver).not.toHaveBeenCalled();create.mockRestore();
 await f.reopen();const child=await f.product.revise(original.id,input);await f.product.leader!.waitForIdle();expect(f.product.detail(child.id).leader?.status).toBe('completed');
 expect((await f.product.revise(original.id,input)).id).toBe(child.id);expect(f.product.list()).toHaveLength(2);expect(f.inputs).toHaveLength(2);expect(f.driver).toHaveBeenCalledTimes(2);
});

it('preserves an unknown successor and never restarts it on exact or saved-feedback replay',async()=>{
 const f=fixture(),original=await f.saved(await f.original()),input=savedInput(original);f.losePlan();
 const next=await f.product.revise(original.id,input);await f.product.leader!.waitForIdle();expect(f.product.detail(next.id).leader?.status).toBe('unknown');
 await f.reopen();expect((await f.product.revise(original.id,input)).id).toBe(next.id);expect((await f.product.revise(original.id,{...input,requestId:randomUUID()})).id).toBe(next.id);
 expect(f.driver).toHaveBeenCalledTimes(1);expect(f.inputs).toHaveLength(1);expect(f.product.list()).toHaveLength(2);
});

it('rejects stale result/review bindings and does not treat an accept review as saved modification feedback',async()=>{
 const f=fixture(),original=await f.saved(await f.original(),true),valid=savedInput(original);
 for(const input of [{...valid,digest:'a'.repeat(64)},{...valid,expectedRevision:1},{...valid,feedbackRevision:2},{...valid,feedbackRevision:99},{...valid,reason:'Conflicting new feedback'}])await expect(f.product.revise(original.id,{...input,requestId:randomUUID()})).rejects.toThrow();
 expect(f.product.list()).toHaveLength(1);expect(f.product.detail(original.id).acceptance).toEqual(original.acceptance);expect(f.driver).not.toHaveBeenCalled();
});

it('refuses an unfinished task and a drifted final artifact without dispatching a successor',async()=>{
 const f=fixture(),created=await f.facade.create({requestId:randomUUID(),kind:'code',profileId:'project',objective:'Not yet executed',leadMode:'deep'});
 await expect(f.product.revise(created.native.id,{requestId:randomUUID(),digest:'a'.repeat(64),expectedRevision:0,reason:feedback})).rejects.toThrow();
 const original=await f.saved(await f.original());writeFileSync(join(f.options.dataDir,'workspaces',original.id,'workspaces/main/docs/report.md'),'unrecorded artifact drift');
 expect(f.product.detail(original.id).final?.verified).toBe(false);await expect(f.product.revise(original.id,savedInput(original))).rejects.toThrow();expect(f.product.list()).toHaveLength(2);expect(f.driver).not.toHaveBeenCalled();
});

it('rejects oversized continuation material instead of silently truncating prior files or dispatching',async()=>{
 const report='# Large report\n'+('All original limitations must remain.\n'.repeat(700)),f=fixture(report),original=await f.saved(await f.original());
 await expect(f.product.revise(original.id,savedInput(original))).rejects.toThrow(/CONTEXT|LIMIT/);expect(f.product.list()).toHaveLength(1);expect(f.driver).not.toHaveBeenCalled();
 expect(f.product.detail(original.id).diffs.find(d=>d.state==='final-verified')?.files[0].after).toBe(report);
});

it('refuses a changed project authority even when the profile name remains the same',async()=>{
 const f=fixture(),original=await f.saved(await f.original()),catalog=(f.product as unknown as {catalog:{get(id:string):any}}).catalog;
 const enrolled=catalog.get('project');vi.spyOn(catalog,'get').mockReturnValue({...enrolled,digest:'b'.repeat(64),value:{...enrolled.value,main:{...enrolled.value.main,writeFiles:['**']}}});
 await expect(f.product.revise(original.id,savedInput(original))).rejects.toThrow(/PROFILE|CONTRACT|SCOPE/);expect(f.product.list()).toHaveLength(1);expect(f.driver).not.toHaveBeenCalled();
});

it('keeps a completed non-project contract outside the revision capability',async()=>{
 const f=fixture(originalReport,false),original=await f.saved(await f.original());
 expect(f.facade.capabilities(true).revisionPolicy).toBeUndefined();await expect(f.product.revise(original.id,savedInput(original))).rejects.toThrow(/PROJECT_REQUIRED/);
 expect(f.product.list()).toHaveLength(1);expect(f.driver).not.toHaveBeenCalled();
});

it('blocks conflicting current-baseline files instead of overwriting them with the previous artifact',async()=>{
 const f=fixture(),original=await f.saved(await f.original());f.put('docs/report.md','A different report was committed by another task.\n');projectGit(f.source,['add','docs/report.md']);projectGit(f.source,['-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','concurrent report']);
 await expect(f.product.revise(original.id,savedInput(original))).rejects.toThrow(/BASELINE_CONFLICT/);expect(f.product.list()).toHaveLength(1);expect(f.driver).not.toHaveBeenCalled();
 expect(readFileSync(join(f.source,'docs/report.md'),'utf8')).toBe('A different report was committed by another task.\n');
});
