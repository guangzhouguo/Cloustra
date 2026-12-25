import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OrchestrationDetail } from '../src/shared/orchestration.js';
import type { RunSnapshot } from '../src/server/orchestration/types.js';
vi.mock('playwright-core', () => ({ chromium: { launch: vi.fn(() => { throw new Error('No browser in oracle unit tests.'); }) } }));
import { checkP10Arithmetic, checkP10Usage } from '../scripts/orchestration-p10-live.ts';
import { chromium } from 'playwright-core';

const directories: string[] = [];
afterEach(() => { expect(chromium.launch).not.toHaveBeenCalled(); for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });
describe('P10 independent result oracle', () => {
  it('requires numeric arithmetic rather than completion prose or string values', () => {
    expect(checkP10Arithmetic('Result:\n```json\n{"sum":55,"product":56,"total":111}\n```', true)).toMatchObject({ arithmeticVerified: true, fields: 3 });
    for (const text of ['All checks passed.', '```json\n{"sum":"55"}\n```', '```json\n{"sum":55,"product":56,"total":110}\n```']) expect(() => checkP10Arithmetic(text, true)).toThrow();
    expect(() => checkP10Arithmetic('```json\n{"sum":55}\n```\n```json\n{"sum":55}\n```', false)).toThrow();
  });
});

function fixture() {
  const workspace = mkdtempSync(join(tmpdir(), 'p10-native-oracle-')); directories.push(workspace);
  const path = join(workspace, 'owned.jsonl');
  const counts = { inputTokens: 100, cachedInputTokens: 30, outputTokens: 20, reasoningOutputTokens: 8, totalTokens: 120 };
  const meta = { type: 'session_meta', payload: { id: 'thread', cwd: workspace } };
  const record = { type: 'token_usage_record', payload: { thread_id: 'thread', turn_id: 'turn', response_id: 'response',
    usage: { input_tokens: 100, cached_input_tokens: 30, output_tokens: 20, reasoning_output_tokens: 8, total_tokens: 120 },
    thread_token_usage: { total_tokens: 9999999 }, turn_token_usage: { total_tokens: 999999 } } };
  const snapshot = { commands: [{ id: 'command', threadId: 'thread', turnId: 'turn' }] } as unknown as RunSnapshot;
  const detail = { measurements: { version: 1, counts: { commands: 1, knownTurns: 1 }, usage: { tokens: counts, responseCount: 1 },
    commands: [{ commandId: 'command', responseCount: 1, tokens: counts, usageStatus: 'observed' }] } } as unknown as OrchestrationDetail;
  const paths = new Map([['thread', { path, workspace }]]);
  const write = (...records: unknown[]) => writeFileSync(path, [meta, ...records].map(value => JSON.stringify(value)).join('\n') + '\n');
  write(record);
  return { snapshot, detail, paths, record, meta, write };
}

describe('P10 independently derived usage oracle', () => {
  it('checks exact response increments and excludes thread totals, turn totals, cache and reasoning from added total', () => {
    const f = fixture();
    f.write(f.record, { ...f.record, payload: { ...f.record.payload, response_id: 'other-response', turn_id: 'other-turn' } });
    expect(checkP10Usage(f.snapshot, f.detail, f.paths)).toMatchObject({ responseCount: 1, recordedTokens: { totalTokens: 120 }, independentNativeCountsMatch: true });
  });
  it('detects wrong aggregate, per-command overcount and duplicate source responses', () => {
    for (const kind of ['aggregate', 'command', 'duplicate']) {
      const f = fixture();
      if (kind === 'aggregate') f.detail.measurements!.usage.tokens = { ...f.detail.measurements!.usage.tokens!, totalTokens: 158 };
      if (kind === 'command') f.detail.measurements!.commands[0].responseCount = 2;
      if (kind === 'duplicate') f.write(f.record, f.record);
      expect(() => checkP10Usage(f.snapshot, f.detail, f.paths)).toThrow();
    }
  });
  it('does not accept a different native session as usage evidence', () => {
    const f = fixture(); f.meta.payload.id = 'foreign'; f.write(f.record);
    expect(() => checkP10Usage(f.snapshot, f.detail, f.paths)).toThrow(expect.objectContaining({ code: 'P10_SOURCE_BINDING_INVALID' }));
  });
  it('requires null for missing native records and rejects a fabricated measured zero', () => {
    const f = fixture(); f.write();
    f.detail.measurements!.usage.tokens = null; f.detail.measurements!.usage.responseCount = 0;
    Object.assign(f.detail.measurements!.commands[0], { tokens: null, responseCount: 0, usageStatus: 'unavailable' });
    expect(checkP10Usage(f.snapshot, f.detail, f.paths)).toMatchObject({ recordedTokens: null, unavailableCommands: 1 });
    f.detail.measurements!.commands[0].tokens = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };
    expect(() => checkP10Usage(f.snapshot, f.detail, f.paths)).toThrow(expect.objectContaining({ code: 'P10_MISSING_USAGE_AS_ZERO' }));
  });
});
