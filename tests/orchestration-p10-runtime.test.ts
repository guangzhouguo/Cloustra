import { afterEach, expect, it, vi } from 'vitest';
import { OrchestrationRuntime, type AdapterFactory, type RuntimeProgress } from '../src/server/orchestration/runtime.js';
import { OrchestrationStore } from '../src/server/orchestration/store.js';
import type { CommandUsageRead, TurnResult } from '../src/server/orchestration/types.js';

const stores: OrchestrationStore[] = [];
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); for (const store of stores.splice(0)) store.close(); });
const fault = (code: string) => Object.assign(new Error(code), { code });
const counts = { inputTokens: 10, cachedInputTokens: 3, outputTokens: 2, reasoningOutputTokens: 1, totalTokens: 12 };
function fixture(options: { lostAck?: boolean; readFails?: boolean; closeFails?: boolean; cancel?: boolean; unsupported?: boolean; beforeSubmit?: boolean } = {}) {
  const store = new OrchestrationStore(':memory:'); stores.push(store);
  const run = store.createRun({ objective: 'Synthetic usage attribution test.' });
  const progress: RuntimeProgress[] = [], observed: { threadId: string; turnId: string; closed: boolean }[] = [];
  let sent = 0, reconciled = 0, lost = false, result: TurnResult;
  const factory: AdapterFactory = () => {
    let closed = false;
    return {
      async start() { if (options.beforeSubmit) throw fault('CODEX_START_FAILED'); },
      async createThread() { return 'owned-thread'; }, async resumeThread() {},
      async runTurn(request, accepted) {
        sent++; result = { threadId: request.threadId, turnId: 'exact-turn', status: 'completed', text: JSON.stringify({ status: 'waiting', summary: 'Synthetic terminal.' }) };
        if (options.lostAck && !lost) { lost = true; throw fault('RPC_TIMEOUT'); }
        await accepted(result.turnId);
        if (options.cancel) store.requestUiCancel(run.id, { requestId: 'cancel-measurement', reason: 'Keep only audit evidence.' });
        return result;
      },
      async reconcile() { reconciled++; return { kind: 'terminal' as const, result }; },
      async interrupt() {},
      async close() { closed = true; if (options.closeFails) throw fault('CODEX_PROCESS_STOP_FAILED'); },
      ...(!options.unsupported ? { async readUsage(threadId: string, turnId: string): Promise<CommandUsageRead> {
        observed.push({ threadId, turnId, closed });
        if (options.readFails) throw new Error('private source/path that must not reach public state');
        return { threadId, turnId, source: 'codex-rollout-response-v1', sourceVersion: '0.163.0-alpha.10.2', status: 'observed', reasonCode: null,
          responses: [{ responseId: 'provider-response', usage: counts }] };
      } } : {}),
    };
  };
  return { store, run, observed, progress, factory, get sent() { return sent; }, get reconciled() { return reconciled; },
    execute: (reconcileOnly = false) => new OrchestrationRuntime(store, factory, { maxBatches: 1, reconcileOnly, onProgress: event => progress.push(event) }).drain(run.id) };
}

it('reads exact known usage only after owned cleanup without changing terminal results or scheduling another turn', async () => {
  const f = fixture(); const snapshot = await f.execute();
  expect(snapshot.commands[0]).toMatchObject({ status: 'completed', threadId: 'owned-thread', turnId: 'exact-turn' });
  expect(f.observed).toEqual([{ threadId: 'owned-thread', turnId: 'exact-turn', closed: true }]);
  expect(f.store.commandUsage(f.run.id)[0].responses).toEqual([{ responseId: 'provider-response', usage: counts }]);
  const frozen = JSON.stringify(f.store.snapshot(f.run.id));
  const measurement = f.store.measurements(f.run.id);
  expect(measurement.usage.tokens).toEqual(counts);
  expect(JSON.stringify(f.store.snapshot(f.run.id))).toBe(frozen);
  expect(f.sent).toBe(1);
});

it('lost ACK stays unattributed until exact restart-style reconciliation binds the original turn', async () => {
  const f = fixture({ lostAck: true }); const unknown = await f.execute();
  expect(unknown.commands[0]).toMatchObject({ status: 'unknown', turnId: null });
  expect(f.observed).toEqual([]); expect(f.store.commandUsage(f.run.id)).toEqual([]);
  expect(f.store.measurements(f.run.id).counts.uncertainSubmissions).toBe(1);
  const recovered = await f.execute(true);
  expect(recovered.commands[0]).toMatchObject({ status: 'completed', turnId: 'exact-turn' });
  expect(f.store.measurements(f.run.id).usage.tokens?.totalTokens).toBe(12);
  await f.execute(true);
  expect(f.sent).toBe(1); expect(f.reconciled).toBe(1); expect(f.observed).toHaveLength(1);
});

it.each(['readFails', 'unsupported'] as const)('unavailable usage (%s) never makes a successful result unknown or retryable', async mode => {
  const f = fixture({ [mode]: true }); const snapshot = await f.execute();
  expect(snapshot.commands[0].status).toBe('completed');
  const measurement = f.store.measurements(f.run.id);
  expect(measurement.usage.tokens).toBeNull();
  expect(JSON.stringify(measurement)).not.toContain('private source');
  expect(f.store.commandUsage(f.run.id)[0].reads.at(-1)?.reasonCode).toBe(mode === 'readFails' ? 'USAGE_READ_FAILED' : 'USAGE_UNSUPPORTED');
  expect(f.sent).toBe(1);
});

it('measurement storage failure remains visible progress without rewriting completed business evidence', async () => {
  const f = fixture(); vi.spyOn(f.store, 'recordCommandUsage').mockImplementation(() => { throw fault('SQLITE_BUSY'); });
  const snapshot = await f.execute();
  expect(snapshot.commands[0].status).toBe('completed');
  expect(f.progress.some(event => event.type === 'command.usage_unavailable' && event.status === 'USAGE_PERSIST_FAILED')).toBe(true);
  expect(f.store.measurements(f.run.id).usage.tokens).toBeNull(); expect(f.sent).toBe(1);
});

it('cleanup failure still propagates while known usage remains independent evidence', async () => {
  const f = fixture({ closeFails: true }); await expect(f.execute()).rejects.toMatchObject({ code: 'CODEX_PROCESS_STOP_FAILED' });
  expect(f.store.snapshot(f.run.id).commands[0].status).toBe('completed');
  expect(f.store.measurements(f.run.id).usage.tokens?.totalTokens).toBe(12);
});

it('missing turn bindings do not swallow cleanup errors or fabricate zero usage', async () => {
  const f = fixture({ beforeSubmit: true, closeFails: true }); await expect(f.execute()).rejects.toMatchObject({ code: 'CODEX_PROCESS_STOP_FAILED' });
  expect(f.store.snapshot(f.run.id).commands[0]).toMatchObject({ status: 'failed', submissionState: 'not_started', turnId: null });
  expect(f.store.commandUsage(f.run.id)).toEqual([]); expect(f.observed).toEqual([]); expect(f.sent).toBe(0);
});

it('late cancelled usage is retained as audit without creating business artifacts or events', async () => {
  const f = fixture({ cancel: true }); const snapshot = await f.execute();
  expect(snapshot.run.status).toBe('cancelled'); expect(snapshot.artifacts).toEqual([]);
  expect(snapshot.events.some(event => event.type.includes('usage'))).toBe(false);
  expect(f.store.measurements(f.run.id).usage.tokens?.totalTokens).toBe(12);
  await f.execute(); expect(f.sent).toBe(1);
});

it('bounds the whole optional usage read and ignores a response arriving after timeout', async () => {
  vi.useFakeTimers(); const f = fixture();
  let late!: (value: CommandUsageRead) => void;
  const factory: AdapterFactory = (...args) => {
    const adapter = f.factory(...args);
    adapter.readUsage = () => new Promise(resolve => { late = resolve; });
    return adapter;
  };
  const pending = new OrchestrationRuntime(f.store, factory, { maxBatches: 1 }).drain(f.run.id);
  await vi.advanceTimersByTimeAsync(5001);
  const snapshot = await pending;
  expect(snapshot.commands[0].status).toBe('completed');
  expect(f.store.commandUsage(f.run.id)[0].reads.at(-1)?.reasonCode).toBe('USAGE_READ_TIMEOUT');
  const frozen = JSON.stringify(f.store.commandUsage(f.run.id));
  late({ threadId: 'owned-thread', turnId: 'exact-turn', source: 'codex-rollout-response-v1', sourceVersion: '0.163.0-alpha.10.2',
    status: 'observed', reasonCode: null, responses: [{ responseId: 'late-response', usage: counts }] });
  await vi.advanceTimersByTimeAsync(1);
  expect(JSON.stringify(f.store.commandUsage(f.run.id))).toBe(frozen); expect(f.sent).toBe(1);
});


it('reconciles missing terminal usage without resending or changing saved results',async()=>{
 const options={readFails:true},f=fixture(options);await f.execute();
 const commands=JSON.stringify(f.store.snapshot(f.run.id).commands);
 options.readFails=false;await f.execute(true);
 expect(f.sent).toBe(1);expect(f.reconciled).toBe(0);
 expect(JSON.stringify(f.store.snapshot(f.run.id).commands)).toBe(commands);
 expect(f.store.measurements(f.run.id).usage.tokens?.totalTokens).toBe(12);
 const observations=f.observed.length;await f.execute(true);expect(f.observed).toHaveLength(observations);
});
