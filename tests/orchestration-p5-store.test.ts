import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {OrchestrationStore,finalReportDigest} from '../src/server/orchestration/store.js';
import {loadLeadSkill} from '../src/server/orchestration/lead-skill.js';
import type {CommandRecord,ToolScope} from '../src/server/orchestration/types.js';

const cleanups:(()=>void)[]=[];
afterEach(()=>{for(const close of cleanups.splice(0).reverse())close();});
function fixture(adaptive=true){
  const directory=mkdtempSync(join(tmpdir(),'orchestration-p5-store-')),filename=join(directory,'control.sqlite');
  let now=1000,store=new OrchestrationStore(filename,{now:()=>now});
  cleanups.push(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const run=store.createRun({objective:'Select and execute a justified strategy.',...(adaptive?{coordinationPolicy:'adaptive-v1' as const}:{})});
  let lease=store.acquireLease(run.id,'controller',1000);
  const snapshot=()=>store.snapshot(run.id);
  const scope=(command:CommandRecord):ToolScope=>({runId:run.id,commandId:command.id,owner:lease.owner,epoch:lease.epoch});
  const claim=(command:CommandRecord)=>{
    store.claimCommand(lease,command.id);store.bindThread(lease,command.id,command.threadId??`thread-${command.id}`);
    store.beginSubmission(lease,command.id);return store.ackCommand(lease,command.id,`turn-${command.id}`);
  };
  const main=()=>claim(store.schedule(lease,[],[{dedupeKey:`main:${snapshot().run.mainTurns+1}`,role:'main',input:'Choose the best execution strategy.'}])[0]);
  return {run,filename,snapshot,scope,claim,main,get store(){return store;},get lease(){return lease;},
    release:()=>store.releaseLease(lease),
    acquire:()=>{now+=1001;lease=store.acquireLease(run.id,`owner-${now}`,1000);},
    reopen:()=>{store.close();store=new OrchestrationStore(filename,{now:()=>now});},advance:()=>{now+=1001;},
  };
}
const plan={requestId:'plan',mode:'direct' as const,reason:'This bounded calculation has no useful independent subtasks.',acceptance:'Return a checked value with reasoning.',ownWork:'Compute independently and verify by another method.'};
const taskInput={requestId:'delegate',taskKey:'verify',capability:'verification' as const,instruction:'Independently check 17 + 25.',acceptance:'Return the value with evidence.'};
const completion={requestId:'complete',report:'17 + 25 = 42.',ownContribution:'Computed 17 + 20 + 5, then checked 42 - 25 = 17.',acceptedResultIds:[] as string[]};

it('preserves legacy defaults while UI creation pins the trusted adaptive skill descriptor',()=>{
  const f=fixture(false);expect(f.run.leadPolicy).toBeUndefined();expect(f.run.strategy).toBeUndefined();
  const created=f.store.createUiRun({requestId:'ui',objective:'A new adaptive task.',parallelWorkers:2}),run=f.store.snapshot(created.runId).run;
  const {id,version,sha256}=loadLeadSkill(4);expect(run.leadPolicy).toEqual({id,version,sha256});expect(run.strategy).toBeUndefined();
  expect(run.leadPolicy).not.toHaveProperty('content');
  expect(f.store.createUiRun({requestId:'ui',objective:'A new adaptive task.',parallelWorkers:2}).runId).toBe(run.id);
  expect(()=>f.store.createRun({objective:'Invalid',coordinationPolicy:'legacy' as 'adaptive-v1'})).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
});

it('requires an immutable scoped strategy before delegation or completion and preserves exact receipts',()=>{
  const f=fixture(),main=f.main(),scope=f.scope(main);
  expect(()=>f.store.delegate(scope,taskInput)).toThrow(expect.objectContaining({code:'STRATEGY_REQUIRED'}));
  expect(()=>f.store.complete(scope,completion)).toThrow(expect.objectContaining({code:'STRATEGY_REQUIRED'}));
  const decided=f.store.planRun(scope,plan);
  expect(decided).toMatchObject({mode:plan.mode,reason:plan.reason,acceptance:plan.acceptance,ownWork:plan.ownWork,commandId:main.id});
  expect(decided).not.toHaveProperty('requestId');
  expect(f.store.planRun(scope,plan)).toEqual(decided);
  expect(()=>f.store.planRun(scope,{...plan,requestId:'other'})).toThrow(expect.objectContaining({code:'STRATEGY_ALREADY_DECIDED'}));
  expect(()=>f.store.planRun(scope,{...plan,mode:'delegated'})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
  expect(()=>f.store.delegate(scope,taskInput)).toThrow(expect.objectContaining({code:'STRATEGY_DIRECT'}));
  expect(f.snapshot().tasks).toEqual([]);expect(f.snapshot().events.filter(event=>event.type==='run.strategy')).toHaveLength(1);
  f.reopen();expect(f.store.planRun(scope,plan)).toEqual(decided);
});

it('completes direct work without child tasks and binds the report digest to policy and strategy',()=>{
  const f=fixture(),main=f.main(),scope=f.scope(main);f.store.planRun(scope,plan);
  expect(()=>f.store.complete(scope,{...completion,acceptedResultIds:['fake']})).toThrow(expect.objectContaining({code:'RESULT_SET_MISMATCH'}));
  expect(()=>f.store.complete(scope,{...completion,ownContribution:' '})).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
  f.store.complete(scope,completion);
  expect(f.snapshot().run.status).toBe('completed');expect(f.snapshot().tasks).toEqual([]);expect(f.snapshot().artifacts).toEqual([]);
  expect(f.snapshot().commands.map(command=>command.role)).toEqual(['main']);
  const original=f.snapshot(),digest=finalReportDigest(original)!;
  const changedReason=structuredClone(original);changedReason.run.strategy!.reason='A different rationale.';
  expect(finalReportDigest(changedReason)).not.toBe(digest);
  const changedPolicy=structuredClone(original);changedPolicy.run.leadPolicy!.sha256='0'.repeat(64);
  expect(finalReportDigest(changedPolicy)).not.toBe(digest);
  const missing=structuredClone(original);delete missing.run.strategy;
  expect(()=>finalReportDigest(missing)).toThrow(expect.objectContaining({code:'STORAGE_CORRUPT'}));
  f.store.finishCommand(f.lease,main.id,{status:'completed',text:'Direct report complete.'});f.release();
  f.store.acceptUiReport(f.run.id,{requestId:'accept',expectedRevision:0,reportDigest:digest,decision:'accept',reason:'Correct and independently checked.'});
  expect(f.store.uiState(f.run.id).acceptance?.reportDigest).toBe(digest);
});

it('retains the delegated and legacy requirement for at least one accepted task',()=>{
  for(const adaptive of [false,true]){
    const f=fixture(adaptive),main=f.main(),scope=f.scope(main);
    if(adaptive)f.store.planRun(scope,{...plan,mode:'delegated'});
    else expect(()=>f.store.planRun(scope,plan)).toThrow(expect.objectContaining({code:'STRATEGY_UNSUPPORTED'}));
    expect(()=>f.store.complete(scope,completion)).toThrow(expect.objectContaining({code:'TASKS_NOT_ACCEPTED'}));
    const task=f.store.delegate(scope,taskInput);expect(task.status).toBe('queued');
    f.store.cancelTask(scope,{requestId:'cancel',taskId:task.id,expectedRevision:1,reason:'Not needed.'});
    expect(()=>f.store.complete(scope,completion)).toThrow(expect.objectContaining({code:'TASKS_NOT_ACCEPTED'}));
  }
});

it('rejects worker and stale-epoch strategies even for receipt replay',()=>{
  const f=fixture(),main=f.main(),scope=f.scope(main);f.store.planRun(scope,{...plan,mode:'delegated'});
  const task=f.store.delegate(scope,taskInput);f.store.finishCommand(f.lease,main.id,{status:'completed',text:'Delegated.'});
  const worker=f.claim(f.store.schedule(f.lease,[],[{dedupeKey:'worker',role:'worker',taskId:task.id,input:'Check.'}])[0]);
  expect(()=>f.store.planRun(f.scope(worker),{...plan,mode:'delegated'})).toThrow(expect.objectContaining({code:'INVALID_SCOPE'}));
  f.acquire();expect(()=>f.store.planRun(scope,{...plan,mode:'delegated'})).toThrow(expect.objectContaining({code:'STALE_LEASE'}));
});

it('preserves the selected direct strategy across a new main retry command',()=>{
  const f=fixture(),source=f.main(),scope=f.scope(source),decision=f.store.planRun(scope,plan);
  f.store.finishCommand(f.lease,source.id,{status:'failed',text:null});f.release();
  f.store.requestUiRetry(f.run.id,{requestId:'retry-main',commandId:source.id,reason:'Continue after a confirmed interruption.'});
  const next=f.snapshot().commands.find(command=>command.retryOf===source.id)!;f.acquire();f.claim(next);
  expect(f.snapshot().run.strategy).toEqual(decision);expect(f.snapshot().run.mainTurns).toBe(2);
  expect(f.store.planRun(f.scope(next),plan)).toEqual(decision);
  expect(()=>f.store.planRun(f.scope(next),{...plan,requestId:'new-decision',mode:'delegated'})).toThrow(expect.objectContaining({code:'STRATEGY_ALREADY_DECIDED'}));
  expect(f.store.complete(f.scope(next),completion).status).toBe('completed');
  f.store.finishCommand(f.lease,next.id,{status:'completed',text:'Done.'});
  expect(f.snapshot().tasks).toEqual([]);expect(f.snapshot().run.strategy?.commandId).toBe(source.id);
});

it('rejects invalid or oversized strategy fields without committing a receipt or decision',()=>{
  const f=fixture(),scope=f.scope(f.main());
  for(const invalid of [{...plan,mode:'auto'},{...plan,reason:''},{...plan,ownWork:' '},{...plan,acceptance:'x'.repeat(4001)},{...plan,scope:{owner:'forged'}}]){
    expect(()=>f.store.planRun(scope,invalid as typeof plan)).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
  }
  expect(f.snapshot().run.strategy).toBeUndefined();expect(f.store.planRun(scope,plan).mode).toBe('direct');
});

it('preserves v4 bytes, legacy report digests and receipts during schema10 migration',()=>{
  const f=fixture(false),main=f.main(),scope=f.scope(main),task=f.store.delegate(scope,taskInput);
  f.store.finishCommand(f.lease,main.id,{status:'completed',text:'Delegated.'});
  const worker=f.claim(f.store.schedule(f.lease,[],[{dedupeKey:'worker',role:'worker',taskId:task.id,input:'Verify.'}])[0]);
  f.store.finishCommand(f.lease,worker.id,{status:'completed',text:'42, checked.'});
  const review=f.main(),artifact=f.snapshot().artifacts[0];
  f.store.review(f.scope(review),{requestId:'review',taskId:task.id,resultId:artifact.id,decision:'accept',reason:'Checked independently.'});
  f.store.complete(f.scope(review),{...completion,acceptedResultIds:[artifact.id]});
  f.store.finishCommand(f.lease,review.id,{status:'completed',text:'Done.'});
  const before=f.snapshot(),expected=createHash('sha256').update(JSON.stringify({report:completion.report,ownContribution:completion.ownContribution,
    accepted:[{taskId:task.id,taskRevision:task.revision,attempt:task.attempt,resultId:artifact.id,sha256:artifact.sha256}]})).digest('hex');
  expect(finalReportDigest(before)).toBe(expected);
  f.store.close();const raw=new DatabaseSync(f.filename);raw.exec('DROP TABLE command_usage_responses;DROP TABLE command_usage_reads;DROP TABLE run_cancellations;DROP TABLE peer_reviews;DROP TABLE peer_replies;DROP TABLE peer_consultations;DROP INDEX command_consultation_attempt;DROP TABLE user_input_resolutions;DROP TABLE user_inputs;DROP TABLE clarifications;PRAGMA user_version=4;');
  const bytes=Object.fromEntries(['runs','commands','artifacts','tool_requests'].map(table=>[table,raw.prepare(`SELECT * FROM ${table}`).all()]));raw.close();
  expect(()=>f.reopen()).toThrow(expect.objectContaining({code:'MIGRATION_LEASE_ACTIVE'}));
  f.advance();f.reopen();
  const after=new DatabaseSync(f.filename);
  try{
    expect(after.prepare('PRAGMA user_version').get()?.user_version).toBe(17);
    for(const table of Object.keys(bytes))expect(after.prepare(`SELECT * FROM ${table}`).all()).toEqual(bytes[table]);
  }finally{after.close();}
  expect(f.snapshot().run.leadPolicy).toBeUndefined();expect(finalReportDigest(f.snapshot())).toBe(expected);expect(f.snapshot()).toEqual(before);
});
