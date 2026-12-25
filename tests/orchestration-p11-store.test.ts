import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OrchestrationStore, finalReportDigest } from '../src/server/orchestration/store.js';
import { mainInput } from '../src/server/orchestration/prompts.js';
import type { RunExecutionContract } from '../src/server/orchestration/types.js';
const cleanup: (() => void)[] = [];
afterEach(() => { for (const fn of cleanup.splice(0).reverse()) fn(); });
const contract: RunExecutionContract = { version: 1, experimentId: 'experiment', trialId: 'trial', requiredMode: 'direct', model: 'fixture-model', effort: 'low', maxSubmissions: 1 };
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'p11-contract-')), path = join(dir, 'state.sqlite');
  let now = 1000, store = new OrchestrationStore(path, { now: () => now });
  cleanup.push(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const run = store.createRun({ objective: 'Identical problem facts.', coordinationPolicy: 'peer-v1', executionContract: contract });
  const lease = store.acquireLease(run.id, 'controller', 10000);
  const main = () => { const c = store.schedule(lease, [], [{ dedupeKey: `main:${store.snapshot(run.id).run.mainTurns + 1}`, role: 'main', input: mainInput(store.snapshot(run.id)) }])[0]; store.claimCommand(lease, c.id); store.bindThread(lease, c.id, 'owned-thread'); return c; };
  return { path, run, lease, main, get store() { return store; }, reopen() { store.close(); store = new OrchestrationStore(path, { now: () => now }); }, advance() { now += 20000; } };
}
it('persists immutable host constraints without changing facts or pre-deciding the strategy', () => {
  const f = fixture(); f.reopen(); const before = f.store.snapshot(f.run.id);
  expect(before.run.objective).toBe('Identical problem facts.'); expect(before.run.strategy).toBeUndefined();
  expect(before.run.executionContract).toEqual(contract); expect(mainInput(before)).toContain('MUST select mode=direct');
  const c = f.main(); f.store.beginSubmission(f.lease, c.id); f.store.ackCommand(f.lease, c.id, 'turn');
  const scope = { runId: f.run.id, owner: f.lease.owner, epoch: f.lease.epoch, commandId: c.id }, plan = { requestId: 'plan', mode: 'delegated' as const, reason: 'choose', acceptance: 'criteria', ownWork: 'calculate' };
  expect(() => f.store.planRun(scope, plan)).toThrow(expect.objectContaining({ code: 'STRATEGY_CONSTRAINT' }));
  expect(f.store.snapshot(f.run.id).run.strategy).toBeUndefined();
  f.store.planRun(scope, { ...plan, mode: 'direct' });
  f.store.complete(scope, { requestId: 'complete', report: '{}', ownContribution: 'independent check', acceptedResultIds: [] });
  const completed = f.store.snapshot(f.run.id), modified = structuredClone(completed); modified.run.executionContract!.model = 'another-model';
  expect(finalReportDigest(completed)).not.toBe(finalReportDigest(modified));
  const raw = new DatabaseSync(f.path);
  try { expect(() => raw.prepare("UPDATE runs SET body=json_remove(body,'$.executionContract') WHERE id=?").run(f.run.id)).toThrow(/immutable/); }
  finally { raw.close(); }
});
it('retains submission charges across unknown delivery, failure and reopen', () => {
  const f = fixture(), first = f.main(); f.store.beginSubmission(f.lease, first.id);
  f.store.markUnknown(f.lease, first.id, 'RPC_CLOSED');
  f.store.ackCommand(f.lease, first.id, 'turn'); f.store.finishCommand(f.lease, first.id, { status: 'completed', text: '{"status":"waiting","summary":"pending"}' });
  f.reopen(); const next = f.main();
  expect(() => f.store.beginSubmission(f.lease, next.id)).toThrow(expect.objectContaining({ code: 'SUBMISSION_LIMIT' }));
  const snapshot = f.store.snapshot(f.run.id);
  expect(snapshot.events.filter(e => e.type === 'command.submission')).toHaveLength(1);
  expect(snapshot.commands.find(c => c.id === next.id)?.submissionState).toBe('not_started');
});
it('rejects contract injection through UI creation and rejects invalid host contracts atomically', () => {
  const f = fixture();
  expect(() => f.store.createUiRun({ requestId: 'inject', objective: 'task', parallelWorkers: 2, executionContract: contract } as any)).toThrow();
  for (const change of [{ model: 'model\nsecret' }, { effort: 'ultra' }, { maxSubmissions: 0 }, { requiredMode: 'auto' }, { unexpected: true }]) {
    expect(() => f.store.createRun({ objective: 'task', coordinationPolicy: 'peer-v1', executionContract: { ...contract, ...change } as any })).toThrow();
  }
  expect(() => f.store.createRun({ objective: 'task', executionContract: contract })).toThrow();
  expect(() => f.store.createRun({ objective: 'task', coordinationPolicy: 'peer-v1', executionContract: null as any })).toThrow();
  expect(f.store.listRunIds()).toEqual([f.run.id]);
});
it('migrates v10 under a lease fence without rewriting business or usage rows', () => {
  const f = fixture(), raw = new DatabaseSync(f.path); f.store.close();
  // The genuine old format has no execution contract and no immutability trigger.
  raw.exec("DROP TRIGGER runs_execution_contract_immutable; UPDATE runs SET body=json_remove(body,'$.executionContract'); PRAGMA user_version=10;");
  const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => String(r.name));
  const before = Object.fromEntries(tables.map(t => [t, raw.prepare(`SELECT * FROM ${t}`).all()])); raw.close();
  expect(() => f.reopen()).toThrow(expect.objectContaining({ code: 'MIGRATION_LEASE_ACTIVE' })); f.advance(); f.reopen();
  const check = new DatabaseSync(f.path);
  try { expect(check.prepare('PRAGMA user_version').get()?.user_version).toBe(17); for (const t of tables) expect(check.prepare(`SELECT * FROM ${t}`).all()).toEqual(before[t]); }
  finally { check.close(); }
  expect(f.store.snapshot(f.run.id).run.executionContract).toBeUndefined();
});
