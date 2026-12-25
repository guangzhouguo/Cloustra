import {z} from 'zod';
import {directSendSchema} from './direct-protocol.js';
export const SESSION_MESSAGE_BYTES=16384;
export const sessionSubmitSchema=z.object({type:z.literal('session.submit'),id:z.string().uuid(),threadId:z.string().uuid(),request:directSendSchema,csrfToken:z.string().min(1).max(256)}).strict();
export const sessionResultSchema=z.object({type:z.literal('session.result'),id:z.string().uuid(),threadId:z.string().uuid(),requestId:z.string().uuid(),result:z.object({status:z.number().int().min(200).max(599),body:z.unknown().optional()}).strict()}).strict();
export const sessionTransportSchema=z.object({type:z.literal('session.transport'),version:z.literal(1),maxBytes:z.literal(SESSION_MESSAGE_BYTES)}).strict();
