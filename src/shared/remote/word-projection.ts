import {z} from 'zod';
import {contract} from './contracts.js';
const digest=z.string().regex(/^[a-f0-9]{64}$/);
export const wordProjectionQuery=z.object({since:digest.optional()}).strict();
export const wordProjectionRequest=z.object({requestId:z.string().uuid(),operations:z.array(z.object({targetId:z.string().regex(/^p:[A-Za-z0-9_-]{1,64}$/),beforeHash:digest,start:z.number().int().min(0).max(1000000),deleteCount:z.number().int().min(0).max(1000000),insertText:z.string().max(20000)}).strict()).min(1).max(100)}).strict();
export const WORD_PROJECTION_CONTRACTS=[
 contract('wordProjection.snapshot','GET','/api/experiments/word-projection',{query:wordProjectionQuery}),
 contract('wordProjection.apply','POST','/api/experiments/word-projection/operations',{body:wordProjectionRequest,bodyLimit:256000,mutation:'idempotent',receiptOwner:'domain'}),
 contract('wordProjection.source','GET','/api/experiments/word-projection/source',{responseKind:'file'}),
];
