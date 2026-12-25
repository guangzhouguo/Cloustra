/** Final-build continuation against the SAME isolated P19 port and persisted catalog.
 * Run only after p19-live has completed and its service has been reopened on final build. */
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {p14Modules,p14BuildHash,p14ProcessAudits} from './orchestration-p14-live.ts';
const args=process.argv.slice(2),get=(k:string)=>args[args.indexOf(k)+1],d=resolve(get('--data-dir')),g=resolve(get('--gate-dir'));
if(!args.includes('--live')||!args.includes('--data-dir')||!args.includes('--gate-dir'))throw Error('P19_EXPLICIT_GATE_REQUIRED');
const load=(p:string)=>JSON.parse(readFileSync(p,'utf8')),save=(n:string,v:unknown)=>writeFileSync(join(g,n),JSON.stringify(v,null,2)+'\n',{mode:0o600});
const server=load(join(d,'server.private.json')),base=server.url,token=(await(await fetch(base+'/api/bootstrap')).json() as any).csrfToken;
const http:any[]=[];async function call(path:string,body?:unknown){const r=await fetch(base+'/api/orchestration/code'+path,{headers:{'Content-Type':'application/json','X-Butler-Token':token},method:body?'POST':'GET',...(body?{body:JSON.stringify(body)}:{})});const v:any=await r.json();http.push({at:Date.now(),path,status:r.status,...(body?{body}:{})});save('http.private.json',http);if(!r.ok)throw Error('P19_GATE_HTTP_'+r.status+'_'+v.code);return v;}
const caps=await call('/capabilities');if(caps.profiles.length!==2)throw Error('P19_GATE_OLD_CATALOG_MISSING');save('capabilities.private.json',caps);
const p=load(join(g,'profiles.private.json')).profiles[0],preview=await call('/previews',{requestId:randomUUID(),profileId:p.id,objective:p.main.goal+' This final-build gate preserves baselineFiles and compatibility tests. Delegate planner in FIRST turn.'});let detail=await call('/jobs',{requestId:randomUUID(),previewId:preview.id,contractHash:preview.contractHash});const id=detail.id;
save('job.private.json',{id,preview});const assignments=load(join(d,'assignments.private.json'));assignments[id]='feedback_mutation';writeFileSync(join(d,'assignments.private.json'),JSON.stringify(assignments,null,2)+'\n',{mode:0o600});
await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'execute'});
async function settle(){const end=Date.now()+600000;for(;;){const v=await call('/jobs/'+id);if(!v.active)return v;if(Date.now()>end)throw Error('P19_GATE_DEADLINE');await delay(3000);}}
detail=await settle();save('after-first.private.json',detail);
for(let t=0;t<3&&detail.status!=='completed'&&!detail.commands.some((c:any)=>['unknown','dispatching','acked'].includes(c.status));t++){
 for(const c of detail.commands.filter((c:any)=>c.retryable))await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'retry',commandId:c.id,reason:'Explicit bounded retry after known result; preserve original signatures/null-prototype input, repair using baselineFiles and current contentHash.'});
 detail=await call('/jobs/'+id);if(detail.status!=='running')break;await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'execute'});detail=await settle();
}
const m=await p14Modules(),sessionDir=join(d,'product/sessions',id),store=new m.Store(join(sessionDir,'orchestration.sqlite')),runId=load(join(sessionDir,'code-session.json')).runId;
let snapshot,records,requests,measurements;try{snapshot=store.snapshot(runId);records=store.codeRecords(runId);requests=store.gatewayReceipts(runId);measurements=store.measurements(runId);}finally{store.close();}
const source=join(d,'product/workspaces',id,'workspaces/main');let oracle:any=null;
if(detail.status==='completed'){
 const r=spawnSync('python3',['scripts/orchestration-p19-oracle.py',source],{encoding:'utf8'});oracle={status:r.status,stdout:r.stdout,stderr:r.stderr};if(r.status!==0)throw Error('P19_GATE_ORACLE_FAILED');
 detail=await call('/jobs/'+id+'/actions',{requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:detail.final.digest,decision:'accept',reason:'Final-build controlled repair: Codex independent implementation and review/integration; native frozen regression tests and independent 144-vector Python oracle passed.'});
}
const posts=load(join(d,'posts.private.json')).filter((p:any)=>p.jobId===id),feedbackSeen=records.filter(r=>r.key.startsWith('gateway-code-repair-input:')&&r.value.context.round>1).every(r=>r.value.context.baselineFiles?.length&&r.value.context.feedback?.state==='completed');
const evidence={server,buildSha256:p14BuildHash(),detail,snapshot,records,requests,measurements,oracle,posts,feedbackSeen,processAudits:p14ProcessAudits(sessionDir,m)};save('result.private.json',evidence);console.log(JSON.stringify({id,status:detail.status,posts:posts.length,feedbackSeen,oraclePassed:oracle?.status===0,processes:evidence.processAudits}));
if(detail.status!=='completed'||!feedbackSeen||posts.length<2)process.exitCode=1;
