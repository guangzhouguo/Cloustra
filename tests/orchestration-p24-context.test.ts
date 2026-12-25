import { afterEach, expect, it } from 'vitest';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { p13Fixture } from './helpers/p13-code.js';
import { codeHash } from '../src/server/orchestration/code-contract.js';
import { callOrchestrationTool, orchestrationToolsForRun } from '../src/server/orchestration/tools.js';
import type { ToolScope } from '../src/server/orchestration/types.js';

const fixtures: ReturnType<typeof p13Fixture>[] = [];
const setup = () => { const f = p13Fixture(); fixtures.push(f); return f; };
afterEach(() => { for (const f of fixtures.splice(0)) { f.store.close(); rmSync(f.directory, { recursive: true, force: true }); } });
const output = { summary: 'Implemented worker code', tests: 'Passed exact host tests', limits: 'No dependencies' };
function call(f: ReturnType<typeof p13Fixture>, scope: ToolScope, name: string, args: unknown, compact = true) {
  const result = callOrchestrationTool(f.store, scope, name, args, undefined, compact ? 'compact-v1' : undefined);
  return { ...result, value: JSON.parse(result.content[0].text) };
}
function save(f: ReturnType<typeof p13Fixture>, scope: ToolScope, key: string, value: unknown) {
  f.store.codeAccess(scope, (_run, _command, put) => put(key, value));
}

it('exposes full receipt retrieval only to an opted-in code main Agent', () => {
  const f = setup(), run = f.store.snapshot(f.run.id).run;
  expect(orchestrationToolsForRun(run, 'main').some(t => t.name === 'code_receipt')).toBe(false);
  expect(orchestrationToolsForRun(run, 'worker', 'compact-v1').some(t => t.name === 'code_receipt')).toBe(false);
  expect(orchestrationToolsForRun(run, 'main', 'compact-v1').some(t => t.name === 'code_receipt')).toBe(true);
  expect(orchestrationToolsForRun({ ...run, codeContract: undefined }, 'main', 'compact-v1').some(t => t.name === 'code_receipt')).toBe(false);
});

it('keeps exact write receipts by default, compacts only the reply, and can retrieve every original byte', () => {
  const f = setup(), scope = f.mainScope;
  const content = '\uFEFFexport const main = "中文🧪";\n\n';
  const args = { requestId: 'own-edit', path: 'main.mjs', beforeHash: codeHash('export const main=0;\n'), content };
  const plain = call(f, scope, 'code_write', args, false);
  expect(plain.isError).toBe(false);
  const stored = f.store.codeRecord(f.run.id, 'effect:main:own-edit');
  expect(plain.value).toEqual(stored);
  expect(stored.files[0].after).toBe(content);
  const reduced = call(f, scope, 'code_write', args);
  expect(reduced.isError).toBe(false);
  expect(reduced.value).toMatchObject({ projectionVersion: 1, receiptKey: 'effect:main:own-edit', receiptHash: codeHash(stored), state: 'applied' });
  expect(reduced.value.files[0]).toMatchObject({ path: 'main.mjs', beforeHash: codeHash('export const main=0;\n'), afterHash: codeHash(content) });
  expect(reduced.value.files[0]).not.toHaveProperty('before');
  expect(reduced.value.files[0]).not.toHaveProperty('after');
  expect(f.store.codeRecord(f.run.id, 'effect:main:own-edit')).toEqual(stored);
  expect(call(f, scope, 'code_receipt', { receiptKey: reduced.value.receiptKey, receiptHash: reduced.value.receiptHash }).value).toEqual(stored);
  expect(readFileSync(join(f.contract.workspaceRoot, 'workspaces/main/main.mjs'), 'utf8')).toBe(content);
  expect(call(f, scope, 'code_write', { ...args, content: 'different' }).value).toEqual({ error: 'REQUEST_CONFLICT' });
});

it('retains failed and unknown test feedback, and hashes only known successful logs', () => {
  const f = setup(), scope = f.mainScope, treeHash = f.workspace(scope).state().treeHash;
  const success = { actor: 'main', state: 'completed', treeHash, passed: true, exitCode: 0, signal: null, stdout: 'TAP version 13\n' + '# success evidence\n'.repeat(100), stderr: 'diagnostic detail\n' };
  save(f, scope, 'test:main:pass', success);
  const reduced = call(f, scope, 'code_test', { requestId: 'pass' });
  expect(reduced.isError).toBe(false);
  expect(reduced.value).toMatchObject({ projectionVersion: 1, receiptKey: 'test:main:pass', receiptHash: codeHash(success), state: 'completed', passed: true, treeHash, exitCode: 0, signal: null });
  expect(reduced.value).not.toHaveProperty('stdout');
  expect(reduced.value).not.toHaveProperty('stderr');
  expect(JSON.stringify(reduced.value)).toContain(codeHash(success.stdout));
  expect(JSON.stringify(reduced.value)).toContain(codeHash(success.stderr));
  expect(JSON.stringify(reduced.value).length).toBeLessThan(JSON.stringify(success).length);
  expect(call(f, scope, 'code_test', { requestId: 'pass' }, false).value).toEqual(success);
  expect(call(f, scope, 'code_receipt', { receiptKey: 'test:main:pass', receiptHash: codeHash(success) }).value).toEqual(success);
  for (const [requestId, receipt] of Object.entries({ failed: { ...success, passed: false, exitCode: 1, stdout: 'not ok 1: required assertion\n', stderr: 'Error: regression\n' }, unknown: { state: 'unknown', treeHash, actor: 'main' } })) {
    save(f, scope, `test:main:${requestId}`, receipt);
    const { receiptKey, receiptHash, projectionVersion, ...retained } = call(f, scope, 'code_test', { requestId }).value;
    expect(retained).toEqual(receipt);
    expect({ receiptKey, receiptHash, projectionVersion }).toEqual({ receiptKey: `test:main:${requestId}`, receiptHash: codeHash(receipt), projectionVersion: 1 });
    expect(f.store.codeRecord(f.run.id, `test:main:${requestId}`)).toEqual(receipt);
  }
});

it('does not recover a prepared write or replay an unknown test when fetching full receipts', () => {
  const f = setup(), scope = f.mainScope, treeHash = f.workspace(scope).state().treeHash;
  const prepared = { actor: 'main', kind: 'write', state: 'prepared', requestHash: 'a'.repeat(64), files: [{ path: 'main.mjs', before: 'export const main=0;\n', after: 'export const main=99;\n' }] };
  const unknown = { actor: 'main', state: 'unknown', treeHash };
  for (const [key, value] of [['effect:main:pending', prepared], ['test:main:unknown', unknown]] as const) {
    save(f, scope, key, value);
    expect(call(f, scope, 'code_receipt', { receiptKey: key, receiptHash: codeHash(value) }).value).toEqual(value);
    expect(f.store.codeRecord(f.run.id, key)).toEqual(value);
  }
  expect(readFileSync(join(f.contract.workspaceRoot, 'workspaces/main/main.mjs'), 'utf8')).toBe('export const main=0;\n');
});

it('rejects internal records, another actor, missing receipts, stale hashes and injected scope', () => {
  const f = setup(), scope = f.mainScope, value = { state: 'completed', actor: 'main', secret: 'must not leak' };
  const allowed = 'test:main:bound'; save(f, scope, allowed, value);
  for (const key of ['gateway-code-input:internal', `test:${f.task.id}:1:1:private`, 'effect:mainish:lookalike', 'published:main', 'final']) {
    save(f, scope, key, value);
    expect(call(f, scope, 'code_receipt', { receiptKey: key, receiptHash: codeHash(value) }).value).toEqual({ error: 'CODE_RECEIPT_DENIED' });
  }
  expect(call(f, scope, 'code_receipt', { receiptKey: 'test:main:absent', receiptHash: codeHash(value) }).value).toEqual({ error: 'CODE_RECEIPT_MISSING' });
  expect(call(f, scope, 'code_receipt', { receiptKey: allowed, receiptHash: '0'.repeat(64) }).value).toEqual({ error: 'CODE_RECEIPT_MISMATCH' });
  expect(call(f, scope, 'code_receipt', { receiptKey: allowed, receiptHash: codeHash(value), runId: 'another-run' }).value).toEqual({ error: 'INVALID_TOOL_ARGUMENTS' });
  save(f, scope, allowed, { ...value, state: 'changed' });
  expect(call(f, scope, 'code_receipt', { receiptKey: allowed, receiptHash: codeHash(value) }).value).toEqual({ error: 'CODE_RECEIPT_MISMATCH' });
});

it('fences Worker retrieval and expired or cancelled main commands', () => {
  const f = setup(), args = { receiptKey: 'test:main:unit', receiptHash: '0'.repeat(64) };
  expect(call(f, f.workerScope, 'code_receipt', args).isError).toBe(true);
  const scope = f.mainScope; f.advance();
  expect(call(f, scope, 'code_receipt', args).value).toEqual({ error: 'STALE_LEASE' });
  const g = setup(), active = g.mainScope;
  g.store.requestUiCancel(g.run.id, { requestId: 'cancel', reason: 'Stop code task' });
  expect(call(g, active, 'code_receipt', args).value).toEqual({ error: 'RUN_NOT_RUNNING' });
});

it('leaves inspection evidence and acceptance gates intact while compacting integration ACKs', () => {
  const f = setup();
  f.workspace().write('worker-edit', 'worker.mjs', codeHash('export const worker=0;\n'), 'export const worker=1;\n');
  f.seedPassed(); const publication = f.workspace().publish('pub', output); f.finishWorker();
  const scope = f.mainScope, task = f.store.snapshot(f.run.id).tasks[0];
  const review = { requestId: 'review', taskId: task.id, resultId: task.resultId!, decision: 'accept', reason: 'Independent implementation check' };
  expect(call(f, scope, 'review_task', review).value).toEqual({ error: 'CODE_INSPECTION_REQUIRED' });
  const plain = call(f, scope, 'code_inspect', { taskId: task.id }, false);
  expect(call(f, scope, 'code_inspect', { taskId: task.id }).value).toEqual(plain.value);
  expect(plain.value[0].value).toEqual(publication);
  expect(call(f, scope, 'review_task', review).isError).toBe(false);
  const args = { requestId: 'merge', taskId: task.id, publicationHash: codeHash(publication) };
  const reduced = call(f, scope, 'code_integrate', args), stored = f.store.codeRecord(f.run.id, 'effect:main:merge');
  expect(reduced.isError).toBe(false);
  expect(reduced.value).toMatchObject({ projectionVersion: 1, receiptKey: 'effect:main:merge', receiptHash: codeHash(stored), sourceTaskId: task.id, publicationHash: codeHash(publication), state: 'applied' });
  expect(reduced.value.files[0]).not.toHaveProperty('after');
  expect(call(f, scope, 'code_integrate', args, false).value).toEqual(stored);
  expect(call(f, scope, 'code_receipt', { receiptKey: reduced.value.receiptKey, receiptHash: reduced.value.receiptHash }).value).toEqual(stored);
  expect(f.workspace(scope).read('worker.mjs').content).toBe('export const worker=1;\n');
});

it('preserves full receipts across store reopening without changing their hashes', () => {
  const f = setup(), scope = f.mainScope;
  const reduced = call(f, scope, 'code_write', { requestId: 'persistent', path: 'main.mjs', beforeHash: codeHash('export const main=0;\n'), content: 'export const main=42;\n' });
  const original = f.store.codeRecord(f.run.id, 'effect:main:persistent'); f.reopen();
  expect(call(f, scope, 'code_receipt', { receiptKey: reduced.value.receiptKey, receiptHash: reduced.value.receiptHash }).value).toEqual(original);
});
