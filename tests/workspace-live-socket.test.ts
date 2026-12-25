import {createServer} from 'node:http';
import {afterEach,expect,it,vi} from 'vitest';
import {WebSocket,WebSocketServer} from 'ws';
import {bindWorkspaceLive} from '../src/server/workspace-live-socket';
import {attachWorkspaceLive,watchWorkspaceLive} from '../src/client/workspace-live-client';

const a='11111111-1111-4111-8111-111111111111', b='22222222-2222-4222-8222-222222222222';
const cleanup:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const stop of cleanup.splice(0).reverse())await stop();});
it('delivers updates only to the current thread and drops results after authorization is revoked',async()=>{
 const http=createServer(),server=new WebSocketServer({server:http});
 let valid=true,rev=0,hold:Promise<void>|undefined,notify:ReturnType<typeof bindWorkspaceLive>|undefined;
 const reads:string[]=[];
 server.on('connection',socket=>{
   notify=bindWorkspaceLive(socket,{
     authorize:()=>valid?{accessMode:'local',csrfToken:'local-test'}:null,
     readDirectory:async()=>({type:'unchanged',cursor:'d1'}),
     nativeThread:id=>id,
     execute:async(call,context)=>{
       context.assertAuthorized();reads.push(call.params.id);if(call.params.id===a)await hold;
       return {kind:'json',status:200,body:{type:'delta',cursor:'s'+rev,text:call.params.id===a?'潮'.repeat(20000):call.params.id}};
     },
   });
 });
 await new Promise<void>(r=>http.listen(0,'127.0.0.1',r));
 const client=new WebSocket('ws://127.0.0.1:'+(http.address() as {port:number}).port);
 const detach=attachWorkspaceLive(client as unknown as globalThis.WebSocket,()=> 'local-test');
 cleanup.push(async()=>{detach();client.terminate();server.clients.forEach(s=>s.terminate());await new Promise<void>(r=>server.close(()=>r()));await new Promise<void>(r=>http.close(()=>r()));});
 const delivered=vi.fn(),lost=vi.fn();
 let stop:(()=>void)|undefined;
 await vi.waitFor(()=>{stop=watchWorkspaceLive({kind:'session',operation:'codex.sync',id:a,limit:100},'s-start',delivered,lost);expect(stop).toBeTypeOf('function');});
 await vi.waitFor(()=>expect(delivered).toHaveBeenCalledTimes(1));
 notify!({type:'session.changed',app:'codex',threadId:b});
 ++rev;notify!({type:'session.changed',app:'codex',threadId:a});
 await vi.waitFor(()=>expect(delivered).toHaveBeenCalledTimes(2));
 expect(delivered.mock.calls[1][0]).toMatchObject({cursor:'s1',text:'潮'.repeat(20000)});
 let release!:()=>void; hold=new Promise<void>(r=>{release=r;});
 notify!({type:'session.changed',app:'codex',threadId:a});
 await vi.waitFor(()=>expect(reads).toEqual([a,a,a]));
 // One stalled Session must not delay new subscriptions or their subsequent updates.
 const peers=Array.from({length:32},()=>({id:crypto.randomUUID(),update:vi.fn()}));
 for(const {id,update} of peers)watchWorkspaceLive({kind:'session',operation:'codex.sync',id,limit:100},'s-start',update,lost);
 try{
  await vi.waitFor(()=>{
   for(const {id,update} of peers)expect(update).toHaveBeenCalledWith(expect.objectContaining({text:id}));
  });
  const last=peers[peers.length-1];
  ++rev;notify!({type:'session.changed',app:'codex',threadId:last.id});
  await vi.waitFor(()=>expect(last.update).toHaveBeenCalledTimes(2));
  expect(lost).not.toHaveBeenCalled();
 }finally{valid=false;release();}
 await vi.waitFor(()=>expect(lost).toHaveBeenCalledTimes(1));
 expect(delivered).toHaveBeenCalledTimes(2);stop?.();
});

it('routes UW, queue and single-command receipts separately from transcript changes',async()=>{
 const http=createServer(),server=new WebSocketServer({server:http});
 const calls:string[]=[];
 let notify!:ReturnType<typeof bindWorkspaceLive>,revision=0;
 server.on('connection',socket=>{
   notify=bindWorkspaceLive(socket,{
     authorize:()=>({accessMode:'public',csrfToken:'public-test'}),
     readDirectory:async()=>({type:'unchanged',cursor:'d1'}),nativeThread:()=>undefined,
     execute:async call=>{
       calls.push(call.operation);
       const value=call.operation==='codex.deliveries'
         ?[{requestId:a,threadId:b},{requestId:b,threadId:b},{requestId:a,threadId:a}]
         :{threadId:b,items:[{id:revision}]};
       return {kind:'json',status:200,body:value};
     },
   });
 });
 await new Promise<void>(r=>http.listen(0,'127.0.0.1',r));
 const peer=new WebSocket('ws://127.0.0.1:'+(http.address() as {port:number}).port);
 const detach=attachWorkspaceLive(peer as unknown as globalThis.WebSocket,()=> 'public-test');
 cleanup.push(async()=>{detach();peer.terminate();server.clients.forEach(s=>s.terminate());await new Promise<void>(r=>server.close(()=>r()));await new Promise<void>(r=>http.close(()=>r()));});
 const controls=vi.fn(),queue=vi.fn(),receipts=vi.fn(),lost=vi.fn();
 await vi.waitFor(()=>expect(watchWorkspaceLive({kind:'interactions',id:b,source:'live'},'initial',controls,lost)).toBeTypeOf('function'));
 watchWorkspaceLive({kind:'queue',id:b},'initial',queue,lost);
 watchWorkspaceLive({kind:'deliveries',id:b,requestIds:[a]},'initial',receipts,lost);
 await vi.waitFor(()=>expect(receipts).toHaveBeenCalledTimes(1));
 expect(receipts.mock.calls[0][0].value).toEqual([{threadId:b,requestId:a}]);
 notify({type:'session.changed',app:'codex',threadId:b});
 notify({type:'controls.changed',threadId:a});
 revision++;notify({type:'controls.changed',threadId:b});
 await vi.waitFor(()=>expect(controls).toHaveBeenCalledTimes(2));
 expect(calls.filter(x=>x==='codex.queue')).toHaveLength(1);
 expect(calls.filter(x=>x==='codex.deliveries')).toHaveLength(1);
 expect(controls.mock.calls[1][0].value).toEqual({threadId:b,items:[{id:1}]});expect(lost).not.toHaveBeenCalled();
});

it('negotiates native delivery on body only, forwards edits independently of a blocked history read, and rechecks access',async()=>{
 const http=createServer(),server=new WebSocketServer({server:http});
 let valid=true,begin!:()=>void,finish!:()=>void,blocked=false;
 const stall=new Promise<void>(resolve=>{finish=resolve;});
 const entered=new Promise<void>(resolve=>{begin=resolve;});
 let notify!:ReturnType<typeof bindWorkspaceLive>;
 const {NativeBodyFeed}=await import('../src/server/native-body-feed');
 const nativeFeed=new NativeBodyFeed();
 server.on('connection',socket=>{
  notify=bindWorkspaceLive(socket,{channel:'body',nativeFeed,
   authorize:()=>valid?{accessMode:'local',csrfToken:'token'}:null,nativeThread:id=>id===a?b:undefined,
   readDirectory:async()=>({type:'unchanged',cursor:'d'}),
   execute:async()=>{if(blocked){begin();await stall;}
    return {kind:'json',status:200,body:{type:'unchanged',cursor:'base'}};}
  });
 });
 await new Promise<void>(r=>http.listen(0,'127.0.0.1',r));
 const client=new WebSocket('ws://127.0.0.1:'+(http.address() as {port:number}).port);
 const detach=attachWorkspaceLive(client as unknown as globalThis.WebSocket,()=> 'token','body');
 cleanup.push(async()=>{finish();detach();client.terminate();server.clients.forEach(s=>s.terminate());await new Promise<void>(r=>server.close(()=>r()));await new Promise<void>(r=>http.close(()=>r()));});
 const events:import('../src/shared/native-body').NativeFrame[]=[];
 const history=vi.fn(),lost=vi.fn();
 await vi.waitFor(()=>expect(watchWorkspaceLive({kind:'session',operation:'workspace.sync',id:a,limit:100},'base',history,lost,{receive:frame=>events.push(frame)})).toBeTypeOf('function'));
 await vi.waitFor(()=>expect(history).toHaveBeenCalledOnce());
 blocked=true;notify({type:'session.changed',threadId:b,app:'codex'});await entered;
 const append=(threadId:string,delta:string)=>nativeFeed.observe({method:'item/agentMessage/delta',params:{threadId,turnId:'turn',itemId:'reply',delta}});
 append(a,'other');append(b,'答案');append(b,'到了');
 await vi.waitFor(()=>expect(events.at(-1)).toMatchObject({kind:'append',threadId:b,text:'到了',from:2}));
 expect(events.filter(x=>x.kind==='append')).toHaveLength(2);
 expect(history).toHaveBeenCalledOnce();
 valid=false;append(b,'revoked');await vi.waitFor(()=>expect(lost).toHaveBeenCalledOnce());
 expect(JSON.stringify(events)).not.toContain('revoked');
});

it('keeps an authorized native stream when the initial background refresh times out',async()=>{
 const {EventEmitter}=await import('node:events');
 const {NativeBodyFeed}=await import('../src/server/native-body-feed');
 const nativeFeed=new NativeBodyFeed(),frames:any[]=[];
 const socket=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,send:(json:string,done?:()=>void)=>{frames.push(JSON.parse(json));done?.();}});
 vi.useFakeTimers();
 try{
  let reads=0;
  bindWorkspaceLive(socket as unknown as WebSocket,{channel:'body',nativeFeed,nativeThread:()=>b,
   hasNativeBaseline:(op,id,limit,cursor)=>op==='workspace.sync'&&id===b&&limit===100&&cursor==='base',
   authorize:()=>({accessMode:'local',csrfToken:'token'}),readDirectory:async()=>({type:'unchanged',cursor:'d'}),
   execute:async(_call,ctx)=>{
    if(++reads===1)await new Promise((_r,reject)=>ctx.signal?.addEventListener('abort',()=>reject(Error('Timeout')),{once:true}));
    return {kind:'json',status:200,body:{type:'unchanged',cursor:'base'}};
   }});
  socket.emit('message',Buffer.from(JSON.stringify({type:'workspace.watch',id:a,csrfToken:'token',cursor:'base',native:{},target:{kind:'session',operation:'workspace.sync',id:a,limit:100}})),false);
  await vi.advanceTimersByTimeAsync(15100);
  nativeFeed.observe({method:'item/agentMessage/delta',params:{threadId:b,turnId:'turn',itemId:'item',delta:'还在写'}});
  expect(frames.at(-1)).toMatchObject({type:'workspace.native',value:{kind:'append',text:'还在写'}});
  await vi.advanceTimersByTimeAsync(2500);
  expect(reads).toBe(2);expect(frames.some(f=>f.type==='workspace.lost')).toBe(false);
 }finally{socket.emit('close');vi.useRealTimers();}
});

it('signals job availability only on a local, still authorized state connection',async()=>{
 const {EventEmitter}=await import('node:events');
 const {hostTaskPushAvailable,onResourceChange}=await import('../src/client/workspace-live-client');
 for(const role of ['local','remote'] as const){
  const socket=Object.assign(new EventEmitter(),{readyState:WebSocket.OPEN,send:vi.fn()});
  let valid=true;
  const notify=bindWorkspaceLive(socket as unknown as WebSocket,{
   channel:'state',authorize:()=>valid?{accessMode:role,csrfToken:'fixture'}:null,
   readDirectory:async()=>({type:'unchanged',cursor:''}),nativeThread:()=>undefined,execute:async()=>{throw Error('unexpected');},
  });
  const hello=socket.send.mock.calls[0][0];
  const target=new EventTarget();
  const detach=attachWorkspaceLive(target as unknown as globalThis.WebSocket,()=> 'fixture');
  const listener=vi.fn(),off=onResourceChange(listener);
  try{
   target.dispatchEvent(new MessageEvent('message',{data:hello}));
   expect(hostTaskPushAvailable()).toBe(role==='local');
   const event={type:'workspace.resource',resource:'task-ready'} as const;
   notify(event);valid=false;notify(event);
   expect(socket.send.mock.calls.length).toBe(role==='local'?2:1);
   if(role==='local'){
    const payload=socket.send.mock.calls[1][0];expect(JSON.parse(payload)).toEqual(event);
    target.dispatchEvent(new MessageEvent('message',{data:payload}));
    expect(listener).toHaveBeenCalledWith('task-ready');
   }
  }finally{off();detach();socket.emit('close');}
  expect(hostTaskPushAvailable()).toBe(false);
 }
});

it('replays a warm authorized body without executing history again and reconciles a missed epoch',async()=>{
 const {EventEmitter}=await import('node:events');
 const {NativeBodyFeed}=await import('../src/server/native-body-feed');
 const nativeFeed=new NativeBodyFeed(),frames:any[]=[];
 const socket=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,send:(json:string,done?:()=>void)=>{frames.push(JSON.parse(json));done?.();}});
 let reads=0,valid=true;
 const result={type:'unchanged' as const,cursor:'base',observedAt:'2026-12-20T01:00:00Z'};
 bindWorkspaceLive(socket as unknown as WebSocket,{channel:'body',nativeFeed,nativeThread:()=>b,
  hasNativeBaseline:()=>true,resumeNative:()=>result,
  authorize:()=>valid?{accessMode:'local',csrfToken:'token'}:null,readDirectory:async()=>({type:'unchanged',cursor:'d'}),
  execute:async()=>{reads++;return {kind:'json',status:200,body:result};}});
 const send=(data:object)=>socket.emit('message',Buffer.from(JSON.stringify({id:a,...data})),false);
 const watch=(after?:{epoch:string;seq:number})=>send({type:'workspace.watch',csrfToken:'token',cursor:'base',native:{after},target:{kind:'session',operation:'workspace.sync',id:a,limit:20}});
 watch();await new Promise(r=>setImmediate(r));expect(reads).toBe(1);
 const {epoch,seq}=frames.find(f=>f.type==='workspace.native').value;
 send({type:'workspace.unwatch'});
 nativeFeed.observe({method:'item/agentMessage/delta',params:{threadId:b,turnId:'one',itemId:'i',delta:'接续'}});
 watch({epoch,seq});await new Promise(r=>setImmediate(r));
 expect(frames.filter(f=>f.type==='workspace.native').at(-1).value.text).toBe('接续');
 expect(reads).toBe(1);
 send({type:'workspace.unwatch'});nativeFeed.observe({method:'butler/connectionClosed',params:{}});
 watch({epoch,seq});await new Promise(r=>setImmediate(r));expect(reads).toBe(2);
 send({type:'workspace.unwatch'});valid=false;watch({epoch,seq});
 expect(frames.at(-1).type).toBe('workspace.lost');socket.emit('close');
});

it('does not poll history during a stream, but promptly reconciles structured input and turn boundaries',async()=>{
 const {EventEmitter}=await import('node:events');
 const {NativeBodyFeed}=await import('../src/server/native-body-feed');
 const nativeFeed=new NativeBodyFeed(),socket=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,send:(_json:string,done?:()=>void)=>done?.()});
 vi.useFakeTimers();
 try{
  let reads=0;
  const notify=bindWorkspaceLive(socket as unknown as WebSocket,{channel:'body',nativeFeed,nativeThread:()=>b,
   hasNativeBaseline:()=>true,authorize:()=>({accessMode:'local',csrfToken:'token'}),
   readDirectory:async()=>({type:'unchanged',cursor:'d'}),
   execute:async()=>{reads++;return {kind:'json',status:200,body:{type:'unchanged',cursor:'base'}};}});
  socket.emit('message',Buffer.from(JSON.stringify({type:'workspace.watch',id:a,csrfToken:'token',cursor:'base',native:{},target:{kind:'session',operation:'workspace.sync',id:a,limit:20}})),false);
  await vi.advanceTimersByTimeAsync(100);
  const emit=(method:string,extra:object)=>nativeFeed.observe({method,params:{threadId:b,turnId:'one',...extra}});
  for(let i=0;i<50;i++){
   emit('item/agentMessage/delta',{itemId:'partial',delta:'我'});
   notify({type:'session.changed',app:'codex',threadId:b});
   await vi.advanceTimersByTimeAsync(100);
  }
  expect(reads).toBe(1);
  emit('item/completed',{item:{type:'userMessage',id:'photo',content:[{type:'image'}]}});
  await vi.advanceTimersByTimeAsync(100);expect(reads).toBe(2);
  emit('item/agentMessage/delta',{itemId:'final',delta:'完成'});
  emit('turn/completed',{turn:{id:'one',status:'completed'}});
  await vi.advanceTimersByTimeAsync(100);expect(reads).toBe(3);
  await vi.advanceTimersByTimeAsync(60000);expect(reads).toBe(3);
 }finally{socket.emit('close');vi.useRealTimers();}
});

it('attaches managed observers only after an authorized workspace sync and releases them with the watch',async()=>{
 const {EventEmitter}=await import('node:events');
 const frames:any[]=[];
 const socket=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,send:(json:string,done?:()=>void)=>{frames.push(JSON.parse(json));done?.();}});
 let authorized=true,allowed=false;
 const watchManaged=vi.fn((_id:string,_signal:AbortSignal)=>{});
 const execute=vi.fn(async()=>({kind:'json' as const,status:allowed?200:403,body:{type:'unchanged',cursor:'base'}}));
 const notify=bindWorkspaceLive(socket as unknown as WebSocket,{channel:'body',watchManaged,nativeThread:id=>id===b?b:undefined,
  authorize:()=>authorized?{accessMode:'local',csrfToken:'token'}:null,readDirectory:async()=>({type:'unchanged',cursor:'d'}),execute});
 const send=(frame:unknown)=>socket.emit('message',Buffer.from(JSON.stringify(frame)),false);
 const watch=(id:string,session=a,operation='workspace.sync')=>send({type:'workspace.watch',id,csrfToken:'token',cursor:'base',target:{kind:'session',operation,id:session,limit:20}});
 const flush=()=>new Promise(r=>setImmediate(r));
 try{
  watch(a);await flush();
  expect(watchManaged).not.toHaveBeenCalled();
  allowed=true;
  watch(a,b);watch(b,a,'codex.sync');await flush();
  expect(watchManaged).not.toHaveBeenCalled();
  send({type:'workspace.unwatch',id:a});send({type:'workspace.unwatch',id:b});
  watch(a);await flush();
  expect(watchManaged).toHaveBeenCalledWith(a,expect.any(AbortSignal));
  const signal=watchManaged.mock.calls[0][1];
  vi.useFakeTimers();
  const reads=execute.mock.calls.length;
  await vi.advanceTimersByTimeAsync(90000);
  expect(signal.aborted).toBe(false);
  expect(execute).toHaveBeenCalledTimes(reads);
  notify({type:'session.changed',app:'codex',threadId:a});
  await vi.advanceTimersByTimeAsync(100);
  expect(execute).toHaveBeenCalledTimes(reads+1);
  expect(watchManaged).toHaveBeenCalledTimes(1);
  send({type:'workspace.unwatch',id:a});
  expect(signal.aborted).toBe(true);
  watch(a);await vi.advanceTimersByTimeAsync(0);
  authorized=false;notify({type:'session.changed',app:'codex',threadId:a});
  await vi.advanceTimersByTimeAsync(100);
  expect(watchManaged.mock.calls[1][1].aborted).toBe(true);
  expect(frames.at(-1).type).toBe('workspace.lost');
  authorized=true;watch(a);await vi.advanceTimersByTimeAsync(0);
  socket.emit('close');
  expect(watchManaged.mock.calls[2][1].aborted).toBe(true);
 }finally{socket.emit('close');vi.useRealTimers();}
});

it('detaches a changed workspace binding before the next native append',async()=>{
 const {EventEmitter}=await import('node:events');
 const {NativeBodyFeed}=await import('../src/server/native-body-feed');
 const nativeFeed=new NativeBodyFeed(),frames:any[]=[];
 const socket=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,send:(json:string,done?:()=>void)=>{frames.push(JSON.parse(json));done?.();}});
 let bound=true;
 const notify=bindWorkspaceLive(socket as unknown as WebSocket,{channel:'body',nativeFeed,nativeThread:()=>bound?b:undefined,
  hasNativeBaseline:()=>true,authorize:()=>({accessMode:'local',csrfToken:'token'}),readDirectory:async()=>({type:'unchanged',cursor:'d'}),
  execute:async()=>({kind:'json',status:200,body:{type:'unchanged',cursor:'base'}})});
 socket.emit('message',Buffer.from(JSON.stringify({type:'workspace.watch',id:a,csrfToken:'token',cursor:'base',native:{},target:{kind:'session',operation:'workspace.sync',id:a,limit:20}})),false);
 await new Promise(r=>setImmediate(r));
 bound=false;notify({type:'session.changed',app:'codex',threadId:a});
 nativeFeed.observe({method:'item/agentMessage/delta',params:{threadId:b,turnId:'old',itemId:'i',delta:'old binding'}});
 expect(frames.at(-1).type).toBe('workspace.lost');
 expect(JSON.stringify(frames)).not.toContain('old binding');
 socket.emit('close');
});
