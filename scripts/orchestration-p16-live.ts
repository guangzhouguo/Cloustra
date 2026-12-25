/** Real production HTTP boundary, optional Chrome actions and host-only fault seams. */
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {spawn,spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {chmodSync,closeSync,existsSync,mkdirSync,openSync,readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {startOrchestrationPreview} from './orchestration-ui-preview.ts';
import {createP16Repository,P16_GOAL} from './orchestration-p16-fixture.ts';
import {p14BuildHash,p14Modules,p14ProcessAudits} from './orchestration-p14-live.ts';
import {codeHash} from '../src/server/orchestration/code-contract.js';
import type {CodeProductService,CodeProfile} from '../src/server/orchestration/code-product.js';
import type {CodeProductDetail} from '../src/shared/code-product.js';
const root=resolve(fileURLToPath(new URL('..',import.meta.url))),require=createRequire(import.meta.url);
const credentialSource={kind:'dsh-reference' as const,path:join(homedir(),'.dsh','.credentials.yaml')};
export const P16_MODES=['normal','direct','create_ack_loss','proposal_ack_loss','write_ack_loss','test_ack_loss','cancel_after_write','controller_crash','unknown_response'] as const;
type Mode=typeof P16_MODES[number];
const save=(d:string,n:string,v:unknown)=>writeFileSync(join(d,n),JSON.stringify(v,null,2)+'\n',{mode:0o600});
const load=(d:string,n:string)=>JSON.parse(readFileSync(join(d,n),'utf8'));
const ensure=(v:unknown,c:string)=>{if(!v)throw Object.assign(Error(c),{code:c});};
function sourceHash(profiles:CodeProfile[]){return codeHash(profiles[0].readFiles.map(p=>[p,codeHash(readFileSync(join(profiles[0].sourceRepo,p)))]));}
async function modules(){const m=await p14Modules();const p=await import(pathToFileURL(join(root,'dist/server/server/orchestration/code-product.js')).href);return {...m,Product:p.CodeProductService as typeof CodeProductService};}
async function open(d:string,codexBin:string,model:string,mode:Mode){
 const m=await modules(),profiles:CodeProfile[]=load(d,'manifest.private.json').profiles;
 let product:CodeProductService;const posts:any[]=existsSync(join(d,'posts.private.json'))?load(d,'posts.private.json'):[];
 product=new m.Product({dataDir:join(d,'product'),codexBin,model,profiles,gateway:{workerModel:'deepseek-flash',credentialSource},sessionOptions:(jobId,dataDir)=>({adapterFactory:store=>{
  const marker=join(dataDir,'fault.private.json');
  const fault=['write_ack_loss','cancel_after_write','controller_crash'].includes(mode)?{marker,operation:'write' as const,role:'worker' as const,action:mode==='controller_crash'?'hold' as const:'throw' as const}:mode==='test_ack_loss'?{marker,operation:'test' as const,role:'worker' as const,action:'throw' as const}:undefined;
  return m.factory({dataDir,dbPath:join(dataDir,'orchestration.sqlite'),codexBin,store,credentialSource,...(fault?{codeFaultInjection:fault}:{}),deepseekFetch:async(...args)=>{const body=JSON.parse(String(args[1]?.body));const input=JSON.parse(body.messages[0].content.split('Host snapshot JSON:\n')[1].split('\nReturn ONLY')[0]);posts.push({at:Date.now(),commandInputSha256:input.commandInputSha256});save(d,'posts.private.json',posts);return fetch(...args);},onGatewayStage:async(stage,r)=>{
   if(existsSync(join(d,'gateway-fault.private.json')))return;
   if(mode==='proposal_ack_loss'&&stage==='after-save-response'){save(d,'gateway-fault.private.json',{stage,commandId:r.commandId});throw Object.assign(Error('Host lost ACK'),{code:'P16_PROPOSAL_ACK_LOSS'});}
   if(mode==='unknown_response'&&stage==='before-save-response'){save(d,'gateway-fault.private.json',{stage,commandId:r.commandId});Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);}
  }});
 }})});
 const preview=await startOrchestrationPreview({projectRoot:root,dataDir:join(d,'preview'),codeProduct:product});
 const httpRows:any[]=existsSync(join(d,'http.private.json'))?load(d,'http.private.json'):[];
 let token:string;try{const bootstrap=await (await fetch(preview.url+'/api/bootstrap')).json() as any;token=bootstrap.csrfToken;ensure(typeof token==='string','P16_CSRF_TOKEN_REQUIRED');}catch(e){await preview.close();throw e;}
 async function call(path:string,body?:unknown,allowFailure=false){const response=await fetch(preview.url+'/api/orchestration/code'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-butler-token':token},...(body?{body:JSON.stringify(body)}:{})});const value=await response.json();httpRows.push({at:Date.now(),path,method:body?'POST':'GET',status:response.status,...(body?{body}:{})});save(d,'http.private.json',httpRows);if(!allowFailure)ensure(response.ok,'P16_HTTP_'+response.status+'_'+(value as any).code);return value as any;}
 save(d,'server.private.json',{url:preview.url,pid:process.pid,buildSha256:p14BuildHash()});
 return {m,product,preview,call,posts};
}
async function waitSettled(h:Awaited<ReturnType<typeof open>>,id:string){const end=Date.now()+300000;for(;;){const v=await h.call('/jobs/'+id) as CodeProductDetail;if(!v.active)return v;ensure(Date.now()<end,'P16_RUN_DEADLINE');await delay(2000);}}
async function finish(h:Awaited<ReturnType<typeof open>>,d:string,id:string,mode:Mode){
 let detail=await waitSettled(h,id);save(d,'after-first.private.json',detail);
 for(let transition=0;transition<8;transition++){
  if(mode==='cancel_after_write'&&existsSync(join(d,'product/sessions',id,'fault.private.json'))&&detail.status!=='cancelled'){detail=await h.call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'cancel',reason:'Fault injection: cancel after actual host write, before receipt recovery'});}
  if(detail.commands.some(c=>['unknown','dispatching','acked'].includes(c.status))){
   const beforePosts=h.posts.length,beforeCommands=detail.commands.length;
   await h.call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'reconcile'});detail=await waitSettled(h,id);save(d,`reconcile-${transition}.private.json`,{detail,postsBefore:beforePosts,postsAfter:h.posts.length,commandsBefore:beforeCommands,commandsAfter:detail.commands.length});ensure(beforePosts===h.posts.length&&beforeCommands===detail.commands.length,'P16_RECONCILE_REPLAY');
  }
  save(d,`transition-${transition}.private.json`,detail);
  if(['completed','cancelled'].includes(detail.status)||detail.commands.some(c=>['unknown','dispatching','acked'].includes(c.status)))break;
  const failed=detail.commands.filter(c=>c.retryable);for(const c of failed)await h.call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'retry',commandId:c.id,reason:'Explicit terminal failure retry. Follow EXACT slot.requiredOutputFields; prior failed and unknown records must remain.'});
  detail=await h.call('/jobs/'+id);if(detail.status!=='running')break;
  await h.call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'execute'});detail=await waitSettled(h,id);
 }
 if(detail.status==='completed'&&process.argv.includes('--browser')){
  save(d,'final.private.json',detail);const q=spawnSync('python3',[join(root,'scripts/orchestration-p16-oracle.py'),d],{encoding:'utf8'});save(d,'oracle-before-ui-accept.private.json',{status:q.status,stdout:q.stdout,stderr:q.stderr});ensure(q.status===0,'P16_PRE_ACCEPT_ORACLE');save(d,'ready-for-browser-accept.private.json',{id,treeHash:detail.final!.treeHash});
  const deadline=Date.now()+300000;while(!detail.acceptance){ensure(Date.now()<deadline,'P16_BROWSER_ACCEPT_DEADLINE');await delay(2000);detail=await h.call('/jobs/'+id);}
 }
 if(detail.status==='completed'&&!process.argv.includes('--browser')){
  const accept={requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:detail.final!.digest,decision:'accept',reason:'Review exact host final tree and test receipts; independent oracle follows separately.'};
  detail=await h.call('/jobs/'+id+'/actions',accept);const replay=await h.call('/jobs/'+id+'/actions',accept);ensure(replay.acceptance.revision===1,'P16_ACCEPTANCE_REPLAY');
  const stale=await h.call('/jobs/'+id+'/actions',{...accept,requestId:randomUUID(),digest:'0'.repeat(64)},true);ensure(stale.code==='CODE_ACCEPTANCE_STALE','P16_STALE_ACCEPTANCE');
 }
 save(d,'final.private.json',detail);const store=new h.m.Store(join(d,'product/sessions',id,'orchestration.sqlite'));
 try{const snapshot=store.snapshot(load(join(d,'product/sessions',id),'code-session.json').runId);save(d,'snapshot.private.json',snapshot);save(d,'code-receipts.private.json',store.codeRecords(snapshot.run.id));save(d,'requests.private.json',store.gatewayReceipts(snapshot.run.id));save(d,'measurements.private.json',store.measurements(snapshot.run.id));}finally{store.close();}
 return detail;
}
async function initialize(h:Awaited<ReturnType<typeof open>>,d:string,mode:Mode){
 if(process.argv.includes('--browser')){const end=Date.now()+300000;for(;;){const jobs=h.product.list();if(jobs.length){const job=h.product.detail(jobs[0].id);if(job.active||job.commands.length){save(d,'job.private.json',{id:job.id});save(d,'browser-origin.private.json',{jobId:job.id,requestCount:JSON.parse(readFileSync(join(d,'product/sessions',job.id,'code-session.json'),'utf8')).version});return job.id;}}ensure(Date.now()<end,'P16_BROWSER_CREATE_DEADLINE');await delay(2000);}}
 const objective=P16_GOAL+(mode==='direct'?' Choose direct strategy, implement all three files personally and create no workers.':' Choose delegated strategy and dispatch EVERY declared worker slot in the FIRST turn, while personally implementing your main slot.');
 const p=await h.call('/previews',{requestId:randomUUID(),profileId:mode==='direct'?'catalog-direct':'catalog-team',objective}),request={requestId:randomUUID(),previewId:p.id,contractHash:p.contractHash};save(d,'create-request.private.json',request);
 const job=await h.call('/jobs',request);ensure(job.commands.length===0,'P16_CREATION_STARTED_MODEL');
 if(mode==='create_ack_loss'){const replay=await h.call('/jobs',request);ensure(job.id===replay.id&&(await h.call('/jobs')).jobs.length===1,'P16_DUPLICATE_CREATE');save(d,'creation-ack.private.json',{responseDeliberatelyDiscarded:true,replayedJobId:replay.id});}
 if(['write_ack_loss','test_ack_loss','cancel_after_write','controller_crash'].includes(mode))writeFileSync(join(d,'product/sessions',job.id,'fault.private.json.armed'),'Host-only P16 fault',{mode:0o600,flag:'wx'});
 save(d,'job.private.json',{id:job.id});await h.call('/jobs/'+job.id+'/actions',{requestId:randomUUID(),action:'execute'});return job.id;
}
async function child(d:string,codexBin:string,model:string,mode:Mode){const h=await open(d,codexBin,model,mode);const id=await initialize(h,d,mode);await waitSettled(h,id);await h.preview.close();}
export async function runP16(d:string,codexBin:string,model:string,mode:Mode,repository:string){
 ensure(P16_MODES.includes(mode)&&!existsSync(d),'P16_FRESH_CASE_REQUIRED');mkdirSync(d,{recursive:true,mode:0o700});
 let fixture:any;if(!existsSync(repository)){const f=createP16Repository(repository);writeFileSync(join(repository,'profiles.private.json'),JSON.stringify({profiles:f.profiles,baseline:f.baseline,source:f.source})+'\n',{mode:0o600});fixture=f;}else fixture=JSON.parse(readFileSync(join(repository,'profiles.private.json'),'utf8'));
 if(!['normal','direct'].includes(mode)){fixture=structuredClone(fixture);const team=fixture.profiles[0];team.main.writeFiles.push('src/links.mjs');team.main.goal=P16_GOAL+' Personally implement BOTH src/catalog.mjs and src/links.mjs. Delegate only the declared pagination slot.';delete team.workers.links;}
 const manifest={mode,model,profiles:fixture.profiles,baseline:fixture.baseline,sourceSha256:sourceHash(fixture.profiles),buildSha256:p14BuildHash(),binarySha256:codeHash(readFileSync(codexBin)),runnerSha256:codeHash(readFileSync(fileURLToPath(import.meta.url))),fixtureSha256:codeHash(readFileSync(join(root,'scripts/orchestration-p16-fixture.ts')))};save(d,'manifest.private.json',manifest);writeFileSync(join(d,'runner.source.ts'),readFileSync(fileURLToPath(import.meta.url)),{mode:0o600});
 const baseline=spawnSync(process.execPath,['--test',...fixture.profiles[0].testFiles],{cwd:fixture.source,encoding:'utf8'});save(d,'baseline-tests.private.json',{status:baseline.status,stdout:baseline.stdout,stderr:baseline.stderr});ensure(baseline.status!==0,'P16_BASELINE_MUST_FAIL');
 let h:Awaited<ReturnType<typeof open>>|undefined;
 try{
  if(['controller_crash','unknown_response'].includes(mode)){
   const fd=openSync(join(d,'controller.log'),'wx',0o600),c=spawn(process.execPath,['--import',require.resolve('tsx'),fileURLToPath(import.meta.url),'--child','--data-dir',d,'--codex',codexBin,'--model',model,'--mode',mode],{cwd:root,stdio:['ignore',fd,fd]});closeSync(fd);const exited=new Promise<void>(yes=>{c.once('exit',()=>yes());c.once('error',()=>yes());});let marker=false;
   try{const deadline=Date.now()+300000;while(Date.now()<deadline){if(mode==='unknown_response'?existsSync(join(d,'gateway-fault.private.json')):existsSync(join(d,'job.private.json'))&&existsSync(join(d,'product/sessions',load(d,'job.private.json').id,'fault.private.json'))){marker=true;break;}if(c.exitCode!==null||c.signalCode!==null)break;await delay(1000);}ensure(marker,'P16_CRASH_POINT_NOT_REACHED');c.kill('SIGKILL');await exited;}finally{if(c.exitCode===null&&c.signalCode===null){c.kill('SIGKILL');await exited;}}
   save(d,'controller-kill.private.json',{pid:c.pid,signal:'SIGKILL',marker});await delay(31000);h=await open(d,codexBin,model,mode);const id=load(d,'job.private.json').id;const recovered=h.product.detail(id);ensure(!recovered.active,'P16_RESTART_AUTOEXECUTED');save(d,'after-restart.private.json',recovered);await finish(h,d,id,mode);
  }else{h=await open(d,codexBin,model,mode);const id=await initialize(h,d,mode);await finish(h,d,id,mode);}
 }finally{await h?.preview.close();}
 const final=load(d,'final.private.json'),id=final.id,m=await modules(),audits=p14ProcessAudits(join(d,'product/sessions',id),m);ensure(audits.passed,'P16_PROCESS_CLEANUP');
 let oracle:any=null;if(final.status==='completed'){const p=spawnSync('python3',[join(root,'scripts/orchestration-p16-oracle.py'),d],{encoding:'utf8'});save(d,'oracle-execution.private.json',{status:p.status,stdout:p.stdout,stderr:p.stderr});oracle=existsSync(join(d,'independent-oracle.private.json'))?load(d,'independent-oracle.private.json'):null;ensure(p.status===0,'P16_INDEPENDENT_ORACLE_FAILED');}
 const summary={mode,status:final.status,acceptedTasks:final.tasks.filter((t:any)=>t.status==='accepted').length,commands:final.commands.length,posts:existsSync(join(d,'posts.private.json'))?load(d,'posts.private.json').length:0,oracle:oracle?{passed:oracle.passed,caseCount:oracle.caseCount}:null,processAudits:audits,sourceUnchanged:sourceHash(fixture.profiles)===manifest.sourceSha256,buildUnchanged:p14BuildHash()===manifest.buildSha256,reached:['normal','direct','create_ack_loss'].includes(mode)||existsSync(join(d,'gateway-fault.private.json'))||existsSync(join(d,'product/sessions',id,'fault.private.json'))};save(d,'summary.private.json',summary);return summary;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){const args=process.argv.slice(2),get=(n:string)=>args[args.indexOf(n)+1];const d=resolve(get('--data-dir')),bin=get('--codex'),model=get('--model'),mode=get('--mode') as Mode;const run=args.includes('--child')?child(d,bin,model,mode):(ensure(args.includes('--live')&&args.includes('--repository'),'P16_EXPLICIT_LIVE_REQUIRED'),runP16(d,bin,model,mode,resolve(get('--repository'))));run.then(r=>{if(r)console.log(JSON.stringify(r));}).catch(e=>{if(existsSync(d))save(d,'harness-error.private.json',{name:e.name,code:e.code??null,message:e.message,stack:e.stack});console.error(e.code??'P16_FAILED');process.exitCode=1;});}
