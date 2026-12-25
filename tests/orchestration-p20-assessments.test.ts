import {afterEach,expect,it} from 'vitest';
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {p13Fixture} from './helpers/p13-code.js';
import {OrchestrationStore} from '../src/server/orchestration/store.js';
import {orchestrationToolsForRun,callOrchestrationTool} from '../src/server/orchestration/tools.js';
import type {CodeAssessment} from '../src/shared/code-assessment.js';
import type {ReviewInput,ToolScope} from '../src/server/orchestration/types.js';

const fixtures:ReturnType<typeof p13Fixture>[]=[];
const policy={version:1 as const,criteria:[{id:'correctness',label:'Correctness',required:true},{id:'compatibility',label:'Compatibility',required:true}]};
const output={summary:'Implemented the worker function',tests:'Passed the exact frozen tests',limits:'No external dependencies'};
function setup(assessed=true){const f=p13Fixture(false,undefined,c=>{if(assessed)c.assessmentPolicy=structuredClone(policy);});fixtures.push(f);return f;}
afterEach(()=>{for(const f of fixtures.splice(0)){f.store.close();rmSync(f.directory,{recursive:true,force:true});}});
function published(f:ReturnType<typeof setup>){
 const w=f.workspace();w.write('worker-edit','worker.mjs',f.codeHash('export const worker=0;\n'),'export const worker=1;\n');
 const state=w.state(),testKey=`test:${state.actor}:p20-unit-synthetic`;
 // Binding tests use explicit synthetic evidence, never claim real sandbox execution.
 f.store.codeAccess(f.workerScope,(_run,_command,put)=>put(testKey,{actor:state.actor,state:'completed',passed:true,treeHash:state.treeHash}));
 const publication=w.publish('worker-publication',output);f.finishWorker();
 const scope=f.mainScope,resultId=f.store.snapshot(f.run.id).tasks[0].resultId!;
 const assessment:CodeAssessment={publicationHash:f.codeHash(publication),ratings:policy.criteria.map(c=>({criterionId:c.id,status:'pass',reason:'Reviewed exact changed worker code and bound host receipt',evidence:[{kind:'file',path:'worker.mjs'},{kind:'test',receiptKey:publication.testReceipt}]}))};
 const input:ReviewInput={requestId:'review-p20',taskId:f.task.id,resultId,decision:'accept',reason:'Independent code review',assessment};
 return {scope,publication,assessment,input,inspect:()=>f.workspace(scope).inspect(f.task.id)};
}
function sql(f:ReturnType<typeof setup>,action:(db:DatabaseSync)=>void){const db=new DatabaseSync(join(f.directory,'state.sqlite'));try{action(db);}finally{db.close();}}
const code=(name:string)=>expect.objectContaining({code:name});

it('requires structured assessment without changing task, events or request receipts on failure',()=>{
 const f=setup(),p=published(f);p.inspect();const {assessment:_assessment,...missing}=p.input,before=f.store.snapshot(f.run.id);
 expect(()=>f.store.review(p.scope,missing)).toThrow(code('CODE_ASSESSMENT_REQUIRED'));
 expect(f.store.snapshot(f.run.id)).toEqual(before);expect(f.store.codeReviews(f.run.id)).toEqual([]);
 sql(f,db=>expect(db.prepare('SELECT COUNT(*) AS n FROM tool_requests WHERE request_id=?').get(p.input.requestId)?.n).toBe(0));
});

it.each(['unknown','fail'] as const)('does not accept a required %s judgment',status=>{
 const f=setup(),p=published(f);p.inspect();p.assessment.ratings[0].status=status;
 expect(()=>f.store.review(p.scope,p.input)).toThrow(code('CODE_ASSESSMENT_INCOMPLETE'));
 expect(f.store.codeReviews(f.run.id)).toEqual([]);expect(f.store.snapshot(f.run.id).tasks[0].status).toBe('submitted');
});

it('persists attributable accepted judgments separately from immutable host test facts',()=>{
 const f=setup(),p=published(f);p.inspect();const result=f.store.review(p.scope,p.input),history=f.store.codeReviews(f.run.id);
 expect(result.status).toBe('accepted');expect(history).toHaveLength(1);
 expect(history[0]).toMatchObject({id:p.input.requestId,runId:f.run.id,taskId:f.task.id,taskRevision:1,attempt:1,resultId:p.input.resultId,workerCommandId:f.worker.id,reviewerCommandId:p.scope.commandId,source:'main-model',decision:'accept',contractHash:f.codeHash(f.store.snapshot(f.run.id).run.codeContract),policyHash:f.codeHash(policy),publicationHash:p.assessment.publicationHash,treeHash:p.publication.treeHash,testReceipt:p.publication.testReceipt,assessment:p.assessment});
 expect(history[0].artifactSha256).toBe(f.store.snapshot(f.run.id).artifacts[0].sha256);
 expect(f.workspace(p.scope).state().reviewHistory).toEqual(history);f.reopen();expect(f.store.codeReviews(f.run.id)).toEqual(history);
});

it('freezes a rejected artifact attempt before advancing the task and replays without another row',()=>{
 const f=setup(),p=published(f);p.inspect();p.input.decision='reject';p.assessment.ratings[0].status='unknown';p.assessment.ratings[0].evidence=[];
 const rejected=f.store.review(p.scope,p.input);expect(rejected).toMatchObject({status:'queued',attempt:2,resultId:null});
 expect(f.store.codeReviews(f.run.id)[0]).toMatchObject({attempt:1,taskRevision:1,resultId:p.input.resultId,decision:'reject'});
 expect(f.store.review(p.scope,p.input)).toEqual(rejected);expect(f.store.codeReviews(f.run.id)).toHaveLength(1);
 expect(()=>f.store.review(p.scope,{...p.input,assessment:{...p.assessment,ratings:p.assessment.ratings.map(r=>({...r,reason:'Changed after ACK loss'}))}})).toThrow(code('REQUEST_CONFLICT'));
});

it('replays exact acceptance after ACK loss while changed payload conflicts',()=>{
 const f=setup(),p=published(f);p.inspect();const accepted=f.store.review(p.scope,p.input);f.reopen();
 expect(f.store.review(p.scope,p.input)).toEqual(accepted);expect(f.store.codeReviews(f.run.id)).toHaveLength(1);
 expect(()=>f.store.review(p.scope,{...p.input,reason:'Different reason'})).toThrow(code('REQUEST_CONFLICT'));
});

it.each(['accept','reject'] as const)('requires current-turn inspection for structured %s',decision=>{
 const f=setup(),p=published(f);p.input.decision=decision;if(decision==='reject')p.assessment.ratings[0].status='unknown';
 expect(()=>f.store.review(p.scope,p.input)).toThrow(code('CODE_INSPECTION_REQUIRED'));p.inspect();
 f.store.finishCommand(f.lease,p.scope.commandId,{status:'completed',text:JSON.stringify({status:'waiting',summary:'Continue review'})});
 const next=f.store.schedule(f.lease,[],[{role:'main',dedupeKey:'p20-next-review',input:'Review exact publication'}])[0];
 f.store.claimCommand(f.lease,next.id);f.store.bindThread(f.lease,next.id,'main-thread');f.store.beginSubmission(f.lease,next.id);f.store.ackCommand(f.lease,next.id,'p20-next-turn');
 const scope:ToolScope={runId:f.run.id,owner:f.lease.owner,epoch:f.lease.epoch,commandId:next.id};
 expect(()=>f.store.review(scope,p.input)).toThrow(code('CODE_INSPECTION_REQUIRED'));f.workspace(scope).inspect(f.task.id);
 expect(f.store.review(scope,p.input).status).toBe(decision==='accept'?'accepted':'queued');
});

it('rejects a worker impersonating a main reviewer before any ledger write',()=>{
 const f=setup(),p=published(f);p.inspect();expect(()=>f.store.review(f.workerScope,p.input)).toThrow(code('INVALID_SCOPE'));expect(f.store.codeReviews(f.run.id)).toEqual([]);
});

it.each(['stale-publication','wrong-test-key','read-only-file','unchanged-file','missing-test-reference'])('denies %s evidence',kind=>{
 const f=setup(),p=published(f);p.inspect();
 if(kind==='stale-publication')p.assessment.publicationHash='0'.repeat(64);
 else if(kind==='wrong-test-key')p.assessment.ratings[0].evidence=[{kind:'test',receiptKey:'test:another-actor:passed'}];
 else if(kind==='read-only-file')p.assessment.ratings[0].evidence=[{kind:'file',path:'tests.test.mjs'}];
 else if(kind==='unchanged-file')p.assessment.ratings[0].evidence=[{kind:'file',path:'main.mjs'}];
 else for(const rating of p.assessment.ratings)rating.evidence=[{kind:'file',path:'worker.mjs'}];
 expect(()=>f.store.review(p.scope,p.input)).toThrow(code(kind==='stale-publication'?'CODE_PUBLICATION_MISMATCH':'CODE_ASSESSMENT_EVIDENCE'));
 expect(f.store.codeReviews(f.run.id)).toEqual([]);
});

it.each([{actor:'old-attempt'},{treeHash:'0'.repeat(64)},{state:'unknown'},{passed:false}])('rejects inconsistent stored host receipt %j',change=>{
 const f=setup(),p=published(f);p.inspect();sql(f,db=>{const row=db.prepare('SELECT body FROM code_state WHERE run_id=? AND key=?').get(f.run.id,p.publication.testReceipt)!;db.prepare('UPDATE code_state SET body=? WHERE run_id=? AND key=?').run(JSON.stringify({...JSON.parse(String(row.body)),...change}),f.run.id,p.publication.testReceipt);});
 expect(()=>f.store.review(p.scope,p.input)).toThrow(code('CODE_ASSESSMENT_EVIDENCE'));expect(f.store.codeReviews(f.run.id)).toEqual([]);
});

it('preserves legacy reason-only acceptance and rejects an unsolicited structured assessment',()=>{
 const f=setup(false),p=published(f);p.inspect();expect(()=>f.store.review(p.scope,p.input)).toThrow(code('CODE_ASSESSMENT_UNSUPPORTED'));
 const {assessment:_assessment,...legacy}=p.input;expect(f.store.review(p.scope,legacy).status).toBe('accepted');expect(f.store.codeReviews(f.run.id)).toEqual([]);
 expect(Object.hasOwn(f.store.snapshot(f.run.id).run.codeContract!,'assessmentPolicy')).toBe(false);
});

it('keeps legacy tool schema unchanged and requires assessment only for opted-in contracts',()=>{
 const legacy=setup(false),assessed=setup();
 const oldSchema=orchestrationToolsForRun(legacy.run).find(t=>t.name==='review_task')!.inputSchema as {required:string[];properties:Record<string,unknown>};
 const newSchema=orchestrationToolsForRun(assessed.run).find(t=>t.name==='review_task')!.inputSchema as {required:string[];properties:Record<string,unknown>};
 expect(oldSchema.required).not.toContain('assessment');expect(Object.hasOwn(oldSchema.properties,'assessment')).toBe(false);expect(newSchema.required).toContain('assessment');
 expect(orchestrationToolsForRun(assessed.run,'worker').some(t=>t.name==='review_task')).toBe(false);
 const p=published(assessed);p.inspect();const {assessment:_assessment,...missing}=p.input;
 expect(callOrchestrationTool(assessed.store,p.scope,'review_task',missing)).toMatchObject({isError:true});expect(assessed.store.codeReviews(assessed.run.id)).toEqual([]);
});

it('rejects all ledger updates, deletes and INSERT OR REPLACE, including identity changes',()=>{
 const f=setup(),p=published(f);p.inspect();f.store.review(p.scope,p.input);const original=f.store.codeReviews(f.run.id);
 sql(f,db=>{
  for(const query of ["UPDATE code_reviews SET body='{}'","UPDATE code_reviews SET id='rewritten'","UPDATE code_reviews SET run_id='rewritten'","UPDATE code_reviews SET task_id='rewritten'","UPDATE code_reviews SET result_id='rewritten'","UPDATE code_reviews SET reviewer_command_id='rewritten'",'DELETE FROM code_reviews','INSERT OR REPLACE INTO code_reviews SELECT * FROM code_reviews'])expect(()=>db.exec(query)).toThrow(/immutable code review/);
 });expect(f.store.codeReviews(f.run.id)).toEqual(original);
});

it('rolls back ledger, event, acceptance marker and request receipt when task persistence fails',()=>{
 const f=setup(),p=published(f);p.inspect();const before=f.store.snapshot(f.run.id);
 sql(f,db=>db.exec("CREATE TRIGGER p20_injected_failure BEFORE UPDATE ON tasks WHEN NEW.status='accepted' BEGIN SELECT RAISE(ABORT,'p20 injected task persistence failure'); END"));
 expect(()=>f.store.review(p.scope,p.input)).toThrow(/p20 injected task persistence failure/);expect(f.store.codeReviews(f.run.id)).toEqual([]);expect(f.store.snapshot(f.run.id)).toEqual(before);
 expect(f.store.codeRecord(f.run.id,`accepted:${f.task.id}`)).toBeUndefined();sql(f,db=>{expect(db.prepare('SELECT COUNT(*) AS n FROM tool_requests WHERE request_id=?').get(p.input.requestId)?.n).toBe(0);db.exec('DROP TRIGGER p20_injected_failure');});
 expect(f.store.review(p.scope,p.input).status).toBe('accepted');expect(f.store.codeReviews(f.run.id)).toHaveLength(1);
});

it('migrates schema16 only after lease expiry while preserving old row bytes and contract hashes',()=>{
 const f=setup(false),filename=join(f.directory,'state.sqlite');let rows:unknown[]=[];const oldHash=f.codeHash(f.contract);f.store.close();
 sql(f,db=>{db.exec('DROP TABLE code_reviews; PRAGMA user_version=16');rows=db.prepare('SELECT id,body FROM runs ORDER BY id').all();});
 expect(()=>new OrchestrationStore(filename)).toThrow(code('MIGRATION_LEASE_ACTIVE'));
 sql(f,db=>{expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(16);expect(db.prepare('SELECT id,body FROM runs ORDER BY id').all()).toEqual(rows);expect(db.prepare("SELECT name FROM sqlite_master WHERE name='code_reviews'").get()).toBeUndefined();});
 f.advance();f.reopen();expect(f.codeHash(f.store.snapshot(f.run.id).run.codeContract)).toBe(oldHash);
 sql(f,db=>{expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(17);expect(db.prepare('SELECT id,body FROM runs ORDER BY id').all()).toEqual(rows);});expect(f.store.codeReviews(f.run.id)).toEqual([]);
});

it('rejects a future database version without migrating or changing old rows',()=>{
 const f=setup(),filename=join(f.directory,'state.sqlite');f.store.close();let rows:unknown[]=[];
 sql(f,db=>{db.exec('PRAGMA user_version=18');rows=db.prepare('SELECT id,body FROM runs').all();});
 expect(()=>new OrchestrationStore(filename)).toThrow(code('SCHEMA_MISMATCH'));
 sql(f,db=>{expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(18);expect(db.prepare('SELECT id,body FROM runs').all()).toEqual(rows);});
});

// Direct trusted-host callers must not persist identifiers the feedback protocol cannot project.
it.each(['review:1','r'.repeat(161)])('rejects an incompatible structured review identifier %s atomically',requestId=>{
 const f=setup(),p=published(f);p.inspect();const before=f.store.snapshot(f.run.id);
 expect(()=>f.store.review(p.scope,{...p.input,requestId})).toThrow(code('CODE_ASSESSMENT_INVALID'));
 expect(f.store.snapshot(f.run.id)).toEqual(before);expect(f.store.codeReviews(f.run.id)).toEqual([]);
});
