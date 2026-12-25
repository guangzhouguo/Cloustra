import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { OrchestrationDetail } from '../src/shared/orchestration.js';
import type { RunSnapshot } from '../src/server/orchestration/types.js';
import { P11_FIXTURES } from './orchestration-p11-fixtures.ts';
import { createP11Manifest, assertP11Manifest, evaluateP11Trial, renderP11Report, type P11Manifest, type P11TrialResult } from './orchestration-p11-evaluation.ts';
import { readP9Snapshot } from './orchestration-p9-live.ts';
import { checkP3ProcessAudits } from './orchestration-p3-live.ts';
import { preparePreviewDirectory, savePrivateJson, startOrchestrationPreview } from './orchestration-ui-preview.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const failure = (code: string) => Object.assign(new Error(code), { code });
function ensure(value: unknown, code: string): asserts value { if (!value) throw failure(code); }
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const modulePath = (name: string) => join(root, 'dist/server/server', name + '.js');
/** Fingerprint every frozen executable/asset, including MCP entry and tool schemas. */
export function p11TreeHash(directory: string): string {
  const entries: [string, string][] = [];
  const walk = (relative: string) => {
    for (const entry of readdirSync(join(directory, relative), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = join(relative, entry.name), path = join(directory, name);
      ensure(!entry.isSymbolicLink(), 'P11_BUILD_SYMLINK_REJECTED');
      if (entry.isDirectory()) walk(name);
      else { ensure(entry.isFile(), 'P11_BUILD_NONFILE'); entries.push([name, sha(readFileSync(path))]); }
    }
  };
  walk(''); return sha(JSON.stringify(entries));
}
export interface P11Options { dataDir: string; codexBin: string; model: string; resume: boolean; reportOnly: boolean; stopAfter: number }
export function parseP11Args(args: string[]): P11Options {
  const value: Record<string, string> = {}; const flags = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (['--live', '--resume', '--report-only'].includes(key)) { ensure(!flags.has(key), 'P11_DUPLICATE_ARGUMENT'); flags.add(key); }
    else { ensure(['--data-dir', '--codex', '--model', '--stop-after'].includes(key) && !Object.hasOwn(value, key) && !!args[i + 1] && !args[i + 1].startsWith('--'), 'P11_INVALID_ARGUMENT'); value[key] = args[++i]; }
  }
  ensure(flags.has('--live') !== flags.has('--report-only'), 'P11_EXPLICIT_MODE_REQUIRED');
  ensure(!flags.has('--report-only') || !value['--stop-after'], 'P11_INVALID_ARGUMENT');
  ensure(isAbsolute(value['--data-dir'] ?? '') && isAbsolute(value['--codex'] ?? '') && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value['--model'] ?? ''), 'P11_PATH_OR_MODEL_REQUIRED');
  const stopAfter = value['--stop-after'] === undefined ? 12 : Number(value['--stop-after']);
  ensure(Number.isInteger(stopAfter) && stopAfter >= 1 && stopAfter <= 12, 'P11_INVALID_STOP_AFTER');
  return { dataDir: resolve(value['--data-dir']), codexBin: value['--codex'], model: value['--model'], resume: flags.has('--resume'), reportOnly: flags.has('--report-only'), stopAfter };
}
function privateJson(path: string): any {
  const stat = lstatSync(path);
  ensure(stat.isFile() && !stat.isSymbolicLink() && stat.uid === process.getuid?.() && !(stat.mode & 0o077) && stat.size < 4 * 1024 * 1024, 'P11_PRIVATE_FILE_REQUIRED');
  return JSON.parse(readFileSync(path, 'utf8'));
}
function assertDirectory(path: string) {
  ensure(isAbsolute(path), 'P11_ABSOLUTE_DIRECTORY_REQUIRED');
  for (let current = resolve(path); ; current = dirname(current)) {
    ensure(!existsSync(current) || !lstatSync(current).isSymbolicLink(), 'P11_SYMLINK_REJECTED');
    if (current === dirname(current)) break;
  }
  if (existsSync(path)) { const stat = lstatSync(path); ensure(stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077), 'P11_PRIVATE_DIRECTORY_REQUIRED'); }
}
export function checkP11Profiles(snapshot: RunSnapshot, audits: readonly any[]) {
  const errors: string[] = [], providers = new Set<string>(); let confirmedCommands = 0, reroutes = 0;
  const requested = snapshot.run.executionContract;
  if (!requested || !snapshot.commands.length) return { valid: false, errors: ['NO_PROFILED_COMMANDS'], providers: [], confirmedCommands, reroutes };
  for (const command of snapshot.commands) {
    const rows = audits.filter(a => a.runId === snapshot.run.id && a.commandId === command.id);
    if (!command.threadId || !command.turnId || !rows.length) { errors.push('MISSING_BOUND_PROFILE'); continue; }
    let confirmed = false, bound = false;
    for (const row of rows) {
      if (row.schemaVersion !== 1 || row.truncated || row.requested?.model !== requested.model || row.requested?.effort !== requested.effort || !Array.isArray(row.events)) { errors.push('PROFILE_AUDIT_INVALID'); continue; }
      for (const event of row.events) {
        if (event.type === 'model.rerouted') { reroutes++; errors.push('OBSERVED_REROUTE'); }
        if (event.type === 'thread.profile') {
          if (event.status !== 'confirmed' || event.threadId !== command.threadId || event.model !== requested.model || event.reasoningEffort !== requested.effort || typeof event.modelProvider !== 'string' || !event.modelProvider) errors.push('THREAD_PROFILE_MISMATCH');
          else { confirmed = true; providers.add(event.modelProvider); }
        }
        if (event.type === 'turn.bound' && event.threadId === command.threadId && event.turnId === command.turnId) bound = true;
      }
    }
    if (confirmed && bound) confirmedCommands++; else errors.push('PROFILE_BINDING_INCOMPLETE');
  }
  if (providers.size !== 1) errors.push('PROVIDER_MISMATCH');
  return { valid: errors.length === 0, errors: [...new Set(errors)], providers: [...providers], confirmedCommands, reroutes };
}
/** Evidence failures affect comparability, never erase the independent quality grade. */
export function withP11Evidence(result: P11TrialResult, cleanupConfirmed: boolean, providersMatch: boolean): P11TrialResult {
  const codes = [...(!cleanupConfirmed && result.classification !== 'not_started' ? ['PROCESS_CLEANUP_UNCONFIRMED'] : []),
    ...(!providersMatch ? ['EXPERIMENT_PROVIDER_MISMATCH'] : [])];
  return { ...result, reasons: [...new Set([...result.reasons, ...codes])], eligible: result.eligible && cleanupConfirmed && providersMatch,
    classification: codes.length && ['completed_correct', 'completed_incorrect'].includes(result.classification) ? 'infrastructure_failure' : result.classification };
}
export function readProfileAudits(dataDir: string): any[] {
  const diagnostics = join(dataDir, 'diagnostics'); if (!existsSync(diagnostics)) return [];
  const rows: any[] = [];
  for (const invocation of readdirSync(diagnostics, { withFileTypes: true })) if (invocation.isDirectory()) {
    for (const command of readdirSync(join(diagnostics, invocation.name), { withFileTypes: true })) if (command.isDirectory()) {
      const path = join(diagnostics, invocation.name, command.name, 'profile.json');
      if (existsSync(path)) { ensure(rows.length < 512, 'P11_PROFILE_LIMIT'); rows.push(privateJson(path)); }
    }
  }
  return rows;
}
/** Native threads and submission identities are never shared across trials. */
export function checkP11Isolation(snapshots: readonly RunSnapshot[]): boolean {
  const owners = new Map<string, string>(), messages = new Set<string>(), commands = new Set<string>();
  for (const snapshot of snapshots) {
    for (const command of snapshot.commands) {
      if (commands.has(command.id) || messages.has(command.clientMessageId)) return false;
      commands.add(command.id); messages.add(command.clientMessageId);
      if (command.threadId) {
        const previous = owners.get(command.threadId);
        if (previous && previous !== snapshot.run.id) return false;
        owners.set(command.threadId, snapshot.run.id);
      }
    }
  }
  return true;
}
export interface TrialProgress { phase: 'pending' | 'started' | 'settled'; startedAt?: number; settledAt?: number; result?: P11TrialResult }
interface Progress { schemaVersion: 1; manifestSha256: string; trials: Record<string, TrialProgress> }
/** A started receipt is never turned back into pending, even if no ACK was saved. */
export function p11ResumeAction(progress: TrialProgress, snapshot: RunSnapshot): 'start' | 'reconcile' | 'observe' {
  if (progress.phase === 'pending' && snapshot.commands.length === 0 && snapshot.run.status === 'running') return 'start';
  if (snapshot.commands.some(c => ['dispatching', 'acked', 'unknown'].includes(c.status))) return 'reconcile';
  return 'observe';
}
async function selectRun(page: Page, url: string, runId: string) {
  await page.evaluate(id => localStorage.setItem('butler:orchestration:selected', id), runId);
  const pending = page.waitForResponse(r => new URL(r.url()).pathname === `/api/orchestration/runs/${runId}` && r.request().method() === 'GET');
  await page.goto(url); const response = await pending;
  ensure(response.ok(), 'P11_UI_DETAIL_FAILED'); const detail = await response.json() as OrchestrationDetail;
  ensure(detail.run.id === runId, 'P11_UI_WRONG_RUN');
  await page.waitForFunction(id => localStorage.getItem('butler:orchestration:selected') === id && document.querySelector('[aria-label="执行与用量记录"]'), runId);
  return detail;
}
/** Missing planned rows remain not_started; never create a row while observing. */
export function readP11Snapshots(dbPath: string, manifest: P11Manifest): (RunSnapshot | null)[] {
  if (!existsSync(dbPath)) return manifest.trials.map(() => null);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON');
    const ids = new Set(db.prepare('SELECT id FROM runs').all().map(row => String(row.id)));
    return manifest.trials.map(trial => ids.has(trial.runId) ? readP9Snapshot(dbPath, trial.runId) : null);
  } finally { db.close(); }
}
async function summarizeP11(dataDir: string, manifest: P11Manifest, progress?: Progress) {
  const serviceDir = join(dataDir, 'preview', 'orchestration'), dbPath = join(serviceDir, 'orchestration.sqlite');
  const snapshots = readP11Snapshots(dbPath, manifest), isolated = checkP11Isolation(snapshots.filter((s): s is RunSnapshot => s !== null));
  let profileRows: any[] = [];
  try { profileRows = readProfileAudits(serviceDir); } catch { /* Missing/corrupt audit excludes settings confirmation. */ }
  const profiles = Object.fromEntries(manifest.trials.map((t, index) => [t.id, snapshots[index] ? checkP11Profiles(snapshots[index]!, profileRows) : null]));
  const providers = [...new Set(Object.values(profiles).flatMap(p => p?.providers ?? []))];
  const audits: Record<string, ReturnType<typeof checkP3ProcessAudits> | null> = {};
  const projector = await import(pathToFileURL(modulePath('orchestration/execution-measurements')).href) as typeof import('../src/server/orchestration/execution-measurements.js');
  const db = existsSync(dbPath) ? new DatabaseSync(dbPath, { readOnly: true }) : null;
  try {
    db?.exec('PRAGMA query_only=ON');
    const results = manifest.trials.map((trial, index) => {
      const snapshot = snapshots[index], profile = profiles[trial.id];
      const usage = snapshot?.commands.filter(c => c.threadId && c.turnId).map(c => ({ commandId: c.id, threadId: c.threadId!, turnId: c.turnId!,
        responses: db!.prepare('SELECT body FROM command_usage_responses WHERE command_id=? ORDER BY rowid').all(c.id).map(r => JSON.parse(String(r.body))),
        reads: db!.prepare('SELECT body,recorded_at,sequence FROM command_usage_reads WHERE command_id=? ORDER BY sequence').all(c.id).map(r => ({ ...JSON.parse(String(r.body)), recordedAt: Number(r.recorded_at), sequence: Number(r.sequence) })) })) ?? [];
      const measurements = snapshot ? projector.projectExecutionMeasurements(snapshot, usage) : null;
      const result = evaluateP11Trial(manifest, trial, snapshot, measurements, !!profile?.valid && isolated);
      let audit: ReturnType<typeof checkP3ProcessAudits> | null = null;
      try { if (snapshot?.commands.length) audit = checkP3ProcessAudits(serviceDir, snapshot); } catch { /* Audit unavailable: retain the sample with a gap. */ }
      audits[trial.id] = audit;
      const value = withP11Evidence(result, audit?.passed ?? false, providers.length <= 1);
      const item = progress?.trials[trial.id];
      if (item?.startedAt !== undefined && item.settledAt !== undefined && item.settledAt >= item.startedAt) value.elapsedMs = item.settledAt - item.startedAt;
      return value;
    });
    const report = { schemaVersion: 1, manifestSha256: sha(JSON.stringify(manifest)), results, profiles, processAudits: audits,
      isolated, providers, comparableProviders: providers.length <= 1,
      interpretation: 'Descriptive paired fixtures only. Requested model and native thread confirmation; no per-response model attestation. Observed usage is incomplete billing coverage.' };
    savePrivateJson(join(dataDir, 'report.private.json'), report);
    const reportPath = join(dataDir, 'report.md'); writeFileSync(reportPath, renderP11Report(manifest, results), { mode: 0o600 });
    return { reportPath, results };
  } finally { db?.close(); }
}
export async function runP11(options: P11Options) {
  assertDirectory(options.dataDir);
  const existed = existsSync(options.dataDir);
  ensure(options.resume || options.reportOnly ? existed : !existed, 'P11_FRESH_OR_OWNED_DIRECTORY_REQUIRED');
  if (!existed) mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const manifestPath = join(options.dataDir, 'manifest.private.json'), progressPath = join(options.dataDir, 'progress.private.json');
  const previewDir = join(options.dataDir, 'preview'), serviceDir = join(previewDir, 'orchestration'), dbPath = join(serviceDir, 'orchestration.sqlite');
  const release = JSON.parse(readFileSync(join(root, 'dist/server/release-info.json'), 'utf8'));
  const currentBuildSha = () => sha(JSON.stringify([p11TreeHash(join(root, 'dist')), process.version, process.platform, process.arch, ...['live', 'evaluation', 'fixtures'].map(n => readFileSync(join(root, `scripts/orchestration-p11-${n}.ts`), 'utf8'))]));
  const identity = { model: options.model, buildId: release.buildId as string,
    buildSha256: currentBuildSha(),
    binarySha256: sha(readFileSync(options.codexBin)), fixtureSourceSha256: sha(readFileSync(join(root, 'scripts/orchestration-p11-fixtures.ts'))) };
  const skills = await import(pathToFileURL(modulePath('orchestration/lead-skill')).href) as typeof import('../src/server/orchestration/lead-skill.js');
  const policySha256 = skills.loadLeadSkill(4).sha256;
  let manifest: P11Manifest;
  if (existed) { manifest = privateJson(manifestPath); assertP11Manifest(manifest, { ...identity, policySha256 }); }
  else { manifest = createP11Manifest({ experimentId: randomUUID(), ...identity, policySha256 }); writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); }
  const manifestSha256 = sha(JSON.stringify(manifest));
  const ledger = await import(pathToFileURL(modulePath('orchestration/store')).href) as typeof import('../src/server/orchestration/store.js');
  const locks = await import(pathToFileURL(modulePath('instance')).href) as typeof import('../src/server/instance.js');
  const releaseLock = options.reportOnly ? () => {} : locks.acquireInstanceLock(options.dataDir);
  let progress!: Progress;
  let preview: Awaited<ReturnType<typeof startOrchestrationPreview>> | undefined, browser: Browser | undefined;
  const uiChecks: object[] = [], profiles: Record<string, ReturnType<typeof checkP11Profiles>> = {}, audits: Record<string, ReturnType<typeof checkP3ProcessAudits>> = {};
  let failed: unknown, cleanupBlocked = false;
  try {
    if (existsSync(progressPath)) progress = privateJson(progressPath);
    else { ensure(!options.reportOnly, 'P11_PROGRESS_MISSING'); progress = { schemaVersion: 1, manifestSha256, trials: Object.fromEntries(manifest.trials.map(t => [t.id, { phase: 'pending' as const }])) }; savePrivateJson(progressPath, progress); }
    ensure(progress.schemaVersion === 1 && progress.manifestSha256 === manifestSha256 && Object.keys(progress.trials).length === manifest.trials.length
      && manifest.trials.every(t => ['pending', 'started', 'settled'].includes(progress.trials[t.id]?.phase)), 'P11_PROGRESS_MISMATCH');
    if (!options.reportOnly) {
      preparePreviewDirectory(previewDir, root); mkdirSync(serviceDir, { recursive: true, mode: 0o700 });
      const store = new ledger.OrchestrationStore(dbPath);
      try {
        const ids = store.listRunIds(100);
        ensure(ids.every(id => manifest.trials.some(t => t.runId === id)), 'P11_FOREIGN_RUN');
        for (const trial of manifest.trials) if (!ids.includes(trial.runId)) {
          ensure(progress.trials[trial.id].phase === 'pending', 'P11_MISSING_STARTED_RUN');
          store.createRun({ id: trial.runId, objective: P11_FIXTURES.find(f => f.id === trial.fixtureId)!.objective, limits: manifest.limits,
            coordinationPolicy: 'peer-v1', executionContract: { version: 1, experimentId: manifest.experimentId, trialId: trial.id,
              requiredMode: trial.mode, model: manifest.model, effort: 'low', maxSubmissions: manifest.maxSubmissions } });
        }
      } finally { store.close(); }
      preview = await startOrchestrationPreview({ projectRoot: root, dataDir: previewDir, codexBin: options.codexBin });
      browser = await chromium.launch({ channel: 'chrome', headless: true }); const page = await browser.newPage({ viewport: { width: 1230, height: 1031 } }); page.setDefaultTimeout(25000);
      const pageErrors: string[] = []; page.on('pageerror', e => pageErrors.push(e.name));
      await page.goto(preview.url); const skip = page.getByRole('button', { name: '稍后设置', exact: true });
      await Promise.race([skip.waitFor(), page.getByRole('button', { name: '打开多 Agent 协作', exact: true }).waitFor()]); if (await skip.isVisible()) await skip.click();
      await page.locator('.workflow-home').hover(); await page.mouse.wheel(0, 6000);
      await page.waitForFunction(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent === '打开多 Agent 协作'), r = b?.getBoundingClientRect(); return r && r.bottom <= innerHeight && r.top >= 0 && document.querySelector('.workflow-home')!.scrollTop > 0 && document.querySelector('.workspace-shell')!.scrollTop === 0; });
      await page.screenshot({ path: join(options.dataDir, 'home-1230x1031.png') });
      await page.getByRole('button', { name: '打开多 Agent 协作', exact: true }).click();
      const bootstrap = await page.request.get(`${preview.url}/api/bootstrap`);
      ensure(bootstrap.ok(), 'P11_BOOTSTRAP_FAILED'); const csrf = (await bootstrap.json()).csrfToken;
      ensure(typeof csrf === 'string' && csrf.length > 0, 'P11_CSRF_REQUIRED');
      let visited = 0;
      for (const trial of manifest.trials) {
        const item = progress.trials[trial.id]; if (item.phase === 'settled') continue;
        if (visited++ >= options.stopAfter) break;
        ensure(currentBuildSha() === manifest.buildSha256 && sha(readFileSync(options.codexBin)) === manifest.binarySha256, 'P11_EXECUTION_IDENTITY_CHANGED');
        const before = readP9Snapshot(dbPath, trial.runId), action = p11ResumeAction(item, before);
        ensure(evaluateP11Trial(manifest, trial, before, null, false).protocolValid, 'P11_STORED_CONTRACT_CHANGED');
        if (action !== 'observe') {
          if (action === 'start') { item.phase = 'started'; item.startedAt = Date.now(); savePrivateJson(progressPath, progress); }
          // The HTTP receipt is predetermined; after any process restart a started trial
          // may only reconcile or be observed. It never submits another continuous intent.
          const response = await page.request.post(`${preview.url}/api/orchestration/runs/${trial.runId}/resume`, { headers: { 'x-butler-token': csrf }, data: {
            requestId: action === 'start' ? trial.requestId : randomUUID(), mode: action === 'start' ? 'continuous' : 'reconcile' } });
          ensure(response.ok(), 'P11_RESUME_HTTP_FAILED'); await preview.service.waitForIdle();
        }
        const detail = await selectRun(page, preview.url, trial.runId), snapshot = readP9Snapshot(dbPath, trial.runId);
        const profile = checkP11Profiles(snapshot, readProfileAudits(serviceDir)); profiles[trial.id] = profile;
        item.result = evaluateP11Trial(manifest, trial, snapshot, detail.measurements ?? null, profile.valid);
        if (snapshot.commands.length) {
          audits[trial.id] = checkP3ProcessAudits(serviceDir, snapshot);
          cleanupBlocked ||= !audits[trial.id].passed;
          item.result = withP11Evidence(item.result, audits[trial.id].passed, true);
        }
        await page.getByRole('region', { name: '执行与用量记录', exact: true }).waitFor();
        if (detail.run.finalReport) {
          const report = page.getByRole('region', { name: '最终整合报告', exact: true });
          ensure((await report.locator('.orchestration-prose').first().innerText()).replace(/\s+/g, '') === detail.run.finalReport.replace(/\s+/g, ''), 'P11_UI_REPORT_MISMATCH');
          if (detail.run.control.canAccept && !detail.run.acceptance) {
            await page.getByLabel('最终验收意见', { exact: true }).fill(item.result.correctness === 'correct' ? 'P11 合成评测：独立程序已逐字段核对。' : 'P11 合成评测：独立程序判分未通过，保留原始样本。');
            const receipt = page.waitForResponse(r => new URL(r.url()).pathname.endsWith(`/runs/${trial.runId}/acceptance`) && r.request().method() === 'POST');
            await page.getByRole('button', { name: item.result.correctness === 'correct' ? '验收通过' : '记录修改意见', exact: true }).click();
            ensure((await receipt).ok(), 'P11_ACCEPTANCE_HTTP_FAILED');
          }
        }
        uiChecks.push({ trialId: trial.id, runId: trial.runId, reportMatches: detail.run.finalReport ? true : null, measurementVersion: detail.measurements?.version });
        await page.screenshot({ path: join(options.dataDir, `${trial.id}.png`), fullPage: true });
        item.phase = item.result.classification === 'unresolved' ? 'started' : 'settled';
        if (item.phase === 'settled') item.settledAt = Date.now();
        savePrivateJson(progressPath, progress);
        process.stdout.write(JSON.stringify({ trial: trial.id, fixture: trial.fixtureId, mode: trial.mode, result: item.result.classification, profileValid: profile.valid, commands: snapshot.commands.length }) + '\n');
        if (cleanupBlocked) break;
      }
      ensure(pageErrors.length === 0, 'P11_BROWSER_ERRORS');
      await browser.close(); browser = undefined; await preview.close(); preview = undefined;
    }
    const summary = await summarizeP11(options.dataDir, manifest, progress);
    if (!options.reportOnly) savePrivateJson(join(options.dataDir, `invocation-${Date.now()}.private.json`), { uiChecks, audits });
    process.stdout.write(JSON.stringify({ report: summary.reportPath, settled: Object.values(progress.trials).filter(t => t.phase === 'settled').length, planned: manifest.trials.length }) + '\n');
    ensure(!cleanupBlocked, 'P11_PROCESS_CLEANUP_UNCONFIRMED');
  } catch (error) { failed = error; throw error; }
  finally {
    let cleanupError: unknown;
    try { await browser?.close(); } catch (error) { cleanupError = error; }
    try { await preview?.close(); } catch (error) { cleanupError ??= error; }
    try { releaseLock(); } catch (error) { cleanupError ??= error; }
    if (cleanupError) failed ??= failure('P11_RESOURCE_CLEANUP_FAILED');
    if (failed) {
      savePrivateJson(join(options.dataDir, 'failure.private.json'), { code: (failed as any)?.code ?? 'P11_EXECUTION_FAILED', at: Date.now() });
      try { await summarizeP11(options.dataDir, manifest, progress); }
      catch { savePrivateJson(join(options.dataDir, 'report-failure.private.json'), { code: 'P11_SUMMARY_FAILED', at: Date.now() }); }
    }
    if (cleanupError) throw failure('P11_RESOURCE_CLEANUP_FAILED');
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void runP11(parseP11Args(process.argv.slice(2))).catch(error => {
  process.stderr.write((typeof error?.code === 'string' ? error.code : 'P11_LIVE_FAILED') + '\n'); process.exitCode = 1;
});
