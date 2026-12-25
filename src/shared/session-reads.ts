import {z} from 'zod';
export const sessionReadSchema=z.object({sessionId:z.string().min(1).max(220).regex(/^[^\u0000-\u001f\u007f]+$/u),turnId:z.string().min(1).max(200),ordinal:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)}).strict();
export const sessionReadsSchema=z.object({receipts:z.array(sessionReadSchema).max(10000)}).strict();
export const sessionReadsWriteSchema=z.object({receipts:z.array(sessionReadSchema).max(100)}).strict();
export type SessionRead=z.infer<typeof sessionReadSchema>;
