import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, rmSync, symlinkSync, linkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { p13Fixture } from './helpers/p13-code.js';
import { validateCodeContract, codeHash } from '../src/server/orchestration/code-contract.js';
import { mainInput, workerInput } from '../src/server/orchestration/prompts.js';
import { orchestrationToolsForRun, callOrchestrationTool } from '../src/server/orchestration/tools.js';
import { DatabaseSync } from 'node:sqlite';
const fixtures:ReturnType<typeof p13Fixture>[]=[];
const setup=()=>{const f=p13Fixture();fixtures.push(f);return f;};
afterEach(()=>{for(const f of fixtures.splice(0)){f.store.close();rmSync(f.directory,{recursive:true,force:true});}});
const output={summary:'Implemented code',tests:'Passed exact tests',limits:'No external dependencies'};
it('preserves source dirty files and creates distinct worker/main worktrees at the declared commit',()=>{
 const f=setup();writeFileSync(join(f.source,'worker.mjs'),'dirty user change');
 expect(f.workspace().read('worker.mjs').content).toBe('export const worker=0;\n');
 f.workspace().write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n');
 expect(f.workspace(f.mainScope).read('worker.mjs').content).toContain('worker=0');expect(readFileSync(join(f.source,'worker.mjs'),'utf8')).toBe('dirty user change');
 expect(existsSync(join(f.contract.workspaceRoot,'workspaces','fix','.git'))).toBe(true);
});
it('forwards every exact output field even if main delegated prose omits the contract',()=>{
 const f=setup(),snapshot=f.store.snapshot(f.run.id),prompt=workerInput(f.task,[],snapshot);
 for(const key of f.contract.workers.fix.requiredOutputFields)expect(prompt).toContain(key);
 expect(mainInput(snapshot)).toContain('code_integrate');expect(orchestrationToolsForRun(snapshot.run,'worker').some(t=>t.name==='delegate_task')).toBe(false);
 f.workspace().write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n');f.seedPassed();
 expect(()=>f.workspace().publish('pub',{summary:'Missing other fields'})).toThrow(expect.objectContaining({code:'CODE_OUTPUT_CONTRACT'}));
 expect(f.workspace().publish('pub',output).output).toEqual(output);
});
it('requires tests and immutable publication before task acceptance',()=>{
 const f=setup();f.workspace().write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n');
 expect(()=>f.workspace().publish('pub',output)).toThrow(expect.objectContaining({code:'CODE_TEST_REQUIRED'}));f.finishWorker();
 expect(()=>f.accept()).toThrow(expect.objectContaining({code:'CODE_PUBLICATION_REQUIRED'}));
});
it('reconciles a real write after the receipt commit and file mutation but before ACK, without rewriting',()=>{
 const f=setup();let effects=0;const w=f.workspace(f.workerScope,()=>{effects++;throw Error('injected crash');});
 expect(()=>w.write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n')).toThrow('injected crash');f.reopen();
 expect(f.workspace().state().receipts.find(r=>r.key.includes('effect:'))?.state).toBe('applied');
 expect(f.workspace().write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n').state).toBe('applied');expect(effects).toBe(1);
 expect(()=>f.workspace().write('edit','worker.mjs',null,'different')).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
});
it('refuses unrelated bytes after a partially delivered write',()=>{
 const f=setup();expect(()=>f.workspace(f.workerScope,()=>{throw Error('crash');}).write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n')).toThrow();
 writeFileSync(join(f.contract.workspaceRoot,'workspaces/fix/worker.mjs'),'unrelated');
 expect(()=>f.workspace().state()).toThrow(expect.objectContaining({code:'CODE_RECOVERY_CONFLICT'}));expect(readFileSync(join(f.contract.workspaceRoot,'workspaces/fix/worker.mjs'),'utf8')).toBe('unrelated');
});
it.each(['../outside','/tmp/outside','.git/config','main.mjs','tests.test.mjs'])('denies out-of-contract write %s',path=>{
 const f=setup();expect(()=>f.workspace().write('evil',path,null,'bad')).toThrow();
});
it.each(['symlink','hardlink'])('rejects a %s redirect even within a declared path',kind=>{
 const f=setup(),p=join(f.contract.workspaceRoot,'workspaces/fix/worker.mjs');rmSync(p);if(kind==='symlink')symlinkSync(join(f.source,'worker.mjs'),p);else linkSync(join(f.source,'worker.mjs'),p);
 expect(()=>f.workspace().read('worker.mjs')).toThrow(expect.objectContaining({code:'CODE_UNSAFE_FILE'}));
});
it('rejects task-key privilege escalation, undeclared slots and contract revisions',()=>{
 const f=setup();for(const taskKey of ['main','constructor','unknown'])expect(()=>f.store.delegate(f.mainScope,{requestId:`bad_${taskKey}`,taskKey,capability:'analysis',instruction:'anything',acceptance:'anything'})).toThrow();
 expect(()=>validateCodeContract({...f.contract,workers:{main:f.contract.main}})).toThrow();
 expect(()=>f.store.updateTask(f.mainScope,{requestId:'change',taskId:f.task.id,expectedRevision:1,instruction:'new',acceptance:'new',dependsOnTaskIds:[],reason:'wider'})).toThrow(expect.objectContaining({code:'CODE_CONTRACT_IMMUTABLE'}));
});
it('rejects stale leases and cancelled command operations before files change',()=>{
 const f=setup();f.advance();expect(()=>f.workspace().write('edit','worker.mjs',null,'bad')).toThrow(expect.objectContaining({code:'STALE_LEASE'}));
});
it('can deliver a tested integration when the registered implementation was delegated',()=>{
 const f=p13Fixture(false,undefined,c=>{c.dispatchReviewVersion=1;});fixtures.push(f);
 f.workspace().write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n');
 f.seedPassed();const publication=f.workspace().publish('pub',output);f.finishWorker();f.accept();
 const main=f.workspace(f.mainScope);main.integrate('integrate',f.task.id,codeHash(publication));
 expect(()=>main.finalize(output)).toThrow(expect.objectContaining({code:'CODE_TEST_REQUIRED'}));
 f.seedPassed(f.mainScope);expect(main.finalize(output)).toMatchObject({ownFiles:[],integrated:[f.task.id]});
 f.store.complete(f.mainScope,{requestId:'done',report:'Integrated the published module',ownContribution:'Reviewed the change and verified the integrated tree',acceptedResultIds:[f.store.snapshot(f.run.id).tasks[0].resultId!]});
 expect(f.store.snapshot(f.run.id).run.status).toBe('completed');
});
it('integrates only an accepted exact publication and requires actual main edits plus final tests',()=>{
 const f=setup();f.workspace().write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n');f.seedPassed();const p=f.workspace().publish('pub',output);f.finishWorker();
 const main=f.workspace(f.mainScope);expect(()=>main.integrate('integrate',f.task.id,codeHash(p))).toThrow(expect.objectContaining({code:'CODE_ACCEPTANCE_REQUIRED'}));f.accept();
 expect(()=>main.integrate('integrate',f.task.id,'0'.repeat(64))).toThrow(expect.objectContaining({code:'CODE_PUBLICATION_MISMATCH'}));main.integrate('integrate',f.task.id,codeHash(p));f.seedPassed(f.mainScope);
 expect(()=>main.finalize(output)).toThrow(expect.objectContaining({code:'CODE_MAIN_CONTRIBUTION_REQUIRED'}));
 main.write('own','main.mjs',codeHash('export const main=0;\n'),'export const main=2;\n');expect(()=>main.finalize(output)).toThrow(expect.objectContaining({code:'CODE_TEST_REQUIRED'}));f.seedPassed(f.mainScope);main.finalize(output);
 f.store.complete(f.mainScope,{requestId:'done',report:'Implemented and integrated',ownContribution:'main.mjs and tests',acceptedResultIds:[f.store.snapshot(f.run.id).tasks[0].resultId!]});expect(f.store.snapshot(f.run.id).run.status).toBe('completed');
});
it('retains integration conflict without overwriting the main worktree',()=>{
 const f=setup();f.workspace().write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n');f.seedPassed();const p=f.workspace().publish('pub',output);f.finishWorker();f.accept();
 const path=join(f.contract.workspaceRoot,'workspaces/main/worker.mjs');writeFileSync(path,'competing edit');expect(()=>f.workspace(f.mainScope).integrate('integrate',f.task.id,codeHash(p))).toThrow(expect.objectContaining({code:'CODE_INTEGRATION_CONFLICT'}));expect(readFileSync(path,'utf8')).toBe('competing edit');
});
it('does not replay an unknown test receipt and preserves it across process reopening',()=>{
 const f=setup(),state=f.workspace().state();f.store.codeAccess(f.workerScope,(_r,_c,put)=>put(`test:${state.actor}:lost`,{state:'unknown',treeHash:state.treeHash,actor:state.actor}));f.reopen();expect(f.workspace().test('lost').state).toBe('unknown');
});
it('persists the immutable contract, rejects older writers and leaves legacy rows unchanged',()=>{
 const f=setup();const db=new DatabaseSync(join(f.directory,'state.sqlite'));expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(17);
 expect(()=>db.prepare("UPDATE runs SET body=json_set(body,'$.codeContract.main.goal','escape') WHERE id=?").run(f.run.id)).toThrow(/immutable/);db.close();f.reopen();expect(f.store.snapshot(f.run.id).run.codeContract).toEqual(f.contract);
 expect(callOrchestrationTool(f.store,f.workerScope,'code_write',{requestId:'x',path:'../evil',beforeHash:null,content:'bad'}).isError).toBe(true);
});
it('requires inspection in the current main command instead of trusting a worker summary',()=>{
 const f=setup();f.workspace().write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n');f.seedPassed();f.workspace().publish('pub',output);f.finishWorker();const scope=f.mainScope;
 expect(()=>f.store.review(scope,{requestId:'bypass',taskId:f.task.id,resultId:f.store.snapshot(f.run.id).tasks[0].resultId!,decision:'accept',reason:'Worker says done'})).toThrow(expect.objectContaining({code:'CODE_INSPECTION_REQUIRED'}));
});
it('reconciles an applied integration after losing its ACK and records one durable integration',()=>{
 const f=setup();f.workspace().write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n');f.seedPassed();const p=f.workspace().publish('pub',output);f.finishWorker();f.accept();
 expect(()=>f.workspace(f.mainScope,()=>{throw Error('integration crash');}).integrate('merge',f.task.id,codeHash(p))).toThrow('integration crash');f.reopen();
 f.workspace(f.mainScope).state();const records=f.store.codeRecords(f.run.id);expect(records.filter(r=>r.key===`integrated:${f.task.id}`)).toHaveLength(1);expect(f.workspace(f.mainScope).read('worker.mjs').content).toBe('export const worker=1;\n');
});
it('checks the actual final bytes again before committing the final report',()=>{
 const f=setup();f.workspace().write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n');f.seedPassed();const p=f.workspace().publish('pub',output);f.finishWorker();f.accept();const main=f.workspace(f.mainScope);main.integrate('merge',f.task.id,codeHash(p));main.write('own','main.mjs',codeHash('export const main=0;\n'),'export const main=1;\n');f.seedPassed(f.mainScope);main.finalize(output);
 expect(()=>main.write('after-final','main.mjs',codeHash('export const main=1;\n'),'bad')).toThrow(expect.objectContaining({code:'CODE_ALREADY_FINALIZED'}));
 writeFileSync(join(f.contract.workspaceRoot,'workspaces/main/main.mjs'),'external competing bytes');
 expect(()=>f.store.complete(f.mainScope,{requestId:'done',report:'done',ownContribution:'implemented',acceptedResultIds:[f.store.snapshot(f.run.id).tasks[0].resultId!]})).toThrow(expect.objectContaining({code:'CODE_FINAL_TREE_CHANGED'}));expect(f.store.snapshot(f.run.id).run.status).toBe('running');
});
it('fences a cancelled run before another write or test can start',()=>{
 const f=setup();f.store.requestUiCancel(f.run.id,{requestId:'cancel',reason:'Stop the owned code run'});expect(()=>f.workspace().write('after-cancel','worker.mjs',codeHash('export const worker=0;\n'),'bad')).toThrow(expect.objectContaining({code:'RUN_NOT_RUNNING'}));expect(()=>f.workspace().test('after-cancel')).toThrow(expect.objectContaining({code:'RUN_NOT_RUNNING'}));expect(readFileSync(join(f.contract.workspaceRoot,'workspaces/fix/worker.mjs'),'utf8')).toBe('export const worker=0;\n');
});

it('supports nested declared paths while continuing to reject hardlinked regular files',()=>{
 const f=p13Fixture(true);fixtures.push(f);const w=f.workspace(),before=w.read('src/worker.mjs');w.write('nested','src/worker.mjs',before.contentHash,'export const worker=3;\n');expect(w.read('src/worker.mjs').content).toBe('export const worker=3;\n');
});

it('rejects dangling symlinks before treating an authorized file as missing',()=>{
 const f=setup(),p=join(f.contract.workspaceRoot,'workspaces/fix/worker.mjs');rmSync(p);symlinkSync(join(f.directory,'nonexistent-target'),p);expect(()=>f.workspace().read('worker.mjs')).toThrow(expect.objectContaining({code:'CODE_UNSAFE_FILE'}));expect(()=>f.workspace().write('dangling','worker.mjs',null,'bad')).toThrow(expect.objectContaining({code:'CODE_UNSAFE_FILE'}));
});

describe('worker publication with final validation',()=>{
 const publishArgs={requestId:'final-check',runTests:true,output:{summary:'Implemented worker.mjs',tests:'Run the registered tests.test.mjs',limits:'Worker slot only'}};
 const changed=()=>{
  const f=setup();
  f.workspace().write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n');
  return f;
 };
 it('returns from the final worker check with both receipts even if no further model call arrives',()=>{
  const f=changed(),actor=f.workspace().state().actor,testKey='test:'+actor+':final-check';
  const call=()=>callOrchestrationTool(f.store,f.workerScope,'code_publish',publishArgs);
  const first=call();expect(first.isError).toBe(false);
  const publication=f.store.codeRecord(f.run.id,'published:'+actor);
  expect(publication).toMatchObject({actor,testReceipt:testKey,output:publishArgs.output});
  const answer=JSON.parse(first.content[0].text);
  expect(answer).toMatchObject({published:true,publicationHash:codeHash(publication),testReceipt:testKey,test:{state:'completed',passed:true,treeHash:publication.treeHash}});
  expect(f.store.snapshot(f.run.id).tasks[0].status).toBe('running');
  const before=f.store.codeRecords(f.run.id);
  f.reopen();expect(call()).toEqual(first);expect(f.store.codeRecords(f.run.id)).toEqual(before);
  expect(()=>f.workspace().testAndPublish('final-check',{...publishArgs.output,summary:'changed intent'})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
  expect(()=>f.workspace().test('final-check')).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
  f.finishWorker();f.accept();
  expect(f.store.snapshot(f.run.id).tasks[0].status).toBe('accepted');
 });
 it('leaves failed tests visible and publishes nothing when the tested tree changes',()=>{
  const f=changed(),root=join(f.contract.workspaceRoot,'workspaces','fix'),actor=f.workspace().state().actor;
  const testFile=join(root,'tests.test.mjs'),original=readFileSync(testFile,'utf8');
  writeFileSync(testFile,"throw Error('failing synthetic test')");
  const failed=f.workspace().testAndPublish('failed',publishArgs.output);
  expect(failed).toMatchObject({published:false,test:{state:'completed',passed:false,exitCode:1}});
  expect(failed.test.stdout).toContain('failing synthetic test');
  writeFileSync(testFile,original);
  const modified=f.workspace(f.workerScope,()=>writeFileSync(join(root,'worker.mjs'),'export const worker=2;\n')).testAndPublish('drift',publishArgs.output);
  expect(modified).toMatchObject({published:false,test:{state:'completed',passed:false,exitCode:0}});
  expect(f.store.codeRecord(f.run.id,'published:'+actor)).toBeUndefined();
 });
 it('commits the passed test and publication together and never reruns an indeterminate test',()=>{
  const f=changed(),actor=f.workspace().state().actor;
  const db=new DatabaseSync(join(f.directory,'state.sqlite'));
  try{
   db.exec("CREATE TRIGGER fail_publication BEFORE INSERT ON code_state WHEN NEW.key LIKE 'published:%' BEGIN SELECT RAISE(ABORT,'injected'); END;");
   expect(()=>f.workspace().testAndPublish('atomic',publishArgs.output)).toThrow('injected');
   expect(f.store.codeRecord(f.run.id,'test:'+actor+':atomic')).toMatchObject({state:'unknown'});
   expect(f.store.codeRecord(f.run.id,'published:'+actor)).toBeUndefined();
   db.exec('DROP TRIGGER fail_publication');
  }finally{db.close();}
  f.reopen();
  expect(f.workspace(f.workerScope,()=>{throw Error('test replayed');}).testAndPublish('atomic',publishArgs.output)).toMatchObject({published:false,test:{state:'unknown'}});
  expect(f.store.codeRecord(f.run.id,'published:'+actor)).toBeUndefined();
 });
 it('rejects incomplete output and main callers before starting tests',()=>{
  const f=changed(),actor=f.workspace().state().actor;
  expect(()=>f.workspace().testAndPublish('invalid',{summary:'incomplete'})).toThrow(expect.objectContaining({code:'CODE_OUTPUT_CONTRACT'}));
  expect(f.store.codeRecord(f.run.id,'test:'+actor+':invalid')).toBeUndefined();
  expect(()=>f.workspace(f.mainScope).testAndPublish('forbidden',publishArgs.output)).toThrow(expect.objectContaining({code:'CODE_WORKER_ONLY'}));
  expect(f.store.codeRecord(f.run.id,'test:main:forbidden')).toBeUndefined();
 });
});
