import {z} from 'zod';
import type {MailDraftInput} from './mail.js';
const singleLine=/^[^\r\n\x00]*$/;
const header=z.string().max(4000).regex(singleLine);
export const mailDraftSchema=z.object({id:z.string().uuid().optional(),revision:z.number().int().positive().optional(),accountId:z.string().uuid(),to:header,cc:header.optional(),bcc:header.optional(),subject:z.string().max(998).regex(singleLine),text:z.string().max(64000),attachmentIds:z.array(z.string().uuid()).max(20).optional(),reply:z.object({folderId:z.string().min(1).max(16000),messageId:z.string().min(1).max(16000)}).strict().optional()}).strict();
export const mailSendSchema=z.object({requestId:z.string().uuid(),revision:z.number().int().positive(),confirmationHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export function validateDraft(input:MailDraftInput){return mailDraftSchema.parse(input);}
export function validateRecipients(input:{to:string;cc:string;bcc:string}){
 const groups=[input.to,input.cc,input.bcc].map(v=>v.split(/[;,]/).map(s=>s.trim()).filter(Boolean));
 if(!groups[0].length||groups.flat().length>100||groups.flat().some(s=>!z.email().safeParse(s).success))throw new Error('请填写有效的收件地址；多个地址用逗号分隔，最多 100 个。');
}
