import { Buffer } from 'node:buffer';
import type { Readable, Writable } from 'node:stream';

export type Delivery = 'unknown' | 'not-sent';
export interface RpcFault extends Error { code: string; delivery: Delivery; rpcCode?: number }
export interface RpcEvent { method: string; params: unknown; sequence: number }
export interface RpcConnection {
  readonly cursor: number;
  request<T = unknown>(method: string, params?: unknown, options?: { timeoutMs?: number }): Promise<T>;
  notify(method: string, params?: unknown): void;
  onEvent(listener: (event: RpcEvent) => void): () => void;
  waitForEvent(predicate: (event: RpcEvent) => boolean, options?: { after?: number; timeoutMs?: number }): Promise<RpcEvent>;
  close(): void;
}
type RpcId = string | number | null;
type Message = { id?: RpcId; method?: string; params?: unknown; result?: unknown; error?: { code?: unknown; message?: string } };
type Pending = { resumeThreadId?:string; resolve: (value: unknown) => void; reject: (reason: unknown) => void; timer: ReturnType<typeof setTimeout> };
type Waiter = { predicate: (event: RpcEvent) => boolean; after: number; resolve: (event: RpcEvent) => void; reject: (reason: unknown) => void; timer?: ReturnType<typeof setTimeout> };
export interface RpcClientOptions { input: Readable; output: Writable; timeoutMs?: number; onRequest?: (method: string, params: unknown) => unknown | Promise<unknown> }


const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_QUEUED_BYTES = 2 * MAX_FRAME_BYTES;
const MAX_EVENTS = 256;
const MAX_EVENT_BYTES = 2 * MAX_FRAME_BYTES;
const MAX_PENDING = 128;
const MAX_SERVER_REQUESTS = 32;
const own = (value: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(value, key);
const validTimeout = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2 ** 31 - 1;
const validId = (value: unknown): value is RpcId => value === null || typeof value === 'string' && value.length <= 256
  || Number.isSafeInteger(value);
const copy = <T>(value: T): T => structuredClone(value);

export function fault(code: string, message: string, delivery: Delivery = 'unknown'): RpcFault {
  return Object.assign(new Error(message), { code, delivery });
}

/** Newline-delimited app-server JSON RPC. This class never retries a message. */
export class StdioRpcClient implements RpcConnection {
  #input: Readable;
  #output: Writable;
  #timeoutMs: number;
  #onRequest: RpcClientOptions['onRequest'];
  #closed = false;
  #sequence = 0;
  #nextId = 0;
  #partial = Buffer.alloc(0);
  #queuedBytes = 0;
  #pending = new Map<RpcId, Pending>();
  #waiters = new Set<Waiter>();
  #listeners = new Set<(event: RpcEvent) => void>();
  #events: { event: RpcEvent; bytes: number }[] = [];
  #eventBytes = 0;
  #serverRequests = new Map<RpcId, { timer?: ReturnType<typeof setTimeout> }>();
  #handlers: { data: (chunk: Buffer | string) => void; ended: () => void; failed: () => void };

  constructor({ input, output, timeoutMs = 10000, onRequest }: RpcClientOptions) {
    if (!input?.on || !input?.off || !output?.on || !output?.off || !output?.write
      || !validTimeout(timeoutMs) || onRequest !== undefined && typeof onRequest !== 'function') {
      throw fault('RPC_INVALID_INPUT', 'Invalid RPC client configuration.', 'not-sent');
    }
    this.#input = input;
    this.#output = output;
    this.#timeoutMs = timeoutMs;
    this.#onRequest = onRequest;
    const ended = () => this.#fail(fault('RPC_CLOSED', 'RPC transport closed before completion.'));
    const failed = () => this.#fail(fault('RPC_TRANSPORT_ERROR', 'RPC transport failed.'));
    this.#handlers = { data: chunk => this.#receive(chunk), ended, failed };
    input.on('data', this.#handlers.data);
    input.on('end', ended);
    input.on('close', ended);
    input.on('error', failed);
    output.on('close', ended);
    output.on('finish', ended);
    output.on('error', failed);
    if (input.destroyed || input.readableEnded || output.destroyed || output.writableEnded) ended();
  }

  get cursor() { return this.#sequence; }

  request<T = unknown>(method: string, params?: unknown, { timeoutMs = this.#timeoutMs }: { timeoutMs?: number } = {}): Promise<T> {
    if (this.#closed) return Promise.reject(this.#closedError());
    if (!validTimeout(timeoutMs)) return Promise.reject(fault('RPC_INVALID_INPUT', 'Invalid RPC timeout.', 'not-sent'));
    if (this.#pending.size >= MAX_PENDING) return Promise.reject(fault('RPC_LIMIT', 'Too many pending RPC requests.', 'not-sent'));
    const id = `orchestration-${++this.#nextId}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(fault('RPC_TIMEOUT', 'RPC request timed out; delivery is unknown.'));
      }, timeoutMs);
      const target=method==='thread/resume'&&params&&typeof params==='object'&&'threadId' in params?params.threadId:undefined;
      this.#pending.set(id, { ...(typeof target==='string'&&target.length>0&&target.length<=256?{resumeThreadId:target}:{}),resolve: (value) => resolve(value as T), reject, timer });
      try { this.#send({ id, method, ...(params === undefined ? {} : { params }) }); }
      catch (error) {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(error);
      }
    });
  }

  /** Enqueue a notification; asynchronous stream errors close the client. */
  notify(method: string, params?: unknown) {
    this.#send({ method, ...(params === undefined ? {} : { params }) });
  }

  onEvent(listener: (event: RpcEvent) => void) {
    if (typeof listener !== 'function') throw fault('RPC_INVALID_INPUT', 'Invalid RPC event listener.', 'not-sent');
    if (this.#closed) throw this.#closedError();
    if (this.#listeners.size >= MAX_PENDING) throw fault('RPC_LIMIT', 'Too many RPC event listeners.', 'not-sent');
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  waitForEvent(predicate: (event: RpcEvent) => boolean, { after = 0, timeoutMs = 60000 }: { after?: number; timeoutMs?: number } = {}): Promise<RpcEvent> {
    if (typeof predicate !== 'function' || !Number.isSafeInteger(after) || after < 0 || !validTimeout(timeoutMs)) {
      return Promise.reject(fault('RPC_INVALID_INPUT', 'Invalid RPC event wait.', 'not-sent'));
    }
    // Retained evidence remains readable after EOF, but a new wait cannot be opened.
    for (const { event } of this.#events) {
      if (event.sequence <= after) continue;
      try { if (predicate(copy(event))) return Promise.resolve(copy(event)); }
      catch { return Promise.reject(fault('RPC_PREDICATE_ERROR', 'RPC event predicate failed.', 'not-sent')); }
    }
    if (this.#closed) return Promise.reject(this.#closedError());
    if (this.#waiters.size >= MAX_PENDING) return Promise.reject(fault('RPC_LIMIT', 'Too many RPC event waits.', 'not-sent'));
    return new Promise((resolve, reject) => {
      const waiter: Waiter = { predicate, after, resolve, reject };
      waiter.timer = setTimeout(() => {
        this.#waiters.delete(waiter);
        reject(fault('RPC_EVENT_TIMEOUT', 'RPC event wait timed out.', 'not-sent'));
      }, timeoutMs);
      this.#waiters.add(waiter);
    });
  }

  close() {
    this.#fail(fault('RPC_CLOSED', 'RPC client closed before completion.'));
  }

  #closedError() { return fault('RPC_CLOSED', 'RPC transport is closed.', 'not-sent'); }

  #send(message: Message) {
    if (this.#closed) throw this.#closedError();
    if (own(message, 'method') && (typeof message.method !== 'string' || !message.method || message.method.length > 256)) {
      throw fault('RPC_INVALID_INPUT', 'Invalid RPC method.', 'not-sent');
    }
    let frame;
    try { frame = Buffer.from(`${JSON.stringify(message)}\n`); }
    catch { throw fault('RPC_INVALID_INPUT', 'RPC message could not be encoded.', 'not-sent'); }
    if (frame.length > MAX_FRAME_BYTES || this.#queuedBytes + frame.length > MAX_QUEUED_BYTES) {
      throw fault('RPC_LIMIT', 'RPC output exceeded its buffer limit.', 'not-sent');
    }
    this.#queuedBytes += frame.length;
    try {
      this.#output.write(frame, error => {
        this.#queuedBytes = Math.max(0, this.#queuedBytes - frame.length);
        if (error) this.#fail(fault('RPC_TRANSPORT_ERROR', 'RPC transport failed.'));
      });
    } catch {
      this.#queuedBytes = Math.max(0, this.#queuedBytes - frame.length);
      const error = fault('RPC_TRANSPORT_ERROR', 'RPC transport failed.');
      this.#fail(error);
      throw error;
    }
  }

  #receive(chunk: Buffer | string) {
    if (this.#closed) return;
    let bytes;
    try { bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); }
    catch { this.#fail(fault('RPC_PROTOCOL_ERROR', 'RPC input was not valid bytes.')); return; }
    let offset = 0;
    while (offset < bytes.length && !this.#closed) {
      const newline = bytes.indexOf(10, offset);
      const end = newline < 0 ? bytes.length : newline;
      const segment = bytes.subarray(offset, end);
      if (this.#partial.length + segment.length > MAX_FRAME_BYTES) {
        this.#fail(fault('RPC_LIMIT', 'RPC input exceeded its frame limit.'));
        return;
      }
      const line = this.#partial.length ? Buffer.concat([this.#partial, segment]) : segment;
      if (newline < 0) {
        // Copy the tail so a small unfinished frame cannot retain a huge chunk.
        this.#partial = Buffer.from(line);
        return;
      }
      this.#partial = Buffer.alloc(0);
      if (line.length) this.#frame(line);
      offset = end + 1;
    }
  }

  #frame(bytes: Buffer) {
    let message: Message;
    try {
      message = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error();
      if (own(message, 'method')) {
        if (typeof message.method !== 'string' || !message.method || message.method.length > 256
          || own(message, 'result') || own(message, 'error')) throw new Error();
        if (own(message, 'id')) {
          if (!validId(message.id)) throw new Error();
          this.#serverRequest(message);
        } else this.#event(message, bytes.length);
      } else {
        if (!own(message, 'id') || !validId(message.id) || own(message, 'result') === own(message, 'error')) throw new Error();
        const pending = this.#pending.get(message.id!);
        if (!pending) return; // Includes late responses to timed-out requests.
        this.#pending.delete(message.id!);
        clearTimeout(pending.timer);
        if (own(message, 'error')) {
          // Identify the app-server's exact rejection of this request. Keep all
          // untrusted remote text, including other thread identities, out of the ledger.
          const writerBusy=pending.resumeThreadId!==undefined&&message.error?.code===-32600
            &&message.error.message==='thread '+pending.resumeThreadId+' already has an active writer';
          const error = writerBusy?fault('CODEX_THREAD_WRITER_BUSY','The native thread already has an active writer.'):fault('RPC_REMOTE_ERROR', 'RPC request was rejected.');
          if (Number.isSafeInteger(message.error?.code)) error.rpcCode = message.error!.code as number;
          pending.reject(error);
        } else pending.resolve(message.result);
      }
    } catch { this.#fail(fault('RPC_PROTOCOL_ERROR', 'RPC input was not a valid protocol frame.')); }
  }

  #event(message: Message, bytes: number) {
    const event = { method: message.method!, params: message.params, sequence: ++this.#sequence };
    this.#events.push({ event, bytes });
    this.#eventBytes += bytes;
    while (this.#events.length > MAX_EVENTS || this.#eventBytes > MAX_EVENT_BYTES) {
      this.#eventBytes -= this.#events.shift()!.bytes;
    }
    for (const waiter of [...this.#waiters]) {
      if (event.sequence <= waiter.after) continue;
      try {
        if (!waiter.predicate(copy(event))) continue;
        this.#waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.resolve(copy(event));
      } catch {
        this.#waiters.delete(waiter);
        clearTimeout(waiter.timer);
        waiter.reject(fault('RPC_PREDICATE_ERROR', 'RPC event predicate failed.', 'not-sent'));
      }
    }
    for (const listener of [...this.#listeners]) {
      try { listener(copy(event)); } catch { /* Observers cannot break transport. */ }
    }
  }

  #serverRequest(message: Message) {
    const respond = (payload: Pick<Message, 'error' | 'result'>) => {
      if (this.#closed) return;
      try { this.#send({ id: message.id, ...payload }); }
      catch { this.#fail(fault('RPC_TRANSPORT_ERROR', 'RPC server response could not be sent.')); }
    };
    if (!this.#onRequest) {
      respond({ error: { code: -32601, message: 'Server requests are not enabled.' } });
      return;
    }
    if (this.#serverRequests.has(message.id!) || this.#serverRequests.size >= MAX_SERVER_REQUESTS) {
      respond({ error: { code: -32000, message: 'Server request limit reached.' } });
      return;
    }
    const active: { timer?: ReturnType<typeof setTimeout> } = {};
    const finish = (payload: Pick<Message, 'error' | 'result'>) => {
      if (this.#serverRequests.get(message.id!) !== active) return;
      this.#serverRequests.delete(message.id!);
      clearTimeout(active.timer);
      respond(payload);
    };
    active.timer = setTimeout(() => finish({ error: { code: -32000, message: 'Server request handling timed out.' } }), this.#timeoutMs);
    this.#serverRequests.set(message.id!, active);
    Promise.resolve().then(() => {
      if (this.#closed || this.#serverRequests.get(message.id!) !== active) return;
      return this.#onRequest!(message.method!, message.params);
    }).then(result => finish({ result: result === undefined ? null : result }),
      () => finish({ error: { code: -32603, message: 'Server request handling failed.' } }));
  }

  #fail(error: RpcFault) {
    if (this.#closed) return;
    this.#closed = true;
    const { data, ended, failed } = this.#handlers;
    this.#input.off('data', data);
    this.#input.off('end', ended);
    this.#input.off('close', ended);
    this.#output.off('close', ended);
    this.#output.off('finish', ended);
    // A failed write invokes its callback before emitting 'error'. Preserve
    // error listeners until each caller-owned stream closes, including EPIPE
    // emitted while the caller tears down a failed child process.
    for (const stream of new Set([this.#input, this.#output])) {
      if (stream.closed) stream.off('error', failed);
      else stream.once('close', () => stream.off('error', failed));
    }
    this.#partial = Buffer.alloc(0);
    this.#listeners.clear();
    for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    for (const waiter of this.#waiters) { clearTimeout(waiter.timer); waiter.reject(error); }
    for (const active of this.#serverRequests.values()) clearTimeout(active.timer);
    this.#pending.clear();
    this.#waiters.clear();
    this.#serverRequests.clear();
  }
}
