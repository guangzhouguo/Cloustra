import { spawnSync } from 'node:child_process';
import { appendFileSync, constants, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CODEX_USAGE_BINARIES, CODEX_USAGE_LIMITS, CODEX_USAGE_VERSION, readCodexUsage, supportedCodexUsageBinary,
  type CodexUsageReaderDependencies, type CodexUsageSource,
} from '../src/server/orchestration/codex-usage.js';

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, lstat: vi.fn(fs.lstat), open: vi.fn(fs.open) };
});

const directories: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });
const rawCounts = { input_tokens: 100, cached_input_tokens: 60, cache_write_input_tokens: 0,
  output_tokens: 20, reasoning_output_tokens: 10, total_tokens: 120 };
const usage = { inputTokens: 100, cachedInputTokens: 60, outputTokens: 20, reasoningOutputTokens: 10, totalTokens: 120 };
function record(responseId = 'response-1', turnId = 'turn-1') {
  return { type: 'token_usage_record', timestamp: '2026-10-21T00:00:00.000Z', ordinal: 2, payload: {
    thread_id: 'thread-1', session_id: 'thread-1', turn_id: turnId, root_turn_id: 'root-turn', response_id: responseId,
    usage: { ...rawCounts }, turn_token_usage: { total_tokens: 999_999 }, thread_token_usage: { total_tokens: 999_999_999 },
  } };
}
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'butler-codex-usage-')); directories.push(directory);
  const workspace = join(directory, 'owned-workspace'); mkdirSync(workspace);
  const source: CodexUsageSource = { codexBin: join(directory, 'codex'), workspace, rolloutPath: join(directory, 'owned.jsonl'),
    threadId: 'thread-1', turnId: 'turn-1', threadVersion: CODEX_USAGE_VERSION };
  const header = { type: 'session_meta', timestamp: '2026-10-21T00:00:00.000Z', payload: {
    id: source.threadId, cwd: workspace, cli_version: CODEX_USAGE_VERSION,
  } };
  const write = (rows: unknown[] = [header, record()], tail = '') => writeFileSync(source.rolloutPath!, rows.map(value => JSON.stringify(value) + '\n').join('') + tail, { mode: 0o600 });
  const verifyBinary = vi.fn(async () => true);
  const read = (dependencies: CodexUsageReaderDependencies = {}) => readCodexUsage(source, { verifyBinary, ...dependencies });
  writeFileSync(source.codexBin, 'synthetic unsupported executable', { mode: 0o700 }); write();
  return { directory, workspace, source, header, write, read, verifyBinary };
}
const unavailable = (reasonCode: string) => ({ source: 'codex-rollout-response-v1', status: 'unavailable', reasonCode, responses: [] });

describe('bounded owned Codex response usage reader', () => {
  it('supports the inspected 0.166 schema without loosening the binary or binding checks', async () => {
    const f=fixture(); f.source.threadVersion='0.166.0-alpha.5.1';f.header.payload.cli_version=f.source.threadVersion;
    f.write([f.header, record(), record()]);
    expect(await f.read()).toMatchObject({status:'observed',sourceVersion:'0.166.0-alpha.5.1',responses:[{responseId:'response-1',usage}]});
    expect(await f.read({verifyBinary:async()=>false})).toMatchObject(unavailable('CODEX_USAGE_BINARY_UNSUPPORTED'));
  });
  it('reads only exact-turn per-response counters, without summing cached/reasoning or native cumulative totals', async () => {
    const f = fixture();
    const other = record('other-response', 'other-turn'); other.payload.usage.total_tokens = 7;
    f.write([f.header, { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: rawCounts } } },
      other, record(), record('response-2')]);
    expect(await f.read()).toEqual({ threadId: 'thread-1', turnId: 'turn-1', source: 'codex-rollout-response-v1',
      sourceVersion: CODEX_USAGE_VERSION, status: 'observed', reasonCode: null,
      responses: [{ responseId: 'response-1', usage }, { responseId: 'response-2', usage }] });
  });
  it('does not require a terminal marker or claim completeness for consistent observed records', async () => {
    const f = fixture(); const result = await f.read();
    expect(result.status).toBe('observed'); expect(result).not.toHaveProperty('complete');
  });
  it('deduplicates the identical response and rejects conflicting counters without returning its valid prefix', async () => {
    const f = fixture(); f.write([f.header, record(), record()]);
    expect((await f.read()).responses).toHaveLength(1);
    const conflict = record(); conflict.payload.usage.input_tokens++; conflict.payload.usage.total_tokens++;
    f.write([f.header, record(), conflict]);
    expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_RESPONSE_CONFLICT'));
  });
  it.each(['none', 'other-turn', 'token-count'])('missing exact response records are unavailable, not zero (%s)', async variant => {
    const f = fixture();
    f.write([f.header, ...(variant === 'none' ? [] : variant === 'other-turn' ? [record('response', 'another-turn')]
      : [{ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: rawCounts, total_token_usage: rawCounts } } }])]);
    expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_NO_RECORDS'));
  });
  it('does preserve explicitly reported zero counters as a record', async () => {
    const f = fixture(), zero = record();
    zero.payload.usage = Object.fromEntries(Object.keys(rawCounts).map(key => [key, 0])) as typeof rawCounts;
    f.write([f.header, zero]); expect((await f.read()).responses[0].usage.totalTokens).toBe(0);
  });
  it.each([
    ['input_tokens', -1], ['input_tokens', 1.5], ['input_tokens', Number.MAX_SAFE_INTEGER + 1],
    ['cached_input_tokens', 101], ['reasoning_output_tokens', 21], ['total_tokens', 121], ['output_tokens', null],
    ['input_tokens', '100'],
  ])('rejects invalid/subset-inconsistent counter %s=%s', async (key, value) => {
    const f = fixture(), malformed = record(); (malformed.payload.usage as Record<string, unknown>)[key] = value;
    f.write([f.header, malformed]); expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_COUNTS_INVALID'));
  });
  it('does not guess nonzero cache-write accounting', async () => {
    const f = fixture(), entry = record(); entry.payload.usage.cache_write_input_tokens = 1;
    f.write([f.header, entry]); expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_CACHE_WRITE_UNSUPPORTED'));
  });
  it('rejects a header for another owner thread', async () => {
    const f = fixture(); f.header.payload.id = 'another-thread'; f.write([f.header, record()]);
    expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_BINDING_INVALID'));
  });
  it.each(['thread_id', 'session_id'])('rejects a cross-thread %s record even if it is not the requested turn', async key => {
    const f = fixture(), entry = record('unrelated', 'other-turn'); entry.payload[key as 'thread_id' | 'session_id'] = 'another-thread';
    f.write([f.header, record(), entry]); expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_BINDING_INVALID'));
  });
  it('rejects a different workspace and a forked source', async () => {
    const f = fixture(); f.header.payload.cwd = f.directory; f.write([f.header, record()]);
    expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_WORKSPACE_MISMATCH'));
    f.header.payload.cwd = f.workspace;
    f.write([{ ...f.header, payload: { ...f.header.payload, forked_from_id: 'another-thread' } }, record()]);
    expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_FORK_UNSUPPORTED'));
  });
  it.each(['thread', 'header'])('enforces the inspected version on the %s', async kind => {
    const f = fixture();
    if (kind === 'thread') f.source.threadVersion = 'future-version';
    else { f.header.payload.cli_version = 'future-version'; f.write([f.header, record()]); }
    expect(await f.read()).toMatchObject({ ...unavailable('CODEX_USAGE_VERSION_UNSUPPORTED'), sourceVersion: null });
    if (kind === 'thread') expect(f.verifyBinary).not.toHaveBeenCalled();
  });
  it('checks the binary before reading the native file and sanitizes verifier failures', async () => {
    const f = fixture();
    expect(await f.read({ verifyBinary: async () => false })).toMatchObject(unavailable('CODEX_USAGE_BINARY_UNSUPPORTED'));
    expect(await f.read({ verifyBinary: async () => { throw new Error('private path or secret'); } })).toMatchObject(unavailable('CODEX_USAGE_READ_FAILED'));
    expect(await readCodexUsage(f.source)).toMatchObject(unavailable('CODEX_USAGE_BINARY_UNSUPPORTED'));
  });
  it.each([null, 'relative/path', '/absolute/with\0nul'])('does not scan for a missing/invalid path: %s', async path => {
    const f = fixture(); f.source.rolloutPath = path;
    expect(await f.read()).toMatchObject(unavailable(path === null ? 'CODEX_USAGE_PATH_MISSING' : 'CODEX_USAGE_PATH_INVALID'));
    expect(f.verifyBinary).not.toHaveBeenCalled();
  });
  it('rejects a symbolic link, directory, absent source and wrong file owner', async () => {
    const f = fixture(), real = f.source.rolloutPath!; f.source.rolloutPath = join(f.directory, 'link'); symlinkSync(real, f.source.rolloutPath);
    expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_PATH_UNSAFE'));
    f.source.rolloutPath = f.directory; expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_PATH_UNSAFE'));
    f.source.rolloutPath = join(f.directory, 'missing'); expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_READ_FAILED'));
    f.source.rolloutPath = real;
    const original = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).lstat;
    vi.spyOn(fsPromises, 'lstat').mockImplementation((async (...args: Parameters<typeof fsPromises.lstat>) => {
      const result = await original(...args);
      return args[0] === real ? Object.assign(Object.create(result), { uid: process.getuid!() + 1 }) : result;
    }) as typeof fsPromises.lstat);
    expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_OWNER_MISMATCH'));
  });
  it.each(['partial-json', 'complete-no-newline', 'invalid-json', 'invalid-utf8', 'duplicate-header', 'empty'])('rejects incomplete or corrupt source (%s)', async kind => {
    const f = fixture();
    if (kind === 'partial-json') f.write([f.header, record()], '{"type":"token_usage_record"');
    if (kind === 'complete-no-newline') f.write([f.header], JSON.stringify(record()));
    if (kind === 'invalid-json') f.write([f.header, record()], '{corrupt}\n');
    if (kind === 'invalid-utf8') appendFileSync(f.source.rolloutPath!, Buffer.from([0xff, 0x0a]));
    if (kind === 'duplicate-header') f.write([f.header, record(), f.header]);
    if (kind === 'empty') f.write([]);
    expect(await f.read()).toMatchObject(unavailable(['partial-json', 'complete-no-newline'].includes(kind) ? 'CODEX_USAGE_PARTIAL_LINE' : 'CODEX_USAGE_FORMAT_INVALID'));
  });
  it('detects an append during its snapshot read and permits a later independent consistent read', async () => {
    const f = fixture(); let calls = 0;
    const result = await f.read({ now: () => { if (++calls === 3) appendFileSync(f.source.rolloutPath!, JSON.stringify(record('late-response')) + '\n'); return 0; } });
    expect(result).toMatchObject(unavailable('CODEX_USAGE_FILE_CHANGED'));
    expect((await f.read()).responses.map(entry => entry.responseId)).toEqual(['response-1', 'late-response']);
  });
  it('bounds total file bytes before allocation', async () => {
    const f = fixture(); truncateSync(f.source.rolloutPath!, CODEX_USAGE_LIMITS.bytes + 1);
    expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_BYTE_LIMIT'));
  });
  it('bounds a single unfinished line', async () => {
    const f = fixture(); f.write([f.header], 'x'.repeat(CODEX_USAGE_LIMITS.lineBytes + 1));
    expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_LINE_BYTE_LIMIT'));
  });
  it('bounds lines even without any usage records', async () => {
    const f = fixture(); f.write([f.header], '{"type":"ignored"}\n'.repeat(CODEX_USAGE_LIMITS.lines));
    expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_LINE_LIMIT'));
  });
  it('bounds native usage records, including duplicates and unrelated turns', async () => {
    const f = fixture(); f.write([f.header], (JSON.stringify(record('other', 'other-turn')) + '\n').repeat(CODEX_USAGE_LIMITS.records + 1));
    expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_RECORD_LIMIT'));
  });
  it('bounds read duration without starting any native process', async () => {
    const f = fixture(); let calls = 0;
    expect(await f.read({ now: () => calls++ ? CODEX_USAGE_LIMITS.milliseconds + 1 : 0 })).toMatchObject(unavailable('CODEX_USAGE_TIME_LIMIT'));
  });
  it('includes binary verification in the deadline instead of starting a new window after it', async () => {
    const f = fixture(); let now = 0;
    const opened = vi.spyOn(fsPromises, 'open'); opened.mockClear();
    expect(await f.read({ now: () => now, verifyBinary: async () => { now = CODEX_USAGE_LIMITS.milliseconds + 1; return true; } }))
      .toMatchObject(unavailable('CODEX_USAGE_TIME_LIMIT'));
    expect(opened).not.toHaveBeenCalled();
  });
  it('returns independent copies across repeated reads', async () => {
    const f = fixture(); const first = await f.read(); first.responses[0].usage.totalTokens = 1;
    expect((await f.read()).responses[0].usage.totalTokens).toBe(120);
  });
});

describe('native usage binary version fence', () => {
  it.each(['rollout', 'binary'])('does not block if the %s is replaced by a FIFO between lstat and open', async kind => {
    const f = fixture();
    const original = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).open;
    const target = kind === 'rollout' ? f.source.rolloutPath! : await fsPromises.realpath(f.source.codexBin);
    let replaced = false;
    vi.spyOn(fsPromises, 'open').mockImplementation(async (path, flags, mode) => {
      if (path === target && !replaced) {
        // A regression must fail, not hang the test runner opening a FIFO.
        if (typeof flags !== 'number' || !(flags & constants.O_NONBLOCK)) throw new Error('NONBLOCK_REQUIRED');
        unlinkSync(target);
        const created = spawnSync('mkfifo', [target], { timeout: 2000, stdio: 'pipe' });
        expect(created.status).toBe(0); replaced = true;
      }
      return original(path, flags, mode);
    });
    if (kind === 'rollout') expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_FILE_CHANGED'));
    else expect(await supportedCodexUsageBinary(f.source.codexBin)).toBe(false);
    expect(replaced).toBe(true);
  });
  it('rejects arbitrary executable bytes and a changed file identity without executing the file', async () => {
    const f = fixture();
    const original = (await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')).open, opened = vi.spyOn(fsPromises, 'open');
    opened.mockClear();
    opened.mockImplementation(original);
    expect(await supportedCodexUsageBinary(f.source.codexBin)).toBe(false);
    expect(await supportedCodexUsageBinary(f.source.codexBin)).toBe(false);
    expect(opened).toHaveBeenCalledTimes(1);
    appendFileSync(f.source.codexBin, 'changed');
    expect(await supportedCodexUsageBinary(f.source.codexBin)).toBe(false);
    expect(opened).toHaveBeenCalledTimes(2);
    expect(await supportedCodexUsageBinary('relative')).toBe(false);
  });
});


describe('P12 inspected alpha.11 usage compatibility', () => {
  it('reads the verified per-response shape and passes the exact version into binary verification', async () => {
    const f = fixture(); f.source.threadVersion = '0.163.0-alpha.11'; f.header.payload.cli_version = f.source.threadVersion; f.write();
    expect(await f.read()).toMatchObject({status:'observed',sourceVersion:'0.163.0-alpha.11',responses:[{responseId:'response-1',usage}]});
    expect(f.verifyBinary).toHaveBeenCalledWith(f.source.codexBin, '0.163.0-alpha.11');
    expect(Object.isFrozen(CODEX_USAGE_BINARIES)).toBe(true);
    expect(CODEX_USAGE_BINARIES['0.163.0-alpha.11']).toBe('8a6dc3938a2f5d30cc19c50b9ccad83a5aa2ca4a2e3411665430bb78a917220a');
  });
  it('rejects a supported but mismatching header and unknown versions', async () => {
    const f=fixture(); f.source.threadVersion='0.163.0-alpha.11';
    expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_VERSION_UNSUPPORTED'));
    f.source.threadVersion='0.163.0-alpha.11.1';
    expect(await f.read()).toMatchObject(unavailable('CODEX_USAGE_VERSION_UNSUPPORTED'));
    expect(await supportedCodexUsageBinary(f.source.codexBin,'0.163.0-alpha.11')).toBe(false);
    expect(await supportedCodexUsageBinary(f.source.codexBin,'future')).toBe(false);
  });
});
