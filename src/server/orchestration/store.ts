import {privatePath} from '../../shared/private-files.mjs';
import {createPrivateDirectory} from './private-storage.js';
import {readTaskFile} from './dsh-butler-plugin/file-tools.js';
import {fileSummary,type TaskFiles} from './task-files.js';
import {assertExecutorFileReceipts,taskFileDispatch} from './task-file-dispatch.js';
import {projectSharedFileReadReview,projectWorkerExecutionEvidence,type WorkerExecutionEvidence} from './worker-execution-evidence.js';
import type {DshCodeHandoff,DshDevelopmentPlan} from '../../shared/dsh-development.js';
import type {NativeRunOwner} from './types.js';
import type {AgentActivity,AgentGuidance,SessionGuidanceInput} from '../../shared/agent-session.js';
import {validateDevelopmentPlan} from './dsh-development.js';
import {validateCodeAssessment} from './code-assessment-criteria.js';
import type {CodeReviewRecord} from '../../shared/code-assessment.js';
import { validateGatewayContract, gatewayHash, type GatewayContract } from './gateway-contract.js';
import type { GatewayReceipt } from './deepseek-adapter.js';
import { assertCodeFinalEvidence } from './code-workspace.js';
import {requiredWorkerSlots, codeHash, validateCodeContract, type CodeContract } from './code-contract.js';
import {createHash, randomUUID} from 'node:crypto';
import {chmodSync, closeSync, lstatSync, mkdirSync, openSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {DatabaseSync, type SQLInputValue} from 'node:sqlite';
import type {
  AnswerQuestionInput, ArtifactRecord, CancelTaskInput, ClarificationBinding, ClarificationRecord, CommandRecord, CompleteInput, DelegateInput, DependencyBinding, EventRecord, Lease, PlanRunInput, ReviewInput, RunStrategy,
  RunExecutionContract, RunLimits, RunRecord, RunSnapshot, ScheduleInput, TaskRecord, ToolScope, UpdateTaskInput, EffectiveClarificationRecord, UserInputRecord, UserInputResolutionRecord, ResolveQuestionInput, PeerConsultationRecord, PeerReplyRecord, PeerReviewRecord, ConsultPeerInput, ReviewPeerInput, RunCancellationRecord, CommandUsageRead, CommandUsageObservation, StoredCommandUsage, ResponseUsageRecord,
} from './types.js';
import {mainInput,workerInput} from './prompts.js';
import {loadLeadSkill} from './lead-skill.js';
import {MAX_USAGE_READS,MAX_USAGE_RESPONSES,projectExecutionMeasurements,validateCommandUsageRead} from './execution-measurements.js';
import type {AcceptOrchestrationRequest,CancelOrchestrationRequest,CreateOrchestrationRequest,OrchestrationAcceptance,OrchestrationCommandRecovery,ResumeOrchestrationRequest,RetryOrchestrationRequest,SubmitOrchestrationInputRequest,OrchestrationUserInputControl} from '../../shared/orchestration.js';

const EXECUTION_CONTRACT_SCHEMA = `CREATE TRIGGER IF NOT EXISTS runs_execution_contract_immutable
  BEFORE UPDATE ON runs WHEN json_extract(OLD.body,'$.executionContract') IS NOT json_extract(NEW.body,'$.executionContract')
  BEGIN SELECT RAISE(ABORT,'Execution contracts are immutable'); END;`;
function executionContract(value:RunExecutionContract):RunExecutionContract {
  object(value,['version','experimentId','trialId','requiredMode','model','effort','maxSubmissions']);
  if(![1,2].includes(value.version)||!['direct','delegated',...(value.version===2?['autonomous']:[])].includes(value.requiredMode)||value.effort!=='low'
    ||typeof value.model!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.model))throw fault('INVALID_INPUT','Invalid execution contract.',400);
  return {version:value.version,experimentId:id(value.experimentId),trialId:id(value.trialId),requiredMode:value.requiredMode,
    model:value.model,effort:'low',maxSubmissions:integer(value.maxSubmissions,1,64)};
}
const APPLICATION_ID = 0x4d424f31;
const DEFAULT_LIMITS: RunLimits = {maxTasks:4,maxAttempts:2,maxMainTurns:8,maxParallelWorkers:2};
const ACTIVE_COMMANDS = new Set(['dispatching','acked','unknown']);
const checkpointIntegrationInstructions='Continue integration in a fresh main thread using the existing main worktree. Read code_state, inspect the submitted worker publications, respect recorded reviews and integrations, and verify the final tree. Do not delegate completed work again.';
/** Historical failed ancestors remain evidence, while only failed leaves block progress. */
export function unresolvedFailures(snapshot:RunSnapshot):CommandRecord[] {
  return snapshot.commands.filter(command=>command.status==='failed'&&!command.supersededBy);
}
function retryBlockIsRecoverable(snapshot:RunSnapshot):boolean {
  const {run}=snapshot;
  if(run.status!=='blocked')return run.status==='running';
  if(run.blockedByCommandId!==undefined)return snapshot.commands.some(command=>command.id===run.blockedByCommandId&&command.status==='failed');
  return ['MAIN_TURN_FAILED','WORKER_FAILED','INVALID_AGENT_RESULT'].includes(run.blockedReason??'');
}
function consultationRetryQueueError(snapshot:RunSnapshot):'PEER_BATCH_CONFLICT'|'WORKER_CAPACITY'|null {
  const queued=snapshot.commands.filter(command=>command.status==='queued');
  if(queued.some(command=>command.role!=='worker'||command.kind!=='consultation'))return 'PEER_BATCH_CONFLICT';
  return queued.length>=snapshot.run.limits.maxParallelWorkers?'WORKER_CAPACITY':null;
}
export function commandRecovery(snapshot:RunSnapshot,command:CommandRecord,allowRetry=true):OrchestrationCommandRecovery {
  const {run}=snapshot,task=snapshot.tasks.find(task=>task.id===command.taskId);
  const remainingAttempts=command.kind==='consultation'?Math.max(0,(run.peerPolicy?.maxAttemptsPerConsultation??0)-(command.consultationAttempt??0)):command.role==='main'?Math.max(0,run.limits.maxMainTurns-run.mainTurns):Math.max(0,run.limits.maxAttempts-(task?.attempt??command.attempt??0));
  let leaf=command;
  const visited=new Set<string>();
  while(leaf.supersededBy&&!visited.has(leaf.id)){
    visited.add(leaf.id);
    const next=snapshot.commands.find(item=>item.id===leaf.supersededBy);if(!next)break;leaf=next;
  }
  const kind:OrchestrationCommandRecovery['kind']=command.supersededBy?(leaf.status==='completed'?'resolved':'retry_queued'):
    ACTIVE_COMMANDS.has(command.status)?(command.submissionState==='not_started'?'not_submitted':'unknown'):
    command.status==='failed'?(command.submissionState==='not_started'?'not_submitted':command.errorCode==='TURN_INTERRUPTED'?'interrupted':'failed'):
    command.status==='queued'&&command.retryOf?'retry_queued':'none';
  const retryable=allowRetry&&command.status==='failed'&&!command.supersededBy&&remainingAttempts>0&&retryBlockIsRecoverable(snapshot)
    &&!snapshot.commands.some(item=>ACTIVE_COMMANDS.has(item.status))
    &&(command.kind!=='consultation'||consultationRetryQueueError(snapshot)===null)
    &&(command.role==='main'||command.kind==='consultation'&&!!task&&task.status==='accepted'&&task.attempt===command.attempt&&task.revision===command.taskRevision||command.kind!=='consultation'&&!!task&&task.status==='failed'&&task.attempt===command.attempt&&task.revision===command.taskRevision);
  return {kind,retryable,reasonCode:command.errorCode,remainingAttempts,retryOf:command.retryOf??null,supersededBy:command.supersededBy??null};
}
const RETRY_SCHEMA = `CREATE TABLE IF NOT EXISTS command_retries(
  source_command_id TEXT PRIMARY KEY REFERENCES commands(id),target_command_id TEXT NOT NULL UNIQUE REFERENCES commands(id),
  run_id TEXT NOT NULL REFERENCES runs(id),request_id TEXT NOT NULL UNIQUE REFERENCES ui_requests(request_id),reason TEXT NOT NULL);`;
const CANCELLATION_SCHEMA = `
  CREATE TABLE run_cancellations(run_id TEXT PRIMARY KEY REFERENCES runs(id),request_id TEXT NOT NULL UNIQUE REFERENCES ui_requests(request_id),
    requested_at INTEGER NOT NULL,reason TEXT NOT NULL);
  CREATE TRIGGER run_cancellations_no_update BEFORE UPDATE ON run_cancellations BEGIN SELECT RAISE(ABORT,'Run cancellations are immutable'); END;
  CREATE TRIGGER run_cancellations_no_delete BEFORE DELETE ON run_cancellations BEGIN SELECT RAISE(ABORT,'Run cancellations are immutable'); END;`;
const USAGE_SCHEMA = `
  CREATE TABLE command_usage_responses(source TEXT NOT NULL, response_id TEXT NOT NULL,command_id TEXT NOT NULL REFERENCES commands(id),
    run_id TEXT NOT NULL REFERENCES runs(id),thread_id TEXT NOT NULL,turn_id TEXT NOT NULL,body TEXT NOT NULL CHECK(json_valid(body)),
    payload_hash TEXT NOT NULL,recorded_at INTEGER NOT NULL,PRIMARY KEY(source,response_id));
  CREATE INDEX command_usage_responses_run ON command_usage_responses(run_id,command_id);
  CREATE TABLE command_usage_reads(sequence INTEGER PRIMARY KEY AUTOINCREMENT,command_id TEXT NOT NULL REFERENCES commands(id),
    run_id TEXT NOT NULL REFERENCES runs(id),thread_id TEXT NOT NULL,turn_id TEXT NOT NULL,read_hash TEXT NOT NULL,
    body TEXT NOT NULL CHECK(json_valid(body)),recorded_at INTEGER NOT NULL);
  CREATE INDEX command_usage_reads_run ON command_usage_reads(run_id,command_id,sequence);
  CREATE TRIGGER command_usage_responses_no_update BEFORE UPDATE ON command_usage_responses BEGIN SELECT RAISE(ABORT,'Usage responses are immutable'); END;
  CREATE TRIGGER command_usage_responses_no_delete BEFORE DELETE ON command_usage_responses BEGIN SELECT RAISE(ABORT,'Usage responses are immutable'); END;
  CREATE TRIGGER command_usage_reads_no_update BEFORE UPDATE ON command_usage_reads BEGIN SELECT RAISE(ABORT,'Usage observations are immutable'); END;
  CREATE TRIGGER command_usage_reads_no_delete BEFORE DELETE ON command_usage_reads BEGIN SELECT RAISE(ABORT,'Usage observations are immutable'); END;`;
const UI_SCHEMA = `
  CREATE TABLE ui_controls(run_id TEXT PRIMARY KEY REFERENCES runs(id),body TEXT NOT NULL CHECK(json_valid(body)));
  CREATE TABLE ui_requests(request_id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),kind TEXT NOT NULL,payload_hash TEXT NOT NULL,response TEXT NOT NULL CHECK(json_valid(response)));
  CREATE TABLE ui_acceptances(run_id TEXT PRIMARY KEY REFERENCES runs(id),body TEXT NOT NULL CHECK(json_valid(body)));`;
const CLARIFICATION_SCHEMA = `
  CREATE TABLE clarifications(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),task_id TEXT NOT NULL REFERENCES tasks(id),
    source_command_id TEXT NOT NULL UNIQUE REFERENCES commands(id),status TEXT NOT NULL CHECK(status IN ('pending','answered','unresolved')),
    body TEXT NOT NULL CHECK(json_valid(body)));
  CREATE INDEX clarifications_task ON clarifications(run_id,task_id,status);
  CREATE TRIGGER clarifications_reply_immutable BEFORE UPDATE ON clarifications WHEN OLD.status!='pending'
    BEGIN SELECT RAISE(ABORT,'Clarification replies are immutable'); END;
  CREATE TRIGGER clarifications_no_delete BEFORE DELETE ON clarifications BEGIN SELECT RAISE(ABORT,'Clarifications are immutable'); END;`;
const USER_INPUT_SCHEMA = `
  CREATE TABLE user_inputs(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),question_id TEXT NOT NULL REFERENCES clarifications(id),
    sequence INTEGER NOT NULL CHECK(sequence IN (1,2)),body TEXT NOT NULL CHECK(json_valid(body)),UNIQUE(question_id,sequence));
  CREATE TABLE user_input_resolutions(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),question_id TEXT NOT NULL REFERENCES clarifications(id),
    input_id TEXT NOT NULL UNIQUE REFERENCES user_inputs(id),command_id TEXT NOT NULL REFERENCES commands(id),body TEXT NOT NULL CHECK(json_valid(body)));
  CREATE TRIGGER user_inputs_no_update BEFORE UPDATE ON user_inputs BEGIN SELECT RAISE(ABORT,'User inputs are immutable'); END;
  CREATE TRIGGER user_inputs_no_delete BEFORE DELETE ON user_inputs BEGIN SELECT RAISE(ABORT,'User inputs are immutable'); END;
  CREATE TRIGGER user_input_resolutions_no_update BEFORE UPDATE ON user_input_resolutions BEGIN SELECT RAISE(ABORT,'Input resolutions are immutable'); END;
  CREATE TRIGGER user_input_resolutions_no_delete BEFORE DELETE ON user_input_resolutions BEGIN SELECT RAISE(ABORT,'Input resolutions are immutable'); END;`;
const PEER_SCHEMA = `
  CREATE TABLE peer_consultations(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),question_id TEXT NOT NULL UNIQUE REFERENCES clarifications(id),body TEXT NOT NULL CHECK(json_valid(body)));
  CREATE TABLE peer_replies(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),consultation_id TEXT NOT NULL UNIQUE REFERENCES peer_consultations(id),command_id TEXT NOT NULL UNIQUE REFERENCES commands(id),body TEXT NOT NULL CHECK(json_valid(body)));
  CREATE TABLE peer_reviews(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),consultation_id TEXT NOT NULL UNIQUE REFERENCES peer_consultations(id),reply_id TEXT NOT NULL UNIQUE REFERENCES peer_replies(id),body TEXT NOT NULL CHECK(json_valid(body)));
  ${['peer_consultations','peer_replies','peer_reviews'].map(table=>`CREATE TRIGGER ${table}_no_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'Peer records are immutable'); END;
    CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'Peer records are immutable'); END;`).join('\n')}
  DROP INDEX command_task_attempt;
  CREATE UNIQUE INDEX command_task_attempt ON commands(task_id,attempt,COALESCE(json_extract(body,'$.workerRound'),0)) WHERE role='worker' AND json_extract(body,'$.kind') IS NULL;
  CREATE UNIQUE INDEX command_consultation_attempt ON commands(json_extract(body,'$.consultationId'),json_extract(body,'$.consultationAttempt')) WHERE json_extract(body,'$.kind')='consultation';`;
export interface UiRunControl {
  intent:'idle'|'running'|'paused';
  pauseRequested:boolean;
  activeRequestId:string|null;
  lastError:string|null;
  updatedAt:number;
}
const fault = (code:string, message:string, status=409) => Object.assign(new Error(message), {code,status});
const digest = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function text(value:unknown, max:number, label='text'):string {
  if(typeof value!=='string'||!value.trim()||value.length>max||value.includes('\0'))throw fault('INVALID_INPUT',`Invalid ${label}.`,400);
  return value;
}
function id(value:unknown):string {
  const result=text(value,200,'identifier');
  if(result.trim()!==result||/[\u0000-\u001f\u007f]/u.test(result))throw fault('INVALID_INPUT','Invalid identifier.',400);
  return result;
}
function integer(value:unknown,min:number,max:number):number {
  if(!Number.isSafeInteger(value)||Number(value)<min||Number(value)>max)throw fault('INVALID_INPUT','Invalid numeric limit.',400);
  return Number(value);
}
function object(value:unknown, keys:string[]):Record<string,unknown> {
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!keys.includes(key)))throw fault('INVALID_INPUT','Invalid input fields.',400);
  return value as Record<string,unknown>;
}
function code(value:unknown):string {
  const result=text(value,100,'error code');
  if(!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/u.test(result))throw fault('INVALID_INPUT','Invalid error code.',400);
  return result;
}
function limits(value:unknown):RunLimits {
  const input=value===undefined?{}:object(value,['maxTasks','maxAttempts','maxMainTurns','maxParallelWorkers']);
  return {
    maxTasks:integer(input.maxTasks??DEFAULT_LIMITS.maxTasks,1,4),
    maxAttempts:integer(input.maxAttempts??DEFAULT_LIMITS.maxAttempts,1,2),
    maxMainTurns:integer(input.maxMainTurns??DEFAULT_LIMITS.maxMainTurns,1,16),
    maxParallelWorkers:integer(input.maxParallelWorkers??DEFAULT_LIMITS.maxParallelWorkers,1,4),
  };
}
function dependencies(value:unknown):string[] {
  if(!Array.isArray(value)||value.length>3)throw fault('INVALID_INPUT','Invalid task dependencies.',400);
  const result=value.map(id).sort();
  if(new Set(result).size!==result.length)throw fault('INVALID_INPUT','Task dependencies must be unique.',400);
  return result;
}
function bindings(value:unknown):DependencyBinding[] {
  if(!Array.isArray(value)||value.length>3)throw fault('INVALID_INPUT','Invalid dependency bindings.',400);
  const result=value.map(value=>{
    const input=object(value,['taskId','taskRevision','attempt','resultId','sha256']);
    if(typeof input.sha256!=='string'||!/^[a-f0-9]{64}$/.test(input.sha256))throw fault('INVALID_INPUT','Invalid artifact digest.',400);
    return {taskId:id(input.taskId),taskRevision:integer(input.taskRevision,1,16),attempt:integer(input.attempt,1,2),resultId:id(input.resultId),sha256:input.sha256};
  }).sort((a,b)=>a.taskId.localeCompare(b.taskId));
  if(new Set(result.map(value=>value.taskId)).size!==result.length)throw fault('INVALID_INPUT','Dependency bindings must be unique.',400);
  return result;
}
function questionBindings(value:unknown):ClarificationBinding[] {
  if(!Array.isArray(value)||value.length>2)throw fault('INVALID_INPUT','Invalid clarification bindings.',400);
  const result=value.map(value=>{
    const input=object(value,['questionId','sha256']);
    if(typeof input.sha256!=='string'||!/^[a-f0-9]{64}$/.test(input.sha256))throw fault('INVALID_INPUT','Invalid clarification digest.',400);
    return {questionId:id(input.questionId),sha256:input.sha256};
  }).sort((a,b)=>a.questionId.localeCompare(b.questionId));
  if(new Set(result.map(value=>value.questionId)).size!==result.length)throw fault('INVALID_INPUT','Clarification bindings must be unique.',400);
  return result;
}
export function clarificationDigest(record:ClarificationRecord):string {
  if(record.status!=='answered'||record.reply?.decision!=='answer')throw fault('CLARIFICATION_NOT_ANSWERED','Only answered clarification context has a digest.');
  return digest({id:record.id,runId:record.runId,taskId:record.taskId,taskRevision:record.taskRevision,attempt:record.attempt,
    workerRound:record.workerRound,sourceCommandId:record.sourceCommandId,question:record.question,status:record.status,
    createdAt:record.createdAt,reply:record.reply});
}
function inputDigest(record:UserInputRecord):string {const {sha256:_hash,...body}=record;return digest(body);}
function resolutionDigest(question:ClarificationRecord,inputs:UserInputRecord[],previous:UserInputResolutionRecord[],record:UserInputResolutionRecord):string {
  const {sha256:_hash,...body}=record;
  return digest({question,userInputs:inputs,previousResolutions:previous,resolution:body});
}
function peerRequestDigest(record:PeerConsultationRecord):string {const {sha256:_hash,...body}=record;return digest(body);}
function peerReplyDigest(request:PeerConsultationRecord,record:PeerReplyRecord):string {const {sha256:_hash,...body}=record;return digest({requestSha256:request.sha256,reply:body});}
function peerReviewDigest(request:PeerConsultationRecord,reply:PeerReplyRecord,record:PeerReviewRecord):string {const {sha256:_hash,...body}=record;return digest({requestSha256:request.sha256,replySha256:reply.sha256,review:body});}
function validatePeerLedger(snapshot:RunSnapshot):void {
  const requests=snapshot.peerConsultations??[],replies=snapshot.peerReplies??[],reviews=snapshot.peerReviews??[];
  if(!snapshot.run.peerPolicy&&(requests.length||replies.length||reviews.length))throw fault('STORAGE_CORRUPT','Peer records require a peer policy.');
  for(const request of requests){
    const {question,sourceTask,targetTask,targetArtifact}=request.context;
    if(request.runId!==snapshot.run.id||request.sha256!==peerRequestDigest(request)||question.runId!==request.runId||sourceTask.runId!==request.runId||targetTask.runId!==request.runId||targetArtifact.runId!==request.runId
      ||question.id!==request.questionId||question.taskId!==sourceTask.id||sourceTask.id!==request.sourceTaskId||targetTask.id!==request.targetTaskId||sourceTask.id===targetTask.id
      ||targetTask.status!=='accepted'||targetTask.resultId!==targetArtifact.id||targetArtifact.id!==request.targetResultId||targetArtifact.taskId!==targetTask.id||targetArtifact.attempt!==targetTask.attempt||targetArtifact.taskRevision!==targetTask.revision
      ||!snapshot.commands.some(command=>command.id===request.requestedByCommandId&&command.role==='main'))throw fault('STORAGE_CORRUPT','Peer request context is invalid.');
  }
  for(const reply of replies){
    const request=requests.find(value=>value.id===reply.consultationId),command=snapshot.commands.find(value=>value.id===reply.commandId);
    if(!request||reply.runId!==snapshot.run.id||!command||command.kind!=='consultation'||command.consultationId!==request.id||command.consultationAttempt!==reply.consultationAttempt||command.status!=='completed'
      ||reply.terminalHash!==digest({status:'completed',text:command.output})||reply.sha256!==peerReplyDigest(request,reply))throw fault('STORAGE_CORRUPT','Peer reply context is invalid.');
  }
  for(const review of reviews){
    const request=requests.find(value=>value.id===review.consultationId),reply=replies.find(value=>value.id===review.replyId&&value.consultationId===review.consultationId);
    if(!request||!reply||review.runId!==snapshot.run.id||review.sha256!==peerReviewDigest(request,reply,review)||review.decision==='adopt'&&reply.decision!=='answer'
      ||!snapshot.commands.some(command=>command.id===review.commandId&&command.role==='main'))throw fault('STORAGE_CORRUPT','Peer review context is invalid.');
  }
}
export function pendingPeerConsultations(snapshot:RunSnapshot):PeerConsultationRecord[] {
  validatePeerLedger(snapshot);return (snapshot.peerConsultations??[]).filter(request=>!snapshot.commands.some(command=>command.consultationId===request.id));
}
export function unreviewedPeerReplies(snapshot:RunSnapshot):PeerReplyRecord[] {
  validatePeerLedger(snapshot);return (snapshot.peerReplies??[]).filter(reply=>!(snapshot.peerReviews??[]).some(review=>review.replyId===reply.id));
}
export function unresolvedPeerConsultations(snapshot:RunSnapshot):PeerConsultationRecord[] {
  validatePeerLedger(snapshot);return (snapshot.peerConsultations??[]).filter(request=>!(snapshot.peerReviews??[]).some(review=>review.consultationId===request.id));
}
export function peerEvidenceForQuestion(snapshot:RunSnapshot,question:ClarificationRecord):{consultation:PeerConsultationRecord;reply:PeerReplyRecord;review:PeerReviewRecord}[] {
  validatePeerLedger(snapshot);
  return (question.reply?.peerBindings??[]).map(binding=>{
    const consultation=snapshot.peerConsultations?.find(value=>value.id===binding.consultationId&&value.questionId===question.id),reply=snapshot.peerReplies?.find(value=>value.id===binding.replyId&&value.consultationId===binding.consultationId),review=snapshot.peerReviews?.find(value=>value.id===binding.reviewId&&value.consultationId===binding.consultationId);
    if(!consultation||!reply||!review||review.replyId!==reply.id||review.sha256!==binding.sha256||review.decision!=='adopt'||question.reply?.commandId!==review.commandId||question.reply.text!==review.text)throw fault('STORAGE_CORRUPT','The adopted peer context is invalid.');
    return {consultation,reply,review};
  });
}
/** Derive an answered view without altering the original immutable unable reply. */
export function effectiveClarification(snapshot:RunSnapshot,question:ClarificationRecord):EffectiveClarificationRecord {
  if(question.runId!==snapshot.run.id)throw fault('STORAGE_CORRUPT','Clarification belongs to another run.');
  if(question.status==='answered'){
    if(question.reply?.peerBindings)peerEvidenceForQuestion(snapshot,question);
    if(question.sha256!==clarificationDigest(question))throw fault('STORAGE_CORRUPT','Clarification digest is invalid.');
    return question;
  }
  if(!snapshot.run.userInputPolicy)return question;
  const inputs=(snapshot.userInputs??[]).filter(value=>value.questionId===question.id).sort((a,b)=>a.sequence-b.sequence);
  const resolutions=(snapshot.userInputResolutions??[]).filter(value=>value.questionId===question.id);
  if(!inputs.length&&!resolutions.length)return question;
  if(question.status!=='unresolved'||question.reply?.decision!=='unable')throw fault('STORAGE_CORRUPT','User input has no original unable reply.');
  const previous:UserInputResolutionRecord[]=[];
  let accepted:UserInputResolutionRecord|undefined;
  for(const [index,input] of inputs.entries()){
    if(accepted||index>=2||input.sequence!==index+1||input.runId!==question.runId||input.taskId!==question.taskId||input.taskRevision!==question.taskRevision||input.attempt!==question.attempt||input.workerRound!==question.workerRound||input.sha256!==inputDigest(input))throw fault('STORAGE_CORRUPT','User input context is invalid.');
    const matches=resolutions.filter(value=>value.inputId===input.id);
    if(matches.length>1||(!matches.length&&index<inputs.length-1))throw fault('STORAGE_CORRUPT','User input review order is invalid.');
    const resolution=matches[0];
    if(resolution){
      if(resolution.runId!==question.runId||!['answer','unable'].includes(resolution.decision)||resolution.sha256!==resolutionDigest(question,inputs.slice(0,index+1),previous,resolution)
        ||!snapshot.commands.some(command=>command.id===resolution.commandId&&command.role==='main'&&command.runId===question.runId))throw fault('STORAGE_CORRUPT','User input resolution context is invalid.');
      previous.push(resolution);if(resolution.decision==='answer')accepted=resolution;
    }
  }
  if(previous.length!==resolutions.length)throw fault('STORAGE_CORRUPT','User input resolution has no matching input.');
  const context={originalUnable:question.reply,userInputs:inputs,userInputResolutions:previous};
  return accepted?{...question,status:'answered',reply:{commandId:accepted.commandId,decision:'answer',text:accepted.text,evidenceBindings:accepted.evidenceBindings,createdAt:accepted.createdAt},sha256:accepted.sha256,...context}:{...question,...context};
}
export function unresolvedClarifications(snapshot:RunSnapshot):ClarificationRecord[] {
  return (snapshot.clarifications??[]).filter(question=>effectiveClarification(snapshot,question).status!=='answered');
}
export function pendingUserInputs(snapshot:RunSnapshot):UserInputRecord[] {
  for(const question of snapshot.clarifications??[])effectiveClarification(snapshot,question);
  return (snapshot.userInputs??[]).filter(input=>!(snapshot.userInputResolutions??[]).some(value=>value.inputId===input.id));
}
export function awaitingUserInput(snapshot:RunSnapshot):boolean {
  return !!snapshot.run.userInputPolicy&&!pendingUserInputs(snapshot).length&&unresolvedClarifications(snapshot).some(question=>question.status==='unresolved');
}
export function clarificationBindingsFor(snapshot:RunSnapshot,task:TaskRecord):ClarificationBinding[] {
  return (snapshot.clarifications??[]).filter(value=>value.taskId===task.id&&value.taskRevision===task.revision).map(value=>effectiveClarification(snapshot,value)).filter(value=>value.status==='answered').map(value=>{
    if(value.runId!==snapshot.run.id||task.runId!==snapshot.run.id||value.attempt>task.attempt||value.workerRound>=(task.workerRound??0)
      ||!value.sha256)throw fault('CLARIFICATION_BINDING_MISMATCH','The clarification context does not match this task.');
    return {questionId:value.id,sha256:value.sha256!};
  }).sort((a,b)=>a.questionId.localeCompare(b.questionId));
}
export function finalReportDigest(snapshot:RunSnapshot):string|null {
  const {run,tasks,artifacts}=snapshot;
  if(run.status!=='completed'||!run.finalReport||!run.ownContribution)return null;
  const accepted=tasks.filter(task=>task.status==='accepted').map(task=>{
    const artifact=artifacts.find(value=>value.id===task.resultId);
    if(!artifact||artifact.taskId!==task.id||artifact.attempt!==task.attempt||artifact.taskRevision!==task.revision)throw fault('STORAGE_CORRUPT','The completed report has an invalid artifact binding.');
    if(run.interaction&&(artifact.workerRound!==(task.workerRound??0)||digest(artifact.clarificationBindings??[])!==digest(clarificationBindingsFor(snapshot,task))))throw fault('STORAGE_CORRUPT','The completed report has an invalid clarification binding.');
    return {taskId:task.id,taskRevision:task.revision,attempt:task.attempt,resultId:artifact.id,sha256:artifact.sha256};
  }).sort((a,b)=>a.taskId.localeCompare(b.taskId));
  if(run.leadPolicy){
    if(!run.strategy||!['direct','delegated'].includes(run.strategy.mode))throw fault('STORAGE_CORRUPT','The adaptive report has no valid strategy.');
    if(run.strategy.mode==='direct'){
      if(tasks.length||snapshot.commands.some(command=>command.role==='worker'))throw fault('STORAGE_CORRUPT','A direct report cannot contain delegated work.');
    }else if(!accepted.length||tasks.some(task=>task.status!=='accepted'&&task.status!=='cancelled'))throw fault('STORAGE_CORRUPT','The delegated report has unfinished tasks.');
    if(run.executionContract&&run.executionContract.requiredMode!=='autonomous'&&run.strategy.mode!==run.executionContract.requiredMode)throw fault('STORAGE_CORRUPT','The completed strategy violates its execution contract.');
    const report={leadPolicy:run.leadPolicy,strategy:run.strategy,...(run.gatewayContract?{gatewayContract:run.gatewayContract}:{}),...(run.codeContract?{codeContractHash:digest(run.codeContract),codeResult:run.codeResult}:{}),...(run.executionContract?{executionContract:run.executionContract}:{}),report:run.finalReport,ownContribution:run.ownContribution,accepted};
    if(run.interaction){
      if(run.userInputPolicy){
        if(unresolvedClarifications(snapshot).length)throw fault('STORAGE_CORRUPT','The completed report has unresolved clarification context.');
        if(run.peerPolicy&&unresolvedPeerConsultations(snapshot).length)throw fault('STORAGE_CORRUPT','The completed report has unreviewed peer context.');
        return digest({...report,interaction:run.interaction,userInputPolicy:run.userInputPolicy,
          ...(run.peerPolicy?{peerPolicy:run.peerPolicy,peerConsultations:(snapshot.peerConsultations??[]).map(value=>({id:value.id,sha256:value.sha256})),peerReplies:(snapshot.peerReplies??[]).map(value=>({id:value.id,sha256:value.sha256})),peerReviews:(snapshot.peerReviews??[]).map(value=>({id:value.id,sha256:value.sha256}))}:{}),
          clarifications:(snapshot.clarifications??[]).map(value=>({questionId:value.id,sha256:effectiveClarification(snapshot,value).sha256})).sort((a,b)=>a.questionId.localeCompare(b.questionId)),
          userInputs:(snapshot.userInputs??[]).map(value=>({id:value.id,sha256:value.sha256})),userInputResolutions:(snapshot.userInputResolutions??[]).map(value=>({id:value.id,sha256:value.sha256}))});
      }
      if((snapshot.clarifications??[]).some(value=>value.status!=='answered'||value.sha256!==clarificationDigest(value)))throw fault('STORAGE_CORRUPT','The completed report has unresolved clarification context.');
      return digest({...report,interaction:run.interaction,clarifications:(snapshot.clarifications??[]).map(value=>({questionId:value.id,sha256:value.sha256})).sort((a,b)=>a.questionId.localeCompare(b.questionId))});
    }
    return digest(report);
  }
  if(!accepted.length||tasks.some(task=>task.status!=='accepted'&&task.status!=='cancelled'))throw fault('STORAGE_CORRUPT','The completed report has unfinished tasks.');
  return digest({report:run.finalReport,ownContribution:run.ownContribution,accepted});
}

/**
 * Dedicated control-plane database. All public mutations are synchronous
 * transactions; external work must happen after they return.
 */
export class OrchestrationStore {
  private readonly db:DatabaseSync;
  private readonly now:()=>number;
  private closed=false;

  constructor(filename:string,options:{now?:()=>number}={}) {
    this.now=options.now??Date.now;
    let path=filename;
    if(filename!==':memory:'){
      path=resolve(text(filename,4096,'database path'));
      const directory=dirname(path);
      createPrivateDirectory(directory);
      const parent=lstatSync(directory);
      if(!parent.isDirectory()||parent.isSymbolicLink()||!privatePath(directory,parent))throw fault('UNSAFE_STORAGE','The database requires a private dedicated directory.',400);
      try{
        const existing=lstatSync(path);
        if(!existing.isFile()||existing.isSymbolicLink()||existing.nlink!==1||process.platform==='win32'&&!privatePath(path,existing))throw fault('UNSAFE_STORAGE','The database must be a regular private file.',400);
      }catch(error){
        if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
        closeSync(openSync(path,'wx',0o600));
      }
    }
    this.db=new DatabaseSync(path);
    try{
      const application=Number(this.db.prepare('PRAGMA application_id').get()!.application_id);
      const version=Number(this.db.prepare('PRAGMA user_version').get()!.user_version);
      const tables=Number(this.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").get()!.n);
      // Check identity before changing pragmas, permissions, or application data.
      if((application!==APPLICATION_ID||![1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17].includes(version))&&(application!==0||version!==0||tables!==0))throw fault('SCHEMA_MISMATCH','This is not a supported orchestration database.',400);
      if(filename!==':memory:')chmodSync(path,0o600);
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
      if(application===0){
        this.db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE runs(id TEXT PRIMARY KEY,body TEXT NOT NULL CHECK(json_valid(body)));
          CREATE TABLE leases(run_id TEXT PRIMARY KEY REFERENCES runs(id),owner TEXT NOT NULL,epoch INTEGER NOT NULL CHECK(epoch>0),expires_at INTEGER NOT NULL);
          CREATE TABLE tasks(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),task_key TEXT NOT NULL,
            attempt INTEGER NOT NULL CHECK(attempt>0),status TEXT NOT NULL CHECK(status IN ('queued','running','submitted','accepted','failed','cancelled')),
            body TEXT NOT NULL CHECK(json_valid(body)),UNIQUE(run_id,task_key));
          CREATE TABLE commands(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),dedupe_key TEXT NOT NULL,
            role TEXT NOT NULL CHECK(role IN ('main','worker')),task_id TEXT REFERENCES tasks(id),attempt INTEGER,
            status TEXT NOT NULL CHECK(status IN ('queued','dispatching','acked','unknown','completed','failed')),epoch INTEGER,
            body TEXT NOT NULL CHECK(json_valid(body)),terminal_hash TEXT,UNIQUE(run_id,dedupe_key),
            CHECK((role='main' AND task_id IS NULL AND attempt IS NULL) OR (role='worker' AND task_id IS NOT NULL AND attempt>0)));
          CREATE UNIQUE INDEX command_task_attempt ON commands(task_id,attempt,COALESCE(json_extract(body,'$.workerRound'),0)) WHERE role='worker';
          CREATE INDEX commands_ready ON commands(run_id,status);
          CREATE TABLE artifacts(id TEXT PRIMARY KEY,run_id TEXT NOT NULL REFERENCES runs(id),task_id TEXT NOT NULL REFERENCES tasks(id),
            attempt INTEGER NOT NULL,command_id TEXT NOT NULL UNIQUE REFERENCES commands(id),body TEXT NOT NULL CHECK(json_valid(body)),UNIQUE(task_id,attempt));
          CREATE TRIGGER artifacts_no_update BEFORE UPDATE ON artifacts BEGIN SELECT RAISE(ABORT,'Artifacts are immutable'); END;
          CREATE TRIGGER artifacts_no_delete BEFORE DELETE ON artifacts BEGIN SELECT RAISE(ABORT,'Artifacts are immutable'); END;
          CREATE TABLE events(sequence INTEGER PRIMARY KEY AUTOINCREMENT,run_id TEXT NOT NULL REFERENCES runs(id),event_key TEXT NOT NULL,
            type TEXT NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),handled INTEGER NOT NULL DEFAULT 0 CHECK(handled IN (0,1)),
            created_at INTEGER NOT NULL,UNIQUE(run_id,event_key));
          CREATE INDEX events_pending ON events(run_id,handled,sequence);
          CREATE TABLE tool_requests(run_id TEXT NOT NULL REFERENCES runs(id),request_id TEXT NOT NULL,kind TEXT NOT NULL,
            payload_hash TEXT NOT NULL,response TEXT NOT NULL CHECK(json_valid(response)),PRIMARY KEY(run_id,request_id));
          ${UI_SCHEMA}
          ${RETRY_SCHEMA}
          ${CLARIFICATION_SCHEMA}
          ${USER_INPUT_SCHEMA}
          ${PEER_SCHEMA}
          ${CANCELLATION_SCHEMA}
          ${USAGE_SCHEMA}
          ${EXECUTION_CONTRACT_SCHEMA}
          PRAGMA application_id=${APPLICATION_ID}; PRAGMA user_version=12; COMMIT;`);
      }else if(version<12){
        this.transaction(()=>{
          // Recheck under the write lock, since another opener may have migrated.
          const current=Number(this.db.prepare('PRAGMA user_version').get()!.user_version);
          if(current>=12&&current<=17)return;
          if(![1,2,3,4,5,6,7,8,9,10,11].includes(current))throw fault('SCHEMA_MISMATCH','This is not a supported orchestration database.',400);
          if(this.db.prepare('SELECT 1 FROM leases WHERE expires_at>? LIMIT 1').get(this.time()))throw fault('MIGRATION_LEASE_ACTIVE','An active controller must release its lease before migration.');
          if(current===1)this.db.exec(`UPDATE runs SET body=json_set(body,'$.limits.maxParallelWorkers',1);
            UPDATE tasks SET body=json_set(body,'$.revision',1,'$.dependsOnTaskIds',json('[]'));
            UPDATE commands SET body=json_set(body,'$.taskRevision',CASE WHEN role='worker' THEN 1 ELSE NULL END,'$.dependencyBindings',json('[]'));`);
          if(current<3){
            this.db.exec(UI_SCHEMA);
            for(const row of this.db.prepare('SELECT id FROM runs').all())this.saveUiControl(String(row.id),this.defaultUiControl());
          }
          if(current<4)this.db.exec(RETRY_SCHEMA);
          if(current<6)this.db.exec(`DROP INDEX command_task_attempt;
            CREATE UNIQUE INDEX command_task_attempt ON commands(task_id,attempt,COALESCE(json_extract(body,'$.workerRound'),0)) WHERE role='worker';
            ${CLARIFICATION_SCHEMA}
            PRAGMA user_version=6;`);
          if(current<7)this.db.exec(`${USER_INPUT_SCHEMA} PRAGMA user_version=7;`);
          if(current<8)this.db.exec(`${PEER_SCHEMA} PRAGMA user_version=8;`);
          if(current<9)this.db.exec(`${CANCELLATION_SCHEMA} PRAGMA user_version=9;`);
          if(current<10)this.db.exec(USAGE_SCHEMA);
          this.db.exec(`${EXECUTION_CONTRACT_SCHEMA} PRAGMA user_version=12;`);
          // Immutable artifacts and request receipts retain their original bytes.
        });
      }
      if(Number(this.db.prepare('PRAGMA user_version').get()!.user_version)<13)this.transaction(()=>{
        if(this.db.prepare('SELECT 1 FROM leases WHERE expires_at>? LIMIT 1').get(this.time()))throw fault('MIGRATION_LEASE_ACTIVE','An active controller must release its lease before migration.');
        this.db.exec(`CREATE TABLE IF NOT EXISTS code_state(run_id TEXT NOT NULL REFERENCES runs(id),key TEXT NOT NULL,body TEXT NOT NULL CHECK(json_valid(body)),PRIMARY KEY(run_id,key));
          CREATE TRIGGER IF NOT EXISTS immutable_code_contract BEFORE UPDATE OF body ON runs
          WHEN json_extract(OLD.body,'$.codeContract') IS NOT json_extract(NEW.body,'$.codeContract')
          BEGIN SELECT RAISE(ABORT,'immutable code contract'); END;
          PRAGMA user_version=13;`);
      });
      if(Number(this.db.prepare('PRAGMA user_version').get()!.user_version)<14)this.transaction(()=>{
        if(this.db.prepare('SELECT 1 FROM leases WHERE expires_at>? LIMIT 1').get(this.time()))throw fault('MIGRATION_LEASE_ACTIVE','An active controller must release its lease before migration.');
        this.db.exec(`CREATE TABLE IF NOT EXISTS gateway_requests(command_id TEXT PRIMARY KEY REFERENCES commands(id),run_id TEXT NOT NULL REFERENCES runs(id),body TEXT NOT NULL CHECK(json_valid(body)));
          CREATE TRIGGER IF NOT EXISTS immutable_gateway_contract BEFORE UPDATE OF body ON runs
          WHEN json_extract(OLD.body,'$.gatewayContract') IS NOT json_extract(NEW.body,'$.gatewayContract')
          BEGIN SELECT RAISE(ABORT,'immutable gateway contract'); END;
          CREATE TRIGGER IF NOT EXISTS gateway_no_delete BEFORE DELETE ON gateway_requests BEGIN SELECT RAISE(ABORT,'Gateway evidence is immutable'); END;
          CREATE TRIGGER IF NOT EXISTS gateway_terminal_immutable BEFORE UPDATE OF body ON gateway_requests
          WHEN json_extract(OLD.body,'$.state') IN ('completed','rejected') AND json_remove(OLD.body,'$.cancel') IS NOT json_remove(NEW.body,'$.cancel')
          BEGIN SELECT RAISE(ABORT,'Gateway terminal evidence is immutable'); END;
          PRAGMA user_version=14;`);
      });
      if(Number(this.db.prepare('PRAGMA user_version').get()!.user_version)<15)this.transaction(()=>{
        if(this.db.prepare('SELECT 1 FROM leases WHERE expires_at>? LIMIT 1').get(this.time()))throw fault('MIGRATION_LEASE_ACTIVE','An active controller must release its lease before migration.');
        this.db.exec(`CREATE TRIGGER IF NOT EXISTS immutable_gateway_code_state BEFORE UPDATE OF body ON code_state
          WHEN (OLD.key LIKE 'gateway-code-input:%' OR OLD.key LIKE 'gateway-code-outcome:%') AND OLD.body IS NOT NEW.body
          BEGIN SELECT RAISE(ABORT,'immutable Gateway code evidence'); END;
          CREATE TRIGGER IF NOT EXISTS no_delete_gateway_code_state BEFORE DELETE ON code_state
          WHEN OLD.key LIKE 'gateway-code-input:%' OR OLD.key LIKE 'gateway-code-outcome:%'
          BEGIN SELECT RAISE(ABORT,'immutable Gateway code evidence'); END;
          PRAGMA user_version=15;`);
      });
      if(Number(this.db.prepare('PRAGMA user_version').get()!.user_version)<16)this.transaction(()=>{
        if(this.db.prepare('SELECT 1 FROM leases WHERE expires_at>? LIMIT 1').get(this.time()))throw fault('MIGRATION_LEASE_ACTIVE','An active controller must release its lease before migration.');
        this.db.exec(`CREATE TABLE IF NOT EXISTS gateway_code_rounds(command_id TEXT NOT NULL REFERENCES commands(id),round INTEGER NOT NULL CHECK(round BETWEEN 1 AND 4),run_id TEXT NOT NULL REFERENCES runs(id),body TEXT NOT NULL CHECK(json_valid(body)),PRIMARY KEY(command_id,round));
          CREATE TRIGGER IF NOT EXISTS repair_no_delete BEFORE DELETE ON gateway_code_rounds BEGIN SELECT RAISE(ABORT,'immutable repair evidence'); END;
          CREATE TRIGGER IF NOT EXISTS repair_no_replace BEFORE INSERT ON gateway_code_rounds WHEN EXISTS(SELECT 1 FROM gateway_code_rounds WHERE command_id=NEW.command_id AND round=NEW.round) BEGIN SELECT RAISE(ABORT,'repair intent already exists'); END;
          CREATE TRIGGER IF NOT EXISTS repair_terminal_immutable BEFORE UPDATE OF body ON gateway_code_rounds WHEN json_extract(OLD.body,'$.state') IN ('completed','rejected') AND json_remove(OLD.body,'$.cancel') IS NOT json_remove(NEW.body,'$.cancel') BEGIN SELECT RAISE(ABORT,'immutable repair terminal'); END;
          CREATE TRIGGER IF NOT EXISTS repair_state_immutable BEFORE UPDATE OF body ON code_state WHEN OLD.key LIKE 'gateway-code-repair-%' AND OLD.body IS NOT NEW.body BEGIN SELECT RAISE(ABORT,'immutable repair context'); END;
          CREATE TRIGGER IF NOT EXISTS repair_state_no_delete BEFORE DELETE ON code_state WHEN OLD.key LIKE 'gateway-code-repair-%' BEGIN SELECT RAISE(ABORT,'immutable repair context'); END;
          CREATE TRIGGER IF NOT EXISTS repair_identity_immutable BEFORE UPDATE ON gateway_code_rounds WHEN OLD.command_id IS NOT NEW.command_id OR OLD.round IS NOT NEW.round OR OLD.run_id IS NOT NEW.run_id OR json_extract(OLD.body,'$.requestId') IS NOT json_extract(NEW.body,'$.requestId') OR json_extract(OLD.body,'$.contextSha256') IS NOT json_extract(NEW.body,'$.contextSha256') BEGIN SELECT RAISE(ABORT,'immutable repair identity'); END;
          CREATE TRIGGER IF NOT EXISTS repair_state_no_replace BEFORE INSERT ON code_state WHEN NEW.key LIKE 'gateway-code-repair-%' AND EXISTS(SELECT 1 FROM code_state WHERE run_id=NEW.run_id AND key=NEW.key AND body IS NOT NEW.body) BEGIN SELECT RAISE(ABORT,'immutable repair context'); END;
          PRAGMA user_version=16;`);
      });
      if(Number(this.db.prepare('PRAGMA user_version').get()!.user_version)<17)this.transaction(()=>{
        if(this.db.prepare('SELECT 1 FROM leases WHERE expires_at>? LIMIT 1').get(this.time()))throw fault('MIGRATION_LEASE_ACTIVE','An active controller must release its lease before migration.');
        this.db.exec(`CREATE TABLE IF NOT EXISTS code_reviews(run_id TEXT NOT NULL REFERENCES runs(id),id TEXT NOT NULL,task_id TEXT NOT NULL REFERENCES tasks(id),result_id TEXT NOT NULL UNIQUE REFERENCES artifacts(id),reviewer_command_id TEXT NOT NULL REFERENCES commands(id),body TEXT NOT NULL CHECK(json_valid(body)),PRIMARY KEY(run_id,id));
          CREATE TRIGGER IF NOT EXISTS code_reviews_no_update BEFORE UPDATE ON code_reviews BEGIN SELECT RAISE(ABORT,'immutable code review'); END;
          CREATE TRIGGER IF NOT EXISTS code_reviews_no_delete BEFORE DELETE ON code_reviews BEGIN SELECT RAISE(ABORT,'immutable code review'); END;
          CREATE TRIGGER IF NOT EXISTS code_reviews_no_replace BEFORE INSERT ON code_reviews WHEN EXISTS(SELECT 1 FROM code_reviews WHERE (run_id=NEW.run_id AND id=NEW.id) OR result_id=NEW.result_id) BEGIN SELECT RAISE(ABORT,'immutable code review'); END;
          PRAGMA user_version=17;`);
      });
      // Also protect identity when reopening an early schema16 draft. No task or
      // body migration: existing immutable round evidence retains exact bytes.
      this.db.exec(`CREATE TRIGGER IF NOT EXISTS repair_state_identity_immutable BEFORE UPDATE ON code_state
        WHEN OLD.key LIKE 'gateway-code-repair-%' AND (OLD.run_id IS NOT NEW.run_id OR OLD.key IS NOT NEW.key)
        BEGIN SELECT RAISE(ABORT,'immutable repair identity'); END;`);
    }catch(error){this.db.close();throw error;}
  }

  private time(){return integer(this.now(),0,Number.MAX_SAFE_INTEGER-300000);}
  private transaction<T>(run:()=>T):T {
    if(this.closed)throw fault('STORE_CLOSED','The orchestration store is closed.');
    this.db.exec('BEGIN IMMEDIATE');
    try{const value=run();this.db.exec('COMMIT');return value;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  private one<T>(sql:string,...args:SQLInputValue[]):T|undefined {
    const row=this.db.prepare(sql).get(...args);
    if(!row)return undefined;
    try{return JSON.parse(String(row.body)) as T;}catch{throw fault('STORAGE_CORRUPT','Stored orchestration data is invalid.');}
  }
  private normalize<T>(table:'tasks'|'commands'|'artifacts',value:T):T {
    if(table==='commands'){
      const command=value as CommandRecord;
      command.submissionState??='legacy_unknown';
      command.retryOf=this.db.prepare('SELECT source_command_id FROM command_retries WHERE target_command_id=?').get(command.id)?.source_command_id as string??null;
      command.supersededBy=this.db.prepare('SELECT target_command_id FROM command_retries WHERE source_command_id=?').get(command.id)?.target_command_id as string??null;
    }
    if(table==='artifacts'){
      const artifact=value as ArtifactRecord;
      artifact.taskRevision??=1;artifact.dependencyBindings??=[];
    }
    return value;
  }
  private many<T>(table:'tasks'|'commands'|'artifacts',runId:string):T[] {
    return this.db.prepare(`SELECT body FROM ${table} WHERE run_id=? ORDER BY rowid`).all(runId).map(row=>{
      try{return this.normalize(table,JSON.parse(String(row.body)) as T);}catch{throw fault('STORAGE_CORRUPT','Stored orchestration data is invalid.');}
    });
  }
  private run(runId:string):RunRecord {
    const run=this.one<RunRecord>('SELECT body FROM runs WHERE id=?',id(runId));
    if(!run)throw fault('RUN_NOT_FOUND','The run does not exist.',404);
    if(run.executionContract)executionContract(run.executionContract);
    return run;
  }
  private task(runId:string,taskId:string):TaskRecord {
    const task=this.one<TaskRecord>('SELECT body FROM tasks WHERE id=? AND run_id=?',id(taskId),runId);
    if(!task)throw fault('TASK_NOT_FOUND','The task does not belong to this run.',404);
    return task;
  }
  private command(runId:string,commandId:string):CommandRecord {
    const command=this.one<CommandRecord>('SELECT body FROM commands WHERE id=? AND run_id=?',id(commandId),runId);
    if(!command)throw fault('COMMAND_NOT_FOUND','The command does not belong to this run.',404);
    return this.normalize('commands',command);
  }
  private artifact(runId:string,resultId:string):ArtifactRecord {
    const value=this.one<ArtifactRecord>('SELECT body FROM artifacts WHERE id=? AND run_id=?',id(resultId),runId);
    if(!value)throw fault('ARTIFACT_NOT_FOUND','The artifact does not belong to this run.',404);
    return this.normalize('artifacts',value);
  }
  private clarification(runId:string,questionId:string):ClarificationRecord {
    const record=this.one<ClarificationRecord>('SELECT body FROM clarifications WHERE id=? AND run_id=?',id(questionId),runId);
    if(!record)throw fault('CLARIFICATION_NOT_FOUND','The clarification does not belong to this run.',404);
    return record;
  }
  private questions(runId:string):ClarificationRecord[] {
    return this.db.prepare('SELECT body FROM clarifications WHERE run_id=? ORDER BY rowid').all(runId).map(row=>JSON.parse(String(row.body)) as ClarificationRecord);
  }
  private validateGraph(runId:string,taskId:string,dependsOnTaskIds:string[]){
    const tasks=this.many<TaskRecord>('tasks',runId),graph=new Map(tasks.map(task=>[task.id,task.dependsOnTaskIds]));
    for(const dependency of dependsOnTaskIds){
      if(dependency===taskId)throw fault('DEPENDENCY_CYCLE','A task cannot depend on itself.');
      const task=tasks.find(task=>task.id===dependency);
      if(!task)throw fault('DEPENDENCY_NOT_FOUND','A dependency must belong to this run.');
      if(task.status==='cancelled')throw fault('DEPENDENCY_CANCELLED','A cancelled task cannot be a dependency.');
    }
    graph.set(taskId,dependsOnTaskIds);
    const visiting=new Set<string>(),visited=new Set<string>();
    const visit=(current:string)=>{
      if(visiting.has(current))throw fault('DEPENDENCY_CYCLE','Task dependencies must form an acyclic graph.');
      if(visited.has(current))return;
      visiting.add(current);
      for(const dependency of graph.get(current)??[])visit(dependency);
      visiting.delete(current);visited.add(current);
    };
    for(const current of graph.keys())visit(current);
  }
  private currentBindings(task:TaskRecord):DependencyBinding[] {
    return task.dependsOnTaskIds.map(dependency=>{
      const source=this.task(task.runId,dependency);
      if(source.status!=='accepted'||!source.resultId)throw fault('DEPENDENCIES_NOT_ACCEPTED','Every dependency must have an accepted result before dispatch.');
      const artifact=this.artifact(task.runId,source.resultId);
      if(artifact.taskId!==source.id||artifact.taskRevision!==source.revision||artifact.attempt!==source.attempt)throw fault('DEPENDENCY_BINDING_MISMATCH','An accepted dependency does not match its artifact.');
      return {taskId:source.id,taskRevision:source.revision,attempt:source.attempt,resultId:artifact.id,sha256:artifact.sha256};
    }).sort((a,b)=>a.taskId.localeCompare(b.taskId));
  }
  private checkCommandContract(command:CommandRecord,task:TaskRecord){
    if(command.kind==='consultation'){this.checkPeerCommandContract(command);return;}
    if(command.attempt!==task.attempt||command.taskRevision!==task.revision)throw fault('TASK_REVISION_MISMATCH','The command does not match the current task contract.');
    if(digest(command.dependencyBindings)!==digest(this.currentBindings(task)))throw fault('DEPENDENCY_BINDING_MISMATCH','The command dependency snapshot is no longer current.');
    const run=this.run(task.runId);
    if(run.interaction){
      if(command.workerProtocol!=='clarification-v1'||command.workerRound!==(task.workerRound??0))throw fault('WORKER_ROUND_MISMATCH','The command does not match the current worker round.');
      if(digest(command.clarificationBindings??[])!==digest(clarificationBindingsFor(this.readSnapshot(run.id),task)))throw fault('CLARIFICATION_BINDING_MISMATCH','The command clarification snapshot is no longer current.');
    }else if(command.workerProtocol!==undefined||command.workerRound!==undefined||command.clarificationBindings!==undefined)throw fault('INTERACTION_UNSUPPORTED','This run does not support worker clarification.');
  }
  private peerRequest(runId:string,consultationId:string):PeerConsultationRecord {
    const record=this.one<PeerConsultationRecord>('SELECT body FROM peer_consultations WHERE id=? AND run_id=?',id(consultationId),runId);
    if(!record)throw fault('CONSULTATION_NOT_FOUND','This consultation does not belong to the run.',404);return record;
  }
  private peerBinding(record:PeerConsultationRecord):DependencyBinding {
    const artifact=record.context.targetArtifact;return {taskId:artifact.taskId,taskRevision:artifact.taskRevision,attempt:artifact.attempt,resultId:artifact.id,sha256:artifact.sha256};
  }
  private checkPeerRequest(record:PeerConsultationRecord):void {
    const snapshot=this.readSnapshot(record.runId);validatePeerLedger(snapshot);
    const question=this.clarification(record.runId,record.questionId),source=this.task(record.runId,record.sourceTaskId),target=this.task(record.runId,record.targetTaskId),artifact=this.artifact(record.runId,record.targetResultId);
    if(!snapshot.run.peerPolicy||question.status!=='pending'||question.reply||source.status!=='queued'||source.revision!==record.context.sourceTask.revision||source.attempt!==record.context.sourceTask.attempt||(source.workerRound??0)!==(record.context.sourceTask.workerRound??0)
      ||digest(question)!==digest(record.context.question)||target.status!=='accepted'||target.resultId!==artifact.id||target.revision!==record.context.targetTask.revision||target.attempt!==record.context.targetTask.attempt||(target.workerRound??0)!==(record.context.targetTask.workerRound??0)||digest(artifact)!==digest(record.context.targetArtifact))throw fault('STALE_CONSULTATION','The frozen consultation context is no longer current.');
    this.checkCommandContract(this.command(record.runId,question.sourceCommandId),source);
    this.checkCommandContract(this.command(record.runId,artifact.commandId),target);
  }
  private checkPeerCommandContract(command:CommandRecord):PeerConsultationRecord {
    const request=this.peerRequest(command.runId,id(command.consultationId));this.checkPeerRequest(request);
    if(command.role!=='worker'||command.kind!=='consultation'||command.workerProtocol!=='consultation-v1'||command.taskId!==request.targetTaskId||command.attempt!==request.context.targetTask.attempt||command.taskRevision!==request.context.targetTask.revision
      ||command.workerRound!==(request.context.targetTask.workerRound??0)||digest(command.dependencyBindings)!==digest([this.peerBinding(request)])||digest(command.clarificationBindings??[])!==digest(request.context.targetArtifact.clarificationBindings??[]))throw fault('CONSULTATION_BINDING_MISMATCH','The command does not match the frozen consultation.');
    integer(command.consultationAttempt,1,2);return request;
  }
  private editable(task:TaskRecord,expectedRevision:number){
    if(task.revision!==expectedRevision)throw fault('TASK_REVISION_MISMATCH','The task revision is no longer current.');
    if(task.status!=='queued'||this.db.prepare('SELECT 1 FROM commands WHERE task_id=? AND attempt=?').get(task.id,task.attempt))throw fault('TASK_NOT_EDITABLE','Only an unscheduled queued task can be changed.');
    if(task.revision>=16)throw fault('REVISION_LIMIT','The task revision limit is exhausted.');
  }
  private saveRun(run:RunRecord){run.updatedAt=this.time();this.db.prepare('UPDATE runs SET body=? WHERE id=?').run(JSON.stringify(run),run.id);return run;}
  private saveTask(task:TaskRecord){this.db.prepare('UPDATE tasks SET attempt=?,status=?,body=? WHERE id=?').run(task.attempt,task.status,JSON.stringify(task),task.id);return task;}
  private saveCommand(command:CommandRecord){this.db.prepare('UPDATE commands SET status=?,epoch=?,body=? WHERE id=?').run(command.status,command.epoch,JSON.stringify(command),command.id);return command;}
  private event(runId:string,key:string,type:string,payload:Record<string,unknown>={}){
    this.db.prepare('INSERT OR IGNORE INTO events(run_id,event_key,type,payload,created_at) VALUES(?,?,?,?,?)').run(runId,key,type,JSON.stringify(payload),this.time());
  }
  private uiEvent(runId:string,key:string,type:string,payload:Record<string,unknown>={}){
    this.db.prepare('INSERT OR IGNORE INTO events(run_id,event_key,type,payload,handled,created_at) VALUES(?,?,?,?,1,?)').run(runId,key,type,JSON.stringify(payload),this.time());
  }
  private assertRunning(run:RunRecord){if(run.status!=='running')throw fault('RUN_NOT_RUNNING','The run is not accepting new work.');}
  private checkLease(lease:Pick<Lease,'runId'|'owner'|'epoch'>):RunRecord {
    id(lease.runId);id(lease.owner);integer(lease.epoch,1,Number.MAX_SAFE_INTEGER);
    const current=this.db.prepare('SELECT owner,epoch,expires_at FROM leases WHERE run_id=?').get(lease.runId);
    if(!current||current.owner!==lease.owner||current.epoch!==lease.epoch||Number(current.expires_at)<=this.time())throw fault('STALE_LEASE','The controller lease is not current.',403);
    return this.run(lease.runId);
  }
  private checkScope(scope:ToolScope):RunRecord {
    object(scope,['runId','commandId','owner','epoch']);
    const run=this.checkLease(scope);
    const command=this.command(run.id,scope.commandId);
    if(command.role!=='main'||command.epoch!==scope.epoch||!['dispatching','acked'].includes(command.status))throw fault('INVALID_SCOPE','Only the current main turn can issue this operation.',403);
    if(run.status==='cancelled')throw fault('RUN_NOT_RUNNING','A cancelled run cannot accept agent operations.');
    return run;
  }
  private block(run:RunRecord,reason:string,key:string,explicitCause?:string|null):RunRecord {
    if(run.status==='completed'||run.status==='cancelled')return run;
    const commandCause=explicitCause===undefined?(this.db.prepare('SELECT id FROM commands WHERE id=? AND run_id=?').get(key,run.id)?key:null):explicitCause;
    const independentBlock=run.blockedByCommandId===null||run.blockedByCommandId===undefined&&!['MAIN_TURN_FAILED','WORKER_FAILED','INVALID_AGENT_RESULT'].includes(run.blockedReason??'');
    if(commandCause&&run.status==='blocked'&&independentBlock&&run.blockedReason!=='DELIVERY_UNKNOWN')return run;
    run.status='blocked';run.blockedReason=reason;
    run.blockedByCommandId=commandCause;
    this.saveRun(run);
    this.event(run.id,`run.blocked:${key}`,'run.blocked',{code:reason});
    return run;
  }
  private recoverDelivery(run:RunRecord,commandId:string){
    const current=this.run(run.id);
    if(current.status==='blocked'&&current.blockedReason==='DELIVERY_UNKNOWN'
      &&!this.db.prepare("SELECT 1 FROM commands WHERE run_id=? AND status IN ('unknown','dispatching','acked') LIMIT 1").get(run.id)){
      current.status='running';current.blockedReason=null;current.blockedByCommandId=null;this.saveRun(current);
      this.event(run.id,`run.resumed:${commandId}`,'run.resumed');
    }
  }
  private defaultUiControl():UiRunControl {return {intent:'idle',pauseRequested:false,activeRequestId:null,lastError:null,updatedAt:this.time()};}
  private readUiControl(runId:string):UiRunControl {
    return this.one<UiRunControl>('SELECT body FROM ui_controls WHERE run_id=?',runId)??this.defaultUiControl();
  }
  private saveUiControl(runId:string,control:UiRunControl){
    control.updatedAt=this.time();
    this.db.prepare('INSERT INTO ui_controls VALUES(?,?) ON CONFLICT(run_id) DO UPDATE SET body=excluded.body').run(runId,JSON.stringify(control));
    return control;
  }
  private assertNoController(runId:string){
    if(this.db.prepare('SELECT 1 FROM leases WHERE run_id=? AND expires_at>?').get(runId,this.time()))throw fault('LEASE_BUSY','A controller is currently executing this run.');
  }
  private uiReceipt(requestId:string,kind:string,payload:unknown):{runId:string}|undefined {
    const prior=this.db.prepare('SELECT run_id,kind,payload_hash,response FROM ui_requests WHERE request_id=?').get(id(requestId));
    if(!prior)return;
    if(prior.kind!==kind||prior.payload_hash!==digest(payload))throw fault('REQUEST_CONFLICT','This request identifier already represents different input.');
    return JSON.parse(String(prior.response)) as {runId:string};
  }
  private recordUiReceipt(runId:string,requestId:string,kind:string,payload:unknown){
    this.db.prepare('INSERT INTO ui_requests VALUES(?,?,?,?,?)').run(requestId,runId,kind,digest(payload),JSON.stringify({runId}));
  }
  private insertRun(runId:string,objective:string,budget:RunLimits,policy?:'adaptive-v1'|'interactive-v1'|'user-input-v1'|'peer-v1',contract?:RunExecutionContract,code?:CodeContract,gateway?:GatewayContract,files?:TaskFiles):RunRecord {
    if(this.one('SELECT body FROM runs WHERE id=?',runId))throw fault('RUN_EXISTS','The run identifier already exists.');
    const now=this.time();
    const run:RunRecord={id:runId,objective,status:'running',limits:budget,mainThreadId:null,mainTurns:0,finalReport:null,ownContribution:null,blockedReason:null,createdAt:now,updatedAt:now};
    if(contract!==undefined)run.executionContract=executionContract(contract);
    if(code)run.codeContract=code;
    if(files){
      run.fileBundle=digest(files);
      this.db.exec('CREATE TABLE IF NOT EXISTS task_file_bundles(sha256 TEXT PRIMARY KEY,body TEXT NOT NULL)');
      this.db.prepare('INSERT OR IGNORE INTO task_file_bundles(sha256,body) VALUES(?,?)').run(run.fileBundle,JSON.stringify(files));
    }
    if(gateway)run.gatewayContract=gateway;
    if(policy){const {id,version,sha256}=loadLeadSkill(policy==='peer-v1'?4:policy==='user-input-v1'?3:policy==='interactive-v1'?2:1);run.leadPolicy={id,version,sha256};}
    if(policy==='interactive-v1'||policy==='user-input-v1'||policy==='peer-v1')run.interaction={version:1,maxQuestionsPerTask:2};
    if(policy==='user-input-v1'||policy==='peer-v1')run.userInputPolicy={version:1,maxSubmissionsPerQuestion:2};
    if(policy==='peer-v1')run.peerPolicy={version:1,maxConsultationsPerRun:2,maxConsultationsPerQuestion:1,maxAttemptsPerConsultation:2};
    this.db.prepare('INSERT INTO runs VALUES(?,?)').run(run.id,JSON.stringify(run));
    this.saveUiControl(run.id,this.defaultUiControl());
    this.event(run.id,'run.created','run.created');
    return run;
  }
  private tool<T>(scope:ToolScope,kind:string,requestId:string,payload:unknown,run:(record:RunRecord)=>T):T {
    return this.transaction(()=>{
      const record=this.checkScope(scope),hash=digest({kind,payload});
      const prior=this.db.prepare('SELECT kind,payload_hash,response FROM tool_requests WHERE run_id=? AND request_id=?').get(record.id,id(requestId));
      if(prior){
        if(prior.kind!==kind||prior.payload_hash!==hash)throw fault('REQUEST_CONFLICT','This request identifier already represents different input.');
        const response=JSON.parse(String(prior.response));
        if(['delegate','review','update_task','cancel_task'].includes(kind)){response.revision??=1;response.dependsOnTaskIds??=[];}
        return response as T;
      }
      this.assertRunning(record);
      const result=run(record);
      this.db.prepare('INSERT INTO tool_requests VALUES(?,?,?,?,?)').run(record.id,requestId,kind,hash,JSON.stringify(result));
      return result;
    });
  }

  createRun(input:{id?:string;objective:string;limits?:Partial<RunLimits>;coordinationPolicy?:'adaptive-v1'|'interactive-v1'|'user-input-v1'|'peer-v1';executionContract?:RunExecutionContract;codeContract?:CodeContract;gatewayContract?:GatewayContract},files?:TaskFiles):RunRecord {
    object(input,['id','objective','limits','coordinationPolicy','executionContract','codeContract','gatewayContract']);
    if(input.executionContract!==undefined&&!input.coordinationPolicy)throw fault('INVALID_INPUT','An execution contract requires an adaptive policy.',400);
    if(input.coordinationPolicy!==undefined&&!['adaptive-v1','interactive-v1','user-input-v1','peer-v1'].includes(input.coordinationPolicy))throw fault('INVALID_INPUT','Unsupported coordination policy.',400);
    const runId=input.id===undefined?randomUUID():id(input.id),objective=text(input.objective,16000,'objective'),budget=limits(input.limits);
    const gateway=input.gatewayContract===undefined?undefined:validateGatewayContract(input.gatewayContract);
    if(gateway&&(input.coordinationPolicy!=='adaptive-v1'||gateway.version===1&&input.codeContract||gateway.version===2&&!input.codeContract))throw fault('GATEWAY_CAPABILITY_UNSUPPORTED','Gateway v1 is text only; v2 requires a controlled code contract and adaptive policy.',400);
    const code=input.codeContract===undefined?undefined:validateCodeContract(input.codeContract);
    if(code?.repair&&gateway?.version!==2)throw fault('CODE_REPAIR_PROVIDER_UNSUPPORTED','Bounded repair requires the DeepSeek code Gateway.',400);
    if(code&&!input.coordinationPolicy)throw fault('INVALID_INPUT','Code runs require an adaptive policy.',400);
    return this.transaction(()=>{
      const run=this.insertRun(runId,objective,budget,input.coordinationPolicy,input.executionContract,code,gateway,files);return run;
    });
  }
  taskFiles(scope:ToolScope):TaskFiles {
    const run=this.checkLease(scope),command=this.command(run.id,scope.commandId);
    this.assertRunning(run);
    if(command.epoch!==scope.epoch||!['dispatching','acked'].includes(command.status)||command.kind==='consultation')throw fault('INVALID_SCOPE','A current task command is required.',403);
    return this.boundTaskFiles(run);
  }
  private boundTaskFiles(run:RunRecord):TaskFiles {
    if(!run.fileBundle)throw fault('TASK_FILE_NOT_SHARED','No files were shared with this run.');
    const row=this.db.prepare('SELECT body FROM task_file_bundles WHERE sha256=?').get(run.fileBundle);
    if(!row||typeof row.body!=='string'||createHash('sha256').update(row.body).digest('hex')!==run.fileBundle)throw fault('TASK_FILE_SNAPSHOT_INVALID','The bound file snapshot is unavailable.');
    return JSON.parse(row.body);
  }
  private taskFilePlan(run:RunRecord){
    return run.codeContract?.sharedFileReadVersion?this.codeRecord<DshCodeHandoff>(run.id,'dsh-handoff')?.plan:undefined;
  }
  taskFileSubmissionContext(run:RunRecord,command:CommandRecord){
    if(!run.fileBundle||!run.codeContract||command.kind==='consultation'||run.gatewayContract&&command.role==='worker')return '';
    return taskFileDispatch(fileSummary(this.boundTaskFiles(run)),this.taskFilePlan(run),command.role);
  }
  assertPublisherFileReads(run:RunRecord,command:CommandRecord){
    const plan=this.taskFilePlan(run);
    if(!run.fileBundle||plan?.sharedFileRead!=='each-executor')return;
    assertExecutorFileReceipts(this.readSnapshot(run.id),command,fileSummary(this.boundTaskFiles(run)),plan);
  }
  callTaskFileTool(scope:ToolScope,name:string,args:unknown){
    return this.transaction(()=>{
      const value=readTaskFile(this.taskFiles(scope),name,args);
      const evidence='content' in value?{fileId:value.id,sha256:value.sha256,format:value.format,offset:value.offset,nextOffset:value.nextOffset}:{};
      // A repeated read after a sibling starts is a distinct observation of concurrency.
      const accessId=this.run(scope.runId).codeContract?.sharedFileReadVersion?randomUUID():digest({name,args});
      this.uiEvent(scope.runId,'task-files:'+scope.commandId+':'+accessId,'task.files.accessed',{commandId:scope.commandId,tool:name,...evidence});
      return value;
    });
  }
  snapshot(runId:string):RunSnapshot {
    return this.transaction(()=>this.readSnapshot(runId));
  }
  workerExecutionEvidence(runId:string):WorkerExecutionEvidence {
    return this.transaction(()=>{
      const snapshot=this.readSnapshot(runId),bundle=snapshot.run.fileBundle;
      const files=new Map<string,string>();
      if(bundle){
        const row=this.db.prepare('SELECT body FROM task_file_bundles WHERE sha256=?').get(bundle);
        if(typeof row?.body==='string'&&codeHash(row.body)===bundle)
          for(const file of JSON.parse(row.body) as TaskFiles){
            if(/^F[1-8]$/.test(file.id)&&/^[0-9a-f]{64}$/.test(file.sha256))files.set(file.id,file.sha256);
          }
      }
      return projectWorkerExecutionEvidence(snapshot,key=>this.codeRecord(runId,key),files);
    });
  }
  sharedFileReadReview(runId:string,expectedDigest:string){
    return this.transaction(()=>{
      const snapshot=this.readSnapshot(runId),bundle=snapshot.run.fileBundle;
      if(!snapshot.run.codeContract?.sharedFileReadVersion||!bundle)return undefined;
      const row=this.db.prepare('SELECT body FROM task_file_bundles WHERE sha256=?').get(bundle);
      if(typeof row?.body!=='string'||codeHash(row.body)!==bundle)return undefined;
      const files=(JSON.parse(row.body) as TaskFiles).map(({id,sha256})=>({id,sha256}));
      return projectSharedFileReadReview(snapshot,key=>this.codeRecord(runId,key),files,expectedDigest);
    });
  }
  /** Observations confer no controller/tool authority and cannot wake model work. */
  recordCommandUsage(commandId:string,value:CommandUsageRead):void {
    id(commandId);
    const read=validateCommandUsageRead(value),readHash=digest(read);
    this.transaction(()=>{
      const command=this.one<CommandRecord>('SELECT body FROM commands WHERE id=?',commandId);
      if(!command)throw fault('COMMAND_NOT_FOUND','The execution command does not exist.',404);
      if(command.threadId!==read.threadId||command.turnId!==read.turnId||command.status==='queued')throw fault('USAGE_BINDING_MISMATCH','Usage requires the exact durable command and turn.');
      // Adjacent replays are idempotent. A successful reread after a failure
      // must still append, even when its response set matches an older read.
      const existingRead=this.db.prepare('SELECT read_hash FROM command_usage_reads WHERE command_id=? ORDER BY sequence DESC LIMIT 1').get(commandId);
      if(existingRead?.read_hash===readHash)return;
      const readCount=Number(this.db.prepare('SELECT COUNT(*) AS n FROM command_usage_reads WHERE command_id=?').get(commandId)!.n);
      if(readCount>=MAX_USAGE_READS)throw fault('USAGE_LEDGER_LIMIT','Usage observation storage is at its bounded limit.');
      const now=this.time();
      for(const response of read.responses){
        const hash=digest(response),prior=this.db.prepare('SELECT command_id,thread_id,turn_id,payload_hash FROM command_usage_responses WHERE source=? AND response_id=?').get(read.source,response.responseId);
        if(prior){
          if(prior.command_id!==commandId||prior.thread_id!==read.threadId||prior.turn_id!==read.turnId||prior.payload_hash!==hash)throw fault('USAGE_RESPONSE_CONFLICT','A native response already has different immutable usage or attribution.');
          continue;
        }
        this.db.prepare('INSERT INTO command_usage_responses VALUES(?,?,?,?,?,?,?,?,?)').run(read.source,response.responseId,commandId,command.runId,read.threadId,read.turnId,JSON.stringify(response),hash,now);
      }
      const responseCount=Number(this.db.prepare('SELECT COUNT(*) AS n FROM command_usage_responses WHERE command_id=?').get(commandId)!.n);
      if(responseCount>MAX_USAGE_RESPONSES)throw fault('USAGE_LEDGER_LIMIT','Usage response storage is at its bounded limit.');
      const observation={source:read.source,sourceVersion:read.sourceVersion,status:read.status,reasonCode:read.reasonCode,responseCount:read.responses.length};
      this.db.prepare('INSERT INTO command_usage_reads(command_id,run_id,thread_id,turn_id,read_hash,body,recorded_at) VALUES(?,?,?,?,?,?,?)')
        .run(commandId,command.runId,read.threadId,read.turnId,readHash,JSON.stringify(observation),now);
    });
  }
  commandUsage(runId:string):StoredCommandUsage[] {
    return this.transaction(()=>{this.run(runId);return this.readCommandUsage(runId);});
  }
  measurements(runId:string) {
    return this.transaction(()=>projectExecutionMeasurements(this.readSnapshot(runId),this.readCommandUsage(runId)));
  }
  snapshotWithMeasurements(runId:string) {
    return this.transaction(()=>{
      const snapshot=this.readSnapshot(runId);
      return {snapshot,measurements:projectExecutionMeasurements(snapshot,this.readCommandUsage(runId))};
    });
  }
  private readCommandUsage(runId:string):StoredCommandUsage[] {
    const records=new Map<string,StoredCommandUsage>();
    for(const row of this.db.prepare('SELECT * FROM command_usage_reads WHERE run_id=? ORDER BY sequence').all(runId)){
      const commandId=String(row.command_id);
      let record=records.get(commandId);
      if(!record){record={commandId,threadId:String(row.thread_id),turnId:String(row.turn_id),responses:[],reads:[]};records.set(commandId,record);}
      record.reads.push({...JSON.parse(String(row.body)),sequence:Number(row.sequence),recordedAt:Number(row.recorded_at)} as CommandUsageObservation);
    }
    for(const row of this.db.prepare('SELECT command_id,body FROM command_usage_responses WHERE run_id=? ORDER BY rowid').all(runId)){
      records.get(String(row.command_id))?.responses.push(JSON.parse(String(row.body)) as ResponseUsageRecord);
    }
    return [...records.values()];
  }
  private readSnapshot(runId:string):RunSnapshot {
      const run=this.run(runId);
      const cancellationRow=this.db.prepare('SELECT * FROM run_cancellations WHERE run_id=?').get(run.id);
      const cancellation:RunCancellationRecord|undefined=cancellationRow?{runId:run.id,requestId:String(cancellationRow.request_id),requestedAt:Number(cancellationRow.requested_at),reason:String(cancellationRow.reason)}:undefined;
      const events:EventRecord[]=this.db.prepare('SELECT * FROM events WHERE run_id=? ORDER BY sequence').all(run.id).map(row=>({
        sequence:Number(row.sequence),runId:String(row.run_id),key:String(row.event_key),type:String(row.type),
        payload:JSON.parse(String(row.payload)) as Record<string,unknown>,handled:row.handled===1,createdAt:Number(row.created_at),
      }));
      return {run,...(cancellation?{cancellation}:{}),tasks:this.many<TaskRecord>('tasks',run.id),commands:this.many<CommandRecord>('commands',run.id),artifacts:this.many<ArtifactRecord>('artifacts',run.id),events,clarifications:this.questions(run.id),
        userInputs:this.db.prepare('SELECT body FROM user_inputs WHERE run_id=? ORDER BY rowid').all(run.id).map(row=>JSON.parse(String(row.body)) as UserInputRecord),
        userInputResolutions:this.db.prepare('SELECT body FROM user_input_resolutions WHERE run_id=? ORDER BY rowid').all(run.id).map(row=>JSON.parse(String(row.body)) as UserInputResolutionRecord),
        peerConsultations:this.db.prepare('SELECT body FROM peer_consultations WHERE run_id=? ORDER BY rowid').all(run.id).map(row=>JSON.parse(String(row.body)) as PeerConsultationRecord),
        peerReplies:this.db.prepare('SELECT body FROM peer_replies WHERE run_id=? ORDER BY rowid').all(run.id).map(row=>JSON.parse(String(row.body)) as PeerReplyRecord),
        peerReviews:this.db.prepare('SELECT body FROM peer_reviews WHERE run_id=? ORDER BY rowid').all(run.id).map(row=>JSON.parse(String(row.body)) as PeerReviewRecord)};
  }
  listRunIds(limit=50):string[] {
    integer(limit,1,100);
    return this.transaction(()=>this.db.prepare("SELECT id FROM runs ORDER BY json_extract(body,'$.updatedAt') DESC,rowid DESC LIMIT ?").all(limit).map(row=>String(row.id)));
  }
  uiState(runId:string):{control:UiRunControl;acceptance:OrchestrationAcceptance|null} {
    return this.transaction(()=>{
      this.run(runId);
      return {control:this.readUiControl(runId),acceptance:this.one<OrchestrationAcceptance>('SELECT body FROM ui_acceptances WHERE run_id=?',runId)??null};
    });
  }
  private validateOwner(owner:NativeRunOwner){
    object(owner,['kind','id','createRequestId']);id(owner.id);id(owner.createRequestId);
    if(owner.kind!=='text'||owner.createRequestId!=='smart-codex-'+owner.id)throw fault('INVALID_RUN_OWNER','Invalid host ownership.',400);
  }
  private bindOwner(runId:string,owner:NativeRunOwner){
    const old=this.codeRecord<NativeRunOwner>(runId,'host-owner-v1');
    if(old&&digest(old)!==digest(owner))throw fault('RUN_OWNER_CONFLICT','Execution already belongs to another task.');
    if(!old)this.db.prepare('INSERT INTO code_state VALUES(?,?,?)').run(runId,'host-owner-v1',JSON.stringify(owner));
  }
  ownerForRun(runId:string):NativeRunOwner|null {
    const saved=this.codeRecord<NativeRunOwner>(runId,'host-owner-v1');if(saved)return saved;
    // Old releases already used this exact, host-reserved create key. This is a
    // read-only compatibility projection, never a title or objective match.
    const receipt=this.db.prepare("SELECT request_id FROM ui_requests WHERE run_id=? AND kind='create'").get(runId);
    const key=receipt&&String(receipt.request_id),match=key?.match(/^smart-codex-([a-f0-9-]{36})$/);
    return match?{kind:'text',id:match[1],createRequestId:key!}:null;
  }
  findOwned(owner:NativeRunOwner):string|null {
    this.validateOwner(owner);
    const receipt=this.db.prepare("SELECT run_id FROM ui_requests WHERE request_id=? AND kind='create'").get(owner.createRequestId);
    if(!receipt)return null;const runId=String(receipt.run_id),found=this.ownerForRun(runId);
    if(!found||digest(found)!==digest(owner))throw fault('RUN_OWNER_CONFLICT','Saved execution ownership differs.');
    return runId;
  }
  hasResumeReceipt(runId:string,requestId:string):boolean {
    const receipt=this.db.prepare("SELECT run_id,payload_hash FROM ui_requests WHERE request_id=? AND kind='resume'").get(id(requestId));
    return !!receipt&&receipt.run_id===runId&&receipt.payload_hash===digest({runId,mode:'continuous'});
  }
  createUiRun(input:CreateOrchestrationRequest,direct=false,owner?:NativeRunOwner,files?:TaskFiles):{runId:string;replayed:boolean} {
    object(input,['requestId','objective','parallelWorkers']);
    const fileBundle=files&&digest(files);
    const requestId=id(input.requestId),payload={...(fileBundle?{fileBundle}:{}),objective:text(input.objective,16000,'objective'),parallelWorkers:integer(input.parallelWorkers,1,4),...(direct?{direct:true}:{})};
    if(owner){this.validateOwner(owner);if(owner.createRequestId!==requestId)throw fault('RUN_OWNER_CONFLICT','Owner must use its exact create key.');}
    return this.transaction(()=>{
      const prior=this.uiReceipt(requestId,'create',payload);if(prior){if(owner)this.bindOwner(prior.runId,owner);return {...prior,replayed:true};}
      const run=this.insertRun(randomUUID(),payload.objective+(direct?'\n宿主已限定为 direct：独立完成，不得创建 Worker、咨询 Peer 或请求用户输入。':''),limits({maxParallelWorkers:payload.parallelWorkers,...(direct?{maxMainTurns:2,maxAttempts:1}:{})}),direct?'adaptive-v1':'peer-v1',undefined,undefined,undefined,files);
      if(direct)this.db.prepare('INSERT INTO code_state VALUES(?,?,?)').run(run.id,'host-direct-v1',JSON.stringify({maxSubmissions:2}));
      this.recordUiReceipt(run.id,requestId,'create',payload);
      if(owner)this.bindOwner(run.id,owner);
      return {runId:run.id,replayed:false};
    });
  }
  retireUiRun(runId:string,successor:string){
    this.transaction(()=>{
      const old=this.codeRecord<{successor:string}>(runId,'host-handoff-v1');
      if(old){if(old.successor!==successor)throw fault('HANDOFF_CONFLICT','Another successor owns this run.');return;}
      this.assertNoController(runId);
      if(this.many<CommandRecord>('commands',runId).some(c=>!['completed','failed'].includes(c.status)))throw fault('SUPER_HANDOFF_NOT_SETTLED','Commands must be settled before ownership transfer.');
      this.db.prepare('INSERT INTO code_state VALUES(?,?,?)').run(runId,'host-handoff-v1',JSON.stringify({successor}));
    });
  }
  private inputControl(snapshot:RunSnapshot,question:ClarificationRecord,allowSubmit:boolean):OrchestrationUserInputControl {
    const inputs=(snapshot.userInputs??[]).filter(value=>value.questionId===question.id),remainingSubmissions=Math.max(0,2-inputs.length);
    const task=snapshot.tasks.find(value=>value.id===question.taskId);
    let reasonCode:string|null=null;
    if(!snapshot.run.userInputPolicy)reasonCode='USER_INPUT_UNSUPPORTED';
    else if(effectiveClarification(snapshot,question).status!=='unresolved'||question.reply?.decision!=='unable')reasonCode='QUESTION_NOT_UNRESOLVED';
    else if(pendingUserInputs(snapshot).some(value=>value.questionId===question.id))reasonCode='USER_INPUT_PENDING';
    else if(!remainingSubmissions)reasonCode='USER_INPUT_EXHAUSTED';
    else if(!allowSubmit)reasonCode='SERVICE_BUSY';
    else if(snapshot.commands.some(value=>ACTIVE_COMMANDS.has(value.status)))reasonCode='RECONCILIATION_REQUIRED';
    else if(snapshot.run.status!=='running'||unresolvedFailures(snapshot).length)reasonCode='RUN_BLOCKED';
    else if(snapshot.commands.some(value=>value.status==='queued'))reasonCode='COMMANDS_QUEUED';
    else if(!task||task.status!=='queued'||task.revision!==question.taskRevision||task.attempt!==question.attempt||(task.workerRound??0)!==question.workerRound)reasonCode='STALE_CLARIFICATION';
    else if(snapshot.run.mainTurns>=snapshot.run.limits.maxMainTurns)reasonCode='MAIN_TURN_LIMIT';
    else if(this.db.prepare('SELECT 1 FROM leases WHERE run_id=? AND expires_at>?').get(snapshot.run.id,this.time()))reasonCode='LEASE_BUSY';
    return {canSubmit:reasonCode===null,remainingSubmissions,reasonCode};
  }
  userInputControls(runId:string,allowSubmit=true):Record<string,OrchestrationUserInputControl> {
    return this.transaction(()=>{
      const snapshot=this.readSnapshot(runId);
      return Object.fromEntries((snapshot.clarifications??[]).map(question=>[question.id,this.inputControl(snapshot,question,allowSubmit)]));
    });
  }
  requestUiInput(runId:string,input:SubmitOrchestrationInputRequest,allowSubmit=true):{runId:string;replayed:boolean} {
    object(input,['requestId','questionId','expectedSubmissionCount','text']);
    const requestId=id(input.requestId),payload={runId:id(runId),questionId:id(input.questionId),expectedSubmissionCount:integer(input.expectedSubmissionCount,0,1),text:text(input.text,8000,'user input')};
    return this.transaction(()=>{
      if(this.run(runId).status==='cancelled')throw fault('RUN_NOT_RUNNING','A cancelled run cannot accept input.');
      const prior=this.uiReceipt(requestId,'input',payload);if(prior)return {...prior,replayed:true};
      const snapshot=this.readSnapshot(runId),question=this.clarification(runId,payload.questionId);
      const count=(snapshot.userInputs??[]).filter(value=>value.questionId===question.id).length;
      if(count!==payload.expectedSubmissionCount)throw fault('INPUT_COUNT_MISMATCH','The user input count changed.');
      const control=this.inputControl(snapshot,question,allowSubmit);
      if(!control.canSubmit)throw fault(control.reasonCode!,'User input is not allowed in the current state.');
      const record:UserInputRecord={id:randomUUID(),runId,questionId:question.id,taskId:question.taskId,taskRevision:question.taskRevision,
        attempt:question.attempt,workerRound:question.workerRound,sequence:(count+1) as 1|2,text:payload.text,createdAt:this.time(),sha256:''};
      record.sha256=inputDigest(record);
      this.db.prepare('INSERT INTO user_inputs VALUES(?,?,?,?,?)').run(record.id,runId,question.id,record.sequence,JSON.stringify(record));
      this.recordUiReceipt(runId,requestId,'input',payload);
      const intent=this.readUiControl(runId);intent.intent='paused';intent.pauseRequested=false;intent.activeRequestId=null;intent.lastError=null;this.saveUiControl(runId,intent);
      this.event(runId,`user_input.submitted:${record.id}`,'user_input.submitted',{inputId:record.id,questionId:question.id,taskId:question.taskId,sequence:record.sequence,sha256:record.sha256});
      this.uiEvent(runId,`ui.input:${requestId}`,'ui.input',{inputId:record.id,questionId:question.id});
      return {runId,replayed:false};
    });
  }
  requestUiResume(runId:string,input:ResumeOrchestrationRequest,allowStart=true):{runId:string;replayed:boolean} {
    object(input,['requestId','mode']);
    const requestId=id(input.requestId),payload={runId:id(runId),mode:input.mode};
    if(!['continuous','step','reconcile'].includes(payload.mode))throw fault('INVALID_INPUT','Invalid execution mode.',400);
    return this.transaction(()=>{
      if(this.codeRecord(runId,'host-handoff-v1')&&input.mode!=='reconcile')throw fault('RUN_SUPERSEDED','Execution ownership has transferred.');
      if(this.run(runId).status==='cancelled'&&input.mode!=='reconcile')throw fault('RUN_NOT_RUNNING','A cancelled run may only reconcile existing commands.');
      const prior=this.uiReceipt(requestId,'resume',payload);if(prior)return {...prior,replayed:true};
      const run=this.run(runId);
      if(!allowStart)throw fault('SERVICE_BUSY','Another run is already executing.');
      this.assertNoController(runId);
      const commands=this.many<CommandRecord>('commands',runId),unresolved=commands.some(command=>ACTIVE_COMMANDS.has(command.status));
      if(unresolved&&input.mode!=='reconcile')throw fault('RECONCILIATION_REQUIRED','Existing uncertain commands must be reconciled before continuing.');
      if(input.mode==='reconcile'&&!unresolved)throw fault('NOTHING_TO_RECONCILE','There are no existing commands to reconcile.');
      if(!unresolved&&run.status!=='running')throw fault('RUN_NOT_RUNNING','This run cannot execute more work.');
      if(!unresolved&&awaitingUserInput(this.readSnapshot(runId))&&!commands.some(command=>command.role==='main'&&command.status==='queued'))throw fault('USER_INPUT_REQUIRED','Supply the missing information before continuing.');
      const control=this.readUiControl(runId);
      control.intent='running';control.pauseRequested=false;control.activeRequestId=requestId;control.lastError=null;
      this.saveUiControl(runId,control);
      this.recordUiReceipt(runId,requestId,'resume',payload);
      this.uiEvent(runId,`ui.resume:${requestId}`,'ui.resume',{mode:input.mode});
      return {runId,replayed:false};
    });
  }
  private hasWorkerCheckpoint(snapshot:RunSnapshot,source:CommandRecord):boolean {
    return source.role==='main'&&source.errorCode==='CODEX_THREAD_WRITER_BUSY'&&source.submissionState==='not_started'&&
      source.turnId===null&&!!source.threadId&&source.threadId===snapshot.run.mainThreadId&&unresolvedFailures(snapshot).length===1&&
      !snapshot.commands.some(c=>c.status==='queued'||ACTIVE_COMMANDS.has(c.status))&&this.workerPublicationsReady(snapshot);
  }

  /** A resume refusal precedes turn/start. Switch only this unsubmitted command under its live lease. */
  prepareIntegrationRebind(lease:Lease,commandId:string,previousThread:string):CommandRecord|undefined {
    return this.transaction(()=>{
      const run=this.checkLease(lease),command=this.command(run.id,commandId);
      if(run.status!=='running'||command.role!=='main'||command.status!=='dispatching'||command.epoch!==lease.epoch||
        command.submissionState!=='not_started'||command.turnId!==null||command.previousMainThreadId||
        command.threadId!==previousThread||run.mainThreadId!==previousThread||this.codeRecord(run.id,'host-handoff-v1'))return;
      const snapshot=this.readSnapshot(run.id);
      if(unresolvedFailures(snapshot).length||snapshot.commands.some(c=>c.id!==commandId&&(c.status==='queued'||ACTIVE_COMMANDS.has(c.status)))||
        !this.workerPublicationsReady(snapshot))return;
      command.previousMainThreadId=previousThread;
      command.threadId=null;
      command.input=checkpointIntegrationInstructions+'\n'+command.input;
      run.mainThreadId=null;
      this.saveRun(run);
      this.event(run.id,'command.integration_rebinding:'+command.id,'command.integration_rebinding',{
        commandId:command.id,previousMainThreadId:previousThread,reason:'CODEX_THREAD_WRITER_BUSY',
      });
      return this.saveCommand(command);
    });
  }

  private workerPublicationsReady(snapshot:RunSnapshot):boolean {
    const {run,tasks,artifacts,commands}=snapshot;
    if(!run.codeContract||!tasks.length)return false;
    const records=new Map(this.codeRecords(run.id).map(r=>[r.key,r.value]));
    if(records.has('final')||[...records].some(([key,value])=>
      key.startsWith('effect:')&&value.state!=='applied'||key.startsWith('test:')&&value.state==='unknown'))return false;
    // In-turn operator guidance can depend on conversation history that a new thread cannot reconstruct.
    const mainIds=new Set(commands.filter(c=>c.role==='main').map(c=>c.id));
    if(this.sessionGuidance(run.id).some(g=>mainIds.has(g.commandId)))return false;
    const contractHash=codeHash(run.codeContract);
    return tasks.every(task=>{
      const result=artifacts.find(a=>a.id===task.resultId&&a.taskId===task.id&&a.attempt===task.attempt&&a.taskRevision===task.revision);
      const actor=[task.id,task.revision,task.attempt].join(':'),publication=records.get('published:'+actor);
      const test=records.get(publication?.testReceipt);
      const accepted=records.get('accepted:'+task.id);
      const reviewed=task.status==='accepted'&&accepted?.status==='accepted'&&accepted.actor===actor&&
        records.get('inspected:'+actor)?.publicationHash===codeHash(publication??null);
      return (task.status==='submitted'||reviewed)&&!!result&&commands.some(c=>c.id===result.commandId&&c.role==='worker'&&c.status==='completed')&&
        publication?.actor===actor&&publication.contractHash===contractHash&&typeof publication.testReceipt==='string'&&publication.testReceipt.startsWith('test:'+actor+':')&&
        test?.state==='completed'&&test.passed===true&&test.treeHash===publication.treeHash;
    });
  }
  recovery(runId:string,allowRetry=true):Record<string,OrchestrationCommandRecovery> {
    return this.transaction(()=>{
      const snapshot=this.readSnapshot(runId);
      const leaseFree=!this.db.prepare('SELECT 1 FROM leases WHERE run_id=? AND expires_at>?').get(runId,this.time());
      const available=allowRetry&&leaseFree&&!this.codeRecord(runId,'host-handoff-v1');
      return Object.fromEntries(snapshot.commands.map(command=>{
        const recovery=commandRecovery(snapshot,command,available);
        if(recovery.retryable&&this.hasWorkerCheckpoint(snapshot,command))recovery.canResumeIntegration=true;
        return [command.id,recovery];
      }));
    });
  }
  requestUiRetry(runId:string,input:RetryOrchestrationRequest,allowRetry=true,fromWorkerCheckpoint=false):{runId:string;replayed:boolean} {
    object(input,['requestId','commandId','reason']);
    const requestId=id(input.requestId),payload={runId:id(runId),commandId:id(input.commandId),reason:text(input.reason,8000,'retry reason'),...(fromWorkerCheckpoint?{fromWorkerCheckpoint:true}:{})};
    return this.transaction(()=>{
      if(this.codeRecord(runId,'host-handoff-v1'))throw fault('RUN_SUPERSEDED','Execution ownership has transferred.');
      if(this.run(runId).status==='cancelled')throw fault('RUN_NOT_RUNNING','A cancelled run cannot retry.');
      const prior=this.uiReceipt(requestId,'retry',payload);if(prior)return {...prior,replayed:true};
      if(!allowRetry)throw fault('SERVICE_BUSY','Another run is already executing.');
      this.assertNoController(runId);
      const snapshot=this.readSnapshot(runId),run=snapshot.run,source=this.command(runId,payload.commandId);
      if(run.status==='completed'||run.status==='cancelled')throw fault('RUN_NOT_RUNNING','A terminal run cannot retry.');
      if(snapshot.commands.some(command=>ACTIVE_COMMANDS.has(command.status)))throw fault('RECONCILIATION_REQUIRED','Existing uncertain commands must be reconciled first.');
      if(source.status!=='failed'||source.supersededBy)throw fault('RETRY_NOT_ALLOWED','Only an unreplaced failed command can retry.');
      if(!retryBlockIsRecoverable(snapshot))throw fault('RUN_BLOCKED','An independent blocking condition must be resolved first.');
      if(fromWorkerCheckpoint&&!this.hasWorkerCheckpoint(snapshot,source))throw fault('CODE_INTEGRATION_CHECKPOINT_UNAVAILABLE','A complete worker checkpoint and a proven pre-submission writer conflict are required.');
      const retryId=randomUUID();
      let attempt:number|null=null,prompt:string,dedupeKey:string;
      let consultationAttempt:1|2|undefined;
      if(source.kind==='consultation'){
        const request=this.checkPeerCommandContract(source);
        if(source.consultationAttempt!>=run.peerPolicy!.maxAttemptsPerConsultation)throw fault('CONSULTATION_ATTEMPT_LIMIT','The consultation execution budget is exhausted.');
        const queueError=consultationRetryQueueError(snapshot);
        if(queueError)throw fault(queueError,'Consultation retries require a separate batch within the worker capacity.');
        consultationAttempt=(source.consultationAttempt!+1) as 2;attempt=source.attempt;prompt=source.input;dedupeKey=`consultation:${request.id}:${consultationAttempt}`;
      }else if(source.role==='worker'){
        const task=this.task(runId,source.taskId!);
        if(task.status!=='failed'||task.attempt!==source.attempt)throw fault('ATTEMPT_MISMATCH','Only the current failed task attempt can retry.');
        this.checkCommandContract(source,task);
        if(task.attempt>=run.limits.maxAttempts)throw fault('ATTEMPT_LIMIT','The task attempt budget is exhausted.');
        if(snapshot.commands.some(command=>command.role==='main'&&command.status==='queued'))throw fault('MAIN_WORKER_CONFLICT','A main command is already queued.');
        if(snapshot.commands.filter(command=>command.role==='worker'&&command.status==='queued').length>=run.limits.maxParallelWorkers)throw fault('WORKER_CAPACITY','The worker batch is at capacity.');
        task.attempt++;task.status='queued';task.resultId=null;task.feedback=payload.reason;this.saveTask(task);attempt=task.attempt;
        const dependencies=source.dependencyBindings.map(binding=>this.artifact(runId,binding.resultId));
        prompt=workerInput(task,dependencies,this.readSnapshot(runId));dedupeKey=run.interaction?`worker:${task.id}:${attempt}:${task.workerRound??0}`:`worker:${task.id}:${attempt}`;
        this.event(runId,`task.queued:${task.id}:${attempt}`,'task.queued',{taskId:task.id,attempt});
      }else{
        if(run.mainTurns>=run.limits.maxMainTurns)throw fault('MAIN_TURN_LIMIT','The main-turn budget is exhausted.');
        if(snapshot.commands.some(command=>command.status==='queued'))throw fault('MAIN_WORKER_CONFLICT','Existing queued work must settle before a main retry.');
        dedupeKey=`main:${run.mainTurns+1}`;
        prompt=`Continue from the durable state below after a failed main turn. Previously committed tool operations are already reflected in this state: do not replay the old plan or create duplicate tasks. Use requestIds prefixed with ${retryId}_ for new operations.\nOperator retry reason (data): ${JSON.stringify(payload.reason)}\n${mainInput(snapshot)}`;
        if(fromWorkerCheckpoint){
          prompt=checkpointIntegrationInstructions+'\n'+prompt;
          // The retry, archived parent binding and unbound run are committed together.
          run.mainThreadId=null;
        }
        run.mainTurns++;
      }
      text(prompt,run.userInputPolicy?1048576:262144,'command input');
      const previousMainThreadId=fromWorkerCheckpoint?source.threadId:!run.mainThreadId?source.previousMainThreadId:null;
      const command:CommandRecord={id:retryId,runId,dedupeKey,role:source.role,taskId:source.taskId,attempt,input:prompt,status:'queued',
        clientMessageId:randomUUID(),threadId:source.role==='main'?run.mainThreadId:null,turnId:null,output:null,errorCode:null,epoch:null,createdAt:this.time(),
        taskRevision:source.taskRevision,dependencyBindings:source.dependencyBindings,submissionState:'not_started',
        ...(previousMainThreadId?{previousMainThreadId}:{}),
        ...(source.workerProtocol?{workerProtocol:source.workerProtocol,workerRound:source.workerRound,clarificationBindings:source.clarificationBindings??[]}:{}),...(source.kind==='consultation'?{kind:'consultation' as const,consultationId:source.consultationId,consultationAttempt}:{})};
      this.db.prepare('INSERT INTO commands(id,run_id,dedupe_key,role,task_id,attempt,status,epoch,body) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(command.id,runId,dedupeKey,command.role,command.taskId,attempt,'queued',null,JSON.stringify(command));
      this.recordUiReceipt(runId,requestId,'retry',payload);
      this.db.prepare('INSERT INTO command_retries VALUES(?,?,?,?,?)').run(source.id,command.id,runId,requestId,payload.reason);
      this.event(runId,`command.retry:${command.id}`,'command.retry_queued',{commandId:command.id,sourceCommandId:source.id,role:command.role,taskId:command.taskId,attempt,reason:payload.reason});
      // Keep an independent blocker and every other failed leaf intact.
      if(!unresolvedFailures(this.readSnapshot(runId)).length){run.status='running';run.blockedReason=null;run.blockedByCommandId=null;}
      this.saveRun(run);
      const control=this.readUiControl(runId);control.intent='paused';control.pauseRequested=false;control.activeRequestId=null;control.lastError=null;this.saveUiControl(runId,control);
      this.uiEvent(runId,`ui.retry:${requestId}`,'ui.retry',{commandId:command.id,sourceCommandId:source.id,reason:payload.reason});
      return {runId,replayed:false};
    });
  }
  requestUiCancel(runId:string,input:CancelOrchestrationRequest):{runId:string;replayed:boolean} {
    object(input,['requestId','reason']);
    const requestId=id(input.requestId),payload={runId:id(runId),reason:text(input.reason,8000,'cancellation reason')};
    return this.transaction(()=>{
      const prior=this.uiReceipt(requestId,'cancel',payload);if(prior)return {...prior,replayed:true};
      const snapshot=this.readSnapshot(runId),run=snapshot.run;
      if(run.status==='cancelled')throw fault('RUN_ALREADY_CANCELLED','This run is already cancelled.');
      if(run.status==='completed'&&!snapshot.commands.some(command=>command.status==='queued'||ACTIVE_COMMANDS.has(command.status))&&!unresolvedFailures(snapshot).length)throw fault('RUN_ALREADY_SETTLED','A successfully settled completed run cannot be cancelled.');
      const cancellation:RunCancellationRecord={runId,requestId,reason:payload.reason,requestedAt:this.time()};
      // Cancellation is the one UI control allowed to fence an active lease.
      // Keep that lease valid only for exact command ACK/result reconciliation.
      this.recordUiReceipt(runId,requestId,'cancel',payload);
      this.db.prepare('INSERT INTO run_cancellations VALUES(?,?,?,?)').run(runId,requestId,cancellation.requestedAt,cancellation.reason);
      this.cancelState(run,{requestId,requestedAt:cancellation.requestedAt,reason:cancellation.reason});
      const control=this.readUiControl(runId);control.intent='paused';control.pauseRequested=true;control.lastError=null;this.saveUiControl(runId,control);
      this.uiEvent(runId,`ui.cancel:${requestId}`,'ui.cancel',{requestedAt:cancellation.requestedAt,reason:cancellation.reason});
      return {runId,replayed:false};
    });
  }
  requestUiPause(runId:string,input:{requestId:string},active=false):{runId:string;replayed:boolean} {
    object(input,['requestId']);
    const requestId=id(input.requestId),payload={runId:id(runId)};
    return this.transaction(()=>{
      const prior=this.uiReceipt(requestId,'pause',payload);if(prior)return {...prior,replayed:true};
      const run=this.run(runId),control=this.readUiControl(runId);
      if(!active)this.assertNoController(runId);
      if(run.status==='completed'||run.status==='cancelled')throw fault('RUN_NOT_RUNNING','This run is already terminal.');
      control.pauseRequested=true;
      if(!active){control.intent='paused';control.activeRequestId=null;}
      this.saveUiControl(runId,control);
      this.recordUiReceipt(runId,requestId,'pause',payload);
      this.uiEvent(runId,`ui.pause:${requestId}`,'ui.pause');
      return {runId,replayed:false};
    });
  }
  finishUiExecution(runId:string,requestId:string,errorCode:string|null=null):void {
    if(errorCode!==null)code(errorCode);
    this.transaction(()=>{
      const control=this.readUiControl(runId);this.run(runId);
      if(control.activeRequestId!==id(requestId))throw fault('STALE_UI_OPERATION','This control operation is no longer current.');
      control.intent='paused';control.activeRequestId=null;control.lastError=errorCode;
      this.saveUiControl(runId,control);
      this.uiEvent(runId,`ui.settled:${requestId}`,'ui.settled',{...(errorCode?{code:errorCode}:{})});
    });
  }
  acceptUiReport(runId:string,input:AcceptOrchestrationRequest):{runId:string;replayed:boolean} {
    object(input,['requestId','expectedRevision','reportDigest','decision','reason']);
    const requestId=id(input.requestId),payload={runId:id(runId),expectedRevision:integer(input.expectedRevision,0,1000),
      reportDigest:input.reportDigest,decision:input.decision,reason:text(input.reason,8000,'acceptance reason')};
    if(typeof payload.reportDigest!=='string'||!/^[a-f0-9]{64}$/.test(payload.reportDigest)||!['accept','request_changes'].includes(payload.decision))throw fault('INVALID_INPUT','Invalid report acceptance.',400);
    return this.transaction(()=>{
      if(this.run(runId).status==='cancelled')throw fault('RUN_NOT_RUNNING','A cancelled run cannot be accepted.');
      const prior=this.uiReceipt(requestId,'acceptance',payload);if(prior)return {...prior,replayed:true};
      this.assertNoController(runId);
      const snapshot=this.readSnapshot(runId),expected=finalReportDigest(snapshot);
      if(!expected||snapshot.commands.some(command=>!['completed','failed'].includes(command.status)))throw fault('REPORT_NOT_SETTLED','The completed report must settle before human acceptance.');
      if(unresolvedFailures(snapshot).length>0)throw fault('REPORT_EXECUTION_FAILED','A failed command prevents final report acceptance.');
      if(payload.reportDigest!==expected)throw fault('REPORT_DIGEST_MISMATCH','The report or accepted artifact set changed.');
      const previous=this.one<OrchestrationAcceptance>('SELECT body FROM ui_acceptances WHERE run_id=?',runId);
      if((previous?.revision??0)!==payload.expectedRevision)throw fault('ACCEPTANCE_REVISION_MISMATCH','The human acceptance revision changed.');
      if(payload.expectedRevision>=1000)throw fault('ACCEPTANCE_LIMIT','The human acceptance revision limit is exhausted.');
      const acceptance:OrchestrationAcceptance={revision:payload.expectedRevision+1,decision:payload.decision,reason:payload.reason,reportDigest:expected,createdAt:this.time()};
      this.db.prepare('INSERT INTO ui_acceptances VALUES(?,?) ON CONFLICT(run_id) DO UPDATE SET body=excluded.body').run(runId,JSON.stringify(acceptance));
      this.recordUiReceipt(runId,requestId,'acceptance',payload);
      this.uiEvent(runId,`ui.acceptance:${acceptance.revision}`,'ui.acceptance',{revision:acceptance.revision,decision:acceptance.decision,reason:acceptance.reason,reportDigest:expected});
      return {runId,replayed:false};
    });
  }
  acquireLease(runId:string,owner:string,ttlMs:number):Lease {
    id(owner);integer(ttlMs,1,300000);
    return this.transaction(()=>{
      this.run(runId);const now=this.time();
      const prior=this.db.prepare('SELECT owner,epoch,expires_at FROM leases WHERE run_id=?').get(runId);
      if(prior&&Number(prior.expires_at)>now&&prior.owner!==owner)throw fault('LEASE_BUSY','Another controller currently owns the run.');
      const epoch=prior?Number(prior.epoch)+(Number(prior.expires_at)<=now?1:0):1;
      const lease:Lease={runId,owner,epoch,expiresAt:now+ttlMs};
      this.db.prepare('INSERT INTO leases VALUES(?,?,?,?) ON CONFLICT(run_id) DO UPDATE SET owner=excluded.owner,epoch=excluded.epoch,expires_at=excluded.expires_at').run(runId,owner,epoch,lease.expiresAt);
      return lease;
    });
  }
  renewLease(lease:Lease,ttlMs:number):Lease {
    integer(ttlMs,1,300000);
    return this.transaction(()=>{
      this.checkLease(lease);const renewed={runId:lease.runId,owner:lease.owner,epoch:lease.epoch,expiresAt:this.time()+ttlMs};
      this.db.prepare('UPDATE leases SET expires_at=? WHERE run_id=?').run(renewed.expiresAt,renewed.runId);return renewed;
    });
  }
  releaseLease(lease:Lease):void {
    this.transaction(()=>{this.checkLease(lease);this.db.prepare('UPDATE leases SET expires_at=? WHERE run_id=?').run(this.time(),lease.runId);});
  }
  schedule(lease:Lease,eventSequences:number[],inputs:ScheduleInput[]):CommandRecord[] {
    if(!Array.isArray(eventSequences)||eventSequences.length>256||new Set(eventSequences).size!==eventSequences.length
      ||!Array.isArray(inputs)||inputs.length>16)throw fault('INVALID_INPUT','Invalid scheduling batch.',400);
    for(const sequence of eventSequences)integer(sequence,1,Number.MAX_SAFE_INTEGER);
    return this.transaction(()=>{
      const run=this.checkLease(lease);
      if(run.status!=='completed'||inputs.length)this.assertRunning(run);
      for(const sequence of eventSequences)if(!this.db.prepare('SELECT 1 FROM events WHERE run_id=? AND sequence=?').get(run.id,sequence))throw fault('EVENT_MISMATCH','An event does not belong to this run.');
      const result:CommandRecord[]=[];
      for(const input of inputs){
        object(input,['dedupeKey','role','taskId','input','expectedRevision','dependencyBindings','workerRound','clarificationBindings','kind','consultationId','consultationAttempt']);
        const key=id(input.dedupeKey),prompt=text(input.input,run.userInputPolicy?1048576:262144,'command input');
        const consultation=input.kind==='consultation';
        if(input.kind!==undefined&&!consultation||!consultation&&(input.consultationId!==undefined||input.consultationAttempt!==undefined))throw fault('INVALID_INPUT','Invalid command kind.',400);
        if(consultation&&(input.role!=='worker'||!run.peerPolicy))throw fault('PEER_UNSUPPORTED','This command cannot perform a consultation.');
        const consultationId=consultation?id(input.consultationId):undefined,consultationAttempt=consultation?integer(input.consultationAttempt,1,1) as 1:undefined;
        if(input.role!=='main'&&input.role!=='worker')throw fault('INVALID_INPUT','Invalid agent role.',400);
        if(input.role==='main'&&(input.taskId!==undefined||input.expectedRevision!==undefined||input.dependencyBindings!==undefined||input.workerRound!==undefined||input.clarificationBindings!==undefined))throw fault('INVALID_INPUT','A main command cannot bind a task contract.',400);
        const taskId=input.role==='worker'?id(input.taskId):null;
        const taskRevision=input.role==='worker'?integer(input.expectedRevision??1,1,16):null;
        const dependencyBindings=input.role==='worker'?bindings(input.dependencyBindings??[]):[];
        const interactive=input.role==='worker'&&!!run.interaction;
        if(!interactive&&(input.workerRound!==undefined||input.clarificationBindings!==undefined))throw fault('INTERACTION_UNSUPPORTED','This command does not support clarification context.');
        const workerRound=interactive?integer(input.workerRound,0,2):undefined;
        const clarificationBindings=interactive?questionBindings(input.clarificationBindings):undefined;
        const prior=this.one<CommandRecord>('SELECT body FROM commands WHERE run_id=? AND dedupe_key=?',run.id,key);
        if(prior){
          if(prior.role!==input.role||prior.taskId!==taskId||prior.input!==prompt||prior.taskRevision!==taskRevision||digest(prior.dependencyBindings)!==digest(dependencyBindings)
            ||prior.workerRound!==workerRound||digest(prior.clarificationBindings??[])!==digest(clarificationBindings??[])||prior.kind!==input.kind||prior.consultationId!==consultationId||prior.consultationAttempt!==consultationAttempt)throw fault('DEDUPE_CONFLICT','This command key already represents different input.');
          result.push(prior);continue;
        }
        let attempt:number|null=null;
        if(input.role==='main'){
          if(run.mainTurns>=run.limits.maxMainTurns)throw fault('MAIN_TURN_LIMIT','The main-turn budget is exhausted.');
          if(this.db.prepare("SELECT 1 FROM commands WHERE run_id=? AND role='main' AND status IN ('queued','dispatching','acked','unknown')").get(run.id))throw fault('MAIN_TURN_ACTIVE','A main turn is already pending.');
          if(this.db.prepare("SELECT 1 FROM commands WHERE run_id=? AND role='worker' AND status IN ('queued','dispatching','acked','unknown')").get(run.id))throw fault('MAIN_WORKER_CONFLICT','Main and worker commands must run in separate batches.');
          run.mainTurns++;
        }else{
          const task=this.task(run.id,taskId!);attempt=task.attempt;
          const snapshot=this.readSnapshot(run.id);
          if(run.userInputPolicy&&(awaitingUserInput(snapshot)||pendingUserInputs(snapshot).length))throw fault('USER_INPUT_REQUIRED','Pending user input must be reviewed before worker dispatch.');
          if(consultation){
            const request=this.peerRequest(run.id,consultationId!);this.checkPeerRequest(request);
            if(snapshot.commands.some(value=>value.consultationId===request.id))throw fault('CONSULTATION_ATTEMPT_EXISTS','The consultation already has an execution command.');
            if(task.id!==request.targetTaskId||task.revision!==taskRevision||workerRound!==(request.context.targetTask.workerRound??0)||digest(dependencyBindings)!==digest([this.peerBinding(request)])||digest(clarificationBindings)!==digest(request.context.targetArtifact.clarificationBindings??[]))throw fault('CONSULTATION_BINDING_MISMATCH','The scheduled consultation is not the frozen context.');
          }else{
          if(unresolvedPeerConsultations(snapshot).length)throw fault('PEER_REVIEW_REQUIRED','Pending consultation must settle and be reviewed before normal work.');
          if(task.status!=='queued')throw fault('TASK_NOT_QUEUED','The task is not ready for a new command.');
          if(this.db.prepare("SELECT 1 FROM commands WHERE task_id=? AND attempt=? AND COALESCE(json_extract(body,'$.workerRound'),0)=? AND json_extract(body,'$.kind') IS NULL").get(task.id,attempt,workerRound??0))throw fault('ATTEMPT_EXISTS','This task attempt and worker round already have a command.');
          if(unresolvedClarifications(this.readSnapshot(run.id)).some(question=>question.taskId===task.id))throw fault('CLARIFICATION_PENDING','The task requires a resolved clarification before dispatch.');
          if(interactive&&(workerRound!==(task.workerRound??0)||digest(clarificationBindings)!==digest(clarificationBindingsFor(this.readSnapshot(run.id),task))))throw fault('CLARIFICATION_BINDING_MISMATCH','The scheduled clarification context is no longer current.');
          if(task.revision!==taskRevision)throw fault('TASK_REVISION_MISMATCH','The scheduled task revision is no longer current.');
          if((task.revision!==1||task.dependsOnTaskIds.length)&&(input.expectedRevision===undefined||input.dependencyBindings===undefined))throw fault('INVALID_INPUT','Versioned tasks require an explicit contract and dependency snapshot.',400);
          if(digest(this.currentBindings(task))!==digest(dependencyBindings))throw fault('DEPENDENCY_BINDING_MISMATCH','The scheduled dependency snapshot is not current.');
          }
          if(snapshot.commands.some(value=>value.role==='worker'&&['queued','dispatching','acked','unknown'].includes(value.status)&&(value.kind==='consultation')!==consultation))throw fault('PEER_BATCH_CONFLICT','Consultations and task work use separate batches.');
          if(this.db.prepare("SELECT 1 FROM commands WHERE run_id=? AND role='main' AND status IN ('queued','dispatching','acked','unknown')").get(run.id))throw fault('MAIN_WORKER_CONFLICT','Main and worker commands must run in separate batches.');
          const reserved=Number(this.db.prepare("SELECT COUNT(*) AS n FROM commands WHERE run_id=? AND role='worker' AND status IN ('queued','dispatching','acked','unknown')").get(run.id)!.n);
          if(reserved>=run.limits.maxParallelWorkers)throw fault('WORKER_CAPACITY','The worker batch is at capacity.');
        }
        const command:CommandRecord={id:randomUUID(),runId:run.id,dedupeKey:key,role:input.role,taskId,attempt,input:prompt,status:'queued',
          clientMessageId:randomUUID(),threadId:input.role==='main'?run.mainThreadId:null,turnId:null,output:null,errorCode:null,epoch:null,createdAt:this.time(),
          taskRevision,dependencyBindings,submissionState:'not_started',...(interactive?{workerRound,workerProtocol:consultation?'consultation-v1' as const:'clarification-v1' as const,clarificationBindings}:{}),...(consultation?{kind:'consultation' as const,consultationId,consultationAttempt}:{})};
        this.db.prepare('INSERT INTO commands(id,run_id,dedupe_key,role,task_id,attempt,status,epoch,body) VALUES(?,?,?,?,?,?,?,?,?)')
          .run(command.id,run.id,key,command.role,taskId,attempt,command.status,null,JSON.stringify(command));
        result.push(command);
      }
      for(const sequence of eventSequences)this.db.prepare('UPDATE events SET handled=1 WHERE run_id=? AND sequence=?').run(run.id,sequence);
      this.saveRun(run);return result;
    });
  }
  claimCommand(lease:Lease,commandId?:string):CommandRecord|undefined {
    return this.transaction(()=>{
      const run=this.checkLease(lease);if(run.status!=='running')return undefined;
      const command=commandId===undefined?this.one<CommandRecord>("SELECT body FROM commands WHERE run_id=? AND status='queued' ORDER BY rowid LIMIT 1",run.id):this.command(run.id,commandId);
      if(!command)return undefined;
      if(command.status!=='queued')return undefined;
      const active=this.many<CommandRecord>('commands',run.id).filter(value=>ACTIVE_COMMANDS.has(value.status));
      if(command.role==='main'&&active.length||command.role==='worker'&&active.some(value=>value.role==='main'))throw fault('MAIN_WORKER_CONFLICT','Main and worker commands must run in separate batches.');
      if(command.role==='worker'){
        const snapshot=this.readSnapshot(run.id);
        if(run.userInputPolicy&&(awaitingUserInput(snapshot)||pendingUserInputs(snapshot).length))throw fault('USER_INPUT_REQUIRED','Pending user input must be reviewed before worker dispatch.');
        if(active.filter(value=>value.role==='worker').length>=run.limits.maxParallelWorkers)throw fault('WORKER_CAPACITY','The worker batch is at capacity.');
        if(active.some(value=>value.role==='worker'&&(value.kind==='consultation')!==(command.kind==='consultation')))throw fault('PEER_BATCH_CONFLICT','Consultations and task work use separate batches.');
        if(command.kind==='consultation')this.checkPeerCommandContract(command);
        else{
        if(unresolvedPeerConsultations(snapshot).length)throw fault('PEER_REVIEW_REQUIRED','Pending consultation must be reviewed before normal work.');
        const task=this.task(run.id,command.taskId!);
        if(task.status!=='queued'||task.attempt!==command.attempt)throw fault('ATTEMPT_MISMATCH','The command no longer matches the current task attempt.');
        if(unresolvedClarifications(this.readSnapshot(run.id)).some(question=>question.taskId===task.id))throw fault('CLARIFICATION_PENDING','The task requires a resolved clarification before dispatch.');
        this.checkCommandContract(command,task);
        task.status='running';this.saveTask(task);
        }
      }
      command.status='dispatching';command.epoch=lease.epoch;command.submissionState='not_started';this.saveCommand(command);
      this.event(run.id,`command.dispatched:${command.id}`,'command.dispatched',{commandId:command.id,role:command.role,taskId:command.taskId,taskRevision:command.taskRevision,dependencyBindings:command.dependencyBindings});
      return command;
    });
  }
  bindThread(lease:Lease,commandId:string,threadId:string):CommandRecord {
    id(threadId);
    return this.transaction(()=>{
      const run=this.checkLease(lease),command=this.command(run.id,commandId);
      if(!ACTIVE_COMMANDS.has(command.status))throw fault('COMMAND_NOT_ACTIVE','Only a dispatched command can bind a thread.');
      if(command.threadId&&command.threadId!==threadId)throw fault('THREAD_MISMATCH','The command already belongs to another thread.');
      if(command.role==='main'){
        if(command.previousMainThreadId&&!command.threadId&&(command.previousMainThreadId===threadId||this.readSnapshot(run.id).commands.some(c=>c.threadId===threadId)))
          throw fault('THREAD_MISMATCH','Checkpoint integration requires a fresh main thread.');
        if(run.mainThreadId&&run.mainThreadId!==threadId)throw fault('THREAD_MISMATCH','The run already belongs to another main thread.');
        if(!run.mainThreadId){run.mainThreadId=threadId;this.saveRun(run);}
      }
      command.threadId=threadId;return this.saveCommand(command);
    });
  }
  ackCommand(lease:Lease,commandId:string,turnId:string):CommandRecord {
    id(turnId);
    return this.transaction(()=>{
      const run=this.checkLease(lease),command=this.command(run.id,commandId);
      if(command.turnId&&command.turnId!==turnId)throw fault('TURN_MISMATCH','The command already belongs to another turn.');
      if(command.status==='completed'||command.status==='failed'){
        if(command.turnId===turnId)return command;
        throw fault('COMMAND_NOT_ACTIVE','A terminal command cannot accept a new turn.');
      }
      if(!ACTIVE_COMMANDS.has(command.status)||!command.threadId)throw fault('COMMAND_NOT_ACTIVE','The command has not been dispatched to a bound thread.');
      command.turnId=turnId;command.status='acked';command.submissionState='may_have_started';this.saveCommand(command);
      this.event(run.id,`command.acked:${command.id}`,'command.acked',{commandId:command.id,turnId});
      return command;
    });
  }
  beginSubmission(lease:Lease,commandId:string):CommandRecord {
    return this.transaction(()=>{
      const run=this.checkLease(lease),command=this.command(run.id,commandId);
      if(command.epoch!==lease.epoch||command.status!=='dispatching'||!command.threadId||command.submissionState!=='not_started')throw fault('SUBMISSION_NOT_ALLOWED','Only the current bound command may begin submission.');
      if(run.status==='completed'||run.status==='cancelled')throw fault('RUN_NOT_RUNNING','This run cannot submit more work.');
      const submissionLimit=run.executionContract?.maxSubmissions??this.codeRecord<{maxSubmissions:number}>(run.id,'host-direct-v1')?.maxSubmissions;
      if(submissionLimit!==undefined&&Number(this.db.prepare("SELECT COUNT(*) n FROM events WHERE run_id=? AND type='command.submission'").get(run.id)!.n)>=submissionLimit)throw fault('SUBMISSION_LIMIT','The durable experiment submission limit is exhausted.');
      command.submissionState='may_have_started';this.saveCommand(command);
      this.event(run.id,`command.submission:${command.id}`,'command.submission',{commandId:command.id});
      return command;
    });
  }
  recoverNotSubmitted(lease:Lease,commandId:string):CommandRecord {
    return this.transaction(()=>{
      const run=this.checkLease(lease),command=this.command(run.id,commandId);
      if(command.status==='failed'&&command.errorCode==='NOT_SUBMITTED')return command;
      if(!ACTIVE_COMMANDS.has(command.status)||command.submissionState!=='not_started'||command.turnId)throw fault('SUBMISSION_UNCERTAIN','The command is not proven unsubmitted.');
      return this.finishInTransaction(lease,commandId,{status:'failed',text:null},{failureCode:'NOT_SUBMITTED',provenUnsubmitted:true});
    });
  }
  failBeforeSubmission(lease:Lease,commandId:string,errorCode:string):CommandRecord {
    code(errorCode);
    return this.transaction(()=>{
      const run=this.checkLease(lease),command=this.command(run.id,commandId);
      if(command.epoch!==lease.epoch||command.submissionState!=='not_started'||command.turnId)throw fault('SUBMISSION_UNCERTAIN','The command is not proven unsubmitted.');
      return this.finishInTransaction(lease,commandId,{status:'failed',text:null},{failureCode:errorCode,provenUnsubmitted:true});
    });
  }
  finishCommand(lease:Lease,commandId:string,result:{status:'completed'|'interrupted'|'failed';text:string|null},options:{validationError?:string;question?:string;peerReply?:{decision:'answer'|'unable';text:string;evidence:string}}={}):CommandRecord {
    object(result,['status','text']);object(options,['validationError','question','peerReply']);
    if(!['completed','interrupted','failed'].includes(result.status)||result.text!==null&&typeof result.text!=='string')throw fault('INVALID_INPUT','Invalid terminal result.',400);
    if(result.text!==null&&result.text.length>256000)throw fault('INVALID_INPUT','Result exceeds the output limit.',400);
    if(options.validationError!==undefined){code(options.validationError);if(result.status!=='completed')throw fault('INVALID_INPUT','Only completed output may fail validation.',400);}
    if(options.peerReply!==undefined){object(options.peerReply,['decision','text','evidence']);if(result.status!=='completed'||!['answer','unable'].includes(options.peerReply.decision))throw fault('INVALID_INPUT','Invalid peer result disposition.',400);text(options.peerReply.text,8000,'peer answer');text(options.peerReply.evidence,8000,'peer evidence');}
    if(options.question!==undefined){text(options.question,4000,'clarification question');if(result.status!=='completed')throw fault('INVALID_INPUT','Only completed output may ask a question.',400);}
    return this.transaction(()=>this.finishInTransaction(lease,commandId,result,options));
  }
  private finishInTransaction(lease:Lease,commandId:string,result:{status:'completed'|'interrupted'|'failed';text:string|null},options:{validationError?:string;question?:string;peerReply?:{decision:'answer'|'unable';text:string;evidence:string};failureCode?:string;provenUnsubmitted?:boolean}={}):CommandRecord {
    const fingerprint=digest({status:result.status,text:result.text});
    const run=this.checkLease(lease),command=this.command(run.id,commandId);
    const terminal=this.db.prepare('SELECT terminal_hash FROM commands WHERE id=?').get(command.id)?.terminal_hash;
    // After cancellation only the native terminal is relevant. Existing
    // decisions remain immutable, and late data cannot become business output.
    if(run.status==='cancelled'){
      if(terminal){if(terminal!==fingerprint)throw fault('RESULT_CONFLICT','A different terminal result was already recorded.');return command;}
      const failedBeforeThread=command.status==='dispatching'&&result.status==='failed'||options.provenUnsubmitted;
      if(!ACTIVE_COMMANDS.has(command.status)||!command.threadId&&!failedBeforeThread)throw fault('COMMAND_NOT_ACTIVE','Only a dispatched command can finish.');
      command.status=result.status==='completed'?'completed':'failed';command.output=result.text;
      command.errorCode=result.status==='completed'?null:options.failureCode??(result.status==='interrupted'?'TURN_INTERRUPTED':'TURN_FAILED');
      if(!options.provenUnsubmitted)command.submissionState='may_have_started';
      this.saveCommand(command);this.db.prepare('UPDATE commands SET terminal_hash=? WHERE id=?').run(fingerprint,command.id);
      this.event(run.id,`command.finished:${command.id}`,'command.finished',{commandId:command.id,status:result.status,...(command.errorCode?{code:command.errorCode}:{})});
      this.event(run.id,`command.discarded:${command.id}`,'command.discarded',{commandId:command.id,code:'RUN_CANCELLED'});
      return command;
    }
    let validationError=options.validationError,question:string|undefined,peerReply:{decision:'answer'|'unable';text:string;evidence:string}|undefined;
    if(result.status==='completed'&&!validationError&&(command.kind==='consultation'||options.peerReply!==undefined)){
      try{
        if(command.kind!=='consultation'||command.workerProtocol!=='consultation-v1'||command.role!=='worker'||options.question!==undefined||!run.peerPolicy)throw fault('INVALID_AGENT_RESULT','This command cannot produce a peer reply.');
        const parsed=object(JSON.parse(result.text??'null'),['consultationId','decision','text','evidence']);
        if(Object.keys(parsed).length!==4||parsed.consultationId!==command.consultationId||!['answer','unable'].includes(String(parsed.decision)))throw fault('INVALID_AGENT_RESULT','Peer reply binding is invalid.');
        peerReply={decision:parsed.decision as 'answer'|'unable',text:text(parsed.text,8000,'peer answer').trim(),evidence:text(parsed.evidence,8000,'peer evidence').trim()};
        if(!options.peerReply||options.peerReply.decision!==peerReply.decision||options.peerReply.text.trim()!==peerReply.text||options.peerReply.evidence.trim()!==peerReply.evidence)throw fault('INVALID_AGENT_RESULT','Peer reply disposition differs from the terminal.');
      }catch{validationError='INVALID_AGENT_RESULT';}
    }
    if(result.status==='completed'&&!validationError&&(command.workerProtocol==='clarification-v1'||options.question!==undefined)){
      try{
        if(command.role!=='worker'||!run.interaction||command.workerProtocol!=='clarification-v1')throw fault('INVALID_AGENT_RESULT','This command cannot ask a question.');
        const parsed=object(JSON.parse(result.text??'null'),['kind','taskId','attempt','answer','evidence','question']);
        if(Object.keys(parsed).length!==6||parsed.taskId!==command.taskId||parsed.attempt!==command.attempt)throw fault('INVALID_AGENT_RESULT','The worker result binding is invalid.');
        if(parsed.kind==='question'){
          if(parsed.answer!==null||parsed.evidence!==null)throw fault('INVALID_AGENT_RESULT','A question cannot also be a result.');
          question=text(parsed.question,4000,'question').trim();
          if(options.question?.trim()!==question)throw fault('INVALID_AGENT_RESULT','The terminal question does not match its disposition.');
          if(this.questions(run.id).filter(value=>value.taskId===command.taskId&&value.sourceCommandId!==command.id).length>=run.interaction.maxQuestionsPerTask)validationError='CLARIFICATION_LIMIT';
        }else if(parsed.kind==='result'){
          if(parsed.question!==null||options.question!==undefined)throw fault('INVALID_AGENT_RESULT','A result cannot also be a question.');
          text(parsed.answer,20000,'worker answer');text(parsed.evidence,8000,'worker evidence');
        }else throw fault('INVALID_AGENT_RESULT','Invalid worker output kind.');
      }catch{validationError='INVALID_AGENT_RESULT';}
    }
    const succeeded=result.status==='completed'&&!validationError;
    const errorCode=succeeded?null:validationError??options.failureCode??(result.status==='interrupted'?'TURN_INTERRUPTED':'TURN_FAILED');
    if(terminal){
      if(terminal!==fingerprint||command.status!==(succeeded?'completed':'failed')||command.errorCode!==errorCode)throw fault('RESULT_CONFLICT','A different terminal result was already recorded.');
      return command;
    }
    const failedBeforeThread=command.status==='dispatching'&&result.status==='failed'||options.provenUnsubmitted;
    if(!ACTIVE_COMMANDS.has(command.status)||!command.threadId&&!failedBeforeThread)throw fault('COMMAND_NOT_ACTIVE','Only a dispatched command can finish.');
    if(succeeded&&command.role==='worker')text(result.text,256000,'worker output');
    if(command.role==='worker')this.checkCommandContract(command,this.task(run.id,command.taskId!));
    command.status=succeeded?'completed':'failed';command.output=result.text;command.errorCode=errorCode;
    if(!options.provenUnsubmitted)command.submissionState='may_have_started';
    this.saveCommand(command);this.db.prepare('UPDATE commands SET terminal_hash=? WHERE id=?').run(fingerprint,command.id);
    this.event(run.id,`command.finished:${command.id}`,'command.finished',{commandId:command.id,status:result.status,...(errorCode?{code:errorCode}:{})});
    if(command.kind==='consultation'){
      if(succeeded&&peerReply){
        const request=this.peerRequest(run.id,command.consultationId!);
        const record:PeerReplyRecord={id:randomUUID(),runId:run.id,consultationId:request.id,commandId:command.id,consultationAttempt:command.consultationAttempt!,...peerReply,terminalHash:fingerprint,sha256:'',createdAt:this.time()};
        record.sha256=peerReplyDigest(request,record);
        this.db.prepare('INSERT INTO peer_replies VALUES(?,?,?,?,?)').run(record.id,run.id,request.id,command.id,JSON.stringify(record));
        this.event(run.id,`peer.replied:${record.id}`,'peer.replied',{consultationId:request.id,replyId:record.id,commandId:command.id,decision:record.decision,sha256:record.sha256});
      }else this.block(run,validationError??options.failureCode??'PEER_FAILED',command.id);
    }else if(command.role==='main'){
      this.event(run.id,`main.yielded:${command.id}`,'main.yielded',{commandId:command.id,status:result.status});
      if(!succeeded)this.block(run,validationError??options.failureCode??'MAIN_TURN_FAILED',command.id);
    }else{
      const task=this.task(run.id,command.taskId!);
      if(task.attempt!==command.attempt||task.status!=='running')throw fault('ATTEMPT_MISMATCH','The result does not match the current running task attempt.');
      if(succeeded&&question!==undefined){
        const record:ClarificationRecord={id:randomUUID(),runId:run.id,taskId:task.id,taskRevision:task.revision,attempt:task.attempt,
          workerRound:command.workerRound!,sourceCommandId:command.id,question,status:'pending',createdAt:this.time(),reply:null,sha256:null};
        this.db.prepare('INSERT INTO clarifications VALUES(?,?,?,?,?,?)').run(record.id,run.id,task.id,command.id,record.status,JSON.stringify(record));
        task.status='queued';task.resultId=null;this.saveTask(task);
        this.event(run.id,`clarification.requested:${record.id}`,'clarification.requested',{questionId:record.id,taskId:task.id,taskRevision:task.revision,attempt:task.attempt,workerRound:command.workerRound,sourceCommandId:command.id});
      }else if(succeeded){
        const artifact:ArtifactRecord={id:randomUUID(),runId:run.id,taskId:task.id,attempt:task.attempt,taskRevision:command.taskRevision!,dependencyBindings:command.dependencyBindings,commandId:command.id,content:result.text!,
          sha256:createHash('sha256').update(result.text!).digest('hex'),createdAt:this.time(),...(run.interaction?{workerRound:command.workerRound,clarificationBindings:command.clarificationBindings??[]}:{})};
        this.db.prepare('INSERT INTO artifacts VALUES(?,?,?,?,?,?)').run(artifact.id,run.id,task.id,task.attempt,command.id,JSON.stringify(artifact));
        task.status='submitted';task.resultId=artifact.id;this.saveTask(task);
        this.event(run.id,`task.submitted:${task.id}:${task.attempt}`,'task.submitted',{taskId:task.id,attempt:task.attempt,resultId:artifact.id});
      }else{
        task.status='failed';this.saveTask(task);
        this.event(run.id,`task.failed:${task.id}:${task.attempt}`,'task.failed',{taskId:task.id,attempt:task.attempt,code:command.errorCode});
        this.block(run,validationError??options.failureCode??'WORKER_FAILED',command.id);
      }
    }
    if(succeeded)this.recoverDelivery(run,command.id);
    return command;
  }
  markUnknown(lease:Lease,commandId:string,errorCode:string):CommandRecord {
    code(errorCode);
    return this.transaction(()=>{
      const run=this.checkLease(lease),command=this.command(run.id,commandId);
      if(command.status==='completed'||command.status==='failed')return command;
      if(!ACTIVE_COMMANDS.has(command.status))throw fault('COMMAND_NOT_ACTIVE','Only a dispatched command can become uncertain.');
      const previousCode=command.errorCode;
      if(command.status!=='unknown'||previousCode!==errorCode){command.status='unknown';command.errorCode=errorCode;this.saveCommand(command);}
      if(previousCode!==null&&previousCode!==errorCode)this.event(run.id,`command.recovery:${command.id}:${errorCode}`,'command.recovery_checked',{commandId:command.id,code:errorCode});
      if(run.status!=='blocked'||run.blockedReason==='DELIVERY_UNKNOWN')this.block(run,'DELIVERY_UNKNOWN',command.id);
      this.event(run.id,`command.unknown:${command.id}`,'command.unknown',{commandId:command.id,code:command.errorCode});
      return command;
    });
  }
  blockRun(lease:Lease,errorCode:string):RunRecord {
    code(errorCode);return this.transaction(()=>this.block(this.checkLease(lease),errorCode,errorCode,null));
  }
  cancelRun(lease:Lease):RunRecord {
    return this.transaction(()=>{
      const run=this.checkLease(lease);
      if(run.status==='completed'||run.status==='cancelled')return run;
      return this.cancelState(run);
    });
  }
  private cancelState(run:RunRecord,payload:Record<string,unknown>={}):RunRecord {
    run.status='cancelled';run.blockedReason=null;run.blockedByCommandId=null;this.saveRun(run);
    for(const task of this.many<TaskRecord>('tasks',run.id))if(task.status!=='accepted'&&task.status!=='cancelled'){task.status='cancelled';this.saveTask(task);}
    for(const command of this.many<CommandRecord>('commands',run.id))if(command.status==='queued'){
      command.status='failed';command.errorCode='RUN_CANCELLED';this.saveCommand(command);
      this.event(run.id,`command.finished:${command.id}`,'command.finished',{commandId:command.id,status:'failed',code:'RUN_CANCELLED'});
    }
    this.uiEvent(run.id,'run.cancelled','run.cancelled',payload);return run;
  }
  planRun(scope:ToolScope,input:PlanRunInput):RunStrategy {
    object(input,['requestId','mode','reason','acceptance','ownWork']);
    const requestId=id(input.requestId),payload={mode:input.mode,reason:text(input.reason,4000,'strategy reason'),acceptance:text(input.acceptance,4000,'strategy acceptance'),ownWork:text(input.ownWork,4000,'planned own work')};
    if(!['direct','delegated'].includes(payload.mode))throw fault('INVALID_INPUT','Invalid strategy mode.',400);
    return this.tool(scope,'plan_run',requestId,payload,run=>{
      if(this.codeRecord(run.id,'host-direct-v1')&&payload.mode!=='direct')throw fault('STRATEGY_CONSTRAINT','The host requires direct execution.');
      if(!run.leadPolicy)throw fault('STRATEGY_UNSUPPORTED','This legacy run does not select an adaptive strategy.');
      const handoff=this.codeRecord<DshCodeHandoff>(run.id,'dsh-handoff');
      if(handoff?.plan&&payload.mode!==(handoff.plan.strategy==='direct'?'direct':'delegated'))throw fault('DSH_STRATEGY_MISMATCH','Use the persisted DSH strategy.');
      if(run.executionContract&&run.executionContract.requiredMode!=='autonomous'&&payload.mode!==run.executionContract.requiredMode)throw fault('STRATEGY_CONSTRAINT','The selected mode violates the immutable execution contract.');
      if(run.strategy)throw fault('STRATEGY_ALREADY_DECIDED','The execution strategy is immutable.');
      if(this.db.prepare('SELECT 1 FROM tasks WHERE run_id=? LIMIT 1').get(run.id)
        ||this.db.prepare("SELECT 1 FROM commands WHERE run_id=? AND role='worker' LIMIT 1").get(run.id))throw fault('STRATEGY_TOO_LATE','Select a strategy before creating delegated work.');
      const strategy:RunStrategy={...payload,commandId:scope.commandId,createdAt:this.time()};
      run.strategy=strategy;this.saveRun(run);
      this.event(run.id,'run.strategy','run.strategy',{...strategy});return strategy;
    });
  }
  consultPeer(scope:ToolScope,input:ConsultPeerInput):PeerConsultationRecord {
    object(input,['requestId','questionId','targetTaskId','targetResultId','reason']);
    const requestId=id(input.requestId),payload={questionId:id(input.questionId),targetTaskId:id(input.targetTaskId),targetResultId:id(input.targetResultId),reason:text(input.reason,4000,'consultation reason')};
    return this.tool(scope,'consult_peer',requestId,payload,run=>{
      if(!run.peerPolicy)throw fault('PEER_UNSUPPORTED','This run does not support peer consultation.');
      const snapshot=this.readSnapshot(run.id),question=this.clarification(run.id,payload.questionId),sourceTask=this.task(run.id,question.taskId),targetTask=this.task(run.id,payload.targetTaskId),targetArtifact=this.artifact(run.id,payload.targetResultId);
      if(question.status!=='pending'||sourceTask.status!=='queued'||question.taskRevision!==sourceTask.revision||question.attempt!==sourceTask.attempt||question.workerRound!==(sourceTask.workerRound??0))throw fault('STALE_CLARIFICATION','Consultation requires the current pending worker question.');
      if(sourceTask.id===targetTask.id)throw fault('PEER_SELF_CONSULTATION','A task cannot consult itself.');
      if(targetTask.status!=='accepted'||targetTask.resultId!==targetArtifact.id||targetArtifact.taskId!==targetTask.id||targetArtifact.attempt!==targetTask.attempt||targetArtifact.taskRevision!==targetTask.revision)throw fault('PEER_TARGET_NOT_ACCEPTED','The peer must have the exact current accepted artifact.');
      if((snapshot.peerConsultations??[]).some(value=>value.questionId===question.id))throw fault('QUESTION_CONSULTATION_LIMIT','This question has already used its consultation.');
      if((snapshot.peerConsultations??[]).length>=run.peerPolicy.maxConsultationsPerRun)throw fault('CONSULTATION_LIMIT','The run consultation budget is exhausted.');
      if(run.mainTurns>=run.limits.maxMainTurns)throw fault('MAIN_TURN_LIMIT','A main turn must remain to review the consultation.');
      this.checkCommandContract(this.command(run.id,question.sourceCommandId),sourceTask);
      this.checkCommandContract(this.command(run.id,targetArtifact.commandId),targetTask);
      const dependencies=targetTask.dependsOnTaskIds.map(taskId=>this.artifact(run.id,this.task(run.id,taskId).resultId!));
      const context={question,sourceTask,targetTask,targetArtifact,targetContext:workerInput(targetTask,dependencies,snapshot)};
      text(context.targetContext,1048576,'frozen peer context');
      const record:PeerConsultationRecord={id:randomUUID(),runId:run.id,...payload,sourceTaskId:sourceTask.id,requestedByCommandId:scope.commandId,context,sha256:'',createdAt:this.time()};
      record.sha256=peerRequestDigest(record);
      this.db.prepare('INSERT INTO peer_consultations VALUES(?,?,?,?)').run(record.id,run.id,record.questionId,JSON.stringify(record));
      this.event(run.id,`peer.requested:${record.id}`,'peer.requested',{consultationId:record.id,questionId:question.id,sourceTaskId:sourceTask.id,targetTaskId:targetTask.id,targetResultId:targetArtifact.id,sha256:record.sha256});
      return record;
    });
  }
  reviewPeer(scope:ToolScope,input:ReviewPeerInput):PeerReviewRecord {
    object(input,['requestId','consultationId','replyId','decision','text']);
    if(!['adopt','reject'].includes(input.decision))throw fault('INVALID_INPUT','Invalid peer review decision.',400);
    const requestId=id(input.requestId),payload={consultationId:id(input.consultationId),replyId:id(input.replyId),decision:input.decision,text:text(input.text,8000,'peer review')};
    return this.tool(scope,'review_peer',requestId,payload,run=>{
      if(!run.peerPolicy)throw fault('PEER_UNSUPPORTED','This run does not support peer consultation.');
      const snapshot=this.readSnapshot(run.id),request=this.peerRequest(run.id,payload.consultationId);this.checkPeerRequest(request);
      if((snapshot.peerReviews??[]).some(value=>value.consultationId===request.id))throw fault('PEER_ALREADY_REVIEWED','The consultation already has an immutable review.');
      const reply=snapshot.peerReplies?.find(value=>value.id===payload.replyId&&value.consultationId===request.id);
      if(!reply)throw fault('PEER_REPLY_NOT_FOUND','The exact consultation reply is not available.',404);
      const command=this.command(run.id,reply.commandId);
      if(command.status!=='completed'||command.kind!=='consultation')throw fault('PEER_REPLY_NOT_SETTLED','The consultation reply has not settled.');
      if(payload.decision==='adopt'&&reply.decision!=='answer')throw fault('PEER_UNABLE_NOT_ADOPTABLE','An unable reply cannot answer the question.');
      const record:PeerReviewRecord={id:randomUUID(),runId:run.id,...payload,commandId:scope.commandId,sha256:'',createdAt:this.time()};
      record.sha256=peerReviewDigest(request,reply,record);
      this.db.prepare('INSERT INTO peer_reviews VALUES(?,?,?,?,?)').run(record.id,run.id,request.id,reply.id,JSON.stringify(record));
      if(payload.decision==='adopt'){
        const question=this.clarification(run.id,request.questionId),task=this.task(run.id,request.sourceTaskId);
        question.reply={commandId:scope.commandId,decision:'answer',text:payload.text,evidenceBindings:[this.peerBinding(request)],peerBindings:[{consultationId:request.id,replyId:reply.id,reviewId:record.id,sha256:record.sha256}],createdAt:record.createdAt};
        question.status='answered';question.sha256=clarificationDigest(question);
        task.workerRound=integer((task.workerRound??0)+1,1,run.interaction!.maxQuestionsPerTask);this.saveTask(task);
        this.db.prepare("UPDATE clarifications SET status=?,body=? WHERE id=? AND status='pending'").run(question.status,JSON.stringify(question),question.id);
        this.event(run.id,`clarification.answered:${question.id}`,'clarification.answered',{questionId:question.id,taskId:task.id,taskRevision:task.revision,attempt:task.attempt,workerRound:task.workerRound,replyCommandId:scope.commandId,decision:'answer',sha256:question.sha256,evidenceBindings:question.reply.evidenceBindings,peerBindings:question.reply.peerBindings});
      }
      this.event(run.id,`peer.reviewed:${record.id}`,'peer.reviewed',{consultationId:request.id,replyId:reply.id,reviewId:record.id,questionId:request.questionId,decision:record.decision,sha256:record.sha256});return record;
    });
  }
  answerQuestion(scope:ToolScope,input:AnswerQuestionInput):ClarificationRecord {
    object(input,['requestId','questionId','decision','text','evidenceResultIds']);
    if(!['answer','unable'].includes(input.decision)||!Array.isArray(input.evidenceResultIds)||input.evidenceResultIds.length>4)throw fault('INVALID_INPUT','Invalid clarification reply.',400);
    const evidenceResultIds=input.evidenceResultIds.map(id).sort();
    if(new Set(evidenceResultIds).size!==evidenceResultIds.length)throw fault('INVALID_INPUT','Evidence result identifiers must be unique.',400);
    const requestId=id(input.requestId),payload={questionId:id(input.questionId),decision:input.decision,text:text(input.text,8000,'clarification reply'),evidenceResultIds};
    return this.tool(scope,'answer_question',requestId,payload,run=>{
      if(!run.interaction)throw fault('INTERACTION_UNSUPPORTED','This run does not support worker clarification.');
      const record=this.clarification(run.id,payload.questionId),task=this.task(run.id,record.taskId);
      if(unresolvedPeerConsultations(this.readSnapshot(run.id)).some(value=>value.questionId===record.id))throw fault('PEER_REVIEW_REQUIRED','Review the requested peer consultation before answering this question.');
      if(record.status!=='pending')throw fault('CLARIFICATION_ALREADY_ANSWERED','This clarification already has an immutable reply.');
      if(task.status!=='queued'||record.taskRevision!==task.revision||record.attempt!==task.attempt||record.workerRound!==(task.workerRound??0))throw fault('STALE_CLARIFICATION','This question does not match the current task contract.');
      const source=this.command(run.id,record.sourceCommandId);
      if(source.status!=='completed'||source.taskId!==task.id||source.workerRound!==record.workerRound)throw fault('STALE_CLARIFICATION','This question has no matching completed worker turn.');
      this.checkCommandContract(source,task);
      const evidenceBindings=evidenceResultIds.map(resultId=>{
        const artifact=this.artifact(run.id,resultId),evidenceTask=this.task(run.id,artifact.taskId);
        if(evidenceTask.status!=='accepted'||evidenceTask.resultId!==artifact.id||artifact.attempt!==evidenceTask.attempt||artifact.taskRevision!==evidenceTask.revision)throw fault('EVIDENCE_NOT_ACCEPTED','Clarification evidence must be a current accepted artifact.');
        this.checkCommandContract(this.command(run.id,artifact.commandId),evidenceTask);
        return {taskId:artifact.taskId,taskRevision:artifact.taskRevision,attempt:artifact.attempt,resultId:artifact.id,sha256:artifact.sha256};
      }).sort((a,b)=>a.taskId.localeCompare(b.taskId));
      record.reply={commandId:scope.commandId,decision:payload.decision,text:payload.text,evidenceBindings,createdAt:this.time()};
      record.status=payload.decision==='answer'?'answered':'unresolved';
      if(payload.decision==='answer'){
        task.workerRound=integer((task.workerRound??0)+1,1,run.interaction.maxQuestionsPerTask);
        record.sha256=clarificationDigest(record);
      }else if(!run.userInputPolicy){
        task.status='failed';task.feedback=payload.text;
        this.block(run,'CLARIFICATION_UNRESOLVED',record.id,null);
        this.event(run.id,`task.clarification_unresolved:${record.id}`,'task.failed',{taskId:task.id,attempt:task.attempt,code:'CLARIFICATION_UNRESOLVED',questionId:record.id});
      }
      this.saveTask(task);
      this.db.prepare("UPDATE clarifications SET status=?,body=? WHERE id=? AND status='pending'").run(record.status,JSON.stringify(record),record.id);
      this.event(run.id,`clarification.${record.status}:${record.id}`,`clarification.${record.status}`,{questionId:record.id,taskId:task.id,taskRevision:task.revision,attempt:task.attempt,workerRound:task.workerRound,replyCommandId:scope.commandId,decision:payload.decision,sha256:record.sha256,evidenceBindings});
      return record;
    });
  }
  resolveQuestion(scope:ToolScope,input:ResolveQuestionInput):UserInputResolutionRecord {
    object(input,['requestId','questionId','inputId','decision','text','evidenceResultIds']);
    if(!['answer','unable'].includes(input.decision)||!Array.isArray(input.evidenceResultIds)||input.evidenceResultIds.length>4)throw fault('INVALID_INPUT','Invalid input resolution.',400);
    const evidenceResultIds=input.evidenceResultIds.map(id).sort();
    if(new Set(evidenceResultIds).size!==evidenceResultIds.length)throw fault('INVALID_INPUT','Evidence result identifiers must be unique.',400);
    const requestId=id(input.requestId),payload={questionId:id(input.questionId),inputId:id(input.inputId),decision:input.decision,text:text(input.text,8000,'input resolution'),evidenceResultIds};
    return this.tool(scope,'resolve_question',requestId,payload,run=>{
      if(!run.userInputPolicy)throw fault('USER_INPUT_UNSUPPORTED','This run does not support supplementary user input.');
      const snapshot=this.readSnapshot(run.id),question=this.clarification(run.id,payload.questionId),task=this.task(run.id,question.taskId);
      const effective=effectiveClarification(snapshot,question);
      if(effective.status!=='unresolved'||question.reply?.decision!=='unable')throw fault('QUESTION_NOT_UNRESOLVED','This question does not require user input.');
      const submitted=(snapshot.userInputs??[]).find(value=>value.id===payload.inputId&&value.questionId===question.id);
      if(!submitted)throw fault('INPUT_NOT_FOUND','This input does not belong to the question.',404);
      if(!pendingUserInputs(snapshot).some(value=>value.id===submitted.id))throw fault('INPUT_ALREADY_RESOLVED','This input already has an immutable resolution.');
      if(task.status!=='queued'||task.revision!==question.taskRevision||task.attempt!==question.attempt||(task.workerRound??0)!==question.workerRound)throw fault('STALE_CLARIFICATION','This question no longer matches the task.');
      const source=this.command(run.id,question.sourceCommandId);
      if(source.status!=='completed'||source.taskId!==task.id||source.workerRound!==question.workerRound)throw fault('STALE_CLARIFICATION','This question has no matching completed worker turn.');
      this.checkCommandContract(source,task);
      const evidenceBindings=evidenceResultIds.map(resultId=>{
        const artifact=this.artifact(run.id,resultId),evidenceTask=this.task(run.id,artifact.taskId);
        if(evidenceTask.status!=='accepted'||evidenceTask.resultId!==artifact.id||artifact.attempt!==evidenceTask.attempt||artifact.taskRevision!==evidenceTask.revision)throw fault('EVIDENCE_NOT_ACCEPTED','Resolution evidence must be a current accepted artifact.');
        this.checkCommandContract(this.command(run.id,artifact.commandId),evidenceTask);
        return {taskId:artifact.taskId,taskRevision:artifact.taskRevision,attempt:artifact.attempt,resultId:artifact.id,sha256:artifact.sha256};
      }).sort((a,b)=>a.taskId.localeCompare(b.taskId));
      const record:UserInputResolutionRecord={id:randomUUID(),runId:run.id,questionId:question.id,inputId:submitted.id,commandId:scope.commandId,
        decision:payload.decision,text:payload.text,evidenceBindings,createdAt:this.time(),sha256:''};
      const inputs=(snapshot.userInputs??[]).filter(value=>value.questionId===question.id).sort((a,b)=>a.sequence-b.sequence);
      const previous=effective.userInputResolutions??[];
      record.sha256=resolutionDigest(question,inputs,previous,record);
      this.db.prepare('INSERT INTO user_input_resolutions VALUES(?,?,?,?,?,?)').run(record.id,run.id,question.id,submitted.id,scope.commandId,JSON.stringify(record));
      if(record.decision==='answer'){
        task.workerRound=integer((task.workerRound??0)+1,1,run.interaction!.maxQuestionsPerTask);this.saveTask(task);
      }else if(inputs.length>=run.userInputPolicy.maxSubmissionsPerQuestion){
        task.status='failed';task.feedback=payload.text;this.saveTask(task);
        this.block(run,'USER_INPUT_EXHAUSTED',question.id,null);
        this.event(run.id,`task.user_input_exhausted:${question.id}`,'task.failed',{taskId:task.id,questionId:question.id,code:'USER_INPUT_EXHAUSTED'});
      }
      this.event(run.id,`user_input.resolved:${record.id}`,'user_input.resolved',{inputId:submitted.id,resolutionId:record.id,questionId:question.id,taskId:task.id,decision:record.decision,sha256:record.sha256,replyCommandId:scope.commandId});
      return record;
    });
  }
  delegate(scope:ToolScope,input:DelegateInput):TaskRecord {
    object(input,['requestId','taskKey','capability','instruction','acceptance','dependsOnTaskIds']);
    const requestId=id(input.requestId),taskKey=text(input.taskKey,80,'task key');
    if(!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/u.test(taskKey)||!['analysis','verification'].includes(input.capability))throw fault('INVALID_INPUT','Invalid task capability or key.',400);
    const dependsOnTaskIds=dependencies(input.dependsOnTaskIds??[]);
    // Omitted dependencies retain the P1 payload hash for old request receipts.
    const payload={taskKey,capability:input.capability,instruction:text(input.instruction,16000,'instruction'),acceptance:text(input.acceptance,8000,'acceptance'),
      ...(input.dependsOnTaskIds===undefined?{}:{dependsOnTaskIds})};
    return this.tool(scope,'delegate',requestId,payload,run=>{
      if(this.codeRecord(run.id,'host-direct-v1'))throw fault('STRATEGY_CONSTRAINT','Direct execution cannot delegate.');
      const plan=this.codeRecord<DshCodeHandoff>(run.id,'dsh-handoff')?.plan;
      if(plan){
        const index=plan.workers.findIndex(w=>w.slot===taskKey);
        if(index<0)throw fault('DSH_SLOT_DENIED','The slot is not assigned by DSH.');
        if(plan.strategy==='serial-workers'&&plan.workers.slice(0,index).some(w=>!this.many<TaskRecord>('tasks',run.id).some(t=>t.taskKey===w.slot&&t.status==='accepted')))throw fault('DSH_PREDECESSOR_PENDING','Accept earlier DSH tasks before dispatching this slot.');
      }
      if(run.codeContract&&(!Object.hasOwn(run.codeContract.workers,taskKey)||dependsOnTaskIds.length))throw fault('CODE_TASK_SCOPE','Use a declared code slot; code dependencies are not supported in v1.');
      if(run.leadPolicy&&!run.strategy)throw fault('STRATEGY_REQUIRED','Select a strategy before delegating.');
      if(run.leadPolicy&&run.strategy?.mode!=='delegated')throw fault('STRATEGY_DIRECT','A direct run cannot delegate tasks.');
      if(this.db.prepare('SELECT 1 FROM tasks WHERE run_id=? AND task_key=?').get(run.id,taskKey))throw fault('TASK_KEY_EXISTS','The task key is already in use.');
      const count=Number(this.db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE run_id=?').get(run.id)!.n);
      if(count>=run.limits.maxTasks)throw fault('TASK_LIMIT','The task budget is exhausted.');
      const task:TaskRecord={id:randomUUID(),runId:run.id,...payload,...(plan?{instruction:JSON.stringify({dshTask:plan.workers.find(w=>w.slot===taskKey),executorInstruction:payload.instruction})}:{}),status:'queued',attempt:1,feedback:null,resultId:null,revision:1,dependsOnTaskIds,...(run.interaction?{workerRound:0}:{})};
      this.validateGraph(run.id,task.id,dependsOnTaskIds);
      this.db.prepare('INSERT INTO tasks VALUES(?,?,?,?,?,?)').run(task.id,run.id,taskKey,task.attempt,task.status,JSON.stringify(task));
      if(run.codeContract)this.db.prepare('INSERT INTO code_state VALUES(?,?,?)').run(run.id,`task-key:${task.id}`,JSON.stringify({key:taskKey}));
      this.event(run.id,`task.queued:${task.id}:1`,'task.queued',{taskId:task.id,attempt:1});return task;
    });
  }
  updateTask(scope:ToolScope,input:UpdateTaskInput):TaskRecord {
    object(input,['requestId','taskId','expectedRevision','instruction','acceptance','dependsOnTaskIds','reason']);
    const requestId=id(input.requestId),payload={taskId:id(input.taskId),expectedRevision:integer(input.expectedRevision,1,16),
      instruction:text(input.instruction,16000,'instruction'),acceptance:text(input.acceptance,8000,'acceptance'),
      dependsOnTaskIds:dependencies(input.dependsOnTaskIds),reason:text(input.reason,8000,'update reason')};
    return this.tool(scope,'update_task',requestId,payload,run=>{
      if(run.codeContract)throw fault('CODE_CONTRACT_IMMUTABLE','Code slot contracts cannot be revised.');
      const task=this.task(run.id,payload.taskId);this.editable(task,payload.expectedRevision);
      this.validateGraph(run.id,task.id,payload.dependsOnTaskIds);
      if(task.instruction===payload.instruction&&task.acceptance===payload.acceptance&&digest(task.dependsOnTaskIds)===digest(payload.dependsOnTaskIds))throw fault('TASK_UNCHANGED','The proposed task contract is unchanged.');
      const previousRevision=task.revision;
      task.instruction=payload.instruction;task.acceptance=payload.acceptance;task.dependsOnTaskIds=payload.dependsOnTaskIds;
      task.revision++;task.feedback=payload.reason;this.saveTask(task);
      this.event(run.id,`task.updated:${task.id}:${task.revision}`,'task.updated',{taskId:task.id,previousRevision,revision:task.revision,requestId,reason:payload.reason});
      return task;
    });
  }
  cancelTask(scope:ToolScope,input:CancelTaskInput):TaskRecord {
    object(input,['requestId','taskId','expectedRevision','reason']);
    const requestId=id(input.requestId),payload={taskId:id(input.taskId),expectedRevision:integer(input.expectedRevision,1,16),reason:text(input.reason,8000,'cancellation reason')};
    return this.tool(scope,'cancel_task',requestId,payload,run=>{
      const task=this.task(run.id,payload.taskId);this.editable(task,payload.expectedRevision);
      if(this.many<TaskRecord>('tasks',run.id).some(value=>value.status!=='cancelled'&&value.dependsOnTaskIds.includes(task.id)))throw fault('TASK_HAS_DEPENDENTS','Remove or cancel dependent tasks before cancelling this task.');
      const previousRevision=task.revision;
      task.status='cancelled';task.revision++;task.feedback=payload.reason;this.saveTask(task);
      this.event(run.id,`task.cancelled:${task.id}:${task.revision}`,'task.cancelled',{taskId:task.id,previousRevision,revision:task.revision,requestId,reason:payload.reason});
      return task;
    });
  }
  review(scope:ToolScope,input:ReviewInput):TaskRecord {
    object(input,['requestId','taskId','resultId','decision','reason','assessment']);
    const requestId=id(input.requestId),payload={taskId:id(input.taskId),resultId:id(input.resultId),decision:input.decision,reason:text(input.reason,8000,'review reason'),...(input.assessment!==undefined?{assessment:input.assessment}:{})};
    if(!['accept','reject'].includes(payload.decision))throw fault('INVALID_INPUT','Invalid review decision.',400);
    return this.tool(scope,'review',requestId,payload,run=>{
      const task=this.task(run.id,payload.taskId);
      const rawArtifact=this.one<ArtifactRecord>('SELECT body FROM artifacts WHERE id=? AND run_id=?',payload.resultId,run.id);
      const artifact=rawArtifact?this.normalize('artifacts',rawArtifact):undefined;
      if(task.status!=='submitted'||task.resultId!==payload.resultId||!artifact||artifact.taskId!==task.id||artifact.attempt!==task.attempt)throw fault('STALE_RESULT','Only the current submitted artifact may be reviewed.');
      const command=this.command(run.id,artifact.commandId);
      this.checkCommandContract(command,task);
      if(artifact.taskRevision!==task.revision||digest(artifact.dependencyBindings)!==digest(command.dependencyBindings))throw fault('STALE_RESULT','The artifact does not match the current task contract.');
      if(run.interaction&&(artifact.workerRound!==command.workerRound||digest(artifact.clarificationBindings??[])!==digest(command.clarificationBindings??[])))throw fault('STALE_RESULT','The artifact does not match its clarification context.');
      if(run.codeContract?.assessmentPolicy){
        if(!/^[A-Za-z0-9_-]{1,160}$/.test(requestId))throw fault('CODE_ASSESSMENT_INVALID','Structured review identifiers must be usable in frozen Worker feedback.');
        const policy=run.codeContract.assessmentPolicy;
        if(payload.assessment===undefined)throw fault('CODE_ASSESSMENT_REQUIRED','This frozen contract requires a structured criterion review.');
        const assessment=validateCodeAssessment(policy,payload.assessment,payload.decision);
        const actor=`${task.id}:${task.revision}:${task.attempt}`,publication=this.codeRecord(run.id,`published:${actor}`),inspection=this.codeRecord(run.id,`inspected:${actor}`);
        if(!publication||assessment.publicationHash!==digest(publication))throw fault('CODE_PUBLICATION_MISMATCH','Assessment must bind the exact current publication.');
        if(inspection?.publicationHash!==assessment.publicationHash||inspection.commandId!==scope.commandId)throw fault('CODE_INSPECTION_REQUIRED','Inspect this exact publication in the current main turn before any structured review.');
        const test=this.codeRecord(run.id,publication.testReceipt),slot=run.codeContract.workers[task.taskKey];
        if(publication.actor!==actor||publication.contractHash!==digest(run.codeContract)||!slot||!test||test.actor!==actor||test.state!=='completed'||test.passed!==true||test.treeHash!==publication.treeHash)throw fault('CODE_ASSESSMENT_EVIDENCE','Publication must have exact host-owned test evidence.');
        let testReferences=0;
        for(const rating of assessment.ratings)for(const evidence of rating.evidence){
          if(evidence.kind==='file'){
            if(!slot.writeFiles.includes(evidence.path)||!publication.files.some((f:{path:string})=>f.path===evidence.path))throw fault('CODE_ASSESSMENT_EVIDENCE','File evidence must be an actual changed file in this worker slot.');
          }else{
            if(evidence.receiptKey!==publication.testReceipt)throw fault('CODE_ASSESSMENT_EVIDENCE','Test evidence must match the exact published tree receipt.');testReferences++;
          }
        }
        if(payload.decision==='accept'&&!testReferences)throw fault('CODE_ASSESSMENT_EVIDENCE','An acceptance must cite the exact host test receipt.');
        const record:CodeReviewRecord={version:1,id:requestId,runId:run.id,taskId:task.id,taskRevision:task.revision,attempt:task.attempt,resultId:artifact.id,artifactSha256:artifact.sha256,workerCommandId:command.id,reviewerCommandId:scope.commandId,source:'main-model',model:run.executionContract?.model??null,decision:payload.decision,reason:payload.reason,contractHash:digest(run.codeContract),policyHash:digest(policy),publicationHash:assessment.publicationHash,treeHash:publication.treeHash,testReceipt:publication.testReceipt,assessment,createdAt:this.time()};
        this.db.prepare('INSERT INTO code_reviews VALUES(?,?,?,?,?,?)').run(run.id,requestId,task.id,artifact.id,scope.commandId,JSON.stringify(record));
        this.event(run.id,`code.reviewed:${requestId}`,'code.reviewed',{taskId:task.id,resultId:artifact.id,reviewId:requestId,decision:payload.decision,sha256:digest(record),source:'main-model'});
      }else if(payload.assessment!==undefined)throw fault('CODE_ASSESSMENT_UNSUPPORTED','This contract does not declare a structured assessment policy.');
      this.event(run.id,`task.reviewed:${requestId}`,'task.reviewed',{taskId:task.id,resultId:artifact.id,decision:payload.decision,reason:payload.reason});
      if(payload.decision==='accept'){
        if(run.codeContract){
          const actor=`${task.id}:${task.revision}:${task.attempt}`,publication=this.codeRecord(run.id,`published:${actor}`),inspection=this.codeRecord(run.id,`inspected:${actor}`);
          if(!publication)throw fault('CODE_PUBLICATION_REQUIRED','An exact code publication and passed tests are required.');
          if(inspection?.publicationHash!==digest(publication)||inspection.commandId!==scope.commandId)throw fault('CODE_INSPECTION_REQUIRED','Inspect this exact publication in the current main turn before accepting.');
        }
        task.status='accepted';this.saveTask(task);
        if(run.codeContract)this.db.prepare('INSERT INTO code_state VALUES(?,?,?)').run(run.id,`accepted:${task.id}`,JSON.stringify({actor:`${task.id}:${task.revision}:${task.attempt}`,status:'accepted'}));
        this.event(run.id,`task.accepted:${task.id}:${task.attempt}`,'task.accepted',{taskId:task.id,attempt:task.attempt,resultId:task.resultId});
      }else if(task.attempt>=run.limits.maxAttempts){
        task.status='failed';task.feedback=payload.reason;this.saveTask(task);
        this.event(run.id,`task.failed:${task.id}:${task.attempt}`,'task.failed',{taskId:task.id,attempt:task.attempt,code:'ATTEMPT_LIMIT'});
        this.block(run,'ATTEMPT_LIMIT',task.id);
      }else{
        task.status='queued';task.attempt++;task.resultId=null;task.feedback=payload.reason;this.saveTask(task);
        this.event(run.id,`task.queued:${task.id}:${task.attempt}`,'task.queued',{taskId:task.id,attempt:task.attempt});
      }
      return task;
    });
  }
  complete(scope:ToolScope,input:CompleteInput):RunRecord {
    object(input,['requestId','report','ownContribution','acceptedResultIds']);
    const requestId=id(input.requestId);
    if(!Array.isArray(input.acceptedResultIds)||input.acceptedResultIds.length>4)throw fault('INVALID_INPUT','Invalid accepted artifact set.',400);
    const acceptedResultIds=input.acceptedResultIds.map(id).sort();
    if(new Set(acceptedResultIds).size!==acceptedResultIds.length)throw fault('INVALID_INPUT','Accepted artifact identifiers must be unique.',400);
    const payload={report:text(input.report,64000,'final report'),ownContribution:text(input.ownContribution,32000,'main contribution'),acceptedResultIds};
    return this.tool(scope,'complete',requestId,payload,run=>{
      const tasks=this.many<TaskRecord>('tasks',run.id),accepted=tasks.filter(task=>task.status==='accepted');
      const development=this.codeRecord<DshCodeHandoff>(run.id,'dsh-handoff')?.plan;
      if(development?.workers.some(w=>!accepted.some(t=>t.taskKey===w.slot)))throw fault('DSH_TASKS_INCOMPLETE','Every DSH-assigned slot must be accepted before completion.');
      if(run.peerPolicy&&unresolvedPeerConsultations(this.readSnapshot(run.id)).length)throw fault('PEER_REVIEW_REQUIRED','Every peer consultation must be reviewed before completion.');
      if(run.interaction&&unresolvedClarifications(this.readSnapshot(run.id)).length)throw fault('CLARIFICATION_PENDING','Every clarification must be answered before completion.');
      if(run.leadPolicy){
        if(!run.strategy)throw fault('STRATEGY_REQUIRED','Select a strategy before completing.');
        if(this.command(run.id,run.strategy.commandId).role!=='main')throw fault('INVALID_STRATEGY','The strategy must belong to this run main agent.');
      }
      if(run.leadPolicy&&run.strategy?.mode==='direct'){
        if(tasks.length||this.db.prepare("SELECT 1 FROM commands WHERE run_id=? AND role='worker' LIMIT 1").get(run.id))throw fault('DIRECT_HAS_DELEGATED_WORK','A direct run must not contain tasks or worker commands.');
      }else if(!accepted.length||tasks.some(task=>task.status!=='cancelled'&&(task.status!=='accepted'||!task.resultId)))throw fault('TASKS_NOT_ACCEPTED','At least one task must be accepted, and every remaining task must be accepted or cancelled.');
      const expected=accepted.map(task=>task.resultId!).sort();
      if(JSON.stringify(expected)!==JSON.stringify(acceptedResultIds))throw fault('RESULT_SET_MISMATCH','The accepted artifact set does not match the completed tasks.');
      if(run.codeContract){
        const receipt=this.codeRecord<NonNullable<RunRecord['codeResult']>>(run.id,'final');
        if(!receipt||JSON.stringify([...receipt.integrated].sort())!==JSON.stringify(accepted.map(t=>t.id).sort()))throw fault('CODE_INTEGRATION_REQUIRED','Finalize the exact integrated code and main contribution before completing.');
        assertCodeFinalEvidence(run.codeContract,receipt);run.codeResult=receipt;
      }
      run.status='completed';run.finalReport=payload.report;run.ownContribution=payload.ownContribution;run.blockedReason=null;this.saveRun(run);
      this.event(run.id,this.codeRecord(run.id,'delivery-correction')?'run.completed:correction':'run.completed','run.completed',{acceptedResultIds});return run;
    });
  }
  codeReviews(runId:string):CodeReviewRecord[] {return this.db.prepare('SELECT body FROM code_reviews WHERE run_id=? ORDER BY rowid').all(runId).map(r=>JSON.parse(String(r.body)));}
  /** Reopen a settled run for its original executor without resetting its submission budget. */
  queueDeliveryCorrection(runId:string,sourceDigest:string,feedback:string):void {
    this.transaction(()=>{
      this.assertNoController(runId);
      const snapshot=this.readSnapshot(runId),run=snapshot.run;
      const key='delivery-correction',prior=this.codeRecord(runId,key);
      if(prior){
        if(prior.sourceDigest!==sourceDigest||prior.feedback!==feedback)throw fault('REQUEST_CONFLICT','The correction already belongs to a different review.');
        return;
      }
      const candidate=this.codeRecord(runId,'final');
      const digest=run.codeContract&&candidate?codeHash({final:candidate,report:run.finalReport}):finalReportDigest(snapshot);
      if(run.status!=='completed'||!run.finalReport||sourceDigest!==digest||run.codeContract&&(!candidate||!run.codeContract.dispatchReviewVersion)||
        this.codeRecord(runId,'host-handoff-v1')||this.db.prepare('SELECT 1 FROM ui_acceptances WHERE run_id=?').get(runId)||
        snapshot.commands.some(c=>c.status!=='completed'&&!c.supersededBy)||!run.mainThreadId)throw fault('DSH_STALE_EVIDENCE','Correction requires a settled, unaccepted result.');
      if(run.mainTurns>=run.limits.maxMainTurns)throw fault('MAIN_TURN_LIMIT','The original execution budget is exhausted.');
      if(candidate&&run.codeContract)assertCodeFinalEvidence(run.codeContract,candidate);
      const commandId=randomUUID(),instruction=text(feedback,16000,'review feedback');
      const command:CommandRecord={id:commandId,runId,dedupeKey:'main:'+(run.mainTurns+1),role:'main',taskId:null,attempt:null,
        input:'Revise the candidate according to the DSH review. Keep the original contract, inspect the current state, use new request IDs prefixed with '+commandId+' and submit the corrected result for review.\nDSH feedback: '+JSON.stringify(instruction)+'\n'+mainInput(snapshot),
        status:'queued',clientMessageId:randomUUID(),threadId:run.mainThreadId,turnId:null,output:null,errorCode:null,epoch:null,
        createdAt:this.time(),taskRevision:null,dependencyBindings:[],submissionState:'not_started'};
      // Archive the exact candidate before reopening the working tree. Its writes and tests stay in the log.
      this.db.prepare('INSERT INTO code_state VALUES(?,?,?)').run(runId,key,JSON.stringify({sourceDigest,feedback,commandId,report:run.finalReport,ownContribution:run.ownContribution,final:candidate??null}));
      if(candidate)this.db.prepare("DELETE FROM code_state WHERE run_id=? AND key='final'").run(runId);
      run.status='running';run.mainTurns++;run.finalReport=null;run.ownContribution=null;delete run.codeResult;this.saveRun(run);
      this.db.prepare("INSERT INTO commands(id,run_id,dedupe_key,role,task_id,attempt,status,epoch,body) VALUES(?,?,?,'main',NULL,NULL,'queued',NULL,?)").run(commandId,runId,command.dedupeKey,JSON.stringify(command));
      this.event(runId,'delivery.correction','delivery.correction',{commandId,sourceDigest});
    });
  }

  /** Host-only: freeze the leader handoff before any command is dispatched. */
  registerCodeHandoff(runId:string,instruction:string,plan?:DshDevelopmentPlan,allowedProofs?:string[]):DshCodeHandoff {
    return this.transaction(()=>{
      const run=this.run(runId),contract=run.codeContract;
      if(!contract||!instruction.trim()||instruction.length>16000)throw fault('DSH_INVALID_HANDOFF','A bounded code handoff is required.');
      if(contract.sharedFileReadVersion&&run.gatewayContract&&plan?.sharedFileRead==='each-executor'&&plan.workers.length)
        throw fault('GATEWAY_WORKER_FILE_READ_UNAVAILABLE','This Gateway cannot make its own task-file tool calls. Use the native executor for this read requirement.');
      const validated=plan?validateDevelopmentPlan(plan,{version:1,
        ...(allowedProofs?{allowedProofs,workerTestFiles:Object.fromEntries(Object.entries(contract.workers).map(([key,worker])=>[key,worker.testFiles]))}:{}),
        harnesses:[{id:'codex',label:'Codex'}],workerSlots:Object.keys(contract.workers),...(contract.dispatchReviewVersion?{requiredWorkerSlots:requiredWorkerSlots(contract)}:{}),...(contract.artifactRequirements?{artifactRequirementIds:contract.artifactRequirements.artifacts.map(a=>a.id)}:{}),workerWriteFiles:Object.fromEntries(Object.entries(contract.workers).map(([k,v])=>[k,v.writeFiles])),maxParallelWorkers:2},contract.sharedFileReadVersion?'frozen':undefined):undefined;
      const body={version:1 as const,instruction,...(validated?{plan:validated}:{})},value={...body,digest:digest(body)};
      const prior=this.codeRecord<DshCodeHandoff>(runId,'dsh-handoff');
      if(prior){if(prior.digest!==value.digest)throw fault('DSH_HANDOFF_CHANGED','The handoff is immutable.');return prior;}
      this.assertNoController(runId);
      if(run.status!=='running'||this.many<CommandRecord>('commands',runId).some(c=>c.status!=='queued')||this.many<TaskRecord>('tasks',runId).length||run.strategy)throw fault('DSH_HANDOFF_TOO_LATE','Register the handoff before execution.');
      if(validated){run.limits.maxParallelWorkers=validated.strategy==='parallel-workers'?Math.min(2,run.limits.maxParallelWorkers):1;this.saveRun(run);}
      this.db.prepare('INSERT INTO code_state VALUES(?,?,?)').run(runId,'dsh-handoff',JSON.stringify(value));
      this.event(runId,'dsh.handoff','code.receipt',{receiptKey:'dsh-handoff',sha256:value.digest});return value;
    });
  }
  /** UI-only observations share the existing store, never wake or mutate the scheduler. */
  sessionActivities(runId:string,commandId:string):AgentActivity[]{return this.codeRecord<AgentActivity[]>(runId,'session-activity:'+commandId)??[];}
  recordSessionActivity(runId:string,commandId:string,value:AgentActivity):void {
    const command=this.command(runId,commandId);
    if(command.threadId!==value.threadId||command.turnId!==value.turnId)return;
    const items=this.sessionActivities(runId,commandId),index=items.findIndex(i=>i.id===value.id);
    if(value.id.length>300||value.text.length>6000||!['summary','plan','message','tool'].includes(value.kind)||index<0&&items.length>=128)return;
    const item:AgentActivity={id:value.id,threadId:value.threadId,turnId:value.turnId,kind:value.kind,text:value.text,at:value.at,complete:value.complete,...(value.kind==='message'&&value.complete&&value.summarySource==='agent-progress'?{summarySource:'agent-progress' as const}:{}),...(value.truncated?{truncated:true}:{})};
    if(index<0)items.push(item);else items[index]=item;
    if(Buffer.byteLength(JSON.stringify(items))>160000)return;
    this.db.prepare('INSERT INTO code_state VALUES(?,?,?) ON CONFLICT(run_id,key) DO UPDATE SET body=excluded.body').run(runId,'session-activity:'+commandId,JSON.stringify(items));
  }
  sessionGuidance(runId:string):AgentGuidance[]{
    return this.db.prepare("SELECT body FROM code_state WHERE run_id=? AND key LIKE 'session-guidance:%' ORDER BY rowid").all(runId).map(r=>JSON.parse(String(r.body)));
  }
  priorSessionGuidance(runId:string,input:SessionGuidanceInput):AgentGuidance|undefined {
    object(input,['requestId','commandId','text']);id(input.requestId);id(input.commandId);
    if(typeof input.text!=='string'||!input.text.trim()||input.text.length>3000||input.text.includes('\0'))throw fault('INVALID_INPUT','A bounded guidance message is required.',400);
    const prior=this.codeRecord<AgentGuidance>(runId,'session-guidance:'+input.requestId);
    if(prior&&(prior.commandId!==input.commandId||prior.text!==input.text))throw fault('GUIDANCE_REQUEST_CONFLICT','This request already names another message.');
    return prior;
  }
  beginSessionGuidance(runId:string,input:SessionGuidanceInput):AgentGuidance {
    const prior=this.priorSessionGuidance(runId,input);if(prior)return prior;
    const run=this.run(runId),command=this.command(runId,input.commandId);this.assertRunning(run);
    if(command.status!=='acked'||!command.threadId||!command.turnId||this.codeRecord(runId,'host-handoff-v1'))throw fault('GUIDANCE_TURN_UNAVAILABLE','Only an owned active turn accepts guidance.');
    if(this.sessionGuidance(runId).length>=128)throw fault('GUIDANCE_LIMIT','The task guidance limit was reached.',429);
    const value:AgentGuidance={id:input.requestId,commandId:input.commandId,text:input.text,state:'dispatching',delivery:'active-turn',createdAt:Date.now(),updatedAt:Date.now()};
    this.db.prepare('INSERT INTO code_state VALUES(?,?,?)').run(runId,'session-guidance:'+input.requestId,JSON.stringify(value));return value;
  }
  finishSessionGuidance(runId:string,requestId:string,state:'delivered'|'unknown',error?:string):AgentGuidance {
    const value=this.codeRecord<AgentGuidance>(runId,'session-guidance:'+requestId);if(!value)throw fault('GUIDANCE_NOT_FOUND','No matching receipt.',404);
    if(value.state!=='dispatching')return value;
    Object.assign(value,{state,updatedAt:Date.now(),...(error?{error}:{})});
    this.db.prepare('UPDATE code_state SET body=? WHERE run_id=? AND key=?').run(JSON.stringify(value),runId,'session-guidance:'+requestId);return value;
  }
  codeRecord<T=any>(runId:string,key:string):T|undefined {return this.one<T>('SELECT body FROM code_state WHERE run_id=? AND key=?',runId,key);}
  codeRecords(runId:string):{key:string;value:any}[] {return this.db.prepare("SELECT key,body FROM code_state WHERE run_id=? AND key NOT LIKE 'session-%' ORDER BY key").all(runId).map(r=>({key:String(r.key),value:JSON.parse(String(r.body))}));}
  codeAccess<T>(scope:ToolScope,action:(run:RunRecord,command:CommandRecord,put:(key:string,value:unknown)=>void)=>T,recovery?:{receiptHash:string;round?:number}):T {
    return this.transaction(()=>{
      const run=this.checkLease(scope),command=this.command(run.id,scope.commandId);
      if(recovery){
        const receipt=recovery.round?this.repairReceipt(command.id,recovery.round):this.gatewayReceipt(command.id),input=this.codeRecord(run.id,recovery.round?`gateway-code-repair-input:${command.id}:${recovery.round}`:`gateway-code-input:${command.id}`)?.context;
        if(!run.codeContract||run.gatewayContract?.version!==2||command.role!=='worker'||!['dispatching','acked','unknown'].includes(command.status)||(command.epoch===null||command.epoch>scope.epoch)||!['running','blocked'].includes(run.status)||!receipt||receipt.state!=='completed'||gatewayHash(receipt)!==recovery.receiptHash||!input||input.contractHash!==digest(run.codeContract)||input.commandInputSha256!==gatewayHash(command.input)||(recovery.round!==undefined&&(input.round!==recovery.round||receipt.repairRound!==recovery.round||receipt.contextSha256!==gatewayHash(input))))throw fault('GATEWAY_CODE_RECOVERY_DENIED','Only an exact saved proposal may recover controlled effects.');
      }else{
        this.assertRunning(run);
        if(!run.codeContract||command.epoch!==scope.epoch||!['dispatching','acked'].includes(command.status)||command.kind==='consultation')throw fault('INVALID_CODE_SCOPE','Only a live code command can operate.');
      }
      if(command.role==='worker')this.checkCommandContract(command,this.task(run.id,command.taskId!));
      return action(run,command,(key,value)=>{
        if(key==='delivery-correction')throw fault('DSH_CORRECTION_IMMUTABLE','Only the host may return a reviewed delivery.');
        if(key==='dsh-handoff')throw fault('DSH_HANDOFF_IMMUTABLE','Only the host may register a leader handoff.');
        this.db.prepare('INSERT INTO code_state VALUES(?,?,?) ON CONFLICT(run_id,key) DO UPDATE SET body=excluded.body').run(run.id,key,JSON.stringify(value));
        this.event(run.id,`code:${key}:${digest(value)}`,'code.receipt',{commandId:command.id,receiptKey:key,sha256:digest(value)});
      });
    });
  }
  gatewayReceipt(commandId:string):GatewayReceipt|undefined {return this.one<GatewayReceipt>('SELECT body FROM gateway_requests WHERE command_id=?',commandId);}
  gatewayReceipts(runId:string):GatewayReceipt[] {return this.db.prepare('SELECT body FROM (SELECT body,rowid AS seq,0 AS kind FROM gateway_requests WHERE run_id=? UNION ALL SELECT body,rowid AS seq,1 AS kind FROM gateway_code_rounds WHERE run_id=?) ORDER BY kind,seq').all(runId,runId).map(r=>JSON.parse(String(r.body)));}
  repairReceipt(commandId:string,round:number):GatewayReceipt|undefined {return this.one<GatewayReceipt>('SELECT body FROM gateway_code_rounds WHERE command_id=? AND round=?',commandId,round);}
  saveRepairReceipt(scope:ToolScope,receipt:GatewayReceipt,dispatch=false):void {
    this.transaction(()=>{
      const run=this.checkLease(scope),command=this.command(run.id,scope.commandId),round=receipt.repairRound;
      if(!run.codeContract?.repair||run.gatewayContract?.version!==2||command.role!=='worker'||command.epoch!==scope.epoch||!ACTIVE_COMMANDS.has(command.status))throw fault('GATEWAY_INVALID_SCOPE','Only a live repair worker may record a request.');
      if(dispatch)this.assertRunning(run);
      const input=this.codeRecord(run.id,`gateway-code-repair-input:${command.id}:${round}`)?.context;
      if(!Number.isInteger(round)||round!<1||round!>run.codeContract.repair.maxRounds||!input||receipt.contextSha256!==gatewayHash(input)||receipt.commandId!==command.id||receipt.clientMessageId!==command.clientMessageId||receipt.threadId!==command.threadId||receipt.inputSha256!==gatewayHash(command.input)||receipt.model!==run.gatewayContract.workerModel||receipt.registrySha256!==run.gatewayContract.registrySha256)throw fault('GATEWAY_BINDING_MISMATCH','Repair request must bind the exact frozen context.');
      if(round!>1){const previous=this.codeRecord(run.id,`gateway-code-repair-outcome:${command.id}:${round!-1}`),priorReceipt=this.repairReceipt(command.id,round!-1);if(previous?.decision!=='repair'||input.previousOutcomeHash!==digest(previous)||!priorReceipt||previous.receiptHash!==gatewayHash(priorReceipt))throw fault('CODE_REPAIR_NOT_AUTHORIZED','Only confirmed failed tests authorize a new proposal.');}
      const prior=this.repairReceipt(command.id,round!);
      if(prior){
        for(const key of ['commandId','clientMessageId','threadId','requestId','inputSha256','model','registrySha256','repairRound','contextSha256'] as const)if(prior[key]!==receipt[key])throw fault('GATEWAY_BINDING_MISMATCH','Repair request identity is immutable.');
        if(prior.state!=='prepared'&&receipt.state==='prepared'||receipt.state==='dispatching'&&prior.state!=='prepared'&&prior.state!=='dispatching')throw fault('GATEWAY_INVALID_TRANSITION','A repair request cannot be replayed.');
        this.db.prepare('UPDATE gateway_code_rounds SET body=? WHERE command_id=? AND round=?').run(JSON.stringify(receipt),command.id,round!);
      }else{
        if(receipt.state!=='prepared')throw fault('GATEWAY_INTENT_REQUIRED','Persist round intent before dispatch.');
        this.db.prepare('INSERT INTO gateway_code_rounds VALUES(?,?,?,?)').run(command.id,round!,run.id,JSON.stringify(receipt));
      }
      this.event(run.id,`gateway:repair:${command.id}:${round}:${gatewayHash(receipt)}`,'gateway.request',{commandId:command.id,round,provider:'deepseek-code',state:receipt.state});
    });
  }
  saveGatewayReceipt(scope:ToolScope,receipt:GatewayReceipt,dispatch=false):void {
    this.transaction(()=>{
      const run=this.checkLease(scope),command=this.command(run.id,scope.commandId);
      if(!run.gatewayContract||command.role!=='worker'||command.epoch!==scope.epoch||!ACTIVE_COMMANDS.has(command.status))throw fault('GATEWAY_INVALID_SCOPE','Only the exact live Gateway worker may record evidence.');
      if(dispatch)this.assertRunning(run);
      if(receipt.commandId!==command.id||receipt.clientMessageId!==command.clientMessageId||receipt.threadId!==command.threadId||receipt.inputSha256!==gatewayHash(command.input)||receipt.model!==run.gatewayContract.workerModel||receipt.registrySha256!==run.gatewayContract.registrySha256)throw fault('GATEWAY_BINDING_MISMATCH','Gateway receipt must bind the exact persisted command.');
      const prior=this.gatewayReceipt(command.id);
      if(prior){
        for(const key of ['commandId','clientMessageId','threadId','requestId','inputSha256','model','registrySha256'] as const)if(prior[key]!==receipt[key])throw fault('GATEWAY_BINDING_MISMATCH','Gateway request identity is immutable.');
        if(prior.state!=='prepared'&&receipt.state==='prepared'||prior.state!=='dispatching'&&receipt.state==='dispatching'&&prior.state!=='prepared')throw fault('GATEWAY_INVALID_TRANSITION','A dispatched request cannot be replayed.');
      }else if(receipt.state!=='prepared')throw fault('GATEWAY_INTENT_REQUIRED','Persist intent before dispatch.');
      this.db.prepare('INSERT INTO gateway_requests VALUES(?,?,?) ON CONFLICT(command_id) DO UPDATE SET body=excluded.body').run(command.id,run.id,JSON.stringify(receipt));
      this.event(run.id,`gateway:${command.id}:${gatewayHash(receipt)}`,'gateway.request',{commandId:command.id,provider:run.gatewayContract.workerProvider,state:receipt.state,...(receipt.cancel?{cancelRequested:true,remoteCancelConfirmed:false}:{})});
    });
  }
  close():void {if(!this.closed){this.db.close();this.closed=true;}}
}
