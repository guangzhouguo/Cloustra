import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrchestrationRuntime, type AdapterFactory, type RuntimeOptions, type RuntimeProgress } from '../src/server/orchestration/runtime.js';
import { OrchestrationStore } from '../src/server/orchestration/store.js';
import type { AgentAdapter, CommandRecord, ReconciledTurn, TurnResult } from '../src/server/orchestration/types.js';

const stores: OrchestrationStore[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const store of stores.splice(0)) store.close(); });
const fault = (code: string) => Object.assign(new Error(code), { code });
function deferred<T = void>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}
type Stage = 'prepareRecovery' | 'start' | 'createThread' | 'resumeThread';
interface Options { stage?: Stage; workers?: number; resumedMain?: boolean; delayedAck?: boolean; interruptFails?: boolean; closeFails?: boolean }
function fixture(options: Options = {}) {
  let now = 1000;
  const store = new OrchestrationStore(':memory:', { now: () => now }); stores.push(store);
  const run = store.createRun({ objective: 'A bounded synthetic cancellation test.', limits: { maxParallelWorkers: 2 } });
  if (options.workers || options.resumedMain) {
    const lease = store.acquireLease(run.id, 'seed', 30000);
    const [main] = store.schedule(lease, [], [{ role: 'main', dedupeKey: 'main:1', input: 'Delegate supplied numbers.' }]);
    store.claimCommand(lease, main.id); store.bindThread(lease, main.id, 'seed-main'); store.beginSubmission(lease, main.id); store.ackCommand(lease, main.id, 'seed-turn');
    for (let n = 0; n < (options.workers ?? 0); n++) store.delegate({ runId: run.id, owner: lease.owner, epoch: lease.epoch, commandId: main.id }, {
      requestId: `delegate-${n}`, taskKey: `number-${n}`, capability: 'analysis', instruction: 'Compute 2 + 2.', acceptance: 'Show the sum 4.',
    });
    store.finishCommand(lease, main.id, { status: 'completed', text: '{"status":"waiting","summary":"Work prepared."}' });
    store.releaseLease(lease);
  }
  const stageReached = deferred(), releaseStage = deferred(), firstAdapter = deferred(), allSubmitted = deferred(), allAcked = deferred();
  const count = options.workers ?? 1, progress: RuntimeProgress[] = [];
  const metrics = { recovery: 0, start: 0, create: 0, resume: 0, runTurn: 0, closes: [] as string[], interrupts: [] as { commandId: string; threadId: string; turnId: string }[], reconciles: [] as { threadId: string; clientId: string; turnId: string | null }[] };
  const handles: { command: CommandRecord; turnId: string; ack: ReturnType<typeof deferred<void>>; result: ReturnType<typeof deferred<TurnResult>>; adapter: AgentAdapter; threadId?: string }[] = [];
  let acknowledged = 0, reconciliation: ReconciledTurn = { kind: 'not_found' };
  async function stage(name: Stage) { if (options.stage === name) { stageReached.resolve(); await releaseStage.promise; } }
  const factory: AdapterFactory = Object.assign((command: CommandRecord) => {
    const ack = deferred(), result = deferred<TurnResult>(), turnId = `turn-${command.id}`;
    const handle = { command, turnId, ack, result, adapter: undefined as unknown as AgentAdapter, threadId: undefined as string | undefined };
    const adapter: AgentAdapter = {
      async start() { metrics.start++; await stage('start'); },
      async createThread() { metrics.create++; await stage('createThread'); return `thread-${command.id}`; },
      async resumeThread() { metrics.resume++; await stage('resumeThread'); },
      async runTurn(request, accepted) {
        metrics.runTurn++; handle.threadId = request.threadId;
        if (metrics.runTurn === count) allSubmitted.resolve();
        if (options.delayedAck) await ack.promise;
        await accepted(turnId); acknowledged++; if (acknowledged === count) allAcked.resolve();
        return result.promise;
      },
      async reconcile(threadId, clientId, exact) { metrics.reconciles.push({ threadId, clientId, turnId: exact }); return reconciliation; },
      async interrupt(threadId, exact) { metrics.interrupts.push({ commandId: command.id, threadId, turnId: exact }); if (options.interruptFails) throw fault('RPC_INTERRUPT_FAILED'); },
      async close() { metrics.closes.push(command.id); if (options.closeFails) throw fault('OWNED_CLEANUP_FAILED'); },
    };
    handle.adapter = adapter; handles.push(handle); firstAdapter.resolve(); return adapter;
  }, { async prepareRecovery() { metrics.recovery++; await stage('prepareRecovery'); } });
  const runtime = new OrchestrationRuntime(store, factory, { maxBatches: 1, onProgress: event => progress.push(event) });
  const persistCancel = () => store.requestUiCancel(run.id, { requestId: 'cancel-once', reason: 'Stop this synthetic run.' });
  return { store, run, runtime, factory, handles, metrics, progress, stageReached, releaseStage, firstAdapter, allSubmitted, allAcked, persistCancel,
    terminal(index = 0, status: TurnResult['status'] = 'completed', text: string | null = 'late text that is deliberately not business JSON') {
      const handle = handles[index]; handle.result.resolve({ threadId: handle.threadId!, turnId: handle.turnId, status, text });
    },
    reconcileAs(value: ReconciledTurn) { reconciliation = value; },
    expire() { now += 30001; },
    recoveryRuntime(options: RuntimeOptions = {}) { return new OrchestrationRuntime(store, factory, { reconcileOnly: true, ...options }); },
  };
}

describe('P9 durable whole-run cancellation runtime', () => {
  it('requires a committed cancellation and an exact run binding before touching adapters', async () => {
    const f = fixture();
    await expect(f.runtime.requestCancellation(f.run.id)).rejects.toMatchObject({ code: 'CANCELLATION_NOT_COMMITTED' });
    expect(f.metrics.runTurn).toBe(0); expect(f.metrics.closes).toEqual([]);
    f.persistCancel(); await f.runtime.requestCancellation(f.run.id);
    const other = f.store.createRun({ objective: 'Another isolated run.' }); f.store.requestUiCancel(other.id, { requestId: 'other-cancel', reason: 'Stop other.' });
    await expect(f.runtime.requestCancellation(other.id)).rejects.toMatchObject({ code: 'CANCELLATION_RUN_MISMATCH' });
    await expect(f.runtime.drain(other.id)).rejects.toMatchObject({ code: 'RUNTIME_RUN_MISMATCH' });
  });

  it('latches cancellation before drain enters and starts neither recovery nor a model', async () => {
    const f = fixture(); f.persistCancel(); await f.runtime.requestCancellation(f.run.id);
    const snapshot = await f.runtime.drain(f.run.id);
    expect(snapshot.run.status).toBe('cancelled'); expect(snapshot.commands).toEqual([]);
    expect(f.metrics).toMatchObject({ recovery: 0, start: 0, create: 0, runTurn: 0 });
    await f.runtime.requestCancellation(f.run.id); expect(f.metrics.interrupts).toEqual([]);
  });

  it.each(['prepareRecovery', 'start', 'createThread', 'resumeThread'] as const)('cancels while %s is pending without leaking a turn/start', async stage => {
    const f = fixture({ stage, resumedMain: stage === 'resumeThread' });
    const draining = f.runtime.drain(f.run.id); await f.stageReached.promise;
    f.persistCancel(); await f.runtime.requestCancellation(); f.releaseStage.resolve();
    const snapshot = await draining;
    expect(snapshot.run.status).toBe('cancelled'); expect(f.metrics.runTurn).toBe(0); expect(f.metrics.interrupts).toEqual([]);
    const created = snapshot.commands.filter(command => command.dedupeKey !== 'main:1' || stage !== 'resumeThread');
    expect(created.every(command => command.status === 'failed' && command.submissionState === 'not_started')).toBe(true);
    if (stage !== 'prepareRecovery') expect(new Set(f.metrics.closes).size).toBe(1);
  });

  it('cancellation from the progress callback prevents even adapter creation', async () => {
    const f = fixture(); let cancellation: Promise<void> | undefined;
    const runtime = new OrchestrationRuntime(f.store, f.factory, { onProgress(event) {
      if (event.type === 'command.started') { f.persistCancel(); cancellation = runtime.requestCancellation(f.run.id); }
    } });
    const snapshot = await runtime.drain(f.run.id); await cancellation;
    expect(snapshot.run.status).toBe('cancelled'); expect(f.handles).toEqual([]); expect(f.metrics.runTurn).toBe(0);
  });

  it.each(['bindThread', 'beginSubmission'] as const)('a cancellation committed inside %s cannot leak a new submission', async method => {
    const f = fixture(); let cancellation: Promise<void> | undefined;
    if (method === 'bindThread') {
      const original = f.store.bindThread.bind(f.store);
      vi.spyOn(f.store, 'bindThread').mockImplementation((...args) => { const result = original(...args); f.persistCancel(); cancellation = f.runtime.requestCancellation(); return result; });
    } else {
      const original = f.store.beginSubmission.bind(f.store);
      vi.spyOn(f.store, 'beginSubmission').mockImplementation((...args) => { const result = original(...args); f.persistCancel(); cancellation = f.runtime.requestCancellation(); return result; });
    }
    const snapshot = await f.runtime.drain(f.run.id); await cancellation;
    expect(snapshot.run.status).toBe('cancelled'); expect(f.metrics.runTurn).toBe(0);
    expect(snapshot.commands[0]).toMatchObject(method === 'bindThread'
      ? { status: 'failed', errorCode: 'RUN_CANCELLED', submissionState: 'not_started' }
      : { status: 'unknown', errorCode: 'RUN_CANCELLED', submissionState: 'may_have_started' });
  });

  it('interrupts both exact active worker turns, keeps cancellation terminal, and discards malformed late results', async () => {
    const f = fixture({ workers: 2 }); const draining = f.runtime.drain(f.run.id); await f.allAcked.promise;
    f.persistCancel(); await Promise.all([f.runtime.requestCancellation(), f.runtime.requestCancellation()]);
    const during = f.store.snapshot(f.run.id);
    expect(during.commands.filter(command => command.role === 'worker').every(command => command.status === 'acked')).toBe(true);
    expect(f.metrics.interrupts).toEqual(f.handles.map(handle => ({ commandId: handle.command.id, threadId: handle.threadId!, turnId: handle.turnId })));
    f.terminal(0); f.terminal(1);
    const final = await draining;
    expect(final.run.status).toBe('cancelled'); expect(final.artifacts).toEqual([]);
    expect(final.commands.filter(command => command.role === 'worker').every(command => command.status === 'completed' && command.errorCode === null)).toBe(true);
    expect(final.tasks.every(task => task.status === 'cancelled')).toBe(true);
    expect(final.events.filter(event => event.type === 'command.discarded')).toHaveLength(2);
    const sent = f.metrics.runTurn; await f.recoveryRuntime({ reconcileOnly: false }).drain(f.run.id);
    expect(f.metrics.runTurn).toBe(sent); expect(f.metrics.closes).toHaveLength(2);
  });

  it('a late ACK binds and interrupts the original command without restarting or guessing a turn', async () => {
    const f = fixture({ delayedAck: true }); const draining = f.runtime.drain(f.run.id); await f.allSubmitted.promise;
    f.persistCancel(); await f.runtime.requestCancellation(); expect(f.metrics.interrupts).toEqual([]);
    f.handles[0].ack.resolve(); await f.allAcked.promise;
    expect(f.metrics.interrupts).toEqual([{ commandId: f.handles[0].command.id, threadId: f.handles[0].threadId!, turnId: f.handles[0].turnId }]);
    f.terminal(); const snapshot = await draining;
    expect(snapshot.commands[0]).toMatchObject({ status: 'completed', turnId: f.handles[0].turnId, errorCode: null });
    expect(snapshot.run.status).toBe('cancelled'); expect(f.metrics.runTurn).toBe(1);
  });

  it.each([false, true])('interrupt ACK/failure (%s) and close do not fabricate a remote terminal', async interruptFails => {
    const f = fixture({ interruptFails }); const draining = f.runtime.drain(f.run.id); await f.allAcked.promise;
    f.persistCancel(); await f.runtime.requestCancellation();
    expect(f.store.snapshot(f.run.id).commands[0].status).toBe('acked');
    f.handles[0].result.reject(fault('RPC_CLOSED')); const final = await draining;
    expect(final.run.status).toBe('cancelled'); expect(final.commands[0]).toMatchObject({ status: 'unknown', errorCode: 'RPC_CLOSED' });
    expect(f.progress.some(event => event.type === (interruptFails ? 'command.interrupt_failed' : 'command.interrupt_requested'))).toBe(true);
    expect(final.events.some(event => event.type === 'command.finished')).toBe(false);
  });

  it('does not send interrupt after the controller lease has expired', async () => {
    const f = fixture(); const draining = f.runtime.drain(f.run.id); await f.allAcked.promise;
    f.persistCancel(); f.expire(); await f.runtime.requestCancellation();
    expect(f.metrics.interrupts).toEqual([]); expect(f.progress.some(event => event.type === 'command.interrupt_failed')).toBe(true);
    f.handles[0].result.reject(fault('RPC_CLOSED'));
    await expect(draining).rejects.toHaveProperty('code');
    expect(f.store.snapshot(f.run.id).run.status).toBe('cancelled');
  });

  it('surfaces cleanup failure while still settling every worker as audit-only', async () => {
    const f = fixture({ workers: 2, closeFails: true }); const draining = f.runtime.drain(f.run.id); void draining.catch(() => {}); await f.allAcked.promise;
    f.persistCancel(); await expect(f.runtime.requestCancellation()).rejects.toMatchObject({ code: 'OWNED_CLEANUP_FAILED' });
    expect(new Set(f.metrics.closes).size).toBe(2); f.terminal(0); f.terminal(1, 'interrupted', null);
    await expect(draining).rejects.toMatchObject({ code: 'OWNED_CLEANUP_FAILED' });
    const snapshot = f.store.snapshot(f.run.id);
    expect(snapshot.run.status).toBe('cancelled'); expect(snapshot.artifacts).toEqual([]);
    expect(snapshot.commands.filter(command => command.role === 'worker').map(command => command.status)).toEqual(['completed', 'failed']);
    expect(f.metrics.runTurn).toBe(2);
  });

  it('reconciles a cancelled unknown by exact client identity, with no new start or automatic repeat interrupt', async () => {
    const f = fixture({ delayedAck: true }); const draining = f.runtime.drain(f.run.id); await f.allSubmitted.promise;
    f.persistCancel(); await f.runtime.requestCancellation(); f.handles[0].ack.reject(fault('RPC_CLOSED')); await draining;
    const before = f.store.snapshot(f.run.id), command = before.commands[0];
    expect(command).toMatchObject({ status: 'unknown', turnId: null });
    f.reconcileAs({ kind: 'terminal', result: { threadId: command.threadId!, turnId: 'recovered-exact-turn', status: 'completed', text: 'not JSON, but real terminal audit' } });
    const runtime = f.recoveryRuntime(); const after = await runtime.drain(f.run.id);
    expect(after.run.status).toBe('cancelled'); expect(after.commands).toHaveLength(1); expect(after.commands[0]).toMatchObject({ id: command.id, clientMessageId: command.clientMessageId, turnId: 'recovered-exact-turn', status: 'completed', errorCode: null });
    expect(after.artifacts).toEqual([]); expect(after.events.filter(event => event.type === 'command.discarded')).toHaveLength(1);
    expect(f.metrics.reconciles).toEqual([{ threadId: command.threadId, clientId: command.clientMessageId, turnId: null }]);
    expect(f.metrics.runTurn).toBe(1); expect(f.metrics.interrupts).toEqual([]);
    await runtime.drain(f.run.id); expect(f.metrics.reconciles).toHaveLength(1); expect(f.metrics.runTurn).toBe(1);
  });

  it('keeps a cancelled remote running command uncertain, then preserves that binding if history is missing', async () => {
    const f = fixture(); const draining = f.runtime.drain(f.run.id); await f.allAcked.promise;
    f.persistCancel(); await f.runtime.requestCancellation(); f.handles[0].result.reject(fault('RPC_CLOSED')); await draining;
    const before = f.store.snapshot(f.run.id), command = before.commands[0], interruptCount = f.metrics.interrupts.length;
    f.reconcileAs({ kind: 'running', turnId: command.turnId! });
    const runtime = f.recoveryRuntime(); let after = await runtime.drain(f.run.id);
    expect(after.commands[0]).toMatchObject({ status: 'unknown', turnId: command.turnId, errorCode: 'RECONCILIATION_RUNNING' });
    f.reconcileAs({ kind: 'not_found' }); after = await runtime.drain(f.run.id);
    expect(after.run.status).toBe('cancelled'); expect(after.commands[0]).toMatchObject({ status: 'unknown', turnId: command.turnId, errorCode: 'RECONCILIATION_NOT_FOUND' });
    expect(f.metrics.runTurn).toBe(1); expect(f.metrics.interrupts).toHaveLength(interruptCount);
  });

  it('does not reconcile or launch an unknown cancelled run without explicit reconcile-only intent', async () => {
    const f = fixture(); const draining = f.runtime.drain(f.run.id); await f.allAcked.promise;
    f.persistCancel(); await f.runtime.requestCancellation(); f.handles[0].result.reject(fault('RPC_CLOSED')); await draining;
    const starts = f.metrics.start, recoveries = f.metrics.recovery;
    const snapshot = await new OrchestrationRuntime(f.store, f.factory).drain(f.run.id);
    expect(snapshot.run.status).toBe('cancelled'); expect(snapshot.commands[0].status).toBe('unknown');
    expect(f.metrics.start).toBe(starts); expect(f.metrics.recovery).toBe(recoveries); expect(f.metrics.reconciles).toEqual([]);
  });

  it('refuses a different recovered terminal turn while retaining the cancelled command identity', async () => {
    const f = fixture(); const draining = f.runtime.drain(f.run.id); await f.allAcked.promise;
    f.persistCancel(); await f.runtime.requestCancellation(); f.handles[0].result.reject(fault('RPC_CLOSED')); await draining;
    const command = f.store.snapshot(f.run.id).commands[0];
    f.reconcileAs({ kind: 'terminal', result: { threadId: command.threadId!, turnId: 'foreign-turn', status: 'completed', text: 'unrelated text' } });
    const snapshot = await f.recoveryRuntime().drain(f.run.id);
    expect(snapshot.run.status).toBe('cancelled');
    expect(snapshot.commands[0]).toMatchObject({ id: command.id, clientMessageId: command.clientMessageId, turnId: command.turnId, status: 'unknown', errorCode: 'RESULT_BINDING_MISMATCH', output: null });
    expect(snapshot.events.some(event => event.type === 'command.discarded')).toBe(false); expect(f.metrics.runTurn).toBe(1);
  });

  it('cancels between claimed sibling executions without starting any sibling', async () => {
    const f = fixture({ workers: 2 }); let cancellation: Promise<void> | undefined;
    const runtime = new OrchestrationRuntime(f.store, f.factory, { maxBatches: 1, onProgress(event) {
      if (event.type === 'command.started' && !cancellation) { f.persistCancel(); cancellation = runtime.requestCancellation(f.run.id); }
    } });
    const snapshot = await runtime.drain(f.run.id); await cancellation;
    expect(f.metrics.runTurn).toBe(0); expect(f.handles).toHaveLength(0);
    expect(snapshot.commands.filter(command => command.role === 'worker').every(command => command.status === 'failed' && command.submissionState === 'not_started')).toBe(true);
    expect(snapshot.run.status).toBe('cancelled');
  });
});
