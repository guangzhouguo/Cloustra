import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OrchestrationRuntime, type AdapterFactory, type RuntimeOptions } from '../src/server/orchestration/runtime.ts';
import { OrchestrationStore } from '../src/server/orchestration/store.ts';
import { callOrchestrationTool } from '../src/server/orchestration/tools.ts';
import type { CommandRecord, ReconciledTurn, RunSnapshot, ToolScope, TurnResult } from '../src/server/orchestration/types.ts';

const cleanup: Array<() => void> = [];
afterEach(() => { for (const dispose of cleanup.splice(0)) dispose(); });
const contribution = 'I independently computed 6 - 2 = 4 and checked that it agrees with the delegated 2 + 2 result.';
const fail = (code: string) => Object.assign(new Error(code), { code });
type Fault = 'lost_ack' | 'lost_terminal';
interface Scenario {
  fault?: Fault;
  faultRole?: 'worker' | 'final_main';
  rejectFirst?: boolean;
  toolsBeforeAck?: boolean;
  startFailure?: boolean;
  factoryFailure?: boolean;
  closeFailure?: boolean;
  workerText?: (command: CommandRecord) => string;
}

/** A remote history survives store close/reopen; runTurn itself is never retried. */
function fixture(scenario: Scenario = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'butler-orchestration-runtime-'));
  const filename = join(directory, 'state.sqlite');
  let store = new OrchestrationStore(filename);
  const runId = store.createRun({ objective: 'Check 2 + 2, independently verify, and integrate the result.' }).id;
  cleanup.push(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const remote = new Map<string, TurnResult>();
  const turns: Array<{ command: CommandRecord; threadId: string; clientMessageId: string }> = [];
  const reconciliations: Array<{ threadId: string; clientMessageId: string; turnId: string | null }> = [];
  const toolCalls: Array<{ name: string; args: unknown; error: string | null }> = [];
  const resumed: string[] = [];
  const completionSnapshots: RunSnapshot[] = [];
  const staleReviewErrors: string[] = [];
  let threadCount = 0;
  let adapterCount = 0;
  let closes = 0;
  let faultUsed = false;
  let rejectedResultId: string | null = null;
  let reconciliationOverride: ReconciledTurn | null = null;

  function tool(scope: ToolScope, name: string, args: unknown, expectedError?: string) {
    const response = callOrchestrationTool(store, scope, name, args);
    const value = JSON.parse(response.content[0].text) as { error?: string };
    const error = response.isError ? value.error ?? 'MISSING_TOOL_ERROR' : null;
    toolCalls.push({ name, args, error });
    if (expectedError) {
      staleReviewErrors.push(error ?? 'UNEXPECTED_SUCCESS');
      if (error !== expectedError) throw fail('UNEXPECTED_TOOL_OUTCOME');
    } else if (error) throw fail(error);
  }

  function mainTurn(scope: ToolScope): string {
    const before = store.snapshot(runId);
    if (!before.tasks.length) {
      const args = { requestId: 'delegate_sum', taskKey: 'sum', capability: 'verification',
        instruction: 'Compute 2 + 2 using the supplied numbers.', acceptance: 'Return the value 4 and show the arithmetic.' };
      tool(scope, 'delegate_task', args);
      // An MCP retry of exactly the same request cannot create a second task.
      tool(scope, 'delegate_task', args);
      return JSON.stringify({ status: 'waiting', summary: 'Delegated the arithmetic check; I will verify its result.' });
    }
    const task = before.tasks[0];
    if (task.status !== 'submitted' || !task.resultId) throw fail('UNEXPECTED_TASK_STATE');
    if (scenario.rejectFirst && task.attempt === 1) {
      rejectedResultId = task.resultId;
      tool(scope, 'review_task', { requestId: 'reject_first', taskId: task.id, resultId: task.resultId,
        decision: 'reject', reason: 'Show an independent reverse check in the revised evidence.' });
      return JSON.stringify({ status: 'waiting', summary: 'Requested stronger evidence before acceptance.' });
    }
    if (rejectedResultId) {
      tool(scope, 'review_task', { requestId: 'stale_review', taskId: task.id, resultId: rejectedResultId,
        decision: 'accept', reason: 'Attempt to use an earlier artifact must be rejected.' }, 'STALE_RESULT');
    }
    tool(scope, 'review_task', { requestId: `accept_attempt_${task.attempt}`, taskId: task.id,
      resultId: task.resultId, decision: 'accept', reason: 'The result and arithmetic evidence agree with my independent check.' });
    tool(scope, 'complete_run', { requestId: 'integrate', report: 'The delegated calculation and my independent check both give 4.',
      ownContribution: contribution, acceptedResultIds: [task.resultId] });
    // complete_run is committed while the main turn is still dispatching/acked.
    completionSnapshots.push(store.snapshot(runId));
    return JSON.stringify({ status: 'completed', summary: 'Integrated the accepted result with my independent calculation.' });
  }

  const factory: AdapterFactory = (command, lease) => {
    if (scenario.factoryFailure) throw fail('ADAPTER_FACTORY_FAILED');
    adapterCount++;
    let closed = false;
    return {
      async start() { if (scenario.startFailure) throw fail('ADAPTER_START_FAILED'); },
      async createThread() { return `owned_thread_${++threadCount}`; },
      async resumeThread(threadId) { resumed.push(threadId); },
      async runTurn(request, onAccepted) {
        if (turns.some(turn => turn.clientMessageId === request.clientMessageId)) throw fail('DUPLICATE_TURN_SEND');
        turns.push({ command, threadId: request.threadId, clientMessageId: request.clientMessageId });
        const turnId = `owned_turn_${turns.length}`;
        const faultTarget = scenario.faultRole === 'final_main'
          ? command.role === 'main' && store.snapshot(runId).tasks.some(task => task.status === 'submitted')
          : command.role === 'worker';
        const inject = faultTarget && !faultUsed ? scenario.fault : undefined;
        if (inject) faultUsed = true;
        const beforeAck = command.role === 'main' && scenario.toolsBeforeAck;
        if (!beforeAck && inject !== 'lost_ack') await onAccepted(turnId);
        const scope = { runId, owner: lease.owner, epoch: lease.epoch, commandId: command.id };
        const text = command.role === 'main' ? mainTurn(scope) : scenario.workerText?.(command) ?? JSON.stringify({
          taskId: command.taskId, attempt: command.attempt, answer: '4',
          evidence: command.attempt === 1 ? '2 + 2 = 4.' : '2 + 2 = 4; the reverse check is 4 - 2 = 2.',
        });
        const result: TurnResult = { threadId: request.threadId, turnId, status: 'completed', text };
        remote.set(request.clientMessageId, result);
        if (inject) throw fail('RPC_TIMEOUT');
        if (beforeAck) await onAccepted(turnId);
        return result;
      },
      async reconcile(threadId, clientMessageId, turnId) {
        reconciliations.push({ threadId, clientMessageId, turnId });
        if (reconciliationOverride) return reconciliationOverride;
        const result = remote.get(clientMessageId);
        if (!result) return { kind: 'not_found' };
        if (result.threadId !== threadId || (turnId && result.turnId !== turnId)) throw fail('REMOTE_BINDING_MISMATCH');
        return { kind: 'terminal', result };
      },
      async interrupt() {},
      async close() {
        if (!closed) { closed = true; closes++; }
        if (scenario.closeFailure) throw fail('ADAPTER_CLOSE_FAILED');
      },
    };
  };
  return {
    runId, turns, remote, reconciliations, toolCalls, resumed, completionSnapshots, staleReviewErrors,
    get store() { return store; },
    get adapterCount() { return adapterCount; },
    get closes() { return closes; },
    runtime(options: RuntimeOptions = {}) { return new OrchestrationRuntime(store, factory, options); },
    reopen() { store.close(); store = new OrchestrationStore(filename); },
    reconcileAs(result: ReconciledTurn) { reconciliationOverride = result; },
  };
}

function assertCompleted(snapshot: RunSnapshot) {
  expect(snapshot.run).toMatchObject({ status: 'completed', blockedReason: null, ownContribution: contribution });
  expect(snapshot.run.finalReport).toContain('independent check');
  expect(snapshot.tasks).toHaveLength(1);
  expect(snapshot.tasks[0].status).toBe('accepted');
  expect(snapshot.commands.every(command => command.status === 'completed')).toBe(true);
  expect(snapshot.events.every(event => event.handled)).toBe(true);
}

describe('durable orchestration runtime with real SQLite and a fake remote agent', () => {
  it('delegates through MCP, stores an artifact, accepts it in a new main turn, and settles completion before terminal', async () => {
    const f = fixture({ toolsBeforeAck: true });
    const snapshot = await f.runtime().drain(f.runId);
    assertCompleted(snapshot);
    expect(snapshot.commands.map(command => command.role)).toEqual(['main', 'worker', 'main']);
    expect(snapshot.artifacts).toHaveLength(1);
    const artifact = snapshot.artifacts[0];
    expect(artifact.sha256).toBe(createHash('sha256').update(artifact.content).digest('hex'));
    expect(JSON.parse(artifact.content)).toMatchObject({ taskId: snapshot.tasks[0].id, attempt: 1, answer: '4' });
    expect(f.toolCalls.map(call => call.name)).toEqual(['delegate_task', 'delegate_task', 'review_task', 'complete_run']);
    expect(f.toolCalls.every(call => !call.error)).toBe(true);
    expect(f.completionSnapshots).toHaveLength(1);
    expect(f.completionSnapshots[0].run.status).toBe('completed');
    expect(f.completionSnapshots[0].commands.at(-1)?.status).toBe('dispatching');
    expect(snapshot.commands[0].threadId).toBe(snapshot.commands[2].threadId);
    expect(snapshot.commands[1].threadId).not.toBe(snapshot.commands[0].threadId);
    expect(f.resumed).toContain(snapshot.run.mainThreadId);
    const completedSequence = snapshot.events.find(event => event.type === 'run.completed')!.sequence;
    const finalYield = snapshot.events.filter(event => event.type === 'main.yielded').at(-1)!.sequence;
    expect(finalYield).toBeGreaterThan(completedSequence);
    expect(f.closes).toBe(f.adapterCount);
  });

  it('reopens SQLite after the worker boundary and wakes the main agent without executing the worker again', async () => {
    const f = fixture();
    const partial = await f.runtime({ maxCommands: 2 }).drain(f.runId);
    expect(partial.run.status).toBe('running');
    expect(partial.tasks[0].status).toBe('submitted');
    expect(partial.artifacts).toHaveLength(1);
    expect(partial.events.some(event => event.type === 'task.submitted' && !event.handled)).toBe(true);
    expect(f.turns).toHaveLength(2);
    f.reopen();
    expect(f.store.snapshot(f.runId).artifacts).toEqual(partial.artifacts);
    const complete = await f.runtime().drain(f.runId);
    assertCompleted(complete);
    expect(complete.artifacts).toEqual(partial.artifacts);
    expect(f.turns.map(turn => turn.command.role)).toEqual(['main', 'worker', 'main']);
    expect(f.reconciliations).toHaveLength(0);
  });

  it('rejects attempt 1, runs one revision, refuses its stale artifact, and accepts only attempt 2', async () => {
    const f = fixture({ rejectFirst: true });
    const snapshot = await f.runtime().drain(f.runId);
    assertCompleted(snapshot);
    expect(snapshot.tasks[0]).toMatchObject({ status: 'accepted', attempt: 2 });
    expect(snapshot.artifacts.map(artifact => artifact.attempt)).toEqual([1, 2]);
    expect(snapshot.tasks[0].resultId).toBe(snapshot.artifacts[1].id);
    expect(snapshot.artifacts[0].id).not.toBe(snapshot.artifacts[1].id);
    expect(f.staleReviewErrors).toEqual(['STALE_RESULT']);
    expect(f.turns.map(turn => turn.command.role)).toEqual(['main', 'worker', 'main', 'worker', 'main']);
    expect(f.turns.filter(turn => turn.command.role === 'worker').map(turn => turn.command.attempt)).toEqual([1, 2]);
    expect(snapshot.events.filter(event => event.type === 'task.accepted')).toHaveLength(1);
    expect(f.closes).toBe(f.adapterCount);
  });

  it.each(['lost_ack', 'lost_terminal'] as const)('reconciles %s after reopening and never repeats the uncertain turn', async fault => {
    const f = fixture({ fault });
    const interrupted = await f.runtime().drain(f.runId);
    expect(interrupted.run).toMatchObject({ status: 'blocked', blockedReason: 'DELIVERY_UNKNOWN' });
    const uncertain = interrupted.commands.find(command => command.role === 'worker')!;
    expect(uncertain.status).toBe('unknown');
    expect(Boolean(uncertain.turnId)).toBe(fault === 'lost_terminal');
    expect(interrupted.artifacts).toHaveLength(0);
    expect(f.turns).toHaveLength(2);
    f.reopen();
    const snapshot = await f.runtime().drain(f.runId);
    assertCompleted(snapshot);
    expect(f.reconciliations).toEqual([{ threadId: uncertain.threadId, clientMessageId: uncertain.clientMessageId, turnId: uncertain.turnId }]);
    expect(f.turns.filter(turn => turn.command.id === uncertain.id)).toHaveLength(1);
    expect(f.turns).toHaveLength(3);
    expect(snapshot.artifacts).toHaveLength(1);
    expect(snapshot.artifacts[0].content).toBe(f.remote.get(uncertain.clientMessageId)!.text);
    expect(snapshot.commands.find(command => command.id === uncertain.id)?.turnId).toBe(f.remote.get(uncertain.clientMessageId)!.turnId);
    expect(snapshot.events.filter(event => event.type === 'task.submitted')).toHaveLength(1);
    expect(f.closes).toBe(f.adapterCount);
  });

  it.each(['lost_ack', 'lost_terminal'] as const)('settles the final main turn after %s even when complete_run was already committed', async fault => {
    const f = fixture({ fault, faultRole: 'final_main' });
    const partial = await f.runtime().drain(f.runId);
    expect(partial.run.status).toBe('completed');
    expect(partial.commands.at(-1)).toMatchObject({ role: 'main', status: 'unknown' });
    expect(partial.commands.some(command => ['queued', 'dispatching', 'acked', 'unknown'].includes(command.status))).toBe(true);
    expect(f.turns).toHaveLength(3);
    f.reopen();
    const snapshot = await f.runtime().drain(f.runId);
    assertCompleted(snapshot);
    expect(snapshot.artifacts).toEqual(partial.artifacts);
    expect(f.reconciliations).toHaveLength(1);
    expect(f.turns).toHaveLength(3);
    expect(f.toolCalls.filter(call => call.name === 'complete_run')).toHaveLength(1);
    expect(snapshot.events.filter(event => event.type === 'run.completed')).toHaveLength(1);
    expect(f.closes).toBe(f.adapterCount);
  });

  it.each(['not_found', 'running', 'ambiguous'] as const)('keeps unresolved %s history blocked across drains without replay', async kind => {
    const f = fixture({ fault: 'lost_ack' });
    await f.runtime().drain(f.runId);
    f.reopen();
    f.reconcileAs(kind === 'running' ? { kind, turnId: 'still_running_turn' } : { kind });
    for (let attempt = 0; attempt < 2; attempt++) {
      const snapshot = await f.runtime().drain(f.runId);
      expect(snapshot.run).toMatchObject({ status: 'blocked', blockedReason: 'DELIVERY_UNKNOWN' });
      expect(snapshot.commands.filter(command => command.status === 'unknown')).toHaveLength(1);
      expect(snapshot.commands).toHaveLength(2);
      expect(snapshot.artifacts).toHaveLength(0);
      expect(f.turns).toHaveLength(2);
    }
    expect(f.reconciliations).toHaveLength(2);
    expect(f.toolCalls.every(call => call.name === 'delegate_task')).toBe(true);
    expect(f.closes).toBe(f.adapterCount);
  });

  it.each(['lost_ack', 'lost_terminal'] as const)('does not import another thread or poison its binding after %s', async fault => {
    const f = fixture({ fault });
    const partial = await f.runtime().drain(f.runId);
    const command = partial.commands.find(item => item.role === 'worker')!;
    f.reconcileAs({ kind: 'terminal', result: { ...f.remote.get(command.clientMessageId)!, threadId: 'foreign_thread' } });
    const snapshot = await f.runtime().drain(f.runId);
    expect(snapshot.run.status).toBe('blocked');
    expect(snapshot.commands.find(item => item.id === command.id)).toMatchObject({ status: 'unknown', turnId: command.turnId });
    expect(snapshot.artifacts).toHaveLength(0);
    expect(f.turns).toHaveLength(2);
  });

  it('refuses a worker payload with the wrong task version instead of publishing an artifact', async () => {
    const f = fixture({ workerText: command => JSON.stringify({ taskId: command.taskId, attempt: command.attempt! + 1,
      answer: '4', evidence: '2 + 2 = 4.' }) });
    const snapshot = await f.runtime().drain(f.runId);
    expect(snapshot.run.status).toBe('blocked');
    expect(snapshot.artifacts).toHaveLength(0);
    expect(snapshot.tasks[0].status).toBe('failed');
    expect(snapshot.commands.find(command => command.role === 'worker')?.status).toBe('failed');
    expect(f.turns).toHaveLength(2);
    expect(f.toolCalls.every(call => call.name === 'delegate_task')).toBe(true);
  });

  it('releases the controller lease even when adapter cleanup rejects', async () => {
    const f = fixture({ closeFailure: true });
    await expect(f.runtime({ owner: 'controller_before_cleanup_error' }).drain(f.runId))
      .rejects.toMatchObject({ code: 'ADAPTER_CLOSE_FAILED' });
    const snapshot = f.store.snapshot(f.runId);
    expect(snapshot.commands[0].status).toBe('completed');
    expect(snapshot.tasks[0].status).toBe('queued');
    const nextLease = f.store.acquireLease(f.runId, 'controller_after_cleanup_error', 1000);
    expect(nextLease.owner).toBe('controller_after_cleanup_error');
    f.store.releaseLease(nextLease);
    expect(f.turns).toHaveLength(1);
  });

  it.each(['start', 'factory'] as const)('durably fails a local %s error before any remote thread or turn can exist', async stage => {
    const f = fixture(stage === 'start' ? { startFailure: true } : { factoryFailure: true });
    const snapshot = await f.runtime().drain(f.runId);
    expect(snapshot.run.status).toBe('blocked');
    expect(snapshot.commands).toHaveLength(1);
    expect(snapshot.commands[0]).toMatchObject({ status: 'failed', threadId: null, turnId: null });
    expect(f.turns).toHaveLength(0);
    expect(f.toolCalls).toHaveLength(0);
    f.reopen();
    const recovered = await f.runtime().drain(f.runId);
    expect(recovered.commands).toEqual(snapshot.commands);
    expect(f.reconciliations).toHaveLength(0);
    expect(f.turns).toHaveLength(0);
  });
});
