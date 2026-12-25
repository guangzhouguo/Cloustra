import { expect, it } from 'vitest';
import { projectExecutionMeasurements } from '../src/server/orchestration/execution-measurements.js';
import type { CommandRecord, EventRecord, RunSnapshot, StoredCommandUsage, TokenUsageCounts } from '../src/server/orchestration/types.js';

const command = (id: string, extra: Partial<CommandRecord> = {}): CommandRecord => ({ id, runId: 'run', dedupeKey: id, role: 'main', taskId: null,
  attempt: null, input: 'fixture', status: 'completed', clientMessageId: `client-${id}`, threadId: 'native-private-thread', turnId: `native-private-turn-${id}`,
  output: 'done', errorCode: null, epoch: 1, createdAt: 5, taskRevision: null, dependencyBindings: [], submissionState: 'may_have_started', ...extra });
const snapshot = (commands: CommandRecord[], events: EventRecord[] = []): RunSnapshot => ({ run: { id: 'run', objective: 'Check.', status: 'running',
  limits: { maxTasks: 4, maxAttempts: 2, maxMainTurns: 8, maxParallelWorkers: 2 }, mainThreadId: null, mainTurns: 1, finalReport: null,
  ownContribution: null, blockedReason: null, createdAt: 0, updatedAt: 0 }, tasks: [], artifacts: [], commands, events });
const event = (id: string, type: string, at: number, sequence = 1): EventRecord => ({ runId: 'run', sequence, key: `${type}:${id}`, type,
  payload: { commandId: id }, createdAt: at, handled: true });
const tokens: TokenUsageCounts = { inputTokens: 100, cachedInputTokens: 20, outputTokens: 30, reasoningOutputTokens: 10, totalTokens: 130 };
const ledger = (id: string, counts = tokens): StoredCommandUsage => ({ commandId: id, threadId: 'native-private-thread', turnId: `native-private-turn-${id}`,
  responses: [{ responseId: `native-private-response-${id}`, usage: counts }], reads: [{ sequence: 1, recordedAt: 50, source: 'codex-rollout-response-v1',
    sourceVersion: '0.163.0', status: 'observed', reasonCode: null, responseCount: 1 }] });

it('counts roles, retries, known turn bindings and unsubmitted or uncertain reservations separately', () => {
  const commands = [command('main'), command('worker', { role: 'worker', taskId: 'task', attempt: 1 }),
    command('peer', { role: 'worker', kind: 'consultation', consultationId: 'peer', consultationAttempt: 2, taskId: 'task', attempt: 1, retryOf: 'old-peer' }),
    command('unknown', { status: 'unknown', turnId: null }), command('queued', { status: 'queued', turnId: null, threadId: null, submissionState: 'not_started' }),
    command('not-submitted', { status: 'failed', turnId: null, threadId: null, submissionState: 'not_started' }),
    command('known-unknown', { status: 'unknown' })];
  const result = projectExecutionMeasurements(snapshot(commands), [ledger('worker')]);
  expect(result.counts).toEqual({ commands: 7, main: 5, worker: 1, consultation: 1, retries: 1, knownTurns: 4, uncertainSubmissions: 1, neverSubmitted: 2 });
  expect(result.usage.coverage).toEqual({ observed: 1, unavailable: 2, pending: 2, notStarted: 2 });
});

it('reports durable submission-to-terminal spans, with recovery waits and no sum of parallel spans', () => {
  const value = snapshot([command('a'), command('b')], [event('a', 'command.dispatched', 8), event('a', 'command.submission', 10),
    event('a', 'command.acked', 12), event('a', 'command.finished', 1010), event('b', 'command.submission', 20), event('b', 'command.finished', 70)]);
  const result = projectExecutionMeasurements(value, []);
  expect(result.commands.map(command => command.ledgerElapsedMs)).toEqual([1000, 50]);
  expect(result.commands[0]).toMatchObject({ submittedAt: 10, recordedFinishedAt: 1010 });
  expect(result).not.toHaveProperty('duration'); expect(result).not.toHaveProperty('executionMs');
});

it('uses null for missing events, unfinished work and backwards wall-clock spans', () => {
  const value = snapshot([command('old'), command('pending', { status: 'acked' }), command('clock')],
    [event('pending', 'command.submission', 20), event('clock', 'command.submission', 20), event('clock', 'command.finished', 10)]);
  expect(projectExecutionMeasurements(value, []).commands.map(command => command.ledgerElapsedMs)).toEqual([null, null, null]);
});

it('does not treat missing usage as zero or add cache/reasoning subsets to the total', () => {
  const result = projectExecutionMeasurements(snapshot([command('a'), command('b')]), [ledger('a')]);
  expect(result.usage.tokens).toEqual(tokens); expect(result.commands[1].tokens).toBeNull();
  expect(result.usage.responseCount).toBe(1); expect(result.usage.coverage).toEqual({ observed: 1, unavailable: 1, pending: 0, notStarted: 0 });
  expect(projectExecutionMeasurements(snapshot([]), []).usage.tokens).toBeNull();
  const zero = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };
  expect(projectExecutionMeasurements(snapshot([command('a')]), [ledger('a', zero)]).usage.tokens).toEqual(zero);
});

it('ignores cross-turn records and omits every native identifier from the public projection', () => {
  const record = ledger('a'); record.turnId = 'other-turn';
  const result = projectExecutionMeasurements(snapshot([command('a'), command('b')]), [record, ledger('b')]);
  expect(result.commands[0]).toMatchObject({ tokens: null, responseCount: 0, reasonCode: 'USAGE_BINDING_MISMATCH' });
  expect(result.usage.tokens).toEqual(tokens);
  expect(JSON.stringify(result)).not.toContain('native-private'); expect(JSON.stringify(result)).not.toContain('threadId');
});

it('is pure and keeps late read errors alongside earlier observed counts', () => {
  const value = snapshot([command('a')]), usage = [ledger('a')];
  usage[0].reads.push({ ...usage[0].reads[0], sequence: 2, recordedAt: 100, status: 'unavailable', reasonCode: 'USAGE_READ_FAILED', responseCount: 0 });
  const before = JSON.stringify({ value, usage });
  expect(projectExecutionMeasurements(value, usage).commands[0]).toMatchObject({ usageStatus: 'observed', tokens, reasonCode: 'USAGE_READ_FAILED', lastReadAt: 100 });
  expect(JSON.stringify({ value, usage })).toBe(before);
});
