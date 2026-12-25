import {fixtureKeys,openTestModel} from './model-service-fixture.js';
import {afterEach,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/server/store.js';
import {ButlerRuntime} from '../src/server/runtime.js';
import {ModelService} from '../src/server/model-service.js';
import {UwService} from '../src/server/uw/service.js';
import {UwStore} from '../src/server/uw/store.js';
import {AgentStore} from '../src/server/agents/store.js';
import {HarnessSupervisor} from '../src/server/agents/supervisor.js';
import {BrowserStore} from '../src/server/browser/store.js';
import {BrowserService} from '../src/server/browser/service.js';
import type {DriverInput,DriverOptions} from '../src/server/adapters/harness.js';
import type {SessionDetail} from '../src/shared/types.js';
const cleanups:Array<()=>Promise<unknown>>=[];
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close();});
async function fixture(){const dataDir=await mkdtemp(join(tmpdir(),'model-runtime-'));cleanups.push(()=>rm(dataDir,{recursive:true,force:true}));const service=await openTestModel({keyStore:fixtureKeys(),dataDir,legacyModel:'deepseek-v4-flash',readLegacyKey:async()=> 'fixture-key'});cleanups.push(async()=>service.close());return {dataDir,service};}
const nextConnection={baseUrl:'https://fixture.example/anthropic',model:'custom/model',apiKey:'fixture-new-key'};
function head(service:ModelService,assertActive=async()=>{}){
 const finish=vi.fn(async()=>{}),begin=vi.fn(async(_input:{sessionId:string;agent:string;invocationId:string;model:string})=>({connection:{baseUrl:'http://127.0.0.1:3210/v1',apiKey:randomUUID(),model:'gpt-fixture',protocol:'responses' as const,revision:'owner-2'},finish,assertActive}));
 service.configureSourceGuard(()=>{throw Error('personal source must not run');});service.configureManagedInference({view:()=>({model:'gpt-fixture',revision:'owner-2',models:[{id:'gpt-fixture',label:'GPT'}]}),check:()=>{},begin});return {begin,finish};
}
it('does not execute a browser decision when its source is revoked after inference',async()=>{
 const {service,dataDir}=await fixture();let allowed=true;head(service,async()=>{if(!allowed)throw Error('revoked');});const store=new BrowserStore(join(dataDir,'browser.sqlite'));
 const engine={navigate:vi.fn(async()=>({id:'page',url:'https://example.org',title:'Page',text:'',observedAt:'',truncated:false,elements:[]})),read:async()=>{throw Error('unused');},act:async()=>{throw Error('unused');},download:async()=>{throw Error('unused');},closePage:async()=>{},close:async()=>{}};
 const browser=new BrowserService({store,dataDir,projectRoot:dataDir,modelService:service,isConfigured:()=>true,engine,driverFactory:async()=>({close:async()=>{},decide:async()=>{allowed=false;return {kind:'navigate',url:'https://example.org'};}})});cleanups.push(async()=>{await browser.close();store.close();});
 const job=browser.start({requestId:randomUUID(),text:'read example',model:'deepseek-flash'});await expect.poll(()=>store.get(job.id)?.status).toBe('failed');expect(engine.navigate).not.toHaveBeenCalled();
});
it('admits every Butler turn before starting the unchanged local driver and retires its temporary capability',async()=>{
 const {service,dataDir}=await fixture(),h=head(service),store=new Store(join(dataDir,'state.sqlite')),seen:DriverOptions[]=[];const close=vi.fn(async()=>{});
 const runtime=new ButlerRuntime({store,dataDir,projectRoot:dataDir,onChange(){},modelService:service,driverFactory:async o=>{seen.push(o);return {close,run:async()=> 'head answer'};}});cleanups.push(async()=>{await runtime.close();store.close();});
 for(const text of ['first','continue']){const task=await runtime.send({requestId:randomUUID(),text,model:'deepseek-flash'});await expect.poll(()=>store.getTask(task.id)?.status).toBe('succeeded');await expect.poll(()=>service.inferenceInventory().inFlight).toBe(0);}
 expect(seen).toHaveLength(2);expect(seen.every(s=>s.projectRoot===dataDir&&s.connection?.model==='gpt-fixture')).toBe(true);expect(seen[0].connection?.apiKey).not.toBe(seen[1].connection?.apiKey);expect(h.finish).toHaveBeenCalledTimes(2);expect(close).toHaveBeenCalledTimes(2);
});
it('keeps an existing Agent session and local workspace while routing its model through the admitted source',async()=>{
 const {service,dataDir}=await fixture(),store=new AgentStore(join(dataDir,'agents.sqlite')),seen:DriverOptions[]=[];
 const supervisor=new HarnessSupervisor(store,{dataDir,projectRoot:dataDir,modelService:service,model:()=>service.defaultModel(),configured:()=>service.configured(),authorized:()=>true,factory:async o=>{seen.push(o);return {close:async()=>{},run:async()=> 'head answer'};}});cleanups.push(async()=>{await supervisor.close();store.close();});
 const session=supervisor.create('local',{requestId:randomUUID(),title:'Original'}),h=head(service),run=supervisor.send('local',session.id,{requestId:randomUUID(),text:'continue locally'});
 await expect.poll(()=>store.get('runs',run.id)?.status).toBe('completed');await expect.poll(()=>h.finish.mock.calls.length).toBe(1);
 expect(seen[0]).toMatchObject({projectRoot:dataDir,connection:{model:'gpt-fixture',protocol:'responses'}});expect(h.begin.mock.calls[0][0]).toMatchObject({sessionId:'harness:agent:'+session.id});expect(supervisor.session(session.id,'local').id).toBe(session.id);
});
it('uses the original UW workspace and closes the local driver before releasing its model lease',async()=>{
 const {service,dataDir}=await fixture(),h=head(service),store=new UwStore(join(dataDir,'uw.sqlite')),seen:any[]=[],order:string[]=[];
 h.finish.mockImplementation(async()=>{order.push('finish');});const uw=new UwService({store,dataDir,projectRoot:dataDir,modelService:service,model:()=>service.defaultModel(),adapter:{read:async()=>({session:{id:'thread',archived:false,cwd:dataDir},items:[],coverageNote:''} as unknown as SessionDetail),readTurn:async()=>({status:'completed',items:[]})},codexSync:{status:async()=>({state:'ready',canSend:true,reason:''}),list:()=>[],send:async()=>{throw Error('unused');},reconcile:async()=>{}},driverFactory:async o=>{seen.push(o);return {close:async()=>{order.push('close');},decide:async()=>({kind:'finish',message:'done'})};}});cleanups.push(async()=>{await uw.close();store.close();});
 const task=await uw.send('thread',{requestId:randomUUID(),text:'inspect'});await uw.reconcile();await expect.poll(()=>h.finish.mock.calls.length).toBe(1);
 expect(seen[0]).toMatchObject({cwd:dataDir,connection:{protocol:'responses'}});expect(order).toEqual(['close','finish']);expect(store.get(task.id)?.status).toBe('completed');
});
it('keeps browser tools on the receiver and uses one admitted model capability for the full decision loop',async()=>{
 const {service,dataDir}=await fixture(),h=head(service),store=new BrowserStore(join(dataDir,'browser.sqlite')),seen:any[]=[];
 const engine={navigate:vi.fn(async()=>({id:'page',url:'https://example.org',title:'Local browser',text:'content',observedAt:'',truncated:false,elements:[]})),read:async()=>{throw Error('unused');},act:async()=>{throw Error('unused');},download:async()=>{throw Error('unused');},closePage:async()=>{},close:async()=>{}};
 const browser=new BrowserService({store,dataDir,projectRoot:dataDir,modelService:service,isConfigured:()=>true,engine,driverFactory:async o=>{seen.push(o);let count=0;return {close:async()=>{},decide:async()=>++count===1?{kind:'navigate',url:'https://example.org'}:{kind:'present',title:'Read',summary:'done',cards:[]}};}});cleanups.push(async()=>{await browser.close();store.close();});
 const job=browser.start({requestId:randomUUID(),text:'read example',model:'deepseek-flash'});
 await expect.poll(()=>store.get(job.id)?.status).toBe('completed');await expect.poll(()=>h.finish.mock.calls.length).toBe(1);
 expect(seen[0]).toMatchObject({sessionId:job.id,projectRoot:dataDir,connection:{model:'gpt-fixture',protocol:'responses'}});expect(engine.navigate).toHaveBeenCalledWith(job.id,'https://example.org');expect(h.begin).toHaveBeenCalledOnce();
});
it('rebuilds the Butler driver with the new snapshot and excludes old-connection history',async()=>{const {service,dataDir}=await fixture(),store=new Store(join(dataDir,'state.sqlite')),seen:Array<{options:DriverOptions;input:DriverInput}>=[];const runtime=new ButlerRuntime({store,dataDir,projectRoot:dataDir,onChange(){},modelService:service,driverFactory:async options=>({async close(){},async run(input){seen.push({options,input});return 'fixture answer';}})});cleanups.push(async()=>{await runtime.close();store.close();});service.configureLifecycle({busy:()=>runtime.modelBusy(),invalidate:()=>runtime.resetConnection()});const request={requestId:'old',text:'OLD PRIVATE HISTORY',model:'deepseek-v4-flash'};const old=await runtime.send(request);await expect.poll(()=>store.getTask(old.id)?.status).toBe('succeeded');await service.save(nextConnection);expect((await runtime.send(request)).id).toBe(old.id);expect(seen).toHaveLength(1);const current=await runtime.send({requestId:'current',text:'new',model:'custom/model'});await expect.poll(()=>store.getTask(current.id)?.status).toBe('succeeded');expect(seen[0].options.connection?.model).toBe('deepseek-flash');expect(seen[1].options.connection?.baseUrl).toBe(nextConnection.baseUrl);expect(seen[1].input.referenceHistory).not.toContain('OLD PRIVATE HISTORY');});
it('checks all Butler active records beyond its 40-row display limit',async()=>{const {service,dataDir}=await fixture(),store=new Store(join(dataDir,'state.sqlite'));const runtime=new ButlerRuntime({store,dataDir,projectRoot:dataDir,onChange(){},modelService:service});cleanups.push(async()=>{await runtime.close();store.close();});store.createTask({requestId:'hidden-active',text:'active',model:'deepseek-flash'});for(let i=0;i<45;i++){const {task}=store.createTask({requestId:'done'+i,text:'done',model:'deepseek-flash'});store.updateTask(task.id,'succeeded');}expect(runtime.modelBusy()).toBe(true);service.configureLifecycle({busy:()=>runtime.modelBusy(),invalidate:()=>runtime.resetConnection()});await expect(service.save(nextConnection)).rejects.toMatchObject({status:409});});
it('rejects a UW request whose asynchronous preparation crosses a connection change',async()=>{const {service,dataDir}=await fixture(),store=new UwStore(join(dataDir,'uw.sqlite'));let ready!:(detail:SessionDetail)=>void;const detail={session:{id:'thread',archived:false}} as SessionDetail;const uw=new UwService({store,dataDir,projectRoot:dataDir,modelService:service,model:()=>service.defaultModel(),adapter:{read:()=>new Promise(resolve=>{ready=resolve;}),readTurn:async()=>({status:'completed',items:[]})},codexSync:{status:async()=>({state:'ready',canSend:true,reason:''}),list:()=>[],send:async()=>{throw Error('unused');},reconcile:async()=>{}},driverFactory:async()=>{throw Error('must not start');}});cleanups.push(async()=>{await uw.close();store.close();});const pending=uw.send('thread',{requestId:'async-request',text:'private'});await service.save(nextConnection);ready(detail);await expect(pending).rejects.toMatchObject({status:409});expect(store.listTasks('thread')).toHaveLength(0);});
it('does not continue an old Agent session under a changed service',async()=>{const {service,dataDir}=await fixture(),store=new AgentStore(join(dataDir,'agents.sqlite'));const supervisor=new HarnessSupervisor(store,{dataDir,projectRoot:dataDir,modelService:service,model:()=>service.defaultModel(),configured:()=>true,authorized:()=>true});cleanups.push(async()=>{await supervisor.close();store.close();});const session=supervisor.create('local',{requestId:'11111111-1111-4111-8111-111111111111',title:'Old session'});await service.save(nextConnection);expect(()=>supervisor.send('local',session.id,{requestId:'22222222-2222-4222-8222-222222222222',text:'continue'})).toThrow(/之前的模型连接/);});
it('does not resume a completed browser conversation under a changed service',async()=>{const {service,dataDir}=await fixture(),store=new BrowserStore(join(dataDir,'browser.sqlite'));const browser=new BrowserService({store,dataDir,projectRoot:dataDir,modelService:service,isConfigured:()=>true,driverFactory:async()=>{throw Error('unused');},engine:{navigate:async()=>{throw Error('unused');},read:async()=>{throw Error('unused');},act:async()=>{throw Error('unused');},download:async()=>{throw Error('unused');},closePage:async()=>{},close:async()=>{}}});cleanups.push(async()=>{await browser.close();store.close();});const job=store.create({requestId:'11111111-1111-4111-8111-111111111111',text:'old',model:'deepseek-v4-flash'});service.bind('browser',job.id);store.update(job.id,{status:'completed'});await service.save(nextConnection);expect(()=>browser.message(job.id,{requestId:'22222222-2222-4222-8222-222222222222',text:'continue',model:'custom/model',expectedTurnId:job.currentTurnId!})).toThrow(/之前的模型连接/);});

it('retains the UW source lease if stopping its original driver fails concurrently with a late decision',async()=>{
 const {service,dataDir}=await fixture(),h=head(service),store=new UwStore(join(dataDir,'uw.sqlite'));let decide!:(v:any)=>void,failClose!:(e:Error)=>void;
 const close=vi.fn(()=>new Promise<void>((_resolve,reject)=>{failClose=reject;}));
 const uw=new UwService({store,dataDir,projectRoot:dataDir,modelService:service,model:()=>service.defaultModel(),adapter:{read:async()=>({session:{id:'thread',archived:false,cwd:dataDir},items:[],coverageNote:''} as unknown as SessionDetail),readTurn:async()=>({status:'completed',items:[]})},codexSync:{status:async()=>({state:'ready',canSend:true,reason:''}),list:()=>[],send:async()=>{throw Error('unused');},reconcile:async()=>{}},driverFactory:async()=>({close,decide:()=>new Promise(resolve=>{decide=resolve;})})});cleanups.push(async()=>{await uw.close();store.close();});
 const task=await uw.send('thread',{requestId:randomUUID(),text:'inspect'});const working=uw.reconcile();await expect.poll(()=>typeof decide).toBe('function');const stopped=uw.stop('thread',task.id);await expect.poll(()=>typeof failClose).toBe('function');
 decide({kind:'finish',message:'late result'});await new Promise(r=>setTimeout(r,0));const premature=h.finish.mock.calls.length;failClose(Error('worker shutdown uncertain'));await stopped;await working;
 expect(premature).toBe(0);expect(h.finish).toHaveBeenCalledWith('unknown');expect(close).toHaveBeenCalledOnce();expect(service.inferenceInventory().inFlight).toBe(1);
});

it('does not release a browser model lease while a concurrent stop is still closing its driver',async()=>{
 const {service,dataDir}=await fixture(),h=head(service),store=new BrowserStore(join(dataDir,'browser.sqlite'));let decide!:(v:any)=>void,failClose!:(e:Error)=>void;
 let closing:Promise<void>|undefined;const close=vi.fn(()=>closing??=new Promise<void>((_resolve,reject)=>{failClose=reject;}));
 const engine={navigate:async()=>{throw Error('unused');},read:async()=>{throw Error('unused');},act:async()=>{throw Error('unused');},download:async()=>{throw Error('unused');},closePage:async()=>{},close:async()=>{}};
 const browser=new BrowserService({store,dataDir,projectRoot:dataDir,modelService:service,isConfigured:()=>true,engine,driverFactory:async()=>({close,decide:()=>new Promise(resolve=>{decide=resolve;})})});cleanups.push(async()=>{await browser.close();store.close();});
 const job=browser.start({requestId:randomUUID(),text:'inspect',model:'deepseek-flash'});await expect.poll(()=>typeof decide).toBe('function');const stopping=browser.stop(job.id);await expect.poll(()=>typeof failClose).toBe('function');
 decide({kind:'present',title:'late',summary:'late',cards:[]});await new Promise(r=>setTimeout(r,0));const calls=close.mock.calls.length;failClose(Error('worker shutdown uncertain'));await stopping;await browser.idle();
 expect(calls).toBe(1);expect(h.finish).toHaveBeenCalledWith('unknown');expect(service.inferenceInventory().inFlight).toBe(1);
});
