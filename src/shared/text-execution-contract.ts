import type {ExpertPolicy,LeadAgent,LeadMode} from './agent-task.js';

export interface TextExecutorCapabilities {deepseek:boolean;codex:boolean}
/** Frozen user requirements and permitted executors, independent of the routing hint. */
export interface TextExecutionContract {
  version:1;requestedLeadMode:LeadMode;requestedExpertPolicy:'none'|'codex';
  requiresVerification:boolean;leadAgent:LeadAgent;expertPolicy:'none'|'codex';
  verificationExecutor:'codex'|null;capabilitySnapshot:TextExecutorCapabilities;
}
export interface TextExecutionInput {leadMode?:LeadMode;expertPolicy?:ExpertPolicy;requiresVerification?:boolean}
const conflict=(code:string,message:string,status=400)=>Object.assign(new Error(message),{code,status});
export function resolveTextExecutionContract(input:TextExecutionInput,capabilities:TextExecutorCapabilities):TextExecutionContract {
  const requestedLeadMode=input.leadMode??'auto',requestedExpertPolicy=input.expertPolicy??'none',requiresVerification=!!input.requiresVerification;
  if(!['none','codex'].includes(requestedExpertPolicy))throw conflict('FAST_EXPERT_POLICY','文字任务当前仅支持 Codex 专家。');
  if(requestedLeadMode==='deep'&&requiresVerification)throw conflict('TEXT_INDEPENDENT_VERIFICATION_UNAVAILABLE','Deep 由单个 Codex 负责，当前没有第二位独立核查者。');
  if(requestedLeadMode==='deep'&&requestedExpertPolicy!=='none')throw conflict('EXPERT_UNAVAILABLE','Deep 文字任务当前由单个 Codex 负责。');
  if(requestedLeadMode==='fast'&&requiresVerification&&requestedExpertPolicy!=='codex')throw conflict('TEXT_VERIFICATION_EXPERT_REQUIRED','独立核查需要明确选择 Codex 专家。');
  const leadAgent=requestedLeadMode==='deep'?'codex':'dsh-deepseek';
  const expertPolicy=leadAgent==='codex'?'none':requiresVerification||requestedExpertPolicy==='codex'||requestedLeadMode==='auto'&&capabilities.codex?'codex':'none';
  const contract:TextExecutionContract={version:1,requestedLeadMode,requestedExpertPolicy:requestedExpertPolicy as 'none'|'codex',requiresVerification,leadAgent,expertPolicy,verificationExecutor:requiresVerification?'codex':null,capabilitySnapshot:{...capabilities}};
  assertTextExecutionAvailable(contract,capabilities);
  return contract;
}
/** Revalidate availability without silently changing the frozen contract. */
export function assertTextExecutionAvailable(contract:TextExecutionContract,capabilities:TextExecutorCapabilities){
  if(contract.leadAgent==='dsh-deepseek'&&!capabilities.deepseek)throw conflict('DSH_LEADER_UNAVAILABLE','DeepSeek 负责人暂不可用。',503);
  if((contract.leadAgent==='codex'||contract.expertPolicy==='codex')&&!capabilities.codex)throw conflict('EXECUTOR_UNAVAILABLE','合同所需的 Codex 执行器暂不可用。',503);
}
export interface TextContinuationSource {
  rootTaskId:string;parentTaskId:string;sourceDigest:string;feedbackRevision:number;
  supplement:string;sourceResult:string;sequence:number;
  previousSupplements?:{taskId:string;sourceDigest:string;text:string}[];
}
export interface TextStartState {
  phase:'prepared'|'bound'|'submitted'|'rejected'|'unknown';createRequestId:string;
  startRequestId?:string;runId?:string;errorCode?:string;
  /** Frozen creation material closes the create/parent binding crash window. */
  preparedObjective?:string;direct?:boolean;
}
