import {AsyncWorkQueue} from '../shared/async-work-queue';
import {encodeOwnedBrowserPacket,decodeOwnedBrowserPacket} from '../shared/direct-browser-stream';
import type {BrowserDataSocket} from './remote-transport-types';
import {DirectDisconnectGrace} from '../shared/direct-lifecycle';
import {DirectSetupDeadline,DirectCandidatePump} from './direct-setup';
import {readPaged} from './paged-read';
import {VERIFICATION_JPEG_LIMIT,encodeVerificationPacket,decodeVerificationPacket} from '../shared/direct-verification';
import type {VerificationSocket} from './remote-transport-types';
import {directCreatedPeerSchema,directSignalSchema,directCandidateSchema,directStunServersSchema,type DirectCandidate} from '../shared/direct-protocol';
import {BUSINESS_VERSION,BUSINESS_CHANNELS,BUSINESS_LIMITS,businessCapabilitiesSchema,businessControlSchema,businessCommandSchema,businessResponseSchema,businessEventSchema,encodeBusinessControl,parseBusinessFrame,type BusinessChannel,type BusinessFrame,type BusinessControl,type BusinessCommand,type BusinessCapabilities} from '../shared/direct-business-protocol';
import {BinaryAssembler,BusinessSendQueue,splitBinary,decodeBinaryFrame,StreamCredit} from '../shared/direct-binary-frames';
import {DirectBufferBudget} from '../shared/direct-frames';
import {validateRemoteCall,remoteContract} from '../shared/remote/registry';
import type {RemoteCall,RemoteJsonResult} from '../shared/remote/contracts';
import type {TransferBlock} from '../shared/remote/transfers';
import {DirectUnavailableError} from './direct-controller';
interface Options {accountAuthorization?:boolean;nativeNetwork?:boolean;onNativePacket?(bytes:Uint8Array):void;signal(path:string,method:string,body?:unknown):Promise<unknown>;onFailure(error:Error):void;onAvailability?(available:boolean):void;onEvent(event:unknown):void}
interface Pending {browserFrame?:boolean;resolve(value:RemoteJsonResult):void;reject(error:Error):void;cleanup():void;requestStreamId?:number;uploadStreamId?:number;downloadStreamId?:number;expected?:{id:string;index:number;maxBytes?:number};block?:TransferBlock;result?:RemoteJsonResult;blockResolve?:(block:TransferBlock)=>void}
interface CancelledControl {expires:number;upload?:StreamCredit;download?:{id:string;index:number}}
interface Stream {credit:StreamCredit;resolve?:()=>void;reject?:(error:Error)=>void}
const notDispatched=(status=429)=>Object.assign(Error('直连请求尚未发送，请稍后重试。'),{status,notDispatched:true});
const unknownResult=()=>Error('直连响应未确认，请核对原操作；不会自动重发。');
/** The peer never selects a fallback transport. Call ownership belongs to the caller. */
export class NativeDirectBusinessPeer {
 private pc?:RTCPeerConnection;private channels=new Map<BusinessChannel,RTCDataChannel>();private queues=new Map<BusinessChannel,BusinessSendQueue>();
 private downloadQueue=new AsyncWorkQueue(2);
 private budget=new DirectBufferBudget();private incoming=new BinaryAssembler(this.budget);private bulk=new BinaryAssembler(this.budget,2,1048576);
 private nativeIncoming=new BinaryAssembler(this.budget,4,16389);private nativeWork=Promise.resolve();
 private browserFrames=new BinaryAssembler(this.budget,2,256*1024);
 private verificationIncoming=new BinaryAssembler(this.budget,1,16384);
 private verificationBulk=new BinaryAssembler(this.budget,2,VERIFICATION_JPEG_LIMIT);
 private verificationFrames=new Map<number,{owner:string;frame:Record<string,unknown>;size:number;received:number;credited:number}>();
 private browserIncoming=new BinaryAssembler(this.budget,2,32768);private browserBulk=new BinaryAssembler(this.budget,2,32768);private browser?:{owner:string;socket:BrowserDataSocket;finish(code:number):void};
 private verification?:{owner:string;socket:VerificationSocket;finish(code:number):void};
 private waiting=new Map<string,{start():void;cancel(error:Error):void}>();
 private pending=new Map<string,Pending>();private controls=new Map<string,{resolve(value:BusinessControl):void;reject(error:Error):void;timer:ReturnType<typeof setTimeout>}>();
 private uploads=new Map<number,Stream>();private downloads=new Map<number,Extract<BusinessControl,{type:'stream-open'}>&{credited?:number}>();
 private cancelledControls=new Map<string,CancelledControl>();
 private requestWork=Promise.resolve();private nextStream=1;private maxFrameBytes=16384;private peerId='';private epoch='';private grant='';private lease=0;private rangeOffered=false;private uploadRangeOffered=false;private directoryEvents=false;
 private disconnect=new DirectDisconnectGrace(()=>this.fail(unknownResult()),available=>{if(available&&this.authorized&&!this.healthy())return;this.options.onAvailability?.(available);if(available){this.bootstrap();this.admitWaiting();}});
 private closed=false;private authorized=false;private ready=false;private readProof=false;private bootstrapPending=false;private firstPong?:number;private lastPong=0;private pongCount=0;private probes=new Map<string,number>();
 private candidates:DirectCandidate[]=[];private localCount=0;private remoteCount=0;private timers=new Set<ReturnType<typeof setTimeout>>();private setup?:DirectSetupDeadline;
 private candidatePump=new DirectCandidatePump(()=>this.signalLoop(),()=>this.fail(Error('直连信令中断。')));
 private resolveStart?:()=>void;private rejectStart?:(error:Error)=>void;
 capabilities?:BusinessCapabilities;stats:{localCandidateType?:string;remoteCandidateType?:string}={};
 constructor(private options:Options){}
 private later(fn:()=>void,ms:number){const timer=setTimeout(()=>{this.timers.delete(timer);if(!this.closed)fn();},ms);this.timers.add(timer);return timer;}
 async start():Promise<void>{
  const proof=new Promise<void>((resolve,reject)=>{this.resolveStart=resolve;this.rejectStart=reject;});void proof.catch(()=>{});this.setup=new DirectSetupDeadline(error=>this.fail(error));
  void(async()=>{try{
   const raw=await this.options.signal('/api/direct/capabilities','GET') as {enabled?:boolean;business?:unknown;directoryEvents?:boolean;stunServers?:unknown;downloadRanges?:boolean;uploadRanges?:boolean};if(this.closed)return;
   const capabilities=businessCapabilitiesSchema.safeParse(raw?.business);if(!raw?.enabled||!capabilities.success||!capabilities.data.json)throw new DirectUnavailableError('当前主机暂不支持业务直连，请手动切换云端。');this.capabilities=capabilities.data;this.directoryEvents=raw.directoryEvents===true;this.rangeOffered=raw.downloadRanges===true;this.uploadRangeOffered=raw.uploadRanges===true;
   this.setup?.enter('signaling');
   if(typeof RTCPeerConnection==='undefined')throw new DirectUnavailableError('此浏览器不支持直连。');
   const pc=new RTCPeerConnection({iceServers:directStunServersSchema.parse(raw.stunServers).map(urls=>({urls})),iceTransportPolicy:'all'});this.pc=pc;
   pc.onconnectionstatechange=()=>{if(['closed','failed'].includes(pc.connectionState))this.fail(unknownResult());else this.disconnect.update(pc.connectionState);};pc.ondatachannel=e=>{e.channel.close();this.fail(new DirectUnavailableError('直连通道无效。'));};
   pc.onicecandidate=e=>{if(this.closed)return;if(!e.candidate){this.candidatePump.wake();return;}try{if(++this.localCount>64)throw Error();this.candidates.push(directCandidateSchema.parse({candidate:e.candidate.candidate,sdpMid:e.candidate.sdpMid}));this.candidatePump.wake();}catch{this.fail(new DirectUnavailableError('直连候选超出限制。'));}};
   pc.onicegatheringstatechange=()=>this.candidatePump.wake();
   for(const name of Object.keys(BUSINESS_CHANNELS) as BusinessChannel[])this.channel(name);
   const offer=await pc.createOffer();if(this.closed)return;await pc.setLocalDescription(offer);if(this.closed)return;const created=directCreatedPeerSchema.parse(await this.options.signal('/api/direct/peers','POST',{version:BUSINESS_VERSION,maxFrameBytes:this.maxFrameBytes,offer:{type:'offer',sdp:pc.localDescription!.sdp}}));
   if(this.closed){void this.options.signal(`/api/direct/peers/${created.peerId}`,'DELETE').catch(()=>{});return;}
   this.peerId=created.peerId;this.epoch=created.peerEpoch;this.grant=created.grant;this.lease=created.leaseExpiresAt;if(Date.now()>=created.grantExpiresAt)throw Error('授权已过期。');
   await pc.setRemoteDescription(created.answer);if(this.closed)return;this.maxFrameBytes=Math.min(this.maxFrameBytes,pc.sctp?.maxMessageSize||16384);if(this.maxFrameBytes<1024)throw Error('通道帧上限过小。');this.setup?.enter('channels');this.candidatePump.start();this.maybeAuthorize();
  }catch(e){this.fail(e instanceof Error?e:unknownResult());}})();return proof;
 }
 private channel(name:BusinessChannel){const config=BUSINESS_CHANNELS[name],channel=this.pc!.createDataChannel(config.label,{id:config.id,negotiated:true,ordered:true,protocol:BUSINESS_VERSION});channel.binaryType='arraybuffer';channel.bufferedAmountLowThreshold=name==='bulk'?262144:name==='interaction'?65536:16384;
  const queue=new BusinessSendQueue(name,{bufferedAmount:()=>channel.bufferedAmount,send:frame=>{if(channel.readyState!=='open')throw Error('closed');parseBusinessFrame(name,frame,this.maxFrameBytes);if(typeof frame==='string')channel.send(frame);else channel.send(new Uint8Array(frame));}},this.budget);this.channels.set(name,channel);this.queues.set(name,queue);
  channel.onopen=()=>this.maybeAuthorize();channel.onclose=channel.onerror=()=>this.fail(unknownResult());channel.onbufferedamountlow=()=>queue.flush();channel.onmessage=e=>{if(this.closed)return;try{const frame=typeof e.data==='string'?e.data:e.data instanceof ArrayBuffer?new Uint8Array(e.data):null;if(!frame)throw Error();parseBusinessFrame(name,frame,this.maxFrameBytes);if(name==='control')this.onControl(frame as string);else if(name==='interaction')this.onInteraction(frame as Uint8Array);else this.onBulk(frame as Uint8Array);}catch{this.fail(new DirectUnavailableError('直连响应无效。'));}};
 }
 private maybeAuthorize(){if(this.closed||!this.grant||![...this.channels.values()].every(c=>c.readyState==='open'))return;this.setup?.enter('proof');const grant=this.grant;this.grant='';void this.control({type:'authorize',grant,...(this.directoryEvents?{directoryEvents:true}:{}),maxFrameBytes:this.maxFrameBytes,...(this.options.nativeNetwork?{nativeNetwork:true}:{}),...(this.rangeOffered?{downloadRanges:true}:{}),...(this.uploadRangeOffered?{uploadRanges:true}:{})}).catch(()=>{});}
 private async control(value:Record<string,unknown>){if(this.closed)throw unknownResult();try{await this.queues.get('control')!.enqueue(encodeBusinessControl({...value,version:BUSINESS_VERSION,peerEpoch:this.epoch} as BusinessControl,this.maxFrameBytes));}catch(e){this.fail(unknownResult());throw e;}}
 private async signalLoop(){
  const outgoing={candidates:this.candidates.splice(0),complete:this.pc?.iceGatheringState==='complete'};
  const signal=directSignalSchema.parse(await this.options.signal(`/api/direct/peers/${this.peerId}/signal`,'POST',outgoing));if(this.closed)return false;
  for(const candidate of signal.candidates){if(this.closed)return false;if(++this.remoteCount>64)throw Error();await this.pc!.addIceCandidate(candidate);}
  return !signal.complete||!outgoing.complete||this.candidates.length>0;
 }
 private onControl(raw:string){const c=businessControlSchema.parse(JSON.parse(raw));if(c.peerEpoch!==this.epoch)throw Error();
  if(c.type==='authorized'){if(this.authorized||this.options.nativeNetwork&&!c.capabilities.nativeNetwork)throw Error('主机尚未启用原生浏览器直连');this.authorized=true;this.lease=c.leaseExpiresAt;this.maxFrameBytes=Math.min(this.maxFrameBytes,c.maxFrameBytes);this.capabilities=c.capabilities;this.lastPong=Date.now();this.ping();this.health();this.scheduleRenew();this.bootstrapPending=true;this.bootstrap();return;}
  if(!this.authorized)throw Error();
  if(c.type==='ping'){void this.control({type:'pong',nonce:c.nonce}).catch(()=>{});return;}
  if(c.type==='pong'){if(!this.probes.delete(c.nonce))throw Error();this.lastPong=Date.now();this.firstPong??=this.lastPong;this.pongCount++;if(this.pongCount===1)this.later(()=>this.ping(),1000);this.checkReady();return;}
  if(c.type==='renewed'||c.type==='access-state'||c.type==='logged-out'){
   const pending=this.controls.get(c.id);if(!pending)throw Error();this.controls.delete(c.id);clearTimeout(pending.timer);this.timers.delete(pending.timer);if(c.type==='renewed')this.lease=c.leaseExpiresAt;
   if(c.type==='logged-out'){void this.control({type:'logout-ack',id:c.id}).then(()=>{pending.resolve(c);this.close();},pending.reject);return;}pending.resolve(c);return;
  }
  if(c.type==='credit'){const cancelled=this.takeCancelled(`upload:${c.streamId}`,true);if(cancelled?.upload){cancelled.upload.grant(c.offset,c.bytes);return;}const stream=this.uploads.get(c.streamId);if(!stream)throw Error();stream.credit.grant(c.offset,c.bytes);stream.resolve?.();stream.resolve=undefined;stream.reject=undefined;return;}
  if(c.type==='stream-open'){
   const cancelled=this.takeCancelled(`download:${c.callId}`);
   if(cancelled?.download){
    if(cancelled.download.id!==c.id||cancelled.download.index!==c.index)throw Error();
    this.bulk.drain(c.streamId,'stream',c.size);void this.control({type:'cancel',callId:c.callId,downloadStreamId:c.streamId}).catch(()=>{});return;
   }
   const pending=this.pending.get(c.callId);if(!pending?.expected||pending.expected.id!==c.id||pending.expected.index!==c.index||c.size>(pending.expected.maxBytes??65536)||this.downloads.size>=2||this.downloads.has(c.streamId))throw Error();
   pending.downloadStreamId=c.streamId;this.downloads.set(c.streamId,c);void this.control({type:'credit',streamId:c.streamId,offset:0,bytes:262144}).catch(()=>{});return;
  }
  throw Error();
 }
 // Authorization can arrive during grace; defer this one proof without restarting setup.
 private bootstrap(){if(!this.bootstrapPending||this.closed||this.disconnect.suspended)return;this.bootstrapPending=false;void readPaged('/api/bootstrap',async path=>{const result=await this.call({kind:'call',call:{operation:'core.bootstrap',params:{},query:path.includes('?')?{pages:'true'}:{}}});if(result.status===400&&(result.body as {error?:string})?.error==='请求参数不正确。')throw Object.assign(Error('请求参数不正确。'),{status:400});return result;}).then(result=>{if(result.status>=200&&result.status<300){this.readProof=true;this.checkReady();}else this.fail(unknownResult());},()=>{});}
 private ping(){if(this.closed)return;const nonce=crypto.randomUUID();this.probes.set(nonce,Date.now());void this.control({type:'ping',nonce}).catch(()=>{});}
 private healthy(){if(Date.now()>=this.lease){this.fail(new DirectUnavailableError('直连授权已过期，请重新连接。'));return false;}if(Date.now()-this.lastPong>=15000||[...this.probes.values()].some(v=>Date.now()-v>=15000)){this.fail(unknownResult());return false;}return true;}
 private health(){this.later(()=>{if(!this.healthy())return;this.ping();for(const queue of this.queues.values())queue.flush();this.health();},5000);}
 private scheduleRenew(){this.later(()=>{void this.renewLease().then(()=>this.scheduleRenew(),()=>this.fail(unknownResult()));},120000);}
 private checkReady(){if(this.ready||this.closed||!this.readProof||this.pongCount<2||this.lastPong-this.firstPong!<1000)return;void this.pc!.getStats().then(report=>{if(this.closed||this.ready)return;let pair:any;report.forEach(s=>{if(s.type==='transport'&&s.selectedCandidatePairId)pair=report.get(s.selectedCandidatePairId);});if(!pair)report.forEach(s=>{if(s.type==='candidate-pair'&&s.nominated&&s.state==='succeeded')pair=s;});const local=pair&&report.get(pair.localCandidateId)?.candidateType,remote=pair&&report.get(pair.remoteCandidateId)?.candidateType;if(!['host','srflx','prflx'].includes(local)||!['host','srflx','prflx'].includes(remote))throw Error();this.stats={localCandidateType:local,remoteCandidateType:remote};this.ready=true;this.setup?.close();this.resolveStart?.();this.resolveStart=this.rejectStart=undefined;}).catch(()=>this.fail(new DirectUnavailableError('未验证到直连路径。')));}
 private controlCall(type:'renew'|'access'|'logout'):Promise<BusinessControl>{if(this.disconnect.suspended&&type!=='renew')return Promise.reject(notDispatched(503));if(!this.authorized||this.closed||this.controls.size>=8)return Promise.reject(unknownResult());const id=crypto.randomUUID();return new Promise((resolve,reject)=>{const timer=this.later(()=>this.fail(unknownResult()),12000);this.controls.set(id,{resolve,reject,timer});void this.control({type,id}).catch(()=>{});});}
 async renewLease(){
  // Account ownership lives at the gateway. In-band peer renewal alone cannot
  // renew that authority; the host's expiring grant remains the final guard.
  if(this.options.accountAuthorization){const caps=await this.options.signal('/api/direct/capabilities','GET') as {enabled?:boolean};if(!caps?.enabled)throw new DirectUnavailableError('帐号直连授权已失效，请重新连接。');}
  const result=await this.controlCall('renew');if(result.type!=='renewed')throw Error();return {leaseExpiresAt:result.leaseExpiresAt};
 }
 async refreshAccess(){const result=await this.controlCall('access');if(result.type!=='access-state')throw Error();return {mode:result.mode,paired:result.paired,enabled:result.enabled};}
 async logout(){const result=await this.controlCall('logout');if(result.type!=='logged-out')throw Error();}
 private onInteraction(raw:Uint8Array){if(!this.authorized)throw Error();
  if(decodeBinaryFrame(raw,this.maxFrameBytes).kind==='browser'){this.receiveBrowser(raw,false);return;}
  if(decodeBinaryFrame(raw,this.maxFrameBytes).kind==='verification'){
   const packet=this.verificationIncoming.accept(raw,this.maxFrameBytes);if(!packet)return;const {owner,message}=decodeVerificationPacket(packet.bytes);if(message.type==='verification.frame-metadata'){
    const id=message.streamId,size=message.size,frame=message.frame;
    if(!Number.isSafeInteger(id)||Number(id)<1||!Number.isSafeInteger(size)||Number(size)<1||Number(size)>VERIFICATION_JPEG_LIMIT||!frame||typeof frame!=='object'||'image'in frame||this.verificationFrames.has(Number(id)))throw Error('verification-descriptor');
    if(this.verification?.owner!==owner){this.verificationBulk.drain(Number(id),'verification',Number(size));return;}
    if(this.verificationFrames.size>=2)throw Error('verification-descriptor');
    this.budget.reserve(Math.ceil(Number(size)/3)*4+65536);this.verificationFrames.set(Number(id),{owner,frame:frame as Record<string,unknown>,size:Number(size),received:0,credited:0});void this.control({type:'credit',streamId:id,offset:0,bytes:262144}).catch(()=>{});return;
   }
   const session=this.verification;if(!session||session.owner!==owner)return;
   if(message.type==='verification.closed'){session.finish(typeof message.code==='number'?message.code:1000);return;}
   session.socket.onmessage?.({data:JSON.stringify(message)});return;
  }
 const assembled=this.incoming.accept(raw,this.maxFrameBytes);if(!assembled)return;const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(assembled.bytes));if(value.type==='event'){const event=businessEventSchema.parse(value);if(event.peerEpoch!==this.epoch)throw Error();if(this.ready)this.options.onEvent(event.event);return;}const response=businessResponseSchema.parse(value);if(response.peerEpoch!==this.epoch)throw Error();const pending=this.pending.get(response.callId);if(!pending)return;if(pending.browserFrame)throw Error('browser-frame-lane');pending.result={status:response.status,body:response.body};this.settle(response.callId,pending);}
 private onBulk(raw:Uint8Array){
  const binary=decodeBinaryFrame(raw,this.maxFrameBytes);
  if(binary.kind==='network'){if(!this.authorized||!this.capabilities?.nativeNetwork||!this.options.onNativePacket)throw Error('Native network unavailable');const packet=this.nativeIncoming.accept(raw,this.maxFrameBytes);if(packet)this.options.onNativePacket(packet.bytes);return;}
  if(binary.kind==='browser'){this.receiveBrowser(raw,true);return;}
  if(binary.kind==='json'){
   const assembled=this.browserFrames.accept(raw,this.maxFrameBytes);if(!assembled)return;
   const response=businessResponseSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(assembled.bytes)));
   if(response.peerEpoch!==this.epoch)throw Error('browser-frame-epoch');
   const pending=this.pending.get(response.callId);if(!pending)return;
   if(!pending.browserFrame)throw Error('browser-frame-lane');
   pending.result={status:response.status,body:response.body};this.settle(response.callId,pending);return;
  }
  if(binary.kind==='verification'){
   if(this.verificationBulk.discardCancelled(raw,this.maxFrameBytes))return;
   const descriptor=this.verificationFrames.get(binary.streamId);if(!descriptor||binary.total!==descriptor.size||binary.offset!==descriptor.received)throw Error('verification-stream');descriptor.received+=binary.bytes.length;
   const completed=this.verificationBulk.accept(raw,this.maxFrameBytes);
   if(completed){
    this.verificationFrames.delete(binary.streamId);const conversion=Math.ceil(descriptor.size/3)*4+65536;
    try{const session=this.verification;if(!session||session.owner!==descriptor.owner)return;
     this.budget.reserve(completed.bytes.length);try{
      // Encode quartet-aligned chunks, avoiding a second full binary string and JSON copy.
      let image='';for(let i=0;i<completed.bytes.length;i+=12288)image+=btoa(String.fromCharCode(...completed.bytes.subarray(i,i+12288)));
      session.socket.onmessage?.({data:{type:'verification.frame',frame:{...descriptor.frame,image:'data:image/jpeg;base64,'+image}}});
     }finally{this.budget.release(completed.bytes.length);}
    }finally{this.budget.release(conversion);}
   }else if(descriptor.received-descriptor.credited>=131072){descriptor.credited=descriptor.received;void this.control({type:'credit',streamId:binary.streamId,offset:descriptor.received,bytes:262144}).catch(()=>{});}
   return;
  }
  if(this.bulk.discardCancelled(raw,this.maxFrameBytes))return;const f=decodeBinaryFrame(raw,this.maxFrameBytes),descriptor=this.downloads.get(f.streamId);if(!descriptor||descriptor.size!==f.total)throw Error();const assembled=this.bulk.accept(raw,this.maxFrameBytes);const received=f.offset+f.bytes.length;if((descriptor.credited??0)+262144<descriptor.size&&received-(descriptor.credited??0)>=131072){descriptor.credited=received;void this.control({type:'credit',streamId:f.streamId,offset:received,bytes:Math.min(262144,descriptor.size-received)}).catch(()=>{});}if(!assembled)return;const pending=this.pending.get(descriptor.callId);if(!pending)throw Error();pending.block={index:descriptor.index,offset:descriptor.index*65536,bytes:assembled.bytes,sha256:descriptor.sha256};this.downloads.delete(f.streamId);this.settle(descriptor.callId,pending);}
 private settle(id:string,pending:Pending){if(!pending.result||pending.expected&&!pending.block&&pending.result.status<400)return;this.pending.delete(id);pending.cleanup();if(pending.uploadStreamId)this.uploads.get(pending.uploadStreamId)?.resolve?.();if(pending.block&&pending.blockResolve)pending.blockResolve(pending.block);pending.resolve(pending.result);this.admitWaiting();}
 private receiveBrowser(raw:Uint8Array,bulk:boolean){
  const packet=(bulk?this.browserBulk:this.browserIncoming).accept(raw,this.maxFrameBytes);if(!packet)return;
  const {owner,bytes}=decodeOwnedBrowserPacket(packet.bytes),session=this.browser;if(!session||session.owner!==owner)return;
  // Close is a small transport control, not a document packet.
  if(bytes[0]===123){const value=JSON.parse(new TextDecoder().decode(bytes));if(value.type!=='browser.closed')throw Error('Browser close control');session.finish(value.code??1000);return;}
  session.socket.onmessage?.({data:bytes});
 }
 async sendNative(bytes:Uint8Array){
  if(!this.ready||this.closed||this.disconnect.suspended||!this.capabilities?.nativeNetwork||bytes.length<5||bytes.length>16389)throw Error('原生浏览器直连不可用');
  this.budget.reserve(bytes.length);
  const work=this.nativeWork.then(async()=>{try{const id=this.nextStream++;for(const frame of splitBinary('network',id,bytes,this.maxFrameBytes)){if(this.closed||this.disconnect.suspended)throw unknownResult();await this.queues.get('bulk')!.enqueue(frame);}}finally{this.budget.release(bytes.length);}});
  this.nativeWork=work.catch(()=>this.fail(unknownResult()));return work;
 }
 openBrowser(onClosed:()=>void):BrowserDataSocket {
  if(!this.ready||this.closed||this.disconnect.suspended||this.browser)throw Error('浏览器直连暂不可用。');
  const owner=crypto.randomUUID();let ended=false;
  const finish=(code:number)=>{if(ended)return;ended=true;socket.readyState=3;if(this.browser?.owner===owner)this.browser=undefined;onClosed();socket.onclose?.({code});};
  const socket:BrowserDataSocket={readyState:0,onopen:null,onmessage:null,onclose:null,onerror:null,
   send:value=>{if(ended||socket.readyState!==1)throw Error('Browser stream closed');void this.sendBrowser(owner,new TextEncoder().encode(value)).catch(()=>{socket.onerror?.();finish(1006);});},
   close:()=>{if(ended)return;void this.sendBrowser(owner,new TextEncoder().encode(JSON.stringify({type:'browser.close',subscriptionId:owner}))).catch(()=>{});finish(1000);},
  };
  this.browser={owner,socket,finish};queueMicrotask(()=>{if(!ended){socket.readyState=1;socket.onopen?.();}});return socket;
 }
 private sendBrowser(owner:string,raw:Uint8Array){
  if(this.closed||!this.authorized||this.disconnect.suspended)return Promise.reject(unknownResult());const bytes=encodeOwnedBrowserPacket(owner,raw);this.budget.reserve(bytes.length);
  const work=this.requestWork.then(async()=>{try{const streamId=this.nextStream++;for(const frame of splitBinary('browser',streamId,bytes,this.maxFrameBytes)){if(this.closed)throw unknownResult();await this.queues.get('interaction')!.enqueue(frame);}}finally{this.budget.release(bytes.length);}});this.requestWork=work.catch(()=>this.fail(unknownResult()));return work;
 }
 openVerification(onClosed:()=>void):VerificationSocket {
  if(!this.ready||this.closed||this.disconnect.suspended||!this.capabilities?.verification||this.verification)throw Error('此连接暂不支持验证画面。');
  const owner=crypto.randomUUID();let ended=false;
  const finish=(code:number)=>{if(ended)return;ended=true;socket.readyState=3;for(const [id,frame] of this.verificationFrames)if(frame.owner===owner){this.verificationBulk.drain(id,'verification',frame.size);this.budget.release(Math.ceil(frame.size/3)*4+65536);this.verificationFrames.delete(id);}if(this.verification?.owner===owner)this.verification=undefined;onClosed();socket.onclose?.({code});};
  const socket:VerificationSocket={readyState:0,onopen:null,onmessage:null,onclose:null,onerror:null,
   send:value=>{if(ended||socket.readyState!==1)throw Error('验证画面已关闭。');const message=JSON.parse(value);void this.sendVerification(owner,message).catch(()=>finish(1013));},
   close:()=>{if(ended)return;void this.sendVerification(owner,{type:'verification.close'}).catch(()=>{});finish(1000);},
  };
  this.verification={owner,socket,finish};queueMicrotask(()=>{if(!ended){socket.readyState=1;socket.onopen?.();}});return socket;
 }
 private sendVerification(owner:string,message:unknown){
  if(this.closed||this.disconnect.suspended||!this.authorized)return Promise.reject(notDispatched(503));const bytes=encodeVerificationPacket(owner,message);if(bytes.length>16384)return Promise.reject(Error('验证输入过大。'));
  this.budget.reserve(bytes.length);const work=this.requestWork.then(async()=>{try{const streamId=this.nextStream++;for(const frame of splitBinary('verification',streamId,bytes,this.maxFrameBytes)){if(this.closed)throw unknownResult();await this.queues.get('interaction')!.enqueue(frame);}}finally{this.budget.release(bytes.length);}});this.requestWork=work.catch(()=>this.fail(unknownResult()));return work;
 }
 requestRemote(call:RemoteCall,signal?:AbortSignal){if(!this.ready)return Promise.reject(notDispatched(503));return this.call({kind:'call',call:validateRemoteCall(call)},signal);}
 transfer(command:Exclude<BusinessCommand,{kind:'call'}>,signal?:AbortSignal){if(!this.ready||!this.capabilities?.files)return Promise.reject(Error('此主机暂不支持文件直连。'));return command.kind.startsWith('download-')||command.kind==='transfer-release'?this.downloadQueue.run(()=>this.call(command,signal),signal):this.call(command,signal);}
 private expireCancelled(){for(const [key,entry] of this.cancelledControls)if(Date.now()>=entry.expires)this.cancelledControls.delete(key);}
 // Fixed count and deadline; no payload bytes or pending-call closures are retained.
 private rememberCancelled(key:string,value:Omit<CancelledControl,'expires'>){this.expireCancelled();if(this.cancelledControls.size>=64)throw Error('cancel-quota');this.cancelledControls.set(key,{...value,expires:Date.now()+15000});}
 private takeCancelled(key:string,retain=false){this.expireCancelled();const entry=this.cancelledControls.get(key);if(!retain)this.cancelledControls.delete(key);return entry;}
 private register(id:string,signal:AbortSignal|undefined,timeout:number,extra:Partial<Pending>={}):Promise<RemoteJsonResult>{
  if(this.closed||!this.authorized||this.pending.size>=8||signal?.aborted)return Promise.reject(signal?.aborted?new DOMException('Aborted','AbortError'):notDispatched());
  return new Promise((resolve,reject)=>{
   const abort=()=>{
    const p=this.pending.get(id);if(!p)return;this.pending.delete(id);p.cleanup();
    try{
     // Independent channel ordering allows descriptors/credits and already-sent bulk to arrive after abort.
     if(p.expected&&!p.downloadStreamId&&p.requestStreamId)this.rememberCancelled(`download:${id}`,{download:p.expected});
     if(p.downloadStreamId){const descriptor=this.downloads.get(p.downloadStreamId);this.bulk.drain(p.downloadStreamId,'stream',descriptor?.size);this.downloads.delete(p.downloadStreamId);}
     if(p.uploadStreamId){
      const upload=this.uploads.get(p.uploadStreamId);if(upload)this.rememberCancelled(`upload:${p.uploadStreamId}`,{upload:upload.credit});
      upload?.reject?.(new DOMException('Aborted','AbortError'));this.uploads.delete(p.uploadStreamId);
     }
     void this.control({type:'cancel',callId:id,requestStreamId:p.requestStreamId,uploadStreamId:p.uploadStreamId,downloadStreamId:p.downloadStreamId}).catch(()=>{});
    }catch{this.fail(unknownResult());}
    reject(new DOMException('Aborted','AbortError'));this.admitWaiting();
   };
   const timer=this.later(()=>this.fail(unknownResult()),timeout);this.pending.set(id,{resolve,reject,...extra,cleanup:()=>{clearTimeout(timer);this.timers.delete(timer);signal?.removeEventListener('abort',abort);}});signal?.addEventListener('abort',abort,{once:true});
  });
 }
 private admitWaiting(){while(!this.closed&&!this.disconnect.suspended&&this.pending.size<8&&this.waiting.size){const [id,entry]=this.waiting.entries().next().value!;this.waiting.delete(id);entry.start();}}
 private call(command:BusinessCommand,signal?:AbortSignal,extra:Partial<Pending>={}):Promise<RemoteJsonResult>{
  const parsed=businessCommandSchema.parse(command),id=crypto.randomUUID(),timeout=parsed.kind==='call'?remoteContract(parsed.call.operation)!.timeoutMs:30000,deadline=Date.now()+timeout;
  if(signal?.aborted)return Promise.reject(new DOMException('Aborted','AbortError'));
  if(this.closed||this.disconnect.suspended||!this.authorized)return Promise.reject(notDispatched(503));
  if(this.waiting.size>=32)return Promise.reject(notDispatched());
  let bytes:Uint8Array;
  try{bytes=new TextEncoder().encode(JSON.stringify({version:BUSINESS_VERSION,peerEpoch:this.epoch,callId:id,command:parsed}));if(bytes.length>BUSINESS_LIMITS.jsonBytes)return Promise.reject(notDispatched(413));this.budget.reserve(bytes.length);}
  catch{return Promise.reject(notDispatched());}
  return new Promise((resolve,reject)=>{
   const cleanup=()=>{clearTimeout(timer);this.timers.delete(timer);signal?.removeEventListener('abort',abort);};
   const cancel=(error:Error)=>{if(!this.waiting.delete(id))return;cleanup();this.budget.release(bytes.length);reject(error);};
   const abort=()=>cancel(new DOMException('Aborted','AbortError'));
   const timer=this.later(()=>cancel(notDispatched(408)),timeout);
   this.waiting.set(id,{cancel,start:()=>{
    cleanup();const remaining=deadline-Date.now();if(remaining<=0){this.budget.release(bytes.length);reject(notDispatched(408));return;}
    const result=this.register(id,signal,remaining,{...extra,browserFrame:parsed.kind==='call'&&parsed.call.operation==='chromeBrowser.render.frame'});result.then(resolve,reject);
    const work=this.requestWork.then(async()=>{try{const pending=this.pending.get(id);if(!pending)return;const streamId=this.nextStream++;pending.requestStreamId=streamId;for(const frame of splitBinary('json',streamId,bytes,this.maxFrameBytes)){if(!this.pending.has(id))return;await this.queues.get('interaction')!.enqueue(frame);}}finally{this.budget.release(bytes.length);}});this.requestWork=work.catch(()=>this.fail(unknownResult()));
   }});signal?.addEventListener('abort',abort,{once:true});this.admitWaiting();
  });
 }

 async writeStream(id:string,index:number,bytes:Uint8Array,sha256:string,signal?:AbortSignal):Promise<RemoteJsonResult>{
  if(this.disconnect.suspended)throw notDispatched(503);
  if(!this.ready||this.closed||this.disconnect.suspended||!this.capabilities?.files||this.uploads.size>=2||!bytes.length||bytes.length>(this.capabilities?.uploadRanges?1048576:65536))throw Error('stream-unavailable');
  const streamId=this.nextStream++,callId=crypto.randomUUID(),stream:Stream={credit:new StreamCredit()};this.budget.reserve(bytes.length);this.uploads.set(streamId,stream);
  const result=this.register(callId,signal,30000*Math.max(1,Math.ceil(bytes.length/65536)),{uploadStreamId:streamId});void result.catch(()=>{});
  try{if(!this.pending.has(callId))return await result;await this.control({type:'stream-open',streamId,callId,id,index,size:bytes.length,sha256});for(const frame of splitBinary('stream',streamId,bytes,this.maxFrameBytes)){const count=decodeBinaryFrame(frame).bytes.length;while(stream.credit.available<count){if(!this.pending.has(callId))return await result;await new Promise<void>((resolve,reject)=>{stream.resolve=resolve;stream.reject=reject;});}if(!this.pending.has(callId))return await result;stream.credit.take(count);await this.queues.get('bulk')!.enqueue(frame);}return await result;}finally{this.uploads.delete(streamId);this.budget.release(bytes.length);}
 }
 async readStream(id:string,index:number,signal?:AbortSignal):Promise<TransferBlock>{return this.downloadQueue.run(()=>this.readFileStream(id,index,signal,false),signal);}
 async readStreamRange(id:string,index:number,signal?:AbortSignal):Promise<TransferBlock>{if(!this.capabilities?.downloadRanges)throw Error('Download ranges unavailable');return this.downloadQueue.run(()=>this.readFileStream(id,index,signal,true),signal);}
 private async readFileStream(id:string,index:number,signal:AbortSignal|undefined,range:boolean):Promise<TransferBlock>{let block:TransferBlock|undefined;const result=await this.call({kind:range?'download-read-range':'download-read',id,index},signal,{expected:{id,index,maxBytes:range?1048576:65536},blockResolve:value=>block=value});if(result.status>=400||!block)throw Object.assign(Error('文件块读取失败。'),{status:result.status});const actual=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(block.bytes)))).map(n=>n.toString(16).padStart(2,'0')).join('');if(actual!==block.sha256){this.fail(new DirectUnavailableError('文件块校验失败。'));throw Error('文件块校验失败。');}return block;}
 private fail(error:Error){if(this.closed)return;this.close(error);this.options.onFailure(error);}
 close(error=unknownResult()){
  if(this.closed)return;this.closed=true;this.disconnect.close();this.setup?.close();this.candidatePump.close();for(const entry of this.waiting.values())entry.cancel(notDispatched(503));this.waiting.clear();this.browser?.finish(1006);this.browserIncoming.clear();this.browserBulk.clear();this.verification?.finish(1006);this.verificationIncoming.clear();this.verificationBulk.clear();for(const frame of this.verificationFrames.values())this.budget.release(Math.ceil(frame.size/3)*4+65536);this.verificationFrames.clear();this.grant='';for(const timer of this.timers)clearTimeout(timer);this.timers.clear();this.rejectStart?.(error);this.resolveStart=this.rejectStart=undefined;
  for(const pending of this.pending.values()){pending.cleanup();pending.reject(error);}this.pending.clear();for(const control of this.controls.values())control.reject(error);this.controls.clear();for(const stream of this.uploads.values())stream.reject?.(error);this.uploads.clear();this.downloads.clear();this.cancelledControls.clear();this.probes.clear();this.candidates=[];this.nativeIncoming.clear();this.incoming.clear();this.bulk.clear();this.browserFrames.clear();for(const queue of this.queues.values())queue.close(error);
  if(this.pc){this.pc.onconnectionstatechange=this.pc.onicecandidate=this.pc.onicegatheringstatechange=this.pc.ondatachannel=null;for(const channel of this.channels.values()){channel.onopen=channel.onclose=channel.onerror=channel.onmessage=channel.onbufferedamountlow=null;channel.close();}this.pc.close();}if(this.peerId&&!this.authorized)void this.options.signal(`/api/direct/peers/${this.peerId}`,'DELETE').catch(()=>{});
 }
}
