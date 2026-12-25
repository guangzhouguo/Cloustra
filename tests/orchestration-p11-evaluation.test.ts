import { describe, expect, it } from 'vitest';
import type { CommandRecord, RunSnapshot } from '../src/server/orchestration/types.js';
import type { OrchestrationMeasurements } from '../src/shared/orchestration.js';
import { projectExecutionMeasurements } from '../src/server/orchestration/execution-measurements.js';
import { P11_FIXTURES, expectedP11Answer } from '../scripts/orchestration-p11-fixtures.ts';
import { assertP11Manifest, createP11Manifest, evaluateP11Trial, p11ExecutionContract, p11Sha256, renderP11Report,
  type P11ManifestOptions, type P11Trial } from '../scripts/orchestration-p11-evaluation.ts';

const options: P11ManifestOptions = { experimentId: 'b9386560-10fe-4788-b41b-10e51f8ed7bb', model: 'gpt-6.1-sol',
  buildId: 'development-20261021T120000Z', buildSha256: 'a'.repeat(64), binarySha256: 'b'.repeat(64),
  fixtureSourceSha256: 'c'.repeat(64), policySha256: 'd'.repeat(64) };
const manifest = createP11Manifest(options);
function snapshotFor(trial: P11Trial = manifest.trials[0]): RunSnapshot {
  const fixture = P11_FIXTURES.find(item => item.id === trial.fixtureId)!;
  const commands: CommandRecord[] = [];
  const command = (role: 'main' | 'worker'): CommandRecord => {
    const index = commands.length + 1;
    const result: CommandRecord = { id: `${trial.id}-command-${index}`, runId: trial.runId, dedupeKey: `command-${index}`, role,
      taskId: role === 'worker' ? `${trial.id}-task` : null, attempt: role === 'worker' ? 1 : null, input: 'frozen input',
      status: 'completed', clientMessageId: `${trial.id}-client-${index}`,
      threadId: role === 'main' ? `${trial.id}-main-thread` : `${trial.id}-worker-thread`, turnId: `${trial.id}-turn-${index}`,
      output: role === 'main' ? JSON.stringify({ status: 'completed', summary: 'done' }) : JSON.stringify({ answer: 'fixture answer' }),
      errorCode: null, epoch: 1, createdAt: index * 100, taskRevision: role === 'worker' ? 1 : null,
      dependencyBindings: [], submissionState: 'may_have_started' };
    commands.push(result); return result;
  };
  const firstMain = command('main');
  const snapshot: RunSnapshot = {
    run: { id: trial.runId, objective: fixture.objective, status: 'completed', limits: { ...manifest.limits },
      mainThreadId: firstMain.threadId, mainTurns: trial.mode === 'direct' ? 1 : 2,
      finalReport: JSON.stringify(expectedP11Answer(trial.fixtureId)), ownContribution: 'Independent check of the complete result.',
      blockedReason: null, leadPolicy: { ...manifest.policy }, executionContract: p11ExecutionContract(manifest, trial),
      strategy: { mode: trial.mode, reason: 'frozen comparison', acceptance: 'exact contract', ownWork: 'independent verification', commandId: firstMain.id, createdAt: 10 },
      createdAt: 0, updatedAt: 500 },
    commands, tasks: [], artifacts: [], events: [],
  };
  if (trial.mode === 'delegated') {
    firstMain.output = JSON.stringify({ status: 'waiting', summary: 'delegated' });
    const worker = command('worker'); command('main');
    const resultId = `${trial.id}-artifact`;
    snapshot.tasks.push({ id: worker.taskId!, runId: trial.runId, taskKey: 'analysis', capability: 'analysis', instruction: 'Check facts',
      acceptance: 'Exact facts', status: 'accepted', attempt: 1, feedback: null, resultId, revision: 1, dependsOnTaskIds: [] });
    snapshot.artifacts.push({ id: resultId, runId: trial.runId, taskId: worker.taskId!, attempt: 1, commandId: worker.id,
      content: worker.output!, sha256: p11Sha256(worker.output!), createdAt: 250, taskRevision: 1, dependencyBindings: [] });
  }
  for (const item of commands) for (const [type, offset] of [['command.submission', 10], ['command.finished', 50]] as const) {
    const sequence = snapshot.events.length + 1;
    snapshot.events.push({ sequence, runId: trial.runId, key: `event-${sequence}`, type, payload: { commandId: item.id }, handled: true, createdAt: item.createdAt + offset });
  }
  return snapshot;
}
const metricsFor = (snapshot: RunSnapshot): OrchestrationMeasurements => projectExecutionMeasurements(snapshot, []);
const evaluate = (snapshot: RunSnapshot, trial = manifest.trials[0], profileValid = true) => evaluateP11Trial(manifest, trial, snapshot, metricsFor(snapshot), profileValid);

describe('frozen P11 manifest', () => {
  it('freezes twelve deterministic trials in six matched, counterbalanced pairs', () => {
    expect(createP11Manifest(options)).toEqual(manifest);
    expect(manifest.trials).toHaveLength(12);
    expect(Object.isFrozen(manifest)).toBe(true);
    expect(Object.isFrozen(manifest.limits)).toBe(true);
    expect(Object.isFrozen(manifest.trials)).toBe(true);
    expect(Object.isFrozen(manifest.trials[0])).toBe(true);
    const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
    expect(new Set(manifest.trials.flatMap(trial => [trial.runId, trial.requestId])).size).toBe(24);
    for (const [index, fixture] of P11_FIXTURES.entries()) {
      const trials = manifest.trials.slice(index * 4, index * 4 + 4);
      expect(trials.map(trial => trial.mode)).toEqual(['direct', 'delegated', 'delegated', 'direct']);
      expect(trials.map(trial => trial.repeat)).toEqual([1, 1, 2, 2]);
      expect(trials.every(trial => trial.fixtureId === fixture.id && trial.objectiveSha256 === p11Sha256(fixture.objective)
        && trial.outputContractSha256 === p11Sha256(fixture.outputContract))).toBe(true);
      expect(trials[0].pairId).toBe(trials[1].pairId); expect(trials[2].pairId).toBe(trials[3].pairId);
      expect(trials[0].pairId).not.toBe(trials[2].pairId);
    }
    for (const [index, trial] of manifest.trials.entries()) {
      expect(trial.id).toBe(`${options.experimentId}-${index + 1}`); expect(trial.id.length).toBeLessThan(80);
      expect(trial.runId).toMatch(uuid); expect(trial.requestId).toMatch(uuid);
    }
  });
  it('hashes raw UTF-8 and does not normalize an objective', () => {
    expect(p11Sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(p11Sha256('é')).not.toBe(p11Sha256('e\u0301'));
    expect(p11Sha256('abc')).not.toBe(p11Sha256('"abc"'));
  });
  it('accepts a JSON round trip and reordered keys with the current identity', () => {
    const copy = JSON.parse(JSON.stringify(manifest));
    expect(() => assertP11Manifest(copy, options)).not.toThrow();
    expect(() => assertP11Manifest(Object.fromEntries(Object.entries(copy).reverse()), { buildSha256: options.buildSha256 })).not.toThrow();
  });
  it.each([
    ['mode', (value: any) => { value.trials[0].mode = 'delegated'; }],
    ['trial order', (value: any) => { value.trials.reverse(); }],
    ['objective hash', (value: any) => { value.trials[0].objectiveSha256 = '0'.repeat(64); }],
    ['output contract hash', (value: any) => { value.trials[0].outputContractSha256 = '0'.repeat(64); }],
    ['run ID', (value: any) => { value.trials[0].runId = value.trials[1].runId; }],
    ['request ID', (value: any) => { value.trials[0].requestId = value.trials[1].requestId; }],
    ['effort', (value: any) => { value.effort = 'high'; }],
    ['main budget', (value: any) => { value.limits.maxMainTurns = 5; }],
    ['submission budget', (value: any) => { value.maxSubmissions = 9; }],
    ['policy version', (value: any) => { value.policy.version = 3; }],
    ['fixture removal', (value: any) => { value.trials.pop(); }],
    ['unknown option', (value: any) => { value.extra = true; }],
  ])('rejects changed %s', (_label, mutate) => {
    const changed = structuredClone(manifest); mutate(changed);
    expect(() => assertP11Manifest(changed)).toThrow();
  });
  it.each(['model', 'buildId', 'buildSha256', 'binarySha256', 'fixtureSourceSha256', 'policySha256'] as const)('binds externally checked %s', key => {
    const changed = { ...options, [key]: key.endsWith('Sha256') ? 'e'.repeat(64) : 'changed' };
    expect(() => assertP11Manifest(createP11Manifest(changed), options)).toThrow('P11_IDENTITY_CHANGED');
  });
  it.each([
    { experimentId: 'x'.repeat(41) }, { experimentId: 'a/b' }, { model: 'x\ny' }, { buildId: 'bad/path' },
    { binarySha256: 'a'.repeat(63) }, { fixtureSourceSha256: 'g'.repeat(64) }, { extra: true },
  ])('rejects invalid creation options %j', change => {
    expect(() => createP11Manifest({ ...options, ...change } as P11ManifestOptions)).toThrow();
  });
  it('rejects an altered trial and includes every immutable execution field', () => {
    const trial = manifest.trials[0];
    expect(p11ExecutionContract(manifest, trial)).toEqual({ version: 1, experimentId: manifest.experimentId, trialId: trial.id,
      requiredMode: 'direct', model: manifest.model, effort: 'low', maxSubmissions: 8 });
    expect(() => p11ExecutionContract(manifest, { ...trial, mode: 'delegated' })).toThrow('P11_TRIAL_CHANGED');
  });
});

describe('independent P11 outcome classification', () => {
  it.each(manifest.trials)('grades the frozen $fixtureId / $repeat / $mode without modifying inputs', trial => {
    const snapshot = snapshotFor(trial), metrics = metricsFor(snapshot), before = JSON.stringify([manifest, trial, snapshot, metrics]);
    const result = evaluateP11Trial(manifest, trial, snapshot, metrics, true);
    expect(result).toMatchObject({ classification: 'completed_correct', correctness: 'correct', eligible: true, protocolValid: true,
      tokens: null, responseCount: 0, coverage: { unavailable: snapshot.commands.length, observed: 0, pending: 0, notStarted: 0 },
      ledgerElapsedMs: trial.mode === 'direct' ? 40 : 240 });
    expect(JSON.stringify([manifest, trial, snapshot, metrics])).toBe(before);
  });
  it('keeps incorrect answers distinct from execution failures', () => {
    const snapshot = snapshotFor(); snapshot.run.finalReport = '{}';
    expect(evaluate(snapshot)).toMatchObject({ classification: 'completed_incorrect', correctness: 'incorrect', eligible: true });
    expect(evaluate(snapshot).gradeErrors.length).toBeGreaterThan(0);
  });
  it('retains correct answers when native profile evidence is invalid', () => {
    const result = evaluate(snapshotFor(), undefined, false);
    expect(result).toMatchObject({ classification: 'infrastructure_failure', correctness: 'correct', eligible: false, protocolValid: true });
    expect(result.reasons).toContain('PROFILE_UNCONFIRMED');
  });
  it.each([
    ['contract absent', (s: RunSnapshot) => { delete s.run.executionContract; }, 'EXECUTION_CONTRACT_MISMATCH'],
    ['contract model', (s: RunSnapshot) => { s.run.executionContract!.model = 'another'; }, 'EXECUTION_CONTRACT_MISMATCH'],
    ['contract effort', (s: RunSnapshot) => { (s.run.executionContract as any).effort = 'high'; }, 'EXECUTION_CONTRACT_MISMATCH'],
    ['contract submissions', (s: RunSnapshot) => { s.run.executionContract!.maxSubmissions = 9; }, 'EXECUTION_CONTRACT_MISMATCH'],
    ['contract trial', (s: RunSnapshot) => { s.run.executionContract!.trialId = 'other'; }, 'EXECUTION_CONTRACT_MISMATCH'],
    ['policy', (s: RunSnapshot) => { s.run.leadPolicy!.sha256 = 'e'.repeat(64); }, 'POLICY_MISMATCH'],
    ['objective', (s: RunSnapshot) => { s.run.objective += '\n'; }, 'OBJECTIVE_MISMATCH'],
    ['limits', (s: RunSnapshot) => { s.run.limits.maxTasks = 3; }, 'LIMITS_MISMATCH'],
    ['strategy', (s: RunSnapshot) => { s.run.strategy!.mode = 'delegated'; }, 'STRATEGY_MISMATCH'],
    ['strategy origin', (s: RunSnapshot) => { s.run.strategy!.commandId = 'not-a-main'; }, 'STRATEGY_MISMATCH'],
    ['strategy missing', (s: RunSnapshot) => { delete s.run.strategy; }, 'STRATEGY_MISSING'],
    ['main thread', (s: RunSnapshot) => { s.run.mainThreadId = 'another-thread'; }, 'MAIN_THREAD_MISMATCH'],
    ['missing native turn', (s: RunSnapshot) => { s.commands[0].turnId = null; }, 'TERMINAL_BINDING_MISSING'],
    ['missing native thread', (s: RunSnapshot) => { s.commands[0].threadId = null; }, 'TERMINAL_BINDING_MISSING'],
    ['cross-run event', (s: RunSnapshot) => { s.events[0].runId = 'another-run'; }, 'CROSS_RUN_RECORD'],
    ['main turn count', (s: RunSnapshot) => { s.run.mainTurns = 0; }, 'BUDGET_OVERRUN'],
    ['missing own work', (s: RunSnapshot) => { s.run.ownContribution = ''; }, 'FINAL_REPORT_MISSING'],
    ['main did not complete', (s: RunSnapshot) => { s.commands[0].output = '{"status":"waiting"}'; }, 'MAIN_COMPLETION_MISSING'],
  ] as const)('rejects %s but keeps correctness independently', (_label, mutate, reason) => {
    const snapshot = snapshotFor(); mutate(snapshot);
    const result = evaluate(snapshot);
    expect(result).toMatchObject({ classification: 'protocol_failure', correctness: 'correct', eligible: false });
    expect(result.reasons).toContain(reason);
  });
  it.each(['turnId', 'clientMessageId', 'id'] as const)('rejects duplicate %s', key => {
    const trial = manifest.trials[1], snapshot = snapshotFor(trial);
    snapshot.commands[1][key] = snapshot.commands[0][key]!;
    expect(evaluate(snapshot, trial).reasons).toContain('DUPLICATE_IDENTITY');
  });
  it('rejects direct mode delegation and worker reuse of the main thread', () => {
    const delegated = snapshotFor(manifest.trials[1]);
    const direct = snapshotFor(); direct.tasks = delegated.tasks; direct.commands.push(delegated.commands[1]);
    expect(evaluate(direct).reasons).toContain('DIRECT_DELEGATION');
    delegated.commands[1].threadId = delegated.run.mainThreadId;
    expect(evaluate(delegated, manifest.trials[1]).reasons).toContain('WORKER_IDENTITY_MISMATCH');
  });
  it.each([
    ['missing accepted result', (s: RunSnapshot) => { s.tasks[0].resultId = 'missing'; }],
    ['changed artifact', (s: RunSnapshot) => { s.artifacts[0].content += 'changed'; }],
    ['wrong attempt', (s: RunSnapshot) => { s.artifacts[0].attempt = 2; }],
    ['wrong command binding', (s: RunSnapshot) => { s.artifacts[0].commandId = s.commands[0].id; }],
  ])('rejects %s', (_label, mutate) => {
    const trial = manifest.trials[1], snapshot = snapshotFor(trial); mutate(snapshot);
    expect(evaluate(snapshot, trial).reasons).toContain('ACCEPTED_ARTIFACT_MISMATCH');
  });
  it('retains a committed correct report while its last native command is unknown', () => {
    const snapshot = snapshotFor(); snapshot.commands[0].status = 'unknown'; snapshot.commands[0].output = null;
    snapshot.commands[0].turnId = null; snapshot.commands[0].errorCode = 'RPC_CLOSED';
    snapshot.events = snapshot.events.filter(event => event.type !== 'command.finished');
    expect(evaluate(snapshot, undefined, false)).toMatchObject({ classification: 'unresolved', correctness: 'correct', ledgerElapsedMs: null });
  });
  it.each(['SUBMISSION_LIMIT', 'MAIN_TURN_LIMIT', 'ATTEMPT_LIMIT'])('retains %s as budget exhaustion, not wrong-answer failure', code => {
    const snapshot = snapshotFor(); snapshot.run.status = 'blocked'; snapshot.run.blockedReason = code;
    snapshot.run.finalReport = null; snapshot.commands[0].status = 'failed'; snapshot.commands[0].errorCode = code;
    expect(evaluate(snapshot)).toMatchObject({ classification: 'budget_exhausted', correctness: 'not_evaluated' });
  });
  it('distinguishes a breached budget from exhaustion at the configured bound', () => {
    const snapshot = snapshotFor();
    for (let i = 0; i < 8; i++) snapshot.events.push({ ...snapshot.events[0], sequence: i + 3, key: `extra-${i}` });
    const result = evaluate(snapshot);
    expect(result.classification).toBe('protocol_failure'); expect(result.reasons).toContain('BUDGET_OVERRUN');
  });
  it.each([
    ['INVALID_AGENT_RESULT', 'protocol_failure'], ['NO_PROGRESS', 'protocol_failure'], ['RPC_CLOSED', 'infrastructure_failure'], ['TURN_INTERRUPTED', 'infrastructure_failure'],
  ] as const)('classifies confirmed failure %s without erasing the report', (code, classification) => {
    const snapshot = snapshotFor(); snapshot.commands[0].status = 'failed'; snapshot.commands[0].errorCode = code;
    expect(evaluate(snapshot)).toMatchObject({ classification, correctness: 'correct' });
    if (classification === 'protocol_failure') expect(evaluate(snapshot)).toMatchObject({ protocolValid: false, eligible: false });
  });
  it('preserves absent and created-but-never-started trials', () => {
    expect(evaluateP11Trial(manifest, manifest.trials[0], null, null, false)).toMatchObject({ classification: 'not_started', correctness: 'not_evaluated', counts: null, tokens: null, responseCount: null });
    const snapshot = snapshotFor(); snapshot.commands = []; snapshot.events = []; snapshot.run.mainTurns = 0;
    snapshot.run.status = 'running'; snapshot.run.finalReport = null; delete snapshot.run.strategy;
    expect(evaluate(snapshot, undefined, false).classification).toBe('not_started');
  });
  it('does not mistake a settled waiting run for success', () => {
    const snapshot = snapshotFor(); snapshot.run.status = 'running'; snapshot.run.finalReport = null;
    snapshot.commands[0].output = '{"status":"waiting","summary":"not done"}';
    expect(evaluate(snapshot).classification).toBe('unresolved');
  });
});

describe('partial usage and complete reports', () => {
  it('retains partial observed tokens, missing coverage, and independent local time', () => {
    const trial = manifest.trials[1], snapshot = snapshotFor(trial), metrics = metricsFor(snapshot);
    const tokens = { inputTokens: 100, cachedInputTokens: 30, outputTokens: 20, reasoningOutputTokens: 5, totalTokens: 120 };
    metrics.commands[0].tokens = { ...tokens }; metrics.commands[0].responseCount = 1; metrics.commands[0].usageStatus = 'observed';
    metrics.usage.tokens = { ...tokens }; metrics.usage.responseCount = 1; metrics.usage.coverage = { observed: 1, unavailable: 2, pending: 0, notStarted: 0 };
    const result = evaluateP11Trial(manifest, trial, snapshot, metrics, true);
    expect(result).toMatchObject({ classification: 'completed_correct', tokens, coverage: metrics.usage.coverage, ledgerElapsedMs: 240 });
    result.tokens!.totalTokens = 999; result.coverage!.observed = 999;
    expect(metrics.usage.tokens.totalTokens).toBe(120); expect(metrics.usage.coverage.observed).toBe(1);
  });
  it.each([
    ['counts', (m: OrchestrationMeasurements) => { m.counts.commands++; }],
    ['missing command', (m: OrchestrationMeasurements) => { m.commands = []; }],
    ['foreign command', (m: OrchestrationMeasurements) => { m.commands[0].commandId = 'foreign'; }],
    ['coverage', (m: OrchestrationMeasurements) => { m.usage.coverage.observed = 1; }],
    ['observed without responses', (m: OrchestrationMeasurements) => { m.commands[0].usageStatus = 'observed'; m.usage.coverage = { observed: 1, unavailable: 0, pending: 0, notStarted: 0 }; }],
    ['observed without counts', (m: OrchestrationMeasurements) => { m.commands[0].usageStatus = 'observed'; m.commands[0].responseCount = 1; m.usage.responseCount = 1; m.usage.coverage = { observed: 1, unavailable: 0, pending: 0, notStarted: 0 }; }],
    ['missing as zero', (m: OrchestrationMeasurements) => { m.usage.tokens = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 }; }],
  ])('rejects inconsistent measurement %s without changing answer correctness', (_label, mutate) => {
    const snapshot = snapshotFor(), metrics = metricsFor(snapshot); mutate(metrics);
    const result = evaluateP11Trial(manifest, manifest.trials[0], snapshot, metrics, true);
    expect(result).toMatchObject({ classification: 'infrastructure_failure', correctness: 'correct', eligible: false, tokens: null, coverage: null });
    expect(result.reasons).toContain('MEASUREMENTS_MISMATCH');
  });
  it('does not require optional token availability for an otherwise valid execution', () => {
    const snapshot = snapshotFor();
    expect(evaluateP11Trial(manifest, manifest.trials[0], snapshot, null, true)).toMatchObject({ classification: 'completed_correct', tokens: null, coverage: null, responseCount: null });
  });
  it('renders every pair and trial, including absent and failed observations', () => {
    const good = evaluate(snapshotFor());
    const failedSnapshot = snapshotFor(manifest.trials[1]); failedSnapshot.run.finalReport = '{}';
    const failed = evaluate(failedSnapshot, manifest.trials[1], false);
    const report = renderP11Report(manifest, [good, failed]);
    for (const trial of manifest.trials) expect(report).toContain(`| ${trial.id} |`);
    for (const fixture of P11_FIXTURES) expect(report).toContain(`| ${fixture.id} / 1 |`);
    expect(report.match(/not_started/g)).toHaveLength(10);
    expect(report).toContain('incorrect；infrastructure_failure');
    expect(report).toContain('token 未提供'); expect(report).toContain('覆盖 0/1/0/0');
    expect(report).toContain('不提供统计显著性'); expect(report).toContain('不是已计费用量');
  });
  it('rejects duplicate or relabeled results instead of silently dropping them', () => {
    const result = evaluate(snapshotFor());
    expect(() => renderP11Report(manifest, [result, result])).toThrow('P11_REPORT_RESULT_MISMATCH');
    expect(() => renderP11Report(manifest, [{ ...result, mode: 'delegated' }])).toThrow('P11_REPORT_RESULT_MISMATCH');
    expect(() => renderP11Report(manifest, [{ ...result, trialId: 'foreign' }])).toThrow('P11_REPORT_RESULT_MISMATCH');
  });
});
