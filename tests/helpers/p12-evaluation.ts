import type { CommandRecord, RunSnapshot } from '../../src/server/orchestration/types.js';
import type { OrchestrationMeasurements } from '../../src/shared/orchestration.js';
import { projectExecutionMeasurements } from '../../src/server/orchestration/execution-measurements.js';
import { P12_FIXTURES, expectedP12Answer } from '../../scripts/orchestration-p12-fixtures.ts';
import { assertP12Manifest, createP12Manifest, evaluateP12Trial, p12ExecutionContract, p12Sha256, renderP12Report,
  type P12ManifestOptions, type P12Trial } from '../../scripts/orchestration-p12-evaluation.ts';

export const options: P12ManifestOptions = { experimentId: 'b9386560-10fe-4788-b41b-10e51f8ed7bb', model: 'gpt-6.1-sol',
  buildId: 'development-20261021T120000Z', buildSha256: 'a'.repeat(64), binarySha256: 'b'.repeat(64),
  fixtureSourceSha256: 'c'.repeat(64), policySha256: 'd'.repeat(64) };
export const manifest = createP12Manifest(options);
export function snapshotFor(trial: P12Trial = manifest.trials[0], chosen: 'direct' | 'delegated' = trial.mode === 'autonomous' ? 'direct' : trial.mode): RunSnapshot {
  const fixture = P12_FIXTURES.find(item => item.id === trial.fixtureId)!;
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
      mainThreadId: firstMain.threadId, mainTurns: chosen === 'direct' ? 1 : 2,
      finalReport: JSON.stringify(expectedP12Answer(trial.fixtureId)), ownContribution: 'Independent check of the complete result.',
      blockedReason: null, leadPolicy: { ...manifest.policy }, executionContract: p12ExecutionContract(manifest, trial),
      strategy: { mode: chosen, reason: 'frozen comparison', acceptance: 'exact contract', ownWork: 'independent verification', commandId: firstMain.id, createdAt: 10 },
      createdAt: 0, updatedAt: 500 },
    commands, tasks: [], artifacts: [], events: [],
  };
  if (chosen === 'delegated') {
    firstMain.output = JSON.stringify({ status: 'waiting', summary: 'delegated' });
    const worker = command('worker'); command('main');
    const resultId = `${trial.id}-artifact`;
    snapshot.tasks.push({ id: worker.taskId!, runId: trial.runId, taskKey: 'analysis', capability: 'analysis', instruction: 'Check facts',
      acceptance: 'Exact facts', status: 'accepted', attempt: 1, feedback: null, resultId, revision: 1, dependsOnTaskIds: [] });
    snapshot.artifacts.push({ id: resultId, runId: trial.runId, taskId: worker.taskId!, attempt: 1, commandId: worker.id,
      content: worker.output!, sha256: p12Sha256(worker.output!), createdAt: 250, taskRevision: 1, dependencyBindings: [] });
  }
  for (const item of commands) for (const [type, offset] of [['command.submission', 10], ['command.finished', 50]] as const) {
    const sequence = snapshot.events.length + 1;
    snapshot.events.push({ sequence, runId: trial.runId, key: `event-${sequence}`, type, payload: { commandId: item.id }, handled: true, createdAt: item.createdAt + offset });
  }
  return snapshot;
}
export const metricsFor = (snapshot: RunSnapshot): OrchestrationMeasurements => projectExecutionMeasurements(snapshot, []);
export const evaluate = (snapshot: RunSnapshot, trial = manifest.trials[0], profileValid = true) => evaluateP12Trial(manifest, trial, snapshot, metricsFor(snapshot), profileValid);
