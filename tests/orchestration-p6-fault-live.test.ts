import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkP6FaultRecovery, checkP6FinalClaims, parseP6FaultArgs, runP6FaultLive, type P6FaultScenario, type P6Trace } from '../scripts/orchestration-p6-fault-live.ts';
import type { P4FaultEvidence } from '../scripts/orchestration-p4-faults.ts';
import type { ClarificationRecord, CommandRecord, RunSnapshot } from '../src/server/orchestration/types.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
function fixture(): { snapshot: RunSnapshot; trace: P6Trace[] } {
  const command = (id: string, role: 'main' | 'worker', round?: number): CommandRecord => ({
    id, role, runId: 'run', dedupeKey: id, taskId: role === 'worker' ? 'task' : null, attempt: role === 'worker' ? 1 : null,
    input: role === 'worker' ? 'Revenue 400; ask for the missing cost.' : 'Main task', status: 'completed',
    clientMessageId: 'client-' + id, threadId: role === 'main' ? 'main-thread' : 'thread-' + id, turnId: 'turn-' + id,
    output: role === 'main' ? '{"status":"waiting","summary":"fixture"}' : null, errorCode: null, epoch: 1,
    createdAt: 1, taskRevision: role === 'worker' ? 1 : null, dependencyBindings: [],
    ...(role === 'worker' ? { workerRound: round!, workerProtocol: 'clarification-v1', clarificationBindings: [] } : {}),
  });
  const commands = [command('m0', 'main'), command('w0', 'worker', 0), command('m1', 'main'), command('w1', 'worker', 1), command('m2', 'main')];
  const question: ClarificationRecord = { id: 'question', runId: 'run', taskId: 'task', taskRevision: 1, attempt: 1,
    workerRound: 0, sourceCommandId: 'w0', question: 'What is the confirmed total cost?', status: 'answered', createdAt: 2,
    reply: { commandId: 'm1', decision: 'answer', text: 'The confirmed total cost is 270.', evidenceBindings: [], createdAt: 3 }, sha256: null };
  const { sha256: _unused, ...bound } = question; question.sha256 = hash(JSON.stringify(bound));
  commands[1].output = JSON.stringify({ kind: 'question', taskId: 'task', attempt: 1, answer: null, evidence: null, question: question.question });
  commands[3].input = `Revenue 400. ${question.question} ${question.reply!.text}`;
  commands[3].clarificationBindings = [{ questionId: question.id, sha256: question.sha256 }];
  const report = JSON.stringify({ revenue: 400, cost: 270, profit: 130 });
  commands[3].output = JSON.stringify({ kind: 'result', taskId: 'task', attempt: 1, answer: report, evidence: '400 - 270 = 130.', question: null });
  commands[4].output = '{"status":"completed","summary":"fixture"}';
  const snapshot: RunSnapshot = {
    run: { id: 'run', objective: 'synthetic', status: 'completed', limits: { maxTasks: 4, maxAttempts: 2, maxMainTurns: 6, maxParallelWorkers: 1 },
      mainThreadId: 'main-thread', mainTurns: 3, finalReport: report, ownContribution: 'I independently recomputed 400 - 270 = 130 and checked 270 + 130 = 400.',
      blockedReason: null, leadPolicy: { id: 'multi-agent-lead', version: 2, sha256: 'a'.repeat(64) },
      strategy: { mode: 'delegated', reason: 'Independent evidence', acceptance: 'Correct profit', ownWork: 'Recompute and reverse check', commandId: 'm0', createdAt: 1 },
      interaction: { version: 1, maxQuestionsPerTask: 2 }, createdAt: 1, updatedAt: 8 },
    tasks: [{ id: 'task', runId: 'run', taskKey: 'profit', capability: 'analysis', instruction: 'Revenue 400; obtain missing cost.',
      acceptance: 'Correct profit', status: 'accepted', attempt: 1, feedback: null, resultId: 'artifact', revision: 1, dependsOnTaskIds: [], workerRound: 1 }],
    commands, clarifications: [question],
    artifacts: [{ id: 'artifact', runId: 'run', taskId: 'task', commandId: 'w1', attempt: 1, taskRevision: 1,
      content: commands[3].output, sha256: hash(commands[3].output), createdAt: 6, dependencyBindings: [],
      workerRound: 1, clarificationBindings: commands[3].clarificationBindings }],
    events: [
      { sequence: 3, runId: 'run', key: 'q', type: 'clarification.requested', payload: { questionId: 'question' }, handled: true, createdAt: 2 },
      { sequence: 5, runId: 'run', key: 'a', type: 'clarification.answered', payload: { questionId: 'question' }, handled: true, createdAt: 3 },
      { sequence: 6, runId: 'run', key: 'c', type: 'command.dispatched', payload: { commandId: 'w1' }, handled: true, createdAt: 4 },
    ],
  };
  const trace = commands.flatMap(command => (['runTurn', 'turn/start', 'turn/ack', 'turn.completed'] as const).map(type => ({
    type, phase: 'offline-fixture', commandId: command.id, role: command.role, workerRound: command.workerRound, at: 1,
    threadId: command.threadId!, clientMessageId: command.clientMessageId,
    ...(['turn/ack', 'turn.completed'].includes(type) ? { turnId: command.turnId!, status: 'completed' } : {}),
  })));
  return { snapshot, trace };
}
function recoveryFixture(round: 0 | 1) {
  const { snapshot } = fixture();
  snapshot.commands = snapshot.commands.slice(0, round === 0 ? 2 : 4);
  snapshot.run.status = 'running';
  if (round === 0) {
    snapshot.artifacts = []; snapshot.clarifications![0].status = 'pending';
    snapshot.clarifications![0].reply = null; snapshot.clarifications![0].sha256 = null;
  }
  const after = structuredClone(snapshot), before = structuredClone(after), target = before.commands.at(-1)!;
  target.status = 'unknown'; target.turnId = null; target.output = null;
  before.artifacts = []; if (round === 0) before.clarifications = [];
  const actual = after.commands.at(-1)!;
  const fault: P4FaultEvidence = { mode: 'lost_ack', turnStartRequests: 1, acknowledgementsObserved: 1, reached: true,
    threadId: actual.threadId, turnId: actual.turnId, clientMessageId: actual.clientMessageId, truncated: false,
    events: [
      { type: 'genuine.turn.completed', at: 1, monotonicMs: 1, threadId: actual.threadId!, turnId: actual.turnId!, status: 'completed' },
      { type: 'ack.withheld_then_disconnected', at: 2, monotonicMs: 2 },
    ] };
  return { before, after, fault };
}

describe('P6 live harness opt-in and independent evidence checks (no models)', () => {
  it('requires explicit live opt-in and absolute paths, rejects duplicate/unknown switches', () => {
    expect(() => parseP6FaultArgs(['--codex', '/bin/codex', '--data-dir', '/private/tmp/new'])).toThrow('P6_LIVE_OPT_IN_REQUIRED');
    expect(() => parseP6FaultArgs(['--live', '--codex', 'relative', '--data-dir', '/private/tmp/new'])).toThrow('P6_ABSOLUTE_PATHS_REQUIRED');
    expect(() => parseP6FaultArgs(['--live', '--live'])).toThrow('P6_ARGUMENTS_INVALID');
    expect(() => parseP6FaultArgs(['--live', '--reuse', '/existing'])).toThrow('P6_ARGUMENTS_INVALID');
    expect(parseP6FaultArgs(['--live', '--codex', '/bin/codex', '--data-dir', '/private/tmp/new', '--scenario', 'question_ack']))
      .toEqual({ live: true, codexBin: '/bin/codex', dataDir: '/private/tmp/new', scenario: 'question_ack' });
  });
  it('rejects a path-like scenario at the exported entry before any filesystem or process action', async () => {
    await expect(runP6FaultLive({ live: true, dataDir: '/nonexistent/p6-should-never-create', codexBin: '/nonexistent/never-execute',
      scenario: '../../escape' as P6FaultScenario })).rejects.toMatchObject({ code: 'P6_SCENARIO_INVALID' });
  });
  it.each([0, 1] as const)('accepts genuine round %i recovery only with retained IDs and no new execution', round => {
    const f = recoveryFixture(round), mode = round === 0 ? 'question_ack' : 'continuation_ack';
    expect(checkP6FaultRecovery(mode, f.before, f.after, f.fault, 2, 2, 2, 2)).toMatchObject({ exactRemoteTerminalRecovered: true });
    expect(() => checkP6FaultRecovery(mode, f.before, f.after, f.fault, 2, 3, 2, 2)).toThrow('P6_RECONCILE_STARTED_WORK');
    expect(() => checkP6FaultRecovery(mode, f.before, f.after, f.fault, 2, 2, 2, 3)).toThrow('P6_RECONCILE_STARTED_WORK');
    f.after.commands.at(-1)!.clientMessageId = 'replacement';
    expect(() => checkP6FaultRecovery(mode, f.before, f.after, f.fault, 2, 2, 2, 2)).toThrow('P6_RECOVERY_IDENTITY_CHANGED');
  });
  it('rejects a claimed terminal without a genuine completed notification', () => {
    const f = recoveryFixture(0); f.fault.events[0].status = 'failed';
    expect(() => checkP6FaultRecovery('question_ack', f.before, f.after, f.fault, 2, 2, 2, 2)).toThrow('P6_GENUINE_TERMINAL_MISSING');
  });
  it('rejects a recovered question converted into an artifact or duplicated', () => {
    const f = recoveryFixture(0); f.after.artifacts = fixture().snapshot.artifacts;
    expect(() => checkP6FaultRecovery('question_ack', f.before, f.after, f.fault, 2, 2, 2, 2)).toThrow('P6_QUESTION_RECOVERY_INVALID');
    f.after.artifacts = []; f.after.clarifications!.push(structuredClone(f.after.clarifications![0]));
    expect(() => checkP6FaultRecovery('question_ack', f.before, f.after, f.fault, 2, 2, 2, 2)).toThrow('P6_QUESTION_RECOVERY_INVALID');
  });
  it('rejects duplicate or mutated recovered final artifacts', () => {
    const f = recoveryFixture(1); f.after.artifacts[0].sha256 = '0'.repeat(64);
    expect(() => checkP6FaultRecovery('continuation_ack', f.before, f.after, f.fault, 4, 4, 4, 4)).toThrow('P6_CONTINUATION_RECOVERY_INVALID');
  });
  it('accepts independently computed claims, exact clarification/artifact hashes and one real turn per command', () => {
    const f = fixture();
    expect(checkP6FinalClaims(f.snapshot, f.trace)).toMatchObject({ claims: { revenue: 400, cost: 270, profit: 130 }, freshContinuationThread: true });
  });
  it('preserves raw terminal text while comparing the same trimmed question persisted by Store', () => {
    const f = fixture(), output = JSON.parse(f.snapshot.commands[1].output!);
    output.question = '  ' + output.question + '\n'; f.snapshot.commands[1].output = JSON.stringify(output);
    expect(checkP6FinalClaims(f.snapshot, f.trace).questions).toBe(1);
    const r = recoveryFixture(0), recovered = r.after.commands.at(-1)!, recoveredOutput = JSON.parse(recovered.output!);
    recoveredOutput.question = '  ' + recoveredOutput.question + '\n'; recovered.output = JSON.stringify(recoveredOutput);
    expect(checkP6FaultRecovery('question_ack', r.before, r.after, r.fault, 2, 2, 2, 2).questions).toBe(1);
  });
  it.each([
    ['wrong profit', 'P6_CLAIM_ARITHMETIC_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.run.finalReport = '{"revenue":400,"cost":270,"profit":150}'; }],
    ['main merely repeats worker', 'P6_MAIN_INDEPENDENT_CHECK_MISSING', (f: ReturnType<typeof fixture>) => { f.snapshot.run.ownContribution = 'I accepted and formatted the worker answer 130.'; }],
    ['cost already sent initially', 'P6_INITIAL_COST_LEAKED', (f: ReturnType<typeof fixture>) => { f.snapshot.commands[1].input += ' Cost270'; }],
    ['reused worker thread', 'P6_THREAD_ISOLATION_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.commands[3].threadId = f.snapshot.commands[1].threadId; }],
    ['changed reply', 'P6_CONTINUATION_CONTEXT_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.clarifications![0].reply!.text += ' changed'; }],
    ['replayed real turn', 'P6_REAL_TURN_NOT_UNIQUE', (f: ReturnType<typeof fixture>) => { f.trace.push(structuredClone(f.trace.find(row => row.type === 'turn/start')!)); }],
    ['continuation started before answer', 'P6_CLARIFICATION_EVENT_ORDER', (f: ReturnType<typeof fixture>) => { f.snapshot.events[2].sequence = 4; }],
  ] as const)('rejects %s', (_name, code, mutate) => {
    const f = fixture(); mutate(f); expect(() => checkP6FinalClaims(f.snapshot, f.trace)).toThrow(code);
  });
});
