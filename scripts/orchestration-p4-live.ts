/** Bounded genuine Codex fault injection. All processes and data belong to this invocation. */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createOwnedAdapterFactory } from '../src/server/orchestration/owned-runtime.js';
import { inspectProcess, processGroupExists, recoverOwnedProcesses } from '../src/server/orchestration/owned-process-recovery.js';
import { OrchestrationRuntime, safeErrorCode, type AdapterFactory } from '../src/server/orchestration/runtime.js';
import { OrchestrationService } from '../src/server/orchestration/service.js';
import { OrchestrationStore } from '../src/server/orchestration/store.js';
import type { OrchestrationDetail } from '../src/shared/orchestration.js';
import { createP4FaultGate, holdGenuineResult } from './orchestration-p4-faults.ts';

const require = createRequire(import.meta.url);
const fail = (code: string): never => { throw Object.assign(new Error(code), { code }); };
const objective = 'P4 synthetic recovery verification. Delegate exactly ONE independent analysis task: calculate 17 + 25 and provide a short arithmetic check. You, the main agent, must independently verify the worker result and compute twice that sum. Accept the correct worker result, then complete_run with both numbers (42 and 84) and your independent calculation. No other tasks, files, network, or tools beyond the five orchestration tools. Keep the report concise.';
const modes = ['lost_ack', 'drop_terminal', 'interrupt', 'controller_crash', 'kill_execution'] as const;
type Mode = typeof modes[number];
type Options = { dataDir: string; codexBin: string; mode: Mode };
function save(path: string, value: unknown) { writeFileSync(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 }); }
function ensureNew(directory: string) {
  if (!isAbsolute(directory) || existsSync(directory)) fail('P4_NEW_ABSOLUTE_DIRECTORY_REQUIRED');
  for (let current = dirname(directory); ; current = dirname(current)) {
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) fail('P4_SYMLINK_REJECTED');
    if (existsSync(join(current, 'orchestration.sqlite'))) fail('P4_EXISTING_LEDGER_REJECTED');
    if (dirname(current) === current) break;
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
}
async function bounded<T>(promise: Promise<T>, ms: number, code: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([promise, new Promise<never>((_yes, no) => { timer = setTimeout(() => no(Object.assign(new Error(code), { code })), ms); })]); }
  finally { clearTimeout(timer); }
}
function assert(value: unknown, code: string): asserts value { if (!value) fail(code); }
function checkFinal(detail: OrchestrationDetail) {
  assert(detail.run.status === 'completed' && detail.run.control.canAccept, 'P4_REPORT_NOT_ACCEPTABLE');
  assert(detail.tasks.length === 1 && detail.tasks[0].status === 'accepted', 'P4_TASK_NOT_ACCEPTED');
  assert(/\b42\b/.test(detail.run.finalReport ?? '') && /\b84\b/.test(detail.run.finalReport ?? ''), 'P4_REPORT_ARITHMETIC_MISSING');
  const result = JSON.parse(detail.artifacts[0].content);
  assert(/\b42\b/.test(result.answer) && result.evidence.length > 0, 'P4_WORKER_RESULT_INVALID');
}
function processAudits(dataDir: string) {
  const audits: { pid: number; closed: boolean; recovered: boolean; absent: boolean; identities: boolean }[] = [];
  const walk = (directory: string, depth = 0) => {
    assert(depth <= 5, 'P4_AUDIT_DEPTH');
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      assert(!entry.isSymbolicLink(), 'P4_AUDIT_SYMLINK');
      if (entry.isDirectory()) walk(path, depth + 1);
      else if (entry.name === 'process-audit.json') {
        const value = JSON.parse(readFileSync(path, 'utf8'));
        assert(Number.isSafeInteger(value.pid) && value.pid > 1 && value.pid === value.processGroupId, 'P4_AUDIT_PID_INVALID');
        audits.push({ pid: value.pid, closed: value.exitObserved === true && value.processGroupAbsent === true,
          recovered: value.recovery?.processGroupAbsent === true, absent: !processGroupExists(value.pid),
          identities: !!value.controller && !!value.leader && value.schemaVersion === 2 });
      }
    }
  };
  walk(join(dataDir, 'diagnostics'));
  assert(audits.length > 0 && audits.every(item => item.absent && item.identities), 'P4_PROCESS_CLEANUP_UNCONFIRMED');
  return { count: audits.length, allAbsent: true, allIdentitiesRecorded: true, recovered: audits.filter(item => item.recovered).length,
    absentAfterControllerDeath: audits.filter(item => !item.closed && !item.recovered).length };
}
function summarize(detail: OrchestrationDetail) {
  return { status: detail.run.status, phase: detail.run.control.phase, commands: detail.commands.length, artifacts: detail.artifacts.length,
    acceptedTasks: detail.run.acceptedTasks, workerAttempts: detail.tasks.map(task => task.attempt),
    commandStatuses: detail.commands.map(command => ({ role: command.role, status: command.status, error: command.errorCode,
      recovery: command.recovery?.kind, retryable: command.recovery?.retryable })), acceptance: detail.run.acceptance?.decision ?? null };
}
async function controllerChild(options: Options) {
  const directory = lstatSync(options.dataDir);
  assert(directory.isDirectory() && !directory.isSymbolicLink() && !(directory.mode & 0o077)
    && readdirSync(options.dataDir).length === 0, 'P4_CHILD_REQUIRES_NEW_PRIVATE_DIRECTORY');
  const dataDir = join(options.dataDir, 'runtime'), dbPath = join(dataDir, 'orchestration.sqlite');
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const store = new OrchestrationStore(dbPath);
  const { runId } = store.createUiRun({ requestId: randomUUID(), objective, parallelWorkers: 1 });
  save(join(options.dataDir, 'child.private.json'), { pid: process.pid, identity: inspectProcess(process.pid), runId });
  const owned = createOwnedAdapterFactory({ dataDir, dbPath, codexBin: options.codexBin });
  const first = new OrchestrationRuntime(store, owned, { leaseMs: 10000, maxBatches: 1 });
  await first.drain(runId); await first.stop();
  const wrapped: AdapterFactory = Object.assign((...args: Parameters<AdapterFactory>) => {
    const instance = owned(...args);
    return args[0].role === 'worker' ? holdGenuineResult(instance, { evidencePath: join(options.dataDir, 'held.private.json'),
      onHeld() {
        save(join(options.dataDir, 'before-crash.private.json'), store.snapshot(runId));
        process.stdout.write(JSON.stringify({ type: 'p4.held', pid: process.pid, runId }) + '\n');
      } }) : instance;
  }, { prepareRecovery: () => owned.prepareRecovery() });
  const second = new OrchestrationRuntime(store, wrapped, { leaseMs: 10000, maxBatches: 1 });
  try { await second.drain(runId); fail('P4_HOLD_NOT_REACHED'); }
  finally { await second.stop(); store.close(); }
}
async function crashController(options: Options): Promise<string> {
  const child = spawn(process.execPath, ['--import', require.resolve('tsx'), fileURLToPath(import.meta.url), '--controller-child',
    '--data-dir', options.dataDir, '--codex', options.codexBin], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] });
  let buffer = '', errors = '', held = false, invalidOutput = false;
  const exited = new Promise<void>((yes, no) => { child.once('exit', () => yes()); child.once('error', no); });
  const reached = new Promise<string>((yes, no) => {
    child.stdout!.on('data', chunk => {
      if (invalidOutput) return;
      try {
        buffer += String(chunk);
        assert(buffer.length <= 8192, 'P4_CHILD_OUTPUT_LIMIT');
        let line: number;
        while ((line = buffer.indexOf('\n')) >= 0) {
          const frame = JSON.parse(buffer.slice(0, line)); buffer = buffer.slice(line + 1);
          if (frame.type === 'p4.held' && frame.pid === child.pid && typeof frame.runId === 'string') { held = true; yes(frame.runId); }
        }
      } catch (error) { invalidOutput = true; no(error); }
    });
    child.stderr!.on('data', chunk => { errors = (errors + String(chunk)).slice(-8192); });
    child.once('error', no); child.once('exit', () => { if (!held) no(Object.assign(new Error('P4_CHILD_EARLY_EXIT'), { code: 'P4_CHILD_EARLY_EXIT' })); });
  });
  try {
    const runId = await bounded(reached, 240000, 'P4_CONTROLLER_TIMEOUT');
    save(join(options.dataDir, 'controller-signal.private.json'), { pid: child.pid, before: inspectProcess(child.pid!), signal: 'SIGKILL', at: Date.now() });
    // This ChildProcess handle was created above. No lookup by name or listening port.
    assert(child.kill('SIGKILL'), 'P4_CONTROLLER_SIGNAL_FAILED');
    await bounded(exited, 10000, 'P4_CONTROLLER_EXIT_TIMEOUT');
    assert(child.signalCode === 'SIGKILL', 'P4_CONTROLLER_NOT_KILLED');
    await delay(10200); // This fixture uses a ten-second fenced lease.
    return runId;
  } finally {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await bounded(exited, 10000, 'P4_CHILD_CLEANUP_TIMEOUT'); }
    if (errors) save(join(options.dataDir, 'controller-stderr.private.json'), { stderr: errors });
  }
}

export async function runP4Live(options: Options) {
  ensureNew(options.dataDir);
  assert(isAbsolute(options.codexBin), 'P4_ABSOLUTE_BINARY_REQUIRED');
  const dataDir = join(options.dataDir, 'runtime'), dbPath = join(dataDir, 'orchestration.sqlite');
  const evidence: Record<string, unknown> = { schemaVersion: 1, mode: options.mode, startedAt: new Date().toISOString(), passed: false,
    binarySha256: createHash('sha256').update(readFileSync(options.codexBin)).digest('hex'), scope: 'Genuine Codex; source runtime/service; synthetic arithmetic; isolated owned processes' };
  let service: OrchestrationService | undefined, runId = '';
  let gate: ReturnType<typeof createP4FaultGate> | undefined;
  const checkpoint = (name: string) => {
    const detail = service!.detail(runId); save(join(options.dataDir, `${name}.private.json`), detail);
    evidence[name] = summarize(detail); return detail;
  };
  const rawSnapshot = () => {
    const store = new OrchestrationStore(dbPath);
    try { return store.snapshot(runId); } finally { store.close(); }
  };
  const verifyFaultBinding = () => {
    const observed = gate!.snapshot(), raw = rawSnapshot();
    const worker = raw.commands.find(command => command.role === 'worker')!;
    assert(worker.threadId === observed.threadId && worker.turnId === observed.turnId
      && worker.clientMessageId === observed.clientMessageId, 'P4_RECOVERED_BINDING_MISMATCH');
    evidence.exactRemoteBindingVerified = true;
  };
  const resume = async (mode: 'step' | 'continuous' | 'reconcile') => {
    service!.resume(runId, { requestId: randomUUID(), mode });
    await bounded(service!.waitForIdle(), 240000, 'P4_EXECUTION_TIMEOUT');
  };
  const restart = async () => {
    await service?.close();
    service = new OrchestrationService({ dataDir, codexBin: options.codexBin });
  };
  try {
    if (options.mode === 'controller_crash') {
      runId = await crashController(options);
      const recovery = await recoverOwnedProcesses({ dataDir, codexBin: options.codexBin });
      save(join(options.dataDir, 'orphan-recovery.private.json'), recovery);
      evidence.orphanRecovery = { blocked: recovery.blocked, recovered: recovery.entries.filter(entry => entry.status === 'recovered').length,
        allAbsent: recovery.entries.every(entry => entry.processGroupAbsent),
        ownershipProven: recovery.entries.filter(entry => entry.status === 'recovered').every(entry => entry.controllerDead && entry.leaderMatched && entry.scopeMatched) };
      // Codex may exit on stdin EOF after its controller dies. Report that
      // evidence as already absent, never as a signal-based orphan recovery.
      assert(!recovery.blocked && recovery.entries.length > 0 && recovery.entries.every(entry => entry.processGroupAbsent), 'P4_ORPHAN_RECOVERY_FAILED');
      await restart();
      const before = checkpoint('beforeRecovery');
      assert(before.commands.length === 2 && before.commands[1].status === 'acked' && before.artifacts.length === 0, 'P4_CRASH_BOUNDARY_INVALID');
      await resume('reconcile');
      const after = checkpoint('afterRecovery');
      assert(after.commands.length === 2 && after.commands[1].status === 'completed' && after.artifacts.length === 1, 'P4_CRASH_RECONCILIATION_FAILED');
      const held = JSON.parse(readFileSync(join(options.dataDir, 'held.private.json'), 'utf8'));
      const raw = rawSnapshot(), recovered = raw.commands.find(command => command.id === held.commandId);
      assert(recovered?.threadId === held.threadId && recovered?.turnId === held.turnId && recovered?.status === 'completed'
        && raw.artifacts[0].commandId === held.commandId && raw.artifacts[0].sha256 === held.textSha256, 'P4_HELD_RESULT_MISMATCH');
      evidence.exactRemoteBindingVerified = true; evidence.genuineHeldHashVerified = true;
    } else {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      gate = createP4FaultGate({ mode: options.mode, evidencePath: join(options.dataDir, 'fault.private.json') });
      let target: string | undefined;
      const factory = createOwnedAdapterFactory({ dataDir, dbPath, codexBin: options.codexBin,
        adapterOptions: { turnTimeoutMs: options.mode === 'drop_terminal' ? 45000 : 120000 },
        dependenciesForCommand(command) {
          if (command.role === 'worker' && command.attempt === 1 && !target) target = command.id;
          return command.id === target ? { processFactory: gate!.processFactory } : {};
        } });
      service = new OrchestrationService({ dataDir, adapterFactory: factory });
      runId = service.create({ requestId: randomUUID(), objective, parallelWorkers: 1 }).run.id;
      await resume('step');
      const planned = checkpoint('planned');
      assert(planned.tasks.length === 1 && planned.commands.length === 1 && planned.commands[0].status === 'completed', 'P4_MAIN_PLAN_INVALID');
      await resume('step');
      const afterFault = checkpoint('afterFault'), fault = gate.snapshot();
      evidence.fault = { mode: fault.mode, reached: fault.reached, turnStartRequests: fault.turnStartRequests,
        acknowledgementsObserved: fault.acknowledgementsObserved, events: fault.events.map(event => ({ type: event.type, status: event.status })) };
      assert(fault.reached && !fault.truncated && fault.turnStartRequests === 1, 'P4_FAULT_NOT_REACHED_ONCE');
      const worker = afterFault.commands.find(command => command.role === 'worker')!;
      if (options.mode === 'lost_ack') {
        assert(worker.status === 'unknown' && afterFault.artifacts.length === 0, 'P4_ACK_LOSS_NOT_UNKNOWN');
        const db = new OrchestrationStore(dbPath);
        try { assert(db.snapshot(runId).commands.find(command => command.id === worker.id)!.turnId === null, 'P4_ACK_WAS_NOT_WITHHELD'); }
        finally { db.close(); }
        await restart(); await resume('reconcile');
        const recovered = checkpoint('afterRecovery');
        assert(recovered.commands.length === 2 && recovered.artifacts.length === 1 && recovered.commands[1].status === 'completed', 'P4_ACK_RECONCILIATION_FAILED');
        verifyFaultBinding();
      } else if (options.mode === 'drop_terminal') {
        assert(worker.status === 'completed' && afterFault.artifacts.length === 1, 'P4_HISTORY_FALLBACK_FAILED');
        verifyFaultBinding();
        await restart();
      } else if (options.mode === 'interrupt') {
        assert(worker.status === 'failed' && worker.errorCode === 'TURN_INTERRUPTED' && worker.recovery?.retryable, 'P4_INTERRUPTION_NOT_CONFIRMED');
        verifyFaultBinding();
        await restart();
        const request = { requestId: randomUUID(), commandId: worker.id, reason: 'Retry the genuine explicitly interrupted synthetic execution.' };
        const prepared = service!.retry(runId, request);
        const replayed = service!.retry(runId, request);
        assert(prepared.commands.length === 3 && replayed.commands.length === 3 && prepared.run.control.phase === 'paused'
          && prepared.commands[1].status === 'failed' && prepared.commands[2].status === 'queued' && prepared.tasks[0].attempt === 2, 'P4_RETRY_PREPARATION_INVALID');
        checkpoint('retryPrepared');
        await restart();
      } else {
        assert(worker.status === 'unknown', 'P4_KILLED_EXECUTION_NOT_UNKNOWN');
        const beforeForbiddenRetry = JSON.stringify({ commands: afterFault.commands, artifacts: afterFault.artifacts });
        let rejectedBeforeReconcile = false;
        try { service!.retry(runId, { requestId: randomUUID(), commandId: worker.id, reason: 'Verify unknown replay is rejected before reconciliation.' }); }
        catch (error) { rejectedBeforeReconcile = safeErrorCode(error) === 'RECONCILIATION_REQUIRED'; }
        const afterForbiddenRetry = service!.detail(runId);
        assert(rejectedBeforeReconcile && beforeForbiddenRetry === JSON.stringify({ commands: afterForbiddenRetry.commands, artifacts: afterForbiddenRetry.artifacts })
          && gate.snapshot().turnStartRequests === 1, 'P4_UNKNOWN_RETRY_CHANGED_STATE');
        evidence.unknownRetryRejectedBeforeReconcile = true;
        await restart(); await resume('reconcile');
        const recovered = checkpoint('afterRecovery');
        assert(recovered.commands.length === 2, 'P4_RECONCILE_CREATED_WORK');
        verifyFaultBinding();
        evidence.afterKillReconciliation = recovered.commands[1].status;
        assert(['unknown', 'failed', 'completed'].includes(recovered.commands[1].status), 'P4_UNEXPECTED_RECONCILIATION_STATE');
        if (recovered.commands[1].status === 'unknown') {
          assert(!recovered.commands[1].recovery?.retryable && !recovered.run.control.canResume, 'P4_UNKNOWN_RETRY_EXPOSED');
          let rejected = false;
          try { service!.retry(runId, { requestId: randomUUID(), commandId: worker.id, reason: 'Verify unknown replay is rejected.' }); }
          catch (error) { rejected = safeErrorCode(error) === 'RECONCILIATION_REQUIRED'; }
          assert(rejected, 'P4_UNKNOWN_RETRY_NOT_REJECTED');
          evidence.safeUnknown = true;
        }
      }
    }
    if (options.mode !== 'kill_execution') {
      await resume('continuous'); const complete = checkpoint('integrated'); checkFinal(complete);
      service!.accept(runId, { requestId: randomUUID(), expectedRevision: 0, reportDigest: complete.reportDigest!, decision: 'accept',
        reason: 'Verified genuine recovered/retried worker evidence: 17 + 25 = 42 and 2 × 42 = 84; no duplicate command or artifact.' });
      checkpoint('accepted');
    }
    await service?.close(); service = undefined;
    evidence.processAudit = processAudits(dataDir);
    evidence.passed = true;
  } catch (error) {
    evidence.errorCode = safeErrorCode(error); throw error;
  } finally {
    let cleanupError: unknown;
    try { await service?.close(); } catch (error) { cleanupError = error; }
    try {
      if (options.mode === 'controller_crash' && existsSync(dataDir)) {
        const cleanup = await recoverOwnedProcesses({ dataDir, codexBin: options.codexBin });
        save(join(options.dataDir, 'controller-cleanup.private.json'), cleanup);
        if (cleanup.blocked) fail('OWNED_PROCESS_RECOVERY_BLOCKED');
      }
    } catch (error) { cleanupError ??= error; }
    if (cleanupError) { evidence.passed = false; evidence.cleanupErrorCode = safeErrorCode(cleanupError); }
    evidence.finishedAt = new Date().toISOString(); save(join(options.dataDir, 'evidence.private.json'), evidence);
    if (cleanupError) throw cleanupError;
  }
  process.stdout.write(JSON.stringify({ type: 'p4.scenario.passed', mode: options.mode, dataDir: options.dataDir }) + '\n');
}
const argument = (key: string) => { const index = process.argv.indexOf(key); return index < 0 ? undefined : process.argv[index + 1]; };
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dataDir = argument('--data-dir'), codexBin = argument('--codex'), mode = argument('--scenario');
  assert(dataDir && codexBin && isAbsolute(dataDir) && isAbsolute(codexBin), 'P4_ARGUMENTS_REQUIRED');
  if (process.argv.includes('--controller-child')) await controllerChild({ dataDir, codexBin, mode: 'controller_crash' });
  else {
    assert(process.argv.includes('--live'), 'P4_LIVE_OPT_IN_REQUIRED');
    assert(mode && modes.includes(mode as Mode), 'P4_SCENARIO_REQUIRED');
    await runP4Live({ dataDir, codexBin, mode: mode as Mode });
  }
}
