import type {MailConnection,MailTransport} from './types.js';
import {mailAccountSettings} from './providers.js';
import {MailError} from './errors.js';
import {mailError} from './transport-utils.js';
/** Providers are loaded only when a mail operation is requested. Inbox listeners share this validation and shutdown path. */
export function createMailTransport():MailTransport{
 let imap:Promise<MailTransport>|undefined,graph:Promise<MailTransport>|undefined,closed=false;
 const adapter=async(c:MailConnection)=>{
  if(closed)throw mailError('CLOSED',503);
  const {provider,address,label,username,imap:imapSettings,smtp,agentEnabled}=c.account;mailAccountSettings({provider,address,label,username,imap:imapSettings,smtp,agentEnabled});
  if(c.account.authMethod==='oauth2'&&!c.secret.oauth||c.account.authMethod==='password'&&!c.secret.password)throw mailError('UNAVAILABLE',401);
  if(c.secret.oauth&&(provider==='gmail'&&c.secret.oauth.provider!=='google'||provider==='outlook'&&c.secret.oauth.provider!=='microsoft'||!['gmail','outlook'].includes(provider)))throw mailError('INVALID_INPUT');
  const pending=provider==='outlook'&&c.secret.oauth?(graph??=import('./graph.js').then(m=>m.createGraphTransport())):(imap??=import('./imap.js').then(m=>m.createImapTransport()));
  const result=await pending;if(closed){await result.close();throw mailError('CLOSED',503);}return result;
 };
 const call=async<T>(c:MailConnection,fn:(t:MailTransport)=>Promise<T>)=>{try{return await fn(await adapter(c));}catch(e){if(e instanceof MailError||e instanceof Error&&'definitive'in e&&'code'in e)throw e;throw mailError('UNAVAILABLE',502);}};
 return {
  watchInbox:(c,sink)=>call(c,t=>t.watchInbox!(c,sink)),
  verify:c=>call(c,t=>t.verify(c)),folders:c=>call(c,t=>t.folders(c)),messages:(c,i)=>call(c,t=>t.messages(c,i)),message:(c,f,m)=>call(c,t=>t.message(c,f,m)),attachment:(c,f,m,a)=>call(c,t=>t.attachment(c,f,m,a)),flags:(c,f,m,v)=>call(c,t=>t.flags(c,f,m,v)),send:(c,i)=>call(c,t=>t.send(c,i)),
  async close(){closed=true;await Promise.allSettled([imap,graph].filter((p):p is Promise<MailTransport>=>!!p).map(async p=>(await p).close()));},
 };
}
