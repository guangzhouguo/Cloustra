import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { chromium, type Browser, type Route, type Page } from 'playwright-core';
import type { OrchestrationCapabilities, OrchestrationCommand, OrchestrationDetail } from '../src/shared/orchestration';

let server: ViteDevServer, browser: Browser, base: string;
beforeAll(async () => {
  server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'silent' });
  await server.listen(); base = 'http://127.0.0.1:' + (server.httpServer!.address() as { port: number }).port;
  browser = await chromium.launch({ channel: 'chrome', headless: true });
}, 30000);
afterAll(async () => { await browser?.close(); await server?.close(); });
const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const leadPolicy = { id: 'multi-agent-lead', version: 1, sha256: 'e'.repeat(64) } as const;
const capabilities: OrchestrationCapabilities = { supported: true, enabled: true, available: true, localOnly: true, reason: null, limits: { maxTasks: 4, maxParallelWorkers: 4 } };
function detail(id = A, objective = '比较两个方案并独立核验'): OrchestrationDetail {
  return { run: { id, objective, status: 'running', createdAt: 1000, updatedAt: 1000, taskCount: 0, acceptedTasks: 0,
    maxParallelWorkers: 2, acceptance: null, limits: { maxTasks: 4, maxAttempts: 2, maxMainTurns: 8, maxParallelWorkers: 2 },
    mainTurns: 0, finalReport: null, ownContribution: null, blockedReason: null,
    control: { phase: 'idle', active: false, pauseRequested: false, settled: true, canResume: true, canPause: false, canReconcile: false, canAccept: false, lastError: null } },
  tasks: [], commands: [], artifacts: [], events: [], reportDigest: null };
}
function completed(): OrchestrationDetail {
  const d = detail(); d.run.status = 'completed'; d.run.mainTurns = 3; d.run.finalReport = '## 整合结论\n采纳方案 A。'; d.run.ownContribution = '主 Agent 独立复算了全部合计。'; d.reportDigest = 'd'.repeat(64);
  d.run.control = { ...d.run.control, phase: 'completed', canResume: false, canAccept: true }; d.run.taskCount = 2; d.run.acceptedTasks = 2;
  d.tasks = [{ id: 'analysis', taskKey: '分析数据', capability: 'analysis', instruction: '核对输入样本。', acceptance: '引用原始数据。', status: 'accepted', attempt: 2, revision: 1, feedback: null, resultId: 'result-a2', dependsOnTaskIds: [] },
    { id: 'verify', taskKey: '复核结论', capability: 'verification', instruction: '验证分析结论。', acceptance: '说明复核过程。', status: 'accepted', attempt: 1, revision: 2, feedback: null, resultId: 'result-b', dependsOnTaskIds: ['analysis'] }];
  d.artifacts = [{ id: 'result-a1', taskId: 'analysis', attempt: 1, taskRevision: 1, content: JSON.stringify({ answer: '旧结论', evidence: '缺少记录' }), sha256: '1'.repeat(64), createdAt: 1100, dependencyBindings: [] },
    { id: 'result-a2', taskId: 'analysis', attempt: 2, taskRevision: 1, content: JSON.stringify({ answer: '修正结论', evidence: '原始样本数 12' }), sha256: '2'.repeat(64), createdAt: 1200, dependencyBindings: [] },
    { id: 'result-b', taskId: 'verify', attempt: 1, taskRevision: 2, content: JSON.stringify({ answer: '复核通过', evidence: '独立复算样本' }), sha256: '3'.repeat(64), createdAt: 1300,
      dependencyBindings: [{ taskId: 'analysis', taskRevision: 1, attempt: 2, resultId: 'result-a2', sha256: '2'.repeat(64) }] }];
  d.events = [{ sequence: 1, type: 'task.reviewed', createdAt: 1100, taskId: 'analysis', resultId: 'result-a1', decision: 'reject', reason: '请补齐数据来源。' },
    { sequence: 2, type: 'task.reviewed', createdAt: 1300, taskId: 'analysis', resultId: 'result-a2', decision: 'accept', reason: '引用与独立计算一致。' }];
  return d;
}
function adaptive(d: OrchestrationDetail, mode?: 'direct' | 'delegated') {
  d.run.leadPolicy = { ...leadPolicy };
  if (mode) d.run.strategy = { mode, reason: mode === 'direct' ? '问题自包含，直接计算即可核对。' : '分析与复核可以独立完成，并需要交叉核对。',
    acceptance: '结论准确并提供可复算的依据。', ownWork: '主 Agent 独立计算并检查最终结论。', commandId: 'main-decision', createdAt: 1100 };
  return d;
}
function directCompleted() {
  const d = adaptive(detail(A, '计算 17 + 25，并独立核对。'), 'direct');
  d.run.status = 'completed'; d.run.mainTurns = 1; d.run.finalReport = '17 + 25 = 42。'; d.run.ownContribution = '我用 17 + 20 + 5 = 42 独立复算。';
  d.run.control = { ...d.run.control, phase: 'completed', canResume: false, canAccept: true }; d.reportDigest = 'f'.repeat(64);
  d.commands = [{ id: 'main-decision', role: 'main', taskId: null, attempt: null, taskRevision: null, status: 'completed', errorCode: null, createdAt: 1000 }];
  return d;
}
const failedCommandId = 'failed-worker-original', replacementCommandId = 'retry-worker-second';
function recoveryFixture(kind: NonNullable<OrchestrationCommand['recovery']>['kind'] = 'failed'): OrchestrationDetail {
  const d = detail();
  d.run.status = 'blocked'; d.run.taskCount = 2; d.run.acceptedTasks = 1;
  d.run.control = { ...d.run.control, phase: kind === 'unknown' ? 'needs-recovery' : 'blocked', settled: kind !== 'unknown', canResume: false, canReconcile: kind === 'unknown' };
  d.tasks = [{ id: 'work', taskKey: '恢复测试', capability: 'analysis', instruction: '重新核对计算过程。', acceptance: '说明计算依据。', status: kind === 'unknown' ? 'running' : 'failed', attempt: 1, revision: 1, feedback: null, resultId: null, dependsOnTaskIds: [] },
    { id: 'peer', taskKey: '同批已完成任务', capability: 'verification', instruction: '独立核验数据来源。', acceptance: '给出依据。', status: 'accepted', attempt: 1, revision: 1, feedback: null, resultId: 'peer-result', dependsOnTaskIds: [] }];
  d.artifacts = [{ id: 'peer-result', taskId: 'peer', attempt: 1, taskRevision: 1, content: JSON.stringify({ answer: '已有产物仍然保留', evidence: '同批核验依据' }), sha256: 'a'.repeat(64), createdAt: 1200, dependencyBindings: [] }];
  d.commands = [{ id: failedCommandId, role: 'worker', taskId: 'work', attempt: 1, taskRevision: 1, status: kind === 'unknown' ? 'unknown' : 'failed', errorCode: kind === 'interrupted' ? 'TURN_INTERRUPTED' : 'TURN_FAILED', createdAt: 1000,
    recovery: { kind, retryable: kind !== 'unknown', reasonCode: null, remainingAttempts: 1, retryOf: null, supersededBy: null } },
    { id: 'peer-command', role: 'worker', taskId: 'peer', attempt: 1, taskRevision: 1, status: 'completed', errorCode: null, createdAt: 1000 }];
  return d;
}
function prepareReplacement(d: OrchestrationDetail, commandId: string) {
  const original = d.commands.find(command => command.id === commandId)!;
  if (original.recovery?.supersededBy) return;
  original.recovery = { ...original.recovery!, kind: 'retry_queued', retryable: false, supersededBy: replacementCommandId };
  d.commands.push({ ...original, id: replacementCommandId, attempt: original.kind === 'consultation' ? original.attempt : 2,
    ...(original.kind === 'consultation' ? { consultationAttempt: 2 as const } : {}), status: 'queued', errorCode: null, createdAt: 2000,
    recovery: { kind: 'retry_queued', retryable: false, reasonCode: null, remainingAttempts: 0, retryOf: commandId, supersededBy: null } });
  if (original.kind !== 'consultation') { const task = d.tasks.find(task => task.id === original.taskId)!; task.status = 'queued'; task.attempt = 2; }
  d.run.status = 'running'; d.run.control = { ...d.run.control, phase: 'paused', settled: false, canResume: true, canReconcile: false };
}
type RecordedPost = { path: string; body: Record<string, unknown>; token: string | undefined };
async function open(options: { initial?: OrchestrationDetail[]; status?: number; enabled?: boolean; available?: boolean; recovery?: boolean; coordination?: boolean; clarifications?: boolean; userInput?: boolean; peer?: boolean; cancellation?: boolean; measurements?: boolean; remote?: boolean; remoteEnabled?:boolean; width?: number; post?: (post: RecordedPost, route: Route) => Promise<boolean>; read?: (id: string, route: Route) => Promise<boolean> } = {}) {
  const context = await browser.newContext({ viewport: { width: options.width ?? 1280, height: 900 }, hasTouch: true });
  const page = await context.newPage(); page.setDefaultTimeout(8000); await page.clock.install();
  const records = new Map((options.initial ?? []).map(d => [d.run.id, structuredClone(d)]));
  const posts: RecordedPost[] = [], reads: string[] = [];
  const respond = (route: Route, value: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
  await page.route('**/api/orchestration/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() === 'GET') {
      reads.push(path);
      if(path==='/api/orchestration/code/capabilities'){await respond(route,{enabled:false,localOnly:true,profiles:[]});return;}
      if (path.endsWith('/capabilities')) { await respond(route, options.status ? { error: 'fixture access failure' } : { ...capabilities, ...(options.remote&&options.remoteEnabled!==false?{localOnly:false,pairedRemote:true}:{}), ...(options.recovery ? { recovery: { retry: true } } : {}), ...(options.coordination ? { coordination: { strategy: true, skill: leadPolicy } } : {}), ...(options.clarifications ? { clarifications: { supported: true, maxQuestionsPerTask: 2 } } : {}), ...(options.userInput ? { userInput: { supported: true, maxSubmissionsPerQuestion: 2 } } : {}), ...(options.peer ? { peer: { supported: true, maxConsultationsPerRun: 2, maxConsultationsPerQuestion: 1, maxAttemptsPerConsultation: 2 } } : {}), ...(options.cancellation ? { cancellation: { supported: true, interrupt: true } } : {}), ...(options.measurements ? { measurements: { version: 1 } } : {}), enabled: options.enabled ?? true, available: options.available ?? options.enabled !== false, reason: options.enabled === false ? '此主机尚未启用协作执行。' : null }, options.status); return; }
      if (path.endsWith('/runs')) { await respond(route, { runs: [...records.values()].map(d => d.run) }); return; }
      const id = path.split('/').at(-1)!;
      if (await options.read?.(id, route)) return;
      await respond(route, records.get(id) ?? { error: 'missing' }, records.has(id) ? 200 : 404); return;
    }
    const post = { path, body: req.postDataJSON() as Record<string, unknown>, token: req.headers()['x-butler-token'] }; posts.push(post);
    if (await options.post?.(post, route)) return;
    if (path.endsWith('/runs')) {
      const d = detail(A, String(post.body.objective)); if(options.cancellation)d.run.control.canCancel=true; if (options.coordination) adaptive(d); if (options.clarifications) d.run.interaction = { version: 1, maxQuestionsPerTask: 2 }; d.run.maxParallelWorkers = Number(post.body.parallelWorkers); d.run.limits.maxParallelWorkers = d.run.maxParallelWorkers; records.set(A, d); await respond(route, d); return;
    }
    const id = path.split('/').at(-2)!, d = records.get(id)!;
    if (path.endsWith('/cancel')) cancelFixture(d, String(post.body.reason));
    if (path.endsWith('/inputs')) appendUserInput(d, post.body);
    if (path.endsWith('/retry')) prepareReplacement(d, String(post.body.commandId));
    if (path.endsWith('/resume')) d.run.control = { ...d.run.control, phase: 'running', active: true, canResume: false, canPause: true, canReconcile: false };
    if (path.endsWith('/pause')) d.run.control = { ...d.run.control, phase: 'pausing', pauseRequested: true, canPause: false };
    if (path.endsWith('/acceptance')) d.run.acceptance = { revision: Number(post.body.expectedRevision) + 1, reportDigest: String(post.body.reportDigest), decision: post.body.decision as 'accept' | 'request_changes', reason: String(post.body.reason), createdAt: 3000 };
    await respond(route, d);
  });
  await page.goto(base + '/tests/fixtures/orchestration.html' + (options.remote ? '?remote=1' : ''));
  return { page, context, posts, reads, records };
}
it('creates idle, explicitly executes with CSRF, and requests a gentle batch pause', async () => {
  const f = await open(); try {
    await f.page.getByLabel('协作目标', { exact: true }).fill('验证 4 个候选方案');
    await f.page.getByText('高级设置',{exact:true}).click();await f.page.getByLabel('并行 worker 数量').selectOption('4');
    await f.page.getByRole('button', { name: '创建协作任务', exact: true }).click();
    await expect.poll(() => f.page.getByRole('button', { name: '连续执行', exact: true }).isEnabled()).toBe(true);
    expect(f.posts).toHaveLength(1); expect(f.posts[0].body).toMatchObject({ objective: '验证 4 个候选方案', parallelWorkers: 4 });
    expect(f.posts[0].token).toBe('orchestration-fixture-csrf'); expect(f.posts[0].body.requestId).toMatch(/^[\da-f-]{36}$/);
    await f.page.getByRole('button', { name: '执行下一批', exact: true }).click();
    await expect.poll(() => f.posts.length).toBe(2); expect(f.posts[1].body.mode).toBe('step');
    await f.page.getByRole('button', { name: '批次后暂停', exact: true }).click();
    await expect.poll(() => f.posts.length).toBe(3);
    await expect.poll(() => f.page.getByText('已请求暂停，当前批次完成后生效。', { exact: true }).count()).toBe(1);
    expect(f.posts[2].path).toBe(`/api/orchestration/runs/${A}/pause`);
    expect(await f.page.getByRole('button', { name: '连续执行', exact: true }).isDisabled()).toBe(true);
  } finally { await f.context.close(); }
});
it('displays exact dependency versions, agent rework, own contribution and independent human acceptance', async () => {
  const f = await open({ initial: [adaptive(completed(), 'delegated')], coordination: true }); try {
    await f.page.getByRole('region', { name: '最终整合报告', exact: true }).waitFor();
    const strategy = f.page.getByRole('region', { name: '主 Agent 执行策略', exact: true });
    expect(await strategy.textContent()).toContain('委派协作');
    expect(await strategy.textContent()).toContain('分析与复核可以独立完成，并需要交叉核对。');
    const task = f.page.getByRole('article', { name: '子任务：复核结论', exact: true });
    expect(await task.textContent()).toContain('分析数据 · 版本 1 / 第 2 次执行');
    expect(await task.textContent()).toContain('产物 result-a2');
    expect(await f.page.getByText('主 Agent 的独立贡献', { exact: true }).count()).toBe(1);
    expect(await f.page.getByText('主 Agent 要求返工', { exact: false }).count()).toBe(1);
    await f.page.getByLabel('最终验收意见', { exact: true }).fill('补充一条可复现依据。');
    await f.page.getByRole('button', { name: '记录修改意见', exact: true }).click();
    await expect.poll(() => f.page.getByText('你已记录修改意见', { exact: false }).count()).toBe(1);
    expect(f.posts[0].body).toMatchObject({ expectedRevision: 0, reportDigest: 'd'.repeat(64), decision: 'request_changes' });
    expect(f.records.get(A)!.run.status).toBe('completed');
    await f.page.getByLabel('最终验收意见', { exact: true }).fill('结果及引用均已核对。');
    await f.page.getByRole('button', { name: '验收通过', exact: true }).click();
    await expect.poll(() => f.page.getByText('你已验收通过', { exact: false }).count()).toBe(1);
    expect(f.posts[1].body).toMatchObject({ expectedRevision: 1, decision: 'accept' });
    expect(f.posts.every(p => p.path.endsWith('/acceptance'))).toBe(true);
    await f.page.reload(); await f.page.getByRole('region', { name: '最终整合报告', exact: true }).waitFor();
    expect(await f.page.getByText('你已验收通过', { exact: false }).count()).toBe(1);
    expect(await f.page.getByRole('button', { name: '查看协作任务：比较两个方案并独立核验', exact: true }).getAttribute('aria-current')).toBe('true');
  } finally { await f.context.close(); }
});
it('offers reconciliation for unknown delivery and never resumes automatically', async () => {
  const d = detail(); d.run.control = { ...d.run.control, phase: 'needs-recovery', settled: false, canResume: false, canReconcile: true };
  const f = await open({ initial: [d] }); try {
    await f.page.getByRole('button', { name: '核对执行状态', exact: true }).waitFor(); expect(f.posts).toEqual([]);
    expect(await f.page.getByRole('button', { name: '连续执行', exact: true }).isDisabled()).toBe(true);
    await f.page.getByRole('button', { name: '核对执行状态', exact: true }).click();
    await expect.poll(() => f.posts.length).toBe(1); expect(f.posts[0].body.mode).toBe('reconcile');
  } finally { await f.context.close(); }
});
it('retains a lost POST intent across reload and retries only with the identical request id', async () => {
  let lost = false, lostResume = false;
  const f = await open({ initial: [detail(B, '已有任务乙')], post: async (post, route) => {
    if (!lost) { lost = true; await route.abort('failed'); return true; }
    if (post.path.endsWith('/resume') && !lostResume) { lostResume = true; await route.abort('failed'); return true; }
    return false;
  } }); try {
    await f.page.getByLabel('协作目标', { exact: true }).fill('持久化这一次创建请求');
    await f.page.getByRole('button', { name: '创建协作任务', exact: true }).click();
    await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain('原操作：创建协作任务');
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain('原目标：持久化这一次创建请求');
    expect(f.posts).toHaveLength(1); await f.page.clock.fastForward(30000); expect(f.posts).toHaveLength(1);
    await f.page.reload(); await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    expect(f.posts).toHaveLength(1);
    await f.page.getByRole('button', { name: '重试同一次操作', exact: true }).click();
    await expect.poll(() => f.page.getByRole('button', { name: '连续执行', exact: true }).isEnabled()).toBe(true);
    expect(f.posts).toHaveLength(2); expect(f.posts[1].body).toEqual(f.posts[0].body);
    expect(await f.page.evaluate(() => localStorage.getItem('butler:orchestration:pending'))).toBeNull();
    await f.page.getByRole('button', { name: '连续执行', exact: true }).click();
    await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    await f.page.getByRole('button', { name: '查看协作任务：已有任务乙', exact: true }).click();
    await f.page.getByRole('heading', { name: '已有任务乙', exact: true }).waitFor();
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain('原操作：连续执行');
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain('原目标：持久化这一次创建请求');
    expect(await f.page.locator('.orchestration-pending').textContent()).not.toContain('已有任务乙');
    await f.page.getByRole('button', { name: '重试同一次操作', exact: true }).click();
    await expect.poll(() => f.posts.length).toBe(4);
    expect(f.posts[3].path).toBe(`/api/orchestration/runs/${A}/resume`);
    expect(f.posts[3].body).toEqual(f.posts[2].body);
    expect(await f.page.getByRole('heading', { name: '已有任务乙', exact: true }).count()).toBe(1);
  } finally { await f.context.close(); }
});
it('distinguishes legacy hosts and remote hosts without paired capability', async () => {
  for (const status of [404, 501, 403]) {
    const f = await open({ status }); try {
      await f.page.getByRole('heading', { name: status === 403 ? '当前连接没有协作权限' : '这台电脑尚不支持多 Agent 协作', exact: true }).waitFor();
      expect(f.posts).toEqual([]); expect(await f.page.getByRole('button', { name: '创建协作任务', exact: true }).count()).toBe(0);
    } finally { await f.context.close(); }
  }
  const remote = await open({ remote: true,remoteEnabled:false }); try {
    await remote.page.getByRole('heading', { name: '当前连接没有协作权限', exact: true }).waitFor(); expect(remote.reads).toContain('/api/orchestration/capabilities'); expect(remote.posts).toEqual([]);
  } finally { await remote.context.close(); }
});
it('polls only visible online active runs, then stops on a settled result or leaving the page', async () => {
  const d = detail(); d.run.control = { ...d.run.control, phase: 'running', active: true, canResume: false, canPause: true };
  const f = await open({ initial: [d] }); try {
    const reads = () => f.reads.filter(p => p.endsWith('/' + A)).length;
    await expect.poll(reads).toBeGreaterThan(0); await f.page.getByRole('heading', { name: d.run.objective, exact: true }).waitFor();
    await f.page.clock.fastForward(2000); await expect.poll(reads).toBeGreaterThan(1);
    await f.page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: true }); document.dispatchEvent(new Event('visibilitychange')); });
    let count = reads(); await f.page.clock.fastForward(20000); expect(reads()).toBe(count);
    await f.page.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, value: false }); document.dispatchEvent(new Event('visibilitychange')); });
    await expect.poll(reads).toBeGreaterThan(count);
    await f.page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, value: false }); window.dispatchEvent(new Event('offline')); });
    count = reads(); await f.page.clock.fastForward(20000); expect(reads()).toBe(count);
    await f.page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, value: true }); window.dispatchEvent(new Event('online')); });
    await expect.poll(reads).toBeGreaterThan(count);
    await f.page.getByRole('button', { name: '切换协作页面', exact: true }).click(); count = reads(); await f.page.clock.fastForward(20000); expect(reads()).toBe(count);
    f.records.set(A, completed());
    await f.page.getByRole('button', { name: '切换协作页面', exact: true }).click(); await f.page.getByRole('region', { name: '最终整合报告', exact: true }).waitFor();
    count = reads(); await f.page.clock.fastForward(20000); expect(reads()).toBe(count); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});
it('does not let a late result for the previous selection overwrite the selected run', async () => {
  let release: (() => void) | undefined, hold = false, held = false;
  const first = detail(A, '任务甲'), second = detail(B, '任务乙');
  const f = await open({ initial: [first, second], read: async (id, route) => {
    if (id !== A || !hold) return false;
    held = true; await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...first, run: { ...first.run, objective: '迟到的任务甲' } }) }).catch(() => {}); return true;
  } }); try {
    await f.page.getByRole('heading', { name: '任务甲', exact: true }).waitFor(); hold = true;
    await f.page.getByRole('button', { name: '刷新协作记录', exact: true }).click(); await expect.poll(() => held).toBe(true);
    await f.page.getByRole('button', { name: '查看协作任务：任务乙', exact: true }).click();
    await f.page.getByRole('heading', { name: '任务乙', exact: true }).waitFor(); release!();
    await f.page.clock.fastForward(1000); expect(await f.page.getByRole('heading', { name: '任务乙', exact: true }).count()).toBe(1);
    expect(await f.page.getByRole('heading', { name: '迟到的任务甲', exact: true }).count()).toBe(0);
  } finally { release?.(); await f.context.close(); }
});
it('keeps completed artifacts and acceptance usable without overflow at phone and iPad widths', async () => {
  for (const width of [390, 768, 1024]) {
    const d = adaptive(completed(), 'delegated'); d.run.strategy!.reason = '需要独立核对。' + '可复算的数据依据'.repeat(200); d.run.strategy!.ownWork = 'A'.repeat(700); d.run.objective = '长任务目标：' + '需要比较候选方案并逐项核验输入与输出。'.repeat(100);
    const f = await open({ initial: [d], width, coordination: true }); try {
      await f.page.getByRole('region', { name: '最终整合报告', exact: true }).waitFor();
      expect(await f.page.locator('.orchestration-run-heading h3').textContent()).toBe(d.run.objective.slice(0, 160) + '…');
      expect(await f.page.locator('.orchestration-objective').getAttribute('open')).toBeNull();
      const strategy = f.page.getByRole('region', { name: '主 Agent 执行策略', exact: true });
      await strategy.getByText('查看分工理由',{exact:true}).click();await strategy.getByText('完整选择理由', { exact: true }).click();
      expect(await strategy.locator('details details[open] p').textContent()).toBe(d.run.strategy!.reason);
      await strategy.getByText('完整主 Agent 保留工作', { exact: true }).click();
      expect(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await strategy.getByText('完整选择理由', { exact: true }).click();
      await strategy.getByText('完整主 Agent 保留工作', { exact: true }).click();
      await f.page.getByText('完整任务目标', { exact: true }).click();
      expect(await f.page.locator('.orchestration-objective p').textContent()).toBe(d.run.objective);
      await f.page.getByText('完整任务目标', { exact: true }).click();
      expect(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(await f.page.locator('.orchestration-workspace').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect(await f.page.locator('.orchestration-workspace button').evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().height >= 44))).toBe(true);
      await f.page.getByLabel('最终验收意见', { exact: true }).fill('窄屏下核对完成。');
      await f.page.getByRole('button', { name: '验收通过', exact: true }).click();
      await expect.poll(() => f.page.getByText('你已验收通过', { exact: false }).count()).toBe(1);
    } finally { await f.context.close(); }
  }
}, 30000);

it('shows a disabled host reason without listing or reading persisted selections', async () => {
  const f = await open({ enabled: false }); try {
    await f.page.getByText('此主机尚未启用协作执行。', { exact: true }).waitFor();
    await f.page.evaluate(id => localStorage.setItem('butler:orchestration:selected', id), A);
    await f.page.reload(); await f.page.getByText('此主机尚未启用协作执行。', { exact: true }).waitFor();
    expect(f.reads.every(path => path.endsWith('/capabilities'))).toBe(true);
    expect(f.posts).toEqual([]); expect(await f.page.getByLabel('协作目标', { exact: true }).count()).toBe(0);
  } finally { await f.context.close(); }
});

it.each([
  ['not_submitted', '已确认未提交'], ['interrupted', '本次执行已中断'], ['failed', '本次执行已失败'],
] as const)('requires an explicit reason and only prepares a new attempt after %s', async (kind, message) => {
  const f = await open({ initial: [recoveryFixture(kind)], recovery: true, width: 390 }); try {
    await f.page.getByText(message, { exact: true }).waitFor();
    const prepare = f.page.getByRole('button', { name: '准备重试', exact: true });
    expect(await prepare.isDisabled()).toBe(true); expect(f.posts).toEqual([]);
    await f.page.getByLabel('重试理由 · 恢复测试 · 第 1 次执行', { exact: true }).fill('已修复执行环境，请再核对一次。');
    await prepare.click();
    await f.page.getByText('新尝试已准备，尚未开始。请选择连续执行或执行下一批。', { exact: true }).waitFor();
    expect(f.posts).toHaveLength(1); expect(f.posts[0].path).toBe(`/api/orchestration/runs/${A}/retry`);
    expect(f.posts[0].body).toMatchObject({ commandId: failedCommandId, reason: '已修复执行环境，请再核对一次。' });
    expect(f.posts[0].token).toBe('orchestration-fixture-csrf');
    expect(f.records.get(A)!.commands.find(command => command.id === failedCommandId)!.status).toBe('failed');
    expect(f.records.get(A)!.commands.find(command => command.id === replacementCommandId)!.status).toBe('queued');
    expect(await f.page.getByRole('button', { name: '连续执行', exact: true }).isEnabled()).toBe(true);
    expect(await f.page.getByRole('article', { name: `恢复记录：恢复测试 · 第 1 次执行 · ${failedCommandId}`, exact: true }).textContent()).toContain('后续尝试：恢复测试 · 第 2 次执行');
    expect(await f.page.getByText('已有产物仍然保留', { exact: true }).count()).toBe(1);
    await f.page.clock.fastForward(10000); expect(f.posts).toHaveLength(1);
    expect(await f.page.locator('.orchestration-workspace').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  } finally { await f.context.close(); }
});
it('keeps unknown delivery reconciliation-only even when a retry budget remains', async () => {
  const d = adaptive(recoveryFixture('unknown'), 'delegated');
  const f = await open({ initial: [d], recovery: true, coordination: true }); try {
    await f.page.getByText('执行结果尚未确认', { exact: true }).waitFor();
    await f.page.reload(); await f.page.getByText('执行结果尚未确认', { exact: true }).waitFor();
    expect(await f.page.getByRole('region', { name: '主 Agent 执行策略', exact: true }).textContent()).toContain(d.run.strategy!.reason);
    expect(f.posts).toEqual([]);
    expect(await f.page.getByRole('button', { name: '准备重试', exact: true }).count()).toBe(0);
    expect(await f.page.getByLabel('重试理由 · 恢复测试 · 第 1 次执行', { exact: true }).count()).toBe(0);
    expect(await f.page.getByRole('button', { name: '连续执行', exact: true }).isDisabled()).toBe(true);
    await f.page.getByRole('button', { name: '核对执行状态', exact: true }).click();
    await expect.poll(() => f.posts.length).toBe(1); expect(f.posts[0].body.mode).toBe('reconcile');
    expect(f.posts[0].path.endsWith('/resume')).toBe(true);
  } finally { await f.context.close(); }
});
it('retains the original command and request id when a prepared retry response is lost across reload and selection changes', async () => {
  let lost = false;
  const f = await open({ initial: [recoveryFixture(), detail(B, '另一个任务')], recovery: true, post: async (post, route) => {
    if (!post.path.endsWith('/retry')) return false;
    const d = f.records.get(A)!;
    if (!lost) { lost = true; prepareReplacement(d, String(post.body.commandId)); await route.abort('failed'); }
    else await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
    return true;
  } }); try {
    await f.page.getByLabel('重试理由 · 恢复测试 · 第 1 次执行', { exact: true }).fill('修复后重新验证。');
    await f.page.getByRole('button', { name: '准备重试', exact: true }).click();
    await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain('原操作：准备重试');
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain(failedCommandId);
    await f.page.getByRole('button', { name: '查看协作任务：另一个任务', exact: true }).click();
    await f.page.reload(); await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain('原目标：比较两个方案并独立核验');
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain(failedCommandId);
    await f.page.clock.fastForward(10000); expect(f.posts).toHaveLength(1);
    await f.page.getByRole('button', { name: '重试同一次操作', exact: true }).click();
    await expect.poll(() => f.page.locator('.orchestration-pending').count()).toBe(0);
    expect(f.posts).toHaveLength(2); expect(f.posts[1].body).toEqual(f.posts[0].body);
    expect(f.posts[1].path).toBe(`/api/orchestration/runs/${A}/retry`);
    expect(f.records.get(A)!.commands).toHaveLength(3);
    expect(await f.page.getByRole('heading', { name: '另一个任务', exact: true }).count()).toBe(1);
    expect(f.posts.every(post => post.path.endsWith('/retry'))).toBe(true);
  } finally { await f.context.close(); }
});
it('retains failed execution history and earlier artifacts after the replacement succeeds', async () => {
  const d = adaptive(recoveryFixture(), 'delegated'); prepareReplacement(d, failedCommandId);
  const f = await open({ initial: [d], recovery: true, coordination: true }); try {
    await f.page.getByRole('region', { name: '执行恢复与重试历史', exact: true }).waitFor();
    const updated = f.records.get(A)!;
    const failedReplacement = updated.commands.find(command => command.id === replacementCommandId)!;
    failedReplacement.status = 'failed'; failedReplacement.recovery!.kind = 'failed';
    await f.page.getByRole('button', { name: '刷新协作记录', exact: true }).click();
    await f.page.getByText('后续尝试仍未完成目标', { exact: true }).waitFor();
    expect(await f.page.getByText('新尝试已准备，等待执行', { exact: true }).count()).toBe(0);
    updated.commands[0].recovery!.kind = 'resolved';
    const replacement = updated.commands.find(command => command.id === replacementCommandId)!;
    replacement.status = 'completed'; replacement.recovery!.kind = 'none';
    updated.tasks[0].status = 'accepted'; updated.tasks[0].resultId = 'retry-result';
    updated.artifacts.push({ id: 'retry-result', taskId: 'work', attempt: 2, taskRevision: 1, content: JSON.stringify({ answer: '新尝试的完整结论', evidence: '复算依据' }), sha256: 'b'.repeat(64), createdAt: 3000, dependencyBindings: [] });
    updated.run.status = 'completed'; updated.run.finalReport = '重试后结果已整合。'; updated.run.ownContribution = '主 Agent 独立复算。'; updated.run.acceptedTasks = 2;
    updated.run.control = { ...updated.run.control, phase: 'completed', settled: true, canResume: false, canAccept: true }; updated.reportDigest = 'd'.repeat(64);
    await f.page.getByRole('button', { name: '刷新协作记录', exact: true }).click();
    await f.page.getByText('后续尝试已完成', { exact: true }).waitFor();
    expect(await f.page.getByRole('article', { name: `恢复记录：恢复测试 · 第 1 次执行 · ${failedCommandId}`, exact: true }).count()).toBe(1);
    expect(await f.page.getByRole('article', { name: `恢复记录：恢复测试 · 第 2 次执行 · ${replacementCommandId}`, exact: true }).count()).toBe(1);
    expect(await f.page.getByText('已有产物仍然保留', { exact: true }).count()).toBe(1);
    expect(await f.page.getByText('新尝试的完整结论', { exact: true }).count()).toBe(1);
    expect(await f.page.getByRole('region', { name: '主 Agent 执行策略', exact: true }).textContent()).toContain(d.run.strategy!.reason);
    expect(await f.page.getByRole('button', { name: '准备重试', exact: true }).count()).toBe(0); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});
it('requires both host support and command recovery metadata, and respects an exhausted budget', async () => {
  for (const mode of ['old-host', 'missing-command-metadata', 'exhausted'] as const) {
    const d = recoveryFixture();
    if (mode === 'missing-command-metadata') delete d.commands[0].recovery;
    if (mode === 'exhausted') d.commands[0].recovery = { ...d.commands[0].recovery!, retryable: false, remainingAttempts: 0, reasonCode: 'ATTEMPT_LIMIT' };
    const f = await open({ initial: [d], recovery: mode !== 'old-host' }); try {
      await f.page.getByRole('article', { name: '子任务：恢复测试', exact: true }).waitFor();
      expect(await f.page.getByRole('button', { name: '准备重试', exact: true }).count()).toBe(0);
      expect(await f.page.getByLabel('重试理由 · 恢复测试 · 第 1 次执行', { exact: true }).count()).toBe(0);
      if (mode === 'exhausted') expect(await f.page.getByText('可用重试次数已用尽。', { exact: true }).count()).toBe(1);
      expect(f.posts).toEqual([]);
    } finally { await f.context.close(); }
  }
});


it('creates an undecided adaptive run without dispatching and preserves that state after reload', async () => {
  const f = await open({ coordination: true }); try {
    await f.page.getByLabel('协作目标', { exact: true }).fill('先判断是否需要协作。');
    await f.page.getByText('高级设置',{exact:true}).click();await f.page.getByLabel('委派时的并行上限', { exact: true }).selectOption('3');
    await f.page.getByRole('button', { name: '创建协作任务', exact: true }).click();
    await f.page.getByRole('region', { name: '主 Agent 执行策略', exact: true }).waitFor();
    expect(await f.page.getByRole('region', { name: '主 Agent 执行策略', exact: true }).textContent()).toContain('等待主 Agent 决策');
    expect(f.posts).toHaveLength(1); expect(Object.keys(f.posts[0].body).sort()).toEqual(['objective', 'parallelWorkers', 'requestId']);
    expect(f.posts[0].body.parallelWorkers).toBe(3);
    expect(await f.page.getByRole('complementary', { name: '协作任务记录', exact: true }).textContent()).not.toContain('0/0');
    await f.page.reload(); await f.page.getByRole('region', { name: '主 Agent 执行策略', exact: true }).waitFor();
    await f.page.clock.fastForward(10000); expect(f.posts).toHaveLength(1);
    expect(f.records.get(A)!.run.strategy).toBeUndefined();
    expect(await f.page.getByRole('button', { name: '连续执行', exact: true }).isEnabled()).toBe(true);
  } finally { await f.context.close(); }
});
it.each([true, false])('accepts a direct zero-worker report and preserves its strategy without relying on current host capability (%s)', async coordination => {
  const d = directCompleted();
  d.run.interaction = { version: 1, maxQuestionsPerTask: 2 };
  const f = await open({ initial: [d], coordination, clarifications: true, width: 390 }); try {
    await f.page.getByRole('region', { name: '最终整合报告', exact: true }).waitFor();
    const strategy = f.page.getByRole('region', { name: '主 Agent 执行策略', exact: true });
    expect(await strategy.textContent()).toContain('独立完成');
    for (const value of [d.run.strategy!.reason, d.run.strategy!.acceptance, d.run.strategy!.ownWork]) expect(await strategy.textContent()).toContain(value);
    expect(await f.page.getByRole('region', { name: '任务依赖与执行状态', exact: true }).count()).toBe(0);
    expect(await f.page.getByRole('region', { name: '任务澄清记录', exact: true }).count()).toBe(0);
    expect(await f.page.locator('.orchestration-workspace').textContent()).not.toContain('0/0');
    expect(await f.page.locator('.orchestration-human-review').textContent()).not.toContain('已检查子任务');
    expect(await f.page.locator('.orchestration-workspace').textContent()).not.toContain(leadPolicy.sha256);
    expect(f.posts).toEqual([]);
    await f.page.getByLabel('最终验收意见', { exact: true }).fill('独立复算结果正确。');
    await f.page.getByRole('button', { name: '验收通过', exact: true }).click();
    await f.page.getByText('你已验收通过', { exact: false }).waitFor();
    expect(f.posts).toHaveLength(1); expect(f.posts[0].body).toMatchObject({ expectedRevision: 0, reportDigest: d.reportDigest, decision: 'accept' });
    await f.page.reload(); await f.page.getByText('你已验收通过', { exact: false }).waitFor();
    expect(await strategy.textContent()).toContain(d.run.strategy!.reason);
    expect(f.records.get(A)!.run.strategy).toEqual(d.run.strategy); expect(f.records.get(A)!.tasks).toEqual([]);
    expect(f.records.get(A)!.commands.every(command => command.role === 'main')).toBe(true);
    await f.page.clock.fastForward(10000); expect(f.posts).toHaveLength(1);
    expect(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await f.context.close(); }
});
it.each([true, false])('keeps legacy records unchanged and never invents a strategy (%s)', async coordination => {
  const f = await open({ initial: [completed()], coordination, clarifications: true }); try {
    await f.page.getByRole('region', { name: '最终整合报告', exact: true }).waitFor();
    expect(await f.page.getByRole('region', { name: '主 Agent 执行策略', exact: true }).count()).toBe(0);
    expect(await f.page.getByRole('article', { name: '子任务：复核结论', exact: true }).count()).toBe(1);
    expect(f.records.get(A)!.run.leadPolicy).toBeUndefined(); expect(f.records.get(A)!.run.strategy).toBeUndefined();
    expect(await f.page.getByRole('region', { name: '任务澄清记录', exact: true }).count()).toBe(0);
    if (!coordination) {
      expect(await f.page.getByLabel('并行 worker 数量', { exact: true }).count()).toBe(1);
      expect(await f.page.getByText('主 Agent 按任务需要选择独立完成或委派协作，并亲自核对和完成报告。', { exact: false }).count()).toBe(0);
    }
    expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});


const questionId = 'question-original', questionHash = 'c'.repeat(64);
function clarificationFixture(status: 'pending' | 'answered' | 'unresolved' = 'pending') {
  const d = adaptive(detail(A, '澄清净额的计算口径，再核对利润。'), 'delegated');
  d.run.interaction = { version: 1, maxQuestionsPerTask: 2 }; d.run.taskCount = 2; d.run.acceptedTasks = 1;
  d.run.control = { ...d.run.control, phase: 'paused' };
  d.tasks = [{ id: 'work', taskKey: '利润核算', capability: 'analysis', instruction: '按约定口径计算利润。', acceptance: '给出可复算依据。', status: 'queued', attempt: 1, revision: 1, workerRound: 0, feedback: null, resultId: null, dependsOnTaskIds: [] },
    { id: 'source', taskKey: '已核对口径', capability: 'verification', instruction: '核对口径。', acceptance: '引用明确数字。', status: 'accepted', attempt: 1, revision: 1, feedback: null, resultId: 'source-result', dependsOnTaskIds: [] }];
  d.commands = [{ id: 'question-command', role: 'worker', taskId: 'work', attempt: 1, taskRevision: 1, workerRound: 0, status: 'completed', errorCode: null, createdAt: 1000 }];
  d.artifacts = [{ id: 'source-result', taskId: 'source', attempt: 1, taskRevision: 1, content: JSON.stringify({ answer: '收入为 400，成本含税 270。', evidence: '按题目给定口径核对。' }), sha256: 'a'.repeat(64), createdAt: 1000, dependencyBindings: [] }];
  d.clarifications = [{ id: questionId, taskId: 'work', taskRevision: 1, attempt: 1, workerRound: 0, sourceCommandId: 'question-command', question: '成本是否含税，采用哪个数值？', status, createdAt: 1100, sha256: null, reply: null }];
  if (status !== 'pending') {
    d.clarifications[0].sha256 = questionHash;
    d.clarifications[0].reply = { commandId: 'main-reply', decision: status === 'answered' ? 'answer' : 'unable', text: status === 'answered' ? '采用含税成本 270 元。' : '现有资料没有提供税率或含税成本，无法给出计算值。',
      evidenceBindings: status === 'answered' ? [{ taskId: 'source', taskRevision: 1, attempt: 1, resultId: 'source-result', sha256: 'a'.repeat(64) }] : [], createdAt: 1200 };
    if (status === 'answered') d.tasks[0].workerRound = 1;
    else { d.tasks[0].status = 'failed'; d.run.status = 'blocked'; d.run.control = { ...d.run.control, phase: 'blocked', canResume: false }; }
  }
  return d;
}
it.each([true, false])('shows a durable pending question without treating it as an artifact or offering a browser reply (%s)', async clarifications => {
  const d = clarificationFixture();
  const f = await open({ initial: [d], coordination: true, clarifications }); try {
    const history = f.page.getByRole('region', { name: '任务澄清记录', exact: true }); await history.waitFor();
    const task = f.page.getByRole('article', { name: '子任务：利润核算', exact: true });
    expect(await task.textContent()).toContain('等待主 Agent 回复');
    expect(await task.textContent()).not.toContain('可独立执行'); expect(await task.textContent()).not.toContain('正在执行');
    expect(await task.locator('.orchestration-artifact').count()).toBe(0);
    expect(await history.getByRole('textbox').count()).toBe(0); expect(await history.getByRole('button').count()).toBe(0);
    expect(await history.textContent()).toContain('累计最多 2 次提问');
    await f.page.getByRole('button', { name: '刷新协作记录', exact: true }).click();
    await f.page.reload(); await history.waitFor();
    expect(await f.page.getByRole('article', { name: '澄清问题：利润核算 · 第 1 问', exact: true }).textContent()).toContain('成本是否含税，采用哪个数值？');
    await f.page.clock.fastForward(10000); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});
it('shows accepted evidence for an answer and binds the final artifact to that exact clarification version', async () => {
  const d = clarificationFixture('answered');
  d.tasks[0].status = 'accepted'; d.tasks[0].resultId = 'continued-result'; d.run.acceptedTasks = 2;
  d.artifacts.push({ id: 'continued-result', taskId: 'work', attempt: 1, taskRevision: 1, workerRound: 1, content: JSON.stringify({ answer: '利润为 130。', evidence: '400 - 270 = 130，依据主 Agent 的明确答复。' }), sha256: 'b'.repeat(64), createdAt: 1300, dependencyBindings: [], clarificationBindings: [{ questionId, sha256: questionHash }] });
  const f = await open({ initial: [d], coordination: true, clarifications: true }); try {
    const question = f.page.getByRole('article', { name: '澄清问题：利润核算 · 第 1 问', exact: true }); await question.waitFor();
    expect(await question.textContent()).toContain('主 Agent 已回复'); expect(await question.textContent()).toContain('采用含税成本 270 元。');
    expect(await question.textContent()).toContain('回复引用的已验收产物'); expect(await question.textContent()).toContain('已核对口径 · 版本 1 / 第 1 次执行');
    expect(await question.textContent()).toContain('产物 source-result');
    const task = f.page.getByRole('article', { name: '子任务：利润核算', exact: true });
    expect(await task.textContent()).toContain('第 1 次执行 · 澄清续轮 1');
    expect(await task.textContent()).toContain('使用的澄清回复'); expect(await task.textContent()).toContain(questionId);
    await task.getByText('查看使用的回复版本', { exact: true }).click(); expect(await task.textContent()).toContain(questionHash);
    expect(await f.page.locator('.orchestration-artifact').count()).toBe(2); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});
it('keeps unresolved explanations read-only and safely readable on a narrow screen', async () => {
  const d = clarificationFixture('unresolved');
  d.clarifications![0].question = '请确认成本。' + '需要明确数据'.repeat(80);
  d.clarifications![0].reply!.text = '数据缺失。<script>window.clarificationInjected=true</script>' + 'A'.repeat(600);
  const f = await open({ initial: [d], coordination: true, clarifications: true, width: 390 }); try {
    const question = f.page.getByRole('article', { name: '澄清问题：利润核算 · 第 1 问', exact: true }); await question.waitFor();
    expect(await question.textContent()).toContain('澄清未解决，任务受阻');
    expect(await question.textContent()).toContain('主 Agent 无法回答的原因');
    await question.getByText('完整问题', { exact: true }).click(); await question.getByText('完整回复', { exact: true }).click();
    expect(await question.textContent()).toContain(d.clarifications![0].question);
    expect(await question.locator('script').count()).toBe(0);
    expect(await f.page.evaluate(() => (window as Window & { clarificationInjected?: boolean }).clarificationInjected)).toBeUndefined();
    expect(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await f.page.locator('.orchestration-workspace').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await f.page.getByRole('button', { name: '连续执行', exact: true }).isDisabled()).toBe(true);
    expect(await f.page.getByRole('button', { name: '准备重试', exact: true }).count()).toBe(0);
    expect(await f.page.getByRole('article', { name: '子任务：利润核算', exact: true }).textContent()).not.toContain('可独立执行');
    expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});
it('distinguishes clarification continuation from a new attempt and preserves question history across retries', async () => {
  const d = clarificationFixture('answered'); d.tasks[0].attempt = 2;
  d.clarifications!.push({ ...d.clarifications![0], id: 'second-question', attempt: 2, workerRound: 1, sourceCommandId: 'retry-question-command', question: '请进一步确认利润率的分母。', status: 'pending', createdAt: 1400, reply: null, sha256: null });
  d.commands.push({ id: 'failed-continuation', role: 'worker', taskId: 'work', attempt: 1, taskRevision: 1, workerRound: 1, status: 'failed', errorCode: 'TURN_INTERRUPTED', createdAt: 1200,
    recovery: { kind: 'retry_queued', retryable: false, reasonCode: null, remainingAttempts: 0, retryOf: null, supersededBy: 'retry-question-command' } },
    { id: 'retry-question-command', role: 'worker', taskId: 'work', attempt: 2, taskRevision: 1, workerRound: 1, status: 'completed', errorCode: null, createdAt: 1300,
      recovery: { kind: 'none', retryable: false, reasonCode: null, remainingAttempts: 0, retryOf: 'failed-continuation', supersededBy: null } });
  const f = await open({ initial: [d], coordination: true, clarifications: true, recovery: true }); try {
    const history = f.page.getByRole('region', { name: '任务澄清记录', exact: true }); await history.waitFor();
    expect(await history.getByRole('article').count()).toBe(2);
    expect(await f.page.getByRole('article', { name: '澄清问题：利润核算 · 第 2 问', exact: true }).textContent()).toContain('第 2 次执行 · 澄清续轮 1');
    expect(await f.page.getByRole('article', { name: '恢复记录：利润核算 · 第 1 次执行 · 澄清续轮 1 · failed-continuation', exact: true }).count()).toBe(1);
    expect(await f.page.getByRole('article', { name: '恢复记录：利润核算 · 第 2 次执行 · 澄清续轮 1 · retry-question-command', exact: true }).count()).toBe(1);
    expect(await f.page.getByRole('article', { name: '子任务：利润核算', exact: true }).textContent()).toContain('等待主 Agent 回复');
    await f.page.reload(); await history.waitFor(); expect(await history.getByRole('article').count()).toBe(2); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});
it('keeps an unknown continuation reconciliation-only while retaining the answered clarification', async () => {
  const d = clarificationFixture('answered'); d.tasks[0].status = 'running'; d.run.status = 'blocked';
  d.run.control = { ...d.run.control, phase: 'needs-recovery', settled: false, canResume: false, canReconcile: true };
  d.commands.push({ id: 'unknown-continuation', role: 'worker', taskId: 'work', attempt: 1, taskRevision: 1, workerRound: 1, status: 'unknown', errorCode: 'RPC_CLOSED', createdAt: 1300,
    recovery: { kind: 'unknown', retryable: false, reasonCode: 'RPC_CLOSED', remainingAttempts: 1, retryOf: null, supersededBy: null } });
  const f = await open({ initial: [d], coordination: true, clarifications: true, recovery: true }); try {
    await f.page.getByRole('article', { name: '澄清问题：利润核算 · 第 1 问', exact: true }).waitFor();
    expect(await f.page.getByRole('article', { name: '子任务：利润核算', exact: true }).textContent()).toContain('结果待核对');
    expect(await f.page.getByRole('button', { name: '准备重试', exact: true }).count()).toBe(0); expect(f.posts).toEqual([]);
    await f.page.getByRole('button', { name: '核对执行状态', exact: true }).click();
    await expect.poll(() => f.posts.length).toBe(1); expect(f.posts[0].body.mode).toBe('reconcile');
    expect(await f.page.getByRole('article', { name: '澄清问题：利润核算 · 第 1 问', exact: true }).textContent()).toContain('主 Agent 已回复');
  } finally { await f.context.close(); }
});

function userInputFixture() {
  const d = clarificationFixture('unresolved');
  d.run.leadPolicy = { ...leadPolicy, version: 3 };
  d.run.userInputPolicy = { version: 1, maxSubmissionsPerQuestion: 2 };
  d.run.status = 'running'; d.run.blockedReason = null;
  d.run.control = { ...d.run.control, phase: 'waiting-input', canResume: false };
  d.tasks[0].status = 'queued'; d.clarifications![0].sha256 = null;
  d.userInputs = []; d.userInputResolutions = [];
  d.userInputControls = { [questionId]: { canSubmit: true, remainingSubmissions: 2, reasonCode: null } };
  return d;
}
function appendUserInput(d: OrchestrationDetail, body: Record<string, unknown>) {
  const id = 'input-' + String(body.requestId);
  if (d.userInputs?.some(input => input.id === id)) return;
  const question = d.clarifications!.find(item => item.id === body.questionId)!;
  const sequence = ((d.userInputs ?? []).filter(input => input.questionId === question.id).length + 1) as 1 | 2;
  (d.userInputs ??= []).push({ id, questionId: question.id, taskId: question.taskId, taskRevision: question.taskRevision,
    attempt: question.attempt, workerRound: question.workerRound, sequence, text: String(body.text), sha256: String(sequence).repeat(64), createdAt: 2000 + sequence });
  d.userInputControls = { [question.id]: { canSubmit: false, remainingSubmissions: 2 - sequence, reasonCode: 'USER_INPUT_PENDING' } };
  d.run.control = { ...d.run.control, phase: 'paused', canResume: true, active: false };
}
function resolveUserInput(d: OrchestrationDetail, decision: 'answer' | 'unable', text = '确认含税成本为 270 元，可按原任务继续计算。') {
  const input = d.userInputs!.at(-1)!;
  d.userInputResolutions!.push({ id: 'resolution-' + input.id, questionId: input.questionId, inputId: input.id,
    commandId: 'main-review-' + input.sequence, decision, text, evidenceBindings: [], createdAt: 3000 + input.sequence, sha256: 'c'.repeat(64) });
  const exhausted = decision === 'unable' && input.sequence === 2;
  d.run.status = exhausted ? 'blocked' : 'running'; d.run.blockedReason = exhausted ? 'USER_INPUT_EXHAUSTED' : null;
  d.run.control = { ...d.run.control, phase: exhausted ? 'blocked' : decision === 'answer' ? 'paused' : 'waiting-input', canResume: decision === 'answer', active: false };
  d.userInputControls = { [input.questionId]: { canSubmit: decision === 'unable' && !exhausted, remainingSubmissions: 2 - input.sequence,
    reasonCode: exhausted ? 'USER_INPUT_EXHAUSTED' : decision === 'answer' ? 'QUESTION_NOT_UNRESOLVED' : null } };
  if (decision === 'answer') d.tasks[0].workerRound = 1;
}
const inputLabel = '补充资料 · 利润核算 · 第 1 问';
const firstInputLabel = '补充资料：利润核算 · 第 1 问 · 第 1 次';

it('saves user input for main review without executing and resumes only on a separate explicit click', async () => {
  const d = userInputFixture(), originalQuestion = structuredClone(d.clarifications![0]);
  const f = await open({ initial: [d], userInput: true, clarifications: true, coordination: true }); try {
    const task = f.page.getByRole('article', { name: '子任务：利润核算', exact: true }); await task.waitFor();
    expect(await task.textContent()).toContain('等待补充资料'); expect(await task.textContent()).not.toContain('可独立执行');
    expect(await f.page.getByRole('button', { name: '连续执行', exact: true }).isDisabled()).toBe(true);
    await f.page.getByLabel(inputLabel, { exact: true }).fill('含税成本为 270 元，收入仍按原口径 400 元。');
    await f.page.getByRole('button', { name: '提交补充资料', exact: true }).click();
    await f.page.getByRole('article', { name: firstInputLabel, exact: true }).waitFor();
    expect(f.posts).toHaveLength(1); expect(f.posts[0].path).toBe(`/api/orchestration/runs/${A}/inputs`);
    expect(f.posts[0].body).toMatchObject({ questionId, expectedSubmissionCount: 0, text: '含税成本为 270 元，收入仍按原口径 400 元。' });
    expect(f.posts[0].token).toBe('orchestration-fixture-csrf'); expect(f.posts[0].body.requestId).toMatch(/^[\da-f-]{36}$/);
    expect(f.records.get(A)!.commands).toEqual(d.commands); expect(f.records.get(A)!.clarifications![0]).toEqual(originalQuestion);
    expect(await task.textContent()).toContain('待主 Agent 审核'); expect(await f.page.getByLabel(inputLabel, { exact: true }).count()).toBe(0);
    await f.page.clock.fastForward(30000); await f.page.reload(); await f.page.getByRole('article', { name: firstInputLabel, exact: true }).waitFor();
    expect(f.posts).toHaveLength(1);
    await f.page.getByRole('button', { name: '执行下一批', exact: true }).click();
    await expect.poll(() => f.posts.length).toBe(2); expect(f.posts[1].path).toBe(`/api/orchestration/runs/${A}/resume`); expect(f.posts[1].body.mode).toBe('step');
  } finally { await f.context.close(); }
});

it('retains a lost input POST on the original question and run across reload and selection changes', async () => {
  let lost = false;
  const f = await open({ initial: [userInputFixture(), detail(B, '其他协作任务乙')], userInput: true, post: async (post, route) => {
    if (!post.path.endsWith('/inputs')) return false;
    const d = f.records.get(A)!; appendUserInput(d, post.body);
    if (!lost) { lost = true; await route.abort('failed'); }
    else await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(d) });
    return true;
  } }); try {
    await f.page.getByLabel(inputLabel, { exact: true }).fill('本次补充成本 270 元。');
    await f.page.getByRole('button', { name: '提交补充资料', exact: true }).click(); await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain('原操作：提交补充资料');
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain(questionId);
    await f.page.reload(); await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    await f.page.getByRole('button', { name: '查看协作任务：其他协作任务乙', exact: true }).click();
    await f.page.getByRole('heading', { name: '其他协作任务乙', exact: true }).waitFor();
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain('原目标：澄清净额的计算口径，再核对利润。');
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain(questionId);
    await f.page.clock.fastForward(30000); expect(f.posts).toHaveLength(1);
    await f.page.getByRole('button', { name: '重试同一次操作', exact: true }).click();
    await expect.poll(() => f.page.locator('.orchestration-pending').count()).toBe(0);
    expect(f.posts).toHaveLength(2); expect(f.posts[1]).toEqual(f.posts[0]); expect(f.records.get(A)!.userInputs).toHaveLength(1);
    expect(await f.page.getByRole('heading', { name: '其他协作任务乙', exact: true }).count()).toBe(1);
    expect(f.posts.every(post => post.path.endsWith('/inputs'))).toBe(true);
  } finally { await f.context.close(); }
});

it('keeps a rejected supplement and permits only the remaining submission before review', async () => {
  const d = userInputFixture(); appendUserInput(d, { requestId: 'first', questionId, text: '大约 270，但口径未确认。' });
  resolveUserInput(d, 'unable', '请明确成本是否含税，估计值不足以继续计算。');
  const f = await open({ initial: [d], userInput: true }); try {
    const first = f.page.getByRole('article', { name: firstInputLabel, exact: true }); await first.waitFor();
    expect(await first.textContent()).toContain('被退回'); expect(await first.textContent()).toContain('请明确成本是否含税');
    expect(await f.page.getByRole('region', { name: '任务澄清记录', exact: true }).textContent()).toContain('还可补充 1 次');
    await f.page.getByLabel(inputLabel, { exact: true }).fill('已经核对，含税成本确为 270 元。');
    await f.page.getByRole('button', { name: '提交补充资料', exact: true }).click();
    await f.page.getByRole('article', { name: '补充资料：利润核算 · 第 1 问 · 第 2 次', exact: true }).waitFor();
    expect(f.posts[0].body.expectedSubmissionCount).toBe(1); expect(await first.textContent()).toContain('被退回');
    expect(await f.page.getByLabel(inputLabel, { exact: true }).count()).toBe(0);
    const current = f.records.get(A)!; resolveUserInput(current, 'unable', '仍没有能确定原口径的资料。');
    await f.page.getByRole('button', { name: '刷新协作记录', exact: true }).click();
    await f.page.getByText('这个问题的补充次数已用尽，任务仍未解决。', { exact: true }).waitFor();
    expect(await f.page.getByRole('button', { name: '提交补充资料', exact: true }).count()).toBe(0);
    expect(await f.page.getByRole('button', { name: '连续执行', exact: true }).isDisabled()).toBe(true); expect(f.posts).toHaveLength(1);
  } finally { await f.context.close(); }
});

it('shows an adopted supplement and resolves the final artifact binding without rewriting the original unable reply', async () => {
  const d = userInputFixture(); appendUserInput(d, { requestId: 'accepted', questionId, text: '确认含税成本为 270 元。' }); resolveUserInput(d, 'answer');
  const resolution = d.userInputResolutions![0]; resolution.evidenceBindings = [{ taskId: 'source', taskRevision: 1, attempt: 1, resultId: 'source-result', sha256: 'a'.repeat(64) }];
  d.tasks[0].status = 'accepted'; d.tasks[0].resultId = 'supplemented-result';
  d.artifacts.push({ id: 'supplemented-result', taskId: 'work', taskRevision: 1, attempt: 1, workerRound: 1, content: JSON.stringify({ answer: '利润 130 元。', evidence: '根据经审核补充的成本，400 - 270 = 130。' }),
    sha256: 'b'.repeat(64), createdAt: 4000, dependencyBindings: [], clarificationBindings: [{ questionId, sha256: resolution.sha256 }] });
  const f = await open({ initial: [d], userInput: true }); try {
    const question = f.page.getByRole('article', { name: '澄清问题：利润核算 · 第 1 问', exact: true }); await question.waitFor();
    expect(await question.textContent()).toContain('补充资料已采纳'); expect(await question.textContent()).toContain('现有资料没有提供税率或含税成本');
    expect(await question.textContent()).toContain('审核引用的已验收产物'); expect(await question.textContent()).toContain('产物 source-result');
    expect(await f.page.getByLabel(inputLabel, { exact: true }).count()).toBe(0);
    const task = f.page.getByRole('article', { name: '子任务：利润核算', exact: true });
    expect(await task.textContent()).toContain('第 1 次补充资料已采纳'); expect(await task.textContent()).not.toContain('历史澄清回复（当前记录不可用）');
    await task.getByText('查看使用的回复版本', { exact: true }).click(); expect(await task.textContent()).toContain(resolution.inputId); expect(await task.textContent()).toContain(resolution.sha256);
    await f.page.reload(); await question.waitFor(); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});

it.each(['no-capability', 'legacy-run'] as const)('does not expose a supplement form for %s', async mode => {
  const d = mode === 'legacy-run' ? clarificationFixture('unresolved') : userInputFixture();
  if (mode === 'no-capability') appendUserInput(d, { requestId: 'saved', questionId, text: '已保存资料仍可读取。' });
  const f = await open({ initial: [d], userInput: mode === 'legacy-run' }); try {
    const question = f.page.getByRole('article', { name: '澄清问题：利润核算 · 第 1 问', exact: true }); await question.waitFor();
    expect(await question.getByRole('textbox').count()).toBe(0); expect(await f.page.getByRole('button', { name: '提交补充资料', exact: true }).count()).toBe(0);
    if (mode === 'no-capability') expect(await question.textContent()).toContain('已保存资料仍可读取。');
    else expect(await question.textContent()).toContain('澄清未解决，任务受阻');
    await f.page.reload(); await question.waitFor(); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});

it('obeys the server input gate while an existing command needs reconciliation', async () => {
  const d = userInputFixture(); d.run.status = 'blocked'; d.run.control = { ...d.run.control, phase: 'needs-recovery', canReconcile: true, settled: false };
  d.commands.push({ id: 'unknown-main', role: 'main', taskId: null, taskRevision: null, attempt: null, status: 'unknown', errorCode: 'RPC_CLOSED', createdAt: 2000 });
  d.userInputControls![questionId] = { canSubmit: false, remainingSubmissions: 2, reasonCode: 'RECONCILIATION_REQUIRED' };
  const f = await open({ initial: [d], userInput: true }); try {
    await f.page.getByText('请先核对尚未确认的执行结果，再提交补充资料。', { exact: true }).waitFor();
    expect(await f.page.getByLabel(inputLabel, { exact: true }).count()).toBe(0);
    await f.page.getByRole('button', { name: '核对执行状态', exact: true }).click();
    await expect.poll(() => f.posts.length).toBe(1); expect(f.posts[0].body.mode).toBe('reconcile');
  } finally { await f.context.close(); }
});

it('keeps long supplement and rejection text safe and readable at 390px', async () => {
  const d = userInputFixture(), injected = '<script>window.supplementInjected=true</script>' + '未经核实的长资料'.repeat(100);
  const f = await open({ initial: [d], userInput: true, width: 390 }); try {
    await f.page.getByLabel(inputLabel, { exact: true }).fill(injected);
    await f.page.getByRole('button', { name: '提交补充资料', exact: true }).click();
    const input = f.page.getByRole('article', { name: firstInputLabel, exact: true }); await input.waitFor();
    resolveUserInput(f.records.get(A)!, 'unable', '<script>window.reviewInjected=true</script>' + '还需要具体来源'.repeat(100));
    await f.page.getByRole('button', { name: '刷新协作记录', exact: true }).click();
    await input.getByText('完整补充资料', { exact: true }).click(); await input.getByText('完整审核说明', { exact: true }).click();
    expect(await input.textContent()).toContain(injected); expect(await input.locator('script').count()).toBe(0);
    expect(await f.page.evaluate(() => (window as Window & { supplementInjected?: boolean; reviewInjected?: boolean }).supplementInjected)).toBeUndefined();
    expect(await f.page.evaluate(() => (window as Window & { reviewInjected?: boolean }).reviewInjected)).toBeUndefined();
    expect(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await f.page.locator('.orchestration-workspace').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await f.page.reload(); await input.waitFor(); expect(f.posts).toHaveLength(1);
  } finally { await f.context.close(); }
});

const consultationId = 'peer-consultation', consultationCommandId = 'peer-consultation-command';
const peerLabel = 'Peer 咨询：利润核算 → 已核对口径';
const peerCommandTitle = 'Peer 咨询 · 利润核算 → 已核对口径 · 第 1 次咨询执行';
function peerFixture(stage: 'waiting' | 'reply' | 'adopt' | 'reject' | 'unknown' | 'failed' = 'waiting') {
  const d = clarificationFixture();
  d.run.leadPolicy = { ...leadPolicy, version: 4 };
  d.run.peerPolicy = { version: 1, maxConsultationsPerRun: 2, maxConsultationsPerQuestion: 1, maxAttemptsPerConsultation: 2 };
  d.peerConsultations = [{ id: consultationId, questionId, sourceTaskId: 'work', targetTaskId: 'source', targetResultId: 'source-result',
    requestedByCommandId: 'main-route', reason: '请解释已经验收的成本口径，供原任务继续计算。', sha256: '4'.repeat(64), createdAt: 1200 }];
  d.peerReplies = []; d.peerReviews = [];
  const failed = stage === 'failed', unknown = stage === 'unknown';
  d.commands.push({ id: consultationCommandId, role: 'worker', kind: 'consultation', consultationId, consultationAttempt: 1,
    taskId: 'source', taskRevision: 1, attempt: 1, status: unknown ? 'unknown' : failed ? 'failed' : stage === 'waiting' ? 'acked' : 'completed', errorCode: unknown ? 'RPC_CLOSED' : failed ? 'TURN_FAILED' : null, createdAt: 1300,
    ...(unknown || failed ? { recovery: { kind: unknown ? 'unknown' as const : 'failed' as const, retryable: failed, reasonCode: null, remainingAttempts: 1, retryOf: null, supersededBy: null } } : {}) });
  if (unknown || failed) { d.run.status = 'blocked'; d.run.control = { ...d.run.control, phase: unknown ? 'needs-recovery' : 'blocked', settled: !unknown, canResume: false, canReconcile: unknown }; }
  if (['reply', 'adopt', 'reject'].includes(stage)) d.peerReplies.push({ id: 'peer-reply', consultationId, commandId: consultationCommandId, consultationAttempt: 1,
    decision: 'answer', text: '目标任务中的 270 元为含税成本，可直接与收入 400 元比较。', evidence: '根据冻结产物 source-result 的口径说明核对。', sha256: '5'.repeat(64), createdAt: 1400 });
  if (stage === 'adopt' || stage === 'reject') d.peerReviews.push({ id: 'peer-review', consultationId, replyId: 'peer-reply', commandId: 'main-peer-review',
    decision: stage, text: stage === 'adopt' ? '解释符合原始数据，采纳含税成本 270 元。' : '候选答复没有解释税费差异，暂不采用。', sha256: '6'.repeat(64), createdAt: 1500 });
  if (stage === 'adopt') {
    d.clarifications![0].status = 'answered'; d.clarifications![0].sha256 = questionHash;
    d.clarifications![0].reply = { commandId: 'main-peer-review', decision: 'answer', text: '采用已核对的含税成本 270 元。', evidenceBindings: [],
      peerBindings: [{ consultationId, replyId: 'peer-reply', reviewId: 'peer-review', sha256: '6'.repeat(64) }], createdAt: 1500 };
    d.tasks[0].workerRound = 1;
  }
  return d;
}
it('shows a pending peer consultation while preserving the accepted target and exposing no peer action form', async () => {
  const f = await open({ initial: [peerFixture()], peer: true }); try {
    const peer = f.page.getByRole('article', { name: peerLabel, exact: true }); await peer.waitFor();
    expect(await peer.textContent()).toContain('等待 Peer 答复'); expect(await peer.textContent()).toContain('成本是否含税');
    expect(await peer.textContent()).toContain('请解释已经验收的成本口径');
    expect(await peer.getByRole('button').count()).toBe(0); expect(await peer.getByRole('textbox').count()).toBe(0);
    const source = f.page.getByRole('article', { name: '子任务：利润核算', exact: true });
    expect(await source.textContent()).toContain('等待 Peer 答复'); expect(await source.textContent()).not.toContain('无，可独立执行');
    const target = f.page.getByRole('article', { name: '子任务：已核对口径', exact: true });
    expect(await target.textContent()).toContain('主 Agent 已验收'); expect(await target.textContent()).not.toContain('正在执行');
    await peer.getByText('查看冻结的目标证据', { exact: true }).click();
    expect(await peer.textContent()).toContain('收入为 400，成本含税 270'); expect(await peer.textContent()).toContain('a'.repeat(64));
    await f.page.reload(); await peer.waitFor(); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});
it.each(['reply', 'reject'] as const)('keeps a %s peer response separate from a formal answer and task artifact', async stage => {
  const d = peerFixture(stage); if (stage === 'reject') { d.peerReplies![0].decision = 'unable'; d.peerReplies![0].text = '现有产物不能确定税费差异。'; }
  const f = await open({ initial: [d], peer: true }); try {
    const peer = f.page.getByRole('article', { name: peerLabel, exact: true }); await peer.waitFor();
    expect(await peer.textContent()).toContain(stage === 'reply' ? '待主 Agent 审核' : '未采用');
    if (stage === 'reject') { expect(await peer.textContent()).toContain('Peer 无法回答的原因'); expect(await peer.textContent()).toContain('候选答复没有解释税费差异'); }
    const task = f.page.getByRole('article', { name: '子任务：利润核算', exact: true });
    expect(await task.textContent()).toContain(stage === 'reply' ? '待主 Agent 审核' : 'Peer 答复未采用，等待主 Agent 回复');
    expect(await task.locator('.orchestration-artifact').count()).toBe(0); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});
it('traces an adopted peer answer from the final artifact even when the current host omits the peer capability', async () => {
  const d = peerFixture('adopt'); d.tasks[0].status = 'accepted'; d.tasks[0].resultId = 'peer-informed-result';
  d.artifacts.push({ id: 'peer-informed-result', taskId: 'work', taskRevision: 1, attempt: 1, workerRound: 1, content: JSON.stringify({ answer: '利润 130 元。', evidence: '按主 Agent 采纳的口径复算 400 - 270。' }),
    sha256: '7'.repeat(64), createdAt: 1600, dependencyBindings: [], clarificationBindings: [{ questionId, sha256: questionHash }] });
  const f = await open({ initial: [d] }); try {
    const peer = f.page.getByRole('article', { name: peerLabel, exact: true }); await peer.waitFor();
    expect(await peer.textContent()).toContain('已采纳'); expect(await peer.textContent()).toContain('解释符合原始数据');
    const task = f.page.getByRole('article', { name: '子任务：利润核算', exact: true });
    expect(await task.textContent()).toContain('Peer 答复已采纳 · 已核对口径'); expect(await task.textContent()).not.toContain('历史 Peer 审核（当前记录不可用）');
    await task.getByText('查看 Peer 采纳链', { exact: true }).click();
    expect(await task.textContent()).toContain('peer-review'); expect(await task.textContent()).toContain('6'.repeat(64)); expect(await task.textContent()).toContain('source-result');
    await peer.getByText('查看 Peer 答复与审核来源', { exact: true }).click(); expect(await peer.textContent()).toContain('main-peer-review');
    await f.page.reload(); await peer.waitFor(); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});
it('requires reconciliation for an unknown consultation without relabeling its accepted target as unknown', async () => {
  const f = await open({ initial: [peerFixture('unknown')], peer: true, recovery: true }); try {
    const peer = f.page.getByRole('article', { name: peerLabel, exact: true }); await peer.waitFor();
    expect(await peer.textContent()).toContain('咨询结果待核对');
    const target = f.page.getByRole('article', { name: '子任务：已核对口径', exact: true });
    expect(await target.textContent()).toContain('主 Agent 已验收'); expect(await target.textContent()).not.toContain('结果待核对');
    expect(await f.page.getByRole('button', { name: '准备重试', exact: true }).count()).toBe(0);
    await f.page.getByRole('button', { name: '核对执行状态', exact: true }).click();
    await expect.poll(() => f.posts.length).toBe(1); expect(f.posts[0].body.mode).toBe('reconcile');
  } finally { await f.context.close(); }
});
it('retries the same lost consultation retry request and preserves both target and consultation attempt histories', async () => {
  let loseResponse = true;
  const d = peerFixture('failed'), targetBefore = structuredClone(d.tasks[1]), artifactsBefore = structuredClone(d.artifacts);
  const f = await open({ initial: [d], peer: true, recovery: true, post: async (post, route) => {
    if (!post.path.endsWith('/retry')) return false;
    prepareReplacement(f.records.get(A)!, String(post.body.commandId));
    if (loseResponse) { loseResponse = false; await route.abort('failed'); return true; } return false;
  } }); try {
    const original = f.page.getByRole('article', { name: `恢复记录：${peerCommandTitle} · ${consultationCommandId}`, exact: true }); await original.waitFor();
    expect(await original.textContent()).toContain('咨询执行预算：剩余可准备次数：1');
    await f.page.getByLabel(`重试理由 · ${peerCommandTitle}`, { exact: true }).fill('容量恢复后重新尝试咨询。');
    await original.getByRole('button', { name: '准备重试', exact: true }).click();
    await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor(); await f.page.reload();
    await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor(); expect(f.posts).toHaveLength(1);
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain(peerCommandTitle);
    await f.page.getByRole('button', { name: '重试同一次操作', exact: true }).click();
    await expect.poll(() => f.page.locator('.orchestration-pending').count()).toBe(0);
    expect(f.posts).toHaveLength(2); expect(f.posts[1]).toEqual(f.posts[0]); expect(f.posts[0].body.commandId).toBe(consultationCommandId);
    const current = f.records.get(A)!;
    expect(current.tasks[1]).toEqual(targetBefore); expect(current.artifacts).toEqual(artifactsBefore);
    expect(current.commands.filter(command => command.kind === 'consultation')).toHaveLength(2);
    expect(current.commands.find(command => command.id === replacementCommandId)).toMatchObject({ attempt: 1, consultationAttempt: 2, status: 'queued' });
    await f.page.getByRole('heading', { name: 'Peer 咨询 · 利润核算 → 已核对口径 · 第 2 次咨询执行', exact: true }).waitFor();
    expect(await original.textContent()).toContain('第 1 次咨询执行'); expect(f.posts.every(post => post.path.endsWith('/retry'))).toBe(true);
  } finally { await f.context.close(); }
});
it('does not add peer history to old runs and keeps old direct completion intact', async () => {
  const f = await open({ initial: [directCompleted()] }); try {
    await f.page.getByRole('region', { name: '最终整合报告', exact: true }).waitFor();
    expect(await f.page.getByRole('region', { name: 'Peer 咨询记录', exact: true }).count()).toBe(0);
    expect(await f.page.getByRole('region', { name: '任务依赖与执行状态', exact: true }).count()).toBe(0);
    await f.page.reload(); await f.page.getByRole('region', { name: '最终整合报告', exact: true }).waitFor(); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});
it('keeps long peer requests, replies and reviews safe and readable on a 390px screen', async () => {
  const d = peerFixture('adopt'), injection = '<img src=x onerror="window.peerInjected=true">' + '待核对的咨询材料'.repeat(80);
  d.peerConsultations![0].reason = injection; d.peerReplies![0].text = injection; d.peerReplies![0].evidence = injection; d.peerReviews![0].text = injection;
  const f = await open({ initial: [d], peer: true, width: 390 }); try {
    const peer = f.page.getByRole('article', { name: peerLabel, exact: true }); await peer.waitFor();
    for (const label of ['完整路由理由', '完整Peer 答复', '完整Peer 依据', '完整Peer 审核说明']) await peer.getByText(label, { exact: true }).click();
    await peer.getByText('查看咨询请求来源', { exact: true }).click(); await peer.getByText('查看 Peer 答复与审核来源', { exact: true }).click();
    expect(await peer.textContent()).toContain(injection); expect(await peer.locator('img,script').count()).toBe(0);
    expect(await f.page.evaluate(() => (window as Window & { peerInjected?: boolean }).peerInjected)).toBeUndefined();
    expect(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await f.page.locator('.orchestration-workspace').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await f.page.reload(); await peer.waitFor(); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});

function cancelFixture(d: OrchestrationDetail, reason = '本次目标不再需要继续。') {
  if (d.run.cancellation) return;
  d.run.cancellation = { requestedAt: 5000, reason }; d.run.status = 'cancelled'; d.run.blockedReason = null;
  for (const task of d.tasks) if (task.status !== 'accepted') task.status = 'cancelled';
  for (const command of d.commands) {
    if (command.status === 'queued') { command.status = 'failed'; command.errorCode = 'RUN_CANCELLED'; }
    if (command.recovery) command.recovery.retryable = false;
  }
  const uncertain = d.commands.some(command => ['dispatching', 'acked', 'unknown'].includes(command.status));
  d.run.control = { ...d.run.control, phase: d.run.control.active ? 'cancelling' : uncertain ? 'needs-recovery' : 'cancelled',
    settled: !uncertain, canCancel: false, canResume: false, canPause: false, canAccept: false,
    canReconcile: !d.run.control.active && uncertain, pauseRequested: false };
  for (const control of Object.values(d.userInputControls ?? {})) { control.canSubmit = false; control.reasonCode = 'RUN_NOT_RUNNING'; }
}
function cancellableRunning() {
  const d = recoveryFixture('unknown'); d.run.status = 'running';
  d.run.control = { ...d.run.control, phase: 'running', active: true, canPause: true, canReconcile: false, canCancel: true };
  d.commands[0].status = 'acked'; d.commands[0].errorCode = null; delete d.commands[0].recovery;
  d.tasks.push({ ...d.tasks[0], id: 'queued-work', taskKey: '尚未提交任务', status: 'queued' });
  d.commands.push({ ...d.commands[0], id: 'queued-command', taskId: 'queued-work', status: 'queued' });
  d.run.taskCount = d.tasks.length;
  return d;
}

it('keeps cancellation distinct from batch pause and submits one explicit bounded reason with CSRF', async () => {
  const d = cancellableRunning(); const f = await open({ initial: [d], cancellation: true }); try {
    await f.page.getByRole('button', { name: '批次后暂停', exact: true }).click();
    await f.page.getByText('已请求暂停，当前批次完成后生效。', { exact: true }).waitFor();
    expect(f.posts).toHaveLength(1); expect(f.records.get(A)!.run.cancellation).toBeUndefined();
    await f.page.getByRole('button', { name: '取消运行', exact: true }).click();
    const form = f.page.getByRole('form', { name: '取消当前运行', exact: true }); await form.waitFor();
    expect(await form.textContent()).toContain('之后不能继续、重试或验收');
    expect(await f.page.getByLabel('取消原因', { exact: true }).getAttribute('maxlength')).toBe('2000');
    expect(await f.page.getByRole('button', { name: '永久取消此运行', exact: true }).isDisabled()).toBe(true);
    expect(f.posts).toHaveLength(1);
    await f.page.getByLabel('取消原因', { exact: true }).fill('目标已变化，不再继续当前运行。');
    await f.page.getByRole('button', { name: '永久取消此运行', exact: true }).click();
    const cancelled = f.page.getByRole('region', { name: '取消记录', exact: true }); await cancelled.waitFor();
    expect(await cancelled.textContent()).toContain('已取消，仍有 1 条执行待确认');
    expect(await cancelled.textContent()).toContain('不代表远端执行已结束');
    expect(await cancelled.textContent()).toContain('目标已变化，不再继续当前运行。');
    expect(f.posts).toHaveLength(2); expect(f.posts[1].path).toBe(`/api/orchestration/runs/${A}/cancel`);
    expect(f.posts[1].body).toMatchObject({ reason: '目标已变化，不再继续当前运行。' });
    expect(f.posts[1].body.requestId).toMatch(/^[\da-f-]{36}$/); expect(f.posts[1].token).toBe('orchestration-fixture-csrf');
    expect(await form.count()).toBe(0); expect(await f.page.getByRole('dialog').count()).toBe(0);
    expect(await f.page.getByRole('button', { name: '连续执行', exact: true }).isDisabled()).toBe(true);
    expect(await f.page.getByRole('button', { name: '执行下一批', exact: true }).isDisabled()).toBe(true);
    expect(await f.page.getByRole('button', { name: '批次后暂停', exact: true }).isDisabled()).toBe(true);
    expect(f.records.get(A)!.commands.find(command => command.id === 'queued-command')!.errorCode).toBe('RUN_CANCELLED');
    expect(await f.page.getByRole('article', { name: '子任务：同批已完成任务', exact: true }).textContent()).toContain('主 Agent 已验收');
    expect(await f.page.getByRole('article', { name: '子任务：尚未提交任务', exact: true }).textContent()).not.toContain('可独立执行');
    await f.page.clock.fastForward(10000); expect(f.posts).toHaveLength(2);
  } finally { await f.context.close(); }
});

it('allows an idle run to be cancelled when the executor is unavailable and does not dispatch on reload', async () => {
  const d = adaptive(detail()); d.run.control = { ...d.run.control, canCancel: true, canResume: false };
  const f = await open({ initial: [d], cancellation: true, available: false, coordination: true }); try {
    await f.page.getByRole('button', { name: '取消运行', exact: true }).click();
    await f.page.getByLabel('取消原因', { exact: true }).fill('无需启动模型，请结束这项记录。');
    await f.page.getByRole('button', { name: '永久取消此运行', exact: true }).click();
    await f.page.getByText('已取消，执行记录已收尾', { exact: true }).waitFor();
    expect(f.records.get(A)!.commands).toEqual([]); expect(f.posts).toHaveLength(1);
    expect(await f.page.getByText('取消前尚未选择执行策略。', { exact: true }).count()).toBe(1);
    expect(await f.page.getByText('运行已取消，未创建子任务。', { exact: true }).count()).toBe(1);
    await f.page.reload(); await f.page.getByRole('region', { name: '取消记录', exact: true }).waitFor();
    await f.page.clock.fastForward(20000); expect(f.posts).toHaveLength(1);
  } finally { await f.context.close(); }
});

it('can cancel a submitted report before its last command settles while preserving the report as unreviewable history', async () => {
  const d = completed();
  d.commands.push({ id: 'unsettled-final-main', role: 'main', taskId: null, attempt: null, taskRevision: null, status: 'acked', errorCode: null, createdAt: 3000 });
  d.run.control = { ...d.run.control, phase: 'running', active: true, settled: false, canAccept: false, canCancel: true };
  const before = structuredClone(d.artifacts); const f = await open({ initial: [d], cancellation: true }); try {
    await f.page.getByRole('button', { name: '取消运行', exact: true }).click();
    await f.page.getByLabel('取消原因', { exact: true }).fill('结束尚未完成的最后一轮，保留已有报告。');
    await f.page.getByRole('button', { name: '永久取消此运行', exact: true }).click();
    await f.page.getByRole('region', { name: '取消记录', exact: true }).waitFor();
    const report = f.page.getByRole('region', { name: '最终整合报告', exact: true });
    expect(await report.textContent()).toContain('此报告保留为取消前的历史记录，不能再验收或继续执行。');
    expect(await report.textContent()).toContain('采纳方案 A'); expect(await report.textContent()).toContain(d.run.ownContribution);
    expect(await f.page.getByLabel('最终验收意见', { exact: true }).isDisabled()).toBe(true);
    expect(await f.page.getByRole('button', { name: '验收通过', exact: true }).isDisabled()).toBe(true);
    expect(await f.page.getByRole('button', { name: '记录修改意见', exact: true }).isDisabled()).toBe(true);
    expect(f.records.get(A)!.artifacts).toEqual(before);
    await f.page.reload(); await report.waitFor(); expect(f.posts).toHaveLength(1);
  } finally { await f.context.close(); }
});

it('does not expose cancellation without capability or enable it for a fully settled completed run', async () => {
  for (const mode of ['no-capability', 'no-control', 'completed'] as const) {
    const d = mode === 'completed' ? completed() : detail();
    if (mode !== 'no-control') d.run.control.canCancel = mode !== 'completed';
    const f = await open({ initial: [d], cancellation: mode !== 'no-capability' }); try {
      await f.page.getByRole('heading', { name: d.run.objective, exact: true }).waitFor();
      const button = f.page.getByRole('button', { name: '取消运行', exact: true });
      if (mode === 'no-capability') expect(await button.count()).toBe(0);
      else expect(await button.isDisabled()).toBe(true);
      expect(await f.page.getByLabel('取消原因', { exact: true }).count()).toBe(0);
      await f.page.reload(); await f.page.getByRole('heading', { name: d.run.objective, exact: true }).waitFor(); expect(f.posts).toEqual([]);
    } finally { await f.context.close(); }
  }
});

it('replays a lost cancellation response with the same request and original run after reload and selection changes', async () => {
  const d = detail(A, '原取消目标甲'); d.run.control.canCancel = true;
  let lost = false;
  const f = await open({ initial: [d, detail(B, '保持不变的任务乙')], cancellation: true, post: async (post, route) => {
    if (!post.path.endsWith('/cancel')) return false;
    const target = f.records.get(A)!; cancelFixture(target, String(post.body.reason));
    if (!lost) { lost = true; await route.abort('failed'); }
    else await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(target) });
    return true;
  } }); try {
    await f.page.getByRole('button', { name: '取消运行', exact: true }).click();
    await f.page.getByLabel('取消原因', { exact: true }).fill('仅取消甲，乙保持原样。');
    await f.page.getByRole('button', { name: '永久取消此运行', exact: true }).click();
    await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    await f.page.getByRole('button', { name: '查看协作任务：保持不变的任务乙', exact: true }).click();
    await f.page.reload(); await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain('原操作：永久取消此运行');
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain('原目标：原取消目标甲');
    expect(await f.page.locator('.orchestration-pending').textContent()).not.toContain('保持不变的任务乙');
    await f.page.clock.fastForward(20000); expect(f.posts).toHaveLength(1);
    await f.page.getByRole('button', { name: '重试同一次操作', exact: true }).click();
    await expect.poll(() => f.page.locator('.orchestration-pending').count()).toBe(0);
    expect(f.posts).toHaveLength(2); expect(f.posts[1].body).toEqual(f.posts[0].body); expect(f.posts[1].path).toBe(f.posts[0].path);
    expect(f.records.get(B)!.run.cancellation).toBeUndefined(); expect(f.records.get(A)!.commands).toEqual([]);
    expect(await f.page.getByRole('heading', { name: '保持不变的任务乙', exact: true }).count()).toBe(1);
    await f.page.getByRole('button', { name: '查看协作任务：原取消目标甲', exact: true }).click();
    await f.page.getByText('已取消，执行记录已收尾', { exact: true }).waitFor();
    expect(await f.page.evaluate(() => localStorage.getItem('butler:orchestration:pending'))).toBeNull();
  } finally { await f.context.close(); }
});

it('keeps cancelled unknown commands reconcile-only even if unrelated controls are stale and permissive', async () => {
  const d = userInputFixture(); appendUserInput(d, { questionId, text: '已保存但未审核的成本信息。' });
  d.commands.push({ id: 'unknown-main', role: 'main', taskId: null, attempt: null, taskRevision: null, status: 'unknown', errorCode: 'RPC_CLOSED', createdAt: 3000,
    recovery: { kind: 'unknown', retryable: false, reasonCode: 'RPC_CLOSED', remainingAttempts: 1, retryOf: null, supersededBy: null } });
  cancelFixture(d);
  d.run.control = { ...d.run.control, canResume: true, canPause: true, canAccept: true };
  d.commands.push({ id: 'old-failed', role: 'worker', taskId: 'work', attempt: 1, taskRevision: 1, status: 'failed', errorCode: 'TURN_FAILED', createdAt: 2500,
    recovery: { kind: 'failed', retryable: true, reasonCode: 'TURN_FAILED', remainingAttempts: 1, retryOf: null, supersededBy: null } });
  d.userInputControls![questionId].canSubmit = true;
  const f = await open({ initial: [d], cancellation: true, recovery: true, userInput: true }); try {
    await f.page.getByRole('region', { name: '取消记录', exact: true }).waitFor();
    expect(await f.page.getByText('已取消，仍有 1 条执行待确认', { exact: true }).count()).toBe(1);
    expect(await f.page.getByRole('button', { name: '连续执行', exact: true }).isDisabled()).toBe(true);
    expect(await f.page.getByRole('button', { name: '批次后暂停', exact: true }).isDisabled()).toBe(true);
    expect(await f.page.getByRole('button', { name: '准备重试', exact: true }).count()).toBe(0);
    expect(await f.page.getByLabel(inputLabel, { exact: true }).count()).toBe(0);
    const question = f.page.getByRole('article', { name: '澄清问题：利润核算 · 第 1 问', exact: true });
    expect(await question.textContent()).toContain('未审核（运行已取消）');
    expect(await question.textContent()).not.toContain('请选择连续执行');
    await f.page.reload(); await f.page.getByRole('region', { name: '取消记录', exact: true }).waitFor(); expect(f.posts).toEqual([]);
    await f.page.getByRole('button', { name: '核对执行状态', exact: true }).click();
    await expect.poll(() => f.posts.length).toBe(1);
    expect(f.posts[0].body.mode).toBe('reconcile'); expect(f.posts[0].path).toBe(`/api/orchestration/runs/${A}/resume`);
  } finally { await f.context.close(); }
});

it('preserves a pending cancellation on hosts without support and never silently replays it', async () => {
  const d = detail(); const f = await open({ initial: [d] }); try {
    await f.page.getByRole('heading', { name: d.run.objective, exact: true }).waitFor();
    await f.page.evaluate(runId => localStorage.setItem('butler:orchestration:pending', JSON.stringify({ kind: 'cancel', runId,
      body: { requestId: '33333333-3333-4333-8333-333333333333', reason: '原先提交的取消原因。' } })), A);
    await f.page.reload(); await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    expect(await f.page.getByText('当前主机不支持取消运行，已保留这次未确认的操作。', { exact: true }).count()).toBe(1);
    expect(await f.page.getByRole('button', { name: '重试同一次操作', exact: true }).isDisabled()).toBe(true);
    expect(await f.page.getByRole('button', { name: '取消运行', exact: true }).count()).toBe(0);
    await f.page.clock.fastForward(20000); expect(f.posts).toEqual([]);
    expect(await f.page.evaluate(() => localStorage.getItem('butler:orchestration:pending'))).toContain('原先提交的取消原因');
  } finally { await f.context.close(); }
});

it('keeps cancellation reasons safe and readable at 390px and retains peer history without suggesting further execution', async () => {
  const d = peerFixture('reply'); d.run.control.canCancel = true;
  const injected = '<script>window.cancelInjected=true</script>' + '取消原因与保留证据'.repeat(100);
  const f = await open({ initial: [d], cancellation: true, peer: true, width: 390 }); try {
    await f.page.getByRole('button', { name: '取消运行', exact: true }).click();
    await f.page.getByLabel('取消原因', { exact: true }).fill(injected);
    await f.page.getByRole('button', { name: '永久取消此运行', exact: true }).click();
    const record = f.page.getByRole('region', { name: '取消记录', exact: true }); await record.waitFor();
    await record.getByText('完整取消原因', { exact: true }).click();
    expect(await record.textContent()).toContain(injected); expect(await record.locator('script').count()).toBe(0);
    expect(await f.page.evaluate(() => (window as Window & { cancelInjected?: boolean }).cancelInjected)).toBeUndefined();
    const peer = f.page.getByRole('article', { name: peerLabel, exact: true });
    expect(await peer.textContent()).toContain('运行已取消，候选答复未审核');
    expect(await peer.textContent()).toContain('候选答复保留为历史');
    const target = f.page.getByRole('article', { name: '子任务：已核对口径', exact: true });
    expect(await target.textContent()).toContain('主 Agent 已验收');
    expect(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await f.page.locator('.orchestration-workspace').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await f.page.locator('.orchestration-actions button').evaluateAll(nodes => nodes.every(node => node.getBoundingClientRect().height >= 44))).toBe(true);
    await f.page.reload(); await record.waitFor(); expect(f.posts).toHaveLength(1);
  } finally { await f.context.close(); }
});

it('clears a definitively rejected cancellation without claiming it succeeded or retrying automatically', async () => {
  const d = detail(); d.run.control.canCancel = true;
  const f = await open({ initial: [d], cancellation: true, post: async (post, route) => {
    if (!post.path.endsWith('/cancel')) return false;
    await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'RUN_ALREADY_SETTLED' }) }); return true;
  } }); try {
    await f.page.getByRole('button', { name: '取消运行', exact: true }).click();
    await f.page.getByLabel('取消原因', { exact: true }).fill('尝试取消时任务可能已完成。');
    await f.page.getByRole('button', { name: '永久取消此运行', exact: true }).click();
    await f.page.getByRole('alert').waitFor(); expect(await f.page.locator('.orchestration-pending').count()).toBe(0);
    expect(await f.page.getByRole('region', { name: '取消记录', exact: true }).count()).toBe(0);
    await f.page.reload(); await f.page.getByRole('heading', { name: d.run.objective, exact: true }).waitFor(); expect(f.posts).toHaveLength(1);
  } finally { await f.context.close(); }
});

it('prioritizes cancellation over a same-run pending resume after executor 503 without allowing offline submission', async () => {
  const d = detail(); d.run.control = { ...d.run.control, canResume: false, canCancel: true };
  const prior = { kind: 'resume', runId: A, body: { requestId: '44444444-4444-4444-8444-444444444444', mode: 'continuous' } };
  const f = await open({ initial: [d], cancellation: true, available: false, post: async (post, route) => {
    if (!post.path.endsWith('/resume')) return false;
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'EXECUTOR_UNAVAILABLE' }) }); return true;
  } }); try {
    await f.page.getByRole('heading', { name: d.run.objective, exact: true }).waitFor();
    await f.page.evaluate(intent => localStorage.setItem('butler:orchestration:pending', JSON.stringify(intent)), prior);
    await f.page.reload(); await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    await f.page.getByRole('button', { name: '重试同一次操作', exact: true }).click();
    await f.page.getByRole('alert').waitFor();
    await expect.poll(() => f.page.getByRole('button', { name: '取消运行', exact: true }).isEnabled()).toBe(true);
    expect(f.posts).toHaveLength(1); expect(f.posts[0].body).toEqual(prior.body);
    await f.page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, value: false }); window.dispatchEvent(new Event('offline')); });
    await expect.poll(() => f.page.getByRole('button', { name: '取消运行', exact: true }).isDisabled()).toBe(true);
    await f.page.clock.fastForward(20000); expect(f.posts).toHaveLength(1);
    await f.page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { configurable: true, value: true }); window.dispatchEvent(new Event('online')); });
    await expect.poll(() => f.page.getByRole('button', { name: '取消运行', exact: true }).isEnabled()).toBe(true);
    await f.page.getByRole('button', { name: '取消运行', exact: true }).click();
    expect(await f.page.getByRole('form', { name: '取消当前运行', exact: true }).textContent()).toContain('不再重放原执行请求');
    expect(await f.page.getByRole('form', { name: '取消当前运行', exact: true }).textContent()).not.toContain(prior.body.requestId);
    expect(await f.page.getByRole('form', { name: '取消当前运行', exact: true }).textContent()).toContain('当前待核对操作：连续执行。已保存原请求标识');
    await f.page.getByLabel('取消原因', { exact: true }).fill('执行器不可用，优先结束原运行。');
    await f.page.getByRole('button', { name: '永久取消此运行', exact: true }).click();
    await f.page.getByRole('region', { name: '取消记录', exact: true }).waitFor();
    expect(f.posts).toHaveLength(2); expect(f.posts[1].path).toBe(`/api/orchestration/runs/${A}/cancel`);
    expect(Object.keys(f.posts[1].body).sort()).toEqual(['reason', 'requestId']);
    expect(await f.page.evaluate(() => localStorage.getItem('butler:orchestration:pending'))).toBeNull();
    await f.page.reload(); await f.page.getByRole('region', { name: '取消记录', exact: true }).waitFor(); expect(f.posts).toHaveLength(2);
  } finally { await f.context.close(); }
});

it('retains the superseded resume identity and replays only a lost cancellation on its original run after reload', async () => {
  const d = detail(A, '优先取消的原运行'); d.run.control.canCancel = true;
  let lostCancel = false;
  const f = await open({ initial: [d, detail(B, '不受影响的其他运行')], cancellation: true, post: async (post, route) => {
    if (post.path.endsWith('/resume')) {
      const current = f.records.get(A)!;
      current.commands.push({ id: 'pending-real-main', role: 'main', taskId: null, taskRevision: null, attempt: null, status: 'unknown', errorCode: 'RPC_CLOSED', createdAt: 2000 });
      current.run.control = { ...current.run.control, phase: 'needs-recovery', settled: false, canResume: false, canReconcile: true };
      await route.abort('failed'); return true;
    }
    if (!post.path.endsWith('/cancel')) return false;
    const current = f.records.get(A)!; cancelFixture(current, String(post.body.reason));
    if (!lostCancel) { lostCancel = true; await route.abort('failed'); }
    else await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(current) });
    return true;
  } }); try {
    await f.page.getByRole('button', { name: '执行下一批', exact: true }).click();
    await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    const original = f.posts[0];
    await f.page.getByRole('button', { name: '取消运行', exact: true }).click();
    await f.page.getByLabel('取消原因', { exact: true }).fill('不再等待原执行，优先取消。');
    await f.page.getByRole('button', { name: '永久取消此运行', exact: true }).click();
    await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    await expect.poll(() => f.posts.length).toBe(2);
    const persisted = JSON.parse((await f.page.evaluate(() => localStorage.getItem('butler:orchestration:pending')))!);
    expect(persisted.kind).toBe('cancel');
    expect(persisted.supersedes).toEqual({ kind: 'resume', runId: A, requestId: original.body.requestId, mode: 'step' });
    expect(Object.keys(persisted.supersedes).sort()).toEqual(['kind', 'mode', 'requestId', 'runId']);
    expect(Object.keys(f.posts[1].body).sort()).toEqual(['reason', 'requestId']);
    expect(f.posts[1].body.requestId).not.toBe(original.body.requestId);
    await f.page.getByRole('button', { name: '查看协作任务：不受影响的其他运行', exact: true }).click();
    await f.page.reload(); await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    const banner = f.page.locator('.orchestration-pending');
    expect(await banner.textContent()).toContain('原目标：优先取消的原运行');
    expect(await banner.textContent()).not.toContain(String(original.body.requestId));
    expect(await banner.textContent()).toContain('此前待核对操作：执行下一批。已保存原请求标识');
    expect(await banner.textContent()).toContain('不会重放此前执行请求');
    await f.page.clock.fastForward(20000); expect(f.posts).toHaveLength(2);
    await f.page.getByRole('button', { name: '重试同一次操作', exact: true }).click();
    await expect.poll(() => banner.count()).toBe(0);
    expect(f.posts).toHaveLength(3); expect(f.posts[2].path).toBe(f.posts[1].path); expect(f.posts[2].body).toEqual(f.posts[1].body);
    expect(f.posts.filter(post => post.path.endsWith('/resume'))).toHaveLength(1);
    expect(f.records.get(A)!.commands).toHaveLength(1); expect(f.records.get(B)!.run.cancellation).toBeUndefined();
    expect(await f.page.getByRole('heading', { name: '不受影响的其他运行', exact: true }).count()).toBe(1);
  } finally { await f.context.close(); }
});

it.each(['other-run', 'create'] as const)('does not bypass a pending %s operation to cancel the selected run', async mode => {
  const first = detail(A, '原运行甲'), second = detail(B, '另一运行乙'); first.run.control.canCancel = true; second.run.control.canCancel = true;
  const prior = mode === 'create' ? { kind: 'create', runId: null, body: { requestId: '55555555-5555-4555-8555-555555555555', objective: '创建结果未知', parallelWorkers: 2 } }
    : { kind: 'resume', runId: A, body: { requestId: '55555555-5555-4555-8555-555555555555', mode: 'continuous' } };
  const f = await open({ initial: [first, second], cancellation: true }); try {
    await f.page.getByRole('heading', { name: first.run.objective, exact: true }).waitFor();
    await f.page.evaluate(intent => localStorage.setItem('butler:orchestration:pending', JSON.stringify(intent)), prior);
    await f.page.getByRole('button', { name: '查看协作任务：另一运行乙', exact: true }).click();
    await f.page.reload(); await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    expect(await f.page.getByRole('button', { name: '取消运行', exact: true }).isDisabled()).toBe(true);
    expect(await f.page.getByLabel('取消原因', { exact: true }).count()).toBe(0);
    await f.page.getByRole('button', { name: '查看协作任务：原运行甲', exact: true }).click();
    await f.page.getByRole('heading', { name: first.run.objective, exact: true }).waitFor();
    expect(await f.page.getByRole('button', { name: '取消运行', exact: true }).isEnabled()).toBe(mode === 'other-run');
    expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});

it('restores the exact pending resume when its priority cancellation is definitively rejected', async () => {
  const d = detail(); d.run.control.canCancel = true; let firstResume = true;
  const f = await open({ initial: [d], cancellation: true, post: async (post, route) => {
    if (post.path.endsWith('/resume') && firstResume) { firstResume = false; await route.abort('failed'); return true; }
    if (!post.path.endsWith('/cancel')) return false;
    await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'RUN_ALREADY_SETTLED' }) }); return true;
  } }); try {
    await f.page.getByRole('button', { name: '执行下一批', exact: true }).click();
    await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor(); const original = f.posts[0];
    await f.page.getByRole('button', { name: '取消运行', exact: true }).click();
    await f.page.getByLabel('取消原因', { exact: true }).fill('尝试优先取消，明确拒绝时保留原请求。');
    await f.page.getByRole('button', { name: '永久取消此运行', exact: true }).click();
    await f.page.getByText('取消请求未被接受，原执行请求仍保留待核对；不会自动重放。', { exact: true }).waitFor();
    expect(await f.page.getByRole('region', { name: '取消记录', exact: true }).count()).toBe(0);
    expect(JSON.parse((await f.page.evaluate(() => localStorage.getItem('butler:orchestration:pending')))!)).toEqual({ kind: 'resume', runId: A, body: original.body });
    await f.page.reload(); await f.page.getByText('上次操作结果待核对', { exact: true }).waitFor();
    expect(await f.page.locator('.orchestration-pending').textContent()).toContain('原操作：执行下一批');
    await f.page.clock.fastForward(20000); expect(f.posts).toHaveLength(2);
    await f.page.getByRole('button', { name: '重试同一次操作', exact: true }).click();
    await expect.poll(() => f.page.locator('.orchestration-pending').count()).toBe(0);
    expect(f.posts).toHaveLength(3); expect(f.posts[2].body).toEqual(original.body); expect(f.posts[2].path).toBe(original.path);
  } finally { await f.context.close(); }
});

async function revealUsage(page:Page){const summary=page.getByText('用量与运行详情',{exact:true});if(await summary.locator('..').getAttribute('open')===null)await summary.click();}
function measuredFixture(): OrchestrationDetail {
  const d = recoveryFixture('unknown');
  const original = { ...d.commands[0], status: 'failed' as const, recovery: { ...d.commands[0].recovery!, kind: 'retry_queued' as const, retryable: false, supersededBy: replacementCommandId } };
  d.commands = [
    { id: 'metered-main', role: 'main', taskId: null, attempt: null, taskRevision: null, status: 'completed', errorCode: null, createdAt: 1000 },
    original,
    { ...original, id: replacementCommandId, attempt: 2, status: 'completed', errorCode: null, recovery: { ...original.recovery, kind: 'none', retryOf: original.id, supersededBy: null } },
    { ...d.commands[1], id: 'metered-consultation', kind: 'consultation', consultationId: 'consultation-meter', consultationAttempt: 2, status: 'unknown' },
    { ...original, id: 'metered-unknown', status: 'unknown', recovery: { ...original.recovery, kind: 'unknown', supersededBy: null } },
    { ...original, id: 'metered-queued', status: 'queued', recovery: undefined },
  ];
  d.measurements = {
    version: 1,
    counts: { commands: 6, main: 1, worker: 4, consultation: 1, retries: 1, knownTurns: 4, uncertainSubmissions: 1, neverSubmitted: 1 },
    usage: { tokens: { inputTokens: 230, cachedInputTokens: 35, outputTokens: 25, reasoningOutputTokens: 5, totalTokens: 255 }, responseCount: 4,
      coverage: { observed: 3, unavailable: 1, pending: 1, notStarted: 1 } },
    commands: d.commands.map((command, i) => ({ commandId: command.id, submittedAt: i === 5 ? null : 1000, recordedFinishedAt: i < 3 ? 63000 : null,
      ledgerElapsedMs: i < 3 ? 62000 : null, usageStatus: i < 3 ? 'observed' : i === 3 ? 'pending' : i === 4 ? 'unavailable' : 'not_started',
      reasonCode: i === 4 ? 'SOURCE_UNAVAILABLE' : null, tokens: i < 3 ? { inputTokens: [100, 50, 80][i], cachedInputTokens: [20, 5, 10][i], outputTokens: [10, 5, 10][i], reasoningOutputTokens: [2, 1, 2][i], totalTokens: [110, 55, 90][i] } : null,
      responseCount: i < 3 ? [2, 1, 1][i] : 0, sourceVersion: i < 3 ? 'codex-fixture-1' : null, lastReadAt: i < 3 || i === 4 ? 64000 : null })),
  };
  return d;
}

it('shows Gateway cancellation/recovery limits and keeps local bindings separate from native turns',async()=>{
 const d=measuredFixture();d.run.gateway={version:1,mainProvider:'codex-owned',workerProvider:'deepseek-chat',workerModel:'deepseek-flash',workerCancellation:'transport-abort-only',workerRemoteHistory:false,workerUnknownRecovery:'local-receipt-only',workerTools:false};
 d.measurements!.counts.knownTurns=1;d.measurements!.counts.localRequestBindings=3;
 const worker=d.measurements!.commands[1];worker.providerId='deepseek-chat';worker.bindingKind='local-request';worker.usageSource='deepseek-chat-response-v1';
 const f=await open({initial:[d],measurements:true});try{
  const bounds=f.page.getByRole('region',{name:'执行器能力边界',exact:true});await bounds.waitFor();expect(await bounds.innerText()).toContain('不能确认服务端已停止');expect(await bounds.innerText()).toContain('不会自动重放请求');
  await revealUsage(f.page);const panel=f.page.getByRole('region',{name:'执行与用量记录',exact:true}),counts=panel.locator('[aria-label="执行数量"]');
  for(const [label,value] of [['已关联远端轮次','1'],['已关联本地请求','3']])expect(await counts.locator('div').filter({has:f.page.getByText(label,{exact:true})}).locator('dd').innerText()).toBe(value);
  await panel.locator('summary').nth(1).click();const text=await panel.locator('details[open]').innerText();expect(text).toContain('deepseek-chat');expect(text).toContain('deepseek-chat-response-v1');expect(text).toContain('本地');expect(f.posts).toEqual([]);
 }finally{await f.context.close();}
});

it('shows read-only recorded usage and separate execution categories without adding token subsets', async () => {
  const f = await open({ initial: [measuredFixture()], measurements: true }); try {
    await revealUsage(f.page);const panel = f.page.getByRole('region', { name: '执行与用量记录', exact: true }); await panel.waitFor();
    const counts = panel.locator('[aria-label="执行数量"]');
    for (const [label, value] of [['执行记录', '6'], ['主 Agent', '1'], ['任务 worker', '4'], ['Peer 咨询', '1'], ['其中重试执行', '1'], ['已关联远端轮次', '4'], ['提交与否未确认', '1'], ['尚未提交', '1']]) {
      expect(await counts.locator('div').filter({ has: f.page.getByText(label, { exact: true }) }).locator('dd').innerText()).toBe(value);
    }
    const usage = panel.locator('[aria-label="已记录用量"]');
    expect(await usage.locator('div').filter({ has: f.page.getByText('已记录 token', { exact: true }) }).locator('dd').innerText()).toBe('255');
    expect(await usage.innerText()).toContain('缓存输入（输入子集）'); expect(await usage.innerText()).toContain('推理输出（输出子集）');
    expect(await usage.innerText()).toContain('3 条执行已有记录，1 条暂未取得，1 条待记录，1 条尚未提交');
    expect(await usage.innerText()).toContain('不是完整用量或实际账单');
    expect(await panel.getByRole('button').count()).toBe(0); expect(f.posts).toEqual([]);
    await panel.locator('summary').filter({ hasText: '主 Agent · 第 1 条执行' }).click();
    expect(await panel.locator('details[open]').innerText()).toContain('1 分 2 秒');
    expect(await panel.innerText()).toContain('包含等待与恢复时间，不是模型执行延迟');
    await panel.locator('summary').filter({ hasText: '第 2 次执行' }).click();
    expect(await panel.locator('details[open]').last().innerText()).toContain('重试执行');
    await panel.locator('summary').filter({ hasText: 'Peer 咨询' }).click();
    const peer = panel.locator('details[open]').last();
    expect(await peer.innerText()).toContain('第 2 次咨询执行'); expect(await peer.innerText()).toContain('执行结果未确认');
    expect(await peer.innerText()).toContain('暂无可计算跨度'); expect(await peer.innerText()).toContain('用量未知');
    expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});

it.each([false, true])('distinguishes missing usage from a genuine recorded zero (zero=%s)', async zero => {
  const d = directCompleted();
  const tokens = zero ? { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 } : null;
  d.measurements = { version: 1, counts: { commands: 1, main: 1, worker: 0, consultation: 0, retries: 0, knownTurns: 1, uncertainSubmissions: 0, neverSubmitted: 0 },
    usage: { tokens, responseCount: zero ? 1 : 0, coverage: { observed: zero ? 1 : 0, unavailable: zero ? 0 : 1, pending: 0, notStarted: 0 } },
    commands: [{ commandId: d.commands[0].id, submittedAt: 1000, recordedFinishedAt: 1000, ledgerElapsedMs: 0,
      usageStatus: zero ? 'observed' : 'unavailable', reasonCode: zero ? null : 'SOURCE_UNAVAILABLE', tokens, responseCount: zero ? 1 : 0, sourceVersion: zero ? 'codex-fixture-1' : null, lastReadAt: 2000 }] };
  const f = await open({ initial: [d], measurements: true }); try {
    await revealUsage(f.page);const panel = f.page.getByRole('region', { name: '执行与用量记录', exact: true }); await panel.waitFor();
    const usage = panel.locator('[aria-label="已记录用量"]');
    if (zero) {
      expect(await usage.getByText('尚无可用的 token 记录，不能按 0 计算。', { exact: true }).count()).toBe(0);
      expect(await usage.locator('div').filter({ has: f.page.getByText('已记录 token', { exact: true }) }).locator('dd').innerText()).toBe('0');
      expect(await usage.innerText()).toContain('1 条执行已有记录');
    } else {
      expect(await usage.innerText()).toContain('尚无可用的 token 记录，不能按 0 计算。');
      expect(await usage.getByText('已记录 token', { exact: true }).count()).toBe(0);
    }
    await panel.locator('summary').click(); expect(await panel.innerText()).toContain('0 毫秒'); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});

it.each([false, true])('explains absent measurement data without inventing zeros (capability=%s)', async supported => {
  const f = await open({ initial: [directCompleted()], measurements: supported }); try {
    await revealUsage(f.page);const panel = f.page.getByRole('region', { name: '执行与用量记录', exact: true }); await panel.waitFor();
    expect(await panel.innerText()).toContain(supported ? '当前记录尚未提供计量数据，不能按零用量计算。' : '当前主机尚未提供执行计量，无法判断 token 用量。');
    expect(await panel.locator('dd').count()).toBe(0); expect(await panel.getByRole('button').count()).toBe(0);
    expect(await f.page.getByRole('button', { name: '验收通过', exact: true }).count()).toBe(1); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});

it('retains partial usage through unavailable reads and refreshes or reloads without a measurement mutation', async () => {
  const d = measuredFixture(); d.measurements!.commands[0].reasonCode = 'SOURCE_UNAVAILABLE';
  const f = await open({ initial: [d], measurements: true }); try {
    await revealUsage(f.page);const panel = f.page.getByRole('region', { name: '执行与用量记录', exact: true }); await panel.waitFor();
    await panel.locator('summary').first().click();
    expect(await panel.locator('details[open]').innerText()).toContain('保留已有记录；最近读取未取得更多用量');
    expect(await panel.locator('details[open]').innerText()).toContain('110');
    const frozen = JSON.stringify(f.records.get(A)!.measurements);
    await f.page.getByRole('button', { name: '刷新协作记录', exact: true }).click();
    await expect.poll(() => f.reads.filter(path => path.endsWith(`/runs/${A}`)).length).toBeGreaterThan(1);
    await f.page.reload(); await revealUsage(f.page);await panel.waitFor();
    expect(JSON.stringify(f.records.get(A)!.measurements)).toBe(frozen); expect(f.posts).toEqual([]);
    expect(f.reads.every(path => path === '/api/orchestration/code/capabilities' || path === '/api/orchestration/capabilities' || path === '/api/orchestration/runs' || path === `/api/orchestration/runs/${A}`)).toBe(true);
  } finally { await f.context.close(); }
});

it('keeps cancelled usage history readable and inert on mobile with untrusted source text', async () => {
  const d = measuredFixture(); cancelFixture(d);
  const injected = '<img src=x onerror="window.meteringInjected=true">' + '长版本'.repeat(140);
  d.measurements!.commands[0].sourceVersion = injected;
  const f = await open({ initial: [d], measurements: true, cancellation: true, width: 390 }); try {
    await revealUsage(f.page);const panel = f.page.getByRole('region', { name: '执行与用量记录', exact: true }); await panel.waitFor();
    await panel.locator('summary').first().click();
    expect(await panel.locator('details[open]').innerText()).toContain(injected);
    expect(await panel.locator('img').count()).toBe(0); expect(await f.page.evaluate(() => (window as unknown as Record<string, unknown>).meteringInjected)).toBeUndefined();
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    expect(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    expect(await f.page.getByRole('button', { name: '连续执行', exact: true }).isDisabled()).toBe(true);
    expect(await f.page.getByRole('button', { name: '准备重试', exact: true }).count()).toBe(0);
    expect(await panel.getByRole('button').count()).toBe(0); expect(f.posts).toEqual([]);
  } finally { await f.context.close(); }
});
it('shows controlled-code Gateway host mediation without claiming native Worker tools',async()=>{
 const d=measuredFixture();d.run.gateway={version:2,mainProvider:'codex-owned',workerProvider:'deepseek-code',workerModel:'deepseek-flash',workerCancellation:'transport-abort-only',workerRemoteHistory:false,workerUnknownRecovery:'local-receipt-only',workerTools:'host-code-proposal'};
 d.measurements!.commands[1].providerId='deepseek-code';d.measurements!.commands[1].bindingKind='local-request';
 const f=await open({initial:[d],measurements:true});try{const bounds=f.page.getByRole('region',{name:'执行器能力边界',exact:true});await bounds.waitFor();expect(await bounds.innerText()).toContain('宿主按合同在隔离工作区写入、测试和发布');expect(await bounds.innerText()).toContain('没有原生文件、shell 或网络工具权限');expect(await bounds.innerText()).not.toContain('Worker 仅处理文本');expect(await f.page.locator('[aria-label="当前协作任务"]').innerText()).toContain('执行尚未启动的宿主测试');await revealUsage(f.page);const panel=f.page.getByRole('region',{name:'执行与用量记录',exact:true});await panel.locator('summary').nth(1).click();expect(await panel.locator('details[open]').innerText()).toContain('DeepSeek 受控代码');expect(f.posts).toEqual([]);}finally{await f.context.close();}
});

it('offers paired phone create, execution, and stop controls in a mobile viewport',async()=>{
 const f=await open({remote:true,width:390,cancellation:true});try{
  await f.page.getByLabel('协作目标',{exact:true}).fill('Mobile bounded task');await f.page.getByRole('button',{name:'创建协作任务',exact:true}).click();
  await expect.poll(()=>f.posts.length).toBe(1);await f.page.getByRole('button',{name:'执行下一批',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(2);
  await f.page.getByRole('button',{name:'取消运行',exact:true}).click();await f.page.getByLabel('取消原因',{exact:true}).fill('Stop on phone');await f.page.getByRole('button',{name:'永久取消此运行',exact:true}).click();await expect.poll(()=>f.posts.length).toBe(3);
  expect(f.posts[2].path).toBe(`/api/orchestration/runs/${A}/cancel`);expect(f.posts.every(p=>p.token==='orchestration-fixture-csrf')).toBe(true);
  expect(await f.page.getByRole('button',{name:'核对执行状态',exact:true}).count()).toBe(0);
 }finally{await f.context.close();}
});

it('switches task type without submitting or losing the text draft',async()=>{
 const f=await open();try{
  await f.page.getByLabel('协作目标',{exact:true}).fill('保留这段尚未提交的目标');
  await f.page.getByRole('button',{name:'代码任务',exact:true}).click();
  expect(await f.page.getByLabel('协作目标',{exact:true}).isVisible()).toBe(false);
  await f.page.getByRole('button',{name:'文字任务',exact:true}).click();
  expect(await f.page.getByLabel('协作目标',{exact:true}).inputValue()).toBe('保留这段尚未提交的目标');
  expect(f.posts).toHaveLength(0);
 }finally{await f.context.close();}
});
