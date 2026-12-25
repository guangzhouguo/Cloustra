import { createHash } from 'node:crypto';
import type { OrchestrationMeasurements, OrchestrationTokenUsage } from '../src/shared/orchestration.js';
import type { RunExecutionContract, RunSnapshot } from '../src/server/orchestration/types.js';
import { P12_FIXTURES, gradeP12Report } from './orchestration-p12-fixtures.ts';

export type P12Mode = 'direct' | 'delegated' | 'autonomous';
export interface P12ManifestOptions {
  experimentId: string;
  model: string;
  buildId: string;
  buildSha256: string;
  binarySha256: string;
  fixtureSourceSha256: string;
  policySha256: string;
}
export interface P12Trial {
  id: string;
  runId: string;
  requestId: string;
  fixtureId: string;
  repeat: 1 | 2;
  mode: P12Mode;
  groupId: string;
  objectiveSha256: string;
  outputContractSha256: string;
}
export interface P12Manifest {
  schemaVersion: 1;
  experimentId: string;
  model: string;
  effort: 'low';
  buildId: string;
  buildSha256: string;
  binarySha256: string;
  fixtureSourceSha256: string;
  limits: { maxTasks: 2; maxAttempts: 1; maxMainTurns: 4; maxParallelWorkers: 2 };
  maxSubmissions: 8;
  policy: { id: 'multi-agent-lead'; version: 4; sha256: string };
  catalog: { id: string; category: string; split: string; hypothesis: string }[];
  trials: P12Trial[];
}
export type P12Classification = 'completed_correct' | 'completed_incorrect' | 'protocol_failure'
  | 'budget_exhausted' | 'infrastructure_failure' | 'unresolved' | 'not_started';
export interface P12TrialResult {
  trialId: string;
  runId: string;
  fixtureId: string;
  repeat: 1 | 2;
  mode: P12Mode;
  groupId: string;
  chosenMode: 'direct' | 'delegated' | null;
  strategyReason: string | null;
  ownWork: string | null;
  acceptance: string | null;
  classification: P12Classification;
  correctness: 'correct' | 'incorrect' | 'not_evaluated';
  /** Whether execution constraints and native profile evidence are valid; failures are still retained. */
  eligible: boolean;
  profileValid: boolean;
  protocolValid: boolean;
  reasons: string[];
  gradeErrors: string[];
  counts: OrchestrationMeasurements['counts'] | null;
  tokens: OrchestrationTokenUsage | null;
  responseCount: number | null;
  coverage: OrchestrationMeasurements['usage']['coverage'] | null;
  /** First durable submission to last durable finish, including waits; not remote compute time. */
  ledgerElapsedMs: number | null;
  /** Optional runner wall-clock duration, recorded separately from ledger time. */
  elapsedMs?: number;
}

const OPTIONS = ['experimentId', 'model', 'buildId', 'buildSha256', 'binarySha256', 'fixtureSourceSha256', 'policySha256'] as const;
const HASH = /^[a-f0-9]{64}$/;
const fault = (code: string) => Object.assign(new Error(code), { code });
function ensure(condition: unknown, code: string): asserts condition { if (!condition) throw fault(code); }
/** Hash the exact UTF-8 text, without JSON quoting or whitespace normalization. */
export const p12Sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}
function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  ensure(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype, 'P12_INVALID_JSON');
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key])).join(',') + '}';
}
const equal = (left: unknown, right: unknown): boolean => {
  try { return canonical(left) === canonical(right); } catch { return false; }
};
function validateOptions(options: P12ManifestOptions): void {
  ensure(options && typeof options === 'object' && !Array.isArray(options)
    && Object.keys(options).length === OPTIONS.length && OPTIONS.every(key => Object.hasOwn(options, key)), 'P12_INVALID_OPTIONS');
  ensure(typeof options.experimentId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(options.experimentId), 'P12_INVALID_EXPERIMENT_ID');
  ensure(typeof options.model === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(options.model), 'P12_INVALID_MODEL');
  ensure(typeof options.buildId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,159}$/.test(options.buildId), 'P12_INVALID_BUILD_ID');
  for (const key of ['buildSha256', 'binarySha256', 'fixtureSourceSha256', 'policySha256'] as const)
    ensure(typeof options[key] === 'string' && HASH.test(options[key]), 'P12_INVALID_IDENTITY_HASH');
}
function uuidFor(text: string): string {
  const hex = p12Sha256(text).slice(0, 32).split('');
  hex[12] = '4'; hex[16] = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  const value = hex.join('');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

/** Six fixtures, two repeats, three arms; six Latin/reverse sequences balance positions. */
export function createP12Manifest(options: P12ManifestOptions): P12Manifest {
  validateOptions(options);
  ensure(P12_FIXTURES.length === 6 && new Set(P12_FIXTURES.map(f => f.id)).size === 6, 'P12_FIXTURE_SET_CHANGED');
  const trials: P12Trial[] = [];
  const rotations: P12Mode[][] = [['direct','delegated','autonomous'],['delegated','autonomous','direct'],['autonomous','direct','delegated']];
  for (const [fixtureIndex, fixture] of P12_FIXTURES.entries()) for (const repeat of [1, 2] as const) {
    const modes = [...rotations[fixtureIndex % 3]]; if (repeat === 2) modes.reverse();
    for (const mode of modes) {
      const id = `${options.experimentId}-${trials.length + 1}`;
      trials.push({ id, runId: uuidFor(`p12:run:${id}`), requestId: uuidFor(`p12:request:${id}`),
        fixtureId: fixture.id, repeat, mode, groupId: `${options.experimentId}-group-${fixtureIndex * 2 + repeat}`,
        objectiveSha256: p12Sha256(fixture.objective), outputContractSha256: p12Sha256(fixture.outputContract) });
    }
  }
  return freeze({ schemaVersion: 1, experimentId: options.experimentId, model: options.model, effort: 'low',
    buildId: options.buildId, buildSha256: options.buildSha256, binarySha256: options.binarySha256,
    fixtureSourceSha256: options.fixtureSourceSha256,
    limits: { maxTasks: 2, maxAttempts: 1, maxMainTurns: 4, maxParallelWorkers: 2 }, maxSubmissions: 8,
    policy: { id: 'multi-agent-lead', version: 4, sha256: options.policySha256 },
    catalog: P12_FIXTURES.map(({id,category,split,hypothesis}) => ({id,category,split,hypothesis})), trials });
}

/** Rebuild the entire plan. An identity is trusted only if separately compared with current runner evidence. */
export function assertP12Manifest(value: unknown, expectedIdentity?: Partial<P12ManifestOptions>): asserts value is P12Manifest {
  ensure(value && typeof value === 'object' && !Array.isArray(value), 'P12_MANIFEST_INVALID');
  const manifest = value as P12Manifest;
  const options: P12ManifestOptions = { experimentId: manifest.experimentId, model: manifest.model, buildId: manifest.buildId,
    buildSha256: manifest.buildSha256, binarySha256: manifest.binarySha256, fixtureSourceSha256: manifest.fixtureSourceSha256,
    policySha256: manifest.policy?.sha256 };
  const canonicalManifest = createP12Manifest(options);
  ensure(equal(value, canonicalManifest), 'P12_MANIFEST_CHANGED');
  if (expectedIdentity !== undefined) {
    ensure(expectedIdentity && typeof expectedIdentity === 'object' && !Array.isArray(expectedIdentity)
      && Object.keys(expectedIdentity).every(key => OPTIONS.includes(key as typeof OPTIONS[number])), 'P12_INVALID_EXPECTED_IDENTITY');
    for (const key of Object.keys(expectedIdentity) as (keyof P12ManifestOptions)[])
      ensure(options[key] === expectedIdentity[key], 'P12_IDENTITY_CHANGED');
  }
}

export function p12ExecutionContract(manifest: P12Manifest, trial: P12Trial): RunExecutionContract {
  assertP12Manifest(manifest);
  ensure(manifest.trials.some(item => equal(item, trial)), 'P12_TRIAL_CHANGED');
  return { version: 2, experimentId: manifest.experimentId, trialId: trial.id, requiredMode: trial.mode,
    model: manifest.model, effort: 'low', maxSubmissions: manifest.maxSubmissions };
}
const active = new Set(['queued', 'dispatching', 'acked', 'unknown']);
const BUDGET_CODES = new Set(['SUBMISSION_LIMIT', 'MAIN_TURN_LIMIT', 'TASK_LIMIT', 'ATTEMPT_LIMIT', 'CLARIFICATION_LIMIT',
  'CONSULTATION_LIMIT', 'CONSULTATION_ATTEMPT_LIMIT', 'USER_INPUT_LIMIT']);
const PROTOCOL_CODES = new Set(['INVALID_AGENT_RESULT', 'STRATEGY_CONSTRAINT', 'NO_PROGRESS', 'TASK_CONTRACT_CHANGED',
  'CONTRACT_MISMATCH', 'STALE_REVISION', 'DEPENDENCY_MISMATCH', 'CLARIFICATION_UNRESOLVED']);
const countCommands = (snapshot: RunSnapshot): OrchestrationMeasurements['counts'] => ({
  commands: snapshot.commands.length,
  main: snapshot.commands.filter(command => command.role === 'main').length,
  worker: snapshot.commands.filter(command => command.role === 'worker' && command.kind !== 'consultation').length,
  consultation: snapshot.commands.filter(command => command.kind === 'consultation').length,
  retries: snapshot.commands.filter(command => !!command.retryOf).length,
  knownTurns: snapshot.commands.filter(command => command.turnId !== null).length,
  uncertainSubmissions: snapshot.commands.filter(command => command.turnId === null && command.submissionState !== 'not_started').length,
  neverSubmitted: snapshot.commands.filter(command => command.turnId === null && command.submissionState === 'not_started').length,
});
function unique(values: string[]): boolean { return values.every(Boolean) && new Set(values).size === values.length; }
function protocolReasons(manifest: P12Manifest, trial: P12Trial, snapshot: RunSnapshot): string[] {
  const reasons: string[] = [], add = (condition: unknown, code: string) => { if (!condition) reasons.push(code); };
  const { run, commands, tasks, artifacts } = snapshot;
  add(run.id === trial.runId, 'RUN_ID_MISMATCH');
  add(p12Sha256(run.objective) === trial.objectiveSha256, 'OBJECTIVE_MISMATCH');
  add(equal(run.executionContract, p12ExecutionContract(manifest, trial)), 'EXECUTION_CONTRACT_MISMATCH');
  add(equal(run.leadPolicy, manifest.policy), 'POLICY_MISMATCH');
  add(equal(run.limits, manifest.limits), 'LIMITS_MISMATCH');
  const records = [...commands, ...tasks, ...artifacts, ...snapshot.events, ...(snapshot.clarifications ?? []),
    ...(snapshot.userInputs ?? []), ...(snapshot.userInputResolutions ?? []), ...(snapshot.peerConsultations ?? []),
    ...(snapshot.peerReplies ?? []), ...(snapshot.peerReviews ?? [])];
  add(records.every(item => item.runId === run.id) && (!snapshot.cancellation || snapshot.cancellation.runId === run.id), 'CROSS_RUN_RECORD');
  add(unique(commands.map(item => item.id)) && unique(commands.map(item => item.clientMessageId))
    && unique(commands.flatMap(item => item.turnId === null ? [] : [item.turnId]))
    && unique(tasks.map(item => item.id)) && unique(artifacts.map(item => item.id)), 'DUPLICATE_IDENTITY');
  add(commands.every(command => command.status !== 'completed' || !!command.threadId && !!command.turnId), 'TERMINAL_BINDING_MISSING');
  const main = commands.filter(command => command.role === 'main');
  add(run.mainTurns === main.length && run.mainTurns <= manifest.limits.maxMainTurns
    && tasks.length <= manifest.limits.maxTasks && tasks.every(task => task.attempt <= manifest.limits.maxAttempts)
    && snapshot.events.filter(event => event.type === 'command.submission').length <= manifest.maxSubmissions, 'BUDGET_OVERRUN');
  add(main.every(command => command.taskId === null && command.attempt === null
    && (command.threadId === null || command.threadId === run.mainThreadId)), 'MAIN_THREAD_MISMATCH');
  add(commands.filter(command => command.role === 'worker').every(command => tasks.some(task => task.id === command.taskId)
    && (!command.threadId || command.threadId !== run.mainThreadId)), 'WORKER_IDENTITY_MISMATCH');
  if (run.strategy) {
    add((trial.mode === 'autonomous' || run.strategy.mode === trial.mode) && main.some(command => command.id === run.strategy!.commandId), 'STRATEGY_MISMATCH');
  } else if (run.status === 'completed') add(false, 'STRATEGY_MISSING');
  if (run.strategy?.mode === 'direct') add(tasks.length === 0 && artifacts.length === 0 && commands.every(command => command.role === 'main'), 'DIRECT_DELEGATION');
  if (run.status === 'completed') {
    add(typeof run.finalReport === 'string' && run.finalReport.trim().length > 0
      && typeof run.ownContribution === 'string' && run.ownContribution.trim().length > 0, 'FINAL_REPORT_MISSING');
    if (run.strategy?.mode === 'delegated') add(tasks.some(task => task.status === 'accepted')
      && tasks.every(task => task.status === 'accepted' || task.status === 'cancelled'), 'DELEGATED_ACCEPTANCE_MISSING');
    for (const task of tasks.filter(task => task.status === 'accepted')) {
      const artifact = artifacts.find(item => item.id === task.resultId);
      const command = commands.find(item => item.id === artifact?.commandId);
      add(artifact && artifact.taskId === task.id && artifact.attempt === task.attempt && artifact.taskRevision === task.revision
        && artifact.sha256 === p12Sha256(artifact.content) && command?.role === 'worker' && command.kind !== 'consultation'
        && command.status === 'completed' && command.taskId === task.id && command.attempt === task.attempt
        && command.taskRevision === task.revision && command.output === artifact.content, 'ACCEPTED_ARTIFACT_MISMATCH');
    }
    // A committed report can precede the final native response; do not pretend it is already settled.
    if (!commands.some(command => active.has(command.status)) && commands.every(command => command.status === 'completed')) {
      const lastMain = main.at(-1);
      let terminal: unknown;
      try { terminal = JSON.parse(lastMain?.output ?? 'null'); } catch { /* Recorded protocol error below. */ }
      add(lastMain && terminal && typeof terminal === 'object' && !Array.isArray(terminal)
        && (terminal as Record<string, unknown>).status === 'completed', 'MAIN_COMPLETION_MISSING');
    }
  }
  return [...new Set(reasons)];
}
const tokenKeys = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens', 'totalTokens'] as const;
function validTokens(value: OrchestrationTokenUsage | null): boolean {
  return value === null || value && equal(Object.keys(value).sort(), [...tokenKeys].sort())
    && tokenKeys.every(key => Number.isSafeInteger(value[key]) && value[key] >= 0)
    && value.cachedInputTokens <= value.inputTokens && value.reasoningOutputTokens <= value.outputTokens
    && value.totalTokens === value.inputTokens + value.outputTokens;
}
function validMeasurements(snapshot: RunSnapshot, measurements: OrchestrationMeasurements): boolean {
  if (measurements.version !== 1 || !equal(measurements.counts, countCommands(snapshot))
    || measurements.commands.length !== snapshot.commands.length || !unique(measurements.commands.map(item => item.commandId))
    || !measurements.commands.every(item => snapshot.commands.some(command => command.id === item.commandId))
    || !validTokens(measurements.usage.tokens) || !Number.isSafeInteger(measurements.usage.responseCount) || measurements.usage.responseCount < 0) return false;
  const coverage = { observed: 0, unavailable: 0, pending: 0, notStarted: 0 }, sum = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };
  let responseCount = 0, hasTokens = false;
  for (const item of measurements.commands) {
    const key = item.usageStatus === 'not_started' ? 'notStarted' : item.usageStatus;
    if (!Object.hasOwn(coverage, key) || !validTokens(item.tokens) || !Number.isSafeInteger(item.responseCount) || item.responseCount < 0
      || (item.usageStatus === 'observed' ? item.responseCount === 0 || item.tokens === null : item.responseCount !== 0 || item.tokens !== null)) return false;
    coverage[key]++; responseCount += item.responseCount;
    if (item.tokens) { hasTokens = true; for (const key of tokenKeys) sum[key] += item.tokens[key]; }
  }
  return equal(coverage, measurements.usage.coverage) && responseCount === measurements.usage.responseCount
    && equal(hasTokens ? sum : null, measurements.usage.tokens);
}
function ledgerSpan(snapshot: RunSnapshot): number | null {
  const submissions = snapshot.events.filter(event => event.type === 'command.submission');
  if (!submissions.length || snapshot.commands.some(command => active.has(command.status))) return null;
  const starts: number[] = [], ends: number[] = [];
  for (const event of submissions) {
    const finish = snapshot.events.find(item => item.type === 'command.finished' && item.payload.commandId === event.payload.commandId);
    if (!finish || !Number.isSafeInteger(event.createdAt) || !Number.isSafeInteger(finish.createdAt)
      || event.createdAt < 0 || finish.createdAt < event.createdAt) return null;
    starts.push(event.createdAt); ends.push(finish.createdAt);
  }
  return Math.max(...ends) - Math.min(...starts);
}

/** Quality grading is independent of protocol/profile validity. Missing usage never becomes zero. */
export function evaluateP12Trial(manifest: P12Manifest, trial: P12Trial, snapshot: RunSnapshot | null,
  measurements: OrchestrationMeasurements | null, profileValid: boolean): P12TrialResult {
  p12ExecutionContract(manifest, trial);
  const grade = snapshot?.run.finalReport === null || !snapshot ? null : gradeP12Report(trial.fixtureId, snapshot.run.finalReport);
  const protocol = snapshot ? protocolReasons(manifest, trial, snapshot) : [];
  const measurementsValid = !snapshot || measurements === null || validMeasurements(snapshot, measurements);
  const reasons = [...protocol, ...(!profileValid ? ['PROFILE_UNCONFIRMED'] : []), ...(!measurementsValid ? ['MEASUREMENTS_MISMATCH'] : [])];
  const codes = snapshot ? [snapshot.run.blockedReason, ...snapshot.commands.map(command => command.errorCode)].filter((value): value is string => !!value) : [];
  const protocolValid = !!snapshot && protocol.length === 0 && !codes.some(code => PROTOCOL_CODES.has(code));
  const completed = snapshot?.run.status === 'completed' && snapshot.commands.length > 0
    && snapshot.commands.every(command => command.status === 'completed');
  let classification: P12Classification;
  if (!snapshot) classification = 'not_started';
  else if (protocol.length) classification = 'protocol_failure';
  else if (snapshot.commands.some(command => ['dispatching', 'acked', 'unknown'].includes(command.status))) classification = 'unresolved';
  else if (codes.some(code => BUDGET_CODES.has(code))) classification = 'budget_exhausted';
  else if (codes.some(code => PROTOCOL_CODES.has(code))) classification = 'protocol_failure';
  else if (snapshot.commands.some(command => command.status === 'failed') || snapshot.run.status === 'cancelled') classification = 'infrastructure_failure';
  else if (completed) classification = !profileValid || !measurementsValid ? 'infrastructure_failure' : grade?.passed ? 'completed_correct' : 'completed_incorrect';
  else if (!snapshot.commands.length || snapshot.commands.every(command => command.status === 'queued')) classification = 'not_started';
  else if (snapshot.run.status === 'blocked') classification = 'protocol_failure';
  else classification = 'unresolved';
  for (const code of codes) if (!reasons.includes(code)) reasons.push(code);
  const metrics = measurementsValid ? measurements : null;
  return { trialId: trial.id, runId: trial.runId, fixtureId: trial.fixtureId, repeat: trial.repeat, mode: trial.mode, groupId: trial.groupId,
    chosenMode: snapshot?.run.strategy?.mode ?? null, strategyReason: snapshot?.run.strategy?.reason ?? null,
    ownWork: snapshot?.run.strategy?.ownWork ?? null, acceptance: snapshot?.run.strategy?.acceptance ?? null,
    classification, correctness: grade === null ? 'not_evaluated' : grade.passed ? 'correct' : 'incorrect',
    eligible: protocolValid && !!snapshot?.run.strategy && profileValid && measurementsValid,
    profileValid, protocolValid,
    reasons, gradeErrors: grade?.errors.slice() ?? [], counts: snapshot ? countCommands(snapshot) : null,
    tokens: metrics?.usage.tokens ? { ...metrics.usage.tokens } : null, responseCount: metrics?.usage.responseCount ?? null,
    coverage: metrics ? { ...metrics.usage.coverage } : null, ledgerElapsedMs: snapshot ? ledgerSpan(snapshot) : null };
}

const cell = (value: unknown): string => String(value).replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');
function resultCell(result: P12TrialResult): string {
  const commands = result.counts ? `${result.counts.commands} (主${result.counts.main}/任务${result.counts.worker}/咨询${result.counts.consultation})` : '未记录';
  const tokens = result.tokens ? `${result.tokens.totalTokens}` : '未提供';
  const coverage = result.coverage ? `${result.coverage.observed}/${result.coverage.unavailable}/${result.coverage.pending}/${result.coverage.notStarted}` : '未提供';
  return `${cell(result.correctness)}；${cell(result.classification)}；条件${result.eligible ? '有效' : '未确认/不符'}；命令 ${commands}；token ${tokens}；覆盖 ${coverage}`;
}

export interface P12Comparison {
  groupId: string; fixtureId: string; split: 'development' | 'holdout';
  chosenMode: 'direct' | 'delegated' | null;
  comparisons: { baseline: 'direct' | 'delegated'; quality: 'equal_correct' | 'equal_incorrect' | 'autonomous_better' | 'autonomous_worse' | 'not_comparable'; recordedTokenDelta: number | null; ledgerSpanDeltaMs: number | null }[];
}
/** Outcome comparisons are descriptive paired observations, not strategy accuracy or causal effects. */
export function compareP12Strategies(manifest: P12Manifest, results: readonly P12TrialResult[]): P12Comparison[] {
  const all = completeP12Results(manifest, results);
  return [...new Set(manifest.trials.map(t => t.groupId))].map(groupId => {
    const rows = all.filter(r => r.groupId === groupId), auto = rows.find(r => r.mode === 'autonomous')!;
    const fixture = P12_FIXTURES.find(f => f.id === auto.fixtureId)!;
    return { groupId, fixtureId: fixture.id, split: fixture.split, chosenMode: auto.chosenMode,
      comparisons: (['direct','delegated'] as const).map(baseline => {
        const base = rows.find(r => r.mode === baseline)!;
        const valid = auto.eligible && base.eligible && /^completed_/.test(auto.classification) && /^completed_/.test(base.classification);
        const quality = !valid ? 'not_comparable' : auto.correctness === base.correctness ? (auto.correctness === 'correct' ? 'equal_correct' : 'equal_incorrect')
          : auto.correctness === 'correct' ? 'autonomous_better' : 'autonomous_worse';
        return { baseline, quality,
          recordedTokenDelta: valid && auto.tokens && base.tokens && [auto,base].every(r => r.coverage && r.coverage.unavailable === 0 && r.coverage.pending === 0 && r.coverage.notStarted === 0 && r.coverage.observed === r.counts?.commands) ? auto.tokens.totalTokens - base.tokens.totalTokens : null,
          ledgerSpanDeltaMs: valid && auto.ledgerElapsedMs !== null && base.ledgerElapsedMs !== null ? auto.ledgerElapsedMs - base.ledgerElapsedMs : null };
      }) };
  });
}
export function completeP12Results(manifest: P12Manifest, results: readonly P12TrialResult[]): P12TrialResult[] {
  assertP12Manifest(manifest);
  const byId = new Map<string, P12TrialResult>();
  for (const result of results) {
    const trial = manifest.trials.find(t => t.id === result.trialId);
    ensure(trial && result.runId === trial.runId && result.fixtureId === trial.fixtureId && result.repeat === trial.repeat
      && result.mode === trial.mode && result.groupId === trial.groupId && !byId.has(result.trialId), 'P12_REPORT_RESULT_MISMATCH');
    byId.set(result.trialId, result);
  }
  return manifest.trials.map(t => byId.get(t.id) ?? evaluateP12Trial(manifest, t, null, null, false));
}
/** All 36 planned outcomes remain visible, including failures and absent rows. */
export function renderP12Report(manifest: P12Manifest, results: readonly P12TrialResult[]): string {
  const all = completeP12Results(manifest, results);
  const lines = [`# P12 三策略评测：${cell(manifest.experimentId)}`, '',
    `模型：${cell(manifest.model)}；effort：low；构建：${cell(manifest.buildId)}。`,
    '6 类固定任务 × 2 次重复 × 3 种策略，共 36 个样本；所有未开始、失败、未知及超限结果保留。',
    'autonomous 组不强制选择策略；chosenMode/理由来自实际 plan_run。假设不是最优策略标签，不计算未经标注的决策准确率。',
    '四题为 development、两题为预声明 holdout；本轮冻结后不调策略，不按真实结果改答案或重跑筛选。',
    '', '| 任务 / 重复 / 集合 | 计划顺序 | direct | delegated | autonomous / 实际选择 |', '| --- | --- | --- | --- | --- |'];
  for (const groupId of [...new Set(manifest.trials.map(t => t.groupId))]) {
    const rows = all.filter(r => r.groupId === groupId), f = P12_FIXTURES.find(f => f.id === rows[0].fixtureId)!;
    const find = (mode: P12Mode) => rows.find(r => r.mode === mode)!;
    lines.push(`| ${cell(f.id)} / ${rows[0].repeat} / ${f.split} | ${rows.map(r => r.mode).join(' → ')} | ${resultCell(find('direct'))} | ${resultCell(find('delegated'))} | ${resultCell(find('autonomous'))} / ${find('autonomous').chosenMode ?? '未选择'} |`);
  }
  lines.push('', '| 样本 | 实际策略 | 选择理由 | 主 Agent 保留工作 | 原因 / 评分错误 | 账本跨度 ms | runner ms |', '| --- | --- | --- | --- | --- | --- | --- |');
  for (const r of all) lines.push(`| ${cell(r.trialId)} | ${r.chosenMode ?? '未选择'} | ${cell(r.strategyReason ?? '未记录')} | ${cell(r.ownWork ?? '未记录')} | ${cell([...r.reasons,...r.gradeErrors].join('; ') || '—')} | ${r.ledgerElapsedMs ?? '未提供'} | ${r.elapsedMs ?? '未提供'} |`);
  lines.push('', '| 自主组配对 | 基线 | 正确性比较 | 已记录 token 差额（自主−基线） | 账本跨度差额 ms |', '| --- | --- | --- | --- | --- |');
  for (const g of compareP12Strategies(manifest, all)) for (const c of g.comparisons) lines.push(`| ${cell(g.groupId)} | ${c.baseline} | ${c.quality} | ${c.recordedTokenDelta ?? '未提供'} | ${c.ledgerSpanDeltaMs ?? '未提供'} |`);
  lines.push('', '覆盖数依次为：已取得响应记录 / 暂未取得 / 待记录 / 尚未提交的命令数。',
    '缺失用量为 null，不是零。token 为去重的已记录响应，非完整计费或金额；缓存输入属于输入，推理输出属于输出。',
    '账本跨度包含等待及恢复，非模型计算时间。相同上限不等于相同计算量；固定顺序平衡位置但不是随机化。',
    '小样本不证明通用质量、决策最优性或成本优势；holdout 是本轮预声明不调参集合，不是外部盲测。',
    '', `build SHA-256: ${manifest.buildSha256}`, `binary SHA-256: ${manifest.binarySha256}`, `fixture source SHA-256: ${manifest.fixtureSourceSha256}`, `policy SHA-256: ${manifest.policy.sha256}`, '');
  return lines.join('\n');
}
