import {ImapFlow} from 'imapflow';
import {SAXParser} from 'parse5-sax-parser';
import type {Token} from 'parse5';
import {imageMime} from '../session-image-source.js';
import type {FetchMessageObject,MessageStructureObject,ImapFlowError} from 'imapflow';
import SMTPConnection from 'nodemailer/lib/smtp-connection';
import type {SMTPConnectionSendInfo} from 'nodemailer/lib/smtp-connection';
import MailComposer from 'nodemailer/lib/mail-composer';
import XOAuth2 from 'nodemailer/lib/xoauth2';
import type {MailAttachmentInfo,MailFolder,MailMessageSummary} from '../../shared/mail.js';
import type {MailConnection,MailTransport,MailSendInput,InboxSink} from './types.js';
import {MailError} from './errors.js';
import {MailGrantRejected} from './oauth.js';
import {INBOX_PAGE_SIZE,InboxBodies} from './protocol-inbox.js';
import {ATTACHMENT_LIMIT,BODY_LIMIT,bodyText,listOptions,mailData,mailError,owned,token,validateSend} from './transport-utils.js';

const metadata={uid:true,envelope:true,flags:true,size:true,bodyStructure:true,internalDate:true};
function structure(root?:MessageStructureObject){
 const bodies:MessageStructureObject[]=[],files:MessageStructureObject[]=[];
 const visit=(node:MessageStructureObject,depth=0)=>{if(depth>30||bodies.length+files.length>300)throw mailError('TOO_LARGE',413);
  const type=node.type.toLowerCase(),attachment=node.disposition?.toLowerCase()==='attachment'||!!node.dispositionParameters?.filename||!!node.parameters?.name;
  if(attachment){files.push(node);return;}if(node.childNodes?.length){for(const child of node.childNodes)visit(child,depth+1);}else if(['text/plain','text/html'].includes(type))bodies.push(node);else files.push(node);
 };if(root)visit(root);return {bodies,files};
}
// Resolve only IMG sources against this message's MIME tree. Keep the original
// markup and attachment handles, and count repeated references after base64.
async function inlineImages(html:string,files:MessageStructureObject[],room:number,
 read:(part:string,limit:number)=>Promise<Buffer>){
 let budget=Math.min(room,256*1024);
 if(budget<64||!files.length||!/cid:/i.test(html))return html;
 const parts=new Map<string,MessageStructureObject|undefined>();
 for(const file of files){
  const cid=file.id?.trim().replace(/^<(.+)>$/,'$1');
  if(cid)parts.set(cid,parts.has(cid)?undefined:file);
 }
 const refs:Array<{cid:string;start:number;end:number}>=[];
 const parser=new SAXParser({sourceCodeLocationInfo:true});
 parser.on('startTag',tag=>{
  if(tag.tagName!=='img')return;
  const src=tag.attrs.find(a=>a.name==='src')?.value.trim();
  const loc=(tag.sourceCodeLocation as Token.LocationWithAttributes|undefined)?.attrs?.src;
  if(!loc||!src||!/^cid:/i.test(src))return;
  let cid:string;
  try{cid=decodeURIComponent(src.slice(4));}catch{return;}
  if(!parts.get(cid))return;
  refs.push({cid,start:loc.startOffset,end:loc.endOffset});
  if(refs.length===32)parser.stop();
 });
 await new Promise<void>((resolve,reject)=>parser.once('error',reject).end(html,resolve));
 const images=new Map<string,string>();
 let output='',offset=0,attempts=0,pixels=8_000_000;
 for(const {cid,start,end} of refs){
  if(!images.has(cid)){
   const file=parts.get(cid),type=file?.type.toLowerCase();
   if(!file?.part||!type||!/^image\/(png|jpeg|webp|gif)$/.test(type)||
     (file.disposition&&file.disposition.toLowerCase()!=='inline')||attempts>=4||pixels<=0)continue;
   const limit=Math.min(128*1024,Math.floor((budget-40)/4)*3);
   if(!file.size||file.size<1||file.size>limit)continue;
   images.set(cid,'');attempts++;
   try{
    const bytes=await read(file.part,limit);
    if(imageMime(bytes)!==type)continue;
    const {default:sharp}=await import('sharp');
    const info=await sharp(bytes,{limitInputPixels:pixels}).metadata();
    const area=info.width*info.height*(info.pages??1);
    if(info.mediaType!==type||!area||area>pixels)continue;
    pixels-=area;
    images.set(cid,'src="data:'+type+';base64,'+bytes.toString('base64')+'"');
   }catch{ /* A missing or oversized part leaves the message readable. */ }
  }
  const src=images.get(cid);
  if(!src||src.length>budget)continue;
  budget-=src.length;
  output+=html.slice(offset,start)+src;offset=end;
 }
 return output+html.slice(offset);
}
function folder(c:MailConnection,id:string){const p=owned(id,'if',c,3),path=p[2];if(typeof path!=='string'||!path||path.length>2000||/[\0\r\n]/.test(path))throw mailError('INVALID_INPUT');return path;}
function validity(client:ImapFlow){if(!client.mailbox)throw mailError('NOT_FOUND',404);return String(client.mailbox.uidValidity);}
function messageUid(c:MailConnection,f:string,id:string,v:string){const p=owned(id,'im',c,5);if(p[2]!==f)throw mailError('INVALID_INPUT');if(p[3]!==v)throw mailError('STALE_CURSOR',409);if(typeof p[4]!=='number'||!Number.isSafeInteger(p[4])||p[4]<1)throw mailError('INVALID_INPUT');return p[4];}
function summary(c:MailConnection,f:string,v:string,m:FetchMessageObject):MailMessageSummary{
 const list=(a:{address?:string;name?:string}[]|undefined)=>a?.filter(x=>x.address).map(x=>({address:x.address!,name:x.name}))??[];
 const date=m.envelope?.date??m.internalDate;const parsed=date?new Date(date):null;
 return {id:token('im',c.account.id,f,v,m.uid),folderId:f,subject:m.envelope?.subject??'',from:list(m.envelope?.from),to:list(m.envelope?.to),date:parsed&&Number.isFinite(parsed.getTime())?parsed.toISOString():null,unread:!m.flags?.has('\\Seen'),flagged:!!m.flags?.has('\\Flagged'),hasAttachments:structure(m.bodyStructure).files.length>0,size:m.size??0};
}
// Only classify structured failures. Server response text can contain credentials.
function verificationFailure(c:MailConnection,stage:'IMAP'|'SMTP',cause:unknown){
 const e=cause as {authenticationFailed?:boolean;serverResponseCode?:string;code?:string;responseCode?:number}|null;
 const qq=c.account.provider==='qq';
 const prefix=(qq?'QQ 邮箱':'Gmail')+(stage==='IMAP'?' 收信（IMAP）':' 发信（SMTP）');
 if(e?.code==='NO_AUTH')return new MailError(prefix+'服务器未提供身份验证，无法连接。',502);
 if(['CONNECT_TIMEOUT','GREETING_TIMEOUT','ETIMEDOUT','ETIMEOUT','ECONNRESET','ECONNREFUSED','ENOTFOUND','EAI_AGAIN','ENETUNREACH','ESOCKET','ECONNECTION'].includes(e?.code??''))
  return new MailError(prefix+'连接失败，请检查主机网络后重试。',502);
 if(e?.authenticationFailed===true||e?.serverResponseCode==='AUTHENTICATIONFAILED'||e?.code==='EAUTH'||e?.responseCode===535)
  return new MailError(prefix+'登录被拒绝。'+(qq?'请确认已开启 IMAP/SMTP，并使用该邮箱的客户端授权码。':c.secret.oauth?'请重新使用 Google 登录。':'请检查邮箱地址，并使用该账号生成的应用专用密码。'),422);
 return new MailError(prefix+'连接验证未完成，请稍后重试。',502);
}
// ImapFlow can mark a negative LOGIN reply as authenticationFailed even
// when the server reports a temporary condition. Prefer explicit codes.
function loginRejected(cause:unknown){
 const e=cause as ImapFlowError|undefined;
 if(!e||e.tlsFailed||e.throttleReset!==undefined||(e.code&&e.code!=='EAUTH'))return false;
 if(e.responseStatus&&e.responseStatus!=='NO')return false;
 if(e.oauthError?.status!==undefined&&String(e.oauthError.status)!=='401')return false;
 if(e.serverResponseCode)return e.serverResponseCode==='AUTHENTICATIONFAILED';
 return e.authenticationFailed===true||e.code==='EAUTH';
}
export function createImapTransport():MailTransport{
 const clients=new Set<ImapFlow>(),smtpOperations=new Set<()=>void>();let closed=false;
 const withClient=async<T>(c:MailConnection,fn:(client:ImapFlow)=>Promise<T>,signal?:AbortSignal):Promise<T>=>{
  signal?.throwIfAborted();
  if(closed)throw mailError('CLOSED',503);const s=c.account.imap;
  const client=new ImapFlow({host:s.host,port:s.port,secure:s.security==='tls',doSTARTTLS:s.security==='starttls',tls:{rejectUnauthorized:true,minVersion:'TLSv1.2'},auth:{user:c.account.username,...c.secret.oauth?{accessToken:c.secret.oauth.accessToken}:{pass:c.secret.password??''}},logger:false,logRaw:false,disableAutoIdle:!signal,...signal?{maxIdleTime:60_000,autoIdleDelay:200}:{},connectionTimeout:15000,greetingTimeout:15000,socketTimeout:signal?90_000:30_000,maxLineLength:2*1024*1024,maxLiteralSize:2*1024*1024,maxResponseSize:4*1024*1024});
  clients.add(client);client.on('error',()=>{});
  const cancel=()=>client.close();
  signal?.addEventListener('abort',cancel,{once:true});
  try{
   try{await client.connect();}
   catch(error){
    // Only watchInbox supplies a signal. Interactive verification has its
    // own IMAP/SMTP diagnostics, and failures after login are not denials.
    if(signal&&!signal.aborted&&(c.account.provider==='qq'||c.account.provider==='gmail')&&loginRejected(error))
     throw new MailGrantRejected();
    throw error;
   }
   signal?.throwIfAborted();return await fn(client);
  }
  finally{signal?.removeEventListener('abort',cancel);clients.delete(client);try{await client.logout();}catch{client.close();}}
 };
 const mailbox=async<T>(c:MailConnection,f:string,fn:(cl:ImapFlow,v:string)=>Promise<T>,write=false)=>{const path=folder(c,f);return withClient(c,async cl=>{const lock=await cl.getMailboxLock(path,{readOnly:!write});try{return await fn(cl,validity(cl));}finally{lock.release();}});};
 // Own the actual connection: non-pooled Nodemailer Transport.close() only
 // removes OAuth listeners and cannot cancel its pending connect/send callbacks.
 const smtp=async(c:MailConnection,input?:MailSendInput):Promise<SMTPConnectionSendInfo|undefined>=>{
  if(closed)throw mailError('CLOSED',503);const s=c.account.smtp;
  const message=input?new MailComposer(mailData(c,input)).compile():undefined;
  const client=new SMTPConnection({host:s.host,port:s.port,secure:s.security==='tls',requireTLS:s.security==='starttls',tls:{rejectUnauthorized:true,minVersion:'TLSv1.2'},logger:false,debug:false,connectionTimeout:15000,greetingTimeout:15000,socketTimeout:30000});
  // Credential renewal belongs to the vault/coordinator, never this send.
  const oauth=c.secret.oauth?new XOAuth2({user:c.account.username,accessToken:c.secret.oauth.accessToken,provisionCallback:(_user,_renew,callback)=>callback(mailError('UNAVAILABLE',401))},false):undefined;
  return new Promise((resolve,reject)=>{
   let settled=false,dispatched=false;
   const finish=(cause?:unknown,info?:SMTPConnectionSendInfo)=>{
    if(settled)return;settled=true;smtpOperations.delete(cancel);clearTimeout(timer);
    client.close();oauth?.removeAllListeners();
    if(cause){
     if(!input&&!closed&&(c.account.provider==='gmail'||c.account.provider==='qq')){reject(verificationFailure(c,'SMTP',cause));return;}
     const error=cause as {response?:string};
     // EMESSAGE includes malformed/unexpected replies after the complete DATA
     // stream. Only an actual negative SMTP reply proves that send rejected.
     const definitive=!dispatched||typeof error.response==='string'&&/^[45]\d{2}(?:[ -]|$)/.test(error.response);
     reject(mailError(definitive?'REJECTED':'UNCERTAIN',502,definitive));
    }else resolve(info);
   };
   const cancel=()=>finish(mailError('CLOSED',503));
   const timer=setTimeout(()=>finish(mailError('UNAVAILABLE',502)),60000);
   smtpOperations.add(cancel);
   client.on('error',finish);client.once('end',()=>finish(mailError('UNAVAILABLE',502)));
   const ready=()=>{
    if(settled)return;if(closed){cancel();return;}
    if(!message){finish();return;}
    try{const envelope=message.getEnvelope(),stream=message.createReadStream();dispatched=true;client.send(envelope,stream,(error,info)=>finish(error,info));}catch(error){finish(error);}
   };
   try{client.connect(error=>{
    if(settled)return;if(closed){cancel();return;}if(error){finish(error);return;}
    if(client.allowsAuth)client.login(oauth?{user:c.account.username,oauth2:oauth,method:'XOAUTH2'}:{user:c.account.username,pass:c.secret.password??''},error=>{if(settled)return;if(error)finish(error);else ready();});
    else if(!input&&!closed&&(c.account.provider==='gmail'||c.account.provider==='qq'))finish({code:'NO_AUTH'});
    else ready();
   });}catch(error){finish(error);}
  });
 };
 const one=async(cl:ImapFlow,uid:number,headers=false)=>{const m=await cl.fetchOne(String(uid),{...metadata,...headers?{headers:['references']}:{}},{uid:true});if(!m||m.uid!==uid)throw mailError('NOT_FOUND',404);return m;};
 const download=async(cl:ImapFlow,uid:number,part:string,limit:number,truncate=false)=>{
  const result=await cl.download(String(uid),part,{uid:true,maxBytes:limit+1,decodeText:truncate});if(!result.content)throw mailError('NOT_FOUND',404);
  const chunks:Buffer[]=[];let length=0,cut=false;
  for await(const raw of result.content){const chunk=Buffer.from(raw);if(length+chunk.length>limit){if(!truncate){result.content.destroy();throw mailError('TOO_LARGE',413);}chunks.push(chunk.subarray(0,limit-length));cut=true;result.content.destroy();break;}chunks.push(chunk);length+=chunk.length;}
  return {bytes:Buffer.concat(chunks),truncated:cut};
 };
 const descriptors=(c:MailConnection,f:string,id:string,m:FetchMessageObject):MailAttachmentInfo[]=>structure(m.bodyStructure).files.map(n=>({id:token('ia',c.account.id,f,id,n.part??'1'),name:n.dispositionParameters?.filename??n.parameters?.name??'attachment',mimeType:n.type,size:n.size??0,inline:n.disposition?.toLowerCase()==='inline'}));
 const listFolders=async(c:MailConnection,cl:ImapFlow)=>(await cl.list()).filter(f=>!f.flags.has('\\Noselect')).map(f=>({id:token('if',c.account.id,f.path),name:f.name,path:f.path,role:({'\\Inbox':'inbox','\\Sent':'sent','\\Drafts':'drafts','\\Trash':'trash','\\Archive':'archive','\\Junk':'junk'} as Record<string,MailFolder['role']>)[f.specialUse??'']??(f.path.toUpperCase()==='INBOX'?'inbox':'other'),total:f.status?.messages,unread:f.status?.unseen}));
 const readBody=async(c:MailConnection,cl:ImapFlow,f:string,id:string,v:string)=>{const uid=messageUid(c,f,id,v),m=await one(cl,uid,true),{bodies:parts,files}=structure(m.bodyStructure);let text='',html='',remaining=BODY_LIMIT,truncated=false;
   for(const part of parts){if(!remaining){truncated=true;break;}const data=await download(cl,uid,part.part??'1',remaining,true);remaining-=data.bytes.length;truncated ||=data.truncated;const value=bodyText(data.bytes);if(part.type.toLowerCase()==='text/html')html+=value;else text+=value;}
   if(html&&!truncated&&(c.account.provider==='qq'||c.account.provider==='gmail')){
    const room=BODY_LIMIT-Buffer.byteLength(text)-Buffer.byteLength(html);
    html=await inlineImages(html,files,room,async(part,limit)=>(await download(cl,uid,part,limit)).bytes).catch(()=>html);
   }
   const refs=m.headers?.toString('utf8').replace(/\r?\n[ \t]+/g,' ').split(/\r?\n/).find(line=>/^references:/i.test(line))?.match(/<[^<>\s]+>/g)?.slice(-100);
   return {...summary(c,f,v,m),text,...html?{html}:{},attachments:descriptors(c,f,id,m),headerMessageId:m.envelope?.messageId,references:refs??(m.envelope?.inReplyTo?[m.envelope.inReplyTo]:undefined),truncated};
  };
 // IMAP IDLE delivers new messages on a single read-only connection. When
 // unavailable, run an explicit EXAMINE every minute rather than relying on an
 // unsolicited EXISTS from NOOP (which can leave an empty mailbox stuck).
 const watchInbox=(c:MailConnection,sink:InboxSink)=>withClient(c,async cl=>{
  const folders=await listFolders(c,cl),inbox=folders.find(f=>f.role==='inbox');
  if(!inbox)throw mailError('NOT_FOUND',404);
  const f=inbox.id;
  const idle=cl.capabilities.has('IDLE')||cl.enabled?.has('IMAP4rev2');
  if(!idle)cl.options.disableAutoIdle=true;
  await cl.mailboxOpen(inbox.path,{readOnly:true});
  let previous=sink.previous?.page.items??[];
  const bodies=new InboxBodies();
  let pending=true,disconnected=false,reading=false,wake:(()=>void)|undefined;
  const changed=()=>{pending=true;wake?.();};
  const ended=()=>{disconnected=true;changed();};
  const flags=()=>{if(!reading)changed();};
  cl.on('exists',changed);cl.on('expunge',changed);cl.on('flags',flags);cl.on('close',ended);
  try{
   while(!disconnected&&!sink.signal.aborted){
    pending=false;
    reading=true;
    const v=validity(cl),total=cl.mailbox?cl.mailbox.exists:0;
    // UIDNEXT can lag EXISTS. Resolve the live sequence window to UIDs before
    // requesting metadata, then reuse immutable summaries from this generation.
    const live=total?await cl.fetchAll(Math.max(1,total-INBOX_PAGE_SIZE+1)+':*',{uid:true,flags:true}):[];
    const known=new Map(previous.map(row=>[row.id,row]));
    const needs=live.filter(m=>!known.has(token('im',c.account.id,f,v,m.uid))).map(m=>m.uid);
    if(needs.length){
     for(const m of await cl.fetchAll(needs,metadata,{uid:true})){
      const row=summary(c,f,v,m);known.set(row.id,row);
     }
    }
    if(pending)continue;
    const items=live.sort((a,b)=>b.uid-a.uid).slice(0,INBOX_PAGE_SIZE).map(m=>{
     const old=known.get(token('im',c.account.id,f,v,m.uid));
     if(!old)throw mailError('BAD_RESPONSE',502);
     return {...old,unread:!m.flags?.has('\\Seen'),flagged:!!m.flags?.has('\\Flagged')};
    });
    const last=live[items.length-1]?.uid;
    const cursor=last&&last>1&&total>items.length?token('ic',c.account.id,f,v,'',c.account.revision,last-1):null;
    inbox.total=total;
    const missing=sink.save({folders,folderId:f,page:{items,cursor,syncedAt:new Date().toISOString(),source:'server'}});
    previous=items;
    // Yield the read-only connection to new arrivals between bodies.
    await bodies.fetch(sink,missing,item=>readBody(c,cl,f,item.id,v),()=>pending||disconnected);
    reading=false;
    if(!pending&&!disconnected&&!sink.signal.aborted)await new Promise<void>(resolve=>{
     const wait=bodies.nextDelay(idle?10*60_000:60_000);
     const timer=setTimeout(()=>wake?.(),wait);
     timer.unref?.();
     wake=()=>{clearTimeout(timer);wake=undefined;resolve();};
    });
    if(!pending&&!disconnected&&!sink.signal.aborted&&!idle){
     await cl.mailboxOpen(inbox.path,{readOnly:true});
    }
   }
   if(disconnected&&!sink.signal.aborted)throw mailError('UNAVAILABLE',502);
  }finally{
   cl.off('exists',changed);cl.off('expunge',changed);cl.off('flags',flags);cl.off('close',ended);
  }
 },sink.signal);
 return {
  watchInbox,
  async verify(c){
   try{await withClient(c,async()=>{});}
   catch(error){if(c.account.provider==='gmail'||c.account.provider==='qq')throw verificationFailure(c,'IMAP',error);throw error;}
   await smtp(c);
  },
  folders:c=>withClient(c,cl=>listFolders(c,cl)),
  messages(c,input){const {limit,query}=listOptions(input);return mailbox(c,input.folderId,async(cl,v)=>{
   let upper=cl.mailbox?cl.mailbox.uidNext-1:0;
   if(input.cursor){const p=owned(input.cursor,'ic',c,7);if(p[2]!==input.folderId||p[4]!==query||p[5]!==c.account.revision)throw mailError('INVALID_INPUT');if(p[3]!==v)throw mailError('STALE_CURSOR',409);if(typeof p[6]!=='number'||!Number.isSafeInteger(p[6])||p[6]<0)throw mailError('INVALID_INPUT');upper=p[6];}
   const ids:number[]=[];for(let windows=0;upper>0&&ids.length<limit&&windows<20;windows++){
    const lower=Math.max(1,upper-499),found=await cl.search({uid:`${lower}:${upper}`,...query?{text:query}:{all:true}},{uid:true});
    const selected=(Array.isArray(found)?found:[]).filter(uid=>uid>=lower&&uid<=upper).sort((a,b)=>b-a).slice(0,limit-ids.length);ids.push(...selected);upper=ids.length===limit?selected.at(-1)!-1:lower-1;
   }
   const rows=ids.length?await cl.fetchAll(ids,metadata,{uid:true}):[];rows.sort((a,b)=>b.uid-a.uid);
   return {items:rows.map(m=>summary(c,input.folderId,v,m)),cursor:upper>0?token('ic',c.account.id,input.folderId,v,query,c.account.revision,upper):null,source:'server' as const,syncedAt:new Date().toISOString()};
  });},
  message(c,f,id){return mailbox(c,f,(cl,v)=>readBody(c,cl,f,id,v));},
  attachment(c,f,id,attachmentId){return mailbox(c,f,async(cl,v)=>{const uid=messageUid(c,f,id,v),p=owned(attachmentId,'ia',c,5);if(p[2]!==f||p[3]!==id)throw mailError('INVALID_INPUT');const m=await one(cl,uid),a=descriptors(c,f,id,m).find(a=>a.id===attachmentId);if(!a)throw mailError('NOT_FOUND',404);if(a.size>ATTACHMENT_LIMIT)throw mailError('TOO_LARGE',413);return {name:a.name,mimeType:a.mimeType,bytes:(await download(cl,uid,String(p[4]),ATTACHMENT_LIMIT)).bytes};});},
  flags(c,f,id,flags){return mailbox(c,f,async(cl,v)=>{const uid=messageUid(c,f,id,v);await one(cl,uid);for(const [value,flag,invert]of [[flags.unread,'\\Seen',true],[flags.flagged,'\\Flagged',false]] as const)if(value!==undefined){const add=invert?!value:value;await cl[add?'messageFlagsAdd':'messageFlagsRemove'](String(uid),[flag],{uid:true});}},true);},
  async send(c,input){validateSend(c,input);const result=await smtp(c,input);if(!result)throw mailError('UNCERTAIN',502,false);if(result.rejected?.length)throw mailError(result.accepted?.length?'UNCERTAIN':'REJECTED',502,!result.accepted?.length);return {messageId:input.messageId};},
  async close(){closed=true;for(const cl of clients)cl.close();for(const cancel of smtpOperations)cancel();clients.clear();},
 };
}
