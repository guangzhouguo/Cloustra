import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {OrchestrationStore,finalReportDigest,unresolvedFailures} from '../src/server/orchestration/store.js';
import type {CommandRecord,Lease,RunLimits,ToolScope} from '../src/server/orchestration/types.js';

const cleanups:(()=>void)[]=[];
afterEach(()=>{for(const close of cleanups.splice(0).reverse())close();});
function fixture(limits:Partial<RunLimits>={}){
  const directory=mkdtempSync(join(tmpdir(),'orchestration-p4-store-')),filename=join(directory,'control.sqlite');
  let now=1000,store=new OrchestrationStore(filename,{now:()=>now});
  cleanups.push(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const run=store.createRun({objective:'Verify durable recovery.',limits});
  let lease=store.acquireLease(run.id,'first',1000);
  const snapshot=()=>store.snapshot(run.id);
  const scope=(command:CommandRecord):ToolScope=>({runId:run.id,owner:lease.owner,epoch:lease.epoch,commandId:command.id});
  const claim=(command:CommandRecord,submit=true)=>{
    store.claimCommand(lease,command.id);store.bindThread(lease,command.id,command.threadId??`thread-${command.id}`);
    if(submit){store.beginSubmission(lease,command.id);store.ackCommand(lease,command.id,`turn-${command.id}`);}
    return snapshot().commands.find(value=>value.id===command.id)!;
  };
  const main=()=>claim(store.schedule(lease,[],[{dedupeKey:`main:${snapshot().run.mainTurns+1}`,role:'main',input:'Plan.'}])[0]);
  const delegate=(command:CommandRecord,key='task')=>store.delegate(scope(command),{requestId:`delegate-${key}`,taskKey:key,capability:'analysis',instruction:'Compute 2 + 2.',acceptance:'Show the calculation.'});
  const workers=(count=1)=>{
    const plan=main(),tasks=Array.from({length:count},(_,index)=>delegate(plan,`task-${index}`));
    store.finishCommand(lease,plan.id,{status:'completed',text:'Plan committed.'});
    return store.schedule(lease,[],tasks.map(task=>({dedupeKey:`worker:${task.id}:1`,role:'worker' as const,taskId:task.id,input:'Calculate.'}))).map(command=>claim(command));
  };
  return {filename,run,snapshot,scope,claim,main,delegate,workers,
    get store(){return store;},get lease(){return lease;},
    release:()=>store.releaseLease(lease),
    acquire:()=>{now+=1001;lease=store.acquireLease(run.id,`owner-${now}`,1000);return lease;},
    reopen:()=>{store.close();store=new OrchestrationStore(filename,{now:()=>now});return store;},
    advance:()=>{now+=1001;},
  };
}
const retry=(f:ReturnType<typeof fixture>,source:CommandRecord,requestId='retry')=>f.store.requestUiRetry(f.run.id,{requestId,commandId:source.id,reason:'Repeat the known failed work.'});

it('fences the exact submission boundary and recovers a claimed but never submitted command',()=>{
  const f=fixture(),[queued]=f.store.schedule(f.lease,[],[{dedupeKey:'main:1',role:'main',input:'Prepare.'}]);
  f.store.claimCommand(f.lease,queued.id);
  expect(()=>f.store.beginSubmission(f.lease,queued.id)).toThrow(expect.objectContaining({code:'SUBMISSION_NOT_ALLOWED'}));
  const old=f.lease;f.acquire();
  expect(()=>f.store.beginSubmission(old,queued.id)).toThrow(expect.objectContaining({code:'STALE_LEASE'}));
  const failed=f.store.recoverNotSubmitted(f.lease,queued.id);
  expect(failed).toMatchObject({status:'failed',errorCode:'NOT_SUBMITTED',submissionState:'not_started'});
  expect(f.store.recoverNotSubmitted(f.lease,queued.id)).toEqual(failed);
  expect(f.snapshot().run).toMatchObject({status:'blocked',blockedReason:'NOT_SUBMITTED'});
  f.release();expect(f.store.recovery(f.run.id)[queued.id]).toMatchObject({kind:'not_submitted',retryable:true});
});

it('does not classify a marked or acknowledged submission as safely unsent',()=>{
  const f=fixture(),command=f.main();
  expect(()=>f.store.beginSubmission(f.lease,command.id)).toThrow(expect.objectContaining({code:'SUBMISSION_NOT_ALLOWED'}));
  expect(()=>f.store.recoverNotSubmitted(f.lease,command.id)).toThrow(expect.objectContaining({code:'SUBMISSION_UNCERTAIN'}));
  f.store.markUnknown(f.lease,command.id,'RPC_TIMEOUT');f.release();
  expect(f.store.recovery(f.run.id)[command.id]).toMatchObject({kind:'unknown',retryable:false});
  expect(()=>retry(f,command)).toThrow(expect.objectContaining({code:'RECONCILIATION_REQUIRED'}));
  f.acquire();f.store.markUnknown(f.lease,command.id,'RECONCILIATION_RUNNING');
  f.store.markUnknown(f.lease,command.id,'RECONCILIATION_NOT_FOUND');
  const state=f.snapshot();
  expect(state.commands[0].errorCode).toBe('RECONCILIATION_NOT_FOUND');
  expect(state.events.find(event=>event.type==='command.unknown')?.payload.code).toBe('RPC_TIMEOUT');
  expect(state.events.filter(event=>event.type==='command.recovery_checked').map(event=>event.payload.code)).toEqual(['RECONCILIATION_RUNNING','RECONCILIATION_NOT_FOUND']);
});

it('records an exact pre-submission failure and terminal validation failure atomically',()=>{
  const f=fixture(),[command]=f.store.schedule(f.lease,[],[{dedupeKey:'main:1',role:'main',input:'Prepare.'}]);
  f.store.claimCommand(f.lease,command.id);
  expect(f.store.failBeforeSubmission(f.lease,command.id,'EXECUTOR_UNAVAILABLE').errorCode).toBe('EXECUTOR_UNAVAILABLE');
  expect(f.snapshot().run.blockedReason).toBe('EXECUTOR_UNAVAILABLE');
  expect(f.store.recovery(f.run.id)[command.id]).toMatchObject({kind:'not_submitted',reasonCode:'EXECUTOR_UNAVAILABLE'});
  f.release();retry(f,command);f.acquire();
  const next=f.claim(f.snapshot().commands.find(value=>value.status==='queued')!);
  const result={status:'completed' as const,text:'Malformed agent result, retained as evidence.'};
  f.store.finishCommand(f.lease,next.id,result,{validationError:'INVALID_AGENT_RESULT'});
  expect(f.snapshot().commands.find(value=>value.id===next.id)).toMatchObject({status:'failed',output:result.text,errorCode:'INVALID_AGENT_RESULT'});
  expect(f.snapshot().run.blockedReason).toBe('INVALID_AGENT_RESULT');
  f.store.finishCommand(f.lease,next.id,result,{validationError:'INVALID_AGENT_RESULT'});
  expect(()=>f.store.finishCommand(f.lease,next.id,result)).toThrow(expect.objectContaining({code:'RESULT_CONFLICT'}));
  const raw=new DatabaseSync(f.filename);
  try{expect(raw.prepare('SELECT terminal_hash FROM commands WHERE id=?').get(next.id)?.terminal_hash).toBe(createHash('sha256').update(JSON.stringify(result)).digest('hex'));}finally{raw.close();}
});

it('creates one immutable retry lineage, consumes worker attempts, and preserves the contract',()=>{
  const f=fixture(),[source]=f.workers();
  f.store.finishCommand(f.lease,source.id,{status:'interrupted',text:null});
  expect(()=>retry(f,source)).toThrow(expect.objectContaining({code:'LEASE_BUSY'}));f.release();
  expect(retry(f,source).replayed).toBe(false);
  const first=f.snapshot(),replacement=first.commands.find(command=>command.retryOf===source.id)!;
  expect(replacement).toMatchObject({status:'queued',attempt:2,taskRevision:source.taskRevision,dependencyBindings:source.dependencyBindings,submissionState:'not_started'});
  expect(replacement.clientMessageId).not.toBe(source.clientMessageId);expect(replacement.input).toContain('"attempt":2');
  expect(first.tasks[0]).toMatchObject({attempt:2,revision:1,status:'queued'});expect(first.run.status).toBe('running');
  expect(first.commands.find(command=>command.id===source.id)).toMatchObject({status:'failed',errorCode:'TURN_INTERRUPTED',supersededBy:replacement.id});
  expect(f.store.uiState(f.run.id).control.intent).toBe('paused');
  expect(retry(f,source).replayed).toBe(true);expect(f.snapshot()).toEqual(first);
  expect(()=>f.store.requestUiRetry(f.run.id,{requestId:'retry',commandId:source.id,reason:'Different'})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
  expect(()=>retry(f,source,'new-id')).toThrow(expect.objectContaining({code:'RETRY_NOT_ALLOWED'}));
  f.reopen();expect(retry(f,source).replayed).toBe(true);f.acquire();f.claim(replacement);
  f.store.finishCommand(f.lease,replacement.id,{status:'failed',text:null});f.release();
  expect(()=>retry(f,replacement,'third-attempt')).toThrow(expect.objectContaining({code:'ATTEMPT_LIMIT'}));
  expect(f.store.recovery(f.run.id)[replacement.id]).toMatchObject({retryable:false,remainingAttempts:0});
});

it('retains all partial main side effects and spends a fresh main turn on continuation',()=>{
  const f=fixture({maxMainTurns:2}),source=f.main(),task=f.delegate(source);
  f.store.finishCommand(f.lease,source.id,{status:'failed',text:null});f.release();retry(f,source);
  const state=f.snapshot(),next=state.commands.find(command=>command.retryOf===source.id)!;
  expect(state.run.mainTurns).toBe(2);expect(state.tasks).toEqual([task]);
  expect(next.input).toContain(task.id);expect(next.input).toContain('Previously committed tool operations');expect(next.input).not.toBe(source.input);
  f.acquire();f.claim(next);expect(f.delegate(next)).toEqual(task);
  expect(f.snapshot().tasks).toEqual([task]);
  f.store.finishCommand(f.lease,next.id,{status:'failed',text:null});f.release();
  expect(()=>retry(f,next,'out-of-budget')).toThrow(expect.objectContaining({code:'MAIN_TURN_LIMIT'}));
});

it('keeps a second failed worker blocked until both replacements are prepared',()=>{
  const f=fixture(),[a,b]=f.workers(2);
  for(const source of [a,b])f.store.finishCommand(f.lease,source.id,{status:'failed',text:null});
  f.release();retry(f,a,'retry-a');expect(f.snapshot().run.status).toBe('blocked');
  expect(unresolvedFailures(f.snapshot()).map(command=>command.id)).toEqual([b.id]);
  retry(f,b,'retry-b');expect(f.snapshot().run).toMatchObject({status:'running',blockedReason:null});
  expect(f.snapshot().commands.filter(command=>command.status==='queued')).toHaveLength(2);
});

it('does not erase an independent blocker when a command fails or retry is requested',()=>{
  const f=fixture(),[source]=f.workers();
  f.store.blockRun(f.lease,'INDEPENDENT_BLOCK');f.store.finishCommand(f.lease,source.id,{status:'failed',text:null});f.release();
  expect(f.snapshot().run.blockedReason).toBe('INDEPENDENT_BLOCK');
  expect(()=>retry(f,source)).toThrow(expect.objectContaining({code:'RUN_BLOCKED'}));
  expect(f.store.recovery(f.run.id)[source.id].retryable).toBe(false);
});

it('allows final human acceptance after the failed ancestor is resolved by a successful retry',()=>{
  const f=fixture(),[source]=f.workers();f.store.finishCommand(f.lease,source.id,{status:'failed',text:null});f.release();retry(f,source);f.acquire();
  const next=f.claim(f.snapshot().commands.find(command=>command.retryOf===source.id)!);
  f.store.finishCommand(f.lease,next.id,{status:'completed',text:'Verified result 4.'});
  const review=f.main(),task=f.snapshot().tasks[0];
  f.store.review(f.scope(review),{requestId:'accept',taskId:task.id,resultId:task.resultId!,decision:'accept',reason:'Independent verification.'});
  f.store.complete(f.scope(review),{requestId:'complete',report:'The checked value is 4.',ownContribution:'Recomputed independently.',acceptedResultIds:[task.resultId!]});
  f.store.finishCommand(f.lease,review.id,{status:'completed',text:'Done.'});f.release();
  expect(unresolvedFailures(f.snapshot())).toEqual([]);expect(f.store.recovery(f.run.id)[source.id].kind).toBe('resolved');
  f.store.acceptUiReport(f.run.id,{requestId:'human',expectedRevision:0,reportDigest:finalReportDigest(f.snapshot())!,decision:'accept',reason:'Complete and checked.'});
  expect(f.store.uiState(f.run.id).acceptance?.decision).toBe('accept');
  expect(()=>retry(f,next,'terminal')).toThrow(expect.objectContaining({code:'RUN_NOT_RUNNING'}));
});

it('binds a retry to the same immutable accepted dependency rather than reconstructing its evidence',()=>{
  const f=fixture(),[upstream]=f.workers();
  f.store.finishCommand(f.lease,upstream.id,{status:'completed',text:'Accepted upstream evidence.'});
  const main=f.main(),task=f.snapshot().tasks[0],artifact=f.snapshot().artifacts[0];
  f.store.review(f.scope(main),{requestId:'accept-upstream',taskId:task.id,resultId:artifact.id,decision:'accept',reason:'Verified.'});
  const dependent=f.store.delegate(f.scope(main),{requestId:'dependent',taskKey:'dependent',capability:'verification',instruction:'Check the upstream evidence.',acceptance:'Cite it.',dependsOnTaskIds:[task.id]});
  f.store.finishCommand(f.lease,main.id,{status:'completed',text:'Plan updated.'});
  const binding={taskId:task.id,taskRevision:task.revision,attempt:task.attempt,resultId:artifact.id,sha256:artifact.sha256};
  const source=f.claim(f.store.schedule(f.lease,[],[{dedupeKey:'dependent:1',role:'worker',taskId:dependent.id,input:'Check.',expectedRevision:1,dependencyBindings:[binding]}])[0]);
  f.store.finishCommand(f.lease,source.id,{status:'failed',text:null});f.release();retry(f,source);
  const state=f.snapshot(),replacement=state.commands.find(command=>command.retryOf===source.id)!;
  expect(replacement.dependencyBindings).toEqual([binding]);expect(replacement.input).toContain(artifact.content);
  expect(state.artifacts).toEqual([artifact]);expect(state.tasks[0].status).toBe('accepted');
});

it('migrates v3 without rewriting old terminal records',()=>{
  const f=fixture(),command=f.main();f.store.finishCommand(f.lease,command.id,{status:'failed',text:null});
  f.store.close();const raw=new DatabaseSync(f.filename);
  raw.exec("DROP TABLE command_usage_responses;DROP TABLE command_usage_reads;DROP TABLE run_cancellations;DROP TABLE peer_reviews;DROP TABLE peer_replies;DROP TABLE peer_consultations;DROP INDEX command_consultation_attempt;DROP TABLE user_input_resolutions;DROP TABLE user_inputs;DROP TABLE clarifications;DROP TABLE command_retries;UPDATE commands SET body=json_remove(body,'$.submissionState','$.retryOf','$.supersededBy');PRAGMA user_version=3;");
  const bytes=raw.prepare('SELECT body,terminal_hash FROM commands').all();raw.close();
  expect(()=>f.reopen()).toThrow(expect.objectContaining({code:'MIGRATION_LEASE_ACTIVE'}));
  f.advance();f.reopen();
  expect(f.snapshot().commands[0].submissionState).toBe('legacy_unknown');
  const verify=new DatabaseSync(f.filename);
  try{expect(verify.prepare('SELECT body,terminal_hash FROM commands').all()).toEqual(bytes);expect(verify.prepare('PRAGMA user_version').get()?.user_version).toBe(17);}finally{verify.close();}
});

it('never infers that an old active command without a thread was not submitted',()=>{
  const f=fixture(),[command]=f.store.schedule(f.lease,[],[{dedupeKey:'main:1',role:'main',input:'Legacy command.'}]);
  f.store.claimCommand(f.lease,command.id);f.store.close();
  const raw=new DatabaseSync(f.filename);
  raw.exec("DROP TABLE command_usage_responses;DROP TABLE command_usage_reads;DROP TABLE run_cancellations;DROP TABLE peer_reviews;DROP TABLE peer_replies;DROP TABLE peer_consultations;DROP INDEX command_consultation_attempt;DROP TABLE user_input_resolutions;DROP TABLE user_inputs;DROP TABLE clarifications;DROP TABLE command_retries;UPDATE commands SET body=json_remove(body,'$.submissionState','$.retryOf','$.supersededBy');PRAGMA user_version=3;");raw.close();
  f.advance();f.reopen();f.acquire();
  expect(f.snapshot().commands[0].submissionState).toBe('legacy_unknown');
  expect(()=>f.store.recoverNotSubmitted(f.lease,command.id)).toThrow(expect.objectContaining({code:'SUBMISSION_UNCERTAIN'}));
  f.store.markUnknown(f.lease,command.id,'THREAD_BINDING_UNKNOWN');f.release();
  expect(f.store.recovery(f.run.id)[command.id]).toMatchObject({kind:'unknown',retryable:false});
});
