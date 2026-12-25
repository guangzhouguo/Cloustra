import { afterEach, describe, expect, it } from 'vitest';
import { OrchestrationRuntime, type AdapterFactory } from '../src/server/orchestration/runtime.js';
import { OrchestrationStore } from '../src/server/orchestration/store.js';
import type { AgentAdapter, ReconciledTurn } from '../src/server/orchestration/types.js';

const stores: OrchestrationStore[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });
const fault = (code: string) => Object.assign(new Error(code), { code });
function fixture() {
  let now = 1000;
  const store = new OrchestrationStore(':memory:', { now: () => now }); stores.push(store);
  const run = store.createRun({ objective: 'Check a bounded synthetic calculation.' });
  const lease = store.acquireLease(run.id, 'before-crash', 1000);
  const [command] = store.schedule(lease, [], [{ dedupeKey: 'main:1', role: 'main', input: 'Plan the calculation.' }]);
  store.claimCommand(lease, command.id);
  return { store, run, lease, command, expire: () => { now += 1001; } };
}
function adapter(overrides: Partial<AgentAdapter> = {}): AgentAdapter {
  return {
    async start() {}, async createThread() { return 'thread'; }, async resumeThread() {},
    async runTurn(request, onAccepted) {
      await onAccepted('turn');
      return { threadId: request.threadId, turnId: 'turn', status: 'completed', text: '{"status":"waiting","summary":"Ready."}' };
    },
    async reconcile() { return { kind: 'not_found' }; }, async interrupt() {}, async close() {}, ...overrides,
  };
}

describe('P4 runtime submission and recovery boundaries', () => {
  it.each([false, true])('recovers a pre-submission crash (thread bound=%s) without remote access or implicit resend', async bound => {
    const f = fixture();
    if (bound) f.store.bindThread(f.lease, f.command.id, 'thread');
    f.expire();
    let calls = 0;
    const runtime = new OrchestrationRuntime(f.store, () => { calls++; throw fault('UNEXPECTED_REMOTE'); }, { reconcileOnly: true });
    const snapshot = await runtime.drain(f.run.id);
    expect(calls).toBe(0);
    expect(snapshot.commands).toHaveLength(1);
    expect(snapshot.commands[0]).toMatchObject({ status: 'failed', errorCode: 'NOT_SUBMITTED', submissionState: 'not_started' });
    expect(snapshot.run.status).toBe('blocked');
  });

  it('reconciles a writer conflict from the exact acknowledged interruption, without resubmission',async()=>{
    const f=fixture();f.store.bindThread(f.lease,f.command.id,'thread');f.store.beginSubmission(f.lease,f.command.id);
    f.store.ackCommand(f.lease,f.command.id,'original-turn');f.expire();
    const runtime=new OrchestrationRuntime(f.store,()=>adapter({
      async resumeThread(){throw fault('CODEX_THREAD_WRITER_BUSY');},
      async readFailedTurn(threadId,turnId){expect(turnId).toBe('original-turn');return {threadId,turnId,status:'interrupted',text:null};},
    }),{reconcileOnly:true});
    const result=await runtime.drain(f.run.id);
    expect(result.commands).toHaveLength(1);expect(result.commands[0]).toMatchObject({status:'failed',errorCode:'TURN_INTERRUPTED',turnId:'original-turn'});
  });

  it('retains a discovered running turn binding through later not-found evidence and never resends', async () => {
    const f = fixture();
    f.store.bindThread(f.lease, f.command.id, 'thread'); f.store.beginSubmission(f.lease, f.command.id); f.expire();
    let found: ReconciledTurn = { kind: 'running', turnId: 'actual-turn' };
    let sends = 0;
    const observed: (string | null)[] = [];
    const factory = () => adapter({ async runTurn() { sends++; throw fault('UNEXPECTED_SEND'); },
      async reconcile(_thread, _client, turn) { observed.push(turn); return found; } });
    const runtime = new OrchestrationRuntime(f.store, factory, { reconcileOnly: true });
    const first = await runtime.drain(f.run.id);
    expect(first.commands[0]).toMatchObject({ status: 'unknown', turnId: 'actual-turn', errorCode: 'RECONCILIATION_RUNNING' });
    found = { kind: 'not_found' };
    const second = await runtime.drain(f.run.id);
    expect(second.commands[0]).toMatchObject({ status: 'unknown', turnId: 'actual-turn', errorCode: 'RECONCILIATION_NOT_FOUND' });
    expect(observed).toEqual([null, 'actual-turn']); expect(sends).toBe(0);
  });

  it('does not substitute a conflicting running turn for a previously acknowledged turn', async () => {
    const f = fixture();
    f.store.bindThread(f.lease, f.command.id, 'thread'); f.store.beginSubmission(f.lease, f.command.id);
    f.store.ackCommand(f.lease, f.command.id, 'original'); f.expire();
    const runtime = new OrchestrationRuntime(f.store, () => adapter({ async reconcile() { return { kind: 'running', turnId: 'other' }; } }), { reconcileOnly: true });
    const snapshot = await runtime.drain(f.run.id);
    expect(snapshot.commands[0]).toMatchObject({ status: 'unknown', turnId: 'original', errorCode: 'RESULT_BINDING_MISMATCH' });
  });

  it('a thread preparation failure is definitely unsent and can be distinguished from send uncertainty', async () => {
    const store = new OrchestrationStore(':memory:'); stores.push(store);
    const run = store.createRun({ objective: 'Check a bounded calculation.' });
    let sends = 0;
    const runtime = new OrchestrationRuntime(store, () => adapter({
      async createThread() { throw fault('THREAD_PREPARATION_FAILED'); },
      async runTurn() { sends++; throw fault('UNEXPECTED_SEND'); },
    }));
    const snapshot = await runtime.drain(run.id);
    expect(sends).toBe(0);
    expect(snapshot.commands[0]).toMatchObject({ status: 'failed', submissionState: 'not_started', errorCode: 'THREAD_PREPARATION_FAILED' });
    expect(snapshot.run).toMatchObject({ status: 'blocked', blockedReason: 'THREAD_PREPARATION_FAILED' });
  });

  it('preserves the genuine terminal output when output validation fails', async () => {
    const store = new OrchestrationStore(':memory:'); stores.push(store);
    const run = store.createRun({ objective: 'Check a bounded calculation.' });
    const runtime = new OrchestrationRuntime(store, () => adapter({ async runTurn(request, accepted) {
      await accepted('turn'); return { threadId: request.threadId, turnId: 'turn', status: 'completed', text: '{"wrong":"actual output"}' };
    } }));
    const snapshot = await runtime.drain(run.id);
    expect(snapshot.commands[0]).toMatchObject({ status: 'failed', errorCode: 'INVALID_AGENT_RESULT', output: '{"wrong":"actual output"}' });
    expect(snapshot.run).toMatchObject({ status: 'blocked', blockedReason: 'INVALID_AGENT_RESULT' });
    expect(snapshot.artifacts).toEqual([]);
  });

  it('blocks before acquiring a lease when owned-process recovery is unproven', async () => {
    const store = new OrchestrationStore(':memory:'); stores.push(store);
    const run = store.createRun({ objective: 'Check a bounded calculation.' });
    const factory: AdapterFactory = Object.assign(() => adapter(), { async prepareRecovery() { throw fault('OWNED_PROCESS_RECOVERY_BLOCKED'); } });
    await expect(new OrchestrationRuntime(store, factory).drain(run.id)).rejects.toMatchObject({ code: 'OWNED_PROCESS_RECOVERY_BLOCKED' });
    expect(store.snapshot(run.id).commands).toEqual([]);
    // A failed ownership check must not leave a lease behind.
    const lease = store.acquireLease(run.id, 'subsequent-controller', 1000); store.releaseLease(lease);
  });

  it('honors stop while process recovery is pending', async () => {
    const store = new OrchestrationStore(':memory:'); stores.push(store);
    const run = store.createRun({ objective: 'Check a bounded calculation.' });
    let resolve!: () => void;
    const gate = new Promise<void>(yes => { resolve = yes; });
    const factory: AdapterFactory = Object.assign(() => adapter(), { prepareRecovery: () => gate });
    const runtime = new OrchestrationRuntime(store, factory);
    const result = runtime.drain(run.id); await runtime.stop(); resolve();
    await expect(result).rejects.toMatchObject({ code: 'RUNTIME_STOPPED' });
    expect(store.snapshot(run.id).commands).toEqual([]);
  });
});
