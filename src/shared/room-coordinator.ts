import {z} from 'zod';
import type {SessionDetail} from './types.js';
export const roomSendSchema=z.object({requestId:z.string().uuid(),text:z.string().min(1).max(50000),taskId:z.string().max(200).optional()}).strict();
export const defaultExecutionSessionLimit=10;
export const roomActionSchema=z.object({requestId:z.string().uuid(),revision:z.number().int().nonnegative(),action:z.enum(['stop','accept','resume','retry','bind-model','choose','set-execution-limit']),executionSessionLimit:z.number().int().positive().safe().optional(),expectedExecutionSessionLimit:z.number().int().positive().safe().optional(),messageId:z.string().uuid().optional(),sessionId:z.string().uuid().nullable().optional(),taskId:z.string().max(200).optional()}).strict();
export type RoomSend=z.infer<typeof roomSendSchema>;
export type RoomAction=z.infer<typeof roomActionSchema>;
export type RoomTaskState='queued'|'dispatching'|'unknown'|'running'|'waiting'|'review'|'completed'|'failed'|'stopped'|'manual';
export interface RoomMessage {id:string;sessionId:string;seq:number;role:'user'|'assistant';text:string;taskId:string|null;at:string;assistantPhase?:'commentary'|'final'}
export interface RoomRecord {executionSessionLimit?:number;projectId:string;mainSessionId:string;revision:number;controlRevision:number;brief:string;connectionRevision:string|null;status:'idle'|'routing'|'error';error:string;updatedAt:string}
export interface RoomTask {
 id:string;roomId:string;sourceMessageId:string;title:string;objective:string;acceptance:string;state:RoomTaskState;
 assignmentId:string;generation:number;creationId:string;requestId:string;appSessionId:string|null;nativeThreadId:string|null;
 turnId:string|null;baselineTurnId:string|null;result:string;error:string;createdAt:string;updatedAt:string;
 input:string;inputIds:string[];observedEvent:string|null;stopRequested?:boolean;queueReason?:string;newSessionReason?:string;
}
export interface ContextManifest {sources:Array<{kind:string;id:string;revision?:number}>;omitted:string[];bytes:number;budget:number}
export interface RoomCheckpoint {throughSeq:number;text:string;sources:string[];createdAt:string}
export interface RoomChoice {roomId:string;messageId:string;question:string;candidates:Array<{id:string;title:string}>}
export interface RoomView {choices?:RoomChoice[];room:RoomRecord;detail:SessionDetail;tasks:Array<RoomTask & {executorTitle?:string}>;model:string;configured:boolean;manifest:ContextManifest|null;pendingRequests?:number;failedRequests?:number}
const short=z.string().min(1).max(10000);
export const roomDecisionSchema=z.discriminatedUnion('action',[
 z.object({action:z.literal('reply'),text:short.optional(),reason:z.enum(['room-status','discussion-only','withdrawn']).optional()}).strict(),
 z.object({action:z.literal('ask'),text:short}).strict(),
 z.object({action:z.literal('delegate'),referenceSessionIds:z.array(z.string().uuid()).max(4).optional(),sessionId:z.string().uuid().nullable(),title:z.string().min(1).max(200).optional(),newSessionReason:z.string().trim().min(1).max(500).optional(),text:short.optional(),objective:short.optional(),acceptance:short.optional()}).strict(),
 z.object({action:z.literal('followup'),referenceSessionIds:z.array(z.string().uuid()).max(4).optional(),taskId:z.string().min(1).max(200),text:short.optional(),instruction:short.optional()}).strict(),
 z.object({action:z.literal('read'),sessionId:z.string().uuid(),before:z.number().int().nonnegative().optional()}).strict(),
 z.object({action:z.literal('stop'),taskId:z.string().min(1).max(200),text:short.optional()}).strict(),
]);
export type RoomDecision=z.infer<typeof roomDecisionSchema>;
