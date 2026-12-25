import {agentTaskLabels,type AgentTaskSummary} from '../../shared/agent-task-center.js';
import type {NotificationObservation} from './observer.js';
export function agentTaskObservations(tasks:AgentTaskSummary[]):NotificationObservation[]{
 return tasks.map(task=>{
  const status:NotificationObservation['status']=task.state==='running'||task.state==='stopping'?'running':task.state==='review'?'completed':task.state==='failed'?'failed':['waiting','blocked','unknown','changes'].includes(task.state)?'input':['accepted','cancelled'].includes(task.state)?'stopped':'unknown';
  const at=new Date(task.updatedAt||task.startedAt||0).toISOString();
  return {key:'orchestration:'+task.kind+':'+task.id,source:'orchestration',sessionId:task.kind+':'+task.id,
   // Task titles may contain pasted documents; push only the task type, never its objective.
   title:(task.workType==='code'?'代码协作':'文字协作')+' · '+agentTaskLabels[task.state],
   runId:task.kind+':'+task.id+':'+task.version,status,updatedAt:at,
   ...(['completed','failed','input'].includes(status)?{completedAt:at}:{}),
   hasResult:status==='completed',...(status==='input'?{inputId:task.state+':'+task.version}:{})};
 });
}
