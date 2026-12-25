import {afterEach,expect,it,vi} from 'vitest';
import {Duplex} from 'node:stream';
import tls from 'node:tls';
import {createImapTransport} from '../src/server/mail/imap.js';
import {createGraphTransport} from '../src/server/mail/graph.js';
import {mailAccountSettings} from '../src/server/mail/providers.js';
import type {MailConnection,MailSendInput} from '../src/server/mail/types.js';

import {mailFailure} from '../src/server/mail/errors.js';
import {createMailTransport} from '../src/server/mail/transports.js';
const imapConnect=vi.hoisted(()=>vi.fn());
vi.mock('imapflow',()=>({ImapFlow:class{on(){} async connect(){await imapConnect();} async logout(){} close(){}}}));
function connection(graph=false):MailConnection{return {account:{...mailAccountSettings({provider:graph?'outlook':'qq',address:'me@example.test'}),id:'account-a',credentialId:'secret-a',revision:1,authMethod:graph?'oauth2':'password',createdAt:'',updatedAt:'',status:'ready',smtp:{host:'127.0.0.1',port:465,security:'tls'}},secret:graph?{oauth:{provider:'microsoft',accessToken:'fixture',refreshToken:'',expiresAt:Date.now()+60000,scope:''}}:{password:'fixture'}};}
function input():MailSendInput{return {draft:{id:'d',revision:1,accountId:'account-a',to:'other@example.test',cc:'',bcc:'',subject:'Hello',text:'Body',attachmentIds:[],updatedAt:''},messageId:'<fixed@example.test>',date:'2026-01-01T00:00:00Z',attachments:[]};}

// Keep the real Nodemailer connection, SMTP parser, authentication, MIME and DATA
// stream. Only the TLS socket is in memory; these tests never connect to a server.
function smtp(options:{final?:string;hold?:'connect'|'auth'|'data';auth?:string;noAuth?:boolean;rejectRecipient?:string}={}){
 const commands:string[]=[];let data='',inData=false,release=()=>{};
 class Socket extends Duplex {
  encrypted=true;authorized=true;remoteAddress='127.0.0.1';remotePort=465;
  _read(){} setTimeout(){return this;} setKeepAlive(){return this;}
  reply(value:string){setImmediate(()=>{if(!this.destroyed)this.push(value+'\r\n');});}
  _write(raw:Buffer,_encoding:BufferEncoding,done:()=>void){
   const value=raw.toString();
   if(inData){data+=value;if(data.endsWith('\r\n.\r\n')){inData=false;const respond=()=>this.reply(options.final??'250 queued');if(options.hold==='data')release=respond;else respond();}}
   else {const command=value.trim();commands.push(command);
    if(command.startsWith('EHLO'))this.reply(options.noAuth?'250 fixture':'250-fixture\r\n250 AUTH PLAIN XOAUTH2');
    else if(command.startsWith('AUTH')){const respond=()=>this.reply(options.auth??'235 authenticated');if(options.hold==='auth')release=respond;else respond();}
    else if(command.startsWith('MAIL')||command.startsWith('RCPT'))this.reply(options.rejectRecipient&&command.includes(options.rejectRecipient)?'550 recipient rejected':'250 OK');
    else if(command==='DATA'){inData=true;this.reply('354 send body');}
    else if(command==='QUIT')this.reply('221 bye');
    else throw Error('Unexpected fixture SMTP command');
   }done();
  }
  _final(done:()=>void){this.push(null);done();this.destroy();}
 }
 const sockets:Socket[]=[];
 vi.spyOn(tls,'connect').mockImplementation(((opts:tls.ConnectionOptions,connected:()=>void)=>{
  expect(opts.rejectUnauthorized).toBe(true);const socket=new Socket();sockets.push(socket);
  const complete=()=>{connected();socket.reply('220 fixture');};
  if(options.hold==='connect')release=complete;else setImmediate(complete);
  return socket;
 }) as unknown as typeof tls.connect);
 return {commands,sockets,release:()=>release(),body:()=>data};
}
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});

it.each(['354 unexpected final reply','invalid final reply','650 invalid status','450malformed rejection'])('keeps post-DATA outcome uncertain for %s',async final=>{
 const wire=smtp({final}),transport=createImapTransport();
 try{await expect(transport.send(connection(),input())).rejects.toMatchObject({code:'UNCERTAIN',definitive:false});expect(wire.body()).toContain('Message-ID: <fixed@example.test>');}
 finally{await transport.close();}
});
it.each(['450 temporarily rejected','550 rejected'])('marks a proven post-DATA rejection definitive for %s',async final=>{
 smtp({final});const transport=createImapTransport();try{await expect(transport.send(connection(),input())).rejects.toMatchObject({code:'REJECTED',definitive:true});}finally{await transport.close();}
});
it('fails safely before DATA when SMTP authentication fails',async()=>{
 const wire=smtp({auth:'535 authentication rejected'}),transport=createImapTransport();try{await expect(transport.send(connection(),input())).rejects.toMatchObject({definitive:true});expect(wire.commands).not.toContain('DATA');}finally{await transport.close();}
});
it('accepts a real SMTP success with frozen MIME and Bcc envelope privacy',async()=>{
 const wire=smtp(),transport=createImapTransport(),message=input();message.draft.bcc='hidden@example.test';message.attachments=[{name:'file.txt',mimeType:'text/plain',bytes:Buffer.from('fixture')}];
 try{await expect(transport.send(connection(),message)).resolves.toEqual({messageId:'<fixed@example.test>'});expect(wire.commands).toContain('RCPT TO:<hidden@example.test>');expect(wire.body()).not.toMatch(/^Bcc:/m);expect(wire.body()).toContain('Zml4dHVyZQ==');expect(wire.sockets.every(s=>s.destroyed||s.writableEnded)).toBe(true);}finally{await transport.close();}
});
it('keeps partial SMTP recipient acceptance uncertain instead of allowing whole-message retry',async()=>{
 const wire=smtp({rejectRecipient:'rejected@example.test'}),transport=createImapTransport(),message=input();message.draft.to+=' , rejected@example.test';
 try{await expect(transport.send(connection(),message)).rejects.toMatchObject({code:'UNCERTAIN',definitive:false});expect(wire.body()).toContain('Message-ID: <fixed@example.test>');}finally{await transport.close();}
});
it('uses the coordinator-provided OAuth token for a real SMTP authentication exchange',async()=>{
 const wire=smtp(),transport=createImapTransport(),account=connection();account.secret={oauth:{provider:'google',accessToken:'fixture',refreshToken:'',expiresAt:Date.now()+60000,scope:''}};
 try{await expect(transport.send(account,input())).resolves.toEqual({messageId:'<fixed@example.test>'});expect(wire.commands.some(c=>c.startsWith('AUTH XOAUTH2 '))).toBe(true);}finally{await transport.close();}
});
it.each(['connect','auth'] as const)('close prevents a pending %s from later dispatching SMTP DATA',async hold=>{
 const wire=smtp({hold}),transport=createImapTransport();const result=transport.send(connection(),input()).then(value=>({value}),error=>({error}));
 await vi.waitFor(()=>expect(hold==='connect'?wire.sockets.length:wire.commands.some(c=>c.startsWith('AUTH'))).toBe(hold==='connect'?1:true));
 await transport.close();const closed=wire.sockets.every(socket=>socket.destroyed||socket.writableEnded);wire.release();
 const settled=await result;
 expect(closed).toBe(true);expect(settled).toMatchObject({error:{definitive:true}});expect(wire.commands).not.toContain('DATA');
});
it('close settles an in-flight DATA send as uncertain and closes its actual socket',async()=>{
 const wire=smtp({hold:'data'}),transport=createImapTransport();const result=transport.send(connection(),input()).then(value=>({value}),error=>({error}));
 await vi.waitFor(()=>expect(wire.body()).toContain('\r\n.\r\n'));
 await transport.close();const closed=wire.sockets.every(socket=>socket.destroyed||socket.writableEnded);wire.release();
 expect(await result).toMatchObject({error:{code:'UNCERTAIN',definitive:false}});expect(closed).toBe(true);
});
it('close settles SMTP verification without ever dispatching a message',async()=>{
 const wire=smtp({hold:'connect'}),transport=createImapTransport();const result=transport.verify(connection()).then(()=>({ok:true}),error=>({error}));
 await vi.waitFor(()=>expect(wire.sockets.length).toBe(1));await transport.close();wire.release();
 expect(await result).toMatchObject({error:{definitive:true}});expect(wire.commands).not.toContain('DATA');expect(wire.sockets.every(s=>s.destroyed||s.writableEnded)).toBe(true);
});
it('identifies only the verified Graph inbox when root and nested folders are both named Inbox',async()=>{
 let primary='primary',lookups=0;
 vi.stubGlobal('fetch',async(raw:string)=>{
  const {pathname}=new URL(raw);
  if(pathname.endsWith('/mailFolders/inbox')){lookups++;return Response.json({id:primary});}
  if(pathname.endsWith('/childFolders'))return Response.json({value:[{id:'nested',displayName:'Inbox'}]});
  return Response.json({value:[{id:'custom',displayName:'Inbox'},{id:'parent',displayName:'Projects',childFolderCount:1},{id:primary,displayName:'收件箱'}]});
 });
 const transport=createGraphTransport();
 try{
  const owner=connection(true);
  await transport.verify(owner);
  const inboxes=async(c:MailConnection)=>(await transport.folders(c)).filter(f=>f.role==='inbox').map(f=>f.path);
  expect(await inboxes(owner)).toEqual(['收件箱']);
  expect(await inboxes(connection(true))).toEqual(['收件箱']);
  expect(lookups).toBe(1);
  primary='replaced';
  expect(await inboxes(owner)).toEqual(['收件箱']);
  expect(lookups).toBe(2);
  expect(await inboxes({...owner,account:{...owner.account,id:'account-b'}})).toEqual(['收件箱']);
  expect(lookups).toBe(3);
 }finally{await transport.close();}
});
it('bounds Graph collections even when each empty page has a unique continuation',async()=>{
 let requests=0;vi.stubGlobal('fetch',async()=>{requests++;return Response.json({value:[],...(requests<1002?{'@odata.nextLink':`https://graph.microsoft.com/v1.0/me/mailFolders?$skip=${requests}`}:{})});});
 const transport=createGraphTransport();try{await expect(transport.folders(connection(true))).rejects.toMatchObject({code:'TOO_LARGE'});expect(requests).toBeLessThanOrEqual(100);}finally{await transport.close();}
});
it('shares the Graph page budget across nested folders rather than resetting for every child',async()=>{
 let requests=0;vi.stubGlobal('fetch',async()=>Response.json({value:[{id:`folder-${++requests}`,displayName:'Nested',childFolderCount:requests<102?1:0}]}));
 const transport=createGraphTransport();try{await expect(transport.folders(connection(true))).rejects.toMatchObject({code:'TOO_LARGE'});expect(requests).toBeLessThanOrEqual(100);}finally{await transport.close();}
});
it('stops a Graph collection when its total deadline expires across individually successful pages',async()=>{
 let now=Date.now(),requests=0;vi.spyOn(Date,'now').mockImplementation(()=>now);
 vi.stubGlobal('fetch',async()=>{requests++;now+=25000;return Response.json({value:[],...(requests<10?{'@odata.nextLink':`https://graph.microsoft.com/v1.0/me/mailFolders?$skip=${requests}`}:{})});});
 const transport=createGraphTransport();try{await expect(transport.folders(connection(true))).rejects.toMatchObject({code:'UNAVAILABLE'});expect(requests).toBeLessThanOrEqual(3);}finally{await transport.close();}
});

function gmail(){
 const c=connection();c.account.provider='gmail';return c;
}
it.each([
 [{authenticationFailed:true},'应用专用密码'],
 [{code:'CONNECT_TIMEOUT'},'网络'],
] as const)('explains Gmail IMAP failure %o without disclosing server responses',async(fields,hint)=>{
 imapConnect.mockRejectedValueOnce(Object.assign(Error('SENSITIVE'),fields));
 const transport=createMailTransport();
 try{
  const result=await transport.verify(gmail()).then(()=>null,mailFailure);
  expect(result?.error).toContain('IMAP');expect(result?.error).toContain(hint);
  expect(result?.error).not.toContain('SENSITIVE');
 }finally{await transport.close();}
});
it.each([{auth:'535 SENSITIVE'},{noAuth:true}])('requires Gmail SMTP authentication and never sends during verification %o',async options=>{
 const wire=smtp(options),transport=createMailTransport();
 try{
  const result=await transport.verify(gmail()).then(()=>null,mailFailure);
  expect(result?.error).toContain('SMTP');expect(result?.error).not.toContain('SENSITIVE');
  expect(wire.commands).not.toContain('DATA');
 }finally{await transport.close();}
});
it('verifies both Gmail services without issuing an SMTP message',async()=>{
 const wire=smtp(),transport=createMailTransport();
 imapConnect.mockClear();
 try{
  await transport.verify(gmail());
  expect(imapConnect).toHaveBeenCalledTimes(1);
  expect(wire.commands.some(cmd=>cmd.startsWith('AUTH '))).toBe(true);
  expect(wire.commands.some(cmd=>cmd.startsWith('MAIL')||cmd==='DATA')).toBe(false);
 }finally{await transport.close();}
});
it('asks OAuth users to sign in again without suggesting a password',async()=>{
 const c=gmail();c.account.authMethod='oauth2';c.secret={oauth:{provider:'google',accessToken:'fixture',refreshToken:'',expiresAt:Date.now()+60000,scope:''}};
 imapConnect.mockRejectedValueOnce({serverResponseCode:'AUTHENTICATIONFAILED'});
 const transport=createMailTransport();
 try{
  const result=await transport.verify(c).then(()=>null,mailFailure);
  expect(result?.error).toContain('Google 登录');expect(result?.error).not.toContain('密码');
 }finally{await transport.close();}
});

it('identifies a QQ IMAP authorization rejection without showing the provider response',async()=>{
 imapConnect.mockRejectedValueOnce(Object.assign(Error('SENSITIVE'),{authenticationFailed:true}));
 const transport=createMailTransport();
 try{
  const result=await transport.verify(connection()).then(()=>null,mailFailure);
  expect(result?.status).toBe(422);
  expect(result?.error).toMatch(/QQ.*IMAP.*授权码/);
  expect(result?.error).not.toContain('SENSITIVE');
 }finally{await transport.close();}
});
it.each([{auth:'535 SENSITIVE'},{noAuth:true}])('requires QQ SMTP authorization and never sends on setup %o',async options=>{
 const wire=smtp(options),transport=createMailTransport();
 try{
  const result=await transport.verify(connection()).then(()=>null,mailFailure);
  expect(result?.error).toMatch(/QQ.*SMTP/);
  expect(result?.error).not.toContain('SENSITIVE');
  expect(wire.commands.some(cmd=>cmd.startsWith('MAIL')||cmd==='DATA')).toBe(false);
 }finally{await transport.close();}
});
