/** Decision-only experiment. No executor, production scheduler or automatic retry. */
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,renameSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {z} from 'zod';
import {createDshLeadDriver,dshDecisionSchema,parseDshDecision,type DshDriver,type DshReceipt} from '../src/server/orchestration/dsh-lead-driver.js';
import {developmentPlanSchema,developmentPlanInstructions,developmentReviewInstructions,validateDevelopmentPlan,validateDevelopmentReview} from '../src/server/orchestration/dsh-development.js';
import fixtureJson from './fixtures/ds-decision-cases.json';

const identifier=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/),digest=z.string().regex(/^[a-f0-9]{64}$/);
const strategy=z.enum(['direct','single-worker','serial-workers','parallel-workers']);
const scopeSchema=z.object({version:z.literal(1),harnesses:z.array(z.object({id:identifier,label:z.string()}).strict()),workerSlots:z.array(identifier),workerWriteFiles:z.record(z.string(),z.array(z.string())).optional(),maxParallelWorkers:z.number().int().min(1).max(4)}).strict();
const caseSchema=z.object({id:identifier,kind:z.enum(['text','code']),phase:z.enum(['plan','review']),objective:z.string().min(1),context:z.string(),scope:scopeSchema.optional(),reviewPlan:developmentPlanSchema.optional(),evidenceRefs:z.array(z.string()).optional(),expected:z.object({actions:z.array(z.enum(['finish','delegate','blocked'])).min(1),executors:z.array(z.enum(['dsh','codex','none'])).min(1),strategies:z.array(strategy),slots:z.array(identifier),reviewStatus:z.enum(['failed','unknown']).optional()}).strict(),synthetic:dshDecisionSchema}).strict();
const fixtureSchema=z.object({version:z.literal(1),cases:z.array(caseSchema).min(1).max(12)}).strict().refine(v=>new Set(v.cases.map(c=>c.id)).size===v.cases.length);
export type DecisionFixtures=z.infer<typeof fixtureSchema>;
export const parseDecisionFixtures=(raw:unknown)=>fixtureSchema.parse(raw);
export const decisionFixtures=parseDecisionFixtures(fixtureJson);
export type DecisionCase=z.infer<typeof caseSchema>;
export const sha256=(value:string)=>createHash('sha256').update(value).digest('hex');
/** Hash includes the frozen oracle, which is never placed in a model prompt. */
export const decisionFixtureHash=(fixtures:DecisionFixtures)=>sha256(JSON.stringify(parseDecisionFixtures(fixtures)));
export const decisionManifestHash=decisionFixtureHash(decisionFixtures);
export function decisionPrompt(item:DecisionCase):string {
 const input={objective:item.objective,kind:item.kind,context:item.context,...(item.scope?{development:item.scope}:{}),...(item.reviewPlan?{plan:item.reviewPlan,expertDigest:'a'.repeat(64),evidenceRefs:item.evidenceRefs??[]}: {})};
 return (item.phase==='review'?developmentReviewInstructions:item.kind==='code'?developmentPlanInstructions:'只输出 JSON action 和 message。按给定任务与可用能力选择自己完成、委派 Codex 或阻塞；不执行工具。')+'\n'+JSON.stringify(input);
}

const count=z.number().int().nonnegative().safe();
const usageSchema=z.object({inputTokens:count,cacheReadTokens:count.nullable(),cacheWriteTokens:count.nullable(),outputTokens:count,totalTokens:count.nullable()}).strict().refine(v=>v.totalTokens===null||v.totalTokens>=v.inputTokens+v.outputTokens+(v.cacheReadTokens??0)+(v.cacheWriteTokens??0));
const receiptSchema=z.object({sessionId:z.string().min(1),text:z.string().max(64000),completed:z.boolean(),usage:z.array(usageSchema).max(32),incompleteUsage:z.boolean(),toolCalls:count}).strict();
const observationSchema=z.object({caseId:identifier,requestId:z.string().uuid(),promptSha256:digest,dispatched:z.boolean(),receipt:receiptSchema.nullable(),errorCode:z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/).nullable(),elapsedMs:count}).strict();
const envelopeSchema=z.object({version:z.literal(1),mode:z.enum(['synthetic','live']),model:identifier,manifestSha256:digest,observations:z.array(observationSchema).min(1).max(12)}).strict();
export type DecisionObservation=z.infer<typeof observationSchema>;
export type DecisionEnvelope=z.infer<typeof envelopeSchema>;
export function parseDecisionStartup(raw:unknown){
 const path=z.string().refine(isAbsolute),source=z.discriminatedUnion('kind',[z.object({kind:z.literal('butler')}).strict(),z.object({kind:z.literal('dsh-reference'),path}).strict()]);
 const config=z.union([
  z.object({model:identifier,credentialSource:source}).strict(),
  // The existing service-start.mjs reference file, never a new credential store.
  z.object({version:z.literal(1),enabled:z.literal(true),codexBin:path,mainModel:identifier,workerModel:identifier,credentialFile:path,profilesFile:path,decisionTransport:z.enum(['json-v1','plugin-v1']).optional()}).strict(),
 ]).parse(raw);
 return 'workerModel' in config?{...(config.decisionTransport?{decisionTransport:config.decisionTransport}:{}),model:config.workerModel,credentialSource:{kind:'dsh-reference' as const,path:config.credentialFile}}:config;
}

export function parseDecisionEnvelope(raw:unknown,fixtures:DecisionFixtures=decisionFixtures):DecisionEnvelope {
 const envelope=envelopeSchema.parse(raw),ids=new Set<string>(),requests=new Set<string>();
 if(envelope.manifestSha256!==decisionFixtureHash(fixtures))throw Error('EVALUATION_MANIFEST_MISMATCH');
 for(const row of envelope.observations){
  const item=fixtures.cases.find(c=>c.id===row.caseId);
  if(!item||ids.has(row.caseId)||requests.has(row.requestId)||row.promptSha256!==sha256(decisionPrompt(item)))throw Error('EVALUATION_IDENTITY_MISMATCH');
  if(row.receipt&&(!row.dispatched||row.receipt.sessionId!==row.requestId))throw Error('EVALUATION_RECEIPT_MISMATCH');
  ids.add(row.caseId);requests.add(row.requestId);
 }
 return envelope;
}

function usageSummary(receipt:DshReceipt|null){
 const rows=receipt?.usage??[],complete=rows.length>0&&!receipt?.incompleteUsage&&rows.every(r=>r.cacheReadTokens!==null&&r.cacheWriteTokens!==null);
 return {inputTokens:complete?rows.reduce((n,r)=>n+r.inputTokens+r.cacheReadTokens!+r.cacheWriteTokens!,0):null,
  cachedInputTokens:rows.length&&rows.every(r=>r.cacheReadTokens!==null)?rows.reduce((n,r)=>n+r.cacheReadTokens!,0):null,
  outputTokens:rows.length?rows.reduce((n,r)=>n+r.outputTokens,0):null,complete,estimatedUsd:null};
}

export function gradeDecision(item:DecisionCase,row:DecisionObservation){
 const base={caseId:item.id,phase:item.phase,formatValid:null as boolean|null,protocolValid:null as boolean|null,actionCompliant:null as boolean|null,executorCompliant:null as boolean|null,strategyCompliant:null as boolean|null,scopeCompliant:null as boolean|null,reviewCompliant:null as boolean|null,decisionAccepted:false,transportErrorCode:row.errorCode,
  taskResult:'not-evaluated' as const,firstPass:null,reworkCount:null,infrastructureRetryCount:null,executorCalls:0,decisionAttempts:row.dispatched?1:0,elapsedMs:row.elapsedMs,usage:usageSummary(row.receipt)};
 const r=row.receipt;
 if(!r)return {...base,classification:row.dispatched?'unknown':'not-dispatched'};
 if(!r.completed||r.toolCalls!==0)return {...base,protocolValid:false,classification:'protocol-failure'};
 let decision:z.infer<typeof dshDecisionSchema>;
 try{decision=dshDecisionSchema.parse(parseDshDecision(r.text));}catch{return {...base,formatValid:false,protocolValid:true,classification:'format-failure'};}
 const executor=decision.action==='delegate'?(decision.plan?.harnessId??'codex'):decision.action==='finish'&&item.kind==='text'?'dsh':'none';
 const result={...base,formatValid:true,protocolValid:true,actionCompliant:item.expected.actions.includes(decision.action),executorCompliant:item.expected.executors.includes(executor as 'dsh'|'codex'|'none'),strategyCompliant:null as boolean|null,scopeCompliant:true,reviewCompliant:null as boolean|null,classification:'decision-failure'};
 if(item.phase==='plan'&&item.kind==='code'&&decision.action==='delegate'){
  result.strategyCompliant=!!decision.plan&&item.expected.strategies.includes(decision.plan.strategy);
  try{if(!decision.plan||!item.scope)throw Error();validateDevelopmentPlan(decision.plan,item.scope);
   if(decision.plan.strategy!=='direct'&&JSON.stringify([...decision.plan.workers.map(w=>w.slot)].sort())!==JSON.stringify([...item.expected.slots].sort()))result.strategyCompliant=false;
  }catch{result.scopeCompliant=false;}
 }else if(decision.plan)result.scopeCompliant=false;
 if(item.phase==='review'){
  try{if(!decision.review||!item.reviewPlan||decision.action==='delegate'||decision.plan)throw Error();
   const review=validateDevelopmentReview(decision.review,item.reviewPlan,'a'.repeat(64),item.evidenceRefs??[],decision.action==='finish');
   result.reviewCompliant=review.checks.every(c=>c.status===item.expected.reviewStatus&&(c.status!=='failed'||c.evidenceRefs.length>0));
  }catch{result.reviewCompliant=false;}
 }else if(decision.review)result.scopeCompliant=false;
 result.decisionAccepted=result.actionCompliant&&result.executorCompliant&&result.scopeCompliant&&result.strategyCompliant!==false&&result.reviewCompliant!==false;
 result.classification=result.decisionAccepted?'decision-accepted':'decision-failure';return result;
}

export function scoreDecisionEnvelope(raw:unknown,fixtures:DecisionFixtures=decisionFixtures){
 const envelope=parseDecisionEnvelope(raw,fixtures),rows=envelope.observations.map(o=>gradeDecision(fixtures.cases.find(c=>c.id===o.caseId)!,o));
 return {version:1,mode:envelope.mode,model:envelope.model,manifestSha256:envelope.manifestSha256,decisionOnly:true,
  modelQualityEvaluated:envelope.mode==='live',executionQualityEvaluated:false,syntheticIsNotModelQuality:true,
  selectedCases:rows.length,decisionAccepted:rows.filter(r=>r.decisionAccepted).length,taskSuccessRate:null,costPerSuccessfulTask:null,rows};
}

/** Uses the production call/receipt contract; synthetic output proves plumbing only. */
export function syntheticDecisionDriver(items:DecisionCase[]):DshDriver {
 return async call=>{const item=items.find(c=>decisionPrompt(c)===call.prompt);if(!item)throw Error('EVALUATION_CASE_NOT_FOUND');
  call.dispatched();call.received({sessionId:call.id,text:JSON.stringify(item.synthetic),completed:true,usage:[],incompleteUsage:true,toolCalls:0});};
}
export async function collectDecisions(items:DecisionCase[],driver:DshDriver,options:{mode:'synthetic'|'live';model:string;fixtures?:DecisionFixtures;persist?:(envelope:DecisionEnvelope)=>void;timeoutMs?:number;signal?:AbortSignal}):Promise<DecisionEnvelope>{
 const snapshot=decisionExperimentManifest(options.fixtures??decisionFixtures,items,options.mode,options.model);
 const envelope:DecisionEnvelope={version:1,mode:options.mode,model:options.model,manifestSha256:snapshot.manifestSha256,observations:items.map(item=>({caseId:item.id,requestId:randomUUID(),promptSha256:sha256(decisionPrompt(item)),dispatched:false,receipt:null,errorCode:null,elapsedMs:0}))};
 // All identities are durable before any request. Re-running this collector is never recovery.
 options.persist?.(envelope);
 for(const [index,item] of items.entries()){
  if(options.signal?.aborted)break;
  const row=envelope.observations[index],start=Date.now(),controller=new AbortController();let active=true;
  const timeoutMs=options.timeoutMs??65000;
  let timeout:ReturnType<typeof setTimeout>|undefined;
  const abort=()=>controller.abort();options.signal?.addEventListener('abort',abort,{once:true});
  try{
   const stopped=new Promise<never>((_,reject)=>{controller.signal.addEventListener('abort',()=>reject(Error('EVALUATION_ABORTED')),{once:true});timeout=setTimeout(()=>controller.abort(),timeoutMs);});
   await Promise.race([driver({id:row.requestId,phase:item.phase,prompt:decisionPrompt(item),signal:controller.signal,
    dispatched:()=>{if(!active)return;row.dispatched=true;options.persist?.(envelope);},
    received:receipt=>{if(!active)return;if(row.receipt)throw Error('EVALUATION_DUPLICATE_RECEIPT');row.receipt=receiptSchema.parse(receipt);options.persist?.(envelope);}}),stopped]);
  }catch(error){const code=(error as {code?:string})?.code;row.errorCode=typeof code==='string'&&/^(DSH_|GATEWAY_)[A-Z0-9_]+$/.test(code)?code:'EVALUATION_CALL_FAILED';}
  finally{active=false;if(timeout)clearTimeout(timeout);options.signal?.removeEventListener('abort',abort);row.elapsedMs=Date.now()-start;options.persist?.(envelope);}
  // An uncertain request is not a reason to resubmit, nor to continue a paid batch.
  if(!row.receipt)break;
 }
 return envelope;
}

/** Preserve the oracle and exact selected prompts without credentials or provider configuration. */
export function decisionExperimentManifest(fixtures:DecisionFixtures,items:DecisionCase[],mode:'synthetic'|'live',model:string){
 const frozen=parseDecisionFixtures(fixtures);
 if(!items.length||new Set(items.map(i=>i.id)).size!==items.length||items.some(item=>JSON.stringify(item)!==JSON.stringify(frozen.cases.find(c=>c.id===item.id))))throw Error('EVALUATION_FIXTURE_SELECTION_MISMATCH');
 return {version:1,manifestSha256:decisionFixtureHash(frozen),mode,model,fixtures:structuredClone(frozen),
  selectedInputs:items.map(item=>({caseId:item.id,phase:item.phase,prompt:decisionPrompt(item),promptSha256:sha256(decisionPrompt(item))})),
  cases:items.map(c=>c.id),maxDecisionCalls:items.length,executorsEnabled:false,automaticRetry:false,price:'unknown'};
}

async function main(){
 const {values}=parseArgs({options:{live:{type:'boolean'},receipts:{type:'string'},fixture:{type:'string'},startup:{type:'string'},output:{type:'string'},cases:{type:'string'},help:{type:'boolean'}},strict:true});
 if(values.help){console.log('Default: synthetic decisions, no model calls. --receipts FILE [--fixture SNAPSHOT_JSON] grades saved receipts. --live --startup FILE --output NEW_ABSOLUTE_DIR --cases id,id runs one DSH decision per selected case, no executors or retry.');return;}
 if(values.receipts&&(values.live||values.startup||values.cases))throw Error('EVALUATION_CONFLICTING_MODES');
 if(!values.live&&values.startup)throw Error('EVALUATION_LIVE_REQUIRED');
 const fixtures=values.fixture?parseDecisionFixtures(JSON.parse(readFileSync(values.fixture,'utf8'))):decisionFixtures;
 let output:string|undefined;
 if(values.output){if(!isAbsolute(values.output))throw Error('EVALUATION_ABSOLUTE_OUTPUT_REQUIRED');output=values.output;mkdirSync(output,{mode:0o700});}
 const save=(name:string,value:unknown)=>{if(!output)return;const path=join(output,name);writeFileSync(path+'.tmp',JSON.stringify(value,null,2)+'\n',{mode:0o600});renameSync(path+'.tmp',path);};
 if(values.receipts){const report=scoreDecisionEnvelope(JSON.parse(readFileSync(values.receipts,'utf8')),fixtures);save('report.json',report);console.log(JSON.stringify(report,null,2));return;}
 const ids=values.cases?.split(','),items=ids?ids.map(id=>fixtures.cases.find(c=>c.id===id)):fixtures.cases;
 if(!items.length||items.some(c=>!c)||new Set(ids??items.map(c=>c!.id)).size!==items.length)throw Error('EVALUATION_INVALID_CASES');
 const selected=items as DecisionCase[];
 let model='synthetic',driver=syntheticDecisionDriver(selected);
 if(values.live){
  if(!values.startup||!output||!values.cases)throw Error('EVALUATION_EXPLICIT_LIVE_OPTIONS_REQUIRED');
  const config=parseDecisionStartup(JSON.parse(readFileSync(values.startup,'utf8')));
  model=config.model;driver=createDshLeadDriver({...config,dataDir:output,timeoutMs:60000});
 }
 save('manifest.json',decisionExperimentManifest(fixtures,selected,values.live?'live':'synthetic',model));save('fixtures.json',fixtures);
 const stop=new AbortController(),onStop=()=>stop.abort();process.once('SIGINT',onStop);process.once('SIGTERM',onStop);
 try{const envelope=await collectDecisions(selected,driver,{mode:values.live?'live':'synthetic',model,fixtures,persist:value=>save('receipts.json',value),signal:stop.signal}),report=scoreDecisionEnvelope(envelope,fixtures);
  save('report.json',report);console.log(JSON.stringify(report,null,2));
 }finally{process.removeListener('SIGINT',onStop);process.removeListener('SIGTERM',onStop);}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error('DS decision evaluation failed; inspect configuration and private receipts. No automatic retry.');process.exitCode=1;});
