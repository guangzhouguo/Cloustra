import {z} from 'zod';
import {contract,uuidParams} from './contracts.js';
import {agentSettingsUpdateSchema} from '../agent-workspace.js';
import {directSidebarQuerySchema,directHistoryQuerySchema,directSyncQuerySchema,directDeliveriesQuerySchema,directSendSchema} from '../direct-protocol.js';
const opaque=z.string().min(1).max(4096).regex(/^[^\u0000-\u001f\u007f]+$/u);
export const answerSchema=z.object({requestId:opaque,clientRequestId:z.string().uuid().optional(),answers:z.record(opaque,z.array(z.string().min(1).max(12000)).min(1).max(20)).optional(),decision:opaque.optional()}).strict()
  .refine(value=>(value.answers!==undefined)!==(value.decision!==undefined));
export const dismissSchema=z.object({requestIds:z.array(opaque).min(1).max(100).refine(ids=>new Set(ids).size===ids.length),restore:z.boolean().optional(),clientRequestId:z.string().uuid().optional()}).strict();
export const voiceCallSchema=z.object({callId:z.string().uuid()}).strict();
export const voiceOfferSchema=voiceCallSchema.extend({sdp:z.string().max(65536).startsWith('v=0').regex(/\r?\nm=audio /)}).strict();
export const actionSchema=z.object({queueId:opaque,action:z.enum(['steer','delete','edit']),revision:z.string().regex(/^[a-f0-9]{64}$/),expectedTurnId:opaque.nullable(),text:z.string().max(50000).optional()}).strict()
  .refine(value=>value.action==='edit'?typeof value.text==='string':value.text===undefined);
export const updateSchema=z.object({revision:z.string().regex(/^[a-f0-9]{64}$/),model:opaque.optional(),effort:opaque.optional(),permissionMode:z.enum(['read-only','workspace','full-access']).optional()}).strict().refine(value=>value.model!==undefined||value.effort!==undefined||value.permissionMode!==undefined);
export const consumeSchema=z.object({requestId:z.string().uuid(),accountKey:z.string().regex(/^[a-f0-9]{64}$/),creditId:z.string().min(1).max(512).regex(/^[^\u0000-\u001f\u007f]+$/u),confirmed:z.literal(true)}).strict();
const projectName=z.string().trim().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/u);
const pathSchema=z.string().trim().min(1).max(4096).regex(/^[^\u0000-\u001f\u007f]+$/u);
export const projectSchema=z.object({requestId:z.string().uuid(),name:projectName,path:pathSchema,createDirectory:z.boolean()}).strict();
export const sessionSchema=z.object({requestId:z.string().uuid(),projectId:projectName.optional(),cwd:pathSchema.optional(),title:z.string().trim().max(200).optional()}).strict().refine(value=>!!value.projectId||!!value.cwd);
export const forkSchema=z.object({requestId:z.string().uuid()}).strict();
export const renameSchema=z.object({requestId:z.string().uuid(),title:projectName}).strict();
export const deleteSchema=z.object({requestId:z.string().uuid(),confirmed:z.literal(true)}).strict();
export const autoApprovalSchema=z.object({enabled:z.boolean()}).strict();
export {directSidebarQuerySchema,directHistoryQuerySchema,directSyncQuerySchema,directDeliveriesQuerySchema,directSendSchema};
export const CODEX_CONTRACTS=[
 contract('codex.bridge','GET','/api/apps/codex/bridge'),contract('codex.activation','GET','/api/apps/codex/activation'),
 contract('codex.sidebar','GET','/api/apps/codex/sidebar',{query:directSidebarQuerySchema}),
 contract('codex.history','GET','/api/apps/codex/sessions/:id/history',{params:uuidParams,query:directHistoryQuerySchema}),
 contract('codex.sync','GET','/api/apps/codex/sessions/:id/sync',{params:uuidParams,query:directSyncQuerySchema}),
 contract('codex.deliveries','GET','/api/apps/codex/sessions/:id/deliveries',{params:uuidParams,query:directDeliveriesQuerySchema}),
 contract('codex.continueTurn','POST','/api/apps/codex/sessions/:id/continue',{params:uuidParams,body:z.object({expectedTurnId:opaque}).strict(),mutation:'receipt',receiptOwner:'domain'}),
 contract('codex.stopTurn','POST','/api/apps/codex/sessions/:id/stop',{params:uuidParams,body:z.object({expectedTurnId:opaque,requestId:z.string().uuid()}).strict(),mutation:'receipt',receiptOwner:'domain'}),
 contract('codex.stopReceipt','GET','/api/apps/codex/sessions/:id/stop/:requestId',{params:z.object({id:z.string().uuid(),requestId:z.string().uuid()}).strict()}),
 contract('codex.send','POST','/api/apps/codex/sessions/:id/messages',{params:uuidParams,body:directSendSchema,mutation:'receipt',receiptOwner:'domain'}),
 contract('codex.interactions','GET','/api/apps/codex/sessions/:id/interactions',{params:uuidParams,query:z.object({capabilities:z.string().optional(),source:z.enum(['live','history']).optional()})}),
 contract('codex.answer','POST','/api/apps/codex/sessions/:id/interactions/answer',{params:uuidParams,body:answerSchema,receiptOwner:'domain'}),
 contract('codex.dismiss','POST','/api/apps/codex/sessions/:id/interactions/dismiss',{params:uuidParams,body:dismissSchema,mutation:'idempotent',receiptOwner:'domain'}),
 contract('codex.interactionSubmission','GET','/api/apps/codex/sessions/:id/interactions/submissions/:clientRequestId',{params:z.object({id:z.string().uuid(),clientRequestId:z.string().uuid()}).strict(),query:z.object({questionId:opaque}).strict()}),
 contract('codex.autoApproval','POST','/api/apps/codex/sessions/:id/interactions/auto-approval',{params:uuidParams,body:autoApprovalSchema,mutation:'idempotent'}),
 contract('codex.approvalActivity','POST','/api/apps/codex/sessions/:id/interactions/activity',{params:uuidParams,body:z.object({}).strict(),mutation:'idempotent',receiptOwner:'none'}),
 contract('codex.voiceStart','POST','/api/apps/codex/sessions/:id/voice/start',{params:uuidParams,body:voiceOfferSchema,receiptOwner:'none'}),
 contract('codex.voiceKeepAlive','POST','/api/apps/codex/sessions/:id/voice/keepalive',{params:uuidParams,body:voiceCallSchema,mutation:'idempotent',receiptOwner:'none'}),
 contract('codex.voiceStop','POST','/api/apps/codex/sessions/:id/voice/stop',{params:uuidParams,body:voiceCallSchema,mutation:'idempotent',receiptOwner:'none'}),
 contract('codex.queue','GET','/api/apps/codex/sessions/:id/queue',{params:uuidParams}),
 contract('codex.queueAction','POST','/api/apps/codex/sessions/:id/queue/action',{params:uuidParams,body:actionSchema,mutation:'receipt',receiptOwner:'domain'}),
 contract('codex.settings','GET','/api/apps/codex/sessions/:id/settings',{params:uuidParams}),
 contract('codex.updateSettings','POST','/api/apps/codex/sessions/:id/settings',{params:uuidParams,body:updateSchema}),
 contract('codex.agentSettings','GET','/api/workspace/codex/sessions/:id/settings',{params:uuidParams}),
 contract('codex.updateAgentSettings','POST','/api/workspace/codex/sessions/:id/settings',{params:uuidParams,body:agentSettingsUpdateSchema,mutation:'receipt',receiptOwner:'ledger'}),
 contract('codex.account','GET','/api/apps/codex/account'),
 contract('codex.consumeReset','POST','/api/apps/codex/account/reset-credits/consume',{body:consumeSchema,mutation:'receipt',receiptOwner:'domain'}),
 contract('codex.projects','GET','/api/apps/codex/projects'),
 contract('codex.createProject','POST','/api/apps/codex/projects',{body:projectSchema,mutation:'receipt',receiptOwner:'domain'}),
 contract('codex.forkSession','POST','/api/apps/codex/sessions/:id/fork',{params:uuidParams,body:forkSchema,mutation:'receipt',receiptOwner:'domain'}),
 contract('codex.renameSession','POST','/api/apps/codex/sessions/:id/rename',{params:uuidParams,body:renameSchema,mutation:'receipt',receiptOwner:'domain'}),
 contract('codex.deleteSession','POST','/api/apps/codex/sessions/:id/delete',{params:uuidParams,body:deleteSchema,mutation:'receipt',receiptOwner:'domain'}),
 contract('codex.createSession','POST','/api/apps/codex/sessions',{body:sessionSchema,mutation:'receipt',receiptOwner:'domain'}),
];
