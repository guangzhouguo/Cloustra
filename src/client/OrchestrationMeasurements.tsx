import {interfaceLanguage, uiText} from './language';
import type { OrchestrationCommand, OrchestrationDetail, OrchestrationTokenUsage } from '../shared/orchestration';

const number = (value: number) => value.toLocaleString(interfaceLanguage());
const timestamp = (value: number | null) => value === null ? '未记录' : new Date(value).toLocaleString(interfaceLanguage());
const duration = (value: number | null) => {
  if (value === null) return '暂无可计算跨度';
  if (value < 1000) return `${number(value)} 毫秒`;
  const seconds = Math.floor(value / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} 分 ${seconds % 60} 秒` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分 ${seconds % 60} 秒`;
};
const usageNames = { observed: '已有部分记录', unavailable: '暂未取得用量', not_started: '尚未提交', pending: '用量待记录' };
const commandStates = { queued: '等待执行', dispatching: '提交中', acked: '已接收执行', unknown: '执行结果未确认', completed: '已完成', failed: '已结束，未完成目标' };

function TokenCounts({ tokens }: { tokens: OrchestrationTokenUsage }) {
  return <dl className="orchestration-measurement-grid">
    <div><dt>{uiText('已记录 token')}</dt><dd>{number(tokens.totalTokens)}</dd></div>
    <div><dt>{uiText('非缓存输入 token')}</dt><dd>{number(tokens.inputTokens-tokens.cachedInputTokens)}</dd></div>
    <div><dt>{uiText('输出 token')}</dt><dd>{number(tokens.outputTokens)}</dd></div>
    <div><dt>{uiText('缓存输入（输入子集）')}</dt><dd>{number(tokens.cachedInputTokens)}</dd></div>
    <div><dt>{uiText('推理输出（输出子集）')}</dt><dd>{number(tokens.reasoningOutputTokens)}</dd></div>
  </dl>;
}

export function ExecutionMeasurements({ detail, supported, titleForCommand }: {
  detail: OrchestrationDetail;
  supported: boolean;
  titleForCommand: (command: OrchestrationCommand) => string;
}) {
  const measurements = detail.measurements;
  if (!measurements) return <section className="orchestration-measurements" aria-label={uiText('执行与用量记录')}>
    <h3>{uiText('执行与用量记录')}</h3><p className="orchestration-muted">{supported ? uiText('当前记录尚未提供计量数据，不能按零用量计算。') : uiText('当前主机尚未提供执行计量，无法判断 token 用量。')}</p>
  </section>;
  const { counts, usage } = measurements;
  const mainCommands = detail.commands.filter(command => command.role === 'main');
  return <section className="orchestration-measurements" aria-label={uiText('执行与用量记录')}>
    <h3>{uiText('执行与用量记录')}</h3>
    <p className="orchestration-muted">{uiText('以下为服务端已保存的执行与响应记录，只读展示；刷新不会重新执行任务或主动补采用量。')}</p>
    <dl className="orchestration-measurement-grid" aria-label={uiText('执行数量')}>
      <div><dt>{uiText('执行记录')}</dt><dd>{number(counts.commands)}</dd></div>
      <div><dt>{uiText('主 Agent')}</dt><dd>{number(counts.main)}</dd></div>
      <div><dt>{uiText('任务 worker')}</dt><dd>{number(counts.worker)}</dd></div>
      <div><dt>{uiText('Peer 咨询')}</dt><dd>{number(counts.consultation)}</dd></div>
      <div><dt>{uiText('其中重试执行')}</dt><dd>{number(counts.retries)}</dd></div>
      <div><dt>{uiText('已关联远端轮次')}</dt><dd>{number(counts.knownTurns)}</dd></div>
      {counts.localRequestBindings!==undefined&&<div><dt>{uiText('已关联本地请求')}</dt><dd>{number(counts.localRequestBindings)}</dd></div>}
      <div><dt>{uiText('提交与否未确认')}</dt><dd>{number(counts.uncertainSubmissions)}</dd></div>
      <div><dt>{uiText('尚未提交')}</dt><dd>{number(counts.neverSubmitted)}</dd></div>
    </dl>
    <p className="orchestration-muted">{uiText('执行记录含等待和重试；已关联轮次也可能尚未收尾。这些数量不是底层模型请求次数。')}</p>
    <div className="orchestration-measurement-usage" aria-label={uiText('已记录用量')}>
      <h4>{uiText('服务端已记录 token（可能不完整）')}</h4>
      {usage.tokens ? <TokenCounts tokens={usage.tokens}/> : <p>{uiText('尚无可用的 token 记录，不能按 0 计算。')}</p>}
      <p>{uiText('记录覆盖：')}{number(usage.coverage.observed)}{uiText(' 条执行已有记录，')}{number(usage.coverage.unavailable)}{uiText(' 条暂未取得，')}{number(usage.coverage.pending)}{uiText(' 条待记录，')}{number(usage.coverage.notStarted)}{uiText(' 条尚未提交。')}</p>
      <p className="orchestration-muted">{uiText('已保存 ')}{number(usage.responseCount)}{uiText(' 条响应计量。已有记录仍可能不完整；总数仅为输入加输出，缓存与推理为其中子集，不重复相加。这里不是完整用量或实际账单，未换算费用。')}</p>
    </div>
    <p className="orchestration-muted">{uiText('本地账本记录跨度从提交记录到收尾记录，包含等待与恢复时间，不是模型执行延迟；缺少任一边界时不计算，也不将并行跨度相加为运行耗时。')}</p>
    {measurements.commands.length > 0 && <div className="orchestration-measurement-commands" aria-label={uiText('逐条执行计量')}>
      {measurements.commands.map(measurement => {
        const command = detail.commands.find(item => item.id === measurement.commandId);
        const title = command ? command.role === 'main' ? `主 Agent · 第 ${mainCommands.indexOf(command) + 1} 条执行` : titleForCommand(command) : '历史执行';
        return <details className="orchestration-measurement-command" key={measurement.commandId}>
          <summary><span>{title}{command?.recovery?.retryOf && <span className="orchestration-measurement-retry">{uiText(' · 重试执行')}</span>}</span><span className="pill muted">{usageNames[measurement.usageStatus]}</span></summary>
          <dl className="orchestration-measurement-grid">
            {measurement.providerId&&<div><dt>{uiText('执行器')}</dt><dd>{measurement.providerId==='deepseek-code'?uiText('DeepSeek 受控代码'):measurement.providerId==='deepseek-chat'?'DeepSeek Chat':'Codex'}</dd></div>}
            {measurement.bindingKind&&<div><dt>{uiText('记录类型')}</dt><dd>{measurement.bindingKind==='local-request'?uiText('本地请求，不是远端会话轮次'):uiText('原生会话轮次')}</dd></div>}
            <div><dt>{uiText('执行状态')}</dt><dd>{command ? commandStates[command.status] : uiText('当前记录不可用')}</dd></div>
            <div><dt>{uiText('本地账本记录跨度')}</dt><dd>{duration(measurement.ledgerElapsedMs)}</dd></div>
            <div><dt>{uiText('已记录响应')}</dt><dd>{number(measurement.responseCount)}</dd></div>
          </dl>
          {measurement.tokens ? <TokenCounts tokens={measurement.tokens}/> : <p className="orchestration-muted">{measurement.usageStatus === 'not_started' ? uiText('此执行尚未提交，没有远端用量记录。') : uiText('此执行尚无可用的 token 记录，用量未知。')}</p>}
          {measurement.usageStatus === 'observed' && measurement.reasonCode && <p className="orchestration-muted">{uiText('保留已有记录；最近读取未取得更多用量，不能据此认定用量已完整。')}</p>}
          <dl className="orchestration-measurement-source">
            <dt>{uiText('提交记录时间')}</dt><dd>{timestamp(measurement.submittedAt)}</dd>
            <dt>{uiText('收尾记录时间')}</dt><dd>{timestamp(measurement.recordedFinishedAt)}</dd>
            <dt>{uiText('最近计量读取')}</dt><dd>{timestamp(measurement.lastReadAt)}</dd>
            <dt>{uiText('执行标识')}</dt><dd>{measurement.commandId}</dd>
            {measurement.usageSource&&<><dt>{uiText('用量来源')}</dt><dd>{measurement.usageSource}</dd></>}
            {measurement.sourceVersion && <><dt>{uiText('记录来源版本')}</dt><dd>{measurement.sourceVersion}</dd></>}
            {measurement.reasonCode && <><dt>{uiText('计量状态代码')}</dt><dd>{measurement.reasonCode}</dd></>}
          </dl>
        </details>;
      })}
    </div>}
  </section>;
}
