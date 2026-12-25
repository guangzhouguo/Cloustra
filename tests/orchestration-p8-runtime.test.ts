import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OrchestrationStore, awaitingUserInput, pendingUserInputs, finalReportDigest } from '../src/server/orchestration/store.ts';
import { OrchestrationRuntime, type AdapterFactory } from '../src/server/orchestration/runtime.ts';
import { callOrchestrationTool } from '../src/server/orchestration/tools.ts';
import { CONSULTATION_SCHEMA } from '../src/server/orchestration/prompts.ts';
import type { CommandRecord, ToolScope, TurnResult } from '../src/server/orchestration/types.ts';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });
type Fault = 'request_ack' | 'reply_ack' | 'review_ack' | 'request_failure' | 'reply_failure' | 'review_failure' | 'wrong_id' | 'recursive_output';
const fault = (code: string) => Object.assign(new Error(code), { code });
function fixture(options: { inject?: Fault; unable?: boolean } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'butler-p8-runtime-')), path = join(directory, 'state.sqlite');
  let store = new OrchestrationStore(path), injected = false;
  const runId = store.createRun({ objective: 'Calculate profit from revenue 400. Cost facts belong to a separate task.', coordinationPolicy: 'peer-v1' }).id;
  const sent: CommandRecord[] = [], remote = new Map<string, TurnResult>();
  cleanup.push(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const call = (scope: ToolScope, name: string, args: unknown) => {
    const result = callOrchestrationTool(store, scope, name, args), value = JSON.parse(result.content[0].text);
    if (result.isError) throw fault(value.error); return value;
  };
  const factory: AdapterFactory = (command, lease) => ({
    async start() {}, async createThread() { return 'thread_' + command.id; }, async resumeThread() {},
    async runTurn(request, accepted) {
      expect(sent.some(value => value.clientMessageId === command.clientMessageId)).toBe(false); sent.push(command);
      const turnId = 'turn_' + sent.length, scope = { runId, owner: lease.owner, epoch: lease.epoch, commandId: command.id };
      const state = store.snapshot(runId), q = state.clarifications?.[0], consultation = state.peerConsultations?.[0];
      const reply = state.peerReplies?.[0], review = state.peerReviews?.[0], pendingInput = pendingUserInputs(state)[0];
      const phase = command.kind === 'consultation' ? 'reply' : command.role === 'main' && q?.status === 'pending' && !consultation ? 'request'
        : command.role === 'main' && reply && !review ? 'review' : 'other';
      const inject = !injected && options.inject?.startsWith(phase + '_');
      const losesAck = inject && options.inject?.endsWith('_ack');
      if (!losesAck) await accepted(turnId);
      let text: string, status: TurnResult['status'] = 'completed';
      if (command.kind === 'consultation') {
        expect(request.outputSchema).toEqual(CONSULTATION_SCHEMA);
        expect(state.tasks.find(task => task.taskKey === 'cost')?.status).toBe('accepted');
        expect(state.artifacts).toHaveLength(1);
        const result = { consultationId: options.inject === 'wrong_id' ? 'not_this_consultation' : command.consultationId,
          decision: options.unable ? 'unable' : 'answer', text: options.unable ? 'The accepted audit contains no actual cost.' : 'Confirmed total cost is 270.',
          evidence: options.unable ? 'No confirmed number is present; do not guess.' : 'The accepted cost artifact lists 70 + 150 + 50 = 270.' };
        text = JSON.stringify({ ...result, ...(options.inject === 'recursive_output' ? { question: 'Ask a third agent.' } : {}) });
      } else if (command.role === 'worker') {
        const task = state.tasks.find(value => value.id === command.taskId)!;
        const question = task.taskKey === 'profit' && !command.workerRound;
        text = JSON.stringify({ kind: question ? 'question' : 'result', taskId: task.id, attempt: task.attempt,
          answer: question ? null : task.taskKey === 'cost' ? (options.unable ? 'No confirmed cost is available.' : '70, 150 and 50 are the cost items.') : '130',
          evidence: question ? null : task.taskKey === 'cost' ? 'Audit of the provided cost record.' : '400 - 270 = 130.',
          question: question ? 'What is the confirmed total cost?' : null });
      } else {
        let done = false;
        if (!state.run.strategy) {
          call(scope, 'plan_run', { requestId: 'plan', mode: 'delegated', reason: 'Separate audit and calculation.', acceptance: 'Trace cost evidence and verify profit.', ownWork: 'Recompute subtraction and reverse addition.' });
          call(scope, 'delegate_task', { requestId: 'cost', taskKey: 'cost', capability: 'verification', instruction: options.unable ? 'Verify that the record has no confirmed cost.' : 'Audit cost items 70, 150 and 50.', acceptance: 'Report supported facts only.' });
          call(scope, 'delegate_task', { requestId: 'profit', taskKey: 'profit', capability: 'analysis', instruction: 'Revenue 400. Ask for the missing cost.', acceptance: 'Use confirmed cost and show subtraction.' });
        } else if (phase === 'request') {
          const target = state.tasks.find(task => task.taskKey === 'cost')!;
          call(scope, 'review_task', { requestId: 'accept_cost', taskId: target.id, resultId: target.resultId, decision: 'accept', reason: 'The audit accurately states available evidence.' });
          call(scope, 'consult_peer', { requestId: 'consult', questionId: q!.id, targetTaskId: target.id, targetResultId: target.resultId, reason: 'Explain the exact cost audit for the pending question.' });
          expect(store.snapshot(runId).commands.filter(value => value.kind === 'consultation')).toHaveLength(0);
        } else if (phase === 'review') {
          call(scope, 'review_peer', { requestId: 'review_peer', consultationId: consultation!.id, replyId: reply!.id,
            decision: options.unable ? 'reject' : 'adopt', text: options.unable ? 'This accurately states the limitation but cannot supply a confirmed cost.' : 'Independently checked 70 + 150 + 50 = 270. Use cost 270.' });
          if (options.unable) call(scope, 'answer_question', { requestId: 'unable', questionId: q!.id, decision: 'unable', text: 'The actual cost must be supplied by the user.', evidenceResultIds: [] });
        } else if (pendingInput) {
          call(scope, 'resolve_question', { requestId: 'user_resolution', questionId: q!.id, inputId: pendingInput.id, decision: 'answer', text: 'User confirmed cost 270.', evidenceResultIds: [] });
        } else {
          const target = state.tasks.find(task => task.taskKey === 'profit');
          if (target?.status === 'submitted') {
            call(scope, 'review_task', { requestId: 'accept_profit', taskId: target.id, resultId: target.resultId, decision: 'accept', reason: '400 - 270 = 130 checked.' });
            call(scope, 'complete_run', { requestId: 'complete', report: 'Revenue 400; cost 270; profit 130.', ownContribution: 'I checked 70 + 150 + 50 = 270, 400 - 270 = 130 and 130 + 270 = 400.', acceptedResultIds: state.tasks.map(task => task.resultId!) });
            done = true;
          }
        }
        text = JSON.stringify({ status: done ? 'completed' : 'waiting', summary: 'Continue from durable state.' });
      }
      if (inject && options.inject?.endsWith('_failure')) { status = 'failed'; injected = true; }
      const result = { threadId: request.threadId, turnId, status, text }; remote.set(request.clientMessageId, result);
      if (losesAck) { injected = true; throw fault('RPC_TIMEOUT'); }
      return result;
    },
    async reconcile(_thread, client) { const result = remote.get(client); return result ? { kind: 'terminal', result } : { kind: 'not_found' }; },
    async interrupt() {}, async close() {},
  });
  return { runId, sent, get store() { return store; }, snapshot: () => store.snapshot(runId),
    drain: (options = {}) => new OrchestrationRuntime(store, factory, options).drain(runId),
    reopen() { store.close(); store = new OrchestrationStore(path); } };
}
function checkDone(state: ReturnType<ReturnType<typeof fixture>['snapshot']>) {
  expect(state.run.status).toBe('completed'); expect(state.tasks).toHaveLength(2); expect(state.artifacts).toHaveLength(2);
  expect(state.peerConsultations).toHaveLength(1); expect(state.peerReplies).toHaveLength(1); expect(state.peerReviews).toHaveLength(1);
  expect(state.tasks.find(task => task.taskKey === 'profit')).toMatchObject({ attempt: 1, revision: 1, workerRound: 1, status: 'accepted' });
  expect(state.tasks.find(task => task.taskKey === 'cost')).toEqual(state.peerConsultations![0].context.targetTask);
  expect(state.artifacts.find(artifact => artifact.id === state.peerConsultations![0].targetResultId)).toEqual(state.peerConsultations![0].context.targetArtifact);
  expect(finalReportDigest(state)).toMatch(/^[a-f0-9]{64}$/);
}

describe('P8 durable, main-reviewed peer consultation runtime', () => {
  it('separates routing, peer reply and main adoption across restarts; only adoption unlocks the original worker', async () => {
    const f = fixture(), requested = await f.drain({ maxBatches: 3 });
    expect(requested.peerConsultations).toHaveLength(1); expect(requested.commands.some(command => command.kind === 'consultation')).toBe(false);
    const target = requested.tasks.find(task => task.taskKey === 'cost')!, artifact = requested.artifacts[0];
    f.reopen(); const replied = await f.drain({ maxBatches: 1 });
    expect(replied.peerReplies).toHaveLength(1); expect(replied.peerReviews).toHaveLength(0);
    expect(replied.clarifications![0].status).toBe('pending'); expect(replied.artifacts).toEqual([artifact]);
    expect(replied.tasks.find(task => task.id === target.id)).toEqual(target);
    expect(replied.commands.filter(command => command.taskId === target.id)).toHaveLength(2);
    f.reopen(); const adopted = await f.drain({ maxBatches: 1 });
    expect(adopted.clarifications![0].reply?.peerBindings).toEqual([{ consultationId: adopted.peerConsultations![0].id,
      replyId: adopted.peerReplies![0].id, reviewId: adopted.peerReviews![0].id, sha256: adopted.peerReviews![0].sha256 }]);
    expect(adopted.artifacts).toHaveLength(1);
    f.reopen(); const done = await f.drain(); checkDone(done);
    const continuation = done.commands.find(command => command.kind !== 'consultation' && command.role === 'worker' && command.workerRound === 1)!;
    const context = JSON.parse(continuation.input.trim().split('\n').at(-1)!);
    expect(context.peerEvidence[done.clarifications![0].id]).toEqual([{ consultation: done.peerConsultations![0], reply: done.peerReplies![0], review: done.peerReviews![0] }]);
    expect(done.commands).toHaveLength(8);
  });
  it('rejects a semantic unable without generating an artifact, then follows P7 user input recovery', async () => {
    const f = fixture({ unable: true }), waiting = await f.drain();
    expect(awaitingUserInput(waiting)).toBe(true); expect(waiting.peerReplies![0].decision).toBe('unable');
    expect(waiting.peerReviews![0].decision).toBe('reject'); expect(waiting.artifacts).toHaveLength(1);
    expect(waiting.commands.find(command => command.kind === 'consultation')?.status).toBe('completed');
    const count = f.sent.length; await f.drain(); expect(f.sent).toHaveLength(count);
    f.store.requestUiInput(f.runId, { requestId: 'input', questionId: waiting.clarifications![0].id, expectedSubmissionCount: 0, text: '270' });
    expect(f.sent).toHaveLength(count); f.reopen(); const done = await f.drain(); checkDone(done);
    expect(done.clarifications![0]).toEqual(waiting.clarifications![0]); expect(done.userInputResolutions).toHaveLength(1);
  });
  it.each(['request_ack', 'reply_ack', 'review_ack'] as const)('reconciles %s without re-executing committed peer effects', async inject => {
    const f = fixture({ inject }), unknown = await f.drain(), source = unknown.commands.find(command => command.status === 'unknown')!;
    expect(source).toBeDefined(); const count = f.sent.length;
    expect(() => f.store.requestUiRetry(f.runId, { requestId: 'blind', commandId: source.id, reason: 'Unknown must not retry.' })).toThrow(expect.objectContaining({ code: 'RECONCILIATION_REQUIRED' }));
    f.reopen(); const reconciled = await f.drain({ reconcileOnly: true }); expect(f.sent).toHaveLength(count);
    expect(reconciled.peerConsultations).toEqual(unknown.peerConsultations); expect(reconciled.peerReviews).toEqual(unknown.peerReviews);
    if (inject !== 'reply_ack') expect(reconciled.peerReplies).toEqual(unknown.peerReplies);
    expect(reconciled.tasks).toEqual(unknown.tasks); checkDone(await f.drain());
  });
  it.each(['request_failure', 'reply_failure', 'review_failure'] as const)('uses an explicit bounded retry after %s while keeping the target task intact', async inject => {
    const f = fixture({ inject }), failed = await f.drain(), source = failed.commands.find(command => command.status === 'failed')!;
    expect(failed.run.status).toBe('blocked'); expect(source).toBeDefined();
    const target = failed.tasks.find(task => task.taskKey === 'cost')!, before = f.sent.length;
    f.store.requestUiRetry(f.runId, { requestId: 'retry', commandId: source.id, reason: 'Resume the known failure under the frozen context.' });
    expect(f.sent).toHaveLength(before); f.reopen(); const done = await f.drain(); checkDone(done);
    expect(done.tasks.find(task => task.id === target.id)).toEqual(target);
    const peer = done.commands.filter(command => command.kind === 'consultation');
    if (inject === 'reply_failure') {
      expect(peer.map(command => command.consultationAttempt)).toEqual([1, 2]); expect(peer[1].input).toBe(peer[0].input);
    } else expect(peer).toHaveLength(1);
  });
  it.each(['wrong_id', 'recursive_output'] as const)('rejects %s without mutating the accepted peer task', async inject => {
    const f = fixture({ inject }), stopped = await f.drain();
    expect(stopped.run.status).toBe('blocked'); expect(stopped.peerReplies).toHaveLength(0); expect(stopped.peerReviews).toHaveLength(0);
    expect(stopped.commands.find(command => command.kind === 'consultation')).toMatchObject({ status: 'failed', errorCode: 'INVALID_AGENT_RESULT' });
    expect(stopped.tasks.find(task => task.taskKey === 'cost')).toEqual(stopped.peerConsultations![0].context.targetTask);
    expect(stopped.artifacts).toEqual([stopped.peerConsultations![0].context.targetArtifact]);
  });
});
