import MailComposer from 'nodemailer/lib/mail-composer';
import type {MailFolder,MailMessageSummary,MailAttachmentInfo} from '../../shared/mail.js';
import type {MailConnection,MailTransport} from './types.js';
import {ATTACHMENT_LIMIT,BODY_LIMIT,bodyText,listOptions,mailData,mailError,owned,token,validateSend} from './transport-utils.js';
const origin='https://graph.microsoft.com',base=origin+'/v1.0';
const fields='id,subject,from,toRecipients,receivedDateTime,isRead,flag,hasAttachments';
type Address={emailAddress?:{address?:string;name?:string}};
type GraphMessage={id:string;subject?:string;from?:Address;toRecipients?:Address[];receivedDateTime?:string;isRead?:boolean;flag?:{flagStatus?:string};hasAttachments?:boolean;body?:{contentType?:string;content?:string};internetMessageId?:string;internetMessageHeaders?:{name:string;value:string}[]};
type GraphAttachment={id:string;name:string;contentType?:string;size?:number;isInline?:boolean;'@odata.type'?:string};
type Page<T>={value:T[];'@odata.nextLink'?:string};
function segment(value:string){if(typeof value!=='string'||!value||value.length>2000||/[\r\n\0]/.test(value)||value==='.'||value==='..')throw mailError('INVALID_INPUT');return encodeURIComponent(value);}
function folderPath(c:MailConnection,id:string){const p=owned(id,'gf',c,3);if(typeof p[2]!=='string')throw mailError('INVALID_INPUT');return '/me/mailFolders/'+segment(p[2]);}
function messagePath(c:MailConnection,f:string,id:string){const p=owned(id,'gm',c,4);if(p[2]!==f||typeof p[3]!=='string')throw mailError('INVALID_INPUT');return folderPath(c,f)+'/messages/'+segment(p[3]);}
function nextLink(value:string,path:string){let u:URL;try{u=new URL(value);}catch{throw mailError('BAD_RESPONSE',502);}if(u.origin!==origin||u.username||u.password||u.hash||u.pathname!=='/v1.0'+path||[...u.searchParams.keys()].some(k=>!['$select','$top','$skip','$skiptoken','$orderby','$search'].includes(k)))throw mailError('BAD_RESPONSE',502);return u;}
function summary(c:MailConnection,f:string,m:GraphMessage):MailMessageSummary{
 segment(m.id);const addresses=(a:Address[])=>a.flatMap(v=>v.emailAddress?.address?[{address:v.emailAddress.address,name:v.emailAddress.name}]:[]);
 return {id:token('gm',c.account.id,f,m.id),folderId:f,subject:m.subject??'',from:addresses(m.from?[m.from]:[]),to:addresses(m.toRecipients??[]),date:m.receivedDateTime??null,unread:!m.isRead,flagged:m.flag?.flagStatus==='flagged',hasAttachments:!!m.hasAttachments,size:0};
}
export function createGraphTransport():MailTransport{
 const active=new Set<AbortController>();let closed=false;
 const request=async(c:MailConnection,path:string,init:RequestInit={},maxBytes=8*1024*1024,timeoutMs=30000):Promise<Buffer>=>{
  if(closed)throw mailError('CLOSED',503);if(!c.secret.oauth||c.secret.oauth.provider!=='microsoft')throw mailError('UNAVAILABLE',401);
  const url=path.startsWith('https://')?path:base+path;const parsed=new URL(url);if(parsed.origin!==origin||!parsed.pathname.startsWith('/v1.0/me/')||parsed.username||parsed.password||parsed.hash)throw mailError('INVALID_INPUT');
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);active.add(controller);
  try{
   const response=await fetch(url,{...init,headers:{Authorization:'Bearer '+c.secret.oauth.accessToken,Accept:'application/json',Prefer:'IdType="ImmutableId"',...init.headers},redirect:'error',signal:controller.signal});
   if(!response.ok){await response.body?.cancel();const send=init.method==='POST';throw mailError(send?(response.status>=400&&response.status<500?'REJECTED':'UNCERTAIN'):'UNAVAILABLE',send?502:response.status,send?response.status>=400&&response.status<500:true);}
   if(init.method==='POST'){await response.body?.cancel();if(response.status!==202)throw mailError('UNCERTAIN',502,false);return Buffer.alloc(0);}
   if(Number(response.headers.get('content-length'))>maxBytes){await response.body?.cancel();throw mailError('TOO_LARGE',413);}
   if(!response.body)return Buffer.alloc(0);const reader=response.body.getReader(),chunks:Buffer[]=[];let size=0;
   try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>maxBytes){await reader.cancel();throw mailError('TOO_LARGE',413);}chunks.push(Buffer.from(value));}}finally{reader.releaseLock();}
   return Buffer.concat(chunks);
  }catch(e){if(e instanceof Error&&'definitive'in e)throw e;throw mailError(init.method==='POST'?'UNCERTAIN':'UNAVAILABLE',502,init.method!=='POST');}finally{clearTimeout(timer);active.delete(controller);}
 };
 const json=async<T>(c:MailConnection,path:string,init?:RequestInit,timeoutMs?:number):Promise<T>=>{const bytes=await request(c,path,init,undefined,timeoutMs);try{return JSON.parse(bytes.toString()) as T;}catch{throw mailError('BAD_RESPONSE',502);}};
 // A user folder can be named "Inbox" even at the root. Resolve the alias
 // once for each verified account and reuse it only while the ID is listed.
 const inboxIds=new Map<string,{revision:number;id:string}>();
 const resolveInbox=async(c:MailConnection,timeoutMs?:number)=>{
  const inbox=await json<{id:string}>(c,'/me/mailFolders/inbox?$select=id',undefined,timeoutMs);
  segment(inbox.id);
  const id=token('gf',c.account.id,inbox.id);
  inboxIds.set(c.account.id,{revision:c.account.revision,id});
  return id;
 };
 const pageBudget=()=>({remaining:100,deadline:Date.now()+60000});
 const collection=async<T>(c:MailConnection,path:string,select:string,limit=300,budget=pageBudget()):Promise<T[]>=>{
  let url=base+path+'?'+new URLSearchParams({'$select':select,'$top':'100'});const result:T[]=[],seen=new Set<string>();
  while(url){
   if(budget.remaining--<=0)throw mailError('TOO_LARGE',413);const remainingMs=budget.deadline-Date.now();if(remainingMs<=0)throw mailError('UNAVAILABLE',504);
   const bounded=new URL(url);bounded.searchParams.set('$select',select);bounded.searchParams.set('$top','100');url=bounded.href;if(seen.has(url))throw mailError('BAD_RESPONSE',502);seen.add(url);const page=await json<Page<T>>(c,url,undefined,Math.min(30000,remainingMs));if(!Array.isArray(page.value))throw mailError('BAD_RESPONSE',502);result.push(...page.value);if(result.length>limit)throw mailError('TOO_LARGE',413);url=page['@odata.nextLink']?nextLink(page['@odata.nextLink'],path).href:'';
  }
  return result;
 };
 const attachments=async(c:MailConnection,f:string,id:string):Promise<MailAttachmentInfo[]>=>{
  const rows=await collection<GraphAttachment>(c,messagePath(c,f,id)+'/attachments','id,name,contentType,size,isInline');
  return rows.map(a=>{segment(a.id);return {id:token('ga',c.account.id,f,id,a.id),name:a.name??'attachment',mimeType:a.contentType??'application/octet-stream',size:a.size??0,inline:!!a.isInline};});
 };
 return {
  async verify(c){await resolveInbox(c);},
  async folders(c){
   type Folder={id:string;displayName:string;totalItemCount?:number;unreadItemCount?:number;childFolderCount?:number};
   const queue=[{path:'/me/mailFolders',prefix:''}],seen=new Set<string>(),result:MailFolder[]=[],budget=pageBudget();
   while(queue.length){const entry=queue.shift()!,rows=await collection<Folder>(c,entry.path,'id,displayName,totalItemCount,unreadItemCount,childFolderCount',1000,budget);
    for(const f of rows){segment(f.id);if(seen.has(f.id))continue;seen.add(f.id);if(seen.size>1000)throw mailError('TOO_LARGE',413);const path=entry.prefix+f.displayName;result.push({id:token('gf',c.account.id,f.id),name:f.displayName,path,total:f.totalItemCount,unread:f.unreadItemCount,role:({'sent items':'sent','drafts':'drafts','deleted items':'trash','archive':'archive','junk email':'junk'} as Record<string,MailFolder['role']>)[path.toLowerCase()]??'other'});if(f.childFolderCount)queue.push({path:'/me/mailFolders/'+segment(f.id)+'/childFolders',prefix:path+'/'});}
   }
   const known=inboxIds.get(c.account.id);
   let inbox=known?.revision===c.account.revision?result.find(f=>f.id===known.id):undefined;
   if(result.length&&!inbox){
    if(budget.remaining--<=0)throw mailError('TOO_LARGE',413);
    const remainingMs=budget.deadline-Date.now();
    if(remainingMs<=0)throw mailError('UNAVAILABLE',504);
    const id=await resolveInbox(c,Math.min(30000,remainingMs));
    inbox=result.find(f=>f.id===id);
   }
   if(inbox)inbox.role='inbox';
   return result;
  },
  async messages(c,input){const {limit,query}=listOptions(input),path=folderPath(c,input.folderId)+'/messages';let url=new URL(base+path);
   if(input.cursor){const p=owned(input.cursor,'gc',c,6);if(p[2]!==input.folderId||p[3]!==query||p[4]!==c.account.revision||typeof p[5]!=='string')throw mailError('INVALID_INPUT');url=nextLink(p[5],path);}
   else if(query)url.searchParams.set('$search',JSON.stringify(query));else url.searchParams.set('$orderby','receivedDateTime desc');
   url.searchParams.set('$select',fields);url.searchParams.set('$top',String(limit));
   const page=await json<Page<GraphMessage>>(c,url.href);if(!Array.isArray(page.value)||page.value.length>limit)throw mailError('BAD_RESPONSE',502);
   const next=page['@odata.nextLink']?nextLink(page['@odata.nextLink'],path).href:null;
   return {items:page.value.map(m=>summary(c,input.folderId,m)),cursor:next?token('gc',c.account.id,input.folderId,query,c.account.revision,next):null,source:'server',syncedAt:new Date().toISOString()};
  },
  async message(c,f,id){const m=await json<GraphMessage>(c,messagePath(c,f,id)+'?'+new URLSearchParams({'$select':fields+',body,internetMessageId,internetMessageHeaders'}));if(summary(c,f,m).id!==id)throw mailError('NOT_FOUND',404);
   const content=Buffer.from(m.body?.content??''),truncated=content.length>BODY_LIMIT,value=bodyText(content.subarray(0,BODY_LIMIT)),html=m.body?.contentType?.toLowerCase()==='html';
   const refs=m.internetMessageHeaders?.find(h=>h.name.toLowerCase()==='references')?.value.match(/<[^<>\s]+>/g)?.slice(-100);
   return {...summary(c,f,m),text:html?'':value,...html?{html:value}:{},attachments:await attachments(c,f,id),headerMessageId:m.internetMessageId,references:refs,truncated};
  },
  async attachment(c,f,id,attachmentId){const p=owned(attachmentId,'ga',c,5);if(p[2]!==f||p[3]!==id||typeof p[4]!=='string')throw mailError('INVALID_INPUT');const file=(await attachments(c,f,id)).find(a=>a.id===attachmentId);if(!file)throw mailError('NOT_FOUND',404);if(file.size>ATTACHMENT_LIMIT)throw mailError('TOO_LARGE',413);
   return {name:file.name,mimeType:file.mimeType,bytes:await request(c,messagePath(c,f,id)+'/attachments/'+segment(p[4])+'/$value',{},ATTACHMENT_LIMIT)};
  },
  async flags(c,f,id,flags){const body={...flags.unread===undefined?{}:{isRead:!flags.unread},...flags.flagged===undefined?{}:{flag:{flagStatus:flags.flagged?'flagged':'notFlagged'}}};if(Object.keys(body).length)await request(c,messagePath(c,f,id),{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});},
  async send(c,input){validateSend(c,input,2*1024*1024);const mime=new MailComposer(mailData(c,input)).compile();mime.keepBcc=true;const bytes=await mime.build();const body=bytes.toString('base64');if(Buffer.byteLength(body)>4*1024*1024)throw mailError('TOO_LARGE',413);await request(c,'/me/sendMail',{method:'POST',headers:{'Content-Type':'text/plain'},body});return {messageId:input.messageId};},
  async close(){closed=true;inboxIds.clear();for(const controller of active)controller.abort();active.clear();},
 };
}
