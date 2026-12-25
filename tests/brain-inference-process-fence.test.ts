import {expect,it,vi} from 'vitest';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
const mocked=vi.hoisted(()=>({spawn:vi.fn()}));
vi.mock('node:child_process',async original=>({...await original<typeof import('node:child_process')>(),spawn:mocked.spawn}));
import {CodexServerConnection} from '../src/server/agent-workbench/connection';
import {CodexServerBusyError,CodexServerService} from '../src/server/agent-workbench/service';
import type {ServerRpc} from '../src/server/agent-workbench/connection';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {AppWorkspaceService} from '../src/server/app-workspace-service';
import {CodexServerStore} from '../src/server/agent-workbench/store';
import {NativeRoomExecutor} from '../src/server/room-coordinator/native-executor';
import {RoomCoordinatorService} from '../src/server/room-coordinator/service';
function heldAccountRead(){
 let answerRead!:()=>void;
 const kill=vi.fn((_signal?:string)=>true);
 const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill});
 kill.mockImplementation(()=>{queueMicrotask(()=>{child.emit('exit');child.emit('close');});return true;});
 child.stdin.on('data',data=>{
  const packet=JSON.parse(data.toString());
  if(!packet.id)return;
  const answer=()=>child.stdout.write(JSON.stringify({id:packet.id,result:{ok:true}})+'\n');
  if(packet.method==='account/read')answerRead=answer;
  else queueMicrotask(answer);
 });
 mocked.spawn.mockReturnValue(child);
 const rpc=new CodexServerConnection({executable:()=>'/fixture',env:{},systemProxy:()=>undefined});
 return {rpc,kill,get answerRead(){return answerRead;}};
}
it('defers recycling while an account read is outstanding and preserves its reply',async()=>{
 const f=heldAccountRead();
 try{
  await f.rpc.request('ready');
  const read=f.rpc.request('account/read',{refreshToken:false});void read.catch(()=>{});
  // The request has entered the transport but may not have reached stdin yet.
  await expect(f.rpc.reset()).rejects.toBeInstanceOf(CodexServerBusyError);
  await vi.waitFor(()=>expect(f.answerRead).toBeTypeOf('function'));
  await expect(f.rpc.reset()).rejects.toBeInstanceOf(CodexServerBusyError);
  expect(f.kill).not.toHaveBeenCalled();
  f.answerRead();await expect(read).resolves.toEqual({ok:true});
  await f.rpc.reset();expect(f.kill).toHaveBeenCalledWith('SIGTERM');
 }finally{f.rpc.close();mocked.spawn.mockClear();}
});
it('automatically wakes the same room assignment after an unrelated account read completes',async()=>{
 const root=mkdtempSync(join(tmpdir(),'room-read-busy-')),f=heldAccountRead();
 const workspace=new WorkspaceStore(join(root,'workspace.sqlite'));
 const project=workspace.createProjectDraft(randomUUID(),'房间',[root]);workspace.publishProject(project.id);
 const worker=workspace.createSessionDraft(randomUUID(),project.id,'执行会话',root);workspace.bindServerSession(worker.id);workspace.publishSession(worker.id);
 const starts:Record<string,unknown>[]=[];
 const workerRpc:ServerRpc={async request<T>(method:string,params:Record<string,unknown>={}){
  if(method==='thread/start')return {thread:{id:'worker-thread'}} as T;
  if(method==='turn/start'){
   starts.push(params);
   return {turn:{id:'one-turn',status:'completed',itemsView:'full',items:[{id:'answer',type:'agentMessage',phase:'final_answer',text:'已完成'}]}} as T;
  }
  return {} as T;
 },close(){},respond(){},reject(){},onEvent:()=>()=>{}};
 const server=new CodexServerService({directory:root,store:new CodexServerStore(join(root,'server.sqlite')),rpc:f.rpc,projects:()=>[project],
  inferenceCatalog:async()=>({source:'owner-brain',account:'chatgpt',connected:true,error:'',models:[{id:'fixture',name:'Fixture',isDefault:true,efforts:['medium'],defaultEffort:'medium'}]}),
  inference:{begin:async()=>workerRpc,ready:()=>true,remember:()=>{},finish:async()=>{}}});
 server.create({title:worker.title,projectId:project.id,requestId:randomUUID()},{id:worker.id,inferenceSource:'owner-brain'});
 const read=async()=>{throw Error('Unexpected desktop read');};
 const app=new AppWorkspaceService({store:workspace,codexServer:server,read});
 const executor=new NativeRoomExecutor({workspace,server,app,read}),send=vi.spyOn(executor,'send');
 const router={snapshot:()=>({model:'fixture',revision:'fixed'}),run:async()=>({decision:{action:'delegate' as const,sessionId:worker.id},model:'fixture',connectionRevision:'fixed',usage:{inputTokens:1,outputTokens:1}})};
 const rooms=new RoomCoordinatorService({dataDir:join(root,'rooms'),workspace,executor,router,pollMs:25});
 try{
  const main=rooms.ensure(project.id),text='请检查文件';
  const pending=f.rpc.request('account/read',{refreshToken:false});void pending.catch(()=>{});
  await vi.waitFor(()=>expect(f.answerRead).toBeTypeOf('function'));
  await rooms.send(main.id,{text,requestId:randomUUID()},()=>{});
  await vi.waitFor(()=>expect(rooms.view(main.id).tasks[0]).toMatchObject({state:'queued',queueReason:expect.any(String)}),{timeout:4000});
  const task=rooms.view(main.id).tasks[0],busyAttempts=send.mock.calls.length;
  expect(server.deliveries(worker.id)).toEqual([]);
  expect(starts).toEqual([]);expect(f.kill).not.toHaveBeenCalled();
  f.answerRead();await pending;
  // The production poller observes the due wake. No manual tick, new input or turn completion.
  await vi.waitFor(()=>expect(rooms.view(main.id).tasks[0]).toMatchObject({id:task.id,state:'completed'}),{timeout:6000});
  expect(busyAttempts).toBeGreaterThan(0);expect(send).toHaveBeenCalledTimes(busyAttempts+1);
  expect(new Set(send.mock.calls.map(([attempt])=>attempt.requestId))).toEqual(new Set([task.requestId]));
  expect(starts).toEqual([expect.objectContaining({clientUserMessageId:task.requestId,input:[{type:'text',text,text_elements:[]}]})]);
  expect(server.deliveries(worker.id)).toHaveLength(1);
 }finally{await rooms.close();server.close();workspace.close();rmSync(root,{recursive:true,force:true});mocked.spawn.mockClear();}
},9000);
it('keeps a failed reset fenced until the original child confirms close',async()=>{
 const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),exitCode:null,signalCode:null,kill:vi.fn((_signal?:string)=>true)});
 child.stdin.on('data',b=>{for(const line of b.toString().trim().split('\n')){const m=JSON.parse(line);if(m.id)queueMicrotask(()=>child.stdout.write(JSON.stringify({id:m.id,result:{}})+'\n'));}});
 mocked.spawn.mockReturnValue(child);const rpc=new CodexServerConnection({executable:()=>'/fixture',env:{},systemProxy:()=>undefined});
 try{await rpc.request('ready');vi.useFakeTimers();const reset=rpc.reset().catch(e=>e);await vi.advanceTimersByTimeAsync(5001);expect(await reset).toBeInstanceOf(Error);
  const next=rpc.request('must-not-start').catch(e=>e);await Promise.resolve();expect(mocked.spawn).toHaveBeenCalledTimes(1);expect(await next).toBeInstanceOf(Error);
  expect(child.kill.mock.calls.map(c=>c[0])).toEqual(['SIGTERM','SIGKILL']);child.emit('close');await rpc.request('after-close');expect(mocked.spawn).toHaveBeenCalledTimes(2);
 }finally{vi.useRealTimers();rpc.close();}
});
