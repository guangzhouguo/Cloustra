/** Retained real heterogeneous code acceptance and host-only fault injection. */
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {closeSync,existsSync,mkdirSync,openSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {createP13CodeFixture,P13_OBJECTIVE} from './orchestration-p13-fixture.ts';
import {p14BuildHash,p14Modules,p14ProcessAudits} from './orchestration-p14-live.ts';
import {defaultCodeGatewayContract,gatewayHash} from '../src/server/orchestration/gateway-contract.js';
import {codeHash,safeCodeDirectory} from '../src/server/orchestration/code-contract.js';
import {safeErrorCode} from '../src/server/orchestration/runtime.js';
import type {CodeFaultInjection} from '../src/server/orchestration/code-fault.js';
const root=resolve(fileURLToPath(new URL('..',import.meta.url))),require=createRequire(import.meta.url);
export const P15_MODES=['normal','proposal_ack_loss','write_ack_loss','integrate_ack_loss','test_ack_loss','controller_crash','unknown_response','cancel_response','cancel_proposal','cancel_after_write','mixed_rejection'] as const;
type Mode=typeof P15_MODES[number];const source={kind:'dsh-reference' as const,path:join(homedir(),'.dsh','.credentials.yaml')};
function trees(c:import('../src/server/orchestration/code-contract.js').CodeContract){return Object.fromEntries(['main',...Object.keys(c.workers)].map(slot=>[slot,Object.fromEntries(c.readFiles.map(file=>{const path=join(c.workspaceRoot,'workspaces',slot,file);return [file,existsSync(path)?codeHash(readFileSync(path)):null];}))]));}
const save=(d:string,n:string,v:unknown)=>writeFileSync(join(d,n),JSON.stringify(v,null,2)+'\n',{mode:0o600});
const ensure=(v:unknown,c:string)=>{if(!v)throw Object.assign(Error(c),{code:c});};
async function execute(d:string,codexBin:string,mode:Mode,child=false){
 const m=await p14Modules(),runtimeDir=join(d,'runtime'),dbPath=join(runtimeDir,'orchestration.sqlite'),manifest=JSON.parse(readFileSync(join(d,'manifest.private.json'),'utf8'));let store=new m.Store(dbPath),storeClosed=false,runtime:InstanceType<typeof m.Runtime>|undefined;
 let posts:{commandId:string;at:number}[]=existsSync(join(d,'http-attempts.private.json'))?JSON.parse(readFileSync(join(d,'http-attempts.private.json'),'utf8')):[],reached=false,error:string|null=null,recoveryCreatedNoCommands=false,noTargetReplay=false,unknownRetryRejected=false;
 const fetchCounted:typeof fetch=async(...args)=>{const system=JSON.parse(String(args[1]?.body)).messages[0].content,command=store.snapshot(manifest.runId).commands.find(c=>c.role==='worker'&&system.includes('\"commandInputSha256\":\"'+gatewayHash(c.input)+'\"'));ensure(command,'P15_FETCH_BINDING');posts.push({commandId:command!.id,at:Date.now()});save(d,'http-attempts.private.json',posts);return fetch(...args);};
 const fault=():CodeFaultInjection|undefined=>{if(['write_ack_loss','cancel_after_write','controller_crash'].includes(mode))return {marker:join(runtimeDir,'fault.private.json'),operation:'write',role:'worker',action:mode==='controller_crash'?'hold':'throw'};if(mode==='test_ack_loss')return {marker:join(runtimeDir,'fault.private.json'),operation:'test',role:'worker',action:'throw'};if(mode==='integrate_ack_loss')return {marker:join(runtimeDir,'fault.private.json'),operation:'integrate',role:'main',action:'throw'};};
 const factory=(faults:boolean)=>m.factory({dataDir:runtimeDir,dbPath,codexBin,store,credentialSource:source,deepseekFetch:fetchCounted,...(mode==='mixed_rejection'?{credentialForCommand:async(id:string)=>{const snap=store.snapshot(manifest.runId),c=snap.commands.find(c=>c.id===id)!;if(c.taskId===snap.tasks[0]?.id&&c.attempt===1)return 'p15-invalid-test-credential';const {readGatewayCredential}=await import('../src/server/orchestration/gateway-credentials.js');return readGatewayCredential(source);}}:{}),...(faults&&fault()?{codeFaultInjection:fault()}:{}),onGatewayStage:async(stage,r)=>{
  if(!faults||reached)return;const match=mode==='proposal_ack_loss'&&stage==='after-save-response'||mode==='unknown_response'&&stage==='before-save-response'||mode==='cancel_response'&&stage==='headers-received';if(!match)return;reached=true;save(d,'gateway-fault.private.json',{stage,receipt:r,at:Date.now()});
  if(mode==='unknown_response'){save(runtimeDir,'fault.private.json',{scope:{commandId:r.commandId},stage,at:Date.now()});Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);}
  if(mode==='proposal_ack_loss')throw Object.assign(Error('ACK lost'),{code:'P15_PROPOSAL_ACK_LOSS'});
  store.requestUiCancel(manifest.runId,{requestId:'cancel-'+mode,reason:'P15 real request cancellation at '+stage});await runtime!.requestCancellation(manifest.runId);
 },onCodeStage:async(stage,r)=>{if(!faults||reached||mode!=='cancel_proposal'||stage!=='before-effects')return;reached=true;save(d,'gateway-fault.private.json',{stage,receipt:r,at:Date.now()});store.requestUiCancel(manifest.runId,{requestId:'cancel-proposal',reason:'Cancel genuine saved proposal before effects'});await runtime!.requestCancellation(manifest.runId);}});
 async function drain(reconcileOnly=false,faults=true){runtime=new m.Runtime(store,factory(faults),{reconcileOnly,...(child?{leaseMs:5000}:{})});try{await runtime.drain(manifest.runId);}finally{await runtime.stop();runtime=undefined;}}
 let checkpointId=0;const checkpoint=(name:string)=>{const value={snapshot:store.snapshot(manifest.runId),receipts:store.codeRecords(manifest.runId),requests:store.gatewayReceipts(manifest.runId),posts,trees:trees(manifest.contract)};save(d,name,value);save(d,`checkpoint-${++checkpointId}-${name}`,value);};
 try{
  if(!child&&['controller_crash','unknown_response'].includes(mode)){
   store.close();storeClosed=true;const fd=openSync(join(d,'controller.log'),'wx',0o600),controller=spawn(process.execPath,['--import',require.resolve('tsx'),fileURLToPath(import.meta.url),'--child','--data-dir',d,'--codex',codexBin,'--mode',mode],{cwd:root,stdio:['ignore',fd,fd]});closeSync(fd);const exited=new Promise<void>(yes=>{controller.once('exit',()=>yes());controller.once('error',()=>yes());});let marker=false;
   try{const deadline=Date.now()+240000;while(Date.now()<deadline){if(existsSync(join(runtimeDir,'fault.private.json'))){marker=true;break;}if(controller.exitCode!==null||controller.signalCode!==null)break;await delay(250);}ensure(marker,'P15_CRASH_POINT_NOT_REACHED');controller.kill('SIGKILL');await exited;}
   finally{if(controller.exitCode===null&&controller.signalCode===null){controller.kill('SIGKILL');await exited;}}
   save(d,'controller-kill.private.json',{pid:controller.pid,signal:'SIGKILL',marker});await delay(6000);store=new m.Store(dbPath);storeClosed=false;posts=JSON.parse(readFileSync(join(d,'http-attempts.private.json'),'utf8'));reached=marker;
  }else await drain();
  checkpoint('after-first.private.json');
  if(!child)for(let transition=0;transition<8;transition++){
   let before=store.snapshot(manifest.runId),target=before.commands.find(c=>['unknown','acked','dispatching'].includes(c.status)&&c.role==='worker');
   const targetPosts=target?posts.filter(p=>p.commandId===target.id).length:0;
   if(target){try{store.requestUiRetry(manifest.runId,{requestId:'unknown-retry-probe-'+transition,commandId:target.id,reason:'Prove unresolved execution cannot retry'});}catch(e){unknownRetryRejected=safeErrorCode(e)==='RECONCILIATION_REQUIRED';}}
   if(mode==='cancel_after_write'&&existsSync(join(runtimeDir,'fault.private.json'))&&before.run.status!=='cancelled')store.requestUiCancel(manifest.runId,{requestId:'cancel-partial-write',reason:'Stop after genuine write, before receipt ACK and any recovery'});
   if(before.commands.some(c=>['unknown','acked','dispatching'].includes(c.status))){
    await drain(true,false);recoveryCreatedNoCommands=store.snapshot(manifest.runId).commands.length===before.commands.length;noTargetReplay=!target||posts.filter(p=>p.commandId===target.id).length===targetPosts;checkpoint('after-recovery.private.json');
   }
   const snap=store.snapshot(manifest.runId);if(snap.run.status==='cancelled'||snap.run.status==='completed'||snap.commands.some(c=>['unknown','acked','dispatching'].includes(c.status)))break;
   for(const c of snap.commands.filter(c=>c.status==='failed'&&!c.supersededBy))if(store.recovery(manifest.runId)[c.id]?.retryable)store.requestUiRetry(manifest.runId,{requestId:'known-retry-'+c.id,commandId:c.id,reason:'Explicit host retry after confirmed failure; preserve unknown tests and prior effects'});
   if(store.snapshot(manifest.runId).run.status!=='running')break;
   // Fault markers are one-shot. Preserve an armed fault across a known invalid
   // proposal retry so a scenario cannot silently complete without injection.
   await drain(false,true);checkpoint('after-transition.private.json');
  }
 }catch(e){error=safeErrorCode(e);if(storeClosed){store=new m.Store(dbPath);storeClosed=false;}}
 const snapshot=store.snapshot(manifest.runId),records=store.codeRecords(manifest.runId),requests=store.gatewayReceipts(manifest.runId);save(d,'snapshot.private.json',snapshot);save(d,'code-receipts.private.json',records);save(d,'requests.private.json',requests);save(d,'measurements.private.json',store.measurements(manifest.runId));
 const summary={mode,status:snapshot.run.status,error,blockedReason:snapshot.run.blockedReason,commands:snapshot.commands.map(c=>({id:c.id,role:c.role,status:c.status,error:c.errorCode,attempt:c.attempt})),sourceUnchanged:manifest.sourceSha256===codeHash(manifest.contract.readFiles.map((file:string)=>[file,codeHash(readFileSync(join(manifest.contract.sourceRepo,file)))])),codeOutcomes:records.filter(r=>r.key.startsWith('gateway-code-outcome:')).map(r=>({key:r.key,status:r.value.status,reason:r.value.reason})),trees:trees(manifest.contract),accepted:snapshot.tasks.filter(t=>t.status==='accepted').length,postAttempts:posts.length,posts,reached:reached||existsSync(join(runtimeDir,'fault.private.json'))||mode==='mixed_rejection'&&requests.some(r=>r.state==='rejected'&&r.httpStatus===401),recoveryCreatedNoCommands,noTargetReplay,unknownRetryRejected,unknownTests:records.filter(r=>r.key.startsWith('test:')&&r.value.state==='unknown').length,publications:records.filter(r=>r.key.startsWith('published:')).length,final:store.codeRecord(manifest.runId,'final')??null,identityUnchanged:p14BuildHash()===manifest.buildSha256,processAudits:p14ProcessAudits(runtimeDir,m)};
 save(d,'summary.private.json',summary);store.close();return summary;
}
export async function runP15(d:string,codexBin:string,model:string,mode:Mode){
 safeCodeDirectory(d);ensure(!existsSync(d)&&P15_MODES.includes(mode),'P15_FRESH_DIRECTORY_REQUIRED');mkdirSync(d,{recursive:true,mode:0o700});mkdirSync(join(d,'runtime'),{mode:0o700});
 const {prepareCodeRepository}=await import(pathToFileURL(join(root,'dist/server/server/orchestration/code-workspace.js')).href) as typeof import('../src/server/orchestration/code-workspace.js'),contract=createP13CodeFixture(d);prepareCodeRepository(contract);
 const m=await p14Modules(),store=new m.Store(join(d,'runtime/orchestration.sqlite')),gateway=defaultCodeGatewayContract();const run=store.createRun({objective:P13_OBJECTIVE+(mode==='mixed_rejection'?' Delegate BOTH worker slots in your FIRST turn before yielding.':'') ,coordinationPolicy:'adaptive-v1',codeContract:contract,gatewayContract:gateway,limits:{maxTasks:2,maxParallelWorkers:['normal','mixed_rejection'].includes(mode)?2:1,maxMainTurns:8,maxAttempts:2},executionContract:{version:2,experimentId:'p15-code-gateway',trialId:mode,model,effort:'low',requiredMode:'delegated',maxSubmissions:16}});store.close();
 save(d,'manifest.private.json',{sourceSha256:codeHash(contract.readFiles.map(file=>[file,codeHash(readFileSync(join(contract.sourceRepo,file)))])),version:1,mode,runId:run.id,contract,gateway,model,binarySha256:codeHash(readFileSync(codexBin)),buildSha256:p14BuildHash(),runnerSha256:codeHash(readFileSync(fileURLToPath(import.meta.url))),fixtureSha256:codeHash(readFileSync(join(root,'scripts/orchestration-p13-fixture.ts')))});
 if(['write_ack_loss','integrate_ack_loss','test_ack_loss','controller_crash','cancel_after_write'].includes(mode))writeFileSync(join(d,'runtime/fault.private.json.armed'),'P15 host-owned fault',{mode:0o600,flag:'wx'});
 return execute(d,codexBin,mode);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2),get=(k:string)=>args[args.indexOf(k)+1];ensure(args.includes('--data-dir')&&args.includes('--codex')&&args.includes('--mode'),'P15_EXPLICIT_ARGUMENTS_REQUIRED');
 const done=args.includes('--child')?execute(get('--data-dir'),get('--codex'),get('--mode') as Mode,true):(ensure(args.includes('--live')&&args.includes('--model'),'P15_EXPLICIT_LIVE_REQUIRED'),runP15(get('--data-dir'),get('--codex'),get('--model'),get('--mode') as Mode));done.then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(safeErrorCode(e));process.exitCode=1;});
}
