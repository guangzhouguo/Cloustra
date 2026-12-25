import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OrchestrationStore, finalReportDigest } from '../src/server/orchestration/store.ts';
import { OrchestrationRuntime, type AdapterFactory } from '../src/server/orchestration/runtime.ts';
import { callOrchestrationTool } from '../src/server/orchestration/tools.ts';
import { loadLeadSkill } from '../src/server/orchestration/lead-skill.ts';
import type { ToolScope } from '../src/server/orchestration/types.ts';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const close of cleanups.splice(0)) close(); });
function fixture(action: (scope: ToolScope, store: OrchestrationStore, attempt: number) => string) {
  const directory = mkdtempSync(join(tmpdir(), 'butler-p5-runtime-'));
  const store = new OrchestrationStore(join(directory, 'state.sqlite'));
  cleanups.push(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const run = store.createRun({ objective: 'Compute 17 + 25 and check it.', coordinationPolicy: 'adaptive-v1' });
  let attempts = 0;
  const factory: AdapterFactory = (command, lease) => ({
    async start() {}, async createThread() { return 'owned-main'; }, async resumeThread() {},
    async runTurn(request, accepted) {
      const turnId = `turn-${++attempts}`; await accepted(turnId);
      return { threadId: request.threadId, turnId, status: 'completed',
        text: action({ runId: run.id, commandId: command.id, owner: lease.owner, epoch: lease.epoch }, store, attempts) };
    },
    async reconcile() { return { kind: 'not_found' }; }, async interrupt() {}, async close() {},
  });
  return { store, run, drain: () => new OrchestrationRuntime(store, factory).drain(run.id) };
}
function tool(store: OrchestrationStore, scope: ToolScope, name: string, input: unknown) {
  const result = callOrchestrationTool(store, scope, name, input);
  if (result.isError) throw new Error(result.content[0].text);
}
const plan = { requestId: 'choose_direct', mode: 'direct', reason: 'One small calculation can be independently checked in this main turn.',
  acceptance: 'The answer is 42 with a reverse check.', ownWork: 'Add 17 and 25, then subtract 25 from the sum.' };
const completed = JSON.stringify({ status: 'completed', summary: '42, verified by subtraction.' });
function complete(store: OrchestrationStore, scope: ToolScope, requestId = 'finish') {
  tool(store, scope, 'complete_run', { requestId, report: '17 + 25 = 42.',
    ownContribution: 'I computed 17 + 25 = 42 and independently checked 42 - 25 = 17.', acceptedResultIds: [] });
}

describe('adaptive main strategy at the runtime boundary', () => {
  it('loads the actual pinned skill into frozen input and completes without a worker', async () => {
    const f = fixture((scope, store) => {
      tool(store, scope, 'plan_run', plan); complete(store, scope); return completed;
    });
    const state = await f.drain();
    expect(state.run).toMatchObject({ status: 'completed', strategy: { mode: 'direct' } });
    expect(state.tasks).toEqual([]); expect(state.artifacts).toEqual([]);
    expect(state.commands).toHaveLength(1); expect(state.commands[0]).toMatchObject({ role: 'main', status: 'completed' });
    expect(state.commands[0].input).toContain(loadLeadSkill().content);
    expect(state.commands[0].input).toContain(state.run.leadPolicy!.sha256);
    expect(state.events.every(event => event.handled)).toBe(true);
  });

  it('blocks a successful remote turn that never commits a strategy', async () => {
    const f = fixture(() => JSON.stringify({ status: 'waiting', summary: 'A plausible plan with no durable tool call.' }));
    const state = await f.drain();
    expect(state.run.status).toBe('blocked');
    expect(state.commands[0]).toMatchObject({ status: 'failed', errorCode: 'MAIN_STRATEGY_REQUIRED' });
    expect(state.tasks).toEqual([]);
  });

  it('rejects an uncommitted success claim even when a strategy exists', async () => {
    const f = fixture((scope, store) => { tool(store, scope, 'plan_run', plan); return completed; });
    const state = await f.drain();
    expect(state.run.status).toBe('blocked'); expect(state.run.finalReport).toBeNull();
    expect(state.commands[0]).toMatchObject({ status: 'failed', errorCode: 'MAIN_COMPLETION_UNCOMMITTED' });
  });

  it('retains a committed report but prevents human acceptance of a contradictory final status', async () => {
    const f = fixture((scope, store) => {
      tool(store, scope, 'plan_run', plan); complete(store, scope);
      return JSON.stringify({ status: 'waiting', summary: 'An inconsistent terminal reply.' });
    });
    const state = await f.drain();
    expect(state.run.finalReport).toBe('17 + 25 = 42.');
    expect(state.commands[0]).toMatchObject({ status: 'failed', errorCode: 'MAIN_COMPLETION_UNCOMMITTED' });
    expect(() => f.store.acceptUiReport(f.run.id, { requestId: 'accept', expectedRevision: 0, reportDigest: finalReportDigest(state)!,
      decision: 'accept', reason: 'Attempt to approve contradictory execution.' })).toThrow(expect.objectContaining({ code: 'REPORT_EXECUTION_FAILED' }));
  });

  it('preserves a committed decision across explicit main retry and uses a schema-valid retry request ID', async () => {
    const f = fixture((scope, store, attempt) => {
      tool(store, scope, 'plan_run', plan);
      if (attempt === 1) return completed; // Genuine terminal, but no committed report.
      const command = store.snapshot(scope.runId).commands.find(value => value.id === scope.commandId)!;
      const prefix = command.input.match(/requestIds prefixed with ([A-Za-z0-9_-]+) for/)?.[1];
      expect(prefix).toBeTruthy(); complete(store, scope, prefix + 'complete'); return completed;
    });
    const before = await f.drain();
    const original = before.commands[0], strategy = before.run.strategy;
    f.store.requestUiRetry(f.run.id, { requestId: 'retry_main', commandId: original.id, reason: 'Complete the report after a verified invalid final reply.' });
    const after = await f.drain();
    expect(after.run.status).toBe('completed'); expect(after.run.strategy).toEqual(strategy);
    expect(after.commands).toHaveLength(2);
    expect(after.commands[1]).toMatchObject({ status: 'completed', retryOf: original.id });
    expect(after.tasks).toEqual([]);
    expect(after.events.filter(event => event.type === 'run.strategy')).toHaveLength(1);
  });
});
