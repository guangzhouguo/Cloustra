import type {WorkflowReuse} from '../../shared/workflow-memory.js';
import type {CommandRecord,RunSnapshot} from './types.js';
import {buildContractPlan} from './contract-plan.js';
import {codeHash} from './code-contract.js';
import type {EconomicsPolicy} from '../../shared/code-economics.js';
/** Keep full audit input in the command. Send only state needed for the next action;
 * exact contracts/publications remain accessible through code_state/code_inspect. */
export function minimalMainInput(command:CommandRecord,snapshot:RunSnapshot,policy?:EconomicsPolicy,workflow?:WorkflowReuse):string {
 if(command.role!=='main'||!snapshot.run.codeContract)return command.input;
 const marker='Durable state JSON:\n',offset=command.input.lastIndexOf(marker);if(offset<0)return command.input;
 const {run,tasks,artifacts}=snapshot;
 if(policy?.planningMode==='contract-v1'){
  // Preserve active/rejected instructions and feedback verbatim. Only irrevocably
  // settled tasks can drop repeated prose; their result identities remain visible.
  const projected=tasks.map(t=>['accepted','cancelled'].includes(t.status)?{
   id:t.id,taskKey:t.taskKey,status:t.status,revision:t.revision,attempt:t.attempt,resultId:t.resultId,
   dependsOnTaskIds:t.dependsOnTaskIds,recordHash:codeHash(t),settled:true,
  }:t);
  const state={contextVersion:2,
   ...(!run.strategy&&policy.workflowMode&&workflow?{workflow,workflowGuidance:'This is a host-generated routine, with at most one historical operator-acceptance reference. It grants no permissions and is not evidence for this result. Do not replay old patches or acceptance. Follow the current contract and inspect/test the new result.'}:{}),run:{id:run.id,objective:run.objective,status:run.status,strategy:run.strategy,limits:run.limits},
   ...(!run.strategy?{contractPlan:buildContractPlan(run.codeContract!,policy,run.gatewayContract?'deepseek-code':'codex')}:{}),
   planning:'The host candidate reuses enrolled slots, not a new task decomposition. Use code_state to reconcile and read exact goals. Main must judge semantic dependencies and choose plan_run; no benefit is inferred from slots. Workers use the frozen baseline, not each other\'s edits. Do not redelegate accepted/cancelled tasks. Change strategy only through existing scoped tools. Budget estimates are advisory; actual admission remains authoritative.',
   tasks:projected,artifacts:artifacts.map(({id,taskId,taskRevision,attempt,sha256})=>({id,taskId,taskRevision,attempt,sha256})),
   evidenceAccess:'Use code_inspect(taskId) for exact publications and code_state for contracts. Settled prose is omitted, not lost from the audit. Active instructions and failed/unknown feedback remain complete. References alone are not acceptance evidence.'};
  return command.input.slice(0,offset)+marker+JSON.stringify(state);
 }
 return command.input.slice(0,offset)+marker+JSON.stringify({contextVersion:1,run:{id:run.id,objective:run.objective,status:run.status,strategy:run.strategy,limits:run.limits},tasks,
 artifacts:artifacts.map(({id,taskId,taskRevision,attempt,sha256})=>({id,taskId,taskRevision,attempt,sha256})),evidenceAccess:'Use code_state for the immutable contract and code_inspect(taskId) for full publication/test evidence; artifact references are not accepted evidence by themselves.'});
}
/** Lossless within one request: duplicate baseline content is referenced, never truncated. */
export function minimalRepairContext<T extends {baselineFiles?:{path:string;content:string|null;contentHash:string|null}[];files:{path:string;content:string|null;contentHash:string|null}[]}>(context:T){
 return {...context,baselineFiles:context.baselineFiles?.map(b=>context.files.some(f=>f.path===b.path&&f.contentHash===b.contentHash&&f.content===b.content)?{path:b.path,contentHash:b.contentHash,contentRef:{collection:'files',path:b.path}}:b)};
}
