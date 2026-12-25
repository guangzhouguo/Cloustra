import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { OrchestrationDetail } from '../src/shared/orchestration.js';
import { startOrchestrationPreview, savePrivateJson } from './orchestration-ui-preview.ts';
import { checkP3ProcessAudits, readP3Lifecycle, readP3Snapshot } from './orchestration-p3-live.ts';
import { P5_CASES, checkP5Claims, checkP5WorkerIntervals } from './orchestration-p5-fixture.ts';

const failure = (code: string) => Object.assign(new Error(code), { code });
const ensure = (value: unknown, code: string) => { if (!value) throw failure(code); };

async function until(read: () => Promise<OrchestrationDetail>, accepts: (value: OrchestrationDetail) => boolean, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (accepts(value)) return value;
    if (value.run.control.phase === 'blocked') throw failure('P5_RUN_BLOCKED');
    if (Date.now() >= deadline) throw failure('P5_EXECUTION_TIMEOUT');
    await delay(1000);
  }
}
export async function runP5Live(options: { projectRoot: string; dataDir: string; codexBin: string; timeoutMs?: number }) {
  ensure([options.projectRoot, options.dataDir, options.codexBin].every(isAbsolute), 'P5_ABSOLUTE_PATH_REQUIRED');
  ensure(!existsSync(options.dataDir), 'P5_NEW_DIRECTORY_REQUIRED');
  for (let path = resolve(options.dataDir); ; path = dirname(path)) {
    ensure(!existsSync(path) || !lstatSync(path).isSymbolicLink(), 'P5_SYMLINK_REJECTED');
    ensure(!existsSync(join(path, 'run.json')) && !existsSync(join(path, 'orchestration.sqlite')), 'P5_EXISTING_RUN_REJECTED');
    if (path === dirname(path)) break;
  }
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const privateStat = lstatSync(options.dataDir);
  ensure(privateStat.uid === process.getuid?.() && !(privateStat.mode & 0o077), 'P5_PRIVATE_DIRECTORY_REQUIRED');
  const previewDir = join(options.dataDir, 'preview'), serviceDir = join(previewDir, 'orchestration');
  const database = join(serviceDir, 'orchestration.sqlite');
  const evidence: Record<string, unknown> = { schemaVersion: 1, passed: false, startedAt: new Date().toISOString(),
    scope: 'Four synthetic browser-driven real Codex cases; service restart; independently computed structured arithmetic claims; explicit test of user acceptance. No learned routing claim.',
    binarySha256: createHash('sha256').update(readFileSync(options.codexBin)).digest('hex') };
  const cases: Record<string, unknown>[] = [], mutations: Array<{ method: string; path: string; status?: number }> = [];
  let preview: Awaited<ReturnType<typeof startOrchestrationPreview>> | undefined, browser: Browser | undefined, page: Page | undefined, failed: unknown;
  try {
    preview = await startOrchestrationPreview({ ...options, dataDir: previewDir });
    evidence.compiledBuildId = preview.manifest.compiledBuildId;
    ensure(evidence.compiledBuildId, 'P5_COMPILED_BUILD_REQUIRED');
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    page = await browser.newPage({ viewport: { width: 1440, height: 1100 } }); page.setDefaultTimeout(30000);
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (request.method() === 'GET' || !path.startsWith('/api/')) return;
      mutations.push({ method: request.method(), path });
    });
    page.on('response', response => {
      const request = response.request();
      if (request.method() === 'GET') return;
      const entry = mutations.findLast(value => value.method === request.method() && value.path === new URL(request.url()).pathname && value.status === undefined);
      if (entry) entry.status = response.status();
    });
    await page.goto(preview.url);
    const skip = page.getByRole('button', { name: '稍后设置', exact: true });
    await Promise.race([skip.waitFor(), page.getByRole('button', { name: '打开多 Agent 协作', exact: true }).waitFor()]);
    if (await skip.isVisible()) await skip.click();
    await page.getByRole('button', { name: '打开多 Agent 协作', exact: true }).click();
    for (const scenario of P5_CASES) {
      const started = Date.now(), actionStart = mutations.length;
      await page.getByLabel('协作目标', { exact: true }).fill(scenario.objective);
      await page.getByLabel('委派时的并行上限', { exact: true }).selectOption('2');
      const creating = page.waitForResponse(response => new URL(response.url()).pathname === '/api/orchestration/runs' && response.request().method() === 'POST');
      await page.getByRole('button', { name: '创建协作任务', exact: true }).click();
      const response = await creating; ensure(response.ok(), 'P5_CREATE_FAILED');
      const created = await response.json() as OrchestrationDetail, runId = created.run.id;
      const read = async () => {
        const response = await page!.request.get(preview!.url + '/api/orchestration/runs/' + runId);
        ensure(response.ok(), 'P5_READ_FAILED'); return await response.json() as OrchestrationDetail;
      };
      ensure(created.commands.length === 0 && created.run.control.phase === 'idle' && created.run.leadPolicy && !created.run.strategy, 'P5_CREATE_NOT_IDLE');
      await page.getByRole('region', { name: '主 Agent 执行策略', exact: true }).getByText('等待主 Agent 决策', { exact: true }).waitFor();
      let plannedIdentity: string | undefined;
      if (scenario.key === 'parallel') {
        await page.getByRole('button', { name: '执行下一批', exact: true }).click();
        const planned = await until(read, value => !value.run.control.active && value.commands.length === 1 && value.commands[0].status === 'completed', options.timeoutMs ?? 600000);
        ensure(planned.run.strategy?.mode === 'delegated' && planned.tasks.length === 2 && planned.tasks.every(task => task.dependsOnTaskIds.length === 0), 'P5_PARALLEL_PLAN_INVALID');
        plannedIdentity = JSON.stringify({ policy: planned.run.leadPolicy, strategy: planned.run.strategy, commands: planned.commands, tasks: planned.tasks });
        const count = mutations.length, port = Number(new URL(preview.url).port), invocation = preview.manifest.invocationId;
        await preview.close();
        preview = await startOrchestrationPreview({ ...options, dataDir: previewDir, port });
        ensure(preview.manifest.invocationId !== invocation, 'P5_SERVICE_NOT_RECREATED');
        await page.reload(); await page.getByRole('button', { name: '连续执行', exact: true }).waitFor();
        const restored = await read();
        ensure(plannedIdentity === JSON.stringify({ policy: restored.run.leadPolicy, strategy: restored.run.strategy, commands: restored.commands, tasks: restored.tasks }), 'P5_RESTART_CHANGED_PLAN');
        ensure(mutations.length === count && !restored.run.control.active, 'P5_RESTART_MUTATED');
        evidence.strategyRestartPreserved = true;
        process.stdout.write('P5_PARALLEL_PLAN_RESTART_PRESERVED\n');
      }
      await page.getByRole('button', { name: '连续执行', exact: true }).click();
      const completed = await until(read, value => value.run.control.phase === 'completed' && value.run.control.settled, options.timeoutMs ?? 600000);
      const executionMs = Date.now() - started;
      ensure(completed.run.strategy?.mode === scenario.mode, 'P5_STRATEGY_INCORRECT');
      ensure(completed.tasks.length === scenario.workers && completed.tasks.every(task => task.status === 'accepted'), 'P5_TASK_ACCEPTANCE_INCORRECT');
      const report = completed.run.finalReport ?? '', contribution = completed.run.ownContribution ?? '';
      const checkedClaims = checkP5Claims(scenario, report);
      ensure(contribution.trim().length > 20 && (contribution.includes('42') || contribution.includes('130') || scenario.key === 'missing_cost' && contribution.includes('400')), 'P5_OWN_WORK_CHECK_MISSING');
      await page.getByRole('button', { name: '刷新协作记录', exact: true }).click();
      const strategy = page.getByRole('region', { name: '主 Agent 执行策略', exact: true });
      await strategy.getByText(scenario.mode === 'direct' ? '独立完成' : '委派协作', { exact: true }).waitFor();
      await page.getByRole('region', { name: '最终整合报告', exact: true }).waitFor();
      if (scenario.mode === 'direct') ensure(await page.getByRole('region', { name: '任务依赖与执行状态', exact: true }).count() === 0, 'P5_DIRECT_FALSE_CHILDREN');
      await page.getByLabel('最终验收意见', { exact: true }).fill(`合成场景自动浏览器验收：结构化算术字段已通过独立公式校验，策略与执行记录符合本用例要求。此验收仅用于演练界面操作。`);
      await page.getByRole('button', { name: '验收通过', exact: true }).click();
      await page.getByText('最终验收意见已记录。修改意见不会自动重新执行任务。', { exact: true }).waitFor();
      const accepted = await read(), count = mutations.length;
      await page.reload(); await page.getByText('你已验收通过', { exact: false }).waitFor();
      const restored = await read();
      ensure(mutations.length === count && restored.run.acceptance?.reportDigest === completed.reportDigest && restored.run.acceptance?.decision === 'accept'
        && JSON.stringify(restored.commands) === JSON.stringify(accepted.commands), 'P5_ACCEPTANCE_RELOAD_CHANGED');
      const snapshot = readP3Snapshot(database, runId), skill = readFileSync(join(options.projectRoot, 'dist/server/server/orchestration/skills/multi-agent-lead/SKILL.md'), 'utf8');
      ensure(snapshot.commands.filter(command => command.role === 'main').every(command => command.input.includes(skill)), 'P5_ACTUAL_SKILL_NOT_LOADED');
      ensure(snapshot.run.leadPolicy?.sha256 === createHash('sha256').update(skill).digest('hex'), 'P5_SKILL_HASH_MISMATCH');
      ensure(snapshot.events.filter(event => event.type === 'run.strategy').length === 1 && snapshot.commands.every(command => command.status === 'completed'), 'P5_INCOMPLETE_OR_DUPLICATE_WORK');
      ensure(new Set(snapshot.commands.map(command => command.clientMessageId)).size === snapshot.commands.length, 'P5_DUPLICATE_SEND');
      const audits = checkP3ProcessAudits(serviceDir, snapshot), timing = checkP5WorkerIntervals(snapshot, readP3Lifecycle(serviceDir, runId)), peak = timing.peakWorkerTurns;
      ensure(audits.passed && (scenario.workers !== 2 || peak === 2 && timing.workerOverlapMs > 0), 'P5_PROCESS_OR_PARALLEL_CHECK_FAILED');
      if (scenario.mode === 'direct') ensure(snapshot.commands.length === 1 && snapshot.commands[0].role === 'main' && peak === 0, 'P5_DIRECT_WORKER_STARTED');
      await page.setViewportSize({ width: 390, height: 844 });
      ensure(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'P5_MOBILE_OVERFLOW');
      await strategy.scrollIntoViewIfNeeded();
      const screenshot = join(options.dataDir, scenario.key + '.private.png'); await page.screenshot({ path: screenshot, fullPage: true }); chmodSync(screenshot, 0o600);
      await page.getByRole('region', { name: '最终整合报告', exact: true }).scrollIntoViewIfNeeded();
      const reportScreenshot = join(options.dataDir, scenario.key + '-report.private.png'); await page.screenshot({ path: reportScreenshot, fullPage: true }); chmodSync(reportScreenshot, 0o600);
      await page.setViewportSize({ width: 1440, height: 1100 });
      const actions = mutations.slice(actionStart);
      ensure(actions.length === (scenario.key === 'parallel' ? 4 : 3) && actions.every(action => action.method === 'POST' && action.status !== undefined && action.status >= 200 && action.status < 300), 'P5_UNEXPECTED_UI_MUTATIONS');
      cases.push({ key: scenario.key, mode: scenario.mode, runId, mainCommands: snapshot.commands.filter(command => command.role === 'main').length,
        workerCommands: snapshot.commands.filter(command => command.role === 'worker').length, ...timing, strategy: snapshot.run.strategy,
        policy: snapshot.run.leadPolicy, report, ownContribution: contribution, checkedClaims, oracle: 'fixture-v1-independent-arithmetic', executionMs,
        processAudits: audits, acceptedReportDigest: restored.run.acceptance!.reportDigest, browserActionCount: actions.length, mobileFits: true });
      savePrivateJson(join(options.dataDir, 'cases.private.json'), cases);
      process.stdout.write(`P5_${scenario.key.toUpperCase()}_PASSED\n`);
    }
    evidence.passed = true;
  } catch (error) {
    failed = error; evidence.errorCode = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'P5_LIVE_FAILED';
    evidence.errorDetail = error instanceof Error ? error.stack?.slice(0, 12000) : String(error).slice(0, 1000);
    if (page) try { const path = join(options.dataDir, 'failure.private.png'); await page.screenshot({ path, fullPage: true, timeout: 10000 }); chmodSync(path, 0o600); } catch {}
  } finally {
    try { await preview?.close(); evidence.previewClosed = true; } catch { failed ??= failure('P5_CLEANUP_FAILED'); evidence.previewClosed = false; }
    try { await browser?.close(); } catch { failed ??= failure('P5_BROWSER_CLOSE_FAILED'); }
    evidence.passed = evidence.passed === true && !failed; evidence.finishedAt = new Date().toISOString(); evidence.cases = cases;
    evidence.mutations = mutations; savePrivateJson(join(options.dataDir, 'evidence.private.json'), evidence);
  }
  if (failed) throw failed;
}
async function main() {
  const args = process.argv.slice(2), take = (key: string) => { const at = args.indexOf(key); return at < 0 ? undefined : args[at + 1]; };
  ensure(args.includes('--live'), 'P5_LIVE_FLAG_REQUIRED');
  const dataDir = take('--data-dir'), codexBin = take('--codex'); ensure(dataDir && codexBin, 'P5_ARGUMENTS_REQUIRED');
  await runP5Live({ projectRoot: take('--root') ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'), dataDir: dataDir!, codexBin: codexBin! });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main().catch(error => {
  process.stderr.write((typeof error?.code === 'string' ? error.code : 'P5_LIVE_FAILED') + '\n'); process.exitCode = 1;
});
