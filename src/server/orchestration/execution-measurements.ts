import type { OrchestrationCommandMeasurement, OrchestrationMeasurements } from '../../shared/orchestration.js';
import type { CommandUsageRead, ResponseUsageRecord, RunSnapshot, StoredCommandUsage, TokenUsageCounts } from './types.js';

export const MAX_USAGE_RESPONSES = 4096;
export const MAX_USAGE_READS = 4096;
const TOKEN_KEYS = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens', 'totalTokens'] as const;
const invalid = () => Object.assign(new Error('Invalid execution usage record.'), { code: 'USAGE_INVALID_READ', status: 400 });
function exact(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== keys.length || keys.some(key => !Object.hasOwn(record, key))) throw invalid();
  return record;
}
const nativeId = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_.:-]{1,256}$/.test(value)) throw invalid();
  return value;
};

/** Validate at the persistence boundary, even when a native reader already did. */
export function validateCommandUsageRead(value: unknown): CommandUsageRead {
  const input = exact(value, ['threadId', 'turnId', 'source', 'sourceVersion', 'status', 'reasonCode', 'responses']);
  const threadId = nativeId(input.threadId), turnId = nativeId(input.turnId);
  if (input.source !== 'codex-rollout-response-v1' && input.source !== 'deepseek-chat-response-v1'
    || input.sourceVersion !== null && (typeof input.sourceVersion !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,99}$/.test(input.sourceVersion))
    || input.status !== 'observed' && input.status !== 'unavailable'
    || input.reasonCode !== null && (typeof input.reasonCode !== 'string' || !/^[A-Z][A-Z0-9_]{0,79}$/.test(input.reasonCode))
    || !Array.isArray(input.responses) || input.responses.length > MAX_USAGE_RESPONSES) throw invalid();
  if (input.status === 'unavailable' && (input.responses.length !== 0 || input.reasonCode === null)
    || input.status === 'observed' && input.responses.length === 0) throw invalid();
  const responses = new Map<string, ResponseUsageRecord>();
  for (const entry of input.responses) {
    const record = exact(entry, ['responseId', 'usage']), responseId = nativeId(record.responseId);
    const counts = exact(record.usage, TOKEN_KEYS);
    for (const key of TOKEN_KEYS) {
      // A generous finite bound also keeps ordinary aggregate values exact.
      if (!Number.isSafeInteger(counts[key]) || Number(counts[key]) < 0 || Number(counts[key]) > 1_000_000_000) throw invalid();
    }
    const usage = Object.fromEntries(TOKEN_KEYS.map(key => [key, counts[key]])) as unknown as TokenUsageCounts;
    if (usage.cachedInputTokens > usage.inputTokens || usage.reasoningOutputTokens > usage.outputTokens
      || usage.totalTokens !== usage.inputTokens + usage.outputTokens) throw invalid();
    const prior = responses.get(responseId);
    if (prior && JSON.stringify(prior.usage) !== JSON.stringify(usage)) throw invalid();
    responses.set(responseId, { responseId, usage });
  }
  return { threadId, turnId, source: input.source as CommandUsageRead['source'], sourceVersion: input.sourceVersion as string | null,
    status: input.status as CommandUsageRead['status'], reasonCode: input.reasonCode as string | null,
    responses: [...responses.values()].sort((a, b) => a.responseId.localeCompare(b.responseId)) };
}

function sumUsage(responses: ResponseUsageRecord[]): TokenUsageCounts | null {
  if (!responses.length) return null;
  const sum: TokenUsageCounts = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };
  for (const response of responses) for (const key of TOKEN_KEYS) {
    sum[key] += response.usage[key];
    if (!Number.isSafeInteger(sum[key])) return null;
  }
  return sum;
}

/** No clock, I/O, native identities in output, or business-state mutation. */
export function projectExecutionMeasurements(snapshot: RunSnapshot, ledger: StoredCommandUsage[]): OrchestrationMeasurements {
  const usageByCommand = new Map(ledger.map(record => [record.commandId, record]));
  const coverage = { observed: 0, unavailable: 0, pending: 0, notStarted: 0 };
  const allResponses: ResponseUsageRecord[] = [];
  const commands: OrchestrationCommandMeasurement[] = snapshot.commands.map(command => {
    const stored = usageByCommand.get(command.id);
    const bound = stored && stored.threadId === command.threadId && stored.turnId === command.turnId ? stored : undefined;
    const responses = bound?.responses ?? [], reads = bound?.reads ?? [];
    const latest = reads.at(-1);
    const tokens = sumUsage(responses);
    allResponses.push(...responses);
    const status = responses.length ? 'observed' : latest ? 'unavailable'
      : command.submissionState === 'not_started' ? 'not_started'
        : ['completed', 'failed'].includes(command.status) ? 'unavailable' : 'pending';
    coverage[status === 'not_started' ? 'notStarted' : status]++;
    const eventTime = (type: string): number | null => {
      const event = snapshot.events.find(event => event.runId === snapshot.run.id && event.type === type && event.payload.commandId === command.id);
      return event && Number.isSafeInteger(event.createdAt) && event.createdAt >= 0 ? event.createdAt : null;
    };
    const submittedAt = eventTime('command.submission'), recordedFinishedAt = eventTime('command.finished');
    const elapsed = submittedAt !== null && recordedFinishedAt !== null ? recordedFinishedAt - submittedAt : null;
    return { commandId: command.id, submittedAt, recordedFinishedAt,
      ledgerElapsedMs: elapsed !== null && elapsed >= 0 && Number.isSafeInteger(elapsed) ? elapsed : null,
      usageStatus: status, reasonCode: stored && !bound ? 'USAGE_BINDING_MISMATCH' : responses.length && tokens === null ? 'USAGE_SUM_OVERFLOW'
        : latest?.reasonCode ?? (status === 'unavailable' ? 'USAGE_NOT_RECORDED' : null),
      ...(snapshot.run.gatewayContract?{providerId:command.role==='main'?'codex-owned':snapshot.run.gatewayContract.workerProvider,bindingKind:command.role==='main'?'native-turn' as const:'local-request' as const,usageSource:latest?.source??null}:{}),
      tokens, responseCount: responses.length, sourceVersion: latest?.sourceVersion ?? null, lastReadAt: latest?.recordedAt ?? null };
  });
  return { version: 1, counts: {
    commands: snapshot.commands.length,
    main: snapshot.commands.filter(command => command.role === 'main').length,
    worker: snapshot.commands.filter(command => command.role === 'worker' && command.kind !== 'consultation').length,
    consultation: snapshot.commands.filter(command => command.kind === 'consultation').length,
    retries: snapshot.commands.filter(command => !!command.retryOf).length,
    knownTurns: snapshot.commands.filter(command => command.turnId !== null&&(!snapshot.run.gatewayContract||command.role==='main')).length,
    ...(snapshot.run.gatewayContract?{localRequestBindings:snapshot.commands.filter(command=>command.role==='worker'&&command.turnId!==null).length}:{}),
    neverSubmitted: snapshot.commands.filter(command => command.turnId === null && command.submissionState === 'not_started').length,
    uncertainSubmissions: snapshot.commands.filter(command => command.turnId === null && command.submissionState !== 'not_started').length,
  }, usage: { tokens: sumUsage(allResponses), responseCount: allResponses.length, coverage }, commands };
}
