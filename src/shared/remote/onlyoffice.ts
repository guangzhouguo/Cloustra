import {z} from 'zod';
import {contract} from './contracts.js';
import {CHROME_RENDER_LIMITS} from '../chrome-render.js';
import {chromeRenderFrameSchema,chromeRenderInputSchema,chromeRenderNextSchema,chromeRenderPauseSchema,chromeRenderPresentedSchema} from './chrome-render.js';

const uuid=z.string().uuid();
const sessionParams=z.object({sessionId:uuid}).strict();
export const openOnlyOffice=z.object({
  requestId:uuid,threadId:uuid,documentId:uuid,revision:z.number().int().nonnegative().optional(),
  relayOrigin:z.string().max(64).regex(/^http:\/\/[a-f0-9]{32}\.localhost:[1-9]\d{0,4}$/).optional(),
}).strict();

const viewPath='/api/onlyoffice/sessions/:sessionId/view/';
export const officeViewStart=z.object({
  requestId:uuid,
  width:z.number().int().min(CHROME_RENDER_LIMITS.minSide).max(CHROME_RENDER_LIMITS.maxWidth),
  height:z.number().int().min(CHROME_RENDER_LIMITS.minSide).max(CHROME_RENDER_LIMITS.maxHeight),
}).strict();
export const officeViewClose=z.object({requestId:uuid}).strict();
// A document surface accepts editor input only. It has no address bar or navigation commands.
export const officeViewInput=chromeRenderInputSchema.refine(value=>{
  const commands='commands' in value?value.commands:[value];
  return commands.every(({action})=>!['navigate','back','forward','reload'].includes(action.kind));
},'文档编辑窗口不支持网页导航。');

export const ONLYOFFICE_CONTRACTS=[
  contract('onlyoffice.availability','GET','/api/onlyoffice/status',{}),
  contract('onlyoffice.open','POST','/api/onlyoffice/sessions',{body:openOnlyOffice,bodyLimit:2048,mutation:'idempotent',receiptOwner:'domain'}),
  contract('onlyoffice.status','GET','/api/onlyoffice/sessions/:sessionId',{params:sessionParams}),
  contract('onlyoffice.recovery','GET','/api/onlyoffice/sessions/:sessionId/recovery',{params:sessionParams,responseKind:'file'}),
  contract('onlyoffice.view.start','POST',viewPath+'start',{params:sessionParams,body:officeViewStart,bodyLimit:1024,mutation:'idempotent',receiptOwner:'domain',timeoutMs:90000}),
  contract('onlyoffice.view.state','GET',viewPath+'state',{params:sessionParams}),
  contract('onlyoffice.view.next','POST',viewPath+'next',{params:sessionParams,body:chromeRenderNextSchema,bodyLimit:2048,mutation:'read',receiptOwner:'none'}),
  contract('onlyoffice.view.frame','POST',viewPath+'frame',{params:sessionParams,body:chromeRenderFrameSchema,bodyLimit:2048,mutation:'read',receiptOwner:'none'}),
  contract('onlyoffice.view.presented','POST',viewPath+'presented',{params:sessionParams,body:chromeRenderPresentedSchema,bodyLimit:2048,mutation:'idempotent',receiptOwner:'none'}),
  contract('onlyoffice.view.input','POST',viewPath+'input',{params:sessionParams,body:officeViewInput,bodyLimit:65536,mutation:'non-replayable',receiptOwner:'domain'}),
  contract('onlyoffice.view.pause','POST',viewPath+'pause',{params:sessionParams,body:chromeRenderPauseSchema,bodyLimit:2048,mutation:'idempotent',receiptOwner:'domain'}),
  contract('onlyoffice.view.close','POST',viewPath+'close',{params:sessionParams,body:officeViewClose,bodyLimit:1024,mutation:'idempotent',receiptOwner:'domain'}),
];
