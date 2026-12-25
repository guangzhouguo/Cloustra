import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OrchestrationStore, finalReportDigest } from '../src/server/orchestration/store.js';
import type { CommandRecord, CommandUsageRead, ResponseUsageRecord } from '../src/server/orchestration/types.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });
const error = (code: string) => expect.objectContaining({ code });
const response = (responseId = 'response-1', n = 1): ResponseUsageRecord => ({ responseId,
  usage: { inputTokens: 100 * n, cachedInputTokens: 20 * n, outputTokens: 30 * n, reasoningOutputTokens: 10 * n, totalTokens: 130 * n } });
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'orchestration-p10-store-')), path = join(directory, 'state.sqlite');
  let now = 1000, store = new OrchestrationStore(path, { now: () => now });
  cleanup.push(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const run = store.createRun({ objective: 'Compute 6 * 7.', coordinationPolicy: 'adaptive-v1' });
  const lease = store.acquireLease(run.id, 'owner', 10000);
  const queued = store.schedule(lease, [], [{ dedupeKey: 'main:1', role: 'main', input: 'Compute.' }])[0];
  const bind = (command = queued) => {
    store.claimCommand(lease, command.id); store.bindThread(lease, command.id, 'thread-main');
    now += 10; store.beginSubmission(lease, command.id); now += 5;
    return store.ackCommand(lease, command.id, `turn-${command.id}`);
  };
  const read = (command: CommandRecord, responses = [response()]): CommandUsageRead => ({ threadId: command.threadId!, turnId: command.turnId!,
    source: 'codex-rollout-response-v1', sourceVersion: '0.163.0-alpha.10.2', status: 'observed', reasonCode: null, responses });
  return { path, run, lease, queued, bind, read, snapshot: () => store.snapshot(run.id), get store() { return store; },
    advance: () => { now += 10001; }, reopen: () => { store.close(); store = new OrchestrationStore(path, { now: () => now }); } };
}

it('persists exact unique responses atomically without changing snapshot, events, report digest or acceptance', () => {
  const f = fixture(), command = f.bind(), scope = { runId: f.run.id, commandId: command.id, owner: f.lease.owner, epoch: f.lease.epoch };
  f.store.planRun(scope, { requestId: 'plan', mode: 'direct', reason: 'Simple.', acceptance: '42.', ownWork: 'Multiply.' });
  f.store.complete(scope, { requestId: 'complete', report: '42.', ownContribution: '6 * 7 = 42.', acceptedResultIds: [] });
  f.store.finishCommand(f.lease, command.id, { status: 'completed', text: 'Finished.' });
  f.store.releaseLease(f.lease);
  const digest = finalReportDigest(f.snapshot())!;
  f.store.acceptUiReport(f.run.id, { requestId: 'accept', expectedRevision: 0, reportDigest: digest, decision: 'accept', reason: 'Checked.' });
  const before = f.snapshot(), ui = f.store.uiState(f.run.id), read = f.read(command, [response('response-2', 2), response(), response()]);
  f.store.recordCommandUsage(command.id, read);
  f.store.recordCommandUsage(command.id, { ...read, responses: [...read.responses].reverse() });
  const stored = f.store.commandUsage(f.run.id);
  expect(stored).toHaveLength(1); expect(stored[0].responses).toHaveLength(2); expect(stored[0].reads).toHaveLength(1);
  expect(f.store.measurements(f.run.id).usage).toMatchObject({ responseCount: 2,
    tokens: { inputTokens: 300, cachedInputTokens: 60, outputTokens: 90, reasoningOutputTokens: 30, totalTokens: 390 } });
  expect(f.snapshot()).toEqual(before); expect(finalReportDigest(f.snapshot())).toBe(digest); expect(f.store.uiState(f.run.id)).toEqual(ui);
  f.reopen(); expect(f.store.commandUsage(f.run.id)).toEqual(stored); expect(f.snapshot()).toEqual(before);
});

it('retains observed tokens while appending a later failed read and its reason', () => {
  const f = fixture(), command = f.bind(); f.store.recordCommandUsage(command.id, f.read(command)); f.advance();
  const unavailable: CommandUsageRead = { ...f.read(command), sourceVersion: null, status: 'unavailable', reasonCode: 'USAGE_READ_FAILED', responses: [] };
  f.store.recordCommandUsage(command.id, unavailable); f.store.recordCommandUsage(command.id, unavailable);
  expect(f.store.commandUsage(f.run.id)[0].reads).toHaveLength(2);
  expect(f.store.measurements(f.run.id).commands[0]).toMatchObject({ usageStatus: 'observed', reasonCode: 'USAGE_READ_FAILED', responseCount: 1, tokens: response().usage });
  f.store.recordCommandUsage(command.id, f.read(command));
  expect(f.store.commandUsage(f.run.id)[0].reads).toHaveLength(3);
  expect(f.store.measurements(f.run.id).commands[0]).toMatchObject({ usageStatus: 'observed', reasonCode: null, responseCount: 1 });
});

it('allows late cancelled usage without a lease, terminal changes, business output or wakeups', () => {
  const f = fixture(), command = f.bind(); f.store.requestUiCancel(f.run.id, { requestId: 'cancel', reason: 'Stop.' });
  f.store.releaseLease(f.lease); const before = f.snapshot();
  f.store.recordCommandUsage(command.id, f.read(command));
  expect(f.snapshot()).toEqual(before); expect(f.store.measurements(f.run.id).usage.responseCount).toBe(1);
});

it('rejects unbound, mismatched, unknown and cross-command attribution', () => {
  const f = fixture(), fake = { ...f.queued, threadId: 'thread-main', turnId: 'fake' };
  expect(() => f.store.recordCommandUsage(f.queued.id, f.read(fake))).toThrow(error('USAGE_BINDING_MISMATCH'));
  const command = f.bind(), read = f.read(command), before = f.snapshot();
  for (const changed of [{ ...read, threadId: 'other-thread' }, { ...read, turnId: 'other-turn' }]) {
    expect(() => f.store.recordCommandUsage(command.id, changed)).toThrow(error('USAGE_BINDING_MISMATCH'));
  }
  expect(() => f.store.recordCommandUsage('missing-command', read)).toThrow(error('COMMAND_NOT_FOUND'));
  expect(f.store.commandUsage(f.run.id)).toEqual([]); expect(f.snapshot()).toEqual(before);
});

it('rolls back new responses and observation on immutable response conflict', () => {
  const f = fixture(), command = f.bind(); f.store.recordCommandUsage(command.id, f.read(command));
  const before = f.store.commandUsage(f.run.id);
  expect(() => f.store.recordCommandUsage(command.id, f.read(command, [response('a-new'), response('response-1', 2)]))).toThrow(error('USAGE_RESPONSE_CONFLICT'));
  expect(f.store.commandUsage(f.run.id)).toEqual(before);
  f.store.recordCommandUsage(command.id, { ...f.read(command), status: 'unavailable', reasonCode: 'USAGE_PERSIST_FAILED', responses: [] });
  expect(f.store.measurements(f.run.id).commands[0]).toMatchObject({ reasonCode: 'USAGE_PERSIST_FAILED', responseCount: 1 });
});

it('cannot attribute the same native response to another run even with equal token counts', () => {
  const f = fixture(), first = f.bind(); f.store.recordCommandUsage(first.id, f.read(first));
  const other = f.store.createRun({ objective: 'Another run.' }), lease = f.store.acquireLease(other.id, 'other', 10000);
  const command = f.store.schedule(lease, [], [{ dedupeKey: 'main:1', role: 'main', input: 'Compute.' }])[0];
  f.store.claimCommand(lease, command.id); f.store.bindThread(lease, command.id, 'thread-other');
  const bound = f.store.ackCommand(lease, command.id, 'turn-other');
  expect(() => f.store.recordCommandUsage(command.id, f.read(bound))).toThrow(error('USAGE_RESPONSE_CONFLICT'));
  expect(f.store.commandUsage(other.id)).toEqual([]);
});

const malformed: [string, (read: CommandUsageRead) => unknown][] = [
  ['unknown field', read => ({ ...read, path: '/private/raw' })],
  ['invalid id', read => ({ ...read, turnId: 'bad\0id' })],
  ['unsafe source version', read => ({ ...read, sourceVersion: '/private/path' })],
  ['unsafe reason', read => ({ ...read, reasonCode: 'raw provider error' })],
  ['coercible status', read => ({ ...read, status: ['observed'] })],
  ['unavailable with responses', read => ({ ...read, status: 'unavailable', reasonCode: 'USAGE_UNSUPPORTED' })],
  ['unavailable without reason', read => ({ ...read, status: 'unavailable', responses: [] })],
  ['observed without responses', read => ({ ...read, responses: [] })],
  ['negative count', read => ({ ...read, responses: [{ ...response(), usage: { ...response().usage, inputTokens: -1 } }] })],
  ['fractional count', read => ({ ...read, responses: [{ ...response(), usage: { ...response().usage, inputTokens: 1.5 } }] })],
  ['cache exceeds input', read => ({ ...read, responses: [{ ...response(), usage: { ...response().usage, cachedInputTokens: 101 } }] })],
  ['reasoning exceeds output', read => ({ ...read, responses: [{ ...response(), usage: { ...response().usage, reasoningOutputTokens: 31 } }] })],
  ['invalid total', read => ({ ...read, responses: [{ ...response(), usage: { ...response().usage, totalTokens: 160 } }] })],
  ['missing count', read => ({ ...read, responses: [{ responseId: 'id', usage: { inputTokens: 100 } }] })],
  ['oversized count', read => ({ ...read, responses: [{ ...response(), usage: { ...response().usage, inputTokens: 1_000_000_001 } }] })],
  ['too many responses', read => ({ ...read, responses: Array.from({ length: 4097 }, (_, i) => response(`response-${i}`)) })],
  ['conflicting duplicate', read => ({ ...read, responses: [response(), response('response-1', 2)] })],
];
it.each(malformed)('rejects %s without saving a partial observation', (_name, change) => {
  const f = fixture(), command = f.bind(), before = f.snapshot();
  expect(() => f.store.recordCommandUsage(command.id, change(f.read(command)) as CommandUsageRead)).toThrow(error('USAGE_INVALID_READ'));
  expect(f.store.commandUsage(f.run.id)).toEqual([]); expect(f.snapshot()).toEqual(before);
});

it('bounds the union of response records across incremental reads and rolls excess back', () => {
  const f = fixture(), command = f.bind();
  f.store.recordCommandUsage(command.id, f.read(command, Array.from({ length: 4096 }, (_, i) => response(`response-${i}`))));
  expect(() => f.store.recordCommandUsage(command.id, f.read(command, [response('one-more')]))).toThrow(error('USAGE_LEDGER_LIMIT'));
  expect(f.store.commandUsage(f.run.id)[0].responses).toHaveLength(4096); expect(f.store.commandUsage(f.run.id)[0].reads).toHaveLength(1);
});

it('enforces append-only storage and commits responses with their observation atomically', () => {
  const f = fixture(), command = f.bind(), raw = new DatabaseSync(f.path);
  try {
    raw.exec("CREATE TRIGGER fail_usage_read BEFORE INSERT ON command_usage_reads BEGIN SELECT RAISE(ABORT,'fixture'); END;");
    expect(() => f.store.recordCommandUsage(command.id, f.read(command))).toThrow();
    expect(raw.prepare('SELECT COUNT(*) n FROM command_usage_responses').get()?.n).toBe(0);
    raw.exec('DROP TRIGGER fail_usage_read'); f.store.recordCommandUsage(command.id, f.read(command));
    for (const table of ['command_usage_responses', 'command_usage_reads']) {
      expect(() => raw.exec(`UPDATE ${table} SET body=body`)).toThrow(); expect(() => raw.exec(`DELETE FROM ${table}`)).toThrow();
    }
  } finally { raw.close(); }
});

it('bounds accumulated read observations without mutating business state', () => {
  const f = fixture(), command = f.bind(), before = f.snapshot(), raw = new DatabaseSync(f.path);
  try {
    raw.prepare(`WITH RECURSIVE entries(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM entries WHERE n<4096)
      INSERT INTO command_usage_reads(command_id,run_id,thread_id,turn_id,read_hash,body,recorded_at)
      SELECT ?,?,?,?,'fixture-'||n,?,1000 FROM entries`).run(command.id, f.run.id, command.threadId!, command.turnId!,
        JSON.stringify({ source: 'codex-rollout-response-v1', sourceVersion: null, status: 'unavailable', reasonCode: 'USAGE_UNSUPPORTED', responseCount: 0 }));
  } finally { raw.close(); }
  expect(() => f.store.recordCommandUsage(command.id, f.read(command))).toThrow(error('USAGE_LEDGER_LIMIT'));
  expect(f.snapshot()).toEqual(before); expect(f.store.commandUsage(f.run.id)[0].responses).toEqual([]);
  expect(f.store.commandUsage(f.run.id)[0].reads).toHaveLength(4096);
});

it('migrates v9 without rewriting any prior row and rejects active-lease migration', () => {
  const f = fixture(), command = f.bind(); f.store.finishCommand(f.lease, command.id, { status: 'failed', text: null });
  const raw = new DatabaseSync(f.path);
  const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'command_usage_%' ORDER BY name").all().map(row => String(row.name));
  const before = Object.fromEntries(tables.map(table => [table, raw.prepare(`SELECT * FROM ${table}`).all()]));
  f.store.close(); raw.exec('DROP TABLE command_usage_responses;DROP TABLE command_usage_reads;PRAGMA user_version=9;'); raw.close();
  expect(() => f.reopen()).toThrow(error('MIGRATION_LEASE_ACTIVE')); f.advance(); f.reopen();
  const migrated = new DatabaseSync(f.path);
  try {
    expect(migrated.prepare('PRAGMA user_version').get()?.user_version).toBe(17);
    for (const table of tables) expect(migrated.prepare(`SELECT * FROM ${table}`).all()).toEqual(before[table]);
  } finally { migrated.close(); }
  expect(f.store.commandUsage(f.run.id)).toEqual([]);
  expect(f.store.measurements(f.run.id).commands[0]).toMatchObject({ usageStatus: 'unavailable', tokens: null, reasonCode: 'USAGE_NOT_RECORDED' });
});
