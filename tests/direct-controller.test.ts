import {expect,it,vi} from 'vitest';
import {DirectController,DirectUnavailableError,type DirectPeerPort} from '../src/client/direct-controller';
const tick=async()=>{await Promise.resolve();await Promise.resolve();};
it('creates no peer in cloud, requires completed proof and preserves direct on failure without retry',async()=>{
 let ready!:()=>void,fail!:(error:Error)=>void;const peers:DirectPeerPort[]=[];
 const create=vi.fn(()=>{const peer={start:()=>new Promise<void>((r,j)=>{ready=r;fail=j;}),close:vi.fn(),request:vi.fn(async()=>({status:200,body:{ok:true}}))};peers.push(peer);return peer;});
 const c=new DirectController({scope:'A',createPeer:create});c.setActive(true);expect(create).not.toHaveBeenCalled();
 c.setPreference('direct');expect(c.snapshot.state).toBe('connecting');await expect(c.request({type:'bootstrap'})).rejects.toThrow('重试');
 ready();await tick();expect(c.snapshot.state).toBe('ready');c.setPreference('cloud');expect(peers[0].close).toHaveBeenCalledOnce();
 c.setPreference('direct');fail(Error('fixture'));await tick();expect(c.snapshot).toMatchObject({preference:'direct',state:'disconnected'});expect(create).toHaveBeenCalledTimes(2);c.dispose();
});
it('isolates computer scope and ignores stale proof after hidden/restore or authorization reset',async()=>{
 const ready:(()=>void)[]=[];const create=()=>({start:()=>new Promise<void>(r=>ready.push(r)),close:()=>{},request:async()=>({status:200,body:{}})});
 const a=new DirectController({scope:'A',createPeer:create}),b=new DirectController({scope:'B',createPeer:create});a.setActive(true);b.setActive(true);a.setPreference('direct');a.setActive(false);a.setActive(true);ready[0]();await tick();expect(a.snapshot.state).toBe('connecting');expect(b.snapshot.preference).toBe('cloud');ready[1]();await tick();expect(a.snapshot.state).toBe('ready');a.resetAuthorization();expect(a.snapshot.state).toBe('idle');a.dispose();b.dispose();
});
it('cloud selection changes new calls while an existing direct write settles through its original peer',async()=>{
 let settle!:(value:any)=>void;const close=vi.fn();const c=new DirectController({scope:'drain',createPeer:()=>({start:async()=>{},request:()=>new Promise(r=>settle=r),close})});c.setActive(true);c.setPreference('direct');await tick();
 const write=c.request({type:'bootstrap'});c.setPreference('cloud');expect(close).not.toHaveBeenCalled();settle({status:200,body:{original:true}});expect(await write).toEqual({status:200,body:{original:true}});expect(close).toHaveBeenCalledOnce();c.dispose();
});
it.each(['hidden','authorization'] as const)('closes retired inflight peers on %s without stale callbacks changing selection',async transition=>{
 let settle!:(value:any)=>void;const close=vi.fn();const c=new DirectController({scope:'retire',createPeer:()=>({start:async()=>{},request:()=>new Promise(r=>settle=r),close})});c.setActive(true);c.setPreference('direct');await tick();const write=c.request({type:'bootstrap'});c.setPreference('cloud');if(transition==='hidden')c.setActive(false);else c.resetAuthorization();expect(close).toHaveBeenCalledOnce();settle({status:200,body:{}});await write;expect(c.snapshot.preference).toBe('cloud');expect(c.snapshot.state).toBe('idle');c.dispose();
});
it('token refresh does not automatically retry a failed manual choice',async()=>{
 const create=vi.fn(()=>({start:async()=>{throw Error('fixture failure');},request:async()=>({status:200,body:{}}),close:()=>{}}));const c=new DirectController({scope:'no-auto',createPeer:create});c.setActive(true);c.setPreference('direct');await tick();expect(c.snapshot.state).toBe('disconnected');c.authorize();await tick();expect(create).toHaveBeenCalledOnce();c.dispose();
});

it('reports unavailable capability without changing the selected preference',async()=>{
 const c=new DirectController({scope:'unavailable',createPeer:()=>({start:async()=>{throw new DirectUnavailableError('此 Mac 未开启直连。');},close:()=>{},request:async()=>({status:200,body:{}})})});c.setActive(true);c.setPreference('direct');await tick();expect(c.snapshot).toMatchObject({state:'unavailable',preference:'direct',reason:'此 Mac 未开启直连。'});c.dispose();
});
it('keeps a v2 stream bound to its original peer when the user selects cloud',async()=>{
 let settle!:(value:any)=>void;let closes=0;const peer={start:async()=>{},close:()=>closes++,requestRemote:async()=>({status:200,body:{}}),transfer:async()=>({status:200,body:{}}),writeStream:()=>new Promise<any>(r=>settle=r),readStream:async()=>({index:0,offset:0,bytes:new Uint8Array(1),sha256:'a'.repeat(64)}),refreshAccess:async()=>({mode:'public' as const,paired:true as const,enabled:true as const}),logout:async()=>{}};
 const controller=new DirectController({scope:'v2-stream',createPeer:()=>peer});controller.setActive(true);controller.setPreference('direct');await tick();const stream=controller.writeStream('synthetic',0,new Uint8Array(1),'a'.repeat(64));controller.setPreference('cloud');expect(closes).toBe(0);await expect(controller.requestRemote({operation:'core.bootstrap',params:{},query:{}})).rejects.toThrow();settle({status:200,body:{confirmedBytes:1}});expect(await stream).toMatchObject({body:{confirmedBytes:1}});expect(closes).toBe(1);controller.dispose();
});
it('bounds retired file handle drain even when a suspended consumer never releases',async()=>{
 vi.useFakeTimers();const close=vi.fn(),peer={start:async()=>{},close,requestRemote:async()=>({status:200,body:{}})} as any;
 const c=new DirectController({scope:'stalled-file',createPeer:()=>peer});c.setActive(true);c.setPreference('direct');await tick();const lease=c.captureBusiness();c.setPreference('cloud');expect(close).not.toHaveBeenCalled();await vi.advanceTimersByTimeAsync(120000);expect(close).toHaveBeenCalledOnce();lease.release();expect(close).toHaveBeenCalledOnce();c.dispose();vi.useRealTimers();
});

function recoveryFixture(){
 const peers:Array<{ready():void;fail(error?:Error):void;availability(value:boolean):void;close:ReturnType<typeof vi.fn>;request:ReturnType<typeof vi.fn>}> = [];
 const c=new DirectController({scope:'recover',createPeer:(failed,availability)=>{let ready!:()=>void;const peer={start:()=>new Promise<void>(r=>ready=r),close:vi.fn(),request:vi.fn(async()=>({status:200,body:{original:true}}))};peers.push({ready:()=>ready(),fail:(e=Error('connection lost'))=>failed(e),availability:value=>availability?.(value),close:peer.close,request:peer.request});return peer;}});
 c.setActive(true);c.setPreference('direct');return {c,peers};
}
it('rebuilds only a previously ready connection after 1s then 3s, never replays calls, and stops at two attempts',async()=>{
 vi.useFakeTimers();const {c,peers}=recoveryFixture();try{peers[0].ready();await tick();await c.request({type:'bootstrap'});peers[0].fail();peers[0].fail();expect(c.snapshot.state).toBe('reconnecting');await expect(c.request({type:'bootstrap'})).rejects.toThrow();await vi.advanceTimersByTimeAsync(999);expect(peers).toHaveLength(1);await vi.advanceTimersByTimeAsync(1);expect(peers).toHaveLength(2);expect(peers[1].request).not.toHaveBeenCalled();peers[1].fail();await vi.advanceTimersByTimeAsync(2999);expect(peers).toHaveLength(2);await vi.advanceTimersByTimeAsync(1);expect(peers).toHaveLength(3);peers[2].fail();await vi.advanceTimersByTimeAsync(120000);expect(peers).toHaveLength(3);expect(c.snapshot.state).toBe('disconnected');expect(peers[0].request).toHaveBeenCalledOnce();}finally{c.dispose();vi.useRealTimers();}
});
it('does not recover a first-start failure, including an old start resolving after its failure callback',async()=>{
 vi.useFakeTimers();const {c,peers}=recoveryFixture();try{peers[0].fail();peers[0].ready();await tick();await vi.advanceTimersByTimeAsync(120000);expect(peers).toHaveLength(1);expect(c.snapshot.state).toBe('disconnected');c.retry();peers[0].availability(true);peers[0].fail();peers[0].ready();await tick();expect(peers).toHaveLength(2);expect(c.snapshot.state).toBe('connecting');peers[1].ready();await tick();expect(c.snapshot.state).toBe('ready');}finally{c.dispose();vi.useRealTimers();}
});
it.each(['cloud','authorization','deactivate','dispose'] as const)('cancels pending recovery on %s and ignores old callbacks',async action=>{
 vi.useFakeTimers();const {c,peers}=recoveryFixture();try{peers[0].ready();await tick();peers[0].fail();if(action==='cloud')c.setPreference('cloud');else if(action==='authorization')c.resetAuthorization();else if(action==='deactivate')c.setActive(false);else c.dispose();peers[0].ready();peers[0].availability(true);peers[0].fail();await vi.advanceTimersByTimeAsync(60000);expect(peers).toHaveLength(1);expect(c.snapshot.state).toBe('idle');}finally{c.dispose();vi.useRealTimers();}
});
it('suspension blocks new calls, recovers the original peer without creating another, and keeps the old result',async()=>{
 vi.useFakeTimers();const {c,peers}=recoveryFixture();try{peers[0].ready();await tick();let settle!:(value:any)=>void;peers[0].request.mockImplementationOnce(()=>new Promise(r=>settle=r));const original=c.request({type:'bootstrap'});peers[0].availability(false);expect(c.snapshot.state).toBe('suspended');await expect(c.request({type:'bootstrap'})).rejects.toThrow();settle({status:200,body:{original:true}});await expect(original).resolves.toMatchObject({body:{original:true}});peers[0].availability(true);expect(c.snapshot.state).toBe('ready');await vi.advanceTimersByTimeAsync(5000);expect(peers).toHaveLength(1);expect(peers[0].close).not.toHaveBeenCalled();}finally{c.dispose();vi.useRealTimers();}
});
it('preserves automatic attempt budget through flapping and manual retry, resetting only after 60 seconds of uninterrupted ready',async()=>{
 vi.useFakeTimers();const {c,peers}=recoveryFixture();try{peers[0].ready();await tick();peers[0].fail();await vi.advanceTimersByTimeAsync(1000);peers[1].ready();await tick();await vi.advanceTimersByTimeAsync(59999);peers[1].availability(false);peers[1].availability(true);peers[1].fail();await vi.advanceTimersByTimeAsync(3000);peers[2].ready();await tick();peers[2].fail();await vi.advanceTimersByTimeAsync(10000);expect(peers).toHaveLength(3);c.retry();peers[3].ready();await tick();await vi.advanceTimersByTimeAsync(59999);peers[3].fail();await vi.advanceTimersByTimeAsync(10000);expect(peers).toHaveLength(4);c.retry();peers[4].ready();await tick();await vi.advanceTimersByTimeAsync(60000);peers[4].fail();await vi.advanceTimersByTimeAsync(1000);expect(peers).toHaveLength(6);}finally{c.dispose();vi.useRealTimers();}
});
it('does not recover an unavailable peer even when a prior connection was ready',async()=>{
 vi.useFakeTimers();const {c,peers}=recoveryFixture();try{peers[0].ready();await tick();peers[0].fail(new DirectUnavailableError('unsupported'));await vi.advanceTimersByTimeAsync(60000);expect(peers).toHaveLength(1);expect(c.snapshot.state).toBe('unavailable');}finally{c.dispose();vi.useRealTimers();}
});
it('does not mark an attempt ready while its proof finishes during suspension',async()=>{
 const {c,peers}=recoveryFixture();try{peers[0].availability(false);peers[0].ready();await tick();expect(c.snapshot.state).toBe('suspended');peers[0].availability(true);expect(c.snapshot.state).toBe('ready');}finally{c.dispose();}
});
it.each(['cloud','authorization','deactivate','dispose'] as const)('ignores a recovery attempt completing after %s cancels its generation',async action=>{
 vi.useFakeTimers();const {c,peers}=recoveryFixture();try{peers[0].ready();await tick();peers[0].fail();await vi.advanceTimersByTimeAsync(1000);expect(peers).toHaveLength(2);if(action==='cloud')c.setPreference('cloud');else if(action==='authorization')c.resetAuthorization();else if(action==='deactivate')c.setActive(false);else c.dispose();peers[1].ready();peers[1].availability(true);peers[1].fail();await tick();await vi.advanceTimersByTimeAsync(10000);expect(c.snapshot.state).toBe('idle');expect(peers).toHaveLength(2);}finally{c.dispose();vi.useRealTimers();}
});
it('aborts a captured file lease on failure and leaves it attached to its original peer after fresh recovery',async()=>{
 vi.useFakeTimers();const ports:any[]=[],failures:Array<(error:Error)=>void>=[];const c=new DirectController({scope:'owned-file-recovery',createPeer:fail=>{failures.push(fail);const peer={start:async()=>{},close:vi.fn(),requestRemote:vi.fn(async()=>({status:200,body:{}})),readStream:vi.fn(async()=>({index:0,offset:0,bytes:new Uint8Array(1),sha256:'a'.repeat(64)})),transfer:vi.fn(async()=>({status:200,body:{}})),writeStream:vi.fn(async()=>({status:200,body:{}})),refreshAccess:async()=>({mode:'public' as const,paired:true as const,enabled:true as const}),logout:async()=>{}};ports.push(peer);return peer;}});try{c.setActive(true);c.setPreference('direct');await tick();const file=c.captureBusiness();failures[0](Error('lost'));expect(file.signal.aborted).toBe(true);await vi.advanceTimersByTimeAsync(1000);await tick();expect(c.snapshot.state).toBe('ready');expect(file.peer).toBe(ports[0]);expect(ports[1].requestRemote).not.toHaveBeenCalled();expect(ports[1].readStream).not.toHaveBeenCalled();file.release();}finally{c.dispose();vi.useRealTimers();}
});
