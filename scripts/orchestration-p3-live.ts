import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { OrchestrationDetail } from '../src/shared/orchestration.js';
import type { RunSnapshot } from '../src/server/orchestration/types.js';
import { P2_OBJECTIVE, checkP2Evidence, emptyP2Evidence, mergeP2Evidence, parseP2Evidence, withCheckpoint, withLifecycle, type P2Evidence } from './orchestration-p2-fixture.ts';
import { savePrivateJson, type PreviewManifest } from './orchestration-ui-preview.ts';

const failure = (code: string) => Object.assign(new Error(code), { code });
const require = createRequire(import.meta.url);
export interface LiveOptions { projectRoot: string; dataDir: string; codexBin: string; timeoutMs?: number; headless?: boolean }
/** Diagnostic files contain genuine exact-turn notifications, never inferred runTurn intervals. */
export function readP3Lifecycle(serviceDataDir: string, runId: string): P2Evidence {
  let evidence = emptyP2Evidence(runId);
  const root = join(serviceDataDir, 'diagnostics');
  if (!existsSync(root)) return evidence;
  let files = 0;
  for (const invocation of readdirSync(root, { withFileTypes: true })) {
    if (!invocation.isDirectory()) continue;
    for (const command of readdirSync(join(root, invocation.name), { withFileTypes: true })) {
      if (!command.isDirectory()) continue;
      const path = join(root, invocation.name, command.name, 'lifecycle.json');
      if (!existsSync(path)) continue;
      if (++files > 128 || lstatSync(path).size > 131072) throw failure('P3_TELEMETRY_LIMIT');
      const value = JSON.parse(readFileSync(path, 'utf8'));
      if (value.runId !== runId) continue;
      if (typeof value.commandId !== 'string' || typeof value.invocationId !== 'string'
        || !['main', 'worker'].includes(value.role) || !Array.isArray(value.events) || value.events.length > 32
        || typeof value.truncated !== 'boolean') throw failure('P3_INVALID_TELEMETRY');
      if (value.truncated) evidence.truncated = true;
      for (const event of value.events) evidence = withLifecycle(evidence, {
        ...event, invocationId: value.invocationId, commandId: value.commandId, role: value.role,
      });
    }
  }
  return parseP2Evidence(evidence, runId);
}
export function readP3Snapshot(database: string, runId: string): RunSnapshot {
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    const run = db.prepare('SELECT body FROM runs WHERE id=?').get(runId);
    if (!run) throw failure('P3_RUN_MISSING');
    const records = (table: string) => db.prepare(`SELECT body FROM ${table} WHERE run_id=? ORDER BY rowid`).all(runId).map(row => JSON.parse(String(row.body)));
    return { run: JSON.parse(String(run.body)), tasks: records('tasks'), commands: records('commands'), artifacts: records('artifacts'),
      events: db.prepare('SELECT * FROM events WHERE run_id=? ORDER BY sequence').all(runId).map(row => ({
        sequence: Number(row.sequence), runId: String(row.run_id), key: String(row.event_key), type: String(row.type),
        payload: JSON.parse(String(row.payload)), handled: Boolean(row.handled), createdAt: Number(row.created_at),
      })) };
  } finally { db.close(); }
}
export function checkP3ProcessAudits(serviceDataDir: string, snapshot: RunSnapshot): {
  passed: boolean; expectedCommands: number; auditedCommands: number; processRecords: number;
  allClosed: boolean; allIdentitiesRecorded: boolean; groupsAbsentNow: boolean;
} {
  const root = join(serviceDataDir, 'diagnostics'), expected = new Set(snapshot.commands.map(command => command.id));
  const counts = new Map<string, number>();
  let processRecords = 0, allClosed = true, allIdentitiesRecorded = true, groupsAbsentNow = true;
  for (const invocation of readdirSync(root, { withFileTypes: true })) {
    if (!invocation.isDirectory()) continue;
    for (const command of readdirSync(join(root, invocation.name), { withFileTypes: true })) {
      if (!command.isDirectory()) continue;
      const directory = join(root, invocation.name, command.name), telemetry = join(directory, 'lifecycle.json');
      if (!existsSync(telemetry)) continue;
      const binding = JSON.parse(readFileSync(telemetry, 'utf8'));
      if (binding.runId !== snapshot.run.id || !expected.has(binding.commandId)) continue;
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith('codex-')) continue;
        const path = join(directory, entry.name, 'process-audit.json');
        if (++processRecords > 256 || !existsSync(path) || lstatSync(path).size > 16384) throw failure('P3_PROCESS_AUDIT_MISSING');
        const value = JSON.parse(readFileSync(path, 'utf8'));
        const validPid = Number.isInteger(value.pid) && value.pid > 1 && value.processGroupId === value.pid;
        allClosed &&= validPid && Number.isFinite(value.spawnedAt) && Number.isFinite(value.closedAt)
          && value.closedAt >= value.spawnedAt && value.exitObserved === true && value.processGroupAbsent === true;
        allIdentitiesRecorded &&= typeof value.identity === 'string' && value.identity.trim().startsWith(String(value.pid) + ' ');
        if (validPid) {
          try { process.kill(-value.pid, 0); groupsAbsentNow = false; }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') groupsAbsentNow = false; }
        } else groupsAbsentNow = false;
        counts.set(binding.commandId, (counts.get(binding.commandId) ?? 0) + 1);
      }
    }
  }
  const complete = [...expected].every(id => (counts.get(id) ?? 0) >= 2);
  return { passed: complete && allClosed && allIdentitiesRecorded && groupsAbsentNow,
    expectedCommands: expected.size, auditedCommands: counts.size, processRecords, allClosed, allIdentitiesRecorded, groupsAbsentNow };
}
function activeWorkerTurns(evidence: P2Evidence): number {
  const active = new Set<string>();
  for (const event of [...evidence.lifecycle].sort((a, b) => a.at - b.at || a.monotonicMs - b.monotonicMs)) {
    if (event.role !== 'worker') continue;
    const key = JSON.stringify([event.invocationId, event.commandId, event.threadId, event.turnId]);
    if (event.type === 'turn.started') active.add(key);
    else active.delete(key);
  }
  return active.size;
}
async function until<T>(read: () => Promise<T> | T, accepts: (value: T) => boolean, timeoutMs: number, code: string): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (accepts(value)) return value;
    if (Date.now() >= deadline) throw failure(code);
    await delay(750);
  }
}
type OwnedPreview = { child: ChildProcess; manifest: PreviewManifest; stop(): Promise<void> };
async function launchPreview(options: LiveOptions, directory: string, port = 0): Promise<OwnedPreview> {
  const script = join(options.projectRoot, 'scripts/orchestration-ui-preview.ts');
  const child = spawn(process.execPath, ['--import', require.resolve('tsx'), script,
    '--root', options.projectRoot, '--data-dir', directory, '--port', String(port), '--codex', options.codexBin],
  { cwd: options.projectRoot, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MAC_BUTLER_RELEASE_CHANNEL: 'development', BUTLER_PUBLIC_ORIGIN: '' } });
  let output = '', errors = '';
  child.stdout?.on('data', chunk => { output = (output + String(chunk)).slice(-4096); });
  child.stderr?.on('data', chunk => { errors = (errors + String(chunk)).slice(-8192); });
  let spawnError = false; child.once('error', () => { spawnError = true; });
  let stopped: Promise<void> | undefined;
  const stop = () => stopped ??= (async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await until(() => child.exitCode !== null || child.signalCode !== null, Boolean, 60000, 'P3_PREVIEW_STOP_TIMEOUT');
    if (child.exitCode !== 0) throw failure('P3_PREVIEW_EXIT_FAILED');
    const manifest = JSON.parse(readFileSync(join(directory, 'preview-manifest.json'), 'utf8')) as PreviewManifest;
    if (manifest.pid !== child.pid || !manifest.closedAt || manifest.cleanupErrorCode) throw failure('P3_PREVIEW_CLEANUP_UNCONFIRMED');
  })();
  try {
    const manifest = await until(() => {
      if (spawnError || child.exitCode !== null || child.signalCode !== null) throw failure('P3_PREVIEW_START_FAILED');
      if (!output.includes('preview.ready') || !existsSync(join(directory, 'preview-manifest.json'))) return null;
      const value = JSON.parse(readFileSync(join(directory, 'preview-manifest.json'), 'utf8')) as PreviewManifest;
      return value.pid === child.pid && value.closedAt === null ? value : null;
    }, value => !!value, 30000, 'P3_PREVIEW_START_TIMEOUT');
    return { child, manifest: manifest!, stop };
  } catch (error) {
    // Only this exact child is signalled; no port-wide or process-name cleanup.
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    try {
      await until(() => spawnError || child.exitCode !== null || child.signalCode !== null, Boolean, 10000, 'P3_PREVIEW_START_CLEANUP_TIMEOUT');
    } catch {
      // No browser is connected before ready, so this startup-only child has never accepted a run.
      child.kill('SIGKILL');
      await until(() => child.exitCode !== null || child.signalCode !== null, Boolean, 10000, 'P3_PREVIEW_START_CLEANUP_TIMEOUT');
    } finally {
      if (errors) savePrivateJson(join(dirname(directory), 'preview-start-error.private.json'), { code: 'P3_PREVIEW_START_FAILED', stderr: errors });
    }
    throw error;
  }
}
export async function runP3Live(options: LiveOptions): Promise<void> {
  if (!isAbsolute(options.projectRoot) || !isAbsolute(options.dataDir) || !isAbsolute(options.codexBin)) throw failure('P3_ABSOLUTE_PATH_REQUIRED');
  if (existsSync(options.dataDir)) throw failure('P3_NEW_DIRECTORY_REQUIRED');
  for (let current = resolve(options.dataDir); ; current = dirname(current)) {
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw failure('P3_SYMLINK_REJECTED');
    if (existsSync(join(current, 'run.json')) || existsSync(join(current, 'orchestration.sqlite'))) throw failure('P3_EXISTING_RUN_REJECTED');
    if (dirname(current) === current) break;
  }
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const rootStat = lstatSync(options.dataDir);
  if (rootStat.isSymbolicLink() || rootStat.uid !== process.getuid?.() || (rootStat.mode & 0o077)) throw failure('P3_PRIVATE_DIRECTORY_REQUIRED');
  const previewDir = join(options.dataDir, 'preview'), serviceDir = join(previewDir, 'orchestration');
  const timeout = options.timeoutMs ?? 600000;
  const evidence: Record<string, unknown> = { schemaVersion: 1, startedAt: new Date().toISOString(), scope: 'Synthetic browser-driven real Codex lifecycle; no legacy shared bridge', passed: false };
  const actions: { method: string; path: string; at: number; mode?: string; decision?: string }[] = [];
  const responses: { method: string; path: string; status: number; at: number }[] = [];
  let preview: OwnedPreview | undefined, browser: Browser | undefined, page: Page | undefined, runId: string | undefined;
  let failureSeen: unknown, networkOverflow = false;
  try {
    evidence.binarySha256 = createHash('sha256').update(readFileSync(options.codexBin)).digest('hex');
    preview = await launchPreview(options, previewDir);
    const originalPort = Number(new URL(preview.manifest.url).port);
    evidence.firstPreview = preview.manifest;
    browser = await chromium.launch({ channel: 'chrome', headless: options.headless ?? true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
    page = await context.newPage(); page.setDefaultTimeout(30000);
    page.on('request', request => {
      const url = new URL(request.url());
      if (request.method() === 'GET' || !url.pathname.startsWith('/api/')) return;
      if (actions.length >= 128) { networkOverflow = true; return; }
      let body: Record<string, unknown> | null = null;
      try { body = request.postDataJSON() as Record<string, unknown> | null; } catch {}
      actions.push({ method: request.method(), path: url.pathname.replace(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi, ':id'), at: Date.now(),
        ...(typeof body?.mode === 'string' ? { mode: body.mode } : {}), ...(typeof body?.decision === 'string' ? { decision: body.decision } : {}) });
    });
    page.on('response', response => {
      const request = response.request(), path = new URL(response.url()).pathname;
      if (request.method() !== 'GET' && path.startsWith('/api/') && responses.length < 128) responses.push({
        method: request.method(), path: path.replace(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi, ':id'), status: response.status(), at: Date.now(),
      });
    });
    const screenshot = async (name: string) => { const path = join(options.dataDir, name + '.png'); await page!.screenshot({ path, fullPage: true }); chmodSync(path, 0o600); };
    await page.goto(preview.manifest.url);
    const skip = page.getByRole('button', { name: '稍后设置', exact: true });
    await Promise.race([skip.waitFor(), page.getByRole('button', { name: '打开多 Agent 协作', exact: true }).waitFor()]);
    if (await skip.isVisible()) await skip.click();
    await page.getByRole('button', { name: '打开多 Agent 协作', exact: true }).click();
    await page.getByLabel('协作目标', { exact: true }).fill(P2_OBJECTIVE);
    const workers = page.getByLabel('并行 worker 数量');
    if (await workers.evaluate(element => element.tagName === 'SELECT')) await workers.selectOption('2');
    else await workers.fill('2');
    const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/orchestration/runs' && response.request().method() === 'POST');
    await page.getByRole('button', { name: '创建协作任务', exact: true }).click();
    const createResponse = await created;
    if (!createResponse.ok()) throw failure('P3_CREATE_FAILED');
    const detail = await createResponse.json() as OrchestrationDetail;
    runId = detail.run.id;
    const read = async () => {
      const response = await page!.request.get(preview!.manifest.url + '/api/orchestration/runs/' + runId);
      if (!response.ok()) throw failure('P3_DETAIL_READ_FAILED');
      return await response.json() as OrchestrationDetail;
    };
    if (detail.commands.length || detail.run.control.phase !== 'idle') throw failure('P3_CREATE_DISPATCHED');
    process.stdout.write('P3_UI_CREATED_IDLE\n');
    await page.getByRole('button', { name: '执行下一批', exact: true }).click();
    const planned = await until(read, value => !value.run.control.active && value.commands.length === 1 && value.commands[0].status === 'completed', timeout, 'P3_PLAN_TIMEOUT');
    if (planned.tasks.length !== 3) throw failure('P3_PLAN_TASK_COUNT');
    await page.getByRole('article', { name: '子任务：decision', exact: true }).waitFor();
    await screenshot('01-planned');
    process.stdout.write('P3_UI_PLAN_READY\n');
    await page.getByRole('button', { name: '连续执行', exact: true }).click();
    await until(() => activeWorkerTurns(readP3Lifecycle(serviceDir, runId!)), value => value === 2, timeout, 'P3_WORKER_OVERLAP_NOT_OBSERVED');
    const active = await read();
    if (active.commands.filter(command => command.role === 'worker' && command.status === 'acked').length !== 2) throw failure('P3_WORKERS_NOT_ACKED');
    evidence.activeWorkerAckCount = 2;
    await page.getByRole('button', { name: '批次后暂停', exact: true }).click();
    await screenshot('01b-workers-pausing');
    const paused = await until(read, value => value.run.control.phase === 'paused' && !value.run.control.active, timeout, 'P3_PAUSE_TIMEOUT');
    if (paused.tasks.filter(task => task.status === 'submitted').length !== 2 || paused.commands.length !== 3
      || paused.commands.some(command => command.status !== 'completed')) throw failure('P3_PAUSE_BOUNDARY_INVALID');
    const decision = paused.tasks.find(task => task.taskKey === 'decision');
    if (!decision || decision.status !== 'queued' || paused.commands.some(command => command.taskId === decision.id)) throw failure('P3_DOWNSTREAM_DISPATCHED_EARLY');
    await page.getByRole('button', { name: '刷新协作记录', exact: true }).click();
    for (const key of ['base', 'audit']) {
      await page.getByRole('article', { name: `子任务：${key}`, exact: true }).getByText('待主 Agent 验收', { exact: true }).waitFor();
    }
    const decisionCard = page.getByRole('article', { name: '子任务：decision', exact: true });
    await decisionCard.getByText('等待依赖验收', { exact: true }).waitFor();
    if (JSON.stringify((await decisionCard.locator('.orchestration-dependency').allTextContents()).sort()) !== JSON.stringify(['audit', 'base'])) throw failure('P3_DOM_DEPENDENCIES_MISSING');
    evidence.pausedDependenciesVisible = true;
    await screenshot('02-paused');
    process.stdout.write('P3_UI_PAUSED_AFTER_PARALLEL_WORKERS\n');
    const countBeforeReload = actions.length;
    await page.reload(); await page.getByRole('button', { name: '连续执行', exact: true }).waitFor();
    if (actions.length !== countBeforeReload) throw failure('P3_RELOAD_MUTATED');
    await preview.stop();
    const firstSnapshot = readP3Snapshot(join(serviceDir, 'orchestration.sqlite'), runId);
    const checkpoint = withCheckpoint(emptyP2Evidence(runId), firstSnapshot, preview.manifest.invocationId, Date.now());
    savePrivateJson(join(options.dataDir, 'paused-checkpoint.private.json'), checkpoint);
    const firstIds = firstSnapshot.commands.map(command => command.id);
    preview = await launchPreview(options, previewDir, originalPort);
    evidence.secondPreview = preview.manifest;
    await page.reload(); await page.getByRole('button', { name: '连续执行', exact: true }).waitFor();
    const restored = await read();
    if (restored.run.control.phase !== 'paused' || JSON.stringify(restored.commands.map(command => command.id).sort()) !== JSON.stringify([...firstIds].sort())) throw failure('P3_RESTART_DID_NOT_PRESERVE_PAUSE');
    if (actions.length !== countBeforeReload) throw failure('P3_RESTART_MUTATED');
    process.stdout.write('P3_UI_RESTART_PRESERVED_PAUSE\n');
    await page.getByRole('button', { name: '连续执行', exact: true }).click();
    const completed = await until(read, value => value.run.control.phase === 'completed' && value.run.control.settled, timeout, 'P3_COMPLETION_TIMEOUT');
    await page.getByRole('button', { name: '刷新协作记录', exact: true }).click();
    for (const key of ['base', 'audit', 'decision']) {
      await page.getByRole('article', { name: `子任务：${key}`, exact: true }).getByText('主 Agent 已验收', { exact: true }).waitFor();
    }
    await decisionCard.getByText('计划版本 2', { exact: true }).waitFor();
    const bindings = await decisionCard.locator('.orchestration-bindings').textContent();
    if (!bindings?.includes('base') || !bindings.includes('audit')) throw failure('P3_DOM_BINDINGS_MISSING');
    const report = page.getByRole('region', { name: '最终整合报告', exact: true });
    await report.getByRole('heading', { name: '主 Agent 的独立贡献', exact: true }).waitFor();
    if (!(await report.textContent())?.includes('32.5')) throw failure('P3_DOM_FINAL_METRIC_MISSING');
    evidence.completedArtifactsAndReportVisible = true;
    await screenshot('03-completed');
    process.stdout.write('P3_UI_COMPLETED_WITH_REVISED_DEPENDENT_TASK\n');
    await page.getByLabel('最终验收意见', { exact: true }).fill('合成场景浏览器验收：已核对修订版本、准确依赖、主 Agent 复算和最终 400/270/130/32.5% 指标。');
    const acceptanceResponse = page.waitForResponse(response => new URL(response.url()).pathname === `/api/orchestration/runs/${runId}/acceptance` && response.request().method() === 'POST');
    await page.getByRole('button', { name: '验收通过', exact: true }).click();
    if (!(await acceptanceResponse).ok()) throw failure('P3_ACCEPTANCE_HTTP_FAILED');
    // A GET can observe the committed row before the browser consumes the POST
    // response. Wait for the actual UI acknowledgement before testing reload.
    await page.getByText('最终验收意见已记录。修改意见不会自动重新执行任务。', { exact: true }).waitFor();
    const accepted = await until(read, value => value.run.acceptance?.decision === 'accept', 30000, 'P3_ACCEPTANCE_TIMEOUT');
    const acceptedActionCount = actions.length;
    await page.reload(); await page.getByText('你已验收通过', { exact: false }).waitFor();
    const refreshed = await read();
    if (refreshed.run.acceptance?.reportDigest !== accepted.reportDigest || actions.length !== acceptedActionCount
      || JSON.stringify(refreshed.commands) !== JSON.stringify(accepted.commands)) throw failure('P3_ACCEPTANCE_RELOAD_CHANGED');
    await screenshot('04-accepted');
    await page.setViewportSize({ width: 390, height: 844 });
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    if (!fits) throw failure('P3_MOBILE_OVERFLOW');
    evidence.mobileViewportFits = true;
    await screenshot('05-accepted-mobile');
    process.stdout.write('P3_UI_ACCEPTANCE_PERSISTED\n');
    await preview.stop();
    const snapshot = readP3Snapshot(join(serviceDir, 'orchestration.sqlite'), runId);
    const p2 = mergeP2Evidence([checkpoint, withCheckpoint(readP3Lifecycle(serviceDir, runId), snapshot, preview.manifest.invocationId, Date.now())], runId);
    const checked = checkP2Evidence(snapshot, p2);
    savePrivateJson(join(options.dataDir, 'p2-evidence.private.json'), p2);
    const ids = snapshot.commands.map(command => command.id);
    evidence.p2 = checked;
    evidence.initialCommandsRetained = firstIds.every(id => ids.includes(id));
    evidence.commandsBeforeRestart = firstIds.length;
    evidence.commandsAfterCompletion = ids.length;
    evidence.humanAcceptance = accepted.run.acceptance;
    evidence.humanAcceptanceContext = 'Explicit browser test of the user acceptance control, using synthetic task data';
    evidence.finalReportDigest = completed.reportDigest;
    evidence.previewCleanupConfirmed = true;
    evidence.processAudits = checkP3ProcessAudits(serviceDir, snapshot);
    evidence.networkTelemetryComplete = !networkOverflow;
    const intendedActions = [
      { path: '/api/orchestration/runs' },
      { path: '/api/orchestration/runs/:id/resume', mode: 'step' },
      { path: '/api/orchestration/runs/:id/resume', mode: 'continuous' },
      { path: '/api/orchestration/runs/:id/pause' },
      { path: '/api/orchestration/runs/:id/resume', mode: 'continuous' },
      { path: '/api/orchestration/runs/:id/acceptance', decision: 'accept' },
    ];
    evidence.uiActionsMatched = actions.length === intendedActions.length && actions.every((action, index) => {
      const intended = intendedActions[index];
      return action.method === 'POST' && action.path === intended.path && action.mode === intended.mode && action.decision === intended.decision;
    });
    evidence.allActionResponsesSucceeded = responses.length === actions.length && responses.every(response => response.status >= 200 && response.status < 300);
    evidence.passed = checked.passed && evidence.initialCommandsRetained === true && ids.length === 6
      && (evidence.processAudits as { passed: boolean }).passed && !networkOverflow
      && evidence.uiActionsMatched === true && evidence.allActionResponsesSucceeded === true;
    if (!evidence.passed) throw failure('P3_EVIDENCE_CHECK_FAILED');
  } catch (error) {
    failureSeen = error;
    evidence.errorCode = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'P3_LIVE_FAILED';
    if (page) try { const path = join(options.dataDir, 'failure.private.png'); await page.screenshot({ path, fullPage: true, timeout: 10000 }); chmodSync(path, 0o600); } catch {}
  } finally {
    try { await preview?.stop(); } catch { evidence.cleanupErrorCode = 'P3_PREVIEW_CLEANUP_FAILED'; failureSeen ??= failure('P3_PREVIEW_CLEANUP_FAILED'); }
    try { await browser?.close(); } catch { evidence.browserCleanupErrorCode = 'P3_BROWSER_CLEANUP_FAILED'; failureSeen ??= failure('P3_BROWSER_CLEANUP_FAILED'); }
    evidence.finishedAt = new Date().toISOString(); evidence.actions = actions; evidence.responses = responses;
    if (failureSeen) evidence.passed = false;
    savePrivateJson(join(options.dataDir, 'evidence.private.json'), evidence);
  }
  if (failureSeen) throw failureSeen;
}
async function main() {
  const args = process.argv.slice(2);
  if (!args.includes('--live')) throw failure('P3_LIVE_FLAG_REQUIRED');
  const take = (name: string) => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1]; };
  const dataDir = take('--data-dir'), codexBin = take('--codex');
  if (!dataDir || !codexBin) throw failure('P3_DATA_DIR_AND_CODEX_REQUIRED');
  await runP3Live({ projectRoot: resolve(dirname(fileURLToPath(import.meta.url)), '..'), dataDir, codexBin, headless: !args.includes('--headed') });
  process.stdout.write('P3_BROWSER_LIVE_PASSED\n');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch(error => { process.stderr.write((typeof error?.code === 'string' ? error.code : 'P3_LIVE_FAILED') + '\n'); process.exitCode = 1; });
}
