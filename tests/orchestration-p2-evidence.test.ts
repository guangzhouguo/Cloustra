import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MAX_P2_LIFECYCLE, P2_OBJECTIVE, checkP2Evidence, correctedMetrics, emptyP2Evidence, mergeP2Evidence, parallelWorkerLimit, parseP2Evidence, withCheckpoint, withLifecycle, type P2Lifecycle } from '../scripts/orchestration-p2-fixture.ts';
import type { ArtifactRecord, CommandRecord, DependencyBinding, EventRecord, RunSnapshot, TaskRecord } from '../src/server/orchestration/types.ts';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const report = '更正后的合计与逐批利润：\n```json\n{"revenue":400,"cost":270,"profit":130,"marginPct":32.5,"batchProfits":[50,50,30]}\n```';
function fixture() {
  const task = (key: string, revision: number, dependencies: string[] = []): TaskRecord => ({
    id: `task-${key}`, runId: 'run', taskKey: key, capability: key === 'audit' ? 'verification' : 'analysis',
    instruction: key === 'decision' ? '采用B更正成本，成本270、利润130、利润率32.5。' : 'synthetic instruction', acceptance: '逐项说明公式与核对结果',
    status: 'accepted', attempt: 1, feedback: null, resultId: `artifact-${key}`, revision, dependsOnTaskIds: dependencies,
  });
  const tasks = [task('base', 1), task('audit', 1), task('decision', 2, ['task-base', 'task-audit'])];
  const artifact = (key: string, revision: number, bindings: DependencyBinding[] = []): ArtifactRecord => ({
    id: `artifact-${key}`, runId: 'run', taskId: `task-${key}`, attempt: 1, commandId: `worker-${key}`, content: `synthetic ${key}`, sha256: sha(`synthetic ${key}`), createdAt: 100,
    taskRevision: revision, dependencyBindings: structuredClone(bindings),
  });
  const artifacts = [artifact('base', 1), artifact('audit', 1)];
  const bindings = artifacts.map((value) => ({ taskId: value.taskId, taskRevision: value.taskRevision, attempt: value.attempt, resultId: value.id, sha256: value.sha256 }));
  artifacts.push(artifact('decision', 2, bindings));
  const command = (key: string, revision: number, dependencies: DependencyBinding[] = []): CommandRecord => ({
    id: `worker-${key}`, runId: 'run', dedupeKey: `worker:${key}`, role: 'worker', taskId: `task-${key}`, attempt: 1,
    input: 'synthetic', status: 'completed', clientMessageId: `message-${key}`, threadId: `thread-${key}`, turnId: `turn-${key}`,
    output: 'synthetic', errorCode: null, epoch: 1, createdAt: 100, taskRevision: revision, dependencyBindings: structuredClone(dependencies),
  });
  const commands = [command('base', 1), command('audit', 1), command('decision', 2, bindings)];
  const event = (sequence: number, type: string, payload: Record<string, unknown>): EventRecord => ({ sequence, runId: 'run', key: `event-${sequence}`, type, payload, handled: true, createdAt: 100 + sequence });
  const events = [
    event(1, 'task.submitted', { taskId: 'task-base', resultId: 'artifact-base' }),
    event(2, 'task.submitted', { taskId: 'task-audit', resultId: 'artifact-audit' }),
    event(3, 'task.updated', { taskId: 'task-decision', previousRevision: 1, revision: 2, requestId: 'update-after-audit', reason: '审计发现B遗漏费用20，调整汇总计算口径' }),
    event(4, 'task.accepted', { taskId: 'task-base', resultId: 'artifact-base' }),
    event(5, 'task.accepted', { taskId: 'task-audit', resultId: 'artifact-audit' }),
    event(6, 'command.dispatched', { commandId: 'worker-decision' }),
  ];
  const snapshot: RunSnapshot = {
    run: { id: 'run', objective: P2_OBJECTIVE, status: 'completed', limits: { maxTasks: 4, maxAttempts: 2, maxMainTurns: 8, maxParallelWorkers: 2 }, mainThreadId: 'thread-main', mainTurns: 3,
      finalReport: report, ownContribution: '我本人重新加总了三批收入与更正后的成本，逐项核对B新增费用，再独立计算总利润与利润率并与worker证据交叉检查。', blockedReason: null, createdAt: 1, updatedAt: 200 },
    tasks, artifacts, commands, events,
  };
  let evidence = emptyP2Evidence('run');
  const lifecycle = (key: string, type: P2Lifecycle['type'], monotonicMs: number): P2Lifecycle => ({
    invocationId: 'phase-one', commandId: `worker-${key}`, role: 'worker', type,
    threadId: `thread-${key}`, turnId: `turn-${key}`, status: type === 'turn.started' ? 'inProgress' : 'completed', at: 1000 + monotonicMs, monotonicMs,
  });
  for (const entry of [lifecycle('base', 'turn.started', 10), lifecycle('audit', 'turn.started', 20), lifecycle('base', 'turn.completed', 50), lifecycle('audit', 'turn.completed', 60)]) evidence = withLifecycle(evidence, entry);
  const barrier = structuredClone(snapshot);
  barrier.tasks[0].status = 'submitted'; barrier.tasks[1].status = 'submitted'; barrier.tasks[2].status = 'queued'; barrier.tasks[2].revision = 1; barrier.tasks[2].resultId = null;
  barrier.tasks[2].instruction = '一般汇总两个前置任务，识别是否一致。';
  barrier.commands = barrier.commands.slice(0, 2); barrier.events = barrier.events.slice(0, 2);
  evidence = withCheckpoint(evidence, barrier, 'phase-one', 1100);
  return { snapshot, evidence, barrier, lifecycle };
}

describe('P2 deterministic evidence validation', () => {
  it('accepts real lifecycle overlap, a submitted barrier, committed revision, exact bindings and corrected metrics together', () => {
    const f = fixture();
    expect(checkP2Evidence(f.snapshot, f.evidence)).toEqual({ passed: true, checks: {
      runIdentity: true, evidenceComplete: true, settled: true, workerTurnOverlap: true, dependencyGateObserved: true, revisionUsed: true,
      updateCommittedAfterResults: true, acceptedBeforeDispatch: true, exactDependencyBindings: true, correctedFinalMetrics: true, mainContributionRecorded: true,
    }, workerOverlapMs: 30 });
  });
  it('does not treat overlapping process preparation or runTurn wrapper time as worker turn overlap', () => {
    const f = fixture(); f.evidence.lifecycle = [];
    expect(checkP2Evidence(f.snapshot, f.evidence).checks.workerTurnOverlap).toBe(false);
  });
  it('does not compare performance clocks from different invocations', () => {
    const f = fixture();
    for (const entry of f.evidence.lifecycle.filter((value) => value.commandId === 'worker-audit')) entry.invocationId = 'phase-two';
    expect(checkP2Evidence(f.snapshot, f.evidence).workerOverlapMs).toBe(0);
  });
  it('rejects missing, duplicate or differently bound terminal notifications', () => {
    for (const mutation of ['missing', 'duplicate', 'foreign-thread', 'foreign-turn']) {
      const f = fixture(); const terminal = f.evidence.lifecycle.find((value) => value.commandId === 'worker-base' && value.type === 'turn.completed')!;
      if (mutation === 'missing') f.evidence.lifecycle = f.evidence.lifecycle.filter((value) => value !== terminal);
      if (mutation === 'duplicate') f.evidence.lifecycle.push({ ...terminal });
      if (mutation === 'foreign-thread') terminal.threadId = 'unrelated';
      if (mutation === 'foreign-turn') terminal.turnId = 'unrelated';
      expect(checkP2Evidence(f.snapshot, f.evidence).checks.workerTurnOverlap, mutation).toBe(false);
    }
  });
  it('requires strictly positive overlap and terminal timestamps after starts', () => {
    const f = fixture(); f.evidence.lifecycle[1].monotonicMs = 50;
    expect(checkP2Evidence(f.snapshot, f.evidence).checks.workerTurnOverlap).toBe(false);
    f.evidence.lifecycle[1].monotonicMs = 100;
    expect(checkP2Evidence(f.snapshot, f.evidence).checks.workerTurnOverlap).toBe(false);
  });
  it('requires an observed submitted-but-not-accepted barrier with no downstream command', () => {
    const f = fixture(); f.evidence.checkpoints[0].tasks[0].status = 'accepted';
    expect(checkP2Evidence(f.snapshot, f.evidence).checks.dependencyGateObserved).toBe(false);
    f.evidence.checkpoints[0].tasks[0].status = 'submitted';
    f.evidence.checkpoints[0].commands.push({ id: 'early-command', role: 'worker', taskId: 'task-decision', taskRevision: 1, status: 'queued', dependencyBindings: [] });
    expect(checkP2Evidence(f.snapshot, f.evidence).checks.dependencyGateObserved).toBe(false);
  });
  it('rejects downstream dispatch before either prerequisite acceptance', () => {
    const f = fixture(); f.snapshot.events.find((event) => event.type === 'command.dispatched')!.sequence = 4;
    expect(checkP2Evidence(f.snapshot, f.evidence).checks.acceptedBeforeDispatch).toBe(false);
  });
  it('requires a committed update receipt after actual results and before downstream dispatch', () => {
    for (const mutation of ['missing-request', 'missing-reason', 'before-results', 'after-dispatch']) {
      const f = fixture(); const event = f.snapshot.events.find((value) => value.type === 'task.updated')!;
      if (mutation === 'missing-request') delete event.payload.requestId;
      if (mutation === 'missing-reason') delete event.payload.reason;
      if (mutation === 'before-results') event.sequence = 1;
      if (mutation === 'after-dispatch') event.sequence = 7;
      expect(checkP2Evidence(f.snapshot, f.evidence).checks.updateCommittedAfterResults, mutation).toBe(false);
    }
  });
  it('requires the newer revision on both the command and result artifact', () => {
    const f = fixture(); f.snapshot.commands[2].taskRevision = 1;
    expect(checkP2Evidence(f.snapshot, f.evidence).checks.revisionUsed).toBe(false);
    f.snapshot.commands[2].taskRevision = 2; f.snapshot.artifacts[2].taskRevision = 1;
    expect(checkP2Evidence(f.snapshot, f.evidence).checks.revisionUsed).toBe(false);
  });
  it('rejects revision bumps without a changed task contract', () => {
    const f = fixture(); const before = f.evidence.checkpoints[0].tasks[2];
    before.instructionHash = sha(f.snapshot.tasks[2].instruction); before.acceptanceHash = sha(f.snapshot.tasks[2].acceptance);
    expect(checkP2Evidence(f.snapshot, f.evidence).checks.revisionUsed).toBe(false);
  });
  it('requires corrected values in the revised task contract, not substring coincidences', () => {
    const f = fixture(); f.snapshot.tasks[2].instruction = 'cost2700 profit1300 margin132.5';
    expect(checkP2Evidence(f.snapshot, f.evidence).checks.revisionUsed).toBe(false);
  });
  it('checks dependency revision, attempt, result ID and hash against immutable source artifacts', () => {
    for (const mutation of ['revision', 'attempt', 'result', 'hash', 'output', 'content']) {
      const f = fixture(); const binding = f.snapshot.commands[2].dependencyBindings[0];
      if (mutation === 'revision') binding.taskRevision = 2;
      if (mutation === 'attempt') binding.attempt = 2;
      if (mutation === 'result') binding.resultId = 'old-result';
      if (mutation === 'hash') binding.sha256 = '0'.repeat(64);
      if (mutation === 'output') f.snapshot.artifacts[2].dependencyBindings = [];
      if (mutation === 'content') f.snapshot.artifacts[0].content = 'tampered';
      expect(checkP2Evidence(f.snapshot, f.evidence).checks.exactDependencyBindings, mutation).toBe(false);
    }
  });
  it('cannot pass with a completed run containing an unresolved command', () => {
    const f = fixture(); f.snapshot.commands[0].status = 'unknown';
    expect(checkP2Evidence(f.snapshot, f.evidence).passed).toBe(false);
  });
  it('returns incomplete checks instead of crashing before the main creates its tasks', () => {
    const f = fixture(); f.snapshot.tasks = []; f.snapshot.commands = []; f.snapshot.events = []; f.snapshot.artifacts = [];
    expect(checkP2Evidence(f.snapshot, emptyP2Evidence('run')).passed).toBe(false);
  });
});

describe('P2 bounded private evidence and resume', () => {
  it('merges phase-one proof into a later invocation without rewriting its clock identity', () => {
    const f = fixture(); const phaseTwo = withCheckpoint(emptyP2Evidence('run'), f.snapshot, 'phase-two', 2000);
    const merged = mergeP2Evidence([f.evidence, phaseTwo], 'run');
    expect(merged.checkpoints.map((value) => value.invocationId)).toEqual(['phase-one', 'phase-two']);
    expect(merged.lifecycle.every((value) => value.invocationId === 'phase-one')).toBe(true);
    expect(checkP2Evidence(f.snapshot, merged).passed).toBe(true);
  });
  it('validates the run identity and rejects extra raw fields when loading saved evidence', () => {
    const f = fixture();
    expect(() => parseP2Evidence(f.evidence, 'another-run')).toThrow('INVALID_P2_EVIDENCE');
    expect(() => parseP2Evidence({ ...f.evidence, rawConfig: 'not-permitted' }, 'run')).toThrow('INVALID_P2_EVIDENCE');
    f.evidence.lifecycle[0] = { ...f.evidence.lifecycle[0], input: 'not-permitted' } as typeof f.evidence.lifecycle[number];
    expect(() => parseP2Evidence(f.evidence, 'run')).toThrow('INVALID_P2_EVIDENCE');
  });
  it('marks limits as incomplete instead of silently dropping proof', () => {
    const f = fixture(); let evidence = emptyP2Evidence('run');
    for (let index = 0; index <= MAX_P2_LIFECYCLE; index++) evidence = withLifecycle(evidence, f.lifecycle('base', 'turn.started', index));
    expect(evidence.lifecycle).toHaveLength(MAX_P2_LIFECYCLE); expect(evidence.truncated).toBe(true);
    expect(checkP2Evidence(f.snapshot, evidence).checks.evidenceComplete).toBe(false);
  });
  it('bounds aggregated evidence across invocations', () => {
    const f = fixture(); const documents = Array.from({ length: 100 }, () => f.evidence);
    const combined = mergeP2Evidence(documents, 'run');
    expect(combined.lifecycle).toHaveLength(MAX_P2_LIFECYCLE); expect(combined.truncated).toBe(true);
  });
  it('copies checkpoint data rather than retaining mutable snapshot references', () => {
    const f = fixture(); const evidence = withCheckpoint(emptyP2Evidence('run'), f.snapshot, 'phase-two', 2000);
    f.snapshot.commands[2].dependencyBindings[0].resultId = 'mutated'; f.snapshot.tasks[0].status = 'failed';
    expect(evidence.checkpoints[0].tasks[0].status).toBe('accepted');
    expect(evidence.checkpoints[0].commands[2].dependencyBindings[0].resultId).toBe('artifact-base');
  });
});

describe('P2 exact metrics and parallel limit contract', () => {
  it('accepts exactly the corrected numeric object and rejects the old totals', () => {
    expect(correctedMetrics(report)).toBe(true);
    expect(correctedMetrics(report.replace('270', '250').replace('130', '150').replace('32.5', '37.5'))).toBe(false);
    expect(correctedMetrics('400 270 130 32.5 50 50 30')).toBe(false);
    expect(correctedMetrics(report + report)).toBe(false);
    expect(correctedMetrics(report.replace('400', '4000'))).toBe(false);
    expect(correctedMetrics(report.replace('[50,50,30]', '[50,70,30]'))).toBe(false);
  });
  it('defaults new runs to two and permits a hard maximum of four', () => {
    expect(parallelWorkerLimit(undefined, true)).toBe(2);
    expect(parallelWorkerLimit('4', true)).toBe(4);
    for (const raw of ['0', '5', '-1', '2e0', '2.0', '']) expect(() => parallelWorkerLimit(raw, true)).toThrow('INVALID_PARALLEL_WORKERS');
  });
  it('preserves saved limits on resume and rejects a different explicit limit', () => {
    expect(parallelWorkerLimit(undefined, false, 1)).toBe(1);
    expect(parallelWorkerLimit('2', false, 2)).toBe(2);
    expect(() => parallelWorkerLimit('4', false, 2)).toThrow('RESUME_LIMIT_CHANGE_NOT_ALLOWED');
  });
});
