import {EventEmitter} from 'node:events';
import type {WebSocket} from 'ws';
import {afterEach,expect,it,vi} from 'vitest';
import {bindConnectionHealth,usesConnectionHealth} from '../src/server/connection-health';
afterEach(()=>vi.useRealTimers());
function fixture(){
 vi.useFakeTimers();let authorized=true;
 const wire=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,send:vi.fn(),close:vi.fn()});
 const socket=wire as unknown as WebSocket,stop=bindConnectionHealth(socket,()=>authorized?{csrfToken:'fixture'}:null);
 const receive=(value:unknown)=>wire.emit('message',Buffer.from(JSON.stringify(value)),false);
 const beat=(id='client-beat')=>receive({type:'health.ping',id,csrfToken:'fixture'});
 const sent=()=>wire.send.mock.calls.map(([value])=>JSON.parse(value));
 return {wire,socket,stop,receive,beat,sent,revoke:()=>{authorized=false;}};
}
it('advertises capability and leaves legacy clients on legacy health',async()=>{
 const f=fixture();try{expect(f.sent()).toEqual([{type:'health.ready',version:1}]);await vi.advanceTimersByTimeAsync(120000);expect(f.wire.close).not.toHaveBeenCalled();expect(usesConnectionHealth(f.socket)).toBe(false);}finally{f.stop();}
});
it('echoes authenticated beats, probes at 60 seconds and closes only after another 10 seconds',async()=>{
 const f=fixture();try{f.beat();expect(usesConnectionHealth(f.socket)).toBe(true);expect(f.sent().at(-1)).toEqual({type:'health.pong',id:'client-beat'});
 await vi.advanceTimersByTimeAsync(59999);expect(f.sent()).toHaveLength(2);await vi.advanceTimersByTimeAsync(1);expect(f.sent().at(-1).type).toBe('health.ping');
 await vi.advanceTimersByTimeAsync(9999);expect(f.wire.close).not.toHaveBeenCalled();await vi.advanceTimersByTimeAsync(1);expect(f.wire.close).toHaveBeenCalledWith(4000,'Connection heartbeat expired');
 }finally{f.stop();}
});
it('accepts the exact probe response and rejects stale pong as liveness evidence',async()=>{
 const f=fixture();try{f.beat();await vi.advanceTimersByTimeAsync(60000);const probe=f.sent().at(-1);
 f.receive({type:'health.pong',id:'stale',csrfToken:'fixture'});await vi.advanceTimersByTimeAsync(9000);expect(f.wire.close).not.toHaveBeenCalled();
 f.receive({type:'health.pong',id:probe.id,csrfToken:'fixture'});await vi.advanceTimersByTimeAsync(10000);expect(f.wire.close).not.toHaveBeenCalled();
 }finally{f.stop();}
});
it.each(['token','revoked'])('checks %s before acknowledging and never executes business work',reason=>{
 const f=fixture();try{if(reason==='revoked')f.revoke();f.receive({type:'health.ping',id:'beat',csrfToken:reason==='token'?'wrong':'fixture'});expect(f.sent()).toHaveLength(1);expect(f.wire.close).toHaveBeenCalledWith(1008,'Connection authorization expired');}finally{f.stop();}
});
it('releases its watchdog and listeners on close',async()=>{
 const f=fixture();f.beat();f.wire.emit('close');const count=f.sent().length;await vi.advanceTimersByTimeAsync(120000);expect(f.sent()).toHaveLength(count);expect(f.wire.listenerCount('message')).toBe(0);
});
