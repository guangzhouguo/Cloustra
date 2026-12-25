import {randomBytes} from 'node:crypto';
import {parseServer, validateConfig, verifyEvidence, type ProbeConfig, type ProbeResult} from './turn-probe.js';
import type {Browser, BrowserServer} from 'playwright-core';
import type {DataChannel, PeerConnection} from 'node-datachannel';

interface BrowserState {
 pc:RTCPeerConnection;channel:RTCDataChannel;echoes:string[];invalid:boolean;
}
declare global {interface Window {turnProbe:BrowserState}}

let browser:Browser|undefined,browserServer:BrowserServer|undefined,pc:PeerConnection|undefined,channel:DataChannel|undefined;
let native:typeof import('node-datachannel')|undefined;
let stopped=false;
let stop:()=>void;
const interrupted=new Promise<never>((_resolve,reject)=>{stop=()=>{stopped=true;reject(new Error('STOPPED'));};});
// A handler is installed before importing native code or starting Chrome.
process.once('SIGTERM',()=>stop());
process.once('SIGINT',()=>stop());
const active=()=>{if(stopped)throw new Error('STOPPED');};

async function cleanup(){
 stopped=true;
 try{channel?.close();}catch{}
 try{pc?.close();}catch{}
 try{await browser?.close();}catch{}
 try{await browserServer?.close();}catch{}
 try{native?.cleanup();}catch{}
}

async function probe(payload:{config:ProbeConfig;url:string}):Promise<ProbeResult>{
 const config=validateConfig(payload.config);
 const server=config.iceServers.find(server=>server.urls.includes(payload.url));
 if(!server)throw new Error('PROBE_FAILED');
 const target=parseServer(payload.url,'turn');
 const nonces=Array.from({length:3},()=>randomBytes(32).toString('hex'));
 native=await import('node-datachannel');active();
 native.initLogger('Fatal',()=>{});
 const {chromium}=await import('playwright-core');active();
 const serverProcess=await chromium.launchServer({channel:'chrome',headless:true,timeout:0,host:'127.0.0.1'}).then(async value=>{
  if(stopped){await value.close();throw new Error('STOPPED');}return value;
 });browserServer=serverProcess;active();
 process.send!({type:'owned-browser',pid:serverProcess.process().pid});
 const launched=await chromium.connect(serverProcess.wsEndpoint(),{timeout:0});browser=launched;active();
 const page=await launched.newPage();active();
 pc=new native.PeerConnection('isolated-turn-echo',{
  iceServers:config.stunServers.map(url=>{const {hostname,port}=parseServer(url,'stun');return {hostname,port};}),
  maxMessageSize:1024,disableAutoNegotiation:true,enableIceTcp:false,
 });
 channel=pc.createDataChannel('isolated-echo',{id:0,negotiated:true,unordered:false,protocol:'butler-probe-v1'});
 const nativeEchoes:string[]=[];let invalid=false;
 pc.onDataChannel(extra=>{invalid=true;try{extra.close();}catch{};try{pc?.close();}catch{}});
 channel.onMessage(message=>{
  if(stopped)return;
  if(typeof message!=='string'||message.length!==64||!nonces.includes(message)||nativeEchoes.includes(message)||nativeEchoes.length>=3){invalid=true;try{pc?.close();}catch{};return;}
  nativeEchoes.push(message);if(!channel?.sendMessage(message))invalid=true;
 });
 const gathered=new Promise<void>(resolve=>pc!.onGatheringStateChange(state=>{if(state==='complete')resolve();}));
 const offer=await page.evaluate(async({server,nonces})=>{
  const pc=new RTCPeerConnection({iceServers:[server],iceTransportPolicy:'relay'});
  const channel=pc.createDataChannel('isolated-echo',{id:0,negotiated:true,ordered:true,protocol:'butler-probe-v1'});
  const state:BrowserState=window.turnProbe={pc,channel,echoes:[],invalid:false};
  channel.onopen=()=>{for(const nonce of nonces)channel.send(nonce);};
  channel.onmessage=event=>{
   if(typeof event.data!=='string'||event.data.length!==64||!nonces.includes(event.data)||state.echoes.includes(event.data)||state.echoes.length>=3){state.invalid=true;return;}
   state.echoes.push(event.data);
  };
  const gathered=new Promise<void>(resolve=>pc.onicegatheringstatechange=()=>{if(pc.iceGatheringState==='complete')resolve();});
  await pc.setLocalDescription(await pc.createOffer());
  if(pc.iceGatheringState!=='complete')await gathered;
  return pc.localDescription!.sdp;
 },{server:{...server,urls:[payload.url]},nonces});active();
 pc.setRemoteDescription(offer,'offer');pc.setLocalDescription('answer');
 // Full gathered answer includes the public STUN candidate immediately. Sending
 // private candidates first can exhaust ICE against TURN's private-peer denial.
 if(pc.gatheringState()!=='complete')await gathered;
 active();const answer=pc.localDescription();if(!answer)throw new Error('PROBE_FAILED');
 await page.evaluate(sdp=>window.turnProbe.pc.setRemoteDescription({type:'answer',sdp}),answer.sdp);active();
 await page.waitForFunction(()=>window.turnProbe.invalid||window.turnProbe.echoes.length===3,undefined,{timeout:0});active();
 const proof=await page.evaluate(async()=>{
  const state=window.turnProbe;if(state.invalid)throw new Error('PROBE_FAILED');
  const stats=await state.pc.getStats();let selected:RTCStats|undefined;
  stats.forEach(stat=>{if(stat.type==='transport'&&stat.selectedCandidatePairId)selected=stats.get(stat.selectedCandidatePairId);});
  const pair=selected as RTCIceCandidatePairStats|undefined;
  const candidate=pair&&stats.get(pair.localCandidateId);
  return {echoes:state.echoes,browser:{type:String(candidate?.candidateType??''),address:String(candidate?.address??candidate?.ip??''),port:Number(candidate?.port),relayProtocol:String(candidate?.relayProtocol??'')}};
 });active();
 if(invalid)throw new Error('PROBE_FAILED');
 const selected=pc.getSelectedCandidatePair();if(!selected)throw new Error('PROBE_FAILED');
 const path=verifyEvidence(nonces,{...proof,nativeEchoes,native:{type:selected.remote.type,address:selected.remote.address,port:selected.remote.port}});
 if(path.relayProtocol!==target.protocol)throw new Error('PROBE_FAILED');
 return {outcome:'verified',echoes:3,path};
}

process.once('message',async payload=>{
 let result:ProbeResult|undefined;
 try{result=await Promise.race([probe(payload as Parameters<typeof probe>[0]),interrupted]);}catch{}
 finally{await cleanup();}
 if(result&&!process.connected)process.exit(1);
 if(result){process.send!(result,()=>{process.disconnect?.();process.exit(0);});}
 else{if(process.connected)process.disconnect?.();process.exit(1);}
});
