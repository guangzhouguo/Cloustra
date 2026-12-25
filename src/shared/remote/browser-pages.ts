import {z} from 'zod';
import {contract} from './contracts.js';
export const hostPageSchema=z.object({id:z.string().min(1).max(200),url:z.string().url().max(8192).refine(value=>{const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password;}),title:z.string().max(300),kind:z.enum(['native','task','background']),profile:z.enum(['daily','isolated']),state:z.string().max(80),taskId:z.string().max(200).optional()}).strict();
export const hostPagesSchema=z.object({epoch:z.string().uuid(),pages:z.array(hostPageSchema).max(2000)}).strict();
export const sendPageSchema=z.object({pageId:z.string().uuid(),sourceId:z.string().uuid(),destinationId:z.union([z.string().uuid(),z.literal('origin')])}).strict();
export const BROWSER_PAGES_CONTRACTS=[
 contract('browserPages.list','GET','/api/browser/pages'),
 contract('browserPages.send','POST','/api/browser/pages/send',{body:sendPageSchema,timeoutMs:95000})
];
