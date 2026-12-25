import {fixtureKeys,openTestModel} from './model-service-fixture.js';
import {afterEach,expect,it} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import express from 'express';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {modelServiceRoutes} from '../src/server/model-service-routes.js';
import {matchRemoteCall} from '../src/shared/remote/registry.js';
const cleanup:Array<()=>Promise<unknown>>=[];afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function listen(app:ReturnType<typeof express>){const server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});return `http://127.0.0.1:${(server.address() as {port:number}).port}`;}
async function fixture(){const dataDir=await mkdtemp(join(tmpdir(),'model-http-'));cleanup.push(()=>rm(dataDir,{recursive:true,force:true}));const service=await openTestModel({keyStore:fixtureKeys(),dataDir,legacyModel:'deepseek-v4-flash',readLegacyKey:async()=> 'fixture-secret'}),store=new Store(join(dataDir,'state.sqlite'));cleanup.push(async()=>{service.close();store.close();});return {dataDir,service,store};}
it('uses existing CSRF protection, exposes safe capabilities and never registers configuration RPC',async()=>{const {dataDir,service,store}=await fixture();const app=createApp({modelService:service,store,adapter:new CodexAdapter({codexHome:join(dataDir,'empty')}),dataDir,projectRoot:dataDir,credentialConfigured:false,token:'fixture-csrf',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});cleanup.push(async()=>{await app.locals.directManager.close();app.locals.closeUploadTransfers();});const base=await listen(app);const get=await fetch(base+'/api/model-service');expect(get.status).toBe(200);expect(await get.json()).toMatchObject({model:'deepseek-flash',credentialConfigured:true,modelService:{canConfigure:true}});const body={baseUrl:'https://fixture.example/anthropic',model:'custom/model',apiKey:'replacement-fixture-key'};const denied=await fetch(base+'/api/model-service',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});expect(denied.status).toBe(403);const saved=await fetch(base+'/api/model-service',{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'fixture-csrf'},body:JSON.stringify(body)});expect(saved.status).toBe(200);expect(JSON.stringify(await saved.json())).not.toContain('replacement-fixture-key');const bootstrap=await (await fetch(base+'/api/bootstrap')).json();expect(bootstrap.settings).toMatchObject({model:'custom/model',baseUrl:body.baseUrl,credentialConfigured:true});expect(matchRemoteCall('POST','/api/model-service',body)).toBeNull();const remote=await app.locals.executeRemote({operation:'core.modelService',params:{},query:{},body},{accessMode:'public',csrfToken:'fixture',signal:new AbortController().signal,assertAuthorized(){}});expect(remote.status).toBe(400);});
it.each(['remote','public'])('rejects %s configuration reads, saves and probes at the route boundary',async mode=>{const {service}=await fixture();const app=express();app.use((_req,res,next)=>{res.locals.accessMode=mode;next();});app.use('/api/model-service',modelServiceRoutes(service));const base=await listen(app);for(const path of ['/api/model-service','/api/model-service/test','/api/model-service/connections','/api/model-service/targets','/api/model-service/retry'])for(const method of ['GET','POST'])expect((await fetch(base+path,{method,headers:{'Content-Type':'application/json'},...(method==='POST'?{body:'{}'}:{})})).status).toBe(403);});
it.each(['/api/model-service','/api/model-service/test'])('never reflects malformed JSON or primitive input at %s',async path=>{
 const {dataDir,service,store}=await fixture();
 const app=createApp({modelService:service,store,adapter:new CodexAdapter({codexHome:join(dataDir,'empty')}),dataDir,projectRoot:dataDir,credentialConfigured:false,token:'fixture-csrf',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 cleanup.push(async()=>{await app.locals.directManager.close();app.locals.closeUploadTransfers();});const base=await listen(app);
 const synthetic='qzKey7SensitiveFixture';
 for(const body of [`{"apiKey":${synthetic}}`,JSON.stringify(synthetic),`{"apiKey":"${synthetic}",`]){
  const response=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'fixture-csrf'},body});
  expect(response.status).toBe(400);const text=await response.text();
  expect(text).not.toContain(synthetic);expect(text).not.toContain('qzKey7');expect(text).not.toContain('Unexpected');
 }
});
