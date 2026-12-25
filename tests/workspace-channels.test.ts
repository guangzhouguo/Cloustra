import {randomUUID} from 'node:crypto';
import {afterEach,expect,it,vi} from 'vitest';
import {WebSocket,WebSocketServer} from 'ws';
import {bindWorkspaceLive, type WorkspaceSignal} from '../src/server/workspace-live-socket';
import {attachWorkspaceLive,watchWorkspaceLive,onWorkspaceLiveReady} from '../src/client/workspace-live-client';
import {workspaceProtocols, type WorkspaceChannel} from '../src/shared/workspace-live';
import {subscribeLayoutUpdates,layoutPushAvailable} from '../src/client/layout-events';

const cleanups:Array<()=>void>=[];
afterEach(()=>{for(const cleanup of cleanups.splice(0).reverse())cleanup();});

it('isolates control, body and state while 30 live Sessions compete for output',async()=>{
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  cleanups.push(()=>{for(const peer of server.clients)peer.terminate();server.close();});
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const endpoint='ws://127.0.0.1:'+(server.address() as {port:number}).port;
  const watched=new Map<string,string>();
  const notify=new Set<(event:WorkspaceSignal)=>void>();
  const token='local-test';
  let revision=1;
  server.on('connection',socket=>{
    const channel:WorkspaceChannel=socket.protocol===workspaceProtocols.body?'body':
      socket.protocol===workspaceProtocols.control?'control':'state';
    socket.on('message',raw=>{
      const msg=JSON.parse(String(raw));
      if(msg.type==='workspace.watch')watched.set(msg.target.kind,channel);
    });
    const change=bindWorkspaceLive(socket,{
      channel,authorize:()=>({accessMode:'local',csrfToken:token}),nativeThread:id=>id,
      readDirectory:async()=>({type:'unchanged',cursor:'d'+revision}),
      execute:async (call,context)=>({kind:'json',status:200,body:call.operation==='workspace.townLayout'?
        {revision,layout:null}:{cursor:'r'+revision,textAppends:context.textAppends,threadId:call.params.id,text:call.operation==='codex.sync'?'文'.repeat(24000):'question'}})
    });
    notify.add(change);
    socket.on('close',()=>notify.delete(change));
  });
  const open=(channel:WorkspaceChannel)=>{
    const client=new WebSocket(endpoint,channel==='state'?undefined:workspaceProtocols[channel]);
    const detach=attachWorkspaceLive(client as unknown as globalThis.WebSocket,()=>token,channel);
    cleanups.push(()=>{detach();client.terminate();});
    return client;
  };
  const ready=vi.fn();
  cleanups.push(onWorkspaceLiveReady(ready));
  open('state');open('control');const body=open('body');
  await vi.waitFor(()=>expect(ready).toHaveBeenCalledTimes(3));
  const layout=vi.fn(),directory=vi.fn(),question=vi.fn(),lost=vi.fn();
  cleanups.push(subscribeLayoutUpdates('town',layout));
  const watch=(...args:Parameters<typeof watchWorkspaceLive>)=>{
    const stop=watchWorkspaceLive(...args);
    expect(stop).toBeTypeOf('function');cleanups.push(stop!);
  };
  watch({kind:'directory'},'d0',directory,lost);
  const sessions=Array.from({length:30},()=>({id:randomUUID(),update:vi.fn()}));
  const bodyLost=vi.fn();
  for(const {id,update} of sessions)watch({kind:'session',id,operation:'codex.sync',limit:30},'r0',update,bodyLost);
  watch({kind:'interactions',id:sessions[0].id},'initial',question,lost);
  await vi.waitFor(()=>expect(sessions.every(s=>s.update.mock.calls[0]?.[0].threadId===s.id)).toBe(true));
  expect(sessions.every(s=>s.update.mock.calls[0][0].textAppends===true)).toBe(true);
  expect(Object.fromEntries(watched)).toEqual({directory:'state',layout:'state',session:'body',interactions:'control'});
  const emit=(event:WorkspaceSignal)=>notify.forEach(send=>send(event));
  for(let round=2;round<=4;round++){
    revision=round;
    if(round===2)body.pause();
    emit({type:'session.changed',app:'codex'});
    emit({type:'controls.changed',threadId:sessions[0].id});
    emit({type:'directory.changed'});
    emit({type:'layout.changed',name:'town',snapshot:{revision,layout:null}});
    await vi.waitFor(()=>{
      expect(question.mock.lastCall?.[0].value.cursor).toBe('r'+revision);
      expect(layout.mock.lastCall?.[0].revision).toBe(revision);
      expect(directory.mock.lastCall?.[0].cursor).toBe('d'+revision);
    });
    if(round===2){
      expect(sessions[0].update.mock.lastCall?.[0].cursor).toBe('r1');
      body.resume();
    }
    await vi.waitFor(()=>{
      expect(sessions.every(s=>s.update.mock.lastCall?.[0].cursor==='r'+revision)).toBe(true);
    });
  }
  body.terminate();
  await vi.waitFor(()=>expect(bodyLost).toHaveBeenCalledTimes(30));
  revision++;
  emit({type:'controls.changed',threadId:sessions[0].id});
  await vi.waitFor(()=>expect(question.mock.lastCall?.[0].value.cursor).toBe('r5'));
  expect(lost).not.toHaveBeenCalled();
  expect(layoutPushAvailable()).toBe(true);
});

it('negotiates three sockets, replaces only a failed body socket and supports a legacy host',async()=>{
  const {watchWorkspaceService}=await import('../src/client/workspace-service');
  const {bindSessionMessageSocket}=await import('../src/server/session-message-socket');
  const {trySubmitSessionMessage,sessionMessageSocketReady}=await import('../src/client/session-message-socket');
  const token='fixture-token';
  const server=new WebSocketServer({host:'127.0.0.1',port:0});
  cleanups.push(()=>{for(const peer of server.clients)peer.terminate();server.close();});
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const endpoint='ws://127.0.0.1:'+(server.address() as {port:number}).port;
  const opened:string[]=[],sent:string[]=[];
  let split=true;
  server.on('connection',peer=>{
    const channel=peer.protocol===workspaceProtocols.body?'body':peer.protocol===workspaceProtocols.control?'control':'state';
    opened.push(channel);
    const authorize=()=>({accessMode:'local' as const,csrfToken:token});
    bindWorkspaceLive(peer,{channel:split?channel:undefined,authorize,readDirectory:async()=>({type:'unchanged',cursor:'1'}),nativeThread:id=>id,
      execute:async()=>({kind:'json',status:200,body:{cursor:'1'}})});
    if(channel!=='body')bindSessionMessageSocket(peer,{authorize,execute:async()=>{
      sent.push(channel);return {kind:'json',status:202,body:{accepted:true}};
    }});
  });
  const target=new EventTarget();
  const start=()=>watchWorkspaceService({
    window:target,document:Object.assign(new EventTarget(),{hidden:false}),isOnline:()=>true,
    csrfToken:token,refresh:vi.fn(),onConnected:vi.fn(),
    open:protocol=>new WebSocket(endpoint,protocol) as unknown as globalThis.WebSocket,
    check:()=>{}
  });
  const stop=start();cleanups.push(stop);
  await vi.waitFor(()=>expect(opened.sort()).toEqual(['body','control','state']));
  await vi.waitFor(()=>expect(sessionMessageSocketReady()).toBe(true));
  const send=()=>trySubmitSessionMessage(randomUUID(),{requestId:randomUUID(),text:'跨会话发送'},token);
  expect(await send()).toMatchObject({status:202});
  for(const peer of server.clients)if(peer.protocol===workspaceProtocols.body)peer.terminate();
  await vi.waitFor(()=>expect(opened.length).toBe(4));
  expect(opened[3]).toBe('body');
  expect(await send()).toMatchObject({status:202});
  stop();
  await vi.waitFor(()=>expect(server.clients.size).toBe(0));
  split=false;
  cleanups.push(start());
  await vi.waitFor(()=>expect(sessionMessageSocketReady()).toBe(true));
  expect(await send()).toMatchObject({status:202});
  expect(sent).toEqual(['control','control','state']);
  expect(server.clients.size).toBe(1);
});
