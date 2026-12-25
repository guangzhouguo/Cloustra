import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {OrchestrationStore,clarificationBindingsFor,clarificationDigest,finalReportDigest} from '../src/server/orchestration/store.js';
import {callOrchestrationTool,orchestrationToolsForRun} from '../src/server/orchestration/tools.js';
import type {CommandRecord,ScheduleInput,TaskRecord,ToolScope} from '../src/server/orchestration/types.js';

const cleanup:(()=>void)[]=[];
afterEach(()=>{for(const close of cleanup.splice(0).reverse())close();});
function fixture(policy:'interactive-v1'|'adaptive-v1'='interactive-v1'){
  const directory=mkdtempSync(join(tmpdir(),'orchestration-p6-store-')),path=join(directory,'state.sqlite');
  let now=1000,store=new OrchestrationStore(path,{now:()=>now});
  cleanup.push(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const run=store.createRun({objective:'Compute a result from supplied facts without inventing missing information.',coordinationPolicy:policy});
  let lease=store.acquireLease(run.id,'first-owner',10000);
  const snapshot=()=>store.snapshot(run.id);
  const scope=(command:CommandRecord):ToolScope=>({runId:run.id,commandId:command.id,owner:lease.owner,epoch:lease.epoch});
  const claim=(command:CommandRecord)=>{
    store.claimCommand(lease,command.id);store.bindThread(lease,command.id,command.threadId??`thread-${command.id}`);
    store.beginSubmission(lease,command.id);return store.ackCommand(lease,command.id,`turn-${command.id}`);
  };
  const main=()=>claim(store.schedule(lease,[],[{dedupeKey:`main:${snapshot().run.mainTurns+1}`,role:'main',input:'Handle the exact durable state.'}])[0]);
  const finishMain=(command:CommandRecord)=>store.finishCommand(lease,command.id,{status:'completed',text:'Main yielded.'});
  const workerInput=(task:TaskRecord)=>{
    const state=snapshot();
    return {dedupeKey:`worker:${task.id}:${task.attempt}:${task.workerRound??0}`,role:'worker' as const,taskId:task.id,input:'A frozen bounded worker input.',
      expectedRevision:task.revision,dependencyBindings:[],...(state.run.interaction?{workerRound:task.workerRound??0,clarificationBindings:clarificationBindingsFor(state,task)}:{})};
  };
  const worker=(task:TaskRecord)=>claim(store.schedule(lease,[],[workerInput(task)])[0]);
  const seed=(count=1)=>{
    const command=main();store.planRun(scope(command),{requestId:'plan',mode:'delegated',reason:'A specialist needs an explicit factual clarification.',acceptance:'Use only established facts.',ownWork:'Check the final computation independently.'});
    const tasks=Array.from({length:count},(_,index)=>store.delegate(scope(command),{requestId:`delegate_${index}`,taskKey:`task_${index}`,capability:'analysis',instruction:'Calculate using the exact inputs.',acceptance:'Show evidence or clarify missing inputs.'}));
    finishMain(command);return tasks;
  };
  const result=(command:CommandRecord)=>JSON.stringify({kind:'result',taskId:command.taskId,attempt:command.attempt,answer:'42',evidence:'The supplied data supports 42.',question:null});
  const question=(command:CommandRecord,value='Which currency is the supplied total in?')=>JSON.stringify({kind:'question',taskId:command.taskId,attempt:command.attempt,answer:null,evidence:null,question:value});
  const ask=(task:TaskRecord)=>{
    const command=worker(task),text=question(command);store.finishCommand(lease,command.id,{status:'completed',text},{question:'Which currency is the supplied total in?'});
    return {command,text,record:snapshot().clarifications!.find(value=>value.sourceCommandId===command.id)!};
  };
  const answer=(questionId:string)=>{
    const command=main(),reply=store.answerQuestion(scope(command),{requestId:`answer_${snapshot().run.mainTurns}`,questionId,decision:'answer',text:'The total is expressed in CNY.',evidenceResultIds:[]});
    finishMain(command);return reply;
  };
  return {run,path,snapshot,scope,claim,main,finishMain,workerInput,worker,seed,result,question,ask,answer,
    get store(){return store;},get lease(){return lease;},
    release:()=>store.releaseLease(lease),reacquire:()=>{now+=10001;lease=store.acquireLease(run.id,`owner-${now}`,10000);},
    advance:()=>{now+=10001;},reopen:()=>{store.close();store=new OrchestrationStore(path,{now:()=>now});},
  };
}

it('atomically records a terminal question without creating an artifact or dispatching the pending task',()=>{
  const f=fixture(),[task]=f.seed(),asked=f.ask(task),snapshot=f.snapshot();
  expect(snapshot.run.leadPolicy?.version).toBe(2);expect(snapshot.run.interaction).toEqual({version:1,maxQuestionsPerTask:2});
  expect(asked.record).toMatchObject({status:'pending',taskRevision:1,attempt:1,workerRound:0,reply:null,sha256:null,sourceCommandId:asked.command.id});
  expect(snapshot.artifacts).toEqual([]);expect(snapshot.tasks[0]).toMatchObject({status:'queued',attempt:1,workerRound:0,resultId:null});
  expect(snapshot.commands.find(value=>value.id===asked.command.id)).toMatchObject({status:'completed',output:asked.text});
  expect(()=>f.store.schedule(f.lease,[],[{...f.workerInput(snapshot.tasks[0]),dedupeKey:'forged-next'}])).toThrow();
  expect(snapshot.events.filter(value=>value.type==='clarification.requested')).toHaveLength(1);
  f.store.finishCommand(f.lease,asked.command.id,{status:'completed',text:asked.text},{question:asked.record.question});
  expect(f.snapshot().clarifications).toHaveLength(1);
  f.reopen();expect(f.snapshot().clarifications).toEqual(snapshot.clarifications);
});

it('binds an immutable reply, continuation and final artifact to the exact question context',()=>{
  const f=fixture(),asked=f.ask(f.seed()[0]),main=f.main(),scope=f.scope(main);
  const input={requestId:'reply',questionId:asked.record.id,decision:'answer' as const,text:'The unit is CNY.',evidenceResultIds:[]};
  const reply=f.store.answerQuestion(scope,input);
  expect(reply.sha256).toBe(clarificationDigest(reply));expect(f.store.answerQuestion(scope,input)).toEqual(reply);
  expect(()=>f.store.answerQuestion(scope,{...input,text:'The unit is USD.'})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
  expect(()=>f.store.answerQuestion(scope,{...input,requestId:'overwrite'})).toThrow(expect.objectContaining({code:'CLARIFICATION_ALREADY_ANSWERED'}));
  f.finishMain(main);const task=f.snapshot().tasks[0],bindings=clarificationBindingsFor(f.snapshot(),task);
  expect(task).toMatchObject({attempt:1,revision:1,workerRound:1});expect(bindings).toEqual([{questionId:reply.id,sha256:reply.sha256}]);
  const command=f.worker(task);f.store.finishCommand(f.lease,command.id,{status:'completed',text:f.result(command)});
  const artifact=f.snapshot().artifacts[0];expect(artifact).toMatchObject({workerRound:1,clarificationBindings:bindings,commandId:command.id});
  const review=f.main();f.store.review(f.scope(review),{requestId:'review',taskId:task.id,resultId:artifact.id,decision:'accept',reason:'The reply and result agree.'});
  f.store.complete(f.scope(review),{requestId:'complete',report:'The result is 42 CNY.',ownContribution:'I independently checked the supplied unit and calculation.',acceptedResultIds:[artifact.id]});
  f.finishMain(review);const complete=f.snapshot(),digest=finalReportDigest(complete)!;expect(digest).toMatch(/^[a-f0-9]{64}$/);
  const corrupted=structuredClone(complete);corrupted.clarifications![0].reply!.text='Altered after acceptance';
  expect(()=>finalReportDigest(corrupted)).toThrow();
  f.release();f.store.acceptUiReport(f.run.id,{requestId:'accept',expectedRevision:0,reportDigest:digest,decision:'accept',reason:'Verified the immutable context.'});
  expect(f.store.uiState(f.run.id).acceptance?.reportDigest).toBe(digest);
});

it('requires exact round and reply hashes and keeps the pending event unhandled on failed scheduling',()=>{
  const f=fixture(),asked=f.ask(f.seed()[0]);f.answer(asked.record.id);
  const snapshot=f.snapshot(),task=snapshot.tasks[0],input=f.workerInput(task),pending=snapshot.events.filter(value=>!value.handled).map(value=>value.sequence);
  const invalidInputs:[ScheduleInput,string][]=[[{...input,workerRound:0},'ATTEMPT_EXISTS'],[{...input,clarificationBindings:[]},'CLARIFICATION_BINDING_MISMATCH'],[{...input,clarificationBindings:[{questionId:asked.record.id,sha256:'0'.repeat(64)}]},'CLARIFICATION_BINDING_MISMATCH']];
  for(const [invalid,code] of invalidInputs){
    expect(()=>f.store.schedule(f.lease,pending,[invalid])).toThrow(expect.objectContaining({code}));
    expect(f.snapshot()).toEqual(snapshot);
  }
});

it('fences worker scopes, old leases, other runs and unaccepted evidence without committing a reply',()=>{
  const f=fixture(),[task,other]=f.seed(2),worker=f.worker(task);
  const unknownInput={requestId:'reply',questionId:'unknown',decision:'answer' as const,text:'An answer.',evidenceResultIds:[]};
  expect(()=>f.store.answerQuestion(f.scope(worker),unknownInput)).toThrow(expect.objectContaining({code:'INVALID_SCOPE'}));
  f.store.finishCommand(f.lease,worker.id,{status:'completed',text:f.question(worker)},{question:'Which currency is the supplied total in?'});
  const otherWorker=f.worker(other);f.store.finishCommand(f.lease,otherWorker.id,{status:'completed',text:f.result(otherWorker)});
  const main=f.main(),scope=f.scope(main),snapshot=f.snapshot(),record=snapshot.clarifications![0],artifact=snapshot.artifacts[0];
  expect(()=>f.store.answerQuestion(scope,{...unknownInput,questionId:record.id,evidenceResultIds:[artifact.id]})).toThrow(expect.objectContaining({code:'EVIDENCE_NOT_ACCEPTED'}));
  f.store.review(scope,{requestId:'accept-evidence',taskId:other.id,resultId:artifact.id,decision:'accept',reason:'Checked evidence independently.'});
  const reply=f.store.answerQuestion(scope,{...unknownInput,questionId:record.id,evidenceResultIds:[artifact.id]});
  expect(reply.reply?.evidenceBindings).toEqual([{taskId:other.id,taskRevision:1,attempt:1,resultId:artifact.id,sha256:artifact.sha256}]);
  f.reacquire();expect(()=>f.store.answerQuestion(scope,{...unknownInput,questionId:record.id,evidenceResultIds:[artifact.id]})).toThrow(expect.objectContaining({code:'STALE_LEASE'}));
  const otherRun=fixture(),otherMain=otherRun.main();
  expect(()=>otherRun.store.answerQuestion(otherRun.scope(otherMain),{...unknownInput,questionId:record.id})).toThrow(expect.objectContaining({code:'CLARIFICATION_NOT_FOUND'}));
});

it('records an unavailable answer as a definite independent blocker, never a synthetic artifact',()=>{
  const f=fixture(),asked=f.ask(f.seed()[0]),main=f.main();
  const reply=f.store.answerQuestion(f.scope(main),{requestId:'unable',questionId:asked.record.id,decision:'unable',text:'No authoritative currency was supplied.',evidenceResultIds:[]});
  expect(reply).toMatchObject({status:'unresolved',sha256:null,reply:{decision:'unable'}});f.finishMain(main);
  expect(f.snapshot().run).toMatchObject({status:'blocked',blockedReason:'CLARIFICATION_UNRESOLVED',blockedByCommandId:null});
  expect(f.snapshot().tasks[0]).toMatchObject({status:'failed',attempt:1,workerRound:0});expect(f.snapshot().artifacts).toEqual([]);
  f.release();expect(()=>f.store.requestUiRetry(f.run.id,{requestId:'retry',commandId:asked.command.id,reason:'Do not invent a missing fact.'})).toThrow();
});

it('preserves the round and answered context across explicit failure retry',()=>{
  const f=fixture(),asked=f.ask(f.seed()[0]);f.answer(asked.record.id);
  const source=f.worker(f.snapshot().tasks[0]);f.store.finishCommand(f.lease,source.id,{status:'failed',text:null});f.release();
  const before=f.snapshot().clarifications;
  f.store.requestUiRetry(f.run.id,{requestId:'retry',commandId:source.id,reason:'Retry the confirmed failed continuation.'});
  const state=f.snapshot(),retry=state.commands.find(value=>value.retryOf===source.id)!;
  expect(state.tasks[0]).toMatchObject({attempt:2,workerRound:1});expect(retry).toMatchObject({attempt:2,workerRound:1,workerProtocol:'clarification-v1',clarificationBindings:source.clarificationBindings});
  expect(retry.input).toContain(asked.record.id);expect(state.clarifications).toEqual(before);
  f.reacquire();const command=f.claim(retry);f.store.finishCommand(f.lease,command.id,{status:'completed',text:f.result(command)});
  expect(f.snapshot().artifacts[0]).toMatchObject({attempt:2,workerRound:1,clarificationBindings:source.clarificationBindings});
});

it('preserves the round and context when the main semantically rejects a result',()=>{
  const f=fixture(),asked=f.ask(f.seed()[0]);f.answer(asked.record.id);
  const source=f.worker(f.snapshot().tasks[0]);f.store.finishCommand(f.lease,source.id,{status:'completed',text:f.result(source)});
  const main=f.main(),artifact=f.snapshot().artifacts[0];
  const revised=f.store.review(f.scope(main),{requestId:'reject',taskId:source.taskId!,resultId:artifact.id,decision:'reject',reason:'Recheck the arithmetic with the same established unit.'});
  expect(revised).toMatchObject({attempt:2,workerRound:1});f.finishMain(main);
  expect(f.worker(revised)).toMatchObject({attempt:2,workerRound:1,clarificationBindings:source.clarificationBindings});
});

it('caps questions across failed attempts and retains the real over-budget terminal',()=>{
  const f=fixture(),first=f.ask(f.seed()[0]);f.answer(first.record.id);
  const failed=f.worker(f.snapshot().tasks[0]);f.store.finishCommand(f.lease,failed.id,{status:'failed',text:null});f.release();
  f.store.requestUiRetry(f.run.id,{requestId:'retry',commandId:failed.id,reason:'Continue once after a definite failure.'});f.reacquire();
  const retry=f.claim(f.snapshot().commands.find(value=>value.retryOf===failed.id)!);
  f.store.finishCommand(f.lease,retry.id,{status:'completed',text:f.question(retry)},{question:'Which currency is the supplied total in?'});
  const second=f.snapshot().clarifications![1];f.answer(second.id);
  const third=f.worker(f.snapshot().tasks[0]),raw=f.question(third,'May I ask a third question?');
  const terminal=f.store.finishCommand(f.lease,third.id,{status:'completed',text:raw},{question:'May I ask a third question?'});
  expect(terminal).toMatchObject({status:'failed',errorCode:'CLARIFICATION_LIMIT',output:raw});
  expect(f.snapshot().clarifications).toHaveLength(2);expect(f.snapshot().artifacts).toEqual([]);expect(f.snapshot().run.blockedReason).toBe('CLARIFICATION_LIMIT');
  const db=new DatabaseSync(f.path,{readOnly:true});
  try{expect(db.prepare('SELECT terminal_hash FROM commands WHERE id=?').get(third.id)?.terminal_hash).toBe(createHash('sha256').update(JSON.stringify({status:'completed',text:raw})).digest('hex'));}finally{db.close();}
});

it.each(['missing-disposition','mismatched-question','result-disposition','wrong-task','mixed-output'])('rejects protocol confusion: %s',kind=>{
  const f=fixture(),command=f.worker(f.seed()[0]);let raw=f.question(command),options:{question?:string}={question:'Which currency is the supplied total in?'};
  if(kind==='missing-disposition')options={};
  if(kind==='mismatched-question')options.question='Different question.';
  if(kind==='result-disposition')raw=f.result(command);
  if(kind==='wrong-task')raw=JSON.stringify({...JSON.parse(raw),taskId:'another-task'});
  if(kind==='mixed-output')raw=JSON.stringify({...JSON.parse(raw),answer:'42'});
  expect(f.store.finishCommand(f.lease,command.id,{status:'completed',text:raw},options)).toMatchObject({status:'failed',errorCode:'INVALID_AGENT_RESULT',output:raw});
  expect(f.snapshot().clarifications).toEqual([]);expect(f.snapshot().artifacts).toEqual([]);
});

it('keeps old tool catalogs and guards the new tool schema and authority',()=>{
  const old=fixture('adaptive-v1'),oldMain=old.main();expect(orchestrationToolsForRun(old.run)).toHaveLength(6);
  const reply={requestId:'reply',questionId:'missing',decision:'answer',text:'Fact.',evidenceResultIds:[]};
  expect(callOrchestrationTool(old.store,old.scope(oldMain),'answer_question',reply).content[0].text).toContain('INTERACTION_UNSUPPORTED');
  const f=fixture(),asked=f.ask(f.seed()[0]),main=f.main();expect(orchestrationToolsForRun(f.run)).toHaveLength(7);
  expect(callOrchestrationTool(f.store,f.scope(main),'answer_question',{...reply,questionId:asked.record.id,runId:'forged'}).content[0].text).toContain('INVALID_TOOL_ARGUMENTS');
  const good={...reply,questionId:asked.record.id},first=callOrchestrationTool(f.store,f.scope(main),'answer_question',good);
  expect(first.isError).toBe(false);expect(callOrchestrationTool(f.store,f.scope(main),'answer_question',good)).toEqual(first);
});

it('migrates v5 without rewriting existing record bytes and preserves legacy command output',()=>{
  const f=fixture('adaptive-v1'),[task]=f.seed(),input=f.workerInput(task),[queued]=f.store.schedule(f.lease,[],[input]);
  f.store.close();const db=new DatabaseSync(f.path);
  db.exec("DROP TABLE command_usage_responses;DROP TABLE command_usage_reads;DROP TABLE run_cancellations;DROP TABLE peer_reviews;DROP TABLE peer_replies;DROP TABLE peer_consultations;DROP INDEX command_consultation_attempt;DROP TABLE user_input_resolutions;DROP TABLE user_inputs;DROP TABLE clarifications;DROP INDEX command_task_attempt;CREATE UNIQUE INDEX command_task_attempt ON commands(task_id,attempt) WHERE role='worker';PRAGMA user_version=5;");
  const tables=['runs','tasks','commands','artifacts','tool_requests'],bytes=Object.fromEntries(tables.map(table=>[table,db.prepare(`SELECT * FROM ${table}`).all()]));db.close();
  expect(()=>f.reopen()).toThrow(expect.objectContaining({code:'MIGRATION_LEASE_ACTIVE'}));f.advance();f.reopen();
  const migrated=new DatabaseSync(f.path,{readOnly:true});
  try{expect(migrated.prepare('PRAGMA user_version').get()?.user_version).toBe(17);for(const table of tables)expect(migrated.prepare(`SELECT * FROM ${table}`).all()).toEqual(bytes[table]);}finally{migrated.close();}
  f.reacquire();const command=f.claim(queued);expect(command.workerProtocol).toBeUndefined();expect(command.workerRound).toBeUndefined();
  f.store.finishCommand(f.lease,command.id,{status:'completed',text:'The historical four-field worker contract remains unchanged.'});
  expect(f.snapshot().artifacts).toHaveLength(1);expect(f.snapshot().clarifications).toEqual([]);expect(f.snapshot().run.interaction).toBeUndefined();
});
