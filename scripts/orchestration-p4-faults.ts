/** Explicit offline/live-harness dependency injection. Never enabled by HTTP or environment. */
import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { createOwnedProcess, type OwnedConnection, type OwnedCodexDependencies } from '../src/server/orchestration/codex-adapter.js';
import { fault, type RpcConnection, type RpcEvent } from '../src/server/orchestration/rpc-client.js';
import type { AgentAdapter, TurnResult } from '../src/server/orchestration/types.js';

type Mode = 'lost_ack' | 'drop_terminal' | 'interrupt' | 'kill_execution';
type Row = Record<string, unknown>;
const row = (value: unknown): Row => value !== null && typeof value === 'object' ? value as Row : {};
const terminal = (event: RpcEvent) => event.method === 'turn/completed' && ['completed', 'failed', 'interrupted'].includes(String(row(row(event.params).turn).status));
export interface P4FaultEvent { type: string; at: number; monotonicMs: number; threadId?: string; turnId?: string; status?: string; code?: string }
export interface P4FaultEvidence {
  mode: Mode;
  turnStartRequests: number;
  acknowledgementsObserved: number;
  reached: boolean;
  threadId: string | null;
  turnId: string | null;
  clientMessageId: string | null;
  events: P4FaultEvent[];
  truncated: boolean;
}
function persist(path: string, data: unknown) {
  if (!isAbsolute(path)) throw new Error('P4_ABSOLUTE_EVIDENCE_REQUIRED');
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(data) + '\n', { mode: 0o600 });
  renameSync(temporary, path);
}
export function createP4FaultGate(options: {
  mode: Mode;
  evidencePath: string;
  onReached?: (event: P4FaultEvent) => void;
  /** Tests may supply a real owned offline subprocess or protocol fixture. */
  processFactory?: NonNullable<OwnedCodexDependencies['processFactory']>;
}) {
  if (!['lost_ack', 'drop_terminal', 'interrupt', 'kill_execution'].includes(options.mode)) throw new Error('P4_FAULT_MODE_INVALID');
  const evidence: P4FaultEvidence = { mode: options.mode, turnStartRequests: 0, acknowledgementsObserved: 0,
    reached: false, threadId: null, turnId: null, clientMessageId: null, events: [], truncated: false };
  const log = (type: string, fields: Omit<P4FaultEvent, 'type' | 'at' | 'monotonicMs'> = {}) => {
    const event: P4FaultEvent = { type, at: Date.now(), monotonicMs: performance.now(), ...fields };
    if (evidence.events.length < 64) evidence.events.push(event); else evidence.truncated = true;
    persist(options.evidencePath, evidence);
    return event;
  };
  const reached = (type: string) => {
    evidence.reached = true;
    const event = log(type, { threadId: evidence.threadId!, turnId: evidence.turnId! });
    try { options.onReached?.({ ...event }); } catch { /* Observers do not change fault delivery. */ }
  };
  persist(options.evidencePath, evidence);
  const processFactory: NonNullable<OwnedCodexDependencies['processFactory']> = async launch => {
    const connection = await (options.processFactory ?? createOwnedProcess)(launch);
    const genuine = connection.rpc;
    const listeners = new Set<(event: RpcEvent) => void>();
    const beforeAck: RpcEvent[] = [];
    let targetThread: string | null = null, targetTurn: string | null = null;
    let started = false, completed = false, injected = false;
    let rejectAck: ((error: unknown) => void) | undefined;
    const matches = (event: RpcEvent) => Boolean(targetThread && targetTurn && row(event.params).threadId === targetThread && row(row(event.params).turn).id === targetTurn);
    const dropped = (event: RpcEvent) => options.mode === 'drop_terminal' && matches(event) && terminal(event);
    const maybeInject = () => {
      if (injected || !targetTurn) return;
      if (options.mode === 'lost_ack' && completed && rejectAck) {
        injected = true;
        reached('ack.withheld_then_disconnected');
        genuine.close();
        rejectAck(fault('RPC_CLOSED', 'P4 genuine acknowledgement withheld.'));
      } else if ((options.mode === 'interrupt' || options.mode === 'kill_execution') && started && !completed) {
        injected = true;
        if (options.mode === 'kill_execution') {
          if (!connection.ownedProcess) throw new Error('P4_OWNED_PROCESS_REQUIRED');
          connection.ownedProcess.signalOwned('SIGKILL');
          reached('execution.sigkill_sent');
        } else {
          log('interrupt.requested', { threadId: targetThread!, turnId: targetTurn });
          void genuine.request('turn/interrupt', { threadId: targetThread, turnId: targetTurn }).then(() => {
            reached('interrupt.acknowledged');
          }, error => log('interrupt.rejected', { code: String(row(error).code ?? 'UNKNOWN') }));
        }
      }
    };
    const route = (event: RpcEvent) => {
      if (matches(event)) {
        if (event.method === 'turn/started') { started = true; log('genuine.turn.started', { threadId: targetThread!, turnId: targetTurn! }); }
        if (terminal(event)) { completed = true; log('genuine.turn.completed', { threadId: targetThread!, turnId: targetTurn!, status: String(row(row(event.params).turn).status) }); }
        if (dropped(event)) { if (!injected) { injected = true; reached('terminal.dropped'); } return; }
      }
      for (const listener of listeners) listener(structuredClone(event));
      maybeInject();
    };
    const unsubscribe = genuine.onEvent(event => {
      if (targetThread && !targetTurn && row(event.params).threadId === targetThread && ['turn/started', 'turn/completed'].includes(event.method)) {
        if (beforeAck.length >= 32) { genuine.close(); throw new Error('P4_PRE_ACK_EVENT_LIMIT'); }
        beforeAck.push(event);
      } else route(event);
    });
    const wrapped: RpcConnection = {
      get cursor() { return genuine.cursor; },
      async request<T>(method: string, params?: unknown, requestOptions?: { timeoutMs?: number }): Promise<T> {
        if (method !== 'turn/start') return genuine.request<T>(method, params, requestOptions);
        if (evidence.turnStartRequests !== 0) throw fault('RPC_LIMIT', 'P4 fault targets exactly one turn.', 'not-sent');
        const input = row(params);
        targetThread = String(input.threadId);
        evidence.threadId = targetThread;
        evidence.clientMessageId = String(input.clientUserMessageId);
        evidence.turnStartRequests++;
        log('turn.start.forwarded');
        const response = await genuine.request<T>(method, params, requestOptions);
        const id = row(row(response).turn).id;
        if (typeof id !== 'string' || !id) throw fault('RPC_PROTOCOL_ERROR', 'P4 missing genuine turn binding.');
        targetTurn = id;
        evidence.turnId = id;
        evidence.acknowledgementsObserved++;
        log('genuine.ack.observed', { threadId: targetThread, turnId: id });
        // A completion queued before ACK proves this is no longer an in-flight
        // kill/interrupt target; do not act on an earlier buffered start alone.
        completed = beforeAck.some(event => matches(event) && terminal(event));
        for (const event of beforeAck.splice(0)) route(event);
        if (options.mode === 'lost_ack') {
          return new Promise<T>((_resolve, reject) => {
            rejectAck = reject;
            // Do not synthesize a response. Disconnect only after the real terminal.
            maybeInject();
          });
        }
        maybeInject();
        return response;
      },
      notify: (method, params) => genuine.notify(method, params),
      onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      waitForEvent: (predicate, waitOptions) => genuine.waitForEvent(event => !dropped(event) && predicate(event), waitOptions),
      close() { rejectAck?.(fault('RPC_CLOSED', 'P4 gate closed.')); genuine.close(); },
    };
    const result: OwnedConnection = { ...connection, rpc: wrapped, async stop() {
      unsubscribe(); wrapped.close(); await connection.stop();
    } };
    return result;
  };
  return { processFactory, snapshot: (): P4FaultEvidence => structuredClone(evidence) };
}

/** Holds the actual result at the adapter boundary, after real history validation. */
export function holdGenuineResult(adapter: AgentAdapter, options: { evidencePath: string; onHeld?: (result: TurnResult) => void }): AgentAdapter {
  let release: (() => void) | undefined;
  return {
    start: () => adapter.start(), createThread: () => adapter.createThread(), resumeThread: id => adapter.resumeThread(id),
    reconcile: (...args) => adapter.reconcile(...args), interrupt: (...args) => adapter.interrupt(...args),
    async runTurn(request, onAccepted) {
      const result = await adapter.runTurn(request, onAccepted);
      persist(options.evidencePath, { type: 'genuine.result.held', at: Date.now(), commandId: request.commandId,
        threadId: result.threadId, turnId: result.turnId, status: result.status,
        textSha256: createHash('sha256').update(result.text ?? '').digest('hex') });
      const held = new Promise<void>(resolve => { release = resolve; });
      options.onHeld?.(structuredClone(result));
      await held;
      throw fault('RPC_CLOSED', 'P4 held result was closed before application commit.');
    },
    async close() { release?.(); await adapter.close(); },
  };
}
