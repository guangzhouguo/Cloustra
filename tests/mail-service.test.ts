import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {MailService} from '../src/server/mail/service';
import {MailGrantRejected} from '../src/server/mail/oauth';
import type {MailSecret,MailSecretVault,MailTransport} from '../src/server/mail/types';
import type {MailAccountSummary,MailMessage} from '../src/shared/mail';
class Vault implements MailSecretVault{
 values=new Map<string,MailSecret>();
 async available(){return true;}
 async get(id:string){const v=this.values.get(id);if(!v)throw Error('missing');return structuredClone(v);}
 async put(id:string,v:MailSecret){this.values.set(id,structuredClone(v));}
 async replace(id:string,v:MailSecret){if(!this.values.has(id))throw Error('removed');this.values.set(id,structuredClone(v));}
 async remove(id:string){this.values.delete(id);}
}
let home:string,service:MailService,vault:Vault,transport:MailTransport,account:MailAccountSummary,sends:number;
const message:MailMessage={id:'message-one',folderId:'inbox',subject:'Original',from:[{address:'sender@example.test'}],to:[{address:'owner@example.test'}],date:null,unread:true,flagged:false,hasAttachments:false,size:10,text:'Original body',attachments:[]};
beforeEach(async()=>{
 home=await mkdtemp(join(tmpdir(),'mail-service-'));vault=new Vault();sends=0;
 transport={verify:async()=>{},folders:async()=>[{id:'inbox',name:'Inbox',path:'INBOX',role:'inbox'}],messages:async()=>({items:[message],cursor:null,source:'server',syncedAt:new Date().toISOString()}),message:async()=>message,attachment:async()=>({name:'notes.txt',mimeType:'text/plain',bytes:Buffer.from('file')}),flags:async()=>{},send:async(_connection,input)=>{sends++;return {messageId:input.messageId};},close:async()=>{}};
 service=new MailService({dataDir:home,vault,transport});
 account=await service.connect({requestId:randomUUID(),input:{provider:'custom',address:'owner@example.test',imap:{host:'imap.example.test',port:993,security:'tls'},smtp:{host:'smtp.example.test',port:465,security:'tls'}},password:'SYNTHETIC_MAIL_SECRET'});
});
afterEach(async()=>{await service.close();await rm(home,{recursive:true,force:true});});
async function prepared(){const draft=service.saveDraft({accountId:account.id,to:'reader@example.test',subject:'Hello',text:'Body'});return {draft,preview:await service.previewSend(draft.id)};}
it('shares the 20-row first request with automatic polling even when the folder ID is already known',async()=>{
 const list=vi.spyOn(transport,'messages');
 service.startInboxSync(vi.fn());
 const page=await service.messages(account.id,{folderId:'inbox',limit:20,query:''});
 expect(page).toMatchObject({hostStored:true,source:'cache',items:[message]});
 expect(list).toHaveBeenCalledTimes(1);
 expect(list.mock.calls[0][1]).toEqual({folderId:'inbox',limit:20});
 expect((await service.messages(account.id,{folderId:'inbox'},true)).source).toBe('server');
 expect(list.mock.calls[1][1]).toEqual({folderId:'inbox',limit:20});
 expect((await service.messages(account.id,{folderId:'inbox'})).hostStored).toBe(true);
 expect(list).toHaveBeenCalledTimes(2);
});
it('never returns credentials in public account metadata',async()=>{
 const wire=JSON.stringify(await service.accounts());expect(wire).not.toContain('SYNTHETIC_MAIL_SECRET');expect(wire).not.toContain('credentialId');expect(wire).not.toContain('"password":');expect(vault.values.size).toBe(1);
});
it.each(['password','oauth'] as const)('cleans up a %s credential when authorization is revoked during Keychain storage',async method=>{
 let release!:()=>void,stored!:()=>void,authorized=true;const gate=new Promise<void>(resolve=>{release=resolve;}),written=new Promise<void>(resolve=>{stored=resolve;}),put=vault.put.bind(vault),guard=()=>{if(!authorized)throw Error('revoked');};
 vault.put=async(id,secret)=>{await put(id,secret);stored();await gate;};
 const pending=method==='password'?service.connect({requestId:randomUUID(),input:{provider:'qq',address:'second@example.test'},password:'SYNTHETIC_SECOND_SECRET'},guard):service.connectOAuth('google','second@example.test',{oauth:{provider:'google',accessToken:'synthetic-access',refreshToken:'synthetic-refresh',expiresAt:Date.now()+60000,scope:'https://mail.google.com/'}},guard);
 try{await written;authorized=false;release();await expect(pending).rejects.toThrow('revoked');expect((await service.accounts()).map(a=>a.id)).toEqual([account.id]);expect(vault.values.size).toBe(1);}finally{release();await pending.catch(()=>{});}
});
it('does not send again after acceptance becomes uncertain or the service restarts',async()=>{
 transport.send=async()=>{sends++;throw Object.assign(Error('SYNTHETIC_MAIL_SECRET'),{definitive:false});};
 const {draft,preview}=await prepared(),input={requestId:randomUUID(),revision:draft.revision,confirmationHash:preview.confirmationHash};
 const result=await service.send(draft.id,input);expect(result.status).toBe('uncertain');expect(JSON.stringify(result)).not.toContain('SYNTHETIC_MAIL_SECRET');
 await service.close();service=new MailService({dataDir:home,vault,transport});
 expect((await service.send(draft.id,input)).status).toBe('uncertain');expect(sends).toBe(1);
});
it('returns the same in-flight receipt when the confirm button is retried concurrently',async()=>{
 let finish!:(value:{messageId:string})=>void;
 transport.send=async(_connection,input)=>{sends++;return new Promise(resolve=>{finish=resolve;});};
 const {draft,preview}=await prepared(),input={requestId:randomUUID(),revision:draft.revision,confirmationHash:preview.confirmationHash};
 const first=service.send(draft.id,input);await vi.waitFor(()=>expect(sends).toBe(1));
 expect((await service.send(draft.id,input)).status).toBe('sending');finish({messageId:'accepted'});
 expect((await first).status).toBe('sent');expect(sends).toBe(1);
});
it('requires a new preview after a draft changes and rejects header injection',async()=>{
 const {draft,preview}=await prepared();const {updatedAt:_,...editable}=draft;service.saveDraft({...editable,text:'edited'});
 await expect(service.send(draft.id,{requestId:randomUUID(),revision:draft.revision,confirmationHash:preview.confirmationHash})).rejects.toThrow(/变化/);expect(sends).toBe(0);
 expect(()=>service.saveDraft({...editable,revision:2,subject:'Hello\r\nBcc: injected@example.test'})).toThrow();
});
it('does not publish a late message after the account is removed',async()=>{
 let finish!:(value:MailMessage)=>void,started=false;
 transport.message=async()=>{started=true;return new Promise(resolve=>{finish=resolve;});};
 const reading=service.message(account.id,'inbox','message-one');await vi.waitFor(()=>expect(started).toBe(true));
 await service.removeAccount(account.id);finish(message);
 await expect(reading).rejects.toThrow(/不存在|变化|移除/);expect(await service.accounts()).toEqual([]);expect(vault.values.size).toBe(0);
});
it('requires an explicit per-account Agent grant before reading or drafting',async()=>{
 expect(()=>service.assertAgent(account.id)).toThrow(/Agent/);
 service.setAgent(account.id,true);expect(service.assertAgent(account.id).id).toBe(account.id);
 service.setAgent(account.id,false);expect(()=>service.assertAgent(account.id)).toThrow(/Agent/);
});
it('does not let a new request ID resend an uncertain revision',async()=>{
 transport.send=async()=>{sends++;throw Object.assign(Error('lost'),{definitive:false});};
 const {draft,preview}=await prepared();
 await service.send(draft.id,{requestId:randomUUID(),revision:draft.revision,confirmationHash:preview.confirmationHash});
 await expect(service.send(draft.id,{requestId:randomUUID(),revision:draft.revision,confirmationHash:preview.confirmationHash})).rejects.toThrow(/发送|核对/);expect(sends).toBe(1);
});
it('drains a pending send before closing the receipt database',async()=>{
 let finish!:()=>void;transport.send=async()=>{sends++;return new Promise((_resolve,reject)=>{finish=()=>reject(Object.assign(Error('cancelled'),{definitive:false}));});};
 transport.close=async()=>{finish?.();};
 const {draft,preview}=await prepared(),work=service.send(draft.id,{requestId:randomUUID(),revision:draft.revision,confirmationHash:preview.confirmationHash});await vi.waitFor(()=>expect(sends).toBe(1));
 await service.close();expect((await work).status).toBe('uncertain');
});

it('checks Gmail app password length before connecting and strips grouping spaces before storage',async()=>{
 const verify=vi.spyOn(transport,'verify');
 const request={requestId:randomUUID(),input:{provider:'gmail' as const,address:'owner@gmail.com'}};
 expect(()=>service.connect({...request,password:'too-short'})).toThrow('16');
 expect(verify).not.toHaveBeenCalled();
 expect(vault.values.size).toBe(1);
 await service.connect({...request,password:'abcd efgh ijkl mnop'});
 expect(verify).toHaveBeenCalledWith(expect.objectContaining({secret:{password:'abcdefghijklmnop'}}));
 expect([...vault.values.values()].at(-1)).toEqual({password:'abcdefghijklmnop'});
});

async function rejectedAccount(provider:'qq'|'gmail'='qq'){
 await service.removeAccount(account.id);
 account=await service.connect({requestId:randomUUID(),input:{provider,address:'owner@example.test',label:'Original',agentEnabled:true},password:'abcdefghijklmnop'});
 const watch=vi.fn<NonNullable<MailTransport['watchInbox']>>(async(c,sink)=>{
  if(c.secret.password==='abcdefghijklmnop'){
   sink.save({folderId:'inbox',folders:await transport.folders(c),page:await transport.messages(c,{folderId:'inbox'})});
   sink.body(message);
   throw new MailGrantRejected();
  }
  if(sink.previous)sink.save(sink.previous);
 });
 transport.watchInbox=watch;
 service.startInboxSync(vi.fn());
 await vi.waitFor(async()=>expect((await service.accounts())[0]).toMatchObject({status:'needs-login',inboxSummary:{bodyCount:1}}));
 const request={requestId:randomUUID(),input:{provider,address:'OWNER@example.test',agentEnabled:false,label:'Override'},password:'qrstuvwxyz123456',reconnectAccountId:account.id};
 return {request,watch};
}
it('keeps archived bodies while changing Agent access during an outage and drops stale page cursors',async()=>{
 const original=transport.messages;
 transport.messages=async(...args)=>({...await original(...args),cursor:'bound-to-first-grant'});
 const {request}=await rejectedAccount();
 service.setAgent(account.id,false);
 expect(await service.accounts()).toMatchObject([{agentEnabled:false,status:'needs-login',inboxSummary:{bodyCount:1}}]);
 await expect(service.message(account.id,'inbox',message.id)).resolves.toMatchObject({text:message.text});
 await service.connect(request);
 const page=await service.messages(account.id,{folderId:'inbox',limit:20});
 expect(page.items[0]?.id).toBe(message.id);
 expect(page.cursor).toBeNull();
});
it('keeps QQ credentials paused after restart and reconnects in place with a verified replacement',async()=>{
 const {request,watch}=await rejectedAccount();
 const {draft,preview}=await prepared();
 await service.close();
 service=new MailService({dataDir:home,vault,transport});
 service.startInboxSync(vi.fn());
 expect(await service.accounts()).toMatchObject([{status:'needs-login'}]);
 await expect(service.message(account.id,'inbox',message.id)).resolves.toMatchObject({text:message.text});
 await expect(service.folders(account.id,true)).rejects.toMatchObject({status:401});
 expect(watch).toHaveBeenCalledTimes(1);
 expect(service.assertReconnect(account.id,'qq',account.revision)).toMatchObject({id:account.id,status:'needs-login'});
 const verify=vi.spyOn(transport,'verify');
 for(const input of [{address:'other@example.test'},{provider:'gmail' as const},{username:'other@example.test'}]){
  await expect(service.connect({...request,input:{...request.input,...input}})).rejects.toMatchObject({status:409});
 }
 expect(verify).not.toHaveBeenCalled();
 const result=await service.connect(request);
 expect(result).toMatchObject({id:account.id,address:account.address,label:'Original',agentEnabled:true,status:'ready',revision:2});
 expect(result).not.toHaveProperty('credentialId');
 expect(result).not.toHaveProperty('lastError');
 expect([...vault.values.values()]).toEqual([{password:request.password}]);
 await vi.waitFor(()=>expect(watch).toHaveBeenCalledTimes(2));
 expect(watch.mock.calls[1][1].previous?.page.items[0].id).toBe(message.id);
 expect(service.draft(draft.id)).toEqual(draft);
 expect(await service.accounts()).toMatchObject([{status:'ready',inboxSummary:{bodyCount:1}}]);
 await expect(service.send(draft.id,{requestId:randomUUID(),revision:draft.revision,confirmationHash:preview.confirmationHash})).rejects.toMatchObject({status:409});
 expect(sends).toBe(0);
 await expect(service.connect(request)).rejects.toMatchObject({status:409});
 expect(verify).toHaveBeenCalledOnce();
});
it('allows a verified Google grant to restore a rejected Gmail account and preserves the host inbox',async()=>{
 const {watch}=await rejectedAccount('gmail');
 const oauth={provider:'google' as const,accessToken:'synthetic',refreshToken:'renewed',expiresAt:Date.now()+3600000,scope:'https://mail.google.com/'};
 const guard=()=>service.assertReconnect(account.id,'gmail',account.revision);
 await expect(service.connectOAuth('google','OWNER@example.test',{oauth})).rejects.toMatchObject({status:409});
 const restored=await service.connectOAuth('google','OWNER@example.test',{oauth},guard,account.address);
 expect(restored).toMatchObject({id:account.id,authMethod:'oauth2',agentEnabled:true,status:'ready'});
 await vi.waitFor(()=>expect(watch).toHaveBeenCalledTimes(2));
 expect(await service.accounts()).toMatchObject([{inboxSummary:{bodyCount:1}}]);
 expect([...vault.values.values()]).toEqual([{oauth}]);
});
it('does not repeatedly present a rejected Google access token to IMAP',async()=>{
 await service.removeAccount(account.id);
 const oauth={provider:'google' as const,accessToken:'synthetic',refreshToken:'fixture',expiresAt:Date.now()+3600000,scope:'https://mail.google.com/'};
 account=await service.connectOAuth('google','owner@example.test',{oauth});
 service.setOAuth({credentials:a=>vault.get(a.credentialId),capabilities:()=>({google:true,microsoft:false}),close:()=>{}});
 const watch=vi.fn(async()=>{throw new MailGrantRejected();});
 transport.watchInbox=watch;
 vi.useFakeTimers();
 try{
  service.startInboxSync(vi.fn());
  await vi.advanceTimersByTimeAsync(600_000);
  expect(await service.accounts()).toMatchObject([{status:'needs-login'}]);
  expect(watch).toHaveBeenCalledTimes(1);
 }finally{vi.useRealTimers();}
});
it('rejects a second reconnect while another verification is still in progress',async()=>{
 const {request}=await rejectedAccount();
 let finish!:()=>void;
 transport.verify=()=>new Promise<void>(resolve=>{finish=resolve;});
 const first=service.connect(request);
 try{
  await expect(service.connect({...request,requestId:randomUUID(),password:'different'})).rejects.toMatchObject({status:409});
 }finally{finish();await first;}
 expect([...vault.values.values()]).toEqual([{password:request.password}]);
});
it('pauses a grant rejected by an interactive refresh and does not resubmit it on a later operation',async()=>{
 await service.removeAccount(account.id);
 const oauth={provider:'google' as const,accessToken:'synthetic',refreshToken:'fixture',expiresAt:0,scope:'https://mail.google.com/'};
 account=await service.connectOAuth('google','owner@example.test',{oauth});
 const credentials=vi.fn(async()=>{throw new MailGrantRejected('refresh');});
 service.setOAuth({credentials,capabilities:()=>({google:true,microsoft:false}),close:()=>{}});
 await expect(service.folders(account.id,true)).rejects.toMatchObject({status:401});
 expect(await service.accounts()).toMatchObject([{status:'needs-login'}]);
 await expect(service.folders(account.id,true)).rejects.toMatchObject({status:401});
 expect(credentials).toHaveBeenCalledOnce();
});
it.each(['verify','revoke','remove','change-agent'] as const)('does not overwrite an account or retain a staged credential when reconnect races %s',async reason=>{
 const {request}=await rejectedAccount();
 const initial=[...vault.values.entries()];
 const put=vault.put.bind(vault);
 let authorized=true;
 transport.verify=async()=>{if(reason==='verify')throw Error('unverified');};
 vault.put=async(id,secret)=>{
  await put(id,secret);
  if(reason==='revoke')authorized=false;
  if(reason==='remove')await service.removeAccount(account.id);
  if(reason==='change-agent')service.setAgent(account.id,false);
 };
 await expect(service.connect(request,()=>{if(!authorized)throw Error('revoked');})).rejects.toThrow();
 expect([...vault.values.entries()]).toEqual(reason==='remove'?[]:initial);
 if(reason==='remove')expect(await service.accounts()).toEqual([]);
 else expect(await service.accounts()).toMatchObject([{id:account.id,status:'needs-login',agentEnabled:reason!=='change-agent'}]);
});
