/** Explicit opt-in, private, retained real code workflow. No normal host changes. */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { safeErrorCode } from '../src/server/orchestration/runtime.js';
import { codeHash, safeCodeDirectory } from '../src/server/orchestration/code-contract.js';
import { createP13CodeFixture, P13_OBJECTIVE } from './orchestration-p13-fixture.ts';
import type { CodeFaultInjection } from '../src/server/orchestration/code-fault.js';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),require=createRequire(import.meta.url);
export const P13_MODES=['normal','write_ack_loss','integrate_ack_loss','test_ack_loss','controller_crash'] as const;
export type P13Mode=typeof P13_MODES[number];
const ensure=(value:unknown,code:string)=>{if(!value)throw Object.assign(new Error(code),{code});};
const save=(dir:string,name:string,value:unknown)=>writeFileSync(join(dir,name),JSON.stringify(value,null,2)+'\n',{mode:0o600});
export function p13BuildHash(){
 const hashes:string[][]=[];
 const visit=(dir:string)=>{for(const e of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){const p=join(dir,e.name);if(e.isDirectory())visit(p);else{ensure(e.isFile()&&!e.isSymbolicLink(),'P13_UNSAFE_BUILD');hashes.push([p.slice(root.length+1),codeHash(readFileSync(p))]);}}};
 visit(join(root,'dist'));return codeHash(hashes);
}
export async function modules(){
 const load=(name:string)=>import(pathToFileURL(join(root,'dist/server/server/orchestration',name+'.js')).href);
 const [s,o,r,w,p]=await Promise.all([load('store'),load('owned-runtime'),load('runtime'),load('code-workspace'),load('owned-process-recovery')]);
 return {Store:s.OrchestrationStore as typeof import('../src/server/orchestration/store.js').OrchestrationStore,factory:o.createOwnedAdapterFactory as typeof import('../src/server/orchestration/owned-runtime.js').createOwnedAdapterFactory,Runtime:r.OrchestrationRuntime as typeof import('../src/server/orchestration/runtime.js').OrchestrationRuntime,prepare:w.prepareCodeRepository as typeof import('../src/server/orchestration/code-workspace.js').prepareCodeRepository,inspect:p.inspectProcess as typeof import('../src/server/orchestration/owned-process-recovery.js').inspectProcess,group:p.processGroupExists as typeof import('../src/server/orchestration/owned-process-recovery.js').processGroupExists};
}
async function controllerChild(dataDir:string,codexBin:string){
 const m=await modules(),runtimeDir=join(dataDir,'runtime'),dbPath=join(runtimeDir,'orchestration.sqlite'),manifest=JSON.parse(readFileSync(join(dataDir,'manifest.private.json'),'utf8'));
 const store=new m.Store(dbPath),factory=m.factory({dataDir:runtimeDir,dbPath,codexBin,adapterOptions:{turnTimeoutMs:240000},codeFaultInjection:{marker:join(runtimeDir,'fault.private.json'),operation:'write',role:'worker',action:'hold'}});
 save(dataDir,'controller.private.json',{pid:process.pid,identity:m.inspect(process.pid)});
 const runtime=new m.Runtime(store,factory,{leaseMs:5000});try{await runtime.drain(manifest.runId);}finally{await runtime.stop();store.close();}
}
async function killAtSideEffect(dataDir:string,codexBin:string){
 const fd=openSync(join(dataDir,'controller.log'),'wx',0o600),marker=join(dataDir,'runtime/fault.private.json');
 const child=spawn(process.execPath,['--import',require.resolve('tsx'),fileURLToPath(import.meta.url),'--controller-child','--data-dir',dataDir,'--codex',codexBin],{cwd:root,stdio:['ignore',fd,fd]});closeSync(fd);
 const exited=new Promise<void>(yes=>{child.once('exit',()=>yes());child.once('error',()=>yes());});let reached=false;
 try{const deadline=Date.now()+240000;while(Date.now()<deadline){if(existsSync(marker)){reached=true;break;}if(child.exitCode!==null||child.signalCode!==null)break;await delay(250);}ensure(reached,'P13_CRASH_POINT_NOT_REACHED');child.kill('SIGKILL');await exited;}
 finally{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}}
 const receipt=JSON.parse(readFileSync(marker,'utf8'));save(dataDir,'controller-kill.private.json',{pid:child.pid,reached,signal:'SIGKILL',receipt});await delay(6000);return receipt;
}
export function processAudits(dataDir:string,m:Awaited<ReturnType<typeof modules>>){
 const rows:any[]=[];const visit=(dir:string)=>{if(!existsSync(dir))return;for(const e of readdirSync(dir,{withFileTypes:true})){const p=join(dir,e.name);if(e.isDirectory())visit(p);else if(e.name==='process-audit.json'){const v=JSON.parse(readFileSync(p,'utf8'));rows.push({pid:v.pid,identity:!!v.controller&&!!v.leader,absent:!m.group(v.pid),closed:v.exitObserved&&v.processGroupAbsent,recovered:!!v.recovery?.processGroupAbsent,controllerAbsent:m.inspect(v.controller?.pid).kind==='absent'});}}};visit(join(dataDir,'diagnostics'));return {count:rows.length,passed:rows.length>0&&rows.every(r=>r.identity&&r.absent&&(r.closed||r.recovered||r.controllerAbsent)),rows};
}
export async function runP13Code(dataDir:string,codexBin:string,model:string,mode:P13Mode='normal'){
 safeCodeDirectory(dataDir);ensure(!existsSync(dataDir)&&isAbsolute(codexBin)&&P13_MODES.includes(mode),'P13_FRESH_ABSOLUTE_PATHS_REQUIRED');
 const m=await modules();mkdirSync(dataDir,{recursive:true,mode:0o700});const runtimeDir=join(dataDir,'runtime');mkdirSync(runtimeDir,{mode:0o700});
 const contract=createP13CodeFixture(dataDir);m.prepare(contract);
 const dbPath=join(runtimeDir,'orchestration.sqlite');let store=new m.Store(dbPath);
 const run=store.createRun({objective:P13_OBJECTIVE,coordinationPolicy:'adaptive-v1',codeContract:contract,limits:{maxTasks:2,maxAttempts:2,maxParallelWorkers:2,maxMainTurns:6},executionContract:{version:2,experimentId:'p13-code',trialId:mode,requiredMode:'delegated',model,effort:'low',maxSubmissions:12}});
 const manifest={version:1,mode,runId:run.id,contract,contractHash:codeHash(contract),binarySha256:createHash('sha256').update(readFileSync(codexBin)).digest('hex'),buildSha256:p13BuildHash(),model,node:process.version,runnerSha256:codeHash(readFileSync(fileURLToPath(import.meta.url))),fixtureSha256:codeHash(readFileSync(join(root,'scripts/orchestration-p13-fixture.ts')))};save(dataDir,'manifest.private.json',manifest);
 const marker=join(runtimeDir,'fault.private.json');
 if(mode!=='normal')writeFileSync(marker+'.armed','owned P13 fault',{mode:0o600,flag:'wx'});
 let fault:CodeFaultInjection|undefined;
 if(mode==='write_ack_loss')fault={marker,operation:'write',role:'worker',action:'throw'};
 if(mode==='integrate_ack_loss')fault={marker,operation:'integrate',role:'main',action:'throw'};
 if(mode==='test_ack_loss')fault={marker,operation:'test',role:'worker',action:'throw'};
 let error:string|null=null,unknownRetryRejected=false,recoveryCreatedNoCommands=false;
 try{
  if(mode==='controller_crash'){
   store.close();await killAtSideEffect(dataDir,codexBin);store=new m.Store(dbPath);
   const before=store.snapshot(run.id);save(dataDir,'before-recovery.private.json',{snapshot:before,receipts:store.codeRecords(run.id)});
   const target=before.commands.find(c=>c.id===JSON.parse(readFileSync(marker,'utf8')).scope.commandId)!;
   try{store.requestUiRetry(run.id,{requestId:'forbidden-before-reconciliation',commandId:target.id,reason:'Verify unknown retry rejected'});}catch(e){unknownRetryRejected=['RECONCILIATION_REQUIRED','LEASE_BUSY'].includes(safeErrorCode(e));}
   const factory=m.factory({dataDir:runtimeDir,dbPath,codexBin});const reconcile=new m.Runtime(store,factory,{reconcileOnly:true});try{await reconcile.drain(run.id);}finally{await reconcile.stop();}
   const after=store.snapshot(run.id);recoveryCreatedNoCommands=after.commands.length===before.commands.length;save(dataDir,'after-recovery.private.json',{snapshot:after,receipts:store.codeRecords(run.id),unknownRetryRejected,recoveryCreatedNoCommands});
   // A still-unknown native turn remains blocked. Never turn absence into proof
   // of nonexecution, forge a terminal, or replay a write/test to make a demo pass.
   if(after.commands.some(c=>['unknown','acked','dispatching'].includes(c.status)))return await finish('safe_unknown');
   for(const c of after.commands.filter(c=>c.status==='failed'&&!c.supersededBy))if(store.recovery(run.id)[c.id]?.retryable)store.requestUiRetry(run.id,{requestId:'confirmed-retry-'+c.id,commandId:c.id,reason:'Continue after confirmed terminal; reconcile durable file effects first'});
  }
  const factory=m.factory({dataDir:runtimeDir,dbPath,codexBin,adapterOptions:{turnTimeoutMs:180000},...(fault?{codeFaultInjection:fault}:{})}),runtime=new m.Runtime(store,factory);
  try{await runtime.drain(run.id);}finally{await runtime.stop();}
 }catch(e){error=safeErrorCode(e);}
 return await finish('settled');
 async function finish(outcome:string){
  const snapshot=store.snapshot(run.id),records=store.codeRecords(run.id);save(dataDir,'snapshot.private.json',snapshot);save(dataDir,'code-receipts.private.json',records);save(dataDir,'measurements.private.json',store.measurements(run.id));
  const audits=processAudits(runtimeDir,m),identityUnchanged=p13BuildHash()===manifest.buildSha256&&createHash('sha256').update(readFileSync(codexBin)).digest('hex')===manifest.binarySha256;
  const summary={mode,outcome,runId:run.id,status:snapshot.run.status,error,blockedReason:snapshot.run.blockedReason,commands:snapshot.commands.map(c=>({role:c.role,status:c.status,error:c.errorCode,taskId:c.taskId,attempt:c.attempt})),accepted:snapshot.tasks.filter(t=>t.status==='accepted').length,final:store.codeRecord(run.id,'final'),faultReached:mode==='normal'||existsSync(marker),unknownRetryRejected,recoveryCreatedNoCommands,identityUnchanged,processAudits:audits,manifestSha256:codeHash(manifest)};
  save(dataDir,'summary.private.json',summary);store.close();return summary;
 }
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const args=process.argv.slice(2),value=(flag:string)=>args[args.indexOf(flag)+1];
 if(args.includes('--controller-child'))await controllerChild(value('--data-dir'),value('--codex'));
 else{
  ensure(args.includes('--live')&&args.includes('--data-dir')&&args.includes('--codex')&&args.includes('--model'),'P13_EXPLICIT_ARGUMENTS_REQUIRED');
  runP13Code(value('--data-dir'),value('--codex'),value('--model'),args.includes('--fault')?value('--fault') as P13Mode:'normal').then(r=>{console.log(JSON.stringify(r));if(r.status!=='completed'&&r.outcome!=='safe_unknown')process.exitCode=1;}).catch(e=>{console.error(safeErrorCode(e));process.exitCode=1;});
 }
}
