import {MissingTaskFileReads,completeFileReadInstructions} from './task-file-dispatch.js';
import {fileToolDefinitions} from './dsh-butler-plugin/file-tools.js';
import {selectWorkflowTools} from './workflow-memory.js';
import {assessmentSchema} from './code-assessment-schema.js';
import { CodeWorkspace } from './code-workspace.js';
import { z } from 'zod';
import { OrchestrationStore } from './store.js';
import type { RunRecord, ToolScope } from './types.js';
import { safeErrorCode } from './runtime.js';

const key = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const id = z.string().min(1).max(160);
const plan = z.object({
  requestId: key, mode: z.enum(['direct', 'delegated']),
  reason: z.string().trim().min(1).max(4000), acceptance: z.string().trim().min(1).max(4000),
  ownWork: z.string().trim().min(1).max(4000),
}).strict();
const delegate = z.object({
  requestId: key, taskKey: key, capability: z.enum(['analysis', 'verification']),
  instruction: z.string().trim().min(1).max(8000),
  acceptance: z.string().trim().min(1).max(2000),
  dependsOnTaskIds: z.array(id).max(3).optional(),
}).strict();
const update = z.object({
  requestId: key, taskId: id, expectedRevision: z.number().int().min(1).max(16),
  instruction: z.string().trim().min(1).max(8000),
  acceptance: z.string().trim().min(1).max(2000),
  dependsOnTaskIds: z.array(id).max(3),
  reason: z.string().trim().min(1).max(2000),
}).strict();
const cancel = z.object({
  requestId: key, taskId: id, expectedRevision: z.number().int().min(1).max(16),
  reason: z.string().trim().min(1).max(2000),
}).strict();
const review = z.object({
  requestId: key, taskId: id, resultId: id, decision: z.enum(['accept', 'reject']),
  reason: z.string().trim().min(1).max(2000),
}).strict();
const assessedReview=review.extend({assessment:assessmentSchema}).strict();
const complete = z.object({
  requestId: key, report: z.string().trim().min(1).max(24000),
  ownContribution: z.string().trim().min(1).max(8000),
  acceptedResultIds: z.array(id).min(0).max(4),
}).strict();
const answerQuestion = z.object({
  requestId: key, questionId: id, decision: z.enum(['answer','unable']),
  text: z.string().trim().min(1).max(8000), evidenceResultIds: z.array(id).max(4),
}).strict();

const resolveQuestion = answerQuestion.extend({inputId:id}).strict();

const consultPeer = z.object({requestId:key,questionId:id,targetTaskId:id,targetResultId:id,reason:z.string().trim().min(1).max(4000)}).strict();
const reviewPeer = z.object({requestId:key,consultationId:id,replyId:id,decision:z.enum(['adopt','reject']),text:z.string().trim().min(1).max(8000)}).strict();

export const orchestrationTools = [
  {
    name: 'plan_run',
    description: 'For an adaptive run, commit its one immutable direct or delegated strategy before other work. Explain the decision, acceptance criteria, and your planned independent contribution. Reuse requestId only to replay exactly the same operation. Legacy runs do not use this tool.',
    inputSchema: z.toJSONSchema(plan),
  },
  {
    name: 'delegate_task',
    description: 'Persist a bounded text task. Optional dependsOnTaskIds must name existing tasks in this run; their accepted artifacts will be supplied to the worker. Ready workers run in parallel after your turn yields. requestId is an idempotency key.',
    inputSchema: z.toJSONSchema(delegate),
  },
  {
    name: 'update_task',
    description: 'Revise a queued task in response to evidence, before its current attempt has a command. Supply expectedRevision, the complete replacement instruction/acceptance/dependencies, and a reason. Cycles are rejected. Executing and accepted tasks are immutable.',
    inputSchema: z.toJSONSchema(update),
  },
  {
    name: 'cancel_task',
    description: 'Cancel an unstarted queued task using expectedRevision and a reason. It must have no command for the current attempt and no noncancelled dependent tasks. Adjust dependent tasks first. The total task budget is not refunded.',
    inputSchema: z.toJSONSchema(cancel),
  },
  {
    name: 'review_task',
    description: 'Accept an exact current resultId after checking evidence, or reject it with actionable feedback for a bounded revision. Never accept a different attempt or incomplete evidence.',
    inputSchema: z.toJSONSchema(review),
  },
  {
    name: 'answer_question',
    description: 'For an interactive run, answer one exact pending worker question from the durable snapshot, or record that the necessary information is unavailable. Reference only current accepted artifact IDs as evidence. Replies are immutable; repeat a requestId only for the same operation. The worker continues after this main turn yields.',
    inputSchema: z.toJSONSchema(answerQuestion),
  },
  {
    name: 'resolve_question',
    description: 'For a user-input run, review one exact submitted input for an unresolved worker question. Answer only when the supplied information and accepted artifacts suffice; otherwise record unable with actionable missing information. Inputs and resolutions are immutable. The worker continues only after a committed answer and after this main turn yields.',
    inputSchema: z.toJSONSchema(resolveQuestion),
  },
  {
    name: 'consult_peer',
    description: 'For a peer-enabled run, request one bounded consultation about an exact pending question from another current accepted task and result. This freezes context and consumes a consultation budget; no worker runs until your turn yields. It creates no ordinary task or artifact.',
    inputSchema: z.toJSONSchema(consultPeer),
  },
  {
    name: 'review_peer',
    description: 'Review an exact immutable peer reply. Adopt only an answer you independently checked: this commits your text as the formal clarification answer and advances the original worker round once. Reject keeps the question pending so you can independently answer it or report unable. Peer replies are never task artifacts.',
    inputSchema: z.toJSONSchema(reviewPeer),
  },
  {
    name: 'complete_run',
    description: 'Commit the report and your independent contribution. A planned direct run must have no tasks and acceptedResultIds []. Delegated and legacy runs require at least one accepted task; others must be accepted or cancelled. Supply exactly the accepted result IDs.',
    inputSchema: z.toJSONSchema(complete),
  },
].map(tool => ({
  ...tool, annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}));
export function orchestrationToolsForRun(run:RunRecord,role:'main'|'worker'='main',receiptMode?:'compact-v1',workflowMode?:'reuse-v1') {
  const files=run.fileBundle?fileToolDefinitions.map(({name,description,parameters})=>({name,description,inputSchema:parameters,annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}})):[];
  if(run.codeContract){const selected=role==='worker'?codeTools.filter(t=>(!!run.codeContract?.project||!['code_files','code_search','code_patch'].includes(t.name))&&!['code_inspect','code_integrate','code_finalize','code_receipt'].includes(t.name)):[...orchestrationTools.filter(t=>['plan_run','delegate_task','review_task','complete_run'].includes(t.name)).map(t=>t.name==='review_task'&&run.codeContract?.assessmentPolicy?{...t,inputSchema:z.toJSONSchema(assessedReview),description:t.description+' This contract requires criterion assessments bound to exact inspected publication/files/test receipts; main-model claims are not host test facts.'}:t),...codeTools.filter(t=>(!!run.codeContract?.project||!['code_files','code_search','code_patch'].includes(t.name))&&t.name!=='code_publish'&&(t.name!=='code_receipt'||receiptMode==='compact-v1'))];return [...files,...(workflowMode&&role==='main'?selectWorkflowTools(selected,run.codeContract):selected)];}
  if(role==='worker'&&files.length)return files;
  return [...files,...orchestrationTools.filter(tool=>(tool.name!=='answer_question'||!!run.interaction)&&(tool.name!=='resolve_question'||!!run.userInputPolicy)&&(!['consult_peer','review_peer'].includes(tool.name)||!!run.peerPolicy))];
}

export function callOrchestrationTool(store: OrchestrationStore, scope: ToolScope, name: string, args: unknown,codeFaultAfterEffect?:(key:string)=>void,receiptMode?:'compact-v1') {
  try {
    let value: unknown;
    if(fileToolDefinitions.some(t=>t.name===name))value=store.callTaskFileTool(scope,name,args);
    else if (name.startsWith('code_')) {
      if(name==='code_receipt'&&receiptMode!=='compact-v1')throw Object.assign(new Error('UNKNOWN_TOOL'),{code:'UNKNOWN_TOOL'});
      const workspace=new CodeWorkspace(store,scope,codeFaultAfterEffect);value=callCodeTool(workspace,name,args);
      if(receiptMode==='compact-v1')value=workspace.projectResult(name,args,value);
    }
    else if (name === 'plan_run') value = store.planRun(scope, plan.parse(args));
    else if (name === 'delegate_task') value = store.delegate(scope, delegate.parse(args));
    else if (name === 'update_task') value = store.updateTask(scope, update.parse(args));
    else if (name === 'cancel_task') value = store.cancelTask(scope, cancel.parse(args));
    else if (name === 'review_task') value = store.review(scope, (store.snapshot(scope.runId).run.codeContract?.assessmentPolicy?assessedReview:review).parse(args));
    else if (name === 'answer_question') value = store.answerQuestion(scope, answerQuestion.parse(args));
    else if (name === 'resolve_question') value = store.resolveQuestion(scope, resolveQuestion.parse(args));
    else if (name === 'consult_peer') value = store.consultPeer(scope, consultPeer.parse(args));
    else if (name === 'review_peer') value = store.reviewPeer(scope, reviewPeer.parse(args));
    else if (name === 'complete_run') {
      const completed = store.complete(scope, complete.parse(args));
      // The authoritative record remains complete in SQLite/UI. A successful
      // terminal acknowledgement must not echo the entire contract/history.
      value = receiptMode === 'compact-v1' && completed.codeContract
        ? {id:completed.id,status:completed.status,report:completed.finalReport,ownContribution:completed.ownContribution,
          result:'Completed and saved. User acceptance and deployment are separate; no further tool calls are needed.'}
        : completed;
    }
    else throw Object.assign(new Error('UNKNOWN_TOOL'), { code: 'UNKNOWN_TOOL' });
    return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], isError: false };
  } catch (error) {
    // Neither validation errors nor SQLite errors may echo raw task contents.
    if(error instanceof MissingTaskFileReads){
      const next=(error.reason==='overlap'?'A peer is running. Read the listed missing handles during the current overlap. ':'Read the handles in missingFileIds. ')+
        completeFileReadInstructions+' Then retry this publication or finalization.';
      return {content:[{type:'text' as const,text:JSON.stringify({error:error.code,reason:error.reason,missingFileIds:error.missingFileIds,next})}],isError:true};
    }
    const code = error instanceof z.ZodError ? 'INVALID_TOOL_ARGUMENTS' : safeErrorCode(error);
    return { content: [{ type: 'text' as const, text: JSON.stringify({ error: code }) }], isError: true };
  }
}

const output=z.record(z.string(),z.string().min(1).max(8000));
const codeSchemas={
  code_state:z.object({}).strict(),
  code_receipt:z.object({receiptKey:z.string().min(1).max(300),receiptHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
  code_read:z.object({path:z.string().min(1).max(200),offset:z.number().int().min(0).max(1048576).optional(),limit:z.number().int().min(1).max(24000).optional()}).strict(),
  code_write:z.object({requestId:key,path:z.string().min(1).max(200),beforeHash:z.string().regex(/^[a-f0-9]{64}$/).nullable(),content:z.string().max(24000).nullable()}).strict(),
  code_files:z.object({query:z.string().max(200).optional(),offset:z.number().int().min(0).max(16384).optional()}).strict(),
  code_search:z.object({query:z.string().min(1).max(200),pathPrefix:z.string().max(200).optional()}).strict(),
  code_patch:z.object({requestId:key,path:z.string().min(1).max(200),beforeHash:z.string().regex(/^[a-f0-9]{64}$/),oldText:z.string().min(1).max(24000),newText:z.string().max(24000)}).strict(),
  code_test:z.object({requestId:key,check:z.enum(['typecheck','unit']).optional(),files:z.array(z.string().min(1).max(200)).min(1).max(16).optional()}).strict(),
  code_publish:z.object({requestId:key,output,runTests:z.literal(true).optional()}).strict(),
  code_inspect:z.object({taskId:id}).strict(),
  code_integrate:z.object({requestId:key,taskId:id,publicationHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict(),
  code_finalize:z.object({output}).strict(),
};
const descriptions:Record<keyof typeof codeSchemas,string>={
  code_files:'Project only: list up to 25 source file paths, optionally filter by substring. Prefer named paths; use nextOffset to paginate without losing matches.',
  code_search:'Project only: literal text search in source files; bounded hits with line numbers. Narrow pathPrefix if truncated.',
  code_patch:'Project only: replace one unique exact oldText with newText using the full current file SHA256. Use for large files; repeat requestId only for identical edits.',
  code_receipt:'Read the exact full main write/integration/test receipt by receiptKey and receiptHash from a compact response. Pure read, no replay. Compact successful logs and file bytes remain stored in full. This is optional evidence retrieval, never acceptance authority.',
  code_state:'Read your complete host-frozen code contract, exact slot and durable receipt summaries; reconcile pending file writes without replaying tests. Worker goal and requiredOutputFields are authoritative even if delegated prose omits them.',
  code_read:'Project files support offset/limit (characters) with full-file contentHash, totalLength and truncated. Read one declared file in your isolated baseline worktree. Never follows symlinks or accesses credentials/Git metadata.',
  code_write:'Compare-and-set one authorized file using the SHA256 of its current exact contents (null only if absent). Full replacement content, no shell. Receipt commits before write; reuse requestId only for the exact operation. Use code_state after interruptions.',
  code_test:'Project mode requires check=typecheck, then check=unit with explicit relevant tests/*.test.ts paths; both must pass on the final tree. Each has a 180-second timeout. No arbitrary shell, install, network, or source/dependency writes. For legacy contracts, omit check/files. Run host-declared Node tests in a macOS sandbox: no network, writes, user files or child processes. Saves output, exit status and exact tree hash. An unknown receipt is NOT replayed. New test request IDs record independent executions.',
  code_publish:'Worker only. For final validation set runTests=true: run the declared tests and freeze this exact patch in the same receipt transaction if they pass. Supply every requiredOutputFields key, describe the checks without predicting results, and use the returned test receipt and publicationHash for your final answer. Failed or unknown tests do not publish. Omitting runTests uses an existing passing test on the current tree.',
  code_inspect:'Main only: read the exact immutable worker publication, changed file contents, test binding and output. Independently review it before accepting the corresponding submitted result.',
  code_integrate:'Main only: integrate an already accepted worker publication into your main worktree, binding its exact SHA256. Conflicting file contents are refused before mutation. Recovery checks each before/after image and never overwrites unrelated content.',
  code_finalize:'Main only: finalize after your own substantive code edits, all accepted publications integrated and all host tests pass on the exact final tree. Supply exactly the main slot requiredOutputFields with substantive string values. Required before complete_run; this never commits, merges or publishes a repository.',
};
export const codeTools=Object.entries(codeSchemas).map(([name,schema])=>({name,description:descriptions[name as keyof typeof codeSchemas],inputSchema:z.toJSONSchema(schema),annotations:{readOnlyHint:name==='code_read',destructiveHint:false,idempotentHint:true,openWorldHint:false}}));
function callCodeTool(workspace:CodeWorkspace,name:string,args:unknown):unknown {
  const schema=codeSchemas[name as keyof typeof codeSchemas];if(!schema)throw Object.assign(new Error('UNKNOWN_TOOL'),{code:'UNKNOWN_TOOL'});
  const p:any=schema.parse(args);
  if(name==='code_state')return workspace.state();
  if(name==='code_receipt')return workspace.readReceipt(p.receiptKey,p.receiptHash);
  if(name==='code_read')return workspace.read(p.path,p.offset,p.limit);
  if(name==='code_files')return workspace.files(p.query,p.offset);
  if(name==='code_search')return workspace.search(p.query,p.pathPrefix);
  if(name==='code_patch')return workspace.patch(p.requestId,p.path,p.beforeHash,p.oldText,p.newText);
  if(name==='code_write')return workspace.write(p.requestId,p.path,p.beforeHash,p.content);
  if(name==='code_test')return workspace.test(p.requestId,p.check?{check:p.check,files:p.files}:p.files?{check:'unit',files:p.files}:undefined);
  if(name==='code_publish')return p.runTests?workspace.testAndPublish(p.requestId,p.output):workspace.publish(p.requestId,p.output);
  if(name==='code_inspect')return workspace.inspect(p.taskId);
  if(name==='code_integrate')return workspace.integrate(p.requestId,p.taskId,p.publicationHash);
  return workspace.finalize(p.output);
}
