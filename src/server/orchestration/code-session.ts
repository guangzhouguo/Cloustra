import type {TaskFiles} from './task-files.js';
import type {DshDevelopmentPlan} from '../../shared/dsh-development.js';
import {runSessions,guideRun} from './agent-sessions.js';
import type {SessionGuidanceInput} from '../../shared/agent-session.js';
import {validateWorkflowReuse} from './workflow-memory.js';
import type {WorkflowReuse} from '../../shared/workflow-memory.js';
import {EconomicsLedger} from './economics-ledger.js';
import {economicsPolicySchema} from './economics-policy.js';
import {economicsReport} from './economics-report.js';
import {minimalMainInput} from './economics-context.js';
import type {EconomicsPolicy} from '../../shared/code-economics.js';
import { defaultCodeGatewayContract, validateGatewayContract, type GatewayContract } from './gateway-contract.js';
import { createGatewayAdapterFactory } from './gateway.js';
import type { GatewayCredentialSource } from './gateway-credentials.js';
/** Trusted local host entrypoint. Code contracts are deliberately not accepted by HTTP/model tools. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {privatePath} from '../../shared/private-files.mjs';
import {createPrivateDirectory} from './private-storage.js';
import { isAbsolute, join } from 'node:path';
import { acquireInstanceLock } from '../instance.js';
import { codeFault, codeHash, safeCodeDirectory, validateCodeContract, type CodeContract } from './code-contract.js';
import { prepareCodeRepository } from './code-workspace.js';
import { OrchestrationStore } from './store.js';
import { createOwnedAdapterFactory } from './owned-runtime.js';
import { OrchestrationRuntime, type AdapterFactory } from './runtime.js';
import type { RunSnapshot } from './types.js';
interface SessionIdentity {workflow?:WorkflowReuse;version:1;kind:'butler-controlled-code-v1'|'butler-controlled-code-v2';economics?:EconomicsPolicy;runId:string;binarySha256:string;model:string;contractHash:string;gateway?:{contract:GatewayContract;credentialSource:GatewayCredentialSource}}
const binaryHash=(p:string)=>createHash('sha256').update(readFileSync(p)).digest('hex');
export interface CodeSessionOptions {/** Product may read terminal historical sessions after a Codex update; never resume them. */ archivedRead?:boolean;credential?:()=>Promise<string|null>;dataDir:string;codexBin:string;/** Trusted host test seam; never populated from HTTP. */ adapterFactory?:(store:OrchestrationStore,economics?:EconomicsLedger)=>AdapterFactory}
export interface CreateCodeSessionOptions extends CodeSessionOptions {files?:TaskFiles;handoff?:{instruction:string;plan:DshDevelopmentPlan};workflow?:WorkflowReuse;economics?:EconomicsPolicy;contract:CodeContract;objective:string;model:string;gateway?:{workerModel:string;credentialSource:GatewayCredentialSource}}
export function createCodeSession(options:CreateCodeSessionOptions):SessionIdentity {
 const contract=validateCodeContract(options.contract),gateway=options.gateway?validateGatewayContract(defaultCodeGatewayContract(options.gateway.workerModel)):undefined;safeCodeDirectory(options.dataDir);
 if(existsSync(options.dataDir)||!isAbsolute(options.codexBin)||!options.objective.trim()||options.objective.length>16000||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(options.model))codeFault('CODE_INVALID_SESSION_CONFIGURATION');
 // Validate all user input and binary before the first local side effect.
 const economics=options.economics?economicsPolicySchema.parse(options.economics):undefined;
 const workflow=options.workflow?validateWorkflowReuse(options.workflow,contract):undefined;
 if(!!workflow!==!!economics?.workflowMode)codeFault('WORKFLOW_POLICY_MISMATCH');
 const binarySha256=binaryHash(options.codexBin);createPrivateDirectory(options.dataDir);
 const release=acquireInstanceLock(options.dataDir);let store:OrchestrationStore|undefined;
 try{
  prepareCodeRepository(contract);store=new OrchestrationStore(join(options.dataDir,'orchestration.sqlite'));
  const run=store.createRun({objective:options.objective,coordinationPolicy:'adaptive-v1',codeContract:contract,...(gateway?{gatewayContract:gateway}:{}),limits:{maxTasks:4,maxAttempts:2,maxParallelWorkers:2,maxMainTurns:8},executionContract:{version:2,experimentId:'controlled-code-'+randomUUID(),trialId:'local',requiredMode:'autonomous',model:options.model,effort:'low',maxSubmissions:16}},options.files);
  if(options.handoff)store.registerCodeHandoff(run.id,options.handoff.instruction,options.handoff.plan);
  const identity:SessionIdentity={...(workflow?{workflow}:{}),version:1,kind:economics?'butler-controlled-code-v2':'butler-controlled-code-v1',...(economics?{economics}:{}),runId:run.id,binarySha256,model:options.model,contractHash:codeHash(contract),...(gateway?{gateway:{contract:gateway,credentialSource:options.gateway!.credentialSource}}:{})};
  if(economics)new EconomicsLedger(join(options.dataDir,'economics.sqlite'),economics,true).close();
  writeFileSync(join(options.dataDir,'code-session.json'),JSON.stringify(identity)+'\n',{mode:0o600,flag:'wx'});return identity;
 }finally{store?.close();release();}
}
export const projectCodeInstructions=(enabled:boolean)=>enabled?'PROJECT DEVELOPMENT: Use code_files/code_search to locate relevant code, code_read (offset/limit for large files), code_patch for exact edits or code_write for small/new files (null deletes). Read the exact frozen project instructions once in code_state.contract.project.instructions; they are not repeated here. Read repository-local AGENTS.md/CONTRIBUTING.md only for rules not already supplied there, and applicable nested rules. Start with the known target paths; do not enumerate a whole tests directory for a named-file task. Batch independent tool reads when possible.\nRun code_test check=typecheck and check=unit with explicit relevant tests/*.test.ts files after the final edit. Both must pass before code_finalize. No dependency installs, browser tests, network, builds, Git merge or deployment in this adapter. Report these limits honestly.\n':'';
export class CodeSession {
 private readonly store:OrchestrationStore;
 private ledger?:EconomicsLedger;
 private readonly identity:SessionIdentity;
 private readonly release:()=>void;
 private runtime?:OrchestrationRuntime;
 private cleanupPending?:OrchestrationRuntime;
 readonly archived:boolean;
 private closed=false;
 private draining?:Promise<RunSnapshot>;
 private closing?:Promise<void>;
 constructor(private readonly options:CodeSessionOptions){
  safeCodeDirectory(options.dataDir,true);if(!isAbsolute(options.codexBin))codeFault('CODE_INVALID_SESSION_CONFIGURATION');
  const p=join(options.dataDir,'code-session.json'),s=lstatSync(p);
  if(!s.isFile()||s.nlink!==1||!privatePath(p,s)||s.size>65536)codeFault('CODE_INVALID_SESSION_IDENTITY');
  this.identity=JSON.parse(readFileSync(p,'utf8'));
  if(this.identity.version!==1||!['butler-controlled-code-v1','butler-controlled-code-v2'].includes(this.identity.kind)||((this.identity.kind==='butler-controlled-code-v2')!==!!this.identity.economics))codeFault('CODE_SESSION_IDENTITY_MISMATCH');
  this.archived=binaryHash(options.codexBin)!==this.identity.binarySha256;
  if(this.archived&&!options.archivedRead)codeFault('CODE_SESSION_IDENTITY_MISMATCH');
  const directory=lstatSync(options.dataDir);if(!privatePath(options.dataDir,directory))codeFault('UNSAFE_STORAGE');
  this.release=acquireInstanceLock(options.dataDir);
  let opened:OrchestrationStore|undefined;
  try{this.store=opened=new OrchestrationStore(join(options.dataDir,'orchestration.sqlite'));const snapshot=this.store.snapshot(this.identity.runId),run=snapshot.run;if(this.archived&&(!['completed','cancelled'].includes(run.status)||snapshot.commands.some(c=>!['completed','failed'].includes(c.status))))codeFault('CODE_SESSION_IDENTITY_MISMATCH');if(!!this.identity.workflow!==!!this.identity.economics?.workflowMode)codeFault('WORKFLOW_POLICY_MISMATCH');if(this.identity.workflow)validateWorkflowReuse(this.identity.workflow,run.codeContract!);if(!run.codeContract||codeHash(run.codeContract)!==this.identity.contractHash||run.executionContract?.model!==this.identity.model||codeHash(run.gatewayContract??null)!==codeHash(this.identity.gateway?.contract??null))codeFault('CODE_SESSION_IDENTITY_MISMATCH');}
  catch(e){opened?.close();this.release();throw e;}
  try{if(this.identity.economics)this.ledger=new EconomicsLedger(join(options.dataDir,'economics.sqlite'),this.identity.economics);}catch(e){this.store.close();this.release();throw e;}
 }
 cancel(reason:string,requestId:string=randomUUID()){if(this.archived)codeFault('CODE_ARCHIVED_SESSION_READ_ONLY');this.store.requestUiCancel(this.identity.runId,{requestId,reason});return this.runtime?.requestCancellation(this.identity.runId)??Promise.resolve();}
 pause(requestId:string){if(this.archived)codeFault('CODE_ARCHIVED_SESSION_READ_ONLY');this.store.requestUiPause(this.identity.runId,{requestId},!!this.runtime);}
 paused(){return this.store.uiState(this.identity.runId).control.pauseRequested;}
 resumeIntent(requestId:string){if(this.paused())this.store.requestUiResume(this.identity.runId,{requestId:'code-resume:'+requestId,mode:'continuous'});}
 snapshot():RunSnapshot {return this.store.snapshot(this.identity.runId);}
 agentSessions(){return runSessions(this.store,this.identity.runId,this.runtime);}
 guide(input:SessionGuidanceInput){if(this.archived)codeFault('CODE_ARCHIVED_SESSION_READ_ONLY');return guideRun(this.store,this.identity.runId,input,this.runtime);}
 reviews(){return this.store.codeReviews(this.identity.runId);}
 gatewayRequests(){return this.store.gatewayReceipts(this.identity.runId);}
 receipts(){return this.store.codeRecords(this.identity.runId);}
 sharedFileReadReview(digest:string){return this.store.sharedFileReadReview(this.identity.runId,digest);}
 workerExecutionEvidence(){return this.store.workerExecutionEvidence(this.identity.runId);}
 handoff(instruction:string,plan?:DshDevelopmentPlan,allowedProofs?:string[]){
  if(this.archived)codeFault('CODE_ARCHIVED_SESSION_READ_ONLY');
  // Historical tasks may already have dispatched before handoffs were recorded. Never retrofit their immutable inputs.
  if(!plan&&!this.store.codeRecord(this.identity.runId,'dsh-handoff')&&this.snapshot().commands.some(c=>c.status!=='queued'))return;
  return this.store.registerCodeHandoff(this.identity.runId,instruction,plan,allowedProofs);
 }
 queueDeliveryCorrection(digest:string,feedback:string){if(this.archived)codeFault('CODE_ARCHIVED_SESSION_READ_ONLY');if(this.runtime||this.cleanupPending)codeFault('CODE_SESSION_BUSY');this.store.queueDeliveryCorrection(this.identity.runId,digest,feedback);}
 retry(commandId:string,reason:string,requestId:string=randomUUID(),fromWorkerCheckpoint=false){if(this.archived)codeFault('CODE_ARCHIVED_SESSION_READ_ONLY');return this.store.requestUiRetry(this.identity.runId,{requestId,commandId,reason},!this.runtime&&!this.cleanupPending,fromWorkerCheckpoint);}
 recovery(){return this.store.recovery(this.identity.runId,!this.runtime&&!this.cleanupPending);}
 /** Explicit host recovery only; a cleanup failure with no submission can use the existing retry ledger. */
 recoverUnsubmittedCleanup(requestId:string){
  if(this.archived||this.runtime||this.cleanupPending||this.closed)return;
  const snapshot=this.snapshot(),recovery=this.recovery();
  if(['completed','cancelled'].includes(snapshot.run.status))return;
  for(const command of snapshot.commands)if(command.status==='failed'&&command.submissionState==='not_started'&&command.errorCode==='CODEX_PROCESS_CLEANUP_FAILED'&&recovery[command.id]?.retryable)
   this.retry(command.id,'所属进程已清理；原请求确认未提交，按原合同恢复。',requestId+':'+command.id);
 }
 measurements(){return this.store.measurements(this.identity.runId);}
 private syncEconomics(){
  if(!this.ledger)return;
  const snap=this.snapshot(),measurements=this.measurements(),requests=this.gatewayRequests();
  for(const call of this.ledger.calls()){
   if(call.provider==='codex'){
    const c=snap.commands.find(c=>c.id===call.commandId),m=measurements.commands.find(c=>c.commandId===call.commandId);
    this.ledger.settle(call.key,m?.tokens??null,!!c&&['completed','failed'].includes(c.status)&&m?.usageStatus==='observed'&&m.reasonCode===null,m?.recordedFinishedAt??null,Date.now(),m?.responseCount??null);
   }else{
    const receipt=requests.find(r=>r.commandId===call.commandId&&(r.repairRound??0)===call.round);
    const finished=snap.events.filter(e=>e.type==='gateway.request'&&e.payload.commandId===call.commandId&&(Number(e.payload.round??0)===call.round)&&['completed','rejected'].includes(String(e.payload.state))).at(-1)?.createdAt??null;
    this.ledger.settle(call.key,receipt?.usage??null,!!receipt&&['completed','rejected'].includes(receipt.state),finished,Date.now(),receipt?.responseId?1:null);
   }
  }
 }
 economics(finalVerified:boolean,acceptance:{decision:string}|null){this.syncEconomics();return this.ledger?{...economicsReport(this.ledger,this.snapshot(),this.reviews(),finalVerified,acceptance),...(this.ledger.policy.receiptMode?{contextReceipts:this.receipts().filter(r=>r.key.startsWith('context-projection:')).map(r=>r.value)}:{})}:undefined;}
 async drain(reconcileOnly=false):Promise<RunSnapshot>{
  if(this.archived)codeFault('CODE_ARCHIVED_SESSION_READ_ONLY');
  if(binaryHash(this.options.codexBin)!==this.identity.binarySha256)codeFault('CODE_SESSION_IDENTITY_MISMATCH');
  if(this.closed||this.runtime)codeFault('CODE_SESSION_BUSY');
  if(this.cleanupPending){
   if(!reconcileOnly)codeFault('CODE_RECOVERY_REQUIRED');
   await this.cleanupPending.stop();this.cleanupPending=undefined;
  }
  const base={workflowMode:this.ledger?.policy.workflowMode,receiptMode:this.ledger?.policy.receiptMode??(this.snapshot().run.codeContract?.project?'compact-v1':undefined),dataDir:this.options.dataDir,dbPath:join(this.options.dataDir,'orchestration.sqlite'),codexBin:this.options.codexBin};
  const factory=this.options.adapterFactory?.(this.store,this.ledger)??(this.identity.gateway?createGatewayAdapterFactory({...base,store:this.store,credentialForCommand:this.options.credential,credentialSource:this.identity.gateway.credentialSource,economics:this.ledger}):createOwnedAdapterFactory(base));
  const handoff=this.store.codeRecord(this.identity.runId,'dsh-handoff');
  const project=this.snapshot().run.codeContract?.project;
  const projectInput=projectCodeInstructions(!!project);
  const handoffInput=(input:string)=>projectInput+(handoff?'宿主已确认的执行策略（不扩大合同权限，必须遵守任务槽位与验收标准）：\n'+JSON.stringify(handoff)+'\n\n'+input:input);
  const runtime=this.runtime=new OrchestrationRuntime(this.store,factory,{reconcileOnly,shouldPause:()=>!reconcileOnly&&this.paused(),
   submissionInput:(c,s)=>c.role==='main'?handoffInput(this.ledger?.policy.contextMode==='minimal'?minimalMainInput(c,s,this.ledger?.policy,this.identity.workflow):c.input):c.input,
   beforeSubmission:(c,_s,input,fileContextLength)=>{if(!this.ledger||this.identity.gateway&&c.role==='worker')return;this.syncEconomics();
    const result=this.ledger.admit({key:c.id+':codex',commandId:c.id,role:c.role,provider:'codex',model:this.identity.model,round:0,input,fullInputChars:(c.role==='main'?handoffInput(c.input):c.input).length+fileContextLength});if(!result.allowed)codeFault(result.reason!);},
   afterMeasurement:()=>this.syncEconomics()});
  const done=this.draining=runtime.drain(this.identity.runId);
  try{return await done;}finally{
   try{await runtime.stop();}catch(error){this.cleanupPending=runtime;throw error;}
   finally{this.runtime=undefined;if(this.draining===done)this.draining=undefined;this.syncEconomics();}
  }
 }
 close():Promise<void>{return this.closing??=(async()=>{this.closed=true;const done=this.draining;try{await this.runtime?.stop();await this.cleanupPending?.stop();await done?.catch(()=>{});}finally{this.ledger?.close();this.store.close();this.release();}})();}
}
