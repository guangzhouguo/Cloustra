import {it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {NativeDirectPeer} from '../src/client/direct-peer';

it.each([true,false])('flushes ICE discovery finishing during an in-flight signal (late candidate: %s)',async(hasLateCandidate)=>{
 vi.useFakeTimers();
 const late={candidate:'candidate:1 1 UDP 2122260223 192.0.2.1 50000 typ srflx raddr 10.0.0.1 rport 40000',sdpMid:'0'};
 let pc:any;
 class FakePeer {
  iceGatheringState='gathering';connectionState='new';localDescription={sdp:'v=0\r\n'};
  onicecandidate:any;onconnectionstatechange:any;ondatachannel:any;
  constructor(){pc=this;}
  createDataChannel(){return {readyState:'connecting',bufferedAmount:0,close(){},send(){}};}
  async createOffer(){return {type:'offer',sdp:'v=0\r\n'};}
  async setLocalDescription(){} async setRemoteDescription(){} async addIceCandidate(){} close(){}
 }
 vi.stubGlobal('RTCPeerConnection',FakePeer);
 const sent:{candidates:typeof late[];complete:boolean}[]=[];
 const peer=new NativeDirectPeer({onFailure:()=>{},onEvent:()=>{},signal:async(path,_method,body:any)=>{
  if(path.endsWith('/capabilities'))return {enabled:true,version:'direct-session-v1',stunServers:[]};
  if(path==='/api/direct/peers')return {peerId:randomUUID(),peerEpoch:randomUUID(),grant:'a'.repeat(43),grantExpiresAt:Date.now()+60000,leaseExpiresAt:Date.now()+300000,answer:{type:'answer',sdp:'v=0\r\n'}};
  if(path.endsWith('/signal')){
   sent.push(body);
   if(sent.length===1){await Promise.resolve();if(hasLateCandidate)pc.onicecandidate({candidate:late});pc.iceGatheringState='complete';}
   return {candidates:[],complete:true};
  }
 }});
 const start=peer.start();void start.catch(()=>{});
 try{await vi.advanceTimersByTimeAsync(500);expect(sent.flatMap(batch=>batch.candidates)).toEqual(hasLateCandidate?[late]:[]);expect(sent.at(-1)?.complete).toBe(true);}
 finally{peer.close();await start.catch(()=>{});vi.unstubAllGlobals();vi.useRealTimers();}
});
