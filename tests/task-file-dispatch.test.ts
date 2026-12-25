import {afterEach,expect,it} from 'vitest';
import {join} from 'node:path';
import {rmSync} from 'node:fs';
import {p13Fixture} from './helpers/p13-code.js';
import {CodeWorkspace,prepareCodeRepository} from '../src/server/orchestration/code-workspace.js';
import {codeHash} from '../src/server/orchestration/code-contract.js';
import {OrchestrationStore} from '../src/server/orchestration/store.js';
import {OrchestrationRuntime} from '../src/server/orchestration/runtime.js';
import {callOrchestrationTool} from '../src/server/orchestration/tools.js';
import {validateDevelopmentPlan} from '../src/server/orchestration/dsh-development.js';
import {defaultCodeGatewayContract} from '../src/server/orchestration/gateway-contract.js';
import type {CommandRecord,AgentAdapter,ToolScope} from '../src/server/orchestration/types.js';
import type {DshDevelopmentPlan} from '../src/shared/dsh-development.js';
const cleaners:(()=>void)[]=[];
afterEach(()=>{for(const c of cleaners.splice(0))c();});
const value='unique-private-test-data',files=[{id:'F1',name:'marker.txt',size:Buffer.byteLength(value),sha256:codeHash(value),data:Buffer.from(value).toString('base64')}];
const output={summary:'modified',tests:'run tests',limits:'scope'};
function setup(policy?:'each-executor'|'as-needed',gateway=false,parallel=false,direct=false){
 let now=10000;
 const f=p13Fixture(),store=new OrchestrationStore(join(f.directory,'proof.sqlite'),{now:()=>++now});
 cleaners.push(()=>{store.close();f.store.close();rmSync(f.directory,{recursive:true,force:true});});
 const contract={...f.contract,dispatchReviewVersion:1 as const,...(policy?{sharedFileReadVersion:1 as const}:{}),...(parallel?{workers:{...f.contract.workers,other:{...f.contract.workers.fix,writeFiles:['other.mjs']}},readFiles:[...f.contract.readFiles,'other.mjs']}:{}),workspaceRoot:join(f.directory,'proof-work')};
 if(!parallel)prepareCodeRepository(contract);
 const run=store.createRun({objective:'Use the chosen material',coordinationPolicy:'adaptive-v1',codeContract:contract,...(gateway?{gatewayContract:defaultCodeGatewayContract('deepseek-chat')}: {})},files);
 const raw:DshDevelopmentPlan={version:1,harnessId:'codex',strategy:direct?'direct':parallel?'parallel-workers':'single-worker',complexity:'moderate',rationale:'Independent slot work',mainGoal:'integrate',workers:direct?[]:Object.keys(contract.workers).map(slot=>({slot,goal:'implement'})),evaluation:[{id:'checks',criterion:'implementation',method:'verify tests'}],...(policy?{sharedFileRead:policy}:{})};
 const plan=validateDevelopmentPlan(raw,{version:1,harnesses:[{id:'codex',label:'Codex'}],workerSlots:Object.keys(contract.workers),workerWriteFiles:Object.fromEntries(Object.entries(contract.workers).map(([k,x])=>[k,x.writeFiles])),maxParallelWorkers:2},policy?'planning':undefined);
 const register=()=>store.registerCodeHandoff(run.id,'execute assignment',plan);
 if(gateway)return {register,run,store,prepare,contract};
 register();
 function prepare(){
  const lease=store.acquireLease(run.id,'owner',240000);
  function begin(command:CommandRecord,thread:string){
   store.claimCommand(lease,command.id);store.bindThread(lease,command.id,thread);store.beginSubmission(lease,command.id);store.ackCommand(lease,command.id,'t-'+command.id);
   return {runId:run.id,commandId:command.id,owner:lease.owner,epoch:lease.epoch};
  }
  const main=begin(store.schedule(lease,[],[{role:'main',dedupeKey:'main',input:'initial turn'}])[0],'main');
  store.planRun(main,{requestId:'plan',mode:'delegated',reason:'Independent development',acceptance:'tests',ownWork:'main'});
  const tasks=plan.workers.map(w=>store.delegate(main,{requestId:'delegate-'+w.slot,taskKey:w.slot,capability:'analysis',instruction:'implement',acceptance:'host test'}));
  const finishMain=()=>store.finishCommand(lease,main.commandId,{status:'completed',text:JSON.stringify({status:'waiting',summary:'dispatched'})});
  const schedule=()=>store.schedule(lease,[],tasks.map(t=>({role:'worker' as const,dedupeKey:t.taskKey,taskId:t.id,input:'previously queued worker instructions'})));
  return {main,begin,lease,tasks,finishMain,schedule};
 }
 return {register,run,store,prepare,contract};
}
const read=(store:OrchestrationStore,s:ToolScope,offset:number,limit:number)=>store.callTaskFileTool(s,'butler_read_file',{id:'F1',offset,limit});
it('delivers frozen handles and hashes in the actual owned worker turn, including a retry after reopening the controller',async()=>{
 const {store,run,prepare}=setup('each-executor'),{lease,finishMain,schedule}=prepare();
 finishMain();const [initial]=schedule();store.releaseLease(lease);
 const inputs:string[]=[];
 const adapter:AgentAdapter={async start(){},async createThread(){return 'worker-'+inputs.length;},async resumeThread(){},async close(){},async interrupt(){},async reconcile(){return {kind:'not_found'};},
  async runTurn(req,ack){inputs.push(req.input);await ack('ack-'+inputs.length);return {threadId:req.threadId,turnId:'ack-'+inputs.length,status:'failed',errorCode:'TURN_FAILED',text:''};}};
 for(let i=0;i<2;i++){
  if(i)store.requestUiRetry(run.id,{commandId:initial.id,requestId:'retry',reason:'retry the worker'});
  const controller=new OrchestrationRuntime(store,()=>adapter,{maxBatches:1});try{await controller.drain(run.id);}finally{await controller.stop();}
 }
 expect(inputs).toHaveLength(2);
 for(const input of inputs){expect(input).toContain('"id":"F1"');expect(input).toContain(files[0].sha256);expect(input).toContain('nextOffset');expect(input).toContain('this worker command');expect(input).not.toContain(value);expect(input).not.toContain(files[0].data);}
});
it.each(['each-executor','as-needed',undefined] as const)('gates only a frozen each-executor publication and reuses successful reads across main turns: %s',policy=>{
 const {store,run,prepare}=setup(policy),{begin,main,lease,finishMain,schedule,tasks}=prepare();
 read(store,main,0,8192);finishMain();
 const scope=begin(schedule()[0],'worker'),workspace=new CodeWorkspace(store,scope);
 workspace.write('edit','worker.mjs',codeHash('export const worker=0;\n'),'export const worker=1;\n');
 const actor=workspace.state().actor,args={requestId:'pub',output,runTests:true};
 const publish=()=>callOrchestrationTool(store,scope,'code_publish',args);
 if(policy==='each-executor'){
  store.callTaskFileTool(scope,'butler_files',{});read(store,scope,0,3);
  const err=publish();expect(JSON.parse(err.content[0].text)).toMatchObject({error:'CODE_SHARED_FILE_READ_REQUIRED',missingFileIds:['F1'],reason:'incomplete'});
  expect(store.codeRecord(run.id,'test:'+actor+':pub')).toBeUndefined();
  read(store,scope,3,8192);
 }
 expect(JSON.parse(publish().content[0].text)).toMatchObject({published:true});
 store.finishCommand(lease,scope.commandId,{status:'completed',text:JSON.stringify({taskId:tasks[0].id,attempt:1,answer:'done',evidence:'published'})});
 const again=begin(store.schedule(lease,[],[{role:'main',dedupeKey:'integration',input:'integrate'}])[0],'main');
 const snap=store.snapshot(run.id),command=snap.commands.find(c=>c.id===again.commandId)!;
 expect(()=>store.assertPublisherFileReads(snap.run,command)).not.toThrow();
 if(policy==='each-executor')expect(()=>store.assertPublisherFileReads(snap.run,{...command,threadId:'another-thread',id:'fresh'})).toThrow();
});
it('rejects an instrumented each-executor plan for gateway workers before dispatch; direct Codex remains available',()=>{
 const {register}=setup('each-executor',true);expect(register).toThrow(expect.objectContaining({code:'GATEWAY_WORKER_FILE_READ_UNAVAILABLE'}));
 const optional=setup('as-needed',true);expect(optional.register).not.toThrow();
 const direct=setup('each-executor',true,false,true);expect(direct.register).not.toThrow();
});

it('requests a real reread only when an acknowledged peer window lacks the full snapshot',()=>{
 const {store,run,prepare}=setup('each-executor',false,true),{begin,finishMain,schedule,tasks,lease}=prepare();
 finishMain();const [a,b]=schedule(),first=begin(a,'early-worker');
 const current=(scope:ToolScope)=>store.snapshot(run.id).commands.find(c=>c.id===scope.commandId)!;
 const check=(s:ToolScope)=>store.assertPublisherFileReads(run,current(s));
 read(store,first,0,8192);
 expect(()=>check(first)).not.toThrow();
 const second=begin(b,'later-worker');read(store,second,0,8192);
 expect(()=>check(first)).toThrow(expect.objectContaining({reason:'overlap',missingFileIds:['F1']}));
 read(store,first,0,8192);
 expect(()=>check(first)).not.toThrow();expect(()=>check(second)).not.toThrow();
 // No extra read is required after the peer finishes: the successful overlapping receipt persists.
 store.finishCommand(lease,second.commandId,{status:'completed',text:JSON.stringify({taskId:tasks[1].id,attempt:1,answer:'done',evidence:'observed'})});
 expect(()=>check(first)).not.toThrow();
});
it('can hand over completed work once an uncorrectable overlap has closed',()=>{
 const {store,run,prepare}=setup('each-executor',false,true),{begin,finishMain,schedule,tasks,lease}=prepare();
 finishMain();const [a,b]=schedule(),first=begin(a,'first'),check=()=>store.assertPublisherFileReads(run,store.snapshot(run.id).commands.find(c=>c.id===a.id)!);
 read(store,first,0,8192);
 const second=begin(b,'second');read(store,second,0,8192);
 expect(check).toThrow(expect.objectContaining({reason:'overlap'}));
 store.finishCommand(lease,second.commandId,{status:'completed',text:JSON.stringify({taskId:tasks[1].id,attempt:1,answer:'finished',evidence:'done'})});
 expect(check).not.toThrow();
});
