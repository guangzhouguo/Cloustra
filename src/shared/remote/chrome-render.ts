import {z} from 'zod';
import {contract} from './contracts.js';
import {CHROME_RENDER_KEYS,CHROME_RENDER_LIMITS} from '../chrome-render.js';
const uuid=z.string().uuid(),x=z.number().finite().min(0).max(CHROME_RENDER_LIMITS.maxWidth),y=z.number().finite().min(0).max(CHROME_RENDER_LIMITS.maxHeight);
const dimensions={width:z.number().int().min(240).max(CHROME_RENDER_LIMITS.maxWidth),height:z.number().int().min(240).max(CHROME_RENDER_LIMITS.maxHeight)};
const base={tabId:uuid,documentId:uuid,leaseId:uuid};
export const chromeRenderScopeSchema=z.object({...base,viewId:uuid}).strict();
export const chromeRenderModeSchema=z.object({...base,viewId:uuid.optional(),requestId:uuid,mode:z.enum(['local','full']),...dimensions}).strict();
export const chromeRenderNextSchema=chromeRenderScopeSchema.extend({afterFrameId:uuid.optional(),waitMs:z.number().int().min(0).max(20000).default(20000)}).strict();
export const chromeRenderFrameSchema=chromeRenderScopeSchema.extend({frameId:uuid,offset:z.number().int().min(0).max(CHROME_RENDER_LIMITS.frameBytes).refine(n=>n%CHROME_RENDER_LIMITS.chunkBytes===0)}).strict();
export const chromeRenderPresentedSchema=chromeRenderScopeSchema.extend({frameId:uuid}).strict();
export const chromeRenderPauseSchema=chromeRenderScopeSchema.extend({requestId:uuid}).strict();
function renderActionSchema(maxWidth:number,maxHeight:number){const x=z.number().finite().min(0).max(maxWidth),y=z.number().finite().min(0).max(maxHeight);return z.discriminatedUnion('kind',[
 z.object({kind:z.literal('gesture'),points:z.array(z.object({x,y}).strict()).min(2).max(CHROME_RENDER_LIMITS.gesturePoints)}).strict(),
 z.object({kind:z.literal('pointerCancel')}).strict(),
 z.object({kind:z.literal('click'),x,y}).strict(),
 ...(['pointerDown','pointerMove','pointerUp'] as const).map(kind=>z.object({kind:z.literal(kind),x,y}).strict()),
 z.object({kind:z.literal('wheel'),deltaX:z.number().finite().min(-2000).max(2000),deltaY:z.number().finite().min(-2000).max(2000)}).strict(),
 z.object({kind:z.literal('text'),value:z.string().min(1).max(8000)}).strict(),z.object({kind:z.literal('key'),key:z.enum(CHROME_RENDER_KEYS)}).strict(),
 z.object({kind:z.literal('navigate'),url:z.string().url().max(4096)}).strict(),...(['back','forward','reload'] as const).map(kind=>z.object({kind:z.literal(kind)}).strict()),z.object({kind:z.literal('viewport'),...dimensions}).strict(),
]);}
export const chromeRenderActionSchema=renderActionSchema(CHROME_RENDER_LIMITS.maxWidth,CHROME_RENDER_LIMITS.maxHeight);
export const nativeChromeRenderActionSchema=renderActionSchema(32768,32768);

export const chromeRenderCommandSchema=chromeRenderScopeSchema.extend({requestId:uuid,seq:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),viewportId:uuid.optional(),frameId:uuid.optional(),action:chromeRenderActionSchema}).strict().superRefine((value,ctx)=>{if(!['navigate','back','forward','reload','viewport','pointerCancel'].includes(value.action.kind)&&(!value.frameId||!value.viewportId))ctx.addIssue({code:'custom',message:'网页正文操作需要已呈现的画面。'});});
export const chromeRenderBatchSchema=z.object({requestId:uuid,commands:z.array(chromeRenderCommandSchema).min(1).max(16)}).strict().superRefine((value,ctx)=>{const first=value.commands[0],ids=new Set<string>();if(!first)return;if(value.requestId!==first.requestId||value.commands.some((c,i)=>{const invalid=c.tabId!==first.tabId||c.documentId!==first.documentId||c.leaseId!==first.leaseId||c.viewId!==first.viewId||c.seq!==first.seq+i||ids.has(c.requestId);ids.add(c.requestId);return invalid;})||new TextEncoder().encode(JSON.stringify(value)).length>65536)ctx.addIssue({code:'custom',message:'网页操作批次范围或大小无效。'});});
export const chromeRenderInputSchema=z.union([chromeRenderCommandSchema,chromeRenderBatchSchema]);
export const CHROME_RENDER_CONTRACTS=[
 contract('chromeBrowser.render.mode','POST','/api/browser/chrome/render/mode',{body:chromeRenderModeSchema,receiptOwner:'domain'}),
 ...([{name:'next',body:chromeRenderNextSchema},{name:'frame',body:chromeRenderFrameSchema}] as const).map(({name,body})=>contract('chromeBrowser.render.'+name,'POST','/api/browser/chrome/render/'+name,{body,mutation:'read',receiptOwner:'none'})),
 contract('chromeBrowser.render.presented','POST','/api/browser/chrome/render/presented',{body:chromeRenderPresentedSchema,mutation:'idempotent',receiptOwner:'none'}),
 contract('chromeBrowser.render.input','POST','/api/browser/chrome/render/input',{body:chromeRenderInputSchema,mutation:'non-replayable',receiptOwner:'domain'}),
 contract('chromeBrowser.render.pause','POST','/api/browser/chrome/render/pause',{body:chromeRenderPauseSchema,receiptOwner:'domain'}),
];
