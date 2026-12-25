import {interfaceLanguage, uiText} from './language';
import {TokenBreakdown} from './TokenBreakdown';
import {tokenBreakdown,sumTokenBreakdowns} from '../shared/token-breakdown';
import {useEffect,useState} from 'react';
import {apiGet,errorText} from './api';
import type {CodeProductDetail} from '../shared/code-product';
import {compareEconomics} from '../shared/economics-comparison';
import type {EconomicsPolicy,EconomicsReport} from '../shared/code-economics';

const number=(value:number)=>value.toLocaleString(interfaceLanguage());
const duration=(value:number|null)=>value===null?'未记录':value<1000?`${number(value)} 毫秒`:`${number(Math.round(value/1000))} 秒`;
const money=(value:number|null)=>value===null?'未知':`$${value.toFixed(6)}`;
const providerName={codex:'Codex',deepseek:'DeepSeek'};
const callState={reserved:'已预留，待结算',observed:'已有用量记录',unknown:'结果或用量未知',denied:'准入拒绝，未发出'};
const statusName={pass:'通过',fail:'未通过',unknown:'未知'};
export const defaultEconomicsPolicy:EconomicsPolicy={version:1,tokenLimit:2_000_000,maxRequests:16,elapsedMsLimit:900_000,reserveTokens:{codex:200_000,deepseek:16_000},contextMode:'minimal'};

export function EconomicsPolicyEditor({value,onChange,disabled,planningSupported=false,workflowSupported=false}:{value:EconomicsPolicy|undefined;onChange:(value:EconomicsPolicy|undefined)=>void;disabled:boolean;planningSupported?:boolean;workflowSupported?:boolean}){
 const set=(patch:Partial<EconomicsPolicy>)=>onChange({...value!,...patch});
 return <fieldset className="code-economics-policy" disabled={disabled}><legend>{uiText('成本记录与预算准入')}</legend>
  <label className="code-economics-toggle"><input type="checkbox" checked={!!value} onChange={e=>onChange(e.target.checked?{...defaultEconomicsPolicy,reserveTokens:{...defaultEconomicsPolicy.reserveTokens}}:undefined)}/>{uiText('启用成本记录与预算准入')}</label>
  {value&&<><div className="code-economics-fields">
   <label>{uiText('任务 token 准入上限')}<input aria-label={uiText('任务 token 准入上限')} type="number" min="1" step="1" required value={value.tokenLimit} onChange={e=>set({tokenLimit:Number(e.target.value)})}/></label>
   <label>{uiText('准入调用上限')}<input aria-label={uiText('准入调用上限')} type="number" min="1" step="1" required value={value.maxRequests} onChange={e=>set({maxRequests:Number(e.target.value)})}/></label>
   <label>{uiText('准入时间窗口（秒）')}<input aria-label={uiText('准入时间窗口（秒）')} type="number" min="1" step="1" required value={value.elapsedMsLimit/1000} onChange={e=>set({elapsedMsLimit:Number(e.target.value)*1000})}/></label>
   <label>{uiText('每个 Codex turn 预留 token')}<input aria-label={uiText('每个 Codex turn 预留 token')} type="number" min="1" step="1" required value={value.reserveTokens.codex} onChange={e=>set({reserveTokens:{...value.reserveTokens,codex:Number(e.target.value)}})}/></label>
   <label>{uiText('每次 DeepSeek POST 预留 token')}<input aria-label={uiText('每次 DeepSeek POST 预留 token')} type="number" min="1" step="1" required value={value.reserveTokens.deepseek} onChange={e=>set({reserveTokens:{...value.reserveTokens,deepseek:Number(e.target.value)}})}/></label>
   <label>{uiText('模型上下文')}<select aria-label={uiText('模型上下文')} value={value.contextMode} onChange={e=>set({contextMode:e.target.value as EconomicsPolicy['contextMode'],...(e.target.value==='full'?{planningMode:undefined,workflowMode:undefined}:{})})}><option value="minimal">{uiText('最小必要上下文')}</option><option value="full">{uiText('完整上下文（对照）')}</option></select></label>
   {planningSupported&&<label><input type="checkbox" checked={value.planningMode==='contract-v1'} disabled={value.contextMode!=='minimal'} onChange={e=>set({planningMode:e.target.checked?'contract-v1':undefined,...(!e.target.checked?{workflowMode:undefined}:{})})}/>{uiText('复用合同规划（不额外调用模型）')}</label>}
   {workflowSupported&&<label><input type="checkbox" checked={value.workflowMode==='reuse-v1'} disabled={value.contextMode!=='minimal'||!value.planningMode} onChange={e=>set({workflowMode:e.target.checked?'reuse-v1':undefined})}/>{uiText('复用工作流记忆与按需工具')}</label>}
   <label><input type="checkbox" checked={value.receiptMode==='compact-v1'} onChange={e=>set({receiptMode:e.target.checked?'compact-v1':undefined})}/>{uiText('压缩主 Agent 工具回执（保留完整证据）')}</label>
  </div><p>{uiText('在发出新调用前预留估算用量，未知结果继续占用预留。实际响应可能超过估算；这是新调用的准入限制，不是实际账单硬上限，也不会强制截断已在执行的调用。')}</p><p>{uiText('协作路由只记录建议，继续按已确认合同执行。未提供冻结价格表时，费用显示未知。')}</p></>}
 </fieldset>;
}
export function EconomicsPolicySummary({policy}:{policy:EconomicsPolicy|undefined}){
 if(!policy)return null;
 return <section aria-label={uiText('已冻结的成本与预算合同')}><h5>{uiText('已冻结的成本与预算合同')}</h5><p>{uiText('任务准入 ')}{number(policy.tokenLimit)}{uiText(' token · 最多 ')}{number(policy.maxRequests)}{uiText(' 次准入调用 · 时间窗口 ')}{duration(policy.elapsedMsLimit)}。</p><p>{uiText('每次预留：Codex ')}{number(policy.reserveTokens.codex)} / DeepSeek {number(policy.reserveTokens.deepseek)}{uiText(' token。上下文：')}{policy.contextMode==='minimal'?uiText('最小必要'):uiText('完整对照')}{uiText('。主 Agent 回执：')}{policy.receiptMode?uiText('摘要与按需读取'):uiText('完整（P23）')}{uiText('。合同规划：')}{policy.planningMode?uiText('复用已登记槽位，省略已结任务的重复说明'):uiText('原策略')}{uiText('。工作流：')}{policy.workflowMode?uiText('合同步骤与历史验收引用'):uiText('未启用')}{uiText('。路由仅观察，不改变合同分工。')}</p><p>{uiText('预留是估算，不是实际账单硬上限；未知用量不会按零处理。')}{policy.rates?.length?uiText('费用按本合同冻结的价格表估算。'):uiText('未提供冻结价格表，费用未知。')}</p></section>;
}
export function CodeEconomics({report}:{report:EconomicsReport|undefined}){
 const [filter,setFilter]=useState('all');
 if(!report)return <section className="code-economics" aria-label={uiText('成本与协作收益')}><h4>{uiText('成本与协作收益')}</h4><p>{uiText('此任务没有启用成本归因合同。旧记录保持原样，不补记为零成本或零分；原始执行用量仍可在下方查看。')}</p></section>;
 const {totals,quality,policy,routing}=report;
 const observed=report.calls.filter(c=>c.state==='observed');
 const filtered=report.calls.filter(c=>filter==='all'||(filter==='unknown'?(c.state==='unknown'||c.state==='reserved'):c.provider===filter));
 return <section className="code-economics" aria-label={uiText('成本与协作收益')}><h4>{uiText('成本与协作收益')}</h4>
  <dl className="code-economics-grid" aria-label={uiText('任务成本概览')}>
   <div><dt>{uiText('已记录 token')}</dt><dd>{number(totals.observedTokens)}</dd></div>
   <div><dt>{uiText('仍占用的预留 token')}</dt><dd>{number(totals.heldTokens)}</dd></div>
   <div><dt>{uiText('任务账本跨度')}</dt><dd>{duration(totals.wallMs)}</dd></div>
   <div><dt>{uiText('已记录用量的估算费用（USD）')}</dt><dd>{money(totals.estimatedCostUsd)}</dd></div>
  </dl>
  <p>{uiText('用量记录覆盖 ')}{observed.length} / {totals.admittedRequests}{uiText(' 次准入调用 · 未知 ')}{totals.unknownRequests}{uiText(' 次 · 拒绝准入 ')}{totals.deniedRequests}{uiText(' 次。已有记录仍可能不完整；取消不证明远端未计费。')}</p><p>{uiText('准入调用口径：Codex turn / DeepSeek POST。一个 Codex turn 可包含多次底层模型响应，不能将准入调用数当作实际模型请求数。已记录响应计量 ')}{number(report.calls.reduce((sum,call)=>sum+(call.responseCount??0),0))}{uiText(' 条；缺失响应计量的调用仍为未知。')}</p>
  <p className="code-economics-note">{uiText('账本跨度包含等待与恢复，不把并行耗时相加。调用跨度之和为 ')}{duration(totals.modelElapsedSumMs)}{uiText('，不能当作用户等待时间。费用来自已记录用量与冻结价格表，不是实际账单；已定价 ')}{totals.pricedCalls}{uiText(' 次调用。')}</p>
  <details><summary>{uiText('预算、价格与上下文记录')}</summary><EconomicsPolicySummary policy={policy}/><p>{uiText('用于准入的占用：')}{number(totals.chargedTokens)} / {number(policy.tokenLimit)}{uiText(' token；准入调用 ')}{totals.admittedRequests} / {policy.maxRequests}。</p><p>{uiText('准入提示字符（投递可能未知） ')}{number(totals.inputChars)}{uiText('；对应完整上下文字符 ')}{number(totals.fullInputChars)}{uiText('。字符差异不等于实际 token 或费用节省。')}</p>{policy.rates?.map((r,i)=><p key={i}>{providerName[r.provider]} / {r.model}{uiText(' · 每百万 token：输入 $')}{r.inputPerMillion}{uiText(' / 缓存输入 $')}{r.cachedInputPerMillion}{uiText(' / 输出 $')}{r.outputPerMillion}{uiText(' · 价格日期 ')}{r.asOf}{uiText(' · 来源 ')}{r.source}</p>)}</details>
  {report.contextReceipts&&<details><summary>{uiText('主 Agent 回执上下文（')}{report.contextReceipts.length}{uiText(' 条）')}</summary><p>{uiText('原始回执 ')}{number(report.contextReceipts.reduce((n,r)=>n+r.fullBytes,0))}{uiText(' 字节；已生成响应 ')}{number(report.contextReceipts.reduce((n,r)=>n+r.sentBytes,0))}{uiText(' 字节。完整证据仍可按哈希读取；生成不保证已送达，字节减少不等于 token 或费用减少。')}</p>{report.contextReceipts.map((r,i)=><p key={i}>{r.tool} · {r.commandId} · {number(r.fullBytes)} → {number(r.sentBytes)}{uiText(' 字节 · ')}{r.receiptHash}</p>)}</details>}
  <section aria-label={uiText('质量证据评分')}><h5>{uiText('质量证据评分')}</h5><div className="code-economics-score"><strong>{number(quality.score)} / 100</strong><span>{uiText('证据覆盖 ')}{number(quality.coverage)}% · {quality.accepted?uiText('所有证据检查通过'):uiText('仍有未通过或未知证据')}</span></div><p>{uiText('等权准则的保守分数：通过数 / 全部准则 × 100。通过 ')}{quality.passed}{uiText(' · 未通过 ')}{quality.failed}{uiText(' · 未知 ')}{quality.unknown}{uiText('。未知单列，不当作已通过；分数不是正确率，也不是模型能力排名。')}</p><ul>{quality.checks.map(c=><li key={c.id}>{c.id} · {statusName[c.status]}{uiText(' · 证据来源 ')}{c.source}</li>)}</ul><p className="code-economics-note">{uiText('宿主测试、主 Agent 判断和操作者验收分别保留。必须结合最终接受、失败与未知项判断结果，不能仅凭分数判定正确。')}</p></section>
  <section aria-label={uiText('Provider 成本归因')}><h5>{uiText('Provider 成本归因')}</h5><div className="code-economics-table-wrap"><table><thead><tr><th>{uiText('执行器')}</th><th>{uiText('准入调用')}</th><th>{uiText('非缓存输入 / 缓存输入 / 输出')}</th><th>{uiText('已记录 token')}</th><th>{uiText('估算 USD')}</th></tr></thead><tbody>{(['codex','deepseek'] as const).map(provider=>{const calls=report.calls.filter(c=>c.provider===provider&&c.state!=='denied');if(!calls.length)return null;const known=calls.filter(c=>c.tokens!==null),sum=(field:'tokens'|'inputTokens'|'cachedInputTokens'|'outputTokens')=>known.some(c=>c[field]===null)?'未知':number(known.reduce((n,c)=>n+c[field]!,0));return <tr key={provider}><th>{providerName[provider]}</th><td>{calls.length}{uiText('（有用量 ')}{known.length}）</td><td>{known.length?`${known.every(c=>c.inputTokens!==null&&c.cachedInputTokens!==null)?number(known.reduce((n,c)=>n+c.inputTokens!-c.cachedInputTokens!,0)):uiText('未知')} / ${sum('cachedInputTokens')} / ${sum('outputTokens')}`:uiText('未知')}</td><td>{known.length?sum('tokens'):uiText('未知')}</td><td>{calls.every(c=>c.costUsd!==null&&c.state==='observed')?money(calls.reduce((n,c)=>n+c.costUsd!,0)):uiText('未知或不完整')}</td></tr>;})}</tbody></table></div><p>{uiText('总 token 为输入加输出；缓存输入是输入子集，不重复相加。所有重试和修复轮次都保留。')}</p></section>
  <section className="code-economics-routing" aria-label={uiText('协作路由观察')}><h5>{uiText('协作路由 · 仅观察')}</h5><p>{uiText('建议：')}{routing.recommended==='direct'?uiText('主 Agent 直接执行'):uiText('委派协作')}{uiText(' · 实际：')}{routing.actual??uiText('尚未记录')}。</p><ul>{routing.reasons.map((reason,i)=><li key={i}>{uiText(reason)}</li>)}</ul><p>{uiText('建议不改变已确认合同或实际执行。下方可选择同条件单 Agent 对照；仅凭路由建议不能断言多 Agent 更划算。')}</p></section>
  <details><summary>{uiText('调用追踪与准入日志（')}{report.calls.length}{uiText(' 条）')}</summary><label>{uiText('调用记录筛选')}<select aria-label={uiText('调用记录筛选')} value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">{uiText('全部调用')}</option><option value="codex">Codex</option><option value="deepseek">DeepSeek</option><option value="unknown">{uiText('未知与待结算')}</option></select></label>
   {filtered.map(call=><details className="code-economics-trace" key={call.key}><summary>{providerName[call.provider]} · {call.role}{uiText(' · 第 ')}{call.round}{uiText(' 轮 · ')}{uiText(callState[call.state])}</summary><dl><dt>{uiText('命令 / 调用')}</dt><dd>{call.commandId} / {call.key}</dd><dt>{uiText('请求模型（价格按冻结报价估算）')}</dt><dd>{call.model}</dd><dt>{uiText('已记录 token / 预留 token')}</dt><dd>{call.tokens===null?uiText('未知'):number(call.tokens)} / {number(call.reservedTokens)}</dd><dt>{uiText('调用账本跨度 / 估算费用')}</dt><dd>{duration(call.finishedAt===null?null:call.finishedAt-call.startedAt)} / {money(call.costUsd)}</dd><dt>{uiText('已记录响应计量')}</dt><dd>{call.responseCount===null||call.responseCount===undefined?uiText('未记录'):number(call.responseCount)}</dd><dt>{uiText('本地开始记录')}</dt><dd>{new Date(call.startedAt).toLocaleString(interfaceLanguage())}</dd><dt>{uiText('准入 / 完整提示字符')}</dt><dd>{number(call.inputChars)} / {number(call.fullInputChars)}</dd><dt>{uiText('提示 SHA-256')}</dt><dd>{call.inputHash}</dd>{call.reason&&<><dt>{uiText('记录原因')}</dt><dd>{call.reason}</dd></>}</dl></details>)}
   <h5>{uiText('准入事件')}</h5>{report.events.map((event,i)=><p key={`${event.key}:${i}`}>{new Date(event.at).toLocaleString(interfaceLanguage())} · {event.type} · {event.key}{event.reason&&` · ${event.reason}`}</p>)}
  </details>
 </section>;
}

export function EconomicsComparison({current,jobs}:{current:CodeProductDetail;jobs:{id:string;objective:string;status:string}[]}){
 const [selected,setSelected]=useState(''),[baseline,setBaseline]=useState<CodeProductDetail|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(false);
 useEffect(()=>{setSelected('');setBaseline(null);setError('');},[current.id]);
 useEffect(()=>{let live=true;setBaseline(null);setError('');if(!selected||selected===current.id){setLoading(false);return;}setLoading(true);void apiGet<CodeProductDetail>(`/api/orchestration/code/jobs/${encodeURIComponent(selected)}`).then(value=>{if(live)setBaseline(value);}).catch(e=>{if(live)setError(errorText(e));}).finally(()=>{if(live)setLoading(false);});return()=>{live=false;};},[selected,current.id]);
 const comparison=baseline?compareEconomics(current,baseline):null;
 const ratio=(value:number|null)=>value===null?'无法比较':`${number(Math.round(value*100)/100)} 倍`;
 return <section className="code-economics" aria-label={uiText('同任务单 Agent 对照')}><h4>{uiText('同任务单 Agent 对照')}</h4><label>{uiText('选择单 Agent 基线任务')}<select aria-label={uiText('选择单 Agent 基线任务')} value={selected} onChange={e=>setSelected(e.target.value)}><option value="">{uiText('尚未选择对照')}</option>{jobs.filter(j=>j.id!==current.id).map(j=><option value={j.id} key={j.id}>{j.objective.slice(0,100)} · {j.status} · {j.id.slice(0,8)}</option>)}</select></label>
 <p>{uiText('对照要求相同目标、源码基线、测试、评审准则和上下文模式，双方最终文件树已验证且操作者已接受，基线必须直接执行。仅查看现有记录，不创建或重跑任务。')}</p>
 {loading&&<p role="status">{uiText('正在读取对照记录…')}</p>}{error&&<p role="alert">{uiText(error)}</p>}
 {comparison&&<>{!comparison.comparable?<p>{uiText('当前两条记录不可直接比较：')}{comparison.reasons.join('；')}</p>:<><dl className="code-economics-grid"><div><dt>{uiText('当前 / 单 Agent 已记录 token')}</dt><dd>{ratio(comparison.tokensRatio)}</dd></div><div><dt>{uiText('当前 / 单 Agent 账本跨度')}</dt><dd>{ratio(comparison.wallRatio)}</dd></div><div><dt>{uiText('当前 / 单 Agent 估算费用')}</dt><dd>{ratio(comparison.costRatio)}</dd></div></dl>{comparison.reasons.length>0&&<p>{comparison.reasons.join('；')}</p>}</>}<p>{uiText('比值低于 1 表示本次记录较少，高于 1 表示较多。这只是一个配对样本的描述，不能证明协作带来因果收益或通用质量提升；缺失用量、价格或边界时不计算对应比值。')}</p></>}
 </section>;
}

/** The useful totals first; the full ledger remains available in a disclosure. */
export function CodeCostSummary({report}:{report:EconomicsReport|undefined}){
 if(!report)return <p className="orchestration-muted">{uiText('此任务未启用用量记录，可展开运行详情查看已有信息。')}</p>;
 return <section className="agent-cost-summary" aria-label={uiText('任务用量概览')}><div><span>{uiText('已记录用量')}</span><strong>{number(report.totals.observedTokens)} <small>token</small></strong></div><div><span>{uiText('任务耗时')}</span><strong>{duration(report.totals.wallMs)}</strong></div><div><span>{uiText('估算费用')}</span><strong>{report.totals.estimatedCostUsd===null?uiText('暂无法估算'):money(report.totals.estimatedCostUsd)}</strong></div><TokenBreakdown value={sumTokenBreakdowns(report.calls.filter(c=>c.state!=='denied').map(c=>tokenBreakdown(c)))}/><p>{report.totals.unknownRequests?uiText('还有 {0} 次调用的用量待确认。', report.totals.unknownRequests):uiText('用量来自已记录的模型调用。')}{uiText(' 时间包含等待与恢复，费用不等于实际账单。')}</p></section>;
}
