import {afterEach,expect,it,vi} from 'vitest';import {mkdtempSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';import {randomUUID} from 'node:crypto';
import {CodexServerBusyError,CodexServerService} from '../src/server/agent-workbench/service';import {CodexServerStore} from '../src/server/agent-workbench/store';import type {ServerRpc,RpcEvent} from '../src/server/agent-workbench/connection';
const cleanup:Array<()=>unknown>=[];afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
class Rpc implements ServerRpc {
 reset=vi.fn(async()=>{});
 listeners=new Set<(e:RpcEvent)=>void>();calls:string[]=[];approve=vi.fn();pendingStart:Promise<void>|null=null;native='original-native';
 async request<T>(method:string,params:any={}):Promise<T>{this.calls.push(method);if(method==='thread/start'||method==='thread/resume')return {thread:{id:this.native}} as T;if(method==='turn/start'){
  this.emit({method:'turn/completed',params:{threadId:this.native,turn:{id:'turn-1',status:'completed',items:[{id:'reply',type:'agentMessage',text:'from head'}]}}});if(this.pendingStart)await this.pendingStart;return {turn:{id:'turn-1',status:'completed',items:[]}} as T;
 }return {} as T;}
 onEvent(f:(e:RpcEvent)=>void){this.listeners.add(f);return()=>this.listeners.delete(f);}emit(e:RpcEvent){for(const f of this.listeners)f(e);}respond(...args:any[]){this.approve(...args);}reject(){}close(){}
}
it('the real Session service uses the admitted local engine and waits for turn/start before releasing its lease',async()=>{
 const root=mkdtempSync(join(tmpdir(),'brain-service-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}));const original=new Rpc(),body=new Rpc(),finish=vi.fn(async()=>{});
 let release!:()=>void;body.pendingStart=new Promise<void>(r=>release=r);
 const service=new CodexServerService({rpc:original,store:new CodexServerStore(join(root,'sessions.sqlite')),directory:root,projects:()=>[],inferenceCatalog:async()=>({connected:true,account:'chatgpt',source:'owner-brain',error:'',models:[{id:'fixture',name:'Fixture',efforts:['medium'],defaultEffort:'medium',isDefault:true}]}),inference:{begin:async()=>body,remember:()=>{},ready:()=>true,finish}});cleanup.push(()=>service.close());
 await service.connect();const session=service.create({requestId:randomUUID(),title:'Original',projectId:null});service.send(session.id,{requestId:randomUUID(),text:'Run here',model:'fixture',effort:'medium'});
 await vi.waitFor(()=>expect(body.calls).toContain('turn/start'));expect(finish).not.toHaveBeenCalled();expect(original.calls).not.toContain('turn/start');
 expect(()=>service.send(session.id,{requestId:randomUUID(),text:'Do not overlap',model:'fixture',effort:'medium'})).toThrow();
 release();await vi.waitFor(()=>expect(finish).toHaveBeenCalledWith(session.id,'completed'));expect(service.session(session.id).messages.some(m=>m.text==='from head')).toBe(true);expect(service.session(session.id).nativeThreadId).toBe('original-native');
});

it('prepares an explicit head-only turn without a personal login and blocks other sends during native release',async()=>{
 const root=mkdtempSync(join(tmpdir(),'brain-scoped-service-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}));const original=new Rpc(),body=new Rpc(),begin=vi.fn(async()=>body),finish=vi.fn(async()=>{});
 let release!:()=>void;original.reset.mockImplementation(()=>new Promise<void>(r=>release=r));
 const catalog={connected:true,account:'chatgpt' as const,source:'owner-brain' as const,error:'',models:[{id:'fixture',name:'Fixture',efforts:['medium'],defaultEffort:'medium',isDefault:true}]};
 const service=new CodexServerService({rpc:original,store:new CodexServerStore(join(root,'sessions.sqlite')),directory:root,projects:()=>[],inferenceCatalog:async source=>source?catalog:null,inference:{begin,remember:()=>{},ready:()=>true,finish}});cleanup.push(()=>service.close());
 const session=service.create({requestId:randomUUID(),title:'Original',projectId:null}),other=service.create({requestId:randomUUID(),title:'Other',projectId:null});
 const input={requestId:randomUUID(),text:'Use head quota',model:'fixture',effort:'medium',inferenceSource:'owner-brain' as const};const pending=service.sendRequest(session.id,input);
 await vi.waitFor(()=>expect(original.reset).toHaveBeenCalled());expect(()=>service.send(other.id,{...input,inferenceSource:undefined,requestId:randomUUID()})).toThrow(/准备/);expect(begin).not.toHaveBeenCalled();
 release();await pending;await vi.waitFor(()=>expect(finish).toHaveBeenCalled());
 expect(begin).toHaveBeenCalledWith(expect.objectContaining({requiredSource:'owner-brain',sessionId:session.id,invocationId:input.requestId}));expect(original.calls).toEqual([]);expect(body.calls).toContain('turn/start');
 expect(service.catalog().connected).toBe(false);expect(service.session(session.id).nativeThreadId).toBe('original-native');
});

it.each(['model','attachments'])('retains the head-only requirement after %s rejection and a service restart',async failure=>{
 const root=mkdtempSync(join(tmpdir(),'brain-scoped-rejected-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}));const original=new Rpc();
 const personal={connected:true,account:'chatgpt' as const,error:'',models:[{id:'personal-model',name:'Personal',efforts:['medium'],defaultEffort:'medium',isDefault:true}]};
 const head={...personal,source:'owner-brain' as const,models:[{...personal.models[0],id:failure==='model'?'head-model':'personal-model'}]};
 const make=()=>new CodexServerService({rpc:original,store:new CodexServerStore(join(root,'sessions.sqlite')),directory:root,projects:()=>[],inferenceCatalog:async source=>source?head:personal,documentInputs:async()=>{if(failure==='attachments')throw Error('fixture input unavailable');return {images:[],writableRoots:[]};}});
 let service=make();await service.connect();const session=service.create({requestId:randomUUID(),title:'Original',projectId:null});
 const input={requestId:randomUUID(),text:'Head only',model:'personal-model',effort:'medium',inferenceSource:'owner-brain' as const};
 await service.sendRequest(session.id,input).catch(()=>{});expect(original.calls).not.toContain('turn/start');service.close();
 service=make();cleanup.push(()=>service.close());await service.connect();const {inferenceSource,...stripped}=input;
 await expect(service.sendRequest(session.id,stripped)).rejects.toThrow(/编号/);
 expect(()=>service.send(session.id,stripped)).toThrow(/编号/);
 await expect(service.sendDocument(session.id,{requestId:input.requestId,text:input.text})).rejects.toThrow(/编号/);
 expect(original.calls).not.toContain('turn/start');
});


const workerCatalog={connected:true,account:'chatgpt' as const,source:'owner-brain' as const,error:'',models:[{id:'worker-model',name:'Worker',efforts:['medium'],defaultEffort:'medium',isDefault:true}]};
function workerFixture(extra:Partial<ConstructorParameters<typeof CodexServerService>[0]>={}){
 const root=mkdtempSync(join(tmpdir(),'worker-preflight-'));
 cleanup.push(()=>rmSync(root,{recursive:true,force:true}));
 const original=new Rpc(),worker=new Rpc(),begin=vi.fn(async()=>worker);
 const store=new CodexServerStore(join(root,'sessions.sqlite'));
 const service=new CodexServerService({rpc:original,store,directory:root,projects:()=>[],
  inferenceCatalog:async source=>source===workerCatalog.source?workerCatalog:null,
  inference:{begin,remember:()=>{},ready:()=>true,finish:async()=>{}},...extra});
 cleanup.push(()=>service.close());
 const session=service.create({requestId:randomUUID(),title:'Worker',projectId:null},{id:randomUUID(),inferenceSource:'owner-brain'});
 return {original,worker,begin,service,store,session};
}
it('uses the native server login for an ordinary send in a previously bound room after choosing local quota',async()=>{
 const infer=vi.fn(async (source?:'owner-brain'|'group-pool')=>{if(source)throw Error('external source unavailable');return null;});
 const f=workerFixture({explicitLocal:()=>true,inferenceCatalog:infer,inferenceEnabled:()=>false});
 const request=vi.spyOn(f.original,'request');
 request.mockImplementation(async(method,params)=>{
  if(method==='account/read')return {account:{type:'chatgpt'}};
  if(method==='model/list')return {data:[{model:'local',displayName:'Local',isDefault:true,defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'medium'}]}],nextCursor:null};
  return Rpc.prototype.request.call(f.original,method,params);
 });
 await f.service.sendDocument(f.session.id,{requestId:randomUUID(),text:'ordinary local message'});
 await vi.waitFor(()=>expect(f.original.calls).toContain('turn/start'));
 expect(infer.mock.calls.every(([source])=>!source)).toBe(true);
 expect(f.service.session(f.session.id).inferenceSource).toBe('owner-brain');
 expect(f.worker.calls).not.toContain('turn/start');
 await expect(f.service.sendDocument(f.session.id,{requestId:randomUUID(),text:'delegated job'},undefined,undefined,'owner-brain')).rejects.toThrow('external source unavailable');
});
it('uses the bound worker catalog through dispatch when an unrelated catalog refresh fails',async()=>{
 let resume!:()=>void;
 const f=workerFixture({documentInputs:async()=>{
  await new Promise<void>(resolve=>{resume=resolve;});
  return {images:[],writableRoots:[]};
 }});
 const request={requestId:randomUUID(),text:'worker document'};
 const send=f.service.sendDocument(f.session.id,request);
 await vi.waitFor(()=>expect(resume).toBeTypeOf('function'));
 const other=await f.service.connect('group-pool');expect(other.connected).toBe(false);
 resume();await expect(send).resolves.toMatchObject({requestId:request.requestId});
 await vi.waitFor(()=>expect(f.worker.calls).toContain('turn/start'));
 await f.service.sendDocument(f.session.id,request);
 expect(f.worker.calls.filter(m=>m==='turn/start')).toHaveLength(1);
 expect(f.original.calls).not.toContain('turn/start');
 expect(f.begin).toHaveBeenCalledWith(expect.objectContaining({requiredSource:'owner-brain',model:'worker-model'}));
});
it('preserves a retryable preflight and its bound source without reserving a failed request',async()=>{
 const f=workerFixture(),input={requestId:randomUUID(),text:'same request',model:'worker-model',effort:'medium'};
 f.original.reset.mockRejectedValueOnce(new CodexServerBusyError('读取仍在进行。'));
 await expect(f.service.sendRequest(f.session.id,input)).rejects.toBeInstanceOf(CodexServerBusyError);
 expect(f.store.receipt(input.requestId)).toBeUndefined();
 expect(f.service.deliveries(f.session.id,[input.requestId])).toEqual([]);
 expect(f.begin).not.toHaveBeenCalled();
 await f.service.sendRequest(f.session.id,input);await f.service.sendRequest(f.session.id,input);
 await vi.waitFor(()=>expect(f.worker.calls.filter(m=>m==='turn/start')).toHaveLength(1));
 expect(f.begin).toHaveBeenCalledWith(expect.objectContaining({requiredSource:'owner-brain',invocationId:input.requestId}));
});
it('reports the actual bound source failure before a turn and never falls back to a cached catalog',async()=>{
 const f=workerFixture({inferenceCatalog:async source=>{
  if(source===workerCatalog.source)throw Error('Fixture quota access revoked');
  return {...workerCatalog,source:'group-pool'};
 }});
 await f.service.connect('group-pool');
 const request={requestId:randomUUID(),text:'owner only'};
 await expect(f.service.sendDocument(f.session.id,request)).rejects.toThrow('Fixture quota access revoked');
 expect(f.store.receipt(request.requestId)).toBeUndefined();
 expect(f.begin).not.toHaveBeenCalled();
 expect(f.original.calls).toEqual([]);
});
it('defers a room document when the catalog itself is still preparing the native source',async()=>{
 const catalog=vi.fn(async()=>workerCatalog);
 catalog.mockRejectedValueOnce(new CodexServerBusyError('Preparing the native source'));
 const f=workerFixture({inferenceCatalog:catalog}),request={requestId:randomUUID(),text:'wait for catalog'};
 await expect(f.service.sendDocument(f.session.id,request)).rejects.toBeInstanceOf(CodexServerBusyError);
 expect(f.store.receipt(request.requestId)).toBeUndefined();
 expect(f.begin).not.toHaveBeenCalled();
 await f.service.sendDocument(f.session.id,request);await f.service.sendDocument(f.session.id,request);
 await vi.waitFor(()=>expect(f.worker.calls.filter(m=>m==='turn/start')).toHaveLength(1));
 expect(f.begin).toHaveBeenCalledWith(expect.objectContaining({requiredSource:'owner-brain',invocationId:request.requestId}));
});
it('can refresh a draining source while restoring an idle worker after restart',async()=>{
 const root=mkdtempSync(join(tmpdir(),'source-refresh-'));
 cleanup.push(()=>rmSync(root,{recursive:true,force:true}));
 const original=new Rpc(),db=join(root,'sessions.sqlite');
 const first=new CodexServerService({rpc:original,store:new CodexServerStore(db),directory:root,projects:()=>[]});
 first.create({requestId:randomUUID(),title:'Restored worker',projectId:null},{id:randomUUID(),inferenceSource:'owner-brain'});
 first.close();
 let activeRefresh:Promise<unknown>;
 const reconcileFinished=vi.fn(async()=>{await activeRefresh;});
 vi.useFakeTimers();cleanup.push(()=>vi.useRealTimers());
 const service=new CodexServerService({rpc:original,store:new CodexServerStore(db),directory:root,projects:()=>[],
  inference:{begin:async()=>null,finish:async()=>{},remember:()=>{},ready:()=>true,reconcileFinished},
  inferenceCatalog:async()=>{
   // Lease reconciliation also waits on this same device refresh.
   await Promise.resolve();
   await service.prepareInferenceSource();
   return workerCatalog;
  }});
 cleanup.push(()=>service.close());
 activeRefresh=service.connect('owner-brain');
 await expect(activeRefresh).resolves.toMatchObject({connected:true,source:'owner-brain'});
 expect(original.reset).toHaveBeenCalledOnce();
 expect(reconcileFinished).not.toHaveBeenCalled();
 await vi.advanceTimersByTimeAsync(2501);
 expect(reconcileFinished).toHaveBeenCalledOnce();
 expect(original.calls).not.toContain('turn/start');
});

it('accepts the same-owner pinned subscription for an explicitly head-only Server task',async()=>{
 const f=workerFixture({inferenceCatalog:async()=>({...workerCatalog,source:'group-pool',ownerSubscription:true})});
 const input={requestId:randomUUID(),text:'use my head',model:'worker-model',effort:'medium'};
 await f.service.sendRequest(f.session.id,input);await vi.waitFor(()=>expect(f.worker.calls).toContain('turn/start'));
 expect(f.begin).toHaveBeenCalledWith(expect.objectContaining({requiredSource:'owner-brain'}));expect(f.original.calls).not.toContain('turn/start');
});

it('captures a restarted ordinary Server session missing its idle policy using its original thread',async()=>{
 const root=mkdtempSync(join(tmpdir(),'owner-cold-server-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}));
 const db=join(root,'sessions.sqlite'),store=new CodexServerStore(db),id=randomUUID(),nativeThreadId='old-thread';
 store.save({id,projectId:null,title:'Original',cwd:root,nativeThreadId,state:'idle',turnId:null,messages:[],model:'fixture',effort:'medium',pending:[],error:'',updatedAt:new Date().toISOString()});store.close();
 const original=new Rpc();original.native=nativeThreadId;const remember=vi.fn();
 const service=new CodexServerService({rpc:original,store:new CodexServerStore(db),directory:root,projects:()=>[],inference:{ready:()=>false,remember,begin:async()=>null,finish:async()=>{}}});cleanup.push(()=>service.close());
 await service.prepareInferenceSource(undefined,true);expect(remember).toHaveBeenCalledWith(id,expect.objectContaining({thread:{id:nativeThreadId}}));
 expect(original.calls).not.toContain('thread/start');expect(original.calls).not.toContain('turn/start');
});

it('refreshes the ordinary document source after selecting the private pool while a local catalog was cached',async()=>{
 const root=mkdtempSync(join(tmpdir(),'owner-source-catalog-'));cleanup.push(()=>rmSync(root,{recursive:true,force:true}));
 const original=new Rpc(),worker=new Rpc(),begin=vi.fn(async()=>worker);
 const originalRequest=original.request.bind(original);original.request=async(method,params)=>method==='account/read'?{account:{type:'chatgpt'}} as any:method==='model/list'?{data:[{id:'old',model:'old',displayName:'Old',isDefault:true,defaultReasoningEffort:'low',supportedReasoningEfforts:[{reasoningEffort:'low'}]}]} as any:originalRequest(method,params);
 let selected=false;const service=new CodexServerService({rpc:original,store:new CodexServerStore(join(root,'sessions.sqlite')),directory:root,projects:()=>[],inferenceCatalog:async()=>selected?{...workerCatalog,source:'group-pool',ownerSubscription:true}:null,inference:{begin,remember:()=>{},ready:()=>true,finish:async()=>{}}});cleanup.push(()=>service.close());
 expect((await service.connect()).models[0]?.id).toBe('old');const session=service.create({requestId:randomUUID(),title:'Original',projectId:null});selected=true;
 await service.sendDocument(session.id,{requestId:randomUUID(),text:'ordinary message'});
 await vi.waitFor(()=>expect(begin).toHaveBeenCalledWith(expect.objectContaining({model:'worker-model',requiredSource:'group-pool',requireOwnerPool:true})));
 expect(original.calls).not.toContain('turn/start');
});
