import {uiText} from './language';
import {useState} from 'react';
import {rankWorkflows,workflowStepLabels,type WorkflowEntry,type WorkflowReuse} from '../shared/workflow-memory';

export function WorkflowLibrary({entries,query,selected,disabled,onUse,onHistory,expert=false}:{entries:WorkflowEntry[];query:string;selected:string;disabled:boolean;onUse:(entry:WorkflowEntry)=>void;onHistory:(id:string)=>void;expert?:boolean}){
 const [all,setAll]=useState(false);
 const ranked=rankWorkflows(entries,query),matched=ranked.filter(r=>r.matches.length);
 const shortlist=query.trim()&&matched.length?matched:ranked;
 const shown=all?ranked:shortlist.slice(0,3);
 return <section className="workflow-library workflow-library-simple" aria-label={uiText('工作流记忆库')}>
  <h4>{expert?uiText('代码专家怎样执行？'):uiText('谁来完成？')}</h4>
  <div className="workflow-library-grid">{shown.map(({entry:e})=><article className="workflow-memory-card" data-selected={selected===e.id} key={e.id}>
   <div className="workflow-memory-card-heading"><h4>{e.workerCount?`Codex + ${e.workerProvider==='deepseek-code'?'DeepSeek':uiText('协作助手')}`:expert?uiText('Codex 专家独立实现'):uiText('Codex 独立完成')}</h4>{selected===e.id&&<span className="workflow-local-badge">{uiText('已选择')}</span>}</div>
   <p>{e.workerCount?uiText('分工修改，由 Codex 检查并整合结果。'):uiText('由 Codex 完成修改和检查。')}</p>
   <span className="workflow-template-label">{e.label.replace(/^P\d+\s*/,'')} · {e.project?uiText('项目范围'):uiText('{0} 个文件', e.writeFiles.length)}</span>
   <button type="button" className={selected===e.id?'button primary':'button'} aria-pressed={selected===e.id} disabled={disabled} onClick={()=>onUse(e)}>{uiText('选用此方案')}</button>
   <details className="workflow-scope-details"><summary>{uiText('查看适用范围')}{e.history.accepted?uiText('与历史结果'):''}</summary>
    <p>{e.goal}</p>{e.writeFiles.map(f=><code key={f}>{f}<br/></code>)}
    <p>{uiText('基线 ')}{e.baseline} · {e.testFiles.length}{uiText(' 份最终测试。只允许修改上述文件。')}</p>
    <p>{e.steps.map(s=>workflowStepLabels[s]).join(' → ')}</p>
    <p>{uiText('已创建 ')}{e.history.created}{uiText(' · 最近决定为接受 ')}{e.history.accepted}{uiText(' · 要求修改 ')}{e.history.changesRequested}{uiText('。其余未验收，不按成功计算。')}</p>
    {e.history.latest&&<button type="button" className="button" disabled={disabled} onClick={()=>onHistory(e.history.latest!.jobId)}>{uiText('查看验收来源')}</button>}
   </details>
  </article>)}</div>
  {query.trim()&&!matched.length&&<p className="workflow-library-note">{uiText('没有明确文字匹配，请先核对方案的适用范围。')}</p>}
  {ranked.length>shown.length&&<button className="button" type="button" onClick={()=>setAll(true)}>{uiText('查看其他方案（共 ')}{ranked.length}{uiText(' 项）')}</button>}
  <p className="workflow-library-note">{uiText('仅支持这台电脑已登记的任务范围。选用方案不会开始执行。')}</p>
  <details className="workflow-memory-about"><summary>{uiText('关于方案复用')}</summary><p>{uiText('本地匹配 · 无模型调用。选用后启用成本记录、预算准入和最小上下文，可在高级设置中调整。复用合同步骤与历史验收引用，不复制旧代码或对话。匹配不代表任务适用或协作更划算。')}</p></details>
 </section>;
}
export function WorkflowReuseSummary({workflow}:{workflow:WorkflowReuse|undefined}){
 if(!workflow)return null;
 return <section className="code-economics" aria-label={uiText('本次工作流复用')}><h5>{uiText('本次工作流复用')}</h5><p>{workflow.steps.map(s=>workflowStepLabels[s]).join(' → ')}</p><p>{workflow.source?uiText('引用历史验收 {0} · 第 {1} 次决定；历史结果不替代本次验收。', workflow.source.jobId.slice(0,8), workflow.source.revision):uiText('这份合同尚无可引用的验收记录，本次只复用登记的步骤。')}</p><p>{uiText('主 Agent 首轮收到这份步骤摘要；不发送整个工作流库或旧对话。无 Worker 的合同隐藏委派和 Worker 评审工具，恢复、读取证据和最终测试工具始终保留。')}</p><p>{uiText('这是上下文组织策略；实际 token、耗时和费用以任务记录为准。')}</p></section>;
}
