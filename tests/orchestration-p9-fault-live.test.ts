import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkP9FaultCancellation, parseP9FaultArgs, runP9FaultLive, type P9FaultScenario, type P9FaultTrace, type P9HeldEvidence } from '../scripts/orchestration-p9-fault-live.ts';
import type { P4FaultEvidence } from '../scripts/orchestration-p4-faults.ts';
import type { ArtifactRecord, CommandRecord, PeerConsultationRecord, RunSnapshot, TaskRecord } from '../src/server/orchestration/types.js';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const digest = (value: unknown) => hash(JSON.stringify(value));
const directories: string[] = [];
afterEach(() => { for (const path of directories.splice(0)) rmSync(path, { recursive: true, force: true }); });
function fixture(scenario: P9FaultScenario) {
  const command = (id: string, role: 'main' | 'worker', taskId: string | null = null): CommandRecord => ({
    id, runId: 'run', dedupeKey: id, role, taskId, attempt: role === 'main' ? null : 1, taskRevision: role === 'main' ? null : 1,
    input: 'Supplied synthetic context', status: 'completed', clientMessageId: 'client-' + id, threadId: role === 'main' ? 'main-thread' : 'thread-' + id,
    turnId: 'turn-' + id, output: '{"status":"waiting","summary":"Fixture."}', errorCode: null, epoch: 1, createdAt: 1,
    submissionState: 'may_have_started', dependencyBindings: [], ...(role === 'worker' ? { workerRound: 0, workerProtocol: 'clarification-v1', clarificationBindings: [] } : {}),
  });
  const direct = scenario === 'completed_unsettled', commands = direct ? [command('direct', 'main')]
    : [command('plan', 'main'), command('cost-worker', 'worker', 'cost'), command('profit-worker', 'worker', 'profit'), command('request', 'main'), command('peer', 'worker', 'cost')];
  const before: RunSnapshot = {
    run: { id: 'run', objective: 'Controlled synthetic cancellation.', status: direct ? 'completed' : 'blocked',
      limits: { maxTasks: 4, maxAttempts: 2, maxMainTurns: 8, maxParallelWorkers: 2 }, mainThreadId: 'main-thread', mainTurns: direct ? 1 : 2,
      finalReport: direct ? '{"revenue":400,"cost":270,"profit":130}' : null,
      ownContribution: direct ? 'I recomputed 400 - 270 = 130 and checked 270 + 130 = 400.' : null,
      blockedReason: direct ? null : 'DELIVERY_UNKNOWN', createdAt: 1, updatedAt: 2,
      leadPolicy: { id: 'multi-agent-lead', version: 4, sha256: 'a'.repeat(64) },
      strategy: { mode: direct ? 'direct' : 'delegated', reason: 'Bounded fixture', acceptance: 'Correct arithmetic', ownWork: 'Independent check', commandId: commands[0].id, createdAt: 1 },
      interaction: { version: 1, maxQuestionsPerTask: 2 }, userInputPolicy: { version: 1, maxSubmissionsPerQuestion: 2 },
      peerPolicy: { version: 1, maxConsultationsPerRun: 2, maxConsultationsPerQuestion: 1, maxAttemptsPerConsultation: 2 } },
    commands, tasks: [], artifacts: [], clarifications: [], peerConsultations: [], peerReplies: [], peerReviews: [], userInputs: [], userInputResolutions: [], events: [],
  };
  const target = commands.at(-1)!;
  let realText = '{"status":"completed","summary":"Direct calculation completed."}';
  if (!direct) {
    const cost: TaskRecord = { id: 'cost', runId: 'run', taskKey: 'cost', capability: 'verification', instruction: 'Check costs 70, 150 and 50.',
      acceptance: 'Correct total', status: 'accepted', attempt: 1, feedback: null, resultId: 'cost-artifact', revision: 1, dependsOnTaskIds: [], workerRound: 0 };
    const profit: TaskRecord = { ...cost, id: 'profit', taskKey: 'profit', capability: 'analysis', instruction: 'Revenue 400; ask for cost.', status: 'queued', resultId: null };
    const content = JSON.stringify({ kind: 'result', taskId: cost.id, attempt: 1, answer: '{"cost":270}', evidence: '70 + 150 + 50 = 270.', question: null });
    commands[1].output = content;
    const artifact: ArtifactRecord = { id: 'cost-artifact', runId: 'run', taskId: cost.id, commandId: commands[1].id, attempt: 1, taskRevision: 1,
      content, sha256: hash(content), createdAt: 2, dependencyBindings: [], workerRound: 0, clarificationBindings: [] };
    const question = { id: 'question', runId: 'run', taskId: profit.id, taskRevision: 1, attempt: 1, workerRound: 0, sourceCommandId: commands[2].id,
      question: 'What is the confirmed cost?', status: 'pending' as const, createdAt: 2, reply: null, sha256: null };
    const request: PeerConsultationRecord = { id: 'consultation', runId: 'run', questionId: question.id, sourceTaskId: profit.id,
      targetTaskId: cost.id, targetResultId: artifact.id, requestedByCommandId: commands[3].id, reason: 'Requested context consultation',
      context: { question: structuredClone(question), sourceTask: structuredClone(profit), targetTask: structuredClone(cost), targetArtifact: structuredClone(artifact), targetContext: 'Frozen supplied costs' }, sha256: '', createdAt: 3 };
    const { sha256: _sha, ...body } = request; request.sha256 = digest(body);
    before.tasks = [cost, profit]; before.artifacts = [artifact]; before.clarifications = [question]; before.peerConsultations = [request];
    Object.assign(target, { kind: 'consultation', consultationId: request.id, consultationAttempt: 1, workerProtocol: 'consultation-v1',
      dependencyBindings: [{ taskId: cost.id, taskRevision: 1, attempt: 1, resultId: artifact.id, sha256: artifact.sha256 }] });
    realText = JSON.stringify({ consultationId: request.id, decision: 'answer', text: 'The confirmed cost is 270.', evidence: '70 + 150 + 50 = 270.' });
  }
  const nativeTurn = target.turnId!;
  target.status = direct ? 'acked' : 'unknown'; target.output = null; if (!direct) target.turnId = null;
  const after = structuredClone(before); after.run.status = 'cancelled'; after.run.blockedReason = null;
  after.cancellation = { runId: 'run', requestId: 'cancel', reason: 'Stop.', requestedAt: 4 };
  for (const task of after.tasks) if (task.status !== 'accepted') task.status = 'cancelled';
  Object.assign(after.commands.at(-1)!, { status: 'completed', turnId: nativeTurn, output: realText, errorCode: null });
  after.events = [
    { sequence: 1, runId: 'run', key: 'cancel', type: 'run.cancelled', payload: {}, handled: false, createdAt: 4 },
    { sequence: 2, runId: 'run', key: 'discard', type: 'command.discarded', payload: { commandId: target.id, code: 'RUN_CANCELLED' }, handled: false, createdAt: 5 },
  ];
  const trace: P9FaultTrace[] = after.commands.flatMap(command => ['runTurn', 'turn/start', 'turn/ack', 'turn.completed'].map(type => ({
    type, phase: 'before-cancel', at: 3, commandId: command.id, role: command.role, clientMessageId: command.clientMessageId,
    threadId: command.threadId!, ...(type === 'turn/ack' || type === 'turn.completed' ? { turnId: command.turnId!, status: 'completed' } : {}), afterCancellation: false,
  })));
  const genuine: P4FaultEvidence | P9HeldEvidence = direct
    ? { type: 'genuine.result.held', commandId: target.id, threadId: target.threadId!, turnId: nativeTurn, status: 'completed', textSha256: hash(realText) }
    : { mode: 'lost_ack', turnStartRequests: 1, acknowledgementsObserved: 1, reached: true, truncated: false,
      threadId: target.threadId, turnId: nativeTurn, clientMessageId: target.clientMessageId,
      events: [{ type: 'genuine.turn.completed', at: 3, monotonicMs: 3, threadId: target.threadId!, turnId: nativeTurn, status: 'completed' },
        { type: 'ack.withheld_then_disconnected', at: 3, monotonicMs: 3 }] };
  return { scenario, before, after, trace, genuine };
}
const check = (f: ReturnType<typeof fixture>) => checkP9FaultCancellation(f.scenario, f.before, f.after, f.trace, f.genuine);

describe('P9 real cancellation fault harness, offline guards and oracle', () => {
  it('accepts only explicit opt-in and the two exact scenarios', () => {
    expect(parseP9FaultArgs(['--live', '--codex', '/bin/codex', '--data-dir', '/private/tmp/fresh', '--scenario', 'consultation_ack']))
      .toEqual({ live: true, codexBin: '/bin/codex', dataDir: '/private/tmp/fresh', scenario: 'consultation_ack' });
    expect(parseP9FaultArgs(['--live', '--data-dir', '/private/tmp/fresh', '--codex', '/bin/codex']).scenario).toBeUndefined();
  });
  it.each([
    { args: [], code: 'P9_LIVE_OPT_IN_REQUIRED' },
    { args: ['--live'], code: 'P9_ABSOLUTE_PATHS_REQUIRED' },
    { args: ['--live', '--live'], code: 'P9_ARGUMENTS_INVALID' },
    { args: ['--live', '--codex', '/bin/node', '--codex', '/bin/node'], code: 'P9_ARGUMENTS_INVALID' },
    { args: ['--live', '--data-dir', 'relative', '--codex', '/bin/node'], code: 'P9_ABSOLUTE_PATHS_REQUIRED' },
    { args: ['--live', '--data-dir', '/private/tmp/fresh', '--codex', '/bin/node', '--scenario', '../escape'], code: 'P9_SCENARIO_INVALID' },
    { args: ['--live', '--unknown', 'value'], code: 'P9_ARGUMENTS_INVALID' },
  ])('rejects $code before any execution', ({ args, code }) => expect(() => parseP9FaultArgs(args)).toThrow(code));
  it('validates programmatic options before creating directories or loading compiled runtime', async () => {
    const base = mkdtempSync(join(tmpdir(), 'butler-p9-guard-')); directories.push(base); const fresh = join(base, 'fresh');
    await expect(runP9FaultLive({ live: false, dataDir: fresh, codexBin: process.execPath } as never)).rejects.toThrow('P9_LIVE_OPT_IN_REQUIRED');
    await expect(runP9FaultLive({ live: true, dataDir: fresh, codexBin: process.execPath, scenario: '../escape' } as never)).rejects.toThrow('P9_SCENARIO_INVALID');
    expect(existsSync(fresh)).toBe(false);
    await expect(runP9FaultLive({ live: true, dataDir: base, codexBin: process.execPath })).rejects.toThrow('P9_NEW_ABSOLUTE_DIRECTORY_REQUIRED');
    const link = join(base, 'link'); symlinkSync(base, link);
    await expect(runP9FaultLive({ live: true, dataDir: join(link, 'fresh'), codexBin: process.execPath })).rejects.toThrow('P9_SYMLINK_REJECTED');
    expect(existsSync(fresh)).toBe(false);
  });
  it.each(['consultation_ack', 'completed_unsettled'] as const)('accepts complete genuine $scenario evidence without applying a late result', scenario => {
    const result = check(fixture(scenario));
    expect(result).toMatchObject({ cancelledPermanently: true, noNewExecutionAfterCancellation: true, genuineTerminalVerified: true, lateTerminalAuditOnly: true });
  });
  const cases: { name: string; change: (f: ReturnType<typeof fixture>) => void }[] = [
    { name: 'missing cancellation', change: f => { f.after.cancellation = undefined; } },
    { name: 'revived run', change: f => { f.after.run.status = 'running'; } },
    { name: 'new command', change: f => { f.after.commands.push(structuredClone(f.after.commands[0])); } },
    { name: 'changed client binding', change: f => { f.after.commands.at(-1)!.clientMessageId = 'different-client'; } },
    { name: 'new real turn', change: f => { f.trace.push({ ...f.trace[0], afterCancellation: true }); } },
    { name: 'new thread after cancellation', change: f => { f.trace.push({ ...f.trace[0], type: 'thread/start', afterCancellation: true }); } },
    { name: 'fake terminal', change: f => { f.trace = f.trace.filter(row => row.commandId !== f.after.commands.at(-1)!.id || row.type !== 'turn.completed'); } },
    { name: 'late result not discarded', change: f => { f.after.events = f.after.events.filter(row => row.type !== 'command.discarded'); } },
    { name: 'duplicate cancellation', change: f => { f.after.events.push(structuredClone(f.after.events[0])); } },
    { name: 'changed historical report', change: f => { f.after.run.finalReport = 'changed report'; } },
  ];
  it.each(cases)('rejects $name in either cancellation fault', ({ change }) => {
    for (const scenario of ['consultation_ack', 'completed_unsettled'] as const) { const f = fixture(scenario); change(f); expect(() => check(f)).toThrow(); }
  });
  it.each([
    { name: 'peer reply', change: (f: ReturnType<typeof fixture>) => { f.after.peerReplies = [{} as never]; } },
    { name: 'worker continuation', change: (f: ReturnType<typeof fixture>) => { f.after.tasks[1].workerRound = 1; } },
    { name: 'accepted target body', change: (f: ReturnType<typeof fixture>) => { f.after.tasks[0].instruction = 'replacement'; } },
    { name: 'peer request digest', change: (f: ReturnType<typeof fixture>) => { f.before.peerConsultations![0].sha256 = 'bad'; f.after.peerConsultations![0].sha256 = 'bad'; } },
    { name: 'wrong native arithmetic', change: (f: ReturnType<typeof fixture>) => { const command = f.after.commands.at(-1)!; command.output = command.output!.replace('= 270', '= 271'); } },
    { name: 'genuine ACK not observed', change: (f: ReturnType<typeof fixture>) => { (f.genuine as P4FaultEvidence).acknowledgementsObserved = 0; } },
    { name: 'genuine terminal interrupted', change: (f: ReturnType<typeof fixture>) => { (f.genuine as P4FaultEvidence).events[0].status = 'interrupted'; } },
  ])('rejects $name in consultation cancellation evidence', ({ change }) => { const f = fixture('consultation_ack'); change(f); expect(() => check(f)).toThrow(); });
  it.each([
    { name: 'already settled command', change: (f: ReturnType<typeof fixture>) => { f.before.commands[0].status = 'completed'; } },
    { name: 'uncommitted report', change: (f: ReturnType<typeof fixture>) => { f.before.run.status = 'running'; } },
    { name: 'wrong report numbers', change: (f: ReturnType<typeof fixture>) => { f.before.run.finalReport = f.after.run.finalReport = '{"revenue":400,"cost":270,"profit":131}'; } },
    { name: 'missing reverse arithmetic', change: (f: ReturnType<typeof fixture>) => { f.before.run.ownContribution = f.after.run.ownContribution = '400 - 270 = 130'; } },
    { name: 'different held native result', change: (f: ReturnType<typeof fixture>) => { (f.genuine as P9HeldEvidence).textSha256 = 'bad'; } },
  ])('rejects $name in completed-but-unsettled cancellation evidence', ({ change }) => { const f = fixture('completed_unsettled'); change(f); expect(() => check(f)).toThrow(); });
});
