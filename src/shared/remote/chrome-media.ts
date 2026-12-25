import {z} from 'zod';
import {contract} from './contracts.js';
import {chromeScopeSchema} from './chrome-browser.js';
import {dailyMediaNativeSchema} from '../daily-chrome-media.js';
const asset=z.object({kind:z.literal('asset'),id:z.string().uuid(),offset:z.number().int().nonnegative().max(4194304).refine(n=>n%131072===0)}).strict();
export const chromeMediaReadSchema=chromeScopeSchema.extend({command:z.union([dailyMediaNativeSchema.refine(v=>v.kind==='list'||v.kind==='read'),asset])}).strict();
export const chromeMediaWriteSchema=chromeScopeSchema.extend({requestId:z.string().uuid(),writeSeq:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),command:dailyMediaNativeSchema.refine(v=>['start','control','stop'].includes(v.kind))}).strict();
export type ChromeMediaRequest=z.infer<typeof chromeMediaReadSchema>|z.infer<typeof chromeMediaWriteSchema>;
export const CHROME_MEDIA_CONTRACTS=[
 contract('chromeBrowser.media.read','POST','/api/browser/chrome/media/read',{body:chromeMediaReadSchema,mutation:'read',receiptOwner:'none'}),
 contract('chromeBrowser.media.write','POST','/api/browser/chrome/media/write',{body:chromeMediaWriteSchema,mutation:'non-replayable',receiptOwner:'domain'}),
];
