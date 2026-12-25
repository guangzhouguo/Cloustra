export interface GptExecutionPlan {
 version:1; title:string; objective:string;
 target:{kind:'text';expert:'auto'|'deepseek'|'codex'}|{kind:'code';profileId:string;profileDigest:string};
 steps:{id:string;instruction:string;dependsOn:string[]}[];
 acceptance:string[];
}
export interface GptPlanResult {
 codex?:{runId:string;status:string;completedCommands:number};
 taskId:string;kind:'text'|'code';status:'ready'|'running'|'paused'|'unknown'|'completed'|'failed'|'cancelled';
 active:boolean;canStart:boolean;canCancel:boolean;cancelPending:boolean;
 answer:string|null;digest:string|null;acceptance:{decision:string;reason:string}|null;
 startedAt:number|null;finishedAt:number|null;
 usage:{provider:string;inputTokens:number;outputTokens:number;cachedInputTokens:number|null}[];
 usageComplete:boolean;
 changes:{path:string;before:string|null;after:string|null}[];changesTruncated:boolean;
 tests:{name:string;passed:boolean|null}[];message:string|null;
}
export interface GptPlanRevision {
 revision:number;plan:GptExecutionPlan;createdAt:number;reason:string|null;
 taskId:string|null;prepareRequestId:string;startRequestId:string;
 phase:'preparing'|'ready'|'starting'|'started'|'cancelled';error:string|null;
}
export interface GptPlanRecord {
 id:string;createdAt:number;updatedAt:number;cancelled:boolean;
 revisions:GptPlanRevision[];events:{at:number;message:string}[];
}
export interface GptPlanDetail extends GptPlanRecord {result:GptPlanResult|null}
export interface GptPlanScope {text:boolean;profileIds:string[];maxTasksPerDay:number}
export interface GptPlanCapabilities {
 available:boolean;enabled:boolean;scope:GptPlanScope;expiresAt:number|null;
 lastToolAt:number|null;canConfigure?:boolean;maxRevisions:number;
 profiles:{id:string;label:string;digest:string}[];
}
