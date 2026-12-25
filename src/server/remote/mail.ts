import {domainBuilder,json,remoteBytes} from './domain.js';
import {MAIL_CONTRACTS,webOpenSchema,webArchiveSchema,mailAgentSchema,mailConnectSchema,mailFlagsSchema,mailImportSchema,mailListQuery,mailOAuthStartSchema} from '../../shared/remote/mail.js';
import {mailDraftSchema,mailSendSchema} from '../../shared/mail-validation.js';
import {MailError,mailFailure} from '../mail/errors.js';
import type {MailService} from '../mail/service.js';
import type {MailOAuthFlow,MailOAuthProvider,MailOAuthStatus} from '../../shared/mail.js';
import {createHash} from 'node:crypto';
import type {RemoteContext} from './types.js';
interface OAuthPort{
 canSetupGoogle?():boolean;
 setupGoogle?(guard:()=>void,signal:AbortSignal):Promise<void>;
 capabilities?(remote?:boolean):{google:boolean;microsoft:boolean};start(provider:MailOAuthProvider,owner?:string,authorize?:()=>void,expectedAddress?:string):Promise<MailOAuthFlow>;status(id:string,owner?:string):MailOAuthStatus}
const privateHeaders={'Cache-Control':'private, no-store'};
export function createMailHandlers(service?:MailService,oauth?:OAuthPort,flowAuthorization?:(context:RemoteContext)=>()=>void){
 const {register,handlers}=domainBuilder(MAIL_CONTRACTS);
 for(const contract of MAIL_CONTRACTS)register(contract.method,contract.path,async(call,context)=>{
  const guard=()=>{context.assertAuthorized();context.signal.throwIfAborted();};guard();
  try{
   if(!service)throw new MailError('此主机尚未提供邮箱，请更新主机端。',503);
   const {id,messageId,attachmentId}=call.params,q=call.query,remote=context.accessMode!=='local';let result:unknown;
   const oauthOwner=()=>remote?context.accessMode+':'+createHash('sha256').update(context.csrfToken).digest('hex'):'local';
   switch(call.operation){
    case 'mail.capabilities':{const capabilities=await service.capabilities(true);result={...capabilities,...(!remote&&capabilities.available&&oauth?.canSetupGoogle?.()?{canSetupGoogle:true}:{}),oauth:oauth?.capabilities?.(remote)??(remote?{google:false,microsoft:false}:capabilities.oauth),note:'可在当前已授权设备连接邮箱和管理 Agent 授权；凭据仅保存在主机凭据库。Google / Microsoft 登录以当前连接的授权能力为准。'};break;}
    case 'mail.accounts':{
     const accounts=await service.accounts();
     try{result={accounts,webRooms:service.webArchive?.list().map(room=>({
      ...room,prepared:true,...(service.webInbox?.open?{onDemand:true}:{}),syncState:service.webInbox?.state(room),unread:service.webArchive.recentUnread(room.id),
      ...(!remote&&service.webInbox?.diagnostics&&service.webInbox.state(room)==='ready'
       ?{syncCounts:service.webInbox.diagnostics(room.provider)}:{}),
     }))};}
     catch{result={accounts,webArchiveUnavailable:true};}
     break;
    }
    case 'mail.webRoom':result=service.webArchive.read(id,q.cursor,q.prepared==='true');break;
    case 'mail.webMessage':result=service.webArchive.message(id,call.params.key);break;
    case 'mail.webOpen':{
     const {row}=webOpenSchema.parse(call.body);
     if(call.params.key!==row.key)throw new MailError('邮件摘要已变化，请刷新后重试。',409);
     if(!service.webInbox?.open)throw new MailError('此主机尚未提供邮箱，请更新主机端。',503);
     result=await service.webInbox.open(id,row,guard,context.signal);
     guard();break;
    }
    case 'mail.webSave':{
     const input=webArchiveSchema.parse(call.body),room=service.webArchive.save(input);
     if(!input.message&&!input.older&&input.rows.length)service.webInbox?.recheck(room.provider);
     result={...room,prepared:true,...(service.webInbox?.open?{onDemand:true}:{}),syncState:service.webInbox?.state(room)};
     service.mailboxChanged();break;
    }
    case 'mail.webRemove':service.webArchive.remove(id);service.mailboxChanged();result={ok:true};break;
    case 'mail.connect':result=await service.connect(mailConnectSchema.parse(call.body),context.assertAuthorized);break;
    case 'mail.remove':await service.removeAccount(id);result={ok:true};break;
    case 'mail.agent':result=service.setAgent(id,mailAgentSchema.parse(call.body).enabled);break;
    case 'mail.folders':result={items:await service.folders(id,q.refresh==='true')};break;
    case 'mail.messages':{const {refresh,...input}=mailListQuery.parse(q);result=await service.messages(id,input,refresh==='true');break;}
    case 'mail.message':result=await service.message(id,q.folderId,messageId,q.refresh==='true');break;
    case 'mail.flags':{const {folderId,...flags}=mailFlagsSchema.parse(call.body);result=await service.flags(id,folderId,messageId,flags);break;}
    case 'mail.attachment':{const file=await service.attachment(id,q.folderId,q.messageId,attachmentId);guard();return remoteBytes(file.bytes,file.mimeType,{...privateHeaders,'Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file.name)},file.name);}
    case 'mail.import':{const b=mailImportSchema.parse(call.body);result=await service.importAttachment(id,b.folderId,b.messageId,attachmentId,b.threadId,b.requestId);break;}
    case 'mail.drafts':result=service.drafts(q.accountId,q.offset?Number(q.offset):0,q.limit?Number(q.limit):50);break;
    case 'mail.draft':result=service.draft(id);break;
    case 'mail.saveDraft':result=service.saveDraft(mailDraftSchema.parse(call.body));break;
    case 'mail.preview':result=await service.previewSend(id);break;
    case 'mail.send':result=await service.send(id,mailSendSchema.parse(call.body));break;
    case 'mail.sendReceipt':result=service.sendReceipt(call.params.requestId);break;
    case 'mail.sends':result=service.sends(q.accountId,q.offset?Number(q.offset):0,q.limit?Number(q.limit):30);break;
    case 'mail.oauthStart':{
     const {provider,setupDesktop,reconnectAccountId}=mailOAuthStartSchema.parse(call.body);
     if(reconnectAccountId&&provider!=='google')throw new MailError('请重新选择要授权的邮箱。',400);
     const target=reconnectAccountId?service.assertReconnect(reconnectAccountId,'gmail'):undefined;
     if(setupDesktop){
      if(remote||provider!=='google'||!oauth?.canSetupGoogle?.()||!oauth.setupGoogle)throw new MailError('只能在本机开发版首次配置 Google 登录。',403);
      await oauth.setupGoogle(guard,context.signal);
      guard();
     }
     if(remote&&!oauth?.capabilities?.(true)[provider])throw new MailError('当前连接的 OAuth 登录尚未配置，请由维护者登记 HTTPS 回调和客户端。',403);
     if(!oauth)throw new MailError('本机 OAuth 尚未配置。',503);
     const authorize=flowAuthorization?.(context)??context.assertAuthorized;
     // Recheck the original account at callback time. A removed or replaced
     // mailbox must not be recreated by an old sign-in window.
     result=target?await oauth.start(provider,oauthOwner(),()=>{
      authorize();
      service.assertReconnect(target.id,'gmail',target.revision);
     },target.address):await oauth.start(provider,oauthOwner(),authorize);
     break;
    }
    case 'mail.oauthStatus':if(remote&&!Object.values(oauth?.capabilities?.(true)??{}).some(Boolean))throw new MailError('当前连接的 OAuth 登录尚未配置。',403);if(!oauth)throw new MailError('本机 OAuth 尚未配置。',503);result=oauth.status(q.flowId,oauthOwner());break;
   }
   guard();return json(result,200,privateHeaders);
  }catch(error){guard();const failure=mailFailure(error);return json({error:failure.error},failure.status,privateHeaders);}
 });return handlers;
}
