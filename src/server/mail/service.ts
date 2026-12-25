import {createHash,randomUUID} from 'node:crypto';
import {basename,join} from 'node:path';
import type {MailAccountInput,MailAccountSummary,MailCapabilities,MailDraft,MailDraftInput,MailListInput,MailMessage,MailMessagePage,MailOAuthProvider,MailSendPreview,MailSendReceipt} from '../../shared/mail.js';
import type {MailAttachment,MailConnection,MailSecret,MailSecretVault,MailTransport,StoredMailAccount} from './types.js';
import {WebArchive} from './web-archive.js';
import type {WebmailBody,WebmailProvider,WebmailRow} from '../../shared/webmail.js';
import {MailStore} from './store.js';
import {INBOX_PAGE_SIZE,ProtocolInbox} from './protocol-inbox.js';
import {MAIL_PROVIDERS,mailAccountSettings} from './providers.js';
import {createMailTransport} from './transports.js';
import {normalizeGmailAppPassword} from '../../shared/mail.js';
import {MailError} from './errors.js';
import {MailGrantRejected} from './oauth.js';
import {mailSendSchema,validateDraft,validateRecipients} from '../../shared/mail-validation.js';

interface OAuthCredentials {credentials(account:StoredMailAccount):Promise<MailSecret>;capabilities():{google:boolean;microsoft:boolean};close():void|Promise<void>}
export interface MailServiceOptions {
 dataDir:string;vault:MailSecretVault;transport?:MailTransport;oauth?:OAuthCredentials;
 resolveAttachment?:(id:string)=>Promise<MailAttachment>;
 importAttachment?:(threadId:string,attachment:MailAttachment,requestId:string)=>Promise<unknown>;
}
const CACHE_FRESHNESS_MS=30_000;
const HOST_TAIL_PREFIX='inbox-tail:';
const isCacheFresh=(savedAt:string)=>{
 const age=Date.now()-Date.parse(savedAt);
 return Number.isFinite(age)&&age>=0&&age<CACHE_FRESHNESS_MS;
};
const publicAccount=({credentialId:_,...account}:StoredMailAccount):MailAccountSummary=>account;
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const safeName=(name:string)=>basename(name.replace(/\\/g,'/')).replace(/[\r\n\0]/g,'').slice(0,240)||'attachment';
export type WebInboxState='checking'|'ready'|'login'|'offline'|'mismatch';
export class MailService {
 readonly webArchive:WebArchive;
 webInbox?:{
  open?:(id:string,row:WebmailRow,guard:()=>void,signal:AbortSignal)=>Promise<WebmailBody>;
  state:(room:{provider:WebmailProvider;id:string})=>WebInboxState;
  recheck:(provider:WebmailProvider)=>void;
  diagnostics?:(provider:WebmailProvider)=>import('./web-inbox-sync.js').WebInboxDiagnostics;
 };
 private store:MailStore;
 private transport:MailTransport;
 private inbox?:ProtocolInbox;
 private notifyMail?:()=>void;
 mailboxChanged(){if(!this.closed)this.notifyMail?.();}
 startInboxSync(onChange:()=>void){
  if(this.closed||this.inbox)return;
  this.notifyMail=onChange;
  this.inbox=new ProtocolInbox(this.store,this.transport,a=>this.connection(a,true),work=>this.track(work),onChange);
  for(const account of this.store.accounts())this.inbox.start(account);
 }
 private connecting=new Map<string,Promise<MailAccountSummary>>();
 private cacheEpoch=new Map<string,{generation:number;mutations:number}>();
 private closed=false;
 private active=new Set<Promise<unknown>>();
 private closing?:Promise<void>;
 constructor(private options:MailServiceOptions){this.store=new MailStore(join(options.dataDir,'mail'));this.webArchive=new WebArchive(join(options.dataDir,'mail'));this.transport=options.transport??createMailTransport();}
 setOAuth(oauth:OAuthCredentials){this.options.oauth=oauth;}
 private track<T>(work:()=>Promise<T>):Promise<T>{
  if(this.closed)return Promise.reject(new MailError('邮箱服务已关闭。',503));
  const promise=Promise.resolve().then(work);this.active.add(promise);void promise.finally(()=>this.active.delete(promise)).catch(()=>{});return promise;
 }
 async capabilities(canConfigure:boolean):Promise<MailCapabilities>{return {available:await this.options.vault.available(),canConfigure,providers:MAIL_PROVIDERS,oauth:this.options.oauth?.capabilities()??{google:false,microsoft:false},note:canConfigure?'所选主机自动接收新邮件，优先从主机邮件库读取。':'请先在主机端连接邮箱，已连接账号可在此阅读、起草和确认发送。'};}
 async accounts(){
  return this.store.accounts().map(a=>{
   const snapshot=this.inbox&&this.store.inbox(a);
   const unread=snapshot?.folders.find(f=>f.id===snapshot.folderId)?.unread;
   const sync=this.inbox?.status(a.id);
   return {...publicAccount(a),...(sync?.state==='needs-login'?{status:'needs-login' as const,lastError:sync.message}:sync?{sync}:{}),...(snapshot?{inboxSummary:{
    folderId:snapshot.folderId,indexRevision:digest([snapshot.folderId,snapshot.folders,snapshot.page.items,snapshot.page.cursor]),
    unread:unread??snapshot.page.items.filter(m=>m.unread).length,
    ...this.store.inboxBodyProgress(a,snapshot,INBOX_PAGE_SIZE),
    ...(unread===undefined?{recent:snapshot.page.items.length}:{}),syncedAt:snapshot.page.syncedAt,
   }}:{})};
  });
 }
 assertReconnect(id:string,provider:'qq'|'gmail',revision?:number){
  const account=this.store.assertAccount(id,revision);
  if(account.provider!==provider||account.status!=='needs-login')throw new MailError('此邮箱无需重新授权，或账号已变化。',409);
  return publicAccount(account);
 }
 connect(input:{requestId:string;input:MailAccountInput;password:string;reconnectAccountId?:string},authorize:()=>void=()=>{}):Promise<MailAccountSummary>{
  authorize();
  const settings=mailAccountSettings(input.input);
  if(!/^[\w-]{36}$/.test(input.requestId)||typeof input.password!=='string'||!input.password||input.password.length>4096||/[\r\n\0]/.test(input.password))throw new MailError('邮箱密码或授权码格式无效。');
  if(settings.provider==='outlook')throw new MailError('Outlook / Microsoft 365 请使用 Microsoft 授权登录。');
  const password=settings.provider==='gmail'?normalizeGmailAppPassword(input.password):input.password;
  if(password===null)throw new MailError('请输入 Google 生成的 16 位应用专用密码。');
  return this.connectOnce(settings,{password},authorize,input.reconnectAccountId);
 }
 async connectOAuth(provider:MailOAuthProvider,address:string,secret:MailSecret,authorize:()=>void=()=>{},expectedAddress?:string){
  authorize();
  const settings=mailAccountSettings({provider:provider==='google'?'gmail':'outlook',address});
  let reconnectId:string|undefined;
  if(expectedAddress!==undefined){
   if(provider!=='google'||expectedAddress.toLowerCase()!==settings.address.toLowerCase())throw new MailError('授权邮箱不一致。',409);
   reconnectId=this.store.findAccount('gmail',expectedAddress)?.id;
   if(!reconnectId)throw new MailError('邮箱连接不存在。',404);
  }
  return this.connectOnce(settings,secret,authorize,reconnectId);
 }
 private connectOnce(settings:ReturnType<typeof mailAccountSettings>,secret:MailSecret,authorize:()=>void,reconnectId?:string){
  const key=settings.provider+':'+settings.address.toLowerCase();
  // Never share the result of a different caller's authorization or verification.
  if(this.connecting.has(key))return Promise.reject(new MailError('正在连接此邮箱，请稍后重试。',409));
  const work=this.createAccount(settings,secret,authorize,reconnectId);
  this.connecting.set(key,work);
  void work.finally(()=>{this.connecting.delete(key);}).catch(()=>{});return work;
 }
 private async createAccount(settings:ReturnType<typeof mailAccountSettings>,secret:MailSecret,authorize:()=>void,reconnectId?:string){
  if(this.closed)throw new MailError('邮箱服务已关闭。',503);
  authorize();
  const existing=this.store.findAccount(settings.provider,settings.address);
  if(reconnectId===undefined){
   if(existing)throw new MailError(existing.status==='needs-login'?'请在原邮箱账号中重新授权。':'此邮箱已连接。',409);
  }else{
   if(!existing||existing.id!==reconnectId||(settings.provider!=='qq'&&settings.provider!=='gmail')||settings.username.toLowerCase()!==existing.username.toLowerCase())
    throw new MailError('授权邮箱不一致。',409);
   this.assertReconnect(existing.id,settings.provider,existing.revision);
   // Only reuse a provider mailbox. Never submit a replacement password or
   // Google grant to a server override saved by an earlier connection.
   const preset=mailAccountSettings({provider:settings.provider,address:existing.address});
   if(existing.username.toLowerCase()!==existing.address.toLowerCase()||[existing,settings].some(a=>
     (['imap','smtp'] as const).some(key=>a[key].host!==preset[key].host||a[key].port!==preset[key].port||a[key].security!==preset[key].security)))
    throw new MailError('邮箱服务器设置与服务商不一致，无法原位重新授权。',409);
  }
  const now=new Date().toISOString();
  let account:StoredMailAccount={...settings,...existing,id:existing?.id??randomUUID(),credentialId:randomUUID(),revision:(existing?.revision??0)+1,authMethod:secret.oauth?'oauth2':'password',status:'ready',createdAt:existing?.createdAt??now,updatedAt:now};
  delete account.lastError;
  const check=()=>{
   if(this.closed)throw new MailError('邮箱服务已关闭。',503);
   authorize();
   if(existing){
    this.store.assertAccount(existing.id,existing.revision);
    if(this.cacheState(existing.id).mutations)throw new MailError('邮箱内容正在更新，请稍后重试。',409);
   }
  };
  await this.transport.verify({account,secret});
  check();
  // Stage separately so a failed verification, revocation or removal cannot
  // damage the existing credential or require rolling back a keychain write.
  try{
   await this.options.vault.put(account.credentialId,secret);
   check();
   if(existing)account=this.store.reconnect(existing,account.credentialId,account.authMethod);
   else this.store.putAccount(account);
  }catch(error){await this.options.vault.remove(account.credentialId).catch(()=>{});throw error;}
  if(existing)this.inbox?.stop(existing.id);
  this.inbox?.start(account);
  this.mailboxChanged();
  if(existing)await this.options.vault.remove(existing.credentialId).catch(()=>{});
  return publicAccount(account);
 }
 setAgent(id:string,enabled:boolean){
  const account=this.store.setAgent(id,enabled);
  this.inbox?.stop(id);
  if(!this.cacheState(id).mutations)this.inbox?.start(account);
  return publicAccount(account);
 }
 assertAgent(id:string){const account=this.store.assertAccount(id);if(!account.agentEnabled)throw new MailError('此邮箱尚未授权 Agent 访问。',403);return publicAccount(account);}
 removeAccount(id:string){return this.track(async()=>{const account=this.store.account(id);if(!account)throw new MailError('邮箱连接不存在。',404);if(!this.store.isRemoving(id))this.store.markRemoving(id);this.inbox?.stop(id);await this.options.vault.remove(account.credentialId);this.store.removeAccount(id);this.mailboxChanged();});}
 private async connection(account:StoredMailAccount,observer=false):Promise<MailConnection>{
  const check=()=>{
   const current=this.store.assertAccount(account.id,account.revision);
   if(current.status!=='ready'&&!(observer&&account.authMethod==='oauth2'&&this.options.oauth))throw new MailGrantRejected();
  };
  check();
  try{
   const secret=await (this.options.oauth?this.options.oauth.credentials(account):this.options.vault.get(account.credentialId));
   check();return {account,secret};
  }catch(error){
   if(!observer&&error instanceof MailGrantRejected&&account.provider==='gmail'&&this.store.assertAccount(account.id,account.revision).status==='ready'){
    this.store.setLoginStatus(account,error.message);
    this.inbox?.stop(account.id);
    this.mailboxChanged();
   }
   throw error;
  }
 }
 private cacheState(id:string){let state=this.cacheEpoch.get(id);if(!state){state={generation:0,mutations:0};this.cacheEpoch.set(id,state);}return state;}
 private assertCacheRead(id:string,generation:number){const state=this.cacheState(id);if(state.mutations||state.generation!==generation)throw new MailError('邮箱内容正在更新，请重新读取。',409);}
 private beginMutation(id:string){
  const state=this.cacheState(id);state.generation++;state.mutations++;
  this.inbox?.stop(id);
  this.store.clearCache(id);
  return()=>{
   state.generation++;state.mutations--;this.store.clearCache(id);
   if(this.inbox&&!this.closed&&!state.mutations&&!this.store.isRemoving(id)){
    const account=this.store.account(id);
    if(account)this.inbox.start(account);
   }
  };
 }
 private read<T>(id:string,key:string,refresh:boolean,fetch:(c:MailConnection)=>Promise<T>,local?:(account:StoredMailAccount)=>T|undefined,save?:(account:StoredMailAccount,value:T)=>void,waiting?:()=>Promise<void>|undefined):Promise<T>{return this.track(async()=>{
  const account=this.store.assertAccount(id),cacheKey=account.revision+':'+key,generation=this.cacheState(id).generation;this.assertCacheRead(id,generation);
  if(!refresh&&this.inbox&&local){
   const saved=local(account);
   if(saved!==undefined)return saved;
   // An arrival can be opened between the index commit and the body commit.
   // Re-read SQLite after the existing transfer, preserving revision checks.
   const pending=key==='folders'?this.inbox.initial(id):waiting?.();
   if(pending){
    await pending.catch(()=>{});
    this.store.assertAccount(id,account.revision);this.assertCacheRead(id,generation);
    const initial=local(account);
    if(initial!==undefined)return initial;
   }
  }
  if(!refresh){const cached=this.store.cache<T>(id,cacheKey);if(cached&&isCacheFresh(cached.savedAt))return cached.value;}
  const result=await fetch(await this.connection(account));this.store.assertAccount(id,account.revision);this.assertCacheRead(id,generation);this.store.putCache(id,cacheKey,result);if(this.inbox)save?.(account,result);return result;
 });}
 folders(id:string,refresh=false){return this.read(id,'folders',refresh,c=>this.transport.folders(c),a=>this.store.inbox(a)?.folders);}
 messages(id:string,input:MailListInput,refresh=false):Promise<MailMessagePage>{return this.track(async()=>{
  if(input.limit===undefined)input={...input,limit:INBOX_PAGE_SIZE};
  const account=this.store.assertAccount(id),key=account.revision+':list:'+digest(input),generation=this.cacheState(id).generation;this.assertCacheRead(id,generation);
  const tail=input.cursor?.startsWith(HOST_TAIL_PREFIX);
  const first=!input.cursor&&!input.query&&(input.limit===INBOX_PAGE_SIZE||input.limit===30);
  let snapshot=this.inbox&&(first||tail)?this.store.inbox(account):undefined;
  if(this.inbox&&first&&!refresh&&!snapshot){
   await this.inbox.initial(id);
   this.store.assertAccount(id,account.revision);this.assertCacheRead(id,generation);
   snapshot=this.store.inbox(account);
  }
  if(snapshot?.folderId===input.folderId&&!input.query&&(!refresh||tail)){
   const page=snapshot.page;
   // Older hosts stored up to 30 rows. Their provider cursor follows row 30,
   // so expose the excess through a snapshot-bound cursor before using it.
   if(input.limit===INBOX_PAGE_SIZE&&page.items.length>INBOX_PAGE_SIZE){
    const cursor=HOST_TAIL_PREFIX+digest([id,account.revision,input.folderId,page.items.map(m=>m.id),page.cursor]);
    if(!tail)return {...page,items:page.items.slice(0,INBOX_PAGE_SIZE),cursor,source:'cache',hostStored:true};
    if(input.cursor===cursor)return {...page,items:page.items.slice(INBOX_PAGE_SIZE),source:'cache',hostStored:true};
   }else if(first)return {...page,source:'cache',hostStored:true};
  }
  if(tail)throw new MailError('邮件目录已变化，请刷新后重试。',409);
  if(!refresh){const cached=this.store.cache<MailMessagePage>(id,key);if(cached&&isCacheFresh(cached.savedAt))return {...cached.value,source:'cache',syncedAt:cached.savedAt};}
  const result=await this.transport.messages(await this.connection(account),input);this.store.assertAccount(id,account.revision);this.assertCacheRead(id,generation);this.store.putCache(id,key,result);
  if(input.limit===INBOX_PAGE_SIZE&&snapshot?.folderId===input.folderId&&this.store.inbox(account)?.page.syncedAt===snapshot.page.syncedAt)
   this.store.putInbox(account,{...snapshot,page:result});
  return result;
 });}
 message(id:string,folderId:string,messageId:string,refresh=false):Promise<MailMessage>{
  return this.read(id,'message:'+digest([folderId,messageId]),refresh,c=>this.transport.message(c,folderId,messageId),
   a=>this.store.inboxBody(a,folderId,messageId),(a,m)=>{if(this.store.putInboxBody(a,m))this.inbox?.bodySaved(a.id);},
   ()=>this.inbox?.fetching(id,folderId,messageId));
 }
 flags(id:string,folderId:string,messageId:string,flags:{unread?:boolean;flagged?:boolean}){return this.track(async()=>{const a=this.store.assertAccount(id),finish=this.beginMutation(id);try{await this.transport.flags(await this.connection(a),folderId,messageId,flags);this.store.assertAccount(id,a.revision);
  const inbox=this.inbox&&this.store.inbox(a);
  if(inbox?.folderId===folderId){
   const row=inbox.page.items.find(item=>item.id===messageId);
   if(row){
    const folder=inbox.folders.find(f=>f.id===folderId);
    if(folder?.unread!==undefined&&flags.unread!==undefined&&flags.unread!==row.unread)
     folder.unread=Math.max(0,folder.unread+(flags.unread?1:-1));
    Object.assign(row,flags);
    this.store.putInbox(a,inbox);
   }
  }
  return {ok:true};}finally{finish();this.mailboxChanged();}});}
 attachment(id:string,folderId:string,messageId:string,attachmentId:string){return this.track(async()=>{const a=this.store.assertAccount(id),v=await this.transport.attachment(await this.connection(a),folderId,messageId,attachmentId);this.store.assertAccount(id,a.revision);return {...v,name:safeName(v.name)};});}
 importAttachment(id:string,folderId:string,messageId:string,attachmentId:string,threadId:string,requestId:string){return this.track(async()=>{
  if(!this.options.importAttachment)throw new MailError('文件空间暂不可用。',503);
  const a=this.store.assertAccount(id),attachment=await this.attachment(id,folderId,messageId,attachmentId);this.store.assertAccount(id,a.revision);return this.options.importAttachment(threadId,attachment,requestId);
 });}
 drafts(id:string,offset=0,limit=50){return this.store.drafts(id,offset,limit);}
 draft(id:string){const draft=this.store.draft(id);if(!draft)throw new MailError('草稿不存在。',404);this.store.assertAccount(draft.accountId);return draft;}
 saveDraft(input:MailDraftInput){return this.store.saveDraft(validateDraft(input));}
 private async prepare(id:string){
  const draft=this.draft(id),account=this.store.assertAccount(draft.accountId);validateRecipients(draft);
  const attachments:MailAttachment[]=[],metadata:MailSendPreview['attachments']=[];let total=0;
  for(const attachmentId of draft.attachmentIds){
   if(!this.options.resolveAttachment)throw new MailError('无法读取附件，请重新添加。',503);
   const value=await this.options.resolveAttachment(attachmentId);total+=value.bytes.length;
   if(total>(account.provider==='outlook'?2:20)*1024*1024)throw new MailError(account.provider==='outlook'?'Outlook 附件合计上限为 2 MiB。':'附件合计上限为 20 MiB。',413);
   const attachment={...value,name:safeName(value.name)};attachments.push(attachment);metadata.push({id:attachmentId,name:attachment.name,size:value.bytes.length});
  }
  this.store.assertAccount(account.id,account.revision);
  if(this.draft(id).revision!==draft.revision)throw new MailError('草稿已变化，请重新核对。',409);
  const confirmationHash=digest([draft,account.revision,attachments.map(a=>[a.name,a.mimeType,createHash('sha256').update(a.bytes).digest('hex')])]);return {draft,account,attachments,metadata,confirmationHash};
 }
 previewSend(id:string):Promise<MailSendPreview>{return this.track(async()=>{const p=await this.prepare(id);return {draft:p.draft,account:publicAccount(p.account),attachments:p.metadata,confirmationHash:p.confirmationHash};});}
 send(id:string,raw:{requestId:string;revision:number;confirmationHash:string}):Promise<MailSendReceipt>{return this.track(()=>this.performSend(id,raw));}
 private async performSend(id:string,raw:{requestId:string;revision:number;confirmationHash:string}):Promise<MailSendReceipt>{
  const parsed=mailSendSchema.safeParse(raw);if(!parsed.success)throw new MailError('发送确认无效。');const input=parsed.data;
  const fingerprint=digest([id,input.revision,input.confirmationHash]),retry=this.store.sendRetry(input.requestId,fingerprint);if(retry)return retry;
  const p=await this.prepare(id);if(p.draft.revision!==input.revision||p.confirmationHash!==input.confirmationHash)throw new MailError('草稿或附件已变化，请重新核对后发送。',409);
  const connection=await this.connection(p.account),now=new Date().toISOString(),messageId='<'+randomUUID()+'@cloustra.invalid>';
  let headers:{inReplyTo?:string;references?:string[]}={};
  if(p.draft.reply){const original=await this.message(p.account.id,p.draft.reply.folderId,p.draft.reply.messageId,true);headers={inReplyTo:original.headerMessageId,references:original.references};}
  const reserved=this.store.reserveSend({requestId:input.requestId,draftId:id,accountId:p.account.id,status:'sending',messageId,createdAt:now,updatedAt:now},fingerprint,p.draft,p.account.revision);if(!reserved.created)return reserved.receipt;
  const finish=this.beginMutation(p.account.id);
  try{await this.transport.send(connection,{draft:p.draft,messageId,date:now,attachments:p.attachments,...headers});return this.store.finishSend(input.requestId,'sent');}
  catch(error){const definitive=typeof error==='object'&&error!==null&&'definitive'in error&&error.definitive===true;return this.store.finishSend(input.requestId,definitive?'failed':'uncertain',definitive?'邮件服务器未接受本次提交；请检查收件地址或重新登录。':'发送结果尚未确认，请核对已发送记录，不要重复发送。');}finally{finish();}
 }
 sendReceipt(id:string){const receipt=this.store.send(id);if(!receipt)throw new MailError('发送记录不存在。',404);return receipt;}
 sends(id:string,offset=0,limit=30){return this.store.sends(id,offset,limit);}
 close(){return this.closing??=this.drain();}
 private async drain(){this.closed=true;this.inbox?.close();await this.options.oauth?.close();await this.transport.close();while(this.active.size||this.connecting.size)await Promise.allSettled([...this.active,...this.connecting.values()]);this.webArchive.close();this.store.close();}
}
