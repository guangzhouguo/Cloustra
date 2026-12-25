import {openTestModel} from './model-service-fixture.js';
import {afterEach,expect,it} from 'vitest';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import express from 'express';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {socialAgentRoutes} from '../src/server/social-agent/routes.js';
const cleanup:Array<()=>Promise<unknown>>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
async function listen(app:ReturnType<typeof express>){const server=createServer(app);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));});return `http://127.0.0.1:${(server.address() as {port:number}).port}`;}
async function directory(){const dir=await mkdtemp(join(tmpdir(),'social-http-'));cleanup.push(()=>rm(dir,{recursive:true,force:true}));return dir;}
it.each(['remote','public'])('denies %s social requests before opening personal storage',async mode=>{
 const dataDir=await directory(),routes=socialAgentRoutes({dataDir,connection:()=>{throw Error('must not access model');},configured:()=>true,modelName:()=> 'test'});
 cleanup.push(async()=>routes.close());const app=express();app.use((_req,res,next)=>{res.locals.accessMode=mode;next();});app.use('/api/social-agent',routes.router);const base=await listen(app);
 for(const [path,method] of [['','GET'],['/chat','POST'],['/explore','POST'],['/stop','POST']])expect((await fetch(base+'/api/social-agent'+path,{method})).status).toBe(403);
 expect(existsSync(join(dataDir,'social-agent-prototype'))).toBe(false);
});
it('keeps host CSRF protection and rejects malformed input without disclosing secrets',async()=>{
 const dataDir=await directory(),service=await openTestModel({dataDir,legacyModel:'deepseek-flash',readLegacyKey:async()=> 'social-private-fixture-key'}),store=new Store(join(dataDir,'state.sqlite'));
 cleanup.push(async()=>{service.close();store.close();});
 const app=createApp({modelService:service,store,adapter:new CodexAdapter({codexHome:join(dataDir,'empty')}),dataDir,projectRoot:dataDir,credentialConfigured:true,token:'social-csrf',runtime:{send:async()=>{throw Error('unused');},stop:async()=>{},close:async()=>{}}});
 cleanup.push(async()=>{await app.locals.closeSocialAgent();await app.locals.directManager.close();app.locals.closeUploadTransfers();});const base=await listen(app);
 const state=await (await fetch(base+'/api/social-agent')).json();expect(state).toMatchObject({configured:true,prototype:true,messages:[],memories:[]});expect(JSON.stringify(state)).not.toContain('social-private-fixture-key');
 expect((await fetch(base+'/api/social-agent/stop',{method:'POST'})).status).toBe(403);
 const malformed=await fetch(base+'/api/social-agent/chat',{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':'social-csrf'},body:'{"text":"private-input-fixture",'});
 expect(malformed.status).toBe(400);expect(await malformed.text()).not.toContain('private-input-fixture');
});
