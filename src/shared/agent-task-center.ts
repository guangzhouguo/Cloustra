import type {SmartTask} from './smart-task.js';
import type {OrchestrationRunSummary} from './orchestration.js';
import type {DshLeadSummary} from './dsh-lead.js';
import type {SuperWork} from './superagent.js';

export type AgentTaskKind='super'|'text'|'code'|'plan'|'legacy';
export type AgentTaskState='ready'|'running'|'waiting'|'review'|'accepted'|'changes'|'blocked'|'unknown'|'stopping'|'cancelled'|'failed';
export interface AgentTaskTarget {kind:AgentTaskKind;id:string}
export interface AgentTaskSummary extends AgentTaskTarget {
 title:string;workType:'text'|'code';source:'butler'|'chatgpt';state:AgentTaskState;
 stage:string;updatedAt:number;startedAt:number|null;finishedAt:number|null;
 version:string;localActionRequired:boolean;
}
export interface AgentTaskOverview {
 version:1;tasks:AgentTaskSummary[];observedAt:number;
 available:{text:boolean;code:boolean;plan:boolean;superagent?:boolean};warnings:string[];
 /** Exact executor identities, never inferred from titles. Records remain in their native stores. */
 ownedTasks?:{kind:'text'|'code';id:string;parentId:string}[];
}
export const agentTaskLabels:Record<AgentTaskState,string>={ready:'等待开始',running:'正在处理',waiting:'需要补充',review:'待你验收',accepted:'已验收',changes:'已记录修改意见',blocked:'需要处理',unknown:'结果待核对',stopping:'正在确认停止',cancelled:'已停止',failed:'处理未完成'};
export function agentTaskGroup(state:AgentTaskState):'attention'|'running'|'done' {
 return state==='running'||state==='stopping'?'running':state==='accepted'||state==='cancelled'?'done':'attention';
}
export function agentTaskTitle(objective:string){
 const title=objective.split(/\n|以下为外部 GPT/)[0].replace(/\s+/g,' ').trim();
 return title.length>64?title.slice(0,64)+'…':title||'协作任务';
}
export function agentTaskState(input:{status:string;active?:boolean;cancelPending?:boolean;acceptance?:{decision:string}|null}):AgentTaskState {
 if(input.cancelPending)return 'stopping';
 if(input.status==='cancelled')return 'cancelled';
 if(input.status==='unknown'||input.status==='needs-recovery'||input.status==='unavailable')return 'unknown';
 if(input.active||['planning','expert','reviewing','initializing'].includes(input.status))return 'running';
 if(input.status==='completed')return input.acceptance?.decision==='accept'?'accepted':input.acceptance?.decision==='request_changes'?'changes':'review';
 if(['waiting','waiting-input','needs_input'].includes(input.status))return 'waiting';
 if(['blocked','paused','dsh_blocked'].includes(input.status))return 'blocked';
 if(['failed','initialization_failed'].includes(input.status))return 'failed';
 return 'ready';
}
export function leadStage(lead:DshLeadSummary|undefined,fallback:string){
 if(!lead)return fallback;
 return ({ready:'等待你确认开始',planning:'管家正在理解目标',expert:'专家正在处理任务',reviewing:'管家正在核对并汇总结果',paused:'执行已暂停，需要明确继续',needs_input:'需要你补充信息',completed:'结果已保存，请核对交付内容',blocked:'执行受阻，请查看具体原因和恢复方式',unknown:'尚无可靠回执，请勿重复执行',cancelled:lead.cancelPending?'停止请求已提交，等待回执':'任务已停止，记录已保留'})[lead.status];
}
export function smartTaskSummary(task:SmartTask):AgentTaskSummary {
 const run=task.codex?.run,lead=task.leader;
 const state=agentTaskState({status:task.startState?.phase==='unknown'?'unknown':task.status==='waiting'?'waiting':lead?.status??run?.control.phase??task.status,active:lead?.active??run?.control.active??task.status==='running',cancelPending:lead?.cancelPending,acceptance:lead?task.acceptance:run?.acceptance??task.acceptance});
 const times=[task.updatedAt,...(lead?.events.map(e=>e.at)??[]),run?.updatedAt??0,task.acceptance?.at??0];
 return {kind:'text',id:task.id,title:agentTaskTitle(task.objective),source:task.collaboration?'chatgpt':'butler',workType:'text',state,
  stage:task.startState?.phase==='unknown'?'原启动回执待核对，不会自动重发':state==='accepted'?'结果已验收':state==='changes'?'修改意见已保存，尚未重新执行':state==='waiting'?(task.collaboration?'等待补充 ChatGPT 结果':'需要你补充信息'):run?.control.phase==='pausing'?'等待当前批次结束后暂停':leadStage(lead,agentTaskLabels[state]),
  updatedAt:Math.max(...times),startedAt:lead?.startedAt??task.startedAt,finishedAt:lead?.finishedAt??task.finishedAt,
  version:task.resultDigest??String(task.createdAt),localActionRequired:!lead&&['blocked','unknown'].includes(state)};
}
export function legacyTaskSummary(run:OrchestrationRunSummary):AgentTaskSummary {
 const state=agentTaskState({status:run.control.phase,active:run.control.active,cancelPending:run.control.phase==='cancelling',acceptance:run.acceptance});
 return {kind:'legacy',id:run.id,title:agentTaskTitle(run.objective),source:'butler',workType:'text',state,stage:agentTaskLabels[state],updatedAt:run.updatedAt,startedAt:run.createdAt,finishedAt:['review','accepted','cancelled'].includes(state)?run.updatedAt:null,version:run.acceptance?.reportDigest??String(run.createdAt),localActionRequired:['unknown','waiting','blocked'].includes(state)};
}
export function validAgentTaskTarget(kind:unknown,id:unknown):AgentTaskTarget|null {
 return typeof kind==='string'&&['super','text','code','plan','legacy'].includes(kind)&&typeof id==='string'&&/^[A-Za-z0-9_.:-]{1,200}$/.test(id)&&(kind==='super'?/^[a-f0-9]{32}$/.test(id):kind==='legacy'||/^[a-f0-9-]{36}$/i.test(id))?{kind:kind as AgentTaskKind,id}:null;
}
export function superTaskSummary(task:SuperWork):AgentTaskSummary {
 const state:AgentTaskState=task.cancelPending?'stopping':({queued:'running',working:'running',review:'review',waiting:'waiting',blocked:'blocked',unknown:'unknown',accepted:'accepted',stopped:'cancelled'} as const)[task.state];
 const last=task.executions.at(-1);
 return {kind:'super',id:task.id,title:agentTaskTitle(task.title),workType:task.kind,source:'butler',state,
  stage:task.cancelPending?agentTaskLabels.stopping:task.stage,updatedAt:task.updatedAt,startedAt:task.executions[0]?.createdAt??null,
  finishedAt:['review','accepted','cancelled'].includes(state)?last?.finishedAt??task.updatedAt:null,
  version:`${last?.key??task.id}:${last?.digest??task.updatedAt}`,localActionRequired:['blocked','unknown'].includes(state)};
}
