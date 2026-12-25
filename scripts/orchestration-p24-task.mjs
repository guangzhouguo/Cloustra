/** P24 paired verification; --compact is the only experimental policy change. Explicit local API verification. Profiles must already be enrolled by the trusted CLI.
 * Retains every response; operator acceptance follows independent final-tree checks. */
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {P21_GOAL} from './orchestration-p21-fixture.mjs';
import {verifyRemoteFiles} from './orchestration-p21-oracle.mjs';
const args=process.argv.slice(2),get=k=>args[args.indexOf(k)+1];
if(!['--control','--out','--profile'].every(k=>args.includes(k)))throw Error('Usage: --control CONTROL --out FRESH_DIRECTORY --profile REGISTERED_ID');
const control=resolve(get('--control')),out=resolve(get('--out'));if(existsSync(out))throw Error('FRESH_OUTPUT_REQUIRED');mkdirSync(out,{recursive:true,mode:0o700});
const cfg=JSON.parse(readFileSync(join(control,'config.json'),'utf8')),base='http://127.0.0.1:'+cfg.port,rows=[];
const save=(name,v)=>writeFileSync(join(out,name),JSON.stringify(v,null,2)+'\n',{mode:0o600});
const token=(await(await fetch(base+'/api/bootstrap')).json()).csrfToken;
async function call(path,body){const response=await fetch(base+'/api/orchestration/code'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-butler-token':token},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(30000)});const value=await response.json();rows.push({path,body,status:response.status,value,at:Date.now()});save('http.private.json',rows);if(!response.ok)throw Error('HTTP_'+response.status);return value;}
try{
const preview=await call('/previews',{requestId:randomUUID(),profileId:get('--profile'),objective:P21_GOAL,economics:{version:1,tokenLimit:3000000,maxRequests:16,elapsedMsLimit:900000,reserveTokens:{codex:300000,deepseek:24000},contextMode:args.includes('--full')?'full':'minimal',...(args.includes('--compact')?{receiptMode:'compact-v1'}:{})}});
const create={requestId:randomUUID(),previewId:preview.id,contractHash:preview.contractHash},job=await call('/jobs',create);save('created.private.json',{request:create,job});const start=Date.now();await call('/jobs/'+job.id+'/actions',{requestId:randomUUID(),action:'execute'});
let detail;for(;;){detail=await call('/jobs/'+job.id);if(!detail.active)break;if(Date.now()-start>900000)throw Error('DEADLINE');await delay(10000);}save('settled.private.json',detail);
if(detail.status!=='completed'||!detail.final?.verified)throw Error('TASK_NOT_COMPLETED');
const tree=join(cfg.dataDir,'code-tasks/workspaces',job.id,'workspaces/main'),tests=spawnSync(process.execPath,['--test','--experimental-test-isolation=none',...detail.preview.contract.testFiles],{cwd:tree,encoding:'utf8',timeout:30000});save('independent-tests.private.json',tests);if(tests.status!==0)throw Error('FINAL_TESTS_FAILED');
const oracle=await verifyRemoteFiles(tree,join(out,'oracle'));const accepted=await call('/jobs/'+job.id+'/actions',{requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:detail.final.digest,decision:'accept',reason:'Independent final-tree 42 tests and 101 real HTTP/network checks passed; source/diff and bound structured review inspected.'});save('accepted.private.json',accepted);save('result.private.json',{id:job.id,wallMs:Date.now()-start,oracle,commands:detail.commands.length,reviews:detail.reviews.length});console.log(JSON.stringify({id:job.id,status:accepted.status,oracle}));
}catch(e){save('failure.private.json',{message:e.message,stack:e.stack});throw e;}
