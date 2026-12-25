import { EventEmitter } from 'node:events';
import { vi, expect, it, afterEach } from 'vitest';
const fake = vi.hoisted(()=>({ child:undefined as any, options:undefined as any }));
vi.mock('node:child_process', async importOriginal=>{
 const original=await importOriginal<typeof import('node:child_process')>();
 return {...original,fork:(_path:unknown,_args:unknown,options:unknown)=>{fake.options=options;return fake.child;}};
});
import { DirectWorkerPort, directWorkerCommandSchema, directWorkerEventSchema } from '../src/server/direct-worker-port.js';
const id='ae7bd193-fcf0-4348-a27d-874ce69579df';
class Child extends EventEmitter { connected=true;killed=false;sent:unknown[]=[];send(value:unknown,cb?:(error:Error|null)=>void){this.sent.push(value);cb?.(null);return true;}kill(){this.killed=true;this.connected=false;this.emit('exit',1,null);return true;}disconnect(){this.connected=false;this.emit('exit',0,null);}}
afterEach(()=>{delete process.env.DIRECT_TEST_SECRET;vi.useRealTimers();});
it('rejects malformed IPC in both directions and kills invalid worker output without leaking it',async()=>{
 expect(directWorkerCommandSchema.safeParse({type:'open',id,peerId:id,offer:'x',stunServers:[],url:'/api/settings'}).success).toBe(false);
 expect(directWorkerEventSchema.safeParse({type:'state',peerId:id,state:'connected',details:{address:'192.0.2.1'}}).success).toBe(false);
 const child=new Child();fake.child=child;let exits=0;const port=new DirectWorkerPort({onFrame:()=>{},onState:()=>{},onExit:()=>{exits++;}});
 const pending=port.open({peerId:id,offer:'x',stunServers:[]});child.emit('message',{type:'frame',peerId:id,channel:'control',frame:'secret-content'});await expect(pending).rejects.toThrow();expect(child.killed).toBe(true);expect(exits).toBe(1);await port.close();
});
it('clears pending calls on child exit and strips inherited credentials and runtime injection',async()=>{
 process.env.DIRECT_TEST_SECRET='private';const child=new Child();fake.child=child;const port=new DirectWorkerPort({onFrame:()=>{},onState:()=>{},onExit:()=>{}});
 const pending=port.open({peerId:id,offer:'x',stunServers:[]});expect(fake.options?.env.DIRECT_TEST_SECRET).toBeUndefined();expect(fake.options?.env.HOME).toBeUndefined();expect(fake.options?.env.NODE_OPTIONS).toBeUndefined();child.emit('exit',1,null);await expect(pending).rejects.toThrow('direct-worker-unavailable');await port.close();
});
it('rejects pending negotiation immediately when the worker closes its peer',async()=>{
 const child=new Child();fake.child=child;const port=new DirectWorkerPort({onFrame:()=>{},onState:()=>{},onExit:()=>{}});
 const pending=port.open({peerId:id,offer:'x',stunServers:[]});child.emit('message',{type:'state',peerId:id,state:'closed',details:{reason:'timeout'}});
 const outcome=await Promise.race([pending.then(()=> 'resolved',()=> 'rejected'),new Promise(resolve=>setTimeout(()=>resolve('hung'),30))]);expect(outcome).toBe('rejected');child.kill();await port.close();
});
it('rejects calls made after an early child exit without retaining pending work',async()=>{
 const child=new Child();fake.child=child;const port=new DirectWorkerPort({onFrame:()=>{},onState:()=>{},onExit:()=>{}});child.emit('exit',1,null);
 const outcome=await Promise.race([port.open({peerId:id,offer:'x',stunServers:[]}).then(()=> 'resolved',()=> 'rejected'),new Promise(resolve=>setTimeout(()=>resolve('hung'),30))]);expect(outcome).toBe('rejected');await port.close();
});
it('contains callback failures without crashing the parent process',async()=>{
 const child=new Child();fake.child=child;const port=new DirectWorkerPort({onFrame:()=>{throw Error('consumer failure');},onState:()=>{},onExit:()=>{}});
 const opening=port.open({peerId:id,offer:'x',stunServers:[]});const command=child.sent[0] as {id:string};child.emit('message',{type:'answer',id:command.id,answer:'fixture'});await opening;
 const frame=JSON.stringify({type:'ping',peerEpoch:id,nonce:id});expect(()=>child.emit('message',{type:'frame',peerId:id,channel:'control',frame})).not.toThrow();await expect(port.send(id,'control',frame)).rejects.toThrow();child.kill();await port.close();
});
it('bounds in-flight IPC work when the child stops replying',async()=>{
 const child=new Child();fake.child=child;const port=new DirectWorkerPort({onFrame:()=>{},onState:()=>{},onExit:()=>{}});
 const opening=port.open({peerId:id,offer:'x',stunServers:[]});child.emit('message',{type:'answer',id:(child.sent[0] as {id:string}).id,answer:'fixture'});await opening;
 const frame=JSON.stringify({type:'ping',peerEpoch:id,nonce:id});const waiting=Array.from({length:256},()=>port.send(id,'control',frame).catch(()=>{}));await expect(port.send(id,'control',frame)).rejects.toThrow();child.kill();await Promise.all(waiting);await port.close();
});
it('reserves parent IPC headroom instead of duplicating a full peer budget in the pipe',async()=>{
 const child=new Child();fake.child=child;const port=new DirectWorkerPort({onFrame:()=>{},onState:()=>{},onExit:()=>{}});const opening=port.open({peerId:id,offer:'x',stunServers:[]});child.emit('message',{type:'answer',id:(child.sent[0] as {id:string}).id,answer:'fixture'});await opening;
 const frame=JSON.stringify({type:'chunk',kind:'response',callId:id,index:0,count:1,bytes:9000,data:'A'.repeat(12000)});let refused=0;const pending=Array.from({length:32},()=>port.send(id,'data',frame).catch(()=>{refused++;}));await new Promise(resolve=>setTimeout(resolve,0));expect(refused).toBeGreaterThan(0);child.kill();await Promise.all(pending);await port.close();
});
class UndrainedChild extends Child {
 constructor(private readonly acceptsMore:boolean){super();}
 override send(value:unknown,_cb?:(error:Error|null)=>void){this.sent.push(value);return this.acceptsMore;}
}
it.each([false,true])('keeps cancelled commands charged until IPC drain (send returns %s)',async(acceptsMore)=>{
 const child=new UndrainedChild(acceptsMore);fake.child=child;const port=new DirectWorkerPort({onFrame:()=>{},onState:()=>{},onExit:()=>{}});const pending:Promise<unknown>[]=[];
 for(let i=0;i<160;i++){
  const peerId=`ae7bd193-fcf0-4348-a27d-${String(i).padStart(12,'0')}`;
  pending.push(port.open({peerId,offer:'x'.repeat(65000),stunServers:[]}).catch(()=>{}));port.closePeer(peerId);
 }
 expect(child.sent.reduce<number>((bytes,value)=>bytes+Buffer.byteLength(JSON.stringify(value))*2,0)).toBeLessThanOrEqual(524288);
 if(!acceptsMore)expect(child.sent).toHaveLength(1);
 expect(child.killed).toBe(true);await Promise.all(pending);await port.close();
});
it('retains an independent drain watchdog after cancelling the last request',async()=>{
 vi.useFakeTimers();const child=new UndrainedChild(false);fake.child=child;let exits=0;const port=new DirectWorkerPort({onFrame:()=>{},onState:()=>{},onExit:()=>{exits++;}});
 const pending=port.open({peerId:id,offer:'fixture',stunServers:[]}).catch(()=>{});port.closePeer(id);
 await vi.advanceTimersByTimeAsync(12001);expect(child.killed).toBe(true);expect(exits).toBe(1);expect(child.sent).toHaveLength(1);await pending;await port.close();vi.useRealTimers();
});
it('resumes the outbox exactly once after a backpressured callback and still accounts close commands',async()=>{
 class DeferredChild extends Child {callbacks:Array<(error:Error|null)=>void>=[];override send(value:unknown,cb?:(error:Error|null)=>void){this.sent.push(value);if(cb)this.callbacks.push(cb);return false;}}
 const child=new DeferredChild();fake.child=child;const port=new DirectWorkerPort({onFrame:()=>{},onState:()=>{},onExit:()=>{}});
 const first=port.open({peerId:id,offer:'fixture',stunServers:[]}).catch(()=>{});port.closePeer(id);await first;
 expect(child.sent.map(value=>(value as {type:string}).type)).toEqual(['open']);
 child.callbacks.shift()!(null);expect(child.sent.map(value=>(value as {type:string}).type)).toEqual(['open','closePeer']);
 const secondId='be7bd193-fcf0-4348-a27d-874ce69579df';const second=port.open({peerId:secondId,offer:'fixture',stunServers:[]});
 expect(child.sent).toHaveLength(2);child.callbacks.shift()!(null);expect(child.sent.map(value=>(value as {type:string}).type)).toEqual(['open','closePeer','open']);
 const command=child.sent[2] as {id:string};child.emit('message',{type:'answer',id:command.id,answer:'fixture'});await second;port.closePeer(secondId);expect(child.sent).toHaveLength(3);
 child.callbacks.shift()!(null);expect(child.sent.map(value=>(value as {type:string}).type)).toEqual(['open','closePeer','open','closePeer']);child.callbacks.shift()!(null);
 child.kill();await port.close();expect(child.sent).toHaveLength(4);
});

import {BUSINESS_VERSION} from '../src/shared/direct-business-protocol.js';
import {encodeBinaryFrame} from '../src/shared/direct-binary-frames.js';
import {directIpcBytes} from '../src/server/direct-worker-port.js';
it('uses advanced binary IPC and retains binary send reservations until settlement AND callback drain',async()=>{
 const child=new UndrainedChild(true);fake.child=child;const port=new DirectWorkerPort({onFrame:()=>{},onBusinessFrame:()=>{},onState:()=>{},onExit:()=>{}});
 const opening=port.open({peerId:id,offer:'synthetic',stunServers:[],version:BUSINESS_VERSION,maxFrameBytes:16384});child.emit('message',{type:'answer',id:(child.sent[0] as any).id,answer:'synthetic'});await opening;expect(fake.options.serialization).toBe('advanced');
 const frame=encodeBinaryFrame({kind:'stream',streamId:1,offset:0,total:16360,bytes:new Uint8Array(16360)});let refused=0;
 for(let i=0;i<40;i++){const before=child.sent.length,pending=port.sendBusiness(id,'bulk',frame);if(child.sent.length>before){const command=child.sent.at(-1) as any;child.emit('message',{type:'sent',id:command.id});}await pending.catch(()=>refused++);}
 expect(refused).toBeGreaterThan(0);expect(child.sent.reduce<number>((sum,value)=>sum+directIpcBytes(value),0)).toBeLessThanOrEqual(524288);child.kill();await port.close();
});

it('allows an open reply after 12 seconds but closes it at the 40 second ceiling',async()=>{
 vi.useFakeTimers();const child=new Child();fake.child=child;const port=new DirectWorkerPort({onFrame:()=>{},onState:()=>{},onExit:()=>{}});const pending=port.open({peerId:id,offer:'fixture',stunServers:[]});const outcome=pending.then(()=> 'resolved',()=> 'rejected');
 await vi.advanceTimersByTimeAsync(39999);expect(child.sent.map((v:any)=>v.type)).toEqual(['open']);await vi.advanceTimersByTimeAsync(1);expect(await outcome).toBe('rejected');expect(child.sent.map((v:any)=>v.type)).toContain('closePeer');child.kill();await port.close();
});
