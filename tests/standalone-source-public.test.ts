import {expect,test} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request as httpRequest} from 'node:http';
import {createApp} from '../src/server/app';
import {Store} from '../src/server/store';
import {CodexAdapter} from '../src/server/adapters/codex';
import {SelectableBrowserBackend} from '../src/server/browser/selectable';
import {PublicAccess,publicSessionCookie} from '../src/server/public-access';
import {createPublicServer} from '../src/server/public-routes';
import {isAllowedPublicRequest} from '../src/server/public-policy';
test('paired phones can select their own browser source through real public HTTP without granting native access',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'standalone-public-')),store=new Store(join(dir,'state.sqlite')),computerId=randomUUID(),origin='https://phone.example.test';
 writeFileSync(join(dir,'cloud-inbox.json'),JSON.stringify({origin,basePath:'/computers/'+computerId,secret:'x'.repeat(43)}),{mode:0o600});
 const backend=(source:string)=>({restore:async()=>{},list:()=>({available:true,source,tabs:[]}),close:async()=>{}} as any),service=new SelectableBrowserBackend(backend('daily-chrome'),backend('standalone-chromium')),access=new PublicAccess({dataDir:dir,origin,basePath:'/computers/'+computerId});
 const app=createApp({store,chromeBrowser:service,publicAccess:access,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,credentialConfigured:false,token:'fixture',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}}),server=createPublicServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const pair=()=>{const p=access.pair(access.createInvite().token,'test receiver'),cookie=publicSessionCookie(p.token).split(';')[0];return {cookie,session:access.getSession(cookie)!};},a=pair(),b=pair();
 const request=(method:string,suffix:string,body?:unknown,device=a,token=device.session.csrfToken)=>new Promise<{status:number;body:any}>((resolve,reject)=>{const req=httpRequest({hostname:'127.0.0.1',port:(server.address() as any).port,path:'/api/browser/chrome'+suffix,method,headers:{Host:'phone.example.test',Origin:origin,'Content-Type':'application/json',Cookie:device.cookie,'X-Butler-Token':token}},res=>{let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode!,body:text?JSON.parse(text):undefined}));});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));});
 try{
  const input={source:'standalone',requestId:randomUUID()};expect((await request('POST','/source',input,{...a,cookie:''})).status).toBe(401);expect((await request('POST','/source',input,a,'')).status).toBe(403);
  expect(await request('POST','/source',input)).toMatchObject({status:200,body:{source:'standalone'}});expect((await request('GET','/status')).body).toMatchObject({source:'standalone-chromium',selectedSource:'standalone'});expect((await request('GET','/status',undefined,b)).body).toMatchObject({source:'daily-chrome',selectedSource:'default'});
  expect((await request('POST','/source',input)).status).toBe(200);expect((await request('POST','/source',{...input,source:'default'})).status).toBe(409);expect((await request('POST','/source',{source:'arbitrary-native-port',requestId:randomUUID()})).status).toBe(400);
  access.revoke(a.session.id);expect((await request('POST','/source',{source:'default',requestId:randomUUID()})).status).toBe(401);
  for(const method of ['GET','PUT','DELETE'])expect(isAllowedPublicRequest(method,'/api/browser/chrome/source')).toBe(false);expect(isAllowedPublicRequest('POST','/api/browser/chrome/source/admin')).toBe(false);expect(isAllowedPublicRequest('POST','/api/browser/chrome/protocol')).toBe(false);
 }finally{await service.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));app.locals.closeUploadTransfers();store.close();rmSync(dir,{recursive:true,force:true});}
},15000);
