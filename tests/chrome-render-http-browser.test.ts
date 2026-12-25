import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer,request as httpRequest} from 'node:http';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {HumanChromeHost} from '../src/server/browser/chrome/host.js';
import {ChromeBrowserService} from '../src/server/browser/chrome/service.js';
import {PublicAccess,publicSessionCookie} from '../src/server/public-access.js';
import {createPublicServer} from '../src/server/public-routes.js';
import {chromeCommandBatchSchema} from '../src/shared/remote/chrome-browser.js';
import {it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {createChromeBrowserHandlers} from '../src/server/remote/chrome-browser.js';
import {remoteContract,validateRemoteCall} from '../src/shared/remote/registry.js';
it('registers bounded render reads without caching or input replay and derives the owner from the authenticated context',async()=>{
 const scope={tabId:randomUUID(),documentId:randomUUID(),leaseId:randomUUID(),viewId:randomUUID()},frameId=randomUUID();
 const call=validateRemoteCall({operation:'chromeBrowser.render.frame',params:{},query:{},body:{...scope,frameId,offset:0}});expect(remoteContract(call.operation)).toMatchObject({mutation:'read',receiptOwner:'none'});
 expect(remoteContract('chromeBrowser.render.input')).toMatchObject({mutation:'non-replayable',receiptOwner:'domain'});
 for(const invalid of [{...scope,frameId,offset:1},{...scope,frameId,offset:0,owner:{kind:'local'}}])expect(()=>validateRemoteCall({...call,body:invalid})).toThrow();
 const handler=createChromeBrowserHandlers({renderFrame:async(owner:any)=>{expect(owner.kind).toBe('local');return {frameId,offset:0,data:'eA=='};}} as any)[call.operation];
 const result=await handler(call,{accessMode:'local',csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}});expect(result).toMatchObject({status:200,httpHeaders:{'Cache-Control':'private, no-store'}});
 await expect(handler(call,{accessMode:'remote',csrfToken:'',signal:new AbortController().signal,assertAuthorized(){}})).rejects.toMatchObject({status:403});
});

it('protects real render HTTP with pairing, CSRF, owner and no-store headers',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'butler-chrome-public-')),state=new Store(join(dir,'state.sqlite')),computerId=randomUUID(),origin='https://phone.example.test',basePath='/computers/'+computerId;
 writeFileSync(join(dir,'cloud-inbox.json'),JSON.stringify({origin,basePath,secret:'x'.repeat(43)}),{mode:0o600});
 const host=new HumanChromeHost({dataDir:dir}),service=new ChromeBrowserService({host}),access=new PublicAccess({dataDir:dir,origin,basePath});
 const app=createApp({store:state,chromeBrowser:service,publicAccess:access,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),projectRoot:dir,dataDir:dir,credentialConfigured:false,token:'fixture',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}}),server=createPublicServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const pair=()=>{const p=access.pair(access.createInvite().token,'test phone'),cookie=publicSessionCookie(p.token).split(';')[0];return {cookie,session:access.getSession(cookie)!};},a=pair(),b=pair();
 const request=(suffix:string,body?:unknown,device=a,token=device.session.csrfToken)=>new Promise<{status:number;body:any;cache:string|undefined}>((resolve,reject)=>{const req=httpRequest({hostname:'127.0.0.1',port:(server.address() as {port:number}).port,path:'/api/browser/chrome'+suffix,method:body?'POST':'GET',headers:{Host:'phone.example.test',Origin:origin,'Content-Type':'application/json',Cookie:device.cookie,'X-Butler-Token':token}},res=>{let data='';res.on('data',c=>data+=c);res.on('end',()=>resolve({status:res.statusCode!,cache:res.headers['cache-control'],body:data?JSON.parse(data):undefined}));});req.on('error',reject);req.end(body?JSON.stringify(body):undefined);});
 try{expect((await request('/status',undefined,{...a,cookie:''})).status).toBe(401);expect((await request('/tabs/open',{requestId:randomUUID()},a,'')).status).toBe(403);
 const opened=await request('/tabs/open',{requestId:randomUUID()});expect(opened.status).toBe(200);const {tabId,documentId,leaseId}=opened.body;const modeRequest={tabId,documentId,leaseId,requestId:randomUUID(),mode:'full',width:320,height:480};
 expect((await request('/render/mode',modeRequest,b)).status).toBe(403);
 const mode=await request('/render/mode',modeRequest);expect(mode.status).toBe(200);
 const scope={tabId,documentId:mode.body.documentId,leaseId,viewId:mode.body.viewId};
 const next=await request('/render/next',{...scope,waitMs:5000});expect(next.status).toBe(200);expect(next.cache).toBe('private, no-store');
 const chunk={...scope,frameId:next.body.frameId,offset:0};
 expect((await request('/render/frame',chunk,a,'')).status).toBe(403);
 expect((await request('/render/frame',chunk,b)).status).toBe(403);
 const frame=await request('/render/frame',chunk);expect(frame.status).toBe(200);expect(frame.cache).toBe('private, no-store');expect(frame.body.data.length).toBeGreaterThan(0);
 access.revoke(a.session.id);expect((await request('/render/frame',chunk)).status).toBe(401);
 }finally{await service.close();await host.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));app.locals.closeUploadTransfers();state.close();rmSync(dir,{recursive:true,force:true});}
},20000);

it('bounds manual gesture input before routing it and keeps it non-replayable',()=>{
 const command={tabId:randomUUID(),documentId:randomUUID(),leaseId:randomUUID(),viewId:randomUUID(),requestId:randomUUID(),seq:1,frameId:randomUUID(),viewportId:randomUUID(),action:{kind:'gesture',points:[{x:1,y:2},{x:3,y:4}]}};
 const validate=(body:unknown)=>validateRemoteCall({operation:'chromeBrowser.render.input',params:{},query:{},body});expect(validate(command).body).toEqual(command);
 for(const points of [[],[{x:1,y:2}],Array.from({length:513},()=>({x:1,y:2})),[{x:1,y:2},{x:Infinity,y:2}],[{x:1,y:2},{x:-1,y:2}]])expect(()=>validate({...command,action:{kind:'gesture',points}})).toThrow();
 expect(()=>validate({...command,frameId:undefined})).toThrow();expect(remoteContract('chromeBrowser.render.input')!.mutation).toBe('non-replayable');
});
