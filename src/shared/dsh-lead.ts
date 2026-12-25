import type {DshDevelopmentPlan,DshDevelopmentReview,DshDevelopmentTrace} from './dsh-development.js';
export type DshDecisionTransport = 'json-v1' | 'plugin-v1';
/** The task leader is separate from the executor named by an existing code contract. */
export interface DshLeadUsage {
  inputTokens:number;cacheReadTokens:number|null;cacheWriteTokens:number|null;
  outputTokens:number;totalTokens:number|null;
}
export interface DshReviewSourceEvidence {reviewedDigest:string;sources:DshDevelopmentTrace['sources'];refsByTest:Record<string,string[]>;citableRefsByTest?:Record<string,string[]>;sourcesOmitted:number}
export interface DshLeadFailure {code:string;category:'protocol'|'contract'|'evidence'|'storage'|'execution';phase:'plan'|'review';roundId:string;fieldPaths:string[];reviewedDigest:string|null;expertState:string|null}
export interface DshLeadQuestion {id:string;question:string}
export interface DshLeadSummary {
  resultSource?:'expert';
  outputChecks?:import('./result-contract.js').ResultContractCheck[];questions?:DshLeadQuestion[];failure?:DshLeadFailure;revalidations?:{at:number;roundId:string;previousFailure?:DshLeadFailure;valid:boolean}[];
  reviewSourceEvidence?:DshReviewSourceEvidence;
  decision?:{action:'finish'|'delegate'|'blocked'|'needs_input';reason:string|null;phase:'plan'};
  developmentPlan?:DshDevelopmentPlan;developmentReview?:DshDevelopmentReview;planDigest?:string;
  version:1;provider:'dsh-deepseek';model:string;expertLabel?:string;
  status:'ready'|'planning'|'expert'|'reviewing'|'paused'|'completed'|'blocked'|'unknown'|'cancelled'|'needs_input';
  active:boolean;canStart:boolean;canRevalidate?:boolean;canCancel:boolean;cancelPending:boolean;
  message:string|null;answer:string|null;digest:string|null;reviewedDigest:string|null;
  startedAt:number|null;finishedAt:number|null;
  rounds:{id:string;phase:'plan'|'review';transport?:DshDecisionTransport;decisionProtocolVersion?:2;state:'pending'|'dispatched'|'received'|'unknown';startedAt:number;finishedAt:number|null;usage:DshLeadUsage[];incompleteUsage?:boolean;error:string|null}[];
  events:{at:number;message:string}[];
}
