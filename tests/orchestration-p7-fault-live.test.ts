import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkP7FaultRecovery, checkP7FinalClaims, parseP7FaultArgs, runP7FaultLive, P7_USER_INPUT,
  type P7FaultScenario, type P7Trace } from '../scripts/orchestration-p7-fault-live.ts';
import type { P4FaultEvidence } from '../scripts/orchestration-p4-faults.ts';
import type { ClarificationRecord, CommandRecord, RunSnapshot, UserInputRecord, UserInputResolutionRecord } from '../src/server/orchestration/types.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const digest = (value: unknown) => hash(JSON.stringify(value));
function fixture(): { snapshot: RunSnapshot; trace: P7Trace[] } {
  const command = (id: string, role: 'main' | 'worker', round?: number): CommandRecord => ({
    id, role, runId: 'run', dedupeKey: id, taskId: role === 'worker' ? 'task' : null, attempt: role === 'worker' ? 1 : null,
    input: role === 'worker' ? 'Revenue 400; ask for the missing cost.' : 'Main task', status: 'completed',
    clientMessageId: 'client-' + id, threadId: role === 'main' ? 'main-thread' : 'thread-' + id, turnId: 'turn-' + id,
    output: role === 'main' ? '{"status":"waiting","summary":"fixture"}' : null, errorCode: null, epoch: 1,
    createdAt: 1, taskRevision: role === 'worker' ? 1 : null, dependencyBindings: [],
    ...(role === 'worker' ? { workerRound: round!, workerProtocol: 'clarification-v1', clarificationBindings: [] } : {}),
  });
  const commands = [command('m0', 'main'), command('w0', 'worker', 0), command('m1', 'main'), command('m2', 'main'), command('w1', 'worker', 1), command('m3', 'main')];
  commands[1].input = 'Complete this task.\n' + JSON.stringify({ taskId: 'incidental-270-130-id', instruction: 'Revenue 400; obtain missing cost.',
    acceptance: 'Correct profit', dependencies: [], clarifications: [], acceptedArtifacts: {} });
  const question: ClarificationRecord = { id: 'question', runId: 'run', taskId: 'task', taskRevision: 1, attempt: 1,
    workerRound: 0, sourceCommandId: 'w0', question: 'What is the confirmed total cost?', status: 'unresolved', createdAt: 2,
    reply: { commandId: 'm1', decision: 'unable', text: 'The "cost"\nis not provided in the objective.', evidenceBindings: [], createdAt: 3 }, sha256: null };
  const inputBody = { id: 'input', runId: 'run', questionId: question.id, taskId: 'task', taskRevision: 1, attempt: 1,
    workerRound: 0, sequence: 1 as const, text: P7_USER_INPUT, createdAt: 4 };
  const input: UserInputRecord = { ...inputBody, sha256: digest(inputBody) };
  const resolutionBody = { id: 'resolution', runId: 'run', questionId: question.id, inputId: input.id, commandId: 'm2', decision: 'answer' as const,
    text: 'The submitted user fact establishes cost 270.', evidenceBindings: [], createdAt: 5 };
  const resolution: UserInputResolutionRecord = { ...resolutionBody,
    sha256: digest({ question, userInputs: [input], previousResolutions: [], resolution: resolutionBody }) };
  commands[1].output = JSON.stringify({ kind: 'question', taskId: 'task', attempt: 1, answer: null, evidence: null, question: question.question });
  commands[4].input = 'Continue with explicit context.\n' + JSON.stringify({ clarifications: [{ ...question, status: 'answered',
    reply: { commandId: 'm2', decision: 'answer', text: resolution.text, evidenceBindings: [], createdAt: 5 },
    sha256: resolution.sha256, originalUnable: question.reply, userInputs: [input], userInputResolutions: [resolution] }] });
  commands[4].clarificationBindings = [{ questionId: question.id, sha256: resolution.sha256 }];
  const report = JSON.stringify({ revenue: 400, cost: 270, profit: 130 });
  commands[4].output = JSON.stringify({ kind: 'result', taskId: 'task', attempt: 1, answer: report, evidence: '400 - 270 = 130.', question: null });
  commands[5].output = '{"status":"completed","summary":"fixture"}';
  const snapshot: RunSnapshot = {
    run: { id: 'run', objective: 'Revenue 400; total cost has not been supplied.', status: 'completed', limits: { maxTasks: 4, maxAttempts: 2, maxMainTurns: 6, maxParallelWorkers: 1 },
      mainThreadId: 'main-thread', mainTurns: 4, finalReport: report, ownContribution: 'I independently recomputed 400 - 270 = 130 and checked 270 + 130 = 400.',
      blockedReason: null, leadPolicy: { id: 'multi-agent-lead', version: 3, sha256: 'a'.repeat(64) },
      strategy: { mode: 'delegated', reason: 'Independent evidence', acceptance: 'Correct profit', ownWork: 'Recompute and reverse check', commandId: 'm0', createdAt: 1 },
      interaction: { version: 1, maxQuestionsPerTask: 2 }, userInputPolicy: { version: 1, maxSubmissionsPerQuestion: 2 }, createdAt: 1, updatedAt: 8 },
    tasks: [{ id: 'task', runId: 'run', taskKey: 'profit', capability: 'analysis', instruction: 'Revenue 400; obtain missing cost.',
      acceptance: 'Correct profit', status: 'accepted', attempt: 1, feedback: null, resultId: 'artifact', revision: 1, dependsOnTaskIds: [], workerRound: 1 }],
    commands, clarifications: [question], userInputs: [input], userInputResolutions: [resolution],
    artifacts: [{ id: 'artifact', runId: 'run', taskId: 'task', commandId: 'w1', attempt: 1, taskRevision: 1,
      content: commands[4].output, sha256: hash(commands[4].output), createdAt: 6, dependencyBindings: [],
      workerRound: 1, clarificationBindings: commands[4].clarificationBindings }],
    events: [
      { sequence: 3, runId: 'run', key: 'q', type: 'clarification.requested', payload: { questionId: 'question' }, handled: true, createdAt: 2 },
      { sequence: 5, runId: 'run', key: 'u', type: 'clarification.unresolved', payload: { questionId: 'question' }, handled: true, createdAt: 3 },
      { sequence: 7, runId: 'run', key: 'i', type: 'user_input.submitted', payload: { inputId: 'input' }, handled: true, createdAt: 4 },
      { sequence: 9, runId: 'run', key: 'r', type: 'user_input.resolved', payload: { resolutionId: 'resolution' }, handled: true, createdAt: 5 },
      { sequence: 10, runId: 'run', key: 'c', type: 'command.dispatched', payload: { commandId: 'w1' }, handled: true, createdAt: 6 },
    ],
  };
  const trace = commands.flatMap(command => (['runTurn', 'turn/start', 'turn/ack', 'turn.completed'] as const).map(type => ({
    type, phase: 'offline-fixture', commandId: command.id, role: command.role, workerRound: command.workerRound, at: 1,
    threadId: command.threadId!, clientMessageId: command.clientMessageId,
    ...(['turn/ack', 'turn.completed'].includes(type) ? { turnId: command.turnId!, status: 'completed' } : {}),
  })));
  return { snapshot, trace };
}
function recoveryFixture(scenario: P7FaultScenario) {
  const { snapshot } = fixture();
  const first = scenario === 'initial_unable_ack';
  snapshot.commands = snapshot.commands.slice(0, first ? 3 : 4);
  snapshot.run.status = 'running'; snapshot.artifacts = [];
  snapshot.tasks[0].status = 'queued'; snapshot.tasks[0].resultId = null;
  if (first) { snapshot.userInputs = []; snapshot.userInputResolutions = []; snapshot.tasks[0].workerRound = 0; }
  const after = structuredClone(snapshot), before = structuredClone(after), target = before.commands.at(-1)!;
  target.status = 'unknown'; target.turnId = null; target.output = null;
  const actual = after.commands.at(-1)!;
  const fault: P4FaultEvidence = { mode: 'lost_ack', turnStartRequests: 1, acknowledgementsObserved: 1, reached: true,
    threadId: actual.threadId, turnId: actual.turnId, clientMessageId: actual.clientMessageId, truncated: false,
    events: [
      { type: 'genuine.turn.completed', at: 1, monotonicMs: 1, threadId: actual.threadId!, turnId: actual.turnId!, status: 'completed' },
      { type: 'ack.withheld_then_disconnected', at: 2, monotonicMs: 2 },
    ] };
  return { before, after, fault };
}

describe('P7 live fault harness opt-in and evidence checks (offline only)', () => {
  it('requires --live, absolute paths and an exact scenario, rejecting duplicate or unknown switches', () => {
    expect(() => parseP7FaultArgs(['--codex', '/bin/codex', '--data-dir', '/private/tmp/new'])).toThrow('P7_LIVE_OPT_IN_REQUIRED');
    expect(() => parseP7FaultArgs(['--live', '--codex', 'relative', '--data-dir', '/private/tmp/new'])).toThrow('P7_ABSOLUTE_PATHS_REQUIRED');
    expect(() => parseP7FaultArgs(['--live', '--live'])).toThrow('P7_ARGUMENTS_INVALID');
    expect(() => parseP7FaultArgs(['--live', '--reuse', '/existing'])).toThrow('P7_ARGUMENTS_INVALID');
    expect(() => parseP7FaultArgs(['--live', '--codex', '/bin/codex', '--data-dir', '/private/tmp/new', '--scenario', '../../escape'])).toThrow('P7_SCENARIO_INVALID');
    expect(parseP7FaultArgs(['--live', '--codex', '/bin/codex', '--data-dir', '/private/tmp/new', '--scenario', 'initial_unable_ack']))
      .toEqual({ live: true, codexBin: '/bin/codex', dataDir: '/private/tmp/new', scenario: 'initial_unable_ack' });
  });
  it('rejects path-like direct API scenario before filesystem or process action', async () => {
    await expect(runP7FaultLive({ live: true, dataDir: '/nonexistent/never-create', codexBin: '/nonexistent/never-execute',
      scenario: '../../escape' as P7FaultScenario })).rejects.toMatchObject({ code: 'P7_SCENARIO_INVALID' });
  });
  it.each(['initial_unable_ack', 'resolution_ack'] as const)('accepts %s only when main effects remain immutable and no new turn executes', scenario => {
    const f = recoveryFixture(scenario);
    expect(checkP7FaultRecovery(scenario, f.before, f.after, f.fault, 4, 4, 4, 4)).toMatchObject({ committedToolBodiesUnchanged: true });
    expect(() => checkP7FaultRecovery(scenario, f.before, f.after, f.fault, 4, 5, 4, 4)).toThrow('P7_RECONCILE_STARTED_WORK');
    expect(() => checkP7FaultRecovery(scenario, f.before, f.after, f.fault, 4, 4, 4, 5)).toThrow('P7_RECONCILE_STARTED_WORK');
    f.after.commands.at(-1)!.clientMessageId = 'replacement';
    expect(() => checkP7FaultRecovery(scenario, f.before, f.after, f.fault, 4, 4, 4, 4)).toThrow('P7_RECOVERY_IDENTITY_CHANGED');
  });
  it('does not accept a claimed ACK loss without a genuine completed notification', () => {
    const f = recoveryFixture('initial_unable_ack'); f.fault.events[0].status = 'failed';
    expect(() => checkP7FaultRecovery('initial_unable_ack', f.before, f.after, f.fault, 3, 3, 3, 3)).toThrow('P7_GENUINE_TERMINAL_MISSING');
  });
  it.each(['initial_unable_ack', 'resolution_ack'] as const)('rejects rewriting original unable during %s recovery', scenario => {
    const f = recoveryFixture(scenario); f.after.clarifications![0].reply!.text = 'rewritten';
    expect(() => checkP7FaultRecovery(scenario, f.before, f.after, f.fault, 4, 4, 4, 4)).toThrow('P7_RECOVERY_REWROTE_TOOL_EFFECTS');
  });
  it('rejects a duplicated resolution or a premature artifact during reconciliation', () => {
    const f = recoveryFixture('resolution_ack'); f.after.userInputResolutions!.push(structuredClone(f.after.userInputResolutions![0]));
    expect(() => checkP7FaultRecovery('resolution_ack', f.before, f.after, f.fault, 4, 4, 4, 4)).toThrow('P7_RECOVERY_REWROTE_TOOL_EFFECTS');
    f.after.userInputResolutions!.pop(); f.after.artifacts = fixture().snapshot.artifacts;
    expect(() => checkP7FaultRecovery('resolution_ack', f.before, f.after, f.fault, 4, 4, 4, 4)).toThrow('P7_RECOVERY_REWROTE_TOOL_EFFECTS');
  });
  it('independently checks original unable, user input, append-only resolution, final report and six exact turns', () => {
    const f = fixture();
    expect(checkP7FinalClaims(f.snapshot, f.trace)).toMatchObject({ claims: { revenue: 400, cost: 270, profit: 130 }, commands: 6,
      originalUnablePreserved: true, exactInputAndResolutionDigests: true, reportDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  });
  it.each([
    ['wrong profit', 'P7_CLAIM_ARITHMETIC_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.run.finalReport = '{"revenue":400,"cost":270,"profit":150}'; }],
    ['main merely repeats worker', 'P7_MAIN_INDEPENDENT_CHECK_MISSING', (f: ReturnType<typeof fixture>) => { f.snapshot.run.ownContribution = 'Accepted the worker answer.'; }],
    ['cost already in original goal', 'P7_INITIAL_COST_LEAKED', (f: ReturnType<typeof fixture>) => { f.snapshot.run.objective += ' Cost270'; }],
    ['reused worker thread', 'P7_THREAD_ISOLATION_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.commands[4].threadId = f.snapshot.commands[1].threadId; }],
    ['changed original reply', 'P7_RESOLUTION_DIGEST_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.clarifications![0].reply!.text += ' changed'; }],
    ['changed input metadata', 'P7_INPUT_DIGEST_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.userInputs![0].createdAt++; }],
    ['wrong input task binding', 'P7_USER_INPUT_BINDING_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.userInputs![0].attempt++; }],
    ['wrong resolution input', 'P7_RESOLUTION_BINDING_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.userInputResolutions![0].inputId = 'other'; }],
    ['missing full input context', 'P7_CONTINUATION_CONTEXT_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.commands[4].input = 'context\n{"clarifications":[]}'; }],
    ['mutated artifact', 'P7_ARTIFACT_BINDING_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.artifacts[0].sha256 = '0'.repeat(64); }],
    ['replayed turn', 'P7_REAL_TURN_NOT_UNIQUE', (f: ReturnType<typeof fixture>) => { f.trace.push(structuredClone(f.trace.find(row => row.type === 'turn/start')!)); }],
    ['continuation before resolution', 'P7_USER_INPUT_EVENT_ORDER', (f: ReturnType<typeof fixture>) => { f.snapshot.events[4].sequence = 8; }],
  ] as const)('rejects %s', (_name, code, mutate) => {
    const f = fixture(); mutate(f); expect(() => checkP7FinalClaims(f.snapshot, f.trace)).toThrow(code);
  });
});
