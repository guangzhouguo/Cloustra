import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkP8FaultRecovery, checkP8FinalClaims, parseP8FaultArgs, runP8FaultLive, hasP8CostArithmetic, hasP8ProfitArithmetic,
  type P8FaultScenario, type P8Trace } from '../scripts/orchestration-p8-fault-live.ts';
import type { P4FaultEvidence } from '../scripts/orchestration-p4-faults.ts';
import type { ArtifactRecord, ClarificationRecord, CommandRecord, PeerConsultationRecord, PeerReplyRecord, PeerReviewRecord, RunSnapshot, TaskRecord } from '../src/server/orchestration/types.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const digest = (value: unknown) => hash(JSON.stringify(value));
function fixture(profitInstruction = 'Revenue 400; obtain missing cost.'): { snapshot: RunSnapshot; trace: P8Trace[] } {
  const makeCommand = (id: string, role: 'main' | 'worker', taskId: string | null = null, workerRound?: number): CommandRecord => ({
    id, runId: 'run', dedupeKey: id, role, taskId, attempt: role === 'worker' ? 1 : null, input: 'Main context', status: 'completed',
    clientMessageId: 'client-' + id, threadId: role === 'main' ? 'main-thread' : 'thread-' + id, turnId: 'turn-' + id,
    output: role === 'main' ? '{"status":"waiting","summary":"fixture"}' : null, errorCode: null, epoch: 1, createdAt: 1,
    taskRevision: role === 'worker' ? 1 : null, dependencyBindings: [],
    ...(role === 'worker' ? { workerRound, workerProtocol: 'clarification-v1', clarificationBindings: [] } : {}),
  });
  const commands = [makeCommand('m0', 'main'), makeCommand('cost-w', 'worker', 'cost', 0), makeCommand('profit-w', 'worker', 'profit', 0),
    makeCommand('m1', 'main'), makeCommand('peer', 'worker', 'cost', 0), makeCommand('m2', 'main'), makeCommand('profit-continued', 'worker', 'profit', 1), makeCommand('m3', 'main')];
  const costTask: TaskRecord = { id: 'cost', runId: 'run', taskKey: 'cost', capability: 'verification', instruction: 'Check 70 + 150 + 50.',
    acceptance: 'Correct cost total', status: 'accepted', attempt: 1, feedback: null, resultId: 'cost-artifact', revision: 1, dependsOnTaskIds: [], workerRound: 0 };
  const sourceTask: TaskRecord = { ...costTask, id: 'profit', taskKey: 'profit', capability: 'analysis', instruction: profitInstruction,
    acceptance: 'Correct profit after cost is established', status: 'queued', resultId: null };
  const report = JSON.stringify({ revenue: 400, cost: 270, profit: 130 });
  commands[1].output = JSON.stringify({ kind: 'result', taskId: 'cost', attempt: 1, answer: '{"cost":270}', evidence: '70 + 150 + 50 = 270.', question: null });
  const costArtifact: ArtifactRecord = { id: 'cost-artifact', runId: 'run', taskId: 'cost', commandId: 'cost-w', attempt: 1, taskRevision: 1,
    content: commands[1].output, sha256: hash(commands[1].output), createdAt: 2, dependencyBindings: [], workerRound: 0, clarificationBindings: [] };
  const question: ClarificationRecord = { id: 'question', runId: 'run', taskId: 'profit', taskRevision: 1, attempt: 1, workerRound: 0,
    sourceCommandId: 'profit-w', question: 'What is the confirmed total cost?', status: 'pending', createdAt: 2, reply: null, sha256: null };
  commands[2].input = 'Task context\n' + JSON.stringify({ taskId: 'incidental-270-130-id', instruction: sourceTask.instruction,
    acceptance: sourceTask.acceptance, dependencies: [], acceptedArtifacts: {}, clarifications: [] });
  commands[2].output = JSON.stringify({ kind: 'question', taskId: 'profit', attempt: 1, answer: null, evidence: null, question: '  ' + question.question + '  ' });
  const request: PeerConsultationRecord = { id: 'consultation', runId: 'run', questionId: question.id, sourceTaskId: 'profit', targetTaskId: 'cost',
    targetResultId: costArtifact.id, requestedByCommandId: 'm1', reason: 'User requested contextual cross-check',
    context: { question: structuredClone(question), sourceTask: structuredClone(sourceTask), targetTask: structuredClone(costTask), targetArtifact: structuredClone(costArtifact),
      targetContext: 'Frozen target\n' + JSON.stringify({ taskId: costTask.id, instruction: costTask.instruction, acceptance: costTask.acceptance }) }, sha256: '', createdAt: 3 };
  const { sha256: _requestSha, ...requestBody } = request; request.sha256 = digest(requestBody);
  const binding = { taskId: 'cost', taskRevision: 1, attempt: 1, resultId: costArtifact.id, sha256: costArtifact.sha256 };
  Object.assign(commands[4], { kind: 'consultation', consultationId: request.id, consultationAttempt: 1, workerProtocol: 'consultation-v1', dependencyBindings: [binding] });
  commands[4].input = 'Consultation context\n' + JSON.stringify({ consultationId: request.id, requestSha256: request.sha256, questionId: question.id, reason: request.reason, ...request.context });
  commands[4].output = JSON.stringify({ consultationId: request.id, decision: 'answer', text: 'The cost is 270.', evidence: '70 + 150 + 50 = 270.' });
  const reply: PeerReplyRecord = { id: 'reply', runId: 'run', consultationId: request.id, commandId: 'peer', consultationAttempt: 1,
    decision: 'answer', text: 'The cost is 270.', evidence: '70 + 150 + 50 = 270.', terminalHash: digest({ status: 'completed', text: commands[4].output }), sha256: '', createdAt: 4 };
  const { sha256: _replySha, ...replyBody } = reply; reply.sha256 = digest({ requestSha256: request.sha256, reply: replyBody });
  const review: PeerReviewRecord = { id: 'review', runId: 'run', consultationId: request.id, replyId: reply.id, commandId: 'm2', decision: 'adopt',
    text: 'Confirmed cost 270; I checked 70 + 150 + 50 = 270.', sha256: '', createdAt: 5 };
  const { sha256: _reviewSha, ...reviewBody } = review; review.sha256 = digest({ requestSha256: request.sha256, replySha256: reply.sha256, review: reviewBody });
  question.status = 'answered'; question.reply = { commandId: review.commandId, decision: 'answer', text: review.text, evidenceBindings: [binding],
    peerBindings: [{ consultationId: request.id, replyId: reply.id, reviewId: review.id, sha256: review.sha256 }], createdAt: review.createdAt };
  question.sha256 = digest({ id: question.id, runId: question.runId, taskId: question.taskId, taskRevision: question.taskRevision, attempt: question.attempt,
    workerRound: question.workerRound, sourceCommandId: question.sourceCommandId, question: question.question, status: question.status, createdAt: question.createdAt, reply: question.reply });
  sourceTask.status = 'accepted'; sourceTask.workerRound = 1; sourceTask.resultId = 'profit-artifact';
  commands[6].clarificationBindings = [{ questionId: question.id, sha256: question.sha256 }];
  commands[6].input = 'Continuation\n' + JSON.stringify({ clarifications: [question], peerEvidence: { [question.id]: [{ consultation: request, reply, review }] }, acceptedArtifacts: { [costArtifact.id]: costArtifact } });
  commands[6].output = JSON.stringify({ kind: 'result', taskId: 'profit', attempt: 1, answer: report, evidence: '400 - 270 = 130.', question: null });
  commands[7].output = '{"status":"completed","summary":"fixture"}';
  const profitArtifact: ArtifactRecord = { id: 'profit-artifact', runId: 'run', taskId: 'profit', commandId: 'profit-continued', attempt: 1,
    taskRevision: 1, content: commands[6].output, sha256: hash(commands[6].output), createdAt: 6, dependencyBindings: [], workerRound: 1, clarificationBindings: commands[6].clarificationBindings };
  const snapshot: RunSnapshot = {
    run: { id: 'run', objective: 'Two tasks with an explicit contextual consultation', status: 'completed', limits: { maxTasks: 4, maxAttempts: 2, maxMainTurns: 12, maxParallelWorkers: 2 },
      mainThreadId: 'main-thread', mainTurns: 4, finalReport: report, ownContribution: 'I independently verified 400 - 270 = 130 and 270 + 130 = 400.',
      blockedReason: null, leadPolicy: { id: 'multi-agent-lead', version: 4, sha256: 'a'.repeat(64) },
      strategy: { mode: 'delegated', reason: 'Contextual checking', acceptance: 'Correct profit', ownWork: 'Recompute and reverse check', commandId: 'm0', createdAt: 1 },
      interaction: { version: 1, maxQuestionsPerTask: 2 }, userInputPolicy: { version: 1, maxSubmissionsPerQuestion: 2 },
      peerPolicy: { version: 1, maxConsultationsPerRun: 2, maxConsultationsPerQuestion: 1, maxAttemptsPerConsultation: 2 }, createdAt: 1, updatedAt: 9 },
    tasks: [costTask, sourceTask], commands, clarifications: [question], userInputs: [], userInputResolutions: [],
    peerConsultations: [request], peerReplies: [reply], peerReviews: [review], artifacts: [costArtifact, profitArtifact],
    events: [
      ['clarification.requested', {}], ['peer.requested', {}], ['command.dispatched', { commandId: 'peer' }], ['peer.replied', {}],
      ['command.dispatched', { commandId: 'm2' }], ['clarification.answered', {}], ['peer.reviewed', {}], ['command.finished', { commandId: 'm2' }],
      ['command.dispatched', { commandId: 'profit-continued' }],
    ].map(([type, payload], i) => ({ sequence: i + 1, runId: 'run', key: 'event-' + i, type: String(type), payload: payload as Record<string, unknown>, handled: true, createdAt: i + 1 })),
  };
  const trace: P8Trace[] = commands.flatMap(command => (['runTurn', 'turn/start', 'turn/ack', 'turn.completed'] as const).map(type => ({
    type, phase: 'offline-fixture', commandId: command.id, role: command.role, workerRound: command.workerRound, kind: command.kind, at: 1,
    threadId: command.threadId!, clientMessageId: command.clientMessageId,
    ...(['turn/ack', 'turn.completed'].includes(type) ? { turnId: command.turnId!, status: 'completed' } : {}),
  })));
  return { snapshot, trace };
}
function recoveryFixture(scenario: P8FaultScenario) {
  const { snapshot } = fixture(), peer = scenario === 'peer_reply_ack';
  snapshot.commands = snapshot.commands.slice(0, peer ? 5 : 6); snapshot.run.status = 'running'; snapshot.artifacts.pop();
  const source = snapshot.tasks[1]; source.status = 'queued'; source.resultId = null;
  if (peer) { source.workerRound = 0; snapshot.clarifications = [structuredClone(snapshot.peerConsultations![0].context.question)]; snapshot.peerReviews = []; }
  const after = structuredClone(snapshot), before = structuredClone(after), target = before.commands.at(-1)!;
  target.status = 'unknown'; target.turnId = null; target.output = null;
  if (peer) before.peerReplies = [];
  const actual = after.commands.at(-1)!;
  const fault: P4FaultEvidence = { mode: 'lost_ack', turnStartRequests: 1, acknowledgementsObserved: 1, reached: true,
    threadId: actual.threadId, turnId: actual.turnId, clientMessageId: actual.clientMessageId, truncated: false,
    events: [{ type: 'genuine.turn.completed', at: 1, monotonicMs: 1, threadId: actual.threadId!, turnId: actual.turnId!, status: 'completed' },
      { type: 'ack.withheld_then_disconnected', at: 2, monotonicMs: 2 }] };
  return { before, after, fault };
}

describe('P8 real fault harness guards and independent evidence checks (offline)', () => {
  it('requires opt-in, absolute paths and exact nonduplicated switches', () => {
    expect(() => parseP8FaultArgs(['--codex', '/bin/codex', '--data-dir', '/private/tmp/new'])).toThrow('P8_LIVE_OPT_IN_REQUIRED');
    expect(() => parseP8FaultArgs(['--live', '--codex', 'relative', '--data-dir', '/private/tmp/new'])).toThrow('P8_ABSOLUTE_PATHS_REQUIRED');
    expect(() => parseP8FaultArgs(['--live', '--live'])).toThrow('P8_ARGUMENTS_INVALID');
    expect(() => parseP8FaultArgs(['--live', '--reuse', '/existing'])).toThrow('P8_ARGUMENTS_INVALID');
    expect(() => parseP8FaultArgs(['--live', '--codex', '/bin/codex', '--data-dir', '/private/tmp/new', '--scenario', '../../escape'])).toThrow('P8_SCENARIO_INVALID');
    expect(parseP8FaultArgs(['--live', '--codex', '/bin/codex', '--data-dir', '/private/tmp/new', '--scenario', 'peer_reply_ack']))
      .toEqual({ live: true, codexBin: '/bin/codex', dataDir: '/private/tmp/new', scenario: 'peer_reply_ack' });
  });
  it('rejects a direct API path-like scenario before any filesystem or process action', async () => {
    await expect(runP8FaultLive({ live: true, dataDir: '/nonexistent/never-create', codexBin: '/nonexistent/never-execute',
      scenario: '../../escape' as P8FaultScenario })).rejects.toMatchObject({ code: 'P8_SCENARIO_INVALID' });
  });
  it.each(['peer_reply_ack', 'adoption_ack'] as const)('accepts exact %s recovery without executing another turn', scenario => {
    const f = recoveryFixture(scenario);
    expect(checkP8FaultRecovery(scenario, f.before, f.after, f.fault, 5, 5, 5, 5)).toMatchObject({ exactlyOneReply: true, committedToolBodiesUnchanged: true });
    expect(() => checkP8FaultRecovery(scenario, f.before, f.after, f.fault, 5, 6, 5, 5)).toThrow('P8_RECONCILE_STARTED_WORK');
    expect(() => checkP8FaultRecovery(scenario, f.before, f.after, f.fault, 5, 5, 5, 6)).toThrow('P8_RECONCILE_STARTED_WORK');
    f.after.commands.at(-1)!.clientMessageId = 'replaced';
    expect(() => checkP8FaultRecovery(scenario, f.before, f.after, f.fault, 5, 5, 5, 5)).toThrow('P8_RECOVERY_IDENTITY_CHANGED');
  });
  it('requires a genuinely completed native turn, not a failed terminal', () => {
    const f = recoveryFixture('peer_reply_ack'); f.fault.events[0].status = 'failed';
    expect(() => checkP8FaultRecovery('peer_reply_ack', f.before, f.after, f.fault, 5, 5, 5, 5)).toThrow('P8_GENUINE_TERMINAL_MISSING');
  });
  it.each(['peer_reply_ack', 'adoption_ack'] as const)('rejects task or artifact mutation during %s recovery', scenario => {
    const f = recoveryFixture(scenario); f.after.tasks[1].workerRound!++;
    expect(() => checkP8FaultRecovery(scenario, f.before, f.after, f.fault, 5, 5, 5, 5)).toThrow('P8_RECOVERY_REWROTE_TOOL_EFFECTS');
  });
  it('rejects duplicate recovered replies and duplicated adoptions', () => {
    const peer = recoveryFixture('peer_reply_ack'); peer.after.peerReplies!.push(structuredClone(peer.after.peerReplies![0]));
    expect(() => checkP8FaultRecovery('peer_reply_ack', peer.before, peer.after, peer.fault, 5, 5, 5, 5)).toThrow('P8_REPLY_RECOVERY_INVALID');
    const adopt = recoveryFixture('adoption_ack'); adopt.after.peerReviews!.push(structuredClone(adopt.after.peerReviews![0]));
    expect(() => checkP8FaultRecovery('adoption_ack', adopt.before, adopt.after, adopt.fault, 6, 6, 6, 6)).toThrow('P8_RECOVERY_REWROTE_TOOL_EFFECTS');
  });
  it('checks eight genuine turns, both artifacts and every digest through the formal answer', () => {
    const f = fixture();
    expect(checkP8FinalClaims(f.snapshot, f.trace)).toMatchObject({ commands: 8, mainTurns: 4, ordinaryWorkerTurns: 3, consultationTurns: 1,
      finalArtifacts: 2, claims: { revenue: 400, cost: 270, profit: 130 }, exactPeerAndAnswerDigests: true, reportDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  });
  it.each([
    ['wrong profit', 'P8_CLAIM_ARITHMETIC_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.run.finalReport = '{"revenue":400,"cost":270,"profit":150}'; }],
    ['no main arithmetic', 'P8_MAIN_INDEPENDENT_CHECK_MISSING', (f: ReturnType<typeof fixture>) => { f.snapshot.run.ownContribution = 'Copied worker result'; }],
    ['cost leaked to initial profit task', 'P8_INITIAL_COST_LEAKED', (f: ReturnType<typeof fixture>) => { Object.assign(f, fixture('Revenue 400; Cost270.')); }],
    ['reused target thread', 'P8_THREAD_ISOLATION_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.commands[4].threadId = f.snapshot.commands[1].threadId; }],
    ['request digest changed', 'P8_REQUEST_DIGEST_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.peerConsultations![0].sha256 = '0'.repeat(64); }],
    ['peer digest changed', 'P8_PEER_REPLY_DIGEST_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.peerReplies![0].sha256 = '0'.repeat(64); }],
    ['review digest changed', 'P8_PEER_REVIEW_DIGEST_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.peerReviews![0].sha256 = '0'.repeat(64); }],
    ['answer digest changed', 'P8_ANSWER_DIGEST_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.clarifications![0].sha256 = '0'.repeat(64); }],
    ['target task changed', 'P8_TARGET_CONTEXT_CHANGED', (f: ReturnType<typeof fixture>) => { f.snapshot.tasks[0].instruction += ' changed'; }],
    ['peer became artifact', 'P8_CONSULTATION_CREATED_ARTIFACT', (f: ReturnType<typeof fixture>) => { f.snapshot.artifacts.push({ ...f.snapshot.artifacts[0], id: 'bad', commandId: 'peer' }); }],
    ['missing peer provenance', 'P8_CONTINUATION_CONTEXT_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.commands[6].input = '{"clarifications":[]}'; }],
    ['profit artifact changed', 'P8_ARTIFACT_BINDING_INVALID', (f: ReturnType<typeof fixture>) => { f.snapshot.artifacts[1].sha256 = '0'.repeat(64); }],
    ['replayed model turn', 'P8_REAL_TURN_NOT_UNIQUE', (f: ReturnType<typeof fixture>) => { f.trace.push(structuredClone(f.trace.find(row => row.type === 'turn/start')!)); }],
    ['continuation before main settled', 'P8_PEER_EVENT_ORDER', (f: ReturnType<typeof fixture>) => { f.snapshot.events.at(-1)!.sequence = 7; }],
  ] as const)('rejects %s', (_name, code, mutate) => {
    const f = fixture(); mutate(f); expect(() => checkP8FinalClaims(f.snapshot, f.trace)).toThrow(code);
  });
});


describe('P8 arithmetic evidence recognizes equivalent, actually correct equations', () => {
  it.each([
    '70 + 150 + 50 = 270.',
    '70+150=220, 220+50=270',
    '５０＋７０＝１２０；１２０＋１５０＝２７０。',
    '150 + 50 = 200; 70 + 200 = 270',
    'Total cost = 70 + 150 + 50 = 270.',
    '70 + 150 + 50 = 220 + 50 = 270.',
    '总成本＝７０＋１５０＋５０＝２２０＋５０＝２７０。',
    '270 = 70 + 150 + 50',
  ])('accepts complete or two-step addition: %s', value => {
    expect(hasP8CostArithmetic(value)).toBe(true);
  });
  it.each([
    'Cost is 270.', '70+150=220', '70+150=230, 230+50=270', '70+150=220, 220+50=280',
    '70+150+50=2700', '70+150+50=270.5', '170-70+150+50=270', '70+150+50=270+9',
    '70+150=220, 200+70=270', '７０＋１５０＝２３０；２３０＋５０＝２７０',
    '70+150+50 = 230+50 = 270', '70+150+50 = 220+50 = 280',
    '70+150+50 = 0 = 270', '0 = 70+150+50 = 270',
    '70+150+50=270e1', '1e70+150+50=270',
  ])('rejects missing, disconnected or false cost arithmetic: %s', value => {
    expect(hasP8CostArithmetic(value)).toBe(false);
  });
  it.each([
    '400 - 270 = 130; 270 + 130 = 400.',
    '４００−２７０＝１３０；１３０＋２７０＝４００。',
    'Profit = revenue - cost = 400 - 270 = 130. Reverse check = 270 + 130 = 400.',
    '利润＝收入−成本＝４００−２７０＝１３０；反算＝１３０＋２７０＝４００。',
  ])('accepts subtraction and reverse addition after symbol normalization: %s', value => {
    expect(hasP8ProfitArithmetic(value, true)).toBe(true);
  });
  it.each([
    'Profit130; reverse400.', '400−270＝140，130＋270＝400', '400−270＝130，130＋270＝410',
    '400−270＝1300，130＋270＝400', '400−270＝130.5，130＋270＝400',
    '400−270＝130，130＋270＝400+1', '400−270＝130',
    '140 = 400 - 270 = 130; 270 + 130 = 400.',
    '0 = 400 - 270 = 130; 270 + 130 = 400.',
    '0.400 - 270 = 130; 270 + 130 = 400.',
    '400 - 270 = 130.0; 270 + 130 = 400.',
    'Profit = revenue - cost = 400 - 270 = 140; 270 + 130 = 400.',
    '400 - 270 = 140 = 130; 270 + 130 = 400.',
  ])('rejects false or missing reverse checks: %s', value => {
    expect(hasP8ProfitArithmetic(value, true)).toBe(false);
  });
  it('checks normalized main equations through the complete independent final evidence verifier', () => {
    const f = fixture(); f.snapshot.run.ownContribution = '我复算４００−２７０＝１３０；反算１３０＋２７０＝４００。';
    expect(checkP8FinalClaims(f.snapshot, f.trace).independentMainArithmetic).toBe(true);
  });
});
