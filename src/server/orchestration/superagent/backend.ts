import {tokenBreakdown,sumTokenBreakdowns,type TokenBreakdown} from '../../../shared/token-breakdown.js';
import {createHash} from 'node:crypto';
import type {SmartTaskService} from '../smart-task-service.js';
import type {CodeProductService} from '../code-product.js';
import type {DshLeadSummary} from '../../../shared/dsh-lead.js';
import type {SuperCapabilities,SuperExecution,SuperSeed,SuperNativePolicy,SuperCollaboration,SuperParticipant,SuperDevelopment} from '../../../shared/superagent.js';

export const requestKey=(value:string)=>{const s=createHash('sha256').update(value).digest('hex');return `${s.slice(0,8)}-${s.slice(8,12)}-4${s.slice(13,16)}-a${s.slice(17,20)}-${s.slice(20,32)}`;};
export const superError=(code:string,status=409)=>Object.assign(Error(code),{code,status});
export interface NativeView {
  tokenBreakdown?:TokenBreakdown;
  development?:SuperDevelopment;
  state:'ready'|'active'|'review'|'blocked'|'unknown'|'cancelled';
  result:string|null;digest:string|null;observedTokens:number|null;usageComplete:boolean;
  /** Complete continuation material, not a lossy summary of a patch. */
  continuation:string;
  repair?: {fingerprint:string;feedback:string};
  quiescent?:boolean;
  requests?:number;
  codeEvidence?:{verified:boolean;treeHash:string;tests:{key:string;passed:boolean|null;treeHash:string|null}[]};
  reviewMaterial?:string;
  collaboration?:SuperCollaboration;
  error?:string;
  participants?:SuperParticipant[];
}
export interface SuperBackend {
  capabilities():SuperCapabilities;
  preview(seed:SuperSeed,objective:string,key:string,policy?:SuperNativePolicy):{contract:unknown;binding:string;native?:{id:string;contractHash:string}};
  create(seed:SuperSeed,execution:SuperExecution):string;
  start(execution:SuperExecution,requestId?:string):Promise<void>;
  inspect(execution:SuperExecution):NativeView;
  cancel(execution:SuperExecution):Promise<void>;
  reconcile(execution:SuperExecution,key:string):Promise<void>;
  reconcileUsage?(execution:SuperExecution,key:string):Promise<void>;
  accept(execution:SuperExecution,key:string,digest:string,reason:string):Promise<void>;
  advance?(execution:SuperExecution):Promise<void>;
  retire?(execution:SuperExecution,successor:string):Promise<void>;
}
function leaderUsage(lead?:DshLeadSummary){
  if(!lead)return {tokens:0,complete:true};
  let tokens=0,complete=lead.rounds.length>0;
  for(const round of lead.rounds){
    if(round.incompleteUsage||round.state!=='received'||!round.usage.length)complete=false;
    for(const u of round.usage){tokens+=u.totalTokens??(u.inputTokens+u.outputTokens+(u.cacheReadTokens??0)+(u.cacheWriteTokens??0));if(u.totalTokens===null)complete=false;}
  }
  return {tokens,complete};
}
function leaderBreakdown(lead?:DshLeadSummary):TokenBreakdown {
  if(!lead)return sumTokenBreakdowns([]);
  return sumTokenBreakdowns(lead.rounds.length?lead.rounds.flatMap(r=>r.usage.length?r.usage.map(u=>{
    // DSH input excludes cache reads/writes; Codex and Chat API input includes them.
    if(u.cacheReadTokens===null||u.cacheWriteTokens===null||u.totalTokens!==u.inputTokens+u.cacheReadTokens+u.cacheWriteTokens+u.outputTokens)return undefined;
    return tokenBreakdown({inputTokens:u.inputTokens+u.cacheReadTokens+u.cacheWriteTokens,cachedInputTokens:u.cacheReadTokens,outputTokens:u.outputTokens});
  }):[undefined]):[undefined]);
}
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');

/** Existing executors retain ownership of native sessions, workspaces, budgets and tool permissions. */
export function superBackend(smart:SmartTaskService,code?:CodeProductService):SuperBackend {
  return {
    capabilities:()=>({version:1,enabled:!!smart.leader,text:!!smart.leader,code:!!code?.leader,
      profiles:code?.capabilities().profiles??[],limits:{maxCycles:4,maxParallel:2,maxContextChars:16000}}),
    preview(seed,objective,key,policy){
      if(seed.kind==='text')return {contract:{scope:policy?'只处理提供的文字；无文件、网络或子 Agent 工具':'仅提供的文字，DSH 主导，按需要委派 Codex；无文件和网络工具'},binding:hash({kind:'text',mode:policy?.provider??seed.mode})};
      if(!code?.leader||!seed.profileId)throw superError('SUPER_CODE_UNAVAILABLE');
      const p=code.preview({requestId:requestKey(key),profileId:seed.profileId,objective,...(!policy||policy.developmentMode?{developmentMode:'dsh-plan-v1'}:{executionMode:policy.leader?'led-direct':policy.strategy}),economics:{version:1,tokenLimit:policy?.tokens??1500000,maxRequests:policy?.requests??24,elapsedMsLimit:seed.elapsedMsLimit,reserveTokens:{codex:150000,deepseek:24000},contextMode:'minimal',receiptMode:'compact-v1',planningMode:'contract-v1'}});
      return {contract:p,binding:hash({profile:p.profileDigest,contract:p.contract,model:p.model,workerModel:p.workerModel,provider:p.workerProvider}),native:{id:p.id,contractHash:p.contractHash}};
    },
    create(seed,e){
      if(seed.kind==='text')return smart.create({requestId:requestKey(e.key+':create'),objective:e.objective,mode:e.policy?.provider??seed.mode,...(e.policy&&!e.policy.leader?{executionMode:'direct'}:{})}).id;
      if(!code||!e.preview)throw superError('SUPER_CODE_UNAVAILABLE');
      return code.create({requestId:requestKey(e.key+':create'),previewId:e.preview.id,contractHash:e.preview.contractHash}).id;
    },
    async start(e,requestId){
      if(!e.nativeId)throw superError('SUPER_NATIVE_MISSING');
      if(e.kind==='text')smart.action(e.nativeId,{requestId:requestKey(requestId??e.key+':start'),action:'start'});
      else await code!.action(e.nativeId,{requestId:requestKey(requestId??e.key+':start'),action:'execute'});
    },
    inspect(e){
      if(!e.nativeId)throw superError('SUPER_NATIVE_MISSING');
      if(e.kind==='text'){
        const d=smart.detail(e.nativeId),lead=d.leader,u=leaderUsage(lead);
        const control=!lead?d.codex?.run.control:undefined;
        const state=control?(control.active?'active':control.canReconcile?'unknown':control.canAccept?'review':d.codex!.run.status==='cancelled'?'cancelled':control.canResume?'ready':'blocked'):
          lead?.active?'active':d.status==='unknown'?'unknown':d.status==='cancelled'?'cancelled':d.status==='completed'?'review':lead?.canStart||d.status==='ready'?'ready':d.status==='running'?'active':'blocked';
        const expert=d.codex?.measurements?.usage;
        const expertComplete=!d.codexRunId||!!expert?.tokens&&!expert.coverage.unavailable&&!expert.coverage.pending;
        const result=control?d.codex!.run.finalReport:d.answer,digest=control?d.codex!.reportDigest:d.resultDigest;
        return {state,result,digest,tokenBreakdown:sumTokenBreakdowns([...(lead?[leaderBreakdown(lead)]:control?[]:[tokenBreakdown(d.usage)]),...(d.codexRunId?[tokenBreakdown(expert?.tokens)]:[])]),observedTokens:(lead?u.tokens:d.usage?.totalTokens??0)+(expert?.tokens?.totalTokens??0),usageComplete:expertComplete&&(lead?u.complete:control?true:!!d.usage),continuation:result??'',reviewMaterial:result??'',quiescent:['review','blocked'].includes(state)&&(!control||control.settled),requests:lead?lead.rounds.length+(d.codex?.commands.length??0):control?d.codex!.commands.length:1};
      }
      const d=code!.detail(e.nativeId),lead=d.leader,u=leaderUsage(lead);
      const unknown=lead?.status==='unknown'||d.commands.some(c=>['dispatching','acked','unknown'].includes(c.status));
      const settled=d.commands.every(c=>['completed','failed'].includes(c.status)&&!c.unresolvedFailure);
      const state=d.active?'active':unknown?'unknown':d.status==='cancelled'||lead?.status==='cancelled'?'cancelled':(lead?lead.status==='completed':d.status==='completed')&&d.final?.verified&&settled?'review':lead?.canStart||!lead&&d.status==='running'&&!d.lastError&&d.commands.some(c=>c.status==='queued')?'ready':'blocked';
      const files=d.diffs.find(v=>v.state==='final-verified')?.files;
      const failed=lead?.developmentReview?.checks.filter(v=>v.status==='failed')??[];
      const repair=state==='blocked'&&d.final?.verified&&files&&lead?.status==='blocked'&&failed.length?{
        fingerprint:hash({files,failed:failed.map(v=>v.id).sort()}),feedback:JSON.stringify({message:lead.message,checks:lead.developmentReview!.checks}),
      }:undefined;
      const codeEvidence=d.final?{verified:d.final.verified,treeHash:d.final.treeHash,tests:d.stages.filter(s=>s.key.startsWith('test:'))}:undefined;
      const continuation=JSON.stringify({result:lead?.answer??d.report,files:files??null,partial:files?undefined:d.diffs,error:d.lastError,...(repair?{review:repair.feedback}:{})});
      return {state,tokenBreakdown:sumTokenBreakdowns([d.economics?sumTokenBreakdowns(d.economics.calls.filter(c=>c.state!=='denied').map(c=>tokenBreakdown(c))):tokenBreakdown(null),...(lead?[leaderBreakdown(lead)]:[])]),result:lead?.answer??d.report,digest:d.final?.verified?d.final.digest:null,continuation,
        ...(e.policy?.developmentMode&&lead?{development:{status:lead.status,developmentPlan:lead.developmentPlan,developmentReview:lead.developmentReview,reviewedDigest:lead.reviewedDigest,message:lead.message}}:{}),
        participants:d.tasks.map(t=>({key:e.key+':worker:'+t.key,label:'分工 '+t.key,kind:'code',provider:d.preview.workerProvider==='deepseek-code'?'DeepSeek':'Codex',nativeId:e.nativeId,state:t.status==='accepted'?'review':t.status==='running'?'active':t.status==='queued'?'prepared':t.status,inputChars:0,dependsOn:[]})),
        reviewMaterial:JSON.stringify({files:files??null,codeEvidence}),codeEvidence,quiescent:!d.active&&!unknown&&d.commands.every(c=>['completed','failed'].includes(c.status)),requests:(d.economics?.totals.admittedRequests??d.commands.length)+(lead?.rounds.length??0),
        observedTokens:(d.economics?.totals.observedTokens??0)+u.tokens,usageComplete:!!d.economics&&!d.economics.totals.unknownRequests&&u.complete,...(repair?{repair}:{})};
    },
    async cancel(e){
      if(!e.nativeId)return;const view=this.inspect(e);if(view.state==='cancelled'||view.state==='review')return;
      const body={requestId:requestKey(e.key+':stop'),action:'cancel',reason:'持续任务已停止，保留所有回执和修改。'};
      if(e.kind==='text')smart.action(e.nativeId,body);else await code!.action(e.nativeId,body);
    },
    async reconcile(e,key){
      if(!e.nativeId)throw superError('SUPER_NATIVE_MISSING');
      const body={requestId:requestKey(key),action:'reconcile'};
      if(e.kind==='text')smart.action(e.nativeId,body);else {await code!.action(e.nativeId,body);code!.recoverUnsubmittedCleanup(e.nativeId,requestKey(key+':unsubmitted'));}
    },
    async reconcileUsage(e,key){
      if(!e.nativeId||e.kind!=='code')return;
      const d=code!.detail(e.nativeId);
      if(d.active||d.commands.some(c=>!['completed','failed'].includes(c.status)))throw superError('SUPER_USAGE_NOT_SETTLED');
      await code!.action(e.nativeId,{requestId:requestKey(key),action:'reconcile'});
    },
    async retire(e,successor){
      if(!e.nativeId||!this.inspect(e).quiescent)throw superError('SUPER_HANDOFF_NOT_SETTLED');
      if(e.kind==='text')smart.retire(e.nativeId,successor);else code!.retire(e.nativeId,successor);
    },
    async accept(e,key,digest,reason){
      if(!e.nativeId||this.inspect(e).digest!==digest)throw superError('SUPER_STALE_RESULT');
      if(e.kind==='text'){
        const d=smart.detail(e.nativeId);smart.action(e.nativeId,{requestId:requestKey(key),action:'acceptance',decision:'accept',reason,digest,expectedRevision:d.codex?.run.acceptance?.revision??d.acceptance?.revision??0});
      }else{
        const d=code!.detail(e.nativeId);await code!.action(e.nativeId,{requestId:requestKey(key),action:'acceptance',decision:'accept',reason,digest,expectedRevision:d.acceptance?.revision??0});
      }
    },
  };
}
