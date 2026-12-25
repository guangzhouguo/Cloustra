import type {TokenBreakdown} from './token-breakdown.js';
import type {DshLeadSummary} from './dsh-lead.js';
/** A work item is stable across provider sessions. Native sessions remain private to executors. */
export type SuperWorkKind = 'text' | 'code';
export type SuperWorkState = 'queued' | 'working' | 'review' | 'waiting' | 'blocked' | 'unknown' | 'accepted' | 'stopped';
export const collaborationModes = [
  {id:'dsh-development',label:'DeepSeek 开发',description:'DeepSeek 规划 → Codex 执行 → DeepSeek 统一验收。'},
  {id:'direct',label:'直接执行',description:'一个执行者完成任务，减少协调开销。'},
  {id:'consult',label:'局部咨询',description:'先请专家回答一个问题，再完成任务。'},
  {id:'review',label:'实现与独立核查',description:'完成后由另一位 Agent 按原始标准核查。'},
  {id:'parallel',label:'并行分工',description:'独立子任务同时处理，最后整合与验证。'},
  {id:'handoff',label:'升级接管',description:'遇到明确失败时，携带材料交给后续执行者。'},
] as const;
export type CollaborationMode = typeof collaborationModes[number]['id'];
export type SuperCriterion = {id:string;label:string} & (
  {type:'nonempty'} | {type:'length';min:number;max:number} | {type:'contains';text:string} |
  {type:'json';keys:string[]} | {type:'code-tests'} | {type:'review'}
);
export interface SuperCheck {id:string;label:string;status:'passed'|'failed'|'unknown';source:'host'|'reviewer';evidence:string;digest:string}
/** Host-only executor projection; never accepted directly from a browser. */
export interface SuperNativePolicy {leader:boolean;provider:'deepseek'|'codex';strategy:'direct'|'parallel';tokens:number;requests:number;developmentMode?:'dsh-plan-v1'}
export type SuperDevelopment = Pick<DshLeadSummary,'status'|'developmentPlan'|'developmentReview'|'reviewedDigest'|'message'>;
export interface SuperParticipant {key:string;label:string;kind:SuperWorkKind;provider:string;nativeId:string|null;state:string;inputChars:number;dependsOn:string[]}
export interface SuperCollaboration {
  development?:SuperDevelopment;
  mode:CollaborationMode;stage:string;participants:SuperParticipant[];checks:SuperCheck[];
  artifactDigest:string|null;validation:'pending'|'passed'|'failed'|'unknown';
  budget:{tokenLimit:number;maxRequests:number;chargedTokens:number;heldTokens:number;requests:number};
}
export interface SuperMemoryReceipt {
  key:string;role:string;sourceTitle:string;selected:number;omitted:number;sourceComplete:boolean;
  contextBytes:number;buildMs:number;snapshot:string;
  routing:{mode:'observe';suggestion:string;actual:string;reason:string};
  sources:{ref:string;layer:string;text:string;by:string;source:{sessionId:string;channel:'main'|'discussion';messageId:string;hash:string;start:number;end:number}}[];
}
export interface SuperSeed {
  memoryMode?: 'sourced-v1';
  memorySessionId?: string;
  objective: string;
  kind: SuperWorkKind;
  mode: 'auto' | 'deepseek' | 'codex';
  profileId?: string;
  maxCycles: number;
  elapsedMsLimit: number;
  repairPolicy?: 'review-feedback-v1';
  collaborationMode?: CollaborationMode;
  consultation?: string;
  branches?: string[];
  criteria?: SuperCriterion[];
  budget?: {tokenLimit:number;maxRequests:number};
}
export interface SuperPreview {
  id: string;
  hash: string;
  seed: SuperSeed;
  contract: unknown;
  similar: {id: string; title: string}[];
  explanation: string;
  memorySource?: {id:string;title:string;binding:string};
}
export interface SuperExecution {
  key: string;
  ticketId: string;
  cycle: number;
  kind: SuperWorkKind;
  nativeId: string | null;
  state: 'prepared' | 'dispatching' | 'active' | 'review' | 'blocked' | 'unknown' | 'cancelled';
  inputIds: string[];
  objective: string;
  createdAt: number;
  finishedAt: number | null;
  result: string | null;
  digest: string | null;
  error: string | null;
  observedTokens: number | null;
  usageComplete: boolean;
  tokenBreakdown?: TokenBreakdown;
  repairFingerprint?: string;
  cause?: 'initial' | 'followup' | 'review-repair';
  /** Snapshot before dispatch: no mutable profile lookup can widen a continuation. */
  preview?: {id: string; contractHash: string};
  policy?: SuperNativePolicy;
  collaboration?: SuperCollaboration;
}
export interface SuperWork {
  id: string;
  title: string;
  kind: SuperWorkKind;
  state: SuperWorkState;
  stage: string;
  createdAt: number;
  updatedAt: number;
  maxCycles: number;
  pending: number;
  executions: SuperExecution[];
  events: {at: number; type: string; text: string}[];
  messages: {id: string; requestId?:string; text: string; at: number; contextOnly: boolean}[];
  result: string | null;
  canContinue: boolean;
  canAccept: boolean;
  canStop: boolean;
  cancelPending: boolean;
  notice?: string | null;
  collaboration?: SuperCollaboration;
  memory?: SuperMemoryReceipt[];
  usage: {tokenBreakdown?:TokenBreakdown;observedTokens: number; complete: boolean; wallMs: number | null};
}
export interface SuperCapabilities {
  version: 1;
  enabled: boolean;
  profiles: {id: string; label: string; workerProvider: string; project?:boolean}[];
  text: boolean;
  code: boolean;
  collaborationModes?: CollaborationMode[];
  sourcedMemory?: boolean;
  limits: {maxCycles: number; maxParallel: number; maxContextChars: number};
}
