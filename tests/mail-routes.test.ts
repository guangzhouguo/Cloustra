import {afterEach,beforeEach,expect,it} from 'vitest';
import {mkdtemp,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {MailService} from '../src/server/mail/service';
import type {MailSecret,MailTransport} from '../src/server/mail/types';
import type {RemoteContext,RemoteOutcome} from '../src/server/remote/types';
import {matchRemoteCall,remoteContract} from '../src/shared/remote/registry';
import type {MailAccountSummary} from '../src/shared/mail';
import {createMailHandlers} from '../src/server/remote/mail';
import {executableHandlers} from '../src/server/remote/domain';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {MailError} from '../src/server/mail/errors';
let root:string,mail:MailService,store:Store,server:ReturnType<typeof createServer>,app:ReturnType<typeof createApp>,origin:string;
const context:RemoteContext={accessMode:'local',csrfToken:'mail-route-fixture',signal:new AbortController().signal,assertAuthorized(){}};
const input={provider:'qq' as const,address:'owner@qq.com'},values=new Map<string,MailSecret>();
beforeEach(async()=>{
 root=await mkdtemp(join(tmpdir(),'mail-route-'));values.clear();
 const transport:MailTransport={verify:async()=>{},folders:async()=>[],messages:async()=>({items:[],cursor:null,source:'server',syncedAt:'2026-11-08T00:00:00Z'}),message:async()=>{throw Error('SYNTHETIC_PRIVATE_SECRET');},attachment:async()=>({name:'notes.txt',mimeType:'text/plain',bytes:Buffer.from('bytes')}),flags:async()=>{},send:async(_c,v)=>({messageId:v.messageId}),close:async()=>{}};
 mail=new MailService({dataDir:root,transport,vault:{available:async()=>true,get:async id=>values.get(id)!,put:async(id,v)=>{values.set(id,v);},replace:async(id,v)=>{values.set(id,v);},remove:async id=>{values.delete(id);}}});
 store=new Store(join(root,'state.sqlite'));
 app=createApp({mail,store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),dataDir:root,projectRoot:resolve('.'),credentialConfigured:false,token:'mail-route-fixture',runtime:{send:async(input)=>store.createTask(input).task,stop:async()=>{},close:async()=>{}}});
 server=createServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));origin=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
});
afterEach(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));app.locals.closeUploadTransfers();await mail.close();store.close();await rm(root,{recursive:true,force:true});});
const http=(method:string,path:string,body?:unknown,token=true)=>fetch(origin+path,{method,headers:{...(token?{'X-Butler-Token':'mail-route-fixture'}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
async function direct(method:string,path:string,body?:unknown,mode:RemoteContext['accessMode']='local'):Promise<RemoteOutcome>{const call=matchRemoteCall(method,path,body);expect(call).not.toBeNull();return app.locals.executeRemote(call,{...context,accessMode:mode});}
async function connect(){const r=await http('POST','/api/mail/accounts',{requestId:randomUUID(),input,password:'SYNTHETIC_PRIVATE_SECRET'});expect(r.status).toBe(200);return r.json() as Promise<MailAccountSummary>;}
it('uses actual HTTP and remote dispatcher with no-store metadata and no credential payload',async()=>{
 const account=await connect(),r=await http('GET','/api/mail/accounts');expect(r.headers.get('cache-control')).toContain('no-store');const value=await r.json();expect(value.accounts[0].id).toBe(account.id);expect(JSON.stringify(value)).not.toMatch(/SYNTHETIC_PRIVATE_SECRET|credentialId/);expect(await direct('GET','/api/mail/accounts')).toMatchObject({kind:'json',status:200,body:value});
 expect(remoteContract('mail.connect')?.receiptOwner).toBe('domain');
});
it('allows authorized paired setup, removal and explicit Agent grants while keeping loopback OAuth local',async()=>{
 for(const mode of ['remote','public'] as const){
  const connected=await direct('POST','/api/mail/accounts',{requestId:randomUUID(),input,password:'SYNTHETIC_PRIVATE_SECRET'},mode);expect(connected).toMatchObject({status:200});if(connected.kind!=='json')throw Error('Expected account');const account=connected.body as MailAccountSummary;
  expect(account.agentEnabled).toBe(false);expect(await direct('POST',`/api/mail/accounts/${account.id}/agent`,{enabled:true},mode)).toMatchObject({status:200,body:{agentEnabled:true}});expect(await direct('GET',`/api/mail/accounts/${account.id}/folders`,undefined,mode)).toMatchObject({status:200});
  expect(await direct('GET','/api/mail/capabilities',undefined,mode)).toMatchObject({status:200,body:{canConfigure:true,oauth:{google:false,microsoft:false}}});
  expect(await direct('POST','/api/mail/oauth/start',{provider:'google'},mode)).toMatchObject({status:403});expect(await direct('GET','/api/mail/oauth/status?flowId='+randomUUID(),undefined,mode)).toMatchObject({status:403});
  expect(await direct('DELETE',`/api/mail/accounts/${account.id}`,{},mode)).toMatchObject({status:200});
 }
 expect((await http('POST','/api/mail/drafts',{accountId:randomUUID(),to:'a@example.test',subject:'Hi',text:'Body'},false)).status).toBe(403);
});
it('uses configured remote OAuth capability and binds start/status to the authenticated device rather than the request body',async()=>{
 const flowId=randomUUID(),owners=new Map<string,string>(),oauth={capabilities:(remote=false)=>({google:true,microsoft:!remote}),start:async(_provider:'google'|'microsoft',owner='local')=>{owners.set(flowId,owner);return {flowId,authorizationUrl:'https://accounts.google.com/synthetic',expiresAt:'2099-01-01T00:00:00Z'};},status:(id:string,owner='local')=>{if(owners.get(id)!==owner)throw new MailError('授权归属不符。',403);return {status:'pending' as const};}};
 const execute=createRemoteDispatcher(executableHandlers(createMailHandlers(mail,oauth))),remote={...context,accessMode:'public' as const,csrfToken:'first-device'},invoke=(method:string,path:string,body?:unknown,ctx=remote)=>execute(matchRemoteCall(method,path,body)!,ctx);
 expect(await invoke('GET','/api/mail/capabilities')).toMatchObject({status:200,body:{canConfigure:true,oauth:{google:true,microsoft:false}}});
 expect(await invoke('POST','/api/mail/oauth/start',{provider:'google'})).toMatchObject({status:200,body:{flowId}});expect(owners.get(flowId)).toMatch(/^public:[a-f0-9]{64}$/);expect(owners.get(flowId)).not.toContain('first-device');
 expect(await invoke('GET','/api/mail/oauth/status?flowId='+flowId)).toMatchObject({status:200,body:{status:'pending'}});
 expect(await invoke('GET','/api/mail/oauth/status?flowId='+flowId,undefined,{...remote,csrfToken:'second-device'})).toMatchObject({status:403});
 expect(await invoke('POST','/api/mail/oauth/start',{provider:'google',owner:'local'})).toMatchObject({status:400});
 expect(await invoke('POST','/api/mail/oauth/start',{provider:'google',setupDesktop:true})).toMatchObject({status:403});
 expect(await invoke('POST','/api/mail/oauth/start',{provider:'google',setupDesktop:true,path:'/tmp/not-permitted'})).toMatchObject({status:400});
});
it('returns safe read failures and downloads attachment bytes through the real file response path',async()=>{
 const a=await connect(),path=`/api/mail/accounts/${a.id}`;
 const error=await http('GET',path+'/messages/msg?folderId=inbox');expect(error.status).toBe(503);expect(await error.text()).not.toContain('SYNTHETIC_PRIVATE_SECRET');
 const bytes=await http('GET',path+'/attachments/attachment?folderId=inbox&messageId=msg');expect(bytes.status).toBe(200);expect(bytes.headers.get('content-disposition')).toContain('attachment');expect(await bytes.text()).toBe('bytes');
});
it('requires a saved revision and explicit preview hash before sending over HTTP',async()=>{
 const a=await connect(),draftResponse=await http('POST','/api/mail/drafts',{accountId:a.id,to:'a@example.test',subject:'Hi',text:'Body'}),draft=await draftResponse.json();expect(draftResponse.status).toBe(200);
 const preview=await(await http('POST',`/api/mail/drafts/${draft.id}/preview`,{})).json(),request={requestId:randomUUID(),revision:draft.revision,confirmationHash:preview.confirmationHash};
 const sent=await http('POST',`/api/mail/drafts/${draft.id}/send`,request);expect((await sent.json()).status).toBe('sent');
 const retry=await direct('POST',`/api/mail/drafts/${draft.id}/send`,request);expect(retry).toMatchObject({status:200,body:{status:'sent'}});
 expect(await(await http('GET',`/api/mail/sends?accountId=${a.id}`)).json()).toMatchObject({total:1});
});
