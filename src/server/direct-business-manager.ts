import {AsyncWorkQueue} from '../shared/async-work-queue.js';
import {NativeNetworkMux} from './native-browser/direct-mux.js';
import type {NetworkWire} from './native-browser/network-gateway.js';
import {encodeOwnedBrowserPacket,decodeOwnedBrowserPacket} from '../shared/direct-browser-stream.js';
import {browserStreamControlSchema} from '../shared/browser-stream.js';
import type {BrowserStreamWire} from './browser/stream/session.js';
import {DIRECT_SETUP_LIMITS} from '../shared/direct-lifecycle.js';
import type {VerificationWire} from './browser/verification-session.js';
import {VERIFICATION_IMAGE_LIMIT,VERIFICATION_JPEG_LIMIT,encodeVerificationPacket,decodeVerificationPacket} from '../shared/direct-verification.js';
import {randomUUID,timingSafeEqual} from 'node:crypto';
import {BUSINESS_VERSION,BUSINESS_LIMITS,businessRequestSchema,businessControlSchema,businessEventSchema,parseBusinessFrame,encodeBusinessControl,type BusinessCapabilities,type BusinessControl,type BusinessChannel,type BusinessFrame,type BusinessCommand} from '../shared/direct-business-protocol.js';
import {BinaryAssembler,decodeBinaryFrame,encodeBinaryFrame,splitBinary,StreamCredit} from '../shared/direct-binary-frames.js';
import type {DirectBufferBudget} from '../shared/direct-frames.js';
import type {DirectPrincipal} from './direct-manager.js';
import type {ExecuteRemote,RemoteContext} from './remote/types.js';
import {remoteContract} from '../shared/remote/registry.js';
import type {RemoteCall,RemoteJsonResult} from '../shared/remote/contracts.js';
import {downloadManifestSchema,uploadProgressSchema,type UploadMetadata,type UploadProgress,type DownloadManifest,type TransferBlock} from '../shared/remote/transfers.js';
import type {ServerEvent} from '../shared/session-sync.js';
/** Task 5 owns durability. Transport acknowledgements never manufacture confirmedBytes. */
export interface DirectTransferService {
 createUpload(context:RemoteContext,metadata:UploadMetadata):Promise<UploadProgress>;
 writeRange?(context:RemoteContext,id:string,index:number,bytes:Uint8Array,sha256:string):Promise<UploadProgress>;
 writeChunk(context:RemoteContext,id:string,index:number,bytes:Uint8Array,sha256:string):Promise<UploadProgress>;
 status(context:RemoteContext,id:string):Promise<UploadProgress>;
 completeUpload(context:RemoteContext,id:string):Promise<RemoteJsonResult>;
 openDownload(context:RemoteContext,call:RemoteCall,id?:string):Promise<DownloadManifest>;
 readDownload(context:RemoteContext,id:string,index:number):Promise<TransferBlock>;
 readDownloadRange?(context:RemoteContext,id:string,index:number):Promise<TransferBlock>;
 abandonDownload?(id:string):Promise<void>;
 release(context:RemoteContext,id:string):Promise<void>;
 prune():Promise<void>;
}
export interface DirectBusinessOptions {nativeNetwork?:(wire:NetworkWire,context:RemoteContext)=>void;browser?:(wire:BrowserStreamWire,context:RemoteContext)=>(()=>void);execute:ExecuteRemote;transfers?:DirectTransferService;logout?(principal:DirectPrincipal):void;verification?:(wire:VerificationWire,authorized:()=>boolean)=>(()=>void)}
export interface BusinessPeerHost {id:string;epoch:string;principal:DirectPrincipal;grant:string|null;grantExpiresAt:number;leaseExpiresAt:number;createdAt:number;budget:DirectBufferBudget;abort:AbortController;maxFrameBytes:number}
interface Dependencies {
 now():number;invalidate():void;require(id:string):{csrfToken:string};renew(id:string):number;drop(id:string):void;
 send(id:string,channel:BusinessChannel,frame:BusinessFrame):Promise<void>;
}
interface ActiveCall {abort:AbortController;bytes:number;streamId?:number}
interface IncomingStream {credited?:number;descriptor:Extract<BusinessControl,{type:'stream-open'}>;received:number;working:boolean;abort:AbortController}
interface OutgoingStream {callId:string;credit:StreamCredit;resolve?:()=>void;reject?:(error:Error)=>void;abort:AbortController}
interface Peer {directoryEvents?:boolean;uploadRanges?:boolean;downloadRanges?:boolean;nativeNetwork?:NativeNetworkMux;networkRequested?:boolean;networkIncoming?:BinaryAssembler;networkWork?:Promise<void>;networkCharge?:number;browser?:{owner:string;receive?:(value:unknown)=>void;closed?:()=>void;dispose?:()=>void};browserIncoming:BinaryAssembler;browserBytes:number;verification?:{owner:string;receive?:(value:unknown)=>void;closed?:()=>void;dispose?:()=>void};verificationIncoming:BinaryAssembler;verificationBytes:number;verificationOutgoing:Map<number,OutgoingStream>;verificationCredits:Map<number,{credit:StreamCredit;expires:number}>;host:BusinessPeerHost;authorized:boolean;connected:boolean;suspended:boolean;pending:boolean;lastSeen:number;lastPing:number;pings:Map<string,number>;calls:Map<string,ActiveCall>;waiting:Map<string,{call:ActiveCall;wake(admitted:boolean):void}>;rejections:Set<string>;incoming:BinaryAssembler;bulk:BinaryAssembler;uploads:Map<number,IncomingStream>;outgoing:Map<number,OutgoingStream>;transfers:Set<string>;downloads:Set<string>;downloadQueue:AsyncWorkQueue;nextStream:number;controls:number;responseWork:Promise<void>;bulkResponseWork:Promise<void>;logout?:{id:string;at:number};events:Map<string,ServerEvent>;eventPending:boolean}
const error=(status=403)=>Object.assign(Error('直连已失效；未确认操作需要核对，不会自动重发。'),{status});
export class DirectBusinessManager {
 private peers=new Map<string,Peer>();private mutations=new Map<string,Promise<void>>();private executing=0;
 constructor(private options:DirectBusinessOptions,private deps:Dependencies){}
 capabilities():BusinessCapabilities{return {version:BUSINESS_VERSION,json:true,files:!!this.options.transfers,events:true,access:!!this.options.logout,verification:!!this.options.verification};}
 supportsUploadRanges(){return !!this.options.transfers?.writeRange;}
 supportsDownloadRanges(){return !!this.options.transfers?.readDownloadRange;}
 attach(host:BusinessPeerHost){this.peers.set(host.id,{host,browserIncoming:new BinaryAssembler(host.budget,2,32768,this.deps.now),browserBytes:0,verificationIncoming:new BinaryAssembler(host.budget,1,16384,this.deps.now),verificationBytes:0,verificationOutgoing:new Map(),verificationCredits:new Map(),authorized:false,connected:false,suspended:false,pending:false,lastSeen:this.deps.now(),lastPing:0,pings:new Map(),calls:new Map(),waiting:new Map(),rejections:new Set(),incoming:new BinaryAssembler(host.budget,8,BUSINESS_LIMITS.jsonBytes,this.deps.now),bulk:new BinaryAssembler(host.budget,2,1048576,this.deps.now),uploads:new Map(),outgoing:new Map(),transfers:new Set(),downloads:new Set(),downloadQueue:new AsyncWorkQueue(2),nextStream:1,controls:0,responseWork:Promise.resolve(),bulkResponseWork:Promise.resolve(),events:new Map(),eventPending:false});}
 acknowledgingLogout(id:string){const logout=this.peers.get(id)?.logout;return !!logout&&this.deps.now()-logout.at<1000;}
 private require(p:Peer){if(p.logout)throw error();return this.deps.require(p.host.id);}
 private context(p:Peer,signal:AbortSignal):RemoteContext {const auth=this.require(p);return {accessMode:'public',principal:{...p.host.principal},csrfToken:auth.csrfToken,signal,assertAuthorized:()=>{this.require(p);signal.throwIfAborted();}};}
 private async control(p:Peer,value:Omit<BusinessControl,'version'|'peerEpoch'>|Record<string,unknown>,logout=false){if(!logout)this.require(p);if(p.controls>=8)throw error(429);p.controls++;try{await this.deps.send(p.host.id,'control',encodeBusinessControl({...value,version:BUSINESS_VERSION,peerEpoch:p.host.epoch} as BusinessControl,p.host.maxFrameBytes));}finally{p.controls--;}}
 suspend(id:string,suspended:boolean){const p=this.peers.get(id);if(!p)return;if(p.suspended&&!suspended&&this.expiredHealth(p)){this.deps.drop(id);return;}p.suspended=suspended;if(!suspended)this.admitWaiting(p);}
 state(id:string,connected:boolean,maxFrameBytes?:number){const p=this.peers.get(id);if(!p)return;p.connected=connected;if(maxFrameBytes)p.host.maxFrameBytes=Math.min(p.host.maxFrameBytes,maxFrameBytes);if(p.pending&&connected)void this.authorize(p).catch(()=>this.deps.drop(id));}
 private async authorize(p:Peer){this.require(p);if(!p.pending||!p.connected||p.suspended||p.authorized)return;if(this.deps.now()-p.host.createdAt>=DIRECT_SETUP_LIMITS.host)throw error();p.pending=false;p.authorized=true;await this.control(p,{type:'authorized',leaseExpiresAt:p.host.leaseExpiresAt,maxFrameBytes:p.host.maxFrameBytes,capabilities:{...this.capabilities(),...(p.networkRequested?{nativeNetwork:!!this.options.nativeNetwork}:{}),...(p.downloadRanges?{downloadRanges:true}:{}),...(p.uploadRanges?{uploadRanges:true}:{})}});}
 async frame(id:string,channel:BusinessChannel,frame:BusinessFrame){const p=this.peers.get(id);if(!p)return;
  try{
   // One post-revocation acknowledgement is permitted only to close this peer.
   if(p.logout){const value=typeof frame==='string'?businessControlSchema.parse(JSON.parse(frame)):null;if(channel==='control'&&value?.type==='logout-ack'&&value.peerEpoch===p.host.epoch&&value.id===p.logout.id)this.deps.drop(id);else this.deps.drop(id);return;}
   this.require(p);const parsed=parseBusinessFrame(channel,frame,p.host.maxFrameBytes);p.lastSeen=this.deps.now();
   if(channel==='control'){
    const c=parsed as BusinessControl;if(c.peerEpoch!==p.host.epoch)throw error();
    if(c.type==='authorize'){
     const grant=p.host.grant;if(p.authorized||p.pending||!grant||this.deps.now()>=p.host.grantExpiresAt||this.deps.now()-p.host.createdAt>=DIRECT_SETUP_LIMITS.host||c.grant.length!==grant.length||!timingSafeEqual(Buffer.from(c.grant),Buffer.from(grant)))throw error();
     p.directoryEvents=c.directoryEvents;p.uploadRanges=c.uploadRanges&&this.supportsUploadRanges();p.downloadRanges=c.downloadRanges&&this.supportsDownloadRanges();p.networkRequested=c.nativeNetwork;p.host.grant=null;p.host.maxFrameBytes=Math.min(p.host.maxFrameBytes,c.maxFrameBytes);p.pending=true;await this.authorize(p);return;
    }
    if(!p.authorized||!p.connected)throw error();
    if(c.type==='ping'){await this.control(p,{type:'pong',nonce:c.nonce});return;}
    if(c.type==='pong'){if(!p.pings.delete(c.nonce))throw error();return;}
    if(c.type==='renew'){await this.control(p,{type:'renewed',id:c.id,leaseExpiresAt:this.deps.renew(id)});return;}
    if(p.suspended&&(c.type==='access'||c.type==='logout'))return;
    if(c.type==='access'){await this.control(p,{type:'access-state',id:c.id,mode:'public',paired:true,enabled:true});return;}
    if(c.type==='logout'){
     if(!this.options.logout)throw error(503);this.require(p);p.logout={id:c.id,at:this.deps.now()};this.options.logout(p.host.principal);this.deps.invalidate();
     for(const call of p.calls.values())call.abort.abort();for(const id of p.uploads.keys())this.cancelUpload(p,id,false);for(const id of p.outgoing.keys())this.cancelDownload(p,id);await this.control(p,{type:'logged-out',id:c.id},true);return;
    }
    if(c.type==='cancel'){
     const call=p.calls.get(c.callId);call?.abort.abort();const waiting=p.waiting.get(c.callId);if(waiting){waiting.call.abort.abort();p.waiting.delete(c.callId);waiting.wake(false);}
     if(c.requestStreamId)p.incoming.drain(c.requestStreamId,'json');
     if(c.uploadStreamId){const stream=p.uploads.get(c.uploadStreamId);if(stream&&stream.descriptor.callId!==c.callId)throw error();this.cancelUpload(p,c.uploadStreamId);}
     if(c.downloadStreamId){const stream=p.outgoing.get(c.downloadStreamId);if(stream&&stream.callId!==c.callId)throw error();this.cancelDownload(p,c.downloadStreamId);}
     return;
    }
    if(c.type==='credit'){for(const [id,old] of p.verificationCredits)if(old.expires<=this.deps.now())p.verificationCredits.delete(id);const completed=p.verificationCredits.get(c.streamId);if(completed){completed.credit.grant(c.offset,c.bytes);return;}const stream=p.outgoing.get(c.streamId)??p.verificationOutgoing.get(c.streamId);if(!stream)throw error();stream.credit.grant(c.offset,c.bytes);stream.resolve?.();stream.resolve=undefined;stream.reject=undefined;return;}
    if(c.type==='stream-open'){if(p.suspended){await this.rejectSuspended(p,c.callId);return;}await this.openUpload(p,c);return;}
    throw error(400);
   }
   if(!p.authorized||!p.connected)throw error();
   if(decodeBinaryFrame(frame as Uint8Array,p.host.maxFrameBytes).kind==='network'){if(channel!=='bulk'||p.suspended)throw error();this.networkFrame(p,frame as Uint8Array);return;}
   if(decodeBinaryFrame(frame as Uint8Array,p.host.maxFrameBytes).kind==='browser'){if(channel!=='interaction')throw error(400);if(!p.suspended)this.browserFrame(p,frame as Uint8Array);return;}
   if(channel==='bulk'){if(decodeBinaryFrame(frame as Uint8Array,p.host.maxFrameBytes).kind==='json')throw error(400);await this.receiveBulk(p,frame as Uint8Array);return;}
   if(decodeBinaryFrame(frame as Uint8Array,p.host.maxFrameBytes).kind==='verification'){if(p.suspended)return;this.verificationFrame(p,frame as Uint8Array);return;}
   if(p.incoming.discardCancelled(frame as Uint8Array,p.host.maxFrameBytes))return;
   const assembled=p.incoming.accept(frame as Uint8Array,p.host.maxFrameBytes);if(!assembled)return;
   const request=businessRequestSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(assembled.bytes)));
   if(request.peerEpoch!==p.host.epoch||p.calls.has(request.callId)||p.waiting.has(request.callId)||p.rejections.has(request.callId))throw error();
   if(p.suspended){await this.rejectSuspended(p,request.callId,this.responseLane(request.command));return;}
   // Keep execution ownership through the final send acknowledgement. A bounded
   // ingress queue bridges response receipt / acknowledgement and cancellation races.
   const call:ActiveCall={abort:new AbortController(),bytes:assembled.bytes.length};p.host.budget.reserve(call.bytes);
   const timer=setTimeout(()=>{call.abort.abort();this.deps.drop(id);},request.command.kind==='call'?remoteContract(request.command.call.operation)!.timeoutMs:30000);timer.unref();
   try{
    if(p.calls.size>=8){
     if(p.waiting.size>=8){
      if(p.rejections.size>=8)throw error(429);p.rejections.add(request.callId);
      try{await this.respond(p,request.callId,{status:429,body:{code:'DIRECT_CALL_LIMIT',notDispatched:true,error:'直连请求繁忙，本次请求尚未发送到业务处理。'}},undefined,this.responseLane(request.command));}finally{p.rejections.delete(request.callId);}
      return;
     }
     const admitted=await new Promise<boolean>(wake=>p.waiting.set(request.callId,{call,wake}));if(!admitted)return;
    }else p.calls.set(request.callId,call);
    await this.run(p,request.callId,call,request.command);
   }finally{clearTimeout(timer);p.calls.delete(request.callId);p.waiting.delete(request.callId);p.host.budget.release(call.bytes);this.admitWaiting(p);}

  }catch{this.deps.drop(id);}
 }
 private async rejectSuspended(p:Peer,id:string,lane:'interaction'|'bulk'='interaction'){
  if(p.rejections.size>=8||p.rejections.has(id)||p.calls.has(id)||p.waiting.has(id))throw error(429);
  p.rejections.add(id);
  try{await this.respond(p,id,{status:409,body:{code:'DIRECT_SUSPENDED',notDispatched:true,error:'直连暂时中断，本次请求尚未发送。'}},undefined,lane);}finally{p.rejections.delete(id);}
 }
 private admitWaiting(p:Peer){
  if(this.peers.get(p.host.id)!==p)return;
  while(!p.suspended&&p.calls.size<8&&p.waiting.size){const [id,entry]=p.waiting.entries().next().value!;p.waiting.delete(id);p.calls.set(id,entry.call);entry.wake(true);}
 }
 private networkFrame(p:Peer,raw:Uint8Array){
  if(!p.networkRequested||!this.options.nativeNetwork)throw error(503);
  if(!p.nativeNetwork){
   // Reserve all logical receive/send windows up front against the peer budget.
   p.host.budget.reserve(12*1024*1024);p.networkCharge=12*1024*1024;
   p.networkIncoming=new BinaryAssembler(p.host.budget,4,16389,this.deps.now);
   p.nativeNetwork=new NativeNetworkMux('server',bytes=>{
    this.require(p);p.host.budget.reserve(bytes.length);
    const work=(p.networkWork??Promise.resolve()).then(async()=>{try{const id=p.nextStream++;for(const frame of splitBinary('network',id,bytes,p.host.maxFrameBytes)){this.require(p);await this.deps.send(p.host.id,'bulk',frame);}}finally{p.host.budget.release(bytes.length);}});
    p.networkWork=work.catch(()=>this.deps.drop(p.host.id));return work;
   },wire=>this.options.nativeNetwork!(wire,this.context(p,p.host.abort.signal)));
  }
  const packet=p.networkIncoming!.accept(raw,p.host.maxFrameBytes);if(packet)p.nativeNetwork.receive(packet.bytes);
 }
 private browserFrame(p:Peer,raw:Uint8Array){
  if(!this.options.browser)throw error(503);const packet=p.browserIncoming.accept(raw,p.host.maxFrameBytes);if(!packet)return;
  const {owner,bytes}=decodeOwnedBrowserPacket(packet.bytes),message=browserStreamControlSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
  if(message.type==='browser.close'){if(p.browser?.owner===owner){const old=p.browser;p.browser=undefined;old.closed?.();old.dispose?.();}return;}
  if(p.browser&&p.browser.owner!==owner)return; // Drain late controls from the closed read stream.
  if(!p.browser){
   if(message.type!=='browser.subscribe')throw error(409);const session:NonNullable<Peer['browser']>={owner};p.browser=session;
   const wire:BrowserStreamWire={
    reserve:bytes=>p.host.budget.reserve(bytes),release:bytes=>p.host.budget.release(bytes),
    bufferedBytes:()=>p.suspended?262145:p.browserBytes,
    onMessage:fn=>{session.receive=fn;return()=>{session.receive=undefined;};},onClose:fn=>{session.closed=fn;return()=>{session.closed=undefined;};},
    send:(frame,priority)=>this.sendBrowser(p,owner,frame,priority),
    close:(code=1000)=>{if(p.browser!==session)return;p.browser=undefined;void this.sendBrowser(p,owner,new TextEncoder().encode(JSON.stringify({type:'browser.closed',code})),'document').catch(()=>this.deps.drop(p.host.id));session.closed?.();session.dispose?.();},
   };
   session.dispose=this.options.browser(wire,this.context(p,p.host.abort.signal));
  }
  p.browser?.receive?.(message);
 }
 private async sendBrowser(p:Peer,owner:string,frame:Uint8Array,priority:'document'|'resource'){
  this.require(p);const bytes=encodeOwnedBrowserPacket(owner,frame);p.host.budget.reserve(bytes.length);p.browserBytes+=bytes.length;
  try{const streamId=p.nextStream++;for(const part of splitBinary('browser',streamId,bytes,p.host.maxFrameBytes)){this.require(p);await this.deps.send(p.host.id,priority==='resource'?'bulk':'interaction',part);}}
  finally{p.browserBytes-=bytes.length;p.host.budget.release(bytes.length);}
 }
 private verificationFrame(p:Peer,raw:Uint8Array){
  if(!this.options.verification)throw error(503);
  const assembled=p.verificationIncoming.accept(raw,p.host.maxFrameBytes);if(!assembled)return;
  const {owner,message}=decodeVerificationPacket(assembled.bytes);
  if(message.type==='verification.close'){if(p.verification?.owner===owner){const old=p.verification;p.verification=undefined;this.stopVerificationFrames(p);old.closed?.();old.dispose?.();}return;}
  if(!p.verification){
   if(message.type!=='verification.open')throw error(409);
   const session:NonNullable<Peer['verification']>={owner};p.verification=session;
   const wire:VerificationWire={
    reserve:bytes=>p.host.budget.reserve(bytes),release:bytes=>p.host.budget.release(bytes),
    bufferedBytes:()=>p.verificationOutgoing.size>=2?262145:p.verificationBytes,
    onMessage:listener=>{session.receive=listener;return()=>{session.receive=undefined;};},
    onClose:listener=>{session.closed=listener;return()=>{session.closed=undefined;};},
    send:value=>this.sendVerification(p,owner,value),
    close:(code=1000)=>{if(p.verification!==session)return;p.verification=undefined;this.stopVerificationFrames(p);void this.sendVerification(p,owner,{type:'verification.closed',code}).catch(()=>this.deps.drop(p.host.id));session.closed?.();session.dispose?.();},
   };
   session.dispose=this.options.verification(wire,()=>{try{this.require(p);return this.peers.get(p.host.id)===p&&p.verification===session;}catch{return false;}});
  }
  if(p.verification.owner!==owner)throw error(409);p.verification.receive?.(message);
 }
 private stopVerificationFrames(p:Peer){for(const stream of p.verificationOutgoing.values()){stream.abort.abort();stream.reject?.(error());}}
 private sendVerification(p:Peer,owner:string,message:unknown):Promise<void>{
  this.require(p);if(message&&typeof message==='object'&&'type'in message&&message.type==='verification.frame'&&'frame'in message)return this.sendVerificationFrame(p,owner,message as {frame:Record<string,unknown>});const bytes=encodeVerificationPacket(owner,message);p.host.budget.reserve(bytes.length);p.verificationBytes+=bytes.length;
  const work=p.responseWork.then(async()=>{try{const streamId=p.nextStream++;for(const frame of splitBinary('verification',streamId,bytes,p.host.maxFrameBytes)){this.require(p);await this.deps.send(p.host.id,'interaction',frame);}}finally{p.verificationBytes-=bytes.length;p.host.budget.release(bytes.length);}});
  p.responseWork=work.catch(()=>this.deps.drop(p.host.id));return work;
 }
 private sendVerificationFrame(p:Peer,owner:string,message:{frame:Record<string,unknown>}){
  const frame={...message.frame};let image=frame.image;delete frame.image;
  if(typeof image!=='string'||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(image)||image.length>VERIFICATION_IMAGE_LIMIT||p.verificationOutgoing.size>=2)throw error(429);
  const prefix='data:image/jpeg;base64,'.length,size=(image.length-prefix)/4*3-(image.endsWith('==')?2:image.endsWith('=')?1:0);
  if(!Number.isSafeInteger(size)||size<1||size>VERIFICATION_JPEG_LIMIT)throw error(413);
  // Transfer the retained source to a separate async scope; never retain the producer frame.
  p.host.budget.reserve(image.length+65536);return this.streamVerificationFrame(p,owner,frame,image,size);
 }
 private async streamVerificationFrame(p:Peer,owner:string,frame:Record<string,unknown>,source:string|undefined,size:number){
  const charge=source!.length+65536,streamId=p.nextStream++,stream:OutgoingStream={callId:String(frame.id),credit:new StreamCredit(),abort:new AbortController()};p.verificationOutgoing.set(streamId,stream);
  try{
   await this.sendVerification(p,owner,{type:'verification.frame-metadata',frame,streamId,size});
   // Quartet-aligned slices avoid a second full JPEG allocation. The 64KiB scratch
   // reservation covers substring, decoded chunk and framed copy even at 16KiB MTU.
   const chunkBytes=Math.floor((Math.min(16384,p.host.maxFrameBytes)-24)/3)*3;if(chunkBytes<3)throw error();
   for(let offset=0;offset<size;offset+=chunkBytes){
    const count=Math.min(chunkBytes,size-offset);while(stream.credit.available<count){stream.abort.signal.throwIfAborted();await new Promise<void>((resolve,reject)=>{stream.resolve=resolve;stream.reject=reject;});}
    this.require(p);stream.abort.signal.throwIfAborted();const start='data:image/jpeg;base64,'.length+offset/3*4,bytes=Buffer.from(source!.slice(start,start+Math.ceil(count/3)*4),'base64');
    const chunk=encodeBinaryFrame({kind:'verification',streamId,offset,total:size,bytes},p.host.maxFrameBytes);stream.credit.take(count);await this.deps.send(p.host.id,'bulk',chunk);
   }
  }finally{source=undefined;p.verificationOutgoing.delete(streamId);p.host.budget.release(charge);if(this.peers.get(p.host.id)===p){if(p.verificationCredits.size>=64)p.verificationCredits.delete(p.verificationCredits.keys().next().value!);p.verificationCredits.set(streamId,{credit:stream.credit,expires:this.deps.now()+15000});}}
 }
 private target(command:BusinessCommand):string|undefined {if(command.kind!=='call')return undefined;const contract=remoteContract(command.call.operation)!;if(contract.mutation==='read')return undefined;const p=command.call.params;if(contract.path.includes('/sessions/'))return `session:${p.threadId??p.id}`;if(contract.path.startsWith('/api/browser/jobs/:id'))return `browser-job:${p.id}`;if(contract.path.startsWith('/api/tasks/:id'))return `task:${p.id}`;return contract.operation.split('.')[0];}
 private async run(p:Peer,id:string,call:ActiveCall,command:BusinessCommand){
  const target=this.target(command),previous=target?this.mutations.get(target):undefined;let release:(()=>void)|undefined;const lock=target?new Promise<void>(r=>release=r):undefined;if(target)this.mutations.set(target,lock!);
  try{
   if(previous)await previous;call.abort.signal.throwIfAborted();this.require(p);if(this.executing>=8)throw error(429);this.executing++;
   let result:RemoteJsonResult;try{result=await this.execute(p,id,command,call.abort.signal);}finally{this.executing--;}
   call.abort.signal.throwIfAborted();this.require(p);const response=this.respond(p,id,result,call.abort.signal,this.responseLane(command));result={status:0,body:null};await response;
  }catch(e){if(!call.abort.signal.aborted)throw e;}finally{release?.();if(target&&this.mutations.get(target)===lock)this.mutations.delete(target);}
 }
 private async execute(p:Peer,callId:string,command:BusinessCommand,signal:AbortSignal):Promise<RemoteJsonResult>{
  const context=this.context(p,signal);
  if(command.kind==='call'){
   const contract=remoteContract(command.call.operation)!;if(contract.responseKind==='file'||contract.bodyKind==='binary')return {status:409,body:{code:'DIRECT_TRANSFER_REQUIRED'}};
   const outcome=await this.options.execute(command.call,context);context.assertAuthorized();return outcome.kind==='json'?{status:outcome.status,body:outcome.body}:{status:409,body:{code:'DIRECT_TRANSFER_REQUIRED'}};
  }
  const service=this.options.transfers;if(!service)return {status:503,body:{code:'DIRECT_FILES_UNAVAILABLE'}};
  if(command.kind==='upload-create'||command.kind==='download-open'){
   const id=command.kind==='upload-create'?command.metadata.id:undefined;if(id&&!p.transfers.has(id)&&p.transfers.size>=2)throw error(429);
   // Only uploads consume the upload admission budget.
   const reserved=id??randomUUID(),active=id?p.transfers:p.downloads;active.add(reserved);
   try{const result=command.kind==='upload-create'?uploadProgressSchema.parse(await service.createUpload(context,command.metadata)):downloadManifestSchema.parse(await service.openDownload(context,command.call,reserved));context.assertAuthorized();active.delete(reserved);active.add(result.id);return {status:200,body:result};}catch(e){active.delete(reserved);if(command.kind==='download-open')await service.abandonDownload?.(reserved).catch(()=>{});throw e;}
  }
  if(command.kind==='upload-status'){const result=uploadProgressSchema.parse(await service.status(context,command.id));if(result.state==='uploading'){if(!p.transfers.has(command.id)&&p.transfers.size>=2)throw error(429);p.transfers.add(command.id);}return {status:200,body:result};}
  if(command.kind==='upload-complete'){const result=await service.completeUpload(context,command.id);p.transfers.delete(command.id);return {status:result.status,body:result.body};}
  if(command.kind==='transfer-release'){await service.release(context,command.id);p.transfers.delete(command.id);p.downloads.delete(command.id);return {status:200,body:{released:true}};}
  if((command.kind!=='download-read'&&command.kind!=='download-read-range')||!p.downloads.has(command.id))throw error();
  const range=command.kind==='download-read-range';if(range&&(!p.downloadRanges||!service.readDownloadRange))throw error();
  return p.downloadQueue.run(async()=>{context.assertAuthorized();
  const block=range?await service.readDownloadRange!(context,command.id,command.index):await service.readDownload(context,command.id,command.index);context.assertAuthorized();if(block.index!==command.index||block.offset!==block.index*65536||!block.bytes.length||block.bytes.length>(range?1048576:65536))throw error();
  await this.sendBlock(p,callId,command.id,block,signal);return {status:200,body:{index:block.index,offset:block.offset,sha256:block.sha256}};
  },signal);
 }
 private responseLane(command:BusinessCommand):'bulk'|'interaction'{return command.kind==='call'&&command.call.operation==='chromeBrowser.render.frame'?'bulk':'interaction';}
 private respond(p:Peer,callId:string,result:RemoteJsonResult,signal?:AbortSignal,lane:'interaction'|'bulk'='interaction'){
  this.require(p);signal?.throwIfAborted();
  const bytes=new TextEncoder().encode(JSON.stringify({version:BUSINESS_VERSION,peerEpoch:p.host.epoch,callId,status:result.status,body:result.body===undefined?null:result.body}));
  if(bytes.length>BUSINESS_LIMITS.jsonBytes)throw error(413);
  // Charge retained responses before joining the interaction queue, including
  // results produced concurrently while a previous response is backpressured.
  p.host.budget.reserve(bytes.length);
  const queue=lane==='bulk'?'bulkResponseWork':'responseWork';
  const work=p[queue].then(async()=>{
   // Once started, drain the bounded response so cancellation cannot strand the remote assembler.
   try{signal?.throwIfAborted();const streamId=p.nextStream++;for(const frame of splitBinary('json',streamId,bytes,p.host.maxFrameBytes)){this.require(p);await this.deps.send(p.host.id,lane,frame);}}
   finally{p.host.budget.release(bytes.length);}
  });p[queue]=work.catch(()=>{});return work;
 }
 private async openUpload(p:Peer,descriptor:Extract<BusinessControl,{type:'stream-open'}>){
  if(!this.options.transfers||!p.transfers.has(descriptor.id)||p.uploads.has(descriptor.streamId)||p.calls.has(descriptor.callId)||descriptor.size>(p.uploadRanges?1048576:65536))throw error();
  if(p.uploads.size>=2){await this.respond(p,descriptor.callId,{status:429,body:{code:'DIRECT_STREAM_LIMIT'}});return;}
  const abort=new AbortController();p.uploads.set(descriptor.streamId,{descriptor,received:0,working:false,abort});await this.control(p,{type:'credit',streamId:descriptor.streamId,offset:0,bytes:262144});
 }
 private async receiveBulk(p:Peer,raw:Uint8Array){if(p.bulk.discardCancelled(raw,p.host.maxFrameBytes))return;const frame=decodeBinaryFrame(raw,p.host.maxFrameBytes),stream=p.uploads.get(frame.streamId);if(frame.kind!=='stream'||!stream||stream.abort.signal.aborted||frame.total!==stream.descriptor.size||frame.offset!==stream.received)throw error();stream.received+=frame.bytes.length;const result=p.bulk.accept(raw,p.host.maxFrameBytes);if(!result){if(stream.received-(stream.credited??0)>=131072&&(stream.credited??0)+262144<stream.descriptor.size){stream.credited=stream.received;await this.control(p,{type:'credit',streamId:frame.streamId,offset:stream.received,bytes:Math.min(262144,stream.descriptor.size-stream.received)});}return;}
  // Cancellation must not admit another write while the service still owns this block.
  stream.working=true;p.host.budget.reserve(result.bytes.length);try{const context=this.context(p,stream.abort.signal),d=stream.descriptor;const progress=uploadProgressSchema.parse(await (p.uploadRanges?this.options.transfers!.writeRange!:this.options.transfers!.writeChunk).call(this.options.transfers,context,d.id,d.index,result.bytes,d.sha256));context.assertAuthorized();await this.respond(p,d.callId,{status:200,body:progress},stream.abort.signal);}catch(e){if(!stream.abort.signal.aborted)throw e;}finally{p.host.budget.release(result.bytes.length);p.uploads.delete(frame.streamId);}
 }
 private async sendBlock(p:Peer,callId:string,id:string,block:TransferBlock,signal:AbortSignal){
  const streamId=p.nextStream++,abort=new AbortController(),stream:OutgoingStream={callId,credit:new StreamCredit(),abort};p.outgoing.set(streamId,stream);p.host.budget.reserve(block.bytes.length);
  const cancel=()=>{abort.abort();stream.reject?.(error());};signal.addEventListener('abort',cancel,{once:true});
  try{await this.control(p,{type:'stream-open',streamId,callId,id,index:block.index,size:block.bytes.length,sha256:block.sha256});for(const frame of splitBinary('stream',streamId,block.bytes,p.host.maxFrameBytes)){const count=decodeBinaryFrame(frame).bytes.length;while(stream.credit.available<count){abort.signal.throwIfAborted();await new Promise<void>((resolve,reject)=>{stream.resolve=resolve;stream.reject=reject;});}this.require(p);signal.throwIfAborted();stream.credit.take(count);await this.deps.send(p.host.id,'bulk',frame);}}
  finally{signal.removeEventListener('abort',cancel);p.outgoing.delete(streamId);p.host.budget.release(block.bytes.length);}
 }
 private cancelUpload(p:Peer,id:number,drain=true){const incoming=p.uploads.get(id);if(!incoming)return;incoming.abort.abort();if(!incoming.working){if(drain)p.bulk.drain(id,'stream',incoming.descriptor.size);else p.bulk.cancel(id);p.uploads.delete(id);}}
 private cancelDownload(p:Peer,id:number){const outgoing=p.outgoing.get(id);outgoing?.abort.abort();outgoing?.reject?.(error());/* sendBlock owns admission until its in-flight send settles. */}
 drop(id:string){const p=this.peers.get(id);if(!p)return;this.peers.delete(id);p.nativeNetwork?.close();p.networkIncoming?.clear();if(p.networkCharge)p.host.budget.release(p.networkCharge);for(const entry of p.waiting.values()){entry.call.abort.abort();entry.wake(false);}p.waiting.clear();p.browser?.closed?.();p.browser?.dispose?.();p.browser=undefined;p.browserIncoming.clear();p.verification?.closed?.();p.verification?.dispose?.();p.verification=undefined;p.verificationIncoming.clear();p.verificationCredits.clear();for(const stream of p.verificationOutgoing.values()){stream.abort.abort();stream.reject?.(error());}for(const call of p.calls.values())call.abort.abort();for(const id of p.uploads.keys())this.cancelUpload(p,id,false);for(const id of p.outgoing.keys())this.cancelDownload(p,id);p.incoming.clear();p.bulk.clear();p.events.clear();for(const transfer of p.downloads)void this.options.transfers?.abandonDownload?.(transfer).catch(()=>{});p.downloads.clear();p.transfers.clear();}
 private expiredHealth(p:Peer){return p.authorized&&this.deps.now()-p.lastSeen>=15000||[...p.pings.values()].some(sent=>this.deps.now()-sent>=15000);}
 tick(id:string){const p=this.peers.get(id);if(!p)return;if(p.logout){if(this.deps.now()-p.logout.at>=1000)this.deps.drop(id);return;}if(!p.authorized&&this.deps.now()-p.host.createdAt>=DIRECT_SETUP_LIMITS.host||this.expiredHealth(p)){this.deps.drop(id);return;}if(p.authorized&&this.deps.now()-p.lastPing>=5000){const nonce=randomUUID();p.lastPing=this.deps.now();p.pings.set(nonce,p.lastPing);void this.control(p,{type:'ping',nonce}).catch(()=>this.deps.drop(id));}}
 broadcast(event:ServerEvent){for(const p of this.peers.values()){
  if(!p.authorized||p.logout||(event.type==='directory.changed'&&!p.directoryEvents))continue;const parsed=businessEventSchema.safeParse({version:BUSINESS_VERSION,peerEpoch:p.host.epoch,type:'event',event});if(!parsed.success)continue;const coalesced=p.events.has(event.type)?event.type==='session.changed'?{type:'session.changed' as const,app:'codex' as const}:event.type==='documents.changed'?{type:'documents.changed' as const}:event:event;p.events.set(event.type,coalesced);
  if(p.eventPending)continue;p.eventPending=true;const work=p.responseWork.then(async()=>{while(p.events.size){this.require(p);const [key,event]=p.events.entries().next().value!;p.events.delete(key);const bytes=new TextEncoder().encode(JSON.stringify({version:BUSINESS_VERSION,peerEpoch:p.host.epoch,type:'event',event}));p.host.budget.reserve(bytes.length);try{for(const frame of splitBinary('json',p.nextStream++,bytes,p.host.maxFrameBytes))await this.deps.send(p.host.id,'interaction',frame);}finally{p.host.budget.release(bytes.length);}}}).finally(()=>p.eventPending=false);p.responseWork=work.catch(()=>this.deps.drop(p.host.id));
 }}
}
