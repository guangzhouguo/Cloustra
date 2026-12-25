import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {Readable} from 'node:stream';
import {MAIL_PROVIDERS,mailAccountSettings} from '../src/server/mail/providers.js';
import {createMailTransport} from '../src/server/mail/transports.js';
import {MailGrantRejected} from '../src/server/mail/oauth.js';
import type {MailConnection,MailSendInput} from '../src/server/mail/types.js';

const fake=vi.hoisted(()=>({connectError:null as unknown,listError:null as unknown,parts:[] as any[],files:new Map<string,Buffer|Error>(),imapOptions:[] as any[],smtpOptions:[] as any[],smtpAuth:[] as any[],uidValidity:42n,downloads:[] as any[],fetches:[] as any[],searches:[] as any[],logout:0,sent:[] as any[],smtpError:null as any,downloadBytes:Buffer.from('hello'),rows:[3,2,1]}));
vi.mock('imapflow',()=>({ImapFlow:class{
 mailbox={uidValidity:fake.uidValidity,uidNext:4,exists:3};
 constructor(o:any){fake.imapOptions.push(o);} on(){} async connect(){if(fake.connectError)throw fake.connectError;} async logout(){fake.logout++;} close(){}
 async list(){if(fake.listError)throw fake.listError;return [{path:'INBOX',name:'Inbox',flags:new Set(),specialUse:'\\Inbox'}];}
 async getMailboxLock(){return {release(){}};}
 async search(q:any){fake.searches.push(q);return fake.rows.filter(n=>!q.uid||n<=Number(String(q.uid).split(':')[1]));}
 async fetchAll(ids:number[],q:any,o:any){fake.fetches.push({ids,q,o});return ids.map(uid=>row(uid));}
 async fetchOne(uid:any,q:any){fake.fetches.push({uid,q});const m=row(Number(uid));if(fake.parts.length)m.bodyStructure.childNodes=fake.parts;return m;}
 async download(uid:any,part:any,o:any){fake.downloads.push({uid,part,o});const bytes=fake.files.get(part)??fake.downloadBytes;if(bytes instanceof Error)throw bytes;return {meta:{contentType:part==='2'?'application/pdf':'text/plain'},content:Readable.from([bytes])};}
 async messageFlagsAdd(){} async messageFlagsRemove(){}
}}));
vi.mock('nodemailer/lib/smtp-connection',()=>({default:class{
 allowsAuth=true;constructor(o:any){fake.smtpOptions.push(o);}on(){}once(){}close(){}
 connect(callback:any){callback();}login(auth:any,callback:any){fake.smtpAuth.push(auth);callback();}
 send(envelope:any,stream:Readable,callback:any){void (async()=>{const chunks:Buffer[]=[];for await(const chunk of stream)chunks.push(Buffer.from(chunk));fake.sent.push({envelope,mime:Buffer.concat(chunks).toString()});callback(fake.smtpError,{accepted:['other@example.test'],rejected:[]});})();}
}}));
function row(uid:number){return {seq:uid,uid,size:200,headers:Buffer.from('References: <first@example.test>\r\n <second@example.test>\r\n'),flags:new Set(uid===3?[]:['\\Seen']),envelope:{subject:'Subject '+uid,from:[{address:'sender@example.test'}],to:[{address:'me@example.test'}],date:new Date('2026-01-01'),messageId:'<original@example.test>'},bodyStructure:{type:'multipart/mixed',childNodes:[{part:'1',type:'text/plain',size:5},{part:'2',type:'application/pdf',size:20,disposition:'attachment',dispositionParameters:{filename:'file.pdf'}}]}};}
function connection(provider:'qq'|'gmail'|'outlook'='qq'):MailConnection{return {account:{...mailAccountSettings({provider,address:'me@example.test'}),id:'account-a',credentialId:'secret-a',revision:1,authMethod:provider==='qq'?'password':'oauth2',createdAt:'',updatedAt:'',status:'ready'},secret:provider==='qq'?{password:'test-only'}:{oauth:{provider:provider==='gmail'?'google':'microsoft',accessToken:'test-only',refreshToken:'',expiresAt:Date.now()+60000,scope:''}}};}
const sendInput=():MailSendInput=>({draft:{id:'d',revision:1,accountId:'account-a',to:'other@example.test',cc:'',bcc:'',subject:'Hello',text:'Body',attachmentIds:[],updatedAt:''},messageId:'<fixed@example.test>',date:'2026-01-01T00:00:00Z',attachments:[{name:'test.txt',mimeType:'text/plain',bytes:Buffer.from('fixture')}]});
beforeEach(()=>{fake.connectError=null;fake.listError=null;fake.parts=[];fake.files.clear();fake.imapOptions=[];fake.smtpOptions=[];fake.smtpAuth=[];fake.downloads=[];fake.fetches=[];fake.searches=[];fake.logout=0;fake.sent=[];fake.smtpError=null;fake.uidValidity=42n;fake.rows=[3,2,1];fake.downloadBytes=Buffer.from('hello');});
afterEach(()=>vi.unstubAllGlobals());

it('normalizes provider settings, requires custom TLS endpoints, rejects plaintext or injected hosts',()=>{
 expect(MAIL_PROVIDERS.map(p=>p.id)).toEqual(expect.arrayContaining(['gmail','qq','exmail','outlook','custom']));
 expect(mailAccountSettings({provider:'qq',address:' me@example.test '})).toMatchObject({address:'me@example.test',imap:{host:'imap.qq.com',security:'tls',port:993},smtp:{host:'smtp.qq.com',security:'tls',port:465}});
 expect(()=>mailAccountSettings({provider:'custom',address:'me@example.test'})).toThrow();
 expect(()=>mailAccountSettings({provider:'custom',address:'me@example.test',imap:{host:'https://evil/x',port:143,security:'starttls'},smtp:{host:'smtp.test',port:587,security:'starttls'}})).toThrow();
 expect(()=>mailAccountSettings({provider:'qq',address:'bad\r\nBcc: someone@example.test'})).toThrow();
});
it('verifies without sending, enforces TLS and uses Gmail bearer auth',async()=>{
 const t=createMailTransport(),c=connection('gmail');c.account.imap.security='starttls';c.account.smtp.security='starttls';await t.verify(c);
 expect(fake.imapOptions[0]).toMatchObject({secure:false,doSTARTTLS:true,tls:{rejectUnauthorized:true},auth:{accessToken:'test-only'}});
 expect(fake.smtpOptions[0]).toMatchObject({requireTLS:true,tls:{rejectUnauthorized:true}});expect(fake.smtpAuth[0]).toMatchObject({method:'XOAUTH2',oauth2:{accessToken:'test-only'}});expect(fake.sent).toHaveLength(0);expect(fake.logout).toBe(1);await t.close();
});
it('pages IMAP metadata only and rejects stale or cross-account cursor/message IDs',async()=>{
 const t=createMailTransport(),c=connection(),f=(await t.folders(c))[0];const page=await t.messages(c,{folderId:f.id,limit:2});
 expect(page.items.map(m=>m.subject)).toEqual(['Subject 3','Subject 2']);expect(page.items[0]).toMatchObject({hasAttachments:true,unread:true});expect(fake.downloads).toHaveLength(0);expect(fake.fetches[0].q.source).toBeUndefined();
 const older=await t.messages(c,{folderId:f.id,limit:2,cursor:page.cursor!});expect(older.items.map(m=>m.subject)).toEqual(['Subject 1']);
 const other=structuredClone(c);other.account.id='other';await expect(t.messages(other,{folderId:f.id})).rejects.toMatchObject({status:400});
 fake.uidValidity=43n;await expect(t.messages(c,{folderId:f.id,cursor:page.cursor!})).rejects.toMatchObject({status:409});await expect(t.message(c,f.id,page.items[0].id)).rejects.toMatchObject({status:409});await t.close();
});
it('reads body parts without downloading attachments; bounds attachment bytes and checks ownership',async()=>{
 const t=createMailTransport(),c=connection(),f=(await t.folders(c))[0],id=(await t.messages(c,{folderId:f.id})).items[0].id;
 const m=await t.message(c,f.id,id);expect(m.text).toBe('hello');expect(m.attachments[0].name).toBe('file.pdf');expect(fake.downloads.map(d=>d.part)).toEqual(['1']);
 const file=await t.attachment(c,f.id,id,m.attachments[0].id);expect(file.bytes.toString()).toBe('hello');expect(fake.downloads.at(-1).part).toBe('2');
 await expect(t.attachment(c,f.id,id,'../../other')).rejects.toMatchObject({status:400});
 fake.downloadBytes=Buffer.alloc(26*1024*1024);await expect(t.attachment(c,f.id,id,m.attachments[0].id)).rejects.toMatchObject({status:413});await t.close();
});
it('sends buffer attachments, rejects non-buffer sources, and distinguishes rejection from uncertainty',async()=>{
 const t=createMailTransport(),c=connection();await expect(t.send(c,sendInput())).resolves.toEqual({messageId:'<fixed@example.test>'});expect(fake.sent[0].mime).toContain('filename=test.txt');expect(fake.sent[0].mime).toContain('Zml4dHVyZQ==');
 const invalid=sendInput();invalid.attachments[0].bytes='https://example.test/private' as unknown as Buffer;await expect(t.send(c,invalid)).rejects.toMatchObject({code:'INVALID_INPUT'});expect(fake.sent).toHaveLength(1);
 fake.smtpError=Object.assign(Error('secret SMTP transcript'),{responseCode:550,response:'550 rejected',code:'EENVELOPE'});await expect(t.send(c,sendInput())).rejects.toMatchObject({definitive:true});
 fake.smtpError=Object.assign(Error('secret SMTP transcript'),{code:'ECONNECTION',command:'DATA'});await expect(t.send(c,sendInput())).rejects.toMatchObject({definitive:false});
 await t.close();
});
function graphFolderResponse(url:string){
 return new URL(url).pathname.endsWith('/mailFolders/inbox')?Response.json({id:'inbox-id'}):
  Response.json({value:[{id:'inbox-id',displayName:'Inbox',totalItemCount:1,unreadItemCount:1}]});
}
it('Graph lists metadata and binds next links to the same account, folder and endpoint',async()=>{
 const calls:string[]=[];vi.stubGlobal('fetch',vi.fn(async(url:string)=>{calls.push(String(url));if(String(url).includes('/messages'))return Response.json({value:[{id:'m1',subject:'Graph message',from:{emailAddress:{address:'sender@example.test'}},isRead:false,hasAttachments:true}], '@odata.nextLink':'https://evil.test/steal'});return graphFolderResponse(url);}));
 const t=createMailTransport(),c=connection('outlook'),f=(await t.folders(c))[0];await expect(t.messages(c,{folderId:f.id})).rejects.toMatchObject({status:502});expect(calls.every(u=>u.startsWith('https://graph.microsoft.com/v1.0/me/'))).toBe(true);expect(calls.at(-1)).not.toMatch(/%2Cbody(?:%2C|&)/);expect(fake.imapOptions).toHaveLength(0);await t.close();
});
it('Graph pages within the owner, downloads body and attachment separately, and never follows redirects',async()=>{
 const calls:{url:string;init:any}[]=[];
 vi.stubGlobal('fetch',vi.fn(async(url:string,init:any)=>{const u=String(url);calls.push({url:u,init});
  if(u.endsWith('/$value'))return new Response('pdf bytes');
  if(u.includes('/attachments'))return Response.json({value:[{'@odata.type':'#microsoft.graph.fileAttachment',id:'a1',name:'file.pdf',size:9,contentType:'application/pdf'}]});
  if(u.includes('/messages/m1'))return Response.json({id:'m1',subject:'Graph',body:{contentType:'html',content:'<p>Hello</p>'},hasAttachments:true,internetMessageId:'<g@example.test>'});
  if(u.includes('/messages?'))return Response.json({value:[{id:'m1',subject:'Graph',hasAttachments:true}],...u.includes('skiptoken')?{}:{'@odata.nextLink':'https://graph.microsoft.com/v1.0/me/mailFolders/inbox-id/messages?$skiptoken=next'}});
  return graphFolderResponse(url);
 }));
 const t=createMailTransport(),c=connection('outlook'),f=(await t.folders(c))[0],page=await t.messages(c,{folderId:f.id});
 const next=await t.messages(c,{folderId:f.id,cursor:page.cursor!});expect(next.cursor).toBeNull();expect(calls.some(c=>c.url.includes('skiptoken'))).toBe(true);
 const m=await t.message(c,f.id,page.items[0].id);expect(m.html).toBe('<p>Hello</p>');expect(m.attachments[0].name).toBe('file.pdf');expect(calls.some(c=>c.url.endsWith('/$value'))).toBe(false);
 expect((await t.attachment(c,f.id,m.id,m.attachments[0].id)).bytes.toString()).toBe('pdf bytes');expect(calls.every(c=>c.init.redirect==='error')).toBe(true);await t.close();
});
it('Graph send uses MIME with the frozen Message-ID and maps HTTP rejection versus lost response',async()=>{
 let mode='ok';const calls:any[]=[];vi.stubGlobal('fetch',vi.fn(async(url:string,init:any)=>{calls.push({url,init});if(mode==='lost')throw new TypeError('network failed');return new Response(null,{status:mode==='reject'?403:202});}));
 const t=createMailTransport(),c=connection('outlook'),input=sendInput();input.draft.bcc='hidden@example.test';await expect(t.send(c,input)).resolves.toEqual({messageId:'<fixed@example.test>'});
 expect(calls[0].url).toBe('https://graph.microsoft.com/v1.0/me/sendMail');expect(Buffer.from(calls[0].init.body,'base64').toString()).toContain('Message-ID: <fixed@example.test>');expect(Buffer.from(calls[0].init.body,'base64').toString()).toContain('Bcc: hidden@example.test');
 mode='reject';await expect(t.send(c,sendInput())).rejects.toMatchObject({definitive:true});mode='lost';await expect(t.send(c,sendInput())).rejects.toMatchObject({definitive:false});await t.close();
});
it('never expands a truncated multibyte body beyond the shared byte cap',async()=>{
 const t=createMailTransport(),c=connection(),f=(await t.folders(c))[0],id=(await t.messages(c,{folderId:f.id})).items[0].id;
 fake.downloadBytes=Buffer.from('a'.repeat(1024*1024-1)+'😀');const m=await t.message(c,f.id,id);
 expect(m.truncated).toBe(true);expect(Buffer.byteLength(m.text+(m.html??''))).toBeLessThanOrEqual(1024*1024);await t.close();
});
it('does not label a Graph response as sent without the documented acceptance status',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>new Response('unexpected proxy body',{status:200})));
 const t=createMailTransport();await expect(t.send(connection('outlook'),sendInput())).rejects.toMatchObject({definitive:false,code:'UNCERTAIN'});await t.close();
});
it('encodes a provider message identifier containing slash as a path component',async()=>{
 const calls:string[]=[];vi.stubGlobal('fetch',vi.fn(async(url:string)=>{calls.push(String(url));if(String(url).includes('/attachments'))return Response.json({value:[]});if(String(url).includes('/messages/'))return Response.json({id:'a/b=',body:{contentType:'text',content:'ok'}});if(String(url).includes('/messages?'))return Response.json({value:[{id:'a/b='}]});return graphFolderResponse(url);}));
 const t=createMailTransport(),c=connection('outlook'),f=(await t.folders(c))[0];const p=await t.messages(c,{folderId:f.id});
 // A slash in an opaque Graph id must not become another URL segment.
 expect((await t.message(c,f.id,p.items[0].id)).text).toBe('ok');expect(calls.some(u=>u.includes('/messages/a%2Fb%3D?'))).toBe(true);await t.close();
});
it('rejects on-origin paging links that expand attachment payloads during metadata listing',async()=>{
 vi.stubGlobal('fetch',vi.fn(async(url:string)=>String(url).includes('/messages?')?Response.json({value:[],'@odata.nextLink':'https://graph.microsoft.com/v1.0/me/mailFolders/inbox-id/messages?$expand=attachments'}):graphFolderResponse(url)));
 const t=createMailTransport(),c=connection('outlook'),f=(await t.folders(c))[0];await expect(t.messages(c,{folderId:f.id})).rejects.toMatchObject({code:'BAD_RESPONSE'});await t.close();
});
it('preserves the References chain when reading a message for a reply',async()=>{
 const t=createMailTransport(),c=connection(),f=(await t.folders(c))[0],id=(await t.messages(c,{folderId:f.id})).items[0].id;
 expect((await t.message(c,f.id,id)).references).toEqual(['<first@example.test>','<second@example.test>']);expect(fake.fetches.at(-1).q.headers).toEqual(['references']);await t.close();
});

const logo=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
it.each(['qq','gmail'] as const)('embeds only referenced inline CID images for %s without changing attachment access',async provider=>{
 const t=createMailTransport(),c=connection(provider),f=(await t.folders(c))[0];
 const html='<img src="https://tracker.invalid/"><img alt="图" src="cid:icon%40example"><IMG SRC=cid:icon@example><p>cid:icon@example</p><img src="cid:file">';
 fake.parts=[{part:'1',type:'text/html'},{part:'2',type:'image/png',id:'<icon@example>',size:logo.length,disposition:'inline'},
  {part:'3',type:'image/png',id:'file',size:50,disposition:'attachment'},{part:'4',type:'image/png',id:'other',size:50}];
 fake.files.set('1',Buffer.from(html));fake.files.set('2',logo);
 const id=(await t.messages(c,{folderId:f.id})).items[0].id;
 expect(fake.downloads).toHaveLength(0);
 const body=await t.message(c,f.id,id);
 expect(body.html).toContain('src="data:image/png;base64,'+logo.toString('base64')+'"');
 expect(body.html?.match(/data:image/g)).toHaveLength(2);
 expect(body.html).toContain('<p>cid:icon@example</p>');
 expect(body.html).toContain('https://tracker.invalid/');
 expect(body.unread).toBe(true);
 expect(fake.downloads.map(d=>d.part)).toEqual(['1','2']);
 expect(fake.downloads[1].o).toMatchObject({uid:true,decodeText:false});
 expect((await t.attachment(c,f.id,id,body.attachments[0].id)).bytes).toEqual(logo);
 await t.close();
});
it('keeps the HTML when CID parts are ambiguous, corrupt, over budget or missing',async()=>{
 const t=createMailTransport(),c=connection(),f=(await t.folders(c))[0],id=(await t.messages(c,{folderId:f.id})).items[0].id;
 const html='<p>Hello</p>'+['duplicate','svg','big','wrong','lost','overflow'].map(cid=>'<img src="cid:'+cid+'">').join('');
 fake.parts=[{part:'1',type:'text/html'},...['duplicate','duplicate','svg','big','wrong','lost','overflow'].map((id,i)=>({
  part:String(i+2),type:id==='svg'?'image/svg+xml':'image/png',id,size:id==='big'?1024*1024:80}))];
 fake.files.set('1',Buffer.from(html));fake.files.set('6',Buffer.from('<svg></svg>'));
 fake.files.set('7',Error('missing'));fake.files.set('8',Buffer.concat([logo,Buffer.alloc(512*1024)]));
 expect((await t.message(c,f.id,id)).html).toBe(html);
 expect(fake.downloads.map(d=>d.part)).toEqual(['1','6','7','8']);
 const full=html.padEnd(1024*1024,'x');
 fake.files.set('1',Buffer.from(full));fake.files.set('6',logo);fake.downloads=[];
 expect((await t.message(c,f.id,id)).html===full).toBe(true);
 expect(fake.downloads.map(d=>d.part)).toEqual(['1']);
 await t.close();
});
it('bounds CID expansion even for repeated references and rejects broken image headers',async()=>{
 const t=createMailTransport(),c=connection(),f=(await t.folders(c))[0],id=(await t.messages(c,{folderId:f.id})).items[0].id;
 fake.parts=[{part:'1',type:'text/html'},{part:'2',type:'image/png',id:'logo',size:logo.length}];
 const repeated='<img src="cid:logo">'.repeat(40);
 fake.files.set('1',Buffer.from(repeated));
 fake.files.set('2',logo.subarray(0,8));
 expect((await t.message(c,f.id,id)).html).toBe(repeated);
 const full=repeated.padStart(1024*1024-160,'x');
 fake.files.set('1',Buffer.from(full));fake.files.set('2',logo);fake.downloads=[];
 const result=(await t.message(c,f.id,id)).html!;
 expect(result.match(/data:image/g)).toHaveLength(1);
 expect(Buffer.byteLength(result)).toBeLessThanOrEqual(1024*1024);
 expect(fake.downloads.map(d=>d.part)).toEqual(['1','2']);
 await t.close();
});

const observer=()=>({signal:new AbortController().signal,save:()=>[],body:()=>{}});
it.each(['qq','gmail'] as const)('reports a refused IMAP login only to the %s inbox observer',async provider=>{
 const t=createMailTransport(),c=connection(provider);
 try{
  for(const fields of [{authenticationFailed:true},{serverResponseCode:'AUTHENTICATIONFAILED'},{code:'EAUTH'}]){
   fake.connectError=Object.assign(Error('SENSITIVE'),fields);
   const error=await t.watchInbox!(c,observer()).catch(e=>e);
   expect(error).toBeInstanceOf(MailGrantRejected);
   expect(error.status).toBe(401);
   expect(error.message).not.toContain('SENSITIVE');
  }
  await expect(t.verify(c)).rejects.toMatchObject({status:422});
  await expect(t.folders(c)).rejects.toMatchObject({code:'UNAVAILABLE'});
  fake.listError=fake.connectError;fake.connectError=null;
  await expect(t.watchInbox!(c,observer())).rejects.toMatchObject({code:'UNAVAILABLE'});
 }finally{await t.close();}
});
it('keeps temporary IMAP failures retryable despite an authentication flag or misleading error text',async()=>{
 const t=createMailTransport(),c=connection('gmail');
 try{
  for(const fields of [
   {code:'ETIMEDOUT'},{code:'ECONNRESET'},{tlsFailed:true},{code:'ETHROTTLE'},{throttleReset:5000},
   {serverResponseCode:'UNAVAILABLE'},{serverResponseCode:'LIMIT'},{oauthError:{status:'429'}},
   {responseStatus:'BAD'},{authenticationFailed:false},
  ]){
   fake.connectError=Object.assign(Error('AUTHENTICATIONFAILED'),{authenticationFailed:true},fields);
   await expect(t.watchInbox!(c,observer())).rejects.toMatchObject({code:'UNAVAILABLE',status:502});
  }
 }finally{await t.close();}
});
