/** Real provider + Codex acceptance; every scenario has its own retained ledger. */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { defaultGatewayContract, gatewayHash, providerRegistry } from '../src/server/orchestration/gateway-contract.js';
import { readGatewayCredential, type GatewayCredentialSource } from '../src/server/orchestration/gateway-credentials.js';
import { safeCodeDirectory } from '../src/server/orchestration/code-contract.js';
import { safeErrorCode } from '../src/server/orchestration/runtime.js';
import type { GatewayReceipt, GatewayFaultStage } from '../src/server/orchestration/deepseek-adapter.js';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),require=createRequire(import.meta.url);
export const P14_MODES=['parallel','lost_ack','native_lost_ack','in_flight_cancel','late_cancel','pre_dispatch_cancel','known_rejection','controller_crash'] as const;
export type P14Mode=typeof P14_MODES[number];
const source:GatewayCredentialSource={kind:'dsh-reference',path:join(homedir(),'.dsh','.credentials.yaml')};
const ensure=(v:unknown,c:string)=>{if(!v)throw Object.assign(new Error(c),{code:c});};
const save=(d:string,n:string,v:unknown)=>writeFileSync(join(d,n),JSON.stringify(v,null,2)+'\n',{mode:0o600});
export function p14BuildHash(){const rows:string[][]=[];const visit=(dir:string)=>{for(const e of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const p=join(dir,e.name);if(e.isDirectory())visit(p);else{ensure(e.isFile()&&!e.isSymbolicLink(),'P14_UNSAFE_BUILD');rows.push([p.slice(root.length+1),createHash('sha256').update(readFileSync(p)).digest('hex')]);}}};visit(join(root,'dist'));return gatewayHash(rows);}
export async function p14Modules(){const load=(n:string)=>import(pathToFileURL(join(root,'dist/server/server/orchestration',n+'.js')).href);const [s,r,g,p]=await Promise.all([load('store'),load('runtime'),load('gateway'),load('owned-process-recovery')]);return {Store:s.OrchestrationStore as typeof import('../src/server/orchestration/store.js').OrchestrationStore,Runtime:r.OrchestrationRuntime as typeof import('../src/server/orchestration/runtime.js').OrchestrationRuntime,factory:g.createGatewayAdapterFactory as typeof import('../src/server/orchestration/gateway.js').createGatewayAdapterFactory,group:p.processGroupExists as typeof import('../src/server/orchestration/owned-process-recovery.js').processGroupExists,inspect:p.inspectProcess as typeof import('../src/server/orchestration/owned-process-recovery.js').inspectProcess};}
function objective(mode:P14Mode){return `Gateway acceptance task. Choose delegated using plan_run and delegate exactly ${mode==='parallel'?'TWO independent analysis workers, each checking the arithmetic 17+25':'ONE analysis worker to calculate 17+25'} with substantive arithmetic evidence. You must independently verify the result and compute twice the sum yourself. Review exact submitted artifact IDs and then complete_run with report containing ONLY the JSON object {"workerValue":42,"mainValue":84} (no markdown/prose in report), and a concrete ownContribution describing your independent calculation. Worker provider is host-configured DeepSeek, text only, no tools/files. Do not create replacement tasks to bypass a failed/unknown execution. Yield waiting after dispatch; the host handles scheduling/recovery.`;}
export function p14ProcessAudits(dataDir:string,m:Awaited<ReturnType<typeof p14Modules>>){const rows:any[]=[];const visit=(d:string)=>{if(!existsSync(d))return;for(const e of readdirSync(d,{withFileTypes:true})){const p=join(d,e.name);if(e.isDirectory())visit(p);else if(e.name==='process-audit.json'){const v=JSON.parse(readFileSync(p,'utf8'));rows.push({identity:!!v.controller&&!!v.leader,absent:!m.group(v.pid),closed:!!v.exitObserved&&!!v.processGroupAbsent,controllerAbsent:m.inspect(v.controller?.pid).kind==='absent'});}}};visit(join(dataDir,'diagnostics'));return {count:rows.length,passed:rows.every(x=>x.identity&&x.absent&&(x.closed||x.controllerAbsent)),rows};}
async function execute(dataDir:string,codexBin:string,mode:P14Mode,child=false){
 const m=await p14Modules(),runtimeDir=join(dataDir,'runtime'),dbPath=join(runtimeDir,'orchestration.sqlite'),manifest=JSON.parse(readFileSync(join(dataDir,'manifest.private.json'),'utf8'));
 const store=new m.Store(dbPath);let runtime:InstanceType<typeof m.Runtime>|undefined,posts=existsSync(join(dataDir,'http-attempts.private.json'))?JSON.parse(readFileSync(join(dataDir,'http-attempts.private.json'),'utf8')):[];let reached=false;
 const checkpoint=(name:string)=>save(dataDir,name,{snapshot:store.snapshot(manifest.runId),requests:store.gatewayReceipts(manifest.runId)});
 const fetchCounted:typeof fetch=async(...args)=>{posts.push({at:Date.now(),method:'POST',origin:'https://api.deepseek.com',path:'/chat/completions'});save(dataDir,'http-attempts.private.json',posts);return fetch(...args);};
 const onStage=async(stage:GatewayFaultStage,r:GatewayReceipt)=>{
  if(reached)return;
  const match=mode==='lost_ack'&&stage==='after-save-response'||mode==='in_flight_cancel'&&stage==='headers-received'||mode==='late_cancel'&&stage==='before-save-response'||mode==='controller_crash'&&stage==='before-save-response';
  if(!match)return;reached=true;save(dataDir,'fault.private.json',{stage,receipt:r,at:Date.now()});
  if(mode==='controller_crash')Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
  if(mode==='lost_ack')throw Object.assign(Error('held ACK'),{code:'P14_INJECTED_ACK_LOSS'});
  store.requestUiCancel(manifest.runId,{requestId:randomUUID(),reason:'P14 genuine transport cancellation at '+stage});
  if(mode==='in_flight_cancel')await runtime!.requestCancellation(manifest.runId);
 };
 const factory=(faults=true)=>{
  const base=m.factory({dataDir:runtimeDir,dbPath,codexBin,store,credentialSource:source,deepseekFetch:fetchCounted,...(faults?{onGatewayStage:onStage}:{}),...(mode==='known_rejection'?{credentialForCommand:async(id:string)=>store.snapshot(manifest.runId).commands.find(c=>c.id===id)?.attempt===1?'p14-invalid-test-credential':readGatewayCredential(source)}:{})});
  const wrapped:typeof base=(command,lease,snapshot)=>{const a=base(command,lease,snapshot);if(!faults||mode!=='native_lost_ack'||command.role!=='main'||reached)return a;
   return new Proxy(a,{get(target,key){if(key==='runTurn')return async(...args:Parameters<typeof a.runTurn>)=>{const result=await target.runTurn(...args);reached=true;save(dataDir,'native-fault.private.json',{stage:'native-terminal-before-host-finish',result,at:Date.now()});throw Object.assign(Error('held native terminal ACK'),{code:'P14_NATIVE_ACK_LOSS'});};const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}});
  };return Object.assign(wrapped,{prepareRecovery:base.prepareRecovery});
 };
 async function drain(reconcileOnly=false,faults=true){runtime=new m.Runtime(store,factory(faults),{...(child?{leaseMs:5000}:{}),reconcileOnly});try{await runtime.drain(manifest.runId);}finally{await runtime.stop();runtime=undefined;}}
 let error:string|null=null,reconcileAddedNoCommands=false,noReplayVerified=false,unknownRetryRejected=false;
 try{
  if(mode==='pre_dispatch_cancel')store.requestUiCancel(manifest.runId,{requestId:randomUUID(),reason:'Cancel before any adapter submission'});
  await drain();checkpoint('after-first.private.json');
  if(mode==='lost_ack'||mode==='native_lost_ack'){
   const before=store.snapshot(manifest.runId),count=posts.length;await drain(true,false);reconcileAddedNoCommands=store.snapshot(manifest.runId).commands.length===before.commands.length;noReplayVerified=posts.length===count;checkpoint('after-reconcile.private.json');await drain(false,false);
  }
  if(mode==='known_rejection'){
   const failed=store.snapshot(manifest.runId).commands.find(c=>c.role==='worker'&&c.status==='failed');ensure(failed,'P14_REJECTION_NOT_KNOWN');store.requestUiRetry(manifest.runId,{requestId:randomUUID(),commandId:failed!.id,reason:'Explicit retry after genuine HTTP rejection using configured credential'});await drain(false,false);
  }
 }catch(e){error=safeErrorCode(e);}
 const snapshot=store.snapshot(manifest.runId),requests=store.gatewayReceipts(manifest.runId);save(dataDir,'snapshot.private.json',snapshot);save(dataDir,'requests.private.json',requests);save(dataDir,'measurements.private.json',store.measurements(manifest.runId));
 const oracle=snapshot.run.finalReport?(()=>{try{const r=JSON.parse(snapshot.run.finalReport!);return r?.workerValue===42&&r?.mainValue===84&&Object.keys(r).sort().join(',')==='mainValue,workerValue';}catch{return false;}})():null;
 const summary={mode,status:snapshot.run.status,error,blockedReason:snapshot.run.blockedReason,postAttempts:posts.length,reached,oracle,reconcileAddedNoCommands,noReplayVerified,unknownRetryRejected,commands:snapshot.commands.map(c=>({role:c.role,status:c.status,error:c.errorCode,attempt:c.attempt})),artifacts:snapshot.artifacts.length,requests:requests.map(r=>({state:r.state,httpStatus:r.httpStatus,model:r.model,observedModel:r.observedModel,responseId:r.responseId,usageObserved:!!r.usage,cancel:r.cancel})),identityUnchanged:manifest.buildSha256===p14BuildHash(),processAudits:p14ProcessAudits(runtimeDir,m)};
 save(dataDir,'summary.private.json',summary);store.close();return summary;
}
async function controllerCrash(dataDir:string,codexBin:string){
 const fd=openSync(join(dataDir,'controller.log'),'wx',0o600),script=fileURLToPath(import.meta.url),child=spawn(process.execPath,['--import',require.resolve('tsx'),script,'--controller-child','--data-dir',dataDir,'--codex',codexBin],{cwd:root,stdio:['ignore',fd,fd]});closeSync(fd);const exited=new Promise<void>(yes=>{child.once('exit',()=>yes());child.once('error',()=>yes());});let reached=false;
 try{const deadline=Date.now()+240000;while(Date.now()<deadline){if(existsSync(join(dataDir,'fault.private.json'))){reached=true;break;}if(child.exitCode!==null||child.signalCode!==null)break;await delay(250);}ensure(reached,'P14_CRASH_NOT_REACHED');child.kill('SIGKILL');await exited;}
 finally{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}}
 save(dataDir,'controller-kill.private.json',{pid:child.pid,signal:'SIGKILL',reached});await delay(6000);
 const m=await p14Modules(),runtimeDir=join(dataDir,'runtime'),dbPath=join(runtimeDir,'orchestration.sqlite'),manifest=JSON.parse(readFileSync(join(dataDir,'manifest.private.json'),'utf8')),store=new m.Store(dbPath),before=store.snapshot(manifest.runId),posts=JSON.parse(readFileSync(join(dataDir,'http-attempts.private.json'),'utf8'));let extraPosts=0,unknownRetryRejected=false;
 const target=before.commands.find(c=>c.role==='worker')!;try{store.requestUiRetry(manifest.runId,{requestId:randomUUID(),commandId:target.id,reason:'Verify unknown is not replayable'});}catch(e){unknownRetryRejected=safeErrorCode(e)==='RECONCILIATION_REQUIRED';}
 const factory=m.factory({dataDir:runtimeDir,dbPath,codexBin,store,credentialSource:source,deepseekFetch:async(...args)=>{extraPosts++;return fetch(...args);}}),runtime=new m.Runtime(store,factory,{reconcileOnly:true});try{await runtime.drain(manifest.runId);}finally{await runtime.stop();}
 const snapshot=store.snapshot(manifest.runId),requests=store.gatewayReceipts(manifest.runId);save(dataDir,'snapshot.private.json',snapshot);save(dataDir,'requests.private.json',requests);save(dataDir,'measurements.private.json',store.measurements(manifest.runId));
 const summary={mode:'controller_crash',status:snapshot.run.status,blockedReason:snapshot.run.blockedReason,oracle:null,postAttempts:posts.length,reached,unknownRetryRejected,reconcileAddedNoCommands:snapshot.commands.length===before.commands.length,noReplayVerified:extraPosts===0,commands:snapshot.commands.map(c=>({role:c.role,status:c.status,error:c.errorCode,attempt:c.attempt})),artifacts:snapshot.artifacts.length,requests:requests.map(r=>({state:r.state,responseId:r.responseId,httpStatus:r.httpStatus})),identityUnchanged:manifest.buildSha256===p14BuildHash(),processAudits:p14ProcessAudits(runtimeDir,m)};save(dataDir,'summary.private.json',summary);store.close();return summary;
}
export async function runP14(dataDir:string,codexBin:string,model:string,mode:P14Mode){
 safeCodeDirectory(dataDir);ensure(!existsSync(dataDir)&&P14_MODES.includes(mode),'P14_FRESH_DIRECTORY_REQUIRED');ensure(await readGatewayCredential(source),'P14_CREDENTIAL_UNAVAILABLE');
 mkdirSync(dataDir,{recursive:true,mode:0o700});mkdirSync(join(dataDir,'runtime'),{mode:0o700});const m=await p14Modules(),store=new m.Store(join(dataDir,'runtime/orchestration.sqlite'));
 const contract=defaultGatewayContract(),run=store.createRun({objective:objective(mode),coordinationPolicy:'adaptive-v1',gatewayContract:contract,limits:{maxTasks:mode==='parallel'?2:1,maxAttempts:2,maxMainTurns:6,maxParallelWorkers:2},executionContract:{version:2,experimentId:'p14-gateway',trialId:mode,requiredMode:'delegated',model,effort:'low',maxSubmissions:12}});store.close();
 save(dataDir,'manifest.private.json',{version:1,mode,runId:run.id,contract,cards:providerRegistry.list(),model,buildSha256:p14BuildHash(),binarySha256:createHash('sha256').update(readFileSync(codexBin)).digest('hex'),runnerSha256:createHash('sha256').update(readFileSync(fileURLToPath(import.meta.url))).digest('hex'),node:process.version});
 return mode==='controller_crash'?controllerCrash(dataDir,codexBin):execute(dataDir,codexBin,mode);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const a=process.argv.slice(2),get=(k:string)=>a[a.indexOf(k)+1];
 if(a.includes('--controller-child'))await execute(get('--data-dir'),get('--codex'),'controller_crash',true);
 else{ensure(a.includes('--live')&&a.includes('--data-dir')&&a.includes('--codex')&&a.includes('--model')&&a.includes('--mode'),'P14_EXPLICIT_ARGUMENTS_REQUIRED');runP14(get('--data-dir'),get('--codex'),get('--model'),get('--mode') as P14Mode).then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(safeErrorCode(e));process.exitCode=1;});}
}
