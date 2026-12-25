import {sumTokenBreakdowns} from '../../../shared/token-breakdown.js';
import {randomUUID} from 'node:crypto';
import {chooseSmartRoute} from '../../../shared/smart-task.js';
import {collaborationModes,type SuperExecution,type SuperSeed,type SuperNativePolicy,type SuperCollaboration} from '../../../shared/superagent.js';
import {superError,type NativeView,type SuperBackend} from './backend.js';
import {projectContext,reviewerChecks,superHash,validateArtifact} from './contract.js';
import type {SuperMemory} from './memory.js';
import {validateDevelopmentReview} from '../dsh-development.js';
import type {SuperStore} from './store.js';

type Role='execute'|'consult'|'review'|'branch-a'|'branch-b'|'synthesis'|'takeover';
interface Step {role:Role;label:string;dependsOn:Role[];execution:SuperExecution;admitted:boolean;reservedTokens:number;reservedRequests:number;view?:NativeView;reviewDigest?:string;resumeKey?:string}
interface Flow {key:string;ticketId:string;seed:SuperSeed;binding:string;steps:Step[];stopped:boolean;error?:string}
interface Preview {binding:string;seed:SuperSeed}
const busy=new Set(['CODE_EXECUTOR_BUSY','CODE_SESSION_BUSY','SMART_BUSY','DSH_BUSY','SERVICE_BUSY']);
const errorCode=(e:unknown)=>String((e as {code?:string})?.code??'SUPER_OPERATION_FAILED');
const terminal=(s:Step)=>s.view?.state==='review'||s.view?.state==='blocked'&&s.view.quiescent===true;
const policy=(kind:'text'|'code',provider:'deepseek'|'codex',strategy:'direct'|'parallel'='direct',leader=false):SuperNativePolicy=>({provider,strategy,leader,tokens:kind==='code'?600000:provider==='codex'?300000:24000,requests:kind==='code'?12:provider==='codex'?2:1});

/** Durable host-owned flow over the existing native ledgers. No second model router or session scheduler. */
export function collaborationBackend(native:SuperBackend,store:SuperStore,memory?:SuperMemory):SuperBackend {
  const save=(f:Flow)=>store.set('collaboration',f.key,f);
  const get=(e:SuperExecution)=>store.get<Flow>('collaboration',e.key);
  const isEnded=(f:Flow)=>!!store.tickets.get(f.ticketId)?.ended;
  const primary=(s:SuperSeed)=>s.kind==='code'?'codex':s.mode==='auto'?chooseSmartRoute(s.objective,s.mode).provider:s.mode;
  const mainPolicy=(s:SuperSeed):SuperNativePolicy=>s.collaborationMode==='dsh-development'
    ?{...policy('code','codex','direct',true),developmentMode:'dsh-plan-v1'}
    :policy(s.kind,primary(s),s.collaborationMode==='parallel'&&s.kind==='code'?'parallel':'direct');
  // A crash never converts an unacknowledged dispatch into a new attempt.
  for(const f of store.list<Flow>('collaboration')){
    let changed=false;
    for(const s of f.steps)if(['active','dispatching'].includes(s.execution.state)){s.execution.state='unknown';s.execution.error='SUPER_RESTART_RECONCILE';changed=true;}
    if(changed)save(f);
  }
  function refresh(f:Flow){
    for(const s of f.steps){
      if(!s.execution.nativeId)continue;
      let v:NativeView;
      try{v=native.inspect(s.execution);}catch{
        s.execution.state='unknown';s.execution.error='SUPER_EVIDENCE_UNAVAILABLE';
        s.view={state:'unknown',result:null,digest:null,continuation:'',observedTokens:s.view?.observedTokens??null,usageComplete:false,quiescent:false};continue;
      }
      // 'Ready' after a crash is not proof that the original request was never delivered.
      if(v.state==='ready'&&['unknown','dispatching','active'].includes(s.execution.state)){
        s.view={...v,state:'unknown',quiescent:false};continue;
      }
      s.view=v;
      if(v.state!=='ready')s.execution.state=v.state;
      s.execution.result=v.result;s.execution.digest=v.digest;s.execution.observedTokens=v.observedTokens;s.execution.usageComplete=v.usageComplete;s.execution.tokenBreakdown=v.tokenBreakdown;
      if(['review','blocked','cancelled'].includes(v.state))s.execution.finishedAt??=Date.now();else s.execution.finishedAt=null;
    }
    save(f);
  }
  function budget(f:Flow){
    const parts=store.list<Flow>('collaboration').filter(v=>v.ticketId===f.ticketId).flatMap(v=>v.steps).filter(s=>s.admitted);
    let chargedTokens=0,heldTokens=0,requests=0;
    for(const s of parts){
      const observed=s.view?.observedTokens??0,complete=!!s.view?.usageComplete&&terminal(s);
      const charge=complete?observed:Math.max(observed,s.reservedTokens);
      chargedTokens+=charge;heldTokens+=Math.max(0,charge-observed);
      requests+=terminal(s)&&s.view?.requests!==undefined?s.view.requests:s.reservedRequests;
    }
    return {...f.seed.budget!,chargedTokens,heldTokens,requests};
  }
  function add(f:Flow,outer:SuperExecution,role:Role,label:string,kind:'text'|'code',p:SuperNativePolicy,dependsOn:Role[]=[]){
    const e:SuperExecution={...outer,key:outer.key+':'+role,kind,nativeId:null,preview:undefined,policy:p,collaboration:undefined,state:'prepared',objective:'',result:null,digest:null,error:null,observedTokens:null,usageComplete:false,finishedAt:null};
    f.steps.push({role,label,dependsOn,execution:e,admitted:false,reservedTokens:p.tokens+(p.leader?48000:0),reservedRequests:p.requests+(p.leader?2:0)});
  }
  const artifact=(f:Flow)=>f.steps.find(s=>s.role==='takeover')??f.steps.find(s=>s.role==='synthesis')??f.steps.find(s=>s.role==='execute');
  function checks(f:Flow){
    const a=artifact(f);if(!a?.view)return [];
    if(f.seed.collaborationMode==='dsh-development'){
      if(!a.view.digest)return [];
      const lead=a.view.development,digest=a.view.digest,machine=validateArtifact(f.seed.criteria!,a.view);
      try{
        if(!lead?.developmentPlan||!lead.developmentReview||lead.developmentReview.expertDigest!==digest)throw Error('Missing current review');
        // Reuse the native review protocol. Evidence references were checked by DshLeadService.
        const review=validateDevelopmentReview(lead.developmentReview,lead.developmentPlan,digest,lead.developmentReview.checks.flatMap(c=>c.evidenceRefs),false);
        if(review.checks.every(c=>c.status==='passed')&&(lead.status!=='completed'||lead.reviewedDigest!==digest))throw Error('Review not complete');
        return [...machine,...review.checks.map(c=>({id:'dsh:'+c.id,label:lead.developmentPlan!.evaluation.find(v=>v.id===c.id)!.criterion,status:c.status,source:'reviewer' as const,evidence:c.explanation+'\n'+c.evidenceRefs.join('\n'),digest}))];
      }catch{return [...machine,{id:'dsh-review',label:'DeepSeek 统一验收',status:'unknown' as const,source:'reviewer' as const,evidence:'尚无绑定当前产物的完整 DeepSeek 验收回执。',digest}];}
    }
    if(a.view.state!=='review')return [];
    const machine=validateArtifact(f.seed.criteria!,a.view),review=f.steps.find(s=>s.role==='review');
    if(!review)return machine;
    const independent=review.view?.state==='review'&&review.reviewDigest===a.view.digest?reviewerChecks(f.seed.criteria!,review.view.result??'',a.view.digest!):
      f.seed.criteria!.map(c=>({id:c.id,label:c.label,status:'unknown' as const,source:'reviewer' as const,evidence:'独立核查尚未完成或产物已变化',digest:a.view!.digest??''}));
    // Deterministic failures cannot be overruled by a model's approval.
    return [...machine.filter(c=>f.seed.criteria!.find(v=>v.id===c.id)!.type!=='review'),...independent];
  }
  function view(f:Flow):NativeView {
    const a=artifact(f),result=a?.view?.result??null,digest=a?.view?.digest??null,allChecks=checks(f);
    const validation=allChecks.some(c=>c.status==='failed')?'failed':allChecks.some(c=>c.status==='unknown')?'unknown':allChecks.length?'passed':'pending';
    const unknown=f.steps.some(s=>s.view?.state==='unknown'||s.execution.state==='unknown');
    const running=f.steps.some(s=>['active','dispatching'].includes(s.execution.state));
    const failed=f.steps.find(s=>s.view?.state==='blocked'&&s.role!=='execute')??(f.seed.collaborationMode!=='handoff'?f.steps.find(s=>s.view?.state==='blocked'):undefined);
    const pending=f.steps.some(s=>s.execution.state==='prepared');
    const state=f.stopped?(running?'active':unknown?'unknown':'cancelled'):unknown?'unknown':f.error||failed?'blocked':running||pending?'active':a?.view?.state==='review'?(validation==='passed'?'review':'blocked'):'blocked';
    const current=f.steps.filter(s=>['active','dispatching','unknown'].includes(s.execution.state)).map(s=>s.label).join('、');
    const stage=f.stopped?'正在停止执行':current?`${current}${unknown?'：回执待核对':'进行中'}`:state==='review'?'产物验证完成，等待你的验收':state==='blocked'?'需要处理后继续':'等待下一协作步骤';
    const collaboration:SuperCollaboration={mode:f.seed.collaborationMode!,stage,...(f.seed.collaborationMode==='dsh-development'&&a?.view?.development?{development:a.view.development}:{}),participants:f.steps.flatMap(s=>[{key:s.execution.key,label:s.label,kind:s.execution.kind,provider:s.execution.policy!.leader?'DSH + Codex':s.execution.policy!.provider==='codex'?'Codex':'DeepSeek',nativeId:s.execution.nativeId,state:s.execution.state,inputChars:s.execution.objective.length,dependsOn:s.dependsOn},...(s.view?.participants??[])]),checks:allChecks,artifactDigest:digest,validation,budget:budget(f)};
    const continuation=JSON.stringify({artifact:a?.view?.continuation??null,checks:allChecks.filter(c=>c.status!=='passed')});
    const repair=state==='blocked'&&!f.error&&validation==='failed'&&f.seed.collaborationMode==='dsh-development'&&a?.view?.repair?a.view.repair:state==='blocked'&&!f.error&&!failed&&validation==='failed'&&digest?{fingerprint:superHash({artifact:a?.view?.continuation,checks:allChecks.filter(c=>c.status==='failed').map(c=>c.id)}),feedback:JSON.stringify(allChecks.filter(c=>c.status==='failed'))}:undefined;
    return {state,result,digest,continuation,collaboration,tokenBreakdown:sumTokenBreakdowns(f.steps.filter(s=>s.admitted).map(s=>s.view?.tokenBreakdown)),quiescent:!running&&!unknown,observedTokens:f.steps.reduce((n,s)=>n+(s.view?.observedTokens??0),0),usageComplete:f.steps.filter(s=>s.admitted).length>0&&f.steps.filter(s=>s.admitted).every(s=>s.view?.usageComplete&&terminal(s)),requests:f.steps.reduce((n,s)=>n+(s.view?.requests??0),0),...(repair?{repair}:{}),...(f.error?{error:f.error}:{})};
  }
  function input(f:Flow,s:Step,outer:SuperExecution){
    const criteria=f.seed.criteria!,deps=f.steps.filter(d=>s.dependsOn.includes(d.role));
    if(f.seed.collaborationMode==='dsh-development')return projectContext('DeepSeek 制订开发计划与验收标准，Codex 执行与集成，DeepSeek 根据真实证据统一验收',outer.objective,criteria,null,16000,true);
    if(s.role==='consult')return projectContext('局部咨询：只回答给定问题；不承担实现和最终验收',f.seed.consultation!,[],null,12000);
    if(s.role==='branch-a'||s.role==='branch-b')return projectContext('独立分工：仅交付自己的部分',f.seed.branches![s.role==='branch-a'?0:1],[],{taskGoal:outer.objective},12000);
    if(s.role==='review'){
      const a=artifact(f)!;s.reviewDigest=a.view!.digest!;
      const requestedChanges=store.tickets.get(f.ticketId)?.inputs.flatMap(i=>outer.inputIds.includes(i.id)&&i.kind==='trigger'&&i.human&&!i.context?[store.triggers.get(i.triggerId)?.text??'']:[])??[];
      return projectContext('独立核查。根据原始目标、验收项和产物证据逐项判断；证据不足写 unknown。不能声称运行过测试。只输出 JSON {"checks":[{"id":"原验收项 id","status":"passed|failed|unknown","evidence":"证据与局限"}]}，全部验收项恰好一次。',f.seed.objective,criteria,{requestedChanges,artifact:a.view!.reviewMaterial??a.view!.continuation,hostChecks:validateArtifact(criteria,a.view!).filter(c=>c.source==='host'&&c.status!=='unknown')},12000);
    }
    return projectContext(s.role==='takeover'?'升级接管：前一执行者已停止。保留完整目标、合同和已有产物，修复明确失败项，不重放未知请求':s.role==='synthesis'?'整合独立分工的材料，解决矛盾后给出最终结果':'执行任务并交付结果',outer.objective,criteria,{references:deps.map(d=>({role:d.role,material:d.view?.continuation??'',status:d.view?.state,checks:d.role==='execute'?validateArtifact(criteria,d.view!):undefined}))},s.execution.kind==='code'?16000:12000);
  }
  async function launch(f:Flow,s:Step,outer:SuperExecution){
    if(s.execution.state!=='prepared'||f.stopped||isEnded(f))return;
    try{
      if(!s.execution.objective){
        const raw=input(f,s,outer);
        s.execution.objective=memory?await memory.project(f.seed,s.execution,s.role,s.role==='consult'?f.seed.consultation!:s.role.startsWith('branch-')?f.seed.branches![s.role==='branch-a'?0:1]:outer.objective,raw,s.execution.kind==='code'?16000:12000):raw;
        // Source reads can yield: cancellation remains authoritative before any dispatch.
        if(isEnded(f)||get(outer)?.stopped)return;
        const p=native.preview({...f.seed,kind:s.execution.kind},s.execution.objective,s.execution.key+':preview',s.execution.policy);
        if(s.execution.kind==='code'&&p.binding!==f.binding)throw superError('SUPER_CONTRACT_CHANGED');
        s.execution.preview=p.native;save(f);
      }
      if(!s.admitted)store.atomic(()=>{
        const b=budget(f);
        if(b.chargedTokens+s.reservedTokens>b.tokenLimit)throw superError('SUPER_TOKEN_LIMIT');
        if(b.requests+s.reservedRequests>b.maxRequests)throw superError('SUPER_REQUEST_LIMIT');
        s.admitted=true;save(f);
      });
      if(!s.execution.nativeId){s.execution.nativeId=native.create({...f.seed,kind:s.execution.kind},s.execution);save(f);}
    }catch(e){f.error=errorCode(e);save(f);return;}
    s.execution.state='dispatching';save(f);
    try{await native.start(s.execution,s.resumeKey);}catch(e){
      const latest=get(outer)!;const part=latest.steps.find(v=>v.role===s.role)!;
      part.execution.state=busy.has(errorCode(e))?'prepared':'unknown';part.execution.error=errorCode(e);save(latest);return;
    }
    const latest=get(outer)!;const part=latest.steps.find(v=>v.role===s.role)!;
    part.execution.state='active';save(latest);
    if(latest.stopped||isEnded(latest)){await native.cancel(part.execution);return;}
    store.event(outer.ticketId,'collaboration',`${part.label}已开始；上下文 ${part.execution.objective.length} 字符。`);
  }
  const wrapped:SuperBackend={
    capabilities:()=>{const caps=native.capabilities();return {...caps,collaborationModes:collaborationModes.filter(m=>m.id!=='dsh-development'||caps.code).map(m=>m.id)};},
    preview(seed,objective,key){
      if(!seed.collaborationMode)return native.preview(seed,objective,key);
      const p=native.preview(seed,objective,key+':scope',mainPolicy(seed));
      const id=randomUUID();store.set('collaboration-preview',id,{binding:p.binding,seed} satisfies Preview);
      const binding=superHash({native:p.binding,mode:seed.collaborationMode,criteria:seed.criteria,budget:seed.budget,question:seed.consultation,branches:seed.branches});
      return {contract:{...(p.contract as object),collaboration:{mode:seed.collaborationMode,criteria:seed.criteria,budget:seed.budget}},binding,native:{id,contractHash:binding}};
    },
    create(seed,e){
      if(!seed.collaborationMode)return native.create(seed,e);
      if(get(e))return 'collaboration:'+e.key;
      const preview=e.preview&&store.get<Preview>('collaboration-preview',e.preview.id);if(!preview)throw superError('SUPER_PREVIEW_MISSING');
      const f:Flow={key:e.key,ticketId:e.ticketId,seed,binding:preview.binding,steps:[],stopped:false},p=mainPolicy(seed);
      if(seed.collaborationMode==='consult')add(f,e,'consult','局部咨询','text',policy('text',p.provider==='codex'?'deepseek':'codex'));
      if(seed.collaborationMode==='parallel'&&seed.kind==='text'){
        add(f,e,'branch-a','分工一','text',policy('text','deepseek'));add(f,e,'branch-b','分工二','text',policy('text','codex'));
        add(f,e,'synthesis','整合结果','text',policy('text','codex'),['branch-a','branch-b']);
      }else add(f,e,'execute',seed.collaborationMode==='dsh-development'?'DeepSeek 规划 · Codex 执行 · DeepSeek 验收':seed.collaborationMode==='parallel'?'并行实现与集成':'完成任务',seed.kind,p,seed.collaborationMode==='consult'?['consult']:[]);
      if(seed.collaborationMode==='review')add(f,e,'review','独立核查','text',policy('text',p.provider==='codex'?'deepseek':'codex'),['execute']);
      save(f);return 'collaboration:'+e.key;
    },
    async start(e,key){if(!get(e))return native.start(e,key);await this.advance!(e);},
    inspect(e){const f=get(e);if(!f)return native.inspect(e);refresh(f);return view(f);},
    async advance(e){
      let f=get(e);if(!f)return;
      refresh(f);if(f.stopped||isEnded(f)||f.error||f.steps.some(s=>s.execution.state==='unknown'))return;
      const first=f.steps.find(s=>s.role==='execute');
      if(f.seed.collaborationMode==='handoff'&&first&&!f.steps.some(s=>s.role==='takeover')){
        const failed=first.view?.state==='blocked'||first.view?.state==='review'&&validateArtifact(f.seed.criteria!,first.view).some(c=>c.status==='failed');
        if(failed){
          if(!first.view?.quiescent){f.error='SUPER_HANDOFF_NOT_SETTLED';save(f);return;}
          try{await native.retire?.(first.execution,e.key+':takeover');}catch(error){f.error=errorCode(error);save(f);return;}
          f=get(e)!;if(f.stopped||isEnded(f))return;
          add(f,e,'takeover','升级接管',f.seed.kind,policy(f.seed.kind,first.execution.policy!.provider==='deepseek'?'codex':'deepseek','direct',f.seed.kind==='code'),['execute']);save(f);
          store.event(f.ticketId,'collaboration','已冻结前序回执；接管者保留原目标、范围、验收项与剩余预算。');
        }
      }
      for(const role of f.steps.map(s=>s.role)){
        f=get(e)!;if(f.stopped||isEnded(f)||f.error||f.steps.some(s=>s.execution.state==='unknown'))break;
        const s=f.steps.find(v=>v.role===role)!;
        if(s.execution.state!=='prepared')continue;
        if(s.dependsOn.some(dep=>{const d=f!.steps.find(v=>v.role===dep)!;return s.role==='takeover'?!terminal(d):d.view?.state!=='review';}))continue;
        if(f.steps.filter(v=>['active','dispatching'].includes(v.execution.state)).length>=2)continue;
        await launch(f,s,e);
      }
    },
    async cancel(e){
      const f=get(e);if(!f)return native.cancel(e);
      f.stopped=true;save(f);
      for(const s of f.steps)if(s.execution.nativeId&&!terminal(s)&&s.view?.state!=='cancelled')await native.cancel(s.execution);
    },
    async reconcile(e,key){
      const f=get(e);if(!f)return native.reconcile(e,key);
      // A source read failed before the pending participant was created. Explicit
      // local recovery may reread it, but never replays a native/unknown request.
      if(!f.stopped&&f.error&&['SUPER_MEMORY_SOURCE_UNVERIFIED','SUPER_MEMORY_SOURCE_UNAVAILABLE','SUPER_MEMORY_CONSTRAINT_BUDGET'].includes(f.error)&&
        f.steps.some(s=>s.execution.state==='prepared'&&!s.execution.nativeId)&&!f.steps.some(s=>['unknown','active','dispatching'].includes(s.execution.state))){
        delete f.error;save(f);return;
      }
      if(!f.stopped&&['SUPER_TOKEN_LIMIT','SUPER_REQUEST_LIMIT'].includes(f.error??'')&&f.steps.some(s=>s.execution.state==='prepared'&&!s.admitted)){
        // Reconcile only this task's completed native receipts before reevaluating the original limits.
        for(const prior of store.list<Flow>('collaboration').filter(v=>v.ticketId===f.ticketId)){
          refresh(prior);
          for(const step of prior.steps)if(step.execution.nativeId&&terminal(step)&&!step.view?.usageComplete)await native.reconcileUsage?.(step.execution,key+':budget:'+step.execution.key);
          refresh(prior);
        }
        const b=budget(f),pending=f.steps.find(s=>s.execution.state==='prepared'&&!s.admitted)!;
        if(b.chargedTokens+pending.reservedTokens>b.tokenLimit)throw superError('SUPER_TOKEN_LIMIT');
        if(b.requests+pending.reservedRequests>b.maxRequests)throw superError('SUPER_REQUEST_LIMIT');
        delete f.error;save(f);return;
      }
      if(f.stopped||f.error)throw superError('SUPER_RECONCILE_UNAVAILABLE');
      for(const s of f.steps)if(s.execution.nativeId&&['unknown','blocked'].includes(s.execution.state)){
        await native.reconcile(s.execution,key+':'+s.role);
        const v=native.inspect(s.execution);
        // Reconciliation may inspect/resume the existing identity. It never creates another participant.
        if(v.state==='ready'){s.execution.state='prepared';s.resumeKey=key+':resume:'+s.role;}else s.execution.state=v.state;
        s.view=v;save(f);
      }
    },
    async reconcileUsage(e,key){
      const f=get(e);if(!f)return native.reconcileUsage?.(e,key);
      refresh(f);
      for(const s of f.steps)if(s.execution.nativeId&&!s.view?.usageComplete&&terminal(s))await native.reconcileUsage?.(s.execution,key+':'+s.role);
      refresh(f);
    },
    async accept(e,key,digest,reason){
      const f=get(e);if(!f)return native.accept(e,key,digest,reason);
      refresh(f);const current=view(f),a=artifact(f);
      if(current.state!=='review'||current.digest!==digest||!a)throw superError('SUPER_STALE_RESULT');
      await native.accept(a.execution,key,digest,reason);
    },
  };
  return wrapped;
}
