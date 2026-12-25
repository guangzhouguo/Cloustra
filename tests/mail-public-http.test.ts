import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {request as httpRequest,type IncomingHttpHeaders} from 'node:http';
import {randomUUID,createHash} from 'node:crypto';
import {MailOAuth,MailGrantRejected} from '../src/server/mail/oauth';
import {matchRemoteCall} from '../src/shared/remote/registry';
import {createApp} from '../src/server/app';
import {createPublicServer} from '../src/server/public-routes';
import {PublicAccess} from '../src/server/public-access';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {MailService} from '../src/server/mail/service';
import type {MailSecret,MailTransport} from '../src/server/mail/types';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{vi.unstubAllGlobals();for(const close of cleanup.splice(0))await close();});
const password='SYNTHETIC_MAIL_APP_PASSWORD',accountInput={provider:'qq',address:'owner@example.test'};
async function fixture(verify:()=>Promise<void>=async()=>{},withOAuth=false){
 const root=await mkdtemp(join(tmpdir(),'mail-public-http-')),origin='https://butler.example.test',basePath='/computers/'+randomUUID();
 await writeFile(join(root,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'s'.repeat(43)}),{mode:0o600});
 const values=new Map<string,MailSecret>(),transport:MailTransport={verify,folders:async()=>[],messages:async()=>({items:[],cursor:null,source:'server',syncedAt:'2026-11-08T00:00:00Z'}),message:async()=>{throw Error(password);},attachment:async()=>({name:'fixture.txt',mimeType:'text/plain',bytes:Buffer.from('fixture')}),flags:async()=>{},send:async(_c,v)=>({messageId:v.messageId}),close:async()=>{}};
 const mail=new MailService({dataDir:root,transport,vault:{available:async()=>true,get:async id=>values.get(id)!,put:async(id,value)=>{values.set(id,value);},replace:async(id,value)=>{values.set(id,value);},remove:async id=>{values.delete(id);}}});
 const store=new Store(join(root,'state.sqlite')),access=new PublicAccess({dataDir:root,origin,basePath});
 const oauth=withOAuth?new MailOAuth({vault:{available:async()=>true,get:async id=>values.get(id)!,put:async()=>{},replace:async()=>{},remove:async()=>{}},config:{googleClientId:'owned-client',googleClientSecret:'owned-secret',googleRedirectUri:origin+basePath+'/api/mail/oauth/callback'},onConnected:(provider,address,secret,authorize,expectedAddress)=>mail.connectOAuth(provider,address,secret,authorize,expectedAddress)}):undefined;
 if(oauth)mail.setOAuth(oauth);
 const app=createApp({mail,mailOAuth:oauth,store,adapter:new CodexAdapter({codexHome:join(root,'empty')}),projectRoot:root,dataDir:root,credentialConfigured:false,token:'mail-public-local',publicAccess:access,runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createPublicServer(app);await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));app.locals.closeUploadTransfers();await mail.close();store.close();await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:20});});
 const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 const request=(path:string,method='GET',headers:Record<string,string>={},body?:unknown)=>new Promise<{status:number;body:any;headers:IncomingHttpHeaders}>((resolve,reject)=>{
  const payload=body===undefined?undefined:JSON.stringify(body);
  const req=httpRequest(base+path,{method,agent:false,headers:{Host:'butler.example.test',Origin:origin,'Content-Type':'application/json',...(payload?{'Content-Length':String(Buffer.byteLength(payload))}:{}),...headers}},res=>{const chunks:Buffer[]=[];res.on('data',chunk=>chunks.push(chunk));res.on('error',reject);res.on('end',()=>{const text=Buffer.concat(chunks).toString();let body:unknown=text;try{body=text?JSON.parse(text):null;}catch{/* OAuth callback is deliberately plain text. */}resolve({status:res.statusCode!,body,headers:res.headers});});});req.on('error',reject);req.end(payload);
 });
 const pair=await request('/api/mobile/pair','POST',{}, {invite:access.createInvite().token,deviceName:'Synthetic phone'});expect(pair.status).toBe(200);
 const Cookie=pair.headers['set-cookie']![0].split(';')[0],bootstrap=await request('/api/bootstrap','GET',{Cookie});expect(bootstrap.status).toBe(200);
 const headers={Cookie,'X-Butler-Token':bootstrap.body.csrfToken as string};
 const connect=()=>request('/api/mail/accounts','POST',headers,{requestId:randomUUID(),input:accountInput,password});
 return {root,mail,oauth,app,access,values,request,headers,connect,transport};
}
it('completes a public OAuth callback after the starting direct peer disconnects, but rejects a revoked pairing',async()=>{
 const f=await fixture(undefined,true),session=f.access.getSession(f.headers.Cookie)!,owner='public:'+createHash('sha256').update(session.csrfToken).digest('hex');
 let peerAlive=true;
 const principal=f.app.locals.fileSocketPrincipal({publicSessionId:session.id},false);expect(principal).toBeTruthy();
 const context={accessMode:'public' as const,principal,csrfToken:session.csrfToken,signal:new AbortController().signal,assertAuthorized(){if(!peerAlive||!f.access.isSessionValid(session.id))throw Error('peer unavailable');}};
 const start=await f.app.locals.executeRemote(matchRemoteCall('POST','/api/mail/oauth/start',{provider:'google'})!,context);expect(start.status).toBe(200);
 const flow=start.body,state=new URL(flow.authorizationUrl).searchParams.get('state')!;peerAlive=false;
 vi.stubGlobal('fetch',async(input:string)=>String(input).includes('/token')?Response.json({access_token:'synthetic-access',refresh_token:'synthetic-refresh',expires_in:3600,token_type:'Bearer'}):Response.json({email:'oauth@example.test',email_verified:true}));
 const callback=await f.request('/api/mail/oauth/callback?'+new URLSearchParams({state,code:'synthetic-code'}));expect(callback.status).toBe(200);expect(callback.headers['cache-control']).toContain('no-store');
 await vi.waitFor(()=>expect(f.oauth!.status(flow.flowId,owner).status).toBe('connected'));expect(await f.mail.accounts()).toHaveLength(1);
 peerAlive=true;const next=await f.app.locals.executeRemote(matchRemoteCall('POST','/api/mail/oauth/start',{provider:'google'})!,context);expect(next.status).toBe(200);const nextState=new URL(next.body.authorizationUrl).searchParams.get('state')!;
 f.access.revoke(session.id);const revoked=await f.request('/api/mail/oauth/callback?'+new URLSearchParams({state:nextState,code:'revoked-code'}));expect(revoked.status).toBe(403);expect(f.oauth!.status(next.body.flowId,owner).status).toBe('failed');expect(await f.mail.accounts()).toHaveLength(1);
});
it('lets a paired phone connect, list, explicitly grant Agent access and remove a mailbox through public HTTP',async()=>{
 const f=await fixture(),cap=await f.request('/api/mail/capabilities','GET',f.headers);expect(cap).toMatchObject({status:200,body:{available:true,canConfigure:true,oauth:{google:false,microsoft:false}}});
 const connected=await f.connect();expect(connected.status).toBe(200);expect(connected.headers['cache-control']).toContain('no-store');const account=connected.body;
 expect(account.agentEnabled).toBe(false);const listed=await f.request('/api/mail/accounts','GET',f.headers);expect(listed).toMatchObject({status:200,body:{accounts:[{id:account.id}]}});
 const granted=await f.request(`/api/mail/accounts/${account.id}/agent`,'POST',f.headers,{enabled:true});expect(granted).toMatchObject({status:200,body:{agentEnabled:true}});
 expect((await f.request(`/api/mail/accounts/${account.id}/folders`,'GET',f.headers)).status).toBe(200);
 const denied=await f.request(`/api/mail/accounts/${account.id}/agent`,'POST',f.headers,{enabled:false});expect(denied).toMatchObject({status:200,body:{agentEnabled:false}});
 expect((await f.request(`/api/mail/accounts/${account.id}`,'DELETE',f.headers,{})).status).toBe(200);expect((await f.request('/api/mail/accounts','GET',f.headers)).body.accounts).toEqual([]);expect(f.values.size).toBe(0);
});
it('requires live pairing and CSRF for account changes without accepting a local token remotely',async()=>{
 const f=await fixture(),connectBody={requestId:randomUUID(),input:accountInput,password};
 expect((await f.request('/api/mail/accounts')).status).toBe(401);expect((await f.request('/api/mail/accounts','POST',{},connectBody)).status).toBe(401);
 for(const token of ['', 'wrong','mail-public-local'])expect((await f.request('/api/mail/accounts','POST',{...f.headers,'X-Butler-Token':token},connectBody)).status).toBe(403);
 const connected=await f.connect();expect(connected.status).toBe(200);const path='/api/mail/accounts/'+connected.body.id;
 expect((await f.request(path+'/agent','POST',{Cookie:f.headers.Cookie},{enabled:true})).status).toBe(403);expect((await f.request(path,'DELETE',{Cookie:f.headers.Cookie},{})).status).toBe(403);expect((await f.mail.accounts())[0].agentEnabled).toBe(false);
 f.access.revoke(f.access.getSession(f.headers.Cookie)!.id);expect((await f.request('/api/mail/accounts','GET',f.headers)).status).toBe(401);expect((await f.request(path,'DELETE',f.headers,{})).status).toBe(401);expect(await f.mail.accounts()).toHaveLength(1);
});
it('rejects unregistered or malformed mail paths and remote loopback OAuth endpoints',async()=>{
 const f=await fixture();for(const [method,path] of [
  ['GET','/api/mail/oauth/callback'],['GET','/api/mail/secrets'],['POST','/api/mail/accounts/all'],['DELETE','/api/mail/accounts/not-a-uuid'],['GET','/api/mail/accounts/'+randomUUID()+'/folders/extra'],['GET','/api/mail/accounts/'+randomUUID()+'/messages/%2f'],['GET','/api/mail/accounts/'+randomUUID()+'/messages/%252f'],['PUT','/api/mail/accounts'],
 ])expect((await f.request(path,method,f.headers,method==='GET'?undefined:{})).status,path).toBe(403);
 expect((await f.request('/api/mail/oauth/start','POST',f.headers,{provider:'google'})).status).toBe(403);expect((await f.request('/api/mail/oauth/status?flowId='+randomUUID(),'GET',f.headers)).status).toBe(403);
 expect(await f.mail.accounts()).toEqual([]);
});
it('does not commit an account or password when the pairing is revoked during server verification',async()=>{
 let release!:()=>void,started!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;}),verification=new Promise<void>(resolve=>{started=resolve;}),f=await fixture(async()=>{started();await gate;});
 const pending=f.connect();try{await verification;f.access.revoke(f.access.getSession(f.headers.Cookie)!.id);release();expect((await pending).status).toBe(403);expect(await f.mail.accounts()).toEqual([]);expect(f.values.size).toBe(0);}finally{release();await pending;}
});
it('never returns or persists passwords in account metadata, generic receipts, diagnostics or validation errors',async()=>{
 const f=await fixture(),connected=await f.connect();expect(connected.status).toBe(200);expect([...f.values.values()]).toEqual([{password}]);
 const responses=[connected,await f.request('/api/mail/accounts','GET',f.headers),await f.request(`/api/mail/accounts/${connected.body.id}/messages/message?folderId=inbox`,'GET',f.headers),await f.request('/api/mail/accounts','POST',f.headers,{requestId:randomUUID(),input:accountInput,password,unexpected:true})];
 expect(responses[2].status).toBe(503);expect(responses[3].status).toBe(400);for(const response of responses)expect(JSON.stringify(response.body)).not.toMatch(/SYNTHETIC_MAIL_APP_PASSWORD|credentialId/);
 const contents:Buffer[]=[];const scan=async(directory:string)=>{for(const entry of await readdir(directory,{withFileTypes:true})){const path=join(directory,entry.name);if(entry.isDirectory())await scan(path);else if(entry.isFile())contents.push(await readFile(path));}};await scan(f.root);expect(contents.length).toBeGreaterThan(0);expect(Buffer.concat(contents).includes(Buffer.from(password))).toBe(false);
});


it.each(['restore','removed'])('binds a public Gmail reconnect callback to the original mailbox (%s)',async mode=>{
 const f=await fixture(undefined,true);
 const session=f.access.getSession(f.headers.Cookie)!;
 const owner='public:'+createHash('sha256').update(session.csrfToken).digest('hex');
 const account=await f.mail.connect({requestId:randomUUID(),input:{provider:'gmail',address:'reader@gmail.com'},password:'abcdefghijklmnop'});
 f.transport.watchInbox=async(c,sink)=>{
  if(c.secret.password)throw new MailGrantRejected();
  await new Promise<void>(resolve=>sink.signal.addEventListener('abort',()=>resolve(),{once:true}));
 };
 f.mail.startInboxSync(()=>{});
 await vi.waitFor(async()=>expect((await f.mail.accounts())[0].status).toBe('needs-login'));
 const start=await f.request('/api/mail/oauth/start','POST',f.headers,{provider:'google',reconnectAccountId:account.id});
 expect(start.status).toBe(200);
 const state=new URL(start.body.authorizationUrl).searchParams.get('state')!;
 if(mode==='removed')await f.mail.removeAccount(account.id);
 const provider=vi.fn(async(input:string)=>String(input).includes('/token')
  ?Response.json({access_token:'synthetic-access',refresh_token:'synthetic-refresh',expires_in:3600,token_type:'Bearer'})
  :Response.json({email:account.address,email_verified:true}));
 vi.stubGlobal('fetch',provider);
 const callback=await f.request('/api/mail/oauth/callback?'+new URLSearchParams({state,code:'fixture-code'}));
 if(mode==='removed'){
  expect(callback.status).toBe(403);
  expect(provider).not.toHaveBeenCalled();
  expect(await f.mail.accounts()).toEqual([]);
 }else{
  expect(callback.status).toBe(200);
  await vi.waitFor(()=>expect(f.oauth!.status(start.body.flowId,owner).status).toBe('connected'));
  expect(await f.mail.accounts()).toMatchObject([{id:account.id,address:account.address,authMethod:'oauth2',status:'ready'}]);
 }
});
