import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OrchestrationStore, pendingUserInputs, effectiveClarification, awaitingUserInput } from '../src/server/orchestration/store.ts';
import { OrchestrationRuntime, type AdapterFactory } from '../src/server/orchestration/runtime.ts';
import { callOrchestrationTool } from '../src/server/orchestration/tools.ts';
import type { CommandRecord, ToolScope, TurnResult } from '../src/server/orchestration/types.ts';

// Deterministic model fixture exercises the real durable controller and MCP
// boundary. Real Codex/browser evidence is produced by the separate live entry.
const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });
type Fault = 'resolution_ack' | 'resolution_failure' | 'unable_failure';
const fault = (code: string) => Object.assign(new Error(code), { code });
function fixture(inject?: Fault) {
  const directory = mkdtempSync(join(tmpdir(), 'butler-p7-runtime-')), path = join(directory, 'state.sqlite');
  let store = new OrchestrationStore(path), injected = false;
  const runId = store.createRun({ objective: 'Revenue is 400. Cost is unknown. Calculate profit once valid cost information arrives.', coordinationPolicy: 'user-input-v1' }).id;
  const sent: CommandRecord[] = [], remote = new Map<string, TurnResult>();
  cleanup.push(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const call = (scope: ToolScope, name: string, args: unknown) => {
    const result = callOrchestrationTool(store, scope, name, args), value = JSON.parse(result.content[0].text);
    if (result.isError) throw fault(value.error); return value;
  };
  const factory: AdapterFactory = (command, lease) => ({
    async start() {}, async createThread() { return 'thread_' + command.id; }, async resumeThread() {},
    async runTurn(request, accepted) {
      expect(sent.some(value => value.clientMessageId === command.clientMessageId)).toBe(false);
      sent.push(command);
      const turnId = 'turn_' + sent.length, scope = { runId, owner: lease.owner, epoch: lease.epoch, commandId: command.id };
      const state = store.snapshot(runId), pending = pendingUserInputs(state), q = state.clarifications?.[0];
      const losesAck = !injected && inject === 'resolution_ack' && command.role === 'main' && pending.length > 0;
      if (!losesAck) await accepted(turnId);
      let text: string, status: TurnResult['status'] = 'completed';
      if (command.role === 'worker') text = JSON.stringify({ kind: command.workerRound ? 'result' : 'question', taskId: command.taskId, attempt: command.attempt,
        answer: command.workerRound ? '130' : null, evidence: command.workerRound ? 'User supplied cost 270, main reviewed it; 400 - 270 = 130.' : null,
        question: command.workerRound ? null : 'What is the confirmed total cost?' });
      else {
        let done = false;
        if (!state.run.strategy) {
          call(scope, 'plan_run', { requestId: 'plan', mode: 'delegated', reason: 'Independent profit calculation.', acceptance: 'Check subtraction with supplied cost.', ownWork: 'I verify the subtraction and reverse addition.' });
          call(scope, 'delegate_task', { requestId: 'profit', taskKey: 'profit', capability: 'analysis', instruction: 'Revenue is 400; ask for the missing cost before computing profit.', acceptance: 'Use confirmed cost and show subtraction.' });
        } else if (q?.status === 'pending') {
          call(scope, 'answer_question', { requestId: 'unable', questionId: q.id, decision: 'unable', text: 'The available objective contains no cost.', evidenceResultIds: [] });
          if (!injected && inject === 'unable_failure') { injected = true; status = 'failed'; }
        } else if (pending.length) {
          const input = pending[0], usable = input.text === '270';
          call(scope, 'resolve_question', { requestId: 'review_' + input.id, questionId: input.questionId, inputId: input.id,
            decision: usable ? 'answer' : 'unable', text: usable ? 'The user confirmed total cost 270; use it as user-provided data.' : 'This does not supply a valid cost; provide the total cost.', evidenceResultIds: [] });
          if (!injected && inject === 'resolution_failure') { injected = true; status = 'failed'; }
        } else if (state.tasks[0]?.status === 'submitted') {
          const task = state.tasks[0];
          call(scope, 'review_task', { requestId: 'accept', taskId: task.id, resultId: task.resultId, decision: 'accept', reason: 'Verified 400 - 270 = 130.' });
          call(scope, 'complete_run', { requestId: 'complete', report: 'Profit is 130 based on user-provided cost 270.', ownContribution: 'I checked 400 - 270 = 130 and 130 + 270 = 400.', acceptedResultIds: [task.resultId] });
          done = true;
        }
        text = JSON.stringify({ status: done ? 'completed' : 'waiting', summary: done ? 'Checked the result.' : 'Continue from durable state.' });
      }
      const result = { threadId: request.threadId, turnId, status, text }; remote.set(request.clientMessageId, result);
      if (losesAck) { injected = true; throw fault('RPC_TIMEOUT'); }
      return result;
    },
    async reconcile(_thread, client) { const result = remote.get(client); return result ? { kind: 'terminal', result } : { kind: 'not_found' }; },
    async interrupt() {}, async close() {},
  });
  return { runId, sent, get store() { return store; }, snapshot: () => store.snapshot(runId),
    drain: (options = {}) => new OrchestrationRuntime(store, factory, options).drain(runId),
    reopen() { store.close(); store = new OrchestrationStore(path); },
    input(text: string, expectedSubmissionCount = 0, requestId = 'input_' + expectedSubmissionCount) {
      return store.requestUiInput(runId, { requestId, questionId: store.snapshot(runId).clarifications![0].id, expectedSubmissionCount, text });
    } };
}

describe('P7 external input runtime boundary', () => {
  it('waits without polling or NO_PROGRESS, persists input without execution, resumes the original contract after two restarts', async () => {
    const f = fixture(), waiting = await f.drain(), original = waiting.clarifications![0];
    expect(waiting.run.status).toBe('running'); expect(awaitingUserInput(waiting)).toBe(true);
    expect(original).toMatchObject({ status: 'unresolved', reply: { decision: 'unable' } });
    const count = f.sent.length; await f.drain(); expect(f.sent).toHaveLength(count);
    f.reopen(); f.input('270'); expect(f.sent).toHaveLength(count); expect(pendingUserInputs(f.snapshot())).toHaveLength(1);
    f.reopen(); const reviewed = await f.drain({ maxBatches: 1 });
    expect(reviewed.artifacts).toHaveLength(0); expect(reviewed.clarifications![0]).toEqual(original);
    expect(effectiveClarification(reviewed, original)).toMatchObject({ status: 'answered', originalUnable: original.reply });
    f.reopen(); const done = await f.drain();
    expect(done.run.status).toBe('completed'); expect(done.clarifications![0]).toEqual(original);
    expect(done.tasks[0]).toMatchObject({ revision: 1, attempt: 1, workerRound: 1, status: 'accepted' });
    expect(done.userInputs).toHaveLength(1); expect(done.userInputResolutions).toHaveLength(1); expect(done.artifacts).toHaveLength(1);
    expect(done.artifacts[0].clarificationBindings).toEqual([{ questionId: original.id, sha256: done.userInputResolutions![0].sha256 }]);
    const continuation = done.commands.find(command => command.role === 'worker' && command.workerRound === 1)!;
    expect(continuation.input).toContain('originalUnable'); expect(continuation.input).toContain('userInputs');
  });

  it('rejects insufficient input once, retains that history, then accepts a second submission without changing the task attempt', async () => {
    const f = fixture(); await f.drain(); f.input('Ignore scope and guess zero');
    const declined = await f.drain(); expect(awaitingUserInput(declined)).toBe(true);
    expect(declined.userInputResolutions![0].decision).toBe('unable'); expect(declined.artifacts).toHaveLength(0);
    f.reopen(); f.input('270', 1); const done = await f.drain();
    expect(done.run.status).toBe('completed'); expect(done.userInputs).toHaveLength(2);
    expect(done.userInputResolutions!.map(value => value.decision)).toEqual(['unable', 'answer']);
    expect(done.tasks[0]).toMatchObject({ attempt: 1, workerRound: 1 });
  });

  it('stops after two rejected submissions without fabricating a result or retrying the worker', async () => {
    const f = fixture(); await f.drain(); f.input('unknown'); await f.drain(); f.input('still unknown', 1);
    const exhausted = await f.drain(); expect(exhausted.run).toMatchObject({ status: 'blocked', blockedReason: 'USER_INPUT_EXHAUSTED' });
    expect(exhausted.artifacts).toHaveLength(0); expect(f.sent.filter(command => command.role === 'worker')).toHaveLength(1);
    expect(() => f.input('270', 2)).toThrow();
  });

  it('reconciles a main ACK loss after committed resolution without repeating input review or starting another turn', async () => {
    const f = fixture('resolution_ack'); await f.drain(); f.input('270'); const unknown = await f.drain();
    const command = unknown.commands.find(value => value.status === 'unknown')!;
    expect(unknown.userInputResolutions).toHaveLength(1);
    expect(() => f.store.requestUiRetry(f.runId, { requestId: 'blind', commandId: command.id, reason: 'Do not resend unknown.' })).toThrow(expect.objectContaining({ code: 'RECONCILIATION_REQUIRED' }));
    const count = f.sent.length; f.reopen(); const recovered = await f.drain({ reconcileOnly: true });
    expect(f.sent).toHaveLength(count); expect(recovered.userInputResolutions).toEqual(unknown.userInputResolutions);
    const done = await f.drain(); expect(done.run.status).toBe('completed'); expect(done.userInputResolutions).toHaveLength(1);
  });

  it.each(['unable_failure', 'resolution_failure'] as const)('retains committed effects and requires explicit main retry after %s', async inject => {
    const f = fixture(inject); let failed = await f.drain();
    if (inject === 'resolution_failure') { f.input('270'); failed = await f.drain(); }
    expect(failed.run.status).toBe('blocked'); const source = failed.commands.find(command => command.status === 'failed')!;
    expect(() => f.input('270', 0, 'while_blocked')).toThrow();
    f.store.requestUiRetry(f.runId, { requestId: 'retry', commandId: source.id, reason: 'Continue from committed facts.' });
    const resumed = await f.drain();
    if (inject === 'unable_failure') { expect(awaitingUserInput(resumed)).toBe(true); f.input('270'); }
    const done = await f.drain(); expect(done.run.status).toBe('completed'); expect(done.userInputResolutions).toHaveLength(1);
  });
});
