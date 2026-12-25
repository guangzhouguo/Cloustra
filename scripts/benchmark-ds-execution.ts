/** Small paired execution experiment over explicitly supplied isolated contracts. */
import {mkdirSync,readFileSync,writeFileSync,renameSync,realpathSync} from 'node:fs';
import {join,isAbsolute,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs,isDeepStrictEqual} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {z} from 'zod';
import {OrchestrationService} from '../src/server/orchestration/service.js';
import {TaskFacade} from '../src/server/orchestration/task-facade.js';
import {CodeProductService} from '../src/server/orchestration/code-product.js';
import type {CodeProfile} from '../src/server/orchestration/code-profile.js';
import type {CodeProductDetail} from '../src/shared/code-product.js';
import type {AgentTask} from '../src/shared/agent-task.js';
import {parseDecisionStartup} from './ds-decision-evaluation.js';

/** Host receipts are observable events, not an estimate of the model's internal rewrites. */
export function executionObservations(task:AgentTask|null,detail:CodeProductDetail|null){
 const tests=detail?.stages.filter(s=>s.key.startsWith('test:main:')&&s.state==='completed'&&s.treeHash===detail.final?.treeHash)??[];
 const finalTestsPassed=!!detail?.final?.verified&&tests.length>0&&tests.every(s=>s.passed===true);
 const repairs=detail?.repairRounds?.filter(r=>r.requestState!=='not-dispatched')??[];
 return {
  outcome:task?.status??'not-created',finalTestsPassed,deliveryPassed:task?.status==='submitted'&&finalTestsPassed,
  strategy:detail?.leader?.developmentPlan?.strategy??null,
  leaderRounds:detail?.leader?.rounds.map(round=>({phase:round.phase,elapsedMs:round.finishedAt===null?null:round.finishedAt-round.startedAt}))??[],
  unknownCommands:detail?.commands.filter(command=>command.status==='unknown').map(command=>({role:command.role,error:command.errorCode,acknowledged:command.acknowledged}))??[],
  failedCommands:detail?.commands.filter(command=>command.status==='failed').map(command=>({role:command.role,error:command.errorCode,retryable:command.retryable}))??[],
  executorCommands:detail?.commands.length??0,workerCommands:detail?.commands.filter(c=>c.role==='worker').length??0,
  workerResubmissions:detail?detail.tasks.reduce((n,t)=>n+Math.max(0,t.attempt-1),0):null,
  controlledRepairRequests:detail?repairs.length:null,
  workerRejections:detail?detail.reviews?.filter(r=>r.decision==='reject').length??0:null,
  infrastructureRetries:detail?detail.commands.filter(c=>c.retryOf!==null).length:null,
  failedTestReceipts:detail?detail.stages.filter(s=>s.key.startsWith('test:')&&s.passed===false).length:null,
  humanRework:null,internalModelRewrites:null,cost:task?.cost??null,
 };
}

/** Observed overlap of two native worker commands, measured by host submission and completion receipts. */
export function parallelEvidence(detail:CodeProductDetail|null){
 const workerIds=new Set(detail?.commands.filter(command=>command.role==='worker').map(command=>command.id));
 const measured=z.object({commands:z.array(z.object({commandId:z.string(),submittedAt:z.number().nullable(),recordedFinishedAt:z.number().nullable()}))}).safeParse(detail?.measurements);
 const intervals=(measured.success?measured.data.commands:[]).filter(command=>workerIds.has(command.commandId)&&command.submittedAt!==null&&command.recordedFinishedAt!==null);
 let overlapMs=0;
 for(const [i,first] of intervals.entries())for(const second of intervals.slice(i+1)){
  const overlap=Math.min(first.recordedFinishedAt!,second.recordedFinishedAt!)-Math.max(first.submittedAt!,second.submittedAt!);
  overlapMs=Math.max(overlapMs,overlap);
 }
 return {workerOverlapMs:detail&&intervals.length===workerIds.size?overlapMs:null,integratedResults:detail?.final?.integrated?.length??0};
}
const caseFields={id:z.string().regex(/^[a-z0-9-]+$/),objective:z.string().min(1).max(12000)};
const pairedManifest=z.object({
 version:z.literal(1),comparison:z.literal('direct-vs-parallel').optional(),repeats:z.number().int().min(1).max(4).default(1),
 cases:z.array(z.union([
  z.object({...caseFields,kind:z.literal('code').optional(),profile:z.record(z.string(),z.unknown())}).strict(),
  z.object({...caseFields,kind:z.literal('text'),expected:z.record(z.string(),z.unknown()),requireExpert:z.boolean().default(false)}).strict(),
 ])).min(1).max(4),
}).strict();

export function pairedOrders(caseIds:string[],repeats:number,alternative:'ds'|'parallel'='ds'){
 return Array.from({length:repeats},(_,round)=>caseIds.map((caseId,index)=>({
  caseId,round:round+1,arms:(round+index)%2?[alternative,'direct']:['direct',alternative],
 }))).flat();
}

export function exactTextDelivery(task:AgentTask|null,expected:Record<string,unknown>){
 if(task?.status!=='submitted'||typeof task.result!=='string')return false;
 try{return isDeepStrictEqual(JSON.parse(task.result),expected);}catch{return false;}
}

async function main(){
 const {values}=parseArgs({options:{live:{type:'boolean'},startup:{type:'string'},manifest:{type:'string'},output:{type:'string'}},strict:true});
 if(!values.live||!values.startup||!values.manifest||!values.output||!isAbsolute(values.output))throw Error('Explicit --live --startup --manifest --output NEW_ABSOLUTE_DIR required');
 const raw=JSON.parse(readFileSync(values.startup,'utf8')),startup=z.object({codexBin:z.string(),mainModel:z.string()}).parse(raw);
 const bytes=readFileSync(values.manifest),manifest=pairedManifest.parse(JSON.parse(bytes.toString()));
 if(new Set(manifest.cases.map(c=>c.id)).size!==manifest.cases.length)throw Error('Duplicate case');
 const fixed=manifest.comparison==='direct-vs-parallel';
 if(fixed&&manifest.cases.some(c=>c.kind==='text'))throw Error('Fixed parallel comparison requires code contracts');
 const ds=fixed?undefined:parseDecisionStartup(raw);
 const output=realpathSync((mkdirSync(values.output,{mode:0o700}),values.output));
 const save=(name:string,value:unknown)=>{const file=join(output,name);writeFileSync(file+'.tmp',JSON.stringify(value,null,2)+'\n',{mode:0o600});renameSync(file+'.tmp',file);};
 const orders=pairedOrders(manifest.cases.map(c=>c.id),manifest.repeats,fixed?'parallel':'ds');
 save('preregistered.json',{version:1,manifest,manifestSha256:createHash('sha256').update(bytes).digest('hex'),orders,maxRuns:orders.length*2,perTaskMs:600000,automaticRestart:false,prices:'unknown',humanAcceptance:false,model:startup.mainModel,decisionModel:ds?.model??null});
 let stopping=false;const stop=()=>{stopping=true;};process.once('SIGINT',stop);process.once('SIGTERM',stop);
 const rows:unknown[]=[];
 try{for(const order of orders)for(const arm of order.arms){
  const c=manifest.cases.find(candidate=>candidate.id===order.caseId)!;
  if(stopping)break;
  const label=(manifest.repeats>1?'r'+order.round+'-':'')+c.id+'-'+arm,directory=join(output,label);mkdirSync(directory,{mode:0o700});
  const begin=Date.now();let host:OrchestrationService|undefined,code:CodeProductService|undefined,facade:TaskFacade|undefined,task:AgentTask|null=null,errorCode:string|null=null,timedOut=false;
  save('progress.json',{caseId:c.id,arm,phase:'allocated',at:begin});
  try{
   const codexBin=realpathSync(startup.codexBin),leader=ds?{...ds,timeoutMs:120000}:undefined;
   if(c.kind==='text'){
    if(!ds||!leader)throw Error('Decision provider required for text comparisons');
    host=new OrchestrationService({dataDir:join(directory,'text'),codexBin,smart:{model:ds.model,credentialSource:ds.credentialSource,leader}});
   }else{
    code=new CodeProductService({dataDir:join(directory,'code'),codexBin,model:startup.mainModel,profiles:[c.profile as CodeProfile],leader});
   }
   facade=new TaskFacade({code,orchestration:host});
   if(fixed&&code&&c.kind!=='text'){
    const preview=code.preview({requestId:randomUUID(),profileId:c.profile.id,objective:c.objective,executionMode:arm==='parallel'?'parallel':'direct',
     economics:{version:1,tokenLimit:600000,maxRequests:16,elapsedMsLimit:1800000,reserveTokens:{codex:100000,deepseek:16000},contextMode:'minimal',receiptMode:'compact-v1',planningMode:'contract-v1'}});
    const created=code.create({requestId:randomUUID(),previewId:preview.id,contractHash:preview.contractHash});
    task=facade.get('code:'+created.id);
   }else task=await facade.create({requestId:randomUUID(),kind:c.kind??'code',objective:c.objective,
    ...(c.kind==='text'?{}:{profileId:c.profile.id}),
    ...(arm==='ds'?{decisionPolicy:'dsh-v1',requiresVerification:c.kind==='text'&&c.requireExpert}:{leadMode:'deep',expertPolicy:'none'})});
   save(label+'-identity.json',{taskId:task.id,allocatedAt:begin});
   await facade.action(task.id,{requestId:randomUUID(),action:'start'});
   for(;;){
    task=facade.get(task.id);
    if(['submitted','accepted','awaiting','failed','cancelled','unknown'].includes(task.status))break;
    if(stopping||Date.now()-begin>=600000){timedOut=true;await facade.action(task.id,{requestId:randomUUID(),action:'cancel',reason:'预登记的对照实验结束'});break;}
    await delay(15000);
   }
  }catch(e){const c=(e as {code?:unknown}).code;errorCode=typeof c==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(c)?c:'BENCHMARK_FAILED';}
  finally{
   let detail:CodeProductDetail|null=null;
   try{if(task&&facade){task=facade.get(task.id);if(code)detail=code.detail(task.native.id);}}catch{errorCode??='EVIDENCE_UNAVAILABLE';}
   const measured=executionObservations(task,detail);
   const hasRequestedExpert=c.kind!=='text'||!c.requireExpert||arm==='direct'||!!task?.runs.length;
   const parallel=parallelEvidence(detail);
   const ranAssignedMode=!fixed||(arm==='direct'?measured.workerCommands===0:parallel.workerOverlapMs!==null&&parallel.workerOverlapMs>0&&parallel.integratedResults>=2);
   const deliveryPassed=!timedOut&&!errorCode&&ranAssignedMode&&hasRequestedExpert&&(c.kind==='text'?exactTextDelivery(task,c.expected):measured.deliveryPassed);
   const row={caseId:c.id,round:order.round,arm,errorCode,timedOut,elapsedMs:Date.now()-begin,...measured,deliveryPassed,...(fixed?{executionMode:detail?.preview.executionMode,...parallel}:{}),
    firstPass:deliveryPassed&&!measured.workerResubmissions&&!measured.workerRejections&&!measured.controlledRepairRequests&&!measured.failedTestReceipts&&!measured.infrastructureRetries,
    ...(c.kind==='text'?{finalTestsPassed:null,expertRuns:arm==='ds'?task?.runs.length??0:null,resultSource:task?.resultSource??null}:{}),
    humanInterventions:0};
   save(label+'-evidence.json',{row,task,detail});rows.push(row);save('results.json',rows);
   console.log(JSON.stringify({caseId:c.id,arm,outcome:row.outcome,deliveryPassed:row.deliveryPassed,errorCode,elapsedMs:row.elapsedMs}));
   await host?.close();await code?.close();
   // An unknown outcome is not a failed answer and must never be automatically replayed.
   if(task?.status==='unknown'||timedOut)stopping=true;
  }
 }}finally{process.removeListener('SIGINT',stop);process.removeListener('SIGTERM',stop);save('complete.json',{runs:rows.length,expectedRuns:orders.length*2,stopped:stopping,finishedAt:Date.now(),humanAcceptance:false});}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error('Paired DS execution benchmark failed. Preserve receipts; no automatic replay.');process.exitCode=1;});
