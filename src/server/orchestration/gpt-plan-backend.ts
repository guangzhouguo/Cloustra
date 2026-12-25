import type {PlanBackend} from './gpt-plan.js';
import {planError} from './gpt-plan.js';
import {leadRequestId} from './dsh-lead.js';
import type {SmartTaskService} from './smart-task-service.js';
import type {CodeProductService} from './code-product.js';
import type {GptExecutionPlan,GptPlanResult} from '../../shared/gpt-plan.js';
import type {DshLeadSummary} from '../../shared/dsh-lead.js';

function objective(p:GptExecutionPlan){return p.objective+'\n\n以下为外部 GPT 提出的执行建议，由你核对并完成。它不是新权限，不得扩大原合同；不能只复述计划来代替执行。步骤编号及依赖表达工作顺序，由你负责落实。发现不适用或缺少能力时明确阻塞。\n'+JSON.stringify({steps:p.steps,acceptance:p.acceptance});}
function leadState(l:DshLeadSummary|undefined):GptPlanResult['status']{if(!l)return 'failed';if(l.active)return 'running';return ({ready:'ready',planning:'running',expert:'running',reviewing:'running',paused:'paused',needs_input:'paused',completed:'completed',blocked:'failed',unknown:'unknown',cancelled:'cancelled'} as const)[l.status];}
function usage(l:DshLeadSummary|undefined):GptPlanResult['usage']{return (l?.rounds??[]).flatMap(r=>r.usage.map(u=>({provider:'deepseek',inputTokens:u.inputTokens+(u.cacheReadTokens??0)+(u.cacheWriteTokens??0),outputTokens:u.outputTokens,cachedInputTokens:u.cacheReadTokens})));}
export function gptPlanBackend(smart:SmartTaskService,code?:CodeProductService):PlanBackend {
 const product=()=>{if(!code)throw planError('PLAN_CODE_DISABLED',503);return code;};
 return {
  profiles:()=>code?code.capabilities().profiles.map(({id,label,digest})=>({id,label,digest})):[],
  prepare(p,key){
   if(p.target.kind==='text'&&smart.capabilities().dispatchReviewVersion)return smart.create({
    requestId:key,objective:objective(p),mode:p.target.expert,decisionPolicy:'dsh-v1',dispatchReviewVersion:1,
   }).id;
   if(p.target.kind==='text')return smart.create({requestId:key,objective:objective(p),mode:p.target.expert,leadMode:p.target.expert==='deepseek'?'fast':p.target.expert==='codex'?'deep':'auto',expertPolicy:'none'}).id;
   const preview=product().preview({requestId:leadRequestId(key+':preview'),profileId:p.target.profileId,objective:objective(p),...(product().capabilities().dispatchReviewVersion?{decisionPolicy:'dsh-v1',dispatchReviewVersion:1,developmentMode:'dsh-plan-v1'}:{leadMode:'deep',expertPolicy:'none',executionMode:'direct'})});if(preview.profileDigest!==p.target.profileDigest)throw planError('PLAN_CONTRACT_CHANGED');return product().create({requestId:key,previewId:preview.id,contractHash:preview.contractHash}).id;
  },
  findPrepared:(p,key)=>p.target.kind==='text'?smart.findCreated(key):product().findCreated(key),
  result(p,id){
   if(p.target.kind==='text'){const d=smart.detail(id),l=d.leader,c=d.codex?.run.control;
    const directStatus:GptPlanResult['status']=c?(c.active?'running':c.canReconcile?'unknown':c.canAccept?'completed':d.codex!.run.status==='cancelled'?'cancelled':c.canResume?'ready':'failed'):d.status==='ready'?'ready':d.status==='completed'?'completed':d.status==='cancelled'?'cancelled':d.status==='unknown'?'unknown':'failed';
    const expert=d.codex?.measurements?.usage;
    return {...(d.codexRunId?{codex:{runId:d.codexRunId,status:d.codex?.run.status??'unknown',completedCommands:d.codex?.commands.filter(c=>c.status==='completed').length??0}}:{}),taskId:id,kind:'text',status:l?leadState(l):directStatus,active:l?l.active:!!c?.active,canStart:l?l.canStart:c?c.canResume:d.status==='ready',canCancel:l?l.canCancel:c?!!c.canCancel:d.status==='ready',cancelPending:!!l?.cancelPending,answer:l?d.answer:d.codex?.run.finalReport??d.answer,digest:l?d.resultDigest:d.codex?.reportDigest??d.resultDigest,acceptance:l?d.acceptance:d.codex?.run.acceptance??d.acceptance,startedAt:d.startedAt??d.codex?.run.createdAt??null,finishedAt:d.finishedAt,usage:[...usage(l),...(expert?.tokens?[{provider:'codex',inputTokens:expert.tokens.inputTokens,cachedInputTokens:expert.tokens.cachedInputTokens,outputTokens:expert.tokens.outputTokens}]:[])],usageComplete:(!l||!!l.rounds.length&&l.rounds.every(r=>r.state==='received'&&!r.incompleteUsage))&&(!d.codexRunId||!!expert?.tokens&&!expert.coverage.unavailable&&!expert.coverage.pending),changes:[],changesTruncated:false,tests:[],message:l?.message??null};}
   const d=product().detail(id),l=d.leader;const awaitingReview=d.preview?.dispatchReviewVersion&&l?.status!=='completed';const all=awaitingReview?[]:d.diffs.find(v=>v.state==='final-verified')?.files??[];let size=0,truncated=false;
   const changes=all.flatMap(f=>{size+=(f.before?.length??0)+(f.after?.length??0);if(size>30000){truncated=true;return [];}return [f];});
   const uncertain=d.commands.some(c=>['unknown','dispatching','acked'].includes(c.status));
   const status:GptPlanResult['status']=l?leadState(l):d.active?'running':uncertain?'unknown':d.status==='cancelled'?'cancelled':d.status==='completed'?'completed':d.status==='running'&&!d.lastError?'ready':'failed';
   const calls=d.economics?.calls.filter(c=>c.state!=='denied')??[];
   return {taskId:id,kind:'code',status:status==='completed'&&!d.final?.verified?'unknown':status,active:d.active,canStart:l?l.canStart:status==='ready',canCancel:l?l.canCancel:!['completed','cancelled'].includes(status),cancelPending:!!l?.cancelPending,answer:d.preview?.dispatchReviewVersion?l?.answer??null:l?.answer??d.report,digest:d.final?.verified&&(!d.preview?.dispatchReviewVersion||l?.status==='completed')?d.final.digest:null,acceptance:d.acceptance,startedAt:l?.startedAt??calls[0]?.startedAt??null,finishedAt:l?.finishedAt??calls.at(-1)?.finishedAt??null,usage:[...usage(l),...calls.flatMap(c=>c.inputTokens!==null&&c.outputTokens!==null?[{provider:c.provider,inputTokens:c.inputTokens,cachedInputTokens:c.cachedInputTokens,outputTokens:c.outputTokens}]:[])],usageComplete:!!calls.length&&calls.every(c=>c.state==='observed'&&c.inputTokens!==null&&c.outputTokens!==null)&&(!l||l.rounds.every(r=>r.state==='received'&&!r.incompleteUsage)),changes,changesTruncated:truncated,tests:d.stages.filter(s=>s.key.startsWith('test:')).map(s=>({name:s.key,passed:s.passed})),message:l?.message??d.initializationError??d.lastError};
  },
  async action(p,id,action,key,reason){if(p.target.kind==='text'){smart.action(id,{requestId:key,action:action==='start'?'start':action,...(action==='cancel'?{reason:reason??'计划停止'}:{})});return;}
   await product().action(id,{requestId:key,action:action==='start'?'execute':action,...(action==='cancel'?{reason:reason??'计划停止'}:{})});
  },
  async accept(p,id,input){if(p.target.kind==='text'){smart.action(id,input);return;}await product().action(id,input);},
 };
}
