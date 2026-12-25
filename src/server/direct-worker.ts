import {DirectDisconnectGrace,DIRECT_SETUP_LIMITS} from '../shared/direct-lifecycle.js';
import {BUSINESS_VERSION,BUSINESS_CHANNELS,parseBusinessFrame,type BusinessChannel,type BusinessFrame} from '../shared/direct-business-protocol.js';
import {BusinessSendQueue} from '../shared/direct-binary-frames.js';
import type * as Native from 'node-datachannel';
import {nativeStunServers} from './direct-stun-servers.js';
import {DirectIceObservation,iceObservationSchema} from './direct-ice-observation.js';
import { DIRECT_CHANNELS, DIRECT_LIMITS, DIRECT_VERSION, directCandidateSchema, directCandidateTypeSchema, directOfferSchema, directStateDetailsSchema, parseDirectChannelFrame, type DirectCandidate, type DirectChannel, type DirectPeerState, type DirectStateDetails } from '../shared/direct-protocol.js';
import { DirectBufferBudget, DirectSendQueue } from '../shared/direct-frames.js';
import { directIpcBytes,directWorkerCommandSchema, directWorkerEventSchema, type DirectWorkerEvent } from './direct-worker-port.js';
interface Peer {
  version:typeof BUSINESS_VERSION|typeof DIRECT_VERSION;names:(DirectChannel|BusinessChannel)[];maxFrameBytes:number;pc: Native.PeerConnection; channels: Record<string, Native.DataChannel>; queues: Record<string,{enqueue(frame:BusinessFrame):Promise<void>;flush():void;close():void}>;
  disconnect:DirectDisconnectGrace;budget: DirectBufferBudget; local: DirectCandidate[]; localCount: number; remote: Set<string>; complete: boolean;
  open: Record<string, boolean>; timer: ReturnType<typeof setTimeout>; closed: boolean;
}
/** Executed only in the isolated child. Import/loading failures cannot crash the HTTP process. */
async function run(): Promise<void> {
  const observation=new DirectIceObservation();observation.enable(Number(process.env.MAC_BUTLER_ICE_OBSERVE_UNTIL));
  let observing=observation.active;
  const peers = new Map<string, Peer>();
  const isPeerEndpoint=(endpoint:string)=>{
    for(const peer of peers.values())for(const candidate of peer.remote){
      const parts=candidate.split(/\s+/),address=parts[4],port=parts[5];
      if(endpoint===`${address}:${port}`||endpoint===`[${address}]:${port}`)return true;
    }
    return false;
  };
  const nativeLog=(_level:Native.LogLevel,message:string)=>{try{observation.observe(message,isPeerEndpoint);}catch{}};
  let native: typeof Native;
  try { native = await import('node-datachannel'); native.initLogger(observing?'Verbose':'Fatal',nativeLog); native.preload(); }
  catch { process.exit(1); }
  const aggregateBudget=new DirectBufferBudget(DIRECT_LIMITS.peers*DIRECT_LIMITS.workerBytes);
  const candidateReservation=2*DIRECT_LIMITS.candidates*DIRECT_LIMITS.candidateBytes*2;
  let exiting = false, ipcBytes = 0;
  let lastObservation=0,lastObservationRevision=-1,observationPending=false,observationSamples=0;
  function observeHandshake(){
    if(observing&&(!observation.active||observationSamples>=512)){try{native.initLogger('Fatal',nativeLog);observing=false;}catch{}}
    const now=Date.now();if(exiting||!process.connected||!peers.size||observationPending||observationSamples>=512||lastObservationRevision===observation.revision||(observation.active&&now-lastObservation<1000))return;
    const counters=observation.snapshot();if(!counters)return;
    const parsed=iceObservationSchema.safeParse({activePeers:peers.size,counters});if(!parsed.success)return;
    const value={type:'ice-observation' as const,...parsed.data},bytes=directIpcBytes(value);
    // One small optional IPC item has its own allowance; it cannot consume business quota.
    if(bytes>2048||ipcBytes>=DIRECT_LIMITS.peerBytes)return;
    lastObservation=now;lastObservationRevision=observation.revision;observationPending=true;observationSamples++;
    try{process.send!(value,()=>{observationPending=false;});}
    catch{observationPending=false;}
  }
  function emit(event: DirectWorkerEvent, peer?: Peer): void {
    if (exiting || !process.connected) return;
    const value = directWorkerEventSchema.parse(event), bytes = directIpcBytes(value);
    if (ipcBytes + bytes > DIRECT_LIMITS.peerBytes) throw new Error('ipc-quota');
    peer?.budget.reserve(bytes); ipcBytes += bytes;
    try {
      process.send!(value, error => {
        ipcBytes -= bytes; peer?.budget.release(bytes);
        if (error) shutdown();
      });
    } catch { ipcBytes -= bytes; peer?.budget.release(bytes); shutdown(); }
  }
  function networkState(peer: Peer): DirectStateDetails {
    try {
      // libdatachannel uses "in-progress" where the browser API uses "gathering".
      const gathering:string=peer.pc.gatheringState();
      const parsed=directStateDetailsSchema.safeParse({iceState:peer.pc.iceState(),gatheringState:gathering==='in-progress'?'gathering':gathering});
      return parsed.success?parsed.data:{};
    }
    catch { return {}; } // Optional diagnostics must not interrupt state handling or cleanup.
  }
  function closePeer(peerId: string, reason: DirectStateDetails['reason'] = 'closed'): void {
    const peer = peers.get(peerId); if (!peer || peer.closed) return;
    const observedNetwork = networkState(peer);
    peer.closed = true; peers.delete(peerId); clearTimeout(peer.timer);peer.disconnect.close();
    peer.local.length=0;peer.remote.clear();peer.budget.release(candidateReservation);
    for (const name of peer.names) { peer.queues[name].close(); try { peer.channels[name].close(); } catch {} }
    try { peer.pc.close(); } catch {}
    try { emit({ type: 'state', peerId, state: 'closed', details: { reason,...observedNetwork } }); } catch { shutdown(); }
  }
  function shutdown(): void {
    if (exiting) return;
    exiting = true; clearInterval(flushTimer);
    for (const id of peers.keys()) closePeer(id);
    try { native.cleanup(); } catch {}
    process.exit(0);
  }
  function state(peerId: string, peer: Peer, value: DirectPeerState): void {
    if (peer.closed) return;
    const details: DirectStateDetails = peer.version===BUSINESS_VERSION?{controlOpen:peer.open.control,interactionOpen:peer.open.interaction,bulkOpen:peer.open.bulk,maxFrameBytes:Math.min(peer.maxFrameBytes,...peer.names.map(name=>peer.channels[name].maxMessageSize()||peer.maxFrameBytes))}:{ controlOpen: peer.open.control, dataOpen: peer.open.data };
    Object.assign(details,networkState(peer));
    if (value === 'connected') {
      const pair = peer.pc.getSelectedCandidatePair();
      if (!pair) { closePeer(peerId, 'native-error'); return; }
      const local = directCandidateTypeSchema.safeParse(pair.local.type), remote = directCandidateTypeSchema.safeParse(pair.remote.type);
      if (!local.success || !remote.success || local.data === 'relay' || remote.data === 'relay') { closePeer(peerId, 'native-error'); return; }
      details.localCandidateType = local.data; details.remoteCandidateType = remote.data;
    }
    try { emit({ type: 'state', peerId, state: value, details }, peer); } catch { closePeer(peerId, 'quota'); }
  }
  function embeddedCandidates(offer: string): Set<string> {
    const candidates = offer.split(/\r?\n/).filter(line => line.startsWith('a=candidate:')).map(line => line.slice(2));
    if (candidates.length > DIRECT_LIMITS.candidates) throw new Error('candidate-quota');
    for (const candidate of candidates) directCandidateSchema.parse({ candidate, sdpMid: '0' });
    return new Set(candidates);
  }
  async function open(id: string, peerId: string, offer: string, stunServers: string[],version:typeof BUSINESS_VERSION|typeof DIRECT_VERSION=DIRECT_VERSION,maxFrameBytes=16384): Promise<void> {
    if (peers.size >= DIRECT_LIMITS.peers || peers.has(peerId)) throw new Error('peer-quota');
    const remote = embeddedCandidates(directOfferSchema.parse({ type: 'offer', sdp: offer }).sdp);
    const pc = new native.PeerConnection(peerId, { iceServers: nativeStunServers(stunServers), maxMessageSize: maxFrameBytes, disableAutoNegotiation: true, enableIceTcp: false });
    const budget = new DirectBufferBudget(DIRECT_LIMITS.workerBytes,aggregateBudget);
    // Reserve two full candidate lists (local and remote), charging strings as UTF-16.
    try{budget.reserve(candidateReservation);}catch(error){pc.close();throw error;}
    const channels:Peer['channels']={},queues:Peer['queues']={};const names:Peer['names']=version===BUSINESS_VERSION?['control','interaction','bulk']:['control','data'];
    try {
      for (const name of names) {
        const config=version===BUSINESS_VERSION?BUSINESS_CHANNELS[name as BusinessChannel]:DIRECT_CHANNELS[name as DirectChannel];
        const channel = pc.createDataChannel(config.label, { id: config.id, negotiated: true, unordered: false, protocol: version });
        channels[name] = channel;
        if(version===BUSINESS_VERSION)queues[name]=new BusinessSendQueue(name as BusinessChannel,{bufferedAmount:()=>channel.bufferedAmount(),send:frame=>{parseBusinessFrame(name as BusinessChannel,frame,Math.min(maxFrameBytes,channel.maxMessageSize()||maxFrameBytes));return typeof frame==='string'?channel.sendMessage(frame):channel.sendMessageBinary(Buffer.from(frame));}},budget,maxFrameBytes);
        else{const queue=new DirectSendQueue(name as DirectChannel,{bufferedAmount:()=>channel.bufferedAmount(),send:frame=>channel.sendMessage(frame)},budget);queues[name]={enqueue:frame=>typeof frame==='string'?queue.enqueue(frame):Promise.reject(Error('v1-binary')),flush:()=>queue.flush(),close:()=>queue.close()};}
        channel.setBufferedAmountLowThreshold(name === 'data'||name==='bulk' ? DIRECT_LIMITS.dataLow : DIRECT_LIMITS.controlHigh / 4);
      }
    } catch { for (const queue of Object.values(queues)) queue.close();budget.release(candidateReservation); pc.close(); throw new Error('native-error'); }
    const peer: Peer = {disconnect:new DirectDisconnectGrace(()=>closePeer(peerId)),version,names,maxFrameBytes, pc, channels, queues, budget, local: [], localCount: 0, remote, complete: false, open:Object.fromEntries(names.map(name=>[name,false])), timer: setTimeout(() => closePeer(peerId, 'timeout'), DIRECT_SETUP_LIMITS.host), closed: false };
    peers.set(peerId, peer);
    for (const name of names) {
      const channel = channels[name];
      channel.onOpen(() => { peer.open[name] = true; if (peer.names.every(name=>peer.open[name])) clearTimeout(peer.timer); state(peerId, peer, pc.state()); });
      channel.onClosed(() => closePeer(peerId));
      channel.onError(() => closePeer(peerId, 'native-error'));
      channel.onBufferedAmountLow(() => queues[name].flush());
      channel.onMessage(frame => {
        if (peer.closed) return;
        try {
          if(version===BUSINESS_VERSION){const value=typeof frame==='string'?frame:new Uint8Array(frame);parseBusinessFrame(name as BusinessChannel,value,Math.min(maxFrameBytes,channel.maxMessageSize()||maxFrameBytes));emit({type:'frameV2',version:BUSINESS_VERSION,peerId,channel:name as BusinessChannel,frame:value},peer);}
          else{if(typeof frame!=='string')throw Error('binary-frame');parseDirectChannelFrame(name as DirectChannel,frame);emit({type:'frame',peerId,channel:name as DirectChannel,frame},peer);}
        } catch { closePeer(peerId, 'invalid-frame'); }
      });
    }
    pc.onDataChannel(channel => { try { channel.close(); } finally { closePeer(peerId, 'invalid-channel'); } });
    pc.onTrack(track => { try { track.close(); } finally { closePeer(peerId, 'invalid-channel'); } });
    pc.onStateChange(value => {
      if (value === 'failed' || value === 'closed') closePeer(peerId, value === 'failed' ? 'native-error' : 'closed');
      else if (value === 'new' || value === 'connecting' || value === 'connected' || value === 'disconnected') {peer.disconnect.update(value);state(peerId, peer, value);}
    });
    pc.onLocalCandidate((candidate, sdpMid) => {
      if (peer.closed) return;
      try { if (++peer.localCount > DIRECT_LIMITS.candidates) throw new Error('candidate-quota'); peer.local.push(directCandidateSchema.parse({ candidate: candidate.replace(/^a=/, ''), sdpMid })); }
      catch { closePeer(peerId, 'quota'); }
    });
    pc.onGatheringStateChange(value => { peer.complete = value === 'complete'; });
    pc.onLocalDescription((sdp, type) => {
      if (peer.closed || type !== 'answer') return;
      try { emit({ type: 'answer', id, answer: sdp }, peer); }
      catch { closePeer(peerId, 'native-error'); }
    });
    try { pc.setRemoteDescription(offer, 'offer'); pc.setLocalDescription('answer'); }
    catch { closePeer(peerId, 'native-error'); throw new Error('invalid-offer'); }
  }
  const flushTimer = setInterval(() => {
    try{observeHandshake();}catch{/* Optional counters must not affect native peer handling. */}
    for (const peer of peers.values()) for (const name of peer.names) if (peer.open[name]) peer.queues[name].flush();
  }, 50);
  process.on('message', (raw: unknown) => {
    const parsed = directWorkerCommandSchema.safeParse(raw);
    if (!parsed.success) { shutdown(); return; }
    const command = parsed.data;
    if (command.type === 'close') { shutdown(); return; }
    if (command.type === 'closePeer') { closePeer(command.peerId); return; }
    void (async () => {
      try {
        if (command.type === 'open') { await open(command.id, command.peerId, command.offer, command.stunServers,command.version,command.maxFrameBytes); return; }
        const peer = peers.get(command.peerId);
        if (!peer || peer.closed) throw new Error('closed');
        if (command.type === 'signal') {
          for (const candidate of command.candidates) {
            if (peer.remote.has(candidate.candidate)) continue;
            if (peer.remote.size >= DIRECT_LIMITS.candidates) { closePeer(command.peerId, 'quota'); throw new Error('quota'); }
            peer.remote.add(candidate.candidate); peer.pc.addRemoteCandidate(candidate.candidate, candidate.sdpMid);
          }
          emit({ type: 'signal', id: command.id, candidates: peer.local.splice(0), complete: peer.complete }, peer);
        } else {
          if((command.type==='sendV2')!==(peer.version===BUSINESS_VERSION))throw Error('mixed-version');
          if (!peer.open[command.channel]) throw new Error('closed');
          await peer.queues[command.channel].enqueue(command.frame);
          emit({ type: 'sent', id: command.id }, peer);
        }
      } catch {
        try { emit({ type: 'error', id: command.id, code: 'unavailable' }); } catch { shutdown(); }
      }
    })();
  });
  process.on('disconnect', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('uncaughtException', shutdown);
  process.on('unhandledRejection', shutdown);
}
if (process.argv.includes('--direct-worker') && process.send) void run();
