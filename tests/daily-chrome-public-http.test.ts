import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request as httpRequest} from 'node:http';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
import {DailyChromeBrowserService} from '../src/server/browser/daily-chrome/service';
import {PublicAccess,publicSessionCookie} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import {dailyChromeFixture} from './helpers/daily-chrome-fixture';

it('allows paired parallel-data and media routes without exposing other Chrome or native operations',()=>{
 for(const path of ['/api/browser/chrome/network','/api/browser/chrome/media/read','/api/browser/chrome/media/write']){
  expect(isAllowedPublicRequest('POST',path),path).toBe(true);
  for(const method of ['GET','PUT','DELETE'])expect(isAllowedPublicRequest(method,path)).toBe(false);
 }
 for(const path of ['/api/browser/chrome/network/admin','/api/browser/chrome/media/arbitrary','/api/native/daily-chrome','/api/browser/chrome/protocol'])expect(isAllowedPublicRequest('POST',path)).toBe(false);
});

it('delivers stylesheet bytes through actual paired public HTTP and retains CSRF, owner and revocation checks',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'daily-chrome-public-')),store=new Store(join(dir,'state.sqlite')),computerId=randomUUID(),origin='https://phone.example.test';
 writeFileSync(join(dir,'cloud-inbox.json'),JSON.stringify({origin,basePath:'/computers/'+computerId,secret:'x'.repeat(43)}),{mode:0o600});
 const source=await dailyChromeFixture(),service=new DailyChromeBrowserService(new DailyChromeHost(source.bridge)),access=new PublicAccess({dataDir:dir,origin,basePath:'/computers/'+computerId});
 const app=createApp({store,chromeBrowser:service,publicAccess:access,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,credentialConfigured:false,token:'fixture',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}}),server=createPublicServer(app);
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const pair=()=>{const p=access.pair(access.createInvite().token,'test receiver'),cookie=publicSessionCookie(p.token).split(';')[0];return {cookie,session:access.getSession(cookie)!};},a=pair(),b=pair();
 const post=(suffix:string,body:unknown,device=a,token=device.session.csrfToken)=>new Promise<{status:number;body:any}>((resolve,reject)=>{
  const req=httpRequest({hostname:'127.0.0.1',port:(server.address() as {port:number}).port,path:'/api/browser/chrome'+suffix,method:'POST',headers:{Host:'phone.example.test',Origin:origin,'Content-Type':'application/json',Cookie:device.cookie,'X-Butler-Token':token}},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode!,body:text?JSON.parse(text):undefined}));});req.on('error',reject);req.end(JSON.stringify(body));
 });
 try{
  const opened=await post('/tabs/open',{requestId:randomUUID()});expect(opened.status).toBe(200);
  const {tabId,documentId,leaseId}=opened.body,scope={tabId,documentId,leaseId},css='h1{color:rgb(12,34,56);display:flex}',url='https://source.example/theme.css';
  source.emit(tabId,{kind:'network.response',requestId:'theme',url,mime:'text/css',status:200});source.emit(tabId,{kind:'network.chunk',requestId:'theme',data:Buffer.from(css).toString('base64')});source.emit(tabId,{kind:'network.end',requestId:'theme'});
  const input={...scope,cursor:0,waitMs:0};
  expect((await post('/network',input,{...a,cookie:''})).status).toBe(401);
  expect((await post('/network',input,a,'')).status).toBe(403);
  expect((await post('/network',input,b)).status).toBe(403);
  const result=await post('/network',input);expect(result.status).toBe(200);
  expect(result.body.documentId).toBe(documentId);
  const resource=result.body.events.find((event:any)=>event.kind==='resource'&&event.url===url);expect(resource?.mime).toBe('text/css');expect(Buffer.from(resource.data,'base64').toString()).toBe(css);
  for(const path of ['/media/read','/media/write'])expect((await post(path,{},a,'')).status).toBe(403);
  access.revoke(a.session.id);expect((await post('/network',input)).status).toBe(401);
 }finally{await service.close();await source.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));app.locals.closeUploadTransfers();store.close();rmSync(dir,{recursive:true,force:true});}
},15000);
