import {nativeChromeRenderActionSchema} from './remote/chrome-render.js';
import {z} from 'zod';
import {fillRequest} from './website-fill.js';
import {dailyMediaNativeSchema} from './daily-chrome-media.js';
import {chromeActionSchema} from './remote/chrome-browser.js';

export const DAILY_CHROME_VERSION='daily-chrome/1' as const;
export const DAILY_CHROME_LIMITS={chunkBytes:65536,nativeMessageBytes:262144,pendingRequests:64,sources:50,requestMs:15000} as const;
const uuid=z.string().uuid(),short=z.string().min(1).max(256);
const url=z.string().max(4096).refine(value=>{try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password;}catch{return false;}},'A public web URL is required');
const pageUrl=z.union([url,z.literal('about:blank')]);
export const dailyChromeChunkSchema=z.string().max(87384).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/).refine(value=>value.length/4*3-(value.endsWith('==')?2:value.endsWith('=')?1:0)<=65536,'Resource chunk limit');
/** Desktop-owned commands only. Remote clients receive typed webpage operations,
 * never this protocol transport; attaching an unrelated target is not admitted. */
export const DAILY_CHROME_CDP_METHODS=[
 'Runtime.enable','Runtime.evaluate','Runtime.callFunctionOn','Runtime.addBinding','Runtime.removeBinding','Runtime.releaseObject','Runtime.releaseObjectGroup','Runtime.getProperties',
 'Page.enable','Page.addScriptToEvaluateOnNewDocument','Page.removeScriptToEvaluateOnNewDocument','Page.getResourceTree','Page.getResourceContent','Page.getLayoutMetrics','Page.getNavigationHistory','Page.navigateToHistoryEntry','Page.captureScreenshot','Page.startScreencast','Page.stopScreencast','Page.screencastFrameAck',
 'Network.enable','Network.getResponseBody','Network.streamResourceContent',
 'DOM.getDocument','DOM.resolveNode','DOM.getBoxModel','DOM.scrollIntoViewIfNeeded','DOM.describeNode','DOM.querySelector','DOM.querySelectorAll','DOM.getNodeForLocation','DOM.requestNode',
 'Input.dispatchMouseEvent','Input.dispatchKeyEvent','Input.insertText','Input.dispatchTouchEvent','CSS.enable','CSS.getComputedStyleForNode','Emulation.setFocusEmulationEnabled',
] as const;
export const dailyChromeCommandSchema=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('websiteFill'),nativeDocumentId:uuid,input:fillRequest}).strict(),
 z.object({kind:z.literal('renderFeedback'),documentId:uuid,leaseId:short,seq:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),action:nativeChromeRenderActionSchema.refine(a=>!['navigate','back','forward','reload','viewport'].includes(a.kind))}).strict(),
 z.object({kind:z.literal('media'),documentId:uuid,action:dailyMediaNativeSchema}).strict(),
 z.object({kind:z.literal('open'),url:url.optional(),viewport:z.object({width:z.number().int().min(240).max(4096),height:z.number().int().min(240).max(4096)}).strict().optional()}).strict(),
 z.object({kind:z.literal('navigate'),url}).strict(),
 z.object({kind:z.literal('search'),query:z.string().min(1).max(8000)}).strict(),
 z.object({kind:z.literal('feedback'),documentId:uuid,leaseId:short,seq:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),action:chromeActionSchema.refine(a=>a.kind==='scroll'?a.mailList===true:['drag','click','edit','select','toggle','key','submit','loadMore'].includes(a.kind))}).strict(),
 ...(['back','forward','reload','close','release','resync'] as const).map(kind=>z.object({kind:z.literal(kind)}).strict()),
 z.object({kind:z.literal('protocol'),method:z.enum(DAILY_CHROME_CDP_METHODS),params:z.record(z.string(),z.unknown()).default({})}).strict(),
]);
export const dailyChromeEventSchema=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('source.frame'),documentId:uuid,frameDocumentId:uuid,event:z.enum(['initial','delta','styles','closed']),data:z.string().max(4194304)}).strict(),
 z.object({kind:z.literal('source.child'),childId:uuid,actionId:uuid,documentId:uuid,proven:z.boolean()}).strict(),
 z.object({kind:z.literal('source.childClosed'),childId:uuid}).strict(),
 z.object({kind:z.literal('source.closed')}).strict(),
 z.object({kind:z.literal('source.navigation'),documentId:uuid,url:pageUrl}).strict(),
 z.object({kind:z.literal('source.metadata'),url:pageUrl,title:z.string().max(4096),loading:z.boolean(),viewport:z.object({width:z.number().positive().max(4096),height:z.number().positive().max(4096)}).strict().optional()}).strict(),
 z.object({kind:z.literal('source.initial'),documentId:uuid,data:z.string().max(16777216)}).strict(),
 z.object({kind:z.literal('source.delta'),documentId:uuid,data:z.string().max(16777216)}).strict(),
 z.object({kind:z.literal('source.error'),message:z.string().max(2048)}).strict(),
 z.object({kind:z.literal('source.styles'),documentId:uuid,manifest:z.literal(true).optional(),styles:z.array(z.object({id:short,url:pageUrl,text:z.string().max(1048576),href:url.optional(),media:z.string().max(2048).optional(),disabled:z.boolean().optional()}).strict()).max(128)}).strict(),
 z.object({kind:z.literal('protocol'),method:short,params:z.record(z.string(),z.unknown())}).strict(),
 z.object({kind:z.literal('network.response'),requestId:short,url,mime:z.string().max(256),status:z.number().int().min(100).max(599),resourceType:z.string().max(64).optional(),fromCache:z.boolean().optional(),contentRange:z.string().max(128).optional(),contentLength:z.number().int().nonnegative().optional(),streaming:z.boolean().optional(),charset:z.string().max(80).optional(),mainDocument:z.boolean().optional(),loaderId:short.optional()}).strict(),
 z.object({kind:z.literal('network.chunk'),requestId:short,data:dailyChromeChunkSchema}).strict(),
 z.object({kind:z.literal('network.end'),requestId:short}).strict(),
 z.object({kind:z.literal('network.failed'),requestId:short,message:z.string().max(2048)}).strict(),
]);
const common={version:z.literal(DAILY_CHROME_VERSION),epoch:uuid};
export const dailyChromeMessageSchema=z.discriminatedUnion('type',[
 z.object({...common,type:z.literal('hello'),extensionId:z.string().regex(/^[a-p]{32}$/),chromeVersion:z.string().min(1).max(128),capabilities:z.object({networkStream:z.boolean(),feedbackProtocol:z.literal(1).optional(),renderProtocol:z.union([z.literal(1),z.literal(2)]).optional(),styleProtocol:z.literal(1).optional(),media:z.array(z.enum(['mp4','mse','rtc'])).max(3).optional()}).strict(),sources:z.array(uuid).max(DAILY_CHROME_LIMITS.sources)}).strict(),
 z.object({...common,type:z.literal('request'),sourceId:uuid,requestId:uuid,command:dailyChromeCommandSchema}).strict(),
 z.object({...common,type:z.literal('response'),sourceId:uuid,requestId:uuid,ok:z.boolean(),value:z.unknown().optional(),error:z.object({code:short,message:z.string().max(2048)}).strict().optional()}).strict(),
 z.object({...common,type:z.literal('event'),sourceId:uuid,event:dailyChromeEventSchema}).strict(),
]);
export type DailyChromeCommand=z.infer<typeof dailyChromeCommandSchema>;
export type DailyChromeEvent=z.infer<typeof dailyChromeEventSchema>;
export type DailyChromeMessage=z.infer<typeof dailyChromeMessageSchema>;
export type DailyChromeHello=Extract<DailyChromeMessage,{type:'hello'}>;
export const dailyChromeFragmentSchema=z.object({...common,type:z.literal('fragment'),sourceId:uuid,transferId:uuid,part:z.number().int().min(0).max(255),total:z.number().int().min(1).max(256),data:dailyChromeChunkSchema}).strict();
export const dailyChromePacketSchema=z.union([dailyChromeMessageSchema,dailyChromeFragmentSchema]);
export type DailyChromePacket=z.infer<typeof dailyChromePacketSchema>;
