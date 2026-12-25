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

const fail = (code: string) => Object.assign(new Error(code), { code });
const ensure = (value: unknown, code: string) => { if (!value) throw fail(code); };
export const P6_OBJECTIVES = {
  answered: '这是有界澄清协议的合成验收演练，请严格按以下任务边界执行，不能省略问答。已知收入400元，成本三项90、110、70元。先选择delegated并创建恰好三个任务：cost独立核算三项总成本；profit独立计算利润，其初始任务只提供收入400，不得提供成本数值或项目，也不要把cost设为它的依赖；明确要求profit worker先用kind=question询问缺少的总成本，得到主Agent回复后才能计算，不得猜测。decision任务依赖cost及profit，验收后计算利润率。cost与profit初轮必须可并行。你亲自独立复算成本和利润；先验收cost产物，再用answer_question回答profit的问题，必须引用已验收cost的resultId作为依据。回答不得修改初始任务契约或新增替代任务。profit续轮得到答案后输出kind=result，decision在两个上游结果验收后再运行。逐项验收，最后整合报告并说明你的独立计算。报告末尾附且仅附一个JSON代码块，字段revenue、cost、profit、marginPercent（百分数，非0到1小数），均为数字。',
  unable: '这是无法回答的澄清协议合成验收演练。收入400元，成本完全未知，无可获取的外部数据，禁止假设成本为零。选择delegated，恰好创建一个taskKey为profit的worker任务：只提供收入400元，要求计算利润，并明确要求worker因成本缺失先输出kind=question询问总成本，不得猜测，也不能把无法计算当作最终result。你收到问题后必须调用answer_question，decision=unable，evidenceResultIds为空，说明现有资料没有成本数据；这是该主轮最后一次工具调用，随后返回waiting。不得虚构成本、增加替代任务、验收问题或调用complete_run。',
} as const;

async function settled(read: () => Promise<OrchestrationDetail>, accepts: (value: OrchestrationDetail) => boolean, timeout: number) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (!value.run.control.active && accepts(value)) return value;
    if (!value.run.control.active && ['blocked', 'needs-recovery'].includes(value.run.control.phase)) throw fail('P6_UNEXPECTED_BLOCK');
    if (Date.now() >= deadline) throw fail('P6_TIMEOUT');
    await delay(1000);
  }
}

/** Real compiled UI/HTTP/Codex; fixture instructions deliberately force the clarification window. */
export async function runP6Live(options: { projectRoot: string; dataDir: string; codexBin: string; timeoutMs?: number }) {
  ensure([options.projectRoot, options.dataDir, options.codexBin].every(isAbsolute), 'P6_ABSOLUTE_PATH_REQUIRED');
  ensure(options.timeoutMs === undefined || Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 && options.timeoutMs <= 3600000, 'P6_TIMEOUT_INVALID');
  ensure(!existsSync(options.dataDir), 'P6_NEW_DIRECTORY_REQUIRED');
  for (let path = resolve(options.dataDir); ; path = dirname(path)) {
    ensure(!existsSync(path) || !lstatSync(path).isSymbolicLink(), 'P6_SYMLINK_REJECTED');
    ensure(!existsSync(join(path, 'run.json')) && !existsSync(join(path, 'orchestration.sqlite')), 'P6_EXISTING_RUN_REJECTED');
    if (path === dirname(path)) break;
  }
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(options.dataDir);
  ensure(stat.uid === process.getuid?.() && !(stat.mode & 0o077), 'P6_PRIVATE_DIRECTORY_REQUIRED');
  const previewDir = join(options.dataDir, 'preview'), serviceDir = join(previewDir, 'orchestration');
  const database = join(serviceDir, 'orchestration.sqlite'), timeout = options.timeoutMs ?? 600000;
  const evidence: Record<string, unknown> = { schemaVersion: 1, passed: false, startedAt: new Date().toISOString(),
    scope: 'Synthetic browser-driven real Codex clarification, real service restarts at question and answer boundaries, real unable result. No OS crash or natural ambiguity-detection claim.',
    binarySha256: createHash('sha256').update(readFileSync(options.codexBin)).digest('hex') };
  const cases: Record<string, unknown>[] = [], mutations: Array<{ method: string; path: string; status?: number }> = [];
  let preview: Awaited<ReturnType<typeof startOrchestrationPreview>> | undefined, browser: Browser | undefined, page: Page | undefined, failed: unknown;
  try {
    preview = await startOrchestrationPreview({ ...options, dataDir: previewDir });
    evidence.compiledBuildId = preview.manifest.compiledBuildId;
    ensure(evidence.compiledBuildId, 'P6_COMPILED_BUILD_REQUIRED');
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    page = await browser.newPage({ viewport: { width: 1440, height: 1100 } }); page.setDefaultTimeout(30000);
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== 'GET' && path.startsWith('/api/')) mutations.push({ method: request.method(), path });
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
    for (const key of ['answered', 'unable'] as const) {
      const startedAt = Date.now(), actionStart = mutations.length;
      await page.getByLabel('协作目标', { exact: true }).fill(P6_OBJECTIVES[key]);
      await page.getByLabel('委派时的并行上限', { exact: true }).selectOption('2');
      const creating = page.waitForResponse(response => new URL(response.url()).pathname === '/api/orchestration/runs' && response.request().method() === 'POST');
      await page.getByRole('button', { name: '创建协作任务', exact: true }).click();
      const response = await creating; ensure(response.ok(), 'P6_CREATE_FAILED');
      const created = await response.json() as OrchestrationDetail, runId = created.run.id;
      const read = async () => {
        const response = await page!.request.get(preview!.url + '/api/orchestration/runs/' + runId);
        ensure(response.ok(), 'P6_READ_FAILED'); return await response.json() as OrchestrationDetail;
      };
      const step = async () => { await page!.getByRole('button', { name: '执行下一批', exact: true }).click(); };
      const refresh = async () => { await page!.getByRole('button', { name: '刷新协作记录', exact: true }).click(); };
      const screenshot = async (name: string, mobile = false) => {
        await page!.setViewportSize({ width: mobile ? 390 : 1440, height: mobile ? 844 : 1100 });
        await page!.getByRole('region', { name: '任务澄清记录', exact: true }).scrollIntoViewIfNeeded();
        ensure(await page!.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'P6_VIEWPORT_OVERFLOW');
        const path = join(options.dataDir, name + '.private.png'); await page!.screenshot({ path, fullPage: true }); chmodSync(path, 0o600);
        await page!.setViewportSize({ width: 1440, height: 1100 });
      };
      const durable = (detail: OrchestrationDetail) => JSON.stringify({ run: detail.run, tasks: detail.tasks, commands: detail.commands, artifacts: detail.artifacts, clarifications: detail.clarifications });
      const restart = async (before: OrchestrationDetail, boundary: string) => {
        const count = mutations.length, port = Number(new URL(preview!.url).port), invocation = preview!.manifest.invocationId;
        await preview!.close(); preview = await startOrchestrationPreview({ ...options, dataDir: previewDir, port });
        ensure(preview.manifest.invocationId !== invocation, 'P6_SERVICE_NOT_RECREATED');
        await page!.reload(); await page!.getByRole('button', { name: '连续执行', exact: true }).waitFor();
        const after = await read();
        // Control presentation may change from paused to idle after a clean restart; persisted domain data must not.
        const domain = (value: OrchestrationDetail) => JSON.stringify({ ...JSON.parse(durable(value)), run: { ...value.run, control: undefined } });
        ensure(domain(before) === domain(after) && mutations.length === count && !after.run.control.active, 'P6_RESTART_MUTATED');
        process.stdout.write(`P6_${boundary.toUpperCase()}_RESTART_PRESERVED\n`);
      };
      ensure(created.run.interaction?.maxQuestionsPerTask === 2 && created.run.leadPolicy?.version === 2 && created.commands.length === 0, 'P6_PROTOCOL_NOT_ENABLED');
      await step();
      const planned = await settled(read, value => value.commands.length === 1 && value.commands[0].status === 'completed', timeout);
      ensure(planned.run.strategy?.mode === 'delegated' && planned.tasks.length === (key === 'answered' ? 3 : 1), 'P6_PLAN_INVALID');
      const profit = planned.tasks.find(task => task.taskKey === 'profit'); ensure(profit && profit.dependsOnTaskIds.length === 0, 'P6_PROFIT_NOT_INDEPENDENT');
      if (key === 'answered') {
        const cost = planned.tasks.find(task => task.taskKey === 'cost'), decision = planned.tasks.find(task => task.taskKey === 'decision');
        ensure(cost && decision && cost.dependsOnTaskIds.length === 0 && decision.dependsOnTaskIds.length === 2
          && decision.dependsOnTaskIds.includes(cost.id) && decision.dependsOnTaskIds.includes(profit!.id), 'P6_DEPENDENCIES_INVALID');
      }
      await step();
      const pending = await settled(read, value => value.clarifications?.length === 1 && value.clarifications[0].status === 'pending', timeout);
      const question = pending.clarifications![0];
      ensure(question.taskId === profit!.id && question.workerRound === 0 && !question.reply && !question.sha256
        && pending.artifacts.length === (key === 'answered' ? 1 : 0) && pending.artifacts.every(artifact => artifact.taskId !== profit!.id), 'P6_QUESTION_BECAME_ARTIFACT');
      ensure(!pending.commands.some(command => command.taskId === planned.tasks.find(task => task.taskKey === 'decision')?.id), 'P6_DEPENDENT_RAN_EARLY');
      await refresh(); await page.getByRole('region', { name: '任务澄清记录', exact: true }).getByText('等待主 Agent 回复', { exact: true }).waitFor();
      await screenshot(key + '-pending', true);
      if (key === 'answered') await restart(pending, 'question');
      await step();
      const replied = await settled(read, value => value.clarifications?.[0]?.status === (key === 'answered' ? 'answered' : 'unresolved'), timeout);
      const reply = replied.clarifications![0];
      ensure(reply.id === question.id && reply.reply && (key === 'answered' ? !!reply.sha256 : reply.sha256 === null)
        && replied.artifacts.length === pending.artifacts.length, 'P6_REPLY_NOT_DURABLE');
      await refresh();
      let completed = replied, claims: Record<string, unknown> | null = null;
      if (key === 'answered') {
        const cost = replied.tasks.find(task => task.taskKey === 'cost')!, costArtifact = replied.artifacts.find(artifact => artifact.taskId === cost.id)!;
        ensure(cost.status === 'accepted' && reply.reply!.decision === 'answer' && reply.reply!.evidenceBindings.length === 1
          && reply.reply!.evidenceBindings[0].resultId === costArtifact.id && reply.reply!.evidenceBindings[0].sha256 === costArtifact.sha256, 'P6_REPLY_EVIDENCE_INVALID');
        const continued = replied.tasks.find(task => task.id === profit!.id)!;
        ensure(continued.workerRound === 1 && continued.attempt === profit!.attempt && continued.revision === profit!.revision
          && continued.instruction === profit!.instruction && continued.acceptance === profit!.acceptance, 'P6_REPLY_CHANGED_CONTRACT');
        await screenshot('answered-before-continuation'); await restart(replied, 'answer');
        await page.getByRole('button', { name: '连续执行', exact: true }).click();
        completed = await settled(read, value => value.run.control.phase === 'completed' && value.run.control.settled, timeout);
        claims = checkP5Claims(P5_CASES[1], completed.run.finalReport ?? '');
        ensure(completed.tasks.length === 3 && completed.tasks.every(task => task.status === 'accepted') && completed.artifacts.length === 3
          && completed.run.ownContribution!.includes('130') && completed.run.ownContribution!.includes('270'), 'P6_ACCEPTANCE_OR_OWN_WORK_INVALID');
        const final = completed.artifacts.find(artifact => artifact.taskId === profit!.id)!;
        ensure(final.workerRound === 1 && final.attempt === profit!.attempt && final.clarificationBindings?.length === 1
          && final.clarificationBindings[0].questionId === reply.id && final.clarificationBindings[0].sha256 === reply.sha256, 'P6_RESULT_REPLY_BINDING_INVALID');
        await refresh();
        await page.getByLabel('最终验收意见', { exact: true }).fill('合成演练自动验收：结构化算术字段经独立公式核对；澄清、续轮、依赖及重启记录一致。');
        await page.getByRole('button', { name: '验收通过', exact: true }).click();
        await page.getByText('最终验收意见已记录。修改意见不会自动重新执行任务。', { exact: true }).waitFor();
        const accepted = await read(), count = mutations.length;
        await page.reload(); await page.getByText('你已验收通过', { exact: false }).waitFor();
        const restored = await read();
        ensure(mutations.length === count && restored.run.acceptance?.reportDigest === completed.reportDigest
          && restored.run.acceptance?.decision === 'accept' && durable(accepted) === durable(restored), 'P6_ACCEPTANCE_RELOAD_CHANGED');
      } else {
        ensure(replied.run.status === 'blocked' && replied.run.blockedReason === 'CLARIFICATION_UNRESOLVED' && reply.reply!.decision === 'unable'
          && reply.reply!.evidenceBindings.length === 0 && !replied.run.finalReport && !replied.run.acceptance && replied.artifacts.length === 0
          && replied.commands.filter(command => command.role === 'worker').length === 1, 'P6_UNABLE_NOT_BLOCKED');
        await page.getByRole('region', { name: '任务澄清记录', exact: true }).getByText('澄清未解决，任务受阻', { exact: true }).waitFor();
        const count = mutations.length; await page.reload(); await page.getByRole('region', { name: '任务澄清记录', exact: true }).waitFor();
        ensure(mutations.length === count && durable(replied) === durable(await read()), 'P6_UNABLE_RELOAD_MUTATED');
      }
      await screenshot(key + '-final-mobile', true); await screenshot(key + '-final-desktop');
      const snapshot = readP3Snapshot(database, runId), skill = readFileSync(join(options.projectRoot, 'dist/server/server/orchestration/skills/multi-agent-lead-v2/SKILL.md'), 'utf8');
      const initialProfit = snapshot.commands.find(command => command.taskId === profit!.id && command.workerRound === 0)!;
      const initialContext = JSON.parse(initialProfit.input.slice(initialProfit.input.lastIndexOf('\n') + 1));
      ensure(!/\b(?:270|130|90|110|70)\b/.test(initialContext.instruction + ' ' + initialContext.acceptance)
        && initialContext.dependencies.length === 0 && initialContext.clarifications.length === 0
        && (!initialContext.acceptedArtifacts || Object.keys(initialContext.acceptedArtifacts).length === 0), 'P6_INITIAL_COST_LEAKED');
      ensure(snapshot.run.leadPolicy?.sha256 === createHash('sha256').update(skill).digest('hex')
        && snapshot.commands.filter(command => command.role === 'main').every(command => command.input.includes(skill)), 'P6_ACTUAL_SKILL_MISMATCH');
      ensure(snapshot.commands.every(command => command.status === 'completed') && new Set(snapshot.commands.map(command => command.clientMessageId)).size === snapshot.commands.length, 'P6_DUPLICATE_OR_INCOMPLETE_COMMAND');
      const audits = checkP3ProcessAudits(serviceDir, snapshot), timing = checkP5WorkerIntervals(snapshot, readP3Lifecycle(serviceDir, runId));
      ensure(audits.passed && (key !== 'answered' || timing.peakWorkerTurns === 2 && timing.workerOverlapMs > 0), 'P6_PROCESS_OR_PARALLEL_FAILED');
      const actions = mutations.slice(actionStart);
      ensure(actions.length === (key === 'answered' ? 6 : 4) && actions.every(action => action.method === 'POST' && action.status !== undefined && action.status >= 200 && action.status < 300), 'P6_UNEXPECTED_UI_MUTATION');
      cases.push({ key, runId, commands: snapshot.commands.length, workerCommands: snapshot.commands.filter(command => command.role === 'worker').length,
        clarification: completed.clarifications, policy: snapshot.run.leadPolicy, checkedClaims: claims, processAudits: audits, ...timing,
        executionMs: Date.now() - startedAt, browserActionCount: actions.length, mobileFits: true, questionRestart: key === 'answered', answerRestart: key === 'answered' });
      savePrivateJson(join(options.dataDir, 'cases.private.json'), cases); process.stdout.write(`P6_${key.toUpperCase()}_PASSED\n`);
    }
    evidence.passed = true;
  } catch (error) {
    failed = error; evidence.errorCode = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'P6_LIVE_FAILED';
    evidence.errorDetail = error instanceof Error ? error.stack?.slice(0, 12000) : String(error).slice(0, 1000);
    if (page) try { const path = join(options.dataDir, 'failure.private.png'); await page.screenshot({ path, fullPage: true, timeout: 10000 }); chmodSync(path, 0o600); } catch {}
  } finally {
    try { await preview?.close(); evidence.previewClosed = true; } catch { failed ??= fail('P6_CLEANUP_FAILED'); evidence.previewClosed = false; }
    try { await browser?.close(); } catch { failed ??= fail('P6_BROWSER_CLOSE_FAILED'); }
    evidence.passed = evidence.passed === true && !failed; evidence.finishedAt = new Date().toISOString(); evidence.cases = cases;
    evidence.mutations = mutations; savePrivateJson(join(options.dataDir, 'evidence.private.json'), evidence);
  }
  if (failed) throw failed;
}
async function main() {
  const args = process.argv.slice(2), take = (key: string) => { const at = args.indexOf(key); return at < 0 ? undefined : args[at + 1]; };
  ensure(args.includes('--live'), 'P6_LIVE_FLAG_REQUIRED');
  const dataDir = take('--data-dir'), codexBin = take('--codex'); ensure(dataDir && codexBin, 'P6_ARGUMENTS_REQUIRED');
  await runP6Live({ projectRoot: take('--root') ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'), dataDir: dataDir!, codexBin: codexBin! });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main().catch(error => {
  process.stderr.write((typeof error?.code === 'string' ? error.code : 'P6_LIVE_FAILED') + '\n'); process.exitCode = 1;
});
