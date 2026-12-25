import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {OrchestrationService} from '../src/server/orchestration/service.js';
import {OrchestrationStore} from '../src/server/orchestration/store.js';
import {TaskFacade} from '../src/server/orchestration/task-facade.js';
import type {AdapterFactory} from '../src/server/orchestration/runtime.js';
import type {DshCall} from '../src/server/orchestration/dsh-lead-driver.js';
const clean:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of clean.splice(0).reverse())await close();});
const outputContract={version:1 as const,format:'json' as const,fields:{total:{type:'number' as const,expected:79}},allowExtraFields:false};
function fixture(report:string,dsh=false){
  const dataDir=mkdtempSync(join(tmpdir(),'owned-acceptance-'));let ledger:OrchestrationStore,calls=0;
  const adapterFactory:AdapterFactory=(command,lease)=>({start:async()=>{},createThread:async()=> 'thread-'+command.id,resumeThread:async()=>{},interrupt:async()=>{},close:async()=>{},reconcile:async()=>({kind:'not_found'}),
    runTurn:async(request,accepted)=>{calls++;const turnId='turn-'+command.id;await accepted(turnId);const scope={runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:command.id};
      ledger.planRun(scope,{requestId:'plan',mode:'direct',reason:'Only supplied arithmetic',acceptance:'Declared JSON contract',ownWork:'Calculate 37 plus 42'});
      ledger.complete(scope,{requestId:'complete',report,ownContribution:'Calculated the supplied values.',acceptedResultIds:[]});
      return {threadId:request.threadId,turnId,status:'completed',text:JSON.stringify({status:'completed',summary:'Saved exact report'})};},
  });
  const driver=async(call:DshCall)=>{call.dispatched();call.received({sessionId:call.id,text:JSON.stringify({action:call.phase==='plan'?'delegate':'finish',message:call.phase==='plan'?'核对37加42。':report}),completed:true,toolCalls:0,incompleteUsage:false,usage:[]});};
  const smart={model:'fixture',credential:async()=> 'test-only',...(dsh?{leader:{driver,pollMs:1}}:{})};
  let service=new OrchestrationService({dataDir,adapterFactory,smart});ledger=new OrchestrationStore(join(dataDir,'orchestration.sqlite'));
  clean.push(async()=>{await service.close();ledger.close();rmSync(dataDir,{recursive:true,force:true});});
  return {get service(){return service;},get calls(){return calls;},async execute(){
    const task=service.smart!.create({requestId:randomUUID(),objective:'计算37加42并满足声明格式。',mode:'codex',leadMode:dsh?'fast':'deep',expertPolicy:dsh?'codex':'none',outputContract,...(!dsh?{executionMode:'direct'}:{})});
    service.smart!.action(task.id,{requestId:randomUUID(),action:'start'});await service.smart!.waitForIdle();await service.waitForIdle();
    const done=service.smart!.detail(task.id);return {task:done,run:service.detail(done.codexRunId!)};
  },async reopen(withSmart=true){await service.close();service=new OrchestrationService({dataDir,adapterFactory,...(withSmart?{smart}:{})});}};
}
const accept=(digest:string)=>({requestId:randomUUID(),expectedRevision:0,reportDigest:digest,decision:'accept' as const,reason:'已核对声明的规则。'});
it.each(['{"total":79}\n额外说明','{"total":78}'])('rejects native acceptance of a text-owned invalid report and retains its evidence: %s',async report=>{
  const f=fixture(report),{task,run}=await f.execute();expect(run.run.control.canAccept).toBe(true);
  expect(()=>f.service.accept(run.run.id,accept(run.reportDigest!))).toThrow(expect.objectContaining({code:'TEXT_OUTPUT_CONTRACT_FAILED'}));
  expect(f.service.detail(run.run.id)).toMatchObject({reportDigest:run.reportDigest,run:{finalReport:report,acceptance:null}});
  const feedback=f.service.accept(run.run.id,{...accept(run.reportDigest!),decision:'request_changes',reason:'保留错误交付以供纠正。'});
  expect(feedback.run.acceptance?.decision).toBe('request_changes');expect(f.service.smart!.detail(task.id).canContinue).toBe(true);expect(f.calls).toBe(1);
});
it('accepts a correct native report exactly once across replay and restart',async()=>{
  const f=fixture('{"total":79}'),{run}=await f.execute(),request=accept(run.reportDigest!);
  expect(f.service.accept(run.run.id,request).run.acceptance?.revision).toBe(1);
  expect(f.service.accept(run.run.id,request).run.acceptance?.revision).toBe(1);await f.reopen();
  expect(f.service.accept(run.run.id,request).run.acceptance?.revision).toBe(1);expect(f.calls).toBe(1);
});
it('refuses owned acceptance when the parent service is unavailable after restart',async()=>{
  const f=fixture('{"total":79}'),{run}=await f.execute();await f.reopen(false);
  expect(()=>f.service.accept(run.run.id,accept(run.reportDigest!))).toThrow(expect.objectContaining({code:'OWNED_RUN_ACCEPTANCE_REQUIRES_PARENT'}));
  expect(f.service.detail(run.run.id).run.acceptance).toBeNull();expect(f.calls).toBe(1);
});
it('keeps a DSH expert result distinct from final parent acceptance',async()=>{
  const f=fixture('{"total":79}',true),{task,run}=await f.execute();expect(task.leader?.status).toBe('completed');
  expect(()=>f.service.accept(run.run.id,accept(run.reportDigest!))).toThrow(expect.objectContaining({code:'OWNED_RUN_ACCEPTANCE_REQUIRES_PARENT'}));
  f.service.smart!.action(task.id,{requestId:randomUUID(),action:'acceptance',decision:'accept',expectedRevision:0,digest:task.resultDigest,reason:'核对最终负责人交付。'});
  expect(f.service.smart!.detail(task.id).acceptance?.decision).toBe('accept');expect(f.service.detail(run.run.id).run.acceptance).toBeNull();expect(f.calls).toBe(1);
});
it('does not expose paused native resume while the parent start acknowledgement is unknown',()=>{
  const id=randomUUID(),runId=randomUUID();
  const codex={run:{id:runId,status:'running',updatedAt:1,acceptance:null,finalReport:null,control:{phase:'paused',active:false,pauseRequested:true,canResume:true,canPause:false,canCancel:true,canReconcile:false,settled:true,lastError:null}},commands:[],tasks:[],reportDigest:null};
  const detail={id,objective:'Paused task',leadMode:'deep',expertPolicy:'none',route:{provider:'codex',mode:'codex',reason:'Explicit Deep'},status:'handoff',createdAt:1,updatedAt:1,startedAt:null,finishedAt:null,answer:null,resultDigest:null,acceptance:null,events:[],codexRunId:runId,codex,startState:{phase:'unknown',createRequestId:'smart-codex-'+id,startRequestId:randomUUID(),runId},canContinue:false};
  const facade=new TaskFacade({orchestration:{smart:{detail:()=>detail}} as any});
  const projected=facade.get('text:'+id);expect(projected.status).toBe('unknown');expect(projected.actions).not.toContain('start');expect(projected.actions).toContain('cancel');
});
