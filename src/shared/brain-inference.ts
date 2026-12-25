import {z} from 'zod';
import {fuelBinding,type FuelUsage} from './group-inference.js';
// Only the authenticated gateway can certify this before creating a provider job.
export const groupContextRejectionCode='GROUP_CONTEXT_REJECTED_BEFORE_DISPATCH';
export class GroupContextRejected extends Error {
 readonly status=400;
 constructor(){super('群额度池无法处理这条请求中的来源专属信息，消息未投递到供给主机。');}
}
export const groupSupplyUnavailableMessage='群额度池当前没有可用供给，本条消息未投递。';
export class GroupSupplyUnavailable extends Error {
 readonly status=409;
 readonly code='group_supply_unavailable';
 constructor(){super(groupSupplyUnavailableMessage);}
}
export const groupQueueBlockedMessage='共享供给正在等待本账号上笔请求的结果核对；本条尚未投递。请先核对原任务回执，勿重复发送。';
// Compatibility error for saved old receipts; no new queue raises it.
export class GroupQueueBlocked extends Error {readonly status=409;constructor(){super(groupQueueBlockedMessage);}}
export interface BrainModel {id:string;label:string;efforts?:string[];defaultEffort?:string}
export const modelCatalogState=z.enum(['loading','ready','unavailable']);
export interface BrainSupplyStatus {
 source:'existing-codex';
 loginState:'subscription'|'api-key'|'signed-out'|'unsupported'|'unavailable';
 authorized:boolean;available:boolean;email:string|null;planType:string|null;
 models:BrainModel[];catalogState?:z.infer<typeof modelCatalogState>;reason?:string;
}
export const sharedHostSource=z.object({poolId:z.string().uuid(),providerAccountId:z.string().uuid(),authorizationId:z.string().uuid(),consumerEpoch:z.string(),providerEpoch:z.string()}).strict();
export type SharedHostSource=z.infer<typeof sharedHostSource>;
export const inferenceEnvelope=z.object({accountId:z.string().uuid(),brainId:z.string().uuid(),headId:z.string().uuid().optional(),hostId:z.string().uuid(),sessionId:z.string().min(1).max(256),agent:z.string().min(1).max(64),invocationId:z.string().uuid().optional(),sourceRevision:z.number().int().nonnegative(),requestId:z.string().uuid(),group:fuelBinding.optional(),sharedHost:sharedHostSource.optional()}).strict();
export type InferenceEnvelope=z.infer<typeof inferenceEnvelope>;
export const scopedReservationEnvelope=inferenceEnvelope.omit({group:true,sharedHost:true}).extend({
 headId:z.string().uuid(),agent:z.literal('codex'),invocationId:z.string().uuid()
}).strict();
export const scopedReservationProof=z.object({
 revision:z.number().int().nonnegative(),fingerprint:z.string().regex(/^[a-f0-9]{64}$/),jobId:z.string().uuid().optional()
}).strict();
export const scopedReservationReceipt=z.object({
 id:z.string().uuid(),state:z.enum(['queued','submitted','streaming','completed','failed','cancelled','unknown'])
}).strict();
export const invocationLease=z.object({hostId:z.string().uuid(),headId:z.string().uuid().optional(),modelId:z.string().min(1).max(200).optional(),sessionId:z.string().min(1).max(256),agent:z.string().min(1).max(64),invocationId:z.string().uuid(),sourceRevision:z.number().int().nonnegative()}).strict();
export type InvocationLease=z.infer<typeof invocationLease>;
export interface OwnerInferencePolicy {deviceId?:string;mode:'personal'|'owner-brain'|'group-pool';brainId:string|null;poolId?:string;sharedHost?:SharedHostSource;revision:number;state:'active'|'draining';servingRevision?:number;pending?:{mode:'personal'|'owner-brain'|'group-pool';brainId:string|null;poolId?:string;sharedHost?:SharedHostSource}}
export const ownerInferencePolicy=z.object({deviceId:z.string().uuid().optional(),mode:z.enum(['personal','owner-brain','group-pool']),brainId:z.string().uuid().nullable(),poolId:z.string().uuid().optional(),sharedHost:sharedHostSource.optional(),revision:z.number().int().nonnegative(),state:z.enum(['active','draining']),servingRevision:z.number().int().nonnegative().optional(),pending:z.object({mode:z.enum(['personal','owner-brain','group-pool']),brainId:z.string().uuid().nullable(),poolId:z.string().uuid().optional(),sharedHost:sharedHostSource.optional()}).strict().optional()}).strict();
export const ownerInferenceDeviceState=z.object({accountId:z.string().uuid(),hostId:z.string().uuid(),brainId:z.string().uuid().nullable(),policy:ownerInferencePolicy}).strict();
export type InferenceState='queued'|'submitted'|'streaming'|'completed'|'failed'|'cancelled'|'unknown';
export interface InferenceFailure {code:string;status?:number}
export interface InferenceReceipt {id:string;state:InferenceState;cursor:number;hasMore:boolean;events:Array<{cursor:number;data:string}>;failure?:InferenceFailure;usage?:FuelUsage}
