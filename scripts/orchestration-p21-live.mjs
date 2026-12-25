/** Real paired task through the existing HTTP API on the normal host.
 * Every response/failure is retained. No response mutations or runtime hooks. */
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync,writeFileSync,readdirSync,existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {P21_GOAL} from './orchestration-p21-fixture.mjs';
import {startP21Host,stopP21Host} from './orchestration-p21-host.mjs';
const root=resolve(fileURLToPath(new URL('..',import.meta.url))),d=join(root,'.local/p21-live');
const save=(n,v)=>writeFileSync(join(d,n),JSON.stringify(v,null,2)+'\n',{mode:0o600});
const load=n=>JSON.parse(readFileSync(join(d,n),'utf8'));
const ensure=(v,c)=>{if(!v)throw Error(c);};
const hash=v=>createHash('sha256').update(typeof v==='string'||Buffer.isBuffer(v)?v:JSON.stringify(v)).digest('hex');
const state=load('host.private.json'),base=state.url,product=join(state.dataDir,'code-tasks');
let token;const rows=existsSync(join(d,'http.private.json'))?load('http.private.json'):[];
async function connect(){token=(await(await fetch(base+'/api/bootstrap')).json()).csrfToken;ensure(token,'P21_TOKEN_REQUIRED');}
async function call(path,body,allow=false){
 const r=await fetch(base+'/api/orchestration/code'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-Butler-Token':token},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(30000)});
 const value=await r.json();rows.push({path,body,status:r.status,value,at:Date.now()});save('http.private.json',rows);
 ensure(allow||r.ok,'P21_HTTP_'+r.status+'_'+(value.code??''));return value;
}
async function settled(id){const deadline=Date.now()+900000;let previous;for(;;){const detail=await call('/jobs/'+id);const signature=JSON.stringify([detail.active,detail.status,detail.commands]);if(signature!==previous){console.log(JSON.stringify({id,status:detail.status,active:detail.active,commands:detail.commands.map(c=>[c.role,c.status,c.attempt])}));previous=signature;}if(!detail.active)return detail;ensure(Date.now()<deadline,'P21_DEADLINE');await delay(10000);}}
async function collect(id){
 const detail=await call('/jobs/'+id),sessionDir=join(product,'sessions',id),identity=JSON.parse(readFileSync(join(sessionDir,'code-session.json'),'utf8'));
 const {OrchestrationStore}=await import('../dist/server/server/orchestration/store.js');
 const {processGroupExists,inspectProcess}=await import('../dist/server/server/orchestration/owned-process-recovery.js');
 const store=new OrchestrationStore(join(sessionDir,'orchestration.sqlite'));
 try{
  const audits=[];function visit(p){if(!existsSync(p))return;for(const entry of readdirSync(p,{withFileTypes:true})){const f=join(p,entry.name);if(entry.isDirectory())visit(f);else if(entry.name==='process-audit.json'){const a=JSON.parse(readFileSync(f,'utf8'));audits.push({path:f,identity:!!a.leader&&!!a.controller,absent:!processGroupExists(a.pid),closed:!!a.exitObserved&&!!a.processGroupAbsent,controllerAbsent:inspectProcess(a.controller?.pid).kind==='absent'});}}}visit(join(sessionDir,'diagnostics'));
  const result={detail,snapshot:store.snapshot(identity.runId),records:store.codeRecords(identity.runId),reviews:store.codeReviews(identity.runId),requests:store.gatewayReceipts(identity.runId),measurements:store.measurements(identity.runId),audits};save(`job-${id}.private.json`,result);return result;
 }finally{store.close();}
}
async function create(mode,profileId){
 const objective=P21_GOAL+(mode==='direct'?' Choose direct, personally implement BOTH production modules; create NO worker tasks.':' Choose delegated, dispatch the declared download worker in the FIRST turn, personally fix shared/remote-file-links.ts, then inspect, assess, integrate and finalize.');
 const preview=await call('/previews',{requestId:randomUUID(),profileId:profileId??'p21-remote-filename-'+(mode==='direct'?'direct':'team'),objective});
 const request={requestId:randomUUID(),previewId:preview.id,contractHash:preview.contractHash},detail=await call('/jobs',request);
 ensure(detail.commands.length===0&&!detail.active,'P21_CREATE_AUTO_EXECUTED');save(`${mode}-created.private.json`,{request,detail});return detail.id;
}
async function execute(mode,id){
 const began=Date.now();let detail,error;
 try{
  await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'execute'});detail=await settled(id);
  save(`${mode}-first-settled.private.json`,detail);
  // No hidden reruns. Retain each terminal failure and at most two explicit host retries.
  for(let attempt=0;attempt<2&&detail.status!=='completed';attempt++){
   if(detail.commands.some(c=>['unknown','dispatching','acked'].includes(c.status)))break;
   const failed=detail.commands.filter(c=>c.retryable);if(!failed.length||detail.status==='cancelled')break;
   for(const c of failed)await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'retry',commandId:c.id,reason:'Explicit P21 host retry after confirmed terminal failure. Preserve all earlier attempts and use exact output fields implementation,validation.'});
   await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'execute'});detail=await settled(id);save(`${mode}-retry-${attempt}.private.json`,detail);
  }
  const finished=Date.now();ensure(detail.status==='completed'&&detail.final?.verified,'P21_NOT_COMPLETED');
  ensure(mode==='direct'?detail.tasks.length===0:detail.tasks.length===1&&detail.tasks[0].status==='accepted','P21_STRATEGY_MISMATCH');
  const tests=spawnSync(process.execPath,['--test','--experimental-test-isolation=none',...detail.preview.contract.testFiles],{cwd:join(product,'workspaces',id,'workspaces/main'),encoding:'utf8',timeout:30000});save(`${mode}-independent-tests.private.json`,tests);ensure(tests.status===0,'P21_FINAL_TESTS_FAILED');
  // Operator acceptance is deliberately separate and follows independent source/network review.
  save(`${mode}-run.private.json`,{id,began,finished,wallMs:finished-began,testsPassed:true,status:detail.status});
 }catch(e){error={message:e.message,stack:e.stack,at:Date.now()};save(`${mode}-error.private.json`,error);}
 finally{await collect(id);}
 if(error)throw Error(error.message);return detail;
}
async function restartAndCheck(signal,ids){
 const before=await Promise.all(ids.map(collect)),catalog=await call('/capabilities');
 const restartId=Date.now();save(`restart-${restartId}-before.private.json`,{signal,before,catalog});
 await stopP21Host(signal);
 // Completed/unstarted sessions hold no leases. Do not restart during a live request in this experiment.
 const host=await startP21Host({port:state.port,enabled:true,codexBin:process.env.P21_CODEX,credentialFile:process.env.P21_CREDENTIAL_FILE});await connect();
 const after=await Promise.all(ids.map(collect)),afterCatalog=await call('/capabilities');
 save(`restart-${restartId}-after.private.json`,{host,after,catalog:afterCatalog});
 ensure(hash(catalog)===hash(afterCatalog),'P21_CATALOG_DRIFT');
 const proofs=before.map((b,i)=>{const a=after[i];const same=hash({detail:b.detail,records:b.records,reviews:b.reviews,requests:b.requests,snapshot:b.snapshot})===hash({detail:a.detail,records:a.records,reviews:a.reviews,requests:a.requests,snapshot:a.snapshot});ensure(same,'P21_RESTART_RECORD_DRIFT');return {id:b.detail.id,same,commands:b.detail.commands.length,requests:b.requests.length,reviews:b.reviews.length,activeAfter:a.detail.active};});
 save(`restart-${Date.now()}.private.json`,{signal,host,proofs,catalogPreserved:true});return proofs;
}
await connect();
try{
 const action=process.argv[2];
 if(action==='pair'){
  ensure(!existsSync(join(d,'pair.private.json')),'P21_PAIR_ALREADY_EXISTS');
  const manifest=load('task/manifest.json'),binary=process.env.P21_CODEX;ensure(binary&&process.env.P21_CREDENTIAL_FILE,'P21_RUNTIME_REFS_REQUIRED');
  const direct=await create('direct'),delegated=await create('delegated');
  save('pair.private.json',{direct,delegated,manifest,binarySha256:hash(readFileSync(binary)),runnerSha256:hash(readFileSync(fileURLToPath(import.meta.url))),build:load('host.private.json').health,node:process.version});
  await execute('direct',direct);
  // True SIGKILL of our normal host, with one completed and one queued task.
  await restartAndCheck('SIGKILL',[direct,delegated]);
  const replay=await call('/jobs',load('delegated-created.private.json').request);ensure(replay.id===delegated&&replay.commands.length===0,'P21_CREATE_REPLAY_DRIFT');
  await execute('delegated',delegated);
 }else if(action==='team-corrected'){
  ensure(!existsSync(join(d,'comparison.private.json')),'P21_CORRECTED_COMPARISON_ALREADY_EXISTS');
  const p=load('pair.private.json'),id=await create('delegated','p21-remote-filename-team-v2');
  save('comparison.private.json',{direct:p.direct,delegated:id,pilot:p.delegated,reason:'Require ALL contract tests in main slot after integration; retain original pilot. Same source baseline, goal, model and Worker scope.'});
  await execute('delegated-v2',id);
 }else if(action==='restart'){
  const p=load(existsSync(join(d,'comparison.private.json'))?'comparison.private.json':'pair.private.json');await restartAndCheck('SIGTERM',[p.direct,p.delegated,...(p.pilot?[p.pilot]:[])]);
 }else if(action==='collect'){
  const p=load('pair.private.json');await collect(p.direct);await collect(p.delegated);
 }else throw Error('Usage: pair | restart | collect');
}catch(e){save(`runner-error-${Date.now()}.private.json`,{message:e.message,stack:e.stack});throw e;}
