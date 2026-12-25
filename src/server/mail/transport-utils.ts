import type {MailConnection,MailSendInput} from './types.js';
export const BODY_LIMIT=1024*1024,ATTACHMENT_LIMIT=25*1024*1024;
/** Avoid manufacturing a replacement character larger than a cut UTF-8 sequence. */
export function bodyText(bytes:Buffer){return new TextDecoder('utf-8').decode(bytes,{stream:true});}
export function mailError(code:string,status=400,definitive=true){
 const messages:Record<string,string>={INVALID_INPUT:'邮件参数无效。',STALE_CURSOR:'邮件目录已变化，请刷新后重试。',NOT_FOUND:'邮件或附件已不存在。',TOO_LARGE:'邮件内容超过读取或发送上限。',UNAVAILABLE:'邮件服务暂不可用，请检查连接或重新登录。',REJECTED:'邮件服务器拒绝了这次提交。',UNCERTAIN:'发送结果尚未确认，请核对已发送邮件，不要重复发送。',BAD_RESPONSE:'邮件服务器返回了无效响应。',CLOSED:'邮件连接已关闭。'};
 return Object.assign(new Error(messages[code]??messages.UNAVAILABLE),{code,status,definitive});
}
export const token=(...parts:(string|number)[])=>Buffer.from(JSON.stringify(parts)).toString('base64url');
export function untoken(value:string):Array<string|number>{
 try{if(typeof value!=='string'||value.length>16000||!/^[\w-]+$/.test(value))throw 0;const data:unknown=JSON.parse(Buffer.from(value,'base64url').toString());if(!Array.isArray(data)||data.length>12||data.some(v=>typeof v!=='string'&&typeof v!=='number'))throw 0;return data;}catch{throw mailError('INVALID_INPUT');}
}
export function owned(value:string,kind:string,c:MailConnection,length:number){const p=untoken(value);if(p.length!==length||p[0]!==kind||p[1]!==c.account.id)throw mailError('INVALID_INPUT');return p;}
export function listOptions(input:{limit?:number;query?:string}){const limit=input.limit??30,query=input.query?.trim()??'';if(!Number.isInteger(limit)||limit<1||limit>50||query.length>500||/[\0\r\n]/.test(query))throw mailError('INVALID_INPUT');return {limit,query};}
export function validateSend(c:MailConnection,input:MailSendInput,maxBytes=20*1024*1024){
 if(input.draft.accountId!==c.account.id||!input.draft.to.trim()||/[\r\n\0]/.test([input.draft.to,input.draft.cc,input.draft.bcc,input.draft.subject,input.messageId,...input.references??[],input.inReplyTo??''].join(''))||!/^<[^<>\s]+@[^<>\s]+>$/.test(input.messageId)||!Number.isFinite(Date.parse(input.date)))throw mailError('INVALID_INPUT');
 if(input.attachments.length>20||Buffer.byteLength(input.draft.text)>BODY_LIMIT||input.attachments.some(a=>!Buffer.isBuffer(a.bytes)||!a.name||/[\r\n\0]/.test(a.name+a.mimeType)))throw mailError('INVALID_INPUT');
 if(input.attachments.reduce((n,a)=>n+a.bytes.length,0)>maxBytes)throw mailError('TOO_LARGE',413);
}
export function mailData(c:MailConnection,input:MailSendInput){return {from:{address:c.account.address,name:c.account.label},to:input.draft.to,cc:input.draft.cc,bcc:input.draft.bcc,subject:input.draft.subject,text:input.draft.text,messageId:input.messageId,date:new Date(input.date),inReplyTo:input.inReplyTo,references:input.references,disableFileAccess:true,disableUrlAccess:true,attachments:input.attachments.map(a=>({filename:a.name,contentType:a.mimeType,content:a.bytes}))};}
