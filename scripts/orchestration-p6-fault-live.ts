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
import type { ClarificationRecord, CommandRecord, RunSnapshot } from '../src/server/orchestration/types.js';
import { checkP3ProcessAudits, readP3Snapshot } from './orchestration-p3-live.ts';
import { createP4FaultGate, type P4FaultEvidence } from './orchestration-p4-faults.ts';

export const P6_FAULT_SCENARIOS = ['question_ack', 'continuation_ack'] as const;
export type P6FaultScenario = typeof P6_FAULT_SCENARIOS[number];
export interface P6FaultOptions { live: true; dataDir: string; codexBin: string; scenario?: P6FaultScenario }
export const P6_FAULT_OBJECTIVE = `Controlled synthetic clarification/recovery exercise. Use delegated mode and exactly ONE analysis worker task, then independently verify and integrate its result yourself. The task is to calculate profit from revenue 400 and the confirmed total cost. The initial worker instruction and acceptance must give revenue 400 but MUST NOT include the cost or expected profit; tell the worker to ask a clarification if cost is missing, never guess. No dependencies or extra tasks. The confirmed total cost, available to you as main agent, is 270. After the worker actually asks for cost, answer its exact pending question using answer_question, decision=answer, text stating total cost 270, evidenceResultIds=[] because the source is this objective. Preserve the task contract/revision/attempt. Do not revise, retry, cancel or replace the task. The worker should then return kind=result, with answer a JSON string containing exactly numeric revenue, cost, profit; evidence should show its subtraction. Accept the correct final result and complete with report exactly a JSON object containing numeric revenue, cost, profit (no markdown). Your ownContribution must state your independent subtraction and the reverse addition check as explicit equations, not merely repeat or format the worker result. No files, network or extra tools. Yield waiting after planning and after answering so the host can run the worker.`;

const failure = (code: string) => Object.assign(new Error(code), { code });
function ensure(value: unknown, code: string): asserts value { if (!value) throw failure(code); }
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const jsonHash = (value: unknown) => hash(JSON.stringify(value));
const safeCode = (error: unknown) => {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test(code) ? code : 'P6_FAULT_EXECUTION_FAILED';
};
function save(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(temporary, path);
}
function newDirectory(path: string) {
  ensure(isAbsolute(path) && !existsSync(path), 'P6_NEW_ABSOLUTE_DIRECTORY_REQUIRED');
  for (let current = path; ; current = dirname(current)) {
    ensure(!existsSync(current) || !lstatSync(current).isSymbolicLink(), 'P6_SYMLINK_REJECTED');
    ensure(!existsSync(join(current, 'orchestration.sqlite')) && !existsSync(join(current, 'run.json')), 'P6_EXISTING_RUN_REJECTED');
    if (dirname(current) === current) break;
  }
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  ensure(stat.isDirectory() && !(stat.mode & 0o077) && (!process.getuid || stat.uid === process.getuid()), 'P6_PRIVATE_DIRECTORY_REQUIRED');
}
async function bounded<T>(promise: Promise<T>, ms: number, code: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_yes, no) => { timer = setTimeout(() => no(failure(code)), ms); })]); }
  finally { clearTimeout(timer); }
}
export function parseP6FaultArgs(args: string[]): P6FaultOptions {
  const values = new Map<string, string>();
  let live = false;
  for (let n = 0; n < args.length; n++) {
    const key = args[n];
    if (key === '--live' && !live) { live = true; continue; }
    ensure(['--data-dir', '--codex', '--scenario'].includes(key) && !values.has(key), 'P6_ARGUMENTS_INVALID');
    const value = args[++n]; ensure(value && !value.startsWith('--'), 'P6_ARGUMENTS_INVALID'); values.set(key, value);
  }
  ensure(live, 'P6_LIVE_OPT_IN_REQUIRED');
  const dataDir = values.get('--data-dir'), codexBin = values.get('--codex'), scenario = values.get('--scenario');
  ensure(dataDir && codexBin && isAbsolute(dataDir) && isAbsolute(codexBin), 'P6_ABSOLUTE_PATHS_REQUIRED');
  ensure(scenario === undefined || P6_FAULT_SCENARIOS.includes(scenario as P6FaultScenario), 'P6_SCENARIO_INVALID');
  return { live: true, dataDir: resolve(dataDir), codexBin, ...(scenario ? { scenario: scenario as P6FaultScenario } : {}) };
}

interface Receipt { kind: string; requestId: string; response: unknown }
interface ReadState { snapshot: RunSnapshot; receipts: Receipt[]; acceptance: OrchestrationDetail['run']['acceptance'] }
/** Call only after waitForIdle or close. The application Store is never opened by the observer. */
function readState(database: string, runId: string): ReadState {
  const snapshot = readP3Snapshot(database, runId);
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    snapshot.clarifications = db.prepare('SELECT body FROM clarifications WHERE run_id=? ORDER BY rowid').all(runId).map(row => JSON.parse(String(row.body)) as ClarificationRecord);
    const receipts = db.prepare('SELECT kind,request_id,response FROM tool_requests WHERE run_id=? ORDER BY rowid').all(runId)
      .map(row => ({ kind: String(row.kind), requestId: String(row.request_id), response: JSON.parse(String(row.response)) }));
    const acceptance = db.prepare('SELECT body FROM ui_acceptances WHERE run_id=?').get(runId);
    return { snapshot, receipts, acceptance: acceptance ? JSON.parse(String(acceptance.body)) : null };
  } finally { db.close(); }
}
export interface P6Trace {
  type: 'runTurn' | 'turn/start' | 'turn/ack' | 'turn.started' | 'turn.completed';
  phase: string; commandId: string; role: 'main' | 'worker'; workerRound?: number;
  at: number; threadId: string; clientMessageId: string; turnId?: string; status?: string;
}
function commandIdentity(command: CommandRecord) {
  return { id: command.id, clientMessageId: command.clientMessageId, threadId: command.threadId, taskId: command.taskId,
    attempt: command.attempt, taskRevision: command.taskRevision, workerRound: command.workerRound, input: command.input,
    dependencyBindings: command.dependencyBindings, clarificationBindings: command.clarificationBindings };
}
/** Independent recovery assertions: remote terminal evidence cannot substitute for a durable domain result. */
export function checkP6FaultRecovery(scenario: P6FaultScenario, before: RunSnapshot, after: RunSnapshot, fault: P4FaultEvidence,
  startsBefore: number, startsAfter: number, callsBefore: number, callsAfter: number) {
  const round = scenario === 'question_ack' ? 0 : 1;
  const target = before.commands.find(command => command.role === 'worker' && command.workerRound === round);
  ensure(target?.status === 'unknown' && target.turnId === null && target.output === null, 'P6_ACK_LOSS_NOT_UNKNOWN');
  ensure(fault.mode === 'lost_ack' && fault.reached && !fault.truncated && fault.turnStartRequests === 1 && fault.acknowledgementsObserved === 1
    && fault.events.some(event => event.type === 'genuine.turn.completed' && event.status === 'completed' && event.turnId === fault.turnId)
    && fault.events.some(event => event.type === 'ack.withheld_then_disconnected'), 'P6_GENUINE_TERMINAL_MISSING');
  ensure(startsBefore === startsAfter && callsBefore === callsAfter, 'P6_RECONCILE_STARTED_WORK');
  ensure(JSON.stringify(before.commands.map(commandIdentity)) === JSON.stringify(after.commands.map(commandIdentity)), 'P6_RECOVERY_IDENTITY_CHANGED');
  const recovered = after.commands.find(command => command.id === target.id);
  ensure(recovered?.status === 'completed' && recovered.threadId === fault.threadId && recovered.turnId === fault.turnId
    && recovered.clientMessageId === fault.clientMessageId, 'P6_RECOVERY_REMOTE_BINDING');
  const output = JSON.parse(recovered.output ?? 'null');
  if (round === 0) {
    ensure(before.clarifications?.length === 0 && before.artifacts.length === 0 && after.artifacts.length === 0
      && after.clarifications?.length === 1 && after.clarifications[0].sourceCommandId === target.id
      && after.clarifications[0].status === 'pending' && output.kind === 'question'
      && typeof output.question === 'string' && output.question.trim() === after.clarifications[0].question, 'P6_QUESTION_RECOVERY_INVALID');
  } else {
    ensure(before.artifacts.length === 0 && after.artifacts.length === 1 && after.artifacts[0].commandId === target.id
      && after.artifacts[0].content === recovered.output && after.artifacts[0].sha256 === hash(recovered.output!)
      && JSON.stringify(before.clarifications) === JSON.stringify(after.clarifications) && after.clarifications?.length === 1
      && output.kind === 'result', 'P6_CONTINUATION_RECOVERY_INVALID');
  }
  return { exactCommandAndClientRetained: true, exactRemoteTerminalRecovered: true, noTurnStartDuringReconcile: true,
    noRunTurnDuringReconcile: true, recoveredKind: round === 0 ? 'question' : 'result', questions: 1, artifacts: round === 0 ? 0 : 1 };
}
export function checkP6FinalClaims(snapshot: RunSnapshot, trace: P6Trace[]) {
  ensure(snapshot.run.status === 'completed' && snapshot.run.leadPolicy?.version === 2 && snapshot.run.strategy?.mode === 'delegated'
    && snapshot.run.interaction?.version === 1, 'P6_FINAL_PLAN_INVALID');
  ensure(snapshot.tasks.length === 1 && snapshot.tasks[0].status === 'accepted' && snapshot.tasks[0].attempt === 1
    && snapshot.tasks[0].revision === 1 && snapshot.tasks[0].workerRound === 1, 'P6_FINAL_TASK_INVALID');
  ensure(snapshot.commands.length === 5 && snapshot.commands.every(command => command.status === 'completed')
    && snapshot.commands.filter(command => command.role === 'worker').length === 2, 'P6_FINAL_COMMANDS_INVALID');
  const workers = snapshot.commands.filter(command => command.role === 'worker').sort((a, b) => a.workerRound! - b.workerRound!);
  const main = snapshot.commands.filter(command => command.role === 'main');
  ensure(workers[0].workerRound === 0 && workers[1].workerRound === 1 && workers[0].threadId && workers[1].threadId
    && workers[0].threadId !== workers[1].threadId && main.every(command => command.threadId === snapshot.run.mainThreadId)
    && !workers.some(command => command.threadId === snapshot.run.mainThreadId), 'P6_THREAD_ISOLATION_INVALID');
  ensure(new Set(snapshot.commands.map(command => command.turnId)).size === 5 && snapshot.commands.every(command => command.turnId), 'P6_TURN_IDENTITY_INVALID');
  ensure(!/(?<!\d)(270|130)(?!\d)/.test(workers[0].input), 'P6_INITIAL_COST_LEAKED');
  const question = snapshot.clarifications?.[0];
  ensure(snapshot.clarifications?.length === 1 && question?.status === 'answered' && question.reply?.decision === 'answer'
    && question.sourceCommandId === workers[0].id && question.reply.commandId === main[1].id
    && question.taskId === snapshot.tasks[0].id && question.taskRevision === 1 && question.attempt === 1 && question.workerRound === 0
    && question.reply.evidenceBindings.length === 0 && /\b270\b/.test(question.reply.text), 'P6_QUESTION_REPLY_BINDING_INVALID');
  const digest = jsonHash({ id: question.id, runId: question.runId, taskId: question.taskId, taskRevision: question.taskRevision,
    attempt: question.attempt, workerRound: question.workerRound, sourceCommandId: question.sourceCommandId,
    question: question.question, status: question.status, createdAt: question.createdAt, reply: question.reply });
  ensure(question.sha256 === digest && JSON.stringify(workers[1].clarificationBindings) === JSON.stringify([{ questionId: question.id, sha256: digest }])
    && workers[1].input.includes(question.reply.text) && workers[1].input.includes(question.question), 'P6_CONTINUATION_CONTEXT_INVALID');
  const initial = JSON.parse(workers[0].output ?? 'null');
  ensure(initial.kind === 'question' && typeof initial.question === 'string' && initial.question.trim() === question.question
    && initial.answer === null && initial.evidence === null, 'P6_QUESTION_OUTPUT_INVALID');
  const artifact = snapshot.artifacts[0];
  ensure(snapshot.artifacts.length === 1 && artifact.commandId === workers[1].id && artifact.id === snapshot.tasks[0].resultId
    && artifact.workerRound === 1 && artifact.taskRevision === 1 && artifact.attempt === 1 && artifact.taskId === question.taskId
    && artifact.sha256 === hash(artifact.content) && artifact.content === workers[1].output
    && artifact.dependencyBindings.length === 0 && JSON.stringify(artifact.clarificationBindings) === JSON.stringify(workers[1].clarificationBindings), 'P6_ARTIFACT_BINDING_INVALID');
  const result = JSON.parse(artifact.content);
  ensure(result.kind === 'result' && result.question === null && result.taskId === artifact.taskId && result.attempt === 1
    && typeof result.evidence === 'string' && /400\s*[-−]\s*270\s*=\s*130/.test(result.evidence), 'P6_WORKER_EVIDENCE_INVALID');
  const checkClaim = (value: unknown) => {
    ensure(value !== null && typeof value === 'object' && !Array.isArray(value), 'P6_CLAIM_INVALID');
    const claim = value as Record<string, unknown>;
    ensure(Object.keys(claim).sort().join(',') === 'cost,profit,revenue' && claim.revenue === 400 && claim.cost === 270
      && claim.profit === 400 - 270, 'P6_CLAIM_ARITHMETIC_INVALID');
  };
  checkClaim(JSON.parse(result.answer)); checkClaim(JSON.parse(snapshot.run.finalReport!));
  const own = snapshot.run.ownContribution ?? '';
  ensure(/400\s*[-−]\s*270\s*=\s*130/.test(own) && /(?:270\s*\+\s*130|130\s*\+\s*270)\s*=\s*400/.test(own), 'P6_MAIN_INDEPENDENT_CHECK_MISSING');
  for (const command of snapshot.commands) {
    const events = trace.filter(event => event.commandId === command.id);
    for (const type of ['runTurn', 'turn/start', 'turn/ack', 'turn.completed'] as const) {
      const matches = events.filter(event => event.type === type);
      ensure(matches.length === 1 && matches[0].clientMessageId === command.clientMessageId && matches[0].threadId === command.threadId
        && (!['turn/ack', 'turn.completed'].includes(type) || matches[0].turnId === command.turnId)
        && (type !== 'turn.completed' || matches[0].status === 'completed'), 'P6_REAL_TURN_NOT_UNIQUE');
    }
  }
  ensure(trace.filter(event => event.type === 'turn/start').length === snapshot.commands.length, 'P6_EXTRA_TURN_STARTED');
  const requested = snapshot.events.filter(event => event.type === 'clarification.requested');
  const answered = snapshot.events.filter(event => event.type === 'clarification.answered');
  const continuation = snapshot.events.find(event => event.type === 'command.dispatched' && event.payload.commandId === workers[1].id);
  ensure(requested.length === 1 && answered.length === 1 && continuation && requested[0].sequence < answered[0].sequence
    && answered[0].sequence < continuation.sequence, 'P6_CLARIFICATION_EVENT_ORDER');
  return { commands: 5, workerTurns: 2, questions: 1, answerOperations: 1, finalArtifacts: 1, uniqueRealTurns: true,
    mainThreadResumed: true, freshContinuationThread: true, exactClarificationDigest: true, exactArtifactDigest: true,
    commandAndArtifactBindings: true, independentMainArithmetic: true, questionAnswerContinuationOrdered: true,
    claims: { revenue: 400, cost: 270, profit: 400 - 270 } };
}

async function loadCompiled() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const modulePath = (name: string) => join(root, 'dist/server/server/orchestration', name + '.js');
  const names = ['service', 'owned-runtime', 'codex-adapter'];
  for (const name of names) ensure(existsSync(modulePath(name)), 'P6_COMPILED_BUILD_REQUIRED');
  const release = JSON.parse(readFileSync(join(root, 'dist/server/release-info.json'), 'utf8'));
  ensure(typeof release.buildId === 'string' && release.buildId.length > 0, 'P6_COMPILED_BUILD_REQUIRED');
  const [service, owned, adapter] = await Promise.all(names.map(name => import(pathToFileURL(modulePath(name)).href)));
  return { Service: service.OrchestrationService as typeof OrchestrationService,
    factory: owned.createOwnedAdapterFactory as typeof import('../src/server/orchestration/owned-runtime.js').createOwnedAdapterFactory,
    process: adapter.createOwnedProcess as NonNullable<OwnedCodexDependencies['processFactory']>,
    build: { id: release.buildId, moduleSha256: Object.fromEntries(names.map(name => [name, hash(readFileSync(modulePath(name)))])) } };
}
type Compiled = Awaited<ReturnType<typeof loadCompiled>>;
async function runScenario(options: P6FaultOptions, scenario: P6FaultScenario, compiled: Compiled) {
  const directory = join(options.dataDir, scenario); newDirectory(directory);
  const dataDir = join(directory, 'runtime'), dbPath = join(dataDir, 'orchestration.sqlite');
  const evidence: Record<string, unknown> = { schemaVersion: 1, scenario, passed: false, startedAt: Date.now(), compiledBuild: compiled.build,
    scope: 'Real owned Codex, compiled service, API control, genuine ACK withheld until real terminal; no browser or production fault switch.' };
  const trace: P6Trace[] = [], processes: { commandId: string; pid: number; auditPath: string }[] = [];
  let phase = 'create', traceError = false, target: string | undefined, targetSelected = false;
  let service: OrchestrationService | undefined, runId = '', failed: unknown;
  const record = (event: P6Trace) => {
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
    const event = (type: P6Trace['type'], extra: Partial<P6Trace> = {}) => record({ type, phase, at: Date.now(), commandId: command.id,
      role: command.role, workerRound: command.workerRound, threadId, clientMessageId, ...extra });
    const unsubscribe = rpc.onEvent(value => {
      if (!['turn/started', 'turn/completed'].includes(value.method)) return;
      const params = value.params as { threadId?: string; turn?: { id?: string; status?: string } };
      if (!threadId || params?.threadId !== threadId || !params.turn?.id) return;
      event(value.method === 'turn/started' ? 'turn.started' : 'turn.completed', { turnId: params.turn.id, status: params.turn.status });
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
        if (!targetSelected && command.role === 'worker' && command.workerRound === (scenario === 'question_ack' ? 0 : 1)) {
          targetSelected = true; target = command.id;
          gate = createP4FaultGate({ mode: 'lost_ack', evidencePath: join(directory, 'fault.private.json'), processFactory: observedProcess(command) });
          return { processFactory: gate.processFactory };
        }
        return { processFactory: observedProcess(command) };
      } });
    const factory: AdapterFactory = Object.assign((...args: Parameters<AdapterFactory>) => {
      const adapter = base(...args), original = adapter.runTurn.bind(adapter), command = args[0];
      adapter.runTurn = (request, accepted) => {
        record({ type: 'runTurn', phase, at: Date.now(), commandId: command.id, role: command.role, workerRound: command.workerRound,
          threadId: request.threadId, clientMessageId: request.clientMessageId });
        return original(request, accepted);
      };
      return adapter;
    }, { prepareRecovery: () => base.prepareRecovery() });
    return new compiled.Service({ dataDir, adapterFactory: factory });
  };
  const checkpoint = (name: string) => {
    const detail = service!.detail(runId); ensure(!detail.run.control.active, 'P6_CHECKPOINT_REQUIRES_IDLE');
    const state = readState(dbPath, runId); save(join(directory, name + '.private.json'), { ...state, detail }); return state;
  };
  const resume = async (name: string, mode: 'step' | 'reconcile' = 'step', requestId = randomUUID()) => {
    phase = name; service!.resume(runId, { requestId, mode });
    await bounded(service!.waitForIdle(), 240000, 'P6_EXECUTION_TIMEOUT');
    ensure(!traceError, 'P6_TRACE_INCOMPLETE');
    return checkpoint(name);
  };
  const recover = async () => {
    const before = checkpoint('beforeRecovery'), fault = gate.snapshot();
    ensure(target && before.snapshot.commands.find(command => command.id === target)?.status === 'unknown', 'P6_FAULT_NOT_UNKNOWN');
    const beforeRetry = jsonHash(before);
    let rejected = false;
    try { service!.retry(runId, { requestId: randomUUID(), commandId: target, reason: 'Explicit negative test: unknown execution must never retry.' }); }
    catch (error) { rejected = safeCode(error) === 'RECONCILIATION_REQUIRED'; }
    ensure(rejected && jsonHash(readState(dbPath, runId)) === beforeRetry, 'P6_UNKNOWN_RETRY_CHANGED_STATE');
    const count = (type: P6Trace['type']) => trace.filter(event => event.type === type).length;
    const starts = count('turn/start'), calls = count('runTurn');
    phase = 'restart'; await service!.close(); service = makeService();
    const reopened = checkpoint('reopened');
    ensure(jsonHash(reopened.snapshot) === jsonHash(before.snapshot), 'P6_RESTART_MUTATED_COMMANDS');
    const requestId = randomUUID();
    const after = await resume('reconcileOnly', 'reconcile', requestId);
    evidence.recovery = checkP6FaultRecovery(scenario, before.snapshot, after.snapshot, fault, starts, count('turn/start'), calls, count('runTurn'));
    // Replay the same committed UI request: this must not run another reconciliation or model turn.
    const afterIdentity = jsonHash(after);
    service!.resume(runId, { requestId, mode: 'reconcile' }); await service!.waitForIdle();
    ensure(jsonHash(readState(dbPath, runId)) === afterIdentity && starts === count('turn/start') && calls === count('runTurn'), 'P6_RECOVERY_RECEIPT_REPLAY_MUTATED');
    evidence.unknownRetryRejected = true; evidence.reconcileReceiptReplayIdempotent = true;
    evidence.genuineFault = fault;
  };
  try {
    service = makeService();
    ensure(service.capabilities().available && service.capabilities().coordination?.skill.version === 2, 'P6_COMPILED_POLICY_REQUIRED');
    runId = service.create({ requestId: randomUUID(), objective: P6_FAULT_OBJECTIVE, parallelWorkers: 1 }).run.id;
    const planned = await resume('planned');
    ensure(planned.snapshot.commands.length === 1 && planned.snapshot.commands[0].status === 'completed'
      && planned.snapshot.tasks.length === 1 && planned.snapshot.run.strategy?.mode === 'delegated', 'P6_PLAN_INVALID');
    await resume('firstWorker');
    if (scenario === 'question_ack') await recover();
    const question = checkpoint('questionCommitted');
    ensure(question.snapshot.clarifications?.length === 1 && question.snapshot.clarifications[0].status === 'pending'
      && question.snapshot.artifacts.length === 0, 'P6_QUESTION_NOT_PERSISTED');
    const answered = await resume('mainAnswered');
    ensure(answered.snapshot.commands.length === 3 && answered.snapshot.clarifications?.[0]?.status === 'answered'
      && answered.snapshot.tasks[0].workerRound === 1 && answered.snapshot.artifacts.length === 0, 'P6_ANSWER_NOT_PERSISTED');
    await resume('continuationWorker');
    if (scenario === 'continuation_ack') await recover();
    const completed = await resume('mainCompleted');
    evidence.claims = checkP6FinalClaims(completed.snapshot, trace);
    ensure(completed.receipts.filter(receipt => receipt.kind === 'answer_question').length === 1
      && completed.receipts.filter(receipt => receipt.kind === 'delegate').length === 1
      && completed.receipts.filter(receipt => receipt.kind === 'review').length === 1
      && completed.receipts.filter(receipt => receipt.kind === 'complete').length === 1, 'P6_TOOL_RECEIPT_COUNTS_INVALID');
    const detail = service.detail(runId);
    ensure(detail.run.control.canAccept && detail.reportDigest, 'P6_REPORT_NOT_ACCEPTABLE');
    const acceptance = { requestId: randomUUID(), expectedRevision: detail.run.acceptance?.revision ?? 0, reportDigest: detail.reportDigest,
      decision: 'accept' as const, reason: 'Synthetic API harness acceptance after independently recomputing 400 - 270 = 130 and 270 + 130 = 400; not a real user browser acceptance.' };
    service.accept(runId, acceptance); service.accept(runId, acceptance);
    const accepted = checkpoint('accepted');
    ensure(accepted.acceptance?.decision === 'accept' && accepted.acceptance.reportDigest === detail.reportDigest
      && accepted.acceptance.revision === acceptance.expectedRevision + 1, 'P6_ACCEPTANCE_BINDING_INVALID');
    evidence.acceptance = { simulatedByHarness: true, digestMatched: true, revision: accepted.acceptance.revision, receiptReplayIdempotent: true };
    evidence.receiptCounts = Object.fromEntries([...new Set(accepted.receipts.map(row => row.kind))].map(kind => [kind, accepted.receipts.filter(row => row.kind === kind).length]));
  } catch (error) { failed = error; evidence.errorCode = safeCode(error); }
  finally {
    phase = 'cleanup';
    try { await bounded(service?.close() ?? Promise.resolve(), 60000, 'P6_CLEANUP_TIMEOUT'); }
    catch (error) { failed ??= error; evidence.cleanupErrorCode = safeCode(error); }
    try {
      ensure(!traceError, 'P6_TRACE_INCOMPLETE');
      if (runId) {
        const final = readState(dbPath, runId); save(join(directory, 'final.private.json'), final);
        evidence.processAudit = checkP3ProcessAudits(dataDir, final.snapshot);
        const audit = evidence.processAudit as { passed: boolean; processRecords: number };
        ensure(audit.passed && audit.processRecords === processes.length, 'P6_PROCESS_AUDIT_FAILED');
      }
      ensure(processes.length > 0 && new Set(processes.map(item => item.auditPath)).size === processes.length, 'P6_PROCESS_TRACE_INVALID');
      for (const processRecord of processes) {
        const audit = JSON.parse(readFileSync(processRecord.auditPath, 'utf8'));
        ensure(audit.pid === processRecord.pid && audit.processGroupId === processRecord.pid && audit.controller?.pid === process.pid
          && audit.exitObserved === true && audit.processGroupAbsent === true && audit.closedAt >= audit.spawnedAt, 'P6_PROCESS_EXIT_UNCONFIRMED');
        let absent = false;
        try { process.kill(-processRecord.pid, 0); } catch (error) { absent = (error as NodeJS.ErrnoException).code === 'ESRCH'; }
        ensure(absent, 'P6_PROCESS_GROUP_PRESENT');
      }
      evidence.allCreatedProcesses = { count: processes.length, uniqueAuditPaths: true, exited: true, groupsAbsent: true };
    } catch (error) { failed ??= error; evidence.auditErrorCode = safeCode(error); }
    evidence.passed = !failed; evidence.finishedAt = Date.now();
    save(join(directory, 'trace.private.json'), { events: trace, processes, truncated: traceError });
    save(join(directory, 'evidence.private.json'), evidence);
  }
  if (failed) throw failed;
  return { scenario, passed: true, claims: evidence.claims, recovery: evidence.recovery,
    unknownRetryRejected: true, processAudit: evidence.processAudit, allCreatedProcesses: evidence.allCreatedProcesses };
}

export async function runP6FaultLive(options: P6FaultOptions) {
  ensure(options.live === true, 'P6_LIVE_OPT_IN_REQUIRED');
  ensure(options.scenario === undefined || P6_FAULT_SCENARIOS.includes(options.scenario), 'P6_SCENARIO_INVALID');
  ensure(isAbsolute(options.codexBin), 'P6_ABSOLUTE_PATHS_REQUIRED');
  accessSync(options.codexBin, constants.X_OK);
  const binary = realpathSync(options.codexBin); ensure(lstatSync(binary).isFile(), 'P6_BINARY_INVALID');
  newDirectory(options.dataDir);
  const evidence: Record<string, unknown> = { schemaVersion: 1, startedAt: Date.now(), passed: false, binarySha256: hash(readFileSync(binary)), cases: [] };
  try {
    const compiled = await loadCompiled(); evidence.compiledBuild = compiled.build;
    for (const scenario of options.scenario ? [options.scenario] : P6_FAULT_SCENARIOS) {
      const result = await runScenario({ ...options, codexBin: binary }, scenario, compiled);
      (evidence.cases as unknown[]).push(result);
      process.stdout.write(JSON.stringify({ type: 'p6.fault.passed', ...result }) + '\n');
    }
    evidence.passed = true;
  } catch (error) { evidence.errorCode = safeCode(error); throw error; }
  finally { evidence.finishedAt = Date.now(); save(join(options.dataDir, 'evidence.private.json'), evidence); }
  return evidence;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await runP6FaultLive(parseP6FaultArgs(process.argv.slice(2))); }
  catch (error) { process.stderr.write(JSON.stringify({ type: 'p6.fault.failed', code: safeCode(error) }) + '\n'); process.exitCode = 1; }
}
