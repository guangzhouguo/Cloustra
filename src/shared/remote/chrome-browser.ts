import {z} from 'zod';
import {fillRequest} from '../website-fill.js';
import {contract} from './contracts.js';
import {CHROME_LIMITS} from '../chrome-browser.js';
const uuid=z.string().uuid(),frameDocumentId=uuid.optional(),nodeId=z.number().int().positive(),point=z.number().finite().min(-10000000).max(10000000),url=z.string().url().max(4096);
export const chromeActionSchema=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('loadMore'),nodeId,frameDocumentId,generation:z.number().int().positive().max(Number.MAX_SAFE_INTEGER)}).strict(),
 z.object({kind:z.literal('search'),query:z.string().trim().min(1).max(8000)}).strict(),
 z.object({kind:z.literal('navigate'),url}).strict(),...(['back','forward','reload'] as const).map(kind=>z.object({kind:z.literal(kind)}).strict()),
 z.object({kind:z.literal('viewport'),width:z.number().int().min(240).max(4096),height:z.number().int().min(240).max(4096)}).strict(),
 z.object({kind:z.literal('drag'),nodeId,frameDocumentId,points:z.array(z.object({x:z.number().finite().min(-100).max(100),y:z.number().finite().min(-100).max(100),t:z.number().finite().min(0).max(10000)}).strict()).min(2).max(64).refine(p=>p[0].x>=0&&p[0].x<=1&&p[0].y>=0&&p[0].y<=1&&p[0].t===0&&p.every((v,i)=>!i||v.t>=p[i-1].t))}).strict(),
 z.object({kind:z.literal('click'),nodeId,frameDocumentId}).strict(),...(['edit','select'] as const).map(kind=>z.object({kind:z.literal(kind),nodeId,frameDocumentId,value:z.string().max(8000)}).strict()),
 z.object({kind:z.literal('toggle'),nodeId,frameDocumentId,checked:z.boolean()}).strict(),
 z.object({kind:z.literal('scroll'),nodeId,frameDocumentId,top:point,left:point,mailList:z.literal(true).optional()}).strict().refine(a=>!a.mailList||a.frameDocumentId===undefined&&a.left===0&&a.top>=0),
 z.object({kind:z.literal('key'),nodeId,frameDocumentId,key:z.enum(['Enter','Tab','Shift+Tab','Space','Backspace','Delete','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Escape'])}).strict(),z.object({kind:z.literal('submit'),nodeId,frameDocumentId}).strict(),
]);
export const chromeOpenSchema=z.object({requestId:uuid,url:url.optional(),query:z.string().trim().min(1).max(8000).optional(),viewport:z.object({width:z.number().int().min(240).max(4096),height:z.number().int().min(240).max(4096)}).strict().optional()}).strict().refine(v=>!(v.url&&v.query),'Only URL or search text is allowed');
export const chromeTabSchema=z.object({tabId:uuid,requestId:uuid}).strict();
export const chromeInteractionReleaseSchema=chromeTabSchema.extend({force:z.boolean().optional()});
export const chromeInteractionOpenSchema=chromeOpenSchema.safeExtend({windowId:uuid.optional()});
export const chromeInteractionCloseWindowSchema=z.object({windowId:uuid,requestId:uuid}).strict();
export const chromeScopeSchema=z.object({tabId:uuid,documentId:uuid,leaseId:uuid}).strict();
export const chromeCommandSchema=chromeScopeSchema.extend({viewId:uuid.optional(),requestId:uuid,seq:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),action:chromeActionSchema}).strict();
export const chromeCommandBatchSchema=z.object({requestId:uuid,commands:z.array(chromeCommandSchema).min(1).max(CHROME_LIMITS.commandBatchSize)}).strict().superRefine((value,context)=>{
 const first=value.commands[0],ids=new Set<string>();if(!first)return;
 if(value.requestId!==first.requestId||value.commands.some((command,index)=>{const invalid=command.tabId!==first.tabId||command.documentId!==first.documentId||command.leaseId!==first.leaseId||command.viewId!==first.viewId||command.seq!==first.seq+index||ids.has(command.requestId);ids.add(command.requestId);return invalid;})||new TextEncoder().encode(JSON.stringify(value)).length>CHROME_LIMITS.commandBatchBytes)context.addIssue({code:'custom',message:'网页操作批次的顺序、范围或大小无效。'});
});
export const chromeCommandRequestSchema=z.union([chromeCommandSchema,chromeCommandBatchSchema]);
export const chromeSnapshotSchema=chromeScopeSchema.extend({format:z.literal('compact-v1').optional(),snapshotId:uuid.optional(),cursor:z.number().int().min(0).max(1000).optional()}).strict();
export const chromeUpdatesSchema=chromeScopeSchema.extend({format:z.literal('compact-v1').optional(),afterRevision:z.number().int().nonnegative(),waitMs:z.number().int().min(0).max(20000).default(20000)}).strict();
export const chromeResourceSchema=chromeScopeSchema.extend({id:uuid,offset:z.number().int().min(0).max(4194304)}).strict();
export const chromeNetworkSchema=chromeScopeSchema.extend({cursor:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),waitMs:z.number().int().min(0).max(20000).default(20000)}).strict();
export const chromeSourceSchema=z.object({source:z.enum(['default','standalone']),requestId:uuid}).strict();
export const CHROME_BROWSER_CONTRACTS=[
 contract('chromeBrowser.websiteFill','POST','/api/browser/chrome/website-fill',{body:fillRequest,mutation:'non-replayable',receiptOwner:'domain'}),
 contract('chromeBrowser.interaction.open','POST','/api/browser/chrome/interactions/open',{body:chromeInteractionOpenSchema,receiptOwner:'domain'}),
 contract('chromeBrowser.interaction.closeWindow','POST','/api/browser/chrome/interactions/close-window',{body:chromeInteractionCloseWindowSchema,receiptOwner:'domain'}),
 contract('chromeBrowser.interaction.release','POST','/api/browser/chrome/interactions/release',{body:chromeInteractionReleaseSchema,receiptOwner:'domain'}),
 contract('chromeBrowser.source','POST','/api/browser/chrome/source',{body:chromeSourceSchema,receiptOwner:'domain'}),
 contract('chromeBrowser.status','GET','/api/browser/chrome/status'),
 contract('chromeBrowser.network','POST','/api/browser/chrome/network',{body:chromeNetworkSchema,mutation:'read',receiptOwner:'none',timeoutMs:30000}),
 ...(['open','close','takeover'] as const).map(operation=>contract('chromeBrowser.'+operation,'POST','/api/browser/chrome/tabs/'+operation,{body:operation==='open'?chromeOpenSchema:chromeTabSchema,receiptOwner:'domain'})),
 contract('chromeBrowser.command','POST','/api/browser/chrome/command',{body:chromeCommandRequestSchema,mutation:'non-replayable',receiptOwner:'domain'}),
 ...([{name:'snapshot',body:chromeSnapshotSchema},{name:'updates',body:chromeUpdatesSchema},{name:'resource',body:chromeResourceSchema}] as const).map(({name,body})=>contract('chromeBrowser.'+name,'POST','/api/browser/chrome/'+name,{body,mutation:'read',receiptOwner:'none',timeoutMs:30000})),
];
