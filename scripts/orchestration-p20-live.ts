/** Explicit live Codex/DeepSeek assessment experiment; private evidence only.
 * type_regression changes ONE type annotation in a real response and retains
 * its original bytes. It exercises independent review, not model accuracy.
 * This runner never applies a delivery or stops a pre-existing preview. */
import {randomUUID} from 'node:crypto';
import {spawn,spawnSync,type ChildProcess} from 'node:child_process';
import {homedir} from 'node:os';
import {closeSync,existsSync,lstatSync,mkdirSync,openSync,readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {startOrchestrationPreview} from './orchestration-ui-preview.ts';
import {p14BuildHash,p14Modules,p14ProcessAudits} from './orchestration-p14-live.ts';
import {codeHash} from '../src/server/orchestration/code-contract.js';
import {safeErrorCode} from '../src/server/orchestration/runtime.js';
import type {CodeProfile} from '../src/server/orchestration/code-profile.js';
import type {CodeProductDetail} from '../src/shared/code-product.js';
import type {CodeProductService} from '../src/server/orchestration/code-product.js';
import type {AdapterFactory} from '../src/server/orchestration/runtime.js';

const root=resolve(fileURLToPath(new URL('..',import.meta.url))),args=process.argv.slice(2);
const get=(k:string)=>args[args.indexOf(k)+1];
const MODES=['normal','type_regression','review_ack_loss','controller_crash'] as const;
type Mode=typeof MODES[number];
const save=(d:string,n:string,v:unknown)=>writeFileSync(join(d,n),JSON.stringify(v,null,2)+'\n',{mode:0o600});
const load=(d:string,n:string)=>JSON.parse(readFileSync(join(d,n),'utf8'));
function ensure(v:unknown,c:string):asserts v {if(!v)throw Object.assign(Error(c),{code:c});}
const credentialSource={kind:'dsh-reference' as const,path:join(homedir(),'.dsh','.credentials.yaml')};
const markerName='native-review-fault.private.json';
function privateDirectory(d:string){mkdirSync(d,{recursive:true,mode:0o700});const s=lstatSync(d);ensure(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid?.()&&(s.mode&0o077)===0,'P20_PRIVATE_DIRECTORY_REQUIRED');}

async function serve(d:string,codexBin:string,model:string,port:number){
 privateDirectory(d);
 const m=await p14Modules(),{CodeProductService}=await import(pathToFileURL(join(root,'dist/server/server/orchestration/code-product.js')).href) as typeof import('../src/server/orchestration/code-product.js');
 const product:CodeProductService=new CodeProductService({dataDir:join(d,'product'),codexBin,model,gateway:{workerModel:'deepseek-flash',credentialSource},sessionOptions:(jobId,dataDir)=>({adapterFactory:store=>{
  const scenario=load(d,'assignments.private.json')[jobId] as Mode|undefined;
  const common={dataDir,dbPath:join(dataDir,'orchestration.sqlite'),codexBin,store,credentialSource};
  const recovery=m.factory(common);
  const factory:AdapterFactory=(command,lease,snapshot)=>{
   const base=m.factory({...common,deepseekFetch:async(...a)=>{
    const body=JSON.parse(String(a[1]?.body)),system=String(body.messages[0].content);
    const context=JSON.parse(system.split('Frozen host context JSON:\n')[1].split('\nReturn ONLY')[0]);
    save(dataDir,`input-${command.id}-${context.round}.private.json`,{commandId:command.id,attempt:command.attempt,context,contextHash:codeHash(context),at:Date.now()});
    const posts=load(d,'posts.private.json');posts.push({jobId,commandId:command.id,attempt:command.attempt,round:context.round,contextHash:codeHash(context),at:Date.now()});save(d,'posts.private.json',posts);
    const response=await fetch(...a),mutation=join(dataDir,'type-mutation.private.json');
    if(scenario!=='type_regression'||command.attempt!==1||context.round!==1||!response.ok||existsSync(mutation))return response;
    const original=await response.text();save(dataDir,'type-original-provider.private.json',{body:original,sha256:codeHash(original),at:Date.now()});
    const provider=JSON.parse(original),proposal=JSON.parse(provider.choices[0].message.content);
    const file=proposal.files.find((f:{path:string})=>f.path==='src/server/orchestration/code-assessment-criteria.ts');
    ensure(file&&typeof file.content==='string','P20_TYPE_MUTATION_FILE_MISSING');
    const signature=/(\bfunction\s+validateCodeAssessment\s*\(\s*policy\s*:\s*)unknown\b/g;
    const matches=[...file.content.matchAll(signature)];ensure(matches.length===1,'P20_TYPE_MUTATION_SIGNATURE_MISSING');
    const before=file.content;file.content=file.content.replace(signature,'$1never');
    save(dataDir,'type-mutation.private.json',{injected:true,originalResponseSha256:codeHash(original),path:file.path,beforeContentSha256:codeHash(before),afterContentSha256:codeHash(file.content),change:'Only public policy parameter annotation unknown -> never; native JS tests erase types. All other provider proposal bytes/fields retained.',at:Date.now()});
    provider.choices[0].message.content=JSON.stringify(proposal);save(dataDir,'type-mutated-provider.private.json',{body:provider,at:Date.now()});
    return new Response(JSON.stringify(provider),{status:response.status,headers:{'content-type':'application/json'}});
   }});
   const adapter=base(command,lease,snapshot);
   if(command.role!=='main'||!['review_ack_loss','controller_crash'].includes(scenario??''))return adapter;
   return new Proxy(adapter,{get(target,key){
    if(key==='runTurn')return async(...a:Parameters<typeof adapter.runTurn>)=>{
     const result=await target.runTurn(...a),reviews=store.codeReviews(snapshot.run.id),marker=join(dataDir,markerName);
     if(reviews.length&&!existsSync(marker)){
      save(dataDir,markerName,{stage:'native-terminal-after-durable-review-before-host-finish',pid:process.pid,commandId:command.id,result,reviews,at:Date.now()});
      if(scenario==='controller_crash')Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
      throw Object.assign(Error('P20 native review terminal ACK deliberately lost'),{code:'P20_REVIEW_ACK_LOSS'});
     }
     return result;
    };
    const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
   }});
  };
  return Object.assign(factory,{prepareRecovery:recovery.prepareRecovery});
 }})});
 const preview=await startOrchestrationPreview({projectRoot:root,dataDir:join(d,'preview'),port,codeProduct:product});
 save(d,'server.private.json',{version:1,url:preview.url,pid:process.pid,dataDir:d,codexBin,model,buildSha256:p14BuildHash(),at:Date.now()});console.log(JSON.stringify({url:preview.url,pid:process.pid}));
 process.once('SIGTERM',()=>void preview.close());process.once('SIGINT',()=>void preview.close());
}

async function run(d:string,codexBin:string,model:string,profilesPath:string,goalPath:string,modes:Mode[]){
 privateDirectory(d);
 const profiles=JSON.parse(readFileSync(profilesPath,'utf8')).profiles as CodeProfile[];
 ensure(Array.isArray(profiles)&&profiles.length===1&&profiles[0].assessmentPolicy,'P20_ONE_ASSESSED_PROFILE_REQUIRED');
 const profile=profiles[0],goal=readFileSync(goalPath,'utf8').trim();ensure(goal.length>0,'P20_GOAL_REQUIRED');
 for(const [name,value] of [['assignments.private.json',{}],['posts.private.json',[]],['http.private.json',[]]] as const)if(!existsSync(join(d,name)))save(d,name,value);
 const invocation=randomUUID(),buildSha256=p14BuildHash(),manifest={version:1,invocation,modes,profile,codexBin,model,workerModel:'deepseek-flash',binarySha256:codeHash(readFileSync(codexBin)),buildSha256,runnerSha256:codeHash(readFileSync(fileURLToPath(import.meta.url))),profilesSha256:codeHash(readFileSync(profilesPath)),goalSha256:codeHash(goal),node:process.version,mutationDisclaimer:'type_regression narrows one public parameter in a real first proposal, original response retained; this is an injected compatibility regression, not natural model quality.',createdAt:Date.now()};
 save(d,`manifest-${invocation}.private.json`,manifest);
 let child:ChildProcess|undefined,base='',token='',port=args.includes('--port')?Number(get('--port')):0;
 async function connect(server:{url:string;dataDir:string;codexBin:string;model:string;buildSha256:string}){
  ensure(server.dataDir===d&&server.codexBin===codexBin&&server.model===model&&server.buildSha256===buildSha256,'P20_SERVER_IDENTITY_CHANGED');
  const url=new URL(server.url);ensure(url.hostname==='127.0.0.1'&&url.protocol==='http:','P20_LOCAL_SERVER_REQUIRED');
  const bootstrap=await fetch(server.url+'/api/bootstrap',{signal:AbortSignal.timeout(3000)});ensure(bootstrap.ok,'P20_SERVER_BOOTSTRAP');
  token=(await bootstrap.json() as {csrfToken:string}).csrfToken;ensure(typeof token==='string'&&token.length>0,'P20_CSRF_REQUIRED');base=server.url;port=Number(url.port);
 }
 async function start(){
  const fd=openSync(join(d,`server-${Date.now()}-${randomUUID()}.log`),'wx',0o600);
  child=spawn(process.execPath,['--import','tsx',fileURLToPath(import.meta.url),'--serve','--data-dir',d,'--codex',codexBin,'--model',model,'--port',String(port)],{cwd:root,stdio:['ignore',fd,fd]});closeSync(fd);
  const deadline=Date.now()+30000;
  for(;;){try{const server=load(d,'server.private.json');if(server.pid===child.pid){await connect(server);break;}}catch{/* Wait only for this freshly spawned child's identity. */}
   ensure(Date.now()<deadline&&child.exitCode===null&&child.signalCode===null,'P20_SERVER_START_FAILED');await delay(500);
  }
 }
 if(existsSync(join(d,'server.private.json'))){
  const previous=load(d,'server.private.json');port=Number(new URL(previous.url).port);
  let reachable=false;try{const r=await fetch(previous.url+'/api/health',{signal:AbortSignal.timeout(2000)});reachable=r.ok;}catch{}
  if(reachable)await connect(previous);else await start();
 }else await start();
 if(modes.includes('controller_crash'))ensure(child,'P20_CRASH_REQUIRES_CHILD_STARTED_BY_THIS_INVOCATION');
 const catalog=spawnSync(process.execPath,['--import','tsx','scripts/orchestration-catalog.ts','register','--data-dir',join(d,'product'),'--profiles',profilesPath,'--request-id',randomUUID()],{cwd:root,encoding:'utf8'});
 save(d,`registration-${invocation}.private.json`,{status:catalog.status,stdout:catalog.stdout,stderr:catalog.stderr});ensure(catalog.status===0,'P20_ENROLLMENT_FAILED');
 async function call(path:string,body?:unknown,allow=false):Promise<any>{
  const response=await fetch(base+'/api/orchestration/code'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-Butler-Token':token},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(20000)});
  const value=await response.json() as any,http=load(d,'http.private.json');http.push({at:Date.now(),invocation,path,status:response.status,...(body?{body}:{})});save(d,'http.private.json',http);
  if(!allow)ensure(response.ok,'P20_HTTP_'+response.status+'_'+String(value.code??value.error??''));return value;
 }
 async function settled(id:string){const end=Date.now()+600000;for(;;){const detail=await call('/jobs/'+id) as CodeProductDetail;if(!detail.active)return detail;ensure(Date.now()<end,'P20_TASK_DEADLINE');await delay(2500);}}
 const summaries:any[]=existsSync(join(d,'summary.private.json'))?load(d,'summary.private.json').summaries:[];
 let failures=0;
 try{for(const mode of modes){
  const caseId=randomUUID(),prefix=`${mode}-${caseId}`;let id='',failure:string|null=null,oracle:any=null,reconciliation:any=null,feedbackProof:any=null,detail:CodeProductDetail|undefined;
  try{
   const preview=await call('/previews',{requestId:randomUUID(),profileId:profile.id,objective:goal+` Declared host validation scenario: ${mode}.`});
   detail=await call('/jobs',{requestId:randomUUID(),previewId:preview.id,contractHash:preview.contractHash});id=detail!.id;
   const assignments=load(d,'assignments.private.json');assignments[id]=mode;save(d,'assignments.private.json',assignments);save(d,`${prefix}-job.private.json`,{id,mode,caseId,invocation});
   await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'execute'});
   if(mode==='controller_crash'){
    const marker=join(d,'product/sessions',id,markerName),deadline=Date.now()+600000;
    for(;;){if(existsSync(marker))break;ensure(child?.exitCode===null&&child.signalCode===null&&Date.now()<deadline,'P20_CRASH_MARKER_NOT_REACHED');await delay(2500);}
    const fault=JSON.parse(readFileSync(marker,'utf8'));ensure(child&&fault.pid===child.pid,'P20_CRASH_CHILD_IDENTITY');
    const killed=child.pid,exit=new Promise<void>(yes=>child!.once('exit',()=>yes()));child.kill('SIGKILL');await exit;save(d,`${prefix}-kill.private.json`,{pid:killed,signal:'SIGKILL',fault,at:Date.now()});
    await delay(31000);await start();
   }
   detail=await settled(id);save(d,`${prefix}-after-first.private.json`,detail);
   const postCount=()=>load(d,'posts.private.json').filter((p:{jobId:string})=>p.jobId===id).length;
   if(detail.commands.some(c=>['unknown','dispatching','acked'].includes(c.status))){
    const beforePosts=postCount(),beforeCommands=detail.commands.length;
    const m=await p14Modules(),store=new m.Store(join(d,'product/sessions',id,'orchestration.sqlite'));let beforeReviews:number;
    try{beforeReviews=store.codeReviews(load(join(d,'product/sessions',id),'code-session.json').runId).length;}finally{store.close();}
    await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'reconcile'});detail=await settled(id);
    const reopened=new m.Store(join(d,'product/sessions',id,'orchestration.sqlite'));let afterReviews:number;try{afterReviews=reopened.codeReviews(load(join(d,'product/sessions',id),'code-session.json').runId).length;}finally{reopened.close();}
    reconciliation={beforePosts,afterPosts:postCount(),beforeCommands,afterCommands:detail.commands.length,beforeReviews,afterReviews};
    ensure(beforePosts===postCount()&&beforeCommands===detail.commands.length&&beforeReviews===afterReviews,'P20_RECONCILIATION_REPLAYED_WORK');
   }
   // Explicitly retry only confirmed terminal failures; never unknown requests.
   for(let transition=0;transition<3&&!['completed','cancelled'].includes(detail.status)&&!detail.commands.some(c=>['unknown','dispatching','acked'].includes(c.status));transition++){
    for(const command of detail.commands.filter(c=>c.retryable))await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'retry',commandId:command.id,reason:'Explicit trusted host retry after known terminal failure; preserve proposal and assessment history'});
    detail=await call('/jobs/'+id);if(detail!.status!=='running')break;await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'execute'});detail=await settled(id);
   }
   ensure(detail?.status==='completed'&&detail.final?.verified,'P20_CODE_TASK_NOT_COMPLETED');
   const result=spawnSync(process.execPath,['--test',...profile.testFiles],{cwd:join(d,'product/workspaces',id,'workspaces/main'),encoding:'utf8',timeout:30000});oracle={exitCode:result.status,stdout:result.stdout,stderr:result.stderr,kind:'Independent frozen test rerun; JavaScript execution alone cannot validate TypeScript public compatibility'};
   save(d,`${prefix}-oracle.private.json`,oracle);ensure(result.status===0,'P20_INDEPENDENT_TESTS_FAILED');
   const m=await p14Modules(),sessionDir=join(d,'product/sessions',id),store=new m.Store(join(sessionDir,'orchestration.sqlite'));
   try{
    const reviews=store.codeReviews(load(sessionDir,'code-session.json').runId);
    ensure(reviews.some(r=>r.decision==='accept'),'P20_STRUCTURED_ACCEPTANCE_MISSING');
    if(mode==='type_regression'){
     const rejected=reviews.filter(r=>r.decision==='reject'&&r.assessment.ratings.some(v=>v.criterionId==='compatibility'&&v.status==='fail'));
     ensure(existsSync(join(sessionDir,'type-mutation.private.json'))&&rejected.length,'P20_TYPED_REGRESSION_NOT_REJECTED');
     const later=load(d,'posts.private.json').filter((p:{jobId:string;attempt:number})=>p.jobId===id&&p.attempt>=2);
     feedbackProof=later.map((p:{commandId:string;round:number;attempt:number})=>{
      const input=load(sessionDir,`input-${p.commandId}-${p.round}.private.json`);
      return {commandId:p.commandId,attempt:p.attempt,round:p.round,contextHash:input.contextHash,feedback:input.context.taskData.map((t:{assessmentFeedback?:unknown})=>t.assessmentFeedback??null)};
     });
     save(d,`${prefix}-assessment-feedback-proof.private.json`,feedbackProof);
     ensure(feedbackProof.some((p:{feedback:{decision?:string;reviewId?:string}[]})=>p.feedback.some(f=>f?.decision==='reject'&&rejected.some(r=>r.id===f.reviewId))),'P20_REJECTED_REVIEW_NOT_DELIVERED_TO_ATTEMPT2');
    }
    if(mode==='review_ack_loss'||mode==='controller_crash')ensure(existsSync(join(sessionDir,markerName))&&reconciliation,'P20_FAULT_RECOVERY_NOT_OBSERVED');
   }finally{store.close();}
   detail=await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'acceptance',expectedRevision:detail.acceptance?.revision??0,digest:detail.final.digest,decision:'accept',reason:'Codex main independently reviewed exact source, structured criteria and bound host tests; host reran all frozen cross-file tests. Model criteria claims remain distinct from test facts.'});
  }catch(error){failure=safeErrorCode(error);failures++;save(d,`${prefix}-failure.private.json`,{code:failure,message:error instanceof Error?error.message:'Unknown failure',at:Date.now()});}
  finally{
   let evidence:any={detail,oracle,reconciliation,feedbackProof,failure};
   if(id)try{
    detail=await call('/jobs/'+id);const m=await p14Modules(),sessionDir=join(d,'product/sessions',id),store=new m.Store(join(sessionDir,'orchestration.sqlite')),runId=load(sessionDir,'code-session.json').runId;
    try{evidence={detail,snapshot:store.snapshot(runId),reviews:store.codeReviews(runId),requests:store.gatewayReceipts(runId),records:store.codeRecords(runId),measurements:store.measurements(runId),oracle,reconciliation,feedbackProof,failure,processAudits:p14ProcessAudits(sessionDir,m)};}finally{store.close();}
   }catch(error){evidence.evidenceCollectionError=safeErrorCode(error);}
   save(d,`${prefix}-result.private.json`,evidence);
   summaries.push({invocation,caseId,mode,id,status:detail?.status??'not-created',failure,posts:load(d,'posts.private.json').filter((p:{jobId:string})=>p.jobId===id).length,reviews:evidence.reviews,final:detail?.final,acceptance:detail?.acceptance,oraclePassed:oracle?.exitCode===0,reconciliation,feedbackProof,processAudits:evidence.processAudits});
   save(d,'summary.private.json',{version:1,server:load(d,'server.private.json'),summaries});console.log(JSON.stringify({mode,id,status:detail?.status,failure}));
  }
 }}finally{child?.unref();}
 ensure(buildSha256===p14BuildHash(),'P20_BUILD_DRIFT_DURING_INVOCATION');
 console.log(JSON.stringify({finished:true,url:base,invocation,failures,deliveryApplied:false}));if(failures)process.exitCode=1;
}

if(args.includes('--serve')){
 ensure(['--data-dir','--codex','--model','--port'].every(k=>args.includes(k)),'P20_SERVE_ARGUMENTS_REQUIRED');await serve(resolve(get('--data-dir')),get('--codex'),get('--model'),Number(get('--port')));
}else{
 ensure(args.includes('--live')&&['--data-dir','--codex','--model','--profiles','--goal'].every(k=>args.includes(k)),'P20_EXPLICIT_LIVE_ARGUMENTS_REQUIRED');
 const modes=(args.includes('--modes')?get('--modes'):'normal').split(',');ensure(modes.length>0&&modes.every(m=>(MODES as readonly string[]).includes(m))&&new Set(modes).size===modes.length,'P20_INVALID_MODES');
 await run(resolve(get('--data-dir')),get('--codex'),get('--model'),resolve(get('--profiles')),resolve(get('--goal')),modes as Mode[]);
}
