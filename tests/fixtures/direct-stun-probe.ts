import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import * as native from 'node-datachannel';
import {DirectWorkerPort} from '../../src/server/direct-worker-port.js';
import {DIRECT_CHANNELS,DIRECT_VERSION} from '../../src/shared/direct-protocol.js';
import {BUSINESS_CHANNELS,BUSINESS_VERSION} from '../../src/shared/direct-business-protocol.js';

// Neither documentation address answers STUN. Peer construction must still allow
// host candidates in either family, instead of rejecting the IPv6 URI as a port.
const version=process.argv[2] as typeof DIRECT_VERSION|typeof BUSINESS_VERSION;
assert.ok([DIRECT_VERSION,BUSINESS_VERSION].includes(version as any));
{
 const id=randomUUID();
 const port=new DirectWorkerPort({onFrame:()=>{},onState:()=>{},onExit:()=>{}});
 let pc:native.PeerConnection|undefined;
 // Keep native channel wrappers owned until explicit close, matching DirectWorker.
 const ownedChannels:native.DataChannel[]=[],failures:unknown[]=[];
 try{
  pc=new native.PeerConnection('stun-config-fixture',{iceServers:[],disableAutoNegotiation:true});
  const channels=version===DIRECT_VERSION?DIRECT_CHANNELS:BUSINESS_CHANNELS;
  for(const channel of Object.values(channels))ownedChannels.push(pc.createDataChannel(channel.label,{id:channel.id,negotiated:true,unordered:false,protocol:version}));
  const offer=new Promise<string>(resolve=>pc!.onLocalDescription(resolve));
  pc.setLocalDescription('offer');
  const answer=await port.open({peerId:id,offer:await offer,stunServers:['stun:[2001:db8::1]:3478','stun:192.0.2.1:3478'],...(version===BUSINESS_VERSION?{version,maxFrameBytes:4096}:{})});
  assert.ok(answer.answer.includes('m=application'));
  assert.ok(Array.isArray((await port.signal(id,[])).candidates));
 }catch(error){failures.push(error);}
 finally{
  for(const channel of ownedChannels)try{channel.close();}catch(error){failures.push(error);}
  try{pc?.close();}catch(error){failures.push(error);}
  try{await port.close();}catch(error){failures.push(error);}
  try{native.cleanup();}catch(error){failures.push(error);}
 }
 if(failures.length)throw failures[0];
}
