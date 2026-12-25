import {afterEach,expect,it,vi} from 'vitest';
import {watchServiceConnection,type ServiceSocket} from '../src/client/service-connection';

afterEach(()=>vi.useRealTimers());
class Socket implements ServiceSocket {
 readyState=0;onopen:(()=>void)|null=null;onclose:(()=>void)|null=null;onerror:(()=>void)|null=null;onmessage:((event:{data:string})=>void)|null=null;
 sent:Array<{type:string;id:string;csrfToken?:string}>=[];
 send(value:string){this.sent.push(JSON.parse(value));}
 close=vi.fn(()=>{this.readyState=3;});
 open(){this.readyState=1;this.onopen?.();this.receive({type:'health.ready',version:1});}
 receive(value:unknown){this.onmessage?.({data:JSON.stringify(value)});}
 ack(){const ping=this.sent.filter(row=>row.type==='health.ping').at(-1)!;this.receive({type:'health.pong',id:ping.id});}
}
function fixture(){
 vi.useFakeTimers();const window=new EventTarget(),document=Object.assign(new EventTarget(),{hidden:false});
 const sockets:Socket[]=[],health=vi.fn(),refresh=vi.fn(),events=vi.fn();
 const stop=watchServiceConnection({window,document,isOnline:()=>true,csrfToken:'fixture',onHealth:health,
 createSocket:()=>{const socket=new Socket();sockets.push(socket);return socket;},refresh,onConnected:()=>{},onEvent:events});
 return {window,document,sockets,health,refresh,events,stop};
}
it('sends one shared heartbeat immediately and every 20 seconds, and requires its own acknowledgement',async()=>{
 const f=fixture();try{const s=f.sockets[0];s.open();expect(s.sent).toHaveLength(1);expect(s.sent[0]).toMatchObject({type:'health.ping',csrfToken:'fixture'});
 s.ack();expect(f.health).toHaveBeenLastCalledWith('healthy');await vi.advanceTimersByTimeAsync(19999);expect(s.sent).toHaveLength(1);
 await vi.advanceTimersByTimeAsync(1);expect(s.sent).toHaveLength(2);expect(s.close).not.toHaveBeenCalled();
 }finally{f.stop();}
});
it('allows three quiet cycles, probes, then declares the connection unreachable only after another 10 seconds',async()=>{
 const f=fixture();try{const s=f.sockets[0];s.open();s.ack();await vi.advanceTimersByTimeAsync(59999);
 expect(s.close).not.toHaveBeenCalled();expect(f.health).toHaveBeenLastCalledWith('healthy');
 await vi.advanceTimersByTimeAsync(1);expect(f.health).toHaveBeenLastCalledWith('probing');const probe=s.sent.at(-1)!;
 expect(probe.type).toBe('health.ping');await vi.advanceTimersByTimeAsync(9999);expect(s.close).not.toHaveBeenCalled();
 await vi.advanceTimersByTimeAsync(1);expect(f.health).toHaveBeenLastCalledWith('unreachable');expect(s.close).toHaveBeenCalledOnce();
 }finally{f.stop();}
});
it('recovers on the matching probe reply, but not on unrelated notifications or an old reply',async()=>{
 const f=fixture();try{const s=f.sockets[0];s.open();const old=s.sent[0].id;s.ack();await vi.advanceTimersByTimeAsync(60000);
 s.receive({type:'health.pong',id:old});s.receive({type:'state.changed'});expect(f.health).toHaveBeenLastCalledWith('probing');
 s.ack();expect(f.health).toHaveBeenLastCalledWith('healthy');await vi.advanceTimersByTimeAsync(10000);expect(s.close).not.toHaveBeenCalled();
 }finally{f.stop();}
});
it('answers a host probe without dispatching a business request',()=>{
 const f=fixture();try{const s=f.sockets[0];s.open();const before=f.refresh.mock.calls.length;
 s.receive({type:'health.ping',id:'host-probe'});expect(s.sent.at(-1)).toEqual({type:'health.pong',id:'host-probe',csrfToken:'fixture'});expect(f.refresh).toHaveBeenCalledTimes(before);
 }finally{f.stop();}
});
it('does not let repeated reconnect attempts reset the continuous failure window',async()=>{
 const f=fixture();try{f.sockets[0].open();f.sockets[0].ack();f.sockets[0].onclose?.();
 await vi.advanceTimersByTimeAsync(70000);expect(f.sockets.length).toBeGreaterThan(2);expect(f.health).toHaveBeenLastCalledWith('unreachable');
 }finally{f.stop();}
});
it('suspends while hidden and gives a fresh confirmation window on return',async()=>{
 const f=fixture();try{f.sockets[0].open();f.sockets[0].ack();f.document.hidden=true;f.document.dispatchEvent(new Event('visibilitychange'));
 await vi.advanceTimersByTimeAsync(120000);expect(f.health).toHaveBeenLastCalledWith('suspended');
 f.document.hidden=false;f.document.dispatchEvent(new Event('visibilitychange'));expect(f.health).toHaveBeenLastCalledWith('connecting');
 const s=f.sockets.at(-1)!;s.open();s.ack();expect(f.health).toHaveBeenLastCalledWith('healthy');
 }finally{f.stop();}
});
it('uses legacy host heartbeats without sending unsupported health commands',async()=>{
 const f=fixture();try{const s=f.sockets[0];s.readyState=1;s.onopen?.();
 for(let i=0;i<8;i++){await vi.advanceTimersByTimeAsync(10000);s.receive({type:'heartbeat'});}
 expect(s.sent).toEqual([]);expect(s.close).not.toHaveBeenCalled();expect(f.health).toHaveBeenLastCalledWith('healthy');
 }finally{f.stop();}
});
it('the local watchdog revives a closed socket whose close event was lost',async()=>{
 const f=fixture();try{const s=f.sockets[0];s.open();s.ack();s.readyState=3;
 await vi.advanceTimersByTimeAsync(5000);expect(f.sockets).toHaveLength(2);expect(f.health).not.toHaveBeenLastCalledWith('unreachable');
 }finally{f.stop();}
});
it('keeps recovering after expiry when the first pong on the replacement connection is lost',async()=>{
 const f=fixture();try{f.sockets[0].open();f.sockets[0].ack();await vi.advanceTimersByTimeAsync(70250);
 const replacement=f.sockets.at(-1)!;replacement.open();replacement.receive({type:'health.ping',id:'host-probe'});
 await vi.advanceTimersByTimeAsync(11000);expect(replacement.close).toHaveBeenCalledOnce();
 const recovered=f.sockets.at(-1)!;recovered.open();recovered.ack();expect(f.health).toHaveBeenLastCalledWith('healthy');
 }finally{f.stop();}
});
it('does not start an outage clock when created in the background',async()=>{
 vi.useFakeTimers();const window=new EventTarget(),document=Object.assign(new EventTarget(),{hidden:true}),health=vi.fn(),socket=new Socket();
 const stop=watchServiceConnection({window,document,isOnline:()=>true,csrfToken:'fixture',onHealth:health,createSocket:()=>socket,refresh:()=>{},onConnected:()=>{}});
 try{await vi.advanceTimersByTimeAsync(120000);expect(health).toHaveBeenLastCalledWith('suspended');document.hidden=false;window.dispatchEvent(new Event('pageshow'));expect(health).toHaveBeenLastCalledWith('connecting');}finally{stop();}
});
it('grants a fresh confirmation window on BFCache restore even when pagehide was missed',async()=>{
 const f=fixture();try{f.sockets[0].open();f.sockets[0].ack();await vi.advanceTimersByTimeAsync(70000);
 f.window.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}));expect(f.health).toHaveBeenLastCalledWith('connecting');
 }finally{f.stop();}
});
it('revalidates after suspended timers without reporting an outage from the old deadline',async()=>{
 const f=fixture();try{const old=f.sockets[0];old.open();old.ack();f.health.mockClear();
 vi.setSystemTime(Date.now()+300000);await vi.advanceTimersByTimeAsync(1000);
 expect(f.health.mock.calls.flat()).not.toContain('unreachable');
 expect(old.close).toHaveBeenCalledOnce();expect(f.sockets).toHaveLength(2);
 const next=f.sockets[1];next.open();next.ack();expect(f.health).toHaveBeenLastCalledWith('healthy');
 }finally{f.stop();}
});
it('waits for matching Mac proof before starting reconnect catch-up and receipt reads',()=>{
 const f=fixture();try{const s=f.sockets[0];s.open();expect(f.refresh).not.toHaveBeenCalled();
 s.receive({type:'health.pong',id:'unrelated'});expect(f.refresh).not.toHaveBeenCalled();
 s.ack();expect(f.refresh).toHaveBeenCalledTimes(1);s.ack();expect(f.refresh).toHaveBeenCalledTimes(1);
 }finally{f.stop();}
});

it('retains deletion cleanup while deferring ordinary change reads until proof',()=>{
 const f=fixture();try{const s=f.sockets[0];s.open();
 s.receive({type:'session.changed',app:'codex',threadId:'thread'});expect(f.events).not.toHaveBeenCalled();
 const deleted={type:'session.deleted',app:'codex',threadId:'thread'};s.receive(deleted);
 expect(f.events).toHaveBeenCalledExactlyOnceWith(deleted);expect(f.refresh).not.toHaveBeenCalled();
 s.ack();expect(f.refresh).toHaveBeenCalledOnce();expect(f.events).toHaveBeenCalledOnce();
 }finally{f.stop();}
});

it('measures only a matching heartbeat round trip without adding another heartbeat',async()=>{
 vi.useFakeTimers();const window=new EventTarget(),document=Object.assign(new EventTarget(),{hidden:false}),socket=new Socket(),diagnostic=vi.fn();
 const stop=watchServiceConnection({window,document,isOnline:()=>true,csrfToken:'fixture',createSocket:()=>socket,refresh:()=>{},onConnected:()=>{},onDiagnostic:diagnostic});
 try{socket.open();await vi.advanceTimersByTimeAsync(125);socket.receive({type:'health.pong',id:'wrong'});expect(diagnostic).not.toHaveBeenCalled();socket.ack();expect(diagnostic).toHaveBeenCalledWith({event:'heartbeat-rtt',elapsedMs:125,transport:'websocket'});expect(socket.sent).toHaveLength(1);}finally{stop();}
});
it('establishes health and catch-up even when a diagnostic observer throws',()=>{
 vi.useFakeTimers();const window=new EventTarget(),document=Object.assign(new EventTarget(),{hidden:false}),socket=new Socket(),health=vi.fn(),refresh=vi.fn();
 const stop=watchServiceConnection({window,document,isOnline:()=>true,csrfToken:'fixture',createSocket:()=>socket,refresh,onConnected:()=>{},onHealth:health,onDiagnostic:()=>{throw Error('diagnostic failure');}});
 try{socket.open();socket.ack();expect(health).toHaveBeenLastCalledWith('healthy');expect(refresh).toHaveBeenCalledOnce();}finally{stop();}
});

it('uses live local traffic to defer redundant pings, then probes after silence',async()=>{
 const f=fixture();
 try{
  const s=f.sockets[0];Object.assign(s,{url:'ws://127.0.0.1:4327/events'});s.open();s.ack();
  for(let i=0;i<7;i++){await vi.advanceTimersByTimeAsync(10000);s.receive({type:'workspace.native',id:'watch'});}
  expect(s.sent).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(20000);expect(s.sent).toHaveLength(2);
  s.ack();expect(f.health).toHaveBeenLastCalledWith('healthy');
 }finally{f.stop();}
});
