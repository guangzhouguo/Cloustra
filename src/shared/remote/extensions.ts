import {z} from 'zod';
import {contract,uuidParams,noFields} from './contracts.js';
import {isAbsoluteHostPath} from '../host-files.js';

export const hostPathSchema=z.string().min(1).max(4096).refine(path=>isAbsoluteHostPath(path)&&!/[\u0000-\u001f]/u.test(path));
export const hostFilesQuery=z.object({path:hostPathSchema.optional(),search:z.string().max(200).default(''),offset:z.coerce.number().int().min(0).max(1000000).default(0)}).strict();
export const hostPreviewQuery=z.object({path:hostPathSchema}).strict();
export const hostDownloadQuery=z.object({path:hostPathSchema,revision:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export const desktopModeBody=z.object({mode:z.enum(['work','codex']),revision:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
const model=z.string().trim().min(1).max(150).regex(/^[a-zA-Z0-9._:-]+$/);
export const chatApiKeyBody=z.object({apiKey:z.string().trim().min(1).max(4096),model:model.optional()}).strict();
export const chatSettingsBody=z.object({model,reasoningEffort:z.enum(['low','medium','high','xhigh']).optional()}).strict();
export const nativeSelectionBody=z.discriminatedUnion('kind',[z.object({kind:z.literal('existing'),threadId:z.string().uuid()}).strict(),z.object({kind:z.literal('new-work')}).strict(),z.object({kind:z.literal('new-chat')}).strict()]);
export const chatMessageBody=z.object({requestId:z.string().uuid(),text:z.string().min(1).max(50000).refine(value=>value.trim().length>0)}).strict();
export const EXTENSION_CONTRACTS=[
 contract('host.capabilities','GET','/api/host/capabilities'),
 contract('host.files','GET','/api/host/files',{query:hostFilesQuery}),
 contract('host.preview','GET','/api/host/files/preview',{query:hostPreviewQuery}),
 contract('host.download','GET','/api/host/files/download',{query:hostDownloadQuery,responseKind:'file'}),
 contract('codex.desktopMode','GET','/api/apps/codex/desktop-mode'),
 contract('codex.updateDesktopMode','POST','/api/apps/codex/desktop-mode',{body:desktopModeBody}),
 contract('chatgpt.connection','GET','/api/uw/chatgpt/connection'),
 contract('chatgpt.configureApiKey','POST','/api/uw/chatgpt/connection/api-key',{body:chatApiKeyBody}),
 contract('chatgpt.settings','POST','/api/uw/chatgpt/connection/settings',{body:chatSettingsBody}),
 contract('chatgpt.signIn','POST','/api/uw/chatgpt/connection/sign-in',{body:noFields}),
 contract('chatgpt.disconnect','POST','/api/uw/chatgpt/connection/disconnect',{body:noFields,mutation:'idempotent'}),
 contract('chatgpt.session','GET','/api/uw/chatgpt/sessions/:id',{params:uuidParams}),
 contract('chatgpt.selectNative','POST','/api/uw/chatgpt/sessions/:id/native',{params:uuidParams,body:nativeSelectionBody}),
 contract('chatgpt.send','POST','/api/uw/chatgpt/sessions/:id/messages',{params:uuidParams,body:chatMessageBody,mutation:'receipt',receiptOwner:'domain'}),
 contract('chatgpt.stop','POST','/api/uw/chatgpt/sessions/:id/requests/:requestId/stop',{params:z.object({id:z.string().uuid(),requestId:z.string().uuid()}).strict(),body:noFields,mutation:'idempotent'}),
];
