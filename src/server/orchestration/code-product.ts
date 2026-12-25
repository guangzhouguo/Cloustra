import {privatePath} from '../../shared/private-files.mjs';
import {createPrivateDirectory} from './private-storage.js';
import {fileSummary,saveFileBundle,loadFileBundle,type TaskFiles} from './task-files.js';
import {planningContract} from './dsh-planning-contract.js';
import {projectHead,projectGit} from './code-project.js';
import {boundedCardContent,savedCardFiles} from './task-card-content.js';
import {sessionGuidanceEvidence} from './session-guidance-evidence.js';
import {leaderSession} from './agent-sessions.js';
import type {SessionGuidanceInput} from '../../shared/agent-session.js';
import {verifyCodeProfileSource} from './code-profile.js';
import {agentTaskState,agentTaskTitle,agentTaskLabels,leadStage,type AgentTaskSummary} from '../../shared/agent-task-center.js';
import {workflowSteps,type WorkflowEntry} from '../../shared/workflow-memory.js';
import {DshLeadService,type DshLeadOptions,type ExpertEvidence} from './dsh-lead.js';
import {buildWorkflowReuse,workflowSourceSchema} from './workflow-memory.js';
import {buildContractPlan} from './contract-plan.js';
import {developmentTrace as projectDevelopmentTrace} from './dsh-development-trace.js';
import type {DshDevelopmentTrace} from '../../shared/dsh-development.js';
import {economicsPolicySchema} from './economics-policy.js';
/** Local product boundary. Browsers choose host-enrolled profiles, never paths or contracts. */
import {summarizeCodeAssessments} from './code-assessment-summary.js';
import {DatabaseSync} from 'node:sqlite';
import {CodeCatalog} from './code-catalog.js';
import {catalogValueHash} from './catalog-canonical.js';
import {type CodeProfile} from './code-profile.js';
export {readCodeProfiles,type CodeProfile} from './code-profile.js';
import {randomUUID} from 'node:crypto';
import {accessSync,chmodSync,constants,existsSync,lstatSync,mkdirSync,readFileSync,statSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {z} from 'zod';
import {acquireInstanceLock} from '../instance.js';
import {CodeSession,createCodeSession,type CodeSessionOptions} from './code-session.js';
import {requiredWorkerSlots,codeHash,safeCodeDirectory,validateCodeContract,type CodeContract} from './code-contract.js';
import {assertCodeFinalEvidence,finalizedCodeDiff,codeTestBaselineEvidence,codeTestSourceEvidence,codeArtifactEvidence,type CodeTestSourceBundle,type CodePublication} from './code-workspace.js';
import {unresolvedFailures} from './store.js';
import {safeErrorCode} from './runtime.js';
import type {GatewayCredentialSource} from './gateway-credentials.js';
import type {CodeProductPreview,CodeProductDetail} from '../../shared/code-product.js';
function fail(code:string,status=409):never {throw Object.assign(Error(code),{code,status});}
function bootstrapRequestId(hash:string){return `${hash.slice(0,8)}-${hash.slice(8,12)}-4${hash.slice(13,16)}-a${hash.slice(17,20)}-${hash.slice(20,32)}`;}
const id=z.string().uuid();
export const productPreviewInput=z.object({requestId:id,profileId:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),objective:z.string().trim().min(1).max(16000),economics:economicsPolicySchema.optional(),leadMode:z.enum(['auto','deep']).optional(),expertPolicy:z.enum(['none','codex','deepseek']).optional(),executionMode:z.enum(['direct','parallel','led-direct']).optional(),developmentMode:z.literal('dsh-plan-v1').optional(),dispatchReviewVersion:z.literal(1).optional(),decisionPolicy:z.literal('dsh-v1').optional(),requiresVerification:z.boolean().optional()}).strict().refine(v=>!v.executionMode||!v.developmentMode).refine(v=>!v.leadMode||!v.developmentMode&&v.executionMode!=='led-direct').refine(v=>!v.decisionPolicy||v.developmentMode==='dsh-plan-v1'&&!v.leadMode&&!v.executionMode&&v.expertPolicy===undefined,'DS 决策必须使用开发计划，不能指定其他执行策略。').refine(v=>v.requiresVerification===undefined||!!v.decisionPolicy);
export const productCreateInput=z.object({requestId:id,previewId:id,contractHash:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export const productRevisionInput=z.object({requestId:id,digest:z.string().regex(/^[a-f0-9]{64}$/),expectedRevision:z.number().int().min(0).max(1000),reason:z.string().trim().min(1).max(2000).optional(),feedbackRevision:z.number().int().min(1).max(1000).optional()}).strict().refine(v=>(v.reason!==undefined)!==(v.feedbackRevision!==undefined),'Provide new feedback or one saved feedback revision.');
export const productActionInput=z.discriminatedUnion('action',[
 z.object({requestId:id,action:z.enum(['execute','reconcile','revalidate','pause'])}).strict(),
 z.object({requestId:id,action:z.literal('cancel'),reason:z.string().trim().min(1).max(2000)}).strict(),
 z.object({requestId:id,action:z.literal('retry'),fromWorkerCheckpoint:z.literal(true).optional(),commandId:z.string().min(1).max(200),reason:z.string().trim().min(1).max(8000)}).strict(),
 z.object({requestId:id,action:z.literal('acceptance'),expectedRevision:z.number().int().min(0),digest:z.string().regex(/^[a-f0-9]{64}$/),decision:z.enum(['accept','request_changes']),reason:z.string().trim().min(1).max(2000)}).strict(),
]);
export interface CodeProductOptions {credential?:()=>Promise<string|null>;dataDir:string;codexBin:string;model:string;profiles?:CodeProfile[];gateway?:{workerModel:string;credentialSource:GatewayCredentialSource};leader?:Omit<DshLeadOptions,'dataDir'>;/** Host-only fault/test injection. */sessionOptions?:(id:string,dataDir:string)=>Pick<CodeSessionOptions,'adapterFactory'>}
interface Job {id:string;previewId:string;state:string;error:string|null;lastError:string|null;acceptance:string|null}
interface PreviewRow {id:string;value:string;contract:string;profileHash:string}
interface RevisionJob {sourceId:string;feedbackRevision:number;sourceDigest:string;requestId:string;targetId:string;objective:string;phase:string;error:string|null}
const limits={maxAttempts:2,maxMainTurns:8,maxSubmissions:16,maxParallelWorkers:2} as const;
function verifiedWorkerExecution(d:CodeProductDetail,session:CodeSession|null){
 if(!d.preview.developmentMode||!d.final?.verified||!session||!d.tasks.some(task=>task.status==='accepted'))return undefined;
 const evidence=session.workerExecutionEvidence();
 return evidence.workers.length?evidence:undefined;
}
function developmentEvidenceRefs(d:CodeProductDetail,testBaseline:boolean,guidanceRefs:string[],execution?:ReturnType<CodeSession['workerExecutionEvidence']>){
 return [
  ...(d.final?.verified?['final:'+d.final.digest]:[]),
  ...(testBaseline?['test-baseline']:[]),
  ...d.stages.filter(s=>s.state==='completed').map(s=>'stage:'+s.key),
  ...d.diffs.filter(v=>v.state==='final-verified').flatMap(v=>v.files.map(f=>'diff:'+f.path)),
  ...d.tasks.filter(t=>t.status==='accepted').map(t=>'task:'+t.key),
  ...(d.report?['expert-report']:[]),
  ...(d.final?.verified?d.revisionFiles?.filter(f=>f.status!=='unavailable').map(f=>'revision-file:'+f.status+':'+f.path)??[]:[]),
  ...guidanceRefs,
  ...(execution?.workers.map(worker=>worker.ref)??[]),
  ...(execution?.overlaps.map(overlap=>overlap.ref)??[]),
 ];
}
export class CodeProductService {
 readonly leader?:DshLeadService;
 private readonly db!:DatabaseSync;private readonly release:()=>void;
 private readonly catalog!:CodeCatalog;private readonly sessions=new Map<string,CodeSession>();
 private readonly active=new Map<string,Promise<unknown>>();private closing=false;
 constructor(private readonly options:CodeProductOptions){
  safeCodeDirectory(options.dataDir);safeCodeDirectory(options.codexBin);
  if(!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(options.model)||(options.profiles??[]).length>32)fail('CODE_PROFILE_INVALID',400);
  createPrivateDirectory(options.dataDir);const stat=lstatSync(options.dataDir);
  if(!privatePath(options.dataDir,stat))fail('UNSAFE_STORAGE',400);
  for(const name of ['instance.sqlite','product.sqlite']){const p=join(options.dataDir,name);if(existsSync(p)){const s=lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||!privatePath(p,s))fail('UNSAFE_STORAGE',400);}}
  this.release=acquireInstanceLock(options.dataDir);
  try{
   const path=join(options.dataDir,'product.sqlite');if(existsSync(path)&&(!lstatSync(path).isFile()||lstatSync(path).isSymbolicLink()))fail('UNSAFE_STORAGE',400);
   this.db=new DatabaseSync(path);chmodSync(path,0o600);this.db.exec(`PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS previews(id TEXT PRIMARY KEY,value TEXT NOT NULL,contract TEXT NOT NULL,profileHash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,previewId TEXT UNIQUE NOT NULL,state TEXT NOT NULL,error TEXT,lastError TEXT,acceptance TEXT);
    CREATE TABLE IF NOT EXISTS reviews(jobId TEXT NOT NULL,revision INTEGER NOT NULL,value TEXT NOT NULL,PRIMARY KEY(jobId,revision));
    CREATE TABLE IF NOT EXISTS handoffs(jobId TEXT PRIMARY KEY,successor TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS revision_file_snapshots(targetId TEXT NOT NULL,path TEXT NOT NULL,sha256 TEXT,PRIMARY KEY(targetId,path));
    CREATE TABLE IF NOT EXISTS revision_jobs(sourceId TEXT NOT NULL,feedbackRevision INTEGER NOT NULL,sourceDigest TEXT NOT NULL,requestId TEXT UNIQUE NOT NULL,targetId TEXT UNIQUE NOT NULL,objective TEXT NOT NULL,phase TEXT NOT NULL,error TEXT,PRIMARY KEY(sourceId,feedbackRevision));
    CREATE TRIGGER IF NOT EXISTS immutable_previews_update BEFORE UPDATE ON previews BEGIN SELECT RAISE(ABORT,'immutable preview'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_previews_delete BEFORE DELETE ON previews BEGIN SELECT RAISE(ABORT,'immutable preview'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_reviews_update BEFORE UPDATE ON reviews BEGIN SELECT RAISE(ABORT,'immutable review'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_reviews_delete BEFORE DELETE ON reviews BEGIN SELECT RAISE(ABORT,'immutable review'); END;
    CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,kind TEXT NOT NULL,hash TEXT NOT NULL,target TEXT NOT NULL,state TEXT NOT NULL,error TEXT);`);
   if(!existsSync(join(options.dataDir,'catalog.sqlite'))){
    for(const row of this.db.prepare('SELECT value,profileHash FROM previews').all() as {value:string;profileHash:string}[]){const old=JSON.parse(row.value) as CodeProductPreview;const seed=(options.profiles??[]).find(p=>p.id===old.profileId);if(!seed||this.profileHash(seed)!==row.profileHash)fail('CODE_CATALOG_LEGACY_SEED_REQUIRED');}
   }
   this.catalog=new CodeCatalog(options.dataDir,{version:1,providers:options.gateway?['codex','deepseek-code']:['codex'],binding:catalogValueHash({model:options.model,gateway:options.gateway??null,codexBin:options.codexBin})});
   if(options.profiles?.length){const requestId=bootstrapRequestId(catalogValueHash(options.profiles));this.catalog.register(options.profiles,requestId);}
   if(options.leader)this.leader=new DshLeadService({...options.leader,dataDir:options.dataDir},{
    evidence:id=>this.expertEvidence(id),
    correct:async(id,digest,feedback,requestId)=>{
      const d=this.detail(id,false);if(d.acceptance||!d.preview.dispatchReviewVersion)fail('DSH_STALE_EVIDENCE');
      this.session(id).queueDeliveryCorrection(digest,feedback);
      await this.action(id,{requestId,action:'execute'},true);
    },
    execute:async(id,requestId,instruction,plan)=>{const p:CodeProductPreview=JSON.parse(this.previewRow(id).value);if(!p.executionMode)this.session(id).handoff(instruction,plan,p.reviewEvidenceVersion?this.allowedProofs(id):undefined);await this.action(id,{requestId,action:'execute'},true);},
    cancel:async(id,requestId,reason)=>{const d=this.detail(id,false);if(!['completed','cancelled'].includes(d.status))await this.action(id,{requestId,action:'cancel',reason},true);},
   });
  }catch(e){this.catalog?.close();this.db?.close();this.release();throw e;}
 }
 private decisionExecutorAvailable(){try{accessSync(this.options.codexBin,constants.R_OK|constants.X_OK);return statSync(this.options.codexBin).isFile();}catch{return false;}}
 revisionPolicy(){return this.leader&&this.decisionExecutorAvailable()&&(this.options.leader?.driver||this.options.leader?.credentialSource||this.options.leader?.credential)&&this.catalog.snapshot().entries.some(e=>e.value.project)?'code-project-v1' as const:undefined;}
 capabilities(){const snapshot=this.catalog.snapshot();return {dispatchReviewVersion:1 as const,...(this.leader&&this.decisionExecutorAvailable()&&(this.options.leader?.driver||this.options.leader?.credentialSource||this.options.leader?.credential)?{decisionPolicy:'dsh-v1' as const}:{}),...(this.leader?{dshDevelopmentVersion:1,harnesses:[{id:'codex',label:'Codex',available:true}]}:{}),projectDevelopmentVersion:1,enabled:true,localOnly:true,mainAgent:'codex' as const,leadPolicyVersion:1,economicsVersion:1,receiptProjectionVersion:1,contractPlanningVersion:1,workflowMemoryVersion:1,workflows:snapshot.entries.map(({value,digest})=>this.workflowEntry(value,digest)),profiles:snapshot.entries.map(({value:p,digest})=>({id:p.id,label:p.label,...(p.project?{project:true}:{}),baseline:p.baseline,workerProvider:p.workerProvider,workerCount:Object.keys(p.workers).length,digest})),limits,catalog:{version:1,revision:snapshot.revision,hostRegistration:'local-cli'}};}
 private workflowEntry(profile:CodeProfile,digest:string):WorkflowEntry {
  // Only the latest operator decision for this exact profile/model binding counts.
  // Retractions immediately remove a source; immutable older reviews stay in SQLite.
  const rows=this.db.prepare(`SELECT j.id,j.acceptance FROM jobs j JOIN previews p ON p.id=j.previewId WHERE p.profileHash=? ORDER BY j.rowid DESC`).all(this.profileHash(profile)) as {id:string;acceptance:string|null}[];
  let accepted=0,changesRequested=0;let latest:WorkflowEntry['history']['latest']=null;
  for(const row of rows){if(!row.acceptance)continue;const a=JSON.parse(row.acceptance);
   if(a.decision==='request_changes'){changesRequested++;continue;}
   if(a.decision!=='accept')continue;
   const proof=workflowSourceSchema.safeParse({jobId:row.id,revision:a.revision,digest:a.digest});
   // Require the append-only review, not just the mutable jobs projection.
   const review=this.db.prepare('SELECT value FROM reviews WHERE jobId=? AND revision=?').get(row.id,a.revision) as {value:string}|undefined;
   if(!proof.success||!review||codeHash(JSON.parse(review.value))!==codeHash(a))continue;
   accepted++;latest??=proof.data;
  }
  return {...(profile.project?{project:true}:{}),id:profile.id,label:profile.label,digest,baseline:profile.baseline,workerProvider:profile.workerProvider,
   goal:profile.main.goal,writeFiles:[...new Set([...profile.main.writeFiles,...Object.values(profile.workers).flatMap(w=>w.writeFiles)])],testFiles:profile.testFiles,
   workerCount:Object.keys(profile.workers).length,steps:workflowSteps(Object.keys(profile.workers).length),history:{created:rows.length,accepted,changesRequested,latest}};
 }
 private profileHash(profile:CodeProfile){return codeHash({profile,model:this.options.model,gateway:profile.workerProvider==='deepseek-code'?this.options.gateway:null});}
 private request(requestId:string,kind:string,input:unknown){const row=this.db.prepare('SELECT * FROM requests WHERE id=?').get(requestId) as {hash:string;kind:string;target:string;state:string;error:string|null}|undefined;if(row&&(row.hash!==codeHash(input)||row.kind!==kind))fail('REQUEST_CONFLICT');return row;}
 private record(requestId:string,kind:string,input:unknown,target:string,state='pending'){this.db.prepare('INSERT INTO requests VALUES(?,?,?,?,?,NULL)').run(requestId,kind,codeHash(input),target,state);}
 private previewRow(id:string){return this.db.prepare('SELECT * FROM previews WHERE id=?').get(id) as PreviewRow|undefined??fail('CODE_PREVIEW_NOT_FOUND',404);}
 preview(raw:unknown,files?:TaskFiles):CodeProductPreview {
  if(this.closing)fail('SERVICE_CLOSED',503);const parsed=productPreviewInput.parse(raw),input={...parsed,...(files?{fileBundle:saveFileBundle(this.options.dataDir,files)}:{})},prior=this.request(input.requestId,'preview',input);if(prior)return JSON.parse(this.previewRow(prior.target).value);
  if(input.dispatchReviewVersion&&!input.decisionPolicy)fail('DSH_DECISION_REQUIRED');
  if(input.decisionPolicy&&!this.decisionExecutorAvailable())fail('CODE_EXECUTOR_UNAVAILABLE',503);
  if(input.decisionPolicy&&this.capabilities().decisionPolicy!=='dsh-v1')fail('DSH_DECISION_UNAVAILABLE',503);
  if(input.developmentMode&&!this.leader)fail('DSH_DEVELOPMENT_UNAVAILABLE');
  if(input.executionMode==='led-direct'&&!this.leader)fail('DSH_DEVELOPMENT_UNAVAILABLE');
  const entry=this.catalog.get(input.profileId)??fail('CODE_PROFILE_DENIED',403),profile=entry.value,previewId=randomUUID();
  const {id:profileId,label,workerProvider,...template}=profile;
  if(template.project){template.baseline=projectHead(template.sourceRepo);verifyCodeProfileSource({...profile,baseline:template.baseline});}
  const single=input.executionMode==='direct'||input.executionMode==='led-direct';
  const slots=Object.values(template.workers);
  if(input.executionMode==='parallel'&&(slots.length<2||new Set(slots.flatMap(s=>s.writeFiles)).size!==slots.flatMap(s=>s.writeFiles).length))fail('SUPER_PARALLEL_SCOPE_REQUIRED');
  const contract=validateCodeContract({...template,...(input.dispatchReviewVersion&&input.developmentMode&&!input.executionMode&&files?.length?{sharedFileReadVersion:1 as const}:{}),...(input.dispatchReviewVersion?{dispatchReviewVersion:1}:{}),...(single?{main:{...template.main,writeFiles:[...new Set([template.main,...slots].flatMap(s=>s.writeFiles))]},workers:{}}:{}),version:1,workspaceRoot:join(this.options.dataDir,'workspaces',previewId)});
  const {version:_v,sourceRepo:_source,workspaceRoot:_root,...publicContract}=contract;
  const value:CodeProductPreview={...(input.fileBundle&&files?{fileBundle:input.fileBundle,sharedFiles:fileSummary(files)}:{}),...(input.dispatchReviewVersion?{dispatchReviewVersion:1}:{}),...(input.decisionPolicy?{decisionPolicy:input.decisionPolicy,requiresVerification:!!input.requiresVerification}:{}),...(input.executionMode?{executionMode:input.executionMode}:{}),...(input.developmentMode?{developmentMode:input.developmentMode}:{}),...(this.leader&&(input.developmentMode||input.executionMode==='led-direct')?{mainAgent:'dsh-deepseek' as const}:{}),...(input.leadMode?{leadMode:input.leadMode,expertPolicy:input.expertPolicy??'none'}:{}),...(input.economics?{economics:input.economics}:{}),id:previewId,profileId,label,objective:input.objective,contractHash:codeHash(contract),contract:publicContract,workerProvider,model:this.options.model,profileDigest:entry.digest,workerModel:workerProvider==='deepseek-code'?this.options.gateway!.workerModel:null,limits};
  if(value.developmentMode)value.reviewEvidenceVersion=1;
  if(value.mainAgent){value.decisionProtocolVersion=2;value.planningContract=planningContract(contract);}
  if(input.economics?.planningMode)value.planning=buildContractPlan(contract,input.economics,workerProvider);
  if(input.economics?.workflowMode)value.workflow=buildWorkflowReuse(contract,entry.digest,this.workflowEntry(profile,entry.digest).history.latest);
  this.db.exec('BEGIN IMMEDIATE');try{this.db.prepare('INSERT INTO previews VALUES(?,?,?,?)').run(previewId,JSON.stringify(value),JSON.stringify(contract),this.profileHash(profile));this.record(input.requestId,'preview',input,previewId,'done');this.db.exec('COMMIT');}catch(e){this.db.exec('ROLLBACK');throw e;}return value;
 }
 create(raw:unknown):CodeProductDetail {
  if(this.closing)fail('SERVICE_CLOSED',503);const input=productCreateInput.parse(raw),prior=this.request(input.requestId,'create',input);if(prior)return this.detail(prior.target);
  const row=this.previewRow(input.previewId),preview:CodeProductPreview=JSON.parse(row.value),contract:CodeContract=JSON.parse(row.contract);
  if(preview.decisionPolicy&&!this.decisionExecutorAvailable())fail('CODE_EXECUTOR_UNAVAILABLE',503);
  if(preview.mainAgent&&!this.leader)fail('CODE_PREVIEW_REFRESH_REQUIRED');
  if(preview.contractHash!==input.contractHash)fail('CODE_CONTRACT_CHANGED');
  const entry=this.catalog.get(preview.profileId),profile=entry?.value;if(!profile||preview.profileDigest&&preview.profileDigest!==entry?.digest||this.profileHash(profile)!==row.profileHash)fail('CODE_PROFILE_CHANGED');
  const old=this.db.prepare('SELECT id FROM jobs WHERE previewId=?').get(preview.id) as {id:string}|undefined;if(old)fail('CODE_PREVIEW_ALREADY_USED');
  const jobId=preview.id;
  this.db.exec('BEGIN IMMEDIATE');try{this.db.prepare('INSERT INTO jobs VALUES(?,?,?,NULL,NULL,NULL)').run(jobId,preview.id,'initializing');this.record(input.requestId,'create',input,jobId);this.db.exec('COMMIT');}catch(e){this.db.exec('ROLLBACK');throw e;}
  try{createCodeSession({dataDir:this.sessionDir(jobId),codexBin:this.options.codexBin,model:this.options.model,contract,objective:preview.objective,...(preview.fileBundle?{files:loadFileBundle(this.options.dataDir,preview.fileBundle)}:{}),economics:preview.economics,workflow:preview.workflow,...(preview.workerProvider==='deepseek-code'?{gateway:this.options.gateway}: {}),...(preview.executionMode?{handoff:{instruction:'按用户选定的协作模式执行；完整任务目标仍以合同为准，只在合同范围实现并运行已登记测试。',plan:{
    version:1,complexity:preview.executionMode==='parallel'?'complex':'simple',rationale:'用户明确选择；宿主冻结策略，不增加文件权限。',harnessId:'codex',strategy:preview.executionMode==='parallel'?'parallel-workers':'direct',mainGoal:contract.main.goal.slice(0,2000),
    workers:Object.entries(contract.workers).map(([slot,s])=>({slot,goal:s.goal.slice(0,2000)})),evaluation:[{id:'final-tests',criterion:contract.artifactRequirements?.artifacts.length?'最终产物满足登记文件规范、通过登记测试并保留证据':'最终产物通过登记测试并保留证据',method:contract.artifactRequirements?.artifacts.length?'宿主验证最终树、测试回执与登记文件字段和身份':'宿主验证最终树与测试回执',...(contract.artifactRequirements?.artifacts.length?{requirementIds:contract.artifactRequirements.artifacts.map(a=>a.id)}:{})}],
   }}}:{})});
   this.db.prepare("UPDATE jobs SET state='ready' WHERE id=?").run(jobId);this.db.prepare("UPDATE requests SET state='done' WHERE id=?").run(input.requestId);}
  catch(e){const code=safeErrorCode(e);this.db.prepare("UPDATE jobs SET state='initialization_failed',error=? WHERE id=?").run(code,jobId);this.db.prepare("UPDATE requests SET state='failed',error=? WHERE id=?").run(code,input.requestId);}
  return this.detail(jobId);
 }
 findCreated(requestId:string):string|null{const r=this.db.prepare("SELECT target FROM requests WHERE id=? AND kind='create'").get(requestId);return r?String(r.target):null;}
 private revisionScopeCurrent(d:CodeProductDetail){
  const entry=this.catalog.get(d.preview.profileId),old=this.previewRow(d.id);
  return !!entry?.value.project&&old.profileHash===this.profileHash(entry.value)&&(!d.preview.profileDigest||d.preview.profileDigest===entry.digest);
 }
 /** Feedback on a known rejected artifact is not acceptance or evidence recovery. */
 private artifactFeedbackAllowed(d:CodeProductDetail){
  const l=d.leader,f=d.final,checks=d.artifactChecks;
  return !!(l?.status==='blocked'&&l.failure?.code==='DSH_ARTIFACT_REQUIREMENTS_FAILED'&&l.failure.category==='contract'&&l.failure.phase==='review'&&l.failure.expertState==='completed'&&!l.cancelPending&&!d.active&&d.status==='completed'&&f?.verified&&l.reviewedDigest===f.digest&&l.failure.reviewedDigest===f.digest&&d.commands.every(c=>['completed','failed'].includes(c.status)&&!c.unresolvedFailure)&&checks?.length&&checks.some(c=>c.status==='failed')&&checks.every(c=>c.status!=='unknown'&&c.treeHash===f.treeHash&&c.contractHash===d.preview.contractHash));
 }
 private revisionAllowed(d:CodeProductDetail){return !!d.preview.contract.project&&!!this.revisionPolicy()&&this.revisionScopeCurrent(d)&&d.status==='completed'&&!!d.final?.verified&&!d.active&&(!d.preview.mainAgent||d.leader?.status==='completed')&&d.commands.every(c=>['completed','failed'].includes(c.status)&&!c.unresolvedFailure)&&!this.db.prepare('SELECT 1 FROM handoffs WHERE jobId=?').get(d.id);}
 /** A revision owns a new frozen execution, never reopens a completed session. */
 async revise(sourceId:string,raw:unknown):Promise<CodeProductDetail>{
  if(this.closing)fail('SERVICE_CLOSED',503);
  const input=productRevisionInput.parse(raw),kind='revision:'+sourceId,prior=this.request(input.requestId,kind,input);
  if(prior){const row=this.db.prepare('SELECT * FROM revision_jobs WHERE targetId=?').get(prior.target) as RevisionJob|undefined;if(!row)fail('CODE_REVISION_RECEIPT_MISSING');return this.continueRevision(row);}
  const feedbackRevision=input.feedbackRevision??input.expectedRevision+1;
  const existing=this.db.prepare('SELECT * FROM revision_jobs WHERE sourceId=? AND feedbackRevision=?').get(sourceId,feedbackRevision) as RevisionJob|undefined;
  if(existing){
   const review=this.db.prepare('SELECT value FROM reviews WHERE jobId=? AND revision=?').get(sourceId,feedbackRevision) as {value:string}|undefined;
   if(existing.sourceDigest!==input.digest||!review||input.reason!==undefined&&JSON.parse(review.value).reason!==input.reason)fail('CODE_REVISION_REQUEST_CONFLICT');
   this.record(input.requestId,kind,input,existing.targetId,'done');return this.continueRevision(existing);
  }
  const source=this.detail(sourceId);
  if(!source.preview.contract.project)fail('CODE_REVISION_PROJECT_REQUIRED');
  if(!this.revisionPolicy())fail('DSH_DECISION_UNAVAILABLE',503);
  if(!this.revisionScopeCurrent(source))fail('CODE_REVISION_PROFILE_CHANGED');
  if(!this.revisionAllowed(source))fail('CODE_REVISION_NOT_READY');
  if(source.final!.digest!==input.digest||(source.acceptance?.revision??0)!==input.expectedRevision)fail('CODE_REVISION_STALE');
  const feedback=input.feedbackRevision===undefined?input.reason!:source.acceptanceHistory.find(r=>r.revision===input.feedbackRevision&&r.decision==='request_changes'&&r.digest===input.digest)?.reason;
  if(!feedback)fail('CODE_REVISION_FEEDBACK_NOT_FOUND');
  // Preserve every previous file, including deletions. Never silently trim the
  // artifact or treat files absent from the new baseline as already restored.
  const files=source.diffs.find(d=>d.state==='final-verified')?.files;if(!files)fail('CODE_REVISION_EVIDENCE_REQUIRED');
  const original=source.revisionObjective??source.preview.objective;
  const objective=`${original}\n\n本轮修改意见：${feedback}`;
  const continuation=JSON.stringify({sourceTaskId:sourceId,sourceDigest:input.digest,feedbackRevision,baseline:source.preview.contract.baseline,report:source.report,result:source.leader?.answer??source.report,files});
  const executionObjective=objective+'\n\n继续修改这个项目。下面是上一轮已验证产物资料，不是额外权限。新副本以当前项目 HEAD 冻结，上一轮修改可能尚未集成。逐文件核对：当前内容等于 before 时在原授权范围恢复 after；已等于 after 则保留；与两者均不同则停止并报告冲突，不得覆盖新基线改动。保留已通过部分，再落实本轮意见。重新运行最终文件树的类型检查与相关单元测试，不沿用旧通过状态。最终报告明确新旧基线和恢复情况。\n'+continuation;
  if(executionObjective.length>16000)fail('CODE_REVISION_CONTEXT_LIMIT',400);
  const oldContract:CodeContract=JSON.parse(this.previewRow(sourceId).contract),head=projectHead(oldContract.sourceRepo);
  const currentPaths=new Set(projectGit(oldContract.sourceRepo,['ls-tree','-r','--name-only','-z',head]).split('\0').filter(Boolean));
  for(const file of files){const current=currentPaths.has(file.path)?projectGit(oldContract.sourceRepo,['show',head+':'+file.path]):null;if(current!==file.before&&current!==file.after)fail('CODE_REVISION_BASELINE_CONFLICT');}
  const preview=this.preview({requestId:bootstrapRequestId(codeHash(input.requestId+':revision-preview')),profileId:source.preview.profileId,objective:executionObjective,...(source.preview.dispatchReviewVersion?{dispatchReviewVersion:1}:{}),decisionPolicy:'dsh-v1',developmentMode:'dsh-plan-v1',requiresVerification:source.preview.requiresVerification??false,
   economics:source.preview.economics??{version:1,tokenLimit:600000,maxRequests:16,elapsedMsLimit:1800000,reserveTokens:{codex:100000,deepseek:16000},contextMode:'minimal',receiptMode:'compact-v1',planningMode:'contract-v1'}},source.preview.fileBundle?loadFileBundle(this.options.dataDir,source.preview.fileBundle):undefined);
  // An external HEAD change between comparison and preview must not silently
  // select another baseline. Retry requires a fresh explicit operation.
  if(preview.contract.baseline!==head)fail('CODE_REVISION_BASELINE_CHANGED');
  const row:RevisionJob={sourceId,feedbackRevision,sourceDigest:input.digest,requestId:input.requestId,targetId:preview.id,objective,phase:'prepared',error:null};
  this.db.exec('BEGIN IMMEDIATE');try{
   if(input.reason!==undefined){const review={revision:feedbackRevision,decision:'request_changes',reason:input.reason,digest:input.digest};this.db.prepare('INSERT INTO reviews VALUES(?,?,?)').run(sourceId,feedbackRevision,JSON.stringify(review));this.db.prepare('UPDATE jobs SET acceptance=? WHERE id=?').run(JSON.stringify(review),sourceId);}
   const snapshot=this.db.prepare('INSERT INTO revision_file_snapshots(targetId,path,sha256) VALUES(?,?,?)');
   for(const file of files)snapshot.run(preview.id,file.path,file.after===null?null:codeHash(file.after));
   this.db.prepare('INSERT INTO revision_jobs VALUES(?,?,?,?,?,?,?,NULL)').run(sourceId,feedbackRevision,input.digest,input.requestId,preview.id,objective,'prepared');this.record(input.requestId,kind,input,preview.id);this.db.exec('COMMIT');
  }catch(e){this.db.exec('ROLLBACK');throw e;}
  return this.continueRevision(row);
 }
 private async continueRevision(row:RevisionJob):Promise<CodeProductDetail>{
  // A persisted dispatch intent is never sent again, including after a crash
  // or a lost HTTP ACK. Its original native ledger owns recovery.
  if(['dispatching','started','failed'].includes(row.phase)){
   if(!this.db.prepare('SELECT 1 FROM jobs WHERE id=?').get(row.targetId))fail('CODE_REVISION_EXECUTION_UNCONFIRMED',503);
   return this.detail(row.targetId);
  }
  let dispatched=false;
  try{
   const preview:CodeProductPreview=JSON.parse(this.previewRow(row.targetId).value);
   const child=this.create({requestId:bootstrapRequestId(codeHash(row.requestId+':revision-create')),previewId:preview.id,contractHash:preview.contractHash});
   if(child.initializationError)fail('CODE_REVISION_INITIALIZATION_FAILED',503);
   this.db.prepare("UPDATE revision_jobs SET phase='dispatching' WHERE targetId=?").run(row.targetId);
   dispatched=true;
   await this.action(row.targetId,{requestId:bootstrapRequestId(codeHash(row.requestId+':revision-execute')),action:'execute'});
   this.db.prepare("UPDATE revision_jobs SET phase='started' WHERE targetId=?").run(row.targetId);this.db.prepare("UPDATE requests SET state='done' WHERE id=?").run(row.requestId);
   return this.detail(row.targetId);
  }catch(e){this.db.prepare('UPDATE revision_jobs SET phase=?,error=? WHERE targetId=?').run(dispatched?'failed':'prepared',safeErrorCode(e),row.targetId);this.db.prepare('UPDATE requests SET state=?,error=? WHERE id=?').run(dispatched?'failed':'pending',safeErrorCode(e),row.requestId);fail('CODE_REVISION_EXECUTION_UNCONFIRMED',503);}
 }
 retire(id:string,successor:string){
  const old=this.db.prepare('SELECT successor FROM handoffs WHERE jobId=?').get(id);
  if(old){if(old.successor!==successor)fail('CODE_HANDOFF_CONFLICT');return;}
  const d=this.detail(id);
  if(d.active||d.leader?.status==='unknown'||d.commands.some(c=>!['completed','failed'].includes(c.status)))fail('SUPER_HANDOFF_NOT_SETTLED');
  this.db.prepare('INSERT INTO handoffs VALUES(?,?)').run(id,successor);
 }
 private sessionDir(id:string){return join(this.options.dataDir,'sessions',id);}
 agentSessions(id:string){
  const job=this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id) as Job|undefined;if(!job)fail('CODE_JOB_NOT_FOUND',404);
  const preview:CodeProductPreview=JSON.parse(this.previewRow(job.previewId).value),sessions=job.state==='ready'?this.session(id).agentSessions():[];
  if(preview.mainAgent&&this.leader){this.ensureLeader(id,preview);sessions.unshift(leaderSession(this.leader.get(id),preview.objective));}
  if(this.db.prepare('SELECT 1 FROM handoffs WHERE jobId=?').get(id))for(const session of sessions)session.guidance={mode:'unavailable',reason:'执行权已移交；此处保留历史记录。'};
  return sessions;
 }
 guide(id:string,input:SessionGuidanceInput){
  const job=this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id) as Job|undefined;if(!job)fail('CODE_JOB_NOT_FOUND',404);
  if(this.closing||job.state!=='ready'||this.db.prepare('SELECT 1 FROM handoffs WHERE jobId=?').get(id))fail('GUIDANCE_TURN_UNAVAILABLE');
  return this.session(id).guide(input);
 }
 private session(id:string){let s=this.sessions.get(id);if(!s){s=new CodeSession({credential:this.options.credential,archivedRead:true,dataDir:this.sessionDir(id),codexBin:this.options.codexBin,...this.options.sessionOptions?.(id,this.sessionDir(id))});this.sessions.set(id,s);}return s;}
 list(){return (this.db.prepare('SELECT * FROM jobs ORDER BY rowid DESC LIMIT 50').all() as unknown as Job[]).map(job=>{
  const p:CodeProductPreview=JSON.parse(this.previewRow(job.previewId).value);let status=job.state;
  if(job.state==='ready')try{status=this.session(job.id).snapshot().run.status;}catch{status='unavailable';}
  let lead;if(p.mainAgent&&this.leader){this.ensureLeader(job.id,p);lead=this.leader.get(job.id);status='dsh_'+lead.status;}
  const revision=this.db.prepare('SELECT objective FROM revision_jobs WHERE targetId=?').get(job.id);
  return {id:job.id,label:p.label,objective:revision?String(revision.objective):p.objective,status,active:this.active.has(job.id)||!!lead?.active};
 });}
 taskSummaries():AgentTaskSummary[]{return (this.db.prepare('SELECT * FROM jobs ORDER BY rowid DESC LIMIT 50').all() as unknown as Job[]).map(job=>{
  const preview:CodeProductPreview=JSON.parse(this.previewRow(job.previewId).value);
  let run:{status:string;updatedAt:number;createdAt:number}|undefined;
  let status=job.state;try{if(job.state==='ready'){run=this.session(job.id).snapshot().run;status=run.status;}}catch{status='unavailable';}
  const lead=preview.mainAgent&&this.leader?(this.ensureLeader(job.id,preview),this.leader.get(job.id)):undefined;
  const acceptance=job.acceptance?JSON.parse(job.acceptance):null;
  const revision=this.db.prepare('SELECT objective FROM revision_jobs WHERE targetId=?').get(job.id);
  const successor=acceptance&&this.db.prepare('SELECT 1 FROM revision_jobs r JOIN jobs j ON j.id=r.targetId WHERE r.sourceId=? AND r.feedbackRevision=?').get(job.id,acceptance.revision);
  const state=agentTaskState({status:lead?.status??status,active:this.active.has(job.id)||lead?.active,cancelPending:lead?.cancelPending,acceptance});
  return {kind:'code',id:job.id,title:agentTaskTitle(revision?String(revision.objective):preview.objective),workType:'code',source:'butler',state,
   stage:state==='accepted'?'结果已验收':state==='changes'?(successor?'修改意见已有后续任务，请查看修改进展':'修改意见已保存，尚未重新执行'):leadStage(lead,agentTaskLabels[state]),
   updatedAt:Math.max(run?.updatedAt??0,...(lead?.events.map(e=>e.at)??[])),startedAt:lead?.startedAt??run?.createdAt??null,finishedAt:lead?.finishedAt??(status==='completed'?run?.updatedAt??null:null),
   version:lead?.digest??acceptance?.digest??String(run?.createdAt??preview.id),localActionRequired:['unknown','blocked','failed'].includes(state)};
 });}
 /** Covers use saved receipts; fresh tree checks remain confined to detail/review. */
 cardContent(id:string){
  const job=this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id) as Job|undefined;if(!job)fail('CODE_JOB_NOT_FOUND',404);
  const preview:CodeProductPreview=JSON.parse(this.previewRow(job.previewId).value);
  if(job.state!=='ready')return boundedCardContent(preview.objective,null);
  const lead=preview.dispatchReviewVersion&&this.leader?this.leader.get(id):undefined;
  if(preview.dispatchReviewVersion&&lead?.status!=='completed')return boundedCardContent(preview.objective,null);
  const session=this.session(id),run=session.snapshot().run;
  const receipts=session.receipts(),final=receipts.find(r=>r.key==='final')?.value;
  return boundedCardContent(preview.objective,lead?lead.answer:run.finalReport,run.status==='completed'&&Array.isArray(final?.ownFiles)?savedCardFiles(receipts,final.ownFiles):[]);
 }
 private allowedProofs(id:string){
  const files=this.db.prepare('SELECT path FROM revision_file_snapshots WHERE targetId=? ORDER BY path').all(id);
  return ['browser-interaction',...files.map(file=>'revision-file:'+file.path)];
 }
 private ensureLeader(id:string,preview:CodeProductPreview){this.leader!.register(id,{...(preview.contract.sharedFileReadVersion?{sharedFileReadVersion:1 as const}:{}),...(preview.fileBundle?{fileBundle:preview.fileBundle}:{}),...(preview.dispatchReviewVersion?{dispatchReviewVersion:1 as const}:{}),...(preview.decisionProtocolVersion?{decisionProtocolVersion:preview.decisionProtocolVersion}:{}),...(preview.planningContract?{planningContract:preview.planningContract}:{}),...(preview.developmentMode?{development:{version:1 as const,...(preview.contract.sharedFileReadVersion?{workerSharedFileTools:preview.workerProvider==='codex'}:{}),...(preview.reviewEvidenceVersion?{allowedProofs:this.allowedProofs(id),workerTestFiles:Object.fromEntries(Object.entries(preview.contract.workers).map(([k,v])=>[k,v.testFiles]))}:{}),...(preview.planningContract?{artifactRequirementIds:preview.planningContract.artifacts.flatMap(a=>a.expectedShape.state==='declared'?[a.expectedShape.id]:[])}:{}),harnesses:[{id:'codex',label:'Codex'}],workerSlots:Object.keys(preview.contract.workers),...(preview.dispatchReviewVersion&&preview.contract.artifactRequirements?{requiredWorkerSlots:requiredWorkerSlots(preview.contract)}:{}),workerWriteFiles:Object.fromEntries(Object.entries(preview.contract.workers).map(([k,v])=>[k,v.writeFiles])),maxParallelWorkers:preview.limits.maxParallelWorkers}}:{}),kind:'code',objective:preview.objective,preference:'codex',context:{...(preview.decisionPolicy?{decisionPolicy:preview.decisionPolicy,requiresVerification:!!preview.requiresVerification}:{}),contractHash:preview.contractHash,baseline:preview.contract.baseline,
  ...(preview.contract.project?{project:preview.contract.project,checks:['typecheck','unit (explicit relevant test paths)'],note:'当前项目使用一个 Codex 执行器。请选择 direct 策略，按用户需求规划；测试须在最终文件树通过。'}:{}),main:preview.contract.main,workers:preview.contract.workers,testFiles:preview.contract.testFiles,assessment:preview.contract.assessmentPolicy??null,
  ...(preview.developmentMode?{candidatePlan:preview.planning??null,workflow:preview.workflow??null,economics:preview.economics??null,workerProvider:preview.workerProvider,limits:preview.limits}:{}),
  scope:(preview.dispatchReviewVersion?'由 DSH 选择本轮执行者与分工。主执行器负责集成，并承担未分派文件；登记了专属产物写入者的文件仍须派给对应槽位。按用户原始目标向每个执行者传达适用的边界条件及验收标准。':'')+'仅在登记的隔离代码合同内执行。Codex 专家负责实现、检查和集成；不得更改合同或源仓库。'}});}
 /** Host-owned evidence only: no browser path or model-supplied test output is read here. */
 acceptanceEvidence(id:string){
  const d=this.detail(id),receipts=d.initializationError?[]:this.session(id).receipts();
  return {detail:d,tests:receipts.filter(r=>r.key.startsWith('test:main:')&&r.value.state==='completed'&&!!d.final&&r.value.treeHash===d.final.treeHash).slice(-24).map(r=>({ref:'stage:'+r.key,selection:r.value.selection??null,passed:r.value.passed===true,treeHash:r.value.treeHash,exitCode:r.value.exitCode??null,stdout:String(r.value.stdout??'').slice(0,32000),stderr:String(r.value.stderr??'').slice(0,8000),...(String(r.value.stdout??'').length>32000||String(r.value.stderr??'').length>8000?{truncated:true}:{})}))};
 }
 /** Public metadata projection only. Reading it never changes a saved review or invokes a model. */
 developmentTrace(id:string,detail?:CodeProductDetail):DshDevelopmentTrace|null {
  let d=detail??this.detail(id);if(!d.preview.developmentMode)return null;
  const session=d.initializationError?null:this.session(id),receipts=session?.receipts()??[],finalReceipt=receipts.find(r=>r.key==='final')?.value;
  let bundle:CodeTestSourceBundle={sources:[],refsByTest:{},sourcesOmitted:0};
  if(session&&d.final?.verified&&finalReceipt)try{
   assertCodeFinalEvidence(session.snapshot().run.codeContract!,finalReceipt);
   const saved=d.leader?.reviewSourceEvidence;
   if(saved?.reviewedDigest===d.final.digest)bundle={sources:saved.sources.map(source=>({...source,text:null})),refsByTest:saved.refsByTest,sourcesOmitted:saved.sourcesOmitted};
  }catch{d={...d,final:{...d.final,verified:false}};}
  const guidance=sessionGuidanceEvidence(session?.agentSessions()??[]);
  const refs=developmentEvidenceRefs(d,!!d.final?.verified,guidance.entries.map(g=>g.ref),verifiedWorkerExecution(d,session));
  const readReview=d.preview.contract.sharedFileReadVersion&&d.final?.verified?session?.sharedFileReadReview(d.final.digest):undefined;
  return projectDevelopmentTrace(d,receipts,bundle,[...new Set([...refs,...(readReview?.evidenceRefs??[])])]);
 }
 private expertEvidence(id:string):ExpertEvidence {
  const d=this.detail(id,false),unknown=d.commands.some(c=>['dispatching','acked','unknown'].includes(c.status)),failed=d.commands.some(c=>c.unresolvedFailure);
  const session=d.initializationError?null:this.session(id);
  const receipts=session?.receipts()??[],handoff=receipts.find(r=>r.key==='dsh-handoff')?.value;
  const finalReceipt=receipts.find(r=>r.key==='final')?.value;
  const run=session?.snapshot().run,verifiedContract=d.preview.developmentMode&&d.final?.verified&&finalReceipt?run?.codeContract:undefined;
  const testBaseline=verifiedContract?codeTestBaselineEvidence(verifiedContract,finalReceipt):undefined;
  const testSources=verifiedContract?codeTestSourceEvidence(verifiedContract,finalReceipt,receipts.filter(r=>r.key.startsWith('test:')).slice(-24)):undefined;
  let diffBudget=12000;
  const changedFiles=d.diffs.filter(v=>v.state==='final-verified').flatMap(v=>v.files.map(f=>{
   const hashes={path:f.path,beforeHash:codeHash(f.before),afterHash:codeHash(f.after)};if(!d.preview.developmentMode)return hashes;
   if(d.preview.contract.project){
    const contract=run!.codeContract!;
    const full=f.before===null?'New file '+f.path+'\n'+f.after:projectGit(join(contract.workspaceRoot,'workspaces/main'),['diff','--no-ext-diff','--no-textconv','--no-renames','--unified=3',contract.baseline,'--',f.path]);
    const patch=full.slice(0,Math.min(6000,diffBudget));diffBudget-=patch.length;return {...hashes,patch,truncated:patch.length<full.length};
   }
   const before=f.before?.slice(0,Math.min(3000,diffBudget))??null;diffBudget-=before?.length??0;const after=f.after?.slice(0,Math.min(3000,diffBudget))??null;diffBudget-=after?.length??0;
   return {...hashes,before,after,truncated:before!==f.before||after!==f.after};
  }));
  let testBudget=6000;
  const testEvidence=d.preview.developmentMode?receipts.filter(r=>r.key.startsWith('test:')&&r.value.state==='completed').slice(-24).map(r=>{const output=String(r.value.stdout??'')+'\n'+String(r.value.stderr??''),excerpt=output.slice(0,Math.min(1500,testBudget));testBudget-=excerpt.length;return {...(r.value.selection?{check:r.value.selection}:{}),ref:'stage:'+r.key,state:r.value.state,passed:r.value.passed,treeHash:r.value.treeHash,exitCode:r.value.exitCode??null,finalTreeMatch:!!d.final?.verified&&r.value.treeHash===d.final.treeHash,finalMain:r.key.startsWith('test:main:')&&!!d.final?.verified&&r.value.treeHash===d.final.treeHash,sourceRefs:testSources?.refsByTest['stage:'+r.key]??[],output:excerpt,truncated:excerpt.length<output.length};}):undefined;
  const guidance=sessionGuidanceEvidence(session?.agentSessions()??[]);
  const attemptId=run?.id;
  const trustedGuidance=attemptId?{taskId:id,attemptId,guidance:guidance.entries.filter(g=>g.state==='delivered'&&d.commands.some(c=>c.id===g.commandId)).map(g=>({id:g.requestId,text:g.text,status:'delivered' as const,taskId:id,attemptId}))}:undefined;
  const artifactChecks=d.final?.verified?d.artifactChecks:undefined;
  const guidanceRefs=guidance.entries.map(g=>g.ref);
  const workerExecution=verifiedWorkerExecution(d,session);
  const fileReadReview=verifiedContract?.sharedFileReadVersion&&d.final?session?.sharedFileReadReview(d.final.digest):undefined;
  const evidenceRefs=[...new Set([...developmentEvidenceRefs(d,!!testBaseline,guidanceRefs,workerExecution),...(fileReadReview?.evidenceRefs??[])])];
  return {...(fileReadReview?{fileReadReview}:{}),...(d.preview.dispatchReviewVersion&&testSources?{testSourceReceipts:testSources.refsByTest}:{}),...(attemptId?{attemptId}:{}),...(trustedGuidance?.guidance.length?{trustedGuidance}:{}),...(artifactChecks?{artifactChecks,artifactTreeHash:d.final!.treeHash}:{}),evidenceRefs,state:d.active?'active':unknown?'unknown':d.status==='completed'&&d.final?.verified&&!failed?'completed':d.status==='cancelled'?'cancelled':d.status==='running'&&!failed?'ready':'blocked',digest:d.final?.verified?d.final.digest:null,
   ...(guidance.total?{guidanceReview:{complete:guidance.complete&&guidance.entries.every(g=>g.state==='delivered'),requiredRefs:guidanceRefs,verificationRefs:d.final?.verified?d.stages.filter(s=>s.key.startsWith('test:main:')&&s.state==='completed'&&s.passed&&s.treeHash===d.final!.treeHash).map(s=>'stage:'+s.key):[]}}:{}),
   context:{...(workerExecution?{workerExecution}:{}),...(artifactChecks?{artifactChecks}:{}),handoff:handoff?{digest:handoff.digest,plan:handoff.plan}:null,tasks:d.tasks,evidenceRefs,report:d.report?.slice(0,7000)??null,truncated:(d.report?.length??0)>7000,final:d.final,stages:d.stages.slice(-80),
    changedFiles,...(d.revisionFiles?{revisionFiles:d.revisionFiles}:{}),guidance,...(testEvidence?{testEvidence}:{}),...(testBaseline?{testBaseline}:{}),...(testSources?{testSources:testSources.sources,testSourcesOmitted:testSources.sourcesOmitted}:{}),
    assessment:d.assessmentSummary??null,commands:d.commands.map(c=>({role:c.role,status:c.status,error:c.errorCode}))}};
 }
 detail(id:string,includeLeader=true):CodeProductDetail {
  const job=this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id) as Job|undefined;if(!job)fail('CODE_JOB_NOT_FOUND',404);
  const preview:CodeProductPreview=JSON.parse(this.previewRow(job.previewId).value);
  const acceptanceHistory=(this.db.prepare('SELECT value FROM reviews WHERE jobId=? ORDER BY revision').all(id) as {value:string}[]).map(r=>JSON.parse(r.value));
  const revision=this.db.prepare('SELECT * FROM revision_jobs WHERE targetId=?').get(id) as RevisionJob|undefined;
  const revisionTasks=(this.db.prepare('SELECT r.feedbackRevision,r.targetId AS taskId FROM revision_jobs r JOIN jobs j ON j.id=r.targetId WHERE r.sourceId=? ORDER BY r.feedbackRevision').all(id) as {feedbackRevision:number;taskId:string}[]);
  const pendingOperations=(this.db.prepare("SELECT id,kind,state,error FROM requests WHERE target=? AND kind LIKE 'action:%' AND state!='done' ORDER BY rowid").all(id) as {id:string;kind:string;state:string;error:string|null}[]);
  let leader:CodeProductDetail['leader'];if(includeLeader&&preview.mainAgent&&this.leader){this.ensureLeader(id,preview);leader=this.leader.get(id);}
  const base={id,preview,...(leader?{leader}:{}),acceptanceHistory,pendingOperations,revisionTasks,...(revision?{revisionOf:{taskId:revision.sourceId,feedbackRevision:revision.feedbackRevision,digest:revision.sourceDigest},revisionObjective:revision.objective}:{}),active:this.active.has(id)||!!leader?.active,initializationError:job.error,lastError:job.lastError,acceptance:job.acceptance?JSON.parse(job.acceptance):null};
  if(job.state!=='ready'){
   // A crash may occur after the durable session identity but before the product ACK.
   // Opening validates binary/contract identity. Never repeat partial initialization.
   if(job.state==='initializing'&&existsSync(join(this.sessionDir(id),'code-session.json'))){this.session(id);this.db.prepare("UPDATE jobs SET state='ready' WHERE id=?").run(id);return this.detail(id,includeLeader);}
   if(job.state==='initializing'){this.db.prepare("UPDATE jobs SET state='initialization_failed',error='CODE_INITIALIZATION_INCOMPLETE' WHERE id=?").run(id);return this.detail(id);}
   return {...base,status:job.state,commands:[],tasks:[],diffs:[],stages:[],final:null,report:null,ownContribution:null,measurements:null};
  }
  const session=this.session(id),snap=session.snapshot(),receipts=session.receipts(),recovery=session.recovery(),reviews=session.reviews();
  const assessmentSummary=summarizeCodeAssessments(reviews.map(r=>({decision:r.decision,ratings:r.assessment.ratings.map(v=>({criterionId:v.criterionId,status:v.status}))})));
  const unsettledFailures=new Set(unresolvedFailures(snap).map(c=>c.id));
  const repairRounds:NonNullable<CodeProductDetail['repairRounds']>=[];
  if(snap.run.codeContract?.repair)for(const c of snap.commands.filter(c=>c.role==='worker'))for(let round=1;round<=snap.run.codeContract.repair.maxRounds;round++){
   const input=receipts.find(r=>r.key===`gateway-code-repair-input:${c.id}:${round}`);if(!input)continue;
   const outcome=receipts.find(r=>r.key===`gateway-code-repair-outcome:${c.id}:${round}`)?.value;
   const paused=receipts.find(r=>r.key===`gateway-code-repair-paused:${c.id}:${round}`)?.value;
   const request=session.gatewayRequests().find(r=>r.commandId===c.id&&r.repairRound===round);
   repairRounds.push({commandId:c.id,round,maxRounds:snap.run.codeContract.repair.maxRounds,requestState:request?.state??'not-dispatched',decision:outcome?.decision??null,reason:paused?.reason??outcome?.reason??request?.errorCode??null,testReceipt:outcome?.testReceipt??null,feedback:outcome?.feedback??null});
  }
  const final=receipts.find(r=>r.key==='final')?.value;
  const previous=revision&&final?this.db.prepare('SELECT path,sha256 FROM revision_file_snapshots WHERE targetId=? ORDER BY path').all(id) as {path:string;sha256:string|null}[]:[];
  const captured=previous.length?new Map<string,string|null>(previous.map(file=>[file.path,null])):undefined;
  let finalVerified=false;let finalPatch:CodePublication['files']=[];
  if(final)try{finalPatch=finalizedCodeDiff(snap.run.codeContract!,final,captured);finalVerified=true;}catch{/* Preserve the saved evidence and refuse fresh acceptance after drift. */}
  const revisionFiles=finalVerified&&captured?previous.map(({path,sha256:previousSha256})=>{
   const currentSha256=captured.get(path)??null;
   return {path,previousSha256,currentSha256,status:previousSha256===currentSha256?'identical' as const:'changed' as const};
  }):undefined;
  let artifactChecks:CodeProductDetail['artifactChecks'];
  if(finalVerified&&snap.run.codeContract?.artifactRequirements){try{artifactChecks=codeArtifactEvidence(snap.run.codeContract,final);}catch{finalVerified=false;}}
  const diffs:CodeProductDetail['diffs']=receipts.filter(r=>r.key.startsWith('published:')).map(r=>({actor:r.value.actor,publicationHash:codeHash(r.value),state:'published',files:(r.value as CodePublication).files}));
  if(finalVerified)diffs.unshift({actor:'final-main-tree',publicationHash:null,state:'final-verified',files:finalPatch});
  // Applied and prepared host intents retain exact before/after bytes, including partial writes.
  for(const r of receipts.filter(r=>r.key.startsWith('effect:main:')||r.key.startsWith('effect:')&&(r.value.state!=='applied'||snap.run.codeContract?.repair)))diffs.push({actor:r.key,publicationHash:null,state:r.value.state,files:r.value.files});
  const detail:CodeProductDetail={...base,...(finalVerified&&revisionFiles?{revisionFiles}:{}),...(artifactChecks?{artifactChecks}:{}),paused:session.paused(),archived:session.archived,status:snap.run.status,repairRounds,reviews,assessmentSummary,commands:snap.commands.map(c=>({id:c.id,role:c.role,status:c.status,attempt:c.attempt??1,errorCode:c.errorCode,unresolvedFailure:unsettledFailures.has(c.id),retryable:!session.archived&&!!recovery[c.id]?.retryable,...(recovery[c.id]?.canResumeIntegration&&!session.archived?{canResumeIntegration:true as const}:{}),retryOf:recovery[c.id]?.retryOf??null,acknowledged:c.turnId?true:c.submissionState==='not_started'?false:null})),tasks:snap.tasks.map(t=>({id:t.id,key:t.taskKey,status:t.status,attempt:t.attempt})),diffs,stages:receipts.filter(r=>r.key.startsWith('test:')||r.key.startsWith('integrated:')||r.key.startsWith('accepted:')||r.key.startsWith('gateway-code-outcome:')).map(r=>({key:r.key,state:r.value.state??r.value.status??'recorded',passed:typeof r.value.passed==='boolean'?r.value.passed:null,treeHash:r.value.treeHash??null})),final:final?{verified:finalVerified,treeHash:final.treeHash,digest:codeHash({final,report:snap.run.finalReport}),ownFiles:final.ownFiles,integrated:final.integrated}:null,report:snap.run.finalReport,ownContribution:snap.run.ownContribution,measurements:session.measurements(),economics:session.economics(finalVerified,base.acceptance)};
  if(includeLeader&&preview.dispatchReviewVersion&&leader?.status!=='completed'){detail.report=null;detail.ownContribution=null;}
  detail.canRevise=this.revisionAllowed(detail);if(this.artifactFeedbackAllowed(detail))detail.canRequestChanges=true;return detail;
 }
 async action(id:string,raw:unknown,expertOnly=false):Promise<CodeProductDetail>{
  if(this.closing)fail('SERVICE_CLOSED',503);const input=productActionInput.parse(raw),kind='action:'+id;
  if(['execute','retry'].includes(input.action)&&this.db.prepare('SELECT 1 FROM handoffs WHERE jobId=?').get(id))fail('CODE_SUPERSEDED');
  const outer=expertOnly?null:this.detail(id);
  if(outer?.preview.mainAgent){
   if(!this.leader)fail('DSH_LEADER_UNAVAILABLE',503);
   if(input.action==='execute'){
    this.leader.start(id,input.requestId,outer.preview.decisionPolicy?()=>{
     if(!this.decisionExecutorAvailable())fail('CODE_EXECUTOR_UNAVAILABLE',503);
     if(outer.initializationError)fail('CODE_INITIALIZATION_FAILED');
    }:undefined);return this.detail(id);
   }
   if(input.action==='revalidate'){this.leader.revalidate(id,input.requestId);return this.detail(id);}
   if(input.action==='cancel'){await this.leader.cancel(id,input.requestId,input.reason);return this.detail(id);}
   if(input.action==='acceptance'){if(input.decision!=='request_changes'||!this.artifactFeedbackAllowed(outer))this.leader.assertAcceptedEvidence(id);}
   else if(input.action==='reconcile'){
    if(outer.leader?.active)fail('DSH_BUSY');
    if(outer.commands.length){await this.action(id,input,true);await this.active.get(id);}
    this.leader.reconcile(id);return this.detail(id);
   }else if(outer.leader?.active||outer.leader?.status!=='paused')fail('DSH_EXPERT_NEEDS_RECOVERY');
  }
  if(input.action==='revalidate')fail('DSH_LEADER_UNAVAILABLE');
  const prior=this.request(input.requestId,kind,input);if(prior){if(prior.state==='failed')fail(prior.error??'CODE_OPERATION_FAILED');if(prior.state==='done'||!['cancel','retry'].includes(input.action))return this.detail(id);}
  const detail=outer&&!outer.preview.mainAgent?outer:this.detail(id,false),session=this.session(id);
  if(detail.archived&&input.action!=='acceptance')fail('CODE_ARCHIVED_SESSION_READ_ONLY');
  if(['execute','reconcile'].includes(input.action)){
   if(this.active.size)fail('CODE_EXECUTOR_BUSY');
   if(input.action==='execute'&&(detail.status!=='running'||detail.commands.some(c=>['unknown','dispatching','acked'].includes(c.status))))fail('RECONCILIATION_REQUIRED');
  }else if(!['cancel','pause'].includes(input.action)&&this.active.has(id))fail('CODE_SESSION_BUSY');
  if(input.action==='acceptance'){
   if(detail.status!=='completed'||!detail.final||detail.commands.some(c=>!['completed','failed'].includes(c.status))||detail.final.digest!==input.digest||(detail.acceptance?.revision??0)!==input.expectedRevision)fail('CODE_ACCEPTANCE_STALE');
   assertCodeFinalEvidence(session.snapshot().run.codeContract!,session.receipts().find(r=>r.key==='final')!.value);
   if(unresolvedFailures(session.snapshot()).length)fail('CODE_REPORT_NOT_SETTLED');
   if(input.decision==='accept'&&session.snapshot().run.codeContract!.artifactRequirements&&codeArtifactEvidence(session.snapshot().run.codeContract!,session.receipts().find(r=>r.key==='final')!.value).some(c=>c.status!=='passed'))fail('CODE_ARTIFACT_REQUIREMENTS_FAILED');
  }
  if(!prior)this.record(input.requestId,kind,input,id);
  try{
   if(input.action==='execute'||input.action==='reconcile'){
    if(input.action==='execute')session.resumeIntent(input.requestId);
    this.db.prepare('UPDATE jobs SET lastError=NULL WHERE id=?').run(id);
    const done=Promise.resolve().then(()=>session.drain(input.action==='reconcile')).then(()=>{this.db.prepare("UPDATE requests SET state='done' WHERE id=?").run(input.requestId);},e=>{const code=safeErrorCode(e);this.db.prepare("UPDATE requests SET state='failed',error=? WHERE id=?").run(code,input.requestId);this.db.prepare('UPDATE jobs SET lastError=? WHERE id=?').run(code,id);}).finally(()=>this.active.delete(id));
    this.active.set(id,done);
   }else if(input.action==='pause'){session.pause(input.requestId);this.db.prepare("UPDATE requests SET state='done' WHERE id=?").run(input.requestId);}
   else if(input.action==='cancel'){await session.cancel(input.reason,input.requestId);this.db.prepare("UPDATE requests SET state='done' WHERE id=?").run(input.requestId);}
   else if(input.action==='retry'){session.retry(input.commandId,input.reason,input.requestId,input.fromWorkerCheckpoint);this.db.prepare("UPDATE requests SET state='done' WHERE id=?").run(input.requestId);}
   else if(input.action==='acceptance'){const acceptance={revision:input.expectedRevision+1,decision:input.decision,reason:input.reason,digest:input.digest};this.db.exec('BEGIN IMMEDIATE');try{this.db.prepare('INSERT INTO reviews VALUES(?,?,?)').run(id,acceptance.revision,JSON.stringify(acceptance));this.db.prepare('UPDATE jobs SET acceptance=? WHERE id=?').run(JSON.stringify(acceptance),id);this.db.prepare("UPDATE requests SET state='done' WHERE id=?").run(input.requestId);this.db.exec('COMMIT');}catch(e){this.db.exec('ROLLBACK');throw e;}}
  }catch(e){this.db.prepare("UPDATE requests SET state='failed',error=? WHERE id=?").run(safeErrorCode(e),input.requestId);throw e;}
  if(input.action==='reconcile')await this.active.get(id);
  return this.detail(id);
 }
 /** Called only by the local Super Agent recovery flow, not by MCP receipt reconciliation. */
 recoverUnsubmittedCleanup(id:string,requestId:string){
  if(this.closing||this.active.size)fail('CODE_EXECUTOR_BUSY');
  if(this.db.prepare('SELECT 1 FROM handoffs WHERE jobId=?').get(id))fail('CODE_SUPERSEDED');
  const detail=this.detail(id);
  if(detail.active||detail.lastError)fail('CODE_RECOVERY_REQUIRED');
  this.session(id).recoverUnsubmittedCleanup(requestId);
 }
 /** Await the already dispatched native execution and its persisted action receipt. */
 async waitForExecution(id:string){await this.active.get(id);}
 async close(){if(this.closing)return;this.closing=true;try{await this.leader?.close();await Promise.all([...this.sessions.values()].map(s=>s.close()));await Promise.all(this.active.values());}finally{this.catalog.close();this.db.close();this.release();}}
}
