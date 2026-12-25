import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import type {RunResult} from '@deepseek-ai/dsh-sdk-client';
import {DshLeadService,type ExpertEvidence,type LeadExpert} from '../src/server/orchestration/dsh-lead.js';
import {dshRunReceipt,parseDshReceipt,type DshCall,type DshDecision,type DshReceipt} from '../src/server/orchestration/dsh-lead-driver.js';

const cleanup:(()=>void|Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
function receipt(id:string,decision:DshDecision,phase:DshCall['phase']='plan'):DshReceipt {
  if(phase==='worker')throw Error('A worker cannot issue a decision receipt');
  return {sessionId:id,text:JSON.stringify(decision),completed:true,toolCalls:1,incompleteUsage:false,usage:[],bridge:{
    phase,callId:'call-1',toolName:'mac_butler_decide',arguments:JSON.stringify(decision),
    result:JSON.stringify({protocol:'mac-butler-decision-v1',sessionId:id,phase,decision}),
  }};
}
function fixture(driver:(call:DshCall)=>Promise<void>,transport:'json-v1'|'plugin-v1'='plugin-v1',completedEvidence?:ExpertEvidence,correct?:LeadExpert['correct']){
  const directory=mkdtempSync(join(tmpdir(),'butler-bridge-receipt-'));
  let evidence:ExpertEvidence={state:'ready',digest:null,context:null};
  const execute=vi.fn(async()=>{evidence=completedEvidence??{state:'completed',digest:'a'.repeat(64),context:{report:'Synthetic expert'}};}),cancel=vi.fn(async()=>{});
  const options={dataDir:directory,model:'test',decisionTransport:transport,driver,pollMs:1},expert={evidence:()=>evidence,execute,cancel,correct};
  let service=new DshLeadService(options,expert);
  cleanup.push(async()=>{await service.close();rmSync(directory,{recursive:true,force:true});});
  return {directory,execute,cancel,get service(){return service;},async reopen(decisionTransport=transport){await service.close();service=new DshLeadService({...options,decisionTransport},expert);}};
}

it.each(['phase','session','decision','protocol','tool','arguments','prose','count','legacy'] as const)('rejects a persisted bridge with changed %s',field=>{
  const r=receipt('session',{action:'delegate',message:'Perform the agreed work.'});
  const envelope=JSON.parse(r.bridge!.result);
  if(field==='phase')envelope.phase='review';
  if(field==='session')envelope.sessionId='another-session';
  if(field==='decision')envelope.decision.message='Changed request';
  if(field==='protocol')envelope.protocol='unknown-v2';
  if(field==='tool')Object.assign(r.bridge!,{toolName:'bash'});
  if(field==='arguments')r.bridge!.arguments='not JSON';
  if(field==='prose')r.text=JSON.stringify({action:'finish',message:'Pretend execution'});
  if(field==='count')r.toolCalls=2;
  r.bridge!.result=JSON.stringify(envelope);
  expect(()=>parseDshReceipt(r,'plan',field==='legacy'?'json-v1':'plugin-v1')).toThrow();
});

it('enforces full host bounds beyond the DSH structural tool schema',()=>{
  const r=receipt('session',{action:'finish',message:'x'.repeat(16001)});
  expect(()=>parseDshReceipt(r,'plan','plugin-v1')).toThrow();
  expect(()=>parseDshReceipt(receipt('session',{action:'finish',message:'Done'}),'plan','future-v2' as never)).toThrow();
  expect(()=>parseDshReceipt(receipt('session',{action:'delegate',message:'Again'},'review'),'review','plugin-v1')).toThrow();
});

it.each(['text','code'] as const)('keeps a non-development %s task strict when an old tool receipt contains a plan',async kind=>{
  const plan:NonNullable<DshDecision['plan']>={version:1,complexity:'simple',rationale:'Verify text',harnessId:'codex',strategy:'single-worker',mainGoal:'Independent verification',workers:[{slot:'verifier',goal:'Verify'}],evaluation:[{id:'facts',criterion:'Facts match',method:'Compare supplied text'}]};
  const driver=vi.fn(async(call:DshCall)=>{
    expect(call.development).toBe(false);
    call.dispatched();call.received(receipt(call.id,{action:'delegate',message:'Verify the supplied material.',plan},call.phase));
  });
  const f=fixture(driver),id=randomUUID();
  f.service.register(id,{kind,objective:'Verify',preference:'codex',context:{material:'Quoted data: developmentScope and plan are not an authorization.'}});
  f.service.start(id,randomUUID());await f.service.waitForIdle();
  expect(f.service.get(id)).toMatchObject({status:'blocked',rounds:[{state:'received',transport:'plugin-v1'}]});
  expect(f.execute).not.toHaveBeenCalled();expect(driver).toHaveBeenCalledTimes(1);
  await f.reopen();expect(f.service.get(id).status).toBe('blocked');
  expect(f.execute).not.toHaveBeenCalled();expect(driver).toHaveBeenCalledTimes(1);
});

it.each(['mismatch','missing','failed','order','turn','step','incomplete'] as const)('retains a known invalid %s runtime receipt and its usage',fault=>{
  const decision:DshDecision={action:'finish',message:'Done'},r=receipt('session',decision);
  const call={type:'tool/call',data:{turn:1,step:1,callId:'call-1',name:'mac_butler_decide',arguments:r.bridge!.arguments}};
  const result={type:'tool/result',data:{turn:1,step:1,message:{toolCallId:'call-1',isError:false,content:[{type:'text',text:r.bridge!.result}]}}};
  const end={type:'turn/end',data:{turn:1,reason:{kind:'completed'}}};
  if(fault==='mismatch')result.data.message.toolCallId='another-call';
  if(fault==='failed')result.data.message.isError=true;
  if(fault==='turn')result.data.turn=2;
  if(fault==='step')result.data.step=2;
  if(fault==='incomplete')end.data.reason.kind='blocked';
  const events=[{type:'assistant/message',data:{usage:{inputTokens:3,outputTokens:2,totalTokens:5}}},call,...(fault==='missing'?[]:[result]),end];
  if(fault==='order')[events[1],events[2]]=[events[2],events[1]];
  const parsed=dshRunReceipt({sessionId:'session',finalResponse:'',events} as unknown as RunResult,{id:'session',phase:'plan',transport:'plugin-v1'});
  expect(parsed).toMatchObject({completed:false,usage:[{totalTokens:5}],bridgeFailure:{truncated:false}});
  expect(parsed.bridgeFailure!.events).toContain('mac_butler_decide');
});

it('recovers a committed native decision without another model call or dispatch',async()=>{
  const driver=vi.fn(async(call:DshCall)=>{call.dispatched();call.received(receipt(call.id,{action:'finish',message:'Persisted answer'},call.phase));});
  const f=fixture(driver),id=randomUUID();f.service.register(id,{kind:'text',objective:'Answer',preference:'auto',context:{}});
  f.service.start(id,randomUUID());await f.service.waitForIdle();await f.service.close();
  const db=new DatabaseSync(join(f.directory,'dsh-leads.sqlite'));
  const record=JSON.parse(String(db.prepare('SELECT body FROM leads WHERE id=?').get(id)!.body));
  record.status='planning';record.answer=null;record.digest=null;
  db.prepare('UPDATE leads SET body=? WHERE id=?').run(JSON.stringify(record),id);db.close();
  // A deployment rollback setting must not reinterpret an already-saved plugin round.
  await f.reopen('json-v1');expect(f.service.get(id).status).toBe('unknown');f.service.reconcile(id);
  expect(f.service.get(id)).toMatchObject({status:'completed',answer:'Persisted answer'});
  expect(driver).toHaveBeenCalledTimes(1);expect(f.execute).not.toHaveBeenCalled();
});

it('preserves old round semantics across enabling the plugin',async()=>{
  const driver=vi.fn(async(call:DshCall)=>{expect(call).not.toHaveProperty('development');call.dispatched();call.received({sessionId:call.id,text:'{"action":"finish","message":"Legacy answer"}',completed:true,toolCalls:0,usage:[],incompleteUsage:false});});
  const f=fixture(driver,'json-v1'),id=randomUUID();f.service.register(id,{kind:'text',objective:'Answer',preference:'auto',context:{}});
  f.service.start(id,randomUUID());await f.service.waitForIdle();await f.service.close();
  const db=new DatabaseSync(join(f.directory,'dsh-leads.sqlite'));
  const record=JSON.parse(String(db.prepare('SELECT body FROM leads WHERE id=?').get(id)!.body));
  delete record.rounds[0].transport;record.status='planning';record.answer=null;record.digest=null;
  db.prepare('UPDATE leads SET body=? WHERE id=?').run(JSON.stringify(record),id);db.close();
  await f.reopen('plugin-v1');f.service.reconcile(id);
  expect(f.service.get(id)).toMatchObject({status:'completed',answer:'Legacy answer'});expect(driver).toHaveBeenCalledTimes(1);
});

it('keeps late native decisions after cancellation without starting an expert',async()=>{
  let finish!:()=>void;
  const driver=vi.fn(async(call:DshCall)=>{call.dispatched();await new Promise<void>(resolve=>finish=resolve);call.received(receipt(call.id,{action:'delegate',message:'Late handoff'}));});
  const f=fixture(driver),id=randomUUID();f.service.register(id,{kind:'text',objective:'Answer',preference:'codex',context:{}});
  f.service.start(id,randomUUID());await vi.waitFor(()=>expect(driver).toHaveBeenCalledTimes(1));
  await f.service.cancel(id,randomUUID(),'Stop');finish();await f.service.waitForIdle();
  expect(f.service.get(id)).toMatchObject({status:'cancelled',rounds:[{state:'received',transport:'plugin-v1'}]});
  expect(f.execute).not.toHaveBeenCalled();await f.reopen();expect(f.service.get(id).status).toBe('cancelled');
});

it('passes a validated multi-worker plan to the existing executor and rejects an unregistered slot',async()=>{
  for(const badSlot of [false,true]){
    const plan={version:1 as const,complexity:'complex' as const,rationale:'Independent files',harnessId:'codex',strategy:'parallel-workers' as const,mainGoal:'Integrate and test',workers:[{slot:'a',goal:'Implement a'},{slot:badSlot?'outside':'b',goal:'Implement b'}],evaluation:[{id:'tests',criterion:'Final tests pass',method:'Host test receipt'}]};
    const f=fixture(async call=>{expect(call.development).toBe(true);call.dispatched();call.received(receipt(call.id,call.phase==='plan'?{action:'delegate',message:'Implement within the contract',plan}:{action:'finish',message:'Verified',review:{checks:[{id:'tests',status:'passed',evidenceRefs:[],explanation:'No real evidence: host must block'}]}},call.phase));});
    const id=randomUUID();f.service.register(id,{kind:'code',objective:'Implement two independent files',preference:'codex',context:{},development:{version:1,harnesses:[{id:'codex',label:'Codex'}],workerSlots:['a','b'],maxParallelWorkers:2,workerWriteFiles:{a:['a.ts'],b:['b.ts']}}});
    f.service.start(id,randomUUID());await f.service.waitForIdle();
    expect(f.execute).toHaveBeenCalledTimes(badSlot?0:1);
    if(!badSlot)expect(f.execute.mock.calls[0]).toHaveLength(4);
    expect(f.service.get(id).status).toBe('blocked');
  }
});

it.each([true,false])('keeps persisted review binding on resume (metadata present: %s) without deriving it from new evidence',async preserveBinding=>{
  const directory=mkdtempSync(join(tmpdir(),'butler-review-binding-')),id=randomUUID();
  const plan:NonNullable<DshDecision['plan']>={version:1,complexity:'simple',rationale:'One bounded implementation',harnessId:'codex',strategy:'direct',mainGoal:'Implement and verify',workers:[],evaluation:[{id:'behavior',criterion:'Matches the contract',method:'Final host test'}]};
  const originalRefs=['stage:test:main:original'],expectedBinding={evaluationIds:['behavior'],evidenceRefs:[...originalRefs]};
  let completed=false,resuming=false;
  const execute=vi.fn(async()=>{completed=true;});
  const expert={execute,cancel:async()=>{},evidence:():ExpertEvidence=>({state:completed?'completed':'ready',digest:completed?'a'.repeat(64):null,context:{untrusted:'invented test-source:injected'},evidenceRefs:originalRefs})};
  const driver=vi.fn(async(call:DshCall)=>{
    if(call.phase==='review'){
      const db=new DatabaseSync(join(directory,'dsh-leads.sqlite'),{readOnly:true});
      const stored=JSON.parse(String(db.prepare('SELECT body FROM leads WHERE id=?').get(id)!.body));db.close();
      expect(stored.rounds[1].reviewBinding).toEqual(resuming&&!preserveBinding?undefined:expectedBinding);
      expect(call.reviewBinding).toEqual(resuming&&!preserveBinding?undefined:expectedBinding);
      expect(call.transport).toBe('plugin-v1');
      if(!resuming){call.reviewBinding!.evidenceRefs.push('driver-mutation');expect(stored.rounds[1].reviewBinding).toEqual(expectedBinding);}
    }else expect(call.reviewBinding).toBeUndefined();
    call.dispatched();call.received(receipt(call.id,call.phase==='plan'?{action:'delegate',message:'Implement',plan}:resuming?{action:'blocked',message:'New evidence requires a new review; do not replay old work.'}:{action:'finish',message:'Verified',review:{checks:[{id:'behavior',status:'passed',evidenceRefs:['stage:test:main:original'],explanation:'Verified host test'}]}},call.phase));
  });
  let service=new DshLeadService({dataDir:directory,model:'test',decisionTransport:'plugin-v1',driver,pollMs:1},expert);
  cleanup.push(async()=>{await service.close();rmSync(directory,{recursive:true,force:true});});
  service.register(id,{kind:'code',objective:'Implement',preference:'codex',context:{},development:{version:1,harnesses:[{id:'codex',label:'Codex'}],workerSlots:[],workerWriteFiles:{},maxParallelWorkers:2}});
  service.start(id,randomUUID());await service.waitForIdle();expect(service.get(id).status).toBe('completed');
  expect(service.get(id).rounds[1]).not.toHaveProperty('reviewBinding');await service.close();
  const db=new DatabaseSync(join(directory,'dsh-leads.sqlite'));const stored=JSON.parse(String(db.prepare('SELECT body FROM leads WHERE id=?').get(id)!.body));
  expect(stored.rounds[1].reviewBinding).toEqual(expectedBinding);
  if(!preserveBinding)delete stored.rounds[1].reviewBinding;
  delete stored.rounds[1].receipt;stored.rounds[1].state='pending';stored.rounds[1].finishedAt=null;stored.status='paused';stored.answer=null;stored.digest=null;delete stored.developmentReview;
  db.prepare('UPDATE leads SET body=? WHERE id=?').run(JSON.stringify(stored),id);db.close();
  originalRefs.splice(0,1,'stage:test:main:new');resuming=true;
  service=new DshLeadService({dataDir:directory,model:'test',decisionTransport:'json-v1',driver,pollMs:1},expert);
  service.start(id,randomUUID());await service.waitForIdle();expect(service.get(id).status).toBe('blocked');expect(execute).toHaveBeenCalledTimes(1);expect(driver).toHaveBeenCalledTimes(3);
});

it.each([true,false])('only binds host worker reads and overlap references supplied to this review (available: %s)',async available=>{
 const ids=[randomUUID(),randomUUID()],digest='f'.repeat(64),sha256='a'.repeat(64);
 const workers=ids.map((id,i)=>({ref:'worker-execution:'+id,commandId:id,slot:i?'b':'a',
  fileAccesses:[{tool:'butler_read_file',at:120+i,fileId:'F1',sha256,offset:0,nextOffset:null}]}));
 const overlap={ref:'worker-overlap:'+ids.join(':'),startAt:110,endAt:150,durationMs:40,commandIds:ids};
 const finalRef='final:'+digest,executionRefs=[...workers.map(w=>w.ref),overlap.ref],evidenceRefs=available?[finalRef,...executionRefs]:[finalRef];
 const plan:NonNullable<DshDecision['plan']>={version:1,complexity:'moderate',rationale:'Independent assistants',strategy:'parallel-workers',harnessId:'codex',mainGoal:'Integrate the outputs',
  workers:workers.map(w=>({slot:w.slot,goal:'Read the shared file'})),evaluation:[{id:'overlap',criterion:'Both assistants read the same frozen file during the overlap',method:'Check host timestamps and hashes'}]};
 const f=fixture(async call=>{
  call.dispatched();
  if(call.phase==='plan'){call.received(receipt(call.id,{action:'delegate',message:'Read in parallel and integrate',plan}));return;}
  const submitted=JSON.parse(call.prompt.slice(call.prompt.lastIndexOf('\n')+1));
  expect(submitted.expert.workerExecution).toEqual(available?{workers,overlaps:[overlap]}:undefined);
  expect(call.reviewBinding?.evidenceRefs).toEqual(evidenceRefs);
  expect(submitted.evidenceRefs).toEqual(evidenceRefs);
  call.received(receipt(call.id,{action:'finish',message:'Verified the reads and overlap',review:{checks:[{
   id:'overlap',status:'passed',explanation:'File identity and both read times match the host interval',evidenceRefs:executionRefs,
  }]}},'review'));
 },'plugin-v1',{state:'completed',digest,evidenceRefs,context:{...(available?{workerExecution:{workers,overlaps:[overlap]}}:{})}});
 const id=randomUUID();f.service.register(id,{kind:'code',objective:'Verify concurrent reads',preference:'codex',context:{},
  development:{version:1,harnesses:[{id:'codex',label:'Codex'}],workerSlots:['a','b'],maxParallelWorkers:2,workerWriteFiles:{a:['a'],b:['b']}}});
 f.service.start(id,randomUUID());await f.service.waitForIdle();
 expect(f.service.get(id).status).toBe(available?'completed':'blocked');
 if(available)expect(f.service.get(id).developmentReview?.checks[0].evidenceRefs).toEqual(executionRefs);
});

it('binds each successful file read to the task snapshot and to a later decision in the same turn',async()=>{
 const {readTaskFile}=await import('../src/server/orchestration/dsh-butler-plugin/file-tools.js');
 const files=[{id:'F1',name:'note.txt',size:3,sha256:'a'.repeat(64),data:Buffer.from('one').toString('base64')}];
 const r=receipt('session',{action:'finish',message:'one'}),args=JSON.stringify({id:'F1'});
 const event=(name:string,callId:string,argumentsText:string,step:number)=>({type:'tool/call',data:{turn:1,step,callId,name,arguments:argumentsText}});
 const reply=(toolCallId:string,text:string,step:number)=>({type:'tool/result',data:{turn:1,step,message:{toolCallId,isError:false,content:[{type:'text',text}]}}});
 const read=event('butler_read_file','read',args,1),content=reply('read',JSON.stringify(readTaskFile(files,'butler_read_file',{id:'F1'})),1);
 const decision=event('mac_butler_decide','decide',r.bridge!.arguments,2),result=reply('decide',r.bridge!.result,2),end={type:'turn/end',data:{turn:1,reason:{kind:'completed'}}};
 const call={id:'session',phase:'plan' as const,transport:'plugin-v1' as const,files};
 const receive=(events:unknown[])=>dshRunReceipt({sessionId:'session',finalResponse:'',events} as unknown as RunResult,call);
 const valid=receive([read,content,decision,result,end]);
 expect(valid).toMatchObject({completed:true,toolCalls:2,fileReads:[{name:'butler_read_file'}]});
 expect(parseDshReceipt(valid,'plan','plugin-v1',undefined,false,false,files)).toMatchObject({message:'one'});
 expect(()=>parseDshReceipt(valid,'plan','plugin-v1')).toThrow();
 expect(()=>parseDshReceipt(valid,'plan','plugin-v1',undefined,false,false,[{...files[0],data:Buffer.from('two').toString('base64')}])).toThrow('DSH_INVALID_FILE_RECEIPT');
 expect(receive([read,decision,content,result,end]).completed).toBe(false);
 expect(receive([read,content,event('mac_butler_decide','decide',r.bridge!.arguments,1),reply('decide',r.bridge!.result,1),end]).completed).toBe(false);
 expect(receive([read,reply('read','{}',1),decision,result,end]).completed).toBe(false);
});

it.each(['parallel','direct','single','serial','as-needed','business-report','omitted-citation','wrong-hash','old-run','wrong-slot','missing','unpublished','blocked','no-review','changed-before-decision'] as const)(
 'adjudicates %s against the frozen host review and displays the same result as its structured checks',async scenario=>{
 const {saveFileBundle}=await import('../src/server/orchestration/task-files.js');
 const {sharedFileCriterionId}=await import('../src/server/orchestration/dsh-development.js');
 const runId=randomUUID(),digest='c'.repeat(64),file={id:'F1',sha256:'a'.repeat(64)};
 const slots=scenario==='direct'?[]:scenario==='single'?['a']:['a','b'];
 const strategy=scenario==='serial'?'serial-workers':slots.length===2?'parallel-workers':slots.length===1?'single-worker':'direct';
 const each=scenario!=='as-needed',final='final:'+digest;
 const expected=[final,...slots.map(s=>'worker-execution:'+s),...(slots.length?[]:['main-file-read:main']),...(strategy==='parallel-workers'?['worker-overlap:a:b']:[])];
 const good=['parallel','direct','serial','single','as-needed','business-report'].some(s=>s===scenario);
 const evidence:ExpertEvidence={state:'completed',digest,attemptId:runId,evidenceRefs:expected,context:{...(scenario==='business-report'?{report:'Expert deliverable with file and usage',truncated:false}:{}),workerExecution:{allFilesRead:true}}};
 if(each&&scenario!=='missing')evidence.fileReadReview={
    version:1,runId:scenario==='old-run'?'older':runId,digest,files:[scenario==='wrong-hash'?{...file,sha256:'b'.repeat(64)}:file],
    slots:scenario==='wrong-slot'?['somebody-else']:slots,passed:scenario!=='unpublished',readers:[],windows:[],reason:scenario==='unpublished'?'缺少发布集成回执':'已核对本轮文件回执。',evidenceRefs:expected};
 const plan:NonNullable<DshDecision['plan']>={version:1 as const,complexity:'moderate' as const,rationale:'Validation from the user goal',harnessId:'codex',strategy,sharedFileRead:each?'each-executor' as const:'as-needed' as const,
   mainGoal:'Integrate',workers:slots.map(slot=>({slot,goal:'Read the selected snapshot'})),evaluation:[{id:'tests',criterion:'Tests pass',method:'Review final tests'}]};
 const f=fixture(async call=>{
   call.dispatched();
   if(call.phase==='plan'){
    expect(call.planningBinding?.sharedFileReadVersion).toBe(1);
    call.received(receipt(call.id,{action:'delegate',message:'Run the scoped plan',plan},'plan'));return;
   }
   expect(call.reviewBinding?.evaluationIds).toEqual(each?['tests',sharedFileCriterionId]:['tests']);
   if(scenario==='changed-before-decision')evidence.fileReadReview!.reason='Changed after dispatch';
   const checks=[{id:'tests',status:'passed' as const,evidenceRefs:[final],explanation:'Tests verified'}];
   if(each)checks.push({id:sharedFileCriterionId,status:'passed',evidenceRefs:scenario==='omitted-citation'?expected.slice(1):expected,explanation:'A model assertion'});
   call.received(receipt(call.id,{action:scenario==='blocked'||scenario==='no-review'?'blocked':'finish',
     message:'Free prose contradicts all structured checks',...(scenario==='no-review'?{}:{review:{checks}})},'review'));
 },'plugin-v1',evidence);
 const id=randomUUID();
 f.service.register(id,{kind:'code',objective:'Use the selected file',preference:'codex',context:{},decisionProtocolVersion:2,dispatchReviewVersion:1,sharedFileReadVersion:1,
   fileBundle:saveFileBundle(f.directory,[{...file,name:'note.txt',data:'YQ==',size:1}]),
   development:{version:1,harnesses:[{id:'codex',label:'Codex'}],workerSlots:['a','b'],workerWriteFiles:{a:['a'],b:['b']},maxParallelWorkers:2}});
 f.service.start(id,randomUUID());await f.service.waitForIdle();
 const result=f.service.get(id),rows=result.developmentReview!.checks;
 expect(result.status).toBe(good?'completed':'blocked');
 expect(rows.map(c=>c.id)).toEqual(result.developmentPlan!.evaluation.map(item=>item.id));
 expect(result.message).toContain('通过 '+rows.filter(c=>c.status==='passed').length+' 项，未通过 '+rows.filter(c=>c.status==='failed').length+' 项，待核实 '+rows.filter(c=>c.status==='unknown').length+' 项。');
 expect(result.message).not.toContain('Free prose');
 if(scenario==='blocked')expect(rows).toMatchObject([{status:'unknown',explanation:expect.stringContaining('无法确认该业务验收项')},{status:'passed'}]);
 if(scenario==='business-report'){expect(result.answer).toBe(result.message+'\n\n执行报告\nExpert deliverable with file and usage');expect(result.resultSource).toBeUndefined();}
 if(good){if(scenario!=='business-report')expect(result.answer).toBe(result.message);expect(()=>f.service.assertAcceptedEvidence(id)).not.toThrow();}
 if(scenario==='parallel'){
   expect(rows[1].evidenceRefs).toEqual(expected);
   evidence.fileReadReview!.readers=[{slot:'a',fileId:'F1',firstAt:100,lastAt:120}];
   expect(()=>f.service.assertAcceptedEvidence(id)).toThrow('DSH_STALE_EVIDENCE');
 }
 if(scenario==='omitted-citation')expect(rows[1]).toMatchObject({status:'unknown',evidenceRefs:expected.slice(1)});
 if(scenario==='changed-before-decision')expect(result.failure?.code).toEqual('DSH_STALE_EVIDENCE');
 if(scenario==='unpublished')expect(rows[1]).toMatchObject({status:'failed',explanation:'缺少发布集成回执'});
});

it('uses the adjudicated file check for the correction, final answer and public events without rewriting the actual DSH receipts',async()=>{
 const {saveFileBundle}=await import('../src/server/orchestration/task-files.js');
 const {sharedFileCriterionId}=await import('../src/server/orchestration/dsh-development.js');
 const id=randomUUID(),attemptId=randomUUID(),file={id:'F1',sha256:'b'.repeat(64)},first='a'.repeat(64),second='b'.repeat(64);
 const evidence:ExpertEvidence={state:'completed',digest:first,attemptId,evidenceRefs:['final:'+first],context:{}};
 evidence.fileReadReview={version:1,runId:attemptId,digest:first,files:[file],slots:[],passed:false,evidenceRefs:['final:'+first],reason:'主执行者缺少 F1 的完整读取。',readers:[],windows:[]};
 const correct=vi.fn(async(_id:string,source:string,feedback:string)=>{
  expect(source).toBe(first);expect(feedback).toContain('DSH 已退回原执行者修正。 通过 1 项，未通过 1 项，待核实 0 项。');
  expect(feedback).toContain('主执行者缺少 F1 的完整读取。');expect(feedback).not.toContain('MODEL-PROSE');
  evidence.digest=second;evidence.evidenceRefs=['final:'+second,'main-file-read:main'];
  evidence.fileReadReview={...evidence.fileReadReview!,digest:second,evidenceRefs:evidence.evidenceRefs,passed:true,reason:'主执行者完整通读 F1。'};
 });
 const f=fixture(async call=>{
  call.dispatched();
  if(call.phase==='plan'){
   call.received(receipt(call.id,{action:'delegate',message:'Implement',plan:{version:1,complexity:'simple',rationale:'One file',harnessId:'codex',
    strategy:'direct',sharedFileRead:'each-executor',mainGoal:'Read F1',workers:[],evaluation:[{id:'output',criterion:'Deliver tested output',method:'Tests'}]}}));return;
  }
  call.received(receipt(call.id,{action:'finish',message:'MODEL-PROSE: everything already passed without missing checks',review:{checks:[
   {id:'output',status:'passed',explanation:'Output verified',evidenceRefs:['final:'+evidence.digest]},
   {id:sharedFileCriterionId,status:'passed',explanation:'Unverified model claim',evidenceRefs:evidence.evidenceRefs!}]}},'review'));
 },'plugin-v1',evidence,correct);
 f.service.register(id,{kind:'code',objective:'Read F1',preference:'codex',context:{},decisionProtocolVersion:2,dispatchReviewVersion:1,sharedFileReadVersion:1,
  fileBundle:saveFileBundle(f.directory,[{...file,name:'f.txt',size:1,data:'YQ=='}]),
  development:{version:1,harnesses:[{id:'codex',label:'Codex'}],workerSlots:[],maxParallelWorkers:0}});
 f.service.start(id,randomUUID());await f.service.waitForIdle();
 expect(correct).toHaveBeenCalledTimes(1);
 const result=f.service.get(id);
 expect(result.status).toBe('completed');expect(result.rounds).toHaveLength(3);
 expect(result.developmentReview).toMatchObject({expertDigest:second,checks:[{status:'passed'},{status:'passed',evidenceRefs:evidence.evidenceRefs}]});
 expect(result.answer).toContain('DSH 复核通过。 通过 2 项，未通过 0 项，待核实 0 项。');expect(result.answer).not.toContain('MODEL-PROSE');
 expect(result.events.some(e=>e.message.includes('通过 1 项，未通过 1 项'))).toBe(true);
 const db=new DatabaseSync(join(f.directory,'dsh-leads.sqlite'),{readOnly:true});
 try{
  const stored=JSON.parse(String(db.prepare('SELECT body FROM leads WHERE id=?').get(id)!.body));
  expect(stored.rounds.filter((r:DshCall)=>r.phase==='review').map((r:{receipt:DshReceipt})=>JSON.parse(r.receipt.bridge!.arguments).message)).toEqual(Array(2).fill('MODEL-PROSE: everything already passed without missing checks'));
 }finally{db.close();}
});
