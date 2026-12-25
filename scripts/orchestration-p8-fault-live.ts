/** Explicit real-model API fault exercise. Never imported by the production service. */
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { OrchestrationDetail } from '../src/shared/orchestration.js';
import type { OwnedCodexDependencies } from '../src/server/orchestration/codex-adapter.js';
import type { AdapterFactory } from '../src/server/orchestration/runtime.js';
import type { OrchestrationService } from '../src/server/orchestration/service.js';
import type { ClarificationRecord, CommandRecord, RunSnapshot, UserInputRecord, UserInputResolutionRecord, PeerConsultationRecord, PeerReplyRecord, PeerReviewRecord } from '../src/server/orchestration/types.js';
import { checkP3ProcessAudits, readP3Snapshot } from './orchestration-p3-live.ts';
import { createP4FaultGate, type P4FaultEvidence } from './orchestration-p4-faults.ts';

export const P8_FAULT_SCENARIOS = ['peer_reply_ack', 'adoption_ack'] as const;
export type P8FaultScenario = typeof P8_FAULT_SCENARIOS[number];
export interface P8FaultOptions { live: true; dataDir: string; codexBin: string; scenario?: P8FaultScenario }
export const P8_FAULT_OBJECTIVE = `Controlled synthetic peer-consultation exercise. Use delegated mode and exactly TWO independent tasks with no dependencies: taskKey cost (verification) checks the three confirmed cost entries 70, 150 and 50, and returns kind=result with answer a JSON string containing exactly numeric cost, and evidence showing the explicit addition; taskKey profit (analysis) is given revenue 400 ONLY and must ask a clarification for the missing confirmed total cost before calculating profit. Do not leak the cost entries, total or expected profit into the initial profit instruction or acceptance. Its acceptance requires a confirmed cost and a final answer JSON string with exactly numeric revenue, cost, profit; evidence must show its subtraction equation. Dispatch both independent initial workers together. You must personally check the cost result and accept it. For this exercise the user explicitly requests a bounded consultation with the accepted cost task's frozen context: after cost acceptance, call consult_peer for the profit question using the exact cost task and accepted result, then yield waiting. Do not answer_question directly or use user input. After a supported peer answer, personally verify it and use review_peer decision=adopt with a precise formal cost answer and explicit addition check, then yield waiting. Let the original profit task continue in a new worker round. Finally verify and accept its profit artifact, complete with report exactly a JSON object containing numeric revenue, cost, profit (no markdown), and ownContribution showing your independently recomputed subtraction and reverse addition as explicit equations. Exactly two tasks, no revisions, cancellations, replacements or task retries. A consultation is not an artifact or a task continuation. No files, network or extra tools.`;

const failure = (code: string) => Object.assign(new Error(code), { code });
function ensure(value: unknown, code: string): asserts value { if (!value) throw failure(code); }
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const jsonHash = (value: unknown) => hash(JSON.stringify(value));
const safeCode = (error: unknown) => {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test(code) ? code : 'P8_FAULT_EXECUTION_FAILED';
};
const arithmeticText = (value: string) => value.normalize('NFKC').replace(/[−﹣]/gu, '-');
/** Read literal integer equations only; never evaluate model-produced code. */
function equations(value: string) {
  const text = arithmeticText(value), result: { terms: number[]; operators: string[]; value: number }[] = [];
  // Capture the whole numeric equality chain so an incorrect earlier or middle
  // expression cannot be discarded in favour of a valid-looking suffix.
  for (const match of text.matchAll(/\d+(?:\s*[+-]\s*\d+)*(?:\s*=\s*\d+(?:\s*[+-]\s*\d+)*)+/gu)) {
    const before = text.slice(0, match.index).trimEnd(), after = text.slice(match.index! + match[0].length).trimStart();
    const symbolicPrefix = /[\p{L}_][\p{L}\p{N}_]*\s*=$/u.test(before);
    if (/[\d.+\-*/]$/u.test(before) || /\d[eE][+-]?$/u.test(before) || before.endsWith('=') && !symbolicPrefix
      || /^(?:\d|\.\d|[+\-*/=]|[eE][+-]?\d)/u.test(after)) continue;
    const chain = match[0].split('=').map(expression => {
      const parts = expression.match(/\d+|[+-]/gu)!;
      const terms = parts.filter((_part, index) => index % 2 === 0).map(Number), operators = parts.filter((_part, index) => index % 2 === 1);
      const value = terms.slice(1).reduce((total, term, index) => operators[index] === '+' ? total + term : total - term, terms[0]);
      return { terms, operators, value };
    });
    if (chain.some(expression => ![...expression.terms, expression.value].every(Number.isSafeInteger) || expression.value !== chain[0].value)) continue;
    result.push(...chain.filter(expression => expression.operators.length > 0));
  }
  return result;
}
const sameTerms = (actual: number[], expected: number[]) => actual.length === expected.length
  && [...actual].sort((a, b) => a - b).every((term, index) => term === [...expected].sort((a, b) => a - b)[index]);
export function hasP8CostArithmetic(text: string): boolean {
  const additions = equations(text).filter(equation => equation.operators.every(operator => operator === '+'));
  const has = (terms: number[], value: number) => additions.some(equation => equation.value === value && sameTerms(equation.terms, terms));
  if (has([70, 150, 50], 270)) return true;
  return [[70, 150, 50], [70, 50, 150], [150, 50, 70]].some(([a, b, remaining]) => has([a, b], a + b) && has([a + b, remaining], 270));
}
export function hasP8ProfitArithmetic(text: string, requireReverse = false): boolean {
  const parsed = equations(text);
  return parsed.some(equation => equation.terms.length === 2 && equation.terms[0] === 400 && equation.terms[1] === 270
    && equation.operators.join('') === '-' && equation.value === 130)
    && (!requireReverse || parsed.some(equation => equation.operators.join('') === '+' && sameTerms(equation.terms, [270, 130]) && equation.value === 400));
}
function save(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(temporary, path);
}
function newDirectory(path: string) {
  ensure(isAbsolute(path) && !existsSync(path), 'P8_NEW_ABSOLUTE_DIRECTORY_REQUIRED');
  for (let current = path; ; current = dirname(current)) {
    ensure(!existsSync(current) || !lstatSync(current).isSymbolicLink(), 'P8_SYMLINK_REJECTED');
    ensure(!existsSync(join(current, 'orchestration.sqlite')) && !existsSync(join(current, 'run.json')), 'P8_EXISTING_RUN_REJECTED');
    if (dirname(current) === current) break;
  }
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  ensure(stat.isDirectory() && !(stat.mode & 0o077) && (!process.getuid || stat.uid === process.getuid()), 'P8_PRIVATE_DIRECTORY_REQUIRED');
}
async function bounded<T>(promise: Promise<T>, ms: number, code: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_yes, no) => { timer = setTimeout(() => no(failure(code)), ms); })]); }
  finally { clearTimeout(timer); }
}
export function parseP8FaultArgs(args: string[]): P8FaultOptions {
  const values = new Map<string, string>();
  let live = false;
  for (let n = 0; n < args.length; n++) {
    const key = args[n];
    if (key === '--live' && !live) { live = true; continue; }
    ensure(['--data-dir', '--codex', '--scenario'].includes(key) && !values.has(key), 'P8_ARGUMENTS_INVALID');
    const value = args[++n]; ensure(value && !value.startsWith('--'), 'P8_ARGUMENTS_INVALID'); values.set(key, value);
  }
  ensure(live, 'P8_LIVE_OPT_IN_REQUIRED');
  const dataDir = values.get('--data-dir'), codexBin = values.get('--codex'), scenario = values.get('--scenario');
  ensure(dataDir && codexBin && isAbsolute(dataDir) && isAbsolute(codexBin), 'P8_ABSOLUTE_PATHS_REQUIRED');
  ensure(scenario === undefined || P8_FAULT_SCENARIOS.includes(scenario as P8FaultScenario), 'P8_SCENARIO_INVALID');
  return { live: true, dataDir: resolve(dataDir), codexBin, ...(scenario ? { scenario: scenario as P8FaultScenario } : {}) };
}

interface Receipt { kind: string; requestId: string; response: unknown }
interface ReadState { snapshot: RunSnapshot; receipts: Receipt[]; acceptance: OrchestrationDetail['run']['acceptance']; taskBytes: Record<string, string>; artifactBytes: Record<string, string> }
/** Call only after waitForIdle or close. The application Store is never opened by the observer. */
function readState(database: string, runId: string): ReadState {
  const snapshot = readP3Snapshot(database, runId);
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    snapshot.clarifications = db.prepare('SELECT body FROM clarifications WHERE run_id=? ORDER BY rowid').all(runId).map(row => JSON.parse(String(row.body)) as ClarificationRecord);
    snapshot.userInputs = db.prepare('SELECT body FROM user_inputs WHERE run_id=? ORDER BY rowid').all(runId).map(row => JSON.parse(String(row.body)) as UserInputRecord);
    snapshot.userInputResolutions = db.prepare('SELECT body FROM user_input_resolutions WHERE run_id=? ORDER BY rowid').all(runId).map(row => JSON.parse(String(row.body)) as UserInputResolutionRecord);
    snapshot.peerConsultations = db.prepare('SELECT body FROM peer_consultations WHERE run_id=? ORDER BY rowid').all(runId).map(row => JSON.parse(String(row.body)) as PeerConsultationRecord);
    snapshot.peerReplies = db.prepare('SELECT body FROM peer_replies WHERE run_id=? ORDER BY rowid').all(runId).map(row => JSON.parse(String(row.body)) as PeerReplyRecord);
    snapshot.peerReviews = db.prepare('SELECT body FROM peer_reviews WHERE run_id=? ORDER BY rowid').all(runId).map(row => JSON.parse(String(row.body)) as PeerReviewRecord);
    const taskBytes = Object.fromEntries(db.prepare('SELECT id,body FROM tasks WHERE run_id=?').all(runId).map(row => [String(row.id), String(row.body)]));
    const artifactBytes = Object.fromEntries(db.prepare('SELECT id,body FROM artifacts WHERE run_id=?').all(runId).map(row => [String(row.id), String(row.body)]));
    const receipts = db.prepare('SELECT kind,request_id,response FROM tool_requests WHERE run_id=? ORDER BY rowid').all(runId)
      .map(row => ({ kind: String(row.kind), requestId: String(row.request_id), response: JSON.parse(String(row.response)) }));
    const acceptance = db.prepare('SELECT body FROM ui_acceptances WHERE run_id=?').get(runId);
    return { snapshot, receipts, taskBytes, artifactBytes, acceptance: acceptance ? JSON.parse(String(acceptance.body)) : null };
  } finally { db.close(); }
}
export interface P8Trace {
  type: 'runTurn' | 'turn/start' | 'turn/ack' | 'turn.started' | 'turn.completed';
  phase: string; commandId: string; role: 'main' | 'worker'; workerRound?: number; kind?: 'consultation'; consultationId?: string; consultationAttempt?: 1 | 2;
  at: number; threadId: string; clientMessageId: string; turnId?: string; status?: string;
  /** Bounded native diagnostics, retained only in private evidence. */
  terminalError?: unknown;
}
function commandIdentity(command: CommandRecord) {
  return { id: command.id, clientMessageId: command.clientMessageId, threadId: command.threadId, taskId: command.taskId,
    attempt: command.attempt, taskRevision: command.taskRevision, workerRound: command.workerRound, input: command.input,
    role: command.role, dedupeKey: command.dedupeKey, workerProtocol: command.workerProtocol,
    dependencyBindings: command.dependencyBindings, clarificationBindings: command.clarificationBindings,
    kind: command.kind, consultationId: command.consultationId, consultationAttempt: command.consultationAttempt };
}
function contextJson(input: string): Record<string, any> {
  try { return JSON.parse(input.trim().split('\n').at(-1)!); }
  catch { throw failure('P8_CONTEXT_INVALID'); }
}
function questionIdentity(question: ClarificationRecord) {
  const { status: _status, reply: _reply, sha256: _sha, ...identity } = question; return identity;
}
/** Independently recompute the persisted peer -> main answer chain; no Store helpers. */
function peerChain(snapshot: RunSnapshot, reviewed: boolean) {
  const request = snapshot.peerConsultations?.[0], reply = snapshot.peerReplies?.[0], review = snapshot.peerReviews?.[0];
  const question = snapshot.clarifications?.[0];
  ensure(snapshot.peerConsultations?.length === 1 && request && snapshot.clarifications?.length === 1 && question
    && request.runId === snapshot.run.id && request.questionId === question.id && request.sourceTaskId === question.taskId
    && request.targetTaskId !== request.sourceTaskId && request.context.question.status === 'pending' && request.context.question.reply === null
    && jsonHash(questionIdentity(request.context.question)) === jsonHash(questionIdentity(question)), 'P8_REQUEST_BINDING_INVALID');
  const sourceTask = snapshot.tasks.find(task => task.id === request.sourceTaskId), targetTask = snapshot.tasks.find(task => task.id === request.targetTaskId);
  const targetArtifact = snapshot.artifacts.find(artifact => artifact.id === request.targetResultId);
  ensure(sourceTask && targetTask?.status === 'accepted' && targetArtifact && targetTask.resultId === targetArtifact.id
    && targetArtifact.taskId === targetTask.id && targetArtifact.content === snapshot.commands.find(command => command.id === targetArtifact.commandId)?.output
    && targetArtifact.sha256 === hash(targetArtifact.content) && jsonHash(targetTask) === jsonHash(request.context.targetTask)
    && jsonHash(targetArtifact) === jsonHash(request.context.targetArtifact), 'P8_TARGET_CONTEXT_CHANGED');
  const contract = ({ status: _status, resultId: _result, workerRound: _round, ...value }: typeof sourceTask) => value;
  ensure(jsonHash(contract(sourceTask)) === jsonHash(contract(request.context.sourceTask)) && request.context.sourceTask.status === 'queued'
    && request.context.sourceTask.workerRound === 0 && sourceTask.revision === question.taskRevision && sourceTask.attempt === question.attempt,
  'P8_SOURCE_CONTRACT_CHANGED');
  const { sha256: _requestSha, ...requestBody } = request;
  ensure(request.sha256 === jsonHash(requestBody), 'P8_REQUEST_DIGEST_INVALID');
  const targetContext = contextJson(request.context.targetContext);
  ensure(targetContext.taskId === targetTask.id && targetContext.instruction === targetTask.instruction && targetContext.acceptance === targetTask.acceptance,
    'P8_FROZEN_CONTEXT_INVALID');
  const command = snapshot.commands.find(value => value.kind === 'consultation');
  ensure(command && snapshot.commands.filter(value => value.kind === 'consultation').length === 1 && command.role === 'worker'
    && command.workerProtocol === 'consultation-v1' && command.consultationId === request.id && command.consultationAttempt === 1
    && command.taskId === targetTask.id && command.taskRevision === targetTask.revision && command.attempt === targetTask.attempt
    && command.workerRound === targetTask.workerRound && command.status === 'completed', 'P8_CONSULTATION_COMMAND_INVALID');
  const binding = { taskId: targetTask.id, taskRevision: targetTask.revision, attempt: targetTask.attempt, resultId: targetArtifact.id, sha256: targetArtifact.sha256 };
  ensure(jsonHash(command.dependencyBindings) === jsonHash([binding])
    && jsonHash(command.clarificationBindings ?? []) === jsonHash(targetArtifact.clarificationBindings ?? []), 'P8_CONSULTATION_COMMAND_BINDING_INVALID');
  const context = contextJson(command.input);
  ensure(context.consultationId === request.id && context.requestSha256 === request.sha256 && context.questionId === question.id
    && context.reason === request.reason && jsonHash(context.question) === jsonHash(request.context.question)
    && jsonHash(context.sourceTask) === jsonHash(request.context.sourceTask) && jsonHash(context.targetTask) === jsonHash(targetTask)
    && jsonHash(context.targetArtifact) === jsonHash(targetArtifact) && context.targetContext === request.context.targetContext, 'P8_PEER_INPUT_BINDING_INVALID');
  ensure(snapshot.peerReplies?.length === 1 && reply && reply.consultationId === request.id && reply.runId === request.runId
    && reply.commandId === command.id && reply.consultationAttempt === 1 && reply.decision === 'answer'
    && /\b270\b/.test(arithmeticText(reply.text)) && hasP8CostArithmetic(reply.evidence), 'P8_PEER_REPLY_INVALID');
  const terminal = JSON.parse(command.output ?? 'null');
  ensure(terminal && Object.keys(terminal).sort().join(',') === 'consultationId,decision,evidence,text'
    && terminal.consultationId === request.id && terminal.decision === reply.decision
    && terminal.text?.trim() === reply.text && terminal.evidence?.trim() === reply.evidence
    && reply.terminalHash === jsonHash({ status: 'completed', text: command.output }), 'P8_PEER_TERMINAL_BINDING_INVALID');
  const { sha256: _replySha, ...replyBody } = reply;
  ensure(reply.sha256 === jsonHash({ requestSha256: request.sha256, reply: replyBody }), 'P8_PEER_REPLY_DIGEST_INVALID');
  ensure(!snapshot.artifacts.some(artifact => artifact.commandId === command.id), 'P8_CONSULTATION_CREATED_ARTIFACT');
  if (!reviewed) {
    ensure(snapshot.peerReviews?.length === 0 && question.status === 'pending' && question.reply === null && sourceTask.workerRound === 0,
      'P8_PEER_PREMATURE_CONTINUATION');
    return { request, reply, question, sourceTask, targetTask, targetArtifact, command, binding, review: undefined };
  }
  ensure(snapshot.peerReviews?.length === 1 && review && review.consultationId === request.id && review.runId === request.runId
    && review.replyId === reply.id && review.decision === 'adopt' && snapshot.commands.some(value => value.id === review.commandId && value.role === 'main'),
  'P8_PEER_REVIEW_BINDING_INVALID');
  const { sha256: _reviewSha, ...reviewBody } = review;
  ensure(review.sha256 === jsonHash({ requestSha256: request.sha256, replySha256: reply.sha256, review: reviewBody }), 'P8_PEER_REVIEW_DIGEST_INVALID');
  const peerBindings = [{ consultationId: request.id, replyId: reply.id, reviewId: review.id, sha256: review.sha256 }];
  ensure(question.status === 'answered' && question.reply?.decision === 'answer' && question.reply.commandId === review.commandId
    && question.reply.text === review.text && question.reply.createdAt === review.createdAt && /\b270\b/.test(arithmeticText(review.text))
    && jsonHash(question.reply.evidenceBindings) === jsonHash([binding]) && jsonHash(question.reply.peerBindings) === jsonHash(peerBindings)
    && sourceTask.workerRound === 1, 'P8_FORMAL_ANSWER_BINDING_INVALID');
  const answerBody = { id: question.id, runId: question.runId, taskId: question.taskId, taskRevision: question.taskRevision,
    attempt: question.attempt, workerRound: question.workerRound, sourceCommandId: question.sourceCommandId, question: question.question,
    status: question.status, createdAt: question.createdAt, reply: question.reply };
  ensure(question.sha256 === jsonHash(answerBody), 'P8_ANSWER_DIGEST_INVALID');
  return { request, reply, review, question, sourceTask, targetTask, targetArtifact, command, binding };
}
export function checkP8FaultRecovery(scenario: P8FaultScenario, before: RunSnapshot, after: RunSnapshot, fault: P4FaultEvidence,
  startsBefore: number, startsAfter: number, callsBefore: number, callsAfter: number) {
  const target = before.commands.find(command => command.status === 'unknown');
  ensure(target && before.commands.filter(command => command.status === 'unknown').length === 1 && target.turnId === null && target.output === null
    && (scenario === 'peer_reply_ack' ? target.kind === 'consultation' : target.role === 'main'), 'P8_ACK_LOSS_NOT_UNKNOWN');
  ensure(fault.mode === 'lost_ack' && fault.reached && !fault.truncated && fault.turnStartRequests === 1 && fault.acknowledgementsObserved === 1
    && fault.events.some(event => event.type === 'genuine.turn.completed' && event.status === 'completed' && event.turnId === fault.turnId)
    && fault.events.some(event => event.type === 'ack.withheld_then_disconnected'), 'P8_GENUINE_TERMINAL_MISSING');
  ensure(startsBefore === startsAfter && callsBefore === callsAfter, 'P8_RECONCILE_STARTED_WORK');
  ensure(jsonHash(before.commands.map(commandIdentity)) === jsonHash(after.commands.map(commandIdentity)), 'P8_RECOVERY_IDENTITY_CHANGED');
  const recovered = after.commands.find(command => command.id === target.id);
  ensure(recovered?.status === 'completed' && recovered.threadId === fault.threadId && recovered.turnId === fault.turnId
    && recovered.clientMessageId === fault.clientMessageId, 'P8_RECOVERY_REMOTE_BINDING');
  ensure(before.artifacts.length === 1 && jsonHash(before.artifacts) === jsonHash(after.artifacts)
    && jsonHash(before.tasks) === jsonHash(after.tasks) && jsonHash(before.clarifications) === jsonHash(after.clarifications)
    && jsonHash(before.peerConsultations) === jsonHash(after.peerConsultations)
    && jsonHash(before.peerReviews) === jsonHash(after.peerReviews)
    && jsonHash(before.userInputs) === jsonHash(after.userInputs) && jsonHash(before.userInputResolutions) === jsonHash(after.userInputResolutions),
  'P8_RECOVERY_REWROTE_TOOL_EFFECTS');
  if (scenario === 'peer_reply_ack') {
    ensure(before.commands.length === 5 && before.peerReplies?.length === 0 && after.peerReplies?.length === 1
      && after.peerReplies[0].commandId === target.id, 'P8_REPLY_RECOVERY_INVALID');
    peerChain(after, false);
  } else {
    ensure(before.commands.length === 6 && jsonHash(before.peerReplies) === jsonHash(after.peerReplies)
      && after.peerReviews?.length === 1 && after.peerReviews[0].commandId === target.id
      && JSON.parse(recovered.output ?? 'null').status === 'waiting', 'P8_ADOPTION_RECOVERY_INVALID');
    peerChain(after, true);
  }
  for (const command of before.commands.filter(command => command.id !== target.id)) {
    ensure(command.turnId === after.commands.find(value => value.id === command.id)?.turnId, 'P8_UNRELATED_TURN_CHANGED');
  }
  return { exactCommandAndClientRetained: true, exactRemoteTerminalRecovered: true, noTurnStartDuringReconcile: true,
    noRunTurnDuringReconcile: true, committedToolBodiesUnchanged: true, targetUnchanged: true,
    recoveredPhase: scenario, exactlyOneReply: true, noArtifactFromConsultation: true, adoptionRoundNotRepeated: scenario === 'adoption_ack' };
}
export function checkP8FinalClaims(snapshot: RunSnapshot, trace: P8Trace[]) {
  ensure(snapshot.run.status === 'completed' && snapshot.run.leadPolicy?.version === 4 && snapshot.run.strategy?.mode === 'delegated'
    && snapshot.run.peerPolicy?.version === 1 && snapshot.run.interaction?.version === 1 && snapshot.run.userInputPolicy?.version === 1,
  'P8_FINAL_PLAN_INVALID');
  ensure(snapshot.tasks.length === 2 && snapshot.tasks.every(task => task.status === 'accepted' && task.attempt === 1 && task.revision === 1
    && task.dependsOnTaskIds.length === 0) && snapshot.userInputs?.length === 0 && snapshot.userInputResolutions?.length === 0, 'P8_FINAL_TASK_INVALID');
  ensure(snapshot.commands.length === 8 && snapshot.commands.every(command => command.status === 'completed')
    && snapshot.commands.filter(command => command.role === 'main').length === 4
    && snapshot.commands.filter(command => command.role === 'worker' && !command.kind).length === 3
    && snapshot.commands.filter(command => command.kind === 'consultation').length === 1, 'P8_FINAL_COMMANDS_INVALID');
  const chain = peerChain(snapshot, true), { request, reply, review, question, sourceTask, targetTask, targetArtifact, command: peer } = chain;
  ensure(review, 'P8_PEER_REVIEW_BINDING_INVALID');
  const workers = snapshot.commands.filter(command => command.role === 'worker' && !command.kind);
  const main = snapshot.commands.filter(command => command.role === 'main');
  const initial = workers.find(command => command.taskId === sourceTask.id && command.workerRound === 0);
  const continuation = workers.find(command => command.taskId === sourceTask.id && command.workerRound === 1);
  const cost = workers.find(command => command.taskId === targetTask.id);
  ensure(initial && continuation && cost && targetTask.workerRound === 0 && main[1].id === request.requestedByCommandId
    && main[2].id === review.commandId && initial.id === question.sourceCommandId && cost.id === targetArtifact.commandId,
  'P8_COMMAND_CHAIN_INVALID');
  const isolated = [initial, continuation, cost, peer];
  ensure(main.every(command => command.threadId === snapshot.run.mainThreadId) && snapshot.run.mainThreadId
    && isolated.every(command => command.threadId && command.threadId !== snapshot.run.mainThreadId)
    && new Set(isolated.map(command => command.threadId)).size === 4, 'P8_THREAD_ISOLATION_INVALID');
  ensure(new Set(snapshot.commands.map(command => command.turnId)).size === 8 && snapshot.commands.every(command => command.turnId), 'P8_TURN_IDENTITY_INVALID');
  const initialContext = contextJson(initial.input);
  ensure(initialContext.instruction === sourceTask.instruction && initialContext.acceptance === sourceTask.acceptance
    && initialContext.dependencies?.length === 0 && initialContext.clarifications?.length === 0
    && Object.keys(initialContext.acceptedArtifacts ?? {}).length === 0, 'P8_INITIAL_CONTEXT_INVALID');
  ensure(!/(?<!\d)(270|130|70|150|50)(?!\d)/.test([initialContext.instruction, initialContext.acceptance].join('\n')), 'P8_INITIAL_COST_LEAKED');
  const initialOutput = JSON.parse(initial.output ?? 'null');
  ensure(initialOutput.kind === 'question' && initialOutput.taskId === sourceTask.id && initialOutput.attempt === 1
    && initialOutput.question?.trim() === question.question && initialOutput.answer === null && initialOutput.evidence === null, 'P8_QUESTION_OUTPUT_INVALID');
  const bindings = [{ questionId: question.id, sha256: question.sha256 }], context = contextJson(continuation.input);
  ensure(jsonHash(continuation.clarificationBindings) === jsonHash(bindings)
    && jsonHash(context.clarifications) === jsonHash([question])
    && jsonHash(context.peerEvidence?.[question.id]) === jsonHash([{ consultation: request, reply, review }])
    && jsonHash(context.acceptedArtifacts?.[targetArtifact.id]) === jsonHash(targetArtifact), 'P8_CONTINUATION_CONTEXT_INVALID');
  const artifact = snapshot.artifacts.find(value => value.taskId === sourceTask.id);
  ensure(snapshot.artifacts.length === 2 && artifact && artifact.commandId === continuation.id && artifact.id === sourceTask.resultId
    && artifact.workerRound === 1 && artifact.taskRevision === 1 && artifact.attempt === 1
    && artifact.sha256 === hash(artifact.content) && artifact.content === continuation.output
    && artifact.dependencyBindings.length === 0 && jsonHash(artifact.clarificationBindings) === jsonHash(bindings), 'P8_ARTIFACT_BINDING_INVALID');
  const costOutput = JSON.parse(targetArtifact.content), costClaim = JSON.parse(costOutput.answer);
  ensure(costOutput.kind === 'result' && costOutput.question === null && costOutput.taskId === targetTask.id && costOutput.attempt === 1
    && Object.keys(costClaim).join(',') === 'cost' && costClaim.cost === 70 + 150 + 50
    && hasP8CostArithmetic(costOutput.evidence), 'P8_COST_CLAIM_INVALID');
  const result = JSON.parse(artifact.content);
  ensure(result.kind === 'result' && result.question === null && result.taskId === sourceTask.id && result.attempt === 1
    && hasP8ProfitArithmetic(result.evidence), 'P8_PROFIT_EVIDENCE_INVALID');
  const checkClaim = (value: unknown) => {
    ensure(value !== null && typeof value === 'object' && !Array.isArray(value), 'P8_CLAIM_INVALID');
    const claim = value as Record<string, unknown>;
    ensure(Object.keys(claim).sort().join(',') === 'cost,profit,revenue' && claim.revenue === 400 && claim.cost === 70 + 150 + 50
      && claim.profit === 400 - (70 + 150 + 50), 'P8_CLAIM_ARITHMETIC_INVALID');
  };
  checkClaim(JSON.parse(result.answer)); checkClaim(JSON.parse(snapshot.run.finalReport!));
  const own = snapshot.run.ownContribution ?? '';
  ensure(hasP8ProfitArithmetic(own, true), 'P8_MAIN_INDEPENDENT_CHECK_MISSING');
  for (const command of snapshot.commands) {
    const events = trace.filter(event => event.commandId === command.id);
    for (const type of ['runTurn', 'turn/start', 'turn/ack', 'turn.completed'] as const) {
      const matches = events.filter(event => event.type === type);
      ensure(matches.length === 1 && matches[0].clientMessageId === command.clientMessageId && matches[0].threadId === command.threadId
        && (!['turn/ack', 'turn.completed'].includes(type) || matches[0].turnId === command.turnId)
        && (type !== 'turn.completed' || matches[0].status === 'completed'), 'P8_REAL_TURN_NOT_UNIQUE');
    }
  }
  ensure(trace.filter(event => event.type === 'turn/start').length === 8 && trace.filter(event => event.type === 'runTurn').length === 8, 'P8_EXTRA_TURN_STARTED');
  const once = (type: string, id?: string) => {
    const events = snapshot.events.filter(event => event.type === type && (id === undefined || event.payload.commandId === id));
    ensure(events.length === 1, 'P8_PEER_EVENT_ORDER'); return events[0].sequence;
  };
  const requested = once('peer.requested'), dispatched = once('command.dispatched', peer.id), replied = once('peer.replied');
  const reviewing = once('command.dispatched', review.commandId), answered = once('clarification.answered'), reviewed = once('peer.reviewed');
  const continuing = once('command.dispatched', continuation.id), settledMain = once('command.finished', review.commandId);
  ensure(once('clarification.requested') < requested && requested < dispatched && dispatched < replied && replied < reviewing
    && reviewing < answered && answered < reviewed && reviewed < settledMain && settledMain < continuing, 'P8_PEER_EVENT_ORDER');
  const accepted = snapshot.tasks.map(task => {
    const value = snapshot.artifacts.find(artifact => artifact.id === task.resultId)!;
    return { taskId: task.id, taskRevision: task.revision, attempt: task.attempt, resultId: value.id, sha256: value.sha256 };
  }).sort((a, b) => a.taskId.localeCompare(b.taskId));
  const reportDigest = jsonHash({ leadPolicy: snapshot.run.leadPolicy, strategy: snapshot.run.strategy, report: snapshot.run.finalReport,
    ownContribution: snapshot.run.ownContribution, accepted, interaction: snapshot.run.interaction, userInputPolicy: snapshot.run.userInputPolicy,
    peerPolicy: snapshot.run.peerPolicy, peerConsultations: [{ id: request.id, sha256: request.sha256 }], peerReplies: [{ id: reply.id, sha256: reply.sha256 }],
    peerReviews: [{ id: review.id, sha256: review.sha256 }], clarifications: [{ questionId: question.id, sha256: question.sha256 }], userInputs: [], userInputResolutions: [] });
  return { commands: 8, mainTurns: 4, ordinaryWorkerTurns: 3, consultationTurns: 1, questions: 1, consultations: 1, replies: 1, adoptions: 1,
    finalArtifacts: 2, uniqueRealTurns: true, mainThreadResumed: true, freshWorkerAndPeerThreads: true, noPeerArtifact: true,
    targetUnchanged: true, exactPeerAndAnswerDigests: true, exactArtifactDigests: true, fullContinuationProvenance: true,
    independentMainArithmetic: true, peerEventOrder: true, reportDigest, claims: { revenue: 400, cost: 270, profit: 130 } };
}

async function loadCompiled() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const modulePath = (name: string) => join(root, 'dist/server/server/orchestration', name + '.js');
  const names = ['service', 'owned-runtime', 'codex-adapter'];
  for (const name of names) ensure(existsSync(modulePath(name)), 'P8_COMPILED_BUILD_REQUIRED');
  const release = JSON.parse(readFileSync(join(root, 'dist/server/release-info.json'), 'utf8'));
  ensure(typeof release.buildId === 'string' && release.buildId.length > 0, 'P8_COMPILED_BUILD_REQUIRED');
  const [service, owned, adapter] = await Promise.all(names.map(name => import(pathToFileURL(modulePath(name)).href)));
  return { Service: service.OrchestrationService as typeof OrchestrationService,
    factory: owned.createOwnedAdapterFactory as typeof import('../src/server/orchestration/owned-runtime.js').createOwnedAdapterFactory,
    process: adapter.createOwnedProcess as NonNullable<OwnedCodexDependencies['processFactory']>,
    build: { id: release.buildId, moduleSha256: Object.fromEntries(names.map(name => [name, hash(readFileSync(modulePath(name)))])) } };
}
type Compiled = Awaited<ReturnType<typeof loadCompiled>>;
async function runScenario(options: P8FaultOptions, scenario: P8FaultScenario, compiled: Compiled) {
  const directory = join(options.dataDir, scenario); newDirectory(directory);
  const dataDir = join(directory, 'runtime'), dbPath = join(dataDir, 'orchestration.sqlite');
  const evidence: Record<string, unknown> = { schemaVersion: 1, scenario, passed: false, startedAt: Date.now(), compiledBuild: compiled.build,
    scope: 'Real owned Codex, compiled service, API control, genuine peer or adoption-main ACK withheld until real terminal; no browser or production fault switch.' };
  const trace: P8Trace[] = [], processes: { commandId: string; pid: number; auditPath: string }[] = [];
  let phase = 'create', traceError = false, target: string | undefined, targetSelected = false;
  let targetBaseline: { taskId: string; artifactId: string; taskBytes: string; artifactBytes: string } | undefined;
  let service: OrchestrationService | undefined, runId = '', failed: unknown;
  const record = (event: P8Trace) => {
    if (trace.length >= 256) { traceError = true; return; }
    trace.push(event);
    try { save(join(directory, 'trace.private.json'), { events: trace, processes, truncated: traceError }); }
    catch { traceError = true; }
  };
  let gate: ReturnType<typeof createP4FaultGate>;
  const observedProcess = (command: CommandRecord): NonNullable<OwnedCodexDependencies['processFactory']> => async launch => {
    const connection = await compiled.process(launch), rpc = connection.rpc;
    const owned = connection.ownedProcess;
    if (owned) processes.push({ commandId: command.id, pid: owned.pid, auditPath: owned.auditPath });
    let threadId = '', clientMessageId = '';
    const event = (type: P8Trace['type'], extra: Partial<P8Trace> = {}) => record({ type, phase, at: Date.now(), commandId: command.id,
      role: command.role, workerRound: command.workerRound, kind: command.kind, consultationId: command.consultationId, consultationAttempt: command.consultationAttempt, threadId, clientMessageId, ...extra });
    const unsubscribe = rpc.onEvent(value => {
      if (!['turn/started', 'turn/completed'].includes(value.method)) return;
      const params = value.params as { threadId?: string; turn?: { id?: string; status?: string; error?: unknown } };
      if (!threadId || params?.threadId !== threadId || !params.turn?.id) return;
      let terminalError: unknown;
      if (value.method === 'turn/completed' && params.turn.error != null) {
        const serialized = JSON.stringify(params.turn.error);
        terminalError = Buffer.byteLength(serialized) <= 8192 ? params.turn.error : { truncated: true, bytes: Buffer.byteLength(serialized) };
      }
      event(value.method === 'turn/started' ? 'turn.started' : 'turn.completed', { turnId: params.turn.id, status: params.turn.status,
        ...(terminalError === undefined ? {} : { terminalError }) });
    });
    return { ...connection, rpc: {
      get cursor() { return rpc.cursor; },
      async request<T>(method: string, params?: unknown, requestOptions?: { timeoutMs?: number }): Promise<T> {
        if (method !== 'turn/start') return rpc.request<T>(method, params, requestOptions);
        const input = params as { threadId: string; clientUserMessageId: string };
        threadId = input.threadId; clientMessageId = input.clientUserMessageId; event('turn/start');
        const result = await rpc.request<T>(method, params, requestOptions);
        const response = result as { turn?: { id?: string; status?: string } };
        event('turn/ack', { turnId: response.turn?.id, status: response.turn?.status });
        return result;
      },
      notify: (method, params) => rpc.notify(method, params), onEvent: listener => rpc.onEvent(listener),
      waitForEvent: (predicate, waitOptions) => rpc.waitForEvent(predicate, waitOptions), close: () => rpc.close(),
    }, async stop() { unsubscribe(); await connection.stop(); } };
  };
  const makeService = () => {
    const base = compiled.factory({ dataDir, dbPath, codexBin: options.codexBin, adapterOptions: { turnTimeoutMs: 180000, rpcTimeoutMs: 30000 },
      dependenciesForCommand(command) {
        if (!targetSelected && (scenario === 'peer_reply_ack' ? command.kind === 'consultation' && phase === 'peerReply'
          : command.role === 'main' && phase === 'mainAdopt')) {
          targetSelected = true; target = command.id;
          gate = createP4FaultGate({ mode: 'lost_ack', evidencePath: join(directory, 'fault.private.json'), processFactory: observedProcess(command) });
          return { processFactory: gate.processFactory };
        }
        return { processFactory: observedProcess(command) };
      } });
    const factory: AdapterFactory = Object.assign((...args: Parameters<AdapterFactory>) => {
      const adapter = base(...args), original = adapter.runTurn.bind(adapter), command = args[0];
      adapter.runTurn = (request, accepted) => {
        record({ type: 'runTurn', phase, at: Date.now(), commandId: command.id, role: command.role, workerRound: command.workerRound, kind: command.kind, consultationId: command.consultationId, consultationAttempt: command.consultationAttempt,
          threadId: request.threadId, clientMessageId: request.clientMessageId });
        return original(request, accepted);
      };
      return adapter;
    }, { prepareRecovery: () => base.prepareRecovery() });
    return new compiled.Service({ dataDir, adapterFactory: factory });
  };
  const checkpoint = (name: string) => {
    const detail = service!.detail(runId); ensure(!detail.run.control.active, 'P8_CHECKPOINT_REQUIRES_IDLE');
    const state = readState(dbPath, runId);
    if (targetBaseline) ensure(state.taskBytes[targetBaseline.taskId] === targetBaseline.taskBytes
      && state.artifactBytes[targetBaseline.artifactId] === targetBaseline.artifactBytes, 'P8_TARGET_BYTES_CHANGED');
    save(join(directory, name + '.private.json'), { ...state, detail }); return state;
  };
  const resume = async (name: string, mode: 'step' | 'reconcile' = 'step', requestId = randomUUID()) => {
    phase = name; service!.resume(runId, { requestId, mode });
    await bounded(service!.waitForIdle(), 240000, 'P8_EXECUTION_TIMEOUT');
    ensure(!traceError, 'P8_TRACE_INCOMPLETE');
    const state = checkpoint(name);
    const failed = state.snapshot.commands.findLast(command => command.status === 'failed');
    if (failed) throw failure(failed.errorCode ?? 'P8_COMMAND_FAILED');
    return state;
  };
  const recover = async () => {
    const before = checkpoint('beforeRecovery'), fault = gate.snapshot();
    ensure(target && before.snapshot.commands.find(command => command.id === target)?.status === 'unknown', 'P8_FAULT_NOT_UNKNOWN');
    const beforeRetry = jsonHash(before);
    let rejected = false;
    try { service!.retry(runId, { requestId: randomUUID(), commandId: target, reason: 'Explicit negative test: unknown execution must never retry.' }); }
    catch (error) { rejected = safeCode(error) === 'RECONCILIATION_REQUIRED'; }
    ensure(rejected && jsonHash(readState(dbPath, runId)) === beforeRetry, 'P8_UNKNOWN_RETRY_CHANGED_STATE');
    let dispatchRejected = false;
    try { service!.resume(runId, { requestId: randomUUID(), mode: 'step' }); }
    catch (error) { dispatchRejected = safeCode(error) === 'RECONCILIATION_REQUIRED'; }
    ensure(dispatchRejected && jsonHash(readState(dbPath, runId)) === beforeRetry, 'P8_UNKNOWN_DISPATCH_CHANGED_STATE');
    const count = (type: P8Trace['type']) => trace.filter(event => event.type === type).length;
    const starts = count('turn/start'), calls = count('runTurn');
    phase = 'restart'; await service!.close(); service = makeService();
    const reopened = checkpoint('reopened');
    ensure(jsonHash(reopened.snapshot) === jsonHash(before.snapshot), 'P8_RESTART_MUTATED_COMMANDS');
    const requestId = randomUUID();
    const after = await resume('reconcileOnly', 'reconcile', requestId);
    evidence.recovery = checkP8FaultRecovery(scenario, before.snapshot, after.snapshot, fault, starts, count('turn/start'), calls, count('runTurn'));
    ensure(jsonHash(before.receipts) === jsonHash(after.receipts), 'P8_RECOVERY_TOOL_RECEIPTS_CHANGED');
    // Replay the same committed UI request: this must not run another reconciliation or model turn.
    const afterIdentity = jsonHash(after);
    service!.resume(runId, { requestId, mode: 'reconcile' }); await service!.waitForIdle();
    ensure(jsonHash(readState(dbPath, runId)) === afterIdentity && starts === count('turn/start') && calls === count('runTurn'), 'P8_RECOVERY_RECEIPT_REPLAY_MUTATED');
    evidence.unknownRetryRejected = true; evidence.unknownDispatchRejected = true; evidence.reconcileReceiptReplayIdempotent = true;
    evidence.genuineFault = fault;
  };
  try {
    service = makeService();
    ensure(service.capabilities().available && service.capabilities().coordination?.skill.version === 4, 'P8_COMPILED_POLICY_REQUIRED');
    runId = service.create({ requestId: randomUUID(), objective: P8_FAULT_OBJECTIVE, parallelWorkers: 2 }).run.id;
    const planned = await resume('planned');
    ensure(planned.snapshot.commands.length === 1 && planned.snapshot.commands[0].status === 'completed'
      && planned.snapshot.tasks.length === 2 && planned.snapshot.run.strategy?.mode === 'delegated', 'P8_PLAN_INVALID');
    const initial = await resume('initialWorkers');
    ensure(initial.snapshot.commands.length === 3 && initial.snapshot.clarifications?.length === 1
      && initial.snapshot.clarifications[0].status === 'pending' && initial.snapshot.artifacts.length === 1, 'P8_INITIAL_WORKERS_INVALID');
    const requested = await resume('mainRequest');
    ensure(requested.snapshot.commands.length === 4 && requested.snapshot.peerConsultations?.length === 1
      && requested.snapshot.peerReplies?.length === 0 && requested.snapshot.peerReviews?.length === 0, 'P8_REQUEST_NOT_PERSISTED');
    const request = requested.snapshot.peerConsultations[0];
    targetBaseline = { taskId: request.targetTaskId, artifactId: request.targetResultId,
      taskBytes: requested.taskBytes[request.targetTaskId], artifactBytes: requested.artifactBytes[request.targetResultId] };
    ensure(targetBaseline.taskBytes && targetBaseline.artifactBytes, 'P8_TARGET_BASELINE_MISSING');
    await resume('peerReply');
    if (scenario === 'peer_reply_ack') await recover();
    const replied = checkpoint('replyCommitted');
    ensure(replied.snapshot.commands.length === 5 && replied.snapshot.peerReplies?.length === 1
      && replied.snapshot.peerReviews?.length === 0 && replied.snapshot.clarifications?.[0].status === 'pending'
      && replied.snapshot.artifacts.length === 1 && replied.snapshot.tasks.find(task => task.id === request.sourceTaskId)?.workerRound === 0, 'P8_PEER_PREMATURE_CONTINUATION');
    peerChain(replied.snapshot, false);
    await resume('mainAdopt');
    if (scenario === 'adoption_ack') await recover();
    const adopted = checkpoint('adoptionCommitted');
    ensure(adopted.snapshot.commands.length === 6 && adopted.snapshot.peerReviews?.length === 1
      && adopted.snapshot.tasks.find(task => task.id === request.sourceTaskId)?.workerRound === 1
      && adopted.snapshot.artifacts.length === 1, 'P8_ADOPTION_NOT_PERSISTED');
    peerChain(adopted.snapshot, true);
    await resume('continuationWorker');
    const completed = await resume('mainCompleted');
    evidence.claims = checkP8FinalClaims(completed.snapshot, trace);
    evidence.targetBytesUnchanged = { taskSha256: hash(targetBaseline.taskBytes), artifactBodySha256: hash(targetBaseline.artifactBytes),
      checkedAtEveryIdlePhaseAfterRequest: true };
    ensure(completed.receipts.filter(receipt => receipt.kind === 'consult_peer').length === 1
      && completed.receipts.filter(receipt => receipt.kind === 'review_peer').length === 1
      && completed.receipts.filter(receipt => receipt.kind === 'answer_question').length === 0
      && completed.receipts.filter(receipt => receipt.kind === 'resolve_question').length === 0
      && completed.receipts.filter(receipt => receipt.kind === 'delegate').length === 2
      && completed.receipts.filter(receipt => receipt.kind === 'review').length === 2
      && completed.receipts.filter(receipt => receipt.kind === 'complete').length === 1, 'P8_TOOL_RECEIPT_COUNTS_INVALID');
    const detail = service.detail(runId);
    ensure(detail.run.control.canAccept && detail.reportDigest, 'P8_REPORT_NOT_ACCEPTABLE');
    ensure(detail.reportDigest === (evidence.claims as { reportDigest: string }).reportDigest, 'P8_FINAL_REPORT_DIGEST_INVALID');
    const acceptance = { requestId: randomUUID(), expectedRevision: detail.run.acceptance?.revision ?? 0, reportDigest: detail.reportDigest,
      decision: 'accept' as const, reason: 'Synthetic API harness acceptance after independently recomputing 400 - 270 = 130 and 270 + 130 = 400; not a real user browser acceptance.' };
    service.accept(runId, acceptance); service.accept(runId, acceptance);
    const accepted = checkpoint('accepted');
    ensure(accepted.acceptance?.decision === 'accept' && accepted.acceptance.reportDigest === detail.reportDigest
      && accepted.acceptance.revision === acceptance.expectedRevision + 1, 'P8_ACCEPTANCE_BINDING_INVALID');
    evidence.acceptance = { simulatedByHarness: true, digestMatched: true, revision: accepted.acceptance.revision, receiptReplayIdempotent: true };
    evidence.receiptCounts = Object.fromEntries([...new Set(accepted.receipts.map(row => row.kind))].map(kind => [kind, accepted.receipts.filter(row => row.kind === kind).length]));
  } catch (error) { failed = error; evidence.errorCode = safeCode(error); }
  finally {
    phase = 'cleanup';
    try { await bounded(service?.close() ?? Promise.resolve(), 60000, 'P8_CLEANUP_TIMEOUT'); }
    catch (error) { failed ??= error; evidence.cleanupErrorCode = safeCode(error); }
    try {
      ensure(!traceError, 'P8_TRACE_INCOMPLETE');
      if (runId) {
        const final = readState(dbPath, runId); save(join(directory, 'final.private.json'), final);
        evidence.processAudit = checkP3ProcessAudits(dataDir, final.snapshot);
        const audit = evidence.processAudit as { passed: boolean; processRecords: number };
        ensure(audit.passed && audit.processRecords === processes.length, 'P8_PROCESS_AUDIT_FAILED');
        if (!failed) ensure(processes.length === 18, 'P8_PROCESS_COUNT_INVALID');
      }
      ensure(processes.length > 0 && new Set(processes.map(item => item.auditPath)).size === processes.length, 'P8_PROCESS_TRACE_INVALID');
      for (const processRecord of processes) {
        const audit = JSON.parse(readFileSync(processRecord.auditPath, 'utf8'));
        ensure(audit.pid === processRecord.pid && audit.processGroupId === processRecord.pid && audit.controller?.pid === process.pid
          && audit.exitObserved === true && audit.processGroupAbsent === true && audit.closedAt >= audit.spawnedAt, 'P8_PROCESS_EXIT_UNCONFIRMED');
        let absent = false;
        try { process.kill(-processRecord.pid, 0); } catch (error) { absent = (error as NodeJS.ErrnoException).code === 'ESRCH'; }
        ensure(absent, 'P8_PROCESS_GROUP_PRESENT');
      }
      evidence.allCreatedProcesses = { count: processes.length, uniqueAuditPaths: true, exited: true, groupsAbsent: true };
    } catch (error) { failed ??= error; evidence.auditErrorCode = safeCode(error); }
    evidence.passed = !failed; evidence.finishedAt = Date.now();
    evidence.nativeTerminalFailures = trace.filter(event => event.type === 'turn.completed' && event.status !== 'completed');
    save(join(directory, 'trace.private.json'), { events: trace, processes, truncated: traceError });
    save(join(directory, 'evidence.private.json'), evidence);
  }
  if (failed) throw failed;
  return { scenario, passed: true, claims: evidence.claims, recovery: evidence.recovery,
    unknownRetryRejected: true, unknownDispatchRejected: true, processAudit: evidence.processAudit, allCreatedProcesses: evidence.allCreatedProcesses };
}

export async function runP8FaultLive(options: P8FaultOptions) {
  ensure(options.live === true, 'P8_LIVE_OPT_IN_REQUIRED');
  ensure(options.scenario === undefined || P8_FAULT_SCENARIOS.includes(options.scenario), 'P8_SCENARIO_INVALID');
  ensure(isAbsolute(options.codexBin), 'P8_ABSOLUTE_PATHS_REQUIRED');
  accessSync(options.codexBin, constants.X_OK);
  const binary = realpathSync(options.codexBin); ensure(lstatSync(binary).isFile(), 'P8_BINARY_INVALID');
  newDirectory(options.dataDir);
  const evidence: Record<string, unknown> = { schemaVersion: 1, startedAt: Date.now(), passed: false, binarySha256: hash(readFileSync(binary)), cases: [] };
  try {
    const compiled = await loadCompiled(); evidence.compiledBuild = compiled.build;
    for (const scenario of options.scenario ? [options.scenario] : P8_FAULT_SCENARIOS) {
      const result = await runScenario({ ...options, codexBin: binary }, scenario, compiled);
      (evidence.cases as unknown[]).push(result);
      process.stdout.write(JSON.stringify({ type: 'p8.fault.passed', ...result }) + '\n');
    }
    evidence.passed = true;
  } catch (error) { evidence.errorCode = safeCode(error); throw error; }
  finally { evidence.finishedAt = Date.now(); save(join(options.dataDir, 'evidence.private.json'), evidence); }
  return evidence;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await runP8FaultLive(parseP8FaultArgs(process.argv.slice(2))); }
  catch (error) { process.stderr.write(JSON.stringify({ type: 'p8.fault.failed', code: safeCode(error) }) + '\n'); process.exitCode = 1; }
}
