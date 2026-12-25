import {afterEach,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {NativeDirectPeer} from '../src/client/direct-peer';
import {NativeDirectBusinessPeer} from '../src/client/direct-business-peer';
import {BUSINESS_VERSION} from '../src/shared/direct-business-protocol';
import {DIRECT_VERSION} from '../src/shared/direct-protocol';
import {encodeDirectPayload} from '../src/shared/direct-frames';
import {splitBinary} from '../src/shared/direct-binary-frames';
const turn=async()=>{for(let i=0;i<24;i++)await Promise.resolve();};
const peers:Array<NativeDirectPeer|NativeDirectBusinessPeer>=[];
afterEach(()=>{for(const peer of peers.splice(0))peer.close();vi.unstubAllGlobals();vi.useRealTimers();});
async function fixture(version:string,setup=false){
 vi.useFakeTimers();let pc:any;const failures:Error[]=[],availability:boolean[]=[],sent:any[]=[];
 class FakePeer {
  connectionState='connected';iceGatheringState='complete';localDescription={sdp:'v=0\r\n'};channels:any[]=[];
  onconnectionstatechange:any;onicecandidate:any;onicegatheringstatechange:any;ondatachannel:any;
  constructor(){pc=this;}
  createDataChannel(){const c={readyState:'open',bufferedAmount:0,send:(frame:any)=>sent.push(frame),close:vi.fn()};this.channels.push(c);return c;}
  async getStats(){return new Map<string,any>([['transport',{type:'transport',selectedCandidatePairId:'pair'}],['pair',{localCandidateId:'local',remoteCandidateId:'remote'}],['local',{candidateType:'host'}],['remote',{candidateType:'srflx'}]]);}
  async createOffer(){return {type:'offer',sdp:'v=0\r\n'};}async setLocalDescription(){}async setRemoteDescription(){}async addIceCandidate(){}close=vi.fn();
 }
 vi.stubGlobal('RTCPeerConnection',FakePeer);
 const epoch=randomUUID();const options={onFailure:(e:Error)=>failures.push(e),onAvailability:(value:boolean)=>availability.push(value),onEvent:()=>{},signal:async(path:string)=>{
  if(path.endsWith('/capabilities'))return {enabled:true,version:DIRECT_VERSION,stunServers:[],business:{version:BUSINESS_VERSION,json:true,files:true,events:true,access:true,verification:true}};
  if(path==='/api/direct/peers')return {peerId:randomUUID(),peerEpoch:epoch,grant:'a'.repeat(43),grantExpiresAt:Date.now()+60000,leaseExpiresAt:Date.now()+300000,answer:{type:'answer',sdp:'v=0\r\n'}};
  if(path.endsWith('/signal'))return {candidates:[],complete:true};
 }};
 const peer=version===DIRECT_VERSION?new NativeDirectPeer(options):new NativeDirectBusinessPeer(options);peers.push(peer);const start=peer.start();void start.catch(()=>{});await turn();const p=peer as any;if(!setup){p.setup.close();p.ready=p.authorized=true;p.lastPong=Date.now();}
 const change=(state:string)=>{pc.connectionState=state;pc.onconnectionstatechange?.();};
 const request=()=>version===DIRECT_VERSION?(peer as NativeDirectPeer).request({type:'bootstrap'}):(peer as NativeDirectBusinessPeer).requestRemote({operation:'core.bootstrap',params:{},query:{}});
 const respond=()=>{const callId=[...p.pending.keys()][0];if(version===DIRECT_VERSION){for(const frame of encodeDirectPayload('response',callId,{callId,status:200,body:{original:true}}))p.onData(frame);}else for(const frame of splitBinary('json',90,new TextEncoder().encode(JSON.stringify({version:BUSINESS_VERSION,peerEpoch:epoch,callId,status:200,body:{original:true}}))))p.onInteraction(frame);};
 const control=(value:any)=>pc.channels[0].onmessage({data:JSON.stringify({...(version===BUSINESS_VERSION?{version:BUSINESS_VERSION}:{}),peerEpoch:epoch,...value})});
 return {peer,p,pc,change,request,respond,control,start,failures,availability,sent};
}
it.each([DIRECT_VERSION,BUSINESS_VERSION])('%s suspends new admissions while preserving original in-flight results and resumes the same peer',async version=>{
 const f=await fixture(version),original=f.request();void original.catch(()=>{});await turn();f.change('disconnected');expect(f.failures).toEqual([]);expect(f.availability).toEqual([false]);const before=f.sent.length;await expect(f.request()).rejects.toThrow();expect(f.sent).toHaveLength(before);f.respond();await expect(original).resolves.toMatchObject({body:{original:true}});await vi.advanceTimersByTimeAsync(2999);f.change('connected');expect(f.availability).toEqual([false,true]);await vi.advanceTimersByTimeAsync(3001);expect(f.failures).toEqual([]);expect(f.pc.close).not.toHaveBeenCalled();
});
it.each([DIRECT_VERSION,BUSINESS_VERSION])('%s does not extend a disconnect deadline on duplicate events or intermediate connecting',async version=>{
 const f=await fixture(version);f.change('disconnected');await vi.advanceTimersByTimeAsync(2000);f.change('connecting');f.change('disconnected');await vi.advanceTimersByTimeAsync(999);expect(f.failures).toEqual([]);await vi.advanceTimersByTimeAsync(1);expect(f.failures).toHaveLength(1);expect(f.pc.close).toHaveBeenCalledOnce();
});
it.each([DIRECT_VERSION,BUSINESS_VERSION])('%s cancels grace on explicit close and terminates immediately on failed or channel close',async version=>{
 for(const end of ['failed','closed','channel','dispose']){const f=await fixture(version);f.change('disconnected');if(end==='channel')f.pc.channels[0].onclose();else if(end==='dispose')f.peer.close();else f.change(end);expect(f.pc.close).toHaveBeenCalledOnce();expect(f.failures).toHaveLength(end==='dispose'?0:1);await vi.advanceTimersByTimeAsync(4000);expect(f.pc.close).toHaveBeenCalledOnce();}
});
it('business peer also rejects captured file/control/verification admissions while suspended without closing existing owners',async()=>{
 const f=await fixture(BUSINESS_VERSION),peer=f.peer as NativeDirectBusinessPeer;f.change('disconnected');const before=f.sent.length;
 await expect(peer.transfer({kind:'upload-status',id:randomUUID()})).rejects.toThrow();await expect(peer.readStream(randomUUID(),0)).rejects.toThrow();await expect(peer.writeStream(randomUUID(),0,new Uint8Array(1),'a'.repeat(64))).rejects.toThrow();await expect(peer.refreshAccess()).rejects.toThrow();await expect(peer.logout()).rejects.toThrow();expect(()=>peer.openVerification(()=>{})).toThrow();expect(f.sent).toHaveLength(before);expect(f.failures).toEqual([]);
});
it.each([DIRECT_VERSION,BUSINESS_VERSION])('%s cannot resume a ready connection after its lease or heartbeat has expired',async version=>{
 for(const expiry of ['lease','heartbeat']){const f=await fixture(version);f.p.lastPong=Date.now();f.p.lease=Date.now()+300000;f.change('disconnected');if(expiry==='lease')f.p.lease=Date.now();else f.p.lastPong=Date.now()-15000;f.change('connected');expect(f.pc.close).toHaveBeenCalledOnce();expect(f.failures).toHaveLength(1);expect(f.availability).toEqual([false]);}
});
it.each([DIRECT_VERSION,BUSINESS_VERSION])('%s terminates invalid protocol frames immediately during grace as unavailable',async version=>{
 const f=await fixture(version);f.change('disconnected');f.pc.channels[0].onmessage({data:'{invalid'});expect(f.pc.close).toHaveBeenCalledOnce();expect(f.failures[0]?.constructor.name).toBe('DirectUnavailableError');expect(f.availability).toEqual([false]);
});
it('a suspended captured file write reports that it was never dispatched',async()=>{
 const f=await fixture(BUSINESS_VERSION);f.change('disconnected');await expect((f.peer as NativeDirectBusinessPeer).writeStream(randomUUID(),0,new Uint8Array(1),'a'.repeat(64))).rejects.toMatchObject({notDispatched:true,status:503});expect(f.failures).toEqual([]);
});

it.each([DIRECT_VERSION,BUSINESS_VERSION])('%s defers authorization read proof until grace resumes the same peer, then completes readiness once',async version=>{
 const f=await fixture(version,true),pc=f.pc;f.change('disconnected');f.control({type:'authorized',leaseExpiresAt:Date.now()+300000,...(version===BUSINESS_VERSION?{maxFrameBytes:16384,capabilities:{version:BUSINESS_VERSION,json:true,files:true,events:true,access:true,verification:true}}:{})});await turn();expect(f.p.pending.size).toBe(0);expect(f.p.readProof).toBe(false);expect(f.failures).toEqual([]);
 await vi.advanceTimersByTimeAsync(1000);f.change('connected');await turn();expect(f.p.pending.size).toBe(1);f.respond();await turn();expect(f.p.readProof).toBe(true);f.control({type:'pong',nonce:[...f.p.probes.keys()][0]});await vi.advanceTimersByTimeAsync(1000);f.control({type:'pong',nonce:[...f.p.probes.keys()][0]});if(version===DIRECT_VERSION)f.control({type:'ready'});await expect(f.start).resolves.toBeUndefined();expect(f.p.ready).toBe(true);expect(f.p.pc).toBe(pc);expect(pc.close).not.toHaveBeenCalled();f.change('connected');await turn();expect(f.sent.filter(frame=>typeof frame!=='string'||JSON.parse(frame).type==='chunk')).toHaveLength(1);expect(f.failures).toEqual([]);
});
it.each([DIRECT_VERSION,BUSINESS_VERSION])('%s keeps the original setup proof deadline when authorization read is deferred during grace',async version=>{
 const f=await fixture(version,true);await vi.advanceTimersByTimeAsync(10000);f.change('disconnected');f.control({type:'authorized',leaseExpiresAt:Date.now()+300000,...(version===BUSINESS_VERSION?{maxFrameBytes:16384,capabilities:{version:BUSINESS_VERSION,json:true,files:true,events:true,access:true,verification:true}}:{})});await vi.advanceTimersByTimeAsync(1000);f.change('connected');await turn();await vi.advanceTimersByTimeAsync(999);expect(f.failures).toEqual([]);await vi.advanceTimersByTimeAsync(1);expect(f.failures).toHaveLength(1);expect(f.failures[0].message).toContain('业务验证');await expect(f.start).rejects.toBe(f.failures[0]);
});
