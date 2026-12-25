import {afterEach,expect,it,vi} from 'vitest';
import {DeepSeekHarness} from '@deepseek-ai/dsh-sdk-client';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {dshLeadPatch,dshRunReceipt,parseDshReceipt,type DshCall,type DshDecision} from '../src/server/orchestration/dsh-lead-driver.js';
import {DshLeadService,type ExpertEvidence} from '../src/server/orchestration/dsh-lead.js';

const provider=fileURLToPath(new URL('./fixtures/dsh-plugin-provider.mjs',import.meta.url));
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
type FixtureMode='tool'|'invalid'|'multiple'|'text'|'shared-files';
const developmentPlan:NonNullable<DshDecision['plan']>={version:1,complexity:'simple',rationale:'One registered worker',harnessId:'codex',strategy:'single-worker',mainGoal:'Verify the supplied implementation',workers:[{slot:'verify',goal:'Check the implementation'}],evaluation:[{id:'behavior',criterion:'The implementation matches the contract',method:'Review host evidence'}]};

/** Real DSH process, SDK transport, tools and session log; only the LLM is synthetic. */
async function runFixture(decision:DshDecision,mode:FixtureMode='tool',binding?:DshCall){
  const root=await mkdtemp(join(tmpdir(),'butler-plugin-sdk-'));
  cleanup.push(()=>rm(root,{recursive:true,force:true}));
  const workspace=join(root,'workspace'),home=join(root,'home'),callsFile=join(root,'calls.jsonl');
  await mkdir(workspace,{mode:0o700});await mkdir(home,{mode:0o700});
  const call=binding??{id:randomUUID(),phase:'plan' as const,transport:'plugin-v1' as const,prompt:'Submit the supplied fixture decision.',signal:new AbortController().signal,dispatched:()=>{},received:()=>{}};
  const patch=join(root,'test.patch.json');
  await writeFile(patch,JSON.stringify([
    ...dshLeadPatch(workspace,'fixture-model',call),
    {id:'llm-deepseek',disabled:true},
    {insert:[{id:'butler-test-provider',name:provider,config:{decision,mode,callsFile}}]},
  ]),{mode:0o600});
  const harness=new DeepSeekHarness({profile:'sdk-minimal',provider:'butler-test',model:'fixture-model',dshHome:home,
    cwd:workspace,processCwd:workspace,patches:[patch],initializeTimeoutMs:30000,
    env:{PATH:process.env.PATH,LANG:'en_US.UTF-8',HOME:home,TMPDIR:process.env.TMPDIR,DSH_TELEMETRY_DISABLED:'1'}});
  try{
    await harness.start();call.dispatched();
    const result=await harness.run(call.prompt,{sessionId:call.id});
    const receipt=dshRunReceipt(result,call);call.received(receipt);
    const invocations=(await readFile(callsFile,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    return {result,receipt,invocations,call};
  }finally{await harness.close();}
}

it('loads the native bridge in real DSH and concludes after one tool call with durable usage',async()=>{
  const decision:DshDecision={action:'delegate',message:'Use the registered expert to verify the supplied text.'};
  const {result,receipt,invocations,call}=await runFixture(decision);
  expect(invocations).toEqual([{sessionId:call.id,tools:['mac_butler_decide'],calls:1,parameterKeys:['action','message','reason'],additionalProperties:false}]);
  expect(result.finalResponse).toBe('');
  expect(result.events.filter(event=>event.type==='assistant/message')).toHaveLength(1);
  expect(result.events.filter(event=>event.type==='tool/call')).toHaveLength(1);
  expect(result.events.filter(event=>event.type==='tool/result')).toHaveLength(1);
  expect(result.events.findLast(event=>event.type==='turn/end')?.data).toMatchObject({reason:{kind:'completed'}});
  expect(receipt).toMatchObject({completed:true,toolCalls:1,incompleteUsage:false,usage:[{inputTokens:11,outputTokens:7,totalTokens:18}],bridge:{phase:'plan',toolName:'mac_butler_decide'}});
  expect(parseDshReceipt(receipt,'plan','plugin-v1')).toEqual(decision);
},60000);

it('binds a real SDK file-tool batch to the next model step before accepting its review',async()=>{
  const bytes=Buffer.from('SDK-FILE-197');
  const files=[{id:'F1',name:'fixture.txt',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),data:bytes.toString('base64')}];
  const call:DshCall={id:randomUUID(),phase:'review',transport:'plugin-v1',dispatchReviewVersion:1,files,prompt:'Review the selected fixture file.',signal:new AbortController().signal,dispatched:()=>{},received:()=>{}};
  const decision:DshDecision={action:'finish',message:'Fixture checked.',returnToExecutor:false};
  const {receipt,invocations}=await runFixture(decision,'shared-files',call);
  expect(invocations.map(entry=>entry.calls)).toEqual([1,2]);
  expect(receipt).toMatchObject({completed:true,incompleteUsage:false,toolCalls:3,fileReads:[{name:'butler_files'},{name:'butler_read_file'}]});
  expect(parseDshReceipt(receipt,'review','plugin-v1',undefined,false,true,files)).toEqual(decision);
},60000);

it('rejects an unsolicited text-task plan without stripping it or requesting a second response',async()=>{
  const decision:DshDecision={action:'delegate',message:'Independently verify the supplied text.',plan:developmentPlan};
  const {result,receipt,invocations}=await runFixture(decision);
  expect(invocations).toMatchObject([{calls:1,parameterKeys:['action','message','reason'],additionalProperties:false}]);
  expect(invocations).toHaveLength(1);
  expect(result.events.find(event=>event.type==='tool/call')?.data).toMatchObject({arguments:JSON.stringify(decision)});
  expect(result.events.find(event=>event.type==='tool/result')?.data).toMatchObject({message:{isError:true}});
  expect(result.events.findLast(event=>event.type==='turn/end')?.data).toMatchObject({reason:{kind:'blocked'}});
  expect(receipt).toMatchObject({completed:false,toolCalls:1,usage:[{totalTokens:18}],bridgeFailure:{truncated:false}});
  expect(receipt.bridgeFailure!.events).toContain('single-worker');
  expect(()=>parseDshReceipt(receipt,'plan','plugin-v1')).toThrow();
},60000);

it.each(['plan','review'] as const)('retains only the bound development %s field in real DSH',async phase=>{
  const review:NonNullable<DshDecision['review']>={checks:[{id:'behavior',status:'passed',evidenceRefs:['fixture-evidence'],explanation:'Synthetic host evidence'}]};
  const decision:DshDecision=phase==='plan'?{action:'delegate',message:'Execute the agreed plan.',plan:developmentPlan}:{action:'finish',message:'Reviewed.',review};
  const call:DshCall={id:randomUUID(),phase,transport:'plugin-v1',development:true,prompt:'Submit the supplied development fixture decision.',signal:new AbortController().signal,dispatched:()=>{},received:()=>{}};
  const valid=await runFixture(decision,'tool',call);
  expect(valid.invocations).toMatchObject([{parameterKeys:['action','message','reason',phase],additionalProperties:false}]);
  expect(parseDshReceipt(valid.receipt,phase,'plugin-v1')).toEqual(decision);
  const wrongPhase=await runFixture({...decision,...(phase==='plan'?{review}:{plan:developmentPlan})},'tool',{...call,id:randomUUID()});
  expect(wrongPhase.invocations).toHaveLength(1);
  expect(wrongPhase.receipt.completed).toBe(false);
  expect(wrongPhase.result.events.find(event=>event.type==='tool/result')?.data).toMatchObject({message:{isError:true}});
},60000);

it.each(['invalid','multiple','text'] as const)('rejects %s output without a second model request or a prose fallback',async mode=>{
  const {result,receipt,invocations}=await runFixture({action:'finish',message:'A synthetic answer.'},mode);
  expect(invocations).toHaveLength(1);
  expect(receipt).toMatchObject({completed:false,usage:[{inputTokens:11,outputTokens:7,totalTokens:18}]});
  expect(()=>parseDshReceipt(receipt,'plan','plugin-v1')).toThrow();
  if(mode==='invalid'){
    expect(result.events.findLast(event=>event.type==='turn/end')?.data).toMatchObject({reason:{kind:'blocked'}});
    expect(result.events.find(event=>event.type==='tool/result')?.data).toMatchObject({message:{isError:true}});
  }
  if(mode==='multiple')expect(receipt.toolCalls).toBe(2);
  if(mode==='text')expect(receipt.toolCalls).toBe(0);
},60000);

it.each(['valid','foreign-ref','foreign-id'] as const)('enforces the frozen development review %s in real DSH without retry',async mode=>{
  const reviewBinding={evaluationIds:['behavior'],evidenceRefs:['stage:test:main:final']};
  const check={id:mode==='foreign-id'?'invented':'behavior',status:'passed' as const,evidenceRefs:[mode==='foreign-ref'?'test-source:tests/check.mjs':'stage:test:main:final'],explanation:'Review actual host evidence'};
  const decision:DshDecision={action:'finish',message:'Reviewed',review:{checks:[check]}};
  const call:DshCall={id:randomUUID(),phase:'review',transport:'plugin-v1',development:true,reviewBinding,prompt:'Submit fixture review.',signal:new AbortController().signal,dispatched:()=>{},received:()=>{}};
  const {result,receipt,invocations}=await runFixture(decision,'tool',call);
  expect(invocations).toHaveLength(1);
  expect(result.events.find(event=>event.type==='request/header')).toMatchObject({data:{header:{tools:[{parameters:{properties:{review:{properties:{checks:{items:{properties:{id:{enum:['behavior']},evidenceRefs:{items:{enum:['stage:test:main:final']}}}}}}}}}}]}}});
  expect(receipt.completed).toBe(mode==='valid');
  if(mode==='valid')expect(parseDshReceipt(receipt,'review','plugin-v1')).toEqual(decision);
  else{expect(result.events.find(event=>event.type==='tool/result')?.data).toMatchObject({message:{isError:true}});expect(result.events.findLast(event=>event.type==='turn/end')?.data).toMatchObject({reason:{kind:'blocked'}});expect(()=>parseDshReceipt(receipt,'review','plugin-v1')).toThrow();}
},60000);

it('persists native decisions before one host delegation, then reviews in real DSH and survives restart',async()=>{
  const root=await mkdtemp(join(tmpdir(),'butler-plugin-lead-'));
  cleanup.push(()=>rm(root,{recursive:true,force:true}));
  let evidence:ExpertEvidence={state:'ready',digest:null,context:null};
  const execute=vi.fn(async()=>{
    // Read through a second connection at the execution boundary: dispatch is
    // allowed only after the exact bridge source and dispatch intent commit.
    const persisted=new DatabaseSync(join(root,'dsh-leads.sqlite'),{readOnly:true});
    try{
      const record=JSON.parse(String(persisted.prepare('SELECT body FROM leads').get()!.body));
      expect(record).toMatchObject({status:'expert',expertRequested:true,rounds:[{transport:'plugin-v1',state:'received',receipt:{completed:true,toolCalls:1,bridge:{toolName:'mac_butler_decide'}}}]});
      expect(JSON.parse(record.rounds[0].receipt.bridge.result)).toMatchObject({protocol:'mac-butler-decision-v1',phase:'plan',decision:{action:'delegate'}});
    }finally{persisted.close();}
    evidence={state:'completed',digest:'a'.repeat(64),context:{report:'Synthetic expert checked the supplied text.'}};
  });
  const cancel=vi.fn(async()=>{}),driver=vi.fn(async(call:DshCall)=>{
    expect(call.development).toBe(false);
    const decision:DshDecision=call.phase==='plan'?{action:'delegate',message:'Verify the supplied text.'}:{action:'finish',message:'The synthetic expert check is complete.'};
    const {receipt,invocations}=await runFixture(decision,'tool',call);
    expect(receipt.completed).toBe(true);expect(invocations).toHaveLength(1);
    expect(invocations[0]).toMatchObject({parameterKeys:['action','message','reason'],additionalProperties:false});
  });
  const options={dataDir:root,model:'fixture-model',decisionTransport:'plugin-v1' as const,driver,pollMs:1};
  const expert={evidence:()=>evidence,execute,cancel};
  let service=new DshLeadService(options,expert);
  cleanup.push(()=>service.close());
  const id=randomUUID();service.register(id,{kind:'text',objective:'Verify the supplied text.',preference:'codex',context:{material:'Synthetic fixture'}});
  service.start(id,randomUUID());await service.waitForIdle();
  expect(execute).toHaveBeenCalledTimes(1);expect(driver).toHaveBeenCalledTimes(2);
  expect(driver.mock.calls.map(([call])=>[call.phase,call.transport])).toEqual([['plan','plugin-v1'],['review','plugin-v1']]);
  const before=service.get(id);expect(before).toMatchObject({status:'completed',answer:'The synthetic expert check is complete.',rounds:[{state:'received'},{state:'received'}]});
  service.assertAcceptedEvidence(id);
  await service.close();service=new DshLeadService(options,expert);
  expect(service.get(id)).toEqual(before);service.reconcile(id);
  expect(execute).toHaveBeenCalledTimes(1);expect(driver).toHaveBeenCalledTimes(2);
},90000);

it('supports explicit version-two questions through the real SDK without changing old round schemas',async()=>{
 const decision:DshDecision={action:'needs_input',message:'缺少核查范围',questions:[{id:'scope',question:'请指定要核查的文件'}]};
 const call:DshCall={id:randomUUID(),phase:'plan',transport:'plugin-v1',decisionProtocolVersion:2,prompt:'Submit fixture questions.',signal:new AbortController().signal,dispatched:()=>{},received:()=>{}};
 const valid=await runFixture(decision,'tool',call);expect(valid.invocations).toHaveLength(1);expect(valid.invocations[0].parameterKeys).toContain('questions');expect(parseDshReceipt(valid.receipt,'plan','plugin-v1',2)).toEqual(decision);
 expect(()=>parseDshReceipt(valid.receipt,'plan','plugin-v1')).toThrow();
 const old=await runFixture(decision);expect(old.receipt.completed).toBe(false);expect(old.invocations).toHaveLength(1);
},60000);

it('binds declared artifact IDs in the native planning schema without widening old plans',async()=>{
 const plan={...developmentPlan,evaluation:developmentPlan.evaluation.map(e=>({...e,requirementIds:['report']}))};
 const decision:DshDecision={action:'delegate',message:'Implement declared report',plan};
 const call:DshCall={id:randomUUID(),phase:'plan',transport:'plugin-v1',development:true,decisionProtocolVersion:2,planningBinding:{requirementIds:['report']},prompt:'Submit bound fixture plan.',signal:new AbortController().signal,dispatched:()=>{},received:()=>{}};
 const valid=await runFixture(decision,'tool',call);expect(parseDshReceipt(valid.receipt,'plan','plugin-v1',2)).toEqual(decision);
 const invalid=await runFixture({...decision,plan:{...plan,evaluation:plan.evaluation.map(e=>({...e,requirementIds:['invented']}))}},'tool',{...call,id:randomUUID()});expect(invalid.receipt.completed).toBe(false);expect(invalid.invocations).toHaveLength(1);
 const old=await runFixture(decision,'tool',{...call,id:randomUUID(),decisionProtocolVersion:undefined,planningBinding:undefined});expect(old.receipt.completed).toBe(false);
},60000);

it('presents a direct-only plan when no worker is enrolled and rejects a fabricated main worker',async()=>{
 const decision:DshDecision={action:'delegate',message:'Use main',plan:{...developmentPlan,strategy:'direct',workers:[]}};
 const call:DshCall={id:randomUUID(),phase:'plan',transport:'plugin-v1',development:true,decisionProtocolVersion:2,planningBinding:{requirementIds:[],workerSlots:[]},prompt:'Plan using the registered slots.',signal:new AbortController().signal,dispatched:()=>{},received:()=>{}};
 const valid=await runFixture(decision,'tool',call);
 expect(parseDshReceipt(valid.receipt,'plan','plugin-v1',2)).toEqual(decision);
 const invalid=await runFixture({...decision,plan:{...decision.plan!,workers:[{slot:'main',goal:'Use main'}]}},'tool',{...call,id:randomUUID()});
 expect(invalid.receipt.completed).toBe(false);
},60000);

it('offers an expert delivery reference only for the bound complete text review',async()=>{
 const decision:DshDecision={action:'finish',message:'已核对',deliverySource:'expert'};
 const call:DshCall={id:randomUUID(),phase:'review',transport:'plugin-v1',decisionProtocolVersion:2,expertDelivery:true,prompt:'Use the registered text review tool.',signal:new AbortController().signal,dispatched:()=>{},received:()=>{}};
 const valid=await runFixture(decision,'tool',call);
 expect(valid.invocations).toHaveLength(1);
 expect(parseDshReceipt(valid.receipt,'review','plugin-v1',2,true)).toEqual(decision);
 expect(()=>parseDshReceipt(valid.receipt,'review','plugin-v1',2)).toThrow();
 const unbound=await runFixture(decision,'tool',{...call,id:randomUUID(),expertDelivery:undefined});
 expect(unbound.receipt.completed).toBe(false);
},60000);
