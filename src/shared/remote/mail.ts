import {z} from 'zod';
import {isWebmailPresentation} from '../webmail-presentation.js';
import type {WebmailPart} from '../webmail.js';
import {contract,routeId} from './contracts.js';
import {mailDraftSchema,mailSendSchema} from '../mail-validation.js';
const uuid=z.string().uuid(),idParams=z.object({id:uuid}).strict();
const params=(extra:Record<string,z.ZodType>)=>z.object({id:uuid,...extra}).strict();
const id=routeId;
const refresh=z.enum(['true','false']).optional();
export const mailAccountSchema=z.object({provider:z.enum(['gmail','qq','exmail','outlook','custom']),address:z.string().email().max(254),label:z.string().max(100).optional(),username:z.string().max(320).optional(),imap:z.object({host:z.string().max(253),port:z.number().int().min(1).max(65535),security:z.enum(['tls','starttls'])}).strict().optional(),smtp:z.object({host:z.string().max(253),port:z.number().int().min(1).max(65535),security:z.enum(['tls','starttls'])}).strict().optional(),agentEnabled:z.boolean().optional()}).strict();
export const mailConnectSchema=z.object({requestId:uuid,reconnectAccountId:uuid.optional(),input:mailAccountSchema,password:z.string().min(1).max(4096)}).strict();
export const mailAgentSchema=z.object({enabled:z.boolean()}).strict();
export const mailFlagsSchema=z.object({folderId:id,unread:z.boolean().optional(),flagged:z.boolean().optional()}).strict();
export const mailImportSchema=z.object({folderId:id,messageId:id,threadId:id,requestId:uuid}).strict();
export const mailOAuthStartSchema=z.object({provider:z.enum(['google','microsoft']),setupDesktop:z.literal(true).optional(),reconnectAccountId:uuid.optional()}).strict();
export const mailListQuery=z.object({folderId:id,query:z.string().max(500).optional(),cursor:z.string().max(16000).optional(),limit:z.coerce.number().int().min(1).max(50).optional(),refresh}).strict();
// Accept extracted text only from a client. A provider document, session, HTML or arbitrary
// URL must never be accepted as a source for a host-side network operation.
const webKey=z.string().regex(/^(?:qq|gmail)-[a-z0-9]{1,7}-[a-z0-9]{1,7}$/);
const webHeader={key:webKey,subject:z.string().max(512),from:z.string().max(320),date:z.string().max(128)};
const webRow=z.object({...webHeader,preview:z.string().max(800),unread:z.boolean(),hasAttachments:z.boolean()}).strict();
export const webOpenSchema=z.object({row:webRow}).strict();
const webMessage=z.object({...webHeader,text:z.string().max(100000).regex(/\S/),attachments:z.array(z.string().max(255)).max(64)}).strict();
export const webArchiveSchema=z.object({
 provider:z.enum(['qq','gmail']),address:z.string().email().max(254),
 folder:z.enum(['收件箱','Inbox']),rows:z.array(webRow).max(100),older:z.boolean().optional(),viewedIn:uuid.optional(),
 total:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),message:webMessage.optional(),
}).strict().refine(({provider,rows,message,total,viewedIn,older})=>{
 if(viewedIn&&(!older||rows.length!==1||rows[0].unread||message||total!==undefined))return false;
 if(total!==undefined&&total<rows.length||!rows.length&&total!==0)return false;
 if(rows.some(row=>!row.key.startsWith(provider+'-'))||new Set(rows.map(row=>row.key)).size!==rows.length)return false;
 if(!message)return true;
 return rows.some(row=>row.key===message.key&&row.subject===message.subject&&row.from===message.from);
});
// Only Mini's reader can enrich bodies. Remote writes still accept text only.
export const preparedWebArchiveSchema=webArchiveSchema.safeExtend({
 message:webMessage.extend({rich:z.custom<WebmailPart[]>(isWebmailPresentation).optional()}).optional(),
});
const write={receiptOwner:'domain' as const};
export const MAIL_CONTRACTS=[
 contract('mail.capabilities','GET','/api/mail/capabilities'),
 contract('mail.accounts','GET','/api/mail/accounts'),
 contract('mail.webRoom','GET','/api/mail/web-rooms/:id',{params:idParams,query:z.object({prepared:z.literal('true').optional(),cursor:z.string().regex(/^[a-f0-9]{32}$/).optional()}).strict()}),
 contract('mail.webMessage','GET','/api/mail/web-rooms/:id/messages/:key',{params:params({key:webKey})}),
 contract('mail.webOpen','POST','/api/mail/web-rooms/:id/messages/:key/open',{...write,params:params({key:webKey}),body:webOpenSchema,timeoutMs:30000}),
 contract('mail.webSave','POST','/api/mail/web-rooms',{...write,body:webArchiveSchema,bodyLimit:1024*1024}),
 contract('mail.webRemove','DELETE','/api/mail/web-rooms/:id',{...write,params:idParams,body:z.object({}).strict()}),
 contract('mail.connect','POST','/api/mail/accounts',{...write,body:mailConnectSchema,timeoutMs:60000}),
 contract('mail.remove','DELETE','/api/mail/accounts/:id',{...write,params:idParams,body:z.object({}).strict()}),
 contract('mail.agent','POST','/api/mail/accounts/:id/agent',{...write,params:idParams,body:mailAgentSchema}),
 contract('mail.folders','GET','/api/mail/accounts/:id/folders',{params:idParams,query:z.object({refresh}).strict(),timeoutMs:60000}),
 contract('mail.messages','GET','/api/mail/accounts/:id/messages',{params:idParams,query:mailListQuery,timeoutMs:60000}),
 contract('mail.message','GET','/api/mail/accounts/:id/messages/:messageId',{params:params({messageId:id}),query:z.object({folderId:id,refresh}).strict(),timeoutMs:60000}),
 contract('mail.flags','POST','/api/mail/accounts/:id/messages/:messageId/flags',{...write,params:params({messageId:id}),body:mailFlagsSchema,timeoutMs:60000}),
 contract('mail.attachment','GET','/api/mail/accounts/:id/attachments/:attachmentId',{params:params({attachmentId:id}),query:z.object({folderId:id,messageId:id}).strict(),responseKind:'file',timeoutMs:60000}),
 contract('mail.import','POST','/api/mail/accounts/:id/attachments/:attachmentId/import',{...write,params:params({attachmentId:id}),body:mailImportSchema,timeoutMs:60000}),
 contract('mail.drafts','GET','/api/mail/drafts',{query:z.object({accountId:uuid,offset:z.coerce.number().int().min(0).max(100000).optional(),limit:z.coerce.number().int().min(1).max(50).optional()}).strict()}),
 contract('mail.draft','GET','/api/mail/drafts/:id',{params:idParams}),
 contract('mail.saveDraft','POST','/api/mail/drafts',{...write,body:mailDraftSchema,bodyLimit:300000}),
 contract('mail.preview','POST','/api/mail/drafts/:id/preview',{...write,params:idParams,body:z.object({}).strict()}),
 contract('mail.send','POST','/api/mail/drafts/:id/send',{...write,params:idParams,body:mailSendSchema,timeoutMs:60000}),
 contract('mail.sendReceipt','GET','/api/mail/sends/:requestId',{params:z.object({requestId:uuid}).strict()}),
 contract('mail.sends','GET','/api/mail/sends',{query:z.object({accountId:uuid,offset:z.coerce.number().int().min(0).max(100000).optional(),limit:z.coerce.number().int().min(1).max(50).optional()}).strict()}),
 contract('mail.oauthStart','POST','/api/mail/oauth/start',{...write,body:mailOAuthStartSchema,timeoutMs:120000}),
 contract('mail.oauthStatus','GET','/api/mail/oauth/status',{query:z.object({flowId:uuid}).strict()}),
];
