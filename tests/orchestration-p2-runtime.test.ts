import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OrchestrationRuntime, type AdapterFactory, type RuntimeOptions } from '../src/server/orchestration/runtime.ts';
import { OrchestrationStore } from '../src/server/orchestration/store.ts';
import { callOrchestrationTool } from '../src/server/orchestration/tools.ts';
import type { CommandRecord, ReconciledTurn, RunSnapshot, TaskRecord, ToolScope, TurnResult } from '../src/server/orchestration/types.ts';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const dispose of cleanup.splice(0)) await dispose(); });
const fault = (code: string) => Object.assign(new Error(code), { code });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
interface TaskSpec { key: string; dependsOn?: string[] }
interface Scenario {
  tasks: TaskSpec[];
  gated?: boolean;
  pauseFirstReview?: boolean;
  revise?: { key: string; dependsOn: string[] };
  rejectFirst?: string;
  cancel?: string;
  losses?: Record<string, 'lost_ack' | 'lost_terminal'>;
  closeErrors?: string[];
  maxParallelWorkers?: number;
  virtualTime?: boolean;
  deliverAfterClose?: boolean;
}
interface WorkerCall {
  command: CommandRecord;
  key: string;
  result: TurnResult;
  finish(): void;
}

/** Real durable state, with independently controlled remote completion/history. */
function fixture(scenario: Scenario) {
  const directory = mkdtempSync(join(tmpdir(), 'butler-p2-runtime-'));
  const filename = join(directory, 'state.sqlite');
  let now = Date.now();
  const openStore = () => new OrchestrationStore(filename, scenario.virtualTime ? { now: () => now } : {});
  let store = openStore();
  const runId = store.createRun({ objective: 'Analyze independent inputs, review them, and integrate their accepted evidence.',
    limits: { maxParallelWorkers: scenario.maxParallelWorkers ?? 2 } }).id;
  const runtimes: OrchestrationRuntime[] = [];
  const drains: Promise<RunSnapshot>[] = [];
  const turns: Array<{ command: CommandRecord; threadId: string; clientMessageId: string }> = [];
  const workers: WorkerCall[] = [];
  const remote = new Map<string, TurnResult>();
  const reconciliationOverrides = new Map<string, ReconciledTurn>();
  const reconciled: string[] = [];
  const mainSnapshots: RunSnapshot[] = [];
  const toolCalls: Array<{ name: string; args: unknown }> = [];
  const instances: Array<{ key: string; role: string; closed: boolean }> = [];
  const timeline: string[] = [];
  const pending = new Set<ReturnType<typeof deferred<TurnResult>>>();
  const reviewGate = deferred<void>();
  // Cleanup may reject an unused gate; keep that promise observed as well.
  void reviewGate.promise.catch(() => {});
  let firstReviewPaused = false;
  let activeWorkers = 0;
  let peakWorkers = 0;
  let threads = 0;
  let revised = false;
  let cancelled = false;

  function tool<T>(scope: ToolScope, name: string, args: unknown): T {
    toolCalls.push({ name, args });
    const response = callOrchestrationTool(store, scope, name, args);
    const value = JSON.parse(response.content[0].text) as T & { error?: string };
    if (response.isError) throw fault(value.error ?? 'MISSING_TOOL_ERROR');
    return value;
  }
  function mainTurn(scope: ToolScope): string {
    const before = store.snapshot(runId);
    mainSnapshots.push(before);
    if (activeWorkers !== 0) throw fault('MAIN_OVERLAPPED_WORKER');
    timeline.push(`main:${mainSnapshots.length}`);
    if (!before.tasks.length) {
      const ids = new Map<string, string>();
      for (const spec of scenario.tasks) {
        const task = tool<TaskRecord>(scope, 'delegate_task', {
          requestId: `delegate_${spec.key}`, taskKey: spec.key, capability: 'analysis',
          instruction: `ORIGINAL_${spec.key}: analyze this supplied text input.`,
          acceptance: 'Provide the answer and an independently checkable explanation.',
          dependsOnTaskIds: (spec.dependsOn ?? []).map(key => {
            const id = ids.get(key);
            if (!id) throw fault('INVALID_TEST_GRAPH');
            return id;
          }),
        });
        ids.set(spec.key, task.id);
      }
      return JSON.stringify({ status: 'waiting', summary: 'Delegated the bounded task graph.' });
    }
    for (const task of before.tasks.filter(item => item.status === 'submitted')) {
      const reject = task.taskKey === scenario.rejectFirst && task.attempt === 1;
      tool(scope, 'review_task', { requestId: `${reject ? 'reject' : 'accept'}_${task.taskKey}_${task.attempt}`,
        taskId: task.id, resultId: task.resultId, decision: reject ? 'reject' : 'accept',
        reason: reject ? 'Recheck the arithmetic using a second method.' : 'I independently verified this exact result and its evidence.' });
    }
    let snapshot = store.snapshot(runId);
    if (scenario.revise && !revised) {
      const task = snapshot.tasks.find(item => item.taskKey === scenario.revise!.key)!;
      const dependencies = scenario.revise.dependsOn.map(key => snapshot.tasks.find(item => item.taskKey === key)!);
      if (task.status === 'queued' && dependencies.every(item => item.status === 'accepted')) {
        tool(scope, 'update_task', { requestId: 'revise_dependent', taskId: task.id, expectedRevision: task.revision,
          instruction: 'REVISED_USING_ACCEPTED_RESULTS: compare the accepted upstream evidence and explain the combined result.',
          acceptance: 'Explicitly compare every accepted upstream result.', dependsOnTaskIds: dependencies.map(item => item.id),
          reason: 'The accepted results show that the pending task must combine both inputs.' });
        revised = true;
      }
    }
    snapshot = store.snapshot(runId);
    if (scenario.cancel && !cancelled) {
      const task = snapshot.tasks.find(item => item.taskKey === scenario.cancel)!;
      if (task.status === 'queued' && snapshot.tasks.some(item => item.status === 'accepted')) {
        tool(scope, 'cancel_task', { requestId: 'cancel_unneeded', taskId: task.id, expectedRevision: task.revision,
          reason: 'Accepted upstream evidence makes this unstarted branch unnecessary.' });
        cancelled = true;
      }
    }
    snapshot = store.snapshot(runId);
    if (snapshot.tasks.length && snapshot.tasks.every(task => ['accepted', 'cancelled'].includes(task.status))) {
      tool(scope, 'complete_run', { requestId: 'integrate', report: 'Integrated all accepted results and independently checked their consistency.',
        ownContribution: 'I independently recalculated the supplied relationships, compared all accepted evidence, and checked the final consistency.',
        acceptedResultIds: snapshot.tasks.filter(task => task.status === 'accepted').map(task => task.resultId) });
      return JSON.stringify({ status: 'completed', summary: 'Completed independent review and integration.' });
    }
    return JSON.stringify({ status: 'waiting', summary: 'Reviewed the available evidence and updated the pending work.' });
  }

  const factory: AdapterFactory = (command, lease) => {
    const key = command.role === 'worker' ? store.snapshot(runId).tasks.find(task => task.id === command.taskId)!.taskKey : 'main';
    const instance = { key, role: command.role, closed: false };
    instances.push(instance);
    let waiting: ReturnType<typeof deferred<TurnResult>> | undefined;
    return {
      async start() {},
      async createThread() { return `thread_${++threads}`; },
      async resumeThread() {},
      async runTurn(request, onAccepted) {
        if (turns.some(turn => turn.clientMessageId === request.clientMessageId)) throw fault('DUPLICATE_TURN_SEND');
        turns.push({ command, threadId: request.threadId, clientMessageId: request.clientMessageId });
        const turnId = `turn_${turns.length}`;
        const loss = command.role === 'worker' ? scenario.losses?.[key] : undefined;
        if (loss !== 'lost_ack') await onAccepted(turnId);
        if (command.role === 'main') {
          if (scenario.pauseFirstReview && !firstReviewPaused && store.snapshot(runId).tasks.some(task => task.status === 'submitted')) {
            firstReviewPaused = true;
            await reviewGate.promise;
          }
          const text = mainTurn({ runId, commandId: command.id, owner: lease.owner, epoch: lease.epoch });
          const result: TurnResult = { threadId: request.threadId, turnId, status: 'completed', text };
          remote.set(request.clientMessageId, result);
          return result;
        }
        activeWorkers++;
        peakWorkers = Math.max(peakWorkers, activeWorkers);
        timeline.push(`start:${key}:${command.attempt}`);
        const result: TurnResult = { threadId: request.threadId, turnId, status: 'completed', text: JSON.stringify({
          taskId: command.taskId, attempt: command.attempt,
          answer: `answer_${key}_attempt_${command.attempt}`, evidence: `evidence_${key}_attempt_${command.attempt}`,
        }) };
        waiting = deferred<TurnResult>();
        const gate = waiting;
        pending.add(gate);
        let finished = false;
        const finish = () => {
          if (finished) throw fault('TEST_COMPLETION_REPEATED');
          finished = true;
          remote.set(request.clientMessageId, result);
          timeline.push(`remote:${key}:${command.attempt}`);
          if (loss) gate.reject(fault('RPC_TIMEOUT'));
          else gate.resolve(result);
        };
        workers.push({ command, key, result, finish });
        if (!scenario.gated) finish();
        try { return await gate.promise; }
        finally { activeWorkers--; pending.delete(gate); waiting = undefined; }
      },
      async reconcile(threadId, clientMessageId, turnId) {
        reconciled.push(key);
        const override = reconciliationOverrides.get(key);
        if (override) return override;
        const result = remote.get(clientMessageId);
        if (!result) return { kind: 'not_found' };
        if (result.threadId !== threadId || turnId && result.turnId !== turnId) throw fault('REMOTE_BINDING_MISMATCH');
        return { kind: 'terminal', result };
      },
      async interrupt() {},
      async close() {
        if (!instance.closed) {
          instance.closed = true;
          if (!scenario.deliverAfterClose) waiting?.reject(fault('ADAPTER_CLOSED'));
        }
        if (scenario.closeErrors?.includes(key)) throw fault('ADAPTER_CLOSE_FAILED');
      },
    };
  };
  function runtime(options: RuntimeOptions = {}) {
    const value = new OrchestrationRuntime(store, factory, options);
    runtimes.push(value);
    return value;
  }
  function drain(value = runtime()) {
    const promise = value.drain(runId);
    drains.push(promise);
    void promise.catch(() => {});
    return promise;
  }
  cleanup.push(async () => {
    await Promise.allSettled(runtimes.map(value => value.stop()));
    // Always release fake gates even when a regression prevents runtime cleanup.
    reviewGate.reject(fault('TEST_CLEANUP'));
    for (const gate of pending) gate.reject(fault('TEST_CLEANUP'));
    await Promise.allSettled(drains);
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    runId, turns, workers, mainSnapshots, toolCalls, instances, timeline, reconciled, reconciliationOverrides,
    runtime, drain,
    get store() { return store; },
    get activeWorkers() { return activeWorkers; },
    get peakWorkers() { return peakWorkers; },
    get reviewPaused() { return firstReviewPaused; },
    releaseReview() { reviewGate.resolve(); },
    reopen() { store.close(); store = openStore(); },
    advanceTime(milliseconds: number) { now += milliseconds; },
    worker(key: string, attempt = 1) { return workers.find(worker => worker.key === key && worker.command.attempt === attempt)!; },
  };
}
const poll = { interval: 5, timeout: 1500 };
function completed(snapshot: RunSnapshot) {
  expect(snapshot.run.status).toBe('completed');
  expect(snapshot.tasks.every(task => ['accepted', 'cancelled'].includes(task.status))).toBe(true);
  expect(snapshot.commands.every(command => command.status === 'completed')).toBe(true);
  expect(snapshot.events.every(event => event.handled)).toBe(true);
}

describe('P2 parallel task graph runtime', () => {
  it('executes two workers concurrently, stores reverse completion order, and keeps the main-turn barrier', async () => {
    const f = fixture({ tasks: [{ key: 'a' }, { key: 'b' }, { key: 'c' }], gated: true });
    const running = f.drain();
    await expect.poll(() => f.workers.length, poll).toBe(2);
    expect(f.activeWorkers).toBe(2);
    expect(f.mainSnapshots).toHaveLength(1);
    f.worker('b').finish();
    await expect.poll(() => f.store.snapshot(f.runId).artifacts.length, poll).toBe(1);
    expect(f.store.snapshot(f.runId).artifacts[0].taskId).toBe(f.worker('b').command.taskId);
    expect(f.workers).toHaveLength(2);
    expect(f.mainSnapshots).toHaveLength(1);
    f.worker('a').finish();
    await expect.poll(() => f.workers.length, poll).toBe(3);
    expect(f.mainSnapshots).toHaveLength(2);
    expect(f.timeline.indexOf('main:2')).toBeGreaterThan(f.timeline.indexOf('remote:a:1'));
    expect(f.timeline.indexOf('start:c:1')).toBeGreaterThan(f.timeline.indexOf('main:2'));
    f.worker('c').finish();
    const snapshot = await running;
    completed(snapshot);
    expect(f.peakWorkers).toBe(2);
    expect(snapshot.artifacts).toHaveLength(3);
    expect(new Set(snapshot.artifacts.map(artifact => artifact.commandId)).size).toBe(3);
    expect(f.instances.every(instance => instance.closed)).toBe(true);
  });

  it('keeps a dependent unstarted while its upstream is only submitted, then binds the accepted artifact', async () => {
    const f = fixture({ tasks: [{ key: 'a' }, { key: 'b', dependsOn: ['a'] }], gated: true, pauseFirstReview: true });
    const running = f.drain();
    await expect.poll(() => f.workers.length, poll).toBe(1);
    f.worker('a').finish();
    await expect.poll(() => f.reviewPaused, poll).toBe(true);
    const submitted = f.store.snapshot(f.runId);
    expect(submitted.tasks.find(task => task.taskKey === 'a')?.status).toBe('submitted');
    expect(submitted.tasks.find(task => task.taskKey === 'b')?.status).toBe('queued');
    expect(f.workers).toHaveLength(1);
    f.releaseReview();
    await expect.poll(() => f.workers.length, poll).toBe(2);
    const artifact = f.store.snapshot(f.runId).artifacts[0];
    expect(f.worker('b').command.dependencyBindings).toEqual([{
      taskId: artifact.taskId, taskRevision: artifact.taskRevision, attempt: artifact.attempt,
      resultId: artifact.id, sha256: artifact.sha256,
    }]);
    expect(f.worker('b').command.input).toContain(artifact.id);
    expect(f.worker('b').command.input).toContain('answer_a_attempt_1');
    f.worker('b').finish();
    completed(await running);
  });

  it('uses accepted results to revise an unstarted task and executes only its new revision and dependencies', async () => {
    const f = fixture({ tasks: [{ key: 'a' }, { key: 'b' }, { key: 'join', dependsOn: ['a'] }], gated: true,
      revise: { key: 'join', dependsOn: ['a', 'b'] } });
    const running = f.drain();
    await expect.poll(() => f.workers.length, poll).toBe(2);
    f.worker('a').finish();
    f.worker('b').finish();
    await expect.poll(() => f.workers.length, poll).toBe(3);
    const state = f.store.snapshot(f.runId);
    const joinTask = state.tasks.find(task => task.taskKey === 'join')!;
    const command = f.worker('join').command;
    expect(joinTask.revision).toBe(2);
    expect(command.taskRevision).toBe(2);
    expect(command.attempt).toBe(1);
    expect(command.input).toContain('REVISED_USING_ACCEPTED_RESULTS');
    expect(command.input).not.toContain('ORIGINAL_join');
    expect(command.dependencyBindings.map(binding => binding.resultId).sort()).toEqual(state.artifacts.map(artifact => artifact.id).sort());
    for (const artifact of state.artifacts) {
      expect(command.input).toContain(artifact.id);
      expect(command.input).toContain(artifact.sha256);
    }
    expect(f.toolCalls.filter(call => call.name === 'update_task')).toHaveLength(1);
    f.worker('join').finish();
    const snapshot = await running;
    completed(snapshot);
    const artifact = snapshot.artifacts.find(item => item.taskId === joinTask.id)!;
    expect(artifact.taskRevision).toBe(2);
    expect(artifact.dependencyBindings).toEqual(command.dependencyBindings);
    expect(snapshot.commands.filter(item => item.taskId === joinTask.id)).toHaveLength(1);
  });

  it('binds a dependent to accepted attempt 2 after rejection without exposing attempt 1 as its input', async () => {
    const f = fixture({ tasks: [{ key: 'a' }, { key: 'b', dependsOn: ['a'] }], gated: true, rejectFirst: 'a' });
    const running = f.drain();
    await expect.poll(() => f.workers.length, poll).toBe(1);
    f.worker('a', 1).finish();
    await expect.poll(() => f.workers.length, poll).toBe(2);
    expect(f.workers.map(worker => [worker.key, worker.command.attempt])).toEqual([['a', 1], ['a', 2]]);
    f.worker('a', 2).finish();
    await expect.poll(() => f.workers.length, poll).toBe(3);
    const artifacts = f.store.snapshot(f.runId).artifacts;
    const rejected = artifacts.find(artifact => artifact.attempt === 1)!;
    const accepted = artifacts.find(artifact => artifact.attempt === 2)!;
    expect(f.worker('b').command.dependencyBindings[0]).toMatchObject({ resultId: accepted.id, attempt: 2, sha256: accepted.sha256 });
    expect(f.worker('b').command.input).toContain(accepted.id);
    expect(f.worker('b').command.input).not.toContain(rejected.id);
    expect(f.worker('b').command.input).not.toContain('answer_a_attempt_1');
    f.worker('b').finish();
    completed(await running);
  });

  it('caps dispatch by the remaining command budget and reopens without pre-scheduling the other worker', async () => {
    const f = fixture({ tasks: [{ key: 'a' }, { key: 'b' }] });
    const partial = await f.drain(f.runtime({ maxCommands: 2 }));
    expect(partial.commands).toHaveLength(2);
    expect(f.workers).toHaveLength(1);
    expect(partial.tasks.filter(task => task.status === 'queued')).toHaveLength(1);
    expect(partial.artifacts).toHaveLength(1);
    f.reopen();
    const snapshot = await f.drain();
    completed(snapshot);
    expect(f.workers).toHaveLength(2);
    expect(new Set(f.workers.map(worker => worker.command.taskId)).size).toBe(2);
    expect(snapshot.artifacts.find(artifact => artifact.id === partial.artifacts[0].id)).toEqual(partial.artifacts[0]);
    expect(f.mainSnapshots[1].tasks.some(task => task.status === 'submitted')).toBe(true);
  });

  it.each(['not_found', 'running', 'ambiguous'] as const)('reconciles every uncertain worker despite an earlier %s result, without resending', async kind => {
    const f = fixture({ tasks: [{ key: 'a' }, { key: 'b' }], losses: { a: 'lost_ack', b: 'lost_terminal' } });
    const partial = await f.drain();
    expect(partial.run.status).toBe('blocked');
    expect(partial.commands.filter(command => command.status === 'unknown')).toHaveLength(2);
    expect(f.workers).toHaveLength(2);
    expect(partial.artifacts).toHaveLength(0);
    f.reopen();
    // Running and terminal observations must describe the same remote turn.
    f.reconciliationOverrides.set('a', kind === 'running' ? { kind, turnId: f.worker('a').result.turnId } : { kind });
    const unresolved = await f.drain();
    expect(f.reconciled).toEqual(['a', 'b']);
    expect(unresolved.run.status).toBe('blocked');
    expect(unresolved.artifacts).toHaveLength(1);
    expect(unresolved.artifacts[0].taskId).toBe(f.worker('b').command.taskId);
    expect(unresolved.commands.filter(command => command.status === 'unknown')).toHaveLength(1);
    if (kind === 'running') expect(unresolved.commands.find(command => command.id === f.worker('a').command.id)?.turnId).toBe(f.worker('a').result.turnId);
    expect(f.turns).toHaveLength(3);
    await f.drain();
    expect(f.reconciled).toEqual(['a', 'b', 'a']);
    expect(f.turns).toHaveLength(3);
    f.reconciliationOverrides.delete('a');
    const complete = await f.drain();
    completed(complete);
    expect(f.workers).toHaveLength(2);
    expect(complete.artifacts).toHaveLength(2);
    expect(f.turns).toHaveLength(4);
    expect(f.instances.every(instance => instance.closed)).toBe(true);
  });

  it('persists a successful peer after another concurrent worker becomes unknown', async () => {
    const f = fixture({ tasks: [{ key: 'a' }, { key: 'b' }], gated: true, losses: { a: 'lost_ack' } });
    const running = f.drain();
    let returned = false;
    void running.then(() => { returned = true; }, () => { returned = true; });
    await expect.poll(() => f.workers.length, poll).toBe(2);
    f.worker('a').finish();
    await expect.poll(() => f.store.snapshot(f.runId).commands.some(command => command.status === 'unknown'), poll).toBe(true);
    expect(returned).toBe(false);
    expect(f.mainSnapshots).toHaveLength(1);
    f.worker('b').finish();
    const partial = await running;
    expect(partial.run.status).toBe('blocked');
    expect(partial.artifacts).toHaveLength(1);
    expect(partial.artifacts[0].taskId).toBe(f.worker('b').command.taskId);
    expect(f.instances.every(instance => instance.closed)).toBe(true);
    completed(await f.drain());
    expect(f.workers).toHaveLength(2);
  });

  it.each([false, true])('stops every active worker and releases the lease when a cleanup error is %s', async closeError => {
    const f = fixture({ tasks: [{ key: 'a' }, { key: 'b' }], gated: true, closeErrors: closeError ? ['a'] : [] });
    const runtime = f.runtime();
    const running = f.drain(runtime);
    await expect.poll(() => f.workers.length, poll).toBe(2);
    await runtime.stop().catch(() => {});
    expect(f.instances.filter(instance => instance.role === 'worker').every(instance => instance.closed)).toBe(true);
    await running.catch(() => {});
    expect(f.activeWorkers).toBe(0);
    const snapshot = f.store.snapshot(f.runId);
    expect(snapshot.artifacts).toHaveLength(0);
    expect(f.mainSnapshots).toHaveLength(1);
    const nextLease = f.store.acquireLease(f.runId, 'after_stopping_all_workers', 1000);
    f.store.releaseLease(nextLease);
  });

  it('closes every parallel worker on lease takeover and prevents their late results from committing', async () => {
    const f = fixture({ tasks: [{ key: 'a' }, { key: 'b' }], gated: true, virtualTime: true, deliverAfterClose: true });
    const running = f.drain(f.runtime({ owner: 'expired_controller', leaseMs: 1000 }));
    await expect.poll(() => f.workers.length, poll).toBe(2);
    f.advanceTime(1001);
    const replacement = f.store.acquireLease(f.runId, 'replacement_controller', 1000);
    // Only SQLite's injected clock advances. The real heartbeat closes both
    // adapters within its one-third-of-lease interval, without global mocks.
    await expect.poll(() => f.instances.filter(instance => instance.role === 'worker')
      .every(instance => instance.closed), { interval: 5, timeout: 1000 }).toBe(true);
    // Deliberately deliver both pending responses after teardown. This
    // exercises the fencing check even if close does not suppress a callback.
    f.worker('a').finish();
    f.worker('b').finish();
    const snapshot = await running;
    expect(f.activeWorkers).toBe(0);
    expect(snapshot.artifacts).toHaveLength(0);
    expect(snapshot.commands.filter(command => command.role === 'worker')
      .every(command => command.output === null && command.status !== 'completed')).toBe(true);
    expect(f.store.snapshot(f.runId).artifacts).toHaveLength(0);
    expect(f.mainSnapshots).toHaveLength(1);
    // Old-controller cleanup must not release or overwrite the new lease.
    expect(f.store.renewLease(replacement, 1000).epoch).toBe(replacement.epoch);
    f.store.releaseLease(replacement);
  });

  it('rejects a second drain on the same runtime while its parallel batch is active', async () => {
    const f = fixture({ tasks: [{ key: 'a' }, { key: 'b' }], gated: true });
    const runtime = f.runtime({ owner: 'same_controller_owner' });
    const running = f.drain(runtime);
    await expect.poll(() => f.workers.length, poll).toBe(2);
    await expect(runtime.drain(f.runId)).rejects.toMatchObject({ code: 'DRAIN_ALREADY_ACTIVE' });
    expect(f.workers).toHaveLength(2);
    expect(f.mainSnapshots).toHaveLength(1);
    f.worker('a').finish();
    f.worker('b').finish();
    completed(await running);
    expect(f.workers).toHaveLength(2);
  });

  it('cancels an unnecessary unstarted branch and completes with exactly the remaining accepted results', async () => {
    const f = fixture({ tasks: [{ key: 'a' }, { key: 'unused', dependsOn: ['a'] }, { key: 'b', dependsOn: ['a'] }], cancel: 'unused' });
    const snapshot = await f.drain();
    completed(snapshot);
    const unused = snapshot.tasks.find(task => task.taskKey === 'unused')!;
    expect(unused.status).toBe('cancelled');
    expect(snapshot.commands.some(command => command.taskId === unused.id)).toBe(false);
    expect(f.workers.map(worker => worker.key)).toEqual(['a', 'b']);
    const completeCall = f.toolCalls.find(call => call.name === 'complete_run')!;
    expect((completeCall.args as { acceptedResultIds: string[] }).acceptedResultIds.sort())
      .toEqual(snapshot.artifacts.map(artifact => artifact.id).sort());
  });
});
