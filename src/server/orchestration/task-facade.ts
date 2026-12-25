import {sharedFileIds,type AgentFileLibrary} from './task-files.js';
import {artifactCheckMessage} from '../../shared/dsh-planning-contract.js';
import {resultContractSchema,checkResultContract} from '../../shared/result-contract.js';
import {readTaskArchives} from './task-archives.js';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {agentTaskId,type AgentTask,type AgentTaskCapabilities,type AgentTaskEvidence,type AgentTaskListItem,type AgentTaskCardContent} from '../../shared/agent-task.js';
import {boundedCardContent} from './task-card-content.js';
import {validAgentTaskTarget,smartTaskSummary,superTaskSummary,legacyTaskSummary,type AgentTaskTarget,type AgentTaskState} from '../../shared/agent-task-center.js';
import type {OrchestrationDetail} from '../../shared/orchestration.js';
import type {SuperExecution} from '../../shared/superagent.js';
import type {AcceptanceService} from '../acceptance/service.js';
import {readAgentTaskOverview,type TaskCenterServices} from './task-center.js';
import {resolveLeadPolicy} from './lead-policy.js';
import {codeCost,dshCost,summarizeCost,type CostObservation} from './cost-ledger.js';
import {leadRequestId} from './dsh-lead.js';
import {planSubmitSchema} from './gpt-plan.js';
import type {AgentSession,AgentSessions,AgentGuidance} from '../../shared/agent-session.js';
import {leaderSession} from './agent-sessions.js';
import {codeTaskDecision,textTaskDecision} from './agent-task-decision.js';

const failure=(code:string,status=409)=>Object.assign(Error(code),{code,status});
export const taskGuidanceSchema=z.object({requestId:z.string().uuid(),sessionId:z.string().min(1).max(1024),commandId:z.string().min(1).max(200).optional(),text:z.string().trim().min(1).max(3000).refine(v=>!v.includes('\0'))}).strict();
const createSchema=z.object({fileIds:sharedFileIds.optional(),requestId:z.string().uuid(),kind:z.enum(['text','code']),objective:z.string().trim().min(1).max(12000),leadMode:z.enum(['auto','fast','deep']).default('auto'),expertPolicy:z.enum(['none','codex','deepseek','chatgpt']).default('none'),profileId:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),requiresVerification:z.boolean().default(false),outputContract:resultContractSchema.optional(),dispatchReviewVersion:z.literal(1).optional(),decisionPolicy:z.literal('dsh-v1').optional()}).strict();
export const taskActionSchema=z.object({requestId:z.string().uuid(),action:z.enum(['start','pause','cancel','accept','request_changes','revise']),reason:z.string().trim().min(1).max(2000).optional(),digest:z.string().regex(/^[a-f0-9]{64}$/).optional(),expectedRevision:z.number().int().min(0).max(1000).optional(),feedbackRevision:z.number().int().min(1).max(1000).optional()}).strict().refine(v=>v.action==='revise'||v.feedbackRevision===undefined);
const state=(s:AgentTaskState):AgentTask['status']=>({ready:'created',running:'running',waiting:'awaiting',review:'submitted',accepted:'accepted',changes:'awaiting',blocked:'failed',unknown:'unknown',stopping:'running',cancelled:'cancelled',failed:'failed'} as const)[s];
const emptyCost=()=>summarizeCost([]);
// A collaboration's nativeId names its flow, not a code/text executor. An empty
// participant list remains empty when execution was stopped before dispatch.
const nativeParticipants=(execution:SuperExecution)=>execution.collaboration?.participants??[execution];
function codexCost(id:string,detail?:OrchestrationDetail):CostObservation[]{return detail?.measurements?.commands.filter(c=>c.usageStatus!=='not_started').map(c=>({key:id+':'+c.commandId,provider:c.providerId==='deepseek'?'deepseek' as const:'codex' as const,inputTokens:c.tokens?.inputTokens??null,cachedInputTokens:c.tokens?.cachedInputTokens??null,outputTokens:c.tokens?.outputTokens??null,estimatedUsd:null,unknown:c.usageStatus!=='observed'}))??[];}

/** Stable identities and projections over native stores. It does not create a second scheduler. */
export class TaskFacade {
 constructor(readonly services:TaskCenterServices,private acceptance?:AcceptanceService,private syncAcceptance:()=>void=()=>{},private archiveFile?:string,readonly fileLibrary?:AgentFileLibrary){}
 private reads?:Map<string,unknown>;
 private read<T>(key:string,load:()=>T):T {if(!this.reads)return load();if(!this.reads.has(key))this.reads.set(key,load());return this.reads.get(key) as T;}
 private text(id:string){return this.read('text:'+id,()=>this.services.orchestration!.smart!.detail(id));}
 private code(id:string){return this.read('code:'+id,()=>this.services.code!.detail(id));}
 private plan(id:string){return this.read('plan:'+id,()=>this.services.plans!.detail(id));}
 private super(id:string){return this.read('super:'+id,()=>this.services.superagent!.detail(id));}
 private legacy(id:string){return this.read('legacy:'+id,()=>this.services.orchestration!.detail(id));}
 /** Reuse evidence only inside this synchronous GET. Mutations and later reads are fresh. */
 snapshot(id:string){
  const view=new TaskFacade(this.services,this.acceptance,this.syncAcceptance,this.archiveFile,this.fileLibrary);view.reads=new Map();
  id=view.canonicalId(id);const task=view.get(id);
  if(task.archived)return {task,contract:null,evidence:{files:[],truncated:false,tests:[],treeHash:null,verified:false},events:[]};
  return {task,contract:view.contract(id),evidence:view.evidence(id),events:view.events(id).events};
 }
 target(id:string):AgentTaskTarget {
  const index=id.indexOf(':'),target=validAgentTaskTarget(id.slice(0,index),id.slice(index+1));
  if(index<0||!target)throw failure('TASK_ID_INVALID',400);return target;
 }
 cardContent(id:string,visited=new Set<string>()):AgentTaskCardContent {
  if(visited.has(id)||visited.size>=8)return boundedCardContent('',null);visited.add(id);
  if(id.startsWith('legacy:archive-')){const t=readTaskArchives(this.archiveFile).find(t=>t.id===id);if(!t)throw failure('TASK_ARCHIVE_NOT_FOUND',404);return boundedCardContent(t.objective,t.result);}
  const target=this.target(id);
  if(target.kind==='code')return this.services.code!.cardContent(target.id);
  if(target.kind==='text'){const smart=this.services.orchestration?.smart;if(!smart)throw failure('TASK_NOT_FOUND',404);return smart.cardContent(target.id);}
  if(target.kind==='plan'){
   const p=this.services.plans?.taskRecords().find(p=>p.id===target.id);if(!p)throw failure('TASK_NOT_FOUND',404);
   const revision=p.revisions.at(-1)!;return revision.taskId?this.cardContent(revision.plan.target.kind+':'+revision.taskId,visited):boundedCardContent(revision.plan.title,null);
  }
  if(target.kind==='super'){
   const t=this.services.superagent!.detail(target.id,false),last=t.executions.at(-1),child=last?nativeParticipants(last).find(p=>p.kind==='code'&&p.nativeId):null;
   const content=child?.nativeId?this.cardContent('code:'+child.nativeId,visited):boundedCardContent(t.title,last?.result??null);
   return {...content,objective:t.title};
  }
  const t=this.services.orchestration?.list().find(t=>t.id===target.id);if(!t)throw failure('TASK_NOT_FOUND',404);
  return boundedCardContent('',null);
 }
 canonicalId(id:string):string {
  if(id.startsWith('legacy:archive-'))return id;
  let target=this.target(id);
  if(target.kind==='super'||target.kind==='plan')return agentTaskId(target);
  const overview=readAgentTaskOverview(this.services,{refreshNative:false});
  if(target.kind==='legacy'){
   const nativeOwner=this.services.orchestration?.ownerForRun?.(target.id);
   const task=nativeOwner?null:this.services.orchestration?.smart?.list().find(t=>t.codexRunId===target.id);
   if(nativeOwner)target={kind:'text',id:nativeOwner.id};else if(task)target={kind:'text',id:task.id};
  }
  const owner=overview.ownedTasks?.find(t=>t.kind===target.kind&&t.id===target.id);
  if(owner)return agentTaskId({kind:'super',id:owner.parentId});
  const plan=this.services.plans?.taskRecords().find(p=>p.revisions.some(r=>r.taskId===target.id&&r.plan.target.kind===target.kind));
  return plan?agentTaskId({kind:'plan',id:plan.id}):agentTaskId(target);
 }
 capabilities(local:boolean):AgentTaskCapabilities {
  const smart=this.services.orchestration?.smart,code=this.services.code,codeCapabilities=code?.capabilities();
  const decisionKinds:('text'|'code')[]=[];
  if(smart?.capabilities().decisionPolicy==='dsh-v1')decisionKinds.push('text');
  if(codeCapabilities?.decisionPolicy==='dsh-v1')decisionKinds.push('code');
  return {...(this.fileLibrary?{taskFilesVersion:1 as const}:{}),...(smart?.capabilities().dispatchReviewVersion||codeCapabilities?.dispatchReviewVersion?{dispatchReviewVersion:1 as const}:{}),...(smart?.prepareContinuation?{textContinuation:true,textExecutionContractVersion:1 as const,textExecutors:{deepseek:smart.capabilities().deepseek||!!smart.capabilities().decisionPolicy,codex:smart.capabilities().codex}}:{}),cardPreview:'saved-v1',...(code?.revisionPolicy?.()?{revisionPolicy:code.revisionPolicy()}:{}),decisionPolicy:'dsh-v1',decisionKinds,version:1,listProjection:'summary-v1',sessionObservation:'public-v1',available:!!(smart||code||this.services.plans),local,leadModes:local?['auto','fast','deep']:['auto'],codeLead:'codex',text:!!smart,code:!!code,plan:!!this.services.plans,
   profiles:codeCapabilities?.profiles??[],chatgpt:{official:'remote-mcp-oauth',fallback:'manual',localPlugin:'experimental',desktopProbe:'disabled'},limits:{fastDecisions:2,fastExperts:1,learningRouter:false}};
 }
 /** Native IDs are resolved through server-owned parent records, never browser-supplied paths. */
 private sessionEntries(id:string){
  const entries:{session:AgentSession;target:AgentTaskTarget;historical:boolean}[]=[],visited=new Set<string>();
  const add=(target:AgentTaskTarget,sessions:AgentSession[],historical:boolean,label='')=>{
   for(const s of sessions)entries.push({target,historical,session:{...s,id:agentTaskId(target)+'/session/'+encodeURIComponent(s.id),label:label+s.label,...(historical?{guidance:{mode:'unavailable' as const,reason:'历史轮次只读，请选择当前执行会话。'}}:{})}});
  };
  const visit=(target:AgentTaskTarget,historical=false,label='')=>{
   const key=agentTaskId(target);if(visited.has(key))return;visited.add(key);
   if(target.kind==='code'){add(target,this.services.code!.agentSessions(target.id),historical,label);return;}
   if(target.kind==='legacy'){add(target,this.services.orchestration!.agentSessions(target.id),historical,label);return;}
   if(target.kind==='text'){
    const d=this.text(target.id);
    if(d.leader)add(target,[leaderSession(d.leader,d.objective)],historical,label);
    if(d.codexRunId)visit({kind:'legacy',id:d.codexRunId},historical,label);
    else if(!d.leader)add(target,[{id:'direct',label:'文字 Agent',provider:'DeepSeek',role:'main',objective:d.objective,status:d.status,threadId:null,turns:[{id:d.id,turnId:null,status:d.status,createdAt:d.createdAt,output:d.answer,activities:[],guidance:[]}],guidance:{mode:'unavailable',reason:'此调用没有公开的过程摘要，也不支持中途注入。'}}],historical,label);
    return;
   }
   if(target.kind==='plan'){
    const plan=this.plan(target.id);for(const revision of plan.revisions)if(revision.taskId)visit({kind:revision.plan.target.kind,id:revision.taskId},historical||!!plan.cancelled||revision!==plan.revisions.at(-1),'计划第 '+revision.revision+' 版 · ');return;
   }
   const work=this.services.superagent!.detail(target.id,false),used=new Set(work.executions.flatMap(e=>e.inputIds));
   add(target,[{id:'coordinator',label:'持续任务协调',provider:'Super Agent',role:'coordinator',objective:work.title,status:work.state,threadId:null,
    guidance:work.canContinue?{mode:'next-cycle'}:{mode:'unavailable',reason:'任务已结束、预算用尽或等待恢复，当前不能继续。'},
    turns:[{id:'messages',turnId:null,status:work.state,createdAt:work.createdAt,output:null,
     activities:work.messages.map(m=>({id:m.id,threadId:'coordinator',turnId:'messages',kind:'message' as const,text:m.text,at:m.at,complete:true})),
     guidance:work.messages.filter(m=>!m.contextOnly).map(m=>({id:m.requestId??m.id,commandId:'messages',text:m.text,state:used.has(m.id)?'delivered' as const:'queued' as const,createdAt:m.at,updatedAt:m.at,...(used.has(m.id)?{delivery:'turn-input' as const}:{})}))}]}],historical,label);
   for(const e of work.executions)for(const participant of nativeParticipants(e))if(participant.nativeId)visit({kind:participant.kind,id:participant.nativeId},historical||['accepted','stopped'].includes(work.state)||e!==work.executions.at(-1),'第 '+e.cycle+' 轮 · '+('label' in participant?participant.label+' · ':''));
  };
  visit(this.target(id));return entries;
 }
 sessions(id:string):AgentSessions {
  id=this.canonicalId(id);
  if(id.startsWith('legacy:archive-')){this.get(id);return {version:1,taskId:id,sessions:[],warnings:['归档只保留任务结果；没有会话过程记录。']};}
  const sessions=this.sessionEntries(id).map(e=>e.session);
  return {version:1,taskId:id,sessions,warnings:sessions.length?[]:['尚未建立执行会话。开始执行后将在此显示。']};
 }
 async guidance(id:string,raw:unknown):Promise<AgentGuidance>{
  const input=taskGuidanceSchema.parse(raw);
  if(id!==this.canonicalId(id)||id.startsWith('legacy:archive-'))throw failure('GUIDANCE_PARENT_REQUIRED');
  const entry=this.sessionEntries(id).find(e=>e.session.id===input.sessionId);
  if(!entry||entry.historical)throw failure('GUIDANCE_SESSION_UNAVAILABLE');
  if(entry.target.kind==='super'&&entry.session.role==='coordinator'){
   if(input.commandId)throw failure('GUIDANCE_COMMAND_INVALID',400);
   const work=await this.services.superagent!.action(entry.target.id,{requestId:input.requestId,action:'message',text:input.text}),message=work.messages.find(m=>m.requestId===input.requestId),delivered=!!message&&work.executions.some(e=>e.inputIds.includes(message.id));
   return {id:input.requestId,commandId:'messages',text:input.text,state:delivered?'delivered':'queued',createdAt:message?.at??Date.now(),updatedAt:Date.now(),...(delivered?{delivery:'turn-input'}:{})};
  }
  if(!input.commandId||!entry.session.turns.some(t=>t.id===input.commandId))throw failure('GUIDANCE_COMMAND_INVALID',400);
  const request={requestId:input.requestId,commandId:input.commandId,text:input.text};
  if(entry.target.kind==='code')return this.services.code!.guide(entry.target.id,request);
  if(entry.target.kind==='legacy')return this.services.orchestration!.guide(entry.target.id,request);
  throw failure('GUIDANCE_TURN_UNAVAILABLE');
 }
 async create(raw:unknown,local=true):Promise<AgentTask>{
  if((raw as {kind?:string})?.kind==='plan'){
   const input=z.object({kind:z.literal('plan'),...planSubmitSchema.shape}).strict().parse(raw);
   if(!local&&input.plan.target.kind==='text'&&input.plan.target.expert!=='auto')throw failure('LEAD_SELECTION_LOCAL_ONLY',403);
   if(!this.services.plans)throw failure('PLAN_DISABLED',503);
   const record=await this.services.plans.submit({requestId:input.requestId,plan:input.plan},this.services.plans.owner());
   return this.get('plan:'+record.id);
  }
  const input=createSchema.parse(raw);
  if(input.kind!=='text'&&input.outputContract)throw failure('TEXT_RESULT_CONTRACT_REQUIRED',400);
  const service=input.kind==='code'?this.services.code:this.services.orchestration?.smart;
  // Honor the saved protocol on exact replay. New automatic DSH jobs always receive a delivery review.
  const defaultDispatch=!!input.decisionPolicy||!Object.hasOwn(raw as object,'leadMode')&&!Object.hasOwn(raw as object,'expertPolicy');
  const existing=defaultDispatch?service?.findCreated?.(input.requestId):null;
  const managed=input.dispatchReviewVersion||(defaultDispatch&&(existing
   ?(input.kind==='code'?this.code(existing).preview.dispatchReviewVersion:this.text(existing).dispatchReviewVersion)
   :service?.capabilities().decisionPolicy&&service.capabilities().dispatchReviewVersion));
  if(input.dispatchReviewVersion&&!service?.capabilities().dispatchReviewVersion)throw failure('DSH_DECISION_UNAVAILABLE',503);
  if(input.fileIds&&(!managed||!this.fileLibrary))throw failure('TASK_FILES_UNAVAILABLE',409);
  if(input.decisionPolicy||managed){
   if(input.leadMode!=='auto'||Object.hasOwn(raw as object,'expertPolicy'))throw failure('DSH_DECISION_SELECTION_CONFLICT',400);
   if(input.kind==='text'){
    const smart=this.services.orchestration?.smart;if(!smart)throw failure('DSH_DECISION_UNAVAILABLE',503);
    const files=input.fileIds?await this.fileLibrary!.freeze(input.requestId,input.fileIds):undefined;
    const record=smart.create({requestId:input.requestId,objective:input.objective,mode:'auto',decisionPolicy:'dsh-v1',...(managed?{dispatchReviewVersion:1}:{}),requiresVerification:input.requiresVerification,...(input.outputContract?{outputContract:input.outputContract}:{})},files);
    return this.get('text:'+record.id);
   }
   const code=this.services.code;if(!code)throw failure('DSH_DECISION_UNAVAILABLE',503);
   if(!input.profileId)throw failure('REGISTERED_CONTRACT_REQUIRED',400);
   if(!code.capabilities().profiles.some(p=>p.id===input.profileId))throw failure('CODE_PROFILE_DENIED',403);
   const files=input.fileIds?await this.fileLibrary!.freeze(input.requestId,input.fileIds):undefined;
   const preview=code.preview({requestId:leadRequestId(input.requestId+':facade-preview'),profileId:input.profileId,objective:input.objective,decisionPolicy:'dsh-v1',...(managed?{dispatchReviewVersion:1}:{}),requiresVerification:input.requiresVerification,developmentMode:'dsh-plan-v1',
    economics:{version:1,tokenLimit:600000,maxRequests:16,elapsedMsLimit:1800000,reserveTokens:{codex:100000,deepseek:16000},contextMode:'minimal',receiptMode:'compact-v1',planningMode:'contract-v1'}},files);
   const record=code.create({requestId:input.requestId,previewId:preview.id,contractHash:preview.contractHash});return this.get('code:'+record.id);
  }
  if(!local&&(input.leadMode!=='auto'||input.expertPolicy!=='none'))throw failure('LEAD_SELECTION_LOCAL_ONLY',403);
  const lead=resolveLeadPolicy(input);
  if(input.expertPolicy==='chatgpt')throw failure('USE_CHATGPT_PLAN_OR_MANUAL_HANDOFF',400);
  if(input.kind==='text'){
   const smart=this.services.orchestration?.smart;if(!smart)throw failure('SMART_DISABLED',503);
   const record=smart.create({requestId:input.requestId,objective:input.objective,mode:lead.mode==='fast'?(lead.expertPolicy==='codex'?'codex':'deepseek'):'codex',leadMode:input.leadMode,requiresVerification:input.requiresVerification,expertPolicy:input.expertPolicy,...(input.outputContract?{outputContract:input.outputContract}:{}),...(lead.mode==='deep'?{executionMode:'direct'}:{})});
   return this.get('text:'+record.id);
  }
  const code=this.services.code;if(!code||!input.profileId)throw failure('REGISTERED_CONTRACT_REQUIRED',400);
  const profile=code.capabilities().profiles.find(p=>p.id===input.profileId);if(!profile)throw failure('CODE_PROFILE_DENIED',403);
  if(input.expertPolicy!=='none'&&!profile.workerCount)throw failure('CONTRACT_HAS_NO_EXPERT',400);
  if(input.expertPolicy==='deepseek'&&profile.workerProvider!=='deepseek-code'||input.expertPolicy==='codex'&&profile.workerProvider!=='codex')throw failure('CONTRACT_EXPERT_MISMATCH',400);
  // Native preview identity freezes scope, baseline, tests and the existing admission budget.
  const preview=code.preview({requestId:leadRequestId(input.requestId+':facade-preview'),profileId:input.profileId,objective:input.objective,leadMode:input.leadMode,expertPolicy:input.expertPolicy,
   ...(input.expertPolicy==='none'?{executionMode:'direct'}:{}),economics:{version:1,tokenLimit:600000,maxRequests:16,elapsedMsLimit:1800000,reserveTokens:{codex:100000,deepseek:16000},contextMode:'minimal',receiptMode:'compact-v1',planningMode:'contract-v1'}});
  const record=code.create({requestId:input.requestId,previewId:preview.id,contractHash:preview.contractHash});return this.get('code:'+record.id);
 }
 list(){const overview=readAgentTaskOverview(this.services,{refreshNative:false});return {version:1 as const,tasks:[...overview.tasks.map(t=>this.get(agentTaskId(t))),...readTaskArchives(this.archiveFile)],warnings:overview.warnings,observedAt:overview.observedAt};}
 listSummary(){
  const overview=readAgentTaskOverview(this.services);
  const tasks:AgentTaskListItem[]=overview.tasks.map(t=>({id:agentTaskId(t),native:{kind:t.kind,id:t.id},kind:t.kind==='plan'?'plan':t.workType,objective:t.title,status:state(t.state),stage:t.stage,updatedAt:t.updatedAt}));
  for(const t of readTaskArchives(this.archiveFile))tasks.push({id:t.id,native:t.native,kind:t.kind,objective:t.objective,status:t.status,updatedAt:t.updatedAt,archived:true,stage:'历史记录已保留'});
  return {version:1 as const,projection:'summary-v1' as const,tasks,warnings:overview.warnings,observedAt:overview.observedAt};
 }
 private observations(target:AgentTaskTarget,visited=new Set<string>()):CostObservation[]{
  const id=agentTaskId(target);if(visited.has(id))return [];visited.add(id);
  if(target.kind==='text'){
   const d=this.text(target.id);
   return [...dshCost(id,d.leader),...(!d.leader&&d.startedAt&&!d.codexRunId?[{key:id+':direct',provider:'deepseek' as const,inputTokens:d.usage?.inputTokens??null,cachedInputTokens:d.usage?.cachedInputTokens??null,outputTokens:d.usage?.outputTokens??null,estimatedUsd:null}]:[]),...codexCost(d.codexRunId??id,d.codex)];
  }
  if(target.kind==='code'){const d=this.code(target.id);return [...dshCost(id,d.leader),...codeCost(id,d.economics),...(!d.economics&&d.commands.length?[{key:id+':unavailable',provider:'codex' as const,inputTokens:null,cachedInputTokens:null,outputTokens:null,estimatedUsd:null,unknown:true}]:[])];}
  if(target.kind==='legacy')return codexCost(id,this.legacy(target.id));
  if(target.kind==='plan')return this.plan(target.id).revisions.flatMap(r=>r.taskId?this.observations({kind:r.plan.target.kind,id:r.taskId},visited):[]);
  return this.super(target.id).executions.flatMap(e=>nativeParticipants(e).flatMap(p=>p.nativeId?this.observations({kind:p.kind,id:p.nativeId},visited):[]));
 }
 get(id:string):AgentTask {
  if(id.startsWith('legacy:archive-')){const archive=readTaskArchives(this.archiveFile).find(t=>t.id===id);if(!archive)throw failure('TASK_ARCHIVE_NOT_FOUND',404);return archive;}
  const target=this.target(id);
  let task:AgentTask={id,native:target,kind:target.kind==='plan'?'plan':(target.kind==='code'?'code':'text'),objective:'',leadMode:'auto',leadAgent:'codex',expertPolicy:'none',leadReason:'保留已有执行记录中的负责人。',status:'unknown',revisions:0,runs:[],artifacts:[],cost:emptyCost(),result:null,digest:null,updatedAt:0,actions:[],historical:true};
  let chatgpt=false,textFeedback=false,nativeStart:boolean|undefined,nativeCancel:boolean|undefined;
  if(target.kind==='text'){
   const d=this.text(target.id),control=d.codex?.run.control,direct=!d.mainAgent&&control;
   if(d.sharedFiles)task.sharedFiles=d.sharedFiles;
   Object.assign(task,{...(d.decisionPolicy?{decisionPolicy:d.decisionPolicy}:{}),objective:d.objective,leadMode:d.leadMode??'auto',leadAgent:d.mainAgent?'dsh-deepseek':d.route.provider==='deepseek'?'dsh-deepseek':'codex',expertPolicy:d.expertPolicy??(d.codexRunId&&d.mainAgent?'codex':'none'),historical:!d.leadMode&&!d.decisionPolicy,result:direct?d.codex!.run.finalReport:d.answer,digest:direct?d.codex!.reportDigest:d.resultDigest,acceptance:direct?d.codex!.run.acceptance:d.acceptance,runs:d.codexRunId?[d.codexRunId]:[],updatedAt:d.updatedAt});
   task.status=state(smartTaskSummary(d).state);
   task.executionContract=d.executionContract;task.outputContract=d.outputContract;
   if(d.outputContract&&task.result!==null&&d.leader?.status!=='needs_input')task.resultChecks=checkResultContract(task.result,d.outputContract);
   if(d.leader?.resultSource)task.resultSource=d.leader.resultSource;
   const originalReport=d.codex?.run.finalReport;
   if(d.leader?.reviewedDigest&&d.codex?.reportDigest===d.leader.reviewedDigest&&originalReport&&task.result&&originalReport!==task.result){
    task.expertDelivery={text:originalReport.slice(0,12000),truncated:originalReport.length>12000};
   }
   if(d.leader?.outputChecks?.some(c=>c.id.startsWith('expert-number:')))task.resultChecks=d.leader.outputChecks;
   textFeedback=d.leader?d.leader.status==='completed'||d.leader.status==='blocked'&&d.leader.failure?.code==='DSH_OUTPUT_CONTRACT_FAILED'&&!!task.resultChecks?.some(c=>c.status==='failed'):control?control.canAccept:d.status==='completed';
   task.questions=d.leader?.questions;
   const active=!!(d.leader?.active||control?.active),unknown=d.status==='unknown'||d.startState?.phase==='unknown';
   task.execution={active,pausePending:control?.phase==='pausing',cancelPending:d.leader?.cancelPending||control?.phase==='cancelling',
    message:control?.phase==='pausing'?'等待当前批次结束后暂停；当前执行仍占用处理槽。':d.startState?.phase==='rejected'?'本次开始被明确拒绝，尚未派发；任务关联已保留。':undefined};
   const canContinue=d.canContinue===true;
   task.continuation={canContinue,...(d.continuationSource?{supplement:d.continuationSource.supplement,parentTaskId:'text:'+d.continuationSource.parentTaskId,sourceDigest:d.continuationSource.sourceDigest,sourceRevision:d.continuationSource.feedbackRevision}:{}),
    ...(d.continuationTaskId?{followupTaskId:'text:'+d.continuationTaskId}:{}),...(!canContinue?{blockedReason:d.continuationTaskId?'已创建后续任务。':unknown?'请先核对原执行回执。':active?'当前任务仍在执行。':'等待可追溯的结果或补充问题。'}:{})};
   if(d.continuationSource)task.revisionOf={taskId:'text:'+d.continuationSource.parentTaskId,digest:d.continuationSource.sourceDigest,feedbackRevision:d.continuationSource.feedbackRevision};
   if(d.continuationTaskId){
    task.revisionTaskId='text:'+d.continuationTaskId;
    let current=d;const visited=new Set([d.id]);
    for(let count=0;current.continuationTaskId&&count<128;count++){
     const childId=current.continuationTaskId;if(visited.has(childId))break;visited.add(childId);
     let child;try{child=this.text(childId);}catch{break;}
     if(child.continuationSource?.parentTaskId!==current.id)break;
     task.continuation.latestTaskId='text:'+child.id;task.continuation.latestStatus=state(smartTaskSummary(child).state);current=child;
    }
   }
   nativeStart=d.mainAgent?!!d.leader?.canStart:control?control.canResume:d.status==='ready';
   nativeCancel=d.mainAgent?!!d.leader?.canCancel:control?control.canCancel:['ready','running','unknown'].includes(d.status);
   if(unknown)nativeStart=false;
   if(control?.canPause&&!d.mainAgent)task.actions.push('pause');
   if(!unknown&&control?.pauseRequested&&control.canResume&&!control.active&&!control.lastError&&!d.mainAgent){task.status='awaiting';task.actions.push('start');}
   task.decision=textTaskDecision(d,task.status);
   chatgpt=!!d.collaboration;
   if(d.mainAgent)task.cost.budget={kind:'soft',providerHardLimit:false,maxDecisions:d.dispatchReviewVersion?4:2,maxExperts:1};
  }else if(target.kind==='code'){
   const d=this.code(target.id),p=d.preview;
   if(p.sharedFiles)task.sharedFiles=p.sharedFiles;
   if(d.artifactChecks?.length)task.resultChecks=d.artifactChecks.map(c=>({id:'artifact:'+c.id,label:c.path+' 登记规范',status:c.status==='passed'?'passed':'failed',message:artifactCheckMessage(c)}));
   const summary=this.services.code!.taskSummaries().find(t=>t.id===target.id);if(summary){task.status=state(summary.state);task.updatedAt=summary.updatedAt;}
   Object.assign(task,{...(p.decisionPolicy?{decisionPolicy:p.decisionPolicy}:{}),objective:p.objective,leadMode:p.leadMode??'auto',leadAgent:p.mainAgent??'codex',expertPolicy:p.expertPolicy??(Object.keys(p.contract.workers).length?(p.workerProvider==='deepseek-code'?'deepseek':'codex'):'none'),historical:!p.leadMode&&!p.decisionPolicy,result:p.dispatchReviewVersion?(d.leader?.status==='completed'?d.leader.answer:null):d.leader?.answer??d.report,digest:p.dispatchReviewVersion&&d.leader?.status!=='completed'?null:d.final?.digest??null,acceptance:d.acceptance,revisions:d.acceptance?.revision??0,contractRef:p.profileId+':'+p.contractHash,runs:[d.id],artifacts:d.final?[d.final.treeHash,d.final.digest]:[]});
   if(d.revisionObjective)task.objective=d.revisionObjective;
   if(d.revisionOf)task.revisionOf={...d.revisionOf,taskId:'code:'+d.revisionOf.taskId};
   const followups=new Map(d.revisionTasks?.map(r=>[r.feedbackRevision,'code:'+r.taskId]));
   task.acceptanceFeedback=(d.acceptanceHistory??[]).filter(r=>r.decision==='request_changes').map(r=>({revision:r.revision,reason:r.reason,digest:r.digest,...(followups.has(r.revision)?{revisionTaskId:followups.get(r.revision)}:{})}));
   const latestFollowup=d.revisionTasks?.at(-1);if(latestFollowup)task.revisionTaskId='code:'+latestFollowup.taskId;
   if(d.canRevise)task.actions.push('revise');
   if(d.canRequestChanges)task.actions.push('request_changes');
   nativeStart=d.leader?d.leader.canStart:!d.active&&['ready','running'].includes(d.status);
   nativeCancel=d.leader?d.leader.canCancel:!['completed','cancelled'].includes(d.status);
   task.execution={active:d.active,pausePending:!!d.paused&&d.active,cancelPending:d.leader?.cancelPending};
   if(d.active&&!d.leader&&!d.paused)task.actions.push('pause');
   if(d.paused&&!d.active&&d.status==='running'){task.status='awaiting';task.actions.push('start');}
   task.decision=codeTaskDecision(d,task.status);
   const policy=d.economics?.policy??p.economics;if(policy)task.cost.budget={kind:'admission',providerHardLimit:false,tokenLimit:policy.tokenLimit,maxRequests:policy.maxRequests,elapsedMsLimit:policy.elapsedMsLimit};
  }else if(target.kind==='plan'){
   const d=this.plan(target.id),revision=d.revisions.at(-1)!;
   if(revision.taskId){const child=this.get(agentTaskId({kind:revision.plan.target.kind,id:revision.taskId}));task={...child,id,native:target,kind:'plan',objective:revision.plan.objective,revisions:revision.revision,runs:d.revisions.flatMap(r=>r.taskId?[r.taskId]:[]),updatedAt:d.updatedAt};}
   else Object.assign(task,{objective:revision.plan.objective,revisions:revision.revision,status:d.cancelled?'cancelled':'unknown'});
   task.actions=task.actions.filter(a=>a!=='revise');delete task.continuation;delete task.revisionTaskId;
   nativeStart=task.actions.includes('start');nativeCancel=task.actions.includes('cancel');
   chatgpt=true;
  }else if(target.kind==='super'){
   const d=this.super(target.id);nativeStart=false;nativeCancel=d.canStop;task.status=state(superTaskSummary(d).state);task.updatedAt=d.updatedAt;const last=d.executions.at(-1),primary=last&&nativeParticipants(last).find(p=>p.nativeId);
   if(primary?.nativeId){const child=this.get(agentTaskId({kind:primary.kind,id:primary.nativeId}));Object.assign(task,{leadAgent:child.leadAgent,expertPolicy:child.expertPolicy,contractRef:child.contractRef});}
   Object.assign(task,{kind:d.kind,objective:d.title,result:last?.result??null,digest:last?.digest??null,revisions:d.executions.length,runs:d.executions.flatMap(e=>nativeParticipants(e).flatMap(p=>p.nativeId?[p.nativeId]:[])),artifacts:d.executions.flatMap(e=>e.digest?[e.digest]:[])});
  }else{
   const d=this.legacy(target.id);task.status=state(legacyTaskSummary(d.run).state);task.updatedAt=d.run.updatedAt;Object.assign(task,{objective:d.run.objective,result:d.run.finalReport,digest:d.reportDigest,acceptance:d.run.acceptance,runs:[target.id]});
   nativeStart=d.run.control.canResume;nativeCancel=d.run.control.canCancel;
   task.execution={active:d.run.control.active,pausePending:d.run.control.phase==='pausing',cancelPending:d.run.control.phase==='cancelling'};
   if(d.run.control.canPause)task.actions.push('pause');
  }
  task.cost=summarizeCost(this.observations(target),{chatgpt,budget:task.cost.budget});
  if(task.decisionPolicy)task.leadReason=task.kind==='code'?'DeepSeek 决定执行计划和分工；Codex 按登记合同实现、核查和集成，用户最终验收。':'DeepSeek 理解目标并决定自行完成或请 Codex 核查；用户最终验收。';
  else if(!task.historical)task.leadReason=task.leadAgent==='codex'?'Codex 负责执行与核查，用户最终验收。':'DeepSeek 通过 DSH 决策，最多两次决策和一个 Codex 专家。';
  task.revisions=Math.max(task.revisions,task.acceptance?.revision??0);
  if(nativeStart===true||task.status==='created'&&nativeStart!==false)task.actions.push('start');
  if(nativeCancel===true||nativeCancel!==false&&['created','running','awaiting','unknown','failed'].includes(task.status))task.actions.push('cancel');
  if(task.status==='submitted'&&task.digest)task.actions.push('accept','request_changes');
  if(target.kind==='text'&&textFeedback&&task.digest&&task.result&&!task.execution?.active&&!['cancelled','unknown'].includes(task.status))task.actions.push('request_changes');
  if(task.resultChecks?.some(c=>c.status==='failed'))task.actions=task.actions.filter(a=>a!=='accept');
  if(task.historical&&target.kind==='super')task.actions=task.actions.filter(a=>a==='accept'||a==='cancel');
  if(nativeStart===false)task.actions=task.actions.filter(a=>a!=='start');
  task.actions=[...new Set(task.actions)];return task;
 }
 private codeTarget(id:string):string|null {
  const t=this.target(id);if(t.kind==='code')return t.id;
  if(t.kind==='plan'){const r=this.plan(t.id).revisions.at(-1);return r?.plan.target.kind==='code'?r.taskId:null;}
  if(t.kind==='super'){const e=this.super(t.id).executions.at(-1);return e?nativeParticipants(e).find(p=>p.kind==='code'&&p.nativeId)?.nativeId??null:null;}
  return null;
 }
 contract(id:string){const target=this.codeTarget(id);return target?this.code(target).preview:null;}
 evidence(id:string):AgentTaskEvidence {
  const target=this.codeTarget(id);if(!target)return {files:[],truncated:false,tests:[],treeHash:null,verified:false};
  const d=this.code(target),all=d.diffs.find(f=>f.state==='final-verified')?.files??[];let size=0;
  const files=all.filter(f=>{size+=(f.before?.length??0)+(f.after?.length??0);return size<=50000;});
  const trace=d.leader?.developmentPlan?this.services.code!.developmentTrace(target,d):null;
  return {...(trace?{trace}:{}),files,truncated:files.length!==all.length,tests:d.stages.filter(s=>s.key.startsWith('test:')).map(s=>({name:s.key,passed:s.passed})),treeHash:d.final?.treeHash??null,verified:!!d.final?.verified};
 }
 prepareContinuation(id:string,raw:unknown):AgentTask {
  const target=this.target(id);if(target.kind!=='text'||this.canonicalId(id)!==id||!this.services.orchestration?.smart)throw failure('TEXT_CONTINUATION_UNAVAILABLE');
  const input=z.object({requestId:z.string().uuid(),digest:z.string().regex(/^[a-f0-9]{64}$/),expectedRevision:z.number().int().min(0).max(1000),supplement:z.string().trim().min(1).max(6000)}).strict().parse(raw);
  const next=this.services.orchestration.smart.prepareContinuation(target.id,input);return this.get('text:'+next.id);
 }
 async action(id:string,raw:unknown,local=true):Promise<AgentTask>{
  const target=this.target(id),input=taskActionSchema.parse(raw),task=this.get(id);
  if(task.archived)throw failure('TASK_ARCHIVE_READ_ONLY',403);
  if(this.canonicalId(id)!==id)throw failure('TASK_ACTION_REQUIRES_PARENT',409);
  if(input.action==='revise'){
   if(target.kind!=='code'||!this.services.code)throw failure('CODE_REVISION_PROJECT_REQUIRED');
   if(!input.digest||input.expectedRevision===undefined)throw failure('EXACT_ACCEPTANCE_REQUIRED',400);
   const next=await this.services.code.revise(target.id,{requestId:input.requestId,digest:input.digest,expectedRevision:input.expectedRevision,...(input.reason!==undefined?{reason:input.reason}:{}),...(input.feedbackRevision!==undefined?{feedbackRevision:input.feedbackRevision}:{})});
   return this.get('code:'+next.id);
  }
  if(input.action==='start'&&task.status==='unknown')throw failure('UNKNOWN_TASK_REQUIRES_LOCAL_RECONCILIATION');
  if(!local&&input.action==='start'&&!['created','awaiting'].includes(task.status))throw failure('TASK_RECOVERY_LOCAL_ONLY',403);
  const accepting=input.action==='accept'||input.action==='request_changes';
  if(accepting&&(!input.digest||input.expectedRevision===undefined||!input.reason))throw failure('EXACT_ACCEPTANCE_REQUIRED',400);
  if(input.action==='accept'&&task.resultChecks?.some(c=>c.status==='failed'))throw failure('RESULT_CONTRACT_FAILED');
  if(input.action==='accept'){this.syncAcceptance();this.acceptance?.assertAccepted(target);}
  const body={requestId:input.requestId,...(input.reason?{reason:input.reason}:{}),...(accepting?{decision:input.action==='accept'?'accept':'request_changes',digest:input.digest,expectedRevision:input.expectedRevision}:{})};
  if(input.action==='pause'){
   if(target.kind==='code')await this.services.code!.action(target.id,{requestId:input.requestId,action:'pause'});
   else if(target.kind==='legacy')this.services.orchestration!.pause(target.id,{requestId:input.requestId});
   else if(target.kind==='text'){const d=this.text(target.id);if(d.mainAgent||!d.codexRunId)throw failure('PAUSE_UNAVAILABLE');this.services.orchestration!.pause(d.codexRunId,{requestId:input.requestId});}
   else throw failure('PAUSE_UNAVAILABLE');
  }else if(target.kind==='text')this.services.orchestration!.smart!.action(target.id,{...body,action:accepting?'acceptance':input.action,...(input.action==='cancel'?{reason:input.reason??'用户停止任务'}:{})});
  else if(target.kind==='code')await this.services.code!.action(target.id,{...body,action:accepting?'acceptance':input.action==='start'?'execute':input.action,...(input.action==='cancel'?{reason:input.reason??'用户停止任务'}:{})});
  else if(target.kind==='plan'){
   if(accepting)await this.services.plans!.accept(target.id,{...body,action:'acceptance'});
   else await this.services.plans!.action(target.id,{requestId:input.requestId,action:input.action==='start'?'continue':input.action,reason:input.reason??'用户停止任务'});
  }else if(target.kind==='legacy'){
   if(accepting)this.services.orchestration!.accept(target.id,{requestId:input.requestId,expectedRevision:input.expectedRevision!,reportDigest:input.digest!,decision:input.action==='accept'?'accept':'request_changes',reason:input.reason!});
   else if(input.action==='start')this.services.orchestration!.resume(target.id,{requestId:input.requestId,mode:'continuous'});
   else this.services.orchestration!.cancel(target.id,{requestId:input.requestId,reason:input.reason??'用户停止任务'});
  }else if(input.action==='cancel'||input.action==='accept'){
   await this.services.superagent!.action(target.id,{requestId:input.requestId,action:input.action==='cancel'?'stop':'accept',reason:input.reason??'用户停止任务',...(input.action==='accept'?{digest:input.digest}:{})});
  }else throw failure('HISTORICAL_TASK_USE_EXISTING_REVIEW',409);
  return this.get(id);
 }
 events(id:string){
  const target=this.target(id),task=this.get(id);let events:{at:number;message:string}[]=[];
  if(target.kind==='text'){const d=this.text(target.id);events=[...d.events,...(d.leader?.events??[])];}
  else if(target.kind==='plan')events=this.plan(target.id).events;
  else if(target.kind==='code')events=this.code(target.id).economics?.events.map(e=>({at:e.at,message:e.type+(e.reason?'：'+e.reason:'')}))??[];
  const projected=[...events,{at:task.updatedAt,message:'任务状态：'+task.status}].map(e=>({...e,id:createHash('sha256').update(id+JSON.stringify(e)).digest('hex')}));
  return {taskId:id,events:[...new Map(projected.map(e=>[e.id,e])).values()].sort((a,b)=>a.at-b.at),nextPollMs:task.status==='running'?5000:15000};
 }
}
