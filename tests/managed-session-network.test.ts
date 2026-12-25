import {afterEach,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WebSocket,WebSocketServer} from 'ws';
import {attachSessionMessageSocket,sessionMessageSocketReady,trySubmitSessionMessage} from '../src/client/session-message-socket';
import {createApp,type AppOptions} from '../src/server/app';
import {Store} from '../src/server/store';
import {WorkspaceStore} from '../src/server/agent-workspace';
import type {DesktopRuntime} from '../src/server/desktop-runtime';
import type {ManagedSessionAgent} from '../src/shared/agent-workspace';
import {bindSessionMessageSocket} from '../src/server/session-message-socket';
import {matchRemoteCall} from '../src/shared/remote/registry';

// This suite never invokes a real agent or reads the current user's sessions.
const token='fixture-token',close:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const cleanup of close.splice(0).reverse())await cleanup();});
async function fixture(agent:ManagedSessionAgent='zcode',resume=false,steerTarget?:string){
 const root=realpathSync(mkdtempSync(join(tmpdir(),'managed-network-')));
 const workspace=new WorkspaceStore(join(root,'workspace.sqlite')),store=new Store(join(root,'app.sqlite'));
 close.push(async()=>{workspace.close();store.close();rmSync(root,{recursive:true,force:true});});
 const project=workspace.importProject('fixture','Room',[root]),source=agent==='zcode'?'sess_'+randomUUID():randomUUID();
 const {id}=workspace.createSessionDraft(randomUUID(),project.id,'Chat',root,undefined,undefined,{sessionId:source,agent});
 workspace.publishSession(id);
 const second=workspace.createSessionDraft(randomUUID(),project.id,'Other chat',root,undefined,undefined,{agent,sessionId:agent==='zcode'?'sess_'+randomUUID():randomUUID()});
 workspace.publishSession(second.id);
 const send=vi.fn<DesktopRuntime['send']>(async()=>{}),native=vi.fn(async()=>{throw Error('Unexpected native send')});
 const nativeReads=vi.fn(()=>[]),stop=vi.fn(async()=>{});
 const selected:DesktopRuntime={
  available:()=>true,create:vi.fn(),send,list:cwd=>cwd===root?[{id:source,title:'Chat'}]:[],
  history:()=>({items:[],totalItems:0,coverage:'visible',coverageNote:''}),
  ...(steerTarget?{steerTarget:(id:string)=>id===source?steerTarget:undefined}:{}),
  ...(resume?{
   desktop:true,stop,writable:(sourceId?:string,cwd?:string,workspaceId?:string)=>sourceId===source&&cwd===root&&workspaceId===id,
   connection:async()=>({state:'ready' as const,desktop:'resume' as const,models:[]})
  }:{connection:async()=>({state:'ready' as const,desktop:'shared' as const,model:'fixture/a',models:[{id:'fixture/a',name:'Test'}]})})
 };
 const unrelated:DesktopRuntime={...selected,send:native};
 const options:AppOptions={zcode:agent==='zcode'?selected:unrelated,antigravity:agent==='antigravity'?selected:unrelated,workspace,store,token,projectRoot:root,dataDir:root,credentialConfigured:false,
  adapter:{read:async()=>{throw Error('Unexpected native read');}} as unknown as AppOptions['adapter'],
  codexSync:{status:async()=>({state:'ready',canSend:true,reason:''}),send:native,sendLocal:native,submit:native,list:nativeReads},
  runtime:{send:native,stop:async()=>{},close:async()=>{}}};
 const app=createApp(options),server=createServer(app),sockets=new WebSocketServer({server});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const host='127.0.0.1:'+(server.address() as {port:number}).port,base='http://'+host;
 const address='/api/apps/codex/sessions/'+id;
 const post=(body:unknown,auth=token,path=address+'/messages')=>fetch(base+path,{
  method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':auth},body:JSON.stringify(body)
 });
 const request={requestId:randomUUID(),agent,model:'fixture/a',text:'Hello'};
 const context={accessMode:'local' as const,csrfToken:token,signal:new AbortController().signal,assertAuthorized(){}};
 close.push(async()=>{
  for(const socket of sockets.clients)socket.terminate();
  await new Promise<void>(resolve=>sockets.close(()=>resolve()));
  server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await app.locals.closeRoomCoordinator();await app.locals.closeUploadTransfers();
 });
 async function connect(dropReply=false,accessMode:'local'|'public'='local'){
  sockets.once('connection',peer=>bindSessionMessageSocket(peer,{authorize:()=>({accessMode,csrfToken:token}),execute:async(call,ctx)=>{
   const result=await app.locals.executeRemote(call,ctx);
   if(dropReply)peer.terminate();
   return result;
  }}));
  const client=new WebSocket('ws://'+host);
  const detach=attachSessionMessageSocket(client as unknown as globalThis.WebSocket,()=>{});
  close.push(async()=>{detach();client.terminate();});
  await vi.waitFor(()=>expect(sessionMessageSocketReady()).toBe(true));
 }
 const deliveries=async(requestId:string)=>await (await fetch(base+address+'/deliveries?requestIds='+requestId)).json();
 return {id,otherId:second.id,source,root,request,connect,post,deliveries,native,nativeReads,send,stop,address,
  direct:(method:string,path:string,body?:unknown)=>app.locals.executeRemote(matchRemoteCall(method,path,body),context)};
}

it.each(['zcode','antigravity'] as const)('%s reconciles a lost WebSocket reply over HTTP and direct with one execution',async agent=>{
 const f=await fixture(agent),{request,id}=f;
 await f.connect(true);
 await expect(trySubmitSessionMessage(id,request,token)).rejects.toMatchObject({code:'SESSION_SEND_UNCERTAIN'});
 const receipts=await f.deliveries(request.requestId);
 expect(receipts).toMatchObject([{threadId:id,requestId:request.requestId,text:request.text}]);
 // The Codex contract includes recent rows plus requested older receipts, always scoped to this thread.
 expect(await f.deliveries(randomUUID())).toEqual(receipts);
 const other=await f.direct('GET','/api/apps/codex/sessions/'+f.otherId+'/deliveries?requestIds='+request.requestId);
 expect(other).toMatchObject({status:200,body:[]});
 const lookup=await f.direct('GET',f.address+'/deliveries?requestIds='+request.requestId);
 expect(lookup).toMatchObject({status:200,body:receipts});
 const replay=await f.post(request);
 expect(replay.status).toBe(202);
 expect(await replay.json()).toMatchObject({id:receipts[0].id,threadId:id,requestId:request.requestId,text:request.text});
 expect((await f.post({...request,text:'changed'})).status).toBe(409);
 expect((await f.post({...request,model:'fixture/b'})).status).toBe(409);
 expect((await f.post({...request,attachmentIds:[randomUUID()]})).status).toBe(409);
 expect(f.send).toHaveBeenCalledTimes(1);
 expect(f.send).toHaveBeenCalledWith(f.source,f.root,request.text,expect.any(Function),expect.objectContaining({requestId:request.requestId,model:request.model}));
 expect(f.native).not.toHaveBeenCalled();expect(f.nativeReads).not.toHaveBeenCalled();
});

it('routes a follow-up to the running desktop session once across WebSocket, HTTP and direct',async()=>{
 const steerTarget='b'.repeat(64);
 const f=await fixture('antigravity',true,steerTarget);
 await f.connect(false,'public');
 const request={agent:'antigravity' as const,requestId:randomUUID(),text:'我们电脑上的',steerTarget};
 let finish!:(done:boolean)=>void;
 const finished=new Promise<boolean>(resolve=>finish=resolve);
 f.send.mockResolvedValue({finished});
 try{
  expect((await f.post(f.request)).status).toBe(202);
  const response=await trySubmitSessionMessage(f.id,request,token);
  expect(response).toMatchObject({status:202,body:{steerTarget,status:'accepted',requestId:request.requestId}});
  expect(await f.direct('POST',f.address+'/messages',request)).toEqual({kind:'json',...response});
  expect(await (await f.post(request)).json()).toEqual(response?.body);
  expect(await f.deliveries(request.requestId)).toContainEqual(response?.body);
  expect((await f.post({...request,steerTarget:'c'.repeat(64)})).status).toBe(409);
  for(const invalid of [{model:'pro'},{agent:'zcode'},{agent:undefined},{steerTarget:'bad'}]){
   expect((await f.post({...request,...invalid})).status).toBe(400);
  }
  expect(f.send).toHaveBeenCalledTimes(2);
  expect(f.send).toHaveBeenLastCalledWith(f.source,f.root,request.text,expect.any(Function),expect.objectContaining({linked:true,steerTarget}));
  expect(f.native).not.toHaveBeenCalled();
 }finally{finish(true);}
});

it('rejects unauthorized or misrouted provider messages before reaching either runtime',async()=>{
 const f=await fixture();
 await f.connect();
 expect(await trySubmitSessionMessage(f.id,f.request,'wrong')).toMatchObject({status:403});
 expect((await f.post(f.request,'wrong')).status).toBe(403);
 expect((await f.post({...f.request,agent:'unknown'})).status).toBe(400);
 expect((await f.post({...f.request,agent:'antigravity'})).status).toBe(409);
 expect((await f.post(f.request,token,'/api/apps/codex/sessions/'+randomUUID()+'/messages')).status).toBe(409);
 // A legacy sender must never treat a workspace ID as a native Codex thread.
 const bare={requestId:randomUUID(),text:'missing provider'};
 expect((await f.post(bare)).status).toBe(409);
 expect(f.native).not.toHaveBeenCalled();expect(f.send).not.toHaveBeenCalled();
 expect(await trySubmitSessionMessage(f.id,f.request,token)).toMatchObject({
  status:202,body:{threadId:f.id,requestId:f.request.requestId,text:f.request.text}
 });
 expect(f.native).not.toHaveBeenCalled();expect(f.send).toHaveBeenCalledTimes(1);
});

it.each(['zcode','antigravity'] as const)('%s shares one live turn across public WebSocket and HTTP with completion visible to both',async agent=>{
 const f=await fixture(agent),{request,id}=f;
 await f.connect(false,'public');
 let finish!:(ok:boolean)=>void;
 const finished=new Promise<boolean>(done=>finish=done);
 f.send.mockResolvedValueOnce({finished});
 try{
  const [socket,response]=await Promise.all([trySubmitSessionMessage(id,request,token),f.post(request)]);
  expect(response.status).toBe(202);
  const receipt=await response.json();
  expect(receipt).toMatchObject({status:'accepted',threadId:id,requestId:request.requestId});
  expect(socket).toEqual({status:202,body:receipt});
  expect(await f.deliveries(request.requestId)).toEqual([receipt]);
 }finally{finish(true);}
 const [done]=await f.deliveries(request.requestId);
 expect(done).toMatchObject({status:'completed',threadId:id,requestId:request.requestId});
 expect(await trySubmitSessionMessage(id,request,token)).toEqual({status:202,body:done});
 expect(f.send).toHaveBeenCalledTimes(1);
 expect(f.native).not.toHaveBeenCalled();
});

it('shares the receipt when an older workspace client retries through the new route',async()=>{
 const f=await fixture(),{requestId,text}=f.request;
 const result=await f.post({requestId,text},token,'/api/workspace/sessions/'+f.id+'/zcode/messages');
 expect(result.status).toBe(200);expect(await result.json()).toMatchObject({accepted:true});
 const replay=await f.post({requestId,text,agent:'zcode'});
 expect(replay.status).toBe(202);
 expect(await replay.json()).toMatchObject({status:'completed',requestId,text});
 expect(f.send).toHaveBeenCalledTimes(1);expect(f.native).not.toHaveBeenCalled();
});

it('does not acknowledge uncertain delivery to an older client',async()=>{
 const f=await fixture(),{requestId,text}=f.request;
 f.send.mockRejectedValueOnce(Object.assign(Error('Lost reply'),{delivery:'unknown'}));
 const send=()=>f.post({requestId,text},token,'/api/workspace/sessions/'+f.id+'/zcode/messages');
 expect((await send()).status).toBe(502);
 expect((await send()).status).toBe(502);
 expect(f.send).toHaveBeenCalledTimes(1);
});

it('routes an existing ZCode conversation without a model through reconnect, submit, receipt and stop',async()=>{
 const f=await fixture('zcode',true),{id,otherId}=f;
 const message={requestId:randomUUID(),agent:'zcode' as const,text:'Continue'};
 const path=(id:string)=>'/api/workspace/sessions/'+id;
 const status=await f.direct('GET','/api/workspace/zcode/native/status');
 expect(status).toMatchObject({status:200,body:{state:'ready',desktop:'resume',models:[]}});
 expect(await f.direct('POST',path(id)+'/connect',{})).toMatchObject({status:200,body:{connected:true}});
 expect(await f.direct('POST',path(otherId)+'/connect',{})).toMatchObject({status:200,body:{connected:false}});
 const wrong=await f.post({...message,requestId:randomUUID()},token,'/api/apps/codex/sessions/'+otherId+'/messages');
 expect(wrong.status).toBe(409);
 await f.connect(false,'public');
 let finish!:(ok:boolean)=>void;
 const finished=new Promise<boolean>(done=>finish=done);
 f.send.mockResolvedValueOnce({sessionId:f.source,finished,failure:()=>'interrupted'});
 try{
  const sent=await trySubmitSessionMessage(id,message,token);
  expect(sent).toMatchObject({status:202,body:{requestId:message.requestId,status:'accepted'}});
  expect(await (await f.post(message)).json()).toEqual(sent?.body);
  expect((await f.post({...message,requestId:randomUUID()})).status).toBe(409);
  expect((await f.post({},token,path(id)+'/zcode/stop')).status).toBe(200);
  expect(f.stop).toHaveBeenCalledWith(f.source,f.root);
 }finally{finish(false);}
 expect(await f.deliveries(message.requestId)).toContainEqual(expect.objectContaining({status:'interrupted',requestId:message.requestId}));
 expect(f.send).toHaveBeenCalledTimes(1);
 expect(f.send).toHaveBeenCalledWith(f.source,f.root,message.text,expect.any(Function),expect.objectContaining({workspaceId:id,requestId:message.requestId,linked:true}));
 expect(f.native).not.toHaveBeenCalled();
});

it('keeps ZCode composer settings on the original session across socket, HTTP and direct replay',async()=>{
 const f=await fixture('zcode',true);
 const zcodeSettings={model:'example/model',reasoningLevel:'high',access:'read-only' as const};
 const request={agent:'zcode' as const,requestId:randomUUID(),text:'Inspect the project',zcodeSettings};
 await f.connect(false,'public');
 expect(await trySubmitSessionMessage(f.id,request,token)).toMatchObject({status:202,body:{zcodeSettings}});
 expect(f.send.mock.calls[0]).toEqual([f.source,f.root,request.text,expect.any(Function),
  expect.objectContaining({linked:true,zcodeSettings})]);
 expect(await f.deliveries(request.requestId)).toMatchObject([{zcodeSettings}]);
 expect((await f.post(request)).status).toBe(202);
 expect(await f.direct('POST',f.address+'/messages',request)).toMatchObject({status:202,body:{zcodeSettings}});
 expect((await f.post({...request,zcodeSettings:{...zcodeSettings,access:'default'}})).status).toBe(409);
 expect(f.send).toHaveBeenCalledTimes(1);
 expect(f.native).not.toHaveBeenCalled();
});
