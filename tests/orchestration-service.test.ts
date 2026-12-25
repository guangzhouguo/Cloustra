import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {OrchestrationService} from '../src/server/orchestration/service.js';
import {OrchestrationStore} from '../src/server/orchestration/store.js';
import * as leadSkill from '../src/server/orchestration/lead-skill.js';
import type {AdapterFactory} from '../src/server/orchestration/runtime.js';
import type {ReconciledTurn,TurnResult} from '../src/server/orchestration/types.js';

const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{vi.restoreAllMocks();for(const close of cleanup.splice(0).reverse())await close();});
function deferred(){
  let resolve!:()=>void;
  const promise=new Promise<void>(done=>{resolve=done;});
  return {promise,resolve};
}
function fixture(options:{workers?:number;gate?:ReturnType<typeof deferred>;unknown?:boolean;offline?:boolean;failFinal?:boolean;failWorkerOnce?:boolean;direct?:boolean;clarify?:boolean;unable?:boolean;failUnableOnce?:boolean;peer?:boolean;failPeerOnce?:boolean;finalGate?:ReturnType<typeof deferred>}={}){
  const directory=mkdtempSync(join(tmpdir(),'orchestration-service-')),dataDir=join(directory,'control'),dbPath=join(dataDir,'orchestration.sqlite');
  let ledger:OrchestrationStore;
  let calls=0,starts=0,closes=0,reconciles=0;
  const results=new Map<string,TurnResult>();
  const interruptions:{threadId:string;turnId:string}[]=[];
  const factory:AdapterFactory=(command,lease)=>{
    let closed=false;
    return {
      start:async()=>{starts++;},
      createThread:async()=>`thread-${command.id}`,
      resumeThread:async()=>{},
      runTurn:async(request,onAccepted)=>{
        calls++;
        const turnId=`turn-${command.id}`;await onAccepted(turnId);
        if(command.kind==='consultation'){
          if(options.failPeerOnce&&command.consultationAttempt===1)return {threadId:request.threadId,turnId,status:'failed',text:null};
          return {threadId:request.threadId,turnId,status:'completed',text:JSON.stringify({consultationId:command.consultationId,decision:'answer',text:'The accepted context establishes CNY.',evidence:'The frozen task and accepted result use CNY.'})};
        }
        if(command.role==='worker'){
          if(options.failWorkerOnce&&command.attempt===1)return {threadId:request.threadId,turnId,status:'failed',text:null};
          if(options.clarify&&command.workerRound===0&&(!options.peer||command.taskId!==ledger.snapshot(lease.runId).tasks[0].id))return {threadId:request.threadId,turnId,status:'completed',text:JSON.stringify({kind:'question',taskId:command.taskId,attempt:command.attempt,answer:null,evidence:null,question:'Which unit applies to this value?'})};
          await options.gate?.promise;
          if(closed)throw Object.assign(new Error('closed'),{code:'RPC_CLOSED'});
          const result:TurnResult={threadId:request.threadId,turnId,status:'completed',text:JSON.stringify({taskId:command.taskId,attempt:command.attempt,answer:'42',evidence:'Independent arithmetic.',...(command.workerProtocol?{kind:'result',question:null}:{})})};
          results.set(command.id,result);
          if(options.unknown)throw Object.assign(new Error('uncertain'),{code:'RPC_TIMEOUT'});
          return result;
        }
        const scope={runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:command.id};
        const snapshot=ledger.snapshot(lease.runId);
        if(snapshot.run.leadPolicy&&!snapshot.run.strategy)ledger.planRun(scope,{requestId:'strategy',mode:options.direct?'direct':'delegated',reason:options.direct?'A single bounded calculation needs no delegation.':'Independent verification adds useful evidence.',acceptance:'Return a checked value.',ownWork:'Recompute and verify the result independently.'});
        if(options.direct){
          ledger.complete(scope,{requestId:'complete',report:'The verified value is 42.',ownContribution:'I computed 17 + 25 and independently checked by subtraction.',acceptedResultIds:[]});
          await options.finalGate?.promise;
          if(closed)throw Object.assign(new Error('closed'),{code:'RPC_CLOSED'});
          return {threadId:request.threadId,turnId,status:'completed',text:JSON.stringify({status:'completed',summary:'Direct result committed.'})};
        }
        if(options.peer){
          const reply=snapshot.peerReplies?.find(value=>!snapshot.peerReviews?.some(review=>review.replyId===value.id));
          if(reply){
            ledger.reviewPeer(scope,{requestId:`adopt_${reply.id}`,consultationId:reply.consultationId,replyId:reply.id,decision:'adopt',text:'I checked the accepted context: use CNY.'});
            return {threadId:request.threadId,turnId,status:'completed',text:JSON.stringify({status:'waiting',summary:'Peer answer checked and adopted.'})};
          }
        }
        const pending=snapshot.clarifications?.find(value=>value.status==='pending');
        if(pending){
          if(options.peer){
            for(const task of snapshot.tasks.filter(value=>value.status==='submitted'))ledger.review(scope,{requestId:`review-${task.id}`,taskId:task.id,resultId:task.resultId!,decision:'accept',reason:'I independently verified peer evidence.'});
            if(!snapshot.peerConsultations?.some(value=>value.questionId===pending.id)){const target=ledger.snapshot(lease.runId).tasks.find(value=>value.status==='accepted')!;ledger.consultPeer(scope,{requestId:`consult_${pending.id}`,questionId:pending.id,targetTaskId:target.id,targetResultId:target.resultId!,reason:'Clarify the accepted unit.'});}
            return {threadId:request.threadId,turnId,status:'completed',text:JSON.stringify({status:'waiting',summary:'Consultation intent is durable.'})};
          }
          ledger.answerQuestion(scope,{requestId:`answer_${pending.id}`,questionId:pending.id,decision:options.unable?'unable':'answer',text:options.unable?'The unit was not provided.':'The supplied unit is CNY.',evidenceResultIds:[]});
          return {threadId:request.threadId,turnId,status:options.failUnableOnce?'failed':'completed',text:JSON.stringify({status:'waiting',summary:'The exact clarification decision is durable.'})};
        }
        const input=snapshot.userInputs?.find(value=>!snapshot.userInputResolutions?.some(resolution=>resolution.inputId===value.id));
        if(input){
          ledger.resolveQuestion(scope,{requestId:`resolve_${input.id}`,questionId:input.questionId,inputId:input.id,decision:'answer',text:'The user supplied CNY.',evidenceResultIds:[]});
          return {threadId:request.threadId,turnId,status:'completed',text:JSON.stringify({status:'waiting',summary:'Input reviewed.'})};
        }
        if(!snapshot.tasks.length){
          for(let i=0;i<(options.workers??(options.peer?2:1));i++)ledger.delegate(scope,{requestId:`delegate-${i}`,taskKey:`task-${i}`,capability:'analysis',instruction:'Compute the supplied value.',acceptance:'Show checked arithmetic.'});
        }else{
          for(const task of snapshot.tasks.filter(task=>task.status==='submitted'))ledger.review(scope,{requestId:`review-${task.id}`,taskId:task.id,resultId:task.resultId!,decision:'accept',reason:'I independently verified the arithmetic.'});
          const accepted=ledger.snapshot(lease.runId).tasks.filter(task=>task.status==='accepted');
          ledger.complete(scope,{requestId:'complete',report:'The verified value is 42.',ownContribution:'I independently recomputed and cross-checked the value.',acceptedResultIds:accepted.map(task=>task.resultId!)});
        }
        return options.failFinal&&snapshot.tasks.length?{threadId:request.threadId,turnId,status:'failed',text:null}
          :{threadId:request.threadId,turnId,status:'completed',text:JSON.stringify({status:snapshot.tasks.length?'completed':'waiting',summary:'Main contribution recorded.'})};
      },
      reconcile:async(_thread,_message,turnId):Promise<ReconciledTurn>=>{
        reconciles++;
        const found=results.get(command.id);
        return found&&(!turnId||found.turnId===turnId)?{kind:'terminal',result:found}:{kind:'not_found'};
      },
      interrupt:async(threadId,turnId)=>{interruptions.push({threadId,turnId});},
      close:async()=>{closed=true;closes++;if(command.role==='worker')options.gate?.resolve();else options.finalGate?.resolve();},
    };
  };
  let service=new OrchestrationService({dataDir,...(options.offline?{}:{adapterFactory:factory})});
  ledger=new OrchestrationStore(dbPath);
  cleanup.push(async()=>{await service.close();ledger.close();rmSync(directory,{recursive:true,force:true});});
  const create=(requestId='create')=>service.create({requestId,objective:'Evaluate and verify a bounded calculation.',parallelWorkers:2});
  return {get service(){return service;},ledger,create,dataDir,dbPath,factory,results,
    reopen:async()=>{await service.close();service=new OrchestrationService({dataDir,adapterFactory:factory});return service;},
    get counts(){return {calls,starts,closes,reconciles};},interruptions,
  };
}

it('creates idle runs atomically and replays HTTP requests without invoking an adapter',()=>{
  const f=fixture(),created=f.create();
  expect(created.run.control).toMatchObject({phase:'idle',active:false,canResume:true});
  expect(f.create().run.id).toBe(created.run.id);
  expect(f.service.list()).toHaveLength(1);
  expect(f.service.list()[0]).not.toHaveProperty('finalReport');
  expect(f.counts.calls).toBe(0);expect(f.counts.starts).toBe(0);
  expect(()=>f.service.create({requestId:'create',objective:'Changed objective',parallelWorkers:2})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
});

it('executes one batch per step and refuses to execute a repeated resume request after restart',async()=>{
  const f=fixture(),id=f.create().run.id;
  f.service.resume(id,{requestId:'step-1',mode:'step'});
  await f.service.waitForIdle();
  const paused=f.service.detail(id);
  expect(paused.run.control).toMatchObject({phase:'paused',active:false,canResume:true});
  expect(paused.tasks[0].status).toBe('queued');
  expect(f.counts.calls).toBe(1);
  await f.reopen();
  f.service.resume(id,{requestId:'step-1',mode:'step'});await f.service.waitForIdle();
  expect(f.counts.calls).toBe(1);
  f.service.resume(id,{requestId:'step-2',mode:'step'});await f.service.waitForIdle();
  expect(f.counts.calls).toBe(2);
  expect(f.service.detail(id).tasks[0].status).toBe('submitted');
});

it('separates human acceptance from main-agent task review with digest and revision checks',async()=>{
  const f=fixture(),id=f.create().run.id;
  f.service.resume(id,{requestId:'run',mode:'continuous'});await f.service.waitForIdle();
  const detail=f.service.detail(id);
  expect(detail.run.control).toMatchObject({phase:'completed',settled:true,canAccept:true});
  expect(detail.run.acceptance).toBeNull();
  expect(detail.events.find(event=>event.type==='task.reviewed')).toMatchObject({decision:'accept',reason:'I independently verified the arithmetic.',resultId:detail.artifacts[0].id});
  const input={requestId:'accept',expectedRevision:0,reportDigest:detail.reportDigest!,decision:'accept' as const,reason:'The final report answers my question.'};
  expect(()=>f.service.accept(id,{...input,reportDigest:'0'.repeat(64)})).toThrow(expect.objectContaining({code:'REPORT_DIGEST_MISMATCH'}));
  const accepted=f.service.accept(id,input);
  expect(accepted.run.acceptance).toMatchObject({revision:1,decision:'accept'});
  expect(f.service.accept(id,input).run.acceptance).toEqual(accepted.run.acceptance);
  expect(()=>f.service.accept(id,{...input,requestId:'stale'})).toThrow(expect.objectContaining({code:'ACCEPTANCE_REVISION_MISMATCH'}));
  const changed=f.service.accept(id,{...input,requestId:'changes',expectedRevision:1,decision:'request_changes',reason:'Please explain rounding in a new task.'});
  expect(changed.run.acceptance).toMatchObject({revision:2,decision:'request_changes'});
  expect(changed.run.status).toBe('completed');expect(changed.tasks[0].status).toBe('accepted');
  expect(changed.artifacts).toEqual(detail.artifacts);
  const serialized=JSON.stringify(detail);
  for(const privateKey of ['threadId','clientMessageId','epoch','diagnosticsDir','codexBin','ToolScope'])expect(serialized).not.toContain(`"${privateKey}"`);
});

it('allows only one active run and pauses gently after the current worker batch',async()=>{
  const gate=deferred(),f=fixture({workers:2,gate}),id=f.create().run.id,other=f.create('other').run.id;
  f.service.resume(id,{requestId:'start',mode:'continuous'});
  await expect.poll(()=>f.counts.calls).toBe(3);
  expect(()=>f.service.resume(other,{requestId:'other-start',mode:'continuous'})).toThrow(expect.objectContaining({code:'SERVICE_BUSY'}));
  f.service.resume(id,{requestId:'start',mode:'continuous'});
  expect(f.counts.calls).toBe(3);
  expect(f.service.pause(id,{requestId:'pause'}).run.control.phase).toBe('pausing');
  gate.resolve();await f.service.waitForIdle();
  const detail=f.service.detail(id);
  expect(detail.run.control).toMatchObject({phase:'paused',active:false,pauseRequested:true});
  expect(detail.tasks.every(task=>task.status==='submitted')).toBe(true);
  expect(f.counts.calls).toBe(3);
  f.service.resume(id,{requestId:'continue',mode:'continuous'});await f.service.waitForIdle();
  expect(f.service.detail(id).run.status).toBe('completed');
});

it('requires explicit reconciliation for unknown commands and never redelivers the lost acknowledgement',async()=>{
  const f=fixture({unknown:true}),id=f.create().run.id;
  f.service.resume(id,{requestId:'start',mode:'continuous'});await f.service.waitForIdle();
  const before=f.service.detail(id);
  expect(before.run.control).toMatchObject({phase:'needs-recovery',canResume:false,canReconcile:true});
  expect(()=>f.service.resume(id,{requestId:'blind-retry',mode:'continuous'})).toThrow(expect.objectContaining({code:'RECONCILIATION_REQUIRED'}));
  const calls=f.counts.calls;
  f.service.resume(id,{requestId:'reconcile',mode:'reconcile'});await f.service.waitForIdle();
  expect(f.counts.calls).toBe(calls);expect(f.counts.reconciles).toBe(1);
  expect(f.service.detail(id).tasks[0].status).toBe('submitted');
  expect(f.service.detail(id).commands).toHaveLength(before.commands.length);
  f.service.resume(id,{requestId:'continue',mode:'continuous'});await f.service.waitForIdle();
  expect(f.service.detail(id).run.status).toBe('completed');
});

it('shows a settled unstarted control request as paused and requires a new explicit request after a crash',async()=>{
  const f=fixture(),id=f.create().run.id;
  f.ledger.requestUiResume(id,{requestId:'crashed-before-start',mode:'continuous'});
  await f.reopen();
  expect(f.service.detail(id).run.control.phase).toBe('paused');
  f.service.resume(id,{requestId:'crashed-before-start',mode:'continuous'});await f.service.waitForIdle();
  expect(f.counts.calls).toBe(0);
  f.service.resume(id,{requestId:'explicit-new-start',mode:'continuous'});await f.service.waitForIdle();
  expect(f.service.detail(id).run.status).toBe('completed');
});

it('closes its active adapters before releasing the service lock and leaves in-flight work recoverable',async()=>{
  const gate=deferred(),f=fixture({gate}),id=f.create().run.id;
  f.service.resume(id,{requestId:'start',mode:'continuous'});
  await expect.poll(()=>f.counts.calls).toBe(2);
  expect(()=>new OrchestrationService({dataDir:f.dataDir,adapterFactory:f.factory})).toThrow(expect.objectContaining({code:'SERVICE_ALREADY_RUNNING'}));
  await f.reopen();
  expect(f.counts.closes).toBeGreaterThanOrEqual(2);
  expect(f.service.detail(id).run.control).toMatchObject({phase:'needs-recovery',active:false,canReconcile:true});
  const calls=f.counts.calls;
  f.service.resume(id,{requestId:'reconcile-missing',mode:'reconcile'});await f.service.waitForIdle();
  expect(f.counts.calls).toBe(calls);
  expect(f.service.detail(id).run.control.phase).toBe('needs-recovery');
});

it('supports an offline console without claiming that model execution is available',()=>{
  const f=fixture({offline:true}),id=f.create().run.id;
  expect(f.service.capabilities()).toMatchObject({enabled:true,available:false,localOnly:true});
  expect(f.service.detail(id).run.control.canResume).toBe(false);
  expect(()=>f.service.resume(id,{requestId:'no-executor',mode:'continuous'})).toThrow(expect.objectContaining({code:'EXECUTOR_UNAVAILABLE'}));
  expect(f.counts.calls).toBe(0);
});

it('shows a published report with a failed final command as blocked and refuses human acceptance',async()=>{
  const f=fixture({failFinal:true}),id=f.create().run.id;
  f.service.resume(id,{requestId:'start',mode:'continuous'});await f.service.waitForIdle();
  const detail=f.service.detail(id);
  expect(detail.run.status).toBe('completed');
  expect(detail.run.finalReport).toBe('The verified value is 42.');
  expect(detail.run.control).toMatchObject({phase:'blocked',settled:true,canAccept:false,lastError:'TURN_FAILED'});
  expect(()=>f.service.accept(id,{requestId:'accept',expectedRevision:0,reportDigest:detail.reportDigest!,decision:'accept',reason:'Looks complete'}))
    .toThrow(expect.objectContaining({code:'REPORT_EXECUTION_FAILED'}));
});

it.each([false,true])('projects settled terminal evidence after a crash before UI intent cleanup (failed=%s)',async failFinal=>{
  const f=fixture({failFinal}),id=f.create().run.id;
  f.service.resume(id,{requestId:'start',mode:'continuous'});await f.service.waitForIdle();
  const before=f.service.detail(id),calls=f.counts.calls;
  await f.service.close();
  // Simulate the durable boundary after command completion and before
  // finishUiExecution. No business state, output or artifact is changed.
  const raw=new DatabaseSync(f.dbPath);
  try{raw.prepare("UPDATE ui_controls SET body=json_set(body,'$.intent','running','$.activeRequestId','start','$.lastError',NULL) WHERE run_id=?").run(id);}
  finally{raw.close();}
  await f.reopen();
  const restored=f.service.detail(id);
  expect(restored.run.control).toMatchObject({phase:failFinal?'blocked':'completed',active:false,settled:true,canResume:false,canReconcile:false,canAccept:!failFinal});
  expect(restored.reportDigest).toBe(before.reportDigest);expect(restored.artifacts).toEqual(before.artifacts);
  expect(f.counts.calls).toBe(calls);
  if(!failFinal){
    const accepted=f.service.accept(id,{requestId:'human-accept',expectedRevision:0,reportDigest:restored.reportDigest!,decision:'accept',reason:'Verified the recovered report.'});
    expect(accepted.run.control.phase).toBe('completed');
  }
});

it('keeps a settled cancelled run cancelled after a crash before UI intent cleanup',async()=>{
  const f=fixture(),id=f.create().run.id;
  f.ledger.requestUiResume(id,{requestId:'start',mode:'continuous'});
  const lease=f.ledger.acquireLease(id,'fixture-controller',1000);
  f.ledger.cancelRun(lease);f.ledger.releaseLease(lease);
  await f.reopen();
  expect(f.service.detail(id).run.control).toMatchObject({phase:'cancelled',active:false,settled:true,canResume:false,canReconcile:false,canAccept:false});
  expect(f.counts.calls).toBe(0);
});

it('keeps a definite command failure blocked after a crash before UI intent cleanup',async()=>{
  const f=fixture(),id=f.create().run.id;
  f.ledger.requestUiResume(id,{requestId:'start',mode:'continuous'});
  const lease=f.ledger.acquireLease(id,'fixture-controller',1000);
  const [command]=f.ledger.schedule(lease,[],[{dedupeKey:'main-failed',role:'main',input:'Prepare the task.'}]);
  f.ledger.claimCommand(lease,command.id);
  f.ledger.finishCommand(lease,command.id,{status:'failed',text:null});
  f.ledger.releaseLease(lease);
  await f.reopen();
  expect(f.service.detail(id).run.control).toMatchObject({
    phase:'blocked',active:false,settled:true,canResume:false,canReconcile:false,canAccept:false,lastError:'MAIN_TURN_FAILED',
  });
  expect(f.counts.calls).toBe(0);
});

it('checks missing and non-executable configured binaries without starting them',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'orchestration-executable-'));
  const notExecutable=join(directory,'not-executable');
  writeFileSync(notExecutable,'fixture',{mode:0o600});
  const services=[new OrchestrationService({dataDir:join(directory,'missing-data'),codexBin:join(directory,'missing')}),
    new OrchestrationService({dataDir:join(directory,'file-data'),codexBin:notExecutable})];
  cleanup.push(async()=>{for(const service of services)await service.close();rmSync(directory,{recursive:true,force:true});});
  for(const service of services)expect(service.capabilities()).toMatchObject({enabled:true,available:false});
});

it('prepares an idempotent worker retry without execution and accepts the successful replacement',async()=>{
  const f=fixture({failWorkerOnce:true}),id=f.create().run.id;
  f.service.resume(id,{requestId:'initial',mode:'continuous'});await f.service.waitForIdle();
  const failed=f.service.detail(id),source=failed.commands.find(command=>command.role==='worker')!;
  expect(source.recovery).toMatchObject({kind:'failed',retryable:true,remainingAttempts:1});
  const calls=f.counts.calls,input={requestId:'retry',commandId:source.id,reason:'Retry the definitively failed calculation.'};
  const prepared=f.service.retry(id,input);
  expect(prepared.run.control).toMatchObject({phase:'paused',active:false,canResume:true,canAccept:false});
  expect(prepared.commands.find(command=>command.id===source.id)?.recovery).toMatchObject({kind:'retry_queued',retryable:false});
  expect(f.service.retry(id,input)).toEqual(prepared);expect(f.counts.calls).toBe(calls);
  expect(()=>f.service.retry(id,{...input,reason:'Changed request.'})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
  await f.reopen();expect(f.service.retry(id,input).commands).toHaveLength(prepared.commands.length);
  expect(f.counts.calls).toBe(calls);
  f.service.resume(id,{requestId:'continue',mode:'continuous'});await f.service.waitForIdle();
  const completed=f.service.detail(id);
  expect(completed.run.control).toMatchObject({phase:'completed',canAccept:true,lastError:null});
  expect(completed.commands.find(command=>command.id===source.id)?.recovery).toMatchObject({kind:'resolved',retryable:false});
  expect(completed.tasks[0].attempt).toBe(2);
  const accepted=f.service.accept(id,{requestId:'human',expectedRevision:0,reportDigest:completed.reportDigest!,decision:'accept',reason:'The retry is verified.'});
  expect(accepted.run.acceptance?.decision).toBe('accept');
});

it('creates adaptive runs and completes a direct strategy with no worker or delegated artifact',async()=>{
  const f=fixture({direct:true}),created=f.create(),id=created.run.id;
  const capabilities=f.service.capabilities();
  expect(capabilities.coordination?.strategy).toBe(true);
  expect(created.run.leadPolicy).toEqual(capabilities.coordination?.skill);
  expect(created.run.strategy).toBeUndefined();
  expect(capabilities.coordination?.skill).not.toHaveProperty('content');
  f.service.resume(id,{requestId:'run-direct',mode:'continuous'});await f.service.waitForIdle();
  const result=f.service.detail(id);
  expect(result.run.strategy).toMatchObject({mode:'direct',reason:'A single bounded calculation needs no delegation.'});
  expect(result.run.control).toMatchObject({phase:'completed',canAccept:true,settled:true});
  expect(result.commands).toHaveLength(1);expect(result.commands[0].role).toBe('main');expect(result.tasks).toEqual([]);expect(result.artifacts).toEqual([]);
  expect(f.counts.calls).toBe(1);expect(f.service.list()[0].strategy).toEqual(result.run.strategy);
  f.service.accept(id,{requestId:'accept-direct',expectedRevision:0,reportDigest:result.reportDigest!,decision:'accept',reason:'The independent calculation is correct.'});
  await f.reopen();expect(f.service.detail(id).run.acceptance?.decision).toBe('accept');
  expect(f.service.detail(id).run.strategy).toEqual(result.run.strategy);expect(f.counts.calls).toBe(1);
});

it('keeps completed reports readable and acceptable when the packaged lead skill is unavailable',async()=>{
  const f=fixture({direct:true}),id=f.create().run.id;
  f.service.resume(id,{requestId:'complete-before-policy-loss',mode:'continuous'});await f.service.waitForIdle();
  const before=f.service.detail(id),calls=f.counts.calls;
  vi.spyOn(leadSkill,'loadLeadSkill').mockImplementation(()=>{throw Object.assign(new Error('private asset path'),{code:'LEAD_SKILL_MISSING'});});
  const capability=f.service.capabilities();
  expect(capability).toMatchObject({enabled:true,available:false,reason:'主 Agent 协作规则暂时不可用；可查看、取消和验收。'});
  expect(capability.coordination).toBeUndefined();expect(JSON.stringify(capability)).not.toContain('private asset path');
  expect(f.service.list()[0].strategy).toEqual(before.run.strategy);
  const readable=f.service.detail(id);
  expect(readable.run.control).toMatchObject({phase:'completed',canAccept:true,canResume:false,canReconcile:false});
  expect(readable.run.finalReport).toBe(before.run.finalReport);expect(readable.reportDigest).toBe(before.reportDigest);
  const accepted=f.service.accept(id,{requestId:'accept-without-policy-asset',expectedRevision:0,reportDigest:before.reportDigest!,decision:'accept',reason:'The persisted result remains independently verifiable.'});
  expect(accepted.run.acceptance?.decision).toBe('accept');expect(accepted.reportDigest).toBe(before.reportDigest);
  expect(()=>f.create('new-without-policy-asset')).toThrow(expect.objectContaining({code:'LEAD_SKILL_MISSING'}));
  expect(f.service.list()).toHaveLength(1);expect(f.counts.calls).toBe(calls);
});

it('projects an interactive question across an idle restart and preserves its answered continuation evidence',async()=>{
  const f=fixture({clarify:true}),id=f.create().run.id;
  expect(f.service.capabilities()).toMatchObject({clarifications:{supported:true,maxQuestionsPerTask:2},coordination:{skill:{version:4}}});
  f.service.resume(id,{requestId:'delegate',mode:'step'});await f.service.waitForIdle();
  f.service.resume(id,{requestId:'question',mode:'step'});await f.service.waitForIdle();
  const waiting=f.service.detail(id),question=waiting.clarifications![0],calls=f.counts.calls;
  expect(waiting.run.interaction).toEqual({version:1,maxQuestionsPerTask:2});
  expect(waiting.run.control).toMatchObject({phase:'paused',active:false,canResume:true,canAccept:false});
  expect(waiting.tasks[0]).toMatchObject({status:'queued',workerRound:0});expect(waiting.artifacts).toEqual([]);
  expect(question).toMatchObject({status:'pending',workerRound:0,attempt:1,reply:null});expect(question).not.toHaveProperty('runId');
  await f.reopen();expect(f.service.detail(id).clarifications).toEqual(waiting.clarifications);expect(f.counts.calls).toBe(calls);
  f.service.resume(id,{requestId:'continue',mode:'continuous'});await f.service.waitForIdle();
  const done=f.service.detail(id),reply=done.clarifications![0];
  expect(done.run.control).toMatchObject({phase:'completed',canAccept:true});expect(reply).toMatchObject({status:'answered',reply:{decision:'answer'}});
  expect(done.tasks[0]).toMatchObject({attempt:1,workerRound:1,status:'accepted'});
  expect(done.artifacts[0]).toMatchObject({workerRound:1,clarificationBindings:[{questionId:question.id,sha256:reply.sha256}]});
  expect(done.commands.filter(command=>command.role==='worker').map(command=>command.workerRound)).toEqual([0,1]);
});

it('presents new unavailable clarification as waiting for user input without automatic execution',async()=>{
  const f=fixture({clarify:true,unable:true}),id=f.create().run.id;
  f.service.resume(id,{requestId:'run',mode:'continuous'});await f.service.waitForIdle();
  const detail=f.service.detail(id),calls=f.counts.calls;
  expect(detail.run.control).toMatchObject({phase:'waiting-input',canResume:false,canReconcile:false,canAccept:false,lastError:null});
  expect(detail.clarifications![0]).toMatchObject({status:'unresolved',reply:{decision:'unable',text:'The unit was not provided.'}});
  expect(detail.artifacts).toEqual([]);expect(detail.reportDigest).toBeNull();
  await f.reopen();expect(f.service.detail(id).clarifications).toEqual(detail.clarifications);expect(f.counts.calls).toBe(calls);
});

it('persists user input without running, reopens it for review, and binds final acceptance to the complete input history',async()=>{
  const f=fixture({clarify:true,unable:true}),id=f.create().run.id;
  f.service.resume(id,{requestId:'initial',mode:'continuous'});await f.service.waitForIdle();
  const waiting=f.service.detail(id),q=waiting.clarifications![0],calls=f.counts.calls;
  expect(waiting.run.userInputPolicy).toEqual({version:1,maxSubmissionsPerQuestion:2});
  expect(f.service.capabilities().userInput).toEqual({supported:true,maxSubmissionsPerQuestion:2});
  expect(waiting.userInputControls![q.id]).toEqual({canSubmit:true,remainingSubmissions:2,reasonCode:null});
  expect(()=>f.service.resume(id,{requestId:'no-input',mode:'continuous'})).toThrow(expect.objectContaining({code:'USER_INPUT_REQUIRED'}));
  const input={requestId:'supplement',questionId:q.id,expectedSubmissionCount:0,text:'The unit is CNY.'};
  const saved=f.service.submitInput(id,input);expect(saved.run.control).toMatchObject({phase:'paused',canResume:true});
  expect(saved.commands).toEqual(waiting.commands);expect(saved.userInputs).toHaveLength(1);expect(saved.userInputs![0]).not.toHaveProperty('runId');expect(f.counts.calls).toBe(calls);
  await f.reopen();expect(f.service.submitInput(id,input).userInputs).toEqual(saved.userInputs);expect(f.counts.calls).toBe(calls);
  f.service.resume(id,{requestId:'review-input',mode:'step'});await f.service.waitForIdle();
  const reviewed=f.service.detail(id);expect(reviewed.userInputResolutions).toHaveLength(1);expect(reviewed.clarifications![0]).toEqual(q);expect(reviewed.tasks[0].workerRound).toBe(1);
  expect(reviewed.userInputResolutions![0]).not.toHaveProperty('runId');expect(reviewed.userInputControls![q.id].canSubmit).toBe(false);
  await f.reopen();f.service.resume(id,{requestId:'continue',mode:'continuous'});await f.service.waitForIdle();
  const done=f.service.detail(id);expect(done.run.control).toMatchObject({phase:'completed',canAccept:true});
  expect(done.artifacts[0].clarificationBindings).toEqual([{questionId:q.id,sha256:done.userInputResolutions![0].sha256}]);
  expect(f.service.accept(id,{requestId:'human',expectedRevision:0,reportDigest:done.reportDigest!,decision:'accept',reason:'Verified user-provided unit and computation.'}).run.acceptance?.decision).toBe('accept');
});

it('allows an explicit queued main retry to settle before waiting for user input again',async()=>{
  const f=fixture({clarify:true,unable:true,failUnableOnce:true}),id=f.create().run.id;
  f.service.resume(id,{requestId:'initial',mode:'continuous'});await f.service.waitForIdle();
  const blocked=f.service.detail(id),source=blocked.commands.find(value=>value.status==='failed')!;
  expect(blocked.run.control.phase).toBe('blocked');expect(blocked.userInputControls![blocked.clarifications![0].id].canSubmit).toBe(false);
  const queued=f.service.retry(id,{requestId:'retry-main',commandId:source.id,reason:'Settle the known failed main turn.'});
  expect(queued.run.control).toMatchObject({phase:'paused',canResume:true});
  // This fixture has no new tool work in the retry. Complete it directly to
  // exercise the service projection without inventing a new user response.
  const lease=f.ledger.acquireLease(id,'retry-controller',10000),command=f.ledger.claimCommand(lease)!;
  f.ledger.bindThread(lease,command.id,command.threadId!);f.ledger.beginSubmission(lease,command.id);f.ledger.ackCommand(lease,command.id,'retry-turn');
  f.ledger.finishCommand(lease,command.id,{status:'completed',text:'The original unable remains durable.'});f.ledger.releaseLease(lease);
  expect(f.service.detail(id).run.control).toMatchObject({phase:'waiting-input',canResume:false});
});

it('projects independently reviewed peer evidence without exposing frozen private context or altering the target artifact',async()=>{
  const f=fixture({peer:true,clarify:true}),id=f.create().run.id;
  expect(f.service.capabilities().peer).toEqual({supported:true,maxConsultationsPerRun:2,maxConsultationsPerQuestion:1,maxAttemptsPerConsultation:2});
  f.service.resume(id,{requestId:'run-peer',mode:'continuous'});await f.service.waitForIdle();
  const detail=f.service.detail(id);expect(detail.run.control).toMatchObject({phase:'completed',canAccept:true});
  expect(detail.run.peerPolicy).toEqual({version:1,maxConsultationsPerRun:2,maxConsultationsPerQuestion:1,maxAttemptsPerConsultation:2});
  expect(detail.peerConsultations).toHaveLength(1);expect(detail.peerReplies).toHaveLength(1);expect(detail.peerReviews).toHaveLength(1);
  expect(detail.peerConsultations![0]).not.toHaveProperty('context');expect(detail.peerConsultations![0]).not.toHaveProperty('runId');expect(detail.peerReplies![0]).not.toHaveProperty('terminalHash');
  const request=detail.peerConsultations![0],reply=detail.peerReplies![0],review=detail.peerReviews![0],command=detail.commands.find(value=>value.kind==='consultation')!;
  expect(command).toMatchObject({role:'worker',taskId:request.targetTaskId,attempt:1,consultationAttempt:1,consultationId:request.id,status:'completed'});
  expect(detail.tasks.find(value=>value.id===request.targetTaskId)).toMatchObject({status:'accepted',attempt:1,workerRound:0});expect(detail.artifacts.filter(value=>value.taskId===request.targetTaskId)).toHaveLength(1);
  expect(detail.clarifications![0].reply?.peerBindings).toEqual([{consultationId:request.id,replyId:reply.id,reviewId:review.id,sha256:review.sha256}]);
  await f.reopen();expect(f.service.detail(id).reportDigest).toBe(detail.reportDigest);
  expect(f.service.accept(id,{requestId:'human-peer',expectedRevision:0,reportDigest:detail.reportDigest!,decision:'accept',reason:'Reviewed the consultation and independent main adoption.'}).run.acceptance?.decision).toBe('accept');
});

it('presents a failed consultation as independently retryable while preserving the accepted target task',async()=>{
  const f=fixture({peer:true,clarify:true,failPeerOnce:true}),id=f.create().run.id;
  f.service.resume(id,{requestId:'run-peer',mode:'continuous'});await f.service.waitForIdle();
  const failed=f.service.detail(id),peer=failed.commands.find(value=>value.kind==='consultation')!,target=failed.tasks.find(value=>value.id===peer.taskId)!;
  expect(failed.run.control).toMatchObject({phase:'blocked',canAccept:false});expect(peer.recovery).toMatchObject({retryable:true,remainingAttempts:1});expect(target.status).toBe('accepted');
  const queued=f.service.retry(id,{requestId:'peer-retry',commandId:peer.id,reason:'Retry the confirmed failed consultation.'});expect(queued.run.control).toMatchObject({phase:'paused',canResume:true});
  f.service.resume(id,{requestId:'continue-peer',mode:'continuous'});await f.service.waitForIdle();
  const done=f.service.detail(id);expect(done.run.control).toMatchObject({phase:'completed',canAccept:true});expect(done.tasks.find(value=>value.id===peer.taskId)).toEqual(target);
  expect(done.commands.filter(value=>value.kind==='consultation').map(value=>value.consultationAttempt)).toEqual([1,2]);expect(done.peerReplies).toHaveLength(1);expect(done.peerReviews).toHaveLength(1);
});


it('persists cancellation without an executor and never starts from replay or reload',async()=>{
  const f=fixture({offline:true}),id=f.create().run.id;
  expect(f.service.capabilities().cancellation).toEqual({supported:true,interrupt:true});
  expect(f.service.detail(id).run.control.canCancel).toBe(true);
  const body={requestId:'cancel-idle',reason:'This task is no longer needed.'};
  const cancelled=f.service.cancel(id,body);
  expect(cancelled.run).toMatchObject({status:'cancelled',cancellation:{reason:body.reason},control:{phase:'cancelled',settled:true,canCancel:false,canResume:false,canAccept:false}});
  expect(cancelled.run.cancellation).not.toHaveProperty('requestId');
  expect(cancelled.run.cancellation).not.toHaveProperty('runId');
  await f.reopen();
  expect(f.service.cancel(id,body).run.cancellation).toEqual(cancelled.run.cancellation);
  expect(f.counts.calls).toBe(0);expect(f.counts.starts).toBe(0);
  expect(f.ledger.snapshot(id).events.filter(e=>e.type==='run.cancelled')).toHaveLength(1);
  expect(()=>f.service.cancel(id,{...body,reason:'Changed'})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
});

it('cancels a same-tick resume before any adapter or model starts',async()=>{
  const f=fixture(),id=f.create().run.id;
  f.service.resume(id,{requestId:'start',mode:'continuous'});
  f.service.cancel(id,{requestId:'cancel',reason:'Stop before execution.'});
  await f.service.waitForIdle();
  expect(f.counts.starts).toBe(0);expect(f.counts.calls).toBe(0);
  expect(f.service.detail(id).run.control).toMatchObject({phase:'cancelled',settled:true,canAccept:false,canResume:false});
});

it('interrupts exact parallel turns after durable cancellation and quarantines late terminal results after restart',async()=>{
  const gate=deferred(),f=fixture({workers:2,gate}),id=f.create().run.id;
  f.service.resume(id,{requestId:'start',mode:'continuous'});
  await expect.poll(()=>f.ledger.snapshot(id).commands.filter(c=>c.role==='worker'&&c.status==='acked').length).toBe(2);
  const before=f.ledger.snapshot(id),workers=before.commands.filter(c=>c.role==='worker');
  const body={requestId:'cancel',reason:'Stop these workers permanently.'};
  expect(f.service.cancel(id,body).run.control.phase).toBe('cancelling');
  f.service.cancel(id,body);
  await f.service.waitForIdle();
  expect(f.interruptions).toHaveLength(2);
  expect(f.interruptions).toEqual(expect.arrayContaining(workers.map(c=>({threadId:c.threadId,turnId:c.turnId}))));
  const uncertain=f.service.detail(id);
  expect(uncertain.run).toMatchObject({status:'cancelled',control:{phase:'needs-recovery',settled:false,canReconcile:true,canResume:false,canAccept:false}});
  expect(uncertain.artifacts).toEqual([]);expect(uncertain.tasks.every(t=>t.status==='cancelled')).toBe(true);
  for(const command of workers)f.results.set(command.id,{threadId:command.threadId!,turnId:command.turnId!,status:'completed',text:'Late malformed business text is audit evidence only.'});
  await f.reopen();
  expect(()=>f.service.resume(id,{requestId:'start',mode:'continuous'})).toThrow(expect.objectContaining({code:'RUN_NOT_RUNNING'}));
  expect(()=>f.service.retry(id,{requestId:'retry',commandId:workers[0].id,reason:'No retry after cancel.'})).toThrow(expect.objectContaining({code:'RUN_NOT_RUNNING'}));
  f.service.resume(id,{requestId:'reconcile',mode:'reconcile'});await f.service.waitForIdle();
  const final=f.service.detail(id);
  expect(final.run.control).toMatchObject({phase:'cancelled',settled:true,canReconcile:false,canAccept:false});
  expect(final.commands).toHaveLength(3);expect(final.commands.every(c=>c.status==='completed')).toBe(true);
  expect(final.artifacts).toEqual([]);expect(final.clarifications).toEqual([]);expect(final.peerReplies).toEqual([]);
  expect(f.counts.calls).toBe(3);expect(f.interruptions).toHaveLength(2);
  expect(final.run.cancellation).toEqual(uncertain.run.cancellation);
});

it('allows cancelling a committed report before the final main settles but preserves it as unaccepted history',async()=>{
  const gate=deferred(),f=fixture({direct:true,finalGate:gate}),id=f.create().run.id;
  f.service.resume(id,{requestId:'start',mode:'continuous'});
  await expect.poll(()=>f.service.detail(id).run.status).toBe('completed');
  const before=f.service.detail(id);
  expect(before.run.control).toMatchObject({settled:false,canCancel:true,canAccept:false});
  f.service.cancel(id,{requestId:'cancel',reason:'Stop before final confirmation.'});
  await f.service.waitForIdle();
  const after=f.service.detail(id);
  expect(after.run.status).toBe('cancelled');expect(after.run.finalReport).toBe(before.run.finalReport);
  expect(after.reportDigest).toBeNull();expect(after.run.control.canAccept).toBe(false);
  expect(()=>f.service.accept(id,{requestId:'accept',expectedRevision:0,reportDigest:before.reportDigest!,decision:'accept',reason:'Cannot accept cancelled history.'})).toThrow(expect.objectContaining({code:'RUN_NOT_RUNNING'}));
});

it('refuses cancelling a fully settled completed result and does not interrupt another run',async()=>{
  const f=fixture({direct:true}),id=f.create().run.id,other=f.create('other').run.id;
  f.service.resume(id,{requestId:'start',mode:'continuous'});
  f.service.cancel(other,{requestId:'cancel-other',reason:'Only cancel the idle second run.'});
  await f.service.waitForIdle();
  expect(f.service.detail(id).run.status).toBe('completed');expect(f.interruptions).toEqual([]);
  expect(f.service.detail(id).run.control.canCancel).toBe(false);
  expect(()=>f.service.cancel(id,{requestId:'too-late',reason:'Already complete.'})).toThrow(expect.objectContaining({code:'RUN_ALREADY_SETTLED'}));
});


it('allows abandoning a committed report whose final execution failed',async()=>{
  const f=fixture({failFinal:true}),id=f.create().run.id;
  f.service.resume(id,{requestId:'start-failed-report',mode:'continuous'});
  await f.service.waitForIdle();
  const before=f.service.detail(id);
  expect(before.run.status).toBe('completed');
  expect(before.run.control).toMatchObject({phase:'blocked',settled:true,canCancel:true,canAccept:false});
  const after=f.service.cancel(id,{requestId:'abandon-failed-report',reason:'Abandon the failed final execution.'});
  expect(after.run.status).toBe('cancelled');
  expect(after.run.finalReport).toBe(before.run.finalReport);
  expect(after.commands).toEqual(before.commands);
  expect(after.tasks).toEqual(before.tasks);
  expect(after.run.control).toMatchObject({settled:true,canCancel:false,canAccept:false,canResume:false});
});
