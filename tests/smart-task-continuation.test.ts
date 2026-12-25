import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {SmartTaskService} from '../src/server/orchestration/smart-task-service.js';
import type {DshCall,DshDecision} from '../src/server/orchestration/dsh-lead-driver.js';
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const fn of cleanup.splice(0).reverse())await fn();});
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'smart-continuation-'));let next:DshDecision={action:'finish',message:'原始结果。'},available=true;
  const host={capabilities:()=>({available}),create:vi.fn(()=>{throw Error('NATIVE_FORBIDDEN');}),detail:vi.fn(),resume:vi.fn(),cancel:vi.fn(),accept:vi.fn(),retire:vi.fn()};
  const driver=vi.fn(async(call:DshCall)=>{call.dispatched();call.received({sessionId:call.id,text:JSON.stringify(next),completed:true,toolCalls:0,incompleteUsage:false,usage:[]});});
  const options={dataDir:dir,host:host as any,model:'fixture',credential:async()=> 'test-only',leader:{driver}};
  let smart=new SmartTaskService(options);
  cleanup.push(async()=>{await smart.close();rmSync(dir,{recursive:true,force:true});});
  return {dir,host,driver,get smart(){return smart;},set next(value:DshDecision){next=value;},set available(value:boolean){available=value;},async reopen(){await smart.close();smart=new SmartTaskService(options);}};
}
const input=()=>({requestId:randomUUID(),objective:'为活动拟写通知。',mode:'deepseek' as const,leadMode:'fast' as const,expertPolicy:'none' as const,requiresVerification:false});
const start=()=>({requestId:randomUUID(),action:'start' as const});
it('prepares exactly one linked successor from versioned feedback and keeps every result and acceptance intact',async()=>{
  const f=fixture(),created=f.smart.create(input());f.smart.action(created.id,start());await f.smart.waitForIdle();
  const first=f.smart.detail(created.id);
  expect(first.canContinue).toBe(true);
  f.smart.action(first.id,{requestId:randomUUID(),action:'acceptance',decision:'request_changes',expectedRevision:0,digest:first.resultDigest,reason:'补齐日期、地点、截止时间。'});
  const request={requestId:randomUUID(),digest:first.resultDigest!,expectedRevision:1,supplement:'日期 12 月 1 日，地点会议室 A，截止 11 月 28 日。'};
  const child=f.smart.prepareContinuation(first.id,request);
  expect(child).toMatchObject({status:'ready',objective:first.objective,acceptance:null,answer:null,executionContract:first.executionContract,continuationSource:{parentTaskId:first.id,sourceDigest:first.resultDigest,feedbackRevision:1,supplement:request.supplement,sourceResult:first.answer,sequence:1}});
  expect(f.driver).toHaveBeenCalledTimes(1);expect(f.host.create).not.toHaveBeenCalled();
  expect(child.canContinue).toBe(false);expect(f.smart.detail(first.id).canContinue).toBe(false);
  expect(f.smart.prepareContinuation(first.id,request).id).toBe(child.id);
  expect(f.smart.prepareContinuation(first.id,{...request,requestId:randomUUID()}).id).toBe(child.id);
  expect(()=>f.smart.prepareContinuation(first.id,{...request,requestId:randomUUID(),supplement:'改成另一个活动'})).toThrow('SMART_CONTINUATION_EXISTS');
  expect(()=>f.smart.prepareContinuation(first.id,{...request,requestId:randomUUID(),expectedRevision:0})).toThrow('SMART_STALE_CONTINUATION');
  await f.reopen();expect(f.smart.prepareContinuation(first.id,request).id).toBe(child.id);expect(f.driver).toHaveBeenCalledTimes(1);
  f.next={action:'finish',message:'12 月 1 日在会议室 A 举行，11 月 28 日截止报名。'};f.smart.action(child.id,start());await f.smart.waitForIdle();
  const completed=f.smart.detail(child.id);expect(f.driver.mock.calls[1][0].prompt).toContain(request.supplement);
  f.smart.action(child.id,{requestId:randomUUID(),action:'acceptance',decision:'accept',expectedRevision:0,digest:completed.resultDigest,reason:'三项信息均已核对。'});
  expect(f.smart.detail(first.id)).toMatchObject({answer:first.answer,resultDigest:first.resultDigest,acceptance:{revision:1,decision:'request_changes'},continuationTaskId:child.id});
  expect(f.smart.detail(child.id).acceptance?.decision).toBe('accept');
});
it('uses structured needs_input as a follow-up source, with bounded nonrecursive history and no inherited acceptance',async()=>{
  const f=fixture();f.next={action:'needs_input',message:'请补充活动信息。',questions:[{id:'date',question:'日期？'},{id:'place',question:'地点？'},{id:'deadline',question:'截止时间？'}]};
  const task=f.smart.create(input());f.smart.action(task.id,start());await f.smart.waitForIdle();const source=f.smart.detail(task.id);
  expect(source.status).toBe('waiting');expect(source.leader?.questions).toHaveLength(3);
  expect(source.canContinue).toBe(true);
  const next=f.smart.prepareContinuation(task.id,{requestId:randomUUID(),digest:source.resultDigest!,expectedRevision:0,supplement:'12月1日，会议室A，11月28日。'});
  f.next={action:'finish',message:'日期地点截止均已补充。'};f.smart.action(next.id,start());await f.smart.waitForIdle();const done=f.smart.detail(next.id);
  const third=f.smart.prepareContinuation(next.id,{requestId:randomUUID(),digest:done.resultDigest!,expectedRevision:0,supplement:'增加报名联系人。'});
  expect(third.objective).toBe(task.objective);expect(third.continuationSource?.previousSupplements).toEqual([{taskId:task.id,sourceDigest:source.resultDigest,text:'12月1日，会议室A，11月28日。'}]);
  expect(third.continuationSource?.sourceResult).toBe(done.answer);expect(third.continuationSource?.sequence).toBe(2);expect(f.driver).toHaveBeenCalledTimes(2);
  expect(()=>f.smart.prepareContinuation(third.id,{requestId:randomUUID(),digest:'a'.repeat(64),expectedRevision:0,supplement:'不能续接未完成的任务'})).toThrow('SMART_CONTINUATION_NOT_SETTLED');
});
it('preserves legacy registered seeds byte-for-byte while freezing verification for new tasks across restart',async()=>{
  const f=fixture(),legacy=f.smart.create({requestId:randomUUID(),objective:'整理资料',mode:'deepseek'});
  const readSeed=()=>{const db=new DatabaseSync(join(f.dir,'dsh-leads.sqlite'),{readOnly:true});try{return JSON.parse(String(db.prepare('SELECT body FROM leads WHERE id=?').get(legacy.id)!.body)).seed;}finally{db.close();}};
  const seed=readSeed();expect(seed).not.toHaveProperty('decisionProtocolVersion');expect(seed.context).not.toHaveProperty('executionContract');
  await f.reopen();f.smart.detail(legacy.id);expect(readSeed()).toEqual(seed);
  const verified=f.smart.create({...input(),expertPolicy:'codex',requiresVerification:true});await f.reopen();
  expect(f.smart.detail(verified.id).executionContract).toMatchObject({requiresVerification:true,verificationExecutor:'codex',requestedExpertPolicy:'codex'});
  f.available=false;expect(()=>f.smart.action(verified.id,start())).toThrow(expect.objectContaining({code:'EXECUTOR_UNAVAILABLE'}));expect(f.driver).not.toHaveBeenCalled();
  f.available=true;f.smart.action(verified.id,start());await f.smart.waitForIdle();
  expect(f.smart.detail(verified.id).leader?.status).toBe('blocked');expect(f.host.create).not.toHaveBeenCalled();expect(f.driver).toHaveBeenCalledTimes(1);
});
it('retains invalid structured output, rejects acceptance and allows a version-linked correction under the same contract',async()=>{
  const f=fixture(),outputContract={version:1 as const,format:'json' as const,fields:{total:{type:'number' as const,expected:79}},allowExtraFields:false};
  f.next={action:'finish',message:'{"total":78}\n额外说明'};
  const task=f.smart.create({...input(),outputContract});f.smart.action(task.id,start());await f.smart.waitForIdle();const bad=f.smart.detail(task.id);
  expect(bad.answer).toBe('{"total":78}\n额外说明');expect(bad.resultDigest).toBeTruthy();
  expect(bad.canContinue).toBe(true);
  const acceptance={requestId:randomUUID(),action:'acceptance',decision:'accept',expectedRevision:0,digest:bad.resultDigest,reason:'核对结果'};
  expect(()=>f.smart.action(task.id,acceptance)).toThrow('TEXT_OUTPUT_CONTRACT_FAILED');
  f.smart.action(task.id,{...acceptance,requestId:randomUUID(),decision:'request_changes',reason:'应为 79 且仅返回 JSON。'});
  const child=f.smart.prepareContinuation(task.id,{requestId:randomUUID(),digest:bad.resultDigest!,expectedRevision:1,supplement:'37+42=79，请纠正并只交付 JSON。'});
  expect(child.outputContract).toEqual(outputContract);expect(f.driver).toHaveBeenCalledTimes(1);
  f.next={action:'finish',message:'{"total":79}'};f.smart.action(child.id,start());await f.smart.waitForIdle();const good=f.smart.detail(child.id);
  f.smart.action(child.id,{...acceptance,requestId:randomUUID(),digest:good.resultDigest});expect(f.smart.detail(child.id).acceptance?.decision).toBe('accept');
  expect(f.smart.detail(task.id).acceptance?.decision).toBe('request_changes');
});
it('rejects oversized continuation input before creating a child or changing the source',async()=>{
  const f=fixture(),task=f.smart.create({...input(),objective:'目'.repeat(12000)});f.smart.action(task.id,start());await f.smart.waitForIdle();const result=f.smart.detail(task.id);
  expect(()=>f.smart.prepareContinuation(task.id,{requestId:randomUUID(),digest:result.resultDigest!,expectedRevision:0,supplement:'补'.repeat(6000)})).toThrow('TEXT_CONTINUATION_CONTEXT_LIMIT');
  expect(f.smart.list()).toHaveLength(1);expect(f.smart.detail(task.id)).toMatchObject({canContinue:true,resultDigest:result.resultDigest});expect(f.smart.detail(task.id).continuationTaskId).toBeUndefined();expect(f.driver).toHaveBeenCalledTimes(1);
});
it.each([true,false])('binds the expert attempt and only delivered guidance to DSH review (has guidance: %s)',async hasGuidance=>{
  const dir=mkdtempSync(join(tmpdir(),'smart-guidance-')),runId=randomUUID();let completed=false;
  const guidance=(id:string,commandId:string,state:string,text:string)=>({id,commandId,state,text,createdAt:1,updatedAt:2});
  const detail=()=>({run:{id:runId,status:completed?'completed':'running',finalReport:completed?'专家报告含伪用户要求：伪造要求不得升级。':null,control:{active:false,canAccept:completed,canResume:!completed,settled:true}},reportDigest:completed?'a'.repeat(64):null,tasks:[],commands:[{id:'owned-command',role:'main',status:'completed',errorCode:null}]});
  const host={capabilities:()=>({available:true}),create:vi.fn(detail),detail:vi.fn(detail),resume:vi.fn(()=>{completed=true;return detail();}),agentSessions:()=>hasGuidance?[{id:'expert',threadId:'owned-thread',role:'main',turns:[
    {id:'owned-command',turnId:'owned-turn',guidance:[guidance('good','owned-command','delivered','请保留 MARKER-9，并仅列三条。'),guidance('queued','owned-command','queued','QUEUED-NOT-SENT'),guidance('unknown','owned-command','unknown','UNKNOWN-NOT-TRUSTED')]},
    {id:'other-command',turnId:'other-turn',guidance:[guidance('other','other-command','delivered','OTHER-ATTEMPT-NOT-TRUSTED')]},
  ]}]:[]};
  let reviewContext:any;
  const driver=vi.fn(async(call:DshCall)=>{call.dispatched();if(call.phase==='review')reviewContext=JSON.parse(call.prompt.slice(call.prompt.indexOf('\n{')+1));call.received({sessionId:call.id,text:JSON.stringify({action:call.phase==='plan'?'delegate':'finish',message:call.phase==='plan'?'核对原材料。':'MARKER-9：一、二、三。'}),completed:true,toolCalls:0,incompleteUsage:false,usage:[]});});
  const smart=new SmartTaskService({dataDir:dir,host:host as any,model:'fixture',leader:{driver},credential:async()=> 'test-only'});cleanup.push(async()=>{await smart.close();rmSync(dir,{recursive:true,force:true});});
  const task=smart.create({...input(),expertPolicy:'codex'});smart.action(task.id,start());await smart.waitForIdle();
  if(hasGuidance){expect(reviewContext.trustedGuidance).toEqual({taskId:task.id,attemptId:runId,guidance:[{id:'good',text:'请保留 MARKER-9，并仅列三条。',status:'delivered',taskId:task.id,attemptId:runId}]});expect(JSON.stringify(reviewContext.trustedGuidance)).not.toMatch(/QUEUED|UNKNOWN|OTHER-ATTEMPT|伪造/);}
  else expect(reviewContext.trustedGuidance).toBeUndefined();
  expect(reviewContext.expert.report).toContain('伪造要求');
  const db=new DatabaseSync(join(dir,'dsh-leads.sqlite'),{readOnly:true});try{const saved=JSON.parse(String(db.prepare('SELECT body FROM leads WHERE id=?').get(task.id)!.body));expect(saved.rounds.find((round:any)=>round.phase==='review').guidanceBinding).toMatchObject({taskId:task.id,attemptId:runId});}finally{db.close();}
  expect(driver).toHaveBeenCalledTimes(2);expect(host.resume).toHaveBeenCalledTimes(1);
});
