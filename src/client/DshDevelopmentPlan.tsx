import {uiText} from './language';
import type {DshLeadSummary} from '../shared/dsh-lead';
import './dsh-development.css';

const strategies={direct:'独立执行','single-worker':'单助手协作','serial-workers':'按顺序协作','parallel-workers':'并行协作'};
export function DshDevelopmentPlan({lead}:{lead:Pick<DshLeadSummary,'developmentPlan'|'developmentReview'>}){
 const plan=lead.developmentPlan;if(!plan)return null;
 return <section className="dsh-development-plan" aria-label={uiText('DeepSeek 开发计划')}>
  <div className="dsh-development-heading"><strong>{uiText('执行计划')}</strong><span>{{simple:uiText('简单'),moderate:uiText('中等'),complex:uiText('复杂')}[plan.complexity]}{uiText('任务 · ')}{strategies[plan.strategy]}</span></div>
  <p>{plan.rationale}</p>
  <ol className="dsh-development-assignments">
   {plan.workers.map((w,i)=><li key={w.slot}><span>{plan.strategy==='parallel-workers'?uiText('并行任务'):uiText('任务 {0}', i+1)} · {w.slot}</span><p>{w.goal}</p></li>)}
   <li><span>{plan.harnessId==='codex'?'Codex':plan.harnessId}{uiText(' · 实现与集成')}</span><p>{plan.mainGoal}</p></li>
  </ol>
  <h5>{uiText('DeepSeek 验收标准')}</h5>
  <ul className="dsh-development-checks">{plan.evaluation.map(e=>{const check=lead.developmentReview?.checks.find(c=>c.id===e.id);return <li key={e.id} data-result={check?.status??'pending'}><div><strong>{e.criterion}</strong><span>{check?{passed:uiText('通过'),failed:uiText('未通过'),unknown:uiText('待核实')}[check.status]:uiText('等待执行')}</span></div><p>{e.method}</p>{check&&<><p>{check.explanation}</p><details><summary>{uiText('查看依据')}</summary><ul>{check.evidenceRefs.map(ref=><li key={ref}><code>{ref}</code></li>)}</ul></details></>}</li>;})}</ul>
  <p className="orchestration-muted">{uiText('验收意见由 DeepSeek 根据已保存的测试、产物和报告作出；证据不足会暂停交付。')}</p>
 </section>;
}
