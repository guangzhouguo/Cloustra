import type {AgentSession,AgentGuidance,SessionGuidanceInput} from '../../shared/agent-session.js';
import type {DshLeadSummary} from '../../shared/dsh-lead.js';
import type {OrchestrationStore} from './store.js';
import type {OrchestrationRuntime} from './runtime.js';

/** Read existing execution identities; opening the panel never starts/resumes an adapter. */
export function runSessions(store:OrchestrationStore,runId:string,runtime?:OrchestrationRuntime):AgentSession[]{
  const snapshot=store.snapshot(runId),guidance=store.sessionGuidance(runId),groups=new Map<string,AgentSession>();
  for(const command of snapshot.commands){
    const key=command.threadId??command.id,task=snapshot.tasks.find(t=>t.id===command.taskId),provider=command.role==='worker'&&snapshot.run.gatewayContract?'DeepSeek':'Codex';
    let session=groups.get(key);
    if(!session){session={id:key,label:command.role==='main'?'主 Agent':task?.taskKey??'协作 Agent',provider,role:command.role,objective:task?.instruction??snapshot.run.objective,status:command.status,threadId:command.threadId,turns:[],guidance:{mode:'unavailable',reason:'此会话当前没有可接收引导的执行轮次。'}};groups.set(key,session);}
    session.status=command.status;
    session.turns.push({id:command.id,turnId:command.turnId,status:command.status,createdAt:command.createdAt,output:command.output,activities:store.sessionActivities(runId,command.id),guidance:guidance.filter(g=>g.commandId===command.id).map(g=>g.state==='dispatching'&&!runtime?.canGuide(command.id)?{...g,state:'unknown' as const}:g)});
    if(runtime?.canGuide(command.id))session.guidance={mode:'active-turn',commandId:command.id};
    else if(provider==='DeepSeek')session.guidance={mode:'unavailable',reason:'此 DeepSeek 调用不支持中途注入；规划与验收记录仍可查看。'};
  }
  return [...groups.values()];
}
export async function guideRun(store:OrchestrationStore,runId:string,input:SessionGuidanceInput,runtime?:OrchestrationRuntime):Promise<AgentGuidance>{
  const prior=store.priorSessionGuidance(runId,input);
  if(prior)return prior.state==='dispatching'&&!runtime?.canGuide(input.commandId)?{...prior,state:'unknown'}:prior;
  if(!runtime)throw Object.assign(Error('GUIDANCE_TURN_UNAVAILABLE'),{code:'GUIDANCE_TURN_UNAVAILABLE',status:409});
  try{return await runtime.guide(runId,input);}catch(error){
    if(error&&typeof error==='object'&&'code' in error&&['GUIDANCE_TURN_UNAVAILABLE','LEASE_LOST','RUNTIME_STOPPED'].includes(String(error.code)))Object.assign(error,{status:409});
    throw error;
  }
}
/** Public structured plans/reviews, not a fabricated transcript of internal reasoning. */
export function leaderSession(leader:DshLeadSummary,objective:string):AgentSession {
  return {id:'leader',label:'DeepSeek 负责人',provider:'DeepSeek Harness',role:'lead',objective,status:leader.status,threadId:null,
    guidance:{mode:'unavailable',reason:'规划和验收调用不支持中途注入。执行阶段可选择下方 Codex 会话补充引导。'},
    turns:leader.rounds.map((round,index)=>({id:round.id,turnId:null,status:round.state,createdAt:round.startedAt,
      output:round===leader.rounds.at(-1)?leader.answer:null,guidance:[],activities:[
        ...((round.phase==='plan'?leader.developmentPlan:leader.developmentReview)?[{id:round.id,threadId:'leader',turnId:round.id,kind:'plan' as const,at:round.finishedAt??round.startedAt,complete:round.state==='received',text:JSON.stringify(round.phase==='plan'?leader.developmentPlan:leader.developmentReview,null,2)}]:[]),
        ...leader.events.filter(e=>e.at>=round.startedAt&&e.at<(leader.rounds[index+1]?.startedAt??Infinity)).slice(-64).map((e,i)=>({id:round.id+':event:'+i,threadId:'leader',turnId:round.id,kind:'message' as const,at:e.at,complete:true,text:e.message})),
      ]}))};
}
