import {afterEach,expect,it} from 'vitest';
import {OrchestrationRuntime} from '../src/server/orchestration/runtime.js';
import type {AgentAdapter} from '../src/server/orchestration/types.js';
import {rmSync} from 'node:fs';
import {p13Fixture} from './helpers/p13-code.js';

const fixtures:ReturnType<typeof p13Fixture>[]=[];
afterEach(()=>{for(const f of fixtures.splice(0)){f.store.close();rmSync(f.directory,{recursive:true,force:true});}});
const output={summary:'Changed worker export',tests:'Passed host checks',limits:'Registered files only'};

function readyIntegration(published=true){
  const f=p13Fixture();fixtures.push(f);
  if(published){
    f.workspace().write('edit','worker.mjs',f.codeHash('export const worker=0;\n'),'export const worker=1;\n');
    f.seedPassed();f.workspace().publish('publish',output);
  }
  f.finishWorker();
  const [main]=f.store.schedule(f.lease,[],[{role:'main',dedupeKey:'integration',input:'Review published code.'}]);
  return {f,main};
}
function checkpoint(published=true,code='CODEX_THREAD_WRITER_BUSY'){
  const {f,main}=readyIntegration(published);
  f.store.claimCommand(f.lease,main.id);
  f.store.failBeforeSubmission(f.lease,main.id,code);f.store.releaseLease(f.lease);
  return {f,input:{requestId:'retry-integration',commandId:main.id,reason:'Continue from saved publications'}};
}
it('restarts from the published checkpoint exactly once and binds only a fresh main thread',()=>{
  const {f,input}=checkpoint();
  const before=f.store.snapshot(f.run.id),pub=f.store.codeRecords(f.run.id).filter(r=>r.key.startsWith('published:'));
  expect(f.store.recovery(f.run.id)[input.commandId]).toMatchObject({retryable:true,canResumeIntegration:true});
  expect(f.store.requestUiRetry(f.run.id,input,true,true).replayed).toBe(false);f.reopen();
  expect(f.store.requestUiRetry(f.run.id,input,true,true).replayed).toBe(true);
  expect(()=>f.store.requestUiRetry(f.run.id,input)).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
  const pending=f.store.snapshot(f.run.id),retries=pending.commands.filter(c=>c.retryOf===input.commandId);
  expect(retries).toHaveLength(1);
  const [retry]=retries;expect(retry).toMatchObject({role:'main',threadId:null,previousMainThreadId:'main-thread',submissionState:'not_started'});
  const lease=f.store.acquireLease(f.run.id,'fresh-controller',300000);
  f.store.claimCommand(lease,retry.id);
  for(const old of ['main-thread','worker-thread'])expect(()=>f.store.bindThread(lease,retry.id,old)).toThrow(expect.objectContaining({code:'THREAD_MISMATCH'}));
  f.store.bindThread(lease,retry.id,'fresh-main');
  expect(()=>f.store.bindThread(lease,retry.id,'different')).toThrow(expect.objectContaining({code:'THREAD_MISMATCH'}));
  const after=f.store.snapshot(f.run.id);
  expect(after.run.mainThreadId).toBe('fresh-main');
  expect(after.commands.filter(c=>c.role==='worker')).toEqual(before.commands.filter(c=>c.role==='worker'));
  expect(after.artifacts).toEqual(before.artifacts);expect(after.tasks).toEqual(before.tasks);
  expect(f.store.codeRecords(f.run.id).filter(r=>r.key.startsWith('published:'))).toEqual(pub);
});
it.each([[false,'CODEX_THREAD_WRITER_BUSY'],[true,'RPC_REMOTE_ERROR']] as const)('keeps the ordinary retry on its original thread for published=%s, code=%s',(published,code)=>{
  const {f,input}=checkpoint(published,code);
  expect(f.store.recovery(f.run.id)[input.commandId].canResumeIntegration).toBeUndefined();
  expect(()=>f.store.requestUiRetry(f.run.id,input,true,true)).toThrow(expect.objectContaining({code:'CODE_INTEGRATION_CHECKPOINT_UNAVAILABLE'}));
  f.store.requestUiRetry(f.run.id,input);
  expect(f.store.snapshot(f.run.id).commands.find(c=>c.retryOf===input.commandId)?.threadId).toBe('main-thread');
});

it('retains the fresh-thread requirement after the new executor fails before binding',()=>{
  const {f,input}=checkpoint();
  f.store.requestUiRetry(f.run.id,input,true,true);
  const newMain=f.store.snapshot(f.run.id).commands.find(c=>c.retryOf===input.commandId)!;
  const lease=f.store.acquireLease(f.run.id,'controller',300000);
  f.store.claimCommand(lease,newMain.id);f.store.failBeforeSubmission(lease,newMain.id,'START_FAILED');f.store.releaseLease(lease);
  f.store.requestUiRetry(f.run.id,{...input,commandId:newMain.id,requestId:'startup-retry'});
  const retried=f.store.snapshot(f.run.id).commands.find(c=>c.retryOf===newMain.id)!;
  expect(retried).toMatchObject({threadId:null,previousMainThreadId:'main-thread'});
  const next=f.store.acquireLease(f.run.id,'controller-2',300000);f.store.claimCommand(next,retried.id);
  expect(()=>f.store.bindThread(next,retried.id,'main-thread')).toThrow(expect.objectContaining({code:'THREAD_MISMATCH'}));
});

it.each([
  {published:true,error:'CODEX_THREAD_WRITER_BUSY',expected:1},
  {published:false,error:'CODEX_THREAD_WRITER_BUSY',expected:0},
  {published:true,error:'RPC_REMOTE_ERROR',expected:0},
])('submits one integration turn only for a proven conflict with complete publications ($published, $error)',async({published,error,expected})=>{
  const {f,main}=readyIntegration(published),before=f.store.snapshot(f.run.id);
  f.store.releaseLease(f.lease);
  let starts=0,turns=0,admissions=0;
  const adapter:AgentAdapter={
    async start(){},async close(){},async interrupt(){},async reconcile(){return {kind:'not_found'};},
    async resumeThread(thread){expect(thread).toBe('main-thread');throw Object.assign(Error(error),{code:error});},
    async createThread(){starts++;return 'fresh-main';},
    async runTurn(request,ack){
      turns++;expect(request).toMatchObject({commandId:main.id,threadId:'fresh-main',clientMessageId:main.clientMessageId});
      expect(request.input).toContain('Do not delegate');await ack('integration-turn');
      return {threadId:request.threadId,turnId:'integration-turn',status:'completed',text:'{"status":"waiting","summary":"Checked"}'};
    },
  };
  const runtime=new OrchestrationRuntime(f.store,()=>adapter,{maxBatches:1,beforeSubmission:c=>{
    admissions++;expect(c.threadId).toBe('fresh-main');
  }});
  await runtime.drain(f.run.id);await runtime.stop();f.reopen();
  const after=f.store.snapshot(f.run.id),saved=after.commands.find(c=>c.id===main.id)!;
  expect([starts,turns,admissions]).toEqual([expected,expected,expected]);
  expect(after.events.filter(e=>e.type==='command.integration_rebinding')).toHaveLength(expected);
  expect(after.events.filter(e=>e.type==='command.submission'&&e.payload.commandId===main.id)).toHaveLength(expected);
  expect(after.commands).toHaveLength(before.commands.length);expect(after.run.mainTurns).toBe(before.run.mainTurns);
  expect(after.tasks).toEqual(before.tasks);expect(after.artifacts).toEqual(before.artifacts);
  if(expected)expect(saved).toMatchObject({previousMainThreadId:'main-thread',threadId:'fresh-main',turnId:'integration-turn',status:'completed'});
  else expect(saved).toMatchObject({threadId:'main-thread',turnId:null,status:'failed',errorCode:error});
});

it('preserves a pending rebind across restart and refuses to bind either prior thread',()=>{
  const {f,main}=readyIntegration();f.store.claimCommand(f.lease,main.id);
  expect(f.store.prepareIntegrationRebind(f.lease,main.id,'other-thread')).toBeUndefined();
  expect(f.store.prepareIntegrationRebind(f.lease,main.id,'main-thread')?.threadId).toBeNull();
  f.reopen();
  expect(f.store.prepareIntegrationRebind(f.lease,main.id,'main-thread')).toBeUndefined();
  for(const old of ['main-thread','worker-thread'])expect(()=>f.store.bindThread(f.lease,main.id,old)).toThrow(expect.objectContaining({code:'THREAD_MISMATCH'}));
  expect(f.store.snapshot(f.run.id).run.mainThreadId).toBeNull();
  f.store.bindThread(f.lease,main.id,'fresh-main');f.store.beginSubmission(f.lease,main.id);
  expect(f.store.prepareIntegrationRebind(f.lease,main.id,'fresh-main')).toBeUndefined();
});

it.each(['accepted','guidance','unknown-test'] as const)('checks prior main review and unrecoverable state before rebinding (%s)',mode=>{
  const f=p13Fixture();fixtures.push(f);
  f.workspace().write('edit','worker.mjs',f.codeHash('export const worker=0;\n'),'export const worker=1;\n');
  f.seedPassed();f.workspace().publish('publish',output);f.accept();
  const scope=f.mainScope;
  if(mode==='guidance'){
    f.store.beginSessionGuidance(f.run.id,{requestId:'supplement',commandId:scope.commandId,text:'Keep the original review context.'});
    f.store.finishSessionGuidance(f.run.id,'supplement','delivered');
  }
  if(mode==='unknown-test')f.store.codeAccess(scope,(_run,_command,put)=>put('test:main:pending',{state:'unknown'}));
  f.store.finishCommand(f.lease,scope.commandId,{status:'completed',text:'{"status":"waiting","summary":"Reviewed"}'});
  const [next]=f.store.schedule(f.lease,[],[{role:'main',dedupeKey:'next-integration',input:'Finish integration.'}]);
  f.store.claimCommand(f.lease,next.id);
  const updated=f.store.prepareIntegrationRebind(f.lease,next.id,'main-thread');
  expect(!!updated).toBe(mode==='accepted');
  expect(f.store.snapshot(f.run.id).run.mainThreadId).toBe(mode==='accepted'?null:'main-thread');
  expect(f.store.snapshot(f.run.id).tasks[0].status).toBe('accepted');
});
