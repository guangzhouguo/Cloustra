import {afterEach,it,expect} from 'vitest';
import {createServer,request as httpRequest} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {createApp} from '../src/server/app.js';import {Store} from '../src/server/store.js';import {CodexAdapter} from '../src/server/adapters/codex.js';
import {PublicAccess} from '../src/server/public-access.js';import {createPublicServer} from '../src/server/public-routes.js';
import {OrchestrationService} from '../src/server/orchestration/service.js';import {CodeProductService} from '../src/server/orchestration/code-product.js';import {p13Fixture} from './helpers/p13-code.js';
import {SuperagentService} from '../src/server/orchestration/superagent/service.js';
import {superBackend} from '../src/server/orchestration/superagent/backend.js';
const clean:(()=>Promise<void>)[]=[];afterEach(async()=>{for(const c of clean.splice(0).reverse())await c();});
async function fixture(){
 const f=p13Fixture(),dir=f.directory,state=new Store(join(dir,'host.sqlite')),access=new PublicAccess({dataDir:dir,origin:'https://mobile.test'});
 const {version,workspaceRoot,...contract}=f.contract;const product=new CodeProductService({dataDir:join(dir,'product'),codexBin:process.execPath,model:'unit-model',profiles:[{...contract,id:'enrolled',label:'Frozen scope',workerProvider:'codex'}]});
 let starts=0;const text=new OrchestrationService({dataDir:join(dir,'text'),smart:{model:'test-ds',credential:async()=> 'test-key',fetch:async()=>new Response(JSON.stringify({id:'response',choices:[{finish_reason:'stop',message:{content:'整理完成'}}],usage:{prompt_tokens:20,completion_tokens:5,total_tokens:25}}))},adapterFactory:()=>({start:async()=>{starts++;throw Error('UNIT_NO_PROVIDER');},createThread:async()=>'',resumeThread:async()=>{},reconcile:async()=>({kind:'not_found'}),interrupt:async()=>{},close:async()=>{},runTurn:async()=>{throw Error('UNEXPECTED');}})});
 const superagent=new SuperagentService(join(dir,'superagent'),superBackend(text.smart!,product),{autoStart:false});
 const app=createApp({superagent,codeProduct:product,orchestration:text,store:state,adapter:new CodexAdapter({codexHome:join(dir,'empty')}),runtime:{send:async i=>state.createTask(i).task,stop:async()=>{},close:async()=>{}},projectRoot:dir,dataDir:dir,token:'local-token',credentialConfigured:false,publicAccess:access});
 const server=createPublicServer(app);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const port=(server.address() as {port:number}).port;
 clean.push(async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await superagent.close();await text.close();await product.close();state.close();f.store.close();rmSync(dir,{recursive:true,force:true});});
 const a=access.pair(access.createInvite().token,'Phone A'),b=access.pair(access.createInvite().token,'Phone B');
 const headers=(p=a)=>({cookie:'__Host-butler-public='+p.token,'x-butler-token':p.session.csrfToken});
 const call=(path:string,body?:unknown,extra:Record<string,string>={})=>new Promise<{status:number;value:any}>( (resolve,reject)=>{const req=httpRequest({hostname:'127.0.0.1',port,path:path.startsWith('/agent-tasks')?'/api'+path:'/api/orchestration'+path,method:body===undefined?'GET':'POST',headers:{host:'mobile.test',origin:'https://mobile.test','content-type':'application/json',...headers(),...extra}},res=>{let s='';res.setEncoding('utf8');res.on('data',x=>s+=x);res.on('end',()=>resolve({status:res.statusCode!,value:JSON.parse(s)}));});req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));});
 return {call,access,a,b,headers,product,text,get starts(){return starts;}};
}
it('allows paired phones to create/read/execute/stop text tasks, retaining request dedup and local recovery',async()=>{
 const f=await fixture();expect((await f.call('/overview',undefined,{cookie:''})).status).toBe(401);expect((await f.call('/overview')).value).toMatchObject({version:1,tasks:[],available:{text:true,code:true,plan:false}});expect((await f.call('/overview',{})).status).toBe(403);expect((await f.call('/capabilities')).value).toMatchObject({pairedRemote:true,localOnly:false});
 const input={requestId:'mobile-create',objective:'Bounded text request',parallelWorkers:1};const created=await f.call('/runs',input);expect(created.status).toBe(201);const id=created.value.run.id;expect((await f.call('/runs',input)).value.run.id).toBe(id);expect(f.starts).toBe(0);
 expect((await f.call('/runs')).value.runs).toHaveLength(1);expect((await f.call('/runs/'+id)).value.run.id).toBe(id);
 expect((await f.call('/runs/'+id+'/resume',{requestId:'execute',mode:'step'})).status).toBe(202);await f.text.waitForIdle();expect(f.starts).toBe(1);
 for(const [op,body] of [['retry',{requestId:'retry',commandId:'x',reason:'r'}],['inputs',{}],['resume',{requestId:'recover',mode:'reconcile'}]] as const)expect((await f.call('/runs/'+id+'/'+op,body)).status).toBe(403);
 const accept=await f.call('/runs/'+id+'/acceptance',{requestId:'accept',expectedRevision:0,reportDigest:'a'.repeat(64),decision:'accept',reason:'Missing final evidence must be refused'});expect(accept.status).toBe(409);
 expect((await f.call('/runs/'+id+'/cancel',{requestId:'stop',reason:'Stop from paired phone'})).status).toBe(200);expect((await f.call('/runs/'+id)).value.run.status).toBe('cancelled');
});
it('keeps code contracts host-enrolled and exposes only execution, exact acceptance and cancellation',async()=>{
 const f=await fixture(),body={requestId:randomUUID(),profileId:'enrolled',objective:'Scoped change'};expect((await f.call('/code/capabilities')).value).toMatchObject({pairedRemote:true,localOnly:false});
 expect((await f.call('/code/previews',{...body,workspaceRoot:'/tmp/escape'})).status).toBe(400);expect((await f.call('/code/previews',{...body,profileId:'unregistered'})).status).toBe(403);
 const p=(await f.call('/code/previews',body)).value;const create={requestId:randomUUID(),previewId:p.id,contractHash:p.contractHash};const d=await f.call('/code/jobs',create);expect(d.status).toBe(201);expect((await f.call('/code/jobs',create)).value.id).toBe(d.value.id);expect(f.starts).toBe(0);
 const id=d.value.id;expect((await f.call('/code/jobs/'+id)).status).toBe(200);expect((await f.call('/code/jobs')).value.jobs).toHaveLength(1);
 for(const action of ['retry','reconcile','initialize'])expect((await f.call('/code/jobs/'+id+'/actions',{requestId:randomUUID(),action})).status).toBe(403);
 expect((await f.call('/code/jobs/'+id+'/actions',{requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:'a'.repeat(64),decision:'accept',reason:'No final tree'})).status).toBe(409);
 expect((await f.call('/code/jobs/'+id+'/actions',{requestId:randomUUID(),action:'cancel',reason:'Stop idle code task'})).status).toBe(202);expect(f.product.detail(id).status).toBe('cancelled');
 expect((await f.call('/code/catalog',{})).status).toBe(403);
});
it('rejects guests, revoked devices, forged transport, wrong origin and another device CSRF before allocation',async()=>{
 const f=await fixture(),body={requestId:'no-allocation',objective:'Denied task',parallelWorkers:1};
 expect((await f.call('/runs',body,{cookie:''})).status).toBe(401);
 for(const extra of ([{'x-butler-token':''},{'x-butler-token':'local-token'},{'x-butler-token':f.b.session.csrfToken},{origin:'https://evil.test'},{host:'localhost'}] as Record<string,string>[]))expect((await f.call('/runs',body,extra)).status).toBe(403);
 expect(f.text.list()).toHaveLength(0);expect(f.product.list()).toHaveLength(0);expect(f.starts).toBe(0);
 f.access.revoke(f.a.session.id);for(const path of ['/runs','/code/jobs'])expect((await f.call(path)).status).toBe(401);
 expect((await f.call('/runs',body,f.headers(f.b))).status).toBe(201);
});

it('paired smart tasks preserve auth, idempotency and acceptance boundaries',async()=>{
 const f=await fixture(),body={requestId:randomUUID(),objective:'整理提供的文字：完成交付。',mode:'auto'};
 expect((await f.call('/smart/tasks',body,{cookie:''})).status).toBe(401);
 expect((await f.call('/smart/tasks',body,{'x-butler-token':f.b.session.csrfToken})).status).toBe(403);
 const created=await f.call('/smart/tasks',body),id=created.value.id;expect(created.status).toBe(201);expect((await f.call('/smart/tasks',body)).value.id).toBe(id);expect(f.starts).toBe(0);
 expect((await f.call('/smart/tasks/'+id+'/actions',{requestId:randomUUID(),action:'start'})).status).toBe(200);await f.text.smart!.waitForIdle();
 const detail=(await f.call('/smart/tasks/'+id)).value;expect(detail.status).toBe('completed');expect(f.starts).toBe(0);
 expect((await f.call('/smart/tasks/'+id+'/actions',{requestId:randomUUID(),action:'acceptance',decision:'accept',reason:'已核对材料',digest:detail.resultDigest,expectedRevision:0})).status).toBe(200);
 expect((await f.call('/smart/catalog',{})).status).toBe(403);f.access.revoke(f.a.session.id);expect((await f.call('/smart/tasks')).status).toBe(401);
});

it('exposes Super Agent through the real paired public gate without exposing recovery or weakening CSRF',async()=>{
 const f=await fixture(),body={requestId:randomUUID(),kind:'text',objective:'Only the provided text',mode:'auto'};
 for(const path of ['/superagent/capabilities','/superagent/tasks','/superagent/memory/sources'])expect((await f.call(path,undefined,{cookie:''})).status).toBe(401);
 expect((await f.call('/superagent/memory/sources')).value).toEqual({sources:[]});
 expect((await f.call('/superagent/capabilities')).status).toBe(200);
 for(const extra of ([{'x-butler-token':''},{'x-butler-token':f.b.session.csrfToken},{origin:'https://evil.test'}] as Record<string,string>[]))expect((await f.call('/superagent/preview',body,extra)).status).toBe(403);
 const preview=await f.call('/superagent/preview',body);expect(preview.status).toBe(200);
 const input={requestId:randomUUID(),previewId:preview.value.id,hash:preview.value.hash},created=await f.call('/superagent/tasks',input);
 expect(created.status).toBe(201);const id=created.value.id;expect(id).toMatch(/^[a-f0-9]{32}$/);
 expect((await f.call('/superagent/tasks',input)).value.id).toBe(id);
 expect((await f.call('/superagent/tasks')).value.tasks).toHaveLength(1);
 expect((await f.call('/superagent/tasks/'+id)).status).toBe(200);
 expect((await f.call('/superagent/tasks/'+id+'/memory?query=scope',undefined,{cookie:''})).status).toBe(401);
 expect((await f.call('/superagent/tasks/'+id+'/memory?query=scope')).value.code).toBe('SUPER_MEMORY_DISABLED');
 const action='/superagent/tasks/'+id+'/actions';
 expect((await f.call(action,{requestId:randomUUID(),action:'reconcile'})).status).toBe(403);
 expect((await f.call(action,{requestId:randomUUID(),action:'accept',reason:'No result yet',digest:'a'.repeat(64)})).status).toBe(409);
 expect((await f.call(action,{requestId:randomUUID(),action:'stop',reason:'Stop queued fixture'})).value.state).toBe('stopped');
 expect((await f.call('/superagent/catalog',{})).status).toBe(403);
 f.access.revoke(f.a.session.id);expect((await f.call('/superagent/tasks')).status).toBe(401);
 expect(f.starts).toBe(0);
});

it('applies the unified API pairing and CSRF gate before allocation and rejects legacy phone mode overrides',async()=>{
 const f=await fixture(),body={requestId:randomUUID(),kind:'code',profileId:'enrolled',objective:'Scoped task'};
 expect((await f.call('/agent-tasks',body,{cookie:''})).status).toBe(401);
 for(const extra of ([{'x-butler-token':''},{'x-butler-token':f.b.session.csrfToken},{origin:'https://evil.test'}] as Record<string,string>[]))expect((await f.call('/agent-tasks',body,extra)).status).toBe(403);
 expect((await f.call('/agent-tasks',{...body,leadMode:'deep'})).status).toBe(403);
 expect((await f.call('/agent-tasks',{...body,expertPolicy:'codex'})).status).toBe(403);
 expect(f.product.list()).toHaveLength(0);
 const created=await f.call('/agent-tasks',body);expect(created.status).toBe(201);expect(created.value.leadAgent).toBe('codex');
 expect((await f.call('/agent-tasks',body)).value.id).toBe(created.value.id);
 expect((await f.call('/agent-tasks/'+created.value.id)).value.contract.contract.workers).toEqual({});
 for(const action of ['reconcile','retry','pause'])expect([400,403]).toContain((await f.call('/agent-tasks/'+created.value.id+'/actions',{requestId:randomUUID(),action})).status);
 for(const [path,input] of [['/smart/tasks',{requestId:randomUUID(),objective:'x',mode:'codex'}],['/code/previews',{requestId:randomUUID(),profileId:'enrolled',objective:'x',executionMode:'led-direct'}],['/superagent/preview',{requestId:randomUUID(),kind:'text',objective:'x',mode:'deepseek'}]] as const)expect((await f.call(path,input)).status).toBe(403);
 expect((await f.call('/agent-tasks/'+created.value.id+'/actions',{requestId:randomUUID(),action:'cancel'})).status).toBe(200);
 expect(f.starts).toBe(0);f.access.revoke(f.a.session.id);expect((await f.call('/agent-tasks')).status).toBe(401);
});
