import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer,request as httpRequest} from 'node:http';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {chatGptWindowOwner,createChatGptBrowserHandlers} from '../src/server/remote/chatgpt-browser.js';
import {remoteContract,validateRemoteCall} from '../src/shared/remote/registry.js';
import type {RemoteContext} from '../src/server/remote/types.js';
import type {ChatGptBrowserService} from '../src/server/browser/chatgpt/service.js';
import {ChatGptBrowserService as LoginService} from '../src/server/browser/chatgpt/service.js';
import {ChatGptBrowserHost} from '../src/server/browser/chatgpt/host.js';
import {ChatGptBrowserStore} from '../src/server/browser/chatgpt/store.js';
import {PublicAccess,publicSessionCookie} from '../src/server/public-access.js';
import {createPublicServer} from '../src/server/public-routes.js';
import {MobileAccess,mobileSessionCookie} from '../src/server/mobile-access.js';

it('requires trusted paired context and rejects self-reported ownership on both transports',async()=>{
 const context:RemoteContext={accessMode:'public',csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}};
 expect(()=>chatGptWindowOwner(context)).toThrow();
 expect(()=>chatGptWindowOwner({...context,accessMode:'remote'})).toThrow();
 expect(chatGptWindowOwner({...context,accessMode:'local'})).toEqual({kind:'local'});
 const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://phone.test',preview:false};
 expect(chatGptWindowOwner({...context,principal})).toEqual({kind:'paired',computerId:principal.computerId,sessionId:principal.sessionId,origin:principal.origin});
 const handlers=createChatGptBrowserHandlers();
 await expect(handlers['chatgptBrowser.status']({operation:'chatgptBrowser.status',params:{},query:{}},context)).rejects.toMatchObject({status:403});
 expect(()=>validateRemoteCall({operation:'chatgptBrowser.open',params:{},query:{},body:{requestId:randomUUID(),owner:principal}})).toThrow();
 expect(remoteContract('chatgptBrowser.input')).toMatchObject({mutation:'non-replayable',receiptOwner:'domain'});
 expect(remoteContract('chatgptBrowser.frame')).toMatchObject({mutation:'read',receiptOwner:'none'});
});
it('enforces pairing, CSRF, owner and revocation for real public HTTP login frames',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'butler-chat-public-')),state=new Store(join(dir,'state.sqlite')),computerId=randomUUID(),origin='https://phone.example.test',basePath='/computers/'+computerId;
 writeFileSync(join(dir,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'x'.repeat(43)}),{mode:0o600});
 const site=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<input aria-label="Login" type="password">');});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));
 const siteOrigin=`http://127.0.0.1:${(site.address() as {port:number}).port}`,host=new ChatGptBrowserHost({dataDir:dir,allowTestOrigins:[siteOrigin]}),loginStore=new ChatGptBrowserStore(join(dir,'browser/chatgpt/state.sqlite')),service=new LoginService({host,store:loginStore}),access=new PublicAccess({dataDir:dir,origin,basePath});
 const app=createApp({store:state,chatGptBrowser:service,publicAccess:access,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,credentialConfigured:false,token:'fixture',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}}),server=createPublicServer(app);
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const pair=()=>{const p=access.pair(access.createInvite().token,'test phone'),cookie=publicSessionCookie(p.token).split(';')[0],s=access.getSession(cookie)!;return {cookie,session:s};};
 const a=pair(),b=pair();
 const request=(suffix:string,body?:unknown,device=a,token=device.session.csrfToken)=>new Promise<{status:number;body:any}>((resolve,reject)=>{
  const req=httpRequest({hostname:'127.0.0.1',port:(server.address() as {port:number}).port,path:'/api/browser/chatgpt'+suffix,method:body?'POST':'GET',headers:{Host:'phone.example.test',Origin:origin,'Content-Type':'application/json',Cookie:device.cookie,'X-Butler-Token':token}},res=>{let data='';res.on('data',c=>data+=c);res.on('end',()=>resolve({status:res.statusCode!,body:data?JSON.parse(data):undefined}));});req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
 });
 try{
  expect((await request('',undefined,{...a,cookie:''})).status).toBe(401);
  expect((await request('/window/open',{requestId:randomUUID()},a,'')).status).toBe(403);
  const opened=await request('/window/open',{requestId:randomUUID()});expect(opened.status).toBe(200);
  const windowId=opened.body.windowId;
  expect((await request('/window/frame',{windowId},b)).status).toBe(403);
  expect((await request('/window/frame',{windowId})).status).toBe(200);
  access.revoke(a.session.id);expect((await request('/window/frame',{windowId})).status).toBe(401);
  expect((await request('/window/open',{requestId:randomUUID()},b)).status).toBe(200);
 }finally{server.closeAllConnections();site.closeAllConnections();await Promise.all([new Promise<void>(r=>server.close(()=>r())),new Promise<void>(r=>site.close(()=>r()))]);await service.close();loginStore.close();app.locals.closeUploadTransfers();state.close();rmSync(dir,{recursive:true,force:true});}
},20000);
it('shares HTTP CSRF validation and no-store responses, and reports absent service as 503',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'butler-chat-http-')),store=new Store(join(dir,'store.sqlite'));
 let calls=0;
 const service={open:async()=>{calls++;return {windowId:randomUUID(),generation:randomUUID()};},status:async()=>({stage:'signed-out',generation:randomUUID(),canCreateChat:false,reason:''})} as unknown as ChatGptBrowserService;
 const app=createApp({store,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),dataDir:dir,projectRoot:dir,token:'fixture-token',credentialConfigured:false,chatGptBrowser:service,runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 const server=createServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 try{
  const post=(body:unknown,token='')=>fetch(base+'/api/browser/chatgpt/window/open',{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':token},body:JSON.stringify(body)});
  expect((await post({requestId:randomUUID()})).status).toBe(403);expect(calls).toBe(0);
  expect((await post({requestId:randomUUID(),url:'https://evil.test'},'fixture-token')).status).toBe(400);expect(calls).toBe(0);
  const opened=await post({requestId:randomUUID()},'fixture-token');expect(opened.status).toBe(200);expect(opened.headers.get('cache-control')).toBe('private, no-store');expect(calls).toBe(1);
  const outcome=await createChatGptBrowserHandlers()['chatgptBrowser.status']({operation:'chatgptBrowser.status',params:{},query:{}},{accessMode:'local',csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}});expect(outcome?.status).toBe(503);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));app.locals.closeUploadTransfers();store.close();rmSync(dir,{recursive:true,force:true});}
});
it('authorizes real paired remote HTTP windows without granting public direct authority',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'butler-chat-remote-')),state=new Store(join(dir,'state.sqlite')),access=new MobileAccess({dataDir:dir}),config={host:'fixture.tail-test.ts.net',ownerLogin:'owner@example.test'},origin='https://'+config.host;
 access.configure(config);
 const site=createServer((_q,r)=>{r.setHeader('Content-Type','text/html');r.end('<input type="password">');});await new Promise<void>(r=>site.listen(0,'127.0.0.1',r));
 const siteOrigin=`http://127.0.0.1:${(site.address() as {port:number}).port}`,host=new ChatGptBrowserHost({dataDir:dir,allowTestOrigins:[siteOrigin]}),loginStore=new ChatGptBrowserStore(join(dir,'browser/chatgpt/state.sqlite')),service=new LoginService({host,store:loginStore});
 const app=createApp({store:state,chatGptBrowser:service,mobileAccess:access,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,credentialConfigured:false,token:'fixture',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}}),server=createServer(app);
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const pair=()=>{const p=access.pair(access.createCode().code,'remote test');return {cookie:mobileSessionCookie(p.token).split(';')[0],session:p.session};},a=pair(),b=pair();
 const request=(suffix:string,body?:unknown,device=a,token='fixture')=>new Promise<{status:number;body:any}>((resolve,reject)=>{
  const req=httpRequest({hostname:'127.0.0.1',port:(server.address() as {port:number}).port,path:'/api/browser/chatgpt'+suffix,method:body?'POST':'GET',headers:{Host:config.host,Origin:origin,'Tailscale-User-Login':config.ownerLogin,'Content-Type':'application/json',Cookie:device.cookie,'X-Butler-Token':token}},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode!,body:text?JSON.parse(text):undefined}));});req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
 });
 try{
  expect((await request('',undefined,{...a,cookie:''})).status).toBe(401);
  expect((await request('')).status).toBe(200);
  expect((await request('/window/open',{requestId:randomUUID()},a,'')).status).toBe(403);
  const opened=await request('/window/open',{requestId:randomUUID()});expect(opened.status).toBe(200);
  expect((await request('/window/frame',{windowId:opened.body.windowId},b)).status).toBe(403);
  expect((await request('/window/frame',{windowId:opened.body.windowId})).status).toBe(200);
  access.revoke(a.session.id);expect((await request('/window/frame',{windowId:opened.body.windowId})).status).toBe(401);
  expect((await request('/window/open',{requestId:randomUUID()},b)).status).toBe(200);
 }finally{server.closeAllConnections();site.closeAllConnections();await Promise.all([new Promise<void>(r=>server.close(()=>r())),new Promise<void>(r=>site.close(()=>r()))]);await service.close();loginStore.close();app.locals.closeUploadTransfers();state.close();rmSync(dir,{recursive:true,force:true});}
},20000);
