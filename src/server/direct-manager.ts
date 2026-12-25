import {DirectDisconnectGrace,DIRECT_SETUP_LIMITS} from '../shared/direct-lifecycle.js';
import {DirectBusinessManager,type DirectBusinessOptions} from './direct-business-manager.js';
import {BUSINESS_VERSION,businessFrameLimitSchema,type BusinessChannel,type BusinessFrame} from '../shared/direct-business-protocol.js';
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {DIRECT_TOO_LARGE_CODE,DIRECT_TOO_LARGE_READ,DIRECT_TOO_LARGE_WRITE,DIRECT_VERSION,DIRECT_OPERATIONS,DIRECT_LIMITS,directOfferSchema,directSignalSchema,directRequestSchema,parseDirectChannelFrame,encodeDirectControl,directByteLength,type DirectCapabilities,type DirectConfig,type DirectChannel,type DirectPeerState,type DirectStateDetails,type DirectControl} from '../shared/direct-protocol.js';
import {DirectPayloadTooLargeError,DirectFrameAssembler,createDirectHostBufferBudget,encodeDirectPayload,DirectBufferBudget} from '../shared/direct-frames.js';
import {DirectWorkerPort,type DirectWorkerTransport,type DirectWorkerCallbacks} from './direct-worker-port.js';
import type {SessionOperationContext,SessionOperationResult} from './session-operations.js';
import type {ParsedDirectOperation} from '../shared/direct-protocol.js';
import type {ServerEvent} from '../shared/session-sync.js';
export interface DirectPrincipal {computerId:string;sessionId:string;origin:string;preview:boolean}
interface Options {
 config:DirectConfig|null;reason?:string;business?:DirectBusinessOptions;
 authorize(principal:DirectPrincipal):{csrfToken:string}|null;
 execute(operation:ParsedDirectOperation,context:SessionOperationContext):Promise<SessionOperationResult>;
 workerFactory?:(callbacks:DirectWorkerCallbacks)=>DirectWorkerTransport;
 now?:()=>number;
}
type HandlerOutcome={ok:true;result:SessionOperationResult}|{ok:false;error:unknown};
interface Peer {
 directoryEvents?:boolean;business?:boolean;maxFrameBytes:number;id:string;epoch:string;abort:AbortController;principal:DirectPrincipal;grant:string|null;grantExpiresAt:number;leaseExpiresAt:number;createdAt:number;
 disconnect:DirectDisconnectGrace;connected:boolean;authorized:boolean;pendingAuthorize:boolean;lastSeen:number;lastPing:number;pings:Map<string,number>;firstPong:number|null;pongCount:number;read:boolean;readyNotified:boolean;
 budget:DirectBufferBudget;assembler:DirectFrameAssembler;calls:Map<string,{cancelled:boolean}>;incoming:Set<string>;work:Promise<void>;eventPending:boolean;events:Map<string,ServerEvent>;candidates:number;controls:number;
}
const fail=(status:number)=>Object.assign(new Error('直连暂不可用，请重新连接。'),{status});
const same=(a:DirectPrincipal,b:DirectPrincipal)=>a.computerId===b.computerId&&a.sessionId===b.sessionId&&a.origin===b.origin&&a.preview===b.preview;
const eventSchema=z.discriminatedUnion('type',[
 z.object({type:z.literal('directory.changed')}).strict(),z.object({type:z.literal('state.changed')}).strict(),z.object({type:z.literal('heartbeat')}).strict(),
 z.object({type:z.literal('session.changed'),app:z.literal('codex'),threadId:z.string().uuid().optional()}).strict(),
 z.object({type:z.literal('documents.changed'),threadId:z.string().uuid().optional()}).strict(),
]);
/** The child only sees transport IDs; all authorization and application work stays here. */
export class DirectManager {
 private peers=new Map<string,Peer>();private rates=new Map<string,number[]>();private worker:DirectWorkerTransport|null=null;private ended=false;private unavailable=false;private executing=0;
 private hostBudget=new DirectBufferBudget(8*(DIRECT_LIMITS.peerBytes-DIRECT_LIMITS.workerBytes-DIRECT_LIMITS.ipcBytes));
 private business?:DirectBusinessManager;
 private timer:ReturnType<typeof setInterval>;private now:()=>number;
 constructor(private options:Options){this.now=options.now??Date.now;if(options.business)this.business=new DirectBusinessManager(options.business,{now:this.now,invalidate:()=>this.closeInvalid(),require:id=>{const p=this.peers.get(id);if(!p)throw fail(403);return this.require(p);},renew:id=>{const p=this.peers.get(id)!;this.require(p);return p.leaseExpiresAt=this.now()+300000;},drop:id=>{const p=this.peers.get(id);if(p)this.drop(p);},send:(id,channel,frame)=>{const port=this.port();if(!port.sendBusiness)throw fail(503);return port.sendBusiness(id,channel,frame);}});this.timer=setInterval(()=>this.tick(),1000);this.timer.unref();}
 capabilities():DirectCapabilities {const enabled=!!this.options.config?.enabled&&!this.ended&&!this.unavailable;return {enabled,directoryEvents:true,version:DIRECT_VERSION,operations:DIRECT_OPERATIONS,...(enabled&&this.business?{business:this.business.capabilities(),...(this.business.supportsDownloadRanges()?{downloadRanges:true}:{}),...(this.business.supportsUploadRanges()?{uploadRanges:true}:{})}:{}),stunServers:enabled?this.options.config!.stunServers:[],...(!enabled?{reason:this.unavailable?'worker-unavailable':this.options.reason??'disabled'}:{})};}
 private live(p:Peer):{csrfToken:string}|null {if(this.ended||!this.peers.has(p.id)||this.now()>=p.leaseExpiresAt)return null;try{return this.options.authorize(p.principal);}catch{return null;}}
 private require(p:Peer){const auth=this.live(p);if(!auth){this.drop(p);throw fail(403);}return auth;}
 private owned(principal:DirectPrincipal,id:string):Peer {const p=this.peers.get(id);if(!p||!same(p.principal,principal))throw fail(403);this.require(p);return p;}
 private port(){if(!this.worker)this.worker=(this.options.workerFactory??(callbacks=>new DirectWorkerPort(callbacks)))({onFrame:(id,channel,frame)=>{void this.onFrame(id,channel,frame);},onBusinessFrame:(id,channel,frame)=>{void this.onBusinessFrame(id,channel,frame);},onState:(id,state,details)=>this.onState(id,state,details),onExit:()=>{this.unavailable=true;for(const p of [...this.peers.values()])this.drop(p,false);this.worker=null;}});return this.worker;}
 async create(principal:DirectPrincipal,offer:unknown,negotiation?:{version:typeof BUSINESS_VERSION;maxFrameBytes:number}){
  if(negotiation&&(!this.business||negotiation.version!==BUSINESS_VERSION))throw fail(503);const maxFrameBytes=negotiation?businessFrameLimitSchema.parse(negotiation.maxFrameBytes):16384;
  if(!this.capabilities().enabled)throw fail(503);
  let authorized=false;try{authorized=!!this.options.authorize(principal);}catch{}if(!authorized)throw fail(403);
  const parsed=directOfferSchema.parse(offer),now=this.now();this.closeInvalid();
  for(const [key,times] of this.rates){const recent=times.filter(t=>now-t<60000);if(recent.length)this.rates.set(key,recent);else this.rates.delete(key);}
  const rate=this.rates.get(principal.sessionId)??[];
  if(this.peers.size>=8||[...this.peers.values()].filter(p=>p.principal.sessionId===principal.sessionId).length>=2||rate.length>=6)throw fail(429);
  if(this.rates.size>=1024&&!this.rates.has(principal.sessionId))throw fail(429);
  rate.push(now);this.rates.set(principal.sessionId,rate);
  const budget=createDirectHostBufferBudget(this.hostBudget);const p:Peer={disconnect:new DirectDisconnectGrace(()=>this.drop(p),undefined,this.now),maxFrameBytes,business:!!negotiation,id:randomUUID(),epoch:randomUUID(),abort:new AbortController(),principal:{...principal},grant:randomBytes(32).toString('base64url'),grantExpiresAt:now+60000,leaseExpiresAt:now+300000,createdAt:now,connected:false,authorized:false,pendingAuthorize:false,lastSeen:now,lastPing:0,pings:new Map(),firstPong:null,pongCount:0,read:false,readyNotified:false,budget,assembler:new DirectFrameAssembler(['request'],budget),calls:new Map(),incoming:new Set(),work:Promise.resolve(),eventPending:false,events:new Map(),candidates:0,controls:0};
  this.peers.set(p.id,p);if(negotiation)this.business!.attach(p);
  try{const answer=await this.port().open({peerId:p.id,offer:parsed.sdp,stunServers:this.options.config!.stunServers,...(negotiation?{version:BUSINESS_VERSION,maxFrameBytes}:{})});this.require(p);return {peerId:p.id,peerEpoch:p.epoch,grant:p.grant!,grantExpiresAt:p.grantExpiresAt,leaseExpiresAt:p.leaseExpiresAt,answer:{type:'answer' as const,sdp:answer.answer}};}catch(error){this.drop(p);throw error;}
 }
 async signal(principal:DirectPrincipal,id:string,signal:unknown){const p=this.owned(principal,id),parsed=directSignalSchema.parse(signal);p.candidates+=parsed.candidates.length;if(p.candidates>DIRECT_LIMITS.candidates){this.drop(p);throw fail(429);}const result=await this.port().signal(id,parsed.candidates);this.require(p);return directSignalSchema.parse(result);}
 async renew(principal:DirectPrincipal,id:string){const p=this.owned(principal,id);if(p.business||!p.authorized)throw fail(409);p.leaseExpiresAt=this.now()+300000;return {leaseExpiresAt:p.leaseExpiresAt};}
 remove(principal:DirectPrincipal,id:string){this.drop(this.owned(principal,id));}
 private drop(p:Peer,notify=true){if(!this.peers.delete(p.id))return;p.disconnect.close();this.business?.drop(p.id);p.abort.abort();p.grant=null;p.pendingAuthorize=false;p.assembler.clear();p.incoming.clear();for(const call of p.calls.values())call.cancelled=true;p.pings.clear();p.events.clear();if(notify)this.worker?.closePeer(p.id);}
 closeInvalid(){for(const p of [...this.peers.values()])if(!this.business?.acknowledgingLogout(p.id)&&!this.live(p))this.drop(p);}
 onState(id:string,state:DirectPeerState,details?:DirectStateDetails){const p=this.peers.get(id);if(!p)return;if(this.business?.acknowledgingLogout(id)&&!['failed','closed','disconnected'].includes(state))return;if(!this.live(p)||['failed','closed'].includes(state)||state==='connected'&&p.disconnect.suspended&&this.expiredHealth(p)){this.drop(p);return;}if(state==='connected'&&(!details?.localCandidateType||!details.remoteCandidateType||details.localCandidateType==='relay'||details.remoteCandidateType==='relay')){this.drop(p);return;}p.disconnect.update(state);if(!this.peers.has(id))return;if(p.business)this.business!.suspend(id,p.disconnect.suspended);if(state==='connected'&&details){
  if(p.business){this.business!.state(id,details.controlOpen===true&&details.interactionOpen===true&&details.bulkOpen===true,details.maxFrameBytes);return;}
  // ICE/DTLS connects before SCTP channel onOpen callbacks. Wait within the
  // handshake deadline; neither authorization nor business frames can run yet.
  p.connected=details.controlOpen===true&&details.dataOpen===true;
  if(p.connected&&p.pendingAuthorize)void this.authorizePending(p).catch(()=>this.drop(p));
 }}
 /** Chrome may send authorize before the native data-channel onOpen callback.
  * Hold one consumed grant; application authorization still waits for both host channels. */
 private async authorizePending(p:Peer){
  this.require(p);
  if(this.now()-p.createdAt>=DIRECT_SETUP_LIMITS.host)throw fail(403);
  if(!p.pendingAuthorize||!p.connected||p.disconnect.suspended||p.authorized)return;
  p.pendingAuthorize=false;p.authorized=true;
  await this.control(p,{type:'authorized',peerEpoch:p.epoch,leaseExpiresAt:p.leaseExpiresAt});
  await this.ping(p);
 }
 private async control(p:Peer,value:DirectControl){
  this.require(p);if(p.controls>=8)throw fail(429);p.controls++;
  try{await this.port().send(p.id,'control',encodeDirectControl(value));}finally{p.controls--;}
 }
 private async ping(p:Peer){const nonce=randomUUID(),now=this.now();p.lastPing=now;p.pings.set(nonce,now);await this.control(p,{type:'ping',peerEpoch:p.epoch,nonce});}
 private async notifyReady(p:Peer){if(this.ready(p)&&!p.readyNotified){p.readyNotified=true;await this.control(p,{type:'ready',peerEpoch:p.epoch});}}
 private ready(p:Peer){return p.authorized&&p.connected&&!p.disconnect.suspended&&p.read&&p.pongCount>=2;}
 async onBusinessFrame(id:string,channel:BusinessChannel,frame:BusinessFrame){const p=this.peers.get(id);if(!p)return;if(!p.business){this.drop(p);return;}await this.business!.frame(id,channel,frame);}
 async onFrame(id:string,channel:DirectChannel,frame:string):Promise<void>{const p=this.peers.get(id);if(!p)return;if(p.business){this.drop(p);return;}
  try {
   this.require(p);const parsed=parseDirectChannelFrame(channel,frame);p.lastSeen=this.now();
   if(channel==='control'){
    const value=parsed as DirectControl;if(value.peerEpoch!==p.epoch)throw fail(403);
    if(value.type==='authorize'){
     p.directoryEvents=value.directoryEvents;
     if(p.authorized||p.pendingAuthorize||this.now()-p.createdAt>=DIRECT_SETUP_LIMITS.host||!p.grant||this.now()>=p.grantExpiresAt||value.grant.length!==p.grant.length||!timingSafeEqual(Buffer.from(value.grant),Buffer.from(p.grant)))throw fail(403);
     p.grant=null;p.pendingAuthorize=true;if(p.connected)await this.authorizePending(p);return;
    }
    if(!p.authorized)throw fail(403);
    if(value.type==='ping'){await this.control(p,{type:'pong',peerEpoch:p.epoch,nonce:value.nonce});return;}
    if(value.type==='pong'){const sent=p.pings.get(value.nonce);if(sent===undefined)throw fail(403);p.pings.delete(value.nonce);if(p.firstPong===null){p.firstPong=this.now();p.pongCount=1;}else if(this.now()-p.firstPong>=1000)p.pongCount++;await this.notifyReady(p);return;}
    if(value.type==='cancel'){p.assembler.cancel(value.callId);p.incoming.delete(value.callId);const call=p.calls.get(value.callId);if(call)call.cancelled=true;return;}
    throw fail(400);
   }
   if(!p.authorized||!p.connected)throw fail(403);
   const chunk=parsed as import('../shared/direct-protocol.js').DirectFrame;
   if(chunk.index===0){if(p.calls.has(chunk.callId)||p.calls.size+p.incoming.size>=DIRECT_LIMITS.calls)throw fail(429);p.incoming.add(chunk.callId);}
   const assembled=p.assembler.accept(frame);if(!assembled)return;p.incoming.delete(assembled.callId);
   const request=directRequestSchema.parse(assembled.payload);
   if(request.callId!==assembled.callId||request.peerEpoch!==p.epoch)throw fail(403);
   if(p.calls.size>=DIRECT_LIMITS.calls||p.calls.has(request.callId))throw fail(429);
   const bytes=directByteLength(JSON.stringify(assembled.payload));p.budget.reserve(bytes);
   const call={cancelled:false};p.calls.set(request.callId,call);
   // Refusals retain the same call slot and byte reservation through send settlement.
   if(p.disconnect.suspended){try{await this.payload(p,'response',request.callId,{callId:request.callId,status:409,body:{code:'DIRECT_SUSPENDED',notDispatched:true,error:'直连暂时中断，本次请求尚未发送。'}},()=>!call.cancelled);}finally{p.calls.delete(request.callId);p.budget.release(bytes);}return;}
   const work=p.work.then(async()=>{
    try{if(call.cancelled)return;const auth=this.require(p);
     const result=request.operation.type==='send'&&!this.ready(p)?{status:409,body:{error:'直连尚未就绪。'}}:await this.executeHandler(request.operation,p.id,auth.csrfToken,p.abort.signal);
     if(call.cancelled)return;this.require(p);
     let tooLarge=false;
     try{await this.payload(p,'response',request.callId,{callId:request.callId,...result},()=>!call.cancelled);}
     catch(error){
      // Encoder checks UTF8 bytes before yielding the first frame. Only this
      // typed boundary can be replaced by a small correlated result.
      if(!(error instanceof DirectPayloadTooLargeError))throw error;
      tooLarge=true;const write=request.operation.type==='send';
      await this.payload(p,'response',request.callId,{callId:request.callId,status:write?502:413,body:{code:DIRECT_TOO_LARGE_CODE,error:write?DIRECT_TOO_LARGE_WRITE:DIRECT_TOO_LARGE_READ}},()=>!call.cancelled);
     }
     if(call.cancelled)return;
     if(!tooLarge&&request.operation.type!=='send'&&result.status>=200&&result.status<300){p.read=true;await this.notifyReady(p);}
    }finally{p.calls.delete(request.callId);p.budget.release(bytes);}
   });p.work=work.catch(()=>this.drop(p));await work;
  } catch {this.drop(p);}
 }
 /** Slots belong to underlying handlers, even after their peer is gone. The
  * settlement callbacks retain only this small detachable waiter, never a peer
  * or its queued batch. A timeout makes writes uncertain; it emits no result. */
 private executeHandler(operation:ParsedDirectOperation,peerId:string,csrfToken:string,signal:AbortSignal):Promise<SessionOperationResult>{
  if(signal.aborted||this.executing>=8)throw fail(503);
  // Retain identifiers and lifetime only, never the peer. A slow setup must
  // revalidate the session before dispatch, even between heartbeat ticks.
  const context:SessionOperationContext={accessMode:'public',csrfToken,signal,
   ...(operation.type==='send'?{publicSessionId:this.peers.get(peerId)?.principal.sessionId}:{}),
   assertAuthorized:()=>{
    const peer=this.peers.get(peerId);
    if(!peer||peer.abort.signal!==signal)throw fail(403);
    this.require(peer);
    signal.throwIfAborted();
   }
  };
  this.executing++;
  let handler:Promise<SessionOperationResult>;
  try{handler=Promise.resolve(this.options.execute(operation,context));}catch(error){handler=Promise.reject(error);}
  const waiter:{settle?:(outcome:HandlerOutcome)=>void}={};
  void handler.then(result=>{this.executing--;waiter.settle?.({ok:true,result});},error=>{this.executing--;waiter.settle?.({ok:false,error});});
  return new Promise((resolve,reject)=>{
   const finish=(outcome:HandlerOutcome)=>{
    if(!waiter.settle)return;waiter.settle=undefined;clearTimeout(timer);signal.removeEventListener('abort',abort);
    if(outcome.ok)resolve(outcome.result);else reject(outcome.error);
   };
   const abort=()=>finish({ok:false,error:fail(503)});
   const timer=setTimeout(abort,12000);timer.unref();waiter.settle=finish;
   signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
  });
 }
 private async payload(p:Peer,kind:'response'|'event',id:string,payload:unknown,active:()=>boolean=()=>true){
  for(const frame of encodeDirectPayload(kind,id,payload,p.budget)){this.require(p);if(!active())return;await this.port().send(p.id,'data',frame);}
 }
 hasPeers(){return this.peers.size>0;}
 broadcast(event:ServerEvent){this.business?.broadcast(event);const parsed=eventSchema.safeParse(event);if(!parsed.success)return;this.closeInvalid();for(const p of this.peers.values()){
  if(!this.ready(p)||(event.type==='directory.changed'&&!p.directoryEvents))continue;
  // Coalesce repeated advisory invalidations to their broader form, retaining
  // distinct event types in a fixed four-entry map while the receiver is slow.
  const previous=p.events.get(event.type);
  p.events.set(event.type,previous&&event.type==='session.changed'?{type:'session.changed',app:'codex'}:previous&&event.type==='documents.changed'?{type:'documents.changed'}:parsed.data);
  if(p.eventPending)continue;p.eventPending=true;
  const work=p.work.then(async()=>{try{
   while(p.events.size){this.require(p);const [key,value]=p.events.entries().next().value!;p.events.delete(key);await this.payload(p,'event',randomUUID(),value);}
  }finally{p.eventPending=false;}});p.work=work.catch(()=>this.drop(p));
 }}
 private expiredHealth(p:Peer){return [...p.pings.values()].some(sent=>this.now()-sent>=15000)||(p.authorized&&this.now()-p.lastSeen>=15000);}
 private tick(){for(const p of [...this.peers.values()]){
  if(p.business){if(this.business!.acknowledgingLogout(p.id))continue;if(!this.live(p)){this.drop(p);continue;}this.business!.tick(p.id);continue;}
  if(!this.live(p)||this.expiredHealth(p)||(!p.authorized&&this.now()-p.createdAt>=DIRECT_SETUP_LIMITS.host)){this.drop(p);continue;}
  if(p.authorized&&(this.now()-p.lastPing>=5000||(p.pongCount===1&&p.pings.size===0&&p.firstPong!==null&&this.now()-p.firstPong>=1000&&this.now()-p.lastPing>=1000)))void this.ping(p).catch(()=>this.drop(p));
 }}
 async close(){if(this.ended)return;this.ended=true;clearInterval(this.timer);for(const p of [...this.peers.values()])this.drop(p);this.rates.clear();const worker=this.worker;this.worker=null;await worker?.close();}
}
