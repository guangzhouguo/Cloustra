import {expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer,request as httpRequest} from 'node:http';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {HumanChromeHost} from '../src/server/browser/chrome/host.js';
import {ChromeBrowserService} from '../src/server/browser/chrome/service.js';
import {createChromeBrowserHandlers,chromeBrowserOwner} from '../src/server/remote/chrome-browser.js';
import {PublicAccess,publicSessionCookie} from '../src/server/public-access.js';
import {createPublicServer} from '../src/server/public-routes.js';
import {remoteContract,validateRemoteCall} from '../src/shared/remote/registry.js';
import {chromeCommandBatchSchema} from '../src/shared/remote/chrome-browser.js';
it('rejects malformed batches before any action, including empty, oversized and mixed targets',()=>{
 const scope={tabId:randomUUID(),documentId:randomUUID(),leaseId:randomUUID()},first={...scope,requestId:randomUUID(),seq:1,action:{kind:'edit',nodeId:1,value:'a'}},second={...scope,requestId:randomUUID(),seq:2,action:{kind:'edit',nodeId:1,value:'b'}};
 for(const commands of [[],[second,first],[first,{...second,leaseId:randomUUID()}],[first,{...second,requestId:first.requestId}],Array.from({length:17},(_,i)=>({...first,requestId:randomUUID(),seq:i+1})),Array.from({length:3},(_,i)=>({...first,requestId:randomUUID(),seq:i+1,action:{kind:'edit',nodeId:1,value:'汉'.repeat(8000)}}))]){
  expect(chromeCommandBatchSchema.safeParse({requestId:commands[0]?.requestId??randomUUID(),commands}).success).toBe(false);
 }
 expect(chromeCommandBatchSchema.safeParse({requestId:first.requestId,commands:[first,second]}).success).toBe(true);
});
it('rejects self-reported identities and uses read/non-replayable shared contracts',async()=>{
 const context={accessMode:'remote' as const,csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}};expect(()=>chromeBrowserOwner(context)).toThrow();
 expect(()=>validateRemoteCall({operation:'chromeBrowser.open',params:{},query:{},body:{requestId:randomUUID(),owner:{kind:'local'}}})).toThrow();
 expect(remoteContract('chromeBrowser.command')).toMatchObject({mutation:'non-replayable',receiptOwner:'domain'});expect(remoteContract('chromeBrowser.updates')).toMatchObject({mutation:'read',receiptOwner:'none'});
 expect((await createChromeBrowserHandlers()['chromeBrowser.status']({operation:'chromeBrowser.status',params:{},query:{}},{...context,accessMode:'local'}))?.status).toBe(503);
});
it('enforces pairing, CSRF and owner on actual public HTTP including POST read operations',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'butler-chrome-public-')),state=new Store(join(dir,'state.sqlite')),computerId=randomUUID(),origin='https://phone.example.test',basePath='/computers/'+computerId;
 writeFileSync(join(dir,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'x'.repeat(43)}),{mode:0o600});
 const host=new HumanChromeHost({dataDir:dir}),service=new ChromeBrowserService({host}),access=new PublicAccess({dataDir:dir,origin,basePath});
 const app=createApp({store:state,chromeBrowser:service,publicAccess:access,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,credentialConfigured:false,token:'fixture',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}}),server=createPublicServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const pair=()=>{const p=access.pair(access.createInvite().token,'test phone'),cookie=publicSessionCookie(p.token).split(';')[0];return {cookie,session:access.getSession(cookie)!};},a=pair(),b=pair();
 const request=(suffix:string,body?:unknown,device=a,token=device.session.csrfToken)=>new Promise<{status:number;body:any}>((resolve,reject)=>{const req=httpRequest({hostname:'127.0.0.1',port:(server.address() as {port:number}).port,path:'/api/browser/chrome'+suffix,method:body?'POST':'GET',headers:{Host:'phone.example.test',Origin:origin,'Content-Type':'application/json',Cookie:device.cookie,'X-Butler-Token':token}},res=>{let data='';res.on('data',c=>data+=c);res.on('end',()=>resolve({status:res.statusCode!,body:data?JSON.parse(data):undefined}));});req.on('error',reject);req.end(body?JSON.stringify(body):undefined);});
 try{expect((await request('/status',undefined,{...a,cookie:''})).status).toBe(401);expect((await request('/tabs/open',{requestId:randomUUID()},a,'')).status).toBe(403);
 const opened=await request('/tabs/open',{requestId:randomUUID()});expect(opened.status).toBe(200);const {tabId,documentId,leaseId}=opened.body;expect((await request('/snapshot',{tabId,documentId,leaseId},b)).status).toBe(403);expect((await request('/snapshot',{tabId,documentId,leaseId})).status).toBe(200);access.revoke(a.session.id);expect((await request('/snapshot',{tabId,documentId,leaseId})).status).toBe(401);
 }finally{await service.close();await host.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));app.locals.closeUploadTransfers();state.close();rmSync(dir,{recursive:true,force:true});}
},20000);
