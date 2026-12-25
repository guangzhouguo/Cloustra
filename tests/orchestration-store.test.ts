import {afterEach,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync,statSync,chmodSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {OrchestrationStore,finalReportDigest} from '../src/server/orchestration/store.js';
import type {CommandRecord,DependencyBinding,RunLimits,TaskRecord,ToolScope} from '../src/server/orchestration/types.js';

const stores:OrchestrationStore[]=[];
const directories:string[]=[];
const temporary=()=>{const directory=mkdtempSync(join(tmpdir(),'butler-orchestration-store-'));directories.push(directory);return directory;};
function open(filename=':memory:',now?:()=>number){
  const store=new OrchestrationStore(filename,{now});stores.push(store);return store;
}
afterEach(()=>{for(const store of stores.splice(0))store.close();for(const directory of directories.splice(0))rmSync(directory,{recursive:true,force:true});});
function fixture(options:{limits?:Partial<RunLimits>;disk?:boolean}={}){
  let clock=1000;
  const now=()=>clock;
  const filename=options.disk?join(temporary(),'orchestration.sqlite'):':memory:';
  const store=open(filename,now),run=store.createRun({objective:'Evaluate two independent pieces of evidence.',limits:options.limits});
  const lease=store.acquireLease(run.id,'controller-a',1000);
  store.schedule(lease,store.snapshot(run.id).events.map(event=>event.sequence),[{dedupeKey:'main-1',role:'main',input:'Plan and integrate.'}]);
  let main=store.claimCommand(lease)!;
  main=store.bindThread(lease,main.id,'main-thread');
  const scope:ToolScope={runId:run.id,owner:lease.owner,epoch:lease.epoch,commandId:main.id};
  return {store,run,lease,main,scope,filename,now,advance:(ms:number)=>{clock+=ms;}};
}
type Fixture=ReturnType<typeof fixture>;
const pending=(f:Fixture)=>f.store.snapshot(f.run.id).events.filter(event=>!event.handled).map(event=>event.sequence);
function yieldMain(f:Fixture){
  const current=f.store.snapshot(f.run.id).commands.find(command=>command.id===f.main.id)!;
  if(['dispatching','acked'].includes(current.status))f.store.finishCommand(f.lease,current.id,{status:'completed',text:'Yield'});
}
function enterMain(f:Fixture){
  const snapshot=f.store.snapshot(f.run.id);
  const current=snapshot.commands.find(command=>command.id===f.main.id)!;
  if(['dispatching','acked'].includes(current.status))return;
  const [scheduled]=f.store.schedule(f.lease,pending(f),[{dedupeKey:`main-${snapshot.run.mainTurns+1}`,role:'main',input:'Review and integrate.'}]);
  const claimed=f.store.claimCommand(f.lease,scheduled.id)!;
  f.main=f.store.bindThread(f.lease,claimed.id,'main-thread');
  f.scope={...f.scope,commandId:f.main.id};
}
function taskBindings(f:Fixture,task:TaskRecord):DependencyBinding[]{
  const snapshot=f.store.snapshot(f.run.id);
  return task.dependsOnTaskIds.map(taskId=>{
    const source=snapshot.tasks.find(task=>task.id===taskId)!;
    const artifact=snapshot.artifacts.find(artifact=>artifact.id===source.resultId)!;
    return {taskId,taskRevision:source.revision,attempt:source.attempt,resultId:artifact.id,sha256:artifact.sha256};
  });
}
function delegate(f:Fixture,key='research',requestId=`delegate-${key}`){
  enterMain(f);
  return f.store.delegate(f.scope,{requestId,taskKey:key,capability:'analysis',instruction:'Inspect the supplied fixture.',acceptance:'Return source-backed findings.'});
}
function startWorker(f:Fixture,task:TaskRecord):CommandRecord {
  yieldMain(f);
  const [scheduled]=f.store.schedule(f.lease,pending(f),[{dedupeKey:`worker-${task.id}-${task.attempt}`,role:'worker',taskId:task.id,input:`Perform ${task.taskKey} attempt ${task.attempt}.`,expectedRevision:task.revision,dependencyBindings:taskBindings(f,task)}]);
  let command=f.store.claimCommand(f.lease,scheduled.id)!;
  expect(command.taskId).toBe(task.id);
  command=f.store.bindThread(f.lease,command.id,`worker-thread-${task.id}-${task.attempt}`);
  return f.store.ackCommand(f.lease,command.id,`worker-turn-${task.id}-${task.attempt}`);
}
function submit(f:Fixture,task:TaskRecord,content=`Evidence for attempt ${task.attempt}.`){
  const command=startWorker(f,task);
  f.store.finishCommand(f.lease,command.id,{status:'completed',text:content});
  const snapshot=f.store.snapshot(f.run.id);
  enterMain(f);
  return {command,task:snapshot.tasks.find(value=>value.id===task.id)!,artifact:snapshot.artifacts.find(value=>value.commandId===command.id)!};
}
function accept(f:Fixture,task:TaskRecord,requestId=`accept-${task.id}-${task.attempt}`){
  return f.store.review(f.scope,{requestId,taskId:task.id,resultId:task.resultId!,decision:'accept',reason:'Evidence satisfies the contract.'});
}
function update(f:Fixture,task:TaskRecord,overrides:Partial<Parameters<OrchestrationStore['updateTask']>[1]>={}){
  return f.store.updateTask(f.scope,{requestId:`update-${task.id}-${task.revision}`,taskId:task.id,expectedRevision:task.revision,
    instruction:`Updated contract ${task.revision}.`,acceptance:task.acceptance,dependsOnTaskIds:task.dependsOnTaskIds,reason:'Refine the task contract.',...overrides});
}
function cancel(f:Fixture,task:TaskRecord,requestId=`cancel-${task.id}`){
  return f.store.cancelTask(f.scope,{requestId,taskId:task.id,expectedRevision:task.revision,reason:'This task is no longer needed.'});
}
/** Produce a historical v1 fixture only inside a fresh test directory. */
function downgradeFixture(f:Fixture){
  f.store.close();
  const db=new DatabaseSync(f.filename);
  try{
    db.exec(`BEGIN IMMEDIATE;
      DROP TABLE command_usage_responses;DROP TABLE command_usage_reads;DROP TABLE run_cancellations;DROP TABLE peer_reviews;DROP TABLE peer_replies;DROP TABLE peer_consultations;DROP INDEX command_consultation_attempt;DROP TABLE user_input_resolutions;DROP TABLE user_inputs;DROP TABLE clarifications;DROP TABLE ui_requests;DROP TABLE ui_acceptances;DROP TABLE ui_controls;
      UPDATE runs SET body=json_remove(body,'$.limits.maxParallelWorkers');
      UPDATE tasks SET body=json_remove(body,'$.revision','$.dependsOnTaskIds');
      UPDATE commands SET body=json_remove(body,'$.taskRevision','$.dependencyBindings');
      DROP TRIGGER artifacts_no_update;
      UPDATE artifacts SET body=json_remove(body,'$.taskRevision','$.dependencyBindings');
      CREATE TRIGGER artifacts_no_update BEFORE UPDATE ON artifacts BEGIN SELECT RAISE(ABORT,'Artifacts are immutable'); END;
      UPDATE tool_requests SET response=json_remove(response,'$.revision','$.dependsOnTaskIds') WHERE kind IN ('delegate','review');
      PRAGMA user_version=1;COMMIT;`);
  }finally{db.close();}
}

describe('schema v1 migration and recovery',()=>{
  it('migrates v2 control metadata only after lease expiry without rewriting its task contracts or artifacts',()=>{
    const f=fixture({disk:true,limits:{maxParallelWorkers:3}}),task=delegate(f),snapshot=f.store.snapshot(f.run.id);
    f.store.close();
    const raw=new DatabaseSync(f.filename);
    raw.exec('DROP TABLE command_usage_responses;DROP TABLE command_usage_reads;DROP TABLE run_cancellations;DROP TABLE peer_reviews;DROP TABLE peer_replies;DROP TABLE peer_consultations;DROP INDEX command_consultation_attempt;DROP TABLE user_input_resolutions;DROP TABLE user_inputs;DROP TABLE clarifications;DROP TABLE ui_requests;DROP TABLE ui_acceptances;DROP TABLE ui_controls;PRAGMA user_version=2;');raw.close();
    expect(()=>new OrchestrationStore(f.filename,{now:f.now})).toThrow(expect.objectContaining({code:'MIGRATION_LEASE_ACTIVE'}));
    f.advance(1000);const migrated=open(f.filename,f.now);
    expect(migrated.snapshot(f.run.id)).toEqual(snapshot);
    expect(migrated.snapshot(f.run.id).tasks[0]).toEqual(task);
    expect(migrated.uiState(f.run.id)).toMatchObject({control:{intent:'idle',pauseRequested:false,activeRequestId:null},acceptance:null});
  });
  it('refuses migration while a v1 controller lease is alive, then preserves legacy receipts and limits',()=>{
    const f=fixture({disk:true,limits:{maxMainTurns:4}}),task=delegate(f);
    downgradeFixture(f);
    const raw=new DatabaseSync(f.filename),receipt=raw.prepare('SELECT * FROM tool_requests').get();
    raw.close();
    expect(()=>new OrchestrationStore(f.filename,{now:f.now})).toThrow(expect.objectContaining({code:'MIGRATION_LEASE_ACTIVE'}));
    const unchanged=new DatabaseSync(f.filename);
    try{expect(unchanged.prepare('PRAGMA user_version').get()!.user_version).toBe(1);}finally{unchanged.close();}
    f.advance(1000);const migrated=open(f.filename,f.now);
    const snapshot=migrated.snapshot(f.run.id);
    expect(snapshot.run.limits).toEqual({maxTasks:4,maxAttempts:2,maxMainTurns:4,maxParallelWorkers:1});
    expect(snapshot.tasks[0]).toEqual(task);
    const lease=migrated.acquireLease(f.run.id,'recovery',1000);
    migrated.finishCommand(lease,f.main.id,{status:'completed',text:'Legacy main recovered.'});
    const [next]=migrated.schedule(lease,[],[{dedupeKey:'post-migration-main',role:'main',input:'Continue.'}]);
    migrated.claimCommand(lease,next.id);
    const scope={runId:f.run.id,commandId:next.id,owner:lease.owner,epoch:lease.epoch};
    expect(migrated.delegate(scope,{requestId:'delegate-research',taskKey:'research',capability:'analysis',instruction:'Inspect the supplied fixture.',acceptance:'Return source-backed findings.'})).toEqual(task);
    const after=new DatabaseSync(f.filename);
    try{
      expect(after.prepare('SELECT * FROM tool_requests').get()).toEqual(receipt);
      expect(after.prepare('PRAGMA user_version').get()!.user_version).toBe(17);
    }finally{after.close();}
    expect(open(f.filename,f.now).snapshot(f.run.id)).toEqual(migrated.snapshot(f.run.id));
  });
  it.each(['queued','acked','unknown'] as const)('resumes a migrated %s worker without changing its input, identities, or existing artifact bytes',state=>{
    const f=fixture({disk:true}),accepted=submit(f,delegate(f,'accepted'));accept(f,accepted.task);
    const task=delegate(f,'legacy-worker');yieldMain(f);
    const [scheduled]=f.store.schedule(f.lease,pending(f),[{dedupeKey:'legacy-worker',role:'worker',taskId:task.id,input:'Original P1 instruction.'}]);
    let worker=scheduled;
    if(state!=='queued'){
      f.store.claimCommand(f.lease,worker.id);worker=f.store.bindThread(f.lease,worker.id,'legacy-thread');
      worker=f.store.ackCommand(f.lease,worker.id,'legacy-turn');
      if(state==='unknown')worker=f.store.markUnknown(f.lease,worker.id,'ACK_LOST');
    }
    downgradeFixture(f);
    const before=new DatabaseSync(f.filename),rawArtifact=before.prepare('SELECT body FROM artifacts').get()!.body;
    before.close();f.advance(1000);
    const store=open(f.filename,f.now),lease=store.acquireLease(f.run.id,'recovery',1000);
    const current=store.snapshot(f.run.id).commands.find(command=>command.id===worker.id)!;
    expect(current).toMatchObject({...worker,taskRevision:1,dependencyBindings:[]});
    if(state==='queued'){
      expect(store.claimCommand(lease,worker.id)?.id).toBe(worker.id);
      store.bindThread(lease,worker.id,'legacy-thread');store.ackCommand(lease,worker.id,'legacy-turn');
    }else expect(store.claimCommand(lease,worker.id)).toBeUndefined();
    store.finishCommand(lease,worker.id,{status:'completed',text:'Legacy output remains unchanged.'});
    expect(store.snapshot(f.run.id).tasks.find(value=>value.id===task.id)?.status).toBe('submitted');
    expect(store.snapshot(f.run.id).artifacts).toHaveLength(2);
    const after=new DatabaseSync(f.filename);
    try{
      expect(after.prepare('SELECT body FROM artifacts WHERE id=?').get(accepted.artifact.id)!.body).toBe(rawArtifact);
      expect(()=>after.prepare("UPDATE artifacts SET body='{}'").run()).toThrow(/immutable/);
    }finally{after.close();}
  });
  it('rolls back every migration update on failure and rejects future schema versions',()=>{
    const f=fixture({disk:true});delegate(f);downgradeFixture(f);f.advance(1000);
    const db=new DatabaseSync(f.filename);
    db.exec("CREATE TRIGGER fail_migration BEFORE UPDATE ON tasks BEGIN SELECT RAISE(ABORT,'fixture migration fault'); END;");db.close();
    expect(()=>new OrchestrationStore(f.filename,{now:f.now})).toThrow(/fixture migration fault/);
    const check=new DatabaseSync(f.filename);
    try{
      expect(check.prepare('PRAGMA user_version').get()!.user_version).toBe(1);
      expect(JSON.parse(String(check.prepare('SELECT body FROM runs').get()!.body)).limits.maxParallelWorkers).toBeUndefined();
      check.exec('DROP TRIGGER fail_migration; PRAGMA user_version=18;');
    }finally{check.close();}
    expect(()=>new OrchestrationStore(f.filename,{now:f.now})).toThrow(expect.objectContaining({code:'SCHEMA_MISMATCH'}));
  });
  it('claims historical queued workers one at a time under the migrated serial limit',()=>{
    const f=fixture({disk:true}),tasks=[delegate(f,'one'),delegate(f,'two')];yieldMain(f);
    const commands=f.store.schedule(f.lease,[],tasks.map(task=>({dedupeKey:task.id,role:'worker',taskId:task.id,input:'Historical queued work.'})));
    downgradeFixture(f);f.advance(1000);
    const store=open(f.filename,f.now),lease=store.acquireLease(f.run.id,'recovery',1000);
    store.claimCommand(lease,commands[0].id);
    expect(()=>store.claimCommand(lease,commands[1].id)).toThrow(expect.objectContaining({code:'WORKER_CAPACITY'}));
    store.bindThread(lease,commands[0].id,'first-thread');store.finishCommand(lease,commands[0].id,{status:'completed',text:'First evidence.'});
    expect(store.claimCommand(lease,commands[1].id)?.id).toBe(commands[1].id);
  });
});

describe('durable HTTP controls and independent final acceptance',()=>{
  it('commits run creation and its global HTTP receipt together, with rollback on a receipt failure',()=>{
    const filename=join(temporary(),'control.sqlite'),store=open(filename),raw=new DatabaseSync(filename);
    const input={requestId:'create',objective:'Create atomically.',parallelWorkers:2};
    try{
      raw.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON ui_requests BEGIN SELECT RAISE(ABORT,'receipt fixture fault'); END;");
      expect(()=>store.createUiRun(input)).toThrow(/receipt fixture fault/);
      expect(store.listRunIds()).toEqual([]);
      expect(raw.prepare('SELECT COUNT(*) AS n FROM ui_controls').get()!.n).toBe(0);
      raw.exec('DROP TRIGGER fail_receipt');
      const created=store.createUiRun(input);
      expect(store.createUiRun(input)).toEqual({...created,replayed:true});
      expect(()=>store.createUiRun({...input,objective:'Changed'})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
      expect(()=>store.requestUiPause(created.runId,{requestId:'create'})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
    }finally{raw.close();}
  });
  it('persists operator intent and receipts across restart while keeping UI audit out of model wakeups',()=>{
    const filename=join(temporary(),'control.sqlite'),store=open(filename),input={requestId:'create',objective:'Persist control intent.',parallelWorkers:1};
    const {runId}=store.createUiRun(input);
    store.requestUiResume(runId,{requestId:'resume',mode:'step'});
    expect(store.uiState(runId).control).toMatchObject({intent:'running',activeRequestId:'resume'});
    store.close();const reopened=open(filename);
    expect(reopened.requestUiResume(runId,{requestId:'resume',mode:'step'}).replayed).toBe(true);
    reopened.requestUiPause(runId,{requestId:'pause'},true);
    reopened.finishUiExecution(runId,'resume');
    expect(reopened.uiState(runId).control).toMatchObject({intent:'paused',pauseRequested:true,activeRequestId:null});
    expect(reopened.snapshot(runId).events.filter(event=>event.type.startsWith('ui.')).every(event=>event.handled)).toBe(true);
    expect(reopened.snapshot(runId).events.filter(event=>!event.handled).map(event=>event.type)).toEqual(['run.created']);
  });
  it('does not let HTTP control requests steal an active model lease',()=>{
    const f=fixture();
    expect(()=>f.store.requestUiResume(f.run.id,{requestId:'resume',mode:'reconcile'})).toThrow(expect.objectContaining({code:'LEASE_BUSY'}));
    expect(()=>f.store.requestUiPause(f.run.id,{requestId:'pause'})).toThrow(expect.objectContaining({code:'LEASE_BUSY'}));
    expect(f.store.uiState(f.run.id).control.intent).toBe('idle');
    expect(f.store.snapshot(f.run.id).commands[0].status).toBe('dispatching');
  });
  it('binds human decisions to the exact settled report and records feedback without reopening accepted tasks',()=>{
    const f=fixture(),submitted=submit(f,delegate(f));accept(f,submitted.task);
    f.store.complete(f.scope,{requestId:'complete',report:'Final report.',ownContribution:'My independent verification.',acceptedResultIds:[submitted.artifact.id]});
    const digest=finalReportDigest(f.store.snapshot(f.run.id))!;
    const input={requestId:'human-accept',expectedRevision:0,reportDigest:digest,decision:'accept' as const,reason:'Reviewed the complete report.'};
    expect(()=>f.store.acceptUiReport(f.run.id,input)).toThrow(expect.objectContaining({code:'LEASE_BUSY'}));
    f.store.releaseLease(f.lease);
    expect(()=>f.store.acceptUiReport(f.run.id,input)).toThrow(expect.objectContaining({code:'REPORT_NOT_SETTLED'}));
    f.lease=f.store.acquireLease(f.run.id,'finisher',1000);
    f.store.finishCommand(f.lease,f.main.id,{status:'completed',text:'Final turn'});
    f.store.schedule(f.lease,pending(f),[]);f.store.releaseLease(f.lease);
    const before=f.store.snapshot(f.run.id);
    expect(f.store.acceptUiReport(f.run.id,input).replayed).toBe(false);
    expect(f.store.acceptUiReport(f.run.id,input).replayed).toBe(true);
    expect(()=>f.store.acceptUiReport(f.run.id,{...input,requestId:'stale',expectedRevision:0})).toThrow(expect.objectContaining({code:'ACCEPTANCE_REVISION_MISMATCH'}));
    f.store.acceptUiReport(f.run.id,{...input,requestId:'human-feedback',expectedRevision:1,decision:'request_changes',reason:'Please clarify an assumption in a follow-up.'});
    expect(f.store.uiState(f.run.id).acceptance).toMatchObject({revision:2,decision:'request_changes'});
    const after=f.store.snapshot(f.run.id);
    expect(after.run.status).toBe('completed');expect(after.tasks).toEqual(before.tasks);expect(after.artifacts).toEqual(before.artifacts);
    expect(after.events.every(event=>event.handled)).toBe(true);
    expect(after.events.filter(event=>event.type==='ui.acceptance').map(event=>event.payload.reportDigest)).toEqual([digest,digest]);
    const changed=structuredClone(before);changed.run.ownContribution='Another contribution';
    expect(finalReportDigest(changed)).not.toBe(digest);
    changed.run.ownContribution=before.run.ownContribution;changed.artifacts[0].sha256='0'.repeat(64);
    expect(finalReportDigest(changed)).not.toBe(digest);
  });
  it('refuses human acceptance if the last main command failed after publishing its report',()=>{
    const f=fixture(),submitted=submit(f,delegate(f));accept(f,submitted.task);
    f.store.complete(f.scope,{requestId:'complete',report:'Final report.',ownContribution:'Independent verification.',acceptedResultIds:[submitted.artifact.id]});
    f.store.finishCommand(f.lease,f.main.id,{status:'failed',text:null});f.store.releaseLease(f.lease);
    expect(()=>f.store.acceptUiReport(f.run.id,{requestId:'accept',expectedRevision:0,reportDigest:finalReportDigest(f.store.snapshot(f.run.id))!,decision:'accept',reason:'Accept'}))
      .toThrow(expect.objectContaining({code:'REPORT_EXECUTION_FAILED'}));
    expect(f.store.uiState(f.run.id).acceptance).toBeNull();
  });
  it('bounds run listing and does not treat malformed control requests as durable receipts',()=>{
    const store=open();
    expect(()=>store.createUiRun({requestId:'create',objective:' ',parallelWorkers:1})).toThrow();
    const run=store.createUiRun({requestId:'create',objective:'Valid',parallelWorkers:1});
    store.createUiRun({requestId:'other',objective:'Other',parallelWorkers:1});
    expect(store.listRunIds(1)).toHaveLength(1);
    expect(()=>store.listRunIds(101)).toThrow();
    expect(()=>store.requestUiResume(run.runId,{requestId:'bad',mode:'retry' as 'continuous'})).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    expect(store.requestUiResume(run.runId,{requestId:'bad',mode:'continuous'}).replayed).toBe(false);
  });
});

describe('dedicated orchestration persistence',()=>{
  it('creates schema v3 in a private WAL database and preserves records across reopen',()=>{
    const f=fixture({disk:true}),task=delegate(f);
    expect(statSync(f.filename).mode&0o777).toBe(0o600);
    expect(statSync(join(f.filename,'..')).mode&0o777).toBe(0o700);
    f.store.close();
    const db=new DatabaseSync(f.filename,{readOnly:true});
    try{
      expect(db.prepare('PRAGMA user_version').get()!.user_version).toBe(17);
      expect(db.prepare('PRAGMA application_id').get()!.application_id).toBe(0x4d424f31);
      expect(db.prepare('PRAGMA journal_mode').get()!.journal_mode).toBe('wal');
    }finally{db.close();}
    const reopened=open(f.filename,f.now),snapshot=reopened.snapshot(f.run.id);
    expect(snapshot.tasks).toEqual([task]);
    expect(snapshot.run.limits).toEqual({maxTasks:4,maxAttempts:2,maxMainTurns:8,maxParallelWorkers:2});
    expect(snapshot.events.map(event=>event.type)).toEqual(['run.created','command.dispatched','task.queued']);
    snapshot.tasks[0].instruction='mutated view';
    expect(reopened.snapshot(f.run.id).tasks[0].instruction).not.toBe('mutated view');
  });
  it('rejects an unrelated application database before changing its data or permissions',()=>{
    const filename=join(temporary(),'state.sqlite'),db=new DatabaseSync(filename);
    db.exec("CREATE TABLE existing(value TEXT);INSERT INTO existing VALUES('preserve');");db.close();chmodSync(filename,0o640);
    expect(()=>new OrchestrationStore(filename)).toThrow(expect.objectContaining({code:'SCHEMA_MISMATCH'}));
    expect(statSync(filename).mode&0o777).toBe(0o640);
    const check=new DatabaseSync(filename,{readOnly:true});
    try{expect(check.prepare('SELECT value FROM existing').get()!.value).toBe('preserve');expect(check.prepare('PRAGMA application_id').get()!.application_id).toBe(0);}
    finally{check.close();}
  });
  it('does not chmod a shared parent directory to make storage fit',()=>{
    const directory=temporary();chmodSync(directory,0o755);
    expect(()=>new OrchestrationStore(join(directory,'new.sqlite'))).toThrow(expect.objectContaining({code:'UNSAFE_STORAGE'}));
    expect(statSync(directory).mode&0o777).toBe(0o755);
  });
  it('rejects invalid budgets and oversized input before creating a run',()=>{
    const store=open();
    for(const limits of [{maxTasks:5},{maxAttempts:3},{maxMainTurns:17},{maxTasks:0},{maxParallelWorkers:0},{maxParallelWorkers:5}]){
      expect(()=>store.createRun({objective:'Valid goal',limits})).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    }
    expect(()=>store.createRun({objective:' '.repeat(3)})).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    expect(()=>store.createRun({objective:'x'.repeat(16001)})).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    const run=store.createRun({id:'stable-run',objective:'Valid goal'});
    expect(()=>store.createRun({id:run.id,objective:'Other goal'})).toThrow(expect.objectContaining({code:'RUN_EXISTS'}));
    expect(store.snapshot(run.id).events).toHaveLength(1);
  });
});

describe('versioned task graphs and parallel batches',()=>{
  it('rejects missing, cross-run, duplicate, cancelled, and cyclic dependencies atomically',()=>{
    const f=fixture(),one=delegate(f,'one'),two=delegate(f,'two');
    const input={requestId:'graph',taskKey:'child',capability:'analysis' as const,instruction:'Inspect sources.',acceptance:'Verified evidence.'};
    const other=f.store.createRun({objective:'Other graph'});
    for(const dependsOnTaskIds of [['missing'],[other.id],[one.id,one.id]]){
      expect(()=>f.store.delegate(f.scope,{...input,dependsOnTaskIds})).toThrow();
    }
    expect(f.store.snapshot(f.run.id).tasks).toHaveLength(2);
    const updated=update(f,one,{dependsOnTaskIds:[two.id]});
    expect(()=>update(f,two,{dependsOnTaskIds:[one.id]})).toThrow(expect.objectContaining({code:'DEPENDENCY_CYCLE'}));
    expect(()=>update(f,updated,{dependsOnTaskIds:[one.id]})).toThrow(expect.objectContaining({code:'DEPENDENCY_CYCLE'}));
    const leaf=delegate(f,'leaf');cancel(f,leaf);
    expect(()=>f.store.delegate(f.scope,{...input,dependsOnTaskIds:[leaf.id]})).toThrow(expect.objectContaining({code:'DEPENDENCY_CANCELLED'}));
    expect(f.store.snapshot(f.run.id).tasks.find(task=>task.id===two.id)?.revision).toBe(1);
  });
  it('uses compare-and-swap updates, stable request receipts, revision bounds, and audited reasons',()=>{
    const f=fixture(),task=delegate(f),updated=update(f,task);
    expect(updated).toMatchObject({revision:2,attempt:1,status:'queued',feedback:'Refine the task contract.'});
    expect(update(f,task)).toEqual(updated);
    expect(()=>update(f,task,{requestId:'stale'})).toThrow(expect.objectContaining({code:'TASK_REVISION_MISMATCH'}));
    expect(()=>update(f,task,{instruction:'Conflicting request'})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
    expect(()=>update(f,updated,{instruction:updated.instruction})).toThrow(expect.objectContaining({code:'TASK_UNCHANGED'}));
    const event=f.store.snapshot(f.run.id).events.find(event=>event.type==='task.updated')!;
    expect(event.payload).toEqual({taskId:task.id,previousRevision:1,revision:2,requestId:`update-${task.id}-1`,reason:'Refine the task contract.'});
    let current=updated;
    while(current.revision<16)current=update(f,current);
    expect(()=>update(f,current)).toThrow(expect.objectContaining({code:'REVISION_LIMIT'}));
    expect(()=>cancel(f,current)).toThrow(expect.objectContaining({code:'REVISION_LIMIT'}));
  });
  it('cancels leaves before their dependencies and completes with an exact nonempty accepted subset',()=>{
    const f=fixture(),source=delegate(f,'source');
    const child=f.store.delegate(f.scope,{requestId:'child',taskKey:'child',capability:'verification',instruction:'Check source.',acceptance:'A checked result.',dependsOnTaskIds:[source.id]});
    expect(()=>cancel(f,source)).toThrow(expect.objectContaining({code:'TASK_HAS_DEPENDENTS'}));
    const cancelled=cancel(f,child);
    expect(cancel(f,child)).toEqual(cancelled);
    expect(cancelled).toMatchObject({status:'cancelled',revision:2,attempt:1});
    cancel(f,source);
    expect(()=>f.store.complete(f.scope,{requestId:'all-cancelled',report:'Report',ownContribution:'Contribution',acceptedResultIds:[]})).toThrow(expect.objectContaining({code:'TASKS_NOT_ACCEPTED'}));
    const submitted=submit(f,delegate(f,'retained'));accept(f,submitted.task);
    expect(f.store.complete(f.scope,{requestId:'complete-subset',report:'Integrated report.',ownContribution:'Integrated and verified retained evidence.',acceptedResultIds:[submitted.artifact.id]}).status).toBe('completed');
    expect(f.store.snapshot(f.run.id).events.filter(event=>event.type==='task.cancelled').map(event=>event.payload)).toEqual([
      {taskId:child.id,previousRevision:1,revision:2,requestId:`cancel-${child.id}`,reason:'This task is no longer needed.'},
      {taskId:source.id,previousRevision:1,revision:2,requestId:`cancel-${source.id}`,reason:'This task is no longer needed.'},
    ]);
  });
  it('requires accepted dependencies and an exact immutable artifact binding before scheduling',()=>{
    const f=fixture(),source=delegate(f,'source');
    const child=f.store.delegate(f.scope,{requestId:'child',taskKey:'child',capability:'verification',instruction:'Check source.',acceptance:'A checked result.',dependsOnTaskIds:[source.id]});
    yieldMain(f);
    const input={dedupeKey:'child-worker',role:'worker' as const,taskId:child.id,input:'Check the accepted source.',expectedRevision:1,dependencyBindings:[] as DependencyBinding[]};
    expect(()=>f.store.schedule(f.lease,pending(f),[input])).toThrow(expect.objectContaining({code:'DEPENDENCIES_NOT_ACCEPTED'}));
    const submitted=submit(f,source);
    yieldMain(f);
    expect(()=>f.store.schedule(f.lease,pending(f),[input])).toThrow(expect.objectContaining({code:'DEPENDENCIES_NOT_ACCEPTED'}));
    enterMain(f);accept(f,submitted.task);yieldMain(f);
    const dependencyBindings=taskBindings(f,child),binding=dependencyBindings[0];
    expect(()=>f.store.schedule(f.lease,[],[{...input,dependencyBindings:[{...binding,sha256:'0'.repeat(64)}]}])).toThrow(expect.objectContaining({code:'DEPENDENCY_BINDING_MISMATCH'}));
    expect(()=>f.store.schedule(f.lease,[],[{...input,expectedRevision:undefined,dependencyBindings}])).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    const [scheduled]=f.store.schedule(f.lease,pending(f),[{...input,dependencyBindings}]);
    expect(f.store.claimCommand(f.lease,scheduled.id)).toMatchObject({taskRevision:1,dependencyBindings});
    f.store.bindThread(f.lease,scheduled.id,'dependent-thread');f.store.ackCommand(f.lease,scheduled.id,'dependent-turn');
    f.store.finishCommand(f.lease,scheduled.id,{status:'completed',text:'Verified the exact source.'});
    const snapshot=f.store.snapshot(f.run.id),artifact=snapshot.artifacts.find(value=>value.commandId===scheduled.id)!;
    expect(artifact).toMatchObject({taskRevision:1,dependencyBindings});
    const accepted=snapshot.events.find(event=>event.type==='task.accepted'&&event.payload.taskId===source.id)!;
    const dispatched=snapshot.events.find(event=>event.type==='command.dispatched'&&event.payload.commandId===scheduled.id)!;
    expect(accepted.sequence).toBeLessThan(dispatched.sequence);
    expect(dispatched.payload.dependencyBindings).toEqual(dependencyBindings);
  });
  it('rejects stale scheduling after a specification update without consuming events or command identity',()=>{
    const f=fixture(),task=delegate(f),updated=update(f,task);yieldMain(f);
    const events=pending(f),input={dedupeKey:'revised',role:'worker' as const,taskId:task.id,input:'Execute revised contract.'};
    expect(()=>f.store.schedule(f.lease,events,[input])).toThrow(expect.objectContaining({code:'TASK_REVISION_MISMATCH'}));
    expect(pending(f)).toEqual(events);
    const [scheduled]=f.store.schedule(f.lease,events,[{...input,expectedRevision:updated.revision,dependencyBindings:[]}]);
    expect(scheduled.taskRevision).toBe(2);
    expect(()=>f.store.schedule(f.lease,[],[{...input,expectedRevision:1,dependencyBindings:[]}])).toThrow(expect.objectContaining({code:'DEDUPE_CONFLICT'}));
    f.store.claimCommand(f.lease,scheduled.id);f.store.bindThread(f.lease,scheduled.id,'revised-thread');
    f.store.finishCommand(f.lease,scheduled.id,{status:'completed',text:'Completed revision two.'});
    expect(f.store.snapshot(f.run.id).artifacts[0].taskRevision).toBe(2);
  });
  it('fences stale durable task revisions again at claim and terminal recording',()=>{
    const f=fixture({disk:true}),task=delegate(f);yieldMain(f);
    const [scheduled]=f.store.schedule(f.lease,[],[{dedupeKey:'version-check',role:'worker',taskId:task.id,input:'Check revision.'}]);
    const raw=new DatabaseSync(f.filename);
    const revision=(value:number)=>raw.prepare("UPDATE tasks SET body=json_set(body,'$.revision',?) WHERE id=?").run(value,task.id);
    try{
      revision(2);
      expect(()=>f.store.claimCommand(f.lease,scheduled.id)).toThrow(expect.objectContaining({code:'TASK_REVISION_MISMATCH'}));
      expect(f.store.snapshot(f.run.id).commands.find(value=>value.id===scheduled.id)?.status).toBe('queued');
      revision(1);f.store.claimCommand(f.lease,scheduled.id);f.store.bindThread(f.lease,scheduled.id,'checked-thread');
      revision(2);
      expect(()=>f.store.finishCommand(f.lease,scheduled.id,{status:'completed',text:'Stale evidence.'})).toThrow(expect.objectContaining({code:'TASK_REVISION_MISMATCH'}));
      expect(f.store.snapshot(f.run.id).artifacts).toEqual([]);
      revision(1);f.store.finishCommand(f.lease,scheduled.id,{status:'completed',text:'Current evidence.'});
      expect(f.store.snapshot(f.run.id).artifacts).toHaveLength(1);
    }finally{raw.close();}
  });
  it('rejects altered durable dependency bindings at claim and finish and never writes a stale artifact',()=>{
    const f=fixture({disk:true}),source=submit(f,delegate(f));accept(f,source.task);
    const child=f.store.delegate(f.scope,{requestId:'bound-child',taskKey:'bound-child',capability:'verification',instruction:'Verify source.',acceptance:'Checked evidence.',dependsOnTaskIds:[source.task.id]});
    yieldMain(f);const dependencyBindings=taskBindings(f,child);
    const [command]=f.store.schedule(f.lease,[],[{dedupeKey:'bound-worker',role:'worker',taskId:child.id,input:'Verify exact source.',expectedRevision:1,dependencyBindings}]);
    const raw=new DatabaseSync(f.filename);
    const replace=(value:DependencyBinding[])=>raw.prepare("UPDATE commands SET body=json_set(body,'$.dependencyBindings',json(?)) WHERE id=?").run(JSON.stringify(value),command.id);
    const changed=[{...dependencyBindings[0],sha256:'0'.repeat(64)}];
    try{
      replace(changed);
      expect(()=>f.store.claimCommand(f.lease,command.id)).toThrow(expect.objectContaining({code:'DEPENDENCY_BINDING_MISMATCH'}));
      replace(dependencyBindings);f.store.claimCommand(f.lease,command.id);f.store.bindThread(f.lease,command.id,'bound-thread');
      replace(changed);
      expect(()=>f.store.finishCommand(f.lease,command.id,{status:'completed',text:'Stale evidence.'})).toThrow(expect.objectContaining({code:'DEPENDENCY_BINDING_MISMATCH'}));
      expect(f.store.snapshot(f.run.id).artifacts).toHaveLength(1);
      replace(dependencyBindings);f.store.finishCommand(f.lease,command.id,{status:'completed',text:'Current evidence.'});
      expect(f.store.snapshot(f.run.id).artifacts[1].dependencyBindings).toEqual(dependencyBindings);
    }finally{raw.close();}
  });
  it('refuses contract edits and cancellation when a durable queued command already owns the attempt',()=>{
    const f=fixture({disk:true}),task=delegate(f),raw=new DatabaseSync(f.filename);
    // A historical controller can leave queued work alongside an active main.
    const command:CommandRecord={...f.main,id:'legacy-queued-worker',dedupeKey:'legacy-queued-worker',role:'worker',taskId:task.id,attempt:1,
      status:'queued',epoch:null,threadId:null,taskRevision:1,dependencyBindings:[]};
    try{
      raw.prepare('INSERT INTO commands(id,run_id,dedupe_key,role,task_id,attempt,status,epoch,body) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(command.id,f.run.id,command.dedupeKey,'worker',task.id,1,'queued',null,JSON.stringify(command));
      expect(()=>update(f,task)).toThrow(expect.objectContaining({code:'TASK_NOT_EDITABLE'}));
      expect(()=>cancel(f,task)).toThrow(expect.objectContaining({code:'TASK_NOT_EDITABLE'}));
      expect(f.store.snapshot(f.run.id).tasks[0]).toEqual(task);
      expect(()=>f.store.claimCommand(f.lease,command.id)).toThrow(expect.objectContaining({code:'MAIN_WORKER_CONFLICT'}));
    }finally{raw.close();}
  });
  it('enforces batch capacity across independent store connections and serializes the main agent',()=>{
    const f=fixture({disk:true,limits:{maxParallelWorkers:2}}),tasks=[delegate(f,'one'),delegate(f,'two'),delegate(f,'three')];
    const inputs=tasks.map(task=>({dedupeKey:`worker-${task.id}`,role:'worker' as const,taskId:task.id,input:'Perform work.'}));
    expect(()=>f.store.schedule(f.lease,[],[inputs[0]])).toThrow(expect.objectContaining({code:'MAIN_WORKER_CONFLICT'}));
    yieldMain(f);const events=pending(f);
    expect(()=>f.store.schedule(f.lease,events,inputs)).toThrow(expect.objectContaining({code:'WORKER_CAPACITY'}));
    expect(f.store.snapshot(f.run.id).commands.filter(command=>command.role==='worker')).toEqual([]);
    expect(pending(f)).toEqual(events);
    const scheduled=f.store.schedule(f.lease,events,inputs.slice(0,2)),second=open(f.filename,f.now);
    expect(second.claimCommand(f.lease,scheduled[1].id)?.id).toBe(scheduled[1].id);
    expect(f.store.claimCommand(f.lease,scheduled[0].id)?.id).toBe(scheduled[0].id);
    expect(second.claimCommand(f.lease,scheduled[0].id)).toBeUndefined();
    expect(()=>second.schedule(f.lease,[],[inputs[2]])).toThrow(expect.objectContaining({code:'WORKER_CAPACITY'}));
    expect(()=>second.schedule(f.lease,[],[{dedupeKey:'early-main',role:'main',input:'Review'}])).toThrow(expect.objectContaining({code:'MAIN_WORKER_CONFLICT'}));
    for(const command of scheduled){
      f.store.bindThread(f.lease,command.id,`thread-${command.id}`);
      f.store.finishCommand(f.lease,command.id,{status:'completed',text:'Completed work.'});
    }
    enterMain(f);
    expect(()=>f.store.schedule(f.lease,[],[inputs[2]])).toThrow(expect.objectContaining({code:'MAIN_WORKER_CONFLICT'}));
    expect(f.store.snapshot(f.run.id).events.filter(event=>event.type==='command.dispatched'&&event.payload.role==='worker')).toHaveLength(2);
  });
  it('permits contract changes for a requeued attempt while preserving the old result and attempt budget',()=>{
    const f=fixture(),first=submit(f,delegate(f));
    const retry=f.store.review(f.scope,{requestId:'reject-for-update',taskId:first.task.id,resultId:first.artifact.id,decision:'reject',reason:'Change the approach.'});
    const revised=update(f,retry,{acceptance:'Use independently checked evidence.'});
    expect(revised).toMatchObject({attempt:2,revision:2,status:'queued'});
    const second=submit(f,revised);
    expect(accept(f,second.task)).toMatchObject({attempt:2,revision:2,status:'accepted'});
    expect(f.store.snapshot(f.run.id).artifacts.map(value=>({revision:value.taskRevision,attempt:value.attempt}))).toEqual([{revision:1,attempt:1},{revision:2,attempt:2}]);
    expect(()=>update(f,second.task)).toThrow(expect.objectContaining({code:'TASK_NOT_EDITABLE'}));
  });
});

describe('leases and durable scheduling',()=>{
  it('records a definite failure before thread creation without permitting unbound success',()=>{
    const f=fixture(),task=delegate(f);
    yieldMain(f);
    f.store.schedule(f.lease,pending(f),[{dedupeKey:'worker-before-thread',role:'worker',taskId:task.id,input:'Inspect fixture.'}]);
    const worker=f.store.claimCommand(f.lease)!;
    expect(worker.threadId).toBeNull();
    for(const status of ['completed','interrupted'] as const){
      expect(()=>f.store.finishCommand(f.lease,worker.id,{status,text:'Output'})).toThrow(expect.objectContaining({code:'COMMAND_NOT_ACTIVE'}));
    }
    const result={status:'failed' as const,text:null};
    expect(f.store.finishCommand(f.lease,worker.id,result)).toMatchObject({status:'failed',threadId:null,errorCode:'TURN_FAILED'});
    expect(f.store.finishCommand(f.lease,worker.id,result).status).toBe('failed');
    const snapshot=f.store.snapshot(f.run.id);
    expect(snapshot.run).toMatchObject({status:'blocked',blockedReason:'WORKER_FAILED'});
    expect(snapshot.tasks[0].status).toBe('failed');
    expect(snapshot.artifacts).toEqual([]);
  });
  it('fences competing controllers across connections, renewal, release, and expiry',()=>{
    const f=fixture({disk:true}),second=open(f.filename,f.now);
    expect(()=>second.acquireLease(f.run.id,'controller-b',1000)).toThrow(expect.objectContaining({code:'LEASE_BUSY'}));
    f.advance(500);const renewed=f.store.renewLease(f.lease,1000);
    expect(renewed.epoch).toBe(1);expect(renewed.expiresAt).toBe(2500);
    f.advance(1000);
    expect(()=>f.store.renewLease(renewed,1000)).toThrow(expect.objectContaining({code:'STALE_LEASE'}));
    const replacement=second.acquireLease(f.run.id,'controller-b',1000);
    expect(replacement.epoch).toBe(2);
    expect(()=>delegate(f)).toThrow(expect.objectContaining({code:'STALE_LEASE'}));
    second.releaseLease(replacement);
    const third=f.store.acquireLease(f.run.id,'controller-c',1000);
    expect(third.epoch).toBe(3);
    expect(()=>second.releaseLease(replacement)).toThrow(expect.objectContaining({code:'STALE_LEASE'}));
  });
  it('increments the epoch when the same owner reacquires an expired lease',()=>{
    const f=fixture();f.advance(1000);
    const replacement=f.store.acquireLease(f.run.id,f.lease.owner,1000);
    expect(replacement.epoch).toBe(2);
    expect(()=>delegate(f)).toThrow(expect.objectContaining({code:'STALE_LEASE'}));
    expect(()=>f.store.delegate({...f.scope,epoch:2},{requestId:'new',taskKey:'new',capability:'analysis',instruction:'Inspect',acceptance:'Evidence'}))
      .toThrow(expect.objectContaining({code:'INVALID_SCOPE'}));
  });
  it('rolls back event handling, inserted commands, and budget on a failed scheduling batch',()=>{
    const store=open(),run=store.createRun({objective:'Atomic schedule'}),lease=store.acquireLease(run.id,'owner',1000);
    const event=store.snapshot(run.id).events[0];
    expect(()=>store.schedule(lease,[event.sequence],[
      {dedupeKey:'first',role:'main',input:'Plan'},
      {dedupeKey:'second',role:'worker',taskId:'missing',input:'Work'},
    ])).toThrow(expect.objectContaining({code:'TASK_NOT_FOUND'}));
    const snapshot=store.snapshot(run.id);
    expect(snapshot.events[0].handled).toBe(false);expect(snapshot.commands).toEqual([]);expect(snapshot.run.mainTurns).toBe(0);
    const commands=store.schedule(lease,[event.sequence],[{dedupeKey:'first',role:'main',input:'Plan'}]);
    expect(store.schedule(lease,[event.sequence],[{dedupeKey:'first',role:'main',input:'Plan'}])).toEqual(commands);
    expect(store.snapshot(run.id).run.mainTurns).toBe(1);
    expect(()=>store.schedule(lease,[],[{dedupeKey:'first',role:'main',input:'Different'}])).toThrow(expect.objectContaining({code:'DEDUPE_CONFLICT'}));
  });
  it('never acknowledges an event from another run and permits an empty acknowledgement batch',()=>{
    const f=fixture(),other=f.store.createRun({objective:'Other run'});
    const foreign=f.store.snapshot(other.id).events[0].sequence;
    expect(()=>f.store.schedule(f.lease,[foreign],[])).toThrow(expect.objectContaining({code:'EVENT_MISMATCH'}));
    delegate(f);const sequences=pending(f);
    expect(f.store.schedule(f.lease,sequences,[])).toEqual([]);
    expect(f.store.snapshot(f.run.id).events.every(event=>event.handled)).toBe(true);
    expect(f.store.snapshot(other.id).events[0].handled).toBe(false);
  });
  it('enforces a single active main turn and a reserved main-turn budget',()=>{
    const f=fixture({limits:{maxMainTurns:1}});
    expect(()=>f.store.schedule(f.lease,[],[{dedupeKey:'other-main',role:'main',input:'Other'}])).toThrow(expect.objectContaining({code:'MAIN_TURN_LIMIT'}));
    f.store.finishCommand(f.lease,f.main.id,{status:'completed',text:'Yield'});
    const sequences=pending(f);
    expect(()=>f.store.schedule(f.lease,sequences,[{dedupeKey:'second',role:'main',input:'Next'}])).toThrow(expect.objectContaining({code:'MAIN_TURN_LIMIT'}));
    expect(pending(f)).toEqual(sequences);
    const g=fixture();
    expect(()=>g.store.schedule(g.lease,[],[{dedupeKey:'other-main',role:'main',input:'Other'}])).toThrow(expect.objectContaining({code:'MAIN_TURN_ACTIVE'}));
  });
  it('accepts the bounded main context and rejects an oversized context atomically',()=>{
    const store=open(),run=store.createRun({objective:'Context bound'}),lease=store.acquireLease(run.id,'owner',1000);
    expect(()=>store.schedule(lease,[1],[{dedupeKey:'huge',role:'main',input:'x'.repeat(262145)}])).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    const [command]=store.schedule(lease,[1],[{dedupeKey:'bounded',role:'main',input:'x'.repeat(262144)}]);
    expect(command.input).toHaveLength(262144);
  });
  it('persists dispatch before side effects and never reclaims a command after restart',()=>{
    const f=fixture({disk:true}),task=delegate(f),worker=startWorker(f,task);
    yieldMain(f);
    expect(f.store.snapshot(f.run.id).tasks[0].status).toBe('running');
    f.store.close();f.advance(1000);
    const reopened=open(f.filename,f.now),lease=reopened.acquireLease(f.run.id,'recovery',1000);
    expect(reopened.claimCommand(lease)).toBeUndefined();
    expect(reopened.snapshot(f.run.id).commands.find(command=>command.id===worker.id)?.clientMessageId).toBe(worker.clientMessageId);
    expect(()=>reopened.finishCommand(f.lease,worker.id,{status:'completed',text:'Evidence'})).toThrow(expect.objectContaining({code:'STALE_LEASE'}));
    reopened.finishCommand(lease,worker.id,{status:'completed',text:'Evidence'});
    expect(reopened.snapshot(f.run.id).tasks[0].status).toBe('submitted');
    expect(reopened.snapshot(f.run.id).artifacts).toHaveLength(1);
  });
  it('rejects alternate task-attempt commands and preserves unhandled wakeups',()=>{
    const f=fixture(),task=delegate(f);
    yieldMain(f);
    const sequences=pending(f);
    f.store.schedule(f.lease,[],[{dedupeKey:'worker-first',role:'worker',taskId:task.id,input:'Work'}]);
    expect(()=>f.store.schedule(f.lease,sequences,[{dedupeKey:'worker-second',role:'worker',taskId:task.id,input:'Work'}]))
      .toThrow(expect.objectContaining({code:'ATTEMPT_EXISTS'}));
    expect(pending(f)).toEqual(sequences);
    const claimed=f.store.claimCommand(f.lease)!;
    expect(claimed.status).toBe('dispatching');expect(claimed.epoch).toBe(f.lease.epoch);
    expect(f.store.snapshot(f.run.id).tasks[0].status).toBe('running');
    expect(f.store.claimCommand(f.lease)).toBeUndefined();
  });
});

describe('scoped tool requests and immutable results',()=>{
  it('allows the main scope before ACK and deduplicates request payloads across tool kinds',()=>{
    const f=fixture(),first=delegate(f);
    expect(f.store.snapshot(f.run.id).commands[0].status).toBe('dispatching');
    expect(delegate(f)).toEqual(first);
    expect(f.store.snapshot(f.run.id).tasks).toHaveLength(1);
    expect(()=>f.store.delegate(f.scope,{requestId:'delegate-research',taskKey:'research',capability:'analysis',instruction:'Changed',acceptance:'Return source-backed findings.'}))
      .toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
    expect(()=>f.store.complete(f.scope,{requestId:'delegate-research',report:'Summary',ownContribution:'Integration',acceptedResultIds:[]}))
      .toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
    expect(()=>delegate(f,'research','another-request')).toThrow(expect.objectContaining({code:'TASK_KEY_EXISTS'}));
  });
  it('denies worker, cross-run, stale, and terminal-command scopes',()=>{
    const f=fixture(),task=delegate(f),worker=startWorker(f,task);
    const input={requestId:'unauthorized',taskKey:'extra',capability:'analysis' as const,instruction:'Inspect',acceptance:'Evidence'};
    expect(()=>f.store.delegate({...f.scope,commandId:worker.id},input)).toThrow(expect.objectContaining({code:'INVALID_SCOPE'}));
    const other=f.store.createRun({objective:'Other'}),otherLease=f.store.acquireLease(other.id,'other-owner',1000);
    expect(()=>f.store.delegate({...f.scope,runId:other.id,owner:otherLease.owner,epoch:otherLease.epoch},input)).toThrow(expect.objectContaining({code:'COMMAND_NOT_FOUND'}));
    f.store.finishCommand(f.lease,f.main.id,{status:'completed',text:'Yield'});
    expect(()=>f.store.delegate(f.scope,input)).toThrow(expect.objectContaining({code:'INVALID_SCOPE'}));
  });
  it('enforces task and field limits without consuming a request identifier on rejection',()=>{
    const f=fixture({limits:{maxTasks:1}});
    const invalid={requestId:'correctable',taskKey:'bad key',capability:'analysis' as const,instruction:'Inspect',acceptance:'Evidence'};
    expect(()=>f.store.delegate(f.scope,invalid)).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    const first=f.store.delegate(f.scope,{...invalid,taskKey:'good'});
    expect(first.taskKey).toBe('good');
    expect(()=>delegate(f,'second')).toThrow(expect.objectContaining({code:'TASK_LIMIT'}));
    expect(f.store.snapshot(f.run.id).tasks).toHaveLength(1);
  });
  it('binds thread and turn identities once and stores one immutable artifact for a successful attempt',()=>{
    const f=fixture({disk:true}),task=delegate(f),worker=startWorker(f,task);
    expect(f.store.bindThread(f.lease,worker.id,worker.threadId!)).toEqual(worker);
    expect(()=>f.store.bindThread(f.lease,worker.id,'other-thread')).toThrow(expect.objectContaining({code:'THREAD_MISMATCH'}));
    expect(()=>f.store.ackCommand(f.lease,worker.id,'other-turn')).toThrow(expect.objectContaining({code:'TURN_MISMATCH'}));
    expect(()=>f.store.finishCommand(f.lease,worker.id,{status:'completed',text:' '})).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    expect(f.store.snapshot(f.run.id).artifacts).toEqual([]);
    const result={status:'completed' as const,text:'A precise immutable result.'};
    const completed=f.store.finishCommand(f.lease,worker.id,result);
    expect(f.store.finishCommand(f.lease,worker.id,result)).toEqual(completed);
    expect(()=>f.store.finishCommand(f.lease,worker.id,{...result,text:'Different result.'})).toThrow(expect.objectContaining({code:'RESULT_CONFLICT'}));
    const snapshot=f.store.snapshot(f.run.id),artifact=snapshot.artifacts[0];
    expect(snapshot.artifacts).toHaveLength(1);expect(snapshot.tasks[0].resultId).toBe(artifact.id);
    expect(artifact.sha256).toBe(createHash('sha256').update(result.text).digest('hex'));
    expect(snapshot.events.filter(event=>event.type==='task.submitted')).toHaveLength(1);
    const raw=new DatabaseSync(f.filename);
    try{expect(()=>raw.prepare("UPDATE artifacts SET body='{}' WHERE id=?").run(artifact.id)).toThrow(/immutable/);}
    finally{raw.close();}
  });
  it('returns the original tool result after restart without creating duplicate tasks or events',()=>{
    const f=fixture({disk:true}),task=delegate(f),before=f.store.snapshot(f.run.id);
    f.store.close();const store=open(f.filename,f.now);
    const result=store.delegate(f.scope,{requestId:'delegate-research',taskKey:'research',capability:'analysis',instruction:'Inspect the supplied fixture.',acceptance:'Return source-backed findings.'});
    expect(result).toEqual(task);expect(store.snapshot(f.run.id)).toEqual(before);
  });
  it('retains both attempt artifacts and rejects stale reviews after rework',()=>{
    const f=fixture(),first=submit(f,delegate(f));
    const retry=f.store.review(f.scope,{requestId:'reject-1',taskId:first.task.id,resultId:first.artifact.id,decision:'reject',reason:'Add independent evidence.'});
    expect(retry).toMatchObject({status:'queued',attempt:2,resultId:null,feedback:'Add independent evidence.'});
    expect(()=>f.store.review(f.scope,{requestId:'stale-review',taskId:first.task.id,resultId:first.artifact.id,decision:'accept',reason:'Old evidence'}))
      .toThrow(expect.objectContaining({code:'STALE_RESULT'}));
    const second=submit(f,retry);
    expect(accept(f,second.task)).toMatchObject({status:'accepted',attempt:2,resultId:second.artifact.id});
    expect(f.store.snapshot(f.run.id).artifacts.map(artifact=>artifact.attempt)).toEqual([1,2]);
    expect(()=>f.store.review(f.scope,{requestId:'late-review',taskId:first.task.id,resultId:first.artifact.id,decision:'accept',reason:'Late old evidence'}))
      .toThrow(expect.objectContaining({code:'STALE_RESULT'}));
  });
  it('blocks after the configured attempt limit and never schedules a third attempt',()=>{
    const f=fixture(),first=submit(f,delegate(f));
    const secondTask=f.store.review(f.scope,{requestId:'reject-1',taskId:first.task.id,resultId:first.artifact.id,decision:'reject',reason:'Needs work'});
    const second=submit(f,secondTask);
    const failed=f.store.review(f.scope,{requestId:'reject-2',taskId:second.task.id,resultId:second.artifact.id,decision:'reject',reason:'Still unsupported'});
    expect(failed).toMatchObject({status:'failed',attempt:2});
    expect(f.store.snapshot(f.run.id).run).toMatchObject({status:'blocked',blockedReason:'ATTEMPT_LIMIT'});
    expect(()=>f.store.schedule(f.lease,[],[{dedupeKey:'attempt-3',role:'worker',taskId:failed.id,input:'Again'}])).toThrow(expect.objectContaining({code:'RUN_NOT_RUNNING'}));
  });
  it('requires the exact accepted artifact set and a substantive main contribution before completion',()=>{
    const f=fixture();
    const completion={requestId:'complete',report:'Integrated report.',ownContribution:'Resolved contradictions and synthesized the conclusion.',acceptedResultIds:[] as string[]};
    expect(()=>f.store.complete(f.scope,completion)).toThrow(expect.objectContaining({code:'TASKS_NOT_ACCEPTED'}));
    const submitted=submit(f,delegate(f));
    expect(()=>f.store.complete(f.scope,{...completion,acceptedResultIds:[submitted.artifact.id]})).toThrow(expect.objectContaining({code:'TASKS_NOT_ACCEPTED'}));
    accept(f,submitted.task);
    expect(()=>f.store.complete(f.scope,completion)).toThrow(expect.objectContaining({code:'RESULT_SET_MISMATCH'}));
    expect(()=>f.store.complete(f.scope,{...completion,ownContribution:' ',acceptedResultIds:[submitted.artifact.id]})).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    expect(()=>f.store.complete(f.scope,{...completion,acceptedResultIds:[submitted.artifact.id,submitted.artifact.id]})).toThrow(expect.objectContaining({code:'INVALID_INPUT'}));
    const completed=f.store.complete(f.scope,{...completion,acceptedResultIds:[submitted.artifact.id]});
    expect(completed).toMatchObject({status:'completed',finalReport:completion.report,ownContribution:completion.ownContribution});
    expect(f.store.complete(f.scope,{...completion,acceptedResultIds:[submitted.artifact.id]})).toEqual(completed);
    f.store.finishCommand(f.lease,f.main.id,{status:'completed',text:'Final turn'});
    f.store.schedule(f.lease,pending(f),[]);
    expect(f.store.snapshot(f.run.id).events.every(event=>event.handled)).toBe(true);
    expect(f.store.snapshot(f.run.id).events.filter(event=>event.type==='run.completed')).toHaveLength(1);
    expect(f.store.blockRun(f.lease,'LATE_FAILURE').status).toBe('completed');
    expect(f.store.cancelRun(f.lease).status).toBe('completed');
  });
});

describe('uncertain delivery and cancellation',()=>{
  it('reconciles an old epoch without replay and resumes only delivery-unknown blocks',()=>{
    const f=fixture(),task=delegate(f),worker=startWorker(f,task);
    yieldMain(f);
    f.store.markUnknown(f.lease,worker.id,'ACK_LOST');
    expect(f.store.snapshot(f.run.id).run).toMatchObject({status:'blocked',blockedReason:'DELIVERY_UNKNOWN'});
    expect(f.store.claimCommand(f.lease)).toBeUndefined();
    f.advance(1000);const recovered=f.store.acquireLease(f.run.id,'controller-b',1000);
    f.store.ackCommand(recovered,worker.id,worker.turnId!);
    f.store.finishCommand(recovered,worker.id,{status:'completed',text:'Recovered evidence'});
    const snapshot=f.store.snapshot(f.run.id);
    expect(snapshot.run).toMatchObject({status:'running',blockedReason:null});
    expect(snapshot.commands).toHaveLength(2);expect(snapshot.artifacts).toHaveLength(1);
    expect(snapshot.commands.find(command=>command.id===worker.id)?.epoch).toBe(1);
    expect(snapshot.events.filter(event=>event.type==='run.resumed')).toHaveLength(1);
  });
  it('waits for every unresolved command before resuming an uncertain run',()=>{
    const f=fixture(),one=delegate(f,'one'),two=delegate(f,'two'),first=startWorker(f,one),second=startWorker(f,two);
    yieldMain(f);
    f.store.markUnknown(f.lease,first.id,'ACK_LOST');f.store.markUnknown(f.lease,second.id,'DISCONNECTED');
    f.store.finishCommand(f.lease,first.id,{status:'completed',text:'One'});
    expect(f.store.snapshot(f.run.id).run.status).toBe('blocked');
    f.store.finishCommand(f.lease,second.id,{status:'completed',text:'Two'});
    expect(f.store.snapshot(f.run.id).run.status).toBe('running');
  });
  it('does not automatically clear an explicit non-delivery block',()=>{
    const f=fixture(),worker=startWorker(f,delegate(f));
    yieldMain(f);
    f.store.blockRun(f.lease,'BUDGET_STOP');
    f.store.finishCommand(f.lease,worker.id,{status:'completed',text:'Evidence'});
    expect(f.store.snapshot(f.run.id).run).toMatchObject({status:'blocked',blockedReason:'BUDGET_STOP'});
  });
  it('preserves an earlier explicit block when a different delivery later becomes unknown',()=>{
    const f=fixture(),worker=startWorker(f,delegate(f));
    yieldMain(f);
    f.store.blockRun(f.lease,'VALIDATION_FAILED');
    f.store.markUnknown(f.lease,worker.id,'RPC_TIMEOUT');
    expect(f.store.snapshot(f.run.id).run.blockedReason).toBe('VALIDATION_FAILED');
    f.store.finishCommand(f.lease,worker.id,{status:'completed',text:'Evidence'});
    expect(f.store.snapshot(f.run.id).run).toMatchObject({status:'blocked',blockedReason:'VALIDATION_FAILED'});
  });
  it('cancels queued work and records late terminal output without creating an acceptable artifact',()=>{
    const f=fixture(),activeTask=delegate(f,'active'),queuedTask=delegate(f,'queued'),worker=startWorker(f,activeTask);
    const [queued]=f.store.schedule(f.lease,[],[{dedupeKey:'queued-worker',role:'worker',taskId:queuedTask.id,input:'Queued work'}]);
    f.store.cancelRun(f.lease);
    expect(f.store.snapshot(f.run.id).commands.find(command=>command.id===queued.id)).toMatchObject({status:'failed',errorCode:'RUN_CANCELLED'});
    expect(f.store.claimCommand(f.lease)).toBeUndefined();
    f.store.markUnknown(f.lease,worker.id,'LATE_DISCONNECT');
    f.store.finishCommand(f.lease,worker.id,{status:'completed',text:'Too late'});
    const snapshot=f.store.snapshot(f.run.id);
    expect(snapshot.run.status).toBe('cancelled');expect(snapshot.artifacts).toEqual([]);
    expect(snapshot.tasks.every(task=>task.status==='cancelled')).toBe(true);
    expect(()=>f.store.review(f.scope,{requestId:'late-review',taskId:activeTask.id,resultId:'anything',decision:'accept',reason:'Late'})).toThrow(expect.objectContaining({code:'INVALID_SCOPE'}));
    expect(f.store.blockRun(f.lease,'LATE_FAILURE').status).toBe('cancelled');
  });
  it('records worker interruption as a terminal failure and preserves the result fingerprint',()=>{
    const f=fixture(),worker=startWorker(f,delegate(f));
    const result={status:'interrupted' as const,text:null};
    expect(f.store.finishCommand(f.lease,worker.id,result)).toMatchObject({status:'failed',errorCode:'TURN_INTERRUPTED'});
    expect(f.store.finishCommand(f.lease,worker.id,result).status).toBe('failed');
    expect(()=>f.store.finishCommand(f.lease,worker.id,{status:'failed',text:null})).toThrow(expect.objectContaining({code:'RESULT_CONFLICT'}));
    expect(f.store.snapshot(f.run.id)).toMatchObject({run:{status:'blocked',blockedReason:'WORKER_FAILED'},tasks:[{status:'failed'}],artifacts:[]});
  });
  it('keeps a run completed even if the finishing main transport reports failure',()=>{
    const f=fixture(),submitted=submit(f,delegate(f));accept(f,submitted.task);
    f.store.complete(f.scope,{requestId:'complete',report:'Report',ownContribution:'Integrated evidence',acceptedResultIds:[submitted.artifact.id]});
    f.store.markUnknown(f.lease,f.main.id,'AFTER_COMPLETION');
    expect(f.store.snapshot(f.run.id).run.status).toBe('completed');
    f.store.finishCommand(f.lease,f.main.id,{status:'failed',text:null});
    expect(f.store.snapshot(f.run.id).run.status).toBe('completed');
  });
});
