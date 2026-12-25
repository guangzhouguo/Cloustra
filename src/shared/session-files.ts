import {z} from 'zod';
export const sessionFileScopeSchema=z.object({sessionId:z.string().uuid(),threadId:z.string().uuid(),root:z.string(),directory:z.string(),chatDirectory:z.string()}).strict();
export type SessionFileScope=z.infer<typeof sessionFileScopeSchema>;
export const sessionFileSchema=z.object({id:z.string().uuid(),sessionId:z.string().uuid(),path:z.string(),name:z.string(),digest:z.string().regex(/^[a-f0-9]{64}$/),size:z.number().int().nonnegative()}).strict();
export type SessionFile=z.infer<typeof sessionFileSchema>;
export const fileAdmissionSchema=z.object({requestId:z.string().uuid(),name:z.string().optional(),purpose:z.enum(['file','chat']).default('file')}).strict();
export type FileAdmission=z.input<typeof fileAdmissionSchema>;
export const sessionInputRequestSchema=z.object({requestId:z.string().uuid(),messageRequestId:z.string().uuid(),imageIds:z.array(z.string().uuid()).max(10),documentIds:z.array(z.string().uuid()).max(10)}).strict().refine(v=>v.requestId!==v.messageRequestId,'准备和发送需要独立的请求编号。').refine(v=>new Set(v.imageIds).size===v.imageIds.length&&new Set(v.documentIds).size===v.documentIds.length,'附件编号不能重复。');
export type SessionInputRequest=z.infer<typeof sessionInputRequestSchema>;
export interface PreparedSessionInputs {requestId:string;messageRequestId:string;attachmentIds:string[];files:Array<{documentId:string;name:string;path:string;digest:string}>}

export interface SessionFileEntry {id:string;sessionId:string;threadId:string;path:string;name:string;size:number;available:boolean;updatedAt?:string}
