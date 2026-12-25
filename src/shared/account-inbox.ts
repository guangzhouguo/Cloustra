import {z} from 'zod';
import {brainMetadataSchema,brainPublicJwk,brainUuid,type BrainMetadata} from './brain-messages.js';

const encoded=z.string().regex(/^[\w-]+$/);
export const inboxKey=z.object({accountId:brainUuid,keyId:encoded.length(43),jwk:brainPublicJwk}).strict();
export const inboxWrap=z.object({
 recipientId:brainUuid,keyId:encoded.length(43),ephemeral:brainPublicJwk,
 salt:encoded.length(43),iv:encoded.length(16),sealed:encoded.length(64)
}).strict();
export const inboxPost=z.object({
 id:brainUuid,roster:encoded.length(64),iv:encoded.length(16),ciphertext:encoded.min(22).max(140000),
 wraps:z.array(inboxWrap).min(1).max(100*33)
}).strict();
export type InboxKey=z.infer<typeof inboxKey>;
export type InboxWrap=z.infer<typeof inboxWrap>;
export type InboxPost=z.infer<typeof inboxPost>;
export interface InboxRoster {threadId:string;roster:string;keys:InboxKey[];missing:string[];canQueue?:boolean}
export interface InboxItem extends Omit<InboxPost,'wraps'|'id'> {event:number;message:BrainMetadata;wrap:InboxWrap}
export interface InboxPage {items:InboxItem[];cursor:number;gaps:string[];more:boolean}
export interface InboxReceipt {id:string;seq:number;missing:number;full:number;expired:number;waiting:number;saved:number}
export interface InboxJob {item:InboxItem;key:InboxKey}
export const INBOX_TTL=72*3600_000;
export const archiveItem=inboxPost.omit({wraps:true,id:true}).extend({
 event:z.number().int().positive().safe(),message:brainMetadataSchema,wrap:inboxWrap
}).strict();
export const archiveBatch=z.object({items:z.array(archiveItem).min(1).max(32)}).strict();
export const archivePage=z.object({items:z.array(archiveItem).max(50),more:z.boolean()}).strict();
