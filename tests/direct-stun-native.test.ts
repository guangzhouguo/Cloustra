import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import * as native from 'node-datachannel';
import {DirectWorkerPort} from '../src/server/direct-worker-port.js';
import {DIRECT_CHANNELS,DIRECT_VERSION} from '../src/shared/direct-protocol.js';
import {BUSINESS_CHANNELS,BUSINESS_VERSION} from '../src/shared/direct-business-protocol.js';

// Neither documentation address answers STUN. Peer construction must still allow
// host candidates in either family, instead of rejecting the IPv6 URI as a port.
it.each([DIRECT_VERSION,BUSINESS_VERSION])('native %s accepts a validated IPv6 STUN URI beside IPv4',async version=>{
 const id=randomUUID();
 const port=new DirectWorkerPort({onFrame:()=>{},onState:()=>{},onExit:()=>{}});
 const pc=new native.PeerConnection('stun-config-fixture',{iceServers:[],disableAutoNegotiation:true});
 const channels=version===DIRECT_VERSION?DIRECT_CHANNELS:BUSINESS_CHANNELS;
 for(const channel of Object.values(channels))pc.createDataChannel(channel.label,{id:channel.id,negotiated:true,unordered:false,protocol:version});
 const offer=new Promise<string>(resolve=>pc.onLocalDescription(resolve));
 try{
  pc.setLocalDescription('offer');
  const answer=await port.open({peerId:id,offer:await offer,stunServers:['stun:[2001:db8::1]:3478','stun:192.0.2.1:3478'],...(version===BUSINESS_VERSION?{version,maxFrameBytes:4096}:{})});
  expect(answer.answer).toContain('m=application');
  expect((await port.signal(id,[])).candidates).toEqual(expect.any(Array));
 }finally{pc.close();await port.close();native.cleanup();}
},8000);
