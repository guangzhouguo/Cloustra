import {randomUUID} from 'node:crypto';
import {afterEach,expect,it,vi} from 'vitest';
import {DirectBusinessManager} from '../src/server/direct-business-manager';
import {NativeDirectBusinessPeer} from '../src/client/direct-business-peer';
import {DirectBufferBudget} from '../src/shared/direct-frames';
import {BUSINESS_VERSION,encodeBusinessControl} from '../src/shared/direct-business-protocol';
const cleanups:(()=>void)[]=[];afterEach(()=>{cleanups.splice(0).forEach(fn=>fn());vi.useRealTimers();});
const turn=async()=>{for(let n=0;n<200;n++)await Promise.resolve();};
function link(holdAck=false){
 const epoch=randomUUID(),id=randomUUID(),budget=new DirectBufferBudget(),failures:Error[]=[],drops:string[]=[],releases:(()=>void)[]=[];
 let active=0,maximum=0,started=0,ack:(()=>void)|undefined;
 const peer=new NativeDirectBusinessPeer({signal:async()=>{},onFailure:e=>failures.push(e),onEvent:()=>{}}),client=peer as any;
 client.epoch=epoch;client.ready=client.authorized=true;client.capabilities={files:true};
 const host=new DirectBusinessManager({execute:async(_call,ctx)=>{started++;active++;maximum=Math.max(maximum,active);await new Promise<void>(r=>releases.push(r));active--;ctx.assertAuthorized();return {kind:'json',status:200,body:{ok:true}};}},{now:Date.now,invalidate(){},require(){return {csrfToken:'fixture'};},renew:()=>Date.now()+300000,drop:peerId=>{drops.push(peerId);host.drop(peerId);peer.close();},send:async(_id,channel,frame)=>{if(channel==='interaction'){client.onInteraction(frame);if(holdAck){holdAck=false;await new Promise<void>(r=>ack=r);}}}});
 host.attach({id,epoch,principal:{computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.invalid',preview:false},grant:'g'.repeat(43),grantExpiresAt:Date.now()+12000,leaseExpiresAt:Date.now()+300000,createdAt:Date.now(),budget,abort:new AbortController(),maxFrameBytes:16384});host.state(id,true);
 const ready=host.frame(id,'control',encodeBusinessControl({version:BUSINESS_VERSION,peerEpoch:epoch,type:'authorize',grant:'g'.repeat(43),maxFrameBytes:16384}));
 for(const channel of ['control','interaction','bulk'])client.queues.set(channel,{enqueue:async(frame:any)=>{void host.frame(id,channel as any,frame);},close(){}});
 cleanups.push(()=>{ack?.();releases.splice(0).forEach(r=>r());peer.close();host.drop(id);});
 return {peer,client,host,budget,ready,drops,failures,releases,ack:()=>ack?.(),started:()=>started,maximum:()=>maximum};
}
const read={operation:'core.bootstrap',params:{},query:{}};
it('queues ordinary pane reads and a replacement response before the host send acknowledgement without closing the peer',async()=>{
 const f=link(true);await f.ready;const results=Array.from({length:8},()=>f.peer.requestRemote(read));results.forEach(p=>void p.catch(()=>{}));await turn();expect(f.started()).toBe(8);
 f.releases.shift()!();await turn();await expect(results[0]).resolves.toMatchObject({status:200});for(let n=0;n<12;n++){const next=f.peer.requestRemote(read);void next.catch(()=>{});results.push(next);}await turn();expect(f.drops).toEqual([]);expect(f.started()).toBe(8);
 f.ack();await turn();expect(f.started()).toBe(9);
 for(let n=0;n<20;n++){f.releases.splice(0).forEach(r=>r());await turn();}
 expect((await Promise.all(results)).every(r=>r.status===200)).toBe(true);expect(f.maximum()).toBe(8);expect(f.started()).toBe(20);expect(f.drops).toEqual([]);expect(f.failures).toEqual([]);expect(f.budget.bufferedBytes).toBe(0);expect(f.client.budget.bufferedBytes).toBe(0);
});
it('bounds local waiting, cancels waiting requests without dispatch and distinguishes fresh overload from unknown results',async()=>{
 const f=link();await f.ready;const controllers=Array.from({length:40},()=>new AbortController());const results=controllers.map((c,n)=>f.peer.requestRemote(n===8?{operation:'codex.send',params:{id:randomUUID()},query:{},body:{requestId:randomUUID(),text:'queued write must not execute'}}:read,c.signal));results.forEach(p=>void p.catch(()=>{}));await turn();expect(f.started()).toBe(8);expect(f.client.budget.bufferedBytes).toBeGreaterThan(0);
 await expect(f.peer.requestRemote(read)).rejects.toMatchObject({status:429,notDispatched:true});controllers.slice(8).forEach(c=>c.abort());await Promise.all(results.slice(8).map(p=>expect(p).rejects.toMatchObject({name:'AbortError'})));expect(f.started()).toBe(8);f.releases.splice(0).forEach(r=>r());await Promise.all(results.slice(0,8));await turn();expect(f.client.budget.bufferedBytes).toBe(0);expect(f.drops).toEqual([]);
});
it('preserves the original client deadline across waiting and releases waiting bytes on close',async()=>{
 vi.useFakeTimers();const f=link();await f.ready;const calls=Array.from({length:8},()=>f.peer.requestRemote(read));calls.forEach(p=>void p.catch(()=>{}));await turn();await vi.advanceTimersByTimeAsync(10000);
 const ninth=f.peer.requestRemote(read);void ninth.catch(()=>{});await turn();await vi.advanceTimersByTimeAsync(10000);f.releases.shift()!();await turn();expect(f.started()).toBe(9);f.releases.splice(0,7).forEach(r=>r());await turn();
 await vi.advanceTimersByTimeAsync(19999);expect(f.failures).toEqual([]);await vi.advanceTimersByTimeAsync(1);await expect(ninth).rejects.toThrow('未确认');expect(f.failures).toHaveLength(1);
 f.releases.splice(0).forEach(r=>r());await turn();expect(f.client.budget.bufferedBytes).toBe(0);
});
it('releases every charged local waiter on peer close without dispatching those callers',async()=>{
 const f=link();await f.ready;const calls=Array.from({length:40},()=>f.peer.requestRemote(read));calls.forEach(p=>void p.catch(()=>{}));await turn();f.peer.close();await Promise.all(calls.slice(8).map(p=>expect(p).rejects.toMatchObject({notDispatched:true})));f.releases.splice(0).forEach(r=>r());await turn();expect(f.started()).toBe(8);expect(f.client.budget.bufferedBytes).toBe(0);
});
