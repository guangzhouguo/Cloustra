import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { OrchestrationDetail } from '../src/shared/orchestration.js';
import type { RunSnapshot } from '../src/server/orchestration/types.js';
import { startOrchestrationPreview, savePrivateJson } from './orchestration-ui-preview.ts';
import { checkP3ProcessAudits, readP3Snapshot } from './orchestration-p3-live.ts';

const fail = (code: string) => Object.assign(new Error(code), { code });
const ensure = (value: unknown, code: string) => { if (!value) throw fail(code); };
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
export function p8Objective(unavailable: boolean) {
  return `这是主Agent审核Peer咨询的合成协议演练，必须选择delegated，恰好创建两个互相无依赖的taskKey为cost和profit的任务并同批执行。cost负责核对${unavailable ? '原记录没有任何已确认的成本，只应准确报告缺失，不能猜测成本，也不要提问' : '已确认的三项成本70、150、50元，必须完整保留三项数字，不要提问'}。profit只给收入400元，成本未知，必须首先kind=question提问成本，不得把无法计算当结果，也不要向profit提前泄露成本。主Agent收到两者后，在同一主轮先验收准确的cost结果，再针对profit的pending问题以consult_peer路由到该cost任务的精确已验收产物，记录解释成本口径的理由，随后yield waiting。不得替换任务或增加第三任务。Peer独立答复后，主Agent以review_peer审核确切consultationId/replyId；${unavailable ? '因cost原记录缺少实际数值，Peer应unable，主Agent必须reject并在同一轮以answer_question unable说明需要用户确认成本，随后waiting。用户随后提供实际成本时用resolve_question审核原输入。' : '独立核对70+150+50=270后adopt，并在review文本给出实际总成本；host会原子回答原问题，不要再次answer_question。'}profit续轮使用正式答复计算利润，主Agent独立复算并验收，最后complete_run整合两个产物。ownContribution必须有实际的减法与反向加法等式。最终报告附且仅附一个JSON代码块，字段revenue、cost、profit均为数字。咨询不是artifact；保持两个原任务合同、版本、attempt。`;
}
export function checkP8Claims(report: string) {
  const blocks = [...report.matchAll(/```json\s*\n([\s\S]*?)\n```/gi)]; ensure(blocks.length === 1, 'P8_CLAIMS_FORMAT');
  const value = JSON.parse(blocks[0][1]);
  ensure(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === 'cost,profit,revenue'
    && value.revenue === 400 && value.cost === 270 && value.profit === 400 - 270, 'P8_CLAIMS_INCORRECT');
  return value as { revenue: number; cost: number; profit: number };
}
export function checkP8Contribution(value: string) {
  const normalized = value.normalize('NFKC');
  ensure(/\b400\s*[-−]\s*270\s*=\s*130(?![\d.])/.test(normalized)
    && /\b(?:270\s*\+\s*130|130\s*\+\s*270)\s*=\s*400(?![\d.])/.test(normalized), 'P8_MAIN_ARITHMETIC_INVALID');
  return true;
}
/** Read only after the controller is idle; never instantiate the mutable Store. */
export function readP8Snapshot(database: string, runId: string): RunSnapshot {
  const snapshot = readP3Snapshot(database, runId), db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; BEGIN');
    for (const [field, table] of Object.entries({ clarifications: 'clarifications', userInputs: 'user_inputs', userInputResolutions: 'user_input_resolutions',
      peerConsultations: 'peer_consultations', peerReplies: 'peer_replies', peerReviews: 'peer_reviews' })) {
      Object.assign(snapshot, { [field]: db.prepare(`SELECT body FROM ${table} WHERE run_id=? ORDER BY rowid`).all(runId).map(row => JSON.parse(String(row.body))) });
    }
    return snapshot;
  } finally { db.close(); }
}
async function settled(read: () => Promise<OrchestrationDetail>, accepts: (value: OrchestrationDetail) => boolean, timeout: number) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (!value.run.control.active && accepts(value)) return value;
    if (!value.run.control.active && ['blocked', 'needs-recovery'].includes(value.run.control.phase)) throw fail('P8_UNEXPECTED_BLOCK');
    if (Date.now() >= deadline) throw fail('P8_TIMEOUT');
    await delay(1000);
  }
}
export async function runP8Live(options: { projectRoot: string; dataDir: string; codexBin: string; timeoutMs?: number; scenario?: 'adopted' | 'unavailable' }) {
  ensure([options.projectRoot, options.dataDir, options.codexBin].every(isAbsolute), 'P8_ABSOLUTE_PATH_REQUIRED');
  ensure(options.timeoutMs === undefined || Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 && options.timeoutMs <= 3600000, 'P8_TIMEOUT_INVALID');
  ensure(options.scenario === undefined || ['adopted', 'unavailable'].includes(options.scenario), 'P8_SCENARIO_INVALID');
  ensure(!existsSync(options.dataDir), 'P8_NEW_DIRECTORY_REQUIRED');
  for (let path = resolve(options.dataDir); ; path = dirname(path)) {
    ensure(!existsSync(path) || !lstatSync(path).isSymbolicLink(), 'P8_SYMLINK_REJECTED');
    ensure(!existsSync(join(path, 'run.json')) && !existsSync(join(path, 'orchestration.sqlite')), 'P8_EXISTING_RUN_REJECTED');
    if (path === dirname(path)) break;
  }
  mkdirSync(options.dataDir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(options.dataDir); ensure(stat.uid === process.getuid?.() && !(stat.mode & 0o077), 'P8_PRIVATE_DIRECTORY_REQUIRED');
  const previewDir = join(options.dataDir, 'preview'), serviceDir = join(previewDir, 'orchestration'), database = join(serviceDir, 'orchestration.sqlite');
  const timeout = options.timeoutMs ?? 600000, cases: Record<string, unknown>[] = [];
  const mutations: Array<{ method: string; path: string; body: unknown }> = [];
  const evidence: Record<string, unknown> = { schemaVersion: 1, passed: false, startedAt: new Date().toISOString(),
    scope: 'Synthetic real browser + compiled HTTP/store/MCP + Codex. Explicit peer-routing fixture, not an autonomous-routing quality claim. Service-instance restarts are not OS crashes.',
    binarySha256: hash(readFileSync(options.codexBin)) };
  let preview: Awaited<ReturnType<typeof startOrchestrationPreview>> | undefined, browser: Browser | undefined, page: Page | undefined, failed: unknown;
  try {
    preview = await startOrchestrationPreview({ ...options, dataDir: previewDir }); evidence.compiledBuildId = preview.manifest.compiledBuildId;
    ensure(evidence.compiledBuildId, 'P8_COMPILED_BUILD_REQUIRED');
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    page = await browser.newPage({ viewport: { width: 1440, height: 1100 } }); page.setDefaultTimeout(30000);
    page.on('request', request => { const path = new URL(request.url()).pathname;
      if (request.method() !== 'GET' && path.startsWith('/api/')) mutations.push({ method: request.method(), path, body: request.postDataJSON() }); });
    await page.goto(preview.url);
    const skip = page.getByRole('button', { name: '稍后设置', exact: true });
    await Promise.race([skip.waitFor(), page.getByRole('button', { name: '打开多 Agent 协作', exact: true }).waitFor()]);
    if (await skip.isVisible()) await skip.click();
    await page.getByRole('button', { name: '打开多 Agent 协作', exact: true }).click();
    for (const key of (['adopted', 'unavailable'] as const).filter(value => !options.scenario || value === options.scenario)) {
      const started = Date.now(), actionStart = mutations.length;
      await page.getByLabel('协作目标', { exact: true }).fill(p8Objective(key === 'unavailable'));
      const creating = page.waitForResponse(response => new URL(response.url()).pathname === '/api/orchestration/runs' && response.request().method() === 'POST');
      await page.getByRole('button', { name: '创建协作任务', exact: true }).click();
      const response = await creating; ensure(response.ok(), 'P8_CREATE_FAILED');
      const created = await response.json() as OrchestrationDetail, runId = created.run.id;
      ensure(created.run.leadPolicy?.version === 4 && created.run.peerPolicy?.maxConsultationsPerRun === 2 && created.commands.length === 0, 'P8_POLICY_NOT_ENABLED');
      const read = async () => { const response = await page!.request.get(preview!.url + '/api/orchestration/runs/' + runId); ensure(response.ok(), 'P8_READ_FAILED'); return await response.json() as OrchestrationDetail; };
      const refresh = async () => { await page!.getByRole('button', { name: '刷新协作记录', exact: true }).click(); };
      const step = async (accepts: (value: OrchestrationDetail) => boolean) => {
        await refresh(); await page!.getByRole('button', { name: '执行下一批', exact: true }).click(); return settled(read, accepts, timeout);
      };
      const domain = (value: OrchestrationDetail) => JSON.stringify({ ...value, run: { ...value.run, control: undefined }, events: undefined });
      const restart = async (before: OrchestrationDetail, boundary: string) => {
        const count = mutations.length, port = Number(new URL(preview!.url).port), invocation = preview!.manifest.invocationId;
        await preview!.close(); preview = await startOrchestrationPreview({ ...options, dataDir: previewDir, port });
        ensure(preview.manifest.invocationId !== invocation, 'P8_SERVICE_NOT_RECREATED');
        ensure(preview.manifest.compiledBuildId === evidence.compiledBuildId, 'P8_BUILD_CHANGED_DURING_VALIDATION');
        await page!.reload(); await page!.getByRole('region', { name: 'Peer 咨询记录', exact: true }).waitFor();
        ensure(domain(before) === domain(await read()) && mutations.length === count, 'P8_RESTART_MUTATED');
        process.stdout.write(`P8_${key.toUpperCase()}_${boundary.toUpperCase()}_RESTART_PRESERVED\n`);
      };
      const screenshot = async (name: string, mobile: boolean) => {
        await page!.setViewportSize({ width: mobile ? 390 : 1440, height: mobile ? 844 : 1100 });
        await page!.getByRole('region', { name: 'Peer 咨询记录', exact: true }).scrollIntoViewIfNeeded();
        ensure(await page!.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'P8_VIEWPORT_OVERFLOW');
        const path = join(options.dataDir, name + '.private.png'); await page!.screenshot({ path, fullPage: true }); chmodSync(path, 0o600);
        await page!.setViewportSize({ width: 1440, height: 1100 });
      };
      await step(value => value.commands.length === 1);
      await step(value => value.commands.length === 3);
      const requested = await step(value => value.peerConsultations?.length === 1), request = requested.peerConsultations![0];
      const target = requested.tasks.find(task => task.id === request.targetTaskId)!, artifact = requested.artifacts.find(value => value.id === request.targetResultId)!;
      ensure(target.status === 'accepted' && requested.tasks.length === 2 && requested.artifacts.length === 1
        && requested.commands.length === 4 && !requested.commands.some(value => value.kind === 'consultation'), 'P8_ROUTING_BOUNDARY_INVALID');
      await restart(requested, 'request');
      const replied = await step(value => value.peerReplies?.length === 1), reply = replied.peerReplies![0];
      const unchangedTarget = (value: OrchestrationDetail) => JSON.stringify(value.tasks.find(task => task.id === target.id)) === JSON.stringify(target)
        && JSON.stringify(value.artifacts.find(item => item.id === artifact.id)) === JSON.stringify(artifact);
      ensure(unchangedTarget(replied) && replied.artifacts.length === 1 && replied.peerReviews?.length === 0
        && replied.clarifications![0].status === 'pending' && replied.tasks.find(task => task.taskKey === 'profit')?.workerRound === 0, 'P8_PEER_MUTATED_TASK_OR_UNLOCKED');
      ensure(reply.decision === (key === 'adopted' ? 'answer' : 'unable'), 'P8_PEER_DECISION_INCORRECT');
      await restart(replied, 'reply'); await screenshot(key + '-pending-review-mobile', true);
      const reviewed = await step(value => value.peerReviews?.length === 1), review = reviewed.peerReviews![0];
      ensure(review.replyId === reply.id && review.consultationId === request.id && unchangedTarget(reviewed), 'P8_MAIN_REVIEW_BINDING_INVALID');
      if (key === 'adopted') {
        ensure(review.decision === 'adopt' && reviewed.clarifications![0].reply?.peerBindings?.[0]?.sha256 === review.sha256
          && reviewed.tasks.find(task => task.taskKey === 'profit')?.workerRound === 1 && reviewed.artifacts.length === 1, 'P8_ADOPTION_INVALID');
        await restart(reviewed, 'review');
      } else {
        ensure(review.decision === 'reject' && reviewed.run.control.phase === 'waiting-input' && reviewed.clarifications![0].reply?.decision === 'unable'
          && reviewed.tasks.find(task => task.taskKey === 'profit')?.workerRound === 0 && reviewed.artifacts.length === 1, 'P8_UNABLE_FALLBACK_INVALID');
        await refresh(); await screenshot('unavailable-waiting-mobile', true);
        await page.getByLabel('补充资料 · profit · 第 1 问', { exact: true }).fill('财务确认实际总成本为270元。这是补充事实，请保留原任务和验收要求。');
        await page.getByRole('button', { name: '提交补充资料', exact: true }).click();
        await page.getByText('补充资料已保存，尚未开始审核。请选择连续执行或执行下一批。', { exact: true }).waitFor();
        const saved = await read(); ensure(saved.commands.length === reviewed.commands.length && !saved.run.control.active, 'P8_INPUT_STARTED_WORK');
        await restart(saved, 'user-input');
        const resolved = await step(value => value.userInputResolutions?.length === 1);
        ensure(resolved.userInputResolutions![0].decision === 'answer' && JSON.stringify(resolved.clarifications) === JSON.stringify(reviewed.clarifications), 'P8_USER_RESOLUTION_INVALID');
      }
      await refresh(); await page.getByRole('button', { name: '连续执行', exact: true }).click();
      const final = await settled(read, value => value.run.control.phase === 'completed' && value.run.control.settled, timeout);
      const claims = checkP8Claims(final.run.finalReport ?? '');
      checkP8Contribution(final.run.ownContribution ?? '');
      ensure(unchangedTarget(final) && final.tasks.every(task => task.status === 'accepted') && final.artifacts.length === 2
        && final.tasks.find(task => task.taskKey === 'profit')?.attempt === 1 && final.tasks.find(task => task.taskKey === 'profit')?.revision === 1, 'P8_FINAL_RESULT_INVALID');
      await refresh(); await page.getByLabel('最终验收意见', { exact: true }).fill('合成协议验收：Peer 来源、主审核、原任务续轮与算术核验通过。');
      await page.getByRole('button', { name: '验收通过', exact: true }).click();
      await page.getByText('最终验收意见已记录。修改意见不会自动重新执行任务。', { exact: true }).waitFor();
      const accepted = await read(); ensure(accepted.run.acceptance?.reportDigest === final.reportDigest, 'P8_ACCEPTANCE_DIGEST_INVALID');
      const count = mutations.length; await page.reload(); await page.getByRole('region', { name: 'Peer 咨询记录', exact: true }).waitFor();
      ensure(domain(accepted) === domain(await read()) && mutations.length === count, 'P8_RELOAD_MUTATED');
      await screenshot(key + '-final-mobile', true); await screenshot(key + '-final-desktop', false);
      const snapshot = readP8Snapshot(database, runId), audits = checkP3ProcessAudits(serviceDir, snapshot);
      const skill = readFileSync(join(options.projectRoot, 'dist/server/server/orchestration/skills/multi-agent-lead-v4/SKILL.md'), 'utf8');
      ensure(snapshot.run.leadPolicy?.sha256 === hash(skill) && snapshot.commands.filter(command => command.role === 'main').every(command => command.input.includes(skill)), 'P8_SKILL_NOT_LOADED');
      const peerCommand = snapshot.commands.filter(command => command.kind === 'consultation');
      const frozen = snapshot.peerConsultations![0];
      ensure(peerCommand.length === 1 && peerCommand[0].workerProtocol === 'consultation-v1' && peerCommand[0].consultationAttempt === 1
        && !snapshot.artifacts.some(value => value.commandId === peerCommand[0].id) && snapshot.peerConsultations?.length === 1
        && snapshot.peerReplies?.length === 1 && snapshot.peerReviews?.length === 1
        && JSON.stringify(frozen.context.targetTask) === JSON.stringify(snapshot.tasks.find(task => task.id === target.id))
        && JSON.stringify(frozen.context.targetArtifact) === JSON.stringify(snapshot.artifacts.find(value => value.id === artifact.id)), 'P8_FROZEN_PEER_CONTEXT_INVALID');
      ensure(audits.passed && snapshot.commands.length === (key === 'adopted' ? 8 : 9) && snapshot.commands.every(command => command.status === 'completed')
        && new Set(snapshot.commands.map(command => command.clientMessageId)).size === snapshot.commands.length, 'P8_COMMAND_OR_PROCESS_INVALID');
      cases.push({ key, runId, compiledBuildId: evidence.compiledBuildId, commands: snapshot.commands.length, mainCommands: snapshot.commands.filter(command => command.role === 'main').length,
        consultationCommands: 1, ordinaryWorkerCommands: snapshot.commands.filter(command => command.role === 'worker' && !command.kind).length,
        checkedClaims: claims, processAudits: audits, executionMs: Date.now() - started, browserActionCount: mutations.length - actionStart,
        originalTargetPreserved: true, peerDidNotCreateArtifact: true, mainReviewBeforeContinuation: true, serviceRestarts: 3,
        userInputFallback: key === 'unavailable', reportDigest: final.reportDigest, reloadReadOnly: true, mobileFits: true });
      savePrivateJson(join(options.dataDir, 'cases.private.json'), cases); process.stdout.write(`P8_${key.toUpperCase()}_PASSED\n`);
    }
    evidence.passed = true;
  } catch (error) {
    failed = error; evidence.errorCode = typeof (error as { code?: unknown })?.code === 'string' ? (error as { code: string }).code : 'P8_LIVE_FAILED';
    evidence.errorDetail = error instanceof Error ? error.stack?.slice(0, 12000) : String(error).slice(0, 1000);
    if (page) try { const path = join(options.dataDir, 'failure.private.png'); await page.screenshot({ path, fullPage: true, timeout: 10000 }); chmodSync(path, 0o600); } catch {}
  } finally {
    try { await preview?.close(); evidence.previewClosed = true; } catch { failed ??= fail('P8_CLEANUP_FAILED'); evidence.previewClosed = false; }
    try { await browser?.close(); } catch { failed ??= fail('P8_BROWSER_CLOSE_FAILED'); }
    evidence.passed = evidence.passed === true && !failed; evidence.finishedAt = new Date().toISOString(); evidence.cases = cases;
    evidence.mutations = mutations; savePrivateJson(join(options.dataDir, 'evidence.private.json'), evidence);
  }
  if (failed) throw failed;
}
async function main() {
  const args = process.argv.slice(2), take = (key: string) => { const at = args.indexOf(key); return at < 0 ? undefined : args[at + 1]; };
  ensure(args.includes('--live'), 'P8_LIVE_FLAG_REQUIRED');
  const dataDir = take('--data-dir'), codexBin = take('--codex'); ensure(dataDir && codexBin, 'P8_ARGUMENTS_REQUIRED');
  const scenario = take('--scenario'); ensure(!args.includes('--scenario') || scenario && ['adopted', 'unavailable'].includes(scenario), 'P8_SCENARIO_INVALID');
  await runP8Live({ projectRoot: take('--root') ?? resolve(dirname(fileURLToPath(import.meta.url)), '..'), dataDir: dataDir!, codexBin: codexBin!, scenario: scenario as 'adopted' | 'unavailable' | undefined });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main().catch(error => {
  process.stderr.write((typeof error?.code === 'string' ? error.code : 'P8_LIVE_FAILED') + '\n'); process.exitCode = 1;
});
