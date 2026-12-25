import {interfaceLanguage, uiText} from './language';
import {GptPlanWorkspace} from './GptPlanWorkspace';
import {CodeProductWorkspace} from './CodeProductWorkspace';
import {SmartTaskWorkspace} from './SmartTaskWorkspace';
import { useCallback, useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { OrchestrationCapabilities, OrchestrationCommand, OrchestrationDetail, OrchestrationExecutionMode, OrchestrationPhase, OrchestrationRunSummary, OrchestrationTask } from '../shared/orchestration';
import { apiGet, apiPost, ApiResponseError, errorText, getAccessMode } from './api';
import { computerStorageKey } from './computer-scope';
import { ExecutionMeasurements } from './OrchestrationMeasurements';
import './orchestration.css';

const base = '/api/orchestration';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const phaseNames: Record<OrchestrationPhase, string> = {
  idle: '尚未开始', running: '正在执行', pausing: '等待当前批次完成', paused: '已暂停',
  cancelling: '已取消，正在确认执行状态',
  'needs-recovery': '结果待核对', 'waiting-input': '等待补充资料', blocked: '执行受阻', completed: '已完成', cancelled: '已取消',
};
const isCancelled = (run: OrchestrationRunSummary) => run.status === 'cancelled' || !!run.cancellation;
const phaseName = (run: OrchestrationRunSummary) => isCancelled(run)
  ? run.control.settled && !run.control.active ? '已取消' : '已取消，执行状态待核对'
  : run.status === 'completed' && !run.control.settled ? '报告已提交，执行状态待核对' : phaseNames[run.control.phase] ?? '状态待核对';
const time = (value: number) => new Date(value).toLocaleString(interfaceLanguage(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
type ResumeIdentity = { kind: 'resume'; runId: string; requestId: string; mode: OrchestrationExecutionMode };
type Intent = { kind: 'create' | 'resume' | 'pause' | 'acceptance' | 'retry' | 'inputs' | 'cancel'; runId: string | null; body: Record<string, unknown> & { requestId: string }; supersedes?: ResumeIdentity };
const executionModes: readonly unknown[] = ['continuous', 'step', 'reconcile'];
function resumeIdentity(intent: Intent | null, runId: string): ResumeIdentity | undefined {
  if (intent?.kind !== 'resume' || intent.runId !== runId || !executionModes.includes(intent.body.mode)
    || Object.keys(intent.body).some(key => !['requestId', 'mode'].includes(key))) return;
  return { kind: 'resume', runId, requestId: intent.body.requestId, mode: intent.body.mode as OrchestrationExecutionMode };
}
const selectionKey = () => computerStorageKey('butler:orchestration:selected');
const intentKey = () => computerStorageKey('butler:orchestration:pending');
function savedSelection() { try { const value = localStorage.getItem(selectionKey()); return value && uuid.test(value) ? value : ''; } catch { return ''; } }
function savedIntent(): Intent | null {
  try {
    const raw = localStorage.getItem(intentKey());
    if (!raw || raw.length > 100000) return null;
    const value = JSON.parse(raw) as Intent;
    if (!['create', 'resume', 'pause', 'acceptance', 'retry', 'inputs', 'cancel'].includes(value.kind) || !value.body || !uuid.test(value.body.requestId)) return null;
    if (value.kind === 'create' ? value.runId !== null : typeof value.runId !== 'string' || !uuid.test(value.runId)) return null;
    if (value.kind === 'resume' && !executionModes.includes(value.body.mode)) return null;
    if (value.kind === 'retry' && (typeof value.body.commandId !== 'string' || !value.body.commandId || typeof value.body.reason !== 'string' || !value.body.reason.trim())) return null;
    if (value.kind === 'cancel' && (typeof value.body.reason !== 'string' || !value.body.reason.trim() || value.body.reason.length > 2000)) return null;
    if (value.supersedes && (value.kind !== 'cancel' || value.supersedes.kind !== 'resume' || value.supersedes.runId !== value.runId
      || !uuid.test(value.supersedes.requestId) || value.supersedes.requestId === value.body.requestId || !executionModes.includes(value.supersedes.mode))) return null;
    if (value.kind === 'inputs' && (typeof value.body.questionId !== 'string' || !value.body.questionId
      || ![0, 1].includes(Number(value.body.expectedSubmissionCount)) || typeof value.body.expectedSubmissionCount !== 'number'
      || typeof value.body.text !== 'string' || !value.body.text.trim() || value.body.text.length > 8000)) return null;
    return value;
  } catch { return null; }
}
function rememberIntent(value: Intent | null) {
  try { if (value) localStorage.setItem(intentKey(), JSON.stringify(value)); else localStorage.removeItem(intentKey()); } catch { /* In-memory intent still prevents a duplicate within this page. */ }
}
function intentPath(intent: Intent) { return intent.kind === 'create' ? `${base}/runs` : `${base}/runs/${encodeURIComponent(intent.runId!)}/${intent.kind}`; }
function ReportText({ text }: { text: string }) {
  return <div className="orchestration-prose"><Markdown remarkPlugins={[remarkGfm]} skipHtml components={{
    img: ({ alt }) => <span>{uiText('[图片：')}{alt || uiText('图片')}]</span>,
    a: ({ href, children }) => href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a> : <span>{children}</span>,
  }}>{text}</Markdown></div>;
}
function StrategyText({ label, text }: { label: string; text: string }) {
  if (text.length <= 240) return <p>{text}</p>;
  return <><p>{text.slice(0, 240)}…</p><details><summary>{uiText('完整')}{uiText(label)}</summary><p>{text}</p></details></>;
}
function runProgress(run: OrchestrationRunSummary) {
  if (isCancelled(run) && !run.strategy && !run.taskCount) return '执行记录已保留';
  if (run.strategy?.mode === 'direct') return '主 Agent 独立执行';
  if (run.leadPolicy && !run.strategy) return '等待主 Agent 决策';
  return `${run.acceptedTasks}/${run.taskCount} 项已验收`;
}
function ArtifactText({ content }: { content: string }) {
  let result: { answer?: unknown; evidence?: unknown } = {};
  try { result = JSON.parse(content); } catch { /* Preserve an older plain text artifact. */ }
  if (!result || typeof result.answer !== 'string' || typeof result.evidence !== 'string') return <pre className="orchestration-raw">{content}</pre>;
  return <><h5>{uiText('结果')}</h5><ReportText text={result.answer}/><h5>{uiText('依据')}</h5><ReportText text={result.evidence}/></>;
}
type Clarification = NonNullable<OrchestrationDetail['clarifications']>[number];
type PeerConsultation = NonNullable<OrchestrationDetail['peerConsultations']>[number];
type PeerBinding = NonNullable<NonNullable<Clarification['reply']>['peerBindings']>[number];
function peerState(consultation: PeerConsultation, detail: OrchestrationDetail) {
  const commands = detail.commands.filter(command => command.kind === 'consultation' && command.consultationId === consultation.id);
  if (commands.some(command => command.status === 'unknown')) return '咨询结果待核对';
  const review = detail.peerReviews?.find(item => item.consultationId === consultation.id);
  if (review) return review.decision === 'adopt' ? '已采纳' : '未采用';
  if (isCancelled(detail.run)) return detail.peerReplies?.some(item => item.consultationId === consultation.id) ? '运行已取消，候选答复未审核' : '运行已取消，咨询不再继续';
  if (detail.peerReplies?.some(item => item.consultationId === consultation.id)) return '待主 Agent 审核';
  const latest = [...commands].sort((a, b) => (b.consultationAttempt ?? 0) - (a.consultationAttempt ?? 0))[0];
  return latest?.status === 'failed' ? '咨询执行未完成' : '等待 Peer 答复';
}
function acceptedInputResolution(questionId: string, detail: OrchestrationDetail) {
  return detail.userInputResolutions?.find(item => item.questionId === questionId && item.decision === 'answer');
}
function questionInputs(questionId: string, detail: OrchestrationDetail) {
  return (detail.userInputs ?? []).filter(item => item.questionId === questionId).sort((a, b) => a.sequence - b.sequence);
}
function clarificationState(question: Clarification, detail: OrchestrationDetail) {
  if (acceptedInputResolution(question.id, detail)) return '补充资料已采纳';
  if (isCancelled(detail.run) && question.status !== 'answered') return '运行已取消，问题未解决';
  const consultation = detail.peerConsultations?.find(item => item.questionId === question.id);
  if (question.status === 'pending' && consultation) {
    const state = peerState(consultation, detail);
    return state === '未采用' ? 'Peer 答复未采用，等待主 Agent 回复' : state;
  }
  if (question.status === 'answered' && question.reply?.peerBindings?.length) return 'Peer 答复已采纳';
  const inputs = questionInputs(question.id, detail), latest = inputs.at(-1);
  if (latest) return detail.userInputResolutions?.some(item => item.inputId === latest.id) ? '补充资料被退回' : '待主 Agent 审核';
  if (question.status === 'unresolved' && detail.run.userInputPolicy) return '等待补充资料';
  return question.status === 'pending' ? '等待主 Agent 回复' : question.status === 'answered' ? '主 Agent 已回复' : '澄清未解决，任务受阻';
}
function taskClarification(task: OrchestrationTask, detail: OrchestrationDetail) {
  return detail.clarifications?.find(item => item.taskId === task.id && item.taskRevision === task.revision && item.attempt === task.attempt
    && item.status !== 'answered' && !acceptedInputResolution(item.id, detail));
}
const roundSuffix = (round?: number) => round && round > 0 ? ` · 澄清续轮 ${round}` : '';
function taskState(task: OrchestrationTask, detail: OrchestrationDetail) {
  if (task.status === 'cancelled') return detail.commands.some(command => command.kind !== 'consultation' && command.taskId === task.id && ['dispatching', 'acked', 'unknown'].includes(command.status)) ? '已取消，执行状态待核对' : '已取消';
  if (detail.commands.some(command => command.kind !== 'consultation' && command.taskId === task.id && command.attempt === task.attempt && command.status === 'unknown')) return '结果待核对';
  const question = taskClarification(task, detail);
  if (question && ['queued', 'failed'].includes(task.status)) return clarificationState(question, detail);
  if (task.status === 'queued') return task.dependsOnTaskIds.some(id => detail.tasks.find(item => item.id === id)?.status !== 'accepted') ? '等待依赖验收' : '等待执行';
  return ({ running: '正在执行', submitted: '待主 Agent 验收', accepted: '主 Agent 已验收', failed: '执行未完成' })[task.status];
}


function commandTitle(command: OrchestrationCommand, detail: OrchestrationDetail) {
  if (command.role === 'main') return '主 Agent';
  if (command.kind === 'consultation') {
    const consultation = detail.peerConsultations?.find(item => item.id === command.consultationId);
    const source = detail.tasks.find(item => item.id === consultation?.sourceTaskId)?.taskKey;
    const target = detail.tasks.find(item => item.id === (consultation?.targetTaskId ?? command.taskId))?.taskKey;
    return `Peer 咨询${source || target ? ` · ${source ?? '提问任务'} → ${target ?? '目标任务'}` : ''} · 第 ${command.consultationAttempt ?? '?'} 次咨询执行`;
  }
  const task = detail.tasks.find(value => value.id === command.taskId);
  return `${task?.taskKey ?? '子任务'} · 第 ${command.attempt ?? '?'} 次执行${roundSuffix(command.workerRound)}`;
}
function retryLeaf(command: OrchestrationCommand, detail: OrchestrationDetail) {
  let leaf = command; const seen = new Set<string>();
  while (leaf.recovery?.supersededBy && !seen.has(leaf.id)) {
    seen.add(leaf.id);
    const next = detail.commands.find(value => value.id === leaf.recovery?.supersededBy);
    if (!next) break;
    leaf = next;
  }
  return leaf;
}
function recoveryTitle(command: OrchestrationCommand, detail: OrchestrationDetail) {
  const recovery = command.recovery;
  if (!recovery) return '执行记录';
  if (recovery.kind === 'retry_queued') {
    const leaf = retryLeaf(command, detail);
    if (leaf.status === 'queued') return '新尝试已准备，等待执行';
    if (leaf.status === 'failed') return '后续尝试仍未完成目标';
    if (leaf.status === 'completed') return '后续尝试已完成';
    return leaf.status === 'unknown' || !detail.run.control.active ? '后续尝试结果待核对' : '新尝试正在执行';
  }
  if (recovery.kind === 'none') return command.status === 'completed' ? '新尝试已完成' : '新尝试执行记录';
  return ({ unknown: '执行结果尚未确认', not_submitted: '已确认未提交', interrupted: '本次执行已中断', failed: '本次执行已失败', resolved: '后续尝试已完成' })[recovery.kind];
}
function recoveryExplanation(command: OrchestrationCommand, detail: OrchestrationDetail) {
  const recovery = command.recovery;
  if (!recovery) return '';
  if (isCancelled(detail.run)) return ['dispatching', 'acked', 'unknown'].includes(command.status)
    ? '运行已取消。这条执行的远端状态仍待核对；即使返回结果，也不会继续任务或生成新的产物。'
    : '运行已取消。原执行与产物保留为历史，不再准备重试或推进任务。';
  if (recovery.kind === 'unknown') return '暂时无法确认上次执行是否结束。请核对已有执行；确认前不能准备重试，也不会重新派发任务。';
  if (recovery.kind === 'not_submitted') return '已确认这次请求未提交给 Agent。准备新尝试后，仍需你选择执行方式。';
  if (recovery.kind === 'interrupted') return '已收到这次执行中断的确认。原记录会保留，重试将建立新的尝试。';
  if (recovery.kind === 'failed') return '已确认这次执行失败。原记录和已有产物会保留，重试将建立新的尝试。';
  if (recovery.kind === 'retry_queued') {
    const leaf = retryLeaf(command, detail);
    if (leaf.status === 'queued') return '原执行记录保留。新尝试尚未开始，请另行选择执行方式；刷新页面不会重复准备。';
    if (leaf.status === 'failed') return '后续尝试也未完成目标。请查看对应执行的原因与剩余次数，所有历史记录继续保留。';
    if (leaf.status === 'unknown' || !detail.run.control.active && leaf.status !== 'completed') return '后续尝试的结果尚未确认。请核对已有执行，不会重新派发。';
    return '新尝试已经提交，原执行记录继续保留。';
  }
  if (recovery.kind === 'resolved') return '后续尝试已完成；原失败仍保留在历史中。' + (command.kind === 'consultation' ? '咨询答复仍须主 Agent 审核。' : command.role === 'worker' ? '子任务结果仍由主 Agent 验收。' : '');
  return '这是一次重试产生的新执行记录。';
}
function retryUnavailableReason(detail: OrchestrationDetail) {
  if (detail.run.status === 'completed') return '最终报告已经提交，不能通过重试更改该报告。';
  if (detail.run.status === 'cancelled') return '已取消的协作不支持准备重试。';
  if (detail.commands.some(command => command.recovery?.kind === 'unknown' || command.status === 'unknown')) return '请先核对尚未确认的执行结果。';
  if (detail.run.control.active) return '请等待当前执行结束后再准备重试。';
  return '当前运行状态不允许准备重试，请查看执行原因。';
}

function userInputUnavailableReason(reason: string | null | undefined) {
  if (reason === 'USER_INPUT_PENDING') return '已提交的资料仍待主 Agent 审核，暂不能再次补充。';
  if (reason === 'USER_INPUT_EXHAUSTED') return '这个问题的补充次数已用尽，任务仍未解决。';
  if (reason === 'RECONCILIATION_REQUIRED') return '请先核对尚未确认的执行结果，再提交补充资料。';
  if (reason === 'MAIN_TURN_LIMIT') return '主 Agent 的执行轮数已用尽，不能继续审核资料。';
  if (reason === 'SERVICE_BUSY') return '当前执行尚未结束，请稍后刷新再补充资料。';
  return '当前状态不能提交补充资料，请查看执行状态与原因。';
}
function PeerBindings({ bindings, detail }: { bindings: PeerBinding[]; detail: OrchestrationDetail }) {
  if (!bindings.length) return null;
  return <div className="orchestration-bindings"><strong>{uiText('采用的 Peer 审核')}</strong><ul>{bindings.map(binding => {
    const review = detail.peerReviews?.find(item => item.id === binding.reviewId && item.consultationId === binding.consultationId
      && item.replyId === binding.replyId && item.sha256 === binding.sha256 && item.decision === 'adopt');
    const consultation = review && detail.peerConsultations?.find(item => item.id === binding.consultationId);
    const reply = review && detail.peerReplies?.find(item => item.id === binding.replyId && item.consultationId === binding.consultationId);
    return <li key={binding.reviewId}>{review && consultation && reply ? uiText('Peer 答复已采纳 · {0}', detail.tasks.find(item => item.id === consultation.targetTaskId)?.taskKey ?? consultation.targetTaskId) : uiText('历史 Peer 审核（当前记录不可用）')}
      <details className="orchestration-source"><summary>{uiText('查看 Peer 采纳链')}</summary><dl><dt>{uiText('咨询 ID')}</dt><dd>{binding.consultationId}</dd><dt>{uiText('答复 ID')}</dt><dd>{binding.replyId}</dd><dt>{uiText('审核记录 ID')}</dt><dd>{binding.reviewId}</dd><dt>{uiText('审核 SHA-256')}</dt><dd>{binding.sha256}</dd>{consultation && <><dt>{uiText('目标产物')}</dt><dd>{consultation.targetResultId}</dd><dt>{uiText('请求 SHA-256')}</dt><dd>{consultation.sha256}</dd></>}{reply && <><dt>{uiText('答复 SHA-256')}</dt><dd>{reply.sha256}</dd></>}</dl></details>
    </li>;
  })}</ul></div>;
}
function PeerHistory({ detail }: { detail: OrchestrationDetail }) {
  const consultations = [...(detail.peerConsultations ?? [])].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  if (!consultations.length) return null;
  return <section className="orchestration-peer" aria-label={uiText('Peer 咨询记录')}><h3>{uiText('Peer 咨询记录')}</h3>
    <p className="orchestration-muted">{uiText('主 Agent 选择另一项已验收任务的上下文进行咨询，并审核候选答复。咨询不会重新执行目标任务，也不产生已验收产物；Peer 候选答复经主 Agent 采纳后，才会作为原问题的正式答复；未采用时，主 Agent 可另行回答或请求补料。')}</p>
    {consultations.map(consultation => {
      const source = detail.tasks.find(item => item.id === consultation.sourceTaskId), target = detail.tasks.find(item => item.id === consultation.targetTaskId);
      const question = detail.clarifications?.find(item => item.id === consultation.questionId);
      const artifact = detail.artifacts.find(item => item.id === consultation.targetResultId && item.taskId === consultation.targetTaskId);
      const replies = (detail.peerReplies ?? []).filter(item => item.consultationId === consultation.id).sort((a, b) => a.consultationAttempt - b.consultationAttempt);
      const commands = detail.commands.filter(command => command.kind === 'consultation' && command.consultationId === consultation.id);
      const title = `${source?.taskKey ?? consultation.sourceTaskId} → ${target?.taskKey ?? consultation.targetTaskId}`;
      return <article className="orchestration-peer-record" key={consultation.id} aria-label={uiText('Peer 咨询：{0}', title)}>
        <header><h4>{title}</h4><span className="pill muted">{peerState(consultation, detail)}</span></header>
        <p className="orchestration-muted">{time(consultation.createdAt)}{uiText(' · 已安排 ')}{commands.length} / {detail.run.peerPolicy?.maxAttemptsPerConsultation ?? 2}{uiText(' 次咨询执行')}</p>
        <h5>{uiText('原问题')}</h5><div className="orchestration-clarification-text"><StrategyText label={uiText('咨询问题')} text={question?.question ?? uiText('原问题记录当前不可用。')}/></div>
        <h5>{uiText('主 Agent 路由理由')}</h5><div className="orchestration-clarification-text"><StrategyText label={uiText('路由理由')} text={consultation.reason}/></div>
        <details className="orchestration-peer-evidence"><summary>{uiText('查看冻结的目标证据')}</summary>{artifact ? <><p className="orchestration-muted">{target?.taskKey ?? consultation.targetTaskId}{uiText(' · 计划版本 ')}{artifact.taskRevision}{uiText(' / 第 ')}{artifact.attempt}{uiText(' 次执行')}</p><ArtifactText content={artifact.content}/><dl className="orchestration-source"><dt>{uiText('产物 ID')}</dt><dd>{artifact.id}</dd><dt>{uiText('产物 SHA-256')}</dt><dd>{artifact.sha256}</dd></dl></> : <p className="orchestration-muted">{uiText('目标产物当前不可用；原绑定仍保留：')}{consultation.targetResultId}</p>}</details>
        {replies.map(reply => {
          const review = detail.peerReviews?.find(item => item.consultationId === consultation.id && item.replyId === reply.id);
          return <div className="orchestration-peer-reply" key={reply.id}><h5>Peer {reply.decision === 'answer' ? uiText('候选答复') : uiText('无法回答的原因')}{uiText(' · 第 ')}{reply.consultationAttempt}{uiText(' 次咨询执行')}</h5><div className="orchestration-clarification-text"><StrategyText label={uiText('Peer 答复')} text={reply.text}/></div>
            <h5>{uiText('Peer 说明的依据')}</h5><div className="orchestration-clarification-text"><StrategyText label={uiText('Peer 依据')} text={reply.evidence}/></div>
            {review ? <div className="orchestration-input-review"><h5>{uiText('主 Agent ')}{review.decision === 'adopt' ? uiText('采纳说明') : uiText('未采用原因')}</h5><div className="orchestration-clarification-text"><StrategyText label={uiText('Peer 审核说明')} text={review.text}/></div></div> : <p className="orchestration-muted">{isCancelled(detail.run) ? uiText('候选答复保留为历史。运行已取消，不再审核或用于原任务续执行。') : uiText('候选答复已保存，待主 Agent 审核；原任务仍不能按这份候选答复继续。')}</p>}
            <details className="orchestration-source"><summary>{uiText('查看 Peer 答复与审核来源')}</summary><dl><dt>{uiText('答复 ID')}</dt><dd>{reply.id}</dd><dt>{uiText('咨询执行 ID')}</dt><dd>{reply.commandId}</dd><dt>{uiText('答复 SHA-256')}</dt><dd>{reply.sha256}</dd>{review && <><dt>{uiText('审核记录 ID')}</dt><dd>{review.id}</dd><dt>{uiText('审核主轮')}</dt><dd>{review.commandId}</dd><dt>{uiText('审核时间')}</dt><dd>{time(review.createdAt)}</dd><dt>{uiText('审核 SHA-256')}</dt><dd>{review.sha256}</dd></>}</dl></details>
          </div>;
        })}
        {!replies.length && <p className="orchestration-muted">{uiText('咨询请求已保存，尚无候选答复。执行由主 Agent 与宿主安排；刷新不会启动咨询。')}</p>}
        <details className="orchestration-source"><summary>{uiText('查看咨询请求来源')}</summary><dl><dt>{uiText('咨询 ID')}</dt><dd>{consultation.id}</dd><dt>{uiText('原问题 ID')}</dt><dd>{consultation.questionId}</dd><dt>{uiText('提问任务 ID')}</dt><dd>{consultation.sourceTaskId}</dd><dt>{uiText('目标任务 ID')}</dt><dd>{consultation.targetTaskId}</dd><dt>{uiText('冻结目标产物')}</dt><dd>{consultation.targetResultId}</dd><dt>{uiText('路由主轮')}</dt><dd>{consultation.requestedByCommandId}</dd><dt>{uiText('请求 SHA-256')}</dt><dd>{consultation.sha256}</dd></dl></details>
      </article>;
    })}
  </section>;
}
function ClarificationHistory({ detail, inputEnabled, locked, drafts, onDraft, onSubmit }: {
  detail: OrchestrationDetail; inputEnabled: boolean; locked: boolean; drafts: Record<string, string>;
  onDraft: (questionId: string, text: string) => void; onSubmit: (questionId: string) => void;
}) {
  const questions = [...(detail.clarifications ?? [])].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  if (!questions.length && !(detail.run.interaction && detail.run.strategy?.mode === 'delegated')) return null;
  return <section className="orchestration-clarifications" aria-label={uiText('任务澄清记录')}>
    <h3>{uiText('任务澄清记录')}</h3><p className="orchestration-muted">{uiText('每个任务累计最多 ')}{detail.run.interaction?.maxQuestionsPerTask ?? 2}{uiText(' 次提问，重试或返工不会重置。回复由主 Agent 在后续主轮完成；澄清记录不作为已验收产物。')}</p>
    {!questions.length && <p className="orchestration-muted">{isCancelled(detail.run) ? uiText('运行已取消，尚无澄清问题。') : uiText('尚无澄清问题。worker 需要补充信息时会结束当前轮，保存问题并等待主 Agent 回复。')}</p>}
    {questions.map(question => {
      const task = detail.tasks.find(item => item.id === question.taskId);
      const taskQuestions = questions.filter(item => item.taskId === question.taskId);
      const ordinal = taskQuestions.findIndex(item => item.id === question.id) + 1;
      const name = task?.taskKey ?? question.taskId;
      const inputs = questionInputs(question.id, detail), accepted = acceptedInputResolution(question.id, detail);
      const control = detail.userInputControls?.[question.id];
      const offersInput = !isCancelled(detail.run) && inputEnabled && !!detail.run.userInputPolicy && question.status === 'unresolved' && !accepted;
      return <article className="orchestration-clarification" key={question.id} aria-label={uiText('澄清问题：{0} · 第 {1} 问', name, ordinal)}>
        <header><h4>{name}{uiText(' · 第 ')}{ordinal}{uiText(' 问')}</h4><span className="pill muted">{clarificationState(question, detail)}</span></header>
        <div className="orchestration-badges"><span>{uiText('计划版本 ')}{question.taskRevision}</span><span>{uiText('第 ')}{question.attempt}{uiText(' 次执行')}{roundSuffix(question.workerRound)}</span><span>{time(question.createdAt)}</span></div>
        <h5>{uiText('worker 提问')}</h5><div className="orchestration-clarification-text"><StrategyText label={uiText('问题')} text={question.question}/></div>
        {question.status === 'pending' && <p className="orchestration-muted">{isCancelled(detail.run) ? uiText('问题保留为历史。运行已取消，不再等待回复或继续执行。') : detail.peerConsultations?.some(item => item.questionId === question.id) ? uiText('这个问题的 Peer 咨询另有完整记录。候选答复仍须主 Agent 审核，不能直接用于原任务；若已暂停，需要先继续执行。') : uiText('问题已保存。当前批次收尾后，主 Agent 才能回复；若已暂停，需要先继续执行。刷新不会发出回复。')}</p>}
        {question.reply && <div className="orchestration-clarification-reply"><h5>{question.reply.decision === 'unable' ? uiText('主 Agent 无法回答的原因') : uiText('主 Agent 回复')}</h5><div className="orchestration-clarification-text"><StrategyText label={uiText('回复')} text={question.reply.text}/></div>
          {question.status === 'answered' && <p className="orchestration-muted">{isCancelled(detail.run) ? uiText('回复保留为历史，不会开始新的续执行。') : uiText('回复已保存，后续执行绑定这份回复。最终结果仍须单独验收。')}</p>}
          {question.status === 'unresolved' && <p className="orchestration-muted">{detail.run.userInputPolicy ? uiText('这是主 Agent 当时无法回答的原始记录。后续补充资料与审核记录单独保留，这条说明不会变成产物。') : uiText('问题尚未解决，任务已受阻；这条说明不是可供下游使用的产物。')}</p>}
          {question.reply.evidenceBindings.length > 0 && <div className="orchestration-bindings"><strong>{uiText('回复引用的已验收产物')}</strong><ul>{question.reply.evidenceBindings.map(binding => <li key={binding.resultId}>{detail.tasks.find(item => item.id === binding.taskId)?.taskKey ?? binding.taskId}{uiText(' · 版本 ')}{binding.taskRevision}{uiText(' / 第 ')}{binding.attempt}{uiText(' 次执行')}<small>{uiText('产物 ')}{binding.resultId}</small><details className="orchestration-source"><summary>{uiText('查看回复证据标识')}</summary><dl><dt>SHA-256</dt><dd>{binding.sha256}</dd></dl></details></li>)}</ul></div>}
          <PeerBindings bindings={question.reply.peerBindings ?? []} detail={detail}/>
        </div>}
        {inputs.length > 0 && <div className="orchestration-user-inputs"><h5>{uiText('用户补充资料')}</h5>{inputs.map(input => {
          const resolution = detail.userInputResolutions?.find(item => item.inputId === input.id && item.questionId === question.id);
          return <article className="orchestration-user-input" key={input.id} aria-label={uiText('补充资料：{0} · 第 {1} 问 · 第 {2} 次', name, ordinal, input.sequence)}>
            <header><strong>{uiText('第 ')}{input.sequence}{uiText(' 次补充')}</strong><span className="pill muted">{resolution ? resolution.decision === 'answer' ? uiText('已采纳') : uiText('被退回') : isCancelled(detail.run) ? uiText('未审核（运行已取消）') : uiText('待主 Agent 审核')}</span></header>
            <p className="orchestration-muted">{time(input.createdAt)}</p><div className="orchestration-clarification-text"><StrategyText label={uiText('补充资料')} text={input.text}/></div>
            {resolution ? <div className="orchestration-input-review"><h5>{resolution.decision === 'answer' ? uiText('主 Agent 采纳说明') : uiText('主 Agent 退回原因')}</h5><div className="orchestration-clarification-text"><StrategyText label={uiText('审核说明')} text={resolution.text}/></div>
              {resolution.decision === 'answer' && <p className="orchestration-muted">{uiText('资料已纳入原任务的续执行上下文。最终结果仍需主 Agent 单独验收。')}</p>}
              {resolution.evidenceBindings.length > 0 && <div className="orchestration-bindings"><strong>{uiText('审核引用的已验收产物')}</strong><ul>{resolution.evidenceBindings.map(binding => <li key={binding.resultId}>{detail.tasks.find(item => item.id === binding.taskId)?.taskKey ?? binding.taskId}{uiText(' · 版本 ')}{binding.taskRevision}{uiText(' / 第 ')}{binding.attempt}{uiText(' 次执行')}<small>{uiText('产物 ')}{binding.resultId}</small><details className="orchestration-source"><summary>{uiText('查看审核证据标识')}</summary><dl><dt>SHA-256</dt><dd>{binding.sha256}</dd></dl></details></li>)}</ul></div>}
            </div> : <p className="orchestration-muted">{isCancelled(detail.run) ? uiText('资料保留为历史，尚未采纳。运行已取消，不再开始审核。') : uiText('资料已保存，尚未采纳。请选择连续执行或执行下一批，由主 Agent 审核；刷新不会开始执行。')}</p>}
            <details className="orchestration-source"><summary>{uiText('查看补充资料与审核来源')}</summary><dl><dt>{uiText('资料 ID')}</dt><dd>{input.id}</dd><dt>{uiText('资料 SHA-256')}</dt><dd>{input.sha256}</dd>{resolution && <><dt>{uiText('审核记录 ID')}</dt><dd>{resolution.id}</dd><dt>{uiText('审核主轮')}</dt><dd>{resolution.commandId}</dd><dt>{uiText('审核时间')}</dt><dd>{time(resolution.createdAt)}</dd><dt>{uiText('审核 SHA-256')}</dt><dd>{resolution.sha256}</dd></>}</dl></details>
          </article>;
        })}</div>}
        {offersInput && <div className="orchestration-input-request">
          <p className="orchestration-muted">{uiText('每个问题最多补充 ')}{detail.run.userInputPolicy!.maxSubmissionsPerQuestion}{uiText(' 次资料')}{control ? uiText('，还可补充 {0} 次', control.remainingSubmissions) : ''}{uiText('。提交只保存给主 Agent 审核，不会直接答复 worker，也不会自动开始执行。')}</p>
          {control?.canSubmit ? <form className="orchestration-input-form" onSubmit={event => { event.preventDefault(); onSubmit(question.id); }}>
            <label htmlFor={`question-input-${question.id}`}>{uiText('补充资料 · ')}{name}{uiText(' · 第 ')}{ordinal}{uiText(' 问')}</label><textarea id={`question-input-${question.id}`} rows={3} maxLength={8000} value={drafts[question.id] ?? ''} disabled={locked} placeholder={uiText('针对这个问题提供已知事实、口径或来源，交由主 Agent 审核。')} onChange={event => onDraft(question.id, event.target.value)}/>
            <button className="button" type="submit" disabled={locked || !drafts[question.id]?.trim()}>{uiText('提交补充资料')}</button>
          </form> : <p className="orchestration-muted">{userInputUnavailableReason(control?.reasonCode)}</p>}
        </div>}
        <details className="orchestration-source"><summary>{uiText('查看澄清标识与来源')}</summary><dl><dt>{uiText('问题 ID')}</dt><dd>{question.id}</dd><dt>{uiText('提问执行')}</dt><dd>{question.sourceCommandId}</dd>{question.reply && <><dt>{uiText('回复主轮')}</dt><dd>{question.reply.commandId}</dd><dt>{uiText('回复时间')}</dt><dd>{time(question.reply.createdAt)}</dd></>}{question.sha256 && <><dt>{uiText('问答 SHA-256')}</dt><dd>{question.sha256}</dd></>}</dl></details>
      </article>;
    })}
  </section>;
}

export function OrchestrationWorkspace({ active,focusedRunId }: { active: boolean;focusedRunId?:string }) {
  const [capability, setCapability] = useState<OrchestrationCapabilities | null>(null);
  const [access, setAccess] = useState<'loading' | 'ready' | 'unsupported' | 'denied' | 'error'>('loading');
  const [runs, setRuns] = useState<OrchestrationRunSummary[]>([]);
  const [selected, setSelected] = useState(savedSelection);
  const [detail, setDetail] = useState<OrchestrationDetail | null>(null);
  const [objective, setObjective] = useState('');
  const [parallel, setParallel] = useState(2);
  const [legacyOpen,setLegacyOpen]=useState(false);
  const [taskType,setTaskType]=useState<'text'|'code'|'plans'>(()=>{if(typeof location!=='undefined'&&new URLSearchParams(location.search).has('planConnect'))return 'plans';try{const v=localStorage.getItem(computerStorageKey('butler:orchestration:task-type'));return v==='code'||v==='plans'?v:'text';}catch{return 'text';}});
  const chooseType=(value:'text'|'code'|'plans')=>{setTaskType(value);try{localStorage.setItem(computerStorageKey('butler:orchestration:task-type'),value);}catch{}};
  const [reason, setReason] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [retryReasons, setRetryReasons] = useState<Record<string, string>>({});
  const [inputDrafts, setInputDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const [intent, setIntent] = useState<Intent | null>(savedIntent);
  const [reload, setReload] = useState(0);
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const mounted = useRef(true), activeRef = useRef(active), selectedRef = useRef(selected), detailRef = useRef(detail);
  const sequence = useRef(0), selectionGeneration = useRef(0), locked = useRef(false), pending = useRef(intent);
  activeRef.current = active; selectedRef.current = selected; detailRef.current = detail; pending.current = intent;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; sequence.current++; }; }, []);
  const select = useCallback((id: string) => {
    selectionGeneration.current++; sequence.current++; selectedRef.current = id; detailRef.current = null;
    setSelected(id); setDetail(null); setReason(''); setCancelReason(''); setCancelOpen(false); setRetryReasons({}); setInputDrafts({}); setError(''); setNotice('');
    try { localStorage.setItem(selectionKey(), id); } catch { /* Selection works without browser storage. */ }
  }, []);
  const mergeRun = useCallback((run: OrchestrationRunSummary) => setRuns(values => [run, ...values.filter(value => value.id !== run.id)].sort((a, b) => b.updatedAt - a.updatedAt)), []);
  const setPending = (value: Intent | null) => { pending.current = value; rememberIntent(value); if (mounted.current) setIntent(value); };
  const readDetail = useCallback(async (id: string, signal?: AbortSignal) => {
    const order = ++sequence.current;
    const value = await apiGet<OrchestrationDetail>(`${base}/runs/${encodeURIComponent(id)}`, signal);
    if (value.run?.id !== id) throw new Error('读取的协作任务不匹配，请重新刷新。');
    if (mounted.current && !signal?.aborted && selectedRef.current === id && order === sequence.current) {
      detailRef.current = value; setDetail(value); mergeRun(value.run); setError('');
    }
    return value;
  }, [mergeRun]);

  useEffect(() => {
    if (!active) return;
    setOnline(navigator.onLine !== false);
    let controller: AbortController | undefined;
    let disposed = false;
    const refresh = async () => {
      controller?.abort();
      if (disposed || document.hidden || navigator.onLine === false) return;
      const current = new AbortController(); controller = current;
      setReading(true);
      try {
        const cap = await apiGet<OrchestrationCapabilities>(`${base}/capabilities`, current.signal);
        if (cap.supported !== true) throw new Error('当前主机未提供兼容的协作接口，请更新云舱。');
        if(getAccessMode()!=='local'&&cap.pairedRemote!==true){setAccess('denied');setCapability(null);return;}
        if (disposed || current.signal.aborted) return;
        setCapability(cap); setAccess('ready'); setParallel(value => Math.min(value, cap.limits.maxParallelWorkers));
        if (!cap.enabled) { setRuns([]); setDetail(null); setError(''); return; }
        const result = await apiGet<{ runs: OrchestrationRunSummary[] }>(`${base}/runs`, current.signal);
        if (disposed || current.signal.aborted) return;
        setRuns(result.runs); setError('');
        const currentId = selectedRef.current;
        if (!currentId || !result.runs.some(run => run.id === currentId)) select(result.runs[0]?.id ?? '');
        else await readDetail(currentId, current.signal);
      } catch (failure) {
        if (disposed || current.signal.aborted) return;
        if (failure instanceof ApiResponseError && [404, 501].includes(failure.status)) { setAccess('unsupported'); setCapability(null); }
        else if (failure instanceof ApiResponseError && failure.status === 403) { setAccess('denied'); setCapability(null); }
        else { setAccess(value => value === 'ready' ? value : 'error'); setError(errorText(failure)); }
      } finally { if (!disposed && !current.signal.aborted) setReading(false); }
    };
    const visibility = () => { controller?.abort(); if (!document.hidden && navigator.onLine !== false) void refresh(); };
    const connectivity = () => { setOnline(navigator.onLine !== false); visibility(); };
    void refresh();
    document.addEventListener('visibilitychange', visibility); window.addEventListener('online', connectivity); window.addEventListener('offline', connectivity);
    return () => { disposed = true; controller?.abort(); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('online', connectivity); window.removeEventListener('offline', connectivity); };
  }, [active, reload, readDetail, select]);

  useEffect(() => {
    if (!active || access !== 'ready' || !capability?.enabled || !selected) return;
    let disposed = false, controller: AbortController | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      if (disposed || document.hidden || navigator.onLine === false) return;
      const current = new AbortController(); controller = current;
      try { await readDetail(selected, current.signal); }
      catch (failure) { if (!disposed && !current.signal.aborted) setError(errorText(failure)); }
      if (!disposed && !current.signal.aborted && detailRef.current?.run.control.active) timer = setTimeout(() => void run(), 1800);
    };
    const visibility = () => { controller?.abort(); clearTimeout(timer); if (!document.hidden && navigator.onLine !== false) void run(); };
    void run(); document.addEventListener('visibilitychange', visibility); window.addEventListener('online', visibility); window.addEventListener('offline', visibility);
    return () => { disposed = true; controller?.abort(); clearTimeout(timer); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('online', visibility); window.removeEventListener('offline', visibility); };
  }, [active, access, capability?.enabled, selected, detail?.run.control.active, readDetail]);

  const submit = async (operation: Intent) => {
    if (locked.current || !activeRef.current || !online || navigator.onLine === false || access !== 'ready' || !capability?.enabled) return;
    if (operation.kind === 'retry' && !capability.recovery?.retry) return;
    if (operation.kind === 'inputs' && !capability.userInput?.supported) return;
    if (operation.kind === 'cancel' && !capability.cancellation?.supported) return;
    locked.current = true; setBusy(true); setError(''); setNotice(''); setPending(operation);
    const generation = selectionGeneration.current;
    ++sequence.current;
    try {
      const value = await apiPost<OrchestrationDetail>(intentPath(operation), operation.body, 15000);
      if (!value?.run?.id || !uuid.test(value.run.id) || operation.runId && value.run.id !== operation.runId) throw new Error('操作结果尚未确认，请核对同一次操作。');
      setPending(null);
      if (!mounted.current) return;
      mergeRun(value.run);
      if (operation.kind === 'create') {
        if (generation === selectionGeneration.current) {
          select(value.run.id); detailRef.current = value; setDetail(value);
          setObjective(current => current.trim() === operation.body.objective ? '' : current);
          setNotice('任务已创建。请选择连续执行或执行下一批。');
        }
      } else if (selectedRef.current === operation.runId && generation === selectionGeneration.current) {
        ++sequence.current; detailRef.current = value; setDetail(value);
        if (operation.kind === 'inputs') setInputDrafts(values => ({ ...values, [String(operation.body.questionId)]: '' }));
        if (operation.kind === 'cancel') { setCancelReason(''); setCancelOpen(false); }
        setNotice(operation.kind === 'cancel' ? '取消请求已保存，不会再派发新工作。已有执行是否结束，请以取消记录中的确认状态为准。' : operation.kind === 'inputs' ? '补充资料已保存，尚未开始审核。请选择连续执行或执行下一批。' : operation.kind === 'retry' ? '新尝试已准备，尚未开始。请选择连续执行或执行下一批。' : operation.kind === 'pause' ? '已请求暂停，当前批次完成后生效。' : operation.kind === 'acceptance' ? '最终验收意见已记录。修改意见不会自动重新执行任务。' : '执行请求已接收，正在读取进展。');
      }
    } catch (failure) {
      // A received 4xx is a definitive rejection. A timeout, disconnect or
      // incomplete response retains the exact intent for an explicit retry.
      if (failure instanceof ApiResponseError && failure.status >= 400 && failure.status < 500 && failure.status !== 408) {
        const previous = operation.kind === 'cancel' ? operation.supersedes : undefined;
        setPending(previous ? { kind: 'resume', runId: previous.runId, body: { requestId: previous.requestId, mode: previous.mode } } : null);
        if (previous && mounted.current) setNotice('取消请求未被接受，原执行请求仍保留待核对；不会自动重放。');
      }
      if (mounted.current) setError(errorText(failure));
    } finally { locked.current = false; if (mounted.current) setBusy(false); }
  };
  const create = () => {
    if (pending.current || !objective.trim() || !capability?.available) return;
    void submit({ kind: 'create', runId: null, body: { requestId: crypto.randomUUID(), objective: objective.trim(), parallelWorkers: parallel } });
  };
  const execute = (mode: OrchestrationExecutionMode) => {
    if (!detail || pending.current || mode !== 'reconcile' && isCancelled(detail.run) || !(mode === 'reconcile' ? detail.run.control.canReconcile : detail.run.control.canResume)) return;
    void submit({ kind: 'resume', runId: detail.run.id, body: { requestId: crypto.randomUUID(), mode } });
  };
  const accept = (decision: 'accept' | 'request_changes') => {
    if (!detail?.run.control.canAccept || isCancelled(detail.run) || !detail.reportDigest || !reason.trim() || pending.current) return;
    void submit({ kind: 'acceptance', runId: detail.run.id, body: { requestId: crypto.randomUUID(), expectedRevision: detail.run.acceptance?.revision ?? 0,
      reportDigest: detail.reportDigest, decision, reason: reason.trim() } });
  };
  const prepareRetry = (command: OrchestrationCommand) => {
    const retryReason = retryReasons[command.id]?.trim();
    if (!detail || isCancelled(detail.run) || pending.current || !capability?.recovery?.retry || !command.recovery?.retryable || command.recovery.kind === 'unknown' || !retryReason) return;
    void submit({ kind: 'retry', runId: detail.run.id, body: { requestId: crypto.randomUUID(), commandId: command.id, reason: retryReason } });
  };
  const submitInput = (questionId: string) => {
    const text = inputDrafts[questionId]?.trim();
    if (!detail || isCancelled(detail.run) || pending.current || !capability?.userInput?.supported || !detail.run.userInputPolicy
      || !detail.userInputControls?.[questionId]?.canSubmit || !text) return;
    const expectedSubmissionCount = questionInputs(questionId, detail).length;
    if (expectedSubmissionCount > 1) return;
    void submit({ kind: 'inputs', runId: detail.run.id, body: { requestId: crypto.randomUUID(), questionId, expectedSubmissionCount, text } });
  };
  const cancel = () => {
    if (!detail || !capability?.cancellation?.supported || !detail.run.control.canCancel || isCancelled(detail.run)
      || !cancelReason.trim() || cancelReason.length > 2000) return;
    const supersedes = resumeIdentity(pending.current, detail.run.id);
    if (pending.current && !supersedes) return;
    void submit({ kind: 'cancel', runId: detail.run.id, body: { requestId: crypto.randomUUID(), reason: cancelReason.trim() }, ...(supersedes ? { supersedes } : {}) });
  };
  useEffect(()=>{if(focusedRunId){select(focusedRunId);setLegacyOpen(true);chooseType('text');}},[focusedRunId]);
  if (!active) return null;
  const lockedUI = busy || !!intent || !online || access !== 'ready' || !capability?.enabled;
  const supersedableResume = detail ? resumeIdentity(intent, detail.run.id) : undefined;
  const cancelLockedUI = busy || !!intent && !supersedableResume || !online || access !== 'ready' || !capability?.enabled;
  const cancelled = !!detail && isCancelled(detail.run);
  const uncertainCount = detail?.commands.filter(command => ['dispatching', 'acked', 'unknown'].includes(command.status)).length ?? 0;
  const pendingAction = intent?.kind === 'cancel' ? '永久取消此运行' : intent?.kind === 'inputs' ? '提交补充资料' : intent?.kind === 'retry' ? '准备重试' : intent?.kind === 'create' ? '创建协作任务' : intent?.kind === 'pause' ? '批次后暂停'
    : intent?.kind === 'acceptance' ? intent.body.decision === 'accept' ? '验收通过' : '记录修改意见'
    : intent?.body.mode === 'step' ? '执行下一批' : intent?.body.mode === 'reconcile' ? '核对执行状态' : '连续执行';
  const pendingObjective = intent?.kind === 'create' ? String(intent.body.objective ?? '新建任务')
    : runs.find(run => run.id === intent?.runId)?.objective ?? (detail?.run.id === intent?.runId ? detail?.run.objective : undefined) ?? `任务 ${intent?.runId?.slice(0, 8) ?? '未知'}`;
  const pendingTarget = pendingObjective.length > 100 ? pendingObjective.slice(0, 100) + '…' : pendingObjective;
  const pendingCommand = intent?.kind === 'retry' && detail?.run.id === intent.runId ? detail.commands.find(command => command.id === intent.body.commandId) : undefined;
  const pendingQuestion = intent?.kind === 'inputs' && detail?.run.id === intent.runId ? detail.clarifications?.find(question => question.id === intent.body.questionId) : undefined;
  const recoveryCommands = detail?.commands.filter(command => command.recovery && (command.recovery.kind !== 'none' || command.recovery.retryOf || command.recovery.supersededBy)) ?? [];
  return <section className={`orchestration-workspace ${focusedRunId?'agent-focus-legacy':''}`} aria-label={uiText('多 Agent 协作工作区')}>
    <header className="orchestration-heading"><div><h2>{uiText('一起完成一项任务')}</h2><p>{uiText('写下目标，查看进度，完成后确认结果。')}</p></div><button className="button" onClick={() => setReload(value => value + 1)} disabled={reading || !online}>{uiText('刷新协作记录')}</button></header>
    <div className="agent-task-types" role="group" aria-label={uiText('任务类型')}><button type="button" aria-label={uiText('文字任务')} aria-pressed={taskType==='text'} onClick={()=>chooseType('text')}>{uiText('文字任务')}<span>{uiText('分析、整理与写作')}</span></button><button type="button" aria-label={uiText('代码任务')} aria-pressed={taskType==='code'} onClick={()=>chooseType('code')}>{uiText('DSH 开发')}<span>{uiText('DeepSeek 规划、分配与验收')}</span></button><button type="button" aria-label={uiText('GPT 计划')} aria-pressed={taskType==='plans'} onClick={()=>chooseType('plans')}>{uiText('GPT 计划')}<span>{uiText('GPT 出方案，DSH 执行')}</span></button></div>
    <div hidden={taskType!=='plans'}><GptPlanWorkspace active={active&&taskType==='plans'}/></div>
    <div hidden={taskType!=='code'}><CodeProductWorkspace embedded active={taskType==='code'}/></div>
    <div hidden={taskType!=='text'}>
    {!online && <p className="orchestration-notice" role="status">{uiText('当前离线，显示上次读取的记录。操作不会自动重发。')}</p>}
    {access === 'loading' && <p role="status">{uiText('正在检查协作功能…')}</p>}
    {access === 'unsupported' && <div className="orchestration-empty" role="status"><h3>{uiText('这台电脑尚不支持多 Agent 协作')}</h3><p>{uiText('请先更新主机上的云舱。其他工作流仍可正常使用。')}</p></div>}
    {access === 'denied' && <div className="orchestration-empty" role="status"><h3>{uiText('当前连接没有协作权限')}</h3><p>{uiText('请先与这台电脑配对；如果已配对，请更新云舱并重新打开当前手机入口。')}</p></div>}
    {error && <p className="orchestration-error" role="alert">{uiText(error)}</p>}
    {notice && <p className="orchestration-notice" role="status">{uiText(notice)}</p>}
    {access === 'ready' && <>
      {!capability?.available && <p className="orchestration-notice" role="status">{capability?.reason || uiText('协作执行尚未就绪，可先查看已有记录。')}</p>}
      {capability?.enabled && <>
      {intent && <div className="orchestration-pending" role="status"><div><strong>{busy ? uiText('正在确认操作…') : uiText('上次操作结果待核对')}</strong><p><strong>{uiText('原操作：')}</strong>{pendingAction}<br/><strong>{uiText('原目标：')}</strong>{pendingTarget}{intent.kind === 'retry' && <><br/><strong>{uiText('原执行：')}</strong>{pendingCommand && detail ? commandTitle(pendingCommand, detail) + ' · ' : ''}{String(intent.body.commandId)}</>}{intent.kind === 'inputs' && <><br/><strong>{uiText('原问题：')}</strong>{pendingQuestion ? pendingQuestion.question.slice(0, 100) + (pendingQuestion.question.length > 100 ? '…' : '') + ' · ' : ''}{String(intent.body.questionId)}</>}</p><p>{uiText('不会自动重复提交。切换协作记录不会改变重试对象；重试仍使用这次操作的原请求标识。')}</p>{intent.kind === 'retry' && !capability.recovery?.retry && <p>{uiText('当前主机不支持准备重试，已保留这次未确认的操作。')}</p>}{intent.kind === 'inputs' && !capability.userInput?.supported && <p>{uiText('当前主机不支持提交补充资料，已保留这次未确认的操作。')}</p>}{intent.kind === 'cancel' && !capability.cancellation?.supported && <p>{uiText('当前主机不支持取消运行，已保留这次未确认的操作。')}</p>}{intent.supersedes && <p>{uiText('此前待核对操作：')}{intent.supersedes.mode === 'step' ? uiText('执行下一批') : intent.supersedes.mode === 'reconcile' ? uiText('核对执行状态') : uiText('连续执行')}{uiText('。已保存原请求标识；当前优先核对取消结果，不会重放此前执行请求。')}</p>}</div><button className="button" disabled={busy || !online || !capability?.enabled || intent.kind === 'retry' && !capability.recovery?.retry || intent.kind === 'inputs' && !capability.userInput?.supported || intent.kind === 'cancel' && !capability.cancellation?.supported} onClick={() => void submit(intent)}>{uiText('重试同一次操作')}</button></div>}
      {capability.smartTasks===1&&!focusedRunId&&<SmartTaskWorkspace active={active&&taskType==='text'} onOpenCodex={id=>{select(id);setLegacyOpen(true);setReload(v=>v+1);}}/>}
      {capability.smartTasks!==1&&<form className="orchestration-create" onSubmit={event => { event.preventDefault(); create(); }}>
        <label htmlFor="orchestration-objective">{uiText('你想完成什么？')}</label><textarea aria-label={uiText('协作目标')} id="orchestration-objective" value={objective} maxLength={16000} rows={3} placeholder={uiText('描述目标、提供必要数据，并说明你希望得到什么结果。')} disabled={busy || !!intent} onChange={event => setObjective(event.target.value)}/>
        <details className="agent-advanced"><summary>{uiText('高级设置')}</summary><label>{uiText('同时协作的助手数量')}<select aria-label={capability?.coordination?.strategy ? uiText('委派时的并行上限') : uiText('并行 worker 数量')} value={parallel} onChange={event => setParallel(Number(event.target.value))} disabled={lockedUI}>{Array.from({ length: Math.min(4, capability?.limits.maxParallelWorkers ?? 4) }, (_, index) => index + 1).map(value => <option value={value} key={value}>{value}{uiText(' 个')}</option>)}</select></label></details>
        <div className="agent-composer-footer"><span>{uiText('Codex 会按任务需要决定是否分工')}</span><button className="button primary" type="submit" disabled={lockedUI || !capability?.available || !objective.trim()}>{uiText('创建协作任务')}</button></div>
      </form>}
      {capability.smartTasks===1&&(runs.length>0||legacyOpen)&&<button className="button smart-legacy-title" aria-expanded={legacyOpen} onClick={()=>setLegacyOpen(v=>!v)}>{legacyOpen?uiText('收起历史协作'):uiText('历史协作记录')}</button>}
      <div hidden={capability.smartTasks===1&&!legacyOpen}>
      <div className="orchestration-layout">
        <aside className="orchestration-runs" aria-label={uiText('协作任务记录')}><h3>{uiText('协作记录 ')}<span>{runs.length}</span></h3>{!runs.length ? <p className="orchestration-muted">{uiText('还没有协作任务。先写下一个目标。')}</p> : <ul>{runs.map(run => <li key={run.id}><button type="button" className={selected === run.id ? 'selected' : ''} aria-current={selected === run.id ? 'true' : undefined} aria-label={uiText('查看协作任务：{0}', run.objective)} onClick={() => select(run.id)}><strong>{run.objective}</strong><span>{phaseName(run)}</span><small>{runProgress(run)} · {time(run.updatedAt)}</small></button></li>)}</ul>}</aside>
        <div className="orchestration-detail" aria-label={uiText('当前协作任务')}>
          {!detail ? <p className="orchestration-empty">{selected ? uiText('正在读取协作记录…') : uiText('选择一个协作任务，查看分工、结果与验收。')}</p> : <>
            <header className="orchestration-run-heading"><h3>{detail.run.objective.length > 160 ? detail.run.objective.slice(0,160) + '…' : detail.run.objective}</h3>{detail.run.objective.length > 160 && <details className="orchestration-objective"><summary>{uiText('完整任务目标')}</summary><p>{detail.run.objective}</p></details>}<div className="orchestration-badges"><span className="pill" role="status">{phaseName(detail.run)}</span><span>{uiText('主 Agent ')}{detail.run.mainTurns}{uiText(' 轮')}</span>{detail.run.strategy?.mode === 'direct' ? <span>{uiText('主 Agent 独立执行')}</span> : detail.run.leadPolicy && !detail.run.strategy ? <span>{cancelled ? uiText('未选择执行策略') : uiText('等待主 Agent 决策')}</span> : <span>{uiText('最多 ')}{detail.run.maxParallelWorkers}{uiText(' 个 worker 并行')}</span>}</div></header>
            <div className="orchestration-actions">
              <button className="button primary" disabled={lockedUI || cancelled || !detail.run.control.canResume} onClick={() => execute('continuous')}>{uiText('连续执行')}</button>
              <button className="button" disabled={lockedUI || cancelled || !detail.run.control.canResume} onClick={() => execute('step')}>{uiText('执行下一批')}</button>
              <button className="button" disabled={lockedUI || cancelled || !detail.run.control.canPause} onClick={() => { if (!pending.current && !cancelled) void submit({ kind: 'pause', runId: detail.run.id, body: { requestId: crypto.randomUUID() } }); }}>{uiText('批次后暂停')}</button>
              {capability.cancellation?.supported && <button className="button orchestration-cancel-button" disabled={cancelLockedUI || cancelled || !detail.run.control.canCancel} aria-expanded={cancelOpen && !cancelled} aria-controls="orchestration-cancel-form" onClick={() => setCancelOpen(value => !value)}>{uiText('取消运行')}</button>}
              {getAccessMode()==='local' && detail.run.control.canReconcile && <button className="button" disabled={lockedUI} onClick={() => execute('reconcile')}>{uiText('核对执行状态')}</button>}
            </div>
            <p className="orchestration-muted">{uiText('暂停会等待当前批次完成。')}{detail.run.gateway?.version===2?uiText('核对状态不会再次请求模型；已保存的提案可恢复合同内文件操作，并执行尚未启动的宿主测试。未知测试不会重跑。'):uiText('核对状态只确认已有执行结果，不会重新派发不确定的任务。')}</p>
            {cancelOpen && capability.cancellation?.supported && !cancelled && <form id="orchestration-cancel-form" className="orchestration-cancel-form" aria-label={uiText('取消当前运行')} onSubmit={event => { event.preventDefault(); cancel(); }}>
              <p>{uiText('永久停止当前协作运行：立即禁止派发新工作，已有记录保留，之后不能继续、重试或验收。正在执行的命令会尝试中断，是否已经结束仍需确认。')}</p>
              {supersedableResume && <p>{uiText('当前待核对操作：')}{supersedableResume.mode === 'step' ? uiText('执行下一批') : supersedableResume.mode === 'reconcile' ? uiText('核对执行状态') : uiText('连续执行')}{uiText('。已保存原请求标识；提交取消将优先处理本运行的取消，不再重放原执行请求。')}</p>}<label htmlFor="orchestration-cancel-reason">{uiText('取消原因')}</label><textarea id="orchestration-cancel-reason" rows={2} maxLength={2000} value={cancelReason} disabled={cancelLockedUI || !detail.run.control.canCancel} onChange={event => setCancelReason(event.target.value)} placeholder={uiText('简要说明为何不再继续这项任务。')}/>
              <button className="button orchestration-cancel-button" type="submit" disabled={cancelLockedUI || !detail.run.control.canCancel || !cancelReason.trim()}>{uiText('永久取消此运行')}</button>
            </form>}
            {cancelled && <section className="orchestration-cancellation" aria-label={uiText('取消记录')}><h4 role="status">{uncertainCount > 0 ? uiText('已取消，仍有 {0} 条执行待确认', uncertainCount) : detail.run.control.active || !detail.run.control.settled ? uiText('已取消，正在确认执行状态') : uiText('已取消，执行记录已收尾')}</h4>
              <p>{uiText('不会再派发新工作，也不能继续、重试、补充资料或验收。已有记录和报告保留为历史。')}</p>
              {(uncertainCount > 0 || detail.run.control.active || !detail.run.control.settled) && <p>{uiText('取消意图已生效，不代表远端执行已结束。可核对已有执行；迟到结果不会推进任务或生成新的产物。')}</p>}
              {detail.run.cancellation && <><p className="orchestration-muted">{time(detail.run.cancellation.requestedAt)}</p><h5>{uiText('取消原因')}</h5><StrategyText label={uiText('取消原因')} text={detail.run.cancellation.reason}/></>}
            </section>}
            {detail.run.finalReport && <section className="orchestration-report" aria-label={uiText('最终整合报告')}><h3>{uiText('最终整合报告')}</h3>{cancelled && <p className="orchestration-notice">{uiText('此报告保留为取消前的历史记录，不能再验收或继续执行。')}</p>}<ReportText text={detail.run.finalReport}/><h4>{uiText('主 Agent 的独立贡献')}</h4><ReportText text={detail.run.ownContribution ?? uiText('尚未提供')}/>
              <div className="orchestration-human-review"><h4>{uiText('你的最终验收')}</h4><p>{cancelled ? uiText('运行已取消，不再接受新的验收意见。') : detail.run.strategy?.mode === 'direct' ? uiText('这里记录你对主 Agent 独立完成报告的判断。') : uiText('主 Agent 已检查子任务；这里记录你对整合报告的判断。')}{uiText('修改意见不会自动重新打开或执行已结束的任务。')}</p>
                {detail.run.acceptance && <div className="orchestration-acceptance" role="status"><strong>{detail.run.acceptance.decision === 'accept' ? uiText('你已验收通过') : uiText('你已记录修改意见')}{uiText(' · 第 ')}{detail.run.acceptance.revision}{uiText(' 版验收')}</strong><p>{detail.run.acceptance.reason}</p><small>{time(detail.run.acceptance.createdAt)}</small></div>}
                <label htmlFor="orchestration-review-reason">{uiText('最终验收意见')}</label><textarea id="orchestration-review-reason" rows={3} maxLength={2000} value={reason} disabled={lockedUI || cancelled || !detail.run.control.canAccept} onChange={event => setReason(event.target.value)} placeholder={uiText('说明通过的依据，或记录需要修改的具体内容。')}/>
                <div className="orchestration-actions"><button className="button primary" disabled={lockedUI || cancelled || !detail.run.control.canAccept || !detail.reportDigest || !reason.trim()} onClick={() => accept('accept')}>{uiText('验收通过')}</button><button className="button" disabled={lockedUI || cancelled || !detail.run.control.canAccept || !detail.reportDigest || !reason.trim()} onClick={() => accept('request_changes')}>{uiText('记录修改意见')}</button></div>
              </div>
            </section>}
            {!cancelled && detail.run.control.phase === 'waiting-input' && <p className="orchestration-notice" role="status">{capability.userInput?.supported ? uiText('请在下方任务澄清记录中补充资料。提交后仍需选择执行方式，由主 Agent 审核；等待期间不会继续调用模型。') : uiText('当前主机未提供补料操作，可先查看已保存的任务与澄清记录。')}</p>}
            {detail.run.gateway&&<section className="orchestration-strategy" aria-label={uiText('执行器能力边界')}><h3>{uiText('执行器能力')}</h3><p>{uiText('主 Agent：Codex · Worker：DeepSeek（')}{detail.run.gateway.workerModel}）</p><p>{detail.run.gateway.version===2?uiText('Worker 提交有界代码提案；宿主按合同在隔离工作区写入、测试和发布。Worker 没有原生文件、shell 或网络工具权限。'):uiText('Worker 仅处理文本，不具备文件和工具权限。')}{uiText('取消会中止本机传输，不能确认服务端已停止。')}</p><p>{uiText('未知结果只按本地收据恢复；缺少收据时不能查询远端历史，也不会自动重放请求。')}</p></section>}
            {(detail.run.strategy || detail.run.leadPolicy) && <section className="orchestration-strategy" aria-label={uiText('主 Agent 执行策略')}>
              <h3>{uiText('执行策略 ')}<span className="pill muted">{detail.run.strategy?.mode === 'direct' ? uiText('独立完成') : detail.run.strategy?.mode === 'delegated' ? uiText('委派协作') : cancelled ? uiText('未选择执行策略') : uiText('等待主 Agent 决策')}</span></h3>
              {detail.run.strategy ? <details><summary>{uiText('查看分工理由')}</summary><dl>
                <dt>{uiText('选择理由')}</dt><dd><StrategyText label={uiText('选择理由')} text={detail.run.strategy.reason}/></dd>
                <dt>{uiText('整体验收标准')}</dt><dd><StrategyText label={uiText('整体验收标准')} text={detail.run.strategy.acceptance}/></dd>
                <dt>{uiText('主 Agent 保留工作')}</dt><dd><StrategyText label={uiText('主 Agent 保留工作')} text={detail.run.strategy.ownWork}/></dd>
              </dl></details> : <p className="orchestration-muted">{cancelled ? uiText('取消前尚未选择执行策略。') : uiText('开始执行后，主 Agent 将根据目标决定独立完成或委派协作，并记录理由与验收标准。')}</p>}
            </section>}
            <details className="agent-advanced"><summary>{uiText('用量与运行详情')}</summary><ExecutionMeasurements detail={detail} supported={capability.measurements?.version === 1} titleForCommand={command => commandTitle(command, detail)}/></details>
            {(detail.run.control.lastError || detail.run.blockedReason) && <details className="orchestration-diagnostics"><summary>{uiText('查看执行受阻信息')}</summary><code>{detail.run.control.lastError || detail.run.blockedReason}</code></details>}
            {recoveryCommands.length > 0 && <section className="orchestration-recovery" aria-label={uiText('执行恢复与重试历史')}>
              <h3>{uiText('执行恢复与重试历史')}</h3><p className="orchestration-muted">{cancelled ? uiText('运行已取消，只保留执行与重试历史。尚未确认的命令仅可核对，不再准备新尝试。') : uiText('准备重试只建立新尝试。原执行与产物继续保留，开始执行需要另行选择。')}</p>
              {recoveryCommands.map(command => {
                const recovery = command.recovery!;
                const retryable = !cancelled && !!capability?.recovery?.retry && recovery.retryable && recovery.kind !== 'unknown';
                const previous = detail.commands.find(value => value.id === recovery.retryOf);
                const successor = detail.commands.find(value => value.id === recovery.supersededBy);
                const terminalFailure = ['not_submitted', 'interrupted', 'failed'].includes(recovery.kind);
                return <article className="orchestration-recovery-command" key={command.id} aria-label={uiText('恢复记录：{0} · {1}', commandTitle(command, detail), command.id)}>
                  <header><h4>{commandTitle(command, detail)}</h4><span className="pill muted">{recoveryTitle(command, detail)}</span></header>
                  <p>{recoveryExplanation(command, detail)}</p>
                  <div className="orchestration-retry-chain">
                    {recovery.retryOf && <p>{uiText('重试来源：')}{previous ? commandTitle(previous, detail) : uiText('原执行')}<small>{recovery.retryOf}</small></p>}
                    {recovery.supersededBy && <p>{uiText('后续尝试：')}{successor ? commandTitle(successor, detail) : uiText('新的执行')}<small>{recovery.supersededBy}</small></p>}
                  </div>
                  {terminalFailure && <p className="orchestration-retry-budget">{cancelled ? uiText('取消后不可准备重试，历史预算保留。') : <>{command.kind === 'consultation' ? uiText('咨询执行预算：') : ''}{recovery.remainingAttempts <= 0 ? uiText('可用重试次数已用尽。') : uiText('剩余可准备次数：{0}', recovery.remainingAttempts)}{!recovery.retryable && recovery.remainingAttempts > 0 && ' ' + retryUnavailableReason(detail)}</>}</p>}
                  <details className="orchestration-source"><summary>{uiText('查看执行标识与原因')}</summary><dl><dt>{uiText('执行 ID')}</dt><dd>{command.id}</dd><dt>{uiText('执行状态')}</dt><dd>{uiText(({queued:'等待执行',dispatching:'提交中',acked:'已接收执行',unknown:'结果未确认',completed:'已完成',failed:'已结束，未完成目标'})[command.status])}</dd>{command.taskRevision !== null && <><dt>{uiText('计划版本')}</dt><dd>{command.taskRevision}</dd></>}{(recovery.reasonCode || command.errorCode) && <><dt>{uiText('原因代码')}</dt><dd>{recovery.reasonCode || command.errorCode}</dd></>}</dl></details>
                  {retryable && <form className="orchestration-retry-form" onSubmit={event => { event.preventDefault(); prepareRetry(command); }}>
                    <label htmlFor={`retry-reason-${command.id}`}>{uiText('重试理由 · ')}{commandTitle(command, detail)}</label><textarea id={`retry-reason-${command.id}`} rows={2} maxLength={2000} value={retryReasons[command.id] ?? ''} disabled={lockedUI} placeholder={uiText('简要说明重新尝试的理由，例如已修复执行环境。')} onChange={event => setRetryReasons(values => ({ ...values, [command.id]: event.target.value }))}/>
                    <button className="button" type="submit" disabled={lockedUI || !retryReasons[command.id]?.trim()}>{uiText('准备重试')}</button>
                  </form>}
                  {!cancelled && !capability?.recovery?.retry && recovery.retryable && <p className="orchestration-muted">{uiText('当前主机未提供准备重试操作，请先更新云舱。')}</p>}
                </article>;
              })}
            </section>}
            <ClarificationHistory detail={detail} inputEnabled={!!capability?.userInput?.supported} locked={lockedUI} drafts={inputDrafts}
              onDraft={(questionId, text) => setInputDrafts(values => ({ ...values, [questionId]: text }))} onSubmit={submitInput}/>
            <PeerHistory detail={detail}/>
            {(detail.tasks.length > 0 || detail.run.strategy?.mode !== 'direct') && <section aria-label={uiText('任务依赖与执行状态')} className="orchestration-task-section"><h3>{uiText('任务分工与主 Agent 验收')}</h3>{!detail.tasks.length && <p className="orchestration-muted">{cancelled ? uiText('运行已取消，未创建子任务。') : detail.run.strategy?.mode === 'delegated' ? uiText('主 Agent 已选择委派协作，尚未建立子任务。') : detail.run.leadPolicy ? uiText('执行后，主 Agent 将先判断是否需要委派。') : uiText('开始执行后，主 Agent 将决定分工与验收标准。')}</p>}
              {detail.tasks.map(task => <article className="orchestration-task" key={task.id} aria-label={uiText('子任务：{0}', task.taskKey)}>
                <header><h4>{task.taskKey}</h4><span className="pill muted">{taskState(task, detail)}</span></header>
                <div className="orchestration-badges"><span>{uiText('计划版本 ')}{task.revision}</span><span>{uiText('第 ')}{task.attempt}{uiText(' 次执行')}{roundSuffix(task.workerRound)}</span><span>{task.capability === 'verification' ? uiText('独立核验') : uiText('分析')}</span></div>
                <div className="orchestration-dependencies">{uiText('依赖：')}{task.dependsOnTaskIds.length ? task.dependsOnTaskIds.map(id => <span className="orchestration-dependency" key={id}>{detail.tasks.find(item => item.id === id)?.taskKey ?? uiText('未知任务')}</span>) : <span>{cancelled ? uiText('无') : taskClarification(task, detail) ? uiText('无；') + clarificationState(taskClarification(task, detail)!, detail) : uiText('无，可独立执行')}</span>}</div>
                <p className="orchestration-task-instruction">{task.instruction}</p><p className="orchestration-criteria"><strong>{uiText('验收标准：')}</strong>{task.acceptance}</p>
                {detail.events.filter(event => event.taskId === task.id && event.reason).map(event => <p className="orchestration-review" key={event.sequence}><strong>{event.decision === 'accept' ? uiText('主 Agent 接受') : event.decision === 'reject' ? uiText('主 Agent 要求返工') : event.type.includes('retry') ? uiText('重试理由') : event.type.includes('cancel') ? uiText('取消原因') : event.type.includes('clarification') ? uiText('澄清记录') : uiText('计划调整')}：</strong>{event.reason}{event.resultId && <small>{uiText('对应产物 ')}{event.resultId}</small>}</p>)}
                {detail.artifacts.filter(artifact => artifact.taskId === task.id).map(artifact => <details className="orchestration-artifact" key={artifact.id} open={artifact.id === task.resultId}><summary>{artifact.id === task.resultId ? uiText('当前产物') : uiText('历史产物')}{uiText(' · 计划版本 ')}{artifact.taskRevision}{uiText(' / 第 ')}{artifact.attempt}{uiText(' 次执行')}{roundSuffix(artifact.workerRound)}</summary><ArtifactText content={artifact.content}/>{artifact.dependencyBindings.length > 0 && <div className="orchestration-bindings"><strong>{uiText('使用的已验收输入')}</strong><ul>{artifact.dependencyBindings.map(binding => <li key={binding.taskId}>{detail.tasks.find(item => item.id === binding.taskId)?.taskKey ?? binding.taskId}{uiText(' · 版本 ')}{binding.taskRevision}{uiText(' / 第 ')}{binding.attempt}{uiText(' 次执行')}<small>{uiText('产物 ')}{binding.resultId}</small></li>)}</ul></div>}{!!artifact.clarificationBindings?.length && <div className="orchestration-bindings"><strong>{uiText('使用的澄清回复')}</strong><ul>{artifact.clarificationBindings.map(binding => {
                  const resolution = detail.userInputResolutions?.find(item => item.questionId === binding.questionId && item.sha256 === binding.sha256 && item.decision === 'answer');
                  const question = detail.clarifications?.find(item => item.id === binding.questionId && (item.sha256 === binding.sha256 || !!resolution));
                  const input = resolution && detail.userInputs?.find(item => item.id === resolution.inputId);
                  return <li key={binding.questionId}>{question ? question.question.slice(0, 120) + (question.question.length > 120 ? '…' : '') : uiText('历史澄清回复（当前记录不可用）')}{input && <span>{uiText(' · 第 ')}{input.sequence}{uiText(' 次补充资料已采纳')}</span>}<small>{uiText('问题 ')}{binding.questionId}</small><details className="orchestration-source"><summary>{uiText('查看使用的回复版本')}</summary><dl><dt>{uiText('问答 SHA-256')}</dt><dd>{binding.sha256}</dd>{resolution && <><dt>{uiText('审核记录 ID')}</dt><dd>{resolution.id}</dd><dt>{uiText('补充资料 ID')}</dt><dd>{resolution.inputId}</dd></>}</dl></details><PeerBindings bindings={question?.reply?.peerBindings ?? []} detail={detail}/></li>;
                })}</ul></div>}<details className="orchestration-source"><summary>{uiText('查看精确产物标识')}</summary><dl><dt>{uiText('产物 ID')}</dt><dd>{artifact.id}</dd><dt>SHA-256</dt><dd>{artifact.sha256}</dd></dl></details></details>)}
              </article>)}
            </section>}

          </>}
        </div>
      </div>
      </div>
      </>}
    </>}
    </div>
  </section>;
}
