import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { CommandUsageRead, ResponseUsageRecord, TokenUsageCounts } from './types.js';
import {privatePath} from '../../shared/private-files.mjs';

/** This is an optional, version-specific reader of provider-reported observations,
 * not a public Codex usage API or a guarantee that billing records are complete. */
export const CODEX_USAGE_VERSION = '0.163.0-alpha.10.2';
export const CODEX_USAGE_BINARY_SHA256 = '1afb28c01d7d49e892bd75f11076b10f1451e34e0ee308a95e5ab7f69f9c84fe';
/** Exact inspected version/binary pairs. Never infer compatibility from a version prefix. */
export const CODEX_USAGE_BINARIES: Readonly<Record<string,string>> = Object.freeze({
  [CODEX_USAGE_VERSION]: CODEX_USAGE_BINARY_SHA256,
  '0.166.0-alpha.5.1': '58a91f6ea19bea477ae3a2ec48d619f0039afe75d3476260747e11d201fa7cea',
  '0.163.0-alpha.11': '8a6dc3938a2f5d30cc19c50b9ccad83a5aa2ca4a2e3411665430bb78a917220a',
});
const supportedVersion = (version: unknown): version is string => typeof version === 'string' && Object.hasOwn(CODEX_USAGE_BINARIES, version);
export const CODEX_USAGE_LIMITS = Object.freeze({
  bytes: 32 * 1024 * 1024, lineBytes: 2 * 1024 * 1024, lines: 50_000,
  records: 4096, milliseconds: 2000,
});
const SOURCE = 'codex-rollout-response-v1' as const;
const CHUNK_BYTES = 64 * 1024;
type Row = Record<string, unknown>;
const row = (value: unknown): Row | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : null;
const id = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,256}$/.test(value);
const path = (value: unknown): value is string => typeof value === 'string' && value.length <= 4096 && !value.includes('\0') && isAbsolute(value);
const fail = (code: string): never => { throw Object.assign(new Error(code), { code }); };
const ensure = (value: unknown, code: string): void => { if (!value) fail(code); };
const identity = (value: Stats) => [value.dev, value.ino, value.uid, value.size, value.mtimeMs, value.ctimeMs].join(':');
const sameFile = (left: Stats, right: Stats) => identity(left) === identity(right);
const binaryMemo = new Map<string, Promise<boolean>>();

/** No subprocess, credentials, or config reads. Cache only the exact file identity. */
export async function supportedCodexUsageBinary(codexBin: string, expectedVersion: string = CODEX_USAGE_VERSION): Promise<boolean> {
  try {
    if (!path(codexBin) || !supportedVersion(expectedVersion)) return false;
    const canonical = await realpath(codexBin), before = await lstat(canonical);
    if (!before.isFile() || before.size <= 0 || before.size > 512 * 1024 * 1024) return false;
    const key = canonical + ':' + identity(before) + ':' + expectedVersion;
    const cached = binaryMemo.get(key);
    if (cached) return await cached;
    const work = (async () => {
      const handle = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const opened = await handle.stat();
        if (!opened.isFile() || !sameFile(before, opened)) return false;
        const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024);
        let offset = 0;
        while (offset < before.size) {
          const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, before.size - offset), offset);
          if (!bytesRead) return false;
          offset += bytesRead; hash.update(buffer.subarray(0, bytesRead));
        }
        return sameFile(before, await handle.stat()) && sameFile(before, await lstat(canonical))
          && hash.digest('hex') === CODEX_USAGE_BINARIES[expectedVersion];
      } finally { await handle.close(); }
    })().catch(() => false);
    // Native installations rarely change during one host lifetime. Keep this bounded.
    if (binaryMemo.size >= 8) binaryMemo.delete(binaryMemo.keys().next().value!);
    binaryMemo.set(key, work);
    return await work;
  } catch { return false; }
}

export interface CodexUsageSource {
  codexBin: string;
  workspace: string;
  threadId: string;
  turnId: string;
  /** Only a validated owned thread/start or thread/resume response supplies these. */
  rolloutPath: string | null;
  threadVersion: string | null;
}
export interface CodexUsageReaderDependencies {
  /** In-process test seam; never sourced from a user prompt, HTTP option or env. */
  verifyBinary?: typeof supportedCodexUsageBinary;
  now?: () => number;
}

export function unavailableCodexUsage(threadId: string, turnId: string, reasonCode: string, sourceVersion: string | null = null): CommandUsageRead {
  return { threadId, turnId, source: SOURCE, sourceVersion: supportedVersion(sourceVersion) ? sourceVersion : null,
    status: 'unavailable', reasonCode, responses: [] };
}

function counts(value: unknown): TokenUsageCounts {
  const data = row(value);
  ensure(data, 'CODEX_USAGE_COUNTS_INVALID');
  const get = (name: string) => {
    const value = data![name];
    ensure(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000, 'CODEX_USAGE_COUNTS_INVALID');
    return value as number;
  };
  const result = { inputTokens: get('input_tokens'), cachedInputTokens: get('cached_input_tokens'),
    outputTokens: get('output_tokens'), reasoningOutputTokens: get('reasoning_output_tokens'), totalTokens: get('total_tokens') };
  ensure(data!.cache_write_input_tokens === undefined || data!.cache_write_input_tokens === 0, 'CODEX_USAGE_CACHE_WRITE_UNSUPPORTED');
  ensure(result.cachedInputTokens <= result.inputTokens && result.reasoningOutputTokens <= result.outputTokens
    && Number.isSafeInteger(result.inputTokens + result.outputTokens)
    && result.inputTokens + result.outputTokens === result.totalTokens, 'CODEX_USAGE_COUNTS_INVALID');
  return result;
}

/** Read only this adapter's captured native path. No HOME traversal or fallback.
 * A missing record is unavailable, never a zero-token command. Even observed
 * records may omit provider usage that was never persisted by the native CLI. */
export async function readCodexUsage(source: CodexUsageSource, dependencies: CodexUsageReaderDependencies = {}): Promise<CommandUsageRead> {
  let version: string | null = null;
  const unavailable = (code: string) => unavailableCodexUsage(source.threadId, source.turnId, code, version);
  try {
    const now = dependencies.now ?? (() => performance.now()), deadline = now() + CODEX_USAGE_LIMITS.milliseconds;
    const checkTime = () => ensure(now() <= deadline, 'CODEX_USAGE_TIME_LIMIT');
    ensure(id(source.threadId) && id(source.turnId), 'CODEX_USAGE_BINDING_INVALID');
    if (source.rolloutPath === null) return unavailable('CODEX_USAGE_PATH_MISSING');
    ensure(path(source.rolloutPath) && path(source.workspace), 'CODEX_USAGE_PATH_INVALID');
    ensure(supportedVersion(source.threadVersion), 'CODEX_USAGE_VERSION_UNSUPPORTED');
    ensure(await (dependencies.verifyBinary ?? supportedCodexUsageBinary)(source.codexBin, source.threadVersion!), 'CODEX_USAGE_BINARY_UNSUPPORTED');
    checkTime();
    const workspace = await realpath(source.workspace);
    const before = await lstat(source.rolloutPath!);
    ensure(!before.isSymbolicLink() && before.isFile()&&before.nlink===1, 'CODEX_USAGE_PATH_UNSAFE');
    ensure(process.platform==='win32'?privatePath(source.rolloutPath!,before):process.getuid !== undefined && before.uid === process.getuid(), 'CODEX_USAGE_OWNER_MISMATCH');
    ensure(before.size <= CODEX_USAGE_LIMITS.bytes, 'CODEX_USAGE_BYTE_LIMIT');
    const canonical = await realpath(source.rolloutPath!);
    const handle = await open(source.rolloutPath!, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = await handle.stat();
      ensure(opened.isFile() && sameFile(before, opened), 'CODEX_USAGE_FILE_CHANGED');
      let lines = 0, records = 0, header = false;
      const responses = new Map<string, ResponseUsageRecord>();
      const decoder = new TextDecoder('utf-8', { fatal: true });
      const parse = async (bytes: Buffer) => {
        checkTime();
        ensure(++lines <= CODEX_USAGE_LIMITS.lines, 'CODEX_USAGE_LINE_LIMIT');
        ensure(bytes.length <= CODEX_USAGE_LIMITS.lineBytes, 'CODEX_USAGE_LINE_BYTE_LIMIT');
        let entry: Row | null;
        try { entry = row(JSON.parse(decoder.decode(bytes))); }
        catch { return fail('CODEX_USAGE_FORMAT_INVALID'); }
        ensure(entry && typeof entry.type === 'string', 'CODEX_USAGE_FORMAT_INVALID');
        if (!header) {
          const meta = row(entry!.payload);
          ensure(entry!.type === 'session_meta' && meta?.id === source.threadId, 'CODEX_USAGE_BINDING_INVALID');
          ensure(meta!.cli_version === source.threadVersion, 'CODEX_USAGE_VERSION_UNSUPPORTED');
          ensure(path(meta!.cwd) && await realpath(meta!.cwd as string) === workspace, 'CODEX_USAGE_WORKSPACE_MISMATCH');
          ensure(meta!.forked_from_id === undefined || meta!.forked_from_id === null, 'CODEX_USAGE_FORK_UNSUPPORTED');
          version = source.threadVersion; header = true; return;
        }
        ensure(entry!.type !== 'session_meta', 'CODEX_USAGE_FORMAT_INVALID');
        if (entry!.type !== 'token_usage_record') return;
        ensure(++records <= CODEX_USAGE_LIMITS.records, 'CODEX_USAGE_RECORD_LIMIT');
        const payload = row(entry!.payload);
        ensure(payload && payload.thread_id === source.threadId && payload.session_id === source.threadId,
          'CODEX_USAGE_BINDING_INVALID');
        ensure(id(payload!.turn_id) && id(payload!.response_id), 'CODEX_USAGE_FORMAT_INVALID');
        if (payload!.turn_id !== source.turnId) return;
        // Only per-response usage is a counter source. Never sum token_count,
        // last/total notifications, turn_token_usage, or thread_token_usage.
        const response: ResponseUsageRecord = { responseId: payload!.response_id as string, usage: counts(payload!.usage) };
        const prior = responses.get(response.responseId);
        ensure(!prior || JSON.stringify(prior) === JSON.stringify(response), 'CODEX_USAGE_RESPONSE_CONFLICT');
        responses.set(response.responseId, response);
      };
      const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
      let offset = 0, pending = Buffer.alloc(0);
      while (offset < before.size) {
        checkTime();
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, before.size - offset), offset);
        ensure(bytesRead > 0, 'CODEX_USAGE_FILE_CHANGED'); offset += bytesRead;
        const combined = Buffer.concat([pending, buffer.subarray(0, bytesRead)]);
        let start = 0, end = combined.indexOf(10);
        while (end >= 0) {
          await parse(combined.subarray(start, end)); start = end + 1; end = combined.indexOf(10, start);
        }
        pending = Buffer.from(combined.subarray(start));
        ensure(pending.length <= CODEX_USAGE_LIMITS.lineBytes, 'CODEX_USAGE_LINE_BYTE_LIMIT');
      }
      // A writer may be appending a partial record. Do not bless its prefix.
      ensure(pending.length === 0, 'CODEX_USAGE_PARTIAL_LINE');
      checkTime();
      const current = await lstat(source.rolloutPath!);
      ensure(!current.isSymbolicLink() && sameFile(before, current) && sameFile(before, await handle.stat())
        && await realpath(source.rolloutPath!) === canonical, 'CODEX_USAGE_FILE_CHANGED');
      ensure(header, 'CODEX_USAGE_FORMAT_INVALID');
      if (!responses.size) return unavailable('CODEX_USAGE_NO_RECORDS');
      return { threadId: source.threadId, turnId: source.turnId, source: SOURCE, sourceVersion: version,
        status: 'observed', reasonCode: null, responses: [...responses.values()] };
    } finally { await handle.close(); }
  } catch (error) {
    const code = row(error)?.code;
    return unavailable(typeof code === 'string' && /^CODEX_USAGE_[A-Z_]+$/.test(code) ? code : 'CODEX_USAGE_READ_FAILED');
  }
}
