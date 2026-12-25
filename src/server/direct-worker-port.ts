import {DIRECT_SETUP_LIMITS} from '../shared/direct-lifecycle.js';
import {serialize} from 'node:v8';
import {BUSINESS_VERSION,businessFrameLimitSchema,parseBusinessFrame,type BusinessChannel,type BusinessFrame} from '../shared/direct-business-protocol.js';
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { z } from 'zod';
import {iceObservationSchema,type IceObservation} from './direct-ice-observation.js';
import { DIRECT_LIMITS, directAnswerSchema, directByteLength, directCandidatesSchema, directIdSchema, directOfferSchema, directPeerStateSchema, directSignalSchema, directStateDetailsSchema, directStunServersSchema, parseDirectChannelFrame, type DirectCandidate, type DirectChannel, type DirectPeerState, type DirectStateDetails } from '../shared/direct-protocol.js';
export type { DirectCandidate, DirectChannel, DirectPeerState, DirectStateDetails } from '../shared/direct-protocol.js';
const channelSchema = z.enum(['control', 'data']);
const frameFields = { peerId: directIdSchema, channel: channelSchema, frame: z.string().max(DIRECT_LIMITS.frameBytes).refine(value => directByteLength(value) <= DIRECT_LIMITS.frameBytes) };
const validFrame = (value: { channel: DirectChannel; frame: string }) => { try { parseDirectChannelFrame(value.channel, value.frame); return true; } catch { return false; } };
const businessFields={version:z.literal(BUSINESS_VERSION),peerId:directIdSchema,channel:z.enum(['control','interaction','bulk']),frame:z.union([z.string().max(16384),z.instanceof(Uint8Array).refine(v=>v.byteLength<=16384)])};
const validBusiness=(value:{channel:BusinessChannel;frame:BusinessFrame})=>{try{parseBusinessFrame(value.channel,value.frame);return true;}catch{return false;}};
export function directIpcBytes(value:unknown){return serialize(value).byteLength*2;}
export const directWorkerCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('open'), id: directIdSchema, peerId: directIdSchema, offer: directOfferSchema.shape.sdp, stunServers: directStunServersSchema,version:z.literal(BUSINESS_VERSION).optional(),maxFrameBytes:businessFrameLimitSchema.optional() }).strict(),
  z.object({ type: z.literal('signal'), id: directIdSchema, peerId: directIdSchema, candidates: directCandidatesSchema }).strict(),
  z.object({ type: z.literal('send'), id: directIdSchema, ...frameFields }).strict().refine(validFrame),
  z.object({type:z.literal('sendV2'),id:directIdSchema,...businessFields}).strict().refine(validBusiness),
  z.object({ type: z.literal('closePeer'), peerId: directIdSchema }).strict(),
  z.object({ type: z.literal('close') }).strict(),
]);
export type DirectWorkerCommand = z.infer<typeof directWorkerCommandSchema>;
export const directWorkerEventSchema = z.discriminatedUnion('type', [
  z.object({type:z.literal('ice-observation'),...iceObservationSchema.shape}).strict(),
  z.object({ type: z.literal('answer'), id: directIdSchema, answer: directAnswerSchema.shape.sdp }).strict(),
  z.object({ type: z.literal('signal'), id: directIdSchema, ...directSignalSchema.shape }).strict(),
  z.object({ type: z.literal('sent'), id: directIdSchema }).strict(),
  z.object({ type: z.literal('error'), id: directIdSchema, code: z.enum(['unavailable', 'invalid', 'quota', 'closed']) }).strict(),
  z.object({ type: z.literal('frame'), ...frameFields }).strict().refine(validFrame),
  z.object({type:z.literal('frameV2'),...businessFields}).strict().refine(validBusiness),
  z.object({ type: z.literal('state'), peerId: directIdSchema, state: directPeerStateSchema, details: directStateDetailsSchema.optional() }).strict(),
]);
export type DirectWorkerEvent = z.infer<typeof directWorkerEventSchema>;
export interface DirectWorkerCallbacks { onIceObservation?(sample:IceObservation):void;onBusinessFrame?(peerId:string,channel:BusinessChannel,frame:BusinessFrame):void; onFrame(peerId: string, channel: DirectChannel, frame: string): void; onState(peerId: string, state: DirectPeerState, details?: DirectStateDetails): void; onExit(): void }
export interface DirectWorkerOpen { version?:typeof BUSINESS_VERSION;maxFrameBytes?:number;peerId: string; offer: string; stunServers: string[] }
export interface DirectWorkerTransport {
  open(options: DirectWorkerOpen): Promise<{ answer: string }>;
  signal(peerId: string, candidates: DirectCandidate[]): Promise<{ candidates: DirectCandidate[]; complete: boolean }>;
  send(peerId: string, channel: DirectChannel, frame: string): Promise<void>;
  sendBusiness?(peerId:string,channel:BusinessChannel,frame:BusinessFrame):Promise<void>;
  closePeer(peerId: string): void;
  close(): Promise<void>;
}
interface Outgoing { command?: DirectWorkerCommand; bytes: number; drained: boolean; settled: boolean; timer: ReturnType<typeof setTimeout> }
interface Pending { expected: 'answer' | 'signal' | 'sent'; peerId: string; outgoing: Outgoing; resolve(value: DirectWorkerEvent): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
/** The parent never imports native code or passes application identity to the child. */
export class DirectWorkerPort implements DirectWorkerTransport {
  private child: ChildProcess | null = null;
  private ended = false;
  private closing = false;
  private pending = new Map<string, Pending>();
  private outgoing = new Set<Outgoing>();
  private outbox: Outgoing[] = [];
  private ipcBytes = 0;
  private blocked: Outgoing | null = null;
  private pumping = false;
  private peerIds = new Set<string>();
  private closeWaiters: (() => void)[] = [];
  constructor(private readonly callbacks: DirectWorkerCallbacks, observation:{observeUntil?:number}={}) {
    const source = import.meta.url.endsWith('.ts');
    const worker = new URL(source ? './direct-worker.ts' : './direct-worker.js', import.meta.url);
    try {
      this.child = fork(fileURLToPath(worker), ['--direct-worker'], {
        cwd: dirname(fileURLToPath(worker)), execArgv: source ? ['--import', 'tsx'] : [],
        env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'C', NODE_ENV: 'production',...(Number.isSafeInteger(observation.observeUntil)&&observation.observeUntil!>Date.now()&&observation.observeUntil!-Date.now()<=7200000?{MAC_BUTLER_ICE_OBSERVE_UNTIL:String(observation.observeUntil)}:{}) },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced',
      });
      this.child.on('message', message => this.receive(message));
      this.child.on('error', () => this.fail());
      this.child.on('exit', () => this.finish());
      this.child.on('disconnect', () => this.fail());
    } catch { queueMicrotask(() => this.finish()); }
  }
  private finish(): void {
    if (this.ended) return;
    this.ended = true;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('direct-worker-unavailable')); }
    this.pending.clear(); this.peerIds.clear();
    for (const outgoing of this.outgoing) clearTimeout(outgoing.timer);
    this.outgoing.clear(); this.outbox = []; this.ipcBytes = 0; this.blocked = null;
    try { this.callbacks.onExit(); } catch { /* A consumer cannot prevent cleanup. */ }
    for (const resolve of this.closeWaiters.splice(0)) resolve();
  }
  private fail(): void { if (this.ended) return; this.child?.kill('SIGKILL'); this.finish(); }
  private receive(message: unknown): void {
    if (this.ended) return;
    // Optional telemetry is never allowed to close a business transport.
    if(message&&typeof message==='object'&&'type' in message&&message.type==='ice-observation'){
      const sample=directWorkerEventSchema.safeParse(message);
      if(!this.closing&&sample.success&&sample.data.type==='ice-observation')try{this.callbacks.onIceObservation?.({activePeers:sample.data.activePeers,counters:sample.data.counters});}catch{}
      return;
    }
    const parsed = directWorkerEventSchema.safeParse(message);
    if (!parsed.success) { this.fail(); return; }
    const event = parsed.data;
    if(event.type==='ice-observation')return;
    if (event.type === 'frame' || event.type === 'frameV2' || event.type === 'state') {
      if (!this.peerIds.has(event.peerId) || this.closing) return;
      try {
        if(event.type==='frameV2')this.callbacks.onBusinessFrame?.(event.peerId,event.channel,event.frame);
        else if (event.type === 'frame') this.callbacks.onFrame(event.peerId, event.channel, event.frame);
        else { this.callbacks.onState(event.peerId, event.state, event.details); if (event.state === 'closed') this.closePeer(event.peerId); }
      } catch { this.closePeer(event.peerId); }
      return;
    }
    const pending = this.pending.get(event.id);
    if (!pending) return; // A close may have cancelled a response already in the IPC pipe.
    this.pending.delete(event.id); clearTimeout(pending.timer);
    this.settle(pending.outgoing);
    if (event.type === 'error') pending.reject(new Error(`direct-worker-${event.code}`));
    else if (event.type !== pending.expected) { pending.reject(new Error('direct-worker-invalid')); this.fail(); }
    else pending.resolve(event);
  }
  /** A reservation outlives cancellation: release only after both IPC drain and request settlement. */
  private reserve(command: DirectWorkerCommand, settled: boolean): Outgoing {
    if (this.ended || !this.child?.connected) throw new Error('direct-worker-unavailable');
    directWorkerCommandSchema.parse(command);
    const bytes = directIpcBytes(command);
    if (this.ipcBytes + bytes > DIRECT_LIMITS.ipcBytes || this.outgoing.size >= 256) throw new Error('direct-worker-quota');
    const timer = setTimeout(() => this.fail(), 12000); timer.unref();
    const outgoing: Outgoing = { command, bytes, drained: false, settled, timer };
    this.ipcBytes += bytes; this.outgoing.add(outgoing); this.outbox.push(outgoing);
    return outgoing;
  }
  private release(outgoing: Outgoing): void {
    if (outgoing.drained && outgoing.settled && this.outgoing.delete(outgoing)) this.ipcBytes -= outgoing.bytes;
  }
  private settle(outgoing: Outgoing): void { outgoing.settled = true; this.release(outgoing); }
  private pump(): void {
    if (this.pumping || this.ended || this.blocked) return;
    this.pumping = true;
    try {
      while (!this.ended && !this.blocked && this.outbox.length) {
        const outgoing = this.outbox.shift()!, command = outgoing.command!;
        outgoing.command = undefined;
        const acceptsMore = this.child!.send(command, error => {
          if (this.ended) return;
          if (error) { this.fail(); return; }
          outgoing.drained = true; clearTimeout(outgoing.timer);
          if (this.blocked === outgoing) this.blocked = null;
          this.release(outgoing); this.pump();
        });
        // false still means this command was accepted; resume only when its callback drains it.
        // A synchronous callback (e.g. an adapter) may already have drained the command.
        if (!acceptsMore && !outgoing.drained) this.blocked = outgoing;
      }
    } catch { this.fail(); }
    finally { this.pumping = false; }
  }
  private transmit(command: DirectWorkerCommand): void { this.reserve(command, true); this.pump(); }
  private request(command: Extract<DirectWorkerCommand, { id: string }>, expected: Pending['expected']): Promise<DirectWorkerEvent> {
    return new Promise((resolve, reject) => {
      try {
        directWorkerCommandSchema.parse(command);
        if (this.ended || !this.child?.connected) { reject(new Error('direct-worker-unavailable')); return; }
        if (this.closing || this.pending.size >= 256) throw new Error('direct-worker-quota');
        const outgoing = this.reserve(command, false);
        const timer = setTimeout(() => { this.closePeer(command.peerId); }, command.type === 'open' ? DIRECT_SETUP_LIMITS.host : 12000); timer.unref();
        this.pending.set(command.id, { expected, peerId: command.peerId, outgoing, resolve, reject, timer });
        this.pump();
      } catch { reject(new Error('direct-worker-invalid-or-quota')); }
    });
  }
  async open(options: DirectWorkerOpen): Promise<{ answer: string }> {
    directWorkerCommandSchema.parse({ type: 'open', id: randomUUID(), ...options });
    if (this.peerIds.has(options.peerId) || this.peerIds.size >= DIRECT_LIMITS.peers) throw new Error('direct-worker-quota');
    this.peerIds.add(options.peerId);
    try {
      const event = await this.request({ type: 'open', id: randomUUID(), ...options }, 'answer');
      if (event.type !== 'answer') throw new Error('direct-worker-invalid');
      return { answer: event.answer };
    } catch (error) { this.closePeer(options.peerId); throw error; }
  }
  async signal(peerId: string, candidates: DirectCandidate[]): Promise<{ candidates: DirectCandidate[]; complete: boolean }> {
    if (!this.peerIds.has(peerId)) throw new Error('direct-worker-closed');
    const event = await this.request({ type: 'signal', id: randomUUID(), peerId, candidates }, 'signal');
    if (event.type !== 'signal') throw new Error('direct-worker-invalid');
    return { candidates: event.candidates, complete: event.complete };
  }
  async send(peerId: string, channel: DirectChannel, frame: string): Promise<void> {
    if (!this.peerIds.has(peerId)) throw new Error('direct-worker-closed');
    await this.request({ type: 'send', id: randomUUID(), peerId, channel, frame }, 'sent');
  }
  async sendBusiness(peerId:string,channel:BusinessChannel,frame:BusinessFrame){if(!this.peerIds.has(peerId))throw Error('direct-worker-closed');await this.request({type:'sendV2',version:BUSINESS_VERSION,id:randomUUID(),peerId,channel,frame:typeof frame==='string'?frame:new Uint8Array(frame)},'sent');}
  closePeer(peerId: string): void {
    if (!this.peerIds.delete(peerId)) return;
    for (const [id, pending] of this.pending) if (pending.peerId === peerId) { clearTimeout(pending.timer); pending.reject(new Error('direct-worker-closed')); this.pending.delete(id); this.settle(pending.outgoing); }
    try { this.transmit({ type: 'closePeer', peerId }); } catch { this.fail(); }
  }
  async close(): Promise<void> {
    if (this.ended) return;
    const completed = new Promise<void>(resolve => this.closeWaiters.push(resolve));
    if (!this.closing) {
      this.closing = true;
      try { this.transmit({ type: 'close' }); } catch { this.fail(); }
    }
    const timer = setTimeout(() => this.fail(), 1000); timer.unref();
    await completed; clearTimeout(timer);
  }
}
