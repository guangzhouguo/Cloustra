import {z} from 'zod';

export const brainUuid=z.string().uuid();
const b64=z.string().regex(/^[A-Za-z0-9_-]+$/);
export const brainPublicJwk=z.object({kty:z.literal('EC'),crv:z.literal('P-256'),x:b64.length(43),y:b64.length(43)}).strict();
export const brainKeySchema=z.object({version:z.literal(1),accountId:brainUuid,brainId:brainUuid,keyId:b64.length(43),jwk:brainPublicJwk}).strict();
export type BrainKey=z.infer<typeof brainKeySchema>;
export const brainContentSchema=z.object({id:brainUuid,authorId:brainUuid,threadId:brainUuid,text:z.string().trim().min(1).max(16000)}).strict();
export type BrainContent=z.infer<typeof brainContentSchema>;
export const brainMessageSchema=brainContentSchema.extend({seq:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),createdAt:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)});
export const brainMetadataSchema=brainMessageSchema.omit({text:true});
export type BrainMetadata=z.infer<typeof brainMetadataSchema>;
export const brainEnvelopeSchema=z.object({version:z.literal(1),id:brainUuid,authorId:brainUuid,threadId:brainUuid,recipientId:brainUuid,keyId:b64.length(43),roster:z.string().min(1).max(100),ephemeral:brainPublicJwk,salt:b64.length(43),iv:b64.length(16),ciphertext:b64.min(22).max(140000)}).strict();
export type BrainEnvelope=z.infer<typeof brainEnvelopeSchema>;
export const brainDeliverySchema=z.object({message:brainMetadataSchema,envelope:brainEnvelopeSchema}).strict();
export type BrainDelivery=z.infer<typeof brainDeliverySchema>;
export interface BrainRoster {threadId:string;roster:string;keys:BrainKey[]}
export interface BrainMessageStatus {mode:'cloud'|'brain';brainId:string|null;ready:boolean;pending:number;legacyRetained:boolean}

/** Stable JSON is shared by encryption, migration verification and idempotency. */
export function brainCanonical(value:unknown):string{
 if(Array.isArray(value))return '['+value.map(brainCanonical).join(',')+']';
 if(value!==null&&typeof value==='object')return '{'+Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>JSON.stringify(k)+':'+brainCanonical(v)).join(',')+'}';
 return JSON.stringify(value);
}
