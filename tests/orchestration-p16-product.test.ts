import {tmpdir} from 'node:os';
import {CodeWorkspace} from '../src/server/orchestration/code-workspace.js';
import {afterEach,expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync,mkdtempSync,existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {createServer,request as httpRequest} from 'node:http';
import {p13Fixture} from './helpers/p13-code.js';
import {CodeProductService,readCodeProfiles,type CodeProfile} from '../src/server/orchestration/code-product.js';
import {codeHash} from '../src/server/orchestration/code-contract.js';
import {createApp} from '../src/server/app.js';
import {Store} from '../src/server/store.js';
import {CodexAdapter} from '../src/server/adapters/codex.js';
import {MobileAccess} from '../src/server/mobile-access.js';
const cleanup:(()=>Promise<void>|void)[]=[];afterEach(async()=>{for(const c of cleanup.splice(0).reverse())await c();});
function setup(){const f=p13Fixture();cleanup.push(()=>{f.store.close();rmSync(f.directory,{recursive:true,force:true});});const {version:_v,workspaceRoot:_w,...contract}=f.contract;
 const profile:CodeProfile={...contract,id:'registered',label:'Registered source',workerProvider:'codex'};
 const options={dataDir:join(f.directory,'product'),codexBin:process.execPath,model:'test-model',profiles:[profile]};const service=new CodeProductService(options);cleanup.push(()=>service.close());return {f,profile,options,service};}
const preview=(s:CodeProductService,profileId='registered')=>s.preview({requestId:randomUUID(),profileId,objective:'Fix the enrolled files'});
const create=(s:CodeProductService,p:ReturnType<typeof preview>)=>s.create({requestId:randomUUID(),previewId:p.id,contractHash:p.contractHash});
it('freezes direct and parallel execution in the native host contract without widening the enrolled file union',()=>{
 const {service,profile,options}=setup();
 const direct=service.preview({requestId:randomUUID(),profileId:profile.id,objective:'Direct implementation',executionMode:'direct'});
 expect(direct.mainAgent).toBeUndefined();expect(direct.contract.workers).toEqual({});expect(new Set(direct.contract.main.writeFiles)).toEqual(new Set([profile.main,...Object.values(profile.workers)].flatMap(s=>s.writeFiles)));
 const job=create(service,direct);expect(job.initializationError).toBeNull();expect(job.active).toBe(false);
 expect(()=>service.preview({requestId:randomUUID(),profileId:profile.id,objective:'Parallel implementation',executionMode:'parallel'})).toThrow('SUPER_PARALLEL_SCOPE_REQUIRED');
 const parallelProfile={...profile,workers:{...profile.workers,second:profile.main}},parallelService=new CodeProductService({...options,dataDir:options.dataDir+'-parallel',profiles:[parallelProfile]});cleanup.push(()=>parallelService.close());
 const parallel=parallelService.preview({requestId:randomUUID(),profileId:profile.id,objective:'Parallel implementation',executionMode:'parallel'});
 expect(parallel.contract.workers).toEqual(parallelProfile.workers);expect(create(parallelService,parallel).initializationError).toBeNull();
});
it('freezes a contract, deduplicates lost creation ACKs and never changes a dirty source tree',async()=>{
 const {f,service}=setup();writeFileSync(join(f.source,'main.mjs'),'USER DIRTY FILE\n');const before=readFileSync(join(f.source,'main.mjs'),'utf8'),p=preview(service);
 expect(JSON.stringify(p)).not.toContain(f.directory);expect(p.contract.main.writeFiles).toEqual(['main.mjs']);expect(service.list()).toEqual([]);
 const input={requestId:randomUUID(),previewId:p.id,contractHash:p.contractHash},job=service.create(input);expect(job.status).toBe('running');expect(job.commands).toEqual([]);expect(service.create(input).id).toBe(job.id);
 expect(()=>service.create({...input,contractHash:'0'.repeat(64)})).toThrow(expect.objectContaining({code:'REQUEST_CONFLICT'}));
 expect(()=>create(service,p)).toThrow(expect.objectContaining({code:'CODE_PREVIEW_ALREADY_USED'}));expect(readFileSync(join(f.source,'main.mjs'),'utf8')).toBe(before);
 await service.action(job.id,{requestId:randomUUID(),action:'cancel',reason:'No longer required'});expect(service.detail(job.id).status).toBe('cancelled');expect(service.detail(job.id).diffs).toEqual([]);
});
it('rejects widened contracts, forged repositories, wrong digest and unknown actions',async()=>{
 const {service}=setup();expect(()=>preview(service,'foreign')).toThrow(expect.objectContaining({code:'CODE_PROFILE_DENIED'}));
 expect(()=>service.preview({requestId:randomUUID(),profileId:'registered',objective:'Fix',sourceRepo:'/tmp'})).toThrow();const p=preview(service);
 expect(()=>service.create({requestId:randomUUID(),previewId:p.id,contractHash:'a'.repeat(64)})).toThrow(expect.objectContaining({code:'CODE_CONTRACT_CHANGED'}));
 const j=create(service,p);await expect(service.action(j.id,{requestId:randomUUID(),action:'shell',command:'touch /tmp/unsafe'})).rejects.toThrow();
 await expect(service.action(j.id,{requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:'b'.repeat(64),decision:'accept',reason:'Fake'})).rejects.toThrow(expect.objectContaining({code:'CODE_ACCEPTANCE_STALE'}));
});
it('reopens persistent jobs without execution and rejects overwriting an enrolled contract',async()=>{
 const {service,options,profile}=setup(),p=preview(service),job=create(service,p),other=preview(service);await service.close();
 expect(()=>new CodeProductService({...options,profiles:[{...profile,main:{...profile.main,goal:'Changed policy'}}]})).toThrow(expect.objectContaining({code:'CODE_CATALOG_CONFLICT'}));
 const reopened=new CodeProductService({...options,profiles:[]});cleanup.push(()=>reopened.close());
 expect(reopened.detail(job.id).commands).toEqual([]);expect(reopened.detail(job.id).active).toBe(false);
 expect(create(reopened,other).preview.contract).toEqual(other.contract);
});
it('recovers initialization ACK from a complete identity but never recreates a partial repository',async()=>{
 const {service,options}=setup(),p=preview(service),job=create(service,p);await service.close();
 const db=new DatabaseSync(join(options.dataDir,'product.sqlite'));db.prepare("UPDATE jobs SET state='initializing' WHERE id=?").run(job.id);db.close();
 const reopened=new CodeProductService(options);cleanup.push(()=>reopened.close());expect(reopened.detail(job.id).status).toBe('running');
 const p2=preview(reopened);await reopened.close();const db2=new DatabaseSync(join(options.dataDir,'product.sqlite'));db2.prepare("INSERT INTO jobs VALUES(?,?,'initializing',NULL,NULL,NULL)").run(p2.id,p2.id);db2.close();
 const again=new CodeProductService(options);cleanup.push(()=>again.close());expect(again.detail(p2.id).status).toBe('initialization_failed');expect(again.detail(p2.id).initializationError).toBe('CODE_INITIALIZATION_INCOMPLETE');expect(again.detail(p2.id).commands).toEqual([]);
});
it('loads only private nonsymlink host profile files',()=>{
 const {f,profile}=setup(),path=join(f.directory,'profiles.json');writeFileSync(path,JSON.stringify({version:1,profiles:[profile]}),{mode:0o600});expect(readCodeProfiles(path)).toEqual([profile]);const link=join(f.directory,'profile-link');symlinkSync(path,link);expect(()=>readCodeProfiles(link)).toThrow();
});
it('uses host CSRF and real paired-remote transport, with bounded Chinese objectives',async()=>{
 const {f,service}=setup(),state=new Store(join(f.directory,'host.sqlite')),mobile=new MobileAccess({dataDir:join(f.directory,'mobile')});mobile.configure({host:'p16.example.ts.net',ownerLogin:'owner@example.test'});
 const app=createApp({codeProduct:service,store:state,adapter:new CodexAdapter({codexHome:join(f.directory,'empty')}),runtime:{send:async i=>state.createTask(i).task,stop:async()=>{},close:async()=>{}},projectRoot:f.directory,dataDir:f.directory,credentialConfigured:false,token:'csrf',mobileAccess:mobile});
 const server=createServer(app);await new Promise<void>(yes=>server.listen(0,'127.0.0.1',yes));cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(yes=>server.close(()=>yes()));state.close();});const url=`http://127.0.0.1:${(server.address() as {port:number}).port}/api/orchestration/code`;
 const body={requestId:randomUUID(),profileId:'registered',objective:'Fix'};
 const call=(suffix:string,body?:unknown,headers:Record<string,string>={})=>fetch(url+suffix,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-butler-token':'csrf',...headers},...(body?{body:JSON.stringify(body)}:{})});
 expect((await call('/capabilities')).status).toBe(200);expect((await call('/previews',body,{'x-butler-token':''})).status).toBe(403);
 const paired=mobile.pair(mobile.createCode().code,'phone');const remote={host:'p16.example.ts.net',origin:'https://p16.example.ts.net','tailscale-user-login':'owner@example.test',cookie:`__Host-butler-session=${paired.token}`};const status=await new Promise<number>((resolve,reject)=>{const req=httpRequest(url+'/capabilities',{headers:remote},res=>{res.resume();res.on('end',()=>resolve(res.statusCode!));});req.on('error',reject);req.end();});expect(status).toBe(200);
 expect((await call('/previews',{...body,requestId:randomUUID(),objective:'中'.repeat(16000)})).status).toBe(201);
 expect((await call('/previews',{...body,workspaceRoot:'/tmp/evil'})).status).toBe(400);expect((await call('/previews?source=/tmp',body)).status).toBe(400);expect(service.list()).toEqual([]);
 const p=await (await call('/previews',body)).json(),c={requestId:randomUUID(),previewId:p.id,contractHash:p.contractHash};expect((await call('/jobs',c)).status).toBe(201);expect((await call('/jobs',c)).status).toBe(201);expect(service.list()).toHaveLength(1);
});

it('binds user acceptance to the exact final tree and retains every review revision',async()=>{
 const {f,options,profile,service}=setup();await service.close();
 let failedTerminal=false;
 const direct={...profile,workers:{}};
 const product=new CodeProductService({...options,dataDir:join(f.directory,'product-direct'),profiles:[direct],sessionOptions:()=>({adapterFactory:store=>(command,lease)=>({
  start:async()=>{},createThread:async()=> 'unit-thread',resumeThread:async()=>{},interrupt:async()=>{},close:async()=>{},reconcile:async()=>({kind:'not_found'}),
  runTurn:async(request,accepted)=>{
   await accepted('unit-turn');const scope={runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:command.id};
   store.planRun(scope,{requestId:'plan',mode:'direct',reason:'Unit control protocol',acceptance:'Synthetic final evidence',ownWork:'main implementation'});
   const w=new CodeWorkspace(store,scope),before=w.read('main.mjs');w.write('write','main.mjs',before.contentHash,'export const main=1;\n');const state=w.state();
   // Synthetic unit evidence; real sandbox tests are covered by the live harness.
   store.codeAccess(scope,(_r,_c,put)=>{put('test:main:unit-synthetic',{state:'completed',treeHash:state.treeHash,passed:true,exitCode:0,stdout:'recorded test output',stderr:''});put('test:main:stale',{state:'completed',treeHash:'previous-tree',passed:true,exitCode:0,stdout:'stale output'});put('test:worker:other',{state:'completed',treeHash:state.treeHash,passed:true,exitCode:0,stdout:'worker-only output'});});
   w.finalize({summary:'Implemented',tests:'Synthetic unit receipt',limits:'Unit only'});store.complete(scope,{requestId:'complete',report:'Unit result',ownContribution:'I implemented main and inspected synthetic unit evidence',acceptedResultIds:[]});
   return {threadId:request.threadId,turnId:'unit-turn',status:failedTerminal?'failed':'completed',text:failedTerminal?null:JSON.stringify({status:'completed',summary:'Done'})};
  }
 })})});cleanup.push(()=>product.close());const p=preview(product),job=create(product,p);await product.action(job.id,{requestId:randomUUID(),action:'execute'});
 for(let i=0;i<30&&product.detail(job.id).active;i++)await new Promise(r=>setTimeout(r,10));
 const d=product.detail(job.id);expect(d.status).toBe('completed');expect(d.final).not.toBeNull();
 expect(product.acceptanceEvidence(job.id).tests).toEqual([{ref:'stage:test:main:unit-synthetic',selection:null,passed:true,treeHash:d.final!.treeHash,exitCode:0,stdout:'recorded test output',stderr:''}]);
 const accept={requestId:randomUUID(),action:'acceptance',expectedRevision:0,digest:d.final!.digest,decision:'accept',reason:'Reviewed exact tree'};
 expect((await product.action(job.id,accept)).acceptance?.revision).toBe(1);expect((await product.action(job.id,accept)).acceptanceHistory).toHaveLength(1);
 await expect(product.action(job.id,{...accept,requestId:randomUUID()})).rejects.toThrow(expect.objectContaining({code:'CODE_ACCEPTANCE_STALE'}));
 await product.action(job.id,{...accept,requestId:randomUUID(),expectedRevision:1,decision:'request_changes',reason:'Record follow-up without restarting'});expect(product.detail(job.id).acceptanceHistory).toHaveLength(2);
 failedTerminal=true;const failedJob=create(product,preview(product));await product.action(failedJob.id,{requestId:randomUUID(),action:'execute'});for(let i=0;i<30&&product.detail(failedJob.id).active;i++)await new Promise(r=>setTimeout(r,10));const fd=product.detail(failedJob.id);expect(fd.final).not.toBeNull();expect(fd.commands.some(c=>c.unresolvedFailure)).toBe(true);await expect(product.action(failedJob.id,{...accept,requestId:randomUUID(),digest:fd.final!.digest})).rejects.toThrow();
 writeFileSync(join(f.directory,'product-direct','workspaces',job.id,'workspaces/main/main.mjs'),'tampered');
 await expect(product.action(job.id,{...accept,requestId:randomUUID(),expectedRevision:2})).rejects.toThrow(expect.objectContaining({code:'CODE_FINAL_TREE_CHANGED'}));
});

it('reports default-disabled code capabilities and rejects creation without allocating code storage',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'p16-disabled-')),state=new Store(join(directory,'host.sqlite'));
 const app=createApp({store:state,adapter:new CodexAdapter({codexHome:join(directory,'empty')}),runtime:{send:async i=>state.createTask(i).task,stop:async()=>{},close:async()=>{}},projectRoot:directory,dataDir:directory,credentialConfigured:false,token:'csrf'});
 const server=createServer(app);await new Promise<void>(yes=>server.listen(0,'127.0.0.1',yes));cleanup.push(async()=>{server.closeAllConnections();await new Promise<void>(yes=>server.close(()=>yes()));state.close();rmSync(directory,{recursive:true,force:true});});const url=`http://127.0.0.1:${(server.address() as {port:number}).port}/api/orchestration/code`;
 const capabilities=await (await fetch(url+'/capabilities')).json();expect(capabilities).toEqual({enabled:false,localOnly:true,profiles:[]});
 const response=await fetch(url+'/jobs',{method:'POST',headers:{'content-type':'application/json','x-butler-token':'csrf'},body:JSON.stringify({requestId:randomUUID(),previewId:randomUUID(),contractHash:'a'.repeat(64)})});expect(response.status).toBe(503);expect((await response.json()).code).toBe('CODE_PRODUCT_DISABLED');expect(existsSync(join(directory,'code-tasks'))).toBe(false);
});

it('recovers only a proven unsubmitted cleanup failure through the local host action',async()=>{
 const {f,options}=setup();let fail=true,sends=0;
 const service=new CodeProductService({...options,dataDir:join(f.directory,'cleanup-recovery'),sessionOptions:()=>({adapterFactory:()=>()=>({
  async start(){if(fail)throw Object.assign(Error('cleanup'),{code:'CODEX_PROCESS_CLEANUP_FAILED'});},
  async createThread(){return 'owned-cleanup-thread';},async resumeThread(){},async interrupt(){},async close(){},
  async runTurn(request,ack){sends++;await ack('known-turn');return {threadId:request.threadId,turnId:'known-turn',status:'failed',text:''};},async reconcile(){return {kind:'not_found'};}
 })})});cleanup.push(()=>service.close());
 const j=create(service,preview(service));await service.action(j.id,{requestId:randomUUID(),action:'execute'});
 await expect.poll(()=>service.detail(j.id).active).toBe(false);expect(sends).toBe(0);
 fail=false;await service.action(j.id,{requestId:randomUUID(),action:'reconcile'});
 expect(service.detail(j.id).commands).toHaveLength(1); // MCP reconciliation remains read-only.
 service.recoverUnsubmittedCleanup(j.id,'local-recovery');service.recoverUnsubmittedCleanup(j.id,'local-recovery');
 expect(service.detail(j.id).commands.filter(c=>c.status==='queued')).toHaveLength(1);
 await service.action(j.id,{requestId:randomUUID(),action:'execute'});await expect.poll(()=>service.detail(j.id).active).toBe(false);
 expect(sends).toBe(1);await service.action(j.id,{requestId:randomUUID(),action:'reconcile'});service.recoverUnsubmittedCleanup(j.id,'later-recovery');
 expect(sends).toBe(1);expect(service.detail(j.id).commands).toHaveLength(2);
});
