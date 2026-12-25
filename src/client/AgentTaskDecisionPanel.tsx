import {uiText} from './language';
import type {AgentTaskDecision} from '../shared/agent-task';
import './agent-task-decision.css';

const strategies:Record<AgentTaskDecision['planned']['strategy'],string>={self:'自行处理',direct:'直接执行','single-worker':'单助手协作','serial-workers':'按顺序协作','parallel-workers':'并行协作',delegate:'请 Codex 协助',pending:'等待决策',blocked:'需要处理'};
const sources:Record<AgentTaskDecision['planned']['source'],string>={dsh:'DeepSeek 决策',user:'你的明确选择',host:'系统规则'};
const states:Record<AgentTaskDecision['observed']['state'],string>={created:'等待开始',running:'正在处理',awaiting:'等待处理',submitted:'待你验收',accepted:'已验收',failed:'未完成',cancelled:'已停止',unknown:'结果待核对'};

/** Render only the public decision projection; reading it never dispatches work. */
export function AgentTaskDecisionPanel({decision}:{decision?:AgentTaskDecision}){
 if(!decision||decision.version!==1)return null;
 const {planned,observed,nextStep}=decision;
 return <section className="agent-task-decision" aria-label={uiText('分工与进展')}>
  <h4>{uiText('分工与进展')}</h4>
  <div className="agent-task-decision-plan" aria-label={uiText('计划依据')}>
   <div className="agent-task-decision-heading"><strong>{uiText('计划 · ')}{strategies[planned.strategy]}</strong><span>{sources[planned.source]}</span></div>
   {planned.reason&&<p>{planned.reason}</p>}
   {planned.workerCount>0&&<p className="agent-task-decision-note">{uiText('计划协作分工 ')}{planned.workerCount}{uiText(' 项')}</p>}
  </div>
  <div className="agent-task-decision-observed" aria-label={uiText('实际执行记录')}>
   <strong>{uiText('实际执行 · ')}{uiText(states[observed.state])}</strong>
   <p>{observed.executorConfirmed===true?uiText('已确认外部执行器调用'):observed.executorConfirmed===false?uiText('尚无已确认的外部执行器调用'):uiText('外部执行器记录待核对')}</p>
   {(observed.expertExecutionsConfirmed!==undefined||planned.strategy==='delegate')&&<p>{uiText('Codex 专家执行轮次：')}{observed.expertExecutionsConfirmed==null?uiText('待核对'):observed.expertExecutionsConfirmed}{uiText('；已完成：')}{observed.expertExecutionsCompleted==null?uiText('待核对'):observed.expertExecutionsCompleted}</p>}
   {(planned.workerCount>0||observed.workerExecutionsConfirmed!==0||observed.workerExecutionsCompleted!==0)&&<p>{uiText('子 Worker 执行轮次：')}{observed.workerExecutionsConfirmed===null?uiText('无可靠记录'):observed.workerExecutionsConfirmed}{uiText('；已完成：')}{observed.workerExecutionsCompleted===null?uiText('无可靠记录'):observed.workerExecutionsCompleted}</p>}
  </div>
  {nextStep&&<div className="agent-task-decision-next" aria-label={uiText('需要处理的事项')}><strong>{uiText('需要处理')}</strong><p>{nextStep}</p></div>}
 </section>;
}
