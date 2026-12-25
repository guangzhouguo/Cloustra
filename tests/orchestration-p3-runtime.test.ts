import { afterEach, expect, it } from 'vitest';
import { OrchestrationStore } from '../src/server/orchestration/store.js';
import { OrchestrationRuntime, type AdapterFactory, type RuntimeOptions } from '../src/server/orchestration/runtime.js';
import type { TurnResult } from '../src/server/orchestration/types.js';

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture() {
  const store = new OrchestrationStore(':memory:');
  cleanup.push(() => store.close());
  const runId = store.createRun({ objective: 'Compute and independently verify 2 + 2.' }).id;
  const workers = deferred<void>(), bothStarted = deferred<void>();
  const remote = new Map<string, TurnResult>();
  const sent: string[] = [], reconciled: string[] = [];
  let threads = 0, startedWorkers = 0, pause = false, loseWorkerTerminals = false;
  const factory: AdapterFactory = (command, lease) => ({
    async start() {},
    async createThread() { return `thread-${++threads}`; },
    async resumeThread() {},
    async close() {},
    async interrupt() {},
    async reconcile(_threadId, clientMessageId) {
      reconciled.push(clientMessageId);
      const result = remote.get(clientMessageId);
      return result ? { kind: 'terminal', result } : { kind: 'not_found' };
    },
    async runTurn(request, onAccepted) {
      if (sent.includes(request.clientMessageId)) throw Error('Duplicate remote submission');
      sent.push(request.clientMessageId);
      const turnId = `turn-${sent.length}`;
      await onAccepted(turnId);
      const scope = { runId, commandId: command.id, owner: lease.owner, epoch: lease.epoch };
      let text: string;
      if (command.role === 'main') {
        const snapshot = store.snapshot(runId);
        if (!snapshot.tasks.length) {
          for (const taskKey of ['compute', 'verify']) store.delegate(scope, {
            requestId: `delegate-${taskKey}`, taskKey, capability: 'verification',
            instruction: 'Compute 2 + 2.', acceptance: 'The value is 4 with arithmetic evidence.',
          });
          text = JSON.stringify({ status: 'waiting', summary: 'Two independent checks are queued.' });
        } else {
          for (const task of snapshot.tasks) store.review(scope, {
            requestId: `review-${task.id}`, taskId: task.id, resultId: task.resultId!,
            decision: 'accept', reason: 'I independently confirmed that 2 + 2 = 4.',
          });
          store.complete(scope, {
            requestId: 'complete', report: 'Both checks give 4.',
            ownContribution: 'I checked the calculation independently: 4 - 2 = 2.',
            acceptedResultIds: snapshot.tasks.map(task => task.resultId!),
          });
          text = JSON.stringify({ status: 'completed', summary: 'Reviewed and integrated both checks.' });
        }
      } else {
        if (++startedWorkers === 2) bothStarted.resolve();
        await workers.promise;
        text = JSON.stringify({ taskId: command.taskId, attempt: command.attempt, answer: '4', evidence: '2 + 2 = 4.' });
      }
      const result: TurnResult = { threadId: request.threadId, turnId, status: 'completed', text };
      remote.set(request.clientMessageId, result);
      if (command.role === 'worker' && loseWorkerTerminals) throw Object.assign(Error('lost terminal'), { code: 'RPC_DISCONNECTED' });
      return result;
    },
  });
  const runtime = (options: RuntimeOptions = {}) => new OrchestrationRuntime(store, factory, options);
  return { store, runId, runtime, sent, reconciled, bothStarted: bothStarted.promise,
    release: () => workers.resolve(), pause: () => { pause = true; }, shouldPause: () => pause,
    loseTerminals: () => { loseWorkerTerminals = true; } };
}

it('steps by complete batches without pre-creating or splitting the next parallel batch', async () => {
  const f = fixture();
  const plan = await f.runtime({ maxBatches: 1 }).drain(f.runId);
  expect(plan.commands).toHaveLength(1);
  expect(plan.tasks.every(task => task.status === 'queued')).toBe(true);
  const pending = f.runtime({ maxBatches: 1 }).drain(f.runId);
  await f.bothStarted;
  expect(f.store.snapshot(f.runId).commands.filter(command => command.status === 'acked')).toHaveLength(2);
  f.release();
  const batch = await pending;
  expect(batch.commands).toHaveLength(3);
  expect(batch.tasks.every(task => task.status === 'submitted')).toBe(true);
  const completed = await f.runtime().drain(f.runId);
  expect(completed.run.status).toBe('completed');
  expect(new Set(f.sent).size).toBe(4);
});

it('honors pause after every worker in the current batch settles and resumes with no duplicate submission', async () => {
  const f = fixture();
  const pending = f.runtime({ shouldPause: f.shouldPause }).drain(f.runId);
  await f.bothStarted;
  f.pause();
  expect(f.store.snapshot(f.runId).tasks.every(task => task.status === 'running')).toBe(true);
  f.release();
  const paused = await pending;
  expect(paused.run.status).toBe('running');
  expect(paused.commands).toHaveLength(3);
  expect(paused.tasks.every(task => task.status === 'submitted')).toBe(true);
  const completed = await f.runtime().drain(f.runId);
  expect(completed.run.status).toBe('completed');
  expect(completed.commands.slice(0, 3).map(command => command.id)).toEqual(paused.commands.map(command => command.id));
  expect(f.sent).toHaveLength(4);
});

it('reconciliation-only recovers both exact remote terminals without starting the waiting main turn', async () => {
  const f = fixture();
  f.loseTerminals();
  const pending = f.runtime().drain(f.runId);
  await f.bothStarted;
  f.release();
  expect((await pending).commands.filter(command => command.status === 'unknown')).toHaveLength(2);
  const before = [...f.sent];
  const reconciled = await f.runtime({ reconcileOnly: true }).drain(f.runId);
  expect(f.reconciled).toHaveLength(2);
  expect(f.sent).toEqual(before);
  expect(reconciled.commands).toHaveLength(3);
  expect(reconciled.tasks.every(task => task.status === 'submitted')).toBe(true);
  expect(reconciled.run.status).toBe('running');
  expect((await f.runtime().drain(f.runId)).run.status).toBe('completed');
});

it('a pre-existing pause prevents the initial model turn and invalid batch limits do not acquire a lease', async () => {
  const f = fixture();
  const paused = await f.runtime({ shouldPause: () => true }).drain(f.runId);
  expect(paused.commands).toEqual([]);
  expect(f.sent).toEqual([]);
  await expect(f.runtime({ maxBatches: 0 }).drain(f.runId)).rejects.toMatchObject({ code: 'INVALID_BATCH_LIMIT' });
  expect((await f.runtime({ maxBatches: 1 }).drain(f.runId)).commands).toHaveLength(1);
});
