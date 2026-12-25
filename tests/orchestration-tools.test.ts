import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OrchestrationStore } from '../src/server/orchestration/store.ts';
import { StdioRpcClient } from '../src/server/orchestration/rpc-client.ts';
import { callOrchestrationTool, orchestrationTools, orchestrationToolsForRun } from '../src/server/orchestration/tools.ts';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
function fixture(adaptive = false) {
  const directory = mkdtempSync(join(tmpdir(), 'butler-orchestration-tools-'));
  const db = join(directory, 'state.sqlite');
  const store = new OrchestrationStore(db);
  cleanups.push(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const run = store.createRun({ objective: 'Synthetic arithmetic verification', ...(adaptive ? {coordinationPolicy: 'adaptive-v1' as const} : {}) });
  const lease = store.acquireLease(run.id, 'synthetic-controller', 30000);
  const initial = store.snapshot(run.id);
  store.schedule(lease, initial.events.map(event => event.sequence), [{
    role: 'main', dedupeKey: 'main:1', input: 'Decide and delegate a task.',
  }]);
  const command = store.claimCommand(lease)!;
  return { store, db, lease, command, scope: { runId: run.id, commandId: command.id, owner: lease.owner, epoch: lease.epoch } };
}
const delegate = {
  requestId: 'delegate-1', taskKey: 'check-sum', capability: 'verification',
  instruction: 'Verify 120 + 200 + 80 = 400.', acceptance: 'Show an independent calculation.',
};

describe('scoped orchestration MCP tools', () => {
  it('rejects scope injection and returns only a safe validation code', () => {
    const { store, scope } = fixture();
    const result = callOrchestrationTool(store, scope, 'delegate_task', { ...delegate, runId: 'secret-other-run' });
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: '{"error":"INVALID_TOOL_ARGUMENTS"}' }] });
    expect(store.snapshot(scope.runId).tasks).toHaveLength(0);
  });

  it('reuses a receipt only for the same logical request and fences late tools', () => {
    const { store, scope } = fixture();
    const first = callOrchestrationTool(store, scope, 'delegate_task', delegate);
    expect(first.isError).toBe(false);
    expect(callOrchestrationTool(store, scope, 'delegate_task', delegate)).toEqual(first);
    expect(callOrchestrationTool(store, scope, 'delegate_task', { ...delegate, instruction: 'Changed instruction' }).isError).toBe(true);
    store.releaseLease({ ...scope, expiresAt: 0 });
    const late = callOrchestrationTool(store, scope, 'delegate_task', delegate);
    expect(late.isError).toBe(true);
    expect(late.content[0].text).toContain('STALE_LEASE');
    expect(store.snapshot(scope.runId).tasks).toHaveLength(1);
  });

  it('declares the real write semantics and exposes only the bounded orchestration tools', () => {
    expect(orchestrationTools.map(tool => tool.name)).toEqual(['plan_run', 'delegate_task', 'update_task', 'cancel_task', 'review_task', 'answer_question', 'resolve_question', 'consult_peer', 'review_peer', 'complete_run']);
    for (const tool of orchestrationTools) {
      expect(tool.annotations.readOnlyHint).toBe(false);
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
  });

  it('validates dynamic task updates, fences stale versions, and records cancellation', () => {
    const { store, scope } = fixture();
    expect(callOrchestrationTool(store, scope, 'delegate_task', delegate).isError).toBe(false);
    const [task] = store.snapshot(scope.runId).tasks;
    const update = {
      requestId: 'update-1', taskId: task.id, expectedRevision: 1,
      instruction: 'Recheck the revised sum: 120 + 200 + 90 = 410.',
      acceptance: 'Use the corrected last value of 90.', dependsOnTaskIds: [], reason: 'Corrected supplied data.',
    };
    const result = callOrchestrationTool(store, scope, 'update_task', update);
    expect(result.isError).toBe(false);
    expect(callOrchestrationTool(store, scope, 'update_task', update)).toEqual(result);
    expect(callOrchestrationTool(store, scope, 'update_task', { ...update, requestId: 'stale-update' }).isError).toBe(true);
    expect(callOrchestrationTool(store, scope, 'cancel_task', {
      requestId: 'cancel-1', taskId: task.id, expectedRevision: 2, reason: 'No longer needed in the chosen plan.',
    }).isError).toBe(false);
    expect(store.snapshot(scope.runId).tasks[0]).toMatchObject({ status: 'cancelled', revision: 3, attempt: 1 });
  });

  it('initializes a real stdio endpoint and commits a tool result across SQLite connections', async () => {
    const { store, db, scope } = fixture();
    const child = spawn(process.execPath, ['--import', 'tsx', resolve('scripts/orchestration-mcp.ts')], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME,
        BUTLER_ORCHESTRATION_DB: db, BUTLER_ORCHESTRATION_RUN: scope.runId,
        BUTLER_ORCHESTRATION_COMMAND: scope.commandId, BUTLER_ORCHESTRATION_OWNER: scope.owner,
        BUTLER_ORCHESTRATION_EPOCH: String(scope.epoch),
      },
    });
    child.stderr.resume();
    const rpc = new StdioRpcClient({ input: child.stdout, output: child.stdin, timeoutMs: 2000 });
    cleanups.push(async () => {
      rpc.close();
      child.stdin.end();
      if (child.exitCode === null && child.signalCode === null) {
        const exit = new Promise<void>(done => child.once('exit', () => done()));
        child.kill('SIGTERM');
        await exit;
      }
    });
    const init = await rpc.request<{ serverInfo: { name: string } }>('initialize', {
      protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'synthetic-test', version: '1' },
    });
    expect(init.serverInfo.name).toBe('butler-orchestrator');
    const listed = await rpc.request<{ tools: { name: string }[] }>('tools/list', {});
    expect(listed.tools.map(tool => tool.name)).toHaveLength(6);
    const result = await rpc.request<{ isError: boolean }>('tools/call', { name: 'delegate_task', arguments: delegate });
    expect(result.isError).toBe(false);
    const reopened = new OrchestrationStore(db);
    try {
      expect(reopened.snapshot(scope.runId).tasks[0].taskKey).toBe('check-sum');
      expect(store.snapshot(scope.runId).events.some(event => event.type === 'task.queued')).toBe(true);
    } finally { reopened.close(); }
  });
});

it('validates the adaptive plan and direct completion through the real MCP argument schema',()=>{
  const f=fixture(true),plan={requestId:'plan',mode:'direct',reason:'A single calculation needs no delegation.',acceptance:'A checked sum.',ownWork:'Compute and check independently.'};
  expect(callOrchestrationTool(f.store,f.scope,'delegate_task',delegate).content[0].text).toContain('STRATEGY_REQUIRED');
  expect(callOrchestrationTool(f.store,f.scope,'plan_run',{...plan,owner:'forged'}).isError).toBe(true);
  expect(callOrchestrationTool(f.store,f.scope,'plan_run',{...plan,mode:'automatic'}).isError).toBe(true);
  expect(callOrchestrationTool(f.store,f.scope,'plan_run',{...plan,ownWork:''}).isError).toBe(true);
  expect(callOrchestrationTool(f.store,f.scope,'plan_run',plan).isError).toBe(false);
  expect(callOrchestrationTool(f.store,f.scope,'complete_run',{requestId:'done',report:'The sum is 400.',ownContribution:'Independently regrouped 120 + 80 + 200.',acceptedResultIds:[]}).isError).toBe(false);
  const legacy=fixture();
  expect(callOrchestrationTool(legacy.store,legacy.scope,'plan_run',plan).content[0].text).toContain('STRATEGY_UNSUPPORTED');
  expect(callOrchestrationTool(legacy.store,legacy.scope,'complete_run',{requestId:'done',report:'No tasks.',ownContribution:'Claimed work.',acceptedResultIds:[]}).content[0].text).toContain('TASKS_NOT_ACCEPTED');
});

it('uses a main retry requestId prefix that the exposed MCP schema accepts',()=>{
  const f=fixture();f.store.failBeforeSubmission(f.lease,f.command.id,'NOT_SUBMITTED');f.store.releaseLease(f.lease);
  f.store.requestUiRetry(f.scope.runId,{requestId:'retry',commandId:f.command.id,reason:'Retry the main turn.'});
  const next=f.store.snapshot(f.scope.runId).commands.find(command=>command.status==='queued')!;
  const prefix=/prefixed with (\S+) for new operations/.exec(next.input)![1];
  expect(prefix).toBe(`${next.id}_`);
  const lease=f.store.acquireLease(f.scope.runId,'new-controller',30000);f.store.claimCommand(lease,next.id);
  const result=callOrchestrationTool(f.store,{runId:lease.runId,owner:lease.owner,epoch:lease.epoch,commandId:next.id},'delegate_task',{...delegate,requestId:`${prefix}delegate`});
  expect(result.isError).toBe(false);expect(f.store.snapshot(f.scope.runId).tasks).toHaveLength(1);
});
