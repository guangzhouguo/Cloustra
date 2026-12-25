import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OrchestrationStore } from '../src/server/orchestration/store.ts';
import { OrchestrationRuntime, type AdapterFactory } from '../src/server/orchestration/runtime.ts';
import { callOrchestrationTool } from '../src/server/orchestration/tools.ts';
import { CLARIFYING_WORKER_SCHEMA } from '../src/server/orchestration/prompts.ts';
import type { CommandRecord, RunSnapshot, ToolScope, TurnResult } from '../src/server/orchestration/types.ts';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });
const fail = (code: string) => Object.assign(new Error(code), { code });
type Fault = 'question_ack' | 'continuation_ack' | 'main_after_reply' | 'continuation_failed' | 'budget' | 'unable' | 'invalid_question' | 'nul_question';
function fixture(fault?: Fault, downstream = false) {
  const directory = mkdtempSync(join(tmpdir(), 'butler-p6-runtime-')), path = join(directory, 'state.sqlite');
  let store = new OrchestrationStore(path), count = 0, injected = false;
  const runId = store.createRun({ objective: 'Revenue is 400; let separate workers check cost and profit, then integrate.', coordinationPolicy: 'interactive-v1' }).id;
  const remote = new Map<string, TurnResult>(), sent: CommandRecord[] = [], questions: RunSnapshot[] = [];
  cleanup.push(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const tool = (scope: ToolScope, name: string, input: unknown) => {
    const response = callOrchestrationTool(store, scope, name, input), value = JSON.parse(response.content[0].text);
    if (response.isError) throw fail(value.error ?? 'TEST_TOOL_FAILED'); return value;
  };
  const main = (scope: ToolScope) => {
    const state = store.snapshot(runId);
    if (!state.run.strategy) {
      tool(scope, 'plan_run', { requestId: 'strategy', mode: 'delegated', reason: 'Independent cost evidence is needed by the profit calculation.',
        acceptance: 'Cost 270, profit 130, checked and integrated.', ownWork: 'Recompute revenue minus cost and compare the worker evidence.' });
      tool(scope, 'delegate_task', { requestId: 'cost', taskKey: 'cost', capability: 'verification', instruction: 'Compute 90 + 110 + 70.', acceptance: '270 with arithmetic.' });
      tool(scope, 'delegate_task', { requestId: 'profit', taskKey: 'profit', capability: 'analysis', instruction: 'Revenue is 400. Clarify the missing cost before calculating profit.', acceptance: '130 with the main reply cited.' });
      if (downstream) {
        const tasks = store.snapshot(runId).tasks;
        tool(scope, 'delegate_task', { requestId: 'decision', taskKey: 'decision', capability: 'verification', instruction: 'Compute profit divided by revenue as a percent.', acceptance: '32.5% with accepted inputs.', dependsOnTaskIds: tasks.map(task => task.id) });
      }
      return { status: 'waiting', summary: 'Independent work dispatched.' };
    }
    for (const task of state.tasks.filter(task => task.status === 'submitted')) tool(scope, 'review_task', {
      requestId: 'accept_' + task.id, taskId: task.id, resultId: task.resultId, decision: 'accept', reason: 'Recomputed and verified the stated arithmetic.' });
    for (const question of state.clarifications ?? []) {
      if (question.status !== 'pending') continue;
      questions.push(state);
      const cost = store.snapshot(runId).tasks.find(task => task.taskKey === 'cost')!;
      tool(scope, 'answer_question', { requestId: 'answer_' + question.id, questionId: question.id, decision: fault === 'unable' ? 'unable' : 'answer',
        text: fault === 'unable' ? 'The required cost is not available in this scenario.' : 'The independently checked cost is 270; use it with revenue 400.',
        evidenceResultIds: fault === 'unable' ? [] : [cost.resultId!] });
      if (fault === 'main_after_reply' && !injected) { injected = true; return null; }
      if (fault === 'unable') return { status: 'waiting', summary: 'The missing fact cannot be provided.' };
    }
    const after = store.snapshot(runId);
    if (after.tasks.every(task => task.status === 'accepted')) {
      tool(scope, 'complete_run', { requestId: 'complete', report: 'Revenue 400, cost 270, profit 130, margin 32.5%.',
        ownContribution: 'I recomputed 400 - 270 = 130 and 130 / 400 = 32.5%.', acceptedResultIds: after.tasks.map(task => task.resultId!) });
      return { status: 'completed', summary: 'Checked the completed results.' };
    }
    return { status: 'waiting', summary: 'Continue from the durable replies and accepted results.' };
  };
  const factory: AdapterFactory = (command, lease) => ({
    async start() {}, async createThread() { return 'thread_' + command.id; }, async resumeThread() {},
    async runTurn(request, accepted) {
      expect(sent.some(prior => prior.clientMessageId === request.clientMessageId)).toBe(false);
      sent.push(command); const turnId = 'turn_' + ++count;
      const scope = { runId, owner: lease.owner, epoch: lease.epoch, commandId: command.id };
      let text: string | null, status: TurnResult['status'] = 'completed';
      const task = store.snapshot(runId).tasks.find(task => task.id === command.taskId);
      const asks = task?.taskKey === 'profit' && (!command.workerRound || fault === 'budget');
      const loseAck = !injected && (fault === 'question_ack' && asks || fault === 'continuation_ack' && task?.taskKey === 'profit' && command.workerRound === 1);
      if (!loseAck) await accepted(turnId);
      if (command.role === 'main') {
        const value = main(scope); text = value === null ? null : JSON.stringify(value); if (value === null) status = 'failed';
      } else {
        expect(request.outputSchema).toEqual(CLARIFYING_WORKER_SCHEMA);
        if (fault === 'continuation_failed' && command.workerRound === 1 && !injected) { status = 'failed'; text = null; injected = true; }
        else text = JSON.stringify({ kind: asks ? 'question' : 'result', taskId: command.taskId, attempt: command.attempt,
          question: asks ? 'What is the verified cost?' + (fault === 'nul_question' ? '\0' : '') : null,
          answer: asks ? fault === 'invalid_question' ? 'Pretend answer' : null : task?.taskKey === 'cost' ? '270' : task?.taskKey === 'decision' ? '32.5%' : '130',
          evidence: asks ? null : task?.taskKey === 'cost' ? '90 + 110 + 70 = 270.' : task?.taskKey === 'decision' ? '130 / 400 * 100 = 32.5.' : 'The bound main reply says cost 270, so 400 - 270 = 130.' });
      }
      const result = { threadId: request.threadId, turnId, status, text }; remote.set(request.clientMessageId, result);
      if (loseAck) { injected = true; throw fail('RPC_TIMEOUT'); } return result;
    },
    async reconcile(_thread, client) { const result = remote.get(client); return result ? { kind: 'terminal', result } : { kind: 'not_found' }; },
    async interrupt() {}, async close() {},
  });
  return { runId, sent, questions, get store() { return store; }, snapshot: () => store.snapshot(runId),
    drain: (options = {}) => new OrchestrationRuntime(store, factory, options).drain(runId),
    reopen() { store.close(); store = new OrchestrationStore(path); } };
}

describe('P6 bounded clarification runtime', () => {
  it('stores a question separately from a sibling result, restarts before and after reply, then unlocks dependencies only after acceptance', async () => {
    const f = fixture(undefined, true);
    await f.drain({ maxBatches: 1 });
    const asked = await f.drain({ maxBatches: 1 });
    expect(asked.clarifications).toHaveLength(1); expect(asked.artifacts).toHaveLength(1);
    expect(asked.clarifications![0].status).toBe('pending'); expect(asked.tasks.find(task => task.taskKey === 'decision')?.status).toBe('queued');
    expect(asked.commands.some(command => command.taskId === asked.tasks.find(task => task.taskKey === 'decision')?.id)).toBe(false);
    f.reopen(); const answered = await f.drain({ maxBatches: 1 });
    expect(answered.clarifications![0]).toMatchObject({ status: 'answered', reply: { decision: 'answer' } });
    expect(answered.artifacts).toHaveLength(1); f.reopen();
    const done = await f.drain(); expect(done.run.status).toBe('completed'); expect(done.artifacts).toHaveLength(3);
    const profit = done.tasks.find(task => task.taskKey === 'profit')!, rounds = done.commands.filter(command => command.taskId === profit.id);
    expect(rounds.map(command => [command.attempt, command.workerRound])).toEqual([[1, 0], [1, 1]]);
    expect(rounds[1].input).toContain(answered.clarifications![0].reply!.text);
    expect(rounds[1].input).toContain('90 + 110 + 70 = 270.');
    expect(rounds[1].clarificationBindings).toEqual([{ questionId: done.clarifications![0].id, sha256: done.clarifications![0].sha256 }]);
    expect(done.commands.map(command => command.clientMessageId).length).toBe(new Set(done.commands.map(command => command.clientMessageId)).size);
  });

  it.each(['question_ack', 'continuation_ack'] as const)('reconciles %s without another send or duplicate question', async fault => {
    const f = fixture(fault); const uncertain = await f.drain();
    expect(uncertain.commands.some(command => command.status === 'unknown')).toBe(true);
    expect(() => f.store.requestUiRetry(f.runId, { requestId: 'blind', commandId: uncertain.commands.find(command => command.status === 'unknown')!.id, reason: 'Must not replay.' })).toThrow(expect.objectContaining({ code: 'RECONCILIATION_REQUIRED' }));
    const sent = f.sent.length; f.reopen(); const reconciled = await f.drain({ reconcileOnly: true });
    expect(f.sent).toHaveLength(sent); expect(reconciled.clarifications).toHaveLength(1);
    const done = await f.drain(); expect(done.run.status).toBe('completed');
    expect(done.clarifications).toHaveLength(1); expect(done.artifacts).toHaveLength(2);
  });

  it.each(['main_after_reply', 'continuation_failed'] as const)('retains immutable reply bindings through explicit %s retry', async fault => {
    const f = fixture(fault), failed = await f.drain();
    expect(failed.run.status).toBe('blocked'); const question = failed.clarifications![0];
    expect(question.status).toBe('answered');
    const source = failed.commands.find(command => command.status === 'failed')!;
    f.store.requestUiRetry(f.runId, { requestId: 'retry', commandId: source.id, reason: 'Continue after confirmed failure.' });
    const done = await f.drain(); expect(done.run.status).toBe('completed'); expect(done.clarifications![0]).toEqual(question);
    expect(done.commands.find(command => command.retryOf === source.id)?.workerRound).toBe(source.workerRound);
  });

  it('blocks on an explicit unable reply without fabricating an artifact or looping', async () => {
    const f = fixture('unable'), state = await f.drain();
    expect(state.run).toMatchObject({ status: 'blocked', blockedReason: 'CLARIFICATION_UNRESOLVED' });
    expect(state.clarifications![0].status).toBe('unresolved'); expect(state.artifacts).toHaveLength(1);
    const count = f.sent.length; await f.drain(); expect(f.sent).toHaveLength(count);
  });

  it('bounds a repeated-question worker to two lifetime questions', async () => {
    const f = fixture('budget'), state = await f.drain();
    expect(state.run.status).toBe('blocked'); expect(state.clarifications).toHaveLength(2);
    expect(state.commands.filter(command => command.role === 'worker' && command.taskId === state.tasks.find(task => task.taskKey === 'profit')!.id)).toHaveLength(3);
    expect(state.artifacts).toHaveLength(1);
  });

  it('rejects a question carrying an answer instead of treating it as a partial result', async () => {
    const state = await fixture('invalid_question').drain();
    expect(state.run.status).toBe('blocked'); expect(state.clarifications).toEqual([]);
    expect(state.commands.find(command => command.status === 'failed')?.errorCode).toBe('INVALID_AGENT_RESULT');
  });

  it('records a NUL-bearing question as a known invalid terminal instead of trapping it in unknown recovery', async () => {
    const f = fixture('nul_question'), state = await f.drain();
    expect(state.run.status).toBe('blocked'); expect(state.clarifications).toEqual([]);
    const invalid = state.commands.find(command => command.errorCode === 'INVALID_AGENT_RESULT')!;
    expect(invalid.status).toBe('failed'); expect(JSON.parse(invalid.output!).question).toContain('\0');
    const sent = f.sent.length; f.reopen(); await f.drain({ reconcileOnly: true });
    expect(f.sent).toHaveLength(sent); expect(f.snapshot().commands.some(command => command.status === 'unknown')).toBe(false);
  });
});
