/** Live HTTP/Codex/DeepSeek regression + declared host-only fault injection.
 * Mutation scenarios preserve original provider bytes and intentionally replace
 * ONLY the first proposal with a bounded bad patch, producing a real test failure.
 * They measure recovery behavior, not natural first-proposal model quality. */
import {randomUUID} from 'node:crypto';
import {spawn,spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {closeSync,existsSync,mkdirSync,openSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {startOrchestrationPreview} from './orchestration-ui-preview.ts';
import {createP19Repository,P19_GOAL} from './orchestration-p19-fixture.ts';
import {p14BuildHash,p14Modules,p14ProcessAudits} from './orchestration-p14-live.ts';
import {codeHash} from '../src/server/orchestration/code-contract.js';
import type {CodeProductService} from '../src/server/orchestration/code-product.js';
const root=resolve(fileURLToPath(new URL('..',import.meta.url))),args=process.argv.slice(2),get=(k:string)=>args[args.indexOf(k)+1];
const MODES=['proposal_ack_loss','round2_unknown_response','cancel_round2_request'] as const;
const ECONOMICS={version:1 as const,tokenLimit:3000000,maxRequests:16,elapsedMsLimit:900000,reserveTokens:{codex:300000,deepseek:24000},contextMode:'minimal' as const};
type Mode=typeof MODES[number]|'normal'|'feedback_mutation'|'round2_write_crash'|'round2_test_unknown'|'cancel_between_rounds';
const save=(d:string,n:string,v:unknown)=>writeFileSync(join(d,n),JSON.stringify(v,null,2)+'\n',{mode:0o600});
const load=(d:string,n:string)=>JSON.parse(readFileSync(join(d,n),'utf8'));
const ensure=(v:unknown,c:string)=>{if(!v)throw Object.assign(Error(c),{code:c});};
const credentialSource={kind:'dsh-reference' as const,path:join(homedir(),'.dsh','.credentials.yaml')};
async function serve(d:string,codexBin:string,model:string,port:number){
 const m=await p14Modules(),{CodeProductService}=await import(pathToFileURL(join(root,'dist/server/server/orchestration/code-product.js')).href) as typeof import('../src/server/orchestration/code-product.js');
 const product:CodeProductService=new CodeProductService({dataDir:join(d,'product'),codexBin,model,gateway:{workerModel:'deepseek-flash',credentialSource},sessionOptions:(jobId,dataDir)=>({adapterFactory:(store,economics)=>{
  const scenario=load(d,'assignments.private.json')[jobId] as Mode|undefined;
  const arm=join(dataDir,'fault.private.json'),dbPath=join(dataDir,'orchestration.sqlite');
  const fault=scenario==='round2_write_crash'?{marker:arm,operation:'write' as const,role:'worker' as const,action:'hold' as const}:scenario==='round2_test_unknown'?{marker:arm,operation:'test' as const,role:'worker' as const,action:'throw' as const}:undefined;
  return m.factory({dataDir,dbPath,codexBin,store,credentialSource,economics,...(fault?{codeFaultInjection:fault}:{}),deepseekFetch:async(...a)=>{
   const body=JSON.parse(String(a[1]?.body)),context=JSON.parse(body.messages[0].content.split('Frozen host context JSON:\n')[1].split('\nReturn ONLY')[0]);
   const rows=existsSync(join(d,'posts.private.json'))?load(d,'posts.private.json'):[];rows.push({jobId,round:context.round,contextHash:codeHash(context),at:Date.now()});save(d,'posts.private.json',rows);
   const response=await fetch(...a);
   if(scenario&&scenario!=='normal'&&context.round===1&&response.ok){
    const original=await response.text();save(dataDir,'round1-original-provider.private.json',{body:original,at:Date.now()});
    const data=JSON.parse(original),proposal={summary:'HOST FAULT INJECTION: intentionally wrong bounded planner proposal; original response retained separately.',files:[{path:'src/server/orchestration/catalog-plan.ts',beforeHash:context.files.find((f:any)=>f.path==='src/server/orchestration/catalog-plan.ts').contentHash,content:'export function planCatalogAppend(existing:unknown,incoming:unknown,capacity=256){return {insert:[],reused:[],total:0};}\n'}],output:{implementation:'Host-injected defective proposal to exercise real failed-test feedback.',validation:'Host must execute immutable declared tests; no model test claim.'}};
    data.choices[0].message.content=JSON.stringify(proposal);save(dataDir,'round1-mutated-provider.private.json',{injected:true,originalSha256:codeHash(original),body:data,at:Date.now()});
    return new Response(JSON.stringify(data),{status:response.status,headers:{'content-type':'application/json'}});
   }
   return response;
  },onGatewayStage:async(stage,r)=>{
   if(r.repairRound!==2||existsSync(join(dataDir,'gateway-fault.private.json')))return;
   if(scenario==='proposal_ack_loss'&&stage==='after-save-response'){save(dataDir,'gateway-fault.private.json',{stage,receipt:r});throw Error('P19 simulated round2 ACK loss');}
   if(scenario==='round2_unknown_response'&&stage==='before-save-response'){save(dataDir,'gateway-fault.private.json',{stage,observerOnlyReceipt:r,pid:process.pid});Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);}
   if(scenario==='cancel_round2_request'&&stage==='after-dispatch'){save(dataDir,'gateway-fault.private.json',{stage,requestId:r.requestId});await delay(1500);}
  },onCodeStage:async(stage,r)=>{
   if(stage!=='before-next-round'||r.repairRound!==1)return;
   if(fault&&!existsSync(arm)&&!existsSync(arm+'.armed'))writeFileSync(arm+'.armed','P19 round2-only host fault',{mode:0o600});
   if(scenario==='cancel_between_rounds'){store.requestUiCancel(load(dataDir,'code-session.json').runId,{requestId:randomUUID(),reason:'P19 cancel after known failed test, before next request'});save(dataDir,'between-round-cancel.private.json',{round:1,at:Date.now()});}
  }});
 }})});
 const preview=await startOrchestrationPreview({projectRoot:root,dataDir:join(d,'preview'),port,codeProduct:product});
 save(d,'server.private.json',{url:preview.url,pid:process.pid,buildSha256:p14BuildHash()});console.log(JSON.stringify({url:preview.url,pid:process.pid}));
 process.once('SIGTERM',()=>void preview.close());process.once('SIGINT',()=>void preview.close());
}
async function run(d:string,codexBin:string,model:string){
 ensure(!existsSync(d),'P19_FRESH_DIRECTORY_REQUIRED');mkdirSync(d,{recursive:true,mode:0o700});const profile=createP19Repository(join(d,'source'));save(d,'profiles.private.json',{version:1,profiles:[profile]});save(d,'assignments.private.json',{});save(d,'posts.private.json',[]);
 const buildSha256=p14BuildHash();save(d,'manifest.private.json',{version:1,profile,codexBin,model,workerModel:'deepseek-flash',binarySha256:codeHash(readFileSync(codexBin)),buildSha256,runnerSha256:codeHash(readFileSync(fileURLToPath(import.meta.url))),fixtureSha256:codeHash(readFileSync(new URL('./orchestration-p19-fixture.ts',import.meta.url))),node:process.version,baselineFailure:spawnSync(process.execPath,['--test',...profile.testFiles],{cwd:profile.sourceRepo,encoding:'utf8'}).status,mutationDisclaimer:'Except normal, host replaces first real response with declared bounded bad patch; original bytes retained. Not natural proposal quality.'});
 let child:ReturnType<typeof spawn>|undefined,base='',token='',port=0;
 async function start(){
  const fd=openSync(join(d,`server-${Date.now()}.log`),'wx',0o600);child=spawn(process.execPath,['--import','tsx',fileURLToPath(import.meta.url),'--serve','--data-dir',d,'--codex',codexBin,'--model',model,'--port',String(port)],{cwd:root,stdio:['ignore',fd,fd]});closeSync(fd);
  const deadline=Date.now()+20000;for(;;){try{const s=load(d,'server.private.json');if(s.pid===child.pid){base=s.url;port=Number(new URL(base).port);token=(await(await fetch(base+'/api/bootstrap')).json() as any).csrfToken;break;}}catch{}ensure(Date.now()<deadline&&child.exitCode===null,'P19_SERVER_START');await delay(500);}
 }
 await start();
 // Initialize an empty private catalog via the real service, then enroll without restart.
 const catalog=spawnSync(process.execPath,['--import','tsx','scripts/orchestration-catalog.ts','register','--data-dir',join(d,'product'),'--profiles',join(d,'profiles.private.json'),'--request-id',randomUUID()],{cwd:root,encoding:'utf8'});save(d,'registration.private.json',{status:catalog.status,stdout:catalog.stdout,stderr:catalog.stderr});ensure(catalog.status===0,'P19_ENROLLMENT');
 const http:any[]=[];async function call(path:string,body?:unknown,allow=false){const response=await fetch(base+'/api/orchestration/code'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-Butler-Token':token},...(body?{body:JSON.stringify(body)}:{})});const value:any=await response.json();http.push({at:Date.now(),path,status:response.status,...(body?{body}:{})});save(d,'http.private.json',http);if(!allow)ensure(response.ok,'P19_HTTP_'+response.status+'_'+value.code);return value;}
 async function settled(id:string){const end=Date.now()+300000;for(;;){const v=await call('/jobs/'+id);if(!v.active)return v;ensure(Date.now()<end,'P19_TASK_DEADLINE');await delay(2000);}}
 const summaries:any[]=[];for(const mode of MODES as readonly Mode[]){
  const preview=await call('/previews',{requestId:randomUUID(),profileId:profile.id,objective:P19_GOAL+` Scenario ${mode}.`,economics:ECONOMICS});const job=await call('/jobs',{requestId:randomUUID(),previewId:preview.id,contractHash:preview.contractHash});const id=job.id,sessionDir=join(d,'product/sessions',id);const assignments=load(d,'assignments.private.json');assignments[id]=mode;save(d,'assignments.private.json',assignments);save(d,`job-${mode}.private.json`,{id,mode});
  await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'execute'});
  if(['round2_write_crash','round2_unknown_response','cancel_round2_request'].includes(mode)){
   const marker=join(sessionDir,mode==='round2_write_crash'?'fault.private.json':'gateway-fault.private.json'),deadline=Date.now()+300000;
   for(;;){if(existsSync(marker))break;const v=await call('/jobs/'+id);if(!v.active)throw Error('P19_FAULT_NOT_REACHED_'+mode);ensure(Date.now()<deadline,'P19_FAULT_DEADLINE');await delay(2000);}
   if(mode==='cancel_round2_request')await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'cancel',reason:'P19 cancel genuine second request before response persistence'});
   else{
    const killed=child!.pid;child!.kill('SIGKILL');await new Promise<void>(yes=>child!.once('exit',()=>yes()));save(d,`kill-${mode}.private.json`,{pid:killed,signal:'SIGKILL',marker:load(sessionDir,mode==='round2_write_crash'?'fault.private.json':'gateway-fault.private.json')});
    // Runtime default lease 30s. Keep the parent responsive to user updates while it expires.
    await delay(31000);await start();const caps=await call('/capabilities');ensure(caps.profiles.some((p:any)=>p.id===profile.id),'P19_CATALOG_REOPEN');
   }
  }
  let detail=await settled(id);save(d,`${mode}-after-first.private.json`,detail);const countPosts=()=>load(d,'posts.private.json').filter((r:any)=>r.jobId===id).length;
  let reconciliation:any=null;
  if(detail.commands.some((c:any)=>['unknown','dispatching','acked'].includes(c.status))){
   const before=countPosts(),commands=detail.commands.length;
   const target=detail.commands.find((c:any)=>['unknown','dispatching','acked'].includes(c.status));const retryProbe=await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'retry',commandId:target.id,reason:'Verify unknown cannot be retried'},true);
   await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'reconcile'});detail=await settled(id);reconciliation={postsBefore:before,postsAfter:countPosts(),commandsBefore:commands,commandsAfter:detail.commands.length,unknownRetryRejected:['RECONCILIATION_REQUIRED','RUN_NOT_RUNNING'].includes(retryProbe.code),retryProbeCode:retryProbe.code};ensure(before===countPosts()&&commands===detail.commands.length,'P19_OFFLINE_REPLAY');
  }
  // Resume only already prepared main work or confirmed failures, never an unresolved request/test.
  for(let transition=0;transition<3&&!['completed','cancelled'].includes(detail.status)&&!detail.commands.some((c:any)=>['unknown','dispatching','acked'].includes(c.status));transition++){
   for(const c of detail.commands.filter((c:any)=>c.retryable))await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'retry',commandId:c.id,reason:'Explicit host retry after confirmed terminal result; preserve all old rounds'});
   detail=await call('/jobs/'+id);if(detail.status!=='running')break;await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'execute'});detail=await settled(id);
  }
  let oracle:any=null;if(detail.status==='completed'){
   const sourceRoot=join(d,'product/workspaces',id,'workspaces/main'),result=spawnSync(process.execPath,['--test',...profile.testFiles],{cwd:sourceRoot,encoding:'utf8',timeout:30000});oracle={exitCode:result.status,stdout:result.stdout,stderr:result.stderr};ensure(result.status===0,'P19_INDEPENDENT_REGRESSION_TESTS');
   detail=await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:detail.final.digest,decision:'accept',reason:'Codex main implemented canonical module, reviewed/integrated exact worker publication; host independently reran all frozen cross-file regression tests.'});
  }
  const m=await p14Modules(),store=new m.Store(join(sessionDir,'orchestration.sqlite')),runId=load(sessionDir,'code-session.json').runId;
  let snapshot:any,requests:any,records:any,measurements:any;try{snapshot=store.snapshot(runId);requests=store.gatewayReceipts(runId);records=store.codeRecords(runId);measurements=store.measurements(runId);}finally{store.close();}
  const economics=detail.economics;ensure(economics?.calls.length>0,'P23_ECONOMICS_REQUIRED');
  if(mode==='round2_unknown_response'||mode==='cancel_round2_request'){ensure(economics.totals.heldTokens>=ECONOMICS.reserveTokens.deepseek&&economics.totals.unknownRequests>=1,'P23_UNKNOWN_RESERVATION_REQUIRED');}
  if(mode==='proposal_ack_loss')ensure(economics.calls.filter((c:any)=>c.provider==='deepseek'&&c.state==='observed').length>=2,'P23_ACK_USAGE_RECONCILED');
  const evidence={detail,snapshot,requests,records,measurements,oracle,reconciliation,processAudits:p14ProcessAudits(sessionDir,m)};save(d,`${mode}-result.private.json`,evidence);
  summaries.push({mode,id,status:detail.status,posts:countPosts(),rounds:detail.repairRounds,final:detail.final,acceptance:detail.acceptance,oraclePassed:oracle?.exitCode===0,reconciliation,processAudits:evidence.processAudits});save(d,'summary.private.json',{buildSha256,server:load(d,'server.private.json'),summaries});console.log(JSON.stringify({mode,id,status:detail.status,posts:countPosts()}));
 }
 ensure(buildSha256===p14BuildHash(),'P19_BUILD_DRIFT');console.log(JSON.stringify({finished:true,url:base,summaries:summaries.map(s=>({mode:s.mode,status:s.status,posts:s.posts}))}));
 // The explicitly isolated final preview stays alive; parent may exit after recording child identity.
 child!.unref();
}
if(args.includes('--serve'))await serve(resolve(get('--data-dir')),get('--codex'),get('--model'),Number(get('--port')));
else{ensure(args.includes('--live')&&['--data-dir','--codex','--model'].every(k=>args.includes(k)),'P19_EXPLICIT_LIVE_REQUIRED');await run(resolve(get('--data-dir')),get('--codex'),get('--model'));}
