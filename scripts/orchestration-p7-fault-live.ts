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
import type { ClarificationRecord, CommandRecord, RunSnapshot, UserInputRecord, UserInputResolutionRecord } from '../src/server/orchestration/types.js';
import { checkP3ProcessAudits, readP3Snapshot } from './orchestration-p3-live.ts';
import { createP4FaultGate, type P4FaultEvidence } from './orchestration-p4-faults.ts';

export const P7_FAULT_SCENARIOS = ['initial_unable_ack', 'resolution_ack'] as const;
export type P7FaultScenario = typeof P7_FAULT_SCENARIOS[number];
export interface P7FaultOptions { live: true; dataDir: string; codexBin: string; scenario?: P7FaultScenario }
export const P7_FAULT_OBJECTIVE = `Controlled synthetic user-input recovery exercise. Use delegated mode and exactly ONE analysis worker task; personally verify and integrate the final result. Calculate profit from revenue 400 and the confirmed total cost. Total cost has NOT been provided to you or the worker. Do not guess cost or expected profit. The initial worker instruction and acceptance must give revenue 400 and require asking a clarification when cost is missing. No dependencies or extra tasks. When the worker asks for cost, record answer_question decision=unable explaining that the objective lacks this number, then yield waiting for the user; do not invent an answer or change the task. A later exact user submission may provide the missing fact. Review its exact inputId with resolve_question, accepting it only if it supplies the requested cost consistently with the original contract, then yield waiting. Keep the original unable reply immutable. Preserve task revision and attempt and do not retry, revise, cancel or replace the task. Once the cost is established, the worker must return kind=result with answer a JSON string containing exactly numeric revenue, cost, profit; evidence must include its subtraction as an explicit equation with actual values. Accept the correct result and complete with report exactly a JSON object containing numeric revenue, cost, profit (no markdown). ownContribution must show your independently recomputed subtraction and reverse addition as explicit equations. No files, network or extra tools. This objective supplies no cost: wait for the actual user input.`;
export const P7_USER_INPUT = 'The confirmed total cost is 270. This supplies the missing cost only; retain the original profit-calculation contract.';

const failure = (code: string) => Object.assign(new Error(code), { code });
function ensure(value: unknown, code: string): asserts value { if (!value) throw failure(code); }
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const jsonHash = (value: unknown) => hash(JSON.stringify(value));
const safeCode = (error: unknown) => {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test(code) ? code : 'P7_FAULT_EXECUTION_FAILED';
};
function save(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  renameSync(temporary, path);
}
function newDirectory(path: string) {
  ensure(isAbsolute(path) && !existsSync(path), 'P7_NEW_ABSOLUTE_DIRECTORY_REQUIRED');
  for (let current = path; ; current = dirname(current)) {
    ensure(!existsSync(current) || !lstatSync(current).isSymbolicLink(), 'P7_SYMLINK_REJECTED');
    ensure(!existsSync(join(current, 'orchestration.sqlite')) && !existsSync(join(current, 'run.json')), 'P7_EXISTING_RUN_REJECTED');
    if (dirname(current) === current) break;
  }
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  ensure(stat.isDirectory() && !(stat.mode & 0o077) && (!process.getuid || stat.uid === process.getuid()), 'P7_PRIVATE_DIRECTORY_REQUIRED');
}
async function bounded<T>(promise: Promise<T>, ms: number, code: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_yes, no) => { timer = setTimeout(() => no(failure(code)), ms); })]); }
  finally { clearTimeout(timer); }
}
export function parseP7FaultArgs(args: string[]): P7FaultOptions {
  const values = new Map<string, string>();
  let live = false;
  for (let n = 0; n < args.length; n++) {
    const key = args[n];
    if (key === '--live' && !live) { live = true; continue; }
    ensure(['--data-dir', '--codex', '--scenario'].includes(key) && !values.has(key), 'P7_ARGUMENTS_INVALID');
    const value = args[++n]; ensure(value && !value.startsWith('--'), 'P7_ARGUMENTS_INVALID'); values.set(key, value);
  }
  ensure(live, 'P7_LIVE_OPT_IN_REQUIRED');
  const dataDir = values.get('--data-dir'), codexBin = values.get('--codex'), scenario = values.get('--scenario');
  ensure(dataDir && codexBin && isAbsolute(dataDir) && isAbsolute(codexBin), 'P7_ABSOLUTE_PATHS_REQUIRED');
  ensure(scenario === undefined || P7_FAULT_SCENARIOS.includes(scenario as P7FaultScenario), 'P7_SCENARIO_INVALID');
  return { live: true, dataDir: resolve(dataDir), codexBin, ...(scenario ? { scenario: scenario as P7FaultScenario } : {}) };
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
    snapshot.userInputs = db.prepare('SELECT body FROM user_inputs WHERE run_id=? ORDER BY rowid').all(runId).map(row => JSON.parse(String(row.body)) as UserInputRecord);
    snapshot.userInputResolutions = db.prepare('SELECT body FROM user_input_resolutions WHERE run_id=? ORDER BY rowid').all(runId).map(row => JSON.parse(String(row.body)) as UserInputResolutionRecord);
    const receipts = db.prepare('SELECT kind,request_id,response FROM tool_requests WHERE run_id=? ORDER BY rowid').all(runId)
      .map(row => ({ kind: String(row.kind), requestId: String(row.request_id), response: JSON.parse(String(row.response)) }));
    const acceptance = db.prepare('SELECT body FROM ui_acceptances WHERE run_id=?').get(runId);
    return { snapshot, receipts, acceptance: acceptance ? JSON.parse(String(acceptance.body)) : null };
  } finally { db.close(); }
}
export interface P7Trace {
  type: 'runTurn' | 'turn/start' | 'turn/ack' | 'turn.started' | 'turn.completed';
  phase: string; commandId: string; role: 'main' | 'worker'; workerRound?: number;
  at: number; threadId: string; clientMessageId: string; turnId?: string; status?: string;
  /** Bounded native diagnostics, retained only in private evidence. */
  terminalError?: unknown;
}
function commandIdentity(command: CommandRecord) {
  return { id: command.id, clientMessageId: command.clientMessageId, threadId: command.threadId, taskId: command.taskId,
    attempt: command.attempt, taskRevision: command.taskRevision, workerRound: command.workerRound, input: command.input,
    role: command.role, dedupeKey: command.dedupeKey, workerProtocol: command.workerProtocol,
    dependencyBindings: command.dependencyBindings, clarificationBindings: command.clarificationBindings };
}
/** Recompute the durable digest chain without using the Store's derivation functions. */
function inputBindings(snapshot: RunSnapshot) {
  const question = snapshot.clarifications?.[0], input = snapshot.userInputs?.[0], resolution = snapshot.userInputResolutions?.[0];
  ensure(snapshot.clarifications?.length === 1 && question?.status === 'unresolved' && question.reply?.decision === 'unable'
    && question.sha256 === null && question.reply.evidenceBindings.length === 0, 'P7_ORIGINAL_UNABLE_INVALID');
  ensure(snapshot.userInputs?.length === 1 && input && input.questionId === question.id && input.runId === question.runId
    && input.taskId === question.taskId && input.taskRevision === question.taskRevision && input.attempt === question.attempt
    && input.workerRound === question.workerRound && input.sequence === 1 && input.text === P7_USER_INPUT, 'P7_USER_INPUT_BINDING_INVALID');
  const { sha256: _inputHash, ...inputBody } = input;
  ensure(input.sha256 === jsonHash(inputBody), 'P7_INPUT_DIGEST_INVALID');
  ensure(snapshot.userInputResolutions?.length === 1 && resolution && resolution.runId === question.runId
    && resolution.questionId === question.id && resolution.inputId === input.id && resolution.decision === 'answer'
    && resolution.evidenceBindings.length === 0 && /\b270\b/.test(resolution.text)
    && snapshot.commands.some(command => command.id === resolution.commandId && command.role === 'main'), 'P7_RESOLUTION_BINDING_INVALID');
  const { sha256: _resolutionHash, ...resolutionBody } = resolution;
  ensure(resolution.sha256 === jsonHash({ question, userInputs: [input], previousResolutions: [], resolution: resolutionBody }), 'P7_RESOLUTION_DIGEST_INVALID');
  return { question, input, resolution };
}
/** Main tool effects already committed before the withheld ACK must not execute a second time. */
export function checkP7FaultRecovery(scenario: P7FaultScenario, before: RunSnapshot, after: RunSnapshot, fault: P4FaultEvidence,
  startsBefore: number, startsAfter: number, callsBefore: number, callsAfter: number) {
  const target = before.commands.filter(command => command.role === 'main').at(-1);
  ensure(target?.status === 'unknown' && target.turnId === null && target.output === null, 'P7_ACK_LOSS_NOT_UNKNOWN');
  ensure(fault.mode === 'lost_ack' && fault.reached && !fault.truncated && fault.turnStartRequests === 1 && fault.acknowledgementsObserved === 1
    && fault.events.some(event => event.type === 'genuine.turn.completed' && event.status === 'completed' && event.turnId === fault.turnId)
    && fault.events.some(event => event.type === 'ack.withheld_then_disconnected'), 'P7_GENUINE_TERMINAL_MISSING');
  ensure(startsBefore === startsAfter && callsBefore === callsAfter, 'P7_RECONCILE_STARTED_WORK');
  ensure(JSON.stringify(before.commands.map(commandIdentity)) === JSON.stringify(after.commands.map(commandIdentity)), 'P7_RECOVERY_IDENTITY_CHANGED');
  const recovered = after.commands.find(command => command.id === target.id);
  ensure(recovered?.status === 'completed' && recovered.threadId === fault.threadId && recovered.turnId === fault.turnId
    && recovered.clientMessageId === fault.clientMessageId && JSON.parse(recovered.output ?? 'null').status === 'waiting', 'P7_RECOVERY_REMOTE_BINDING');
  ensure(before.artifacts.length === 0 && after.artifacts.length === 0 && before.clarifications?.length === 1
    && JSON.stringify(before.clarifications) === JSON.stringify(after.clarifications)
    && JSON.stringify(before.userInputs) === JSON.stringify(after.userInputs)
    && JSON.stringify(before.userInputResolutions) === JSON.stringify(after.userInputResolutions)
    && JSON.stringify(before.tasks) === JSON.stringify(after.tasks), 'P7_RECOVERY_REWROTE_TOOL_EFFECTS');
  const original = after.clarifications?.[0];
  ensure(original?.status === 'unresolved' && original.reply?.decision === 'unable' && original.sha256 === null, 'P7_ORIGINAL_UNABLE_INVALID');
  if (scenario === 'initial_unable_ack') {
    ensure(after.commands.length === 3 && original.reply.commandId === target.id && after.userInputs?.length === 0
      && after.userInputResolutions?.length === 0 && after.tasks[0].workerRound === 0, 'P7_UNABLE_RECOVERY_INVALID');
  } else {
    const { resolution } = inputBindings(after);
    ensure(after.commands.length === 4 && resolution.commandId === target.id && after.tasks[0].workerRound === 1, 'P7_RESOLUTION_RECOVERY_INVALID');
  }
  for (const command of before.commands.filter(command => command.id !== target.id)) {
    ensure(command.turnId === after.commands.find(value => value.id === command.id)?.turnId, 'P7_UNRELATED_TURN_CHANGED');
  }
  return { exactCommandAndClientRetained: true, exactRemoteTerminalRecovered: true, noTurnStartDuringReconcile: true,
    noRunTurnDuringReconcile: true, committedToolBodiesUnchanged: true, originalUnableUnchanged: true,
    recoveredMainPhase: scenario === 'initial_unable_ack' ? 'initial_unable' : 'user_input_resolution', artifacts: 0 };
}
export function checkP7FinalClaims(snapshot: RunSnapshot, trace: P7Trace[]) {
  ensure(snapshot.run.status === 'completed' && snapshot.run.leadPolicy?.version === 3 && snapshot.run.strategy?.mode === 'delegated'
    && snapshot.run.interaction?.version === 1 && snapshot.run.userInputPolicy?.version === 1, 'P7_FINAL_PLAN_INVALID');
  ensure(snapshot.tasks.length === 1 && snapshot.tasks[0].status === 'accepted' && snapshot.tasks[0].attempt === 1
    && snapshot.tasks[0].revision === 1 && snapshot.tasks[0].workerRound === 1, 'P7_FINAL_TASK_INVALID');
  ensure(snapshot.commands.length === 6 && snapshot.commands.every(command => command.status === 'completed')
    && snapshot.commands.filter(command => command.role === 'worker').length === 2, 'P7_FINAL_COMMANDS_INVALID');
  const workers = snapshot.commands.filter(command => command.role === 'worker').sort((a, b) => a.workerRound! - b.workerRound!);
  const main = snapshot.commands.filter(command => command.role === 'main');
  ensure(workers[0].workerRound === 0 && workers[1].workerRound === 1 && workers[0].threadId && workers[1].threadId
    && workers[0].threadId !== workers[1].threadId && main.every(command => command.threadId === snapshot.run.mainThreadId)
    && !workers.some(command => command.threadId === snapshot.run.mainThreadId), 'P7_THREAD_ISOLATION_INVALID');
  ensure(new Set(snapshot.commands.map(command => command.turnId)).size === 6 && snapshot.commands.every(command => command.turnId), 'P7_TURN_IDENTITY_INVALID');
  let initialContext: { instruction?: string; acceptance?: string; dependencies?: unknown[]; clarifications?: unknown[]; acceptedArtifacts?: Record<string, unknown> };
  try { initialContext = JSON.parse(workers[0].input.trim().split('\n').at(-1)!); }
  catch { throw failure('P7_INITIAL_TASK_CONTEXT_INVALID'); }
  ensure(initialContext.instruction === snapshot.tasks[0].instruction && initialContext.acceptance === snapshot.tasks[0].acceptance
    && initialContext.dependencies?.length === 0 && initialContext.clarifications?.length === 0
    && Object.keys(initialContext.acceptedArtifacts ?? {}).length === 0, 'P7_INITIAL_TASK_CONTEXT_INVALID');
  // Check factual text, not incidental digit sequences inside UUIDs or digests.
  ensure(!/(?<!\d)(270|130)(?!\d)/.test([snapshot.run.objective, initialContext.instruction, initialContext.acceptance].join('\n')), 'P7_INITIAL_COST_LEAKED');
  const { question, input, resolution } = inputBindings(snapshot);
  ensure(question.sourceCommandId === workers[0].id && question.reply!.commandId === main[1].id
    && resolution.commandId === main[2].id && question.taskId === snapshot.tasks[0].id
    && question.taskRevision === 1 && question.attempt === 1 && question.workerRound === 0, 'P7_SOURCE_AND_RESOLUTION_COMMAND_INVALID');
  const bindings = [{ questionId: question.id, sha256: resolution.sha256 }];
  let context: { clarifications?: Array<Record<string, unknown>> };
  try { context = JSON.parse(workers[1].input.trim().split('\n').at(-1)!); }
  catch { throw failure('P7_CONTINUATION_CONTEXT_INVALID'); }
  const effective = context.clarifications?.[0];
  ensure(JSON.stringify(workers[1].clarificationBindings) === JSON.stringify(bindings) && effective?.id === question.id
    && effective.status === 'answered' && effective.sha256 === resolution.sha256
    && JSON.stringify(effective.originalUnable) === JSON.stringify(question.reply)
    && JSON.stringify(effective.userInputs) === JSON.stringify([input])
    && JSON.stringify(effective.userInputResolutions) === JSON.stringify([resolution]), 'P7_CONTINUATION_CONTEXT_INVALID');
  const initial = JSON.parse(workers[0].output ?? 'null');
  ensure(initial.kind === 'question' && typeof initial.question === 'string' && initial.question.trim() === question.question
    && initial.answer === null && initial.evidence === null, 'P7_QUESTION_OUTPUT_INVALID');
  const artifact = snapshot.artifacts[0];
  ensure(snapshot.artifacts.length === 1 && artifact.commandId === workers[1].id && artifact.id === snapshot.tasks[0].resultId
    && artifact.workerRound === 1 && artifact.taskRevision === 1 && artifact.attempt === 1 && artifact.taskId === question.taskId
    && artifact.sha256 === hash(artifact.content) && artifact.content === workers[1].output
    && artifact.dependencyBindings.length === 0 && JSON.stringify(artifact.clarificationBindings) === JSON.stringify(bindings), 'P7_ARTIFACT_BINDING_INVALID');
  const result = JSON.parse(artifact.content);
  ensure(result.kind === 'result' && result.question === null && result.taskId === artifact.taskId && result.attempt === 1
    && typeof result.evidence === 'string' && /400\s*[-−]\s*270\s*=\s*130/.test(result.evidence), 'P7_WORKER_EVIDENCE_INVALID');
  const checkClaim = (value: unknown) => {
    ensure(value !== null && typeof value === 'object' && !Array.isArray(value), 'P7_CLAIM_INVALID');
    const claim = value as Record<string, unknown>;
    ensure(Object.keys(claim).sort().join(',') === 'cost,profit,revenue' && claim.revenue === 400 && claim.cost === 270
      && claim.profit === 400 - 270, 'P7_CLAIM_ARITHMETIC_INVALID');
  };
  checkClaim(JSON.parse(result.answer)); checkClaim(JSON.parse(snapshot.run.finalReport!));
  const own = snapshot.run.ownContribution ?? '';
  ensure(/400\s*[-−]\s*270\s*=\s*130/.test(own) && /(?:270\s*\+\s*130|130\s*\+\s*270)\s*=\s*400/.test(own), 'P7_MAIN_INDEPENDENT_CHECK_MISSING');
  for (const command of snapshot.commands) {
    const events = trace.filter(event => event.commandId === command.id);
    for (const type of ['runTurn', 'turn/start', 'turn/ack', 'turn.completed'] as const) {
      const matches = events.filter(event => event.type === type);
      ensure(matches.length === 1 && matches[0].clientMessageId === command.clientMessageId && matches[0].threadId === command.threadId
        && (!['turn/ack', 'turn.completed'].includes(type) || matches[0].turnId === command.turnId)
        && (type !== 'turn.completed' || matches[0].status === 'completed'), 'P7_REAL_TURN_NOT_UNIQUE');
    }
  }
  ensure(trace.filter(event => event.type === 'turn/start').length === 6 && trace.filter(event => event.type === 'runTurn').length === 6, 'P7_EXTRA_TURN_STARTED');
  const event = (type: string) => snapshot.events.filter(event => event.type === type);
  const requested = event('clarification.requested'), unable = event('clarification.unresolved'), submitted = event('user_input.submitted');
  const resolved = event('user_input.resolved');
  const continuation = snapshot.events.find(event => event.type === 'command.dispatched' && event.payload.commandId === workers[1].id);
  ensure([requested, unable, submitted, resolved].every(events => events.length === 1) && continuation
    && requested[0].sequence < unable[0].sequence && unable[0].sequence < submitted[0].sequence
    && submitted[0].sequence < resolved[0].sequence && resolved[0].sequence < continuation.sequence, 'P7_USER_INPUT_EVENT_ORDER');
  const accepted = [{ taskId: artifact.taskId, taskRevision: artifact.taskRevision, attempt: artifact.attempt, resultId: artifact.id, sha256: artifact.sha256 }];
  const reportDigest = jsonHash({ leadPolicy: snapshot.run.leadPolicy, strategy: snapshot.run.strategy, report: snapshot.run.finalReport,
    ownContribution: snapshot.run.ownContribution, accepted, interaction: snapshot.run.interaction, userInputPolicy: snapshot.run.userInputPolicy,
    clarifications: [{ questionId: question.id, sha256: resolution.sha256 }], userInputs: [{ id: input.id, sha256: input.sha256 }],
    userInputResolutions: [{ id: resolution.id, sha256: resolution.sha256 }] });
  return { commands: 6, mainTurns: 4, workerTurns: 2, questions: 1, originalUnableOperations: 1, userInputs: 1, resolutionOperations: 1,
    finalArtifacts: 1, uniqueRealTurns: true, mainThreadResumed: true, freshContinuationThread: true,
    originalUnablePreserved: true, exactInputAndResolutionDigests: true, exactArtifactDigest: true, commandAndArtifactBindings: true,
    independentMainArithmetic: true, userInputEventOrder: true, reportDigest, claims: { revenue: 400, cost: 270, profit: 400 - 270 } };
}

async function loadCompiled() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const modulePath = (name: string) => join(root, 'dist/server/server/orchestration', name + '.js');
  const names = ['service', 'owned-runtime', 'codex-adapter'];
  for (const name of names) ensure(existsSync(modulePath(name)), 'P7_COMPILED_BUILD_REQUIRED');
  const release = JSON.parse(readFileSync(join(root, 'dist/server/release-info.json'), 'utf8'));
  ensure(typeof release.buildId === 'string' && release.buildId.length > 0, 'P7_COMPILED_BUILD_REQUIRED');
  const [service, owned, adapter] = await Promise.all(names.map(name => import(pathToFileURL(modulePath(name)).href)));
  return { Service: service.OrchestrationService as typeof OrchestrationService,
    factory: owned.createOwnedAdapterFactory as typeof import('../src/server/orchestration/owned-runtime.js').createOwnedAdapterFactory,
    process: adapter.createOwnedProcess as NonNullable<OwnedCodexDependencies['processFactory']>,
    build: { id: release.buildId, moduleSha256: Object.fromEntries(names.map(name => [name, hash(readFileSync(modulePath(name)))])) } };
}
type Compiled = Awaited<ReturnType<typeof loadCompiled>>;
async function runScenario(options: P7FaultOptions, scenario: P7FaultScenario, compiled: Compiled) {
  const directory = join(options.dataDir, scenario); newDirectory(directory);
  const dataDir = join(directory, 'runtime'), dbPath = join(dataDir, 'orchestration.sqlite');
  const evidence: Record<string, unknown> = { schemaVersion: 1, scenario, passed: false, startedAt: Date.now(), compiledBuild: compiled.build,
    scope: 'Real owned Codex, compiled service, API control, genuine main ACK withheld until real terminal after committed tool operation; no browser or production fault switch.' };
  const trace: P7Trace[] = [], processes: { commandId: string; pid: number; auditPath: string }[] = [];
  let phase = 'create', traceError = false, target: string | undefined, targetSelected = false;
  let service: OrchestrationService | undefined, runId = '', failed: unknown;
  const record = (event: P7Trace) => {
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
    const event = (type: P7Trace['type'], extra: Partial<P7Trace> = {}) => record({ type, phase, at: Date.now(), commandId: command.id,
      role: command.role, workerRound: command.workerRound, threadId, clientMessageId, ...extra });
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
        if (!targetSelected && command.role === 'main' && phase === (scenario === 'initial_unable_ack' ? 'mainUnable' : 'mainResolved')) {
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
    const detail = service!.detail(runId); ensure(!detail.run.control.active, 'P7_CHECKPOINT_REQUIRES_IDLE');
    const state = readState(dbPath, runId); save(join(directory, name + '.private.json'), { ...state, detail }); return state;
  };
  const resume = async (name: string, mode: 'step' | 'reconcile' = 'step', requestId = randomUUID()) => {
    phase = name; service!.resume(runId, { requestId, mode });
    await bounded(service!.waitForIdle(), 240000, 'P7_EXECUTION_TIMEOUT');
    ensure(!traceError, 'P7_TRACE_INCOMPLETE');
    const state = checkpoint(name);
    const failed = state.snapshot.commands.findLast(command => command.status === 'failed');
    if (failed) throw failure(failed.errorCode ?? 'P7_COMMAND_FAILED');
    return state;
  };
  const recover = async () => {
    const before = checkpoint('beforeRecovery'), fault = gate.snapshot();
    ensure(target && before.snapshot.commands.find(command => command.id === target)?.status === 'unknown', 'P7_FAULT_NOT_UNKNOWN');
    const beforeRetry = jsonHash(before);
    let rejected = false;
    try { service!.retry(runId, { requestId: randomUUID(), commandId: target, reason: 'Explicit negative test: unknown execution must never retry.' }); }
    catch (error) { rejected = safeCode(error) === 'RECONCILIATION_REQUIRED'; }
    ensure(rejected && jsonHash(readState(dbPath, runId)) === beforeRetry, 'P7_UNKNOWN_RETRY_CHANGED_STATE');
    let dispatchRejected = false;
    try { service!.resume(runId, { requestId: randomUUID(), mode: 'step' }); }
    catch (error) { dispatchRejected = safeCode(error) === 'RECONCILIATION_REQUIRED'; }
    ensure(dispatchRejected && jsonHash(readState(dbPath, runId)) === beforeRetry, 'P7_UNKNOWN_DISPATCH_CHANGED_STATE');
    const count = (type: P7Trace['type']) => trace.filter(event => event.type === type).length;
    const starts = count('turn/start'), calls = count('runTurn');
    phase = 'restart'; await service!.close(); service = makeService();
    const reopened = checkpoint('reopened');
    ensure(jsonHash(reopened.snapshot) === jsonHash(before.snapshot), 'P7_RESTART_MUTATED_COMMANDS');
    const requestId = randomUUID();
    const after = await resume('reconcileOnly', 'reconcile', requestId);
    evidence.recovery = checkP7FaultRecovery(scenario, before.snapshot, after.snapshot, fault, starts, count('turn/start'), calls, count('runTurn'));
    ensure(jsonHash(before.receipts) === jsonHash(after.receipts), 'P7_RECOVERY_TOOL_RECEIPTS_CHANGED');
    // Replay the same committed UI request: this must not run another reconciliation or model turn.
    const afterIdentity = jsonHash(after);
    service!.resume(runId, { requestId, mode: 'reconcile' }); await service!.waitForIdle();
    ensure(jsonHash(readState(dbPath, runId)) === afterIdentity && starts === count('turn/start') && calls === count('runTurn'), 'P7_RECOVERY_RECEIPT_REPLAY_MUTATED');
    evidence.unknownRetryRejected = true; evidence.unknownDispatchRejected = true; evidence.reconcileReceiptReplayIdempotent = true;
    evidence.genuineFault = fault;
  };
  try {
    service = makeService();
    ensure(service.capabilities().available && service.capabilities().coordination?.skill.version === 3, 'P7_COMPILED_POLICY_REQUIRED');
    runId = service.create({ requestId: randomUUID(), objective: P7_FAULT_OBJECTIVE, parallelWorkers: 1 }).run.id;
    const planned = await resume('planned');
    ensure(planned.snapshot.commands.length === 1 && planned.snapshot.commands[0].status === 'completed'
      && planned.snapshot.tasks.length === 1 && planned.snapshot.run.strategy?.mode === 'delegated', 'P7_PLAN_INVALID');
    await resume('firstWorker');
    const question = checkpoint('questionCommitted');
    ensure(question.snapshot.clarifications?.length === 1 && question.snapshot.clarifications[0].status === 'pending'
      && question.snapshot.artifacts.length === 0, 'P7_QUESTION_NOT_PERSISTED');
    await resume('mainUnable');
    if (scenario === 'initial_unable_ack') await recover();
    const unable = checkpoint('unableCommitted'), original = unable.snapshot.clarifications?.[0];
    ensure(unable.snapshot.commands.length === 3 && original?.status === 'unresolved' && original.reply?.decision === 'unable'
      && unable.snapshot.run.status === 'running' && unable.snapshot.tasks[0].workerRound === 0
      && unable.snapshot.artifacts.length === 0 && unable.snapshot.userInputs?.length === 0
      && unable.snapshot.userInputResolutions?.length === 0 && service.detail(runId).run.control.phase === 'waiting-input', 'P7_UNABLE_NOT_WAITING');
    const originalHash = jsonHash(original), preInputCommands = jsonHash(unable.snapshot.commands), preInputTrace = trace.length;
    phase = 'submitInput';
    const inputRequest = { requestId: randomUUID(), questionId: original.id, expectedSubmissionCount: 0, text: P7_USER_INPUT };
    service.submitInput(runId, inputRequest);
    await service.waitForIdle();
    const submitted = checkpoint('userInputStored');
    ensure(submitted.snapshot.userInputs?.length === 1 && submitted.snapshot.userInputResolutions?.length === 0
      && jsonHash(submitted.snapshot.commands) === preInputCommands && trace.length === preInputTrace
      && jsonHash(submitted.snapshot.clarifications?.[0]) === originalHash
      && !service.detail(runId).run.control.active, 'P7_INPUT_AUTO_EXECUTED');
    const submittedHash = jsonHash(submitted);
    service.submitInput(runId, inputRequest); await service.waitForIdle();
    ensure(jsonHash(readState(dbPath, runId)) === submittedHash && trace.length === preInputTrace, 'P7_INPUT_REPLAY_MUTATED');
    evidence.inputStoredWithoutExecution = true; evidence.inputReceiptReplayIdempotent = true;
    await resume('mainResolved');
    if (scenario === 'resolution_ack') await recover();
    const resolved = checkpoint('resolutionCommitted');
    ensure(resolved.snapshot.commands.length === 4 && resolved.snapshot.userInputResolutions?.length === 1
      && resolved.snapshot.userInputResolutions[0].decision === 'answer' && resolved.snapshot.tasks[0].workerRound === 1
      && resolved.snapshot.artifacts.length === 0 && jsonHash(resolved.snapshot.clarifications?.[0]) === originalHash, 'P7_RESOLUTION_NOT_PERSISTED');
    inputBindings(resolved.snapshot);
    await resume('continuationWorker');
    const completed = await resume('mainCompleted');
    evidence.claims = checkP7FinalClaims(completed.snapshot, trace);
    ensure(jsonHash(completed.snapshot.clarifications?.[0]) === originalHash, 'P7_ORIGINAL_UNABLE_CHANGED');
    ensure(completed.receipts.filter(receipt => receipt.kind === 'answer_question').length === 1
      && completed.receipts.filter(receipt => receipt.kind === 'resolve_question').length === 1
      && completed.receipts.filter(receipt => receipt.kind === 'delegate').length === 1
      && completed.receipts.filter(receipt => receipt.kind === 'review').length === 1
      && completed.receipts.filter(receipt => receipt.kind === 'complete').length === 1, 'P7_TOOL_RECEIPT_COUNTS_INVALID');
    const detail = service.detail(runId);
    ensure(detail.run.control.canAccept && detail.reportDigest, 'P7_REPORT_NOT_ACCEPTABLE');
    ensure(detail.reportDigest === (evidence.claims as { reportDigest: string }).reportDigest, 'P7_FINAL_REPORT_DIGEST_INVALID');
    const acceptance = { requestId: randomUUID(), expectedRevision: detail.run.acceptance?.revision ?? 0, reportDigest: detail.reportDigest,
      decision: 'accept' as const, reason: 'Synthetic API harness acceptance after independently recomputing 400 - 270 = 130 and 270 + 130 = 400; not a real user browser acceptance.' };
    service.accept(runId, acceptance); service.accept(runId, acceptance);
    const accepted = checkpoint('accepted');
    ensure(accepted.acceptance?.decision === 'accept' && accepted.acceptance.reportDigest === detail.reportDigest
      && accepted.acceptance.revision === acceptance.expectedRevision + 1, 'P7_ACCEPTANCE_BINDING_INVALID');
    evidence.acceptance = { simulatedByHarness: true, digestMatched: true, revision: accepted.acceptance.revision, receiptReplayIdempotent: true };
    evidence.receiptCounts = Object.fromEntries([...new Set(accepted.receipts.map(row => row.kind))].map(kind => [kind, accepted.receipts.filter(row => row.kind === kind).length]));
  } catch (error) { failed = error; evidence.errorCode = safeCode(error); }
  finally {
    phase = 'cleanup';
    try { await bounded(service?.close() ?? Promise.resolve(), 60000, 'P7_CLEANUP_TIMEOUT'); }
    catch (error) { failed ??= error; evidence.cleanupErrorCode = safeCode(error); }
    try {
      ensure(!traceError, 'P7_TRACE_INCOMPLETE');
      if (runId) {
        const final = readState(dbPath, runId); save(join(directory, 'final.private.json'), final);
        evidence.processAudit = checkP3ProcessAudits(dataDir, final.snapshot);
        const audit = evidence.processAudit as { passed: boolean; processRecords: number };
        ensure(audit.passed && audit.processRecords === processes.length, 'P7_PROCESS_AUDIT_FAILED');
      }
      ensure(processes.length > 0 && new Set(processes.map(item => item.auditPath)).size === processes.length, 'P7_PROCESS_TRACE_INVALID');
      for (const processRecord of processes) {
        const audit = JSON.parse(readFileSync(processRecord.auditPath, 'utf8'));
        ensure(audit.pid === processRecord.pid && audit.processGroupId === processRecord.pid && audit.controller?.pid === process.pid
          && audit.exitObserved === true && audit.processGroupAbsent === true && audit.closedAt >= audit.spawnedAt, 'P7_PROCESS_EXIT_UNCONFIRMED');
        let absent = false;
        try { process.kill(-processRecord.pid, 0); } catch (error) { absent = (error as NodeJS.ErrnoException).code === 'ESRCH'; }
        ensure(absent, 'P7_PROCESS_GROUP_PRESENT');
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

export async function runP7FaultLive(options: P7FaultOptions) {
  ensure(options.live === true, 'P7_LIVE_OPT_IN_REQUIRED');
  ensure(options.scenario === undefined || P7_FAULT_SCENARIOS.includes(options.scenario), 'P7_SCENARIO_INVALID');
  ensure(isAbsolute(options.codexBin), 'P7_ABSOLUTE_PATHS_REQUIRED');
  accessSync(options.codexBin, constants.X_OK);
  const binary = realpathSync(options.codexBin); ensure(lstatSync(binary).isFile(), 'P7_BINARY_INVALID');
  newDirectory(options.dataDir);
  const evidence: Record<string, unknown> = { schemaVersion: 1, startedAt: Date.now(), passed: false, binarySha256: hash(readFileSync(binary)), cases: [] };
  try {
    const compiled = await loadCompiled(); evidence.compiledBuild = compiled.build;
    for (const scenario of options.scenario ? [options.scenario] : P7_FAULT_SCENARIOS) {
      const result = await runScenario({ ...options, codexBin: binary }, scenario, compiled);
      (evidence.cases as unknown[]).push(result);
      process.stdout.write(JSON.stringify({ type: 'p7.fault.passed', ...result }) + '\n');
    }
    evidence.passed = true;
  } catch (error) { evidence.errorCode = safeCode(error); throw error; }
  finally { evidence.finishedAt = Date.now(); save(join(options.dataDir, 'evidence.private.json'), evidence); }
  return evidence;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await runP7FaultLive(parseP7FaultArgs(process.argv.slice(2))); }
  catch (error) { process.stderr.write(JSON.stringify({ type: 'p7.fault.failed', code: safeCode(error) }) + '\n'); process.exitCode = 1; }
}
