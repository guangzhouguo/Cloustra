import {z} from 'zod';
import {brainUuid} from './brain-messages.js';
const sharedText=z.string().trim().min(1).max(16000).refine(s=>!/(?:-----BEGIN [A-Z ]*PRIVATE KEY|\bBearer\s+\S+|\bsk-[A-Za-z0-9_-]{16,}|(?:api[_-]?key|password|secret)\s*[:=]\s*\S+|\/Users\/|\/home\/|[A-Z]:\\Users\\)/i.test(s),'共享文本含凭据或个人文件引用，请先移除。');
export const expertOfferSchema=z.object({id:brainUuid,recipientAccountId:brainUuid,providerBrainId:brainUuid,name:z.string().trim().min(1).max(100),instructions:sharedText,skills:z.array(z.object({name:z.string().trim().min(1).max(100),version:z.string().min(1).max(100),text:sharedText}).strict()).max(10),modelId:z.string().min(1).max(200),modelRevision:z.string().min(1).max(200).optional(),expiresAt:z.number().int().positive(),maxCalls:z.number().int().min(1).max(1000),maxOutputTokens:z.number().int().min(64).max(8192)}).strict();
export type ExpertOffer=z.infer<typeof expertOfferSchema>;
export const expertBindingSchema=z.object({recipientBrainId:brainUuid,sessionId:brainUuid,roots:z.array(z.string().min(1).max(4096)).max(10),contextConsent:z.literal(true)}).strict();
export type ExpertBinding=z.infer<typeof expertBindingSchema>;
export interface ExpertGrant extends ExpertOffer {providerAccountId:string;profileHash:string;revision:number;state:'offered'|'accepted'|'revoked';binding:ExpertBinding|null;calls:number;inputTokens:number;outputTokens:number}
export const expertGrantSchema=expertOfferSchema.extend({providerAccountId:brainUuid,profileHash:z.string().regex(/^[a-f0-9]{64}$/),revision:z.number().int().positive(),state:z.enum(['offered','accepted','revoked']),binding:expertBindingSchema.nullable(),calls:z.number().int().nonnegative(),inputTokens:z.number().int().nonnegative(),outputTokens:z.number().int().nonnegative()});
export const expertCallId=z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}(?::\d{1,4})?$/i);
export const expertUsageSchema=z.object({inputTokens:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),outputTokens:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)}).strict();
export const expertToolSchema=z.object({type:z.literal('tool_use'),id:z.string().min(1).max(200),name:z.string().min(1).max(100),input:z.record(z.string(),z.unknown())}).strict();
export const expertTextSchema=z.object({type:z.literal('text'),text:z.string().max(128*1024)}).strict();
export const expertResultSchema=z.object({content:z.array(z.union([expertTextSchema,expertToolSchema])).max(32),stopReason:z.enum(['end_turn','tool_use']),usage:expertUsageSchema}).strict();
export type ExpertResult=z.infer<typeof expertResultSchema>;
export type ExpertWireMessage={role:'user'|'assistant';content:Array<{type:'text';text:string}|{type:'tool_use';id:string;name:string;input:Record<string,unknown>}|{type:'tool_result';tool_use_id:string;content:string;is_error?:boolean}>};
export const expertMessagesSchema=z.array(z.object({role:z.enum(['user','assistant']),content:z.array(z.union([expertTextSchema,expertToolSchema,z.object({type:z.literal('tool_result'),tool_use_id:z.string().min(1).max(200),content:z.string().max(256*1024),is_error:z.boolean().optional()}).strict()])).min(1).max(32)}).strict()).min(1).max(400);
export const expertRunSchema=z.object({id:brainUuid,text:z.string().trim().min(1).max(32000)}).strict();
