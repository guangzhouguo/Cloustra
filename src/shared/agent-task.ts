import type {AgentTaskTarget} from './agent-task-center.js';
export type LeadMode='auto'|'fast'|'deep';
export type LeadAgent='dsh-deepseek'|'codex';
export type ExpertPolicy='none'|'codex'|'deepseek'|'chatgpt';
export type AgentTaskAction='start'|'pause'|'cancel'|'accept'|'request_changes'|'revise';
export interface AgentUsage {
 requests:number;inputTokens:number|null;cachedInputTokens:number|null;outputTokens:number|null;
 totalKnownTokens:number;estimatedUsd:number|null;unknown:boolean;
}
export interface AgentFileInfo {id:string;name:string;size:number;sha256:string}
export interface CostSummary {
 dsh?:AgentUsage;codex?:AgentUsage;deepseek?:AgentUsage;chatgpt?:{unknown:true};
 totalKnownTokens:number;totalEstimatedUsd:number|null;unknown:boolean;
 budget:{kind:'admission'|'soft'|'none';providerHardLimit:false;tokenLimit?:number;maxRequests?:number;maxDecisions?:number;maxExperts?:number;elapsedMsLimit?:number};
}
export interface AgentTask {
 sharedFiles?:AgentFileInfo[];
 executionContract?:import('./text-execution-contract.js').TextExecutionContract;
 outputContract?:import('./result-contract.js').ResultContract;
 resultSource?:'expert';
 expertDelivery?:{text:string;truncated:boolean};
 resultChecks?:import('./result-contract.js').ResultContractCheck[];
 questions?:{id:string;question:string}[];
 continuation?:{supplement?:string;latestTaskId?:string;latestStatus?:AgentTask['status'];parentTaskId?:string;sourceDigest?:string;sourceRevision?:number;followupTaskId?:string;canContinue:boolean;blockedReason?:string};
 execution?:{active:boolean;pausePending?:boolean;cancelPending?:boolean;message?:string};
 revisionOf?:{taskId:string;feedbackRevision:number;digest:string};
 revisionTaskId?:string;
 acceptanceFeedback?:{revision:number;reason:string;digest:string;revisionTaskId?:string}[];
 decisionPolicy?:'dsh-v1';
 decision?:AgentTaskDecision;
 archived?:boolean;
 id:string;native:AgentTaskTarget;kind:'text'|'code'|'plan';objective:string;
 leadMode:LeadMode;leadAgent:LeadAgent;expertPolicy:ExpertPolicy;leadReason:string;
 contractRef?:string;status:'created'|'running'|'awaiting'|'submitted'|'accepted'|'failed'|'cancelled'|'unknown';
 revisions:number;runs:string[];artifacts:string[];cost:CostSummary;
 acceptance?:{decision:string;reason:string;digest?:string;revision?:number}|null;
 result:string|null;digest:string|null;updatedAt:number;actions:AgentTaskAction[];historical:boolean;
}
/** A saved public decision and separately observed execution facts, never a private prompt. */
export interface AgentTaskDecision {
 version:1;
 planned:{strategy:'self'|'direct'|'single-worker'|'serial-workers'|'parallel-workers'|'delegate'|'pending'|'blocked';reason:string|null;source:'dsh'|'user'|'host';workerCount:number};
 observed:{state:AgentTask['status'];executorConfirmed:boolean|null;workerExecutionsConfirmed:number|null;workerExecutionsCompleted:number|null;expertExecutionsConfirmed?:number|null;expertExecutionsCompleted?:number|null};
 nextStep:string|null;
}
export interface AgentTaskCapabilities {
 taskFilesVersion?:1;
 dispatchReviewVersion?:1;
 textContinuation?:boolean;
 textExecutionContractVersion?:1;
 textExecutors?:{deepseek:boolean;codex:boolean};
 cardPreview?:'saved-v1';
 revisionPolicy?:'code-project-v1';
 decisionPolicy?:'dsh-v1';
 decisionKinds?:('text'|'code')[];
 sessionObservation?:'public-v1';
 listProjection?:'summary-v1';
 version:1;available:boolean;local:boolean;leadModes:LeadMode[];codeLead:'codex';
 text:boolean;code:boolean;plan:boolean;
 profiles:{id:string;label:string;digest:string;workerProvider:string;workerCount:number;project?:boolean}[];
 chatgpt:{official:'remote-mcp-oauth';fallback:'manual';localPlugin:'experimental';desktopProbe:'disabled'};
 limits:{fastDecisions:2;fastExperts:1;learningRouter:false};
}
/** List cards carry no full results, execution evidence or inferred cost totals. */
export type AgentTaskListItem=Pick<AgentTask,'id'|'native'|'kind'|'objective'|'status'|'updatedAt'|'archived'>&{stage:string};
/** Bounded saved content for a cover, not fresh verification or acceptance evidence. */
export interface AgentTaskCardContent {
 objective:string;result:string|null;files:{path:string;before:null;after:string}[];
}
export interface AgentTaskEvidence {
 trace?:import('./dsh-development.js').DshDevelopmentTrace;
 files:{path:string;before:string|null;after:string|null}[];truncated:boolean;
 tests:{name:string;passed:boolean|null}[];treeHash:string|null;verified:boolean;
}
export function agentTaskId(target:AgentTaskTarget){return target.kind+':'+target.id;}
