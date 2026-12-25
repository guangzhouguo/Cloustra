import {DirectDisconnectGrace} from '../shared/direct-lifecycle';
import {DirectSetupDeadline,DirectCandidatePump} from './direct-setup';
import {DIRECT_TOO_LARGE_CODE,DIRECT_TOO_LARGE_READ,DIRECT_TOO_LARGE_WRITE,DIRECT_CHANNELS,DIRECT_LIMITS,DIRECT_VERSION,directCandidateSchema,directCreatedPeerSchema,directRenewedPeerSchema,directResultSchema,directSignalSchema,directStunServersSchema,encodeDirectControl,parseDirectChannelFrame,type DirectCandidate,type DirectControl,type DirectOperation,type DirectResult} from '../shared/direct-protocol';
import {DirectBufferBudget,DirectFrameAssembler,DirectSendQueue,encodeDirectPayload} from '../shared/direct-frames';
import {DirectUnavailableError,type DirectPeerPort} from './direct-controller';
interface Options {signal(path:string,method:string,body?:unknown):Promise<unknown>;onFailure(error:Error):void;onAvailability?(available:boolean):void;onEvent(event:unknown):void}
interface Pending {resolve(result:DirectResult):void;reject(error:Error):void;cleanup():void}
/** Native browser WebRTC. All application bytes remain on the two negotiated channels. */
export class NativeDirectPeer implements DirectPeerPort {
  private pc?:RTCPeerConnection;private control?:RTCDataChannel;private data?:RTCDataChannel;
  private budget=new DirectBufferBudget();private assembly=new DirectFrameAssembler(['response','event'],this.budget);
  private controlQueue?:DirectSendQueue;private dataQueue?:DirectSendQueue;
  private disconnect=new DirectDisconnectGrace(()=>this.fail('直连中断；未确认操作需要核对，不会自动重发。'),available=>{if(available&&this.authorized&&!this.healthy())return;this.options.onAvailability?.(available);if(available)this.bootstrap();});
  private closed=false;private authorized=false;private hostReady=false;private readProof=false;private bootstrapPending=false;private ready=false;
  private peerId='';private epoch='';private grant='';private lease=0;
  private candidates:DirectCandidate[]=[];private localCount=0;private remoteCount=0;
  private pending=new Map<string,Pending>();private probes=new Map<string,number>();private firstPong?:number;private pongCount=0;private lastPong=0;
  private setup?:DirectSetupDeadline;
  private candidatePump=new DirectCandidatePump(()=>this.signalLoop(),()=>this.fail('直连信令中断，请重试或切换云端。'));
  private timers=new Set<ReturnType<typeof setTimeout>>();private resolveStart?:()=>void;private rejectStart?:(error:Error)=>void;
  stats:{localCandidateType?:string;remoteCandidateType?:string}={};
  constructor(private readonly options:Options){}
  private later(fn:()=>void,ms:number){const timer=setTimeout(()=>{this.timers.delete(timer);if(!this.closed)fn();},ms);this.timers.add(timer);return timer;}
  async start():Promise<void>{
    const proof=new Promise<void>((resolve,reject)=>{this.resolveStart=resolve;this.rejectStart=reject;});
    // Attach an observer before asynchronous negotiation can fail.
    void proof.catch(()=>{});
    this.setup=new DirectSetupDeadline(error=>this.fail(error));
    void(async()=>{try{
      const capabilities=await this.options.signal('/api/direct/capabilities','GET') as {enabled?:boolean;version?:string;directoryEvents?:boolean;stunServers?:unknown};
      if(this.closed)return;
      if(!capabilities?.enabled||capabilities.version!==DIRECT_VERSION)throw new DirectUnavailableError('当前主机未开启可用直连，请切换云端。');
      this.setup?.enter('signaling');
      if(typeof RTCPeerConnection==='undefined')throw new DirectUnavailableError('此浏览器不支持直连，请切换云端。');
      this.directoryEvents=capabilities.directoryEvents===true;
      const servers=directStunServersSchema.parse(capabilities.stunServers);
      const pc=new RTCPeerConnection({iceServers:servers.map(urls=>({urls})),iceTransportPolicy:'all'});this.pc=pc;
      pc.onconnectionstatechange=()=>{if(['failed','closed'].includes(pc.connectionState))this.fail('直连中断，请重试或切换云端。');else this.disconnect.update(pc.connectionState);};
      pc.ondatachannel=()=>this.fail(new DirectUnavailableError('直连通道无效，请重试。'));
      pc.onicecandidate=event=>{if(this.closed)return;if(!event.candidate){this.candidatePump.wake();return;}try{if(++this.localCount>DIRECT_LIMITS.candidates)throw Error();this.candidates.push(directCandidateSchema.parse({candidate:event.candidate.candidate,sdpMid:event.candidate.sdpMid}));this.candidatePump.wake();}catch{this.fail(new DirectUnavailableError('直连候选超出限制，请重试。'));}};
      pc.onicegatheringstatechange=()=>this.candidatePump.wake();
      this.control=this.channel('control');this.data=this.channel('data');
      const offer=await pc.createOffer();if(this.closed)return;await pc.setLocalDescription(offer);if(this.closed)return;
      const created=directCreatedPeerSchema.parse(await this.options.signal('/api/direct/peers','POST',{offer:{type:'offer',sdp:pc.localDescription!.sdp}}));
      if(this.closed){void this.options.signal(`/api/direct/peers/${created.peerId}`,'DELETE').catch(()=>{});return;}
      this.peerId=created.peerId;this.epoch=created.peerEpoch;this.grant=created.grant;this.lease=created.leaseExpiresAt;
      if(Date.now()>=created.grantExpiresAt)throw Error('直连授权已过期，请重试。');
      await pc.setRemoteDescription(created.answer);if(this.closed)return;
      this.setup?.enter('channels');this.candidatePump.start();this.maybeAuthorize();
    }catch(error){if(!this.closed)this.fail(error instanceof DirectUnavailableError?error:'直连未建立，请重试或手动切换云端。');}})();
    return proof;
  }
  private channel(name:'control'|'data'){
    const config=DIRECT_CHANNELS[name];const channel=this.pc!.createDataChannel(config.label,{id:config.id,negotiated:true,ordered:true,protocol:DIRECT_VERSION});
    channel.bufferedAmountLowThreshold=name==='data'?DIRECT_LIMITS.dataLow:16384;
    const queue=new DirectSendQueue(name,{bufferedAmount:()=>channel.bufferedAmount,send:frame=>{if(channel.readyState!=='open')throw Error('closed');channel.send(frame);}},this.budget);
    if(name==='control')this.controlQueue=queue;else this.dataQueue=queue;
    channel.onbufferedamountlow=()=>queue.flush();channel.onopen=()=>this.maybeAuthorize();channel.onclose=channel.onerror=()=>this.fail('直连通道中断，请重试或切换云端。');
    channel.onmessage=event=>{if(this.closed)return;try{if(typeof event.data!=='string')throw Error();if(name==='control')this.onControl(event.data);else this.onData(event.data);}catch{this.fail(new DirectUnavailableError('直连响应无效，请重试。'));}};
    return channel;
  }
  private directoryEvents=false;
  private maybeAuthorize(){if(this.closed||!this.grant||this.control?.readyState!=='open'||this.data?.readyState!=='open')return;this.setup?.enter('proof');const grant=this.grant;this.grant='';void this.sendControl({type:'authorize',version:DIRECT_VERSION,peerEpoch:this.epoch,grant,...(this.directoryEvents?{directoryEvents:true}:{})});}
  private async sendControl(frame:DirectControl){try{await this.controlQueue!.enqueue(encodeDirectControl(frame));}catch{this.fail('直连控制通道中断，请重试。');}}
  private async signalLoop(){
    const outgoing={candidates:this.candidates.splice(0),complete:this.pc?.iceGatheringState==='complete'};
    const signal=directSignalSchema.parse(await this.options.signal(`/api/direct/peers/${this.peerId}/signal`,'POST',outgoing));
    if(this.closed)return false;
    for(const candidate of signal.candidates){if(this.closed)return false;if(++this.remoteCount>DIRECT_LIMITS.candidates)throw Error();await this.pc!.addIceCandidate(candidate);}
    return !signal.complete||!outgoing.complete||this.candidates.length>0;
  }
  private onControl(serialized:string){
    const frame=parseDirectChannelFrame('control',serialized) as DirectControl;if(frame.peerEpoch!==this.epoch)throw Error();
    if(frame.type==='authorized'){
      if(this.authorized)throw Error();this.authorized=true;this.lease=frame.leaseExpiresAt;this.lastPong=Date.now();this.ping();this.health();this.renew();
      this.bootstrapPending=true;this.bootstrap();return;
    }
    if(!this.authorized)throw Error();
    if(frame.type==='ping'){void this.sendControl({type:'pong',peerEpoch:this.epoch,nonce:frame.nonce});return;}
    if(frame.type==='pong'){
      if(!this.probes.delete(frame.nonce))throw Error();this.lastPong=Date.now();this.pongCount++;this.firstPong??=this.lastPong;
      if(this.pongCount===1)this.later(()=>this.ping(),1000);this.checkReady();return;
    }
    if(frame.type==='ready'){if(this.hostReady)throw Error();this.hostReady=true;this.checkReady();return;}
    throw Error();
  }
  // Authorization can arrive during grace; defer this one proof without restarting setup.
  private bootstrap(){if(!this.bootstrapPending||this.closed||this.disconnect.suspended)return;this.bootstrapPending=false;void this.call({type:'bootstrap'}).then(result=>{if(result.status>=200&&result.status<300){this.readProof=true;this.checkReady();}else this.fail('直连读取验证失败，请重试。');},()=>{});}
  private ping(){if(this.closed)return;const nonce=crypto.randomUUID();this.probes.set(nonce,Date.now());void this.sendControl({type:'ping',peerEpoch:this.epoch,nonce});}
  private healthy(){if(Date.now()>=this.lease){this.fail(new DirectUnavailableError('直连授权已过期，请重新连接。'));return false;}if(Date.now()-this.lastPong>=15000||[...this.probes.values()].some(time=>Date.now()-time>=15000)){this.fail('直连已失效，请重试或切换云端。');return false;}return true;}
  private health(){this.later(()=>{if(!this.healthy())return;this.ping();this.health();},5000);}
  private renew(){this.later(()=>{void(async()=>{try{const result=directRenewedPeerSchema.parse(await this.options.signal(`/api/direct/peers/${this.peerId}/renew`,'POST',{}));if(!this.closed){this.lease=result.leaseExpiresAt;this.renew();}}catch{this.fail(new DirectUnavailableError('直连授权续期失败，请重试或切换云端。'));}})();},120000);}
  private checkReady(){if(this.closed||this.ready||!this.hostReady||!this.readProof||this.pongCount<2||this.lastPong-this.firstPong!<1000)return;
    void this.pc!.getStats().then(report=>{
      if(this.closed||this.ready)return;let pair:any;
      report.forEach(stat=>{if(stat.type==='transport'&&stat.selectedCandidatePairId)pair=report.get(stat.selectedCandidatePairId);});
      if(!pair)report.forEach(stat=>{if(stat.type==='candidate-pair'&&stat.nominated&&stat.state==='succeeded')pair=stat;});
      const local=pair&&report.get(pair.localCandidateId)?.candidateType,remote=pair&&report.get(pair.remoteCandidateId)?.candidateType;
      if(!['host','srflx','prflx'].includes(local)||!['host','srflx','prflx'].includes(remote)){this.fail(new DirectUnavailableError('未验证到直连路径，请重试。'));return;}
      this.stats={localCandidateType:local,remoteCandidateType:remote};this.ready=true;this.setup?.close();this.resolveStart?.();this.resolveStart=this.rejectStart=undefined;
    }).catch(()=>this.fail(new DirectUnavailableError('直连路径验证失败，请重试。')));
  }
  private onData(serialized:string){
    if(!this.authorized)throw Error();const frame=parseDirectChannelFrame('data',serialized);
    if(frame.type!=='chunk')throw Error();
    // Unknown/expired calls cannot settle a current write, nor reserve receive buffers.
    if(frame.kind==='response'&&!this.pending.has(frame.callId))return;
    const result=this.assembly.accept(serialized);if(!result)return;
    if(result.kind==='response'){const parsed=directResultSchema.parse(result.payload);if(parsed.callId!==result.callId)throw Error();const pending=this.pending.get(parsed.callId);if(!pending)return;this.pending.delete(parsed.callId);pending.cleanup();pending.resolve(parsed);
      const body=parsed.body as {code?:unknown}|null;
      if(body?.code===DIRECT_TOO_LARGE_CODE&&(parsed.status===413||parsed.status===502)){
        // Settle this correlated result before teardown. The write status502
        // remains uncertain; no draft or route ownership is marked unsent.
        this.fail(new DirectUnavailableError(parsed.status===502?DIRECT_TOO_LARGE_WRITE:DIRECT_TOO_LARGE_READ));
      }
      return;}
    const event=result.payload as {type?:unknown;app?:unknown;threadId?:unknown};
    if(!event||typeof event!=='object'||!['state.changed','directory.changed','session.changed','documents.changed','heartbeat'].includes(String(event.type))||Object.keys(event).some(key=>!['type','app','threadId'].includes(key))||(event.app!==undefined&&event.app!=='codex')||(event.threadId!==undefined&&typeof event.threadId!=='string'))throw Error();
    if(this.ready)this.options.onEvent(event);
  }
  request(operation:DirectOperation,signal?:AbortSignal){if(!this.ready||this.closed||this.disconnect.suspended)return Promise.reject(Error('直连尚未就绪，请重试或切换云端。'));return this.call(operation,signal);}
  private call(operation:DirectOperation,signal?:AbortSignal):Promise<DirectResult>{
    if(this.closed||this.disconnect.suspended||!this.authorized||this.pending.size>=DIRECT_LIMITS.calls)return Promise.reject(Error('直连忙碌或已关闭，请稍后重试。'));
    if(signal?.aborted)return Promise.reject(new DOMException('Request aborted','AbortError'));
    const callId=crypto.randomUUID();
    return new Promise((resolve,reject)=>{
      const abort=()=>{const pending=this.pending.get(callId);if(!pending)return;this.pending.delete(callId);pending.cleanup();this.assembly.cancel(callId);void this.sendControl({type:'cancel',peerEpoch:this.epoch,callId});reject(new DOMException('Request aborted','AbortError'));};
      const timer=this.later(()=>this.fail('直连响应未确认，请核对原消息；不会自动重发。'),12000);
      this.pending.set(callId,{resolve,reject,cleanup:()=>{clearTimeout(timer);this.timers.delete(timer);signal?.removeEventListener('abort',abort);}});signal?.addEventListener('abort',abort,{once:true});
      void(async()=>{try{for(const frame of encodeDirectPayload('request',callId,{version:DIRECT_VERSION,peerEpoch:this.epoch,callId,operation},this.budget)){if(this.closed||!this.pending.has(callId))break;await this.dataQueue!.enqueue(frame);}}catch{this.fail('直连发送未确认，请核对原消息；不会自动重发。');}})();
    });
  }
  private fail(message:string|Error){if(this.closed)return;const error=typeof message==='string'?Error(message):message;this.close(error);this.options.onFailure(error);}
  close(error=Error('直连已关闭；未确认的消息不会自动重发。')){
    if(this.closed)return;this.closed=true;this.disconnect.close();this.setup?.close();this.candidatePump.close();this.grant='';for(const timer of this.timers)clearTimeout(timer);this.timers.clear();
    this.rejectStart?.(error);this.resolveStart=this.rejectStart=undefined;
    for(const pending of this.pending.values()){pending.cleanup();pending.reject(error);}this.pending.clear();this.probes.clear();this.candidates=[];
    this.controlQueue?.close(error);this.dataQueue?.close(error);this.assembly.clear();
    if(this.pc){this.pc.onconnectionstatechange=this.pc.onicecandidate=this.pc.onicegatheringstatechange=this.pc.ondatachannel=null;for(const channel of [this.control,this.data])if(channel){channel.onopen=channel.onclose=channel.onerror=channel.onmessage=channel.onbufferedamountlow=null;channel.close();}this.pc.close();}
    if(this.peerId)void this.options.signal(`/api/direct/peers/${this.peerId}`,'DELETE').catch(()=>{});
  }
}
