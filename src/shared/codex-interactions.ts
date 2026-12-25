import type {DeliveryStatus} from './codex-sync.js';
/** Opt in to the extended ignored-state representation on interactions reads. */
export const CODEX_QUESTION_IGNORE_CAPABILITY='question-ignore-v1';
export const CODEX_SUBMISSION_RECEIPTS_CAPABILITY='question-uuid-v1';

export interface CodexQuestion {
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  options: Array<{label:string;description:string}> | null;
}
export interface CodexInteraction {
  id: string;
  threadId: string;
  turnId: string | null;
  kind: 'question' | 'approval' | 'unsupported';
  title: string;
  detail?: string;
  questions?: CodexQuestion[];
  decisions?: Array<{id:string;label:string}>;
  blocking: boolean;
  responding?: boolean;
  /** Authoritative answer receipt status; pending is not proof of progress. */
  deliveryStatus?: DeliveryStatus;
  /** Present only for persisted native async questions, never live approvals. */
  sourceItemId?: string;
  state?: 'unanswered' | 'pending' | 'answered' | 'unavailable' | 'ignored';
  /** Host-persisted local ignore/restore for nonblocking async questions only. */
  canIgnore?: boolean;
  answers?: Record<string,string[]>;
  /** A native history reply is stronger evidence than a transport receipt. */
  answerSource?: 'history' | 'receipt';
  /** Default async-question popup deadline, not an answer-authorization expiry. */
  expiresAt?: string | null;
}
export interface CodexAutoApprovalView {
  enabled:boolean;
  idleSeconds:30;
  observedAt:string;
  nextAt:string|null;
  lastAction?:{at:string;status:'resolved'|'pending'|'failed';message:string};
}
export type CodexInteractionSource='live'|'history';
export interface CodexInteractionView {
  /** Advertised before submitting; older hosts keep their original payload. */
  submissionReceipts?:typeof CODEX_SUBMISSION_RECEIPTS_CAPABILITY;
  /** Present only when the host read this source independently. */
  source?:CodexInteractionSource;
  autoApproval?:CodexAutoApprovalView;
  warning?:string;
  threadId:string;
  items:CodexInteraction[];
  observedAt?:string;
  /** Expired current-turn questions. Keep them in UW pending without reopening a transient popup. */
  retainedQuestions?:CodexInteraction[];
  /** Persistent async question cards, including answers from any device. */
  questionHistory?:CodexInteraction[];
}
/** Persistent history wins over popup copies and partial-answer request IDs. */
export function pendingCodexInteractions(view:CodexInteractionView|null,resolved:ReadonlySet<string>=new Set()):CodexInteraction[] {
  return [...new Map([...(view?.items??[]),...(view?.retainedQuestions??[]),...(view?.questionHistory??[])].map(item=>[
    item.sourceItemId?`codex-question-${encodeURIComponent(JSON.stringify([item.threadId,item.turnId,item.sourceItemId]))}`:item.id,item,
  ])).values()].filter(item=>!resolved.has(item.id)&&(!item.state||item.state==='unanswered'||item.state==='pending')&&!['submitting','queued'].includes(item.deliveryStatus??''));
}
export interface CodexInteractionDismiss { requestIds:string[];restore?:boolean;clientRequestId?:string }
export interface CodexInteractionDismissResult {
  threadId:string;
  nativePanel:'unsupported';
  items:Array<{requestId:string;status:'ignored'|'restored'|'already-resolved'|'unavailable'}>;
}
export interface CodexInteractionAnswer { requestId:string;answers?:Record<string,string[]>;decision?:string;clientRequestId?:string }
export interface CodexInteractionSubmission {
  threadId:string;questionId:string;clientRequestId:string;
  action?:'answer'|'ignore'|'restore';status:'resolved'|'accepted'|'failed'|'unknown';
  questionState?:'answered'|'unavailable'|'pending';
  dismissStatus?:CodexInteractionDismissResult['items'][number]['status'];
}
/** resolved confirms the native request or async message delivery, never desktop popup dismissal. */
export interface CodexInteractionResult { threadId:string;requestId:string;status:'resolved'|'pending' }
export interface CodexQueueItem {
  id:string;
  clientUserMessageId:string;
  text:string;
  imageCount:number;
  revision:string;
  owned:boolean;
  canSteer:boolean;
  canDelete:boolean;
  canEdit?:boolean;
  reason?:string;
}
export interface CodexQueueView { threadId:string;activeTurnId:string|null;canSteer:boolean;items:CodexQueueItem[] }
export interface CodexQueueAction { queueId:string;action:'steer'|'delete'|'edit';expectedTurnId:string|null;revision:string;text?:string }
export interface CodexQueueActionResult { threadId:string;queueId:string;status:'steered'|'started'|'deleted'|'edited'|'unknown';turnId?:string|null;message?:string }

export interface AsyncQuestionReply { questionItemId:string;question:string;answer:string }
export function parseAsyncQuestionReply(text:string):AsyncQuestionReply[]|null {
  const match=/^\s*<send_user_message_question_reply>\s*([\s\S]*)\s*<\/send_user_message_question_reply>\s*$/.exec(text);
  if(!match)return null;
  try {
    const value:unknown=JSON.parse(match[1]);
    return Array.isArray(value)&&value.length>0&&value.length<=10&&value.every(item=>item&&typeof item.questionItemId==='string'&&typeof item.question==='string'&&typeof item.answer==='string')?value:null;
  } catch{return null;}
}
