import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {OrchestrationStore} from '../src/server/orchestration/store.js';
import {OrchestrationService} from '../src/server/orchestration/service.js';
import {superBackend} from '../src/server/orchestration/superagent/backend.js';
import type {SuperExecution} from '../src/shared/superagent.js';
import type {SmartTaskService} from '../src/server/orchestration/smart-task-service.js';
import type {CodeProductService} from '../src/server/orchestration/code-product.js';

const cleanup:(()=>Promise<void>|void)[]=[];afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
it('does not expose code acceptance when a final tree exists but its native turn failed',()=>{
  let unresolvedFailure=true;
  const code={detail:()=>({active:false,status:'completed',final:{verified:true,digest:'a'.repeat(64),treeHash:'tree'},commands:[{status:unresolvedFailure?'failed':'completed',unresolvedFailure}],tasks:[],diffs:[],stages:[],report:'Final report',preview:{workerProvider:'codex'}})} as unknown as CodeProductService;
  const backend=superBackend({} as SmartTaskService,code),e={nativeId:'code',kind:'code'} as SuperExecution;
  expect(backend.inspect(e).state).toBe('blocked');unresolvedFailure=false;expect(backend.inspect(e).state).toBe('review');
});
it('enforces the direct strategy below the model and permanently fences a transferred native run',()=>{
  const dir=mkdtempSync(join(tmpdir(),'super-native-')),store=new OrchestrationStore(join(dir,'state.sqlite'));cleanup.push(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const id=store.createUiRun({requestId:randomUUID(),objective:'Analyze provided text',parallelWorkers:1},true).runId;
  const lease=store.acquireLease(id,'unit-owner',300000),c=store.schedule(lease,[],[{role:'main',dedupeKey:'main',input:'Only direct work'}])[0];
  store.claimCommand(lease,c.id);store.bindThread(lease,c.id,'thread');store.beginSubmission(lease,c.id);store.ackCommand(lease,c.id,'turn');
  const scope={runId:id,owner:lease.owner,epoch:lease.epoch,commandId:c.id},plan={requestId:'bad-plan',mode:'delegated' as const,reason:'Try to delegate',acceptance:'Result',ownWork:'Analyze'};
  expect(()=>store.planRun(scope,plan)).toThrow(expect.objectContaining({code:'STRATEGY_CONSTRAINT'}));
  store.planRun(scope,{...plan,requestId:'direct-plan',mode:'direct'});
  expect(()=>store.delegate(scope,{requestId:'worker',taskKey:'worker',capability:'analysis',instruction:'More work',acceptance:'Result'})).toThrow(expect.objectContaining({code:'STRATEGY_CONSTRAINT'}));
  expect(()=>store.retireUiRun(id,'successor')).toThrow();
  store.finishCommand(lease,c.id,{status:'completed',text:JSON.stringify({status:'waiting',summary:'Finished this turn'})});store.releaseLease(lease);
  store.retireUiRun(id,'successor');store.retireUiRun(id,'successor');
  expect(()=>store.requestUiResume(id,{requestId:randomUUID(),mode:'continuous'})).toThrow(expect.objectContaining({code:'RUN_SUPERSEDED'}));
  expect(()=>store.requestUiRetry(id,{requestId:randomUUID(),commandId:c.id,reason:'Retry old owner'})).toThrow(expect.objectContaining({code:'RUN_SUPERSEDED'}));
});
it('runs a direct DeepSeek participant on a DSH-enabled host without calling the leader and retires it durably',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'super-dsh-direct-')),driver=vi.fn(async()=>{throw Error('Leader must not run');}),post=vi.fn(async()=>new Response(JSON.stringify({id:'response',choices:[{finish_reason:'stop',message:{content:'exact answer'}}],usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14}})));
  const host=new OrchestrationService({dataDir:dir,smart:{model:'test',credential:async()=> 'synthetic',fetch:post,leader:{driver}}});cleanup.push(async()=>{await host.close();rmSync(dir,{recursive:true,force:true});});
  const seed={objective:'Summarize given words',kind:'text' as const,mode:'deepseek' as const,maxCycles:1,elapsedMsLimit:60000};
  const backend=superBackend(host.smart!);const e:SuperExecution={key:'direct-participant',ticketId:'t',cycle:1,kind:'text',nativeId:null,state:'prepared',inputIds:[],objective:seed.objective,createdAt:Date.now(),finishedAt:null,result:null,digest:null,error:null,observedTokens:null,usageComplete:false,policy:{leader:false,provider:'deepseek',strategy:'direct',tokens:24000,requests:1}};
  e.nativeId=backend.create(seed,e);expect(host.smart!.detail(e.nativeId).mainAgent).toBeUndefined();await backend.start(e);await host.smart!.waitForIdle();
  expect(backend.inspect(e)).toMatchObject({state:'review',result:'exact answer',observedTokens:14,usageComplete:true,quiescent:true});expect(driver).not.toHaveBeenCalled();expect(post).toHaveBeenCalledTimes(1);
  await backend.retire!(e,'next-owner');expect(()=>host.smart!.action(e.nativeId!,{requestId:randomUUID(),action:'start'})).toThrow('SMART_SUPERSEDED');
});
