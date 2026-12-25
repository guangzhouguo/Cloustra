import {afterEach,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {NativeDirectPeer} from '../src/client/direct-peer';
import {NativeDirectBusinessPeer} from '../src/client/direct-business-peer';
const turn=async()=>{for(let i=0;i<24;i++)await Promise.resolve();};
const live:{close():void}[]=[];
afterEach(()=>{for(const p of live.splice(0))p.close();vi.unstubAllGlobals();vi.useRealTimers();});
function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {promise,resolve};}
function fixture(business:boolean,options:{capabilities?:Promise<any>;created?:Promise<any>;holdSignal?:boolean}={}){
 vi.useFakeTimers();let pc:any;const channels:any[]=[],batches:any[]=[],deleted:string[]=[],failures:Error[]=[];const holds:ReturnType<typeof deferred<any>>[]=[];
 class Peer {
  iceGatheringState='gathering';connectionState='new';localDescription={sdp:'v=0\r\n'};sctp={maxMessageSize:16384};remote:any[]=[];
  onicecandidate:any;onicegatheringstatechange:any;onconnectionstatechange:any;ondatachannel:any;
  constructor(){pc=this;}
  createDataChannel(){const channel={readyState:'connecting',bufferedAmount:0,send(){},close(){},onopen:undefined as any};channels.push(channel);return channel;}
  async createOffer(){return {type:'offer',sdp:'v=0\r\n'};}async setLocalDescription(){}async setRemoteDescription(){}async addIceCandidate(c:any){this.remote.push(c);}close(){}
 }
 vi.stubGlobal('RTCPeerConnection',Peer);
 const created={peerId:randomUUID(),peerEpoch:randomUUID(),grant:'a'.repeat(43),grantExpiresAt:Date.now()+60000,leaseExpiresAt:Date.now()+300000,answer:{type:'answer',sdp:'v=0\r\n'}};
 const capabilities={enabled:true,version:'direct-session-v1',stunServers:['stun:[2001:db8::1]:3478'],business:{version:'direct-business-v2',json:true,files:true,events:true,access:true,verification:true}};
 const signal=async(path:string,_method:string,body?:unknown)=>{if(_method==='DELETE'){deleted.push(path);return;}if(path.endsWith('/capabilities'))return options.capabilities??capabilities;if(path==='/api/direct/peers')return options.created??created;if(path.endsWith('/signal')){batches.push(body);if(options.holdSignal){const hold=deferred<any>();holds.push(hold);return hold.promise;}return {candidates:[],complete:false};}};
 const peer=business?new NativeDirectBusinessPeer({signal,onFailure:e=>failures.push(e),onEvent:()=>{}}):new NativeDirectPeer({signal,onFailure:e=>failures.push(e),onEvent:()=>{}});live.push(peer);
 const start=peer.start(),outcome=start.then(()=>null,e=>e as Error);
 return {peer,start,outcome,failures,created,capabilities,batches,deleted,holds,pc:()=>pc,open:()=>{for(const c of channels){c.readyState='open';c.onopen?.();}}};
}
for(const business of [false,true]){
 const version=business?'v2':'v1';
 it(`${version} settles a stalled capability fetch at 8 seconds and never creates a late peer`,async()=>{
  const gate=deferred<any>(),f=fixture(business,{capabilities:gate.promise});await vi.advanceTimersByTimeAsync(7999);expect(f.failures).toEqual([]);await vi.advanceTimersByTimeAsync(1);expect(f.failures[0]?.message).toContain('能力检查');expect(await f.outcome).toBe(f.failures[0]);gate.resolve(f.capabilities);await turn();expect(f.pc()).toBeUndefined();
 });
 it(`${version} gives signaling 12 seconds after capabilities and cleans up a late host`,async()=>{
  const gate=deferred<any>(),f=fixture(business,{created:gate.promise});await turn();await vi.advanceTimersByTimeAsync(11999);expect(f.failures).toEqual([]);await vi.advanceTimersByTimeAsync(1);expect(f.failures[0]?.message).toContain('信令交换');expect(await f.outcome).toBe(f.failures[0]);gate.resolve(f.created);await turn();expect(f.batches).toEqual([]);expect(f.deleted).toEqual([`/api/direct/peers/${f.created.peerId}`]);
 });
 it(`${version} waits up to 20 seconds for channels instead of the old handshake deadline`,async()=>{
  const f=fixture(business);await turn();await vi.advanceTimersByTimeAsync(19999);expect(f.failures).toEqual([]);await vi.advanceTimersByTimeAsync(1);expect(f.failures[0]?.message).toContain('通道建立');expect(await f.outcome).toBe(f.failures[0]);
 });
 it(`${version} starts a separate 12 second business proof deadline when all channels open`,async()=>{
  const f=fixture(business);await turn();await vi.advanceTimersByTimeAsync(19000);expect(f.failures).toEqual([]);f.open();await turn();await vi.advanceTimersByTimeAsync(11999);expect(f.failures).toEqual([]);await vi.advanceTimersByTimeAsync(1);expect(f.failures[0]?.message).toContain('业务验证');expect(f.failures[0]?.message).not.toContain('未确认');expect(await f.outcome).toBe(f.failures[0]);
 });
 it(`${version} bounds successive stages by 45 seconds from start`,async()=>{
  const caps=deferred<any>(),create=deferred<any>(),f=fixture(business,{capabilities:caps.promise,created:create.promise});await vi.advanceTimersByTimeAsync(7000);caps.resolve(f.capabilities);await turn();await vi.advanceTimersByTimeAsync(11000);create.resolve(f.created);await turn();await vi.advanceTimersByTimeAsync(19000);f.open();await turn();await vi.advanceTimersByTimeAsync(7999);expect(f.failures).toEqual([]);await vi.advanceTimersByTimeAsync(1);expect(f.failures[0]?.message).toContain('总时限');expect(await f.outcome).toBe(f.failures[0]);
 });
 it(`${version} immediately serializes dual-stack candidates and completion behind one in-flight signal`,async()=>{
  const f=fixture(business,{holdSignal:true});await turn();expect(f.batches).toHaveLength(1);
  const candidates=[{candidate:'candidate:1 1 UDP 2122260223 192.0.2.1 50000 typ host',sdpMid:'0'},{candidate:'candidate:2 1 UDP 2122260223 2001:db8::1 50001 typ srflx',sdpMid:'0'}];
  for(const candidate of candidates)f.pc().onicecandidate({candidate});f.pc().iceGatheringState='complete';f.pc().onicegatheringstatechange?.();f.pc().onicecandidate({candidate:null});await turn();expect(f.batches).toHaveLength(1);
  f.holds[0].resolve({candidates,complete:true});await turn();expect(f.pc().remote).toEqual(candidates);expect(f.batches).toHaveLength(2);expect(f.batches[1]).toEqual({candidates,complete:true});
  f.holds[1].resolve({candidates:[],complete:true});await turn();await vi.advanceTimersByTimeAsync(249);expect(f.batches).toHaveLength(2);
  // A final candidate after both sides announced completion must still wake sending.
  f.pc().onicecandidate({candidate:candidates[1]});await turn();expect(f.batches).toHaveLength(3);expect(f.batches[2].candidates).toEqual([candidates[1]]);
  f.peer.close();f.holds[2].resolve({candidates:[],complete:false});await turn();await vi.advanceTimersByTimeAsync(1000);expect(f.batches).toHaveLength(3);await f.outcome;
 });
 it(`${version} retains 250 ms remote candidate polling`,async()=>{
  const f=fixture(business);await turn();await vi.advanceTimersByTimeAsync(249);expect(f.batches).toHaveLength(1);await vi.advanceTimersByTimeAsync(1);expect(f.batches).toHaveLength(2);f.peer.close();await f.outcome;
 });
 it(`${version} wakes idle polling immediately on gathering completion and cancels it on close`,async()=>{
  const f=fixture(business);await turn();expect(f.batches).toHaveLength(1);await vi.advanceTimersByTimeAsync(249);expect(f.batches).toHaveLength(1);f.pc().iceGatheringState='complete';f.pc().onicegatheringstatechange?.();await turn();expect(f.batches).toHaveLength(2);expect(f.batches[1].complete).toBe(true);f.peer.close();await vi.advanceTimersByTimeAsync(1000);expect(f.batches).toHaveLength(2);await f.outcome;
 });
}
