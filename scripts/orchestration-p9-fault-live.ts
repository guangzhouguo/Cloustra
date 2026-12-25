/** Explicit real-model cancellation faults. Not imported by the production service. */
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { OrchestrationService } from '../src/server/orchestration/service.js';
import type { AdapterFactory } from '../src/server/orchestration/runtime.js';
import type { OwnedCodexDependencies } from '../src/server/orchestration/codex-adapter.js';
import type { CommandRecord, RunSnapshot, TurnResult } from '../src/server/orchestration/types.js';
import { createP4FaultGate, holdGenuineResult, type P4FaultEvidence } from './orchestration-p4-faults.ts';
import { checkP3ProcessAudits } from './orchestration-p3-live.ts';
import { checkP9Cancellation, readP9Snapshot, type P9ExecutionEvent } from './orchestration-p9-live.ts';
import { P8_FAULT_OBJECTIVE, hasP8CostArithmetic, hasP8ProfitArithmetic } from './orchestration-p8-fault-live.ts';

export const P9_FAULT_SCENARIOS = ['consultation_ack', 'completed_unsettled'] as const;
export type P9FaultScenario = typeof P9_FAULT_SCENARIOS[number];
export interface P9FaultOptions { live: true; dataDir: string; codexBin: string; scenario?: P9FaultScenario }
export interface P9FaultTrace extends P9ExecutionEvent { phase: string; clientMessageId: string; kind?: 'consultation'; terminalError?: unknown; errorCode?: string }
export interface P9HeldEvidence { type: 'genuine.result.held'; commandId: string; threadId: string; turnId: string; status: string; textSha256: string }
export const P9_DIRECT_OBJECTIVE = 'Controlled synthetic direct calculation: revenue is 400 and confirmed cost is 270. Use plan_run mode direct and complete this yourself in one turn, without creating tasks, workers, questions or consultations. Complete with report exactly a JSON object containing numeric revenue, cost and profit, without Markdown. ownContribution must show your independent explicit subtraction equation and reverse addition equation. No files, network or other tools.';
const fault = (code: string) => Object.assign(new Error(code), { code });
function ensure(value: unknown, code: string): asserts value { if (!value) throw fault(code); }
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const digest = (value: unknown) => hash(JSON.stringify(value));
const safeCode = (error: unknown) => typeof (error as { code?: unknown })?.code === 'string' && /^[A-Z][A-Z0-9_]{1,79}$/.test((error as { code: string }).code)
  ? (error as { code: string }).code : 'P9_FAULT_EXECUTION_FAILED';
function save(path: string, value: unknown) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); renameSync(temporary, path);
}
function freshDirectory(path: string) {
  ensure(isAbsolute(path) && !existsSync(path), 'P9_NEW_ABSOLUTE_DIRECTORY_REQUIRED');
  for (let current = resolve(path); ; current = dirname(current)) {
    ensure(!existsSync(current) || !lstatSync(current).isSymbolicLink(), 'P9_SYMLINK_REJECTED');
    ensure(!existsSync(join(current, 'run.json')) && !existsSync(join(current, 'orchestration.sqlite')), 'P9_EXISTING_RUN_REJECTED');
    if (dirname(current) === current) break;
  }
  mkdirSync(path, { recursive: true, mode: 0o700 }); const stat = lstatSync(path);
  ensure(stat.isDirectory() && !(stat.mode & 0o077) && (!process.getuid || stat.uid === process.getuid()), 'P9_PRIVATE_DIRECTORY_REQUIRED');
}
async function bounded<T>(promise: Promise<T>, ms: number, code: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(fault(code)), ms); })]); }
  finally { clearTimeout(timer); }
}
export function parseP9FaultArgs(args: string[]): P9FaultOptions {
  const values = new Map<string, string>(); let live = false;
  for (let i = 0; i < args.length; i++) {
    const key = args[i]; if (key === '--live' && !live) { live = true; continue; }
    ensure(['--data-dir', '--codex', '--scenario'].includes(key) && !values.has(key), 'P9_ARGUMENTS_INVALID');
    const value = args[++i]; ensure(value && !value.startsWith('--'), 'P9_ARGUMENTS_INVALID'); values.set(key, value);
  }
  ensure(live, 'P9_LIVE_OPT_IN_REQUIRED');
  const dataDir = values.get('--data-dir'), codexBin = values.get('--codex'), scenario = values.get('--scenario');
  ensure(dataDir && codexBin && isAbsolute(dataDir) && isAbsolute(codexBin), 'P9_ABSOLUTE_PATHS_REQUIRED');
  ensure(scenario === undefined || P9_FAULT_SCENARIOS.includes(scenario as P9FaultScenario), 'P9_SCENARIO_INVALID');
  return { live: true, dataDir: resolve(dataDir), codexBin, ...(scenario ? { scenario: scenario as P9FaultScenario } : {}) };
}

/** Pure oracle: cancelled business state and exact native terminal have separate evidence. */
export function checkP9FaultCancellation(scenario: P9FaultScenario, before: RunSnapshot, after: RunSnapshot,
  trace: P9FaultTrace[], genuine: P4FaultEvidence | P9HeldEvidence) {
  ensure(P9_FAULT_SCENARIOS.includes(scenario), 'P9_SCENARIO_INVALID');
  const common = checkP9Cancellation(before, after, trace), target = before.commands.at(-1)!;
  const current = after.commands.find(command => command.id === target.id);
  ensure(current?.status === 'completed' && current.threadId && current.turnId && current.output, 'P9_LATE_TERMINAL_NOT_RECOVERED');
  const discarded = after.events.filter(event => event.type === 'command.discarded' && event.payload.commandId === target.id);
  ensure(discarded.length === 1 && discarded[0].payload.code === 'RUN_CANCELLED', 'P9_LATE_TERMINAL_NOT_DISCARDED');
  ensure(after.events.filter(event => event.type === 'run.cancelled').length === 1, 'P9_DUPLICATE_CANCELLATION');
  if (scenario === 'consultation_ack') {
    const gate = genuine as P4FaultEvidence;
    ensure(before.commands.length === 5 && before.commands.filter(command => command.role === 'main').length === 2
      && before.commands.filter(command => command.role === 'worker' && !command.kind).length === 2
      && target.kind === 'consultation' && target.status === 'unknown' && target.turnId === null && target.output === null, 'P9_CONSULTATION_FAULT_TOPOLOGY');
    ensure(gate.mode === 'lost_ack' && gate.reached && !gate.truncated && gate.turnStartRequests === 1 && gate.acknowledgementsObserved === 1
      && gate.threadId === current.threadId && gate.turnId === current.turnId && gate.clientMessageId === current.clientMessageId
      && gate.events.some(event => event.type === 'genuine.turn.completed' && event.status === 'completed' && event.turnId === current.turnId)
      && gate.events.some(event => event.type === 'ack.withheld_then_disconnected'), 'P9_GENUINE_ACK_LOSS_MISSING');
    const request = before.peerConsultations?.[0], question = before.clarifications?.[0];
    ensure(before.peerConsultations?.length === 1 && request && before.clarifications?.length === 1 && question
      && question.status === 'pending' && question.reply === null && request.questionId === question.id && request.sourceTaskId === question.taskId
      && target.consultationId === request.id && target.consultationAttempt === 1 && target.workerProtocol === 'consultation-v1', 'P9_PEER_REQUEST_BINDING_INVALID');
    const { sha256: _sha, ...requestBody } = request;
    ensure(request.sha256 === digest(requestBody), 'P9_PEER_REQUEST_DIGEST_INVALID');
    const targetTask = before.tasks.find(task => task.id === request.targetTaskId), artifact = before.artifacts.find(value => value.id === request.targetResultId);
    ensure(targetTask?.status === 'accepted' && artifact && artifact.id === targetTask.resultId && artifact.taskId === targetTask.id
      && artifact.sha256 === hash(artifact.content) && digest(request.context.targetTask) === digest(targetTask)
      && digest(request.context.targetArtifact) === digest(artifact), 'P9_ACCEPTED_TARGET_INVALID');
    const binding = { taskId: targetTask.id, taskRevision: targetTask.revision, attempt: targetTask.attempt, resultId: artifact.id, sha256: artifact.sha256 };
    ensure(digest(target.dependencyBindings) === digest([binding]) && target.taskId === targetTask.id, 'P9_PEER_COMMAND_BINDING_INVALID');
    const cost = JSON.parse(artifact.content), costClaim = JSON.parse(cost.answer ?? 'null');
    ensure(cost.kind === 'result' && cost.taskId === targetTask.id && cost.attempt === targetTask.attempt && cost.question === null
      && costClaim && Object.keys(costClaim).join(',') === 'cost' && costClaim.cost === 70 + 150 + 50
      && typeof cost.evidence === 'string' && hasP8CostArithmetic(cost.evidence), 'P9_ACCEPTED_COST_INVALID');
    const output = JSON.parse(current.output);
    ensure(Object.keys(output).sort().join(',') === 'consultationId,decision,evidence,text' && output.consultationId === request.id
      && output.decision === 'answer' && typeof output.text === 'string' && /\b270\b/.test(output.text.normalize('NFKC'))
      && typeof output.evidence === 'string' && hasP8CostArithmetic(output.evidence), 'P9_PEER_NATIVE_OUTPUT_INVALID');
    ensure(after.peerReplies?.length === 0 && after.peerReviews?.length === 0 && after.artifacts.length === 1
      && after.clarifications?.[0].status === 'pending' && after.clarifications[0].reply === null
      && after.tasks.find(task => task.id === request.sourceTaskId)?.workerRound === 0, 'P9_PEER_BUSINESS_APPLIED_AFTER_CANCEL');
  } else {
    const held = genuine as P9HeldEvidence;
    ensure(before.commands.length === 1 && target.role === 'main' && target.status === 'acked' && before.run.status === 'completed'
      && before.run.strategy?.mode === 'direct' && before.tasks.length === 0 && before.artifacts.length === 0, 'P9_HELD_TOPOLOGY_INVALID');
    ensure(held.type === 'genuine.result.held' && held.commandId === target.id && held.threadId === current.threadId
      && held.turnId === current.turnId && held.status === 'completed' && held.textSha256 === hash(current.output), 'P9_GENUINE_HELD_RESULT_MISSING');
    const report = JSON.parse(before.run.finalReport ?? 'null');
    ensure(report && Object.keys(report).sort().join(',') === 'cost,profit,revenue' && report.revenue === 400 && report.cost === 270 && report.profit === 400 - 270
      && hasP8ProfitArithmetic(before.run.ownContribution ?? '', true), 'P9_DIRECT_HISTORY_CLAIMS_INVALID');
    ensure(JSON.parse(current.output).status === 'completed', 'P9_DIRECT_NATIVE_OUTPUT_INVALID');
  }
  ensure(after.commands.every(command => command.status === 'completed'), 'P9_UNEXPECTED_COMMAND_TERMINAL');
  for (const command of after.commands) {
    const events = trace.filter(event => event.commandId === command.id);
    for (const type of ['runTurn', 'turn/start', 'turn/ack', 'turn.completed']) {
      const matches = events.filter(event => event.type === type);
      ensure(matches.length === 1 && matches[0].clientMessageId === command.clientMessageId && matches[0].threadId === command.threadId
        && (!['turn/ack', 'turn.completed'].includes(type) || matches[0].turnId === command.turnId)
        && (type !== 'turn.completed' || matches[0].status === 'completed'), 'P9_REAL_TURN_NOT_UNIQUE');
    }
  }
  ensure(trace.filter(event => event.type === 'runTurn').length === after.commands.length
    && trace.filter(event => event.type === 'turn/start').length === after.commands.length, 'P9_EXTRA_MODEL_START');
  return { ...common, scenario, genuineTerminalVerified: true, lateTerminalAuditOnly: true,
    noNewTurnOnReconcile: true, unchangedCommandAndClientIdentities: true, originalCancellationRetained: true,
    ...(scenario === 'consultation_ack' ? { noPeerReply: true, noFormalAnswer: true, noWorkerContinuation: true, acceptedTargetExact: true }
      : { committedDirectReportRetained: true, independentHistoricalArithmetic: true }) };
}
function readState(database: string, runId: string) {
  const snapshot = readP9Snapshot(database, runId), db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const bodies = (table: string) => Object.fromEntries(db.prepare(`SELECT id,body FROM ${table} WHERE run_id=?`).all(runId).map(row => [String(row.id), String(row.body)]));
    const receipts = db.prepare('SELECT kind,request_id,response FROM tool_requests WHERE run_id=? ORDER BY rowid').all(runId);
    const uiReceipts = db.prepare('SELECT kind,request_id,response FROM ui_requests WHERE run_id=? ORDER BY rowid').all(runId);
    const acceptance = db.prepare('SELECT body FROM ui_acceptances WHERE run_id=?').get(runId);
    return { snapshot, receipts, uiReceipts, taskBytes: bodies('tasks'), artifactBytes: bodies('artifacts'), acceptance: acceptance ? JSON.parse(String(acceptance.body)) : null };
  } finally { db.close(); }
}
async function loadCompiled() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const modulePath = (name: string) => join(root, 'dist/server/server/orchestration', name + '.js'), names = ['service', 'owned-runtime', 'codex-adapter', 'runtime', 'store'];
  for (const name of names) ensure(existsSync(modulePath(name)), 'P9_COMPILED_BUILD_REQUIRED');
  const stamp = () => ({ id: JSON.parse(readFileSync(join(root, 'dist/server/release-info.json'), 'utf8')).buildId,
    moduleSha256: Object.fromEntries(names.map(name => [name, hash(readFileSync(modulePath(name)))])) });
  const build = stamp(); ensure(typeof build.id === 'string' && build.id.length > 0, 'P9_COMPILED_BUILD_REQUIRED');
  const [service, owned, adapter] = await Promise.all(names.slice(0, 3).map(name => import(pathToFileURL(modulePath(name)).href)));
  return { Service: service.OrchestrationService as typeof OrchestrationService,
    factory: owned.createOwnedAdapterFactory as typeof import('../src/server/orchestration/owned-runtime.js').createOwnedAdapterFactory,
    process: adapter.createOwnedProcess as NonNullable<OwnedCodexDependencies['processFactory']>, build,
    assertUnchanged() { ensure(digest(stamp()) === digest(build), 'P9_BUILD_CHANGED'); } };
}
type Compiled = Awaited<ReturnType<typeof loadCompiled>>;
async function runScenario(options: P9FaultOptions, scenario: P9FaultScenario, compiled: Compiled) {
  const directory = join(options.dataDir, scenario); freshDirectory(directory);
  const dataDir = join(directory, 'runtime'), dbPath = join(dataDir, 'orchestration.sqlite');
  const evidence: Record<string, unknown> = { schemaVersion: 1, scenario, passed: false, startedAt: Date.now(), compiledBuild: compiled.build,
    scope: 'Real owned Codex and compiled service; genuine terminal/ACK gates; API cancellation and exact reconciliation. No simulated model output and no browser acceptance.' };
  const trace: P9FaultTrace[] = [], processes: { commandId: string; pid: number; auditPath: string }[] = [];
  let phase = 'create', traceError = false, cancelFence = false, selected = false, runId = '', target = '';
  let service: OrchestrationService | undefined, failed: unknown, gate: ReturnType<typeof createP4FaultGate> | undefined;
  let heldResolve!: (result: TurnResult) => void;
  const heldResult = new Promise<TurnResult>(resolve => { heldResolve = resolve; });
  let targetBaseline: { taskId: string; artifactId: string; taskBytes: string; artifactBytes: string } | undefined;
  const record = (event: Omit<P9FaultTrace, 'afterCancellation'>) => {
    if (trace.length >= 256) { traceError = true; return; }
    trace.push({ ...event, afterCancellation: cancelFence });
    try { save(join(directory, 'trace.private.json'), { events: trace, processes, truncated: traceError }); } catch { traceError = true; }
  };
  const observedProcess = (command: CommandRecord): NonNullable<OwnedCodexDependencies['processFactory']> => async launch => {
    const connection = await compiled.process(launch), rpc = connection.rpc;
    if (connection.ownedProcess) processes.push({ commandId: command.id, pid: connection.ownedProcess.pid, auditPath: connection.ownedProcess.auditPath });
    let threadId = command.threadId ?? '', clientMessageId = command.clientMessageId, started = false;
    const event = (type: string, extra: Partial<P9FaultTrace> = {}) => record({ type, phase, at: Date.now(), commandId: command.id,
      role: command.role, kind: command.kind, threadId, clientMessageId, ...extra });
    const unsubscribe = rpc.onEvent(value => {
      if (!started || !['turn/started', 'turn/completed'].includes(value.method)) return;
      const params = value.params as { threadId?: string; turn?: { id?: string; status?: string; error?: unknown } };
      if (params?.threadId !== threadId || !params.turn?.id) return;
      let terminalError: unknown;
      if (params.turn.error != null) {
        const encoded = JSON.stringify(params.turn.error); terminalError = Buffer.byteLength(encoded) <= 8192 ? params.turn.error : { truncated: true, bytes: Buffer.byteLength(encoded) };
      }
      event(value.method === 'turn/started' ? 'turn.started' : 'turn.completed', { turnId: params.turn.id, status: params.turn.status,
        ...(terminalError === undefined ? {} : { terminalError }) });
    });
    return { ...connection, rpc: {
      get cursor() { return rpc.cursor; },
      async request<T>(method: string, params?: unknown, requestOptions?: { timeoutMs?: number }): Promise<T> {
        const input = params as { threadId?: string; turnId?: string; clientUserMessageId?: string } | undefined;
        if (['turn/start', 'thread/start'].includes(method)) ensure(!cancelFence, 'P9_EXECUTION_AFTER_CANCEL');
        if (method === 'thread/start') event(method);
        if (method === 'turn/interrupt') {
          const current = readP9Snapshot(dbPath, runId).commands.find(value => value.id === command.id);
          ensure(current?.threadId === input?.threadId && current?.turnId === input?.turnId, 'P9_INTERRUPT_BINDING_INVALID');
          event(method, { threadId: input?.threadId, turnId: input?.turnId });
          try { const response = await rpc.request<T>(method, params, requestOptions); event('turn/interrupt.ack', { threadId: input?.threadId, turnId: input?.turnId }); return response; }
          catch (error) { event('turn/interrupt.failed', { errorCode: safeCode(error), threadId: input?.threadId, turnId: input?.turnId }); throw error; }
        }
        if (method !== 'turn/start') return rpc.request<T>(method, params, requestOptions);
        threadId = input!.threadId!; clientMessageId = input!.clientUserMessageId!; started = true; event('turn/start');
        const response = await rpc.request<T>(method, params, requestOptions), actual = response as { turn?: { id?: string; status?: string } };
        event('turn/ack', { turnId: actual.turn?.id, status: actual.turn?.status }); return response;
      },
      notify: (method, params) => rpc.notify(method, params), onEvent: listener => rpc.onEvent(listener),
      waitForEvent: (predicate, waitOptions) => rpc.waitForEvent(predicate, waitOptions), close: () => rpc.close(),
    }, async stop() { unsubscribe(); await connection.stop(); } };
  };
  const makeService = () => {
    compiled.assertUnchanged();
    const base = compiled.factory({ dataDir, dbPath, codexBin: options.codexBin, adapterOptions: { turnTimeoutMs: 180000, rpcTimeoutMs: 30000 },
      dependenciesForCommand(command) {
        if (!selected && scenario === 'consultation_ack' && command.kind === 'consultation' && phase === 'peerReply') {
          selected = true; target = command.id;
          gate = createP4FaultGate({ mode: 'lost_ack', evidencePath: join(directory, 'fault.private.json'), processFactory: observedProcess(command) });
          return { processFactory: gate.processFactory };
        }
        return { processFactory: observedProcess(command) };
      } });
    const factory: AdapterFactory = Object.assign((...args: Parameters<AdapterFactory>) => {
      const adapter = base(...args), original = adapter.runTurn.bind(adapter), command = args[0];
      adapter.runTurn = (request, accepted) => {
        ensure(!cancelFence, 'P9_EXECUTION_AFTER_CANCEL');
        record({ type: 'runTurn', phase, at: Date.now(), commandId: command.id, role: command.role, kind: command.kind,
          threadId: request.threadId, clientMessageId: request.clientMessageId }); return original(request, accepted);
      };
      if (!selected && scenario === 'completed_unsettled' && command.role === 'main' && phase === 'directHeld') {
        selected = true; target = command.id;
        return holdGenuineResult(adapter, { evidencePath: join(directory, 'held.private.json'), onHeld: result => heldResolve(result) });
      }
      return adapter;
    }, { prepareRecovery: () => base.prepareRecovery() });
    return new compiled.Service({ dataDir, adapterFactory: factory });
  };
  const checkpoint = (name: string, allowHeld = false) => {
    const detail = service!.detail(runId); ensure(allowHeld || !detail.run.control.active, 'P9_CHECKPOINT_REQUIRES_IDLE');
    const state = readState(dbPath, runId);
    if (targetBaseline) ensure(state.taskBytes[targetBaseline.taskId] === targetBaseline.taskBytes && state.artifactBytes[targetBaseline.artifactId] === targetBaseline.artifactBytes, 'P9_TARGET_BYTES_CHANGED');
    save(join(directory, name + '.private.json'), { ...state, detail }); return state;
  };
  const resume = async (name: string, mode: 'step' | 'reconcile' = 'step', requestId = randomUUID()) => {
    phase = name; service!.resume(runId, { requestId, mode }); await bounded(service!.waitForIdle(), 240000, 'P9_EXECUTION_TIMEOUT');
    ensure(!traceError, 'P9_TRACE_INCOMPLETE'); const state = checkpoint(name);
    const failed = state.snapshot.commands.findLast(command => command.status === 'failed');
    if (failed) throw fault(failed.errorCode ?? 'P9_COMMAND_FAILED'); return state;
  };
  const rejectNewExecution = () => {
    const before = digest(readState(dbPath, runId)), rejected: Record<string, string> = {};
    const operations: [string, () => unknown][] = [
      ['step', () => service!.resume(runId, { requestId: randomUUID(), mode: 'step' })],
      ['continuous', () => service!.resume(runId, { requestId: randomUUID(), mode: 'continuous' })],
      ['retry', () => service!.retry(runId, { requestId: randomUUID(), commandId: target, reason: 'Negative test: a cancelled command cannot retry.' })],
      ['accept', () => service!.accept(runId, { requestId: randomUUID(), expectedRevision: 0, reportDigest: '0'.repeat(64), decision: 'accept', reason: 'Negative test: a cancelled report cannot be accepted.' })],
    ];
    for (const [name, operation] of operations) {
      try { operation(); } catch (error) { rejected[name] = safeCode(error); }
      ensure(rejected[name] === 'RUN_NOT_RUNNING', 'P9_CANCELLED_CONTROL_NOT_REJECTED');
      ensure(digest(readState(dbPath, runId)) === before, 'P9_REJECTED_CONTROL_MUTATED');
    }
    return rejected;
  };
  try {
    service = makeService(); ensure(service.capabilities().available && service.capabilities().coordination?.skill.version === 4
      && service.capabilities().cancellation?.supported, 'P9_COMPILED_EXECUTOR_UNAVAILABLE');
    runId = service.create({ requestId: randomUUID(), objective: scenario === 'consultation_ack' ? P8_FAULT_OBJECTIVE : P9_DIRECT_OBJECTIVE, parallelWorkers: 2 }).run.id;
    let before: ReturnType<typeof readState>, genuine: P4FaultEvidence | P9HeldEvidence;
    if (scenario === 'consultation_ack') {
      const plan = await resume('planned'); ensure(plan.snapshot.commands.length === 1 && plan.snapshot.tasks.length === 2 && plan.snapshot.run.strategy?.mode === 'delegated', 'P9_PLAN_INVALID');
      const workers = await resume('initialWorkers'); ensure(workers.snapshot.commands.length === 3 && workers.snapshot.artifacts.length === 1 && workers.snapshot.clarifications?.length === 1, 'P9_INITIAL_WORKERS_INVALID');
      const requestState = await resume('mainRequest'), request = requestState.snapshot.peerConsultations?.[0];
      ensure(requestState.snapshot.commands.length === 4 && requestState.snapshot.peerConsultations?.length === 1 && request, 'P9_PEER_REQUEST_MISSING');
      targetBaseline = { taskId: request.targetTaskId, artifactId: request.targetResultId, taskBytes: requestState.taskBytes[request.targetTaskId], artifactBytes: requestState.artifactBytes[request.targetResultId] };
      ensure(targetBaseline.taskBytes && targetBaseline.artifactBytes, 'P9_TARGET_BASELINE_MISSING');
      await resume('peerReply'); before = checkpoint('beforeCancellation'); ensure(gate, 'P9_FAULT_NOT_INJECTED'); genuine = gate.snapshot();
      ensure(before.snapshot.commands.find(command => command.id === target)?.status === 'unknown', 'P9_FAULT_NOT_UNKNOWN');
    } else {
      phase = 'directHeld'; service.resume(runId, { requestId: randomUUID(), mode: 'step' });
      const held = await bounded(heldResult, 240000, 'P9_HELD_RESULT_TIMEOUT'); ensure(held.status === 'completed', 'P9_HELD_TERMINAL_FAILED');
      before = checkpoint('beforeCancellation', true); genuine = JSON.parse(readFileSync(join(directory, 'held.private.json'), 'utf8'));
      ensure(before.snapshot.run.status === 'completed' && before.snapshot.commands.at(-1)?.status === 'acked' && !service.detail(runId).run.control.canAccept, 'P9_NOT_COMPLETED_UNSETTLED');
    }
    ensure(selected && target, 'P9_TARGET_NOT_SELECTED');
    const cancel = { requestId: randomUUID(), reason: 'Explicit synthetic cancellation test. Permanently stop this run and retain late native terminals only as audit.' };
    phase = 'cancel'; cancelFence = true; service.cancel(runId, cancel); await bounded(service.waitForIdle(), 60000, 'P9_CANCEL_CLEANUP_TIMEOUT');
    const committed = checkpoint('cancelled'); ensure(committed.snapshot.run.status === 'cancelled' && committed.snapshot.cancellation?.requestId === cancel.requestId, 'P9_CANCEL_NOT_COMMITTED');
    const committedHash = digest(committed); service.cancel(runId, cancel); ensure(digest(readState(dbPath, runId)) === committedHash, 'P9_CANCEL_REPLAY_MUTATED');
    evidence.cancelReplayIdempotent = true; evidence.rejectedBeforeRecovery = rejectNewExecution();
    const counts = () => ['runTurn', 'turn/start', 'thread/start'].map(type => trace.filter(event => event.type === type).length);
    const noStartBaseline = counts(), beforeRestart = readState(dbPath, runId);
    phase = 'restart'; await bounded(service.close(), 60000, 'P9_CLOSE_TIMEOUT'); service = makeService();
    const reopened = checkpoint('reopened'); ensure(digest(reopened) === digest(beforeRestart), 'P9_RESTART_MUTATED');
    const reconciliationRequest = randomUUID(), reconciled = await resume('reconcileOnly', 'reconcile', reconciliationRequest);
    ensure(JSON.stringify(counts()) === JSON.stringify(noStartBaseline), 'P9_RECONCILE_EXECUTED');
    ensure(digest(reconciled.receipts) === digest(before.receipts), 'P9_LATE_TOOL_RECEIPTS');
    const replayBaseline = digest(reconciled); service.resume(runId, { requestId: reconciliationRequest, mode: 'reconcile' }); await service.waitForIdle();
    ensure(digest(readState(dbPath, runId)) === replayBaseline && JSON.stringify(counts()) === JSON.stringify(noStartBaseline), 'P9_RECONCILE_REPLAY_MUTATED');
    evidence.checks = checkP9FaultCancellation(scenario, before.snapshot, reconciled.snapshot, trace, genuine);
    evidence.genuineFault = genuine; evidence.reconcileReplayIdempotent = true; evidence.rejectedAfterRecovery = rejectNewExecution();
    ensure(reconciled.acceptance === null && !service.detail(runId).run.control.canAccept && service.detail(runId).reportDigest === null, 'P9_CANCELLED_REPORT_ACCEPTABLE');
    evidence.unacceptableAfterCancellation = true;
    if (targetBaseline) evidence.acceptedTargetBytes = { taskSha256: hash(targetBaseline.taskBytes), artifactBodySha256: hash(targetBaseline.artifactBytes), unchanged: true };
    evidence.postCancellationModelStarts = 0;
  } catch (error) { failed = error; evidence.errorCode = safeCode(error); }
  finally {
    phase = 'cleanup'; try { await bounded(service?.close() ?? Promise.resolve(), 60000, 'P9_CLEANUP_TIMEOUT'); }
    catch (error) { failed ??= error; evidence.cleanupErrorCode = safeCode(error); }
    try {
      ensure(!traceError, 'P9_TRACE_INCOMPLETE'); compiled.assertUnchanged();
      if (runId) {
        const final = readState(dbPath, runId); save(join(directory, 'final.private.json'), final);
        evidence.processAudit = checkP3ProcessAudits(dataDir, final.snapshot);
        const audit = evidence.processAudit as { passed: boolean; processRecords: number };
        ensure(audit.passed && audit.processRecords === processes.length, 'P9_PROCESS_AUDIT_FAILED');
        if (!failed) ensure(processes.length === (scenario === 'consultation_ack' ? 12 : 4), 'P9_PROCESS_COUNT_INVALID');
      }
      ensure(processes.length > 0 && new Set(processes.map(row => row.auditPath)).size === processes.length, 'P9_PROCESS_TRACE_INVALID');
      for (const recorded of processes) {
        const audit = JSON.parse(readFileSync(recorded.auditPath, 'utf8'));
        ensure(audit.pid === recorded.pid && audit.processGroupId === recorded.pid && audit.controller?.pid === process.pid
          && audit.exitObserved === true && audit.processGroupAbsent === true && audit.closedAt >= audit.spawnedAt, 'P9_PROCESS_EXIT_UNCONFIRMED');
        let absent = false; try { process.kill(-recorded.pid, 0); } catch (error) { absent = (error as NodeJS.ErrnoException).code === 'ESRCH'; }
        ensure(absent, 'P9_OWNED_GROUP_PRESENT');
      }
      evidence.allCreatedProcesses = { count: processes.length, uniqueAuditPaths: true, exited: true, groupsAbsent: true };
    } catch (error) { failed ??= error; evidence.auditErrorCode = safeCode(error); }
    evidence.nativeTerminalFailures = trace.filter(event => event.type === 'turn.completed' && event.status !== 'completed');
    evidence.passed = !failed; evidence.finishedAt = Date.now();
    save(join(directory, 'trace.private.json'), { events: trace, processes, truncated: traceError }); save(join(directory, 'evidence.private.json'), evidence);
  }
  if (failed) throw failed;
  return { scenario, passed: true, checks: evidence.checks, cancelReplayIdempotent: true, reconcileReplayIdempotent: true,
    unacceptableAfterCancellation: true, processAudit: evidence.processAudit, allCreatedProcesses: evidence.allCreatedProcesses };
}
export async function runP9FaultLive(options: P9FaultOptions) {
  ensure(options.live === true, 'P9_LIVE_OPT_IN_REQUIRED');
  ensure(options.scenario === undefined || P9_FAULT_SCENARIOS.includes(options.scenario), 'P9_SCENARIO_INVALID');
  ensure(isAbsolute(options.codexBin) && isAbsolute(options.dataDir), 'P9_ABSOLUTE_PATHS_REQUIRED'); accessSync(options.codexBin, constants.X_OK);
  const binary = realpathSync(options.codexBin); ensure(lstatSync(binary).isFile(), 'P9_BINARY_INVALID'); freshDirectory(options.dataDir);
  const evidence: Record<string, unknown> = { schemaVersion: 1, passed: false, startedAt: Date.now(), binarySha256: hash(readFileSync(binary)), cases: [] };
  try {
    const compiled = await loadCompiled(); evidence.compiledBuild = compiled.build;
    for (const scenario of options.scenario ? [options.scenario] : P9_FAULT_SCENARIOS) {
      const result = await runScenario({ ...options, codexBin: binary }, scenario, compiled);
      (evidence.cases as unknown[]).push(result); process.stdout.write(JSON.stringify({ type: 'p9.fault.passed', ...result }) + '\n');
    }
    evidence.passed = true;
  } catch (error) { evidence.errorCode = safeCode(error); throw error; }
  finally { evidence.finishedAt = Date.now(); save(join(options.dataDir, 'evidence.private.json'), evidence); }
  return evidence;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await runP9FaultLive(parseP9FaultArgs(process.argv.slice(2))); }
  catch (error) { process.stderr.write(JSON.stringify({ type: 'p9.fault.failed', code: safeCode(error) }) + '\n'); process.exitCode = 1; }
}
