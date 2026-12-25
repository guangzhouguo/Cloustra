import { afterEach,expect,it,vi } from 'vitest';
import { acceptCloudServiceEvent,watchServiceConnection,type ServiceSocket } from '../src/client/service-connection';
afterEach(()=>{vi.useRealTimers();});

class Socket implements ServiceSocket {
  readyState=0;onopen:(()=>void)|null=null;onmessage:((event:{data:string})=>void)|null=null;onclose:(()=>void)|null=null;onerror:(()=>void)|null=null;
  close=vi.fn(()=>{this.readyState=3;this.onclose?.();});
  open(){this.readyState=1;this.onopen?.();}
}
function fixture(events?:{onEvent?:(event:unknown)=>void;onReconnect?:()=>void;isForeground?:()=>boolean;foregroundEvent?:string;canReconnect?:()=>boolean}){
  vi.useFakeTimers();const window=new EventTarget(),document=Object.assign(new EventTarget(),{hidden:false});
  const sockets:Socket[]=[],refresh=vi.fn(),connected=vi.fn();let online=true;
  const stop=watchServiceConnection({window,document,isOnline:()=>online,createSocket:()=>{const socket=new Socket();sockets.push(socket);return socket;},refresh,onConnected:connected,...events});
  return {window,document,sockets,refresh,connected,stop,setOnline:(value:boolean)=>{online=value;}};
}
it('keeps notifications live while a child display is visible and sleeps when all displays hide',()=>{
 let sourceVisible=true,childVisible=true;const f=fixture({isForeground:()=>sourceVisible||childVisible,foregroundEvent:'surfacechange'});
 try{
  f.sockets[0].open();sourceVisible=false;f.document.hidden=true;f.document.dispatchEvent(new Event('visibilitychange'));
  expect(f.sockets[0].close).not.toHaveBeenCalled();expect(f.connected).toHaveBeenLastCalledWith(true);
  childVisible=false;f.window.dispatchEvent(new Event('surfacechange'));expect(f.sockets[0].close).toHaveBeenCalledOnce();
  childVisible=true;f.window.dispatchEvent(new Event('surfacechange'));expect(f.sockets).toHaveLength(2);f.sockets[1].open();
  f.stop();f.window.dispatchEvent(new Event('surfacechange'));expect(f.sockets).toHaveLength(2);
 }finally{f.stop();}
});
it('routes scoped changes without refreshing bootstrap and catches up scoped readers on each socket open',async()=>{
  const events:unknown[]=[];let reconnects=0;
  const f=fixture({onEvent:event=>events.push(event),onReconnect:()=>{reconnects++;}});
  try {
    const socket=f.sockets[0];socket.open();expect(reconnects).toBe(1);const reads=f.refresh.mock.calls.length;
    socket.onmessage?.({data:JSON.stringify({type:'session.changed',app:'codex',threadId:'a'})});
    socket.onmessage?.({data:JSON.stringify({type:'heartbeat'})});
    await vi.advanceTimersByTimeAsync(200);expect(f.refresh).toHaveBeenCalledTimes(reads);
    expect(events).toEqual([{type:'session.changed',app:'codex',threadId:'a'},{type:'heartbeat'}]);
    f.setOnline(false);f.window.dispatchEvent(new Event('offline'));f.setOnline(true);f.window.dispatchEvent(new Event('online'));f.sockets[1].open();expect(reconnects).toBe(2);
  } finally {f.stop();}
});
it('replaces an obsolete OPEN socket after offline/online and background/foreground',async()=>{
  const f=fixture();f.sockets[0].open();
  f.setOnline(false);f.window.dispatchEvent(new Event('offline'));expect(f.sockets[0].close).toHaveBeenCalledOnce();expect(f.connected).toHaveBeenLastCalledWith(false);
  f.setOnline(true);f.window.dispatchEvent(new Event('online'));expect(f.sockets).toHaveLength(2);f.sockets[1].open();expect(f.connected).toHaveBeenLastCalledWith(true);
  f.document.hidden=true;f.document.dispatchEvent(new Event('visibilitychange'));expect(f.sockets[1].close).toHaveBeenCalledOnce();
  f.document.hidden=false;f.document.dispatchEvent(new Event('visibilitychange'));expect(f.sockets).toHaveLength(3);
  f.sockets[2].open();f.window.dispatchEvent(new Event('pageshow'));expect(f.sockets).toHaveLength(3);expect(f.sockets[2].close).not.toHaveBeenCalled();
  f.stop();await vi.advanceTimersByTimeAsync(60000);expect(f.sockets).toHaveLength(3);
});
it.each([0,1])('replaces a persisted-page socket in readyState %s even when its hidden transition was missed',readyState=>{
  const f=fixture(),old=f.sockets[0],lateOpen=old.onopen!,lateClose=old.onclose!;
  try {
    if(readyState===1)old.open();
    f.window.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}));
    expect(old.close).toHaveBeenCalledOnce();expect(f.sockets).toHaveLength(2);
    expect(f.connected).toHaveBeenLastCalledWith(false);
    lateOpen();lateClose();expect(f.connected).toHaveBeenLastCalledWith(false);
    f.document.dispatchEvent(new Event('visibilitychange'));
    f.window.dispatchEvent(new Event('online'));f.window.dispatchEvent(new Event('pageshow'));
    expect(f.sockets).toHaveLength(2);expect(f.sockets[1].close).not.toHaveBeenCalled();
    const reads=f.refresh.mock.calls.length;f.sockets[1].open();
    expect(f.connected).toHaveBeenLastCalledWith(true);expect(f.refresh).toHaveBeenCalledTimes(reads+1);
  } finally {f.stop();}
});
it('recovers hung handshakes and silent OPEN sockets but keeps an actively heartbeating connection',async()=>{
  const f=fixture();await vi.advanceTimersByTimeAsync(17000);expect(f.sockets.length).toBeGreaterThan(1);expect(f.sockets[0].close).toHaveBeenCalledOnce();
  const live=f.sockets.at(-1)!;live.open();
  for(let index=0;index<4;index++){await vi.advanceTimersByTimeAsync(10000);live.onmessage?.({data:JSON.stringify({type:'state.changed'})});}
  expect(live.close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(31000);expect(live.close).toHaveBeenCalledOnce();expect(f.sockets.at(-1)).not.toBe(live);f.stop();
});
it('ignores late events from a replaced socket and refreshes while disconnected only when foreground/online',async()=>{
  const f=fixture(),old=f.sockets[0];const lateOpen=old.onopen!,lateClose=old.onclose!;
  f.setOnline(false);f.window.dispatchEvent(new Event('offline'));
  f.setOnline(true);f.window.dispatchEvent(new Event('online'));f.sockets[1].open();lateOpen();lateClose();
  expect(f.connected).toHaveBeenLastCalledWith(true);await vi.advanceTimersByTimeAsync(5000);expect(f.sockets).toHaveLength(2);
  f.setOnline(false);f.window.dispatchEvent(new Event('offline'));const reads=f.refresh.mock.calls.length;
  await vi.advanceTimersByTimeAsync(20000);expect(f.refresh).toHaveBeenCalledTimes(reads);f.stop();
});
it('rejects all old cloud events while direct is selected',async()=>{
 vi.useFakeTimers();const window=new EventTarget(),document=Object.assign(new EventTarget(),{hidden:false}),socket=new Socket(),events:unknown[]=[],refresh=vi.fn();
 const stop=watchServiceConnection({window,document,isOnline:()=>true,createSocket:()=>socket,onConnected:()=>{},refresh,acceptEvent:value=>acceptCloudServiceEvent(value,true),onEvent:value=>events.push(value)});
 try{socket.open();const reads=refresh.mock.calls.length;for(const type of ['state.changed','session.changed','documents.changed','heartbeat'])socket.onmessage?.({data:JSON.stringify({type,...(type==='session.changed'?{app:'codex'}:{})})});await vi.advanceTimersByTimeAsync(200);expect(refresh).toHaveBeenCalledTimes(reads);expect(events).toEqual([]);}finally{stop();}
});
it('starts recovery within a quarter second after a live socket disconnects',async()=>{
 const f=fixture();try{f.sockets[0].open();f.sockets[0].onclose?.();await vi.advanceTimersByTimeAsync(250);expect(f.sockets).toHaveLength(2);expect(f.refresh).toHaveBeenCalled();}finally{f.stop();}
});
it('abandons an unresponsive handshake and starts another within six seconds',async()=>{
 const f=fixture();try{await vi.advanceTimersByTimeAsync(5500);expect(f.sockets[0].close).toHaveBeenCalledOnce();expect(f.sockets.length).toBeGreaterThan(1);}finally{f.stop();}
});
it('manual recovery replaces an apparently open socket without waiting for heartbeat expiry',()=>{
 const f=fixture();try{f.sockets[0].open();f.window.dispatchEvent(new Event('butler-service-reconnect'));expect(f.sockets).toHaveLength(2);expect(f.sockets[0].close).toHaveBeenCalledOnce();}finally{f.stop();}
});
it('does not continue socket retries after bootstrap rejects authorization',async()=>{
 let allowed=true;const f=fixture({canReconnect:()=>allowed});try{allowed=false;f.sockets[0].onerror?.();await vi.advanceTimersByTimeAsync(30000);expect(f.sockets).toHaveLength(1);}finally{f.stop();}
});

it('does not revive an in-flight socket after authorization was rejected',()=>{
 let allowed=true;const f=fixture({canReconnect:()=>allowed});try{allowed=false;f.sockets[0].open();expect(f.connected).not.toHaveBeenCalledWith(true);expect(f.sockets[0].close).toHaveBeenCalledOnce();}finally{f.stop();}
});
it('backs off persistent socket failures and resets the delay once a connection opens',async()=>{
 const f=fixture();try{
  for(const delay of [250,500,1000,2000,4000,5000,5000]){const count=f.sockets.length;f.sockets.at(-1)!.onerror?.();await vi.advanceTimersByTimeAsync(delay-1);expect(f.sockets).toHaveLength(count);await vi.advanceTimersByTimeAsync(1);expect(f.sockets).toHaveLength(count+1);}
  f.sockets.at(-1)!.open();await vi.advanceTimersByTimeAsync(5000);f.sockets.at(-1)!.onclose?.();const count=f.sockets.length;await vi.advanceTimersByTimeAsync(250);expect(f.sockets).toHaveLength(count+1);
 }finally{f.stop();}
});

it('backs off sockets which repeatedly open then close instead of looping every quarter second',async()=>{
 const f=fixture();try{for(const delay of [250,500,1000,2000,4000,5000]){const live=f.sockets.at(-1)!;live.open();live.onclose?.();expect(f.refresh).toHaveBeenLastCalledWith(true);const count=f.sockets.length;await vi.advanceTimersByTimeAsync(delay-1);expect(f.sockets).toHaveLength(count);await vi.advanceTimersByTimeAsync(1);expect(f.sockets).toHaveLength(count+1);}}finally{f.stop();}
});
