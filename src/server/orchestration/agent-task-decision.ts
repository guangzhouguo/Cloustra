import type {AgentTask,AgentTaskDecision} from '../../shared/agent-task.js';
import type {CodeProductDetail} from '../../shared/code-product.js';
import type {DshLeadSummary} from '../../shared/dsh-lead.js';
import type {SmartTask} from '../../shared/smart-task.js';

const summary=(value:string|null|undefined)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,500)||null:null;
const nextStep=(leader?:DshLeadSummary)=>leader&&['blocked','paused','unknown','needs_input'].includes(leader.status)?summary(leader.message):null;
const confirmed=(values:(boolean|null|undefined)[])=>values.some(v=>v===true)?true:values.some(v=>v!==false)?null:false;

/** Planned collaboration is not evidence that a provider accepted an execution. */
export function codeTaskDecision(d:CodeProductDetail,state:AgentTask['status']):AgentTaskDecision|undefined {
 const p=d.preview,leader=d.leader,plan=leader?.developmentPlan;
 if(!leader&&(p.mainAgent||p.decisionPolicy))return;
 if(!p.decisionPolicy&&!p.leadMode&&!plan&&!leader?.decision)return;
 const decision=leader?.decision;
 const manual=!leader&&!p.developmentMode;
 const explicit=manual&&p.leadMode!=='auto';
 const strategy=plan?.strategy??(decision?.action==='blocked'?'blocked':manual?(p.executionMode==='parallel'?'parallel-workers':p.executionMode==='direct'?'direct':Object.keys(p.contract.workers).length?'pending':'direct'):'pending');
 const commands=[...new Map(d.commands.map(c=>[c.id,c])).values()];
 const workers=commands.filter(c=>c.role==='worker'),experts=leader?commands.filter(c=>c.role==='main'):[];
 const expertFacts=experts.every(c=>typeof c.acknowledged==='boolean');
 const completeFacts=workers.every(c=>typeof c.acknowledged==='boolean');
 return {version:1,planned:{strategy,source:plan||decision?'dsh':explicit?'user':'host',
  reason:summary(plan?.rationale??decision?.reason)??(manual?(explicit?'你已选择执行方式；修改范围和测试沿用登记合同。':'自动模式沿用登记的执行方式、修改范围和测试。'):null),
  workerCount:plan?.workers.length??(manual?Object.keys(p.contract.workers).length:0)},
  observed:{state,executorConfirmed:confirmed(commands.filter(c=>c.role==='main').map(c=>c.acknowledged)),
   expertExecutionsConfirmed:expertFacts?experts.filter(c=>c.acknowledged).length:null,expertExecutionsCompleted:expertFacts?experts.filter(c=>c.acknowledged&&c.status==='completed').length:null,
   workerExecutionsConfirmed:completeFacts?workers.filter(c=>c.acknowledged).length:null,
   workerExecutionsCompleted:completeFacts?workers.filter(c=>c.acknowledged&&c.status==='completed').length:null},
  nextStep:nextStep(leader)};
}

export function textTaskDecision(d:SmartTask,state:AgentTask['status']):AgentTaskDecision|undefined {
 const leader=d.leader,decision=leader?.decision;
 if(!leader&&(d.mainAgent||d.decisionPolicy))return;
 if(!d.decisionPolicy&&!d.leadMode&&!decision)return;
 const manual=!leader;
 const automatic=d.leadMode==='auto'||d.route.mode==='auto';
 const strategy=decision?(decision.action==='finish'?'self':decision.action==='delegate'?'delegate':'blocked'):manual?(d.route.provider==='deepseek'?'self':'direct'):'pending';
 const commands=[...new Map((d.codex?.commands??[]).map(c=>[c.id,c])).values()];
 // Legacy text projections have no acknowledgement field: only acked/completed
 // states prove acceptance; dispatching, unknown and failed remain uncertain.
 const acknowledgement=(status:string)=>['acked','completed'].includes(status)?true:status==='queued'?false:null;
 const workers=commands.filter(c=>c.role==='worker'),workerFacts=workers.map(c=>acknowledgement(c.status));
 const experts=leader?commands.filter(c=>c.role==='main'):[],expertFacts=experts.map(c=>acknowledgement(c.status));
 return {version:1,planned:{strategy,source:decision?'dsh':manual&&!automatic?'user':'host',
  reason:summary(decision?.reason)??(manual&&(!automatic||d.route.mode==='auto')?summary(d.route.reason):null),workerCount:0},
  observed:{state,executorConfirmed:d.codexRunId?(commands.length?confirmed(commands.filter(c=>c.role==='main').map(c=>acknowledgement(c.status))):null):false,
   expertExecutionsConfirmed:expertFacts.some(v=>v===null)?null:expertFacts.filter(Boolean).length,
   expertExecutionsCompleted:expertFacts.some(v=>v===null)?null:experts.filter(c=>c.status==='completed').length,
   workerExecutionsConfirmed:workerFacts.some(v=>v===null)?null:workerFacts.filter(Boolean).length,
   workerExecutionsCompleted:workerFacts.some(v=>v===null)?null:workers.filter(c=>c.status==='completed').length},nextStep:nextStep(leader)};
}
