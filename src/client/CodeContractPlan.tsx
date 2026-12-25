import {interfaceLanguage, uiText} from './language';
import type {ContractPlan} from '../shared/contract-plan';
export function CodeContractPlan({plan}:{plan:ContractPlan|undefined}){
 if(!plan)return null;
 return <section aria-label={uiText('低开销合同规划')} className="code-economics">
  <h5>{uiText('复用已登记合同 · 无额外模型调用')}</h5>
  <p>{plan.decision==='direct'?uiText('此合同没有 Worker 槽位，由主 Agent 实现和验收。'):uiText('已列出合同内的候选分工，由主 Agent 根据目标判断是否需要委派。文件分开不代表任务相互独立。')}</p>
  <ul>{plan.slots.map(s=><li key={`${s.actor}:${s.key}`}>{s.actor==='main'?uiText('主 Agent'):`Worker ${s.key}`}：{s.writeFiles.join('、')}{uiText('；测试：')}{s.testFiles.join('、')}</li>)}</ul>
  <p>{uiText('按全部声明槽位各执行一次估算：')}{plan.budget.estimatedRequests}{uiText(' 次准入调用，预留合计 ')}{plan.budget.estimatedReservedTokens.toLocaleString(interfaceLanguage())} token。{plan.budget.fits?uiText('估算落在当前预算内。'):uiText('估算超过当前预算，请检查分工或预算。')}</p>
  {plan.comparison&&plan.comparison.additionalRequests>0&&<p>{uiText('单独执行预计 ')}{plan.comparison.directRequests}{uiText(' 次准入调用；使用全部助手预计增加 ')}{plan.comparison.additionalRequests}{uiText(' 次。DeepSeek 规划和复核另计。')}{plan.comparison.workersWithoutSeparateTests.length>0&&uiText('以下助手缺少单独登记的测试：')+plan.comparison.workersWithoutSeparateTests.join('、')+'。'}</p>}
  {!!plan.comparison?.workerOnlyFiles?.length&&<p>{uiText('当前合同中仅助手可写：')}{plan.comparison.workerOnlyFiles.join('、')}{uiText('。若这些文件必须修改，可在开始前重新预览单独执行方案。')}</p>}
  <p>{uiText('估算不含返工，不保证最终费用或耗时；每次实际调用仍单独准入。Worker 使用冻结基线，不读取其他 Agent 尚未集成的修改。主 Agent 仍参与实现、审查和最终测试。')}</p>
  <p>{uiText('规划只复用现有合同，不生成新的写入权限或自动派发。已验收任务的重复说明会从新提示中省略，完整审计与失败反馈仍保留。')}</p>
 </section>;
}
