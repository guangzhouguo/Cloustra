import { expect, it } from 'vitest';
import { checkP11Isolation, checkP11Profiles, p11ResumeAction, parseP11Args, withP11Evidence, p11TreeHash, readP11Snapshots } from '../scripts/orchestration-p11-live.ts';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createP11Manifest, evaluateP11Trial } from '../scripts/orchestration-p11-evaluation.ts';
import type { RunSnapshot } from '../src/server/orchestration/types.js';
const args = ['--live', '--data-dir', '/private/tmp/new-evaluation', '--codex', '/Applications/owned-codex', '--model', 'fixture-model'];
const snapshot = (): RunSnapshot => ({ run: { id: 'run', status: 'running', executionContract: { version: 1, experimentId: 'exp', trialId: 'trial', requiredMode: 'direct', model: 'fixture-model', effort: 'low', maxSubmissions: 8 } },
  commands: [{ id: 'command', threadId: 'thread', turnId: 'turn', status: 'completed', clientMessageId: 'message', role: 'main' }], tasks: [], artifacts: [], events: [] } as any);
const profile = () => ({ schemaVersion: 1, runId: 'run', commandId: 'command', requested: { model: 'fixture-model', effort: 'low' }, truncated: false, events: [
  { type: 'thread.profile', operation: 'start', threadId: 'thread', status: 'confirmed', model: 'fixture-model', reasoningEffort: 'low', modelProvider: 'fixture-provider' },
  { type: 'turn.bound', threadId: 'thread', turnId: 'turn', source: 'turn/start' },
] });
it('requires explicit live or read-only mode and strict absolute fresh directory arguments', () => {
  expect(parseP11Args(args)).toMatchObject({ reportOnly: false, resume: false, stopAfter: 12, model: 'fixture-model' });
  expect(parseP11Args([...args, '--resume', '--stop-after', '2'])).toMatchObject({ resume: true, stopAfter: 2 });
  expect(parseP11Args(['--report-only', ...args.slice(1)])).toMatchObject({ reportOnly: true });
  for (const values of [args.slice(1), [...args, '--live'], [...args, '--report-only'], [...args, '--model', 'second'], [...args, '--unexpected'], [...args, '--stop-after', '0'], [...args.slice(0, -1), 'unsafe\nmodel'], ['--live', '--data-dir', 'relative', ...args.slice(3)]]) expect(() => parseP11Args(values)).toThrow();
});
it('keeps unknown/previously started trials from becoming another continuous submission', () => {
  const s = snapshot(); s.commands = [];
  expect(p11ResumeAction({ phase: 'pending' }, s)).toBe('start');
  expect(p11ResumeAction({ phase: 'started' }, s)).toBe('observe');
  expect(p11ResumeAction({ phase: 'settled' }, s)).toBe('observe');
  for (const status of ['unknown', 'acked', 'dispatching'] as const) { const v = snapshot(); v.commands[0].status = status; expect(p11ResumeAction({ phase: 'started' }, v)).toBe('reconcile'); }
  expect(p11ResumeAction({ phase: 'pending' }, snapshot())).toBe('observe');
  s.run.status = 'cancelled'; expect(p11ResumeAction({ phase: 'pending' }, s)).toBe('observe');
});
it('requires exact bound settings evidence and excludes every observed reroute including pending ACKs', () => {
  expect(checkP11Profiles(snapshot(), [profile()])).toMatchObject({ valid: true, confirmedCommands: 1, providers: ['fixture-provider'] });
  expect(checkP11Profiles(snapshot(), [])).toMatchObject({ valid: false });
  for (const field of ['model', 'modelProvider', 'reasoningEffort', 'threadId', 'status']) {
    const audit = profile(); (audit.events[0] as any)[field] = 'wrong'; expect(checkP11Profiles(snapshot(), [audit]).valid).toBe(field === 'modelProvider');
  }
  for (const change of [{ truncated: true }, { requested: { model: 'other', effort: 'low' } }, { commandId: 'other' }]) expect(checkP11Profiles(snapshot(), [{ ...profile(), ...change }]).valid).toBe(false);
  const unbound = profile(); unbound.events[1].turnId = 'other'; expect(checkP11Profiles(snapshot(), [unbound]).valid).toBe(false);
  for (const binding of ['pending', 'bound']) expect(checkP11Profiles(snapshot(), [{ ...profile(), events: [...profile().events, { type: 'model.rerouted', binding, threadId: 'thread', turnId: 'turn' }] }])).toMatchObject({ valid: false, reroutes: 1 });
  const mixed = profile(); (mixed.events as any[]).push({ ...mixed.events[0], modelProvider: 'another' }); expect(checkP11Profiles(snapshot(), [mixed]).valid).toBe(false);
});
it('rejects cross-trial native thread or client-message reuse', () => {
  const a = snapshot(), b = snapshot(); b.run.id = 'other'; b.commands[0].id = 'other-command'; b.commands[0].clientMessageId = 'other-message';
  expect(checkP11Isolation([a, b])).toBe(false); b.commands[0].threadId = 'other-thread'; expect(checkP11Isolation([a, b])).toBe(true);
  b.commands[0].clientMessageId = a.commands[0].clientMessageId; expect(checkP11Isolation([a, b])).toBe(false);
});

const manifest = () => createP11Manifest({ experimentId: 'test', model: 'fixture-model', buildId: 'fixture-build', buildSha256: 'a'.repeat(64), binarySha256: 'b'.repeat(64), fixtureSourceSha256: 'c'.repeat(64), policySha256: 'd'.repeat(64) });
it('keeps quality and all planned rows when cleanup or provider comparison fails', () => {
  const m = manifest(), result = { ...evaluateP11Trial(m, m.trials[0], null, null, false), classification: 'completed_correct' as const, correctness: 'correct' as const, eligible: true };
  for (const [cleanup, provider] of [[false, true], [true, false], [false, false]]) {
    expect(withP11Evidence(result, cleanup, provider)).toMatchObject({ classification: 'infrastructure_failure', correctness: 'correct', eligible: false });
  }
  expect(result.classification).toBe('completed_correct');
  expect(readP11Snapshots('/private/tmp/p11-definitely-absent-database-' + process.pid, m)).toEqual(Array(12).fill(null));
});
it('fingerprints nested MCP tool and client files, including path changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'p11-hash-'));
  try {
    mkdirSync(join(dir, 'nested')); writeFileSync(join(dir, 'nested/tools.js'), 'one'); const first = p11TreeHash(dir);
    writeFileSync(join(dir, 'nested/tools.js'), 'two'); expect(p11TreeHash(dir)).not.toBe(first);
    const second = p11TreeHash(dir); writeFileSync(join(dir, 'client.css'), 'body{}'); expect(p11TreeHash(dir)).not.toBe(second);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
