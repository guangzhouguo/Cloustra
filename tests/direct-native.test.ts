import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import {createSocket} from 'node:dgram';
import {BUSINESS_CHANNELS,BUSINESS_VERSION} from '../src/shared/direct-business-protocol.js';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import * as native from 'node-datachannel';
import { DirectWorkerPort } from '../src/server/direct-worker-port.js';
import { DIRECT_CHANNELS, DIRECT_VERSION, encodeDirectControl, type DirectCandidate, type DirectStateDetails } from '../src/shared/direct-protocol.js';
import { encodeDirectPayload, DirectFrameAssembler } from '../src/shared/direct-frames.js';
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(test:()=>boolean){const end=Date.now()+8000;while(!test()){if(Date.now()>end)throw Error('native pair timeout');await sleep(10);}}
it('expires verbose observation through the actual native logger API',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'direct-logger-')),trace=join(dir,'levels.jsonl'),proxy=join(dir,'native.mjs'),loader=join(dir,'loader.mjs');
 const nativeUrl=import.meta.resolve('node-datachannel');
 writeFileSync(proxy,`import * as real from ${JSON.stringify(nativeUrl)};export * from ${JSON.stringify(nativeUrl)};import {appendFileSync} from 'node:fs';export function initLogger(...args){real.initLogger(...args);appendFileSync(${JSON.stringify(trace)},JSON.stringify(args[0])+'\\n');}`);
 writeFileSync(loader,`import {registerHooks} from 'node:module';registerHooks({resolve(s,c,next){if(s==='node-datachannel')return {url:${JSON.stringify(pathToFileURL(proxy).href)},shortCircuit:true};return next(s,c);}});`);
 const child=fork(new URL('../src/server/direct-worker.ts',import.meta.url),['--direct-worker'],{execArgv:['--import','tsx','--import',pathToFileURL(loader).href],env:{PATH:'/usr/bin:/bin',LANG:'C',MAC_BUTLER_ICE_OBSERVE_UNTIL:String(Date.now()+2000)},stdio:['ignore','ignore','ignore','ipc']});
 try{
  const end=Date.now()+4000;while((!existsSync(trace)||!readFileSync(trace,'utf8').includes('Fatal'))&&Date.now()<end)await sleep(25);
  expect(existsSync(trace)).toBe(true);
  expect(readFileSync(trace,'utf8').trim().split('\n').map(line=>JSON.parse(line))).toEqual(['Verbose','Fatal']);
 }finally{if(child.exitCode===null&&child.signalCode===null){const ended=new Promise(resolve=>child.once('exit',resolve));child.kill('SIGTERM');await ended;}rmSync(dir,{recursive:true,force:true});}
},6000);
it('native handshake observation reports actual outgoing STUN and cannot interrupt negotiation',async()=>{
 const stun=createSocket('udp4');await new Promise<void>(resolve=>stun.bind(0,'127.0.0.1',resolve));
 let datagrams=0;stun.on('message',()=>datagrams++);
 const samples:any[]=[];let exited=false;
 const port=new DirectWorkerPort({onFrame:()=>{},onState:()=>{},onExit:()=>{exited=true;},onIceObservation:sample=>{samples.push(sample);throw Error('consumer unavailable');}},{observeUntil:Date.now()+5000});
 const pc=new native.PeerConnection('observed-stun-fixture',{iceServers:[],disableAutoNegotiation:true});
 const channel=pc.createDataChannel('control',{id:0,negotiated:true});
 try{
  const offer=new Promise<string>(resolve=>pc.onLocalDescription(resolve));pc.setLocalDescription('offer');
  const answer=await port.open({peerId:randomUUID(),offer:await offer,stunServers:[`stun:127.0.0.1:${stun.address().port}`]});
  expect(answer.answer).toContain('v=0');
  await waitFor(()=>samples.some(s=>s.counters.checksSent>0));
  expect(datagrams).toBeGreaterThan(0);expect(exited).toBe(false);expect(samples.some(s=>s.activePeers===1)).toBe(true);
  expect(channel.isOpen()).toBe(false);
 }finally{pc.close();await port.close();stun.close();native.cleanup();}
},10000);
it.each([DIRECT_VERSION,BUSINESS_VERSION])('native %s keeps negotiating while STUN gathering is in progress',async version=>{
 const stun=createSocket('udp4');await new Promise<void>(resolve=>stun.bind(0,'127.0.0.1',resolve));
 const portNumber=stun.address().port,states:DirectStateDetails[]=[];let exited=false;
 const port=new DirectWorkerPort({onFrame:()=>{},onState:(_id,_state,details)=>{if(details)states.push(details);},onExit:()=>{exited=true;}});
 const pc=new native.PeerConnection('pending-stun-fixture',{iceServers:[],maxMessageSize:16384,disableAutoNegotiation:true});
 const config=version===BUSINESS_VERSION?BUSINESS_CHANNELS:DIRECT_CHANNELS;
 const channels=Object.values(config).map(c=>pc.createDataChannel(c.label,{id:c.id,negotiated:true,protocol:version}));
 try{
  const offer=new Promise<string>(resolve=>pc.onLocalDescription(resolve));pc.setLocalDescription('offer');
  const answer=await port.open({peerId:randomUUID(),offer:await offer,stunServers:[`stun:127.0.0.1:${portNumber}`],...(version===BUSINESS_VERSION?{version,maxFrameBytes:16384}:{})});
  expect(answer.answer).toContain('v=0');expect(exited).toBe(false);expect(states.some(s=>s.gatheringState==='gathering')).toBe(true);expect(channels).toHaveLength(version===BUSINESS_VERSION?3:2);
 }finally{pc.close();await port.close();stun.close();native.cleanup();}
},8000);
it.each(['extra-channel','invalid-frame'] as const)('native worker negotiates channels, echoes multiframe UTF8, reports types and rejects %s',async(failure)=>{
 const peerId=randomUUID(),epoch=randomUUID(),callId=randomUUID(),received:string[]=[];const states:DirectStateDetails[]=[];const assembly=new DirectFrameAssembler(['response']);let result:unknown;let invalidClosed=false;
 const port=new DirectWorkerPort({onFrame:(peer,channel,frame)=>{received.push(channel);void port.send(peer,channel,frame).catch(()=>{});},onState:(_peer,state,details)=>{if(details)states.push(details);if(state==='closed')invalidClosed=true;},onExit:()=>{}});
 const pc=new native.PeerConnection('direct-native-fixture',{iceServers:[],maxMessageSize:16384,disableAutoNegotiation:true});const channels=Object.fromEntries(Object.entries(DIRECT_CHANNELS).map(([name,config])=>[name,pc.createDataChannel(config.label,{id:config.id,negotiated:true,unordered:false,protocol:DIRECT_VERSION})]));
 const candidates:DirectCandidate[]=[];pc.onLocalCandidate((candidate,sdpMid)=>candidates.push({candidate:candidate.replace(/^a=/,''),sdpMid}));
 const offer=new Promise<string>(resolve=>pc.onLocalDescription(sdp=>resolve(sdp)));
 let pongs=0;channels.control.onMessage(()=>{pongs++;});channels.data.onMessage(frame=>{result=assembly.accept(String(frame))??result;});
 try {
  pc.setLocalDescription('offer');const sdp=await offer;const answer=await port.open({peerId,offer:sdp,stunServers:[]});pc.setRemoteDescription(answer.answer,'answer');
  const end=Date.now()+8000;while(!channels.control.isOpen()||!channels.data.isOpen()||!states.some(s=>s.controlOpen&&s.dataOpen)){
   if(Date.now()>end)throw Error('native negotiation timeout');const reply=await port.signal(peerId,candidates.splice(0));for(const candidate of reply.candidates)pc.addRemoteCandidate(candidate.candidate,candidate.sdpMid);await sleep(20);
  }
  for(let i=0;i<3;i++)channels.control.sendMessage(encodeDirectControl({type:'ping',peerEpoch:epoch,nonce:randomUUID()}));
  const payload={text:'你好🙂'.repeat(6000)};const frames=encodeDirectPayload('response',callId,payload);for(const frame of frames)channels.data.sendMessage(frame);
  await waitFor(()=>!!result&&pongs===3);expect(result).toEqual({kind:'response',callId,payload});expect(received.filter(v=>v==='data').length).toBeGreaterThan(3);expect(states.some(s=>s.localCandidateType==='host'&&s.remoteCandidateType==='host')).toBe(true);expect(states.some(s=>['connected','completed'].includes((s as {iceState?:string}).iceState??''))).toBe(true);for(const state of states)expect(Object.keys(state).every(k=>['controlOpen','dataOpen','localCandidateType','remoteCandidateType','reason','iceState','gatheringState'].includes(k))).toBe(true);
  if(failure==='extra-channel'){const extra=pc.createDataChannel('unexpected',{protocol:DIRECT_VERSION});await waitFor(()=>invalidClosed);expect(extra.isOpen()).toBe(false);}else{channels.control.sendMessage('{invalid');await waitFor(()=>invalidClosed);}
 } finally {pc.close();await port.close();native.cleanup();}
},15000);

it('native loading failure exits only the child and malformed IPC shuts down cleanly',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'direct-loader-'));
 const loader=join(dir,'deny-native.mjs');writeFileSync(loader,"import {registerHooks} from 'node:module';registerHooks({resolve(specifier,context,next){if(specifier==='node-datachannel')throw Error('fixture native unavailable');return next(specifier,context);}});");
 const worker=new URL('../src/server/direct-worker.ts',import.meta.url);
 try {
  for(const missing of [true,false]){
   const child=fork(worker,['--direct-worker'],{execArgv:['--import','tsx',...(missing?['--import',pathToFileURL(loader).href]:[])],env:{PATH:'/usr/bin:/bin',LANG:'C'},stdio:['ignore','ignore','ignore','ipc']});
   const code=await new Promise<number|null>((resolve,reject)=>{const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('child failed to exit'));},3000);child.on('exit',code=>{clearTimeout(timer);resolve(code);});child.on('error',reject);if(!missing)child.send({type:'proxy',url:'/api/settings'});});
   expect(code).toBe(missing?1:0);
  }
 }finally{rmSync(dir,{recursive:true,force:true});}
},8000);
