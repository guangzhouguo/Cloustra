/** Explicit live benchmark. Native stores/executors only; no server or production data writes. */
import {mkdirSync,readFileSync,writeFileSync,existsSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {TaskFacade} from '../src/server/orchestration/task-facade.js';
import {CodeProductService} from '../src/server/orchestration/code-product.js';
import {OrchestrationService} from '../src/server/orchestration/service.js';
import {safeErrorCode} from '../src/server/orchestration/runtime.js';
import type {CodeProfile} from '../src/server/orchestration/code-profile.js';

const args=process.argv.slice(2),value=(flag:string)=>args[args.indexOf(flag)+1];
if(!args.includes('--live')||!args.includes('--manifest')||!args.includes('--startup')||!args.includes('--output'))throw Error('Explicit --live, --manifest, --startup and --output required');
const manifestBytes=readFileSync(value('--manifest'));
const manifest=z.object({version:z.literal(1),cases:z.array(z.object({id:z.string().regex(/^[a-z0-9-]+$/),kind:z.enum(['code','text']),objective:z.string().min(1).max(11000),provenance:z.string(),arms:z.array(z.enum(['A','B','C'])).max(3).optional(),profile:z.unknown().optional(),expected:z.record(z.string(),z.unknown()).optional()})).length(3)}).parse(JSON.parse(manifestBytes.toString()));
const startup=z.object({codexBin:z.string(),mainModel:z.string(),workerModel:z.string(),credentialFile:z.string()}).parse(JSON.parse(readFileSync(value('--startup'),'utf8')));
const output=resolve(value('--output'));if(existsSync(output))throw Error('A fresh output directory is required; never replay an interrupted benchmark');mkdirSync(output,{recursive:true,mode:0o700});
const save=(name:string,v:unknown)=>writeFileSync(join(output,name),JSON.stringify(v,null,2)+'\n',{mode:0o600});
const started=args.includes('--started-at')?Number(value('--started-at')):Date.now(),priorRuns=args.includes('--prior-runs')?Number(value('--prior-runs')):0;
if(!Number.isSafeInteger(started)||started>Date.now()||Date.now()-started>=3600000||!Number.isSafeInteger(priorRuns)||priorRuns<0||priorRuns>=9)throw Error('Invalid benchmark budget');
const deadline=started+60*60*1000,rows:any[]=[];let allocated=priorRuns;
save('preregistered.json',{manifest,manifestSha256:createHash('sha256').update(manifestBytes).digest('hex'),models:{codex:startup.mainModel,deepseek:startup.workerModel},maxElapsedMs:3600000,maxRuns:9,order:['A','B','C'],prices:'unknown',humanFinalAcceptance:false});
let stopping=false;process.once('SIGINT',()=>{stopping=true;});process.once('SIGTERM',()=>{stopping=true;});
function matches(answer:string|null,expected:Record<string,unknown>|undefined){
 if(!expected)return false;
 try{const text=(answer??'').trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/u,'$1'),v=JSON.parse(text);return Object.entries(expected).every(([k,x])=>JSON.stringify(v[k])===JSON.stringify(x));}catch{return false;}
}
for(const test of manifest.cases)for(const arm of test.arms??['A','B','C'] as const){
 if(stopping||Date.now()>=deadline||allocated>=9)break;
 const label=test.id+'-'+arm,begin=Date.now();
 // Product policy deliberately excludes DSH-only code. Do not grant it file tools to make a benchmark pass.
 if(test.kind==='code'&&arm==='B'){rows.push({case:test.id,arm,eligible:false,outcome:'CODE_LEAD_REQUIRED',success:null,elapsedMs:0,cost:null});save('results.json',rows);console.log(label+': unsupported (policy)');continue;}
 const dir=join(output,label);mkdirSync(dir,{mode:0o700});
 const credentialSource={kind:'dsh-reference' as const,path:startup.credentialFile};
 const profile=test.profile as CodeProfile|undefined;
 let host:OrchestrationService|undefined,code:CodeProductService|undefined,facade:TaskFacade|undefined,taskId:string|undefined,error:string|undefined,timedOut=false;
 save('progress.json',{case:test.id,arm,phase:'allocating',at:Date.now(),completed:rows.length});
 try{
  host=test.kind==='text'?new OrchestrationService({dataDir:join(dir,'text'),codexBin:realpathSync(startup.codexBin),smart:{model:startup.workerModel,credentialSource,leader:{timeoutMs:120000}}}):undefined;
  code=profile?new CodeProductService({dataDir:join(dir,'code'),codexBin:realpathSync(startup.codexBin),model:startup.mainModel,profiles:[profile],gateway:{workerModel:startup.workerModel,credentialSource}}):undefined;
  facade=new TaskFacade({orchestration:host,code});
  const objective=test.objective+(test.kind==='code'&&arm==='C'?'\n本对照要求实际委派给唯一登记的专家一次，并由 Codex Lead 自己完成主槽实现、评审、集成与最终测试。':'');
  allocated++;save('budget.json',{startedAt:started,deadline,allocated});
  const task=await facade.create({requestId:randomUUID(),kind:test.kind,objective,leadMode:arm==='A'?'deep':'fast',expertPolicy:arm==='C'?'codex':'none',...(profile?{profileId:profile.id,leadMode:'deep'}:{})});taskId=task.id;
  await facade.action(taskId,{requestId:randomUUID(),action:'start'});
  const end=Math.min(deadline,begin+10*60*1000);
  for(;;){const t=facade.get(taskId);if(['submitted','accepted','failed','cancelled','unknown'].includes(t.status))break;if(stopping||Date.now()>=end){timedOut=true;await facade.action(taskId,{requestId:randomUUID(),action:'cancel',reason:'预先登记的基准时间上限'});break;}await delay(5000);}
 }catch(e){error=safeErrorCode(e);}
 finally{
  const task=taskId?facade!.get(taskId):null,native=task?task.native:null;
  const detail=native?.kind==='code'?code!.detail(native.id):native?.kind==='text'?host!.smart!.detail(native.id):null;
  const commands=native?.kind==='code'?(detail as any).commands:((detail as any)?.codex?.commands??[]);
  // Smart Fast delegates to a separate Codex run whose command role is "main".
  const textExpert=task?.leadMode==='fast'&&!!(detail as any)?.codexRunId;
  const expertCommands=textExpert?commands.length:commands.filter((c:any)=>c.role==='worker').length;
  const experts=native?.kind==='code'?(detail as any).tasks.length:textExpert?1:0;
  const evidence=task?facade!.evidence(task.id):null;
  const finalTests=native?.kind==='code'?(detail as any).stages.filter((s:any)=>s.key.startsWith('test:')&&s.treeHash===(detail as any).final?.treeHash):[];
  const quality=test.kind==='code'?!!evidence?.verified&&finalTests.length>0&&finalTests.every((t:any)=>t.passed===true):matches(task?.result??null,test.expected);
  const requests=task?['dsh','codex','deepseek'].reduce((n,p)=>n+((task.cost as any)[p]?.requests??0),0):0;
  const testFailures=evidence?.tests.filter(t=>t.passed===false).length??0;
  const rework=Math.max(testFailures,commands.filter((c:any)=>(c.attempt??1)>1).length);
  const row={case:test.id,arm,eligible:true,taskId,outcome:error??task?.status??'not-created',timedOut,success:task?.status==='submitted'&&quality&&(arm!=='C'||experts===1),firstPass:quality&&rework===0,rework,interfaceRegressions:test.kind==='code'?finalTests.length?finalTests.filter((t:any)=>t.passed===false).length:null:null,expertCommands,experts,requests,elapsedMs:Date.now()-begin,humanInterventions:0,cost:task?.cost??null};
  save(label+'-evidence.json',{row,task,evidence,detail});rows.push(row);save('results.json',rows);console.log(label+': '+row.outcome+', success='+row.success+', elapsedMs='+row.elapsedMs);
  await host?.close();await code?.close();
 }
}
save('complete.json',{startedAt:started,finishedAt:Date.now(),elapsedMs:Date.now()-started,stopped:stopping,rows:rows.length,completedMatrix:rows.length===manifest.cases.reduce((n,c)=>n+(c.arms?.length??3),0),allocated,learningRouterEnabled:false});
