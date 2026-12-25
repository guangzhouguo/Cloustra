import {it,expect,afterEach,vi} from 'vitest';
import {mkdtempSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {AppWorkspaceService} from '../src/server/app-workspace-service';
import {CodexServerService} from '../src/server/agent-workbench/service';
import {CodexServerStore} from '../src/server/agent-workbench/store';
import {NativeRoomExecutor} from '../src/server/room-coordinator/native-executor';
import {RoomCoordinatorService} from '../src/server/room-coordinator/service';
import {CodexWorkspaceService} from '../src/server/codex-workspace';
import {validateWorkspaceDirectory} from '../src/client/app-workspace-client';
const clean:Array<()=>void>=[];afterEach(()=>clean.splice(0).reverse().forEach(f=>f()));
it('offers native Mini and Server Sessions in the same room without changing existing drivers',async()=>{
 const f=setup(),p=await f.service.createProject({requestId:randomUUID(),name:'两种模式',path:f.dir,createDirectory:false,collaboration:true});
 const nativeId=randomUUID(),createSession=vi.fn(async()=>({id:nativeId,cwd:f.dir,projectId:'native-project',title:'原生'}));
 const service=new AppWorkspaceService({...f.options,native:{createProject:async()=>({id:'native-project'}),createSession} as any});
 const request={requestId:randomUUID(),projectId:p.id,title:'原生',mode:'native'};
 const a=await service.createSession(request),b=await service.createSession({requestId:randomUUID(),projectId:p.id,title:'Server',mode:'server'});
 expect(a).toMatchObject({connected:true,session:{nativeThreadId:nativeId}});expect(a.session.executionDriver).toBeUndefined();
 const executor=new NativeRoomExecutor({workspace:f.store,app:service,server:f.server,read:f.read});
 expect(executor.eligible(a.session)).toBe(false);
 expect(executor.eligible(b.session)).toBe(true);
 expect(new NativeRoomExecutor({workspace:f.store,app:service,read:f.read,nativeInferenceStatus:id=>id===nativeId?{source:'owner-brain',binding:'same-process'}:undefined}).eligible(a.session)).toBe(true);
 expect(createSession).toHaveBeenCalledWith(expect.anything(),{inferenceSource:'owner-brain',collaborationSession:true});
 expect(b.session.executionDriver).toBe('codex-server');expect(f.server.hasSession(a.session.id)).toBe(false);
 expect((await service.createSession(request)).session.id).toBe(a.session.id);expect(createSession).toHaveBeenCalledTimes(1);
 await expect(service.createSession({...request,mode:'server'})).rejects.toThrow();
});
it.each(['personal','group-pool','owner-brain'] as const)('uses the room owner for both worker modes when the device selects %s',async selected=>{
 const f=setup(),project=await f.service.createProject({requestId:randomUUID(),name:'团队房间',path:f.dir,createDirectory:false,collaboration:true});
 const createSession=vi.fn(async()=>({id:randomUUID(),cwd:f.dir,projectId:'native-project',title:'原生'}));
 const service=new AppWorkspaceService({...f.options,deviceSource:async()=>selected,native:{createProject:async()=>({id:'native-project'}),createSession} as any});
 const native=await service.createSession({requestId:randomUUID(),projectId:project.id,title:'Native',mode:'native'});
 const server=await service.createSession({requestId:randomUUID(),projectId:project.id,title:'Server',mode:'server'});
 expect(native.connected).toBe(true);expect(server.connected).toBe(true);
 expect(createSession).toHaveBeenCalledWith(expect.anything(),{inferenceSource:'owner-brain',collaborationSession:true});
 expect(f.server.session(server.session.id).inferenceSource).toBe('owner-brain');
 expect((await service.connect(server.session.id)).note).toContain('主机额度');
});

it.each([undefined,'group-pool'] as const)('reopens a room worker created with legacy source %s without changing its creation receipt',async source=>{
 const f=setup(),project=await f.service.createProject({requestId:randomUUID(),name:'旧房间',path:f.dir,createDirectory:false,collaboration:true});
 const requestId=randomUUID(),worker=f.store.createSessionDraft(requestId,project.id,'worker',f.dir);
 f.store.bindServerSession(worker.id);f.store.publishSession(worker.id);
 const binding={id:worker.id,...source?{inferenceSource:source}:{}};
 const input={requestId,projectId:project.id,title:'worker'};
 f.server.create(input,binding);
 const reopened=await f.service.connect(worker.id);
 expect(reopened.note).toContain('主机额度');
 expect(f.server.create(input,binding).id).toBe(worker.id);
 const executor=new NativeRoomExecutor({workspace:f.store,app:f.service,server:f.server,read:f.read});
 expect(executor.eligible(reopened.session)).toBe(true);
});
it('keeps a native creation pending when Mini/native is unavailable; never creates a Server substitute',async()=>{
 const f=setup(),p=await f.service.createProject({requestId:randomUUID(),name:'原生离线',path:f.dir,createDirectory:false,collaboration:true});
 const result=await f.service.createSession({requestId:randomUUID(),projectId:p.id,title:'待连接',mode:'native'});
 expect(result.connected).toBe(false);expect(result.session.executionDriver).toBeUndefined();expect(f.server.hasSession(result.session.id)).toBe(false);
});
it('shares the original workspace creation receipt with the real native workspace service',async()=>{
 const f=setup(),p=await f.service.createProject({requestId:randomUUID(),name:'原生映射',path:f.dir,createDirectory:false,collaboration:true});
 const nativeId=randomUUID(),np={id:randomUUID(),name:p.name,roots:[{path:f.dir}]};f.store.bindProject(p.id,np.id);
 const request=vi.fn(async(method:string)=>method==='project/read'?{project:np}:method==='thread/start'?{thread:{id:nativeId}}:{});
 const native=new CodexWorkspaceService({dataDir:f.dir,workspace:f.store,bridge:{request:request as any,status:async()=>({canSend:true}) as any}});clean.push(()=>native.close());
 const service=new AppWorkspaceService({...f.options,native}),input={requestId:randomUUID(),projectId:p.id,title:'同一会话',mode:'native'};
 const result=await service.createSession(input);expect(result.connected).toBe(true);expect(result.note).toBe('');
 expect((await service.createSession(input)).session.id).toBe(result.session.id);expect(f.store.directory().sessions).toHaveLength(1);
 expect(request.mock.calls.filter(([m])=>m==='thread/start')).toHaveLength(1);
});
function setup(){const dir=realpathSync(mkdtempSync(join(tmpdir(),'collaboration-room-')));clean.push(()=>rmSync(dir,{recursive:true,force:true}));const store=new WorkspaceStore(join(dir,'workspace.sqlite'));clean.push(()=>store.close());const server=new CodexServerService({rpc:{onEvent:()=>()=>{},close(){}} as any,store:new CodexServerStore(join(dir,'server.sqlite')),directory:dir,projects:()=>store.directory().projects});clean.push(()=>server.close());const read=vi.fn(async()=>{throw Error('must not use desktop');}),options={store,codexServer:server,read};const service=new AppWorkspaceService(options);return {dir,store,server,service,read,options};}
it('publishes a collaboration Session summary that the ordinary workspace can read',async()=>{
 const f=setup(),p=await f.service.createProject({requestId:randomUUID(),name:'同步房间',path:f.dir,createDirectory:false,collaboration:true});
 const {session}=await f.service.createSession({requestId:randomUUID(),projectId:p.id,title:'同步会话'});
 const directory=await f.service.list();
 expect(validateWorkspaceDirectory(directory).sessions.find(s=>s.id===session.id)?.summary?.id).toBe(session.id);
 const foreign=structuredClone(directory);foreign.sessions.find(s=>s.id===session.id)!.summary!.id=randomUUID();
 expect(()=>validateWorkspaceDirectory(foreign)).toThrow();
});
it('binds a collaboration room to one persistent managed Session without desktop creation',async()=>{const f=setup(),input={requestId:randomUUID(),name:'协作验收',path:f.dir,createDirectory:false,collaboration:true};const p=await f.service.createProject(input);expect(p.collaboration).toBe(true);expect(f.store.townLayout().layout?.assignments[p.id]).toBe('69f0df80-2cb8-4ff5-96ec-8cc045fe0a81');expect((await f.service.createProject(input)).id).toBe(p.id);const request={requestId:randomUUID(),projectId:p.id,title:'原 Session'};const s=await f.service.createSession(request);expect(s).toMatchObject({connected:true,session:{executionDriver:'codex-server',nativeThreadId:null}});expect(f.server.session(s.session.id)).toMatchObject({id:s.session.id,projectId:p.id,inferenceSource:'owner-brain'});expect((await new AppWorkspaceService(f.options).createSession(request)).session.id).toBe(s.session.id);expect(f.store.directory().sessions).toHaveLength(1);expect((await f.service.read(s.session.id)).session.id).toBe(s.session.id);const sync=await f.service.sync(s.session.id,100);expect(sync.type).toBe('snapshot');if(sync.type==='snapshot')expect(sync.detail.session.id).toBe(s.session.id);expect(f.read).not.toHaveBeenCalled();await expect(f.service.createProject({...input,collaboration:false})).rejects.toThrow();});
it('leaves ordinary projects and existing desktop bindings unchanged',async()=>{const f=setup();const p=await f.service.createProject({requestId:randomUUID(),name:'原项目',path:f.dir,createDirectory:false});const s=await f.service.createSession({requestId:randomUUID(),projectId:p.id,title:'原会话'});expect(p.collaboration).toBeUndefined();expect(s.connected).toBe(false);expect(s.session.executionDriver).toBeUndefined();expect(f.server.hasSession(s.session.id)).toBe(false);});
it('never lets the room coordinator spend a different model quota in a collaboration room',async()=>{const f=setup(),p=await f.service.createProject({requestId:randomUUID(),name:'主机',path:f.dir,createDirectory:false,collaboration:true});const rooms=new RoomCoordinatorService({dataDir:join(f.dir,'rooms'),workspace:f.store,router:{snapshot:()=>({model:'deepseek'})} as any,executor:{} as any,autoStart:false});clean.push(()=>rooms.close());const s=rooms.ensure(p.id);expect(rooms.read(s.id).session.capabilities.send).toBe(false);await expect(rooms.send(s.id,{requestId:randomUUID(),text:'hello'},()=>{})).rejects.toThrow(/协作/);});

it('dispatches the first room task to a new Server session, then reuses the matching session',async()=>{
 const f=setup(),project=await f.service.createProject({requestId:randomUUID(),name:'分析室',path:f.dir,createDirectory:false,collaboration:true});
 const executor=new NativeRoomExecutor({workspace:f.store,app:f.service,server:f.server,read:f.read});
 const deliveries=new Map<string,import('../src/shared/codex-sync').CodexDelivery>();
 vi.spyOn(f.server,'deliveries').mockImplementation((_,ids)=>[...deliveries.values()].filter(r=>!ids||ids.includes(r.requestId)));
 const send=vi.spyOn(f.server,'sendDocument').mockImplementation(async(id,input,guard)=>{
  if(typeof guard==='function')await guard();else await guard?.beforeDispatch?.();
  expect(f.server.session(id)).toMatchObject({projectId:project.id,inferenceSource:'owner-brain'});
  const receipt={id:input.requestId,requestId:input.requestId,threadId:id,text:input.text,status:'completed' as const,turnId:'turn-'+input.requestId,createdAt:'now',updatedAt:'now',error:null};deliveries.set(input.requestId,receipt);return receipt;
 });
 const personal=vi.fn(()=>{throw Error('unexpected personal model');});
 const router={snapshot:()=>({model:'fixture',revision:'owner-1'}),async run(context:any){
  const state=JSON.parse(context.messages[0].content.split('\n').slice(1).join('\n'));
  return {model:'fixture',connectionRevision:'owner-1',usage:{inputTokens:1,outputTokens:1},decision:context.purpose==='report'?{action:'reply' as const,text:'已收到回报'}:{action:'delegate' as const,text:'安排检查',title:'账单检查',objective:'检查账单',acceptance:'提供结果',sessionId:state.sessions.find((s:any)=>s.title==='账单检查')?.id??null}};
 }};
 const observe=executor.observe.bind(executor);
 vi.spyOn(executor,'observe').mockImplementation(async task=>{const observed=await observe(task);return observed.receipt?{...observed,text:'执行回复',repliesReady:true,replies:[{id:'reply',text:'执行回复'}]}:observed;});
 const rooms=new RoomCoordinatorService({dataDir:join(f.dir,'rooms'),workspace:f.store,router:{snapshot:personal,run:personal},collaborationRouter:router,executor,autoStart:false});
 try{
  const main=rooms.ensure(project.id);
  expect(f.store.collaborationRoutingSessions()).toEqual([{id:'harness:room:'+main.id,agent:'room-router'}]);
  for(const text of ['检查上月账单','检查本月账单']){
   const input={requestId:randomUUID(),text};await rooms.send(main.id,input,()=>{});await rooms.send(main.id,input,()=>{});
   for(let tick=0;tick<4;tick++)await rooms.tick();
  }
  const workers=f.store.directory().sessions.filter(s=>s.agent==='codex');expect(workers).toHaveLength(1);
  expect(send.mock.calls.map(([id])=>id)).toEqual([workers[0].id,workers[0].id]);
  expect(send.mock.calls[1][1].text).toBe('检查本月账单');
  expect(rooms.view(main.id).tasks.map(t=>t.state)).toEqual(['completed','completed']);expect(personal).not.toHaveBeenCalled();
 }finally{await rooms.close();}
});

it('renames the same Server session across directory, reconnect and a replay of creation',async()=>{
 const f=setup(),p=await f.service.createProject({requestId:randomUUID(),name:'工作室',path:f.dir,createDirectory:false,collaboration:true});
 const input={requestId:randomUUID(),projectId:p.id,title:'计划'};
 const {session}=await f.service.createSession(input),id=session.id;
 const original=f.server.session(id);
 const rename={title:'  项目排期  ',expectedTitle:input.title};
 expect(await f.service.renameSession(id,rename)).toEqual({threadId:id,title:'项目排期',status:'renamed'});
 expect((await f.service.renameSession(id,rename)).title).toBe('项目排期');
 await expect(f.service.renameSession(id,{...rename,title:'过期修改'})).rejects.toThrow();
 expect((await f.service.connect(id)).session.title).toBe('项目排期');
 expect((await f.service.createSession(input)).session).toMatchObject({id,title:'项目排期'});
 expect(f.server.session(id)).toEqual({...original,title:'项目排期'});
 expect((await f.service.list()).sessions.find(s=>s.id===id)).toMatchObject({title:'项目排期',summary:{title:'项目排期'}});
 expect(f.read).not.toHaveBeenCalled();
});
