import {agentTaskLabels,agentTaskTitle,legacyTaskSummary,smartTaskSummary,superTaskSummary,type AgentTaskOverview,type AgentTaskSummary} from '../../shared/agent-task-center.js';
import type {OrchestrationService} from './service.js';
import type {CodeProductService} from './code-product.js';
import type {GptPlanService} from './gpt-plan.js';
import type {SuperagentService} from './superagent/service.js';

export interface TaskCenterServices {orchestration?:OrchestrationService;code?:CodeProductService;plans?:GptPlanService;superagent?:SuperagentService}
/** A read projection. Never starts, accepts or reconciles an execution. */
export function readAgentTaskOverview(services:TaskCenterServices,options:{refreshNative?:boolean}={}):AgentTaskOverview {
 const warnings:string[]=[];
 function read<T>(name:string,fn:()=>T[],fallback:T[]=[]){try{return fn();}catch{warnings.push(name+'暂不可读取，已保留原任务。');return fallback;}}
 const smart=read('文字任务',()=>services.orchestration?.smart?.list()??[]);
 const codes=read('代码任务',()=>services.code?.taskSummaries()??[]);
 const records=read('GPT 计划',()=>services.plans?.taskRecords()??[]);
 const legacy=read('历史协作',()=>services.orchestration?.list()??[]);
 // The scheduler persists task state and participant ownership. A list/notification
 // read must not re-verify every historical code tree on the server event loop.
 // Individual detail and acceptance reads still inspect fresh native evidence.
 const superTasks=read('Super Agent',()=>services.superagent?.list(options.refreshNative??false)??[]);
 const ownedTasks:NonNullable<AgentTaskOverview['ownedTasks']>=[];
 const owned=new Set<string>();
 for(const task of superTasks)for(const execution of task.executions){
  const participants=execution.collaboration?.participants??[{kind:execution.kind,nativeId:execution.nativeId}];
  for(const p of participants)if(p.nativeId&&/^[a-f0-9-]{36}$/i.test(p.nativeId)&&!owned.has(p.kind+':'+p.nativeId)){
   owned.add(p.kind+':'+p.nativeId);ownedTasks.push({kind:p.kind,id:p.nativeId,parentId:task.id});
  }
 }
 const children=new Set<string>(),expertRuns=new Set(smart.flatMap(t=>t.codexRunId?[t.codexRunId]:[]));
 // Ownership is committed with native creation, before the other database can
 // bind the parent. Never expose that recovery window as a second runnable task.
 for(const run of legacy)if(services.orchestration?.ownerForRun?.(run.id))expertRuns.add(run.id);
 const text=smart.map(smartTaskSummary),byChild=new Map([...text,...codes].map(t=>[t.kind+':'+t.id,t]));
 const plans:AgentTaskSummary[]=records.map(p=>{
  for(const v of p.revisions)if(v.taskId)children.add(v.plan.target.kind+':'+v.taskId);
  const v=p.revisions.at(-1)!,child=v.taskId?byChild.get(v.plan.target.kind+':'+v.taskId):undefined;
  const state=p.cancelled?(child?.state==='cancelled'||!v.taskId?'cancelled':'stopping'):child?.state??(v.error||v.taskId?'unknown':'ready');
  return {kind:'plan',id:p.id,title:agentTaskTitle(v.plan.title),workType:v.plan.target.kind,source:'chatgpt',state,
   stage:p.cancelled?agentTaskLabels[state]:child?.stage??(v.error||v.taskId?'请打开任务核对执行记录':'等待准备执行'),updatedAt:Math.max(p.updatedAt,child?.updatedAt??0),startedAt:child?.startedAt??null,finishedAt:child?.finishedAt??null,
   version:String(v.revision)+':'+(child?.version??v.createdAt),localActionRequired:child?.localActionRequired??false};
 });
 const tasks=[...superTasks.map(superTaskSummary),...plans,...text.filter(t=>!children.has('text:'+t.id)&&!owned.has('text:'+t.id)),...codes.filter(t=>!children.has('code:'+t.id)&&!owned.has('code:'+t.id)),...legacy.filter(t=>!expertRuns.has(t.id)).map(legacyTaskSummary)];
 return {version:1,tasks:tasks.sort((a,b)=>b.updatedAt-a.updatedAt||a.id.localeCompare(b.id)),observedAt:Date.now(),available:{text:!!services.orchestration,code:!!services.code,plan:!!services.plans,superagent:!!services.superagent},ownedTasks,warnings};
}
