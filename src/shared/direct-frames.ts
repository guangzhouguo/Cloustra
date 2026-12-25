import { DIRECT_LIMITS, directByteLength, directFrameSchema, directIdSchema, directPayloadKindSchema, parseDirectChannelFrame, type DirectChannel, type DirectFrame, type DirectPayloadKind } from './direct-protocol.js';
const CHUNK_BYTES = 9 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const payloadLimit = (kind: DirectPayloadKind) => kind === 'request' ? DIRECT_LIMITS.requestBytes : DIRECT_LIMITS.responseBytes;

/** Share one budget between the receive assembler and both send queues of a peer. */
export class DirectBufferBudget {
  private used = 0;
  constructor(readonly limit: number = DIRECT_LIMITS.peerBytes,private readonly aggregate?:DirectBufferBudget) {}
  get bufferedBytes(): number { return this.used; }
  reserve(bytes: number): void {
    if (!Number.isSafeInteger(bytes) || bytes < 0 || this.used + bytes > this.limit) throw new Error('direct-buffer-quota');
    this.aggregate?.reserve(bytes);this.used += bytes;
  }
  release(bytes: number): void {const released=Math.min(this.used,Math.max(0,bytes));this.used-=released;this.aggregate?.release(released); }
}
/** Server uses the remaining 12.5MiB; the child and parent IPC each enforce their reserved partition. */
export function createDirectHostBufferBudget(aggregate?:DirectBufferBudget): DirectBufferBudget {
  return new DirectBufferBudget(DIRECT_LIMITS.peerBytes - DIRECT_LIMITS.workerBytes - DIRECT_LIMITS.ipcBytes,aggregate);
}
export class DirectPayloadTooLargeError extends Error {constructor(){super('direct-payload-too-large');}}
/** Consume incrementally, awaiting each send. A shared budget includes the encoded payload until exhausted/returned. */
export function* encodeDirectPayload(kind: DirectPayloadKind, callId: string, payload: unknown, budget = new DirectBufferBudget()): Generator<string, void, unknown> {
  directPayloadKindSchema.parse(kind); directIdSchema.parse(callId);
  let json: string | undefined = JSON.stringify(payload);
  payload = undefined;
  if (json === undefined) throw new Error('direct-invalid-payload');
  const bytes = encoder.encode(json);
  json = undefined;
  if (bytes.length > payloadLimit(kind)) throw new DirectPayloadTooLargeError();
  budget.reserve(bytes.length);
  try {
    const count = Math.ceil(bytes.length / CHUNK_BYTES);
    for (let index = 0; index < count; index++) {
      const chunk = bytes.subarray(index * CHUNK_BYTES, (index + 1) * CHUNK_BYTES);
      let binary = ''; for (const byte of chunk) binary += String.fromCharCode(byte);
      const frame = JSON.stringify({ type: 'chunk', kind, callId, index, count, bytes: bytes.length, data: btoa(binary) } satisfies DirectFrame);
      if (directByteLength(frame) > DIRECT_LIMITS.frameBytes) throw new Error('direct-frame-too-large');
      yield frame;
    }
  } finally { budget.release(bytes.length); }
}
export interface DirectAssembledPayload { kind: DirectPayloadKind; callId: string; payload: unknown }
interface Assembly { kind: DirectPayloadKind; count: number; next: number; bytes: Uint8Array; offset: number; created: number }
export class DirectFrameAssembler {
  private active = new Map<string, Assembly>();
  private completed = new Set<string>();
  private heldBytes = 0;
  constructor(private readonly kinds: readonly DirectPayloadKind[], private readonly budget = new DirectBufferBudget()) {}
  get bufferedBytes(): number { return this.heldBytes; }
  /** Any exception is a protocol violation: callers must close the peer and clear its buffers. */
  accept(serialized: string): DirectAssembledPayload | null {
    const frame = directFrameSchema.parse(parseDirectChannelFrame('data', serialized));
    if (!this.kinds.includes(frame.kind) || frame.bytes > payloadLimit(frame.kind) || this.completed.has(frame.callId) || frame.count !== Math.ceil(frame.bytes / CHUNK_BYTES)) throw new Error('direct-invalid-frame');
    for (const state of this.active.values()) if (Date.now() - state.created > 15000) throw new Error('direct-assembly-timeout');
    let state = this.active.get(frame.callId);
    if (!state) {
      if (frame.index !== 0 || this.active.size >= DIRECT_LIMITS.calls) throw new Error('direct-call-quota');
      this.budget.reserve(frame.bytes);
      try { state = { kind: frame.kind, count: frame.count, next: 0, bytes: new Uint8Array(frame.bytes), offset: 0, created: Date.now() }; }
      catch (error) { this.budget.release(frame.bytes); throw error; }
      this.active.set(frame.callId, state); this.heldBytes += frame.bytes;
    }
    if (state.next !== frame.index || state.kind !== frame.kind || state.count !== frame.count || state.bytes.length !== frame.bytes) throw new Error('direct-frame-order');
    const binary = atob(frame.data), expected = Math.min(CHUNK_BYTES, frame.bytes - frame.index * CHUNK_BYTES);
    if (binary.length !== expected || btoa(binary) !== frame.data) throw new Error('direct-frame-length');
    for (let i = 0; i < binary.length; i++) state.bytes[state.offset + i] = binary.charCodeAt(i);
    state.offset += binary.length; state.next++;
    if (state.next !== state.count) return null;
    this.active.delete(frame.callId); this.completed.add(frame.callId);
    // Replay protection is a recent-ID window; application requestId dedupe owns durable writes.
    if (this.completed.size > 4096) this.completed.delete(this.completed.values().next().value!);
    try { return { kind: frame.kind, callId: frame.callId, payload: JSON.parse(decoder.decode(state.bytes)) }; }
    finally { this.heldBytes -= state.bytes.length; this.budget.release(state.bytes.length); }
  }
  cancel(callId: string): void {
    const state = this.active.get(callId);
    if (state) { this.active.delete(callId); this.heldBytes -= state.bytes.length; this.budget.release(state.bytes.length); }
  }
  clear(): void { for (const id of this.active.keys()) this.cancel(id); this.completed.clear(); }
}
export interface DirectSendSink { bufferedAmount(): number; send(frame: string): boolean | void }
interface QueuedFrame { frame: string; bytes: number; charge: number; resolve(): void; reject(error: Error): void }
/** send(false) means accepted into native SCTP buffering, not failure. Never retry an accepted frame. */
export class DirectSendQueue {
  private queue: QueuedFrame[] = [];
  private queued = 0;
  private stopped = false;
  private paused = false;
  private readonly high: number;
  private readonly low: number;
  constructor(private readonly channel: DirectChannel, private readonly sink: DirectSendSink, private readonly budget = new DirectBufferBudget()) {
    this.high = channel === 'data' ? DIRECT_LIMITS.dataHigh : DIRECT_LIMITS.controlHigh;
    this.low = channel === 'data' ? DIRECT_LIMITS.dataLow : DIRECT_LIMITS.controlHigh / 4;
    // Reserve native buffering headroom for the lifetime of this queue.
    this.budget.reserve(this.high);
  }
  get bufferedBytes(): number { return this.queued; }
  enqueue(frame: string): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.stopped) { reject(new Error('direct-queue-closed')); return; }
      try {
        parseDirectChannelFrame(this.channel, frame);
        const bytes = directByteLength(frame), charge = bytes * 2;
        if (this.channel === 'control' && this.queued + bytes > DIRECT_LIMITS.controlHigh) throw new Error('direct-control-quota');
        this.budget.reserve(charge); this.queued += bytes;
        this.queue.push({ frame, bytes, charge, resolve, reject }); this.flush();
      } catch { reject(new Error('direct-send-rejected')); }
    });
  }
  flush(): void {
    if (this.stopped) return;
    try {
      let amount = this.sink.bufferedAmount();
      if (!Number.isFinite(amount) || amount < 0 || amount > this.high) throw new Error('direct-buffer-overflow');
      if (this.paused && amount > this.low) return;
      this.paused = false;
      while (this.queue.length) {
        const next = this.queue[0];
        if (amount + next.bytes > this.high) { this.paused = true; return; }
        this.sink.send(next.frame);
        this.queue.shift(); this.queued -= next.bytes; this.budget.release(next.charge); next.resolve();
        amount = this.sink.bufferedAmount();
        if (!Number.isFinite(amount) || amount < 0 || amount > this.high) throw new Error('direct-buffer-overflow');
      }
    } catch { this.close(new Error('direct-channel-send-failed')); }
  }
  close(error = new Error('direct-queue-closed')): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const pending of this.queue.splice(0)) { this.budget.release(pending.charge); pending.reject(error); }
    this.queued = 0; this.budget.release(this.high);
  }
}
