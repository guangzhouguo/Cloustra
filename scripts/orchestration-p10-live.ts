import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { OrchestrationDetail, OrchestrationTokenUsage } from '../src/shared/orchestration.js';
import type { AdapterFactory } from '../src/server/orchestration/runtime.js';
import type { OwnedCodexDependencies } from '../src/server/orchestration/codex-adapter.js';
import type { RunSnapshot } from '../src/server/orchestration/types.js';
import { createP4FaultGate } from './orchestration-p4-faults.ts';
import { checkP3ProcessAudits } from './orchestration-p3-live.ts';
import { parseP9LiveArgs, readP9Snapshot } from './orchestration-p9-live.ts';
import { preparePreviewDirectory, savePrivateJson, startOrchestrationPreview } from './orchestration-ui-preview.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const failure = (code: string) => Object.assign(new Error(code), { code });
function ensure(value: unknown, code: string): asserts value { if (!value) throw failure(code); }
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const tokenKeys = ['inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens', 'totalTokens'] as const;
const nativeKeys = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens'] as const;
const zero = (): OrchestrationTokenUsage => ({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 });
export const P10_DIRECT_OBJECTIVE = '这是执行用量的合成演练。选择direct，主Agent亲自计算21+34并反向核对，不创建worker。使用plan_run和complete_run完成。最终报告附且仅附一个JSON代码块：sum为数字55。ownContribution写出21+34=55和55-34=21。';
export const P10_DELEGATED_OBJECTIVE = '这是执行用量、对账和重试的合成协议演练。必须选择delegated，恰好创建两个独立且无依赖任务并同批并行：taskKey=sum的analysis worker核对21+34，taskKey=product的verification worker核对7*8。两者都只使用给定数字，给出算式和反向校验，不提问、不使用工具。先派发并yield waiting，不替worker提前完成。收到结果后主Agent亲自复算两个数字，逐一review_task验收，再complete_run整合。若底层执行中断，由操作者使用原任务重试，保持原合同，不新增替代任务。最终报告附且仅附一个JSON代码块，sum、product、total分别为数字55、56、111；ownContribution写出独立校验。';

/** Independent arithmetic oracle, not the model's own claim of success. */
export function checkP10Arithmetic(report: string | null, delegated: boolean) {
  const blocks = [...(report ?? '').matchAll(/```json\s*([\s\S]*?)```/g)];
  ensure(blocks.length === 1, 'P10_REPORT_JSON_REQUIRED');
  let value: Record<string, unknown>;
  try { value = JSON.parse(blocks[0][1]); } catch { throw failure('P10_REPORT_JSON_INVALID'); }
  ensure(value && value.sum === 21 + 34, 'P10_SUM_WRONG');
  if (delegated) ensure(value.product === 7 * 8 && value.total === 21 + 34 + 7 * 8, 'P10_PRODUCT_OR_TOTAL_WRONG');
  return { arithmeticVerified: true, fields: delegated ? 3 : 1 };
}

/** Compare API metrics with an independent whitelist read of exact owned native records. */
export function checkP10Usage(snapshot: RunSnapshot, detail: OrchestrationDetail,
  files: Map<string, { path: string; workspace: string }>) {
  const measurements = detail.measurements;
  ensure(measurements?.version === 1, 'P10_METRICS_MISSING');
  const aggregate = zero(), seen = new Set<string>(); let responseCount = 0, observed = 0, missing = 0;
  for (const command of snapshot.commands) {
    if (!command.threadId || !command.turnId) continue;
    const source = files.get(command.threadId); ensure(source, 'P10_OWNED_SOURCE_MISSING');
    ensure(lstatSync(source.path).isFile() && !lstatSync(source.path).isSymbolicLink() && lstatSync(source.path).size < 16 * 1024 * 1024, 'P10_SOURCE_INVALID');
    const lines = readFileSync(source.path, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
    const meta = lines[0];
    ensure(meta.type === 'session_meta' && meta.payload.id === command.threadId
      && realpathSync(meta.payload.cwd) === realpathSync(source.workspace), 'P10_SOURCE_BINDING_INVALID');
    const records = lines.filter(line => line.type === 'token_usage_record' && line.payload.thread_id === command.threadId && line.payload.turn_id === command.turnId);
    const metric = measurements.commands.find(item => item.commandId === command.id); ensure(metric, 'P10_COMMAND_METRIC_MISSING');
    const sum = zero();
    for (const record of records) {
      const id = record.payload.response_id;
      ensure(typeof id === 'string' && !seen.has(id), 'P10_DUPLICATE_NATIVE_RESPONSE'); seen.add(id);
      for (let i = 0; i < tokenKeys.length; i++) {
        const value = record.payload.usage[nativeKeys[i]]; ensure(Number.isSafeInteger(value) && value >= 0, 'P10_NATIVE_COUNT_INVALID');
        sum[tokenKeys[i]] += value; aggregate[tokenKeys[i]] += value;
      }
      responseCount++;
    }
    ensure(metric.responseCount === records.length, 'P10_RESPONSE_COUNT_WRONG');
    if (records.length) { observed++; ensure(digest(metric.tokens) === digest(sum) && metric.usageStatus === 'observed', 'P10_COMMAND_TOKENS_WRONG'); }
    else { missing++; ensure(metric.tokens === null && metric.usageStatus === 'unavailable', 'P10_MISSING_USAGE_AS_ZERO'); }
  }
  ensure(measurements.usage.responseCount === responseCount
    && digest(measurements.usage.tokens) === digest(responseCount ? aggregate : null), 'P10_AGGREGATE_WRONG');
  ensure(measurements.counts.commands === snapshot.commands.length && measurements.counts.knownTurns === snapshot.commands.filter(c => c.turnId).length, 'P10_EXECUTION_COUNT_WRONG');
  return { responseCount, observedCommands: observed, unavailableCommands: missing, recordedTokens: responseCount ? aggregate : null,
    independentNativeCountsMatch: true, responseIdsDeduplicated: true, incompleteBillingCoverage: true };
}

async function until<T>(read: () => T | Promise<T>, ready: (value: T) => boolean, code: string, timeout = 240000): Promise<T> {
  const end = Date.now() + timeout;
  for (;;) { const value = await read(); if (ready(value)) return value; ensure(Date.now() < end, code); await delay(500); }
}

/** Compare the rendered values with the actual HTTP response, not service memory. */
async function waitForP10MeasurementUi(page: Page, detail: OrchestrationDetail) {
  ensure(detail.measurements?.version === 1, 'P10_HTTP_METRICS_MISSING');
  const measurements = detail.measurements;
  const expectedCounts = Object.fromEntries([
    ['执行记录', measurements.counts.commands], ['主 Agent', measurements.counts.main],
    ['任务 worker', measurements.counts.worker], ['Peer 咨询', measurements.counts.consultation],
    ['其中重试执行', measurements.counts.retries], ['已关联远端轮次', measurements.counts.knownTurns],
    ['提交与否未确认', measurements.counts.uncertainSubmissions], ['尚未提交', measurements.counts.neverSubmitted],
  ].map(([label, value]) => [label, Number(value).toLocaleString('zh-CN')]));
  const expectedTokens = measurements.usage.tokens ? {
    '已记录 token': measurements.usage.tokens.totalTokens.toLocaleString('zh-CN'),
    '输入 token': measurements.usage.tokens.inputTokens.toLocaleString('zh-CN'),
    '输出 token': measurements.usage.tokens.outputTokens.toLocaleString('zh-CN'),
    '缓存输入（输入子集）': measurements.usage.tokens.cachedInputTokens.toLocaleString('zh-CN'),
    '推理输出（输出子集）': measurements.usage.tokens.reasoningOutputTokens.toLocaleString('zh-CN'),
  } : null;
  const coverage = measurements.usage.coverage, n = (value: number) => value.toLocaleString('zh-CN');
  const expectedCoverage = `记录覆盖：${n(coverage.observed)} 条执行已有记录，${n(coverage.unavailable)} 条暂未取得，${n(coverage.pending)} 条待记录，${n(coverage.notStarted)} 条尚未提交。`;
  await page.waitForFunction(({ id, objective, counts, tokens, coverageText, responses, commandCount }) => {
    const scope = location.pathname.match(/^\/computers\/[a-f0-9-]{36}(?=\/|$)/i)?.[0];
    const selectedId = localStorage.getItem(`${scope ? scope + ':' : ''}butler:orchestration:selected`);
    const selected = document.querySelectorAll('[aria-label="协作任务记录"] button[aria-current="true"]');
    // Objectives can be identical across runs, so also check the persisted ID.
    if (selectedId !== id || selected.length !== 1 || selected[0].getAttribute('aria-label') !== `查看协作任务：${objective}`) return false;
    const panel = document.querySelector('[aria-label="执行与用量记录"]');
    const countPanel = panel?.querySelector('[aria-label="执行数量"]'), usagePanel = panel?.querySelector('[aria-label="已记录用量"]');
    if (!panel || !countPanel || !usagePanel) return false;
    // Keep browser-evaluated callbacks free of named local functions: tsx's
    // keep-names helper exists in Node, not in the page execution context.
    const shownCounts = Object.fromEntries([...countPanel.querySelectorAll('dt')].map(dt => [dt.textContent?.trim(), dt.nextElementSibling?.textContent?.trim()]));
    const shownTokens = Object.fromEntries([...usagePanel.querySelectorAll('dt')].map(dt => [dt.textContent?.trim(), dt.nextElementSibling?.textContent?.trim()])), text = usagePanel.textContent ?? '';
    if (Object.entries(counts).some(([key, value]) => shownCounts[key] !== value)) return false;
    if (tokens ? Object.entries(tokens).some(([key, value]) => shownTokens[key] !== value)
      : Object.keys(shownTokens).length !== 0 || !text.includes('尚无可用的 token 记录，不能按 0 计算。')) return false;
    return text.includes(coverageText) && text.includes(`已保存 ${responses} 条响应计量。`)
      && panel.querySelectorAll('.orchestration-measurement-command').length === commandCount;
  }, { id: detail.run.id, objective: detail.run.objective, counts: expectedCounts, tokens: expectedTokens,
    coverageText: expectedCoverage, responses: n(measurements.usage.responseCount), commandCount: measurements.commands.length }, { timeout: 20000 });
}

export async function runP10Live(options: { dataDir: string; codexBin: string }) {
  ensure(isAbsolute(options.dataDir) && isAbsolute(options.codexBin) && !existsSync(options.dataDir), 'P10_FRESH_ABSOLUTE_DIRECTORY_REQUIRED');
  for (let current = resolve(options.dataDir); ; current = dirname(current)) {
    ensure(!existsSync(current) || !lstatSync(current).isSymbolicLink(), 'P10_SYMLINK_REJECTED');
    ensure(!existsSync(join(current, 'orchestration.sqlite')), 'P10_EXISTING_RUN_REJECTED');
    if (current === dirname(current)) break;
  }
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const previewDir = join(options.dataDir, 'preview'), dataDir = join(previewDir, 'orchestration'), dbPath = join(dataDir, 'orchestration.sqlite');
  const modulePath = (name: string) => join(root, 'dist/server/server/orchestration', name + '.js');
  const owned = await import(pathToFileURL(modulePath('owned-runtime')).href) as typeof import('../src/server/orchestration/owned-runtime.js');
  const native = await import(pathToFileURL(modulePath('codex-adapter')).href) as typeof import('../src/server/orchestration/codex-adapter.js');
  const buildId = JSON.parse(readFileSync(join(root, 'dist/server/release-info.json'), 'utf8')).buildId;
  const buildHash = digest(['owned-runtime', 'codex-adapter', 'codex-usage', 'store', 'runtime', 'service', 'execution-measurements'].map(name => readFileSync(modulePath(name), 'utf8')));
  const assertBuild = () => ensure(buildId === JSON.parse(readFileSync(join(root, 'dist/server/release-info.json'), 'utf8')).buildId
    && buildHash === digest(['owned-runtime', 'codex-adapter', 'codex-usage', 'store', 'runtime', 'service', 'execution-measurements'].map(name => readFileSync(modulePath(name), 'utf8'))), 'P10_BUILD_CHANGED');
  const paths = new Map<string, { path: string; workspace: string }>(), trace: { type: string; commandId: string; role: string; at: number }[] = [];
  const injected = new Map<string, ReturnType<typeof createP4FaultGate>>(), mutations: string[] = [], runs: string[] = [];
  const evidence: Record<string, any> = { schemaVersion: 1, passed: false, startedAt: Date.now(), compiledBuildId: buildId, compiledModulesSha256: buildHash,
    binarySha256: createHash('sha256').update(readFileSync(options.codexBin)).digest('hex'),
    scope: 'Real compiled browser/service/MCP/Codex. Direct; concurrent delegated workers with genuine ACK loss and interruption, service restart, exact reconciliation and explicit retry; cancelled late usage. No simulated model results.' };
  let preview: Awaited<ReturnType<typeof startOrchestrationPreview>> | undefined, browser: Browser | undefined, page: Page | undefined;
  let runId = '', phase = 'direct', held = false, releaseHeld: (() => void) | undefined, failed: unknown;
  const makeFactory = (): AdapterFactory => {
    const base = owned.createOwnedAdapterFactory({ dataDir, dbPath, codexBin: options.codexBin,
      dependenciesForCommand(command, _lease, snapshot) {
        const processFactory: NonNullable<OwnedCodexDependencies['processFactory']> = async launch => {
          const connection = await native.createOwnedProcess(launch), rpc = connection.rpc;
          return { ...connection, rpc: {
            get cursor() { return rpc.cursor; },
            async request<T>(method: string, params?: unknown, requestOptions?: { timeoutMs?: number }): Promise<T> {
              if (method === 'turn/start') { ensure(trace.length < 128, 'P10_TRACE_LIMIT'); trace.push({ type: method, commandId: command.id, role: command.role, at: Date.now() }); savePrivateJson(join(options.dataDir, 'trace.private.json'), trace); }
              const result = await rpc.request<T>(method, params, requestOptions);
              if (method === 'thread/start' || method === 'thread/resume') {
                const thread = (result as { thread?: { id?: string; path?: string } }).thread;
                if (thread?.id && thread.path) paths.set(thread.id, { path: thread.path, workspace: launch.workspace });
              }
              return result;
            },
            notify: (method, params) => rpc.notify(method, params), onEvent: listener => rpc.onEvent(listener),
            waitForEvent: (predicate, requestOptions) => rpc.waitForEvent(predicate, requestOptions), close: () => rpc.close(),
          } };
        };
        const task = snapshot.tasks.find(task => task.id === command.taskId);
        if (phase === 'delegated' && command.role === 'worker' && command.attempt === 1 && !injected.has(command.id)) {
          const gate = createP4FaultGate({ mode: task?.taskKey === 'sum' ? 'lost_ack' : 'interrupt',
            evidencePath: join(options.dataDir, 'fault-' + (task?.taskKey ?? 'unknown') + '.private.json'), processFactory });
          injected.set(command.id, gate); return { processFactory: gate.processFactory };
        }
        return { processFactory };
      } });
    return Object.assign((...args: Parameters<AdapterFactory>) => {
      const adapter = base(...args);
      if (phase === 'cancel') {
        const run = adapter.runTurn.bind(adapter), close = adapter.close.bind(adapter);
        adapter.runTurn = async (...input) => {
          await run(...input); const waiting = new Promise<void>(done => { releaseHeld = done; }); held = true;
          await waiting; throw Object.assign(failure('RPC_CLOSED'), { delivery: 'unknown' });
        };
        adapter.close = async () => { releaseHeld?.(); await close(); };
      }
      return adapter;
    }, { prepareRecovery: () => base.prepareRecovery() });
  };
  try {
    preparePreviewDirectory(previewDir, root);
    preview = await startOrchestrationPreview({ projectRoot: root, dataDir: previewDir, codexBin: options.codexBin, adapterFactory: makeFactory() });
    browser = await chromium.launch({ channel: 'chrome', headless: true }); page = await browser.newPage({ viewport: { width: 1440, height: 1100 } }); page.setDefaultTimeout(20000);
    page.on('request', request => { const path = new URL(request.url()).pathname; if (request.method() === 'POST' && path.startsWith('/api/')) mutations.push(path); });
    await page.goto(preview.url);
    const skip = page.getByRole('button', { name: '稍后设置', exact: true });
    await Promise.race([skip.waitFor(), page.getByRole('button', { name: '打开多 Agent 协作', exact: true }).waitFor()]);
    if (await skip.isVisible()) await skip.click();
    await page.getByRole('button', { name: '打开多 Agent 协作', exact: true }).click();
    const receipt = (suffix: string) => page!.waitForResponse(response => new URL(response.url()).pathname === '/api/orchestration/runs' + (suffix === '' ? '' : '/' + runId + suffix) && response.request().method() === 'POST');
    const read = () => preview!.service.detail(runId);
    const uiChecks: { runId: string; measurementsSha256: string; source: 'create' | 'refresh' | 'reload' }[] = [];
    const checkUi = async (detail: OrchestrationDetail, source: 'create' | 'refresh' | 'reload') => {
      ensure(detail.run.id === runId, 'P10_HTTP_RUN_MISMATCH');
      await waitForP10MeasurementUi(page!, detail);
      uiChecks.push({ runId, measurementsSha256: digest(detail.measurements), source });
      evidence.uiMeasurementChecks = uiChecks;
    };
    const readThroughUi = async (source: 'refresh' | 'reload') => {
      const id = runId, path = '/api/orchestration/runs/' + encodeURIComponent(id);
      const [response] = await Promise.all([
        page!.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === 'GET'),
        source === 'refresh' ? page!.getByRole('button', { name: '刷新协作记录', exact: true }).click() : page!.reload(),
      ]);
      ensure(response.ok(), 'P10_HTTP_DETAIL_FAILED');
      const detail = await response.json() as OrchestrationDetail;
      ensure(detail.run.id === id, 'P10_HTTP_RUN_MISMATCH');
      await checkUi(detail, source);
      return detail;
    };
    const refresh = () => readThroughUi('refresh');
    const action = async (name: string, suffix: string) => {
      const pending = receipt(suffix); await page!.getByRole('button', { name, exact: true }).click(); ensure((await pending).ok(), 'P10_ACTION_FAILED');
      await preview!.service.waitForIdle(); await refresh(); return read();
    };
    const create = async (objective: string) => {
      await page!.getByLabel('协作目标', { exact: true }).fill(objective);
      await page!.getByLabel('委派时的并行上限', { exact: true }).selectOption('2');
      const pending = receipt(''); await page!.getByRole('button', { name: '创建协作任务', exact: true }).click();
      const response = await pending; ensure(response.ok(), 'P10_CREATE_FAILED');
      const created = await response.json() as OrchestrationDetail;
      runId = created.run.id; runs.push(runId);
      await checkUi(created, 'create');
    };
    const accept = async () => {
      await page!.getByLabel('最终验收意见', { exact: true }).fill('合成计量演练：已独立校验算术与原生逐响应计数。');
      await action('验收通过', '/acceptance'); ensure(read().run.acceptance?.decision === 'accept', 'P10_ACCEPTANCE_MISSING');
    };
    await create(P10_DIRECT_OBJECTIVE); await action('连续执行', '/resume');
    const direct = read(); ensure(direct.run.control.canAccept && direct.commands.length === 1, 'P10_DIRECT_NOT_SETTLED');
    evidence.direct = { ...checkP10Arithmetic(direct.run.finalReport, false), ...checkP10Usage(readP9Snapshot(dbPath, runId), direct, paths) };
    await accept(); const directFrozen = digest(readP9Snapshot(dbPath, runId)), directUsage = digest(read().measurements);
    const posts = mutations.length; await readThroughUi('reload');
    ensure(mutations.length === posts && directFrozen === digest(readP9Snapshot(dbPath, runId)) && directUsage === digest(read().measurements), 'P10_READ_CHANGED_STATE');

    phase = 'delegated'; await create(P10_DELEGATED_OBJECTIVE); await action('执行下一批', '/resume');
    ensure(read().tasks.length === 2 && read().tasks.every(task => task.dependsOnTaskIds.length === 0), 'P10_PLAN_WRONG');
    await action('执行下一批', '/resume');
    const uncertain = readP9Snapshot(dbPath, runId), unknown = uncertain.commands.find(command => command.status === 'unknown'), interrupted = uncertain.commands.find(command => command.errorCode === 'TURN_INTERRUPTED');
    ensure(unknown && unknown.turnId === null && interrupted && interrupted.turnId, 'P10_FAULTS_NOT_REACHED');
    ensure(injected.size === 2 && [...injected.values()].every(gate => gate.snapshot().reached), 'P10_GENUINE_FAULTS_MISSING');
    ensure(read().measurements!.counts.uncertainSubmissions === 1, 'P10_UNCERTAIN_COUNT_WRONG');
    const port = Number(new URL(preview.url).port), frozen = digest(uncertain), metricsBefore = digest(read().measurements), requests = mutations.length, starts = trace.length;
    await preview.close(); phase = 'reconcile'; assertBuild();
    preview = await startOrchestrationPreview({ projectRoot: root, dataDir: previewDir, port, codexBin: options.codexBin, adapterFactory: makeFactory() });
    await readThroughUi('reload');
    ensure(frozen === digest(readP9Snapshot(dbPath, runId)) && metricsBefore === digest(read().measurements) && mutations.length === requests, 'P10_RESTART_CHANGED_STATE');
    await action('核对执行状态', '/resume'); ensure(trace.length === starts, 'P10_RECONCILE_STARTED_TURN');
    ensure(read().commands.find(command => command.id === unknown.id)?.status === 'completed' && read().measurements!.counts.uncertainSubmissions === 0, 'P10_EXACT_RECONCILIATION_FAILED');
    const retry = page.locator('article.orchestration-recovery-command').filter({ has: page.locator('[id="retry-reason-' + interrupted.id + '"]') });
    await retry.locator('textarea').fill('合成演练：真实中断已确认，保留原任务合同重试。');
    await action('准备重试', '/retry'); ensure(trace.length === starts, 'P10_RETRY_PREPARATION_EXECUTED');
    await action('连续执行', '/resume'); const delegated = read();
    ensure(delegated.run.control.canAccept && delegated.tasks.every(task => task.status === 'accepted') && delegated.commands.length === 5, 'P10_DELEGATED_NOT_SETTLED');
    ensure(delegated.measurements!.counts.retries === 1 && delegated.measurements!.counts.main === 2 && delegated.measurements!.counts.worker === 3, 'P10_RETRY_COUNTS_WRONG');
    evidence.delegated = { ...checkP10Arithmetic(delegated.run.finalReport, true), ...checkP10Usage(readP9Snapshot(dbPath, runId), delegated, paths),
      genuineAckLoss: true, genuineNativeInterruption: true, serviceRestarts: 1, exactReconciliationStarts: 0, explicitRetry: true };
    await accept();
    for (const [name, width, height] of [['desktop', 1440, 1100], ['mobile', 390, 844]] as const) {
      await page.setViewportSize({ width, height }); await page.getByRole('region', { name: '执行与用量记录', exact: true }).scrollIntoViewIfNeeded();
      ensure(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.body.scrollWidth <= innerWidth), 'P10_HORIZONTAL_OVERFLOW');
      writeFileSync(join(options.dataDir, name + '.private.png'), await page.screenshot(), { mode: 0o600, flag: 'wx' });
    }

    phase = 'cancel'; await page.setViewportSize({ width: 1440, height: 1100 }); await create(P10_DIRECT_OBJECTIVE);
    const pending = receipt('/resume'); await page.getByRole('button', { name: '连续执行', exact: true }).click(); ensure((await pending).ok(), 'P10_CANCEL_START_FAILED');
    await until(() => held, Boolean, 'P10_HELD_RESULT_TIMEOUT'); await refresh();
    const beforeCancel = readP9Snapshot(dbPath, runId); ensure(beforeCancel.run.finalReport, 'P10_NATIVE_REPORT_MISSING');
    await page.getByRole('button', { name: '取消运行', exact: true }).click(); await page.getByLabel('取消原因', { exact: true }).fill('合成演练：取消后保留晚到用量与审计记录。');
    await action('永久取消此运行', '/cancel');
    const recordedBeforeReconcile = read().measurements!.usage.tokens; ensure(recordedBeforeReconcile && recordedBeforeReconcile.totalTokens > 0, 'P10_CANCELLED_USAGE_MISSING');
    const cancelledStarts = trace.length; phase = 'reconcile'; await action('核对执行状态', '/resume');
    const cancelled = read(); ensure(cancelled.run.status === 'cancelled' && cancelled.run.control.settled && !cancelled.run.control.canAccept
      && cancelled.run.finalReport === beforeCancel.run.finalReport && trace.length === cancelledStarts, 'P10_CANCEL_HISTORY_CHANGED');
    ensure(digest(recordedBeforeReconcile) === digest(cancelled.measurements!.usage.tokens), 'P10_CANCEL_RECONCILE_DOUBLE_COUNTED');
    evidence.cancelled = { ...checkP10Usage(readP9Snapshot(dbPath, runId), cancelled, paths), lateUsageKept: true, reconciliationDidNotDoubleCount: true, noNewTurnAfterCancel: true };
    const finalPosts = mutations.length, finalTrace = trace.length; await readThroughUi('reload');
    ensure(mutations.length === finalPosts && trace.length === finalTrace, 'P10_VIEW_TRIGGERED_EXECUTION');
    evidence.processAudits = runs.map(id => checkP3ProcessAudits(dataDir, readP9Snapshot(dbPath, id)));
    ensure(evidence.processAudits.every((audit: { passed: boolean }) => audit.passed), 'P10_OWNED_PROCESS_AUDIT_FAILED');
    ensure(trace.length === 7, 'P10_UNEXPECTED_NATIVE_TURN_COUNT');
    assertBuild(); evidence.realTurns = trace.length; evidence.readOnlyReloads = true; evidence.passed = true;
  } catch (error) { failed = error; evidence.errorCode = (error as { code?: string }).code ?? 'P10_LIVE_FAILED'; evidence.errorMessage = error instanceof Error ? error.message.slice(0, 1000) : 'Unknown failure'; }
  finally {
    releaseHeld?.();
    try { await browser?.close(); evidence.browserClosed = true; } catch (error) { failed ??= error; evidence.passed = false; }
    try { await preview?.close(); evidence.previewClosed = true; } catch (error) { failed ??= error; evidence.passed = false; }
    for (const id of runs) if (existsSync(dbPath)) savePrivateJson(join(options.dataDir, 'run-' + id + '.private.json'), readP9Snapshot(dbPath, id));
    savePrivateJson(join(options.dataDir, 'owned-paths.private.json'), [...paths]);
    evidence.finishedAt = Date.now(); savePrivateJson(join(options.dataDir, 'evidence.private.json'), evidence);
  }
  if (failed) throw failed;
  return evidence;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runP10Live(parseP9LiveArgs(process.argv.slice(2))).then(value => console.log(JSON.stringify({ passed: value.passed, realTurns: value.realTurns, compiledBuildId: value.compiledBuildId })))
    .catch(error => { console.error((error as { code?: string }).code ?? 'P10_LIVE_FAILED'); process.exitCode = 1; });
}
