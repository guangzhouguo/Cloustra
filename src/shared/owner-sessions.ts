import {z} from 'zod';
import {serverSettingsSchema} from './agent-workbench.js';
// Cold original-thread preparation can exceed ordinary metadata RPC deadlines.
// This only bounds the initial send receipt, not execution or permission to retry.
export const OWNER_SESSION_SEND_WAIT_MS=60_000;
// Settings also refresh the selected host's native model catalog.
export const ownerSessionNeedsPreparation=(operation:string)=>['send','settings','configure'].includes(operation);
export const ownerSessionToolNeedsPreparation=(name:string)=>name.startsWith('antenna_')&&ownerSessionNeedsPreparation(name.slice('antenna_'.length));
const id=z.string().uuid(),empty=z.object({}).strict();
export const ownerSessionInputs={
 devices:empty,
 list:empty,
 settings:z.object({sessionId:id}).strict(),
 configure:serverSettingsSchema.partial().extend({sessionId:id,expectedRevision:z.string().regex(/^[a-f0-9]{64}$/)}).strict().refine(v=>v.model!==undefined||v.effort!==undefined||v.permissionMode!==undefined,'请选择要修改的会话设置。'),
 read:z.object({sessionId:id,cursor:z.object({messageId:z.string().min(1).max(256),textOffset:z.number().int().min(0)}).strict().optional(),maxChars:z.number().int().min(256).max(24000).default(12000)}).strict(),
 send:z.object({sessionId:id,requestId:id,text:z.string().trim().min(1).max(40000),inferenceSource:z.literal('owner-brain').optional()}).strict(),
 stop:z.object({sessionId:id,turnId:z.string().min(1).max(256)}).strict(),
};
export const ownerSessionEnvelope=z.object({accountId:id,sourceId:id,targetId:id}).strict();
export const ownerSessionCall=z.object({sourceId:id,operation:z.enum(['list','read','send','stop','settings','configure']),input:z.unknown()}).strict();
export type OwnerSessionOperation=keyof typeof ownerSessionInputs;
export function parseOwnerSessionInput(operation:string,input:unknown){if(!Object.hasOwn(ownerSessionInputs,operation))throw Object.assign(Error('触角 Session 不支持此操作。'),{status:400});return ownerSessionInputs[operation as OwnerSessionOperation].parse(input);}
