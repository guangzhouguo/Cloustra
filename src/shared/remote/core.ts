import {pagesQuery} from './collection.js';
import {uploadDiagnosticSchema} from '../upload-diagnostic.js';
import {z} from 'zod';
import {contract,idParams,routeId,uuidParams} from './contracts.js';
import {modelIdSchema} from '../model-service.js';
export const modelSchema=modelIdSchema;
export const readableApplication=z.enum(['butler','chatgpt','codex','zcode']);
export const appParams=z.object({app:readableApplication}).strict();
export const appSessionParams=z.object({app:readableApplication,id:routeId}).strict();
export const sessionsQuery=z.object({search:z.string().max(200).optional(),offset:z.coerce.number().int().min(0).max(100000).default(0),limit:z.coerce.number().int().min(1).max(200).default(30),archived:z.enum(['true','false','all']).optional()});
export const sessionQuery=z.object({limit:z.coerce.number().int().min(1).max(200).optional()});
export const legacySessionsQuery=z.object({search:z.string().max(200).optional(),offset:z.coerce.number().int().min(0).max(100000).default(0),limit:z.coerce.number().int().min(1).max(200).default(60),archived:z.enum(['true','false']).optional()});
export const contextBody=z.object({sessionId:z.string().min(1).max(200)});
export const settingsBody=z.object({model:modelSchema});
export const chatBody=z.object({requestId:z.string().min(8).max(100),text:z.string().trim().min(1).max(50000),model:modelSchema,attachmentIds:z.array(z.string().uuid()).max(10).optional()});
/** HTTP header metadata is translated by the trusted adapter, never forwarded. */
export const uploadQuery=z.object({name:z.string().max(4096).optional(),mime:z.string().max(100).optional(),uploadId:z.string().uuid().optional(),threadId:z.string().uuid().optional()}).strict();
const imageVariant = z.object({quality:z.literal('thumbnail').optional()}).strict();
export const copilotAudioBody=z.object({audio:z.string().min(60).max(426728)}).strict();
export const CORE_CONTRACTS=[
 contract('core.accountPortal','GET','/api/account-portal'),
 contract('core.copilotTranscribe','POST','/api/copilot/transcribe',{body:copilotAudioBody,mutation:'read',bodyLimit:430000,timeoutMs:40000}),
 contract('core.uploadDiagnostic','POST','/api/upload-diagnostics',{body:uploadDiagnosticSchema,bodyLimit:4096,receiptOwner:'none'}),
 contract('core.mutationReceipt','GET','/api/mutation-receipts/:id',{params:uuidParams}),
 contract('core.messages','GET','/api/messages',{query:z.object({before:z.string().uuid().optional()}).strict()}),
 contract('core.messageText','GET','/api/messages/:id/text',{params:uuidParams,responseKind:'file'}),
 contract('core.developerStatus','GET','/api/developer/status'),
 contract('core.health','GET','/api/health'),contract('core.bootstrap','GET','/api/bootstrap',{query:pagesQuery}),contract('core.system','GET','/api/system'),contract('core.apps','GET','/api/apps'),
 contract('core.sessions','GET','/api/apps/:app/sessions',{params:appParams,query:sessionsQuery}),
 contract('core.session','GET','/api/apps/:app/sessions/:id',{params:appSessionParams,query:sessionQuery}),
 contract('core.legacySessions','GET','/api/sessions',{query:legacySessionsQuery}),contract('core.legacySession','GET','/api/sessions/:id',{params:idParams}),
 contract('core.appContext','POST','/api/apps/:app/context',{params:appParams,body:contextBody,mutation:'read'}),
 contract('core.context','POST','/api/context',{body:contextBody,mutation:'read'}),contract('core.chat','POST','/api/chat',{body:chatBody,mutation:'receipt',receiptOwner:'domain'}),
 contract('core.stopTask','POST','/api/tasks/:id/stop',{params:idParams,body:z.unknown(),mutation:'idempotent'}),contract('core.settings','POST','/api/settings',{body:settingsBody,mutation:'idempotent'}),
 contract('core.attachment','GET','/api/attachments/:id',{params:idParams,query:imageVariant,responseKind:'file'}),contract('core.sessionImage','GET','/api/session-images/:id',{params:idParams,query:imageVariant,responseKind:'file'}),
];
/** Registered destinations for staged upload finalizers, not short JSON calls. */
export const CORE_UPLOAD_CONTRACTS=[
 contract('core.uploadAttachment','POST','/api/attachments',{query:uploadQuery,bodyKind:'binary',bodyLimit:100*1024*1024,mutation:'receipt',receiptOwner:'domain'}),
 contract('core.uploadCodexImage','POST','/api/codex-images',{query:uploadQuery,bodyKind:'binary',bodyLimit:20*1024*1024,mutation:'receipt',receiptOwner:'domain'}),
];
