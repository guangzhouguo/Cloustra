import {afterEach,expect,it} from 'vitest';
import {createHash} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {OrchestrationStore,clarificationBindingsFor,commandRecovery,finalReportDigest} from '../src/server/orchestration/store.js';
import type {CommandRecord,ScheduleInput,TaskRecord,ToolScope} from '../src/server/orchestration/types.js';

const cleanup:(()=>void)[]=[];
afterEach(()=>{for(const close of cleanup.splice(0).reverse())close();});
function fixture(){
  const directory=mkdtempSync(join(tmpdir(),'orchestration-p9-store-')),path=join(directory,'state.sqlite');
  let now=1000,store=new OrchestrationStore(path,{now:()=>now});
  cleanup.push(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const run=store.createRun({objective:'Check the supplied calculation.',coordinationPolicy:'peer-v1',limits:{maxMainTurns:16}});
  let lease=store.acquireLease(run.id,'owner',10000);
  const snapshot=()=>store.snapshot(run.id);
  const scope=(command:CommandRecord):ToolScope=>({runId:run.id,commandId:command.id,owner:lease.owner,epoch:lease.epoch});
  const claim=(command:CommandRecord)=>{store.claimCommand(lease,command.id);store.bindThread(lease,command.id,command.threadId??`thread-${command.id}`);store.beginSubmission(lease,command.id);return store.ackCommand(lease,command.id,`turn-${command.id}`);};
  const main=()=>claim(store.schedule(lease,[],[{dedupeKey:`main:${snapshot().run.mainTurns+1}`,role:'main',input:'Review the durable state.'}])[0]);
  const finish=(command:CommandRecord)=>store.finishCommand(lease,command.id,{status:'completed',text:'Main yielded.'});
  const workerInput=(task:TaskRecord):ScheduleInput=>({dedupeKey:`worker:${task.id}:${task.attempt}:${task.workerRound}`,role:'worker',taskId:task.id,input:'Compute or ask.',expectedRevision:task.revision,dependencyBindings:[],workerRound:task.workerRound,clarificationBindings:clarificationBindingsFor(snapshot(),task)});
  const worker=(task:TaskRecord)=>claim(store.schedule(lease,[],[workerInput(task)])[0]);
  const output=(command:CommandRecord)=>JSON.stringify({kind:'result',taskId:command.taskId,attempt:command.attempt,answer:'130',evidence:'400 - 270 = 130',question:null});
  const result=(command:CommandRecord)=>store.finishCommand(lease,command.id,{status:'completed',text:output(command)});
  const questionOutput=(command:CommandRecord)=>JSON.stringify({kind:'question',taskId:command.taskId,attempt:command.attempt,answer:null,evidence:null,question:'What is the missing cost?'});
  const question=(task:TaskRecord)=>{const command=worker(task);store.finishCommand(lease,command.id,{status:'completed',text:questionOutput(command)},{question:'What is the missing cost?'});return snapshot().clarifications!.find(value=>value.sourceCommandId===command.id)!;};
  const planInput={requestId:'plan',mode:'delegated' as const,reason:'Independent check.',acceptance:'Check the facts.',ownWork:'Verify the arithmetic.'};
  const seed=(count=1)=>{const command=main();store.planRun(scope(command),planInput);const tasks=Array.from({length:count},(_,i)=>store.delegate(scope(command),{requestId:`task_${i}`,taskKey:`task_${i}`,capability:'analysis',instruction:'Compute from supplied data.',acceptance:'Explain the calculation.'}));finish(command);return tasks;};
  const cancel=(requestId='cancel')=>store.requestUiCancel(run.id,{requestId,reason:'Stop this run now.'});
  const release=()=>store.releaseLease(lease),acquire=()=>{now+=10001;lease=store.acquireLease(run.id,`owner-${now}`,10000);};
  return {path,run,snapshot,scope,claim,main,finish,workerInput,worker,output,result,questionOutput,question,planInput,seed,cancel,release,acquire,
    get store(){return store;},get lease(){return lease;},advance:()=>{now+=10001;},reopen:()=>{store.close();store=new OrchestrationStore(path,{now:()=>now});}};
}
const error=(code:string)=>expect.objectContaining({code});

it('atomically cancels an idle run, persists one immutable receipt, and fences same-ID conflicts',()=>{
  const f=fixture(),before=f.snapshot();expect(before.cancellation).toBeUndefined();
  expect(f.cancel()).toEqual({runId:f.run.id,replayed:false});
  const cancelled=f.snapshot();expect(cancelled.run.status).toBe('cancelled');
  expect(cancelled.cancellation).toEqual({runId:f.run.id,requestId:'cancel',requestedAt:1000,reason:'Stop this run now.'});
  expect(f.store.uiState(f.run.id).control).toMatchObject({intent:'paused',pauseRequested:true});
  expect(f.cancel()).toEqual({runId:f.run.id,replayed:true});expect(f.snapshot()).toEqual(cancelled);
  expect(()=>f.store.requestUiCancel(f.run.id,{requestId:'cancel',reason:'Different.'})).toThrow(error('REQUEST_CONFLICT'));
  expect(()=>f.cancel('another')).toThrow(error('RUN_ALREADY_CANCELLED'));expect(f.snapshot()).toEqual(cancelled);
  const raw=new DatabaseSync(f.path);try{
    expect(raw.prepare("SELECT COUNT(*) AS n FROM ui_requests WHERE kind='cancel'").get()?.n).toBe(1);
    expect(()=>raw.exec('UPDATE run_cancellations SET reason=reason')).toThrow();
    expect(()=>raw.exec('DELETE FROM run_cancellations')).toThrow();
  }finally{raw.close();}
  f.reopen();expect(f.snapshot()).toEqual(cancelled);expect(f.cancel().replayed).toBe(true);
});

it.each(['',' ', 'x'.repeat(8001), 'bad\0reason'])('rejects invalid cancellation reason without a partial state change',reason=>{
  const f=fixture(),before=f.snapshot();
  expect(()=>f.store.requestUiCancel(f.run.id,{requestId:'cancel',reason})).toThrow(error('INVALID_INPUT'));expect(f.snapshot()).toEqual(before);
});

it('fences the active main scope including receipt replay without revoking its audit lease',()=>{
  const f=fixture(),main=f.main();f.store.planRun(f.scope(main),f.planInput);f.cancel();
  expect(()=>f.store.planRun(f.scope(main),f.planInput)).toThrow(error('RUN_NOT_RUNNING'));
  expect(()=>f.store.delegate(f.scope(main),{requestId:'late',taskKey:'late',capability:'analysis',instruction:'Late task.',acceptance:'No.'})).toThrow(error('RUN_NOT_RUNNING'));
  expect(()=>f.store.schedule(f.lease,[],[{dedupeKey:'late',role:'main',input:'Late.'}])).toThrow(error('RUN_NOT_RUNNING'));
  expect(f.store.claimCommand(f.lease)).toBeUndefined();
  expect(f.store.renewLease(f.lease,10000).epoch).toBe(f.lease.epoch);
  const result={status:'completed' as const,text:'Unvalidated late main output.'};
  expect(f.store.finishCommand(f.lease,main.id,result)).toMatchObject({status:'completed',output:result.text});
  expect(f.snapshot().tasks).toEqual([]);expect(f.snapshot().run.status).toBe('cancelled');
});

it('cancels queued workers immediately while retaining an active worker for exact late audit',()=>{
  const f=fixture(),tasks=f.seed(2),queued=f.store.schedule(f.lease,[],tasks.map(f.workerInput)),active=f.claim(queued[0]);
  const frozenInput=queued.map(command=>command.input);f.cancel();
  const current=f.snapshot();expect(current.commands.find(command=>command.id===active.id)?.status).toBe('acked');
  expect(current.commands.find(command=>command.id===queued[1].id)).toMatchObject({status:'failed',errorCode:'RUN_CANCELLED',input:frozenInput[1]});
  expect(current.tasks.every(task=>task.status==='cancelled')).toBe(true);
  f.result(active);expect(f.snapshot().artifacts).toEqual([]);expect(f.snapshot().commands.find(command=>command.id===active.id)?.status).toBe('completed');
  expect(f.snapshot().events.filter(event=>event.type==='command.discarded'&&event.payload.commandId===active.id)).toHaveLength(1);
  f.result(active);expect(()=>f.store.finishCommand(f.lease,active.id,{status:'completed',text:'different'})).toThrow(error('RESULT_CONFLICT'));
  expect(commandRecovery(f.snapshot(),f.snapshot().commands.find(command=>command.id===queued[1].id)!)).toMatchObject({retryable:false});
});

it('rolls back the cancellation, receipt and task changes together when the queued-command write fails',()=>{
  const f=fixture(),task=f.seed()[0];f.store.schedule(f.lease,[],[f.workerInput(task)]);const before=f.snapshot();
  const raw=new DatabaseSync(f.path);raw.exec("CREATE TRIGGER cancellation_fixture_fault BEFORE UPDATE ON commands WHEN NEW.status='failed' BEGIN SELECT RAISE(ABORT,'fixture fault'); END;");
  try{
    expect(()=>f.cancel()).toThrow();expect(f.snapshot()).toEqual(before);
    expect(raw.prepare('SELECT COUNT(*) AS n FROM run_cancellations').get()?.n).toBe(0);
    expect(raw.prepare("SELECT COUNT(*) AS n FROM ui_requests WHERE request_id='cancel'").get()?.n).toBe(0);
    raw.exec('DROP TRIGGER cancellation_fixture_fault');f.cancel();expect(f.snapshot().run.status).toBe('cancelled');
  }finally{raw.close();}
});

it.each(['result','question','invalid','interrupted','failed'] as const)('late %s is audit-only and preserves its original terminal hash',kind=>{
  const f=fixture(),task=f.seed()[0],command=f.worker(task),before=f.snapshot();f.cancel();
  const result={status:(kind==='interrupted'||kind==='failed'?kind:'completed') as 'completed'|'interrupted'|'failed',
    text:kind==='result'?f.output(command):kind==='question'?f.questionOutput(command):kind==='invalid'?'not valid JSON':null};
  const finished=f.store.finishCommand(f.lease,command.id,result);
  expect(finished).toMatchObject({status:result.status==='completed'?'completed':'failed',output:result.text,errorCode:result.status==='completed'?null:kind==='interrupted'?'TURN_INTERRUPTED':'TURN_FAILED'});
  expect(f.snapshot().artifacts).toEqual(before.artifacts);expect(f.snapshot().clarifications).toEqual(before.clarifications);
  expect(f.snapshot().tasks[0]).toMatchObject({status:'cancelled',attempt:task.attempt,workerRound:task.workerRound});
  const raw=new DatabaseSync(f.path);try{expect(raw.prepare('SELECT terminal_hash FROM commands WHERE id=?').get(command.id)?.terminal_hash).toBe(createHash('sha256').update(JSON.stringify(result)).digest('hex'));}finally{raw.close();}
  f.store.finishCommand(f.lease,command.id,result);expect(f.snapshot().run.status).toBe('cancelled');
});

it('retains unknown across cancellation and recovery, then accepts only the exact bound terminal',()=>{
  const f=fixture(),command=f.worker(f.seed()[0]);f.store.markUnknown(f.lease,command.id,'RPC_TIMEOUT');f.cancel();f.release();f.reopen();
  expect(f.snapshot().commands.find(value=>value.id===command.id)?.status).toBe('unknown');
  expect(f.store.requestUiResume(f.run.id,{requestId:'recover',mode:'reconcile'})).toMatchObject({replayed:false});
  expect(()=>f.store.requestUiResume(f.run.id,{requestId:'continue',mode:'continuous'})).toThrow(error('RUN_NOT_RUNNING'));
  f.acquire();f.store.markUnknown(f.lease,command.id,'RECONCILIATION_NOT_FOUND');f.store.blockRun(f.lease,'OTHER_BLOCK');
  expect(f.snapshot().run).toMatchObject({status:'cancelled',blockedReason:null});
  expect(()=>f.store.ackCommand(f.lease,command.id,'different-turn')).toThrow(error('TURN_MISMATCH'));
  f.store.ackCommand(f.lease,command.id,command.turnId!);f.result(command);
  expect(f.snapshot().run.status).toBe('cancelled');expect(f.snapshot().artifacts).toEqual([]);expect(f.snapshot().cancellation?.requestId).toBe('cancel');
});

it.each(['recover','fail'] as const)('settles known unsubmitted cancellation using %s without creating a thread or turn',method=>{
  const f=fixture(),task=f.seed()[0],command=f.store.schedule(f.lease,[],[f.workerInput(task)])[0];f.store.claimCommand(f.lease,command.id);f.cancel();
  const result=method==='recover'?f.store.recoverNotSubmitted(f.lease,command.id):f.store.failBeforeSubmission(f.lease,command.id,'PREPARATION_CANCELLED');
  expect(result).toMatchObject({status:'failed',threadId:null,turnId:null,submissionState:'not_started'});expect(f.snapshot().run.status).toBe('cancelled');
  expect(f.snapshot().artifacts).toEqual([]);
});

it('keeps bound preparation audit permitted while preventing beginSubmission after cancellation',()=>{
  const f=fixture(),task=f.seed()[0],command=f.store.schedule(f.lease,[],[f.workerInput(task)])[0];f.store.claimCommand(f.lease,command.id);f.cancel();
  f.store.bindThread(f.lease,command.id,'prepared-thread');
  expect(()=>f.store.beginSubmission(f.lease,command.id)).toThrow(error('RUN_NOT_RUNNING'));
  f.store.recoverNotSubmitted(f.lease,command.id);expect(f.snapshot().run.status).toBe('cancelled');
});

it('does not misclassify the submission-marker window as an unsubmitted cancellation',()=>{
  const f=fixture(),task=f.seed()[0],command=f.store.schedule(f.lease,[],[f.workerInput(task)])[0];
  f.store.claimCommand(f.lease,command.id);f.store.bindThread(f.lease,command.id,'prepared-thread');f.store.beginSubmission(f.lease,command.id);f.cancel();
  f.store.markUnknown(f.lease,command.id,'CANCEL_AFTER_SUBMISSION_MARKER');
  expect(()=>f.store.recoverNotSubmitted(f.lease,command.id)).toThrow(error('SUBMISSION_UNCERTAIN'));
  expect(f.snapshot().commands.find(value=>value.id===command.id)).toMatchObject({status:'unknown',turnId:null,submissionState:'may_have_started'});
  f.store.ackCommand(f.lease,command.id,'exact-recovered-turn');f.store.finishCommand(f.lease,command.id,{status:'interrupted',text:null});
  expect(f.snapshot().run.status).toBe('cancelled');expect(f.snapshot().artifacts).toEqual([]);
});

it('fences old resume and retry receipts after cancellation instead of authorizing new work',()=>{
  const f=fixture();f.release();const resume={requestId:'resume',mode:'continuous' as const};f.store.requestUiResume(f.run.id,resume);f.cancel();
  expect(()=>f.store.requestUiResume(f.run.id,resume)).toThrow(error('RUN_NOT_RUNNING'));
  const g=fixture(),command=g.worker(g.seed()[0]);g.store.finishCommand(g.lease,command.id,{status:'failed',text:null});g.release();
  const retry={requestId:'retry',commandId:command.id,reason:'Retry confirmed failure.'};g.store.requestUiRetry(g.run.id,retry);g.cancel();
  expect(()=>g.store.requestUiRetry(g.run.id,retry)).toThrow(error('RUN_NOT_RUNNING'));
  expect(g.snapshot().commands.find(value=>value.retryOf===command.id)).toMatchObject({status:'failed',errorCode:'RUN_CANCELLED'});
});

it('preserves an earlier validation-failed terminal when replayed after cancellation',()=>{
  const f=fixture(),command=f.worker(f.seed()[0]),result={status:'completed' as const,text:'invalid worker output'};
  const original=f.store.finishCommand(f.lease,command.id,result,{validationError:'INVALID_AGENT_RESULT'});expect(original.status).toBe('failed');f.cancel();
  expect(f.store.finishCommand(f.lease,command.id,result)).toEqual(original);expect(f.snapshot().run.status).toBe('cancelled');
});

it('preserves a committed but unsettled report and prevents final acceptance after cancellation',()=>{
  const f=fixture(),main=f.main();f.store.planRun(f.scope(main),{...f.planInput,mode:'direct'});
  f.store.complete(f.scope(main),{requestId:'complete',report:'The verified answer is 130.',ownContribution:'I checked the subtraction.',acceptedResultIds:[]});
  const hash=finalReportDigest(f.snapshot())!;expect(hash).toMatch(/^[a-f0-9]{64}$/);f.cancel();f.finish(main);f.release();
  expect(f.snapshot().run).toMatchObject({status:'cancelled',finalReport:'The verified answer is 130.',ownContribution:'I checked the subtraction.'});expect(finalReportDigest(f.snapshot())).toBeNull();
  expect(()=>f.store.acceptUiReport(f.run.id,{requestId:'human',expectedRevision:0,reportDigest:hash,decision:'accept',reason:'No.'})).toThrow(error('RUN_NOT_RUNNING'));
});

it('refuses cancelling a settled completed report without saving a cancellation receipt',()=>{
  const f=fixture(),main=f.main();f.store.planRun(f.scope(main),{...f.planInput,mode:'direct'});f.store.complete(f.scope(main),{requestId:'complete',report:'130',ownContribution:'Verified independently.',acceptedResultIds:[]});f.finish(main);
  const before=f.snapshot();expect(()=>f.cancel()).toThrow(error('RUN_ALREADY_SETTLED'));expect(f.snapshot()).toEqual(before);
  const raw=new DatabaseSync(f.path);try{expect(raw.prepare("SELECT COUNT(*) AS n FROM ui_requests WHERE kind='cancel'").get()?.n).toBe(0);}finally{raw.close();}
});

it.each(['failed','invalid-output'] as const)('allows cancellation when the report was committed but the final main ended with %s',kind=>{
  const f=fixture(),main=f.main();f.store.planRun(f.scope(main),{...f.planInput,mode:'direct'});
  f.store.complete(f.scope(main),{requestId:'complete',report:'130',ownContribution:'Verified independently.',acceptedResultIds:[]});
  if(kind==='failed')f.store.finishCommand(f.lease,main.id,{status:'failed',text:null});
  else f.store.finishCommand(f.lease,main.id,{status:'completed',text:'invalid final disposition'},{validationError:'INVALID_AGENT_RESULT'});
  const before=f.snapshot();expect(before.run.status).toBe('completed');expect(before.commands[0].status).toBe('failed');f.cancel();
  expect(f.snapshot().run).toMatchObject({status:'cancelled',finalReport:before.run.finalReport,ownContribution:before.run.ownContribution});
  expect(f.snapshot().commands).toEqual(before.commands);expect(f.snapshot().cancellation).toBeDefined();
});

it('cancels a pending input run without modifying the existing question or accepting new/replayed input',()=>{
  const f=fixture(),question=f.question(f.seed()[0]),main=f.main();
  f.store.answerQuestion(f.scope(main),{requestId:'unable',questionId:question.id,decision:'unable',text:'Missing cost.',evidenceResultIds:[]});f.finish(main);f.release();
  const input={requestId:'input',questionId:question.id,expectedSubmissionCount:0,text:'The cost is 270.'};f.store.requestUiInput(f.run.id,input);
  const before=f.snapshot();f.cancel();expect(f.snapshot().userInputs).toEqual(before.userInputs);expect(f.snapshot().clarifications).toEqual(before.clarifications);
  expect(()=>f.store.requestUiInput(f.run.id,input)).toThrow(error('RUN_NOT_RUNNING'));
  expect(()=>f.store.requestUiResume(f.run.id,{requestId:'continue',mode:'step'})).toThrow(error('RUN_NOT_RUNNING'));
});

it('discards a late consultation reply without changing accepted evidence or advancing the source round',()=>{
  const f=fixture(),[target,source]=f.seed(2);f.result(f.worker(target));const question=f.question(source),main=f.main(),artifact=f.snapshot().artifacts[0];
  f.store.review(f.scope(main),{requestId:'accept',taskId:target.id,resultId:artifact.id,decision:'accept',reason:'Checked.'});
  const request=f.store.consultPeer(f.scope(main),{requestId:'peer',questionId:question.id,targetTaskId:target.id,targetResultId:artifact.id,reason:'Interpret accepted context.'});f.finish(main);
  const command=f.claim(f.store.schedule(f.lease,[],[{dedupeKey:`consultation:${request.id}:1`,role:'worker',kind:'consultation',consultationId:request.id,consultationAttempt:1,taskId:target.id,input:'Frozen context.',expectedRevision:target.revision,workerRound:target.workerRound,clarificationBindings:[],dependencyBindings:[{taskId:target.id,taskRevision:target.revision,attempt:target.attempt,resultId:artifact.id,sha256:artifact.sha256}]}])[0]);
  const before=f.snapshot();f.cancel();
  f.store.finishCommand(f.lease,command.id,{status:'completed',text:JSON.stringify({consultationId:request.id,decision:'answer',text:'Use 270.',evidence:'Frozen arithmetic.'})});
  const after=f.snapshot();expect(after.peerReplies).toEqual([]);expect(after.peerReviews).toEqual([]);expect(after.peerConsultations).toEqual(before.peerConsultations);
  expect(after.artifacts).toEqual(before.artifacts);expect(after.tasks.find(task=>task.id===target.id)).toEqual(before.tasks.find(task=>task.id===target.id));
  expect(after.clarifications).toEqual(before.clarifications);expect(after.tasks.find(task=>task.id===source.id)).toMatchObject({status:'cancelled',workerRound:0});
});

it('migrates v8 without rewriting any historical rows and refuses migration under an active lease',()=>{
  const f=fixture();f.seed();f.store.close();const raw=new DatabaseSync(f.path);
  raw.exec('DROP TABLE command_usage_responses;DROP TABLE command_usage_reads;DROP TABLE run_cancellations;PRAGMA user_version=8;');
  const tables=raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(row=>String(row.name));
  const bytes=Object.fromEntries(tables.map(table=>[table,raw.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()]));raw.close();
  expect(()=>f.reopen()).toThrow(error('MIGRATION_LEASE_ACTIVE'));f.advance();f.reopen();
  const migrated=new DatabaseSync(f.path);try{
    expect(migrated.prepare('PRAGMA user_version').get()?.user_version).toBe(17);
    for(const table of tables)expect(migrated.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).toEqual(bytes[table]);
  }finally{migrated.close();}
  expect(f.snapshot().cancellation).toBeUndefined();f.reopen();expect(f.snapshot().cancellation).toBeUndefined();f.cancel();expect(f.snapshot().cancellation).toBeDefined();
});
