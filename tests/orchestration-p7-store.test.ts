import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {OrchestrationStore,awaitingUserInput,clarificationBindingsFor,effectiveClarification,finalReportDigest,pendingUserInputs,unresolvedClarifications} from '../src/server/orchestration/store.js';
import {callOrchestrationTool,orchestrationToolsForRun} from '../src/server/orchestration/tools.js';
import type {CommandRecord,TaskRecord,ToolScope} from '../src/server/orchestration/types.js';
const cleanup:(()=>void)[]=[];
afterEach(()=>{for(const close of cleanup.splice(0).reverse())close();});
function fixture(policy:'user-input-v1'|'interactive-v1'='user-input-v1',maxMainTurns=8){
  const directory=mkdtempSync(join(tmpdir(),'orchestration-p7-store-')),path=join(directory,'state.sqlite');
  let now=1000,store=new OrchestrationStore(path,{now:()=>now});
  cleanup.push(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const run=store.createRun({objective:'Use confirmed costs only.',coordinationPolicy:policy,limits:{maxMainTurns}});
  let lease=store.acquireLease(run.id,'owner',10000);
  const snapshot=()=>store.snapshot(run.id),scope=(command:CommandRecord):ToolScope=>({runId:run.id,commandId:command.id,owner:lease.owner,epoch:lease.epoch});
  const claim=(command:CommandRecord)=>{store.claimCommand(lease,command.id);store.bindThread(lease,command.id,command.threadId??`thread-${command.id}`);store.beginSubmission(lease,command.id);return store.ackCommand(lease,command.id,`turn-${command.id}`);};
  const main=()=>claim(store.schedule(lease,[],[{dedupeKey:`main:${snapshot().run.mainTurns+1}`,role:'main',input:'Review the durable state.'}])[0]);
  const finish=(command:CommandRecord)=>store.finishCommand(lease,command.id,{status:'completed',text:'Main yielded.'});
  const worker=(task:TaskRecord)=>claim(store.schedule(lease,[],[{dedupeKey:`worker:${task.id}:${task.attempt}:${task.workerRound}`,role:'worker',taskId:task.id,input:'Compute or ask.',expectedRevision:task.revision,dependencyBindings:[],workerRound:task.workerRound,clarificationBindings:clarificationBindingsFor(snapshot(),task)}])[0]);
  const seed=(count=1)=>{const command=main();store.planRun(scope(command),{requestId:'plan',mode:'delegated',reason:'Independent computation.',acceptance:'Use supplied facts.',ownWork:'Check arithmetic.'});const tasks=Array.from({length:count},(_,i)=>store.delegate(scope(command),{requestId:`task_${i}`,taskKey:`task_${i}`,capability:'analysis',instruction:'Compute profit.',acceptance:'Use confirmed cost.'}));finish(command);return tasks;};
  const ask=(task:TaskRecord)=>{const command=worker(task);store.finishCommand(lease,command.id,{status:'completed',text:JSON.stringify({kind:'question',taskId:task.id,attempt:task.attempt,answer:null,evidence:null,question:'What is the total cost?'})},{question:'What is the total cost?'});return snapshot().clarifications!.find(q=>q.taskId===task.id)!;};
  const unable=(questionId:string)=>{const command=main();store.answerQuestion(scope(command),{requestId:`unable_${questionId}`,questionId,decision:'unable',text:'The cost was not supplied.',evidenceResultIds:[]});finish(command);return snapshot().clarifications!.find(q=>q.id===questionId)!;};
  const release=()=>store.releaseLease(lease),acquire=()=>{now+=10001;lease=store.acquireLease(run.id,`owner-${now}`,10000);};
  const input=(questionId:string,text='270',expectedSubmissionCount=0,requestId=`input_${questionId}_${expectedSubmissionCount}`)=>store.requestUiInput(run.id,{requestId,questionId,text,expectedSubmissionCount});
  const resolve=(questionId:string,decision:'answer'|'unable'='answer')=>{const command=main(),submitted=pendingUserInputs(snapshot()).find(value=>value.questionId===questionId)!;const args={requestId:`resolve_${submitted.id}`,questionId,inputId:submitted.id,decision,text:decision==='answer'?'Use user-provided cost 270.':'The input still omits cost.',evidenceResultIds:[]};const result=store.resolveQuestion(scope(command),args);return {command,args,result};};
  return {path,run,snapshot,scope,claim,main,finish,worker,seed,ask,unable,release,acquire,input,resolve,get store(){return store;},get lease(){return lease;},reopen:()=>{store.close();store=new OrchestrationStore(path,{now:()=>now});},advance:()=>{now+=10001;}};
}

it('keeps original unable and terminal bytes while appending exact idempotent input/resolution provenance',()=>{
  const f=fixture(),q=f.unable(f.ask(f.seed()[0]).id);f.release();
  const before=f.snapshot();expect(awaitingUserInput(before)).toBe(true);expect(before.run.status).toBe('running');
  expect(f.store.userInputControls(f.run.id)[q.id]).toEqual({canSubmit:true,remainingSubmissions:2,reasonCode:null});
  expect(f.input(q.id)).toMatchObject({replayed:false});const submitted=f.snapshot();
  expect(f.input(q.id)).toMatchObject({replayed:true});expect(f.snapshot()).toEqual(submitted);
  expect(()=>f.input(q.id,'different',0)).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
  expect(()=>f.input(q.id,'270',0,'new-stale')).toThrow(expect.objectContaining({code:'INPUT_COUNT_MISMATCH'}));
  expect(f.store.userInputControls(f.run.id)[q.id].reasonCode).toBe('USER_INPUT_PENDING');
  expect(submitted.commands).toEqual(before.commands);expect(pendingUserInputs(submitted)).toHaveLength(1);expect(awaitingUserInput(submitted)).toBe(false);
  f.reopen();f.acquire();const resolved=f.resolve(q.id);
  expect(f.store.resolveQuestion(f.scope(resolved.command),resolved.args)).toEqual(resolved.result);
  expect(()=>f.store.resolveQuestion(f.scope(resolved.command),{...resolved.args,text:'A changed answer.'})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
  expect(()=>f.store.resolveQuestion(f.scope(resolved.command),{...resolved.args,requestId:'new-resolution'})).toThrow(expect.objectContaining({code:'QUESTION_NOT_UNRESOLVED'}));
  f.finish(resolved.command);const snapshot=f.snapshot(),effective=effectiveClarification(snapshot,q);
  expect(snapshot.clarifications![0]).toEqual(q);expect(snapshot.tasks[0]).toMatchObject({attempt:1,revision:1,workerRound:1,status:'queued'});
  expect(effective).toMatchObject({status:'answered',originalUnable:q.reply,sha256:resolved.result.sha256});expect(effective.userInputs).toHaveLength(1);
  expect(unresolvedClarifications(snapshot)).toEqual([]);expect(clarificationBindingsFor(snapshot,snapshot.tasks[0])).toEqual([{questionId:q.id,sha256:resolved.result.sha256}]);
  const command=f.worker(snapshot.tasks[0]);f.store.finishCommand(f.lease,command.id,{status:'completed',text:JSON.stringify({kind:'result',taskId:command.taskId,attempt:1,answer:'130',evidence:'400 - 270 = 130',question:null})});
  const artifact=f.snapshot().artifacts[0],main=f.main();f.store.review(f.scope(main),{requestId:'accept',taskId:command.taskId!,resultId:artifact.id,decision:'accept',reason:'Checked.'});
  f.store.complete(f.scope(main),{requestId:'complete',report:'Profit 130.',ownContribution:'I checked subtraction.',acceptedResultIds:[artifact.id]});f.finish(main);
  const done=f.snapshot(),hash=finalReportDigest(done);expect(hash).toMatch(/^[a-f0-9]{64}$/);
  for(const field of ['input','resolution','original'] as const){const tampered=structuredClone(done);if(field==='input')tampered.userInputs![0].text='999';else if(field==='resolution')tampered.userInputResolutions![0].text='999';else tampered.clarifications![0].reply!.text='999';expect(()=>finalReportDigest(tampered)).toThrow();}
  f.release();f.store.acceptUiReport(f.run.id,{requestId:'human',expectedRevision:0,reportDigest:hash!,decision:'accept',reason:'Verified user-supplied assumption.'});
  f.reopen();expect(finalReportDigest(f.snapshot())).toBe(hash);
});

it('retains a rejected first supplement and terminates after the second rejected supplement',()=>{
  const f=fixture(),q=f.unable(f.ask(f.seed()[0]).id);f.release();f.input(q.id,'unclear');f.acquire();const first=f.resolve(q.id,'unable');f.finish(first.command);
  expect(awaitingUserInput(f.snapshot())).toBe(true);expect(f.snapshot().tasks[0].workerRound).toBe(0);f.release();
  expect(f.store.userInputControls(f.run.id)[q.id]).toEqual({canSubmit:true,remainingSubmissions:1,reasonCode:null});
  f.input(q.id,'still unclear',1);f.acquire();const second=f.resolve(q.id,'unable');f.finish(second.command);f.release();
  expect(f.snapshot().run).toMatchObject({status:'blocked',blockedReason:'USER_INPUT_EXHAUSTED',blockedByCommandId:null});
  expect(f.snapshot().tasks[0]).toMatchObject({status:'failed',attempt:1,workerRound:0});expect(f.snapshot().artifacts).toEqual([]);
  expect(f.snapshot().userInputResolutions).toHaveLength(2);expect(f.snapshot().clarifications![0]).toEqual(q);
  expect(f.store.userInputControls(f.run.id)[q.id].reasonCode).toBe('USER_INPUT_EXHAUSTED');
  expect(()=>f.input(q.id,'270',2)).toThrow();
});

it('requires idle ownership, no uncertainty, no independent blocker and remaining main budget before accepting input',()=>{
  const f=fixture(),q=f.unable(f.ask(f.seed()[0]).id);
  expect(()=>f.input(q.id)).toThrow(expect.objectContaining({code:'LEASE_BUSY'}));f.release();
  expect(()=>f.store.requestUiInput(f.run.id,{requestId:'busy',questionId:q.id,expectedSubmissionCount:0,text:'270'},false)).toThrow(expect.objectContaining({code:'SERVICE_BUSY'}));
  f.acquire();const main=f.main();f.store.markUnknown(f.lease,main.id,'RPC_TIMEOUT');f.release();
  expect(()=>f.input(q.id)).toThrow(expect.objectContaining({code:'RECONCILIATION_REQUIRED'}));
  f.acquire();f.finish(main);f.store.blockRun(f.lease,'OPERATOR_BLOCK');f.release();expect(()=>f.input(q.id)).toThrow(expect.objectContaining({code:'RUN_BLOCKED'}));
  expect(f.snapshot().userInputs).toEqual([]);
  const capped=fixture('user-input-v1',2),question=capped.unable(capped.ask(capped.seed()[0]).id);capped.release();
  expect(()=>capped.input(question.id)).toThrow(expect.objectContaining({code:'MAIN_TURN_LIMIT'}));
});

it('gates exact task evidence, stale leases and MCP schemas without exposing the tool to P6',()=>{
  const old=fixture('interactive-v1'),oldMain=old.main();expect(orchestrationToolsForRun(old.run)).toHaveLength(7);
  const args={requestId:'resolve',questionId:'missing',inputId:'missing',decision:'answer' as const,text:'270',evidenceResultIds:[]};
  expect(callOrchestrationTool(old.store,old.scope(oldMain),'resolve_question',args).content[0].text).toContain('USER_INPUT_UNSUPPORTED');
  const f=fixture(),q=f.unable(f.ask(f.seed()[0]).id);f.release();f.input(q.id);f.acquire();const main=f.main(),scope=f.scope(main),input=pendingUserInputs(f.snapshot())[0],actual={...args,questionId:q.id,inputId:input.id};
  expect(orchestrationToolsForRun(f.run)).toHaveLength(8);
  for(const invalid of [{...actual,owner:'forged'},{...actual,text:'x'.repeat(8001)},{...actual,decision:'accept'}])expect(callOrchestrationTool(f.store,scope,'resolve_question',invalid).content[0].text).toContain('INVALID_TOOL_ARGUMENTS');
  expect(()=>f.store.resolveQuestion(scope,{...actual,evidenceResultIds:['foreign']})).toThrow(expect.objectContaining({code:'ARTIFACT_NOT_FOUND'}));
  const other=fixture(),otherMain=other.main();expect(()=>other.store.resolveQuestion(other.scope(otherMain),actual)).toThrow(expect.objectContaining({code:'CLARIFICATION_NOT_FOUND'}));
  f.advance();f.acquire();expect(()=>f.store.resolveQuestion(scope,actual)).toThrow(expect.objectContaining({code:'STALE_LEASE'}));
  expect(f.snapshot().userInputResolutions).toEqual([]);
});

it('migrates v6 without rewriting old question, receipt, artifact or command bytes and forbids append-table edits',()=>{
  const f=fixture('interactive-v1'),q=f.unable(f.ask(f.seed()[0]).id);f.store.close();
  const db=new DatabaseSync(f.path);db.exec('DROP TABLE command_usage_responses;DROP TABLE command_usage_reads;DROP TABLE run_cancellations;DROP TABLE peer_reviews;DROP TABLE peer_replies;DROP TABLE peer_consultations;DROP INDEX command_consultation_attempt;DROP TABLE user_input_resolutions;DROP TABLE user_inputs;PRAGMA user_version=6;');
  const tables=['runs','tasks','commands','artifacts','clarifications','tool_requests','ui_requests'];const bytes=Object.fromEntries(tables.map(table=>[table,db.prepare(`SELECT * FROM ${table}`).all()]));db.close();
  expect(()=>f.reopen()).toThrow(expect.objectContaining({code:'MIGRATION_LEASE_ACTIVE'}));f.advance();f.reopen();
  const migrated=new DatabaseSync(f.path);try{expect(migrated.prepare('PRAGMA user_version').get()?.user_version).toBe(17);for(const table of tables)expect(migrated.prepare(`SELECT * FROM ${table}`).all()).toEqual(bytes[table]);}finally{migrated.close();}
  expect(f.snapshot().run.userInputPolicy).toBeUndefined();expect(f.snapshot().run.blockedReason).toBe('CLARIFICATION_UNRESOLVED');
  expect(()=>f.input(q.id)).toThrow(expect.objectContaining({code:'USER_INPUT_UNSUPPORTED'}));
  const p7=fixture(),question=p7.unable(p7.ask(p7.seed()[0]).id);p7.release();p7.input(question.id);p7.acquire();const answer=p7.resolve(question.id);p7.finish(answer.command);p7.release();
  const raw=new DatabaseSync(p7.path);try{for(const table of ['user_inputs','user_input_resolutions']){expect(()=>raw.exec(`UPDATE ${table} SET body=body`)).toThrow();expect(()=>raw.exec(`DELETE FROM ${table}`)).toThrow();}}finally{raw.close();}
});

it('keeps multiple external questions independent and blocks other workers until every external gate is resolved',()=>{
  const f=fixture(),[a,b]=f.seed(2),qa=f.ask(a),qb=f.ask(b);f.unable(qa.id);f.unable(qb.id);f.release();
  f.input(qa.id);f.acquire();const first=f.resolve(qa.id);f.finish(first.command);
  expect(unresolvedClarifications(f.snapshot()).map(value=>value.id)).toEqual([qb.id]);expect(awaitingUserInput(f.snapshot())).toBe(true);
  const before=f.snapshot();expect(()=>f.worker(before.tasks[0])).toThrow(expect.objectContaining({code:'USER_INPUT_REQUIRED'}));expect(f.snapshot()).toEqual(before);
  f.release();f.input(qb.id);f.acquire();expect(awaitingUserInput(f.snapshot())).toBe(false);
  expect(()=>f.worker(f.snapshot().tasks[0])).toThrow(expect.objectContaining({code:'USER_INPUT_REQUIRED'}));
  const second=f.resolve(qb.id);f.finish(second.command);expect(unresolvedClarifications(f.snapshot())).toEqual([]);
  expect(f.worker(f.snapshot().tasks[0]).workerRound).toBe(1);
});

it('accepts a second valid supplement with a hash covering the rejected first supplement and fences worker resolution scopes',()=>{
  const f=fixture(),q=f.unable(f.ask(f.seed()[0]).id);f.release();f.input(q.id,'unclear');f.acquire();const first=f.resolve(q.id,'unable');f.finish(first.command);f.release();
  f.input(q.id,'270',1);f.acquire();const second=f.resolve(q.id);f.finish(second.command);
  const snapshot=f.snapshot(),effective=effectiveClarification(snapshot,q);expect(effective.userInputs).toHaveLength(2);expect(effective.userInputResolutions).toHaveLength(2);
  const corrupt=structuredClone(snapshot);corrupt.userInputResolutions![0].text='Altered first review';expect(()=>effectiveClarification(corrupt,q)).toThrow();
  const worker=f.worker(snapshot.tasks[0]);expect(()=>f.store.resolveQuestion(f.scope(worker),second.args)).toThrow(expect.objectContaining({code:'INVALID_SCOPE'}));
  expect(snapshot.tasks[0]).toMatchObject({attempt:1,workerRound:1});
});
