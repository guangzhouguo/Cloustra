import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { OrchestrationStore } from '../src/server/orchestration/store.ts';
import { OwnedCodexAdapter } from '../src/server/orchestration/codex-adapter.ts';
import { OrchestrationRuntime, safeErrorCode } from '../src/server/orchestration/runtime.ts';
import { orchestrationTools } from '../src/server/orchestration/tools.ts';
import type { RunSnapshot } from '../src/server/orchestration/types.ts';
import { P2_OBJECTIVE, checkP2Evidence, emptyP2Evidence, mergeP2Evidence, parallelWorkerLimit, parseP2Evidence, withCheckpoint, withLifecycle, type P2Evidence } from './orchestration-p2-fixture.ts';

const require = createRequire(import.meta.url);
const DEMO = `这是一个合成数据分析任务，不需要网络、文件操作或外部动作。
三批数据分别为 A: 收入120、成本70；B: 收入200、成本130；C: 收入80、成本50。
请按你的判断派发至少一个自包含的计算或独立核验任务，给出明确验收条件。
你本人也要独立计算并核对总收入、总成本、总利润和总利润率，不能只转发 worker 答案。
收到结果后按准确产物版本验收，最后用中文整合。最终报告要列出上述4个总指标及逐批利润；
ownContribution 要明确写出你自己做的总数复算与交叉检查。`;
const save = (path: string, value: unknown) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
const saveAtomic = (path: string, value: unknown) => {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try { writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: 'wx' }); renameSync(temporary, path); }
  finally { rmSync(temporary, { force: true }); }
};
const sha = (path: string) => existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null;
const identity = (pid: number) => execFileSync('/bin/ps', ['-p', String(pid), '-o', 'pid=,lstart=,comm='], { encoding: 'utf8' }).trim();
function fail(code: string): never { throw Object.assign(new Error(code), { code }); }

function summary(snapshot: RunSnapshot) {
  return {
    runId: snapshot.run.id, status: snapshot.run.status, blockedReason: snapshot.run.blockedReason,
    mainTurns: snapshot.run.mainTurns, limits: snapshot.run.limits,
    tasks: snapshot.tasks.map(task => ({ id: task.id, taskKey: task.taskKey, capability: task.capability, status: task.status, attempt: task.attempt, revision: task.revision, dependsOnTaskIds: task.dependsOnTaskIds })),
    artifacts: snapshot.artifacts.length,
    artifactBindings: snapshot.artifacts.map(({ id, taskId, taskRevision, dependencyBindings, sha256 }) => ({ id, taskId, taskRevision, dependencyBindings, sha256 })),
    commands: snapshot.commands.map(command => ({ id: command.id, role: command.role, taskId: command.taskId, status: command.status, taskRevision: command.taskRevision, dependencyBindings: command.dependencyBindings })),
    settled: snapshot.commands.every(command => ['completed', 'failed'].includes(command.status)),
    events: snapshot.events.length, pendingEvents: snapshot.events.filter(event => !event.handled).length,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args[0];
  const option = (name: string) => { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : undefined; };
  if (!['demo', 'demo-p2', 'run', 'resume', 'inspect'].includes(mode ?? '')) {
    process.stdout.write('Usage: node --import tsx scripts/orchestration-p1.ts demo|demo-p2|run|resume|inspect --data-dir /absolute/private-dir [--live --codex /absolute/codex] [--objective-file /path] [--max-commands 2] [--parallel-workers 1..4] [--protect-pid PID]\n');
    return;
  }
  const dataDir = option('--data-dir');
  if (!dataDir || !isAbsolute(dataDir)) fail('ABSOLUTE_DATA_DIR_REQUIRED');
  const creating = mode === 'demo' || mode === 'demo-p2' || mode === 'run';
  const parallelRaw = option('--parallel-workers');
  if (args.includes('--parallel-workers') && parallelRaw === undefined) fail('INVALID_PARALLEL_WORKERS');
  const initialParallel = creating ? parallelWorkerLimit(parallelRaw, true) : undefined;
  const manifestPath = join(dataDir, 'run.json');
  const dbPath = join(dataDir, 'orchestration.sqlite');
  let objective = mode === 'demo-p2' ? P2_OBJECTIVE : DEMO;
  if (mode !== 'inspect' && !args.includes('--live')) fail('LIVE_OPT_IN_REQUIRED');
  if (mode === 'run') {
    const path = option('--objective-file');
    if (!path || !isAbsolute(path)) fail('OBJECTIVE_FILE_REQUIRED');
    objective = readFileSync(path, 'utf8');
    if (!objective.trim() || objective.length > 16000) fail('INVALID_OBJECTIVE');
  }
  if (creating) {
    if (existsSync(dataDir)) fail('NEW_DATA_DIR_REQUIRED');
    mkdirSync(dataDir, { mode: 0o700 });
  } else if (!existsSync(manifestPath) || !existsSync(dbPath)) fail('OWNED_RUN_MANIFEST_REQUIRED');
  const store = new OrchestrationStore(dbPath);
  let runtime: OrchestrationRuntime | undefined;
  let signal: (() => void) | undefined;
  try {
    const manifest = creating
      ? { kind: 'mac-butler-orchestration-v1', runId: store.createRun({ objective, limits: { maxParallelWorkers: initialParallel! } }).id, demo: mode === 'demo', scenario: mode === 'demo-p2' ? 'p2' : 'p1' }
      : JSON.parse(readFileSync(manifestPath, 'utf8')) as { kind: string; runId: string; demo: boolean; scenario?: string };
    if (manifest.kind !== 'mac-butler-orchestration-v1' || typeof manifest.runId !== 'string') fail('INVALID_RUN_MANIFEST');
    if (manifest.scenario !== undefined && !['p1', 'p2'].includes(manifest.scenario)) fail('INVALID_RUN_MANIFEST');
    if (creating) save(manifestPath, manifest);
    parallelWorkerLimit(parallelRaw, false, store.snapshot(manifest.runId).run.limits.maxParallelWorkers);
    if (mode === 'inspect') {
      process.stdout.write(`${JSON.stringify(summary(store.snapshot(manifest.runId)), null, 2)}\n`);
      return;
    }
    const codexBin = option('--codex');
    if (!codexBin || !isAbsolute(codexBin)) fail('ABSOLUTE_CODEX_BINARY_REQUIRED');
    const binary = realpathSync(codexBin);
    const protectedPids = args.flatMap((arg, index) => arg === '--protect-pid' ? [Number(args[index + 1])] : []);
    if (!protectedPids.every(pid => Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid)) fail('INVALID_PROTECTED_PID');
    const before = protectedPids.map(pid => ({ pid, identity: identity(pid) }));
    const guardedFiles = [
      join(homedir(), '.codex/config.toml'),
      join(homedir(), 'Library/Application Support/Mac Butler/codex-bridge/codex-bridge.json'),
      join(homedir(), 'Library/Application Support/Mac Butler/codex-bridge/codex-connection.json'),
    ].map(path => ({ path, hash: sha(path) }));
    const evidence: Record<string, unknown> = {
      startedAt: new Date().toISOString(), binarySha256: sha(binary),
      version: execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(),
      existingProcessesProtected: before.length, scope: 'owned-stdio; private SQLite; text-only workers',
    };
    const invocationId = `invocation-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const attemptDir = join(dataDir, invocationId);
    mkdirSync(attemptDir, { mode: 0o700 });
    const mcpScript = fileURLToPath(new URL('./orchestration-mcp.ts', import.meta.url));
    const maxCommands = option('--max-commands');
    const p2Path = join(attemptDir, 'p2-evidence.private.json');
    let p2: P2Evidence | undefined;
    const priorP2: P2Evidence[] = [];
    let telemetryFailed = false;
    if (manifest.scenario === 'p2') {
      const previous = readdirSync(dataDir, { withFileTypes: true }).filter(entry => entry.isDirectory()
        && /^invocation-[0-9]+(?:-[a-f0-9]{8})?$/.test(entry.name) && entry.name !== invocationId).sort((a, b) => a.name.localeCompare(b.name));
      if (previous.length > 128) fail('P2_INVOCATION_LIMIT');
      for (const entry of previous) {
        const path = join(dataDir, entry.name, 'p2-evidence.private.json');
        if (!existsSync(path)) continue;
        if (statSync(path).size > 4 * 1024 * 1024) fail('P2_EVIDENCE_TOO_LARGE');
        priorP2.push(parseP2Evidence(JSON.parse(readFileSync(path, 'utf8')), manifest.runId));
      }
      // Each invocation owns its file. A competing CLI cannot overwrite another
      // controller's telemetry while losing the SQLite lease acquisition.
      p2 = emptyP2Evidence(manifest.runId);
    }
    const persistCheckpoint = () => {
      if (!p2) return;
      try { p2 = withCheckpoint(p2, store.snapshot(manifest.runId), invocationId, Date.now()); saveAtomic(p2Path, p2); }
      catch { telemetryFailed = true; }
    };
    persistCheckpoint();
    runtime = new OrchestrationRuntime(store, (command, lease, snapshot) => {
      const workspace = join(dataDir, 'workspaces', command.role === 'main' ? 'main' : command.taskId!);
      mkdirSync(workspace, { recursive: true, mode: 0o700 });
      const diagnosticsDir = join(attemptDir, command.id);
      mkdirSync(diagnosticsDir, { mode: 0o700 });
      const threadId = command.threadId ?? (command.role === 'main' ? snapshot.run.mainThreadId : null);
      return new OwnedCodexAdapter({
        codexBin: binary, workspace, diagnosticsDir, role: command.role,
        ownedThreadIds: threadId ? [threadId] : [],
        ...(p2 ? { onLifecycle: (event) => {
          try {
            p2 = withLifecycle(p2!, { ...event, invocationId, commandId: command.id, role: command.role });
            saveAtomic(p2Path, p2);
          } catch { telemetryFailed = true; }
        } } : {}),
        ...(command.role === 'main' ? {
          mcp: {
            command: process.execPath, args: ['--import', require.resolve('tsx'), mcpScript],
            env: {
              BUTLER_ORCHESTRATION_DB: dbPath, BUTLER_ORCHESTRATION_RUN: lease.runId,
              BUTLER_ORCHESTRATION_COMMAND: command.id, BUTLER_ORCHESTRATION_OWNER: lease.owner,
              BUTLER_ORCHESTRATION_EPOCH: String(lease.epoch),
            },
            tools: orchestrationTools.map(tool => tool.name),
          },
        } : {}),
      });
    }, {
      ...(maxCommands ? { maxCommands: Number(maxCommands) } : {}),
      onProgress: event => { persistCheckpoint(); process.stdout.write(`${JSON.stringify(event)}\n`); },
    });
    signal = () => { void runtime?.stop().catch(() => {}); };
    process.once('SIGINT', signal);
    process.once('SIGTERM', signal);
    try {
      const snapshot = await runtime.drain(manifest.runId);
      evidence.result = summary(snapshot);
      persistCheckpoint();
      if (snapshot.run.status === 'completed') {
        const settled = snapshot.commands.every(command => command.status === 'completed');
        if (!settled) process.exitCode = 1;
        writeFileSync(join(dataDir, 'result.md'), `${snapshot.run.finalReport}\n\n主 Agent 的独立贡献：\n${snapshot.run.ownContribution}\n`, { mode: 0o600 });
        if (manifest.demo) {
          const report = snapshot.run.finalReport ?? '';
          const contribution = snapshot.run.ownContribution ?? '';
          const includesValues = (text: string) => ['400', '250', '150', '37.5'].every(value => text.includes(value));
          const verified = settled && snapshot.tasks.length >= 1 && snapshot.tasks.every(task => task.status === 'accepted')
            && includesValues(report) && ['400', '250', '150'].every(value => contribution.includes(value));
          evidence.syntheticAnswerChecked = verified;
          if (!verified) process.exitCode = 1;
        }
      } else if (snapshot.run.status !== 'running') process.exitCode = 1;
    } catch (error) {
      evidence.errorCode = safeErrorCode(error);
      process.exitCode = 1;
    } finally {
      try { await runtime.stop(); }
      catch (error) {
        evidence.cleanupErrorCode = safeErrorCode(error);
        process.exitCode = 1;
      }
      persistCheckpoint();
      if (p2) {
        try {
          const snapshot = store.snapshot(manifest.runId);
          const combined = mergeP2Evidence([...priorP2, p2], manifest.runId);
          const checked = checkP2Evidence(snapshot, combined);
          evidence.p2 = checked;
          evidence.p2TelemetryComplete = !telemetryFailed && !combined.truncated;
          evidence.workerTurnEvents = combined.lifecycle.filter(event => event.role === 'worker');
          evidence.p2EvidencePath = p2Path;
          evidence.p2EvidenceInvocations = priorP2.length + 1;
          if (telemetryFailed || combined.truncated || snapshot.run.status === 'completed' && !checked.passed) process.exitCode = 1;
        } catch (error) {
          evidence.evidenceErrorCode = safeErrorCode(error);
          process.exitCode = 1;
        }
      }
      evidence.finishedAt = new Date().toISOString();
      evidence.protectedProcessesUnchanged = before.length ? before.every(({ pid, identity: expected }) => {
        try { return identity(pid) === expected; } catch { return false; }
      }) : null;
      evidence.guardedFilesUnchanged = guardedFiles.every(({ path, hash }) => sha(path) === hash);
      if (evidence.protectedProcessesUnchanged === false || evidence.guardedFilesUnchanged === false) process.exitCode = 1;
      save(join(attemptDir, 'evidence.json'), evidence);
      process.stdout.write(`${JSON.stringify({ ...summary(store.snapshot(manifest.runId)), evidencePath: join(attemptDir, 'evidence.json') })}\n`);
    }
  } finally {
    if (signal) {
      process.removeListener('SIGINT', signal);
      process.removeListener('SIGTERM', signal);
    }
    store.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { process.stderr.write(`${safeErrorCode(error)}\n`); process.exitCode = 1; });
}
