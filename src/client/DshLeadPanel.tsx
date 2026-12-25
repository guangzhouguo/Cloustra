import {interfaceLanguage, uiText} from './language';
import type {DshLeadSummary} from '../shared/dsh-lead';
import {DshDevelopmentPlan} from './DshDevelopmentPlan';
export function dshStatus(lead:DshLeadSummary){if(lead.developmentPlan&&lead.status==='completed')return 'DeepSeek 验收通过，等待确认交付';if(lead.developmentPlan&&lead.status==='reviewing')return 'DeepSeek 正在逐项验收';return ({ready:'等待开始',planning:'DeepSeek 正在处理',expert:lead.expertLabel?lead.expertLabel+' 正在协作':'Codex 专家正在处理',reviewing:'DeepSeek 正在汇总',needs_input:'待你补充信息',paused:'已暂停，等待继续',completed:'已完成，等待验收',blocked:'执行受阻，请查看原因',unknown:'结果未知，等待核对',cancelled:lead.cancelPending?'正在核对停止状态':'已停止'})[lead.status];}
export function DshLeadPanel({lead,showAnswer=false,compact=false,showPlan=true,showFailure=true}:{lead:DshLeadSummary;showAnswer?:boolean;compact?:boolean;showPlan?:boolean;showFailure?:boolean}){
 const usage=lead.rounds.flatMap(r=>r.usage),known=usage.filter(u=>u.totalTokens!==null),total=known.reduce((sum,u)=>sum+u.totalTokens!,0);
 const complete=lead.rounds.length>0&&lead.rounds.every(r=>r.state==='received'&&!r.error&&!r.incompleteUsage)&&known.length===usage.length&&usage.length>0;
 const failure=showFailure&&lead.failure?<section aria-label={uiText('DSH 受阻诊断')}><h4>{uiText('执行受阻，请查看原因')}</h4><p>{uiText(({protocol:'响应协议',contract:'任务合同',evidence:'执行证据',storage:'宿主保存',execution:'执行过程'} as const)[lead.failure.category])} · {lead.failure.code}</p><p>{uiText('阶段：')}{lead.failure.phase==='plan'?uiText('计划决策'):uiText('结果核查')}{lead.failure.fieldPaths.length?uiText(' · 字段：')+lead.failure.fieldPaths.join('、'):''}</p><details><summary>{uiText('失败回执标识')}</summary><p>{uiText('轮次：')}<code>{lead.failure.roundId}</code></p>{lead.failure.expertState&&<p>{uiText('专家记录：')}{lead.failure.expertState}</p>}{lead.failure.reviewedDigest&&<p>{uiText('核查版本：')}<code>{lead.failure.reviewedDigest}</code></p>}</details></section>:null;
 if(compact)return <>{failure}{showPlan&&<DshDevelopmentPlan lead={lead}/>}<details className="dsh-compact"><summary>{uiText('参与者、进度与用量')}</summary><DshLeadPanel lead={lead} showPlan={false} showFailure={false}/></details></>;
 return <section className="dsh-lead-panel" aria-label={uiText('DeepSeek 主 Agent')}>
  <p className="dsh-lead-role"><strong>{uiText('DeepSeek 主导')}</strong><span>{uiText('DSH 运行 · ')}{lead.expertLabel??uiText('Codex 按需协助')}</span></p>
  <p role="status">{uiText(dshStatus(lead))}</p>{failure}
  {showPlan&&<DshDevelopmentPlan lead={lead}/>}
  {lead.message&&lead.status!=='completed'&&<p className="agent-result-text">{lead.message}</p>}
  {showAnswer&&lead.answer&&<div className="agent-result-text" aria-label={uiText('主 Agent 总结')}>{lead.answer}</div>}
  <div className="agent-cost-summary"><div><span>{uiText('主 Agent 已记录用量')}</span><strong>{known.length?total.toLocaleString(interfaceLanguage())+' token':lead.rounds.length?uiText('待确认'):uiText('尚未调用')}</strong></div><div><span>{uiText('DSH 决策')}</span><strong>{lead.rounds.length}{uiText(' / 2 次')}</strong></div><div><span>{uiText('任务经过时间')}</span><strong>{lead.startedAt?Math.max(0,Math.round(((lead.finishedAt??Date.now())-lead.startedAt)/1000))+uiText(' 秒'):'—'}</strong></div></div>
  <p className="orchestration-muted">{uiText('以上仅为主 Agent 用量')}{lead.rounds.length&&!complete?uiText('，记录可能不完整'):''}{uiText('；专家用量另列，费用暂无法完整估算。')}</p>
  <details className="agent-technical-details"><summary>{uiText('主 Agent 的判断与记录')}</summary>
   <p>{uiText('模型 ')}{lead.model}{uiText('。最多两次 DSH 决策、一次专家协作委派；代码专家按已确认合同执行。未知结果不自动重试。')}</p>
   {lead.rounds.map(r=><p key={r.id}>{r.phase==='plan'?uiText('理解与处理'):uiText('结果汇总')} · {r.state} · {r.finishedAt?Math.round((r.finishedAt-r.startedAt)/1000)+uiText(' 秒'):uiText('尚未结束')}{r.error&&' · '+r.error}</p>)}
   {usage.map((u,i)=><p key={i}>{uiText('请求 ')}{i+1}{uiText('：未缓存输入 ')}{u.inputTokens}{uiText(' · 缓存读取 ')}{u.cacheReadTokens??uiText('未知')}{uiText(' · 缓存写入 ')}{u.cacheWriteTokens??uiText('未知')}{uiText(' · 输出 ')}{u.outputTokens}{uiText('。这些分类互不重叠。')}</p>)}
   <ol>{lead.events.map((e,i)=><li key={i}>{new Date(e.at).toLocaleTimeString(interfaceLanguage())} · {e.message}</li>)}</ol>
  </details>
 </section>;
}
