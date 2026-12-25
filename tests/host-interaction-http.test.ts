import {expect,test} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {request as httpRequest} from 'node:http';
import {createApp} from '../src/server/app';
import {createPublicServer} from '../src/server/public-routes';
import {PublicAccess,publicSessionCookie} from '../src/server/public-access';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {DailyChromeHost} from '../src/server/browser/daily-chrome/host';
import {DailyChromeBrowserService} from '../src/server/browser/daily-chrome/service';
import {LocalBrowserBackend} from '../src/server/browser/local-only';
import {HostInteractionBackend} from '../src/server/browser/host-interaction';
import {dailyChromeFixture} from './helpers/daily-chrome-fixture';

test('real public HTTP requires pairing and CSRF, and one paired device cannot read another controller or force reclaim',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'host-interaction-http-')),store=new Store(join(dir,'state.sqlite')),computerId=randomUUID(),origin='https://phone.example.test';
 writeFileSync(join(dir,'cloud-inbox.json'),JSON.stringify({origin,basePath:'/computers/'+computerId,secret:'x'.repeat(43)}),{mode:0o600});
 const f=await dailyChromeFixture(),engine=new DailyChromeBrowserService(new DailyChromeHost(f.bridge)),service=new HostInteractionBackend(new LocalBrowserBackend(engine),(o,i,g)=>engine.transferControl(o,i,g));
 const access=new PublicAccess({dataDir:dir,origin,basePath:'/computers/'+computerId});
 const app=createApp({store,chromeBrowser:service,publicAccess:access,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,credentialConfigured:false,token:'fixture',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}}),server=createPublicServer(app);
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const pair=()=>{const result=access.pair(access.createInvite().token,'synthetic device'),cookie=publicSessionCookie(result.token).split(';')[0];return {cookie,session:access.getSession(cookie)!};},a=pair(),b=pair();
 const request=(method:string,suffix:string,body?:unknown,device=a,token=device.session.csrfToken)=>new Promise<{status:number;body:any}>((resolve,reject)=>{
  const req=httpRequest({hostname:'127.0.0.1',port:(server.address() as any).port,path:'/api/browser/chrome'+suffix,method,headers:{Host:'phone.example.test',Origin:origin,'Content-Type':'application/json',Cookie:device.cookie,'X-Butler-Token':token}},res=>{let text='';res.on('data',chunk=>text+=chunk);res.on('end',()=>resolve({status:res.statusCode!,body:text?JSON.parse(text):undefined}));});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));
 });
 try{
  const input={requestId:randomUUID(),url:'https://github.com/login'};
  const windowId=randomUUID(),managed=await request('POST','/interactions/open',{...input,requestId:randomUUID(),windowId});expect(managed.status).toBe(200);
  expect((await request('POST','/interactions/close-window',{windowId,requestId:randomUUID()},a,'')).status).toBe(403);
  expect((await request('POST','/interactions/close-window',{windowId,requestId:randomUUID()},b)).status).toBe(200);
  expect((await request('GET','/status')).body.tabs.map((t:any)=>t.tabId)).toContain(managed.body.tabId);
  expect((await request('POST','/interactions/close-window',{windowId,requestId:randomUUID()})).status).toBe(200);
  expect((await request('POST','/interactions/open',{...input,requestId:randomUUID(),windowId})).status).toBe(410);
  expect((await request('POST','/interactions/open',input,{...a,cookie:''})).status).toBe(401);
  expect((await request('POST','/interactions/open',input,a,'')).status).toBe(403);
  const opened=await request('POST','/interactions/open',input);expect(opened.status).toBe(200);const tabId=opened.body.tabId;
  expect((await request('POST','/interactions/open',input)).body.tabId).toBe(tabId);
  const claimed=await request('POST','/tabs/takeover',{tabId,requestId:randomUUID()});expect(claimed.status).toBe(200);
  expect((await request('GET','/status',undefined,b)).body.tabs[0].leaseId).toBeUndefined();
  const {documentId,leaseId}=claimed.body;
  expect((await request('POST','/snapshot',{tabId,documentId,leaseId},b)).status).toBe(403);
  expect((await request('POST','/interactions/release',{tabId,requestId:randomUUID(),force:true},b)).status).toBe(403);
  expect((await request('POST','/interactions/release',{tabId,requestId:randomUUID()},a,'')).status).toBe(403);
  expect((await request('POST','/interactions/release',{tabId,requestId:randomUUID()})).status).toBe(200);
  const next=await request('POST','/tabs/takeover',{tabId,requestId:randomUUID()},b);expect(next.status).toBe(200);expect(next.body.leaseId).not.toBe(leaseId);
  access.revoke(b.session.id);expect((await request('POST','/snapshot',{tabId,documentId:next.body.documentId,leaseId:next.body.leaseId},b)).status).toBe(401);
 }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));app.locals.closeUploadTransfers();await service.close();await f.close();store.close();rmSync(dir,{recursive:true,force:true});}
},15000);
