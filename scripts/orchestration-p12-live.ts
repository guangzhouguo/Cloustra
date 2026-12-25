import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { OrchestrationDetail } from '../src/shared/orchestration.js';
import type { RunSnapshot } from '../src/server/orchestration/types.js';
import { P12_FIXTURES } from './orchestration-p12-fixtures.ts';
import { createP12Manifest, assertP12Manifest, evaluateP12Trial, renderP12Report, compareP12Strategies, type P12Manifest, type P12TrialResult } from './orchestration-p12-evaluation.ts';
import { readP9Snapshot } from './orchestration-p9-live.ts';
import { checkP3ProcessAudits } from './orchestration-p3-live.ts';
import { preparePreviewDirectory, savePrivateJson, startOrchestrationPreview } from './orchestration-ui-preview.ts';

import { p11TreeHash as p12TreeHash, checkP11Profiles as checkP12Profiles, checkP11Isolation as checkP12Isolation,
  p11ResumeAction as p12ResumeAction, readProfileAudits } from './orchestration-p11-live.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const failure = (code: string) => Object.assign(new Error(code), { code });
function ensure(value: unknown, code: string): asserts value { if (!value) throw failure(code); }
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const modulePath = (name: string) => join(root, 'dist/server/server', name + '.js');
/** Hash the compiled tree and recursive local import sources used by the observer. */
export function p12ExecutionHash(projectRoot: string): string {
  const seen = new Map<string,string>();
  const visit = (path: string) => {
    if (seen.has(path)) return;
    const info = lstatSync(path); ensure(info.isFile() && !info.isSymbolicLink(), 'P12_RUNNER_SOURCE_INVALID');
    const source = readFileSync(path, 'utf8'); seen.set(path, sha(source));
    for (const match of source.matchAll(/(?:from\s+|import\s*\()\s*['"](\.[^'"]+)['"]/g)) {
      let next = resolve(dirname(path), match[1]);
      if (next.endsWith('.js') && !existsSync(next)) next = next.slice(0,-3)+'.ts';
      if (existsSync(next)) visit(next);
    }
  };
  visit(join(projectRoot, 'scripts/orchestration-p12-live.ts'));
  return sha(JSON.stringify([p12TreeHash(join(projectRoot,'dist')), process.version, process.platform, process.arch,
    [...seen].map(([path,hash]) => [path.slice(projectRoot.length+1),hash]).sort((a,b)=>a[0].localeCompare(b[0])),
    sha(readFileSync(join(projectRoot,'package-lock.json'))) ]));
}
export interface P12Options { dataDir: string; codexBin: string; model: string; resume: boolean; reportOnly: boolean; stopAfter: number }
export function parseP12Args(args: string[]): P12Options {
  const value: Record<string, string> = {}; const flags = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (['--live', '--resume', '--report-only'].includes(key)) { ensure(!flags.has(key), 'P12_DUPLICATE_ARGUMENT'); flags.add(key); }
    else { ensure(['--data-dir', '--codex', '--model', '--stop-after'].includes(key) && !Object.hasOwn(value, key) && !!args[i + 1] && !args[i + 1].startsWith('--'), 'P12_INVALID_ARGUMENT'); value[key] = args[++i]; }
  }
  ensure(flags.has('--live') !== flags.has('--report-only'), 'P12_EXPLICIT_MODE_REQUIRED');
  ensure(!flags.has('--report-only') || !value['--stop-after'], 'P12_INVALID_ARGUMENT');
  ensure(isAbsolute(value['--data-dir'] ?? '') && isAbsolute(value['--codex'] ?? '') && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value['--model'] ?? ''), 'P12_PATH_OR_MODEL_REQUIRED');
  const stopAfter = value['--stop-after'] === undefined ? 36 : Number(value['--stop-after']);
  ensure(Number.isInteger(stopAfter) && stopAfter >= 1 && stopAfter <= 36, 'P12_INVALID_STOP_AFTER');
  return { dataDir: resolve(value['--data-dir']), codexBin: value['--codex'], model: value['--model'], resume: flags.has('--resume'), reportOnly: flags.has('--report-only'), stopAfter };
}
function privateJson(path: string): any {
  const stat = lstatSync(path);
  ensure(stat.isFile() && !stat.isSymbolicLink() && stat.uid === process.getuid?.() && !(stat.mode & 0o077) && stat.size < 4 * 1024 * 1024, 'P12_PRIVATE_FILE_REQUIRED');
  return JSON.parse(readFileSync(path, 'utf8'));
}
function assertDirectory(path: string) {
  ensure(isAbsolute(path), 'P12_ABSOLUTE_DIRECTORY_REQUIRED');
  for (let current = resolve(path); ; current = dirname(current)) {
    ensure(!existsSync(current) || !lstatSync(current).isSymbolicLink(), 'P12_SYMLINK_REJECTED');
    if (current === dirname(current)) break;
  }
  if (existsSync(path)) { const stat = lstatSync(path); ensure(stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077), 'P12_PRIVATE_DIRECTORY_REQUIRED'); }
}
/** Evidence failures affect comparability, never erase the independent quality grade. */
export function withP12Evidence(result: P12TrialResult, cleanupConfirmed: boolean, providersMatch: boolean): P12TrialResult {
  const codes = [...(!cleanupConfirmed && result.classification !== 'not_started' ? ['PROCESS_CLEANUP_UNCONFIRMED'] : []),
    ...(!providersMatch ? ['EXPERIMENT_PROVIDER_MISMATCH'] : [])];
  return { ...result, reasons: [...new Set([...result.reasons, ...codes])], eligible: result.eligible && cleanupConfirmed && providersMatch,
    classification: codes.length && ['completed_correct', 'completed_incorrect'].includes(result.classification) ? 'infrastructure_failure' : result.classification };
}
export interface TrialProgress { phase: 'pending' | 'started' | 'settled'; startedAt?: number; settledAt?: number; result?: P12TrialResult }
interface Progress { schemaVersion: 1; manifestSha256: string; trials: Record<string, TrialProgress> }
async function selectRun(page: Page, url: string, runId: string) {
  const pending = page.waitForResponse(r => new URL(r.url()).pathname === `/api/orchestration/runs/${runId}` && r.request().method() === 'GET');
  await page.evaluate(id => { localStorage.setItem('butler:orchestration:selected', id); location.reload(); }, runId); const response = await pending;
  ensure(response.ok(), 'P12_UI_DETAIL_FAILED'); const detail = await response.json() as OrchestrationDetail;
  ensure(detail.run.id === runId, 'P12_UI_WRONG_RUN');
  await page.waitForFunction(id => localStorage.getItem('butler:orchestration:selected') === id && document.querySelector('[aria-label="执行与用量记录"]'), runId);
  await page.waitForFunction(({ report, reason }) => {
    const text = document.querySelector('[aria-label="最终整合报告"] .orchestration-prose')?.textContent;
    const strategy = document.querySelector('[aria-label="主 Agent 执行策略"]')?.textContent;
    return (!report || text?.replace(/\s+/g,'') === report.replace(/\s+/g,'')) && (!reason || strategy?.includes(reason));
  }, { report: detail.run.finalReport, reason: detail.run.strategy?.reason });
  return detail;
}
/** Missing planned rows remain not_started; never create a row while observing. */
export function readP12Snapshots(dbPath: string, manifest: P12Manifest): (RunSnapshot | null)[] {
  if (!existsSync(dbPath)) return manifest.trials.map(() => null);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON');
    const ids = new Set(db.prepare('SELECT id FROM runs').all().map(row => String(row.id)));
    return manifest.trials.map(trial => ids.has(trial.runId) ? readP9Snapshot(dbPath, trial.runId) : null);
  } finally { db.close(); }
}
export async function summarizeP12(dataDir: string, manifest: P12Manifest, progress?: Progress) {
  const serviceDir = join(dataDir, 'preview', 'orchestration'), dbPath = join(serviceDir, 'orchestration.sqlite');
  const snapshots = readP12Snapshots(dbPath, manifest), isolated = checkP12Isolation(snapshots.filter((s): s is RunSnapshot => s !== null));
  let profileRows: any[] = [];
  try { profileRows = readProfileAudits(serviceDir); } catch { /* Missing/corrupt audit excludes settings confirmation. */ }
  const profiles = Object.fromEntries(manifest.trials.map((t, index) => [t.id, snapshots[index] ? checkP12Profiles(snapshots[index]!, profileRows) : null]));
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
      const result = evaluateP12Trial(manifest, trial, snapshot, measurements, !!profile?.valid && isolated);
      let audit: ReturnType<typeof checkP3ProcessAudits> | null = null;
      try { if (snapshot?.commands.length) audit = checkP3ProcessAudits(serviceDir, snapshot); } catch { /* Audit unavailable: retain the sample with a gap. */ }
      audits[trial.id] = audit;
      const value = withP12Evidence(result, audit?.passed ?? false, providers.length <= 1);
      const item = progress?.trials[trial.id];
      if (item?.startedAt !== undefined && item.settledAt !== undefined && item.settledAt >= item.startedAt) value.elapsedMs = item.settledAt - item.startedAt;
      return value;
    });
    const report = { schemaVersion: 1, manifestSha256: sha(JSON.stringify(manifest)), results, profiles, processAudits: audits,
      isolated, providers, comparableProviders: providers.length <= 1,
      strategyComparisons: compareP12Strategies(manifest, results),
      interpretation: 'Descriptive three-arm fixtures, balanced fixed positions, no strategy-optimality labels. Requested model and native thread confirmation; no per-response model attestation. Observed usage is incomplete billing coverage.' };
    savePrivateJson(join(dataDir, 'report.private.json'), report);
    const reportPath = join(dataDir, 'report.md'); writeFileSync(reportPath, renderP12Report(manifest, results), { mode: 0o600 });
    return { reportPath, results };
  } finally { db?.close(); }
}
export async function runP12(options: P12Options) {
  assertDirectory(options.dataDir);
  const existed = existsSync(options.dataDir);
  ensure(options.resume || options.reportOnly ? existed : !existed, 'P12_FRESH_OR_OWNED_DIRECTORY_REQUIRED');
  if (!existed) mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const manifestPath = join(options.dataDir, 'manifest.private.json'), progressPath = join(options.dataDir, 'progress.private.json');
  const previewDir = join(options.dataDir, 'preview'), serviceDir = join(previewDir, 'orchestration'), dbPath = join(serviceDir, 'orchestration.sqlite');
  const release = JSON.parse(readFileSync(join(root, 'dist/server/release-info.json'), 'utf8'));
  const currentBuildSha = () => p12ExecutionHash(root);
  const identity = { model: options.model, buildId: release.buildId as string,
    buildSha256: currentBuildSha(),
    binarySha256: sha(readFileSync(options.codexBin)), fixtureSourceSha256: sha(readFileSync(join(root, 'scripts/orchestration-p12-fixtures.ts'))) };
  const skills = await import(pathToFileURL(modulePath('orchestration/lead-skill')).href) as typeof import('../src/server/orchestration/lead-skill.js');
  const policySha256 = skills.loadLeadSkill(4).sha256;
  let manifest: P12Manifest;
  if (existed) { manifest = privateJson(manifestPath); assertP12Manifest(manifest, { ...identity, policySha256 }); }
  else { manifest = createP12Manifest({ experimentId: randomUUID(), ...identity, policySha256 }); writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); }
  const manifestSha256 = sha(JSON.stringify(manifest));
  const ledger = await import(pathToFileURL(modulePath('orchestration/store')).href) as typeof import('../src/server/orchestration/store.js');
  const locks = await import(pathToFileURL(modulePath('instance')).href) as typeof import('../src/server/instance.js');
  const releaseLock = options.reportOnly ? () => {} : locks.acquireInstanceLock(options.dataDir);
  let progress!: Progress;
  let preview: Awaited<ReturnType<typeof startOrchestrationPreview>> | undefined, browser: Browser | undefined;
  const invocationId = randomUUID();
  const uiChecks: object[] = [], profiles: Record<string, ReturnType<typeof checkP12Profiles>> = {}, audits: Record<string, ReturnType<typeof checkP3ProcessAudits>> = {};
  let failed: unknown, cleanupBlocked = false;
  try {
    if (existsSync(progressPath)) progress = privateJson(progressPath);
    else { ensure(!options.reportOnly, 'P12_PROGRESS_MISSING'); progress = { schemaVersion: 1, manifestSha256, trials: Object.fromEntries(manifest.trials.map(t => [t.id, { phase: 'pending' as const }])) }; savePrivateJson(progressPath, progress); }
    ensure(progress.schemaVersion === 1 && progress.manifestSha256 === manifestSha256 && Object.keys(progress.trials).length === manifest.trials.length
      && manifest.trials.every(t => ['pending', 'started', 'settled'].includes(progress.trials[t.id]?.phase)), 'P12_PROGRESS_MISMATCH');
    if (!options.reportOnly) {
      preparePreviewDirectory(previewDir, root); mkdirSync(serviceDir, { recursive: true, mode: 0o700 });
      const store = new ledger.OrchestrationStore(dbPath);
      try {
        const ids = store.listRunIds(100);
        ensure(ids.every(id => manifest.trials.some(t => t.runId === id)), 'P12_FOREIGN_RUN');
        for (const trial of manifest.trials) if (!ids.includes(trial.runId)) {
          ensure(progress.trials[trial.id].phase === 'pending', 'P12_MISSING_STARTED_RUN');
          store.createRun({ id: trial.runId, objective: P12_FIXTURES.find(f => f.id === trial.fixtureId)!.objective, limits: manifest.limits,
            coordinationPolicy: 'peer-v1', executionContract: { version: 2, experimentId: manifest.experimentId, trialId: trial.id,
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
      ensure(bootstrap.ok(), 'P12_BOOTSTRAP_FAILED'); const csrf = (await bootstrap.json()).csrfToken;
      ensure(typeof csrf === 'string' && csrf.length > 0, 'P12_CSRF_REQUIRED');
      let visited = 0;
      for (const trial of manifest.trials) {
        const item = progress.trials[trial.id]; if (item.phase === 'settled') continue;
        if (visited++ >= options.stopAfter) break;
        ensure(currentBuildSha() === manifest.buildSha256 && sha(readFileSync(options.codexBin)) === manifest.binarySha256, 'P12_EXECUTION_IDENTITY_CHANGED');
        const before = readP9Snapshot(dbPath, trial.runId), action = p12ResumeAction({ phase: item.phase }, before);
        ensure(evaluateP12Trial(manifest, trial, before, null, false).protocolValid, 'P12_STORED_CONTRACT_CHANGED');
        if (action !== 'observe') {
          if (action === 'start') { item.phase = 'started'; item.startedAt = Date.now(); savePrivateJson(progressPath, progress); }
          // The HTTP receipt is predetermined; after any process restart a started trial
          // may only reconcile or be observed. It never submits another continuous intent.
          const response = await page.request.post(`${preview.url}/api/orchestration/runs/${trial.runId}/resume`, { headers: { 'x-butler-token': csrf }, data: {
            requestId: action === 'start' ? trial.requestId : randomUUID(), mode: action === 'start' ? 'continuous' : 'reconcile' } });
          ensure(response.ok(), 'P12_RESUME_HTTP_FAILED'); await preview.service.waitForIdle();
        }
        const detail = await selectRun(page, preview.url, trial.runId), snapshot = readP9Snapshot(dbPath, trial.runId);
        const profile = checkP12Profiles(snapshot, readProfileAudits(serviceDir)); profiles[trial.id] = profile;
        item.result = evaluateP12Trial(manifest, trial, snapshot, detail.measurements ?? null, profile.valid);
        if (snapshot.commands.length) {
          audits[trial.id] = checkP3ProcessAudits(serviceDir, snapshot);
          cleanupBlocked ||= !audits[trial.id].passed;
          item.result = withP12Evidence(item.result, audits[trial.id].passed, true);
        }
        await page.getByRole('region', { name: '执行与用量记录', exact: true }).waitFor();
        if (detail.run.finalReport) {
          const report = page.getByRole('region', { name: '最终整合报告', exact: true });
          ensure((await report.locator('.orchestration-prose').first().innerText()).replace(/\s+/g, '') === detail.run.finalReport.replace(/\s+/g, ''), 'P12_UI_REPORT_MISMATCH');
          if (detail.run.control.canAccept && !detail.run.acceptance) {
            await page.getByLabel('最终验收意见', { exact: true }).fill(item.result.correctness === 'correct' ? 'P12 合成评测：独立程序已逐字段核对。' : 'P12 合成评测：独立程序判分未通过，保留原始样本。');
            const receipt = page.waitForResponse(r => new URL(r.url()).pathname.endsWith(`/runs/${trial.runId}/acceptance`) && r.request().method() === 'POST');
            await page.getByRole('button', { name: item.result.correctness === 'correct' ? '验收通过' : '记录修改意见', exact: true }).click();
            ensure((await receipt).ok(), 'P12_ACCEPTANCE_HTTP_FAILED');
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
      ensure(pageErrors.length === 0, 'P12_BROWSER_ERRORS');
      await browser.close(); browser = undefined; await preview.close(); preview = undefined;
    }
    const summary = await summarizeP12(options.dataDir, manifest, progress);
    process.stdout.write(JSON.stringify({ report: summary.reportPath, settled: Object.values(progress.trials).filter(t => t.phase === 'settled').length, planned: manifest.trials.length }) + '\n');
    ensure(!cleanupBlocked, 'P12_PROCESS_CLEANUP_UNCONFIRMED');
  } catch (error) { failed = error; throw error; }
  finally {
    let cleanupError: unknown;
    try { await browser?.close(); } catch (error) { cleanupError = error; }
    try { await preview?.close(); } catch (error) { cleanupError ??= error; }
    try { releaseLock(); } catch (error) { cleanupError ??= error; }
    if (cleanupError) failed ??= failure('P12_RESOURCE_CLEANUP_FAILED');
    if (failed) {
      const failureRecord = { invocationId, code: (failed as any)?.code ?? 'P12_EXECUTION_FAILED', at: Date.now() };
      savePrivateJson(join(options.dataDir, `failure-${invocationId}.private.json`), failureRecord);
      savePrivateJson(join(options.dataDir, 'failure.private.json'), failureRecord);
      try { await summarizeP12(options.dataDir, manifest, progress); }
      catch { savePrivateJson(join(options.dataDir, 'report-failure.private.json'), { code: 'P12_SUMMARY_FAILED', at: Date.now() }); }
    }
    if (!options.reportOnly) savePrivateJson(join(options.dataDir, `invocation-${invocationId}.private.json`), { invocationId, uiChecks, audits, failed: !!failed });
    if (cleanupError) throw failure('P12_RESOURCE_CLEANUP_FAILED');
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void runP12(parseP12Args(process.argv.slice(2))).catch(error => {
  process.stderr.write((typeof error?.code === 'string' ? error.code : 'P12_LIVE_FAILED') + '\n'); process.exitCode = 1;
});
