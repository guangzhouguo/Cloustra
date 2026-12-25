import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {OrchestrationStore,clarificationBindingsFor,finalReportDigest,pendingPeerConsultations,unreviewedPeerReplies,unresolvedPeerConsultations,peerEvidenceForQuestion,commandRecovery} from '../src/server/orchestration/store.js';
import {callOrchestrationTool,orchestrationToolsForRun} from '../src/server/orchestration/tools.js';
import {consultationInput} from '../src/server/orchestration/prompts.js';
import type {CommandRecord,TaskRecord,ToolScope,PeerConsultationRecord,ScheduleInput} from '../src/server/orchestration/types.js';
const cleanup:(()=>void)[]=[];
afterEach(()=>{for(const close of cleanup.splice(0).reverse())close();});
function fixture(policy:'peer-v1'|'user-input-v1'='peer-v1',maxMainTurns=16){
  const directory=mkdtempSync(join(tmpdir(),'orchestration-p8-store-')),path=join(directory,'state.sqlite');
  let now=1000,store=new OrchestrationStore(path,{now:()=>now});
  cleanup.push(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const run=store.createRun({objective:'Verify the calculation using accepted expert context.',coordinationPolicy:policy,limits:{maxMainTurns}});
  let lease=store.acquireLease(run.id,'owner',10000);
  const snapshot=()=>store.snapshot(run.id),scope=(command:CommandRecord):ToolScope=>({runId:run.id,commandId:command.id,owner:lease.owner,epoch:lease.epoch});
  const claim=(command:CommandRecord)=>{store.claimCommand(lease,command.id);store.bindThread(lease,command.id,command.threadId??`thread-${command.id}`);store.beginSubmission(lease,command.id);return store.ackCommand(lease,command.id,`turn-${command.id}`);};
  const main=()=>claim(store.schedule(lease,[],[{dedupeKey:`main:${snapshot().run.mainTurns+1}`,role:'main',input:'Review the durable state.'}])[0]);
  const finish=(command:CommandRecord)=>store.finishCommand(lease,command.id,{status:'completed',text:'Main yielded.'});
  const worker=(task:TaskRecord)=>claim(store.schedule(lease,[],[{dedupeKey:`worker:${task.id}:${task.attempt}:${task.workerRound}`,role:'worker',taskId:task.id,input:'Compute or ask.',expectedRevision:task.revision,dependencyBindings:[],workerRound:task.workerRound,clarificationBindings:clarificationBindingsFor(snapshot(),task)}])[0]);
  const result=(command:CommandRecord)=>store.finishCommand(lease,command.id,{status:'completed',text:JSON.stringify({kind:'result',taskId:command.taskId,attempt:command.attempt,answer:'130',evidence:'400 - 270 = 130',question:null})});
  const ask=(task:TaskRecord)=>{const command=worker(task);store.finishCommand(lease,command.id,{status:'completed',text:JSON.stringify({kind:'question',taskId:task.id,attempt:task.attempt,answer:null,evidence:null,question:'How does the accepted cost formula apply?'})},{question:'How does the accepted cost formula apply?'});return snapshot().clarifications!.find(q=>q.sourceCommandId===command.id)!;};
  const seed=(sourceCount=1)=>{const command=main();store.planRun(scope(command),{requestId:'plan',mode:'delegated',reason:'Independent computation.',acceptance:'Use supplied facts.',ownWork:'Check arithmetic.'});const tasks=Array.from({length:sourceCount+1},(_,i)=>store.delegate(scope(command),{requestId:`task_${i}`,taskKey:`task_${i}`,capability:'analysis',instruction:'Compute with supplied cost formula.',acceptance:'Explain every assumption.'}));finish(command);const peer=tasks[0],sources=tasks.slice(1);result(worker(peer));const questions=sources.map(ask);const review=main(),artifact=snapshot().artifacts[0];store.review(scope(review),{requestId:'accept-peer',taskId:peer.id,resultId:artifact.id,decision:'accept',reason:'Checked accepted formula.'});return {peer:snapshot().tasks[0],sources,questions,main:review,artifact};};
  const consult=(setup:ReturnType<typeof seed>,questionId=setup.questions[0].id,requestId=`consult_${questionId}`)=>store.consultPeer(scope(setup.main),{requestId,questionId,targetTaskId:setup.peer.id,targetResultId:setup.artifact.id,reason:'Check the formula interpretation against this exact accepted result.'});
  const scheduleInput=(request:PeerConsultationRecord):ScheduleInput=>({dedupeKey:`consultation:${request.id}:1`,role:'worker',kind:'consultation',consultationId:request.id,consultationAttempt:1,taskId:request.targetTaskId,input:consultationInput(request),expectedRevision:request.context.targetTask.revision,dependencyBindings:[{taskId:request.targetTaskId,taskRevision:request.context.targetTask.revision,attempt:request.context.targetTask.attempt,resultId:request.targetResultId,sha256:request.context.targetArtifact.sha256}],workerRound:request.context.targetTask.workerRound??0,clarificationBindings:request.context.targetArtifact.clarificationBindings??[]});
  const peer=(request:PeerConsultationRecord)=>claim(store.schedule(lease,[],[scheduleInput(request)])[0]);
  const reply=(command:CommandRecord,decision:'answer'|'unable'='answer')=>{const peerReply={decision,text:decision==='answer'?'The accepted formula gives total cost 270.':'The accepted context cannot establish cost.',evidence:'The frozen accepted artifact and contract were checked.'};const raw=JSON.stringify({consultationId:command.consultationId,...peerReply});store.finishCommand(lease,command.id,{status:'completed',text:raw},{peerReply});return {record:snapshot().peerReplies!.find(value=>value.commandId===command.id)!,raw,peerReply};};
  const release=()=>store.releaseLease(lease),acquire=()=>{now+=10001;lease=store.acquireLease(run.id,`owner-${now}`,10000);};
  return {path,run,snapshot,scope,claim,main,finish,worker,result,ask,seed,consult,scheduleInput,peer,reply,release,acquire,get store(){return store;},get lease(){return lease;},reopen:()=>{store.close();store=new OrchestrationStore(path,{now:()=>now});},advance:()=>{now+=10001;}};
}

it('freezes intent without execution, then adopts exact peer evidence without changing the accepted target or task attempt',()=>{
  const f=fixture(),seed=f.seed(),before=f.snapshot(),request=f.consult(seed);
  expect(request.context.targetContext).toContain(seed.peer.instruction);expect(request.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(f.snapshot().commands).toEqual(before.commands);expect(pendingPeerConsultations(f.snapshot())).toEqual([request]);
  expect(f.consult(seed)).toEqual(request);expect(()=>f.store.consultPeer(f.scope(seed.main),{requestId:`consult_${seed.questions[0].id}`,questionId:request.questionId,targetTaskId:seed.peer.id,targetResultId:seed.artifact.id,reason:'Changed.'})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
  expect(()=>f.store.answerQuestion(f.scope(seed.main),{requestId:'bypass',questionId:request.questionId,decision:'answer',text:'Bypass review.',evidenceResultIds:[]})).toThrow(expect.objectContaining({code:'PEER_REVIEW_REQUIRED'}));
  expect(()=>f.store.schedule(f.lease,[],[f.scheduleInput(request)])).toThrow(expect.objectContaining({code:'MAIN_WORKER_CONFLICT'}));
  f.finish(seed.main);f.reopen();const peer=f.peer(request);expect(peer).toMatchObject({role:'worker',kind:'consultation',workerProtocol:'consultation-v1',attempt:1,consultationAttempt:1});
  const frozen=f.snapshot().tasks.find(task=>task.id===seed.peer.id);expect(frozen).toEqual(seed.peer);
  const output=f.reply(peer);expect(f.snapshot().tasks.find(task=>task.id===seed.peer.id)).toEqual(seed.peer);expect(f.snapshot().artifacts).toEqual(before.artifacts);expect(unreviewedPeerReplies(f.snapshot())).toHaveLength(1);
  f.store.finishCommand(f.lease,peer.id,{status:'completed',text:output.raw},{peerReply:output.peerReply});expect(f.snapshot().peerReplies).toHaveLength(1);
  f.reopen();const main=f.main(),input={requestId:'adopt',consultationId:request.id,replyId:output.record.id,decision:'adopt' as const,text:'I checked the accepted formula: use total cost 270.'};
  const review=f.store.reviewPeer(f.scope(main),input);expect(f.store.reviewPeer(f.scope(main),input)).toEqual(review);expect(()=>f.store.reviewPeer(f.scope(main),{...input,text:'Changed.'})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
  const question=f.snapshot().clarifications![0];expect(question.reply?.peerBindings).toEqual([{consultationId:request.id,replyId:output.record.id,reviewId:review.id,sha256:review.sha256}]);
  expect(peerEvidenceForQuestion(f.snapshot(),question)[0]).toEqual({consultation:request,reply:output.record,review});expect(unresolvedPeerConsultations(f.snapshot())).toEqual([]);
  f.finish(main);const source=f.snapshot().tasks.find(task=>task.id===seed.sources[0].id)!;expect(source).toMatchObject({attempt:1,revision:1,workerRound:1});f.result(f.worker(source));
  const final=f.main(),artifact=f.snapshot().artifacts.find(value=>value.taskId===source.id)!;f.store.review(f.scope(final),{requestId:'accept-source',taskId:source.id,resultId:artifact.id,decision:'accept',reason:'Verified against adopted evidence.'});f.store.complete(f.scope(final),{requestId:'complete',report:'Profit is 130.',ownContribution:'Independently verified the formula and subtraction.',acceptedResultIds:[seed.artifact.id,artifact.id]});f.finish(final);
  const done=f.snapshot(),hash=finalReportDigest(done)!;expect(hash).toMatch(/^[a-f0-9]{64}$/);
  for(const table of ['peerConsultations','peerReplies','peerReviews'] as const){const corrupt=structuredClone(done);corrupt[table]![0].sha256='f'.repeat(64);expect(()=>finalReportDigest(corrupt)).toThrow();}
  f.release();f.store.acceptUiReport(f.run.id,{requestId:'human',expectedRevision:0,reportDigest:hash,decision:'accept',reason:'The exact consultation and main adoption chain was verified.'});f.reopen();expect(finalReportDigest(f.snapshot())).toBe(hash);
});

it('requires rejection before independently answering an unable peer and keeps rejected advice out of the worker binding',()=>{
  const f=fixture(),seed=f.seed(),request=f.consult(seed);f.finish(seed.main);const peer=f.peer(request),reply=f.reply(peer,'unable').record,main=f.main();
  expect(()=>f.store.reviewPeer(f.scope(main),{requestId:'wrong-adopt',consultationId:request.id,replyId:reply.id,decision:'adopt',text:'Invent certainty.'})).toThrow(expect.objectContaining({code:'PEER_UNABLE_NOT_ADOPTABLE'}));
  const review=f.store.reviewPeer(f.scope(main),{requestId:'reject',consultationId:request.id,replyId:reply.id,decision:'reject',text:'The peer cannot establish the missing fact.'});expect(review.decision).toBe('reject');
  const answer=f.store.answerQuestion(f.scope(main),{requestId:'independent-unable',questionId:request.questionId,decision:'unable',text:'User must supply the missing cost.',evidenceResultIds:[]});f.finish(main);f.release();
  expect(answer.reply?.peerBindings).toBeUndefined();expect(f.snapshot().run.status).toBe('running');expect(f.snapshot().artifacts).toHaveLength(1);
  f.store.requestUiInput(f.run.id,{requestId:'user',questionId:request.questionId,expectedSubmissionCount:0,text:'Confirmed cost 270.'});expect(f.snapshot().userInputs).toHaveLength(1);
});

it('blocks unknown, recovers exact terminal once, and keeps consultation retries on a separate bounded attempt counter',()=>{
  const f=fixture(),seed=f.seed(),request=f.consult(seed);f.finish(seed.main);const source=f.peer(request);f.store.markUnknown(f.lease,source.id,'RPC_TIMEOUT');f.release();
  const unknown=f.snapshot();expect(()=>f.store.requestUiRetry(f.run.id,{requestId:'blind',commandId:source.id,reason:'Never resend uncertain peer.'})).toThrow(expect.objectContaining({code:'RECONCILIATION_REQUIRED'}));expect(f.snapshot()).toEqual(unknown);
  f.acquire();f.store.finishCommand(f.lease,source.id,{status:'interrupted',text:null});f.release();const failed=f.snapshot();
  expect(failed.tasks.find(value=>value.id===seed.peer.id)).toEqual(seed.peer);expect(commandRecovery(failed,failed.commands.find(value=>value.id===source.id)!)).toMatchObject({retryable:true,remainingAttempts:1});
  const args={requestId:'retry',commandId:source.id,reason:'Retry the confirmed interrupted consultation.'};f.store.requestUiRetry(f.run.id,args);const queued=f.snapshot();expect(f.store.requestUiRetry(f.run.id,args).replayed).toBe(true);
  const retry=queued.commands.find(value=>value.retryOf===source.id)!;expect(retry).toMatchObject({kind:'consultation',consultationId:request.id,consultationAttempt:2,attempt:1,input:source.input});expect(retry.clientMessageId).not.toBe(source.clientMessageId);expect(queued.tasks.find(value=>value.id===seed.peer.id)).toEqual(seed.peer);
  f.reopen();f.acquire();f.reply(f.claim(retry));expect(f.snapshot().peerReplies).toHaveLength(1);expect(f.snapshot().artifacts).toEqual(failed.artifacts);
  const target=f.snapshot().commands.find(value=>value.id===retry.id)!;expect(commandRecovery(f.snapshot(),target).remainingAttempts).toBe(0);
});

it.each(['not-submitted','failed-before-thread','invalid-disposition','wrong-consultation','question-output'])('preserves the accepted target on peer failure: %s',mode=>{
  const f=fixture(),seed=f.seed(),request=f.consult(seed);f.finish(seed.main);const queued=f.store.schedule(f.lease,[],[f.scheduleInput(request)])[0];
  f.store.claimCommand(f.lease,queued.id);
  if(mode==='not-submitted'){f.acquire();f.store.recoverNotSubmitted(f.lease,queued.id);}
  else if(mode==='failed-before-thread')f.store.failBeforeSubmission(f.lease,queued.id,'PREPARATION_FAILED');
  else{
    f.store.bindThread(f.lease,queued.id,'peer-thread');f.store.beginSubmission(f.lease,queued.id);f.store.ackCommand(f.lease,queued.id,'peer-turn');
    const peerReply={decision:'answer' as const,text:'270',evidence:'Checked.'};const raw=mode==='question-output'?JSON.stringify({kind:'question',question:'Recursive question'}):JSON.stringify({consultationId:mode==='wrong-consultation'?'foreign':request.id,...peerReply});
    f.store.finishCommand(f.lease,queued.id,{status:'completed',text:raw},mode==='invalid-disposition'?{}:{peerReply});
  }
  expect(f.snapshot().tasks.find(value=>value.id===seed.peer.id)).toEqual(seed.peer);expect(f.snapshot().artifacts).toHaveLength(1);expect(f.snapshot().peerReplies).toEqual([]);expect(f.snapshot().run.status).toBe('blocked');
});

it('enforces run and question budgets, exact frozen targets, scope fences and old catalogs',()=>{
  const f=fixture(),seed=f.seed(3),request=f.consult(seed);
  expect(orchestrationToolsForRun(f.run)).toHaveLength(10);
  expect(()=>f.consult(seed,request.questionId,'duplicate')).toThrow(expect.objectContaining({code:'QUESTION_CONSULTATION_LIMIT'}));
  f.consult(seed,seed.questions[1].id);expect(()=>f.consult(seed,seed.questions[2].id)).toThrow(expect.objectContaining({code:'CONSULTATION_LIMIT'}));
  expect(()=>f.store.consultPeer(f.scope(seed.main),{requestId:'self',questionId:seed.questions[2].id,targetTaskId:seed.sources[2].id,targetResultId:seed.artifact.id,reason:'Self.'})).toThrow(expect.objectContaining({code:'PEER_SELF_CONSULTATION'}));
  expect(()=>f.store.consultPeer(f.scope(seed.main),{requestId:'wrong-target',questionId:seed.questions[2].id,targetTaskId:seed.sources[1].id,targetResultId:seed.artifact.id,reason:'Wrong result.'})).toThrow(expect.objectContaining({code:'PEER_TARGET_NOT_ACCEPTED'}));
  const invalid={requestId:'forged',questionId:request.questionId,targetTaskId:seed.peer.id,targetResultId:seed.artifact.id,reason:'Reason.',owner:'forged'};
  expect(callOrchestrationTool(f.store,f.scope(seed.main),'consult_peer',invalid).content[0].text).toContain('INVALID_TOOL_ARGUMENTS');
  const old=fixture('user-input-v1'),oldMain=old.main();expect(orchestrationToolsForRun(old.run)).toHaveLength(8);const {owner:_owner,...args}=invalid;
  expect(callOrchestrationTool(old.store,old.scope(oldMain),'consult_peer',args).content[0].text).toContain('PEER_UNSUPPORTED');
  const scope=f.scope(seed.main);f.acquire();expect(()=>f.store.consultPeer(scope,args)).toThrow(expect.objectContaining({code:'STALE_LEASE'}));
});

it('rejects frozen binding changes transactionally and never uses the target normal-task unique slot',()=>{
  const f=fixture(),seed=f.seed(),request=f.consult(seed);f.finish(seed.main);const input=f.scheduleInput(request),before=f.snapshot();
  for(const invalid of [{...input,dependencyBindings:[]},{...input,workerRound:1},{...input,expectedRevision:2},{...input,consultationAttempt:2 as const}]){expect(()=>f.store.schedule(f.lease,before.events.filter(value=>!value.handled).map(value=>value.sequence),[invalid])).toThrow();expect(f.snapshot()).toEqual(before);}
  const peer=f.peer(request);expect(peer.attempt).toBe(seed.peer.attempt);expect(f.snapshot().commands.filter(value=>value.taskId===seed.peer.id)).toHaveLength(2);
  const args={requestId:'worker-consult',questionId:request.questionId,targetTaskId:seed.peer.id,targetResultId:seed.artifact.id,reason:'Recursive attempt.'};expect(()=>f.store.consultPeer(f.scope(peer),args)).toThrow(expect.objectContaining({code:'INVALID_SCOPE'}));
});

it('migrates v7 without changing old bytes and prevents edits to all new peer records',()=>{
  const old=fixture('user-input-v1'),seed=old.seed();old.finish(seed.main);old.store.close();
  const raw=new DatabaseSync(old.path);raw.exec('DROP TABLE command_usage_responses;DROP TABLE command_usage_reads;DROP TABLE run_cancellations;DROP TABLE peer_reviews;DROP TABLE peer_replies;DROP TABLE peer_consultations;DROP INDEX command_consultation_attempt;PRAGMA user_version=7;');
  const tables=['runs','tasks','commands','artifacts','clarifications','tool_requests','ui_requests','user_inputs','user_input_resolutions'];const bytes=Object.fromEntries(tables.map(table=>[table,raw.prepare(`SELECT * FROM ${table}`).all()]));raw.close();
  expect(()=>old.reopen()).toThrow(expect.objectContaining({code:'MIGRATION_LEASE_ACTIVE'}));old.advance();old.reopen();const migrated=new DatabaseSync(old.path);try{expect(migrated.prepare('PRAGMA user_version').get()?.user_version).toBe(17);for(const table of tables)expect(migrated.prepare(`SELECT * FROM ${table}`).all()).toEqual(bytes[table]);}finally{migrated.close();}expect(old.snapshot().run.peerPolicy).toBeUndefined();
  const f=fixture(),s=f.seed(),request=f.consult(s);f.finish(s.main);const output=f.reply(f.peer(request)),main=f.main();f.store.reviewPeer(f.scope(main),{requestId:'adopt',consultationId:request.id,replyId:output.record.id,decision:'adopt',text:'Checked the formula.'});f.finish(main);f.release();
  const db=new DatabaseSync(f.path);try{for(const table of ['peer_consultations','peer_replies','peer_reviews']){expect(()=>db.exec(`UPDATE ${table} SET body=body`)).toThrow();expect(()=>db.exec(`DELETE FROM ${table}`)).toThrow();}}finally{db.close();}
});

it('does not reset peer budget after a second failure and preserves an independent run blocker',()=>{
  const f=fixture(),seed=f.seed(),request=f.consult(seed);f.finish(seed.main);const source=f.peer(request);f.store.finishCommand(f.lease,source.id,{status:'failed',text:null});f.release();
  f.store.requestUiRetry(f.run.id,{requestId:'retry',commandId:source.id,reason:'One remaining consultation attempt.'});f.acquire();const retry=f.claim(f.snapshot().commands.find(value=>value.retryOf===source.id)!);f.store.finishCommand(f.lease,retry.id,{status:'failed',text:null});f.release();
  const before=f.snapshot();expect(commandRecovery(before,before.commands.find(value=>value.id===retry.id)!)).toMatchObject({retryable:false,remainingAttempts:0});
  expect(()=>f.store.requestUiRetry(f.run.id,{requestId:'third',commandId:retry.id,reason:'Cannot reset budget.'})).toThrow(expect.objectContaining({code:'CONSULTATION_ATTEMPT_LIMIT'}));expect(f.snapshot()).toEqual(before);expect(before.tasks.find(task=>task.id===seed.peer.id)).toEqual(seed.peer);
  const independent=fixture(),s=independent.seed(),r=independent.consult(s);independent.finish(s.main);const c=independent.peer(r);independent.store.finishCommand(independent.lease,c.id,{status:'failed',text:null});independent.store.blockRun(independent.lease,'INDEPENDENT_BLOCK');independent.release();
  expect(()=>independent.store.requestUiRetry(independent.run.id,{requestId:'retry',commandId:c.id,reason:'Must preserve independent blocker.'})).toThrow(expect.objectContaining({code:'RUN_BLOCKED'}));
});

it('blocks cross-run targets, wrong reply IDs, absent review budget and peer dispatch during another external-input wait',()=>{
  const f=fixture(),seed=f.seed(2),foreign=fixture(),other=foreign.seed();
  expect(()=>f.store.consultPeer(f.scope(seed.main),{requestId:'foreign',questionId:seed.questions[0].id,targetTaskId:other.peer.id,targetResultId:other.artifact.id,reason:'Cross-run evidence is forbidden.'})).toThrow(expect.objectContaining({code:'TASK_NOT_FOUND'}));
  const request=f.consult(seed);f.store.answerQuestion(f.scope(seed.main),{requestId:'other-unable',questionId:seed.questions[1].id,decision:'unable',text:'User must provide information for the other task.',evidenceResultIds:[]});f.finish(seed.main);
  expect(()=>f.store.schedule(f.lease,[],[f.scheduleInput(request)])).toThrow(expect.objectContaining({code:'USER_INPUT_REQUIRED'}));
  const bounded=fixture('peer-v1',2),s=bounded.seed();expect(()=>bounded.consult(s)).toThrow(expect.objectContaining({code:'MAIN_TURN_LIMIT'}));
  const g=fixture(),sg=g.seed(),rg=g.consult(sg);g.finish(sg.main);const output=g.reply(g.peer(rg)),main=g.main();
  expect(()=>g.store.reviewPeer(g.scope(main),{requestId:'wrong-reply',consultationId:rg.id,replyId:'foreign',decision:'adopt',text:'Wrong reply.'})).toThrow(expect.objectContaining({code:'PEER_REPLY_NOT_FOUND'}));
  const before=g.snapshot();g.store.reviewPeer(g.scope(main),{requestId:'reject',consultationId:rg.id,replyId:output.record.id,decision:'reject',text:'Not sufficient.'});
  expect(g.snapshot().tasks).toEqual(before.tasks);expect(g.snapshot().clarifications).toEqual(before.clarifications);
});

function failedPeerBatch(){
  const f=fixture(),seed=f.seed(2),requests=seed.questions.map(question=>f.consult(seed,question.id));f.finish(seed.main);
  const queued=f.store.schedule(f.lease,[],requests.map(f.scheduleInput)),commands=queued.map(f.claim);
  // Both turns are dispatched before either terminal arrives, as in a real
  // parallel batch; claiming after the first failure would already be blocked.
  for(const command of commands)f.store.finishCommand(f.lease,command.id,{status:'failed',text:null});
  f.release();return {f,seed,commands};
}

it.each([[0,1],[1,0]])('prepares both failed consultation retries in order %s then %s without a blocked queue deadlock',(first,second)=>{
  const {f,seed,commands}=failedPeerBatch(),before=f.snapshot();
  const prepare=(index:number)=>f.store.requestUiRetry(f.run.id,{requestId:`retry-${index}`,commandId:commands[index].id,reason:'Retry this exact failed consultation.'});
  prepare(first);let snapshot=f.snapshot();expect(snapshot.run.status).toBe('blocked');
  expect(commandRecovery(snapshot,snapshot.commands.find(value=>value.id===commands[second].id)!)).toMatchObject({retryable:true,remainingAttempts:1});
  expect(()=>f.store.requestUiResume(f.run.id,{requestId:'too-early',mode:'continuous'})).toThrow(expect.objectContaining({code:'RUN_NOT_RUNNING'}));
  prepare(second);snapshot=f.snapshot();expect(snapshot.run.status).toBe('running');expect(f.store.uiState(f.run.id).control.intent).toBe('paused');
  const retries=snapshot.commands.filter(value=>value.status==='queued');expect(retries).toHaveLength(2);expect(retries.every(value=>value.kind==='consultation'&&value.consultationAttempt===2)).toBe(true);
  expect(snapshot.tasks).toEqual(before.tasks);expect(snapshot.artifacts).toEqual(before.artifacts);expect(snapshot.tasks.find(task=>task.id===seed.peer.id)).toEqual(seed.peer);
  expect(f.store.requestUiResume(f.run.id,{requestId:'resume-both',mode:'continuous'}).replayed).toBe(false);
  f.acquire();const claimed=retries.map(f.claim);for(const command of claimed)f.reply(command);
  expect(f.snapshot().peerReplies).toHaveLength(2);expect(f.snapshot().tasks).toEqual(before.tasks);expect(f.snapshot().artifacts).toEqual(before.artifacts);
});

it.each(['capacity','main','ordinary-worker'] as const)('uses the same retry eligibility and transaction guard for a %s backlog',kind=>{
  const {f,commands}=failedPeerBatch();f.store.requestUiRetry(f.run.id,{requestId:'retry-first',commandId:commands[0].id,reason:'Prepare one retry.'});
  // Inject only this private test ledger's backlog/limit to exercise the
  // fail-closed capacity and mixed-kind guards independently of scheduling.
  const raw=new DatabaseSync(f.path);
  try{
    if(kind==='capacity')raw.prepare("UPDATE runs SET body=json_set(body,'$.limits.maxParallelWorkers',1) WHERE id=?").run(f.run.id);
    else{
      const row=raw.prepare("SELECT id,body FROM commands WHERE status='queued'").get()!,command=JSON.parse(String(row.body)) as CommandRecord;
      delete command.kind;delete command.consultationId;delete command.consultationAttempt;command.workerProtocol='clarification-v1';
      if(kind==='main'){command.role='main';command.taskId=null;command.attempt=null;command.taskRevision=null;command.dependencyBindings=[];delete command.workerProtocol;delete command.workerRound;delete command.clarificationBindings;}
      // An ordinary worker uses another task, so its normal task unique index
      // does not collide with the accepted target's historical execution.
      else{command.taskId=f.snapshot().tasks.find(task=>task.id!==commands[0].taskId)!.id;command.attempt=2;}
      raw.prepare('UPDATE commands SET role=?,task_id=?,attempt=?,body=? WHERE id=?').run(command.role,command.taskId,command.attempt,JSON.stringify(command),String(row.id));
    }
  }finally{raw.close();}
  const before=f.snapshot(),source=before.commands.find(value=>value.id===commands[1].id)!;
  expect(commandRecovery(before,source).retryable).toBe(false);expect(f.store.recovery(f.run.id)[source.id].retryable).toBe(false);
  expect(()=>f.store.requestUiRetry(f.run.id,{requestId:'retry-second',commandId:source.id,reason:'Cannot exceed or mix the queued batch.'})).toThrow(expect.objectContaining({code:kind==='capacity'?'WORKER_CAPACITY':'PEER_BATCH_CONFLICT'}));
  expect(f.snapshot()).toEqual(before);
});
