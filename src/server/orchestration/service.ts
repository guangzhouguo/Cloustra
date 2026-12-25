import {privatePath} from '../../shared/private-files.mjs';
import {createPrivateDirectory} from './private-storage.js';
import type {TaskFiles} from './task-files.js';
import {runSessions,guideRun} from './agent-sessions.js';
import {checkResultContract} from '../../shared/result-contract.js';
import type {SessionGuidanceInput} from '../../shared/agent-session.js';
import { createGatewayAdapterFactory } from './gateway.js';
import {SmartTaskService,type SmartTaskOptions} from './smart-task-service.js';
import { defaultGatewayContract } from './gateway-contract.js';
import type { GatewayCredentialSource } from './gateway-credentials.js';
import { randomUUID } from 'node:crypto';
import {isAbsolute,join,resolve} from 'node:path';
import {accessSync,constants,lstatSync,mkdirSync,realpathSync,statSync,openSync,readSync,closeSync} from 'node:fs';
import {acquireInstanceLock} from '../instance.js';
import {OrchestrationRuntime,safeErrorCode,type AdapterFactory,type RuntimeProgress} from './runtime.js';
import {loadLeadSkill} from './lead-skill.js';
import {createOwnedAdapterFactory} from './owned-runtime.js';
import {OrchestrationStore,finalReportDigest,unresolvedFailures,awaitingUserInput} from './store.js';
import type {RunSnapshot,NativeRunOwner} from './types.js';
import type {
  AcceptOrchestrationRequest,CreateOrchestrationRequest,OrchestrationCapabilities,OrchestrationControl,
  OrchestrationDetail,OrchestrationEvent,OrchestrationRunSummary,ResumeOrchestrationRequest,RetryOrchestrationRequest,SubmitOrchestrationInputRequest,CancelOrchestrationRequest,
} from '../../shared/orchestration.js';

const fault=(code:string,status=409)=>Object.assign(new Error(code),{code,status});
const unresolved=(snapshot:RunSnapshot)=>snapshot.commands.some(command=>['dispatching','acked','unknown'].includes(command.status));
export const disabledOrchestrationCapabilities=():OrchestrationCapabilities=>({
  supported:true,enabled:false,available:false,localOnly:true,reason:'多 Agent 控制台尚未启用。',
  limits:{maxTasks:4,maxParallelWorkers:4},
});
export interface OrchestrationServiceOptions {
  dataDir:string;
  codexBin?:string;
  adapterFactory?:AdapterFactory;
  gateway?:{credentialSource:GatewayCredentialSource;mainModel:string;workerModel:string};
  smart?:Pick<SmartTaskOptions,'credentialSource'|'model'|'credential'|'fetch'|'timeoutMs'|'leader'>;
  now?:()=>number;
  onChange?:()=>void;
  onProgress?:(event:RuntimeProgress)=>void;
}

/** The HTTP layer owns control intents, never model-issued ToolScope values. */
export class OrchestrationService {
  readonly smart?:SmartTaskService;
  private readonly store:OrchestrationStore;
  private readonly adapters?:AdapterFactory;
  private readonly releaseLock:()=>void;
  private active?:{runId:string;requestId:string;runtime:OrchestrationRuntime;done:Promise<void>;cancellation?:Promise<void>};
  private closing?:Promise<void>;
  private closed=false;

  constructor(private readonly options:OrchestrationServiceOptions){
    if(!isAbsolute(options.dataDir)||options.codexBin!==undefined&&!isAbsolute(options.codexBin))throw fault('INVALID_SERVICE_CONFIGURATION',400);
    const dataDir=resolve(options.dataDir),dbPath=join(dataDir,'orchestration.sqlite');
    createPrivateDirectory(dataDir);
    const directory=lstatSync(dataDir);
    if(!directory.isDirectory()||directory.isSymbolicLink()||!privatePath(dataDir,directory))throw fault('UNSAFE_STORAGE',400);
    try{
      const existing=lstatSync(join(dataDir,'instance.sqlite'));
      if(!existing.isFile()||existing.isSymbolicLink())throw fault('UNSAFE_STORAGE',400);
    }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
    try{this.releaseLock=acquireInstanceLock(dataDir);}
    catch{throw fault('SERVICE_ALREADY_RUNNING');}
    try{this.store=new OrchestrationStore(dbPath,{now:options.now});}
    catch(error){this.releaseLock();throw error;}
    let executable:string|undefined;
    if(options.codexBin)try{
      const candidate=realpathSync(options.codexBin);accessSync(candidate,constants.X_OK);
      if(process.platform==='win32'){const fd=openSync(candidate,'r'),magic=Buffer.alloc(2);try{if(readSync(fd,magic,0,2,0)!==2||magic.toString('ascii')!=='MZ')throw Error('Not a Windows executable');}finally{closeSync(fd);}}
      if(statSync(candidate).isFile())executable=candidate;
    }catch{/* An unavailable binary leaves a truthful read-only console. */}
    try{this.adapters=options.adapterFactory??(executable?options.gateway?createGatewayAdapterFactory({codexBin:executable,dataDir,dbPath,store:this.store,credentialSource:options.gateway.credentialSource}):createOwnedAdapterFactory({codexBin:executable,dataDir,dbPath}):undefined);}
    catch{this.store.close();this.releaseLock();throw fault('INVALID_SERVICE_CONFIGURATION',400);}
    if(options.smart)try{this.smart=new SmartTaskService({...options.smart,dataDir,host:this});}catch(error){this.store.close();this.releaseLock();throw error;}
  }

  capabilities():OrchestrationCapabilities {
    let coordination:OrchestrationCapabilities['coordination'];
    try {
      const {id,version,sha256}=loadLeadSkill(4);
      coordination={strategy:true,skill:{id,version,sha256}};
    } catch {/* An unavailable policy asset must not hide durable reports. */}
    return {supported:true,enabled:true,available:!!this.adapters&&!this.closed&&!!coordination,localOnly:true,
      reason:this.closed?'控制服务已关闭。':!coordination?'主 Agent 协作规则暂时不可用；可查看、取消和验收。':this.adapters?null:'执行器尚未配置；可查看、取消和验收。',
      limits:{maxTasks:4,maxParallelWorkers:4},...(this.smart?{smartTasks:1 as const}:{}),measurements:{version:1},recovery:{retry:true},cancellation:{supported:true,interrupt:true},...(coordination?{coordination,clarifications:{supported:true as const,maxQuestionsPerTask:2 as const},userInput:{supported:true as const,maxSubmissionsPerQuestion:2 as const},peer:{supported:true as const,maxConsultationsPerRun:2 as const,maxConsultationsPerQuestion:1 as const,maxAttemptsPerConsultation:2 as const}}:{})};
  }
  private assertOpen(){if(this.closed)throw fault('SERVICE_CLOSED',503);}
  private changed(){try{this.options.onChange?.();}catch{/* Observers do not control the ledger. */}}
  list():OrchestrationRunSummary[] {
    this.assertOpen();return this.store.listRunIds(50).map(id=>{
      const {limits:_limits,mainTurns:_turns,finalReport:_report,ownContribution:_own,blockedReason:_blocked,...summary}=this.detail(id).run;
      return summary;
    });
  }
  detail(runId:string):OrchestrationDetail {
    this.assertOpen();
    const {snapshot,measurements}=this.store.snapshotWithMeasurements(runId),state=this.store.uiState(runId);
    const {run,tasks,commands,artifacts,events}=snapshot;
    const active=this.active?.runId===runId,uncertain=unresolved(snapshot);
    const settled=commands.every(command=>command.status==='completed'||command.status==='failed');
    const failed=unresolvedFailures(snapshot)[0];
    const available=this.capabilities().available;
    const recovery=this.store.recovery(runId,!this.active&&available);
    const reportDigest=finalReportDigest(snapshot);
    const waiting=awaitingUserInput(snapshot)&&!commands.some(command=>command.role==='main'&&command.status==='queued');
    let phase:OrchestrationControl['phase'];
    if(active)phase=run.status==='cancelled'?'cancelling':state.control.pauseRequested?'pausing':'running';
    else if(uncertain)phase='needs-recovery';
    else if(run.status==='completed'&&failed)phase='blocked';
    else if(run.status==='blocked')phase='blocked';
    // A process can exit after the final durable command but before its UI
    // intent is settled. Terminal evidence takes precedence over that intent.
    else if(settled&&(run.status==='completed'||run.status==='cancelled'))phase=run.status;
    else if(waiting)phase='waiting-input';
    else if(state.control.intent==='running')phase='paused';
    else if(run.status==='completed'||run.status==='cancelled')phase=run.status;
    else phase=state.control.intent==='paused'?'paused':'idle';
    const control:OrchestrationControl={phase,active,pauseRequested:state.control.pauseRequested,settled,
      canResume:available&&!this.active&&!uncertain&&!waiting&&run.status==='running'&&!this.store.codeRecord(runId,'host-handoff-v1'),
      canPause:active&&!state.control.pauseRequested&&run.status==='running',
      canCancel:run.status!=='cancelled'&&!(run.status==='completed'&&settled&&!failed),
      canReconcile:available&&!this.active&&uncertain,
      canAccept:run.status==='completed'&&!active&&settled&&!failed&&reportDigest!==null,
      lastError:state.control.lastError??run.blockedReason??failed?.errorCode??(failed?'COMMAND_FAILED':null)};
    const projectedEvents:OrchestrationEvent[]=events.slice(-256).map(event=>{
      const value:OrchestrationEvent={sequence:event.sequence,type:event.type,createdAt:event.createdAt};
      for(const key of ['taskId','resultId','decision','reason'] as const)if(typeof event.payload[key]==='string')value[key]=String(event.payload[key]).slice(0,key==='reason'?8000:200);
      for(const key of ['revision','previousRevision'] as const)if(Number.isSafeInteger(event.payload[key]))value[key]=Number(event.payload[key]);
      return value;
    });
    return {
      run:{id:run.id,objective:run.objective,status:run.status,createdAt:run.createdAt,updatedAt:Math.max(run.updatedAt,state.control.updatedAt,state.acceptance?.createdAt??0),
        taskCount:tasks.length,acceptedTasks:tasks.filter(task=>task.status==='accepted').length,maxParallelWorkers:run.limits.maxParallelWorkers,
        control,acceptance:state.acceptance,...(snapshot.cancellation?{cancellation:{requestedAt:snapshot.cancellation.requestedAt,reason:snapshot.cancellation.reason}}:{}),...(run.gatewayContract?{gateway:{version:run.gatewayContract.version,mainProvider:run.gatewayContract.mainProvider,workerProvider:run.gatewayContract.workerProvider,workerModel:run.gatewayContract.workerModel,workerCancellation:'transport-abort-only' as const,workerRemoteHistory:false as const,workerUnknownRecovery:'local-receipt-only' as const,workerTools:run.gatewayContract.version===2?'host-code-proposal' as const:false as const}}:{}),...(run.leadPolicy?{leadPolicy:run.leadPolicy}:{}),...(run.strategy?{strategy:run.strategy}:{}),...(run.interaction?{interaction:run.interaction}:{}),...(run.userInputPolicy?{userInputPolicy:run.userInputPolicy}:{}),...(run.peerPolicy?{peerPolicy:run.peerPolicy}:{}),limits:run.limits,mainTurns:run.mainTurns,finalReport:run.finalReport,ownContribution:run.ownContribution,blockedReason:run.blockedReason},
      tasks:tasks.map(({id,taskKey,capability,instruction,acceptance,status,attempt,revision,feedback,resultId,dependsOnTaskIds,workerRound})=>({id,taskKey,capability,instruction,acceptance,status,attempt,revision,feedback,resultId,dependsOnTaskIds,...(workerRound!==undefined?{workerRound}:{})})),
      commands:commands.map(({id,role,taskId,attempt,taskRevision,status,errorCode,createdAt,workerRound,kind,consultationId,consultationAttempt})=>({id,role,taskId,attempt,taskRevision,status,errorCode,createdAt,...(kind?{kind,consultationId,consultationAttempt}:{}),...(workerRound!==undefined?{workerRound}:{}),recovery:recovery[id]})),
      artifacts:artifacts.map(({id,taskId,attempt,taskRevision,content,sha256,createdAt,dependencyBindings,workerRound,clarificationBindings})=>({id,taskId,attempt,taskRevision,content,sha256,createdAt,dependencyBindings,...(workerRound!==undefined?{workerRound,clarificationBindings}:{} )})),
      ...(run.interaction?{clarifications:(snapshot.clarifications??[]).map(({runId:_runId,...record})=>record)}:{}),
      ...(run.userInputPolicy?{userInputs:(snapshot.userInputs??[]).map(({runId:_runId,...record})=>record),userInputResolutions:(snapshot.userInputResolutions??[]).map(({runId:_runId,...record})=>record),userInputControls:this.store.userInputControls(runId,!this.active)}:{}),
      ...(run.peerPolicy?{peerConsultations:(snapshot.peerConsultations??[]).map(({runId:_runId,context:_context,...record})=>record),peerReplies:(snapshot.peerReplies??[]).map(({runId:_runId,terminalHash:_terminal,...record})=>record),peerReviews:(snapshot.peerReviews??[]).map(({runId:_runId,...record})=>record)}:{}),
      events:projectedEvents,reportDigest,measurements,
    };
  }
  create(input:CreateOrchestrationRequest,direct=false):OrchestrationDetail {
    this.assertOpen();const result=this.store.createUiRun(input,direct);this.changed();return this.detail(result.runId);
  }
  createOwned(input:CreateOrchestrationRequest,owner:NativeRunOwner,direct=false,files?:TaskFiles):OrchestrationDetail {
    this.assertOpen();const result=this.store.createUiRun(input,direct,owner,files);this.changed();return this.detail(result.runId);
  }
  findOwned(owner:NativeRunOwner):OrchestrationDetail|null {
    this.assertOpen();const runId=this.store.findOwned(owner);return runId?this.detail(runId):null;
  }
  ownerForRun(runId:string):NativeRunOwner|null {this.assertOpen();return this.store.ownerForRun(runId);}
  hasResumeReceipt(runId:string,requestId:string):boolean {this.assertOpen();return this.store.hasResumeReceipt(runId,requestId);}
  queueDeliveryCorrection(runId:string,digest:string,feedback:string){this.assertOpen();this.store.queueDeliveryCorrection(runId,digest,feedback);this.changed();}
  retire(runId:string,successor:string){this.assertOpen();this.store.retireUiRun(runId,successor);this.changed();}
  /** Trusted-host entrypoint only; no HTTP/model payload may select provider or credentials. */
  createGateway(objective:string):OrchestrationDetail {
    this.assertOpen();const config=this.options.gateway;if(!config)throw fault('GATEWAY_NOT_CONFIGURED',400);
    const run=this.store.createRun({objective,coordinationPolicy:'adaptive-v1',gatewayContract:defaultGatewayContract(config.workerModel),executionContract:{version:2,experimentId:'gateway-'+randomUUID(),trialId:'local',requiredMode:'autonomous',model:config.mainModel,effort:'low',maxSubmissions:16}});
    this.changed();return this.detail(run.id);
  }
  submitInput(runId:string,input:SubmitOrchestrationInputRequest):OrchestrationDetail {
    this.assertOpen();this.store.requestUiInput(runId,input,!this.active);this.changed();return this.detail(runId);
  }
  resume(runId:string,input:ResumeOrchestrationRequest):OrchestrationDetail {
    this.assertOpen();if(!this.adapters)throw fault('EXECUTOR_UNAVAILABLE',503);
    const result=this.store.requestUiResume(runId,input,!this.active);
    if(result.replayed)return this.detail(result.runId);
    const runtime=new OrchestrationRuntime(this.store,this.adapters,{
      ...(input.mode==='step'?{maxBatches:1}:{}),
      ...(input.mode==='reconcile'?{reconcileOnly:true}:{}),
      shouldPause:()=>this.store.uiState(runId).control.pauseRequested,
      onProgress:event=>{try{this.options.onProgress?.(event);}catch{}this.changed();},
    });
    const active:NonNullable<OrchestrationService['active']>={runId,requestId:input.requestId,runtime,done:Promise.resolve()};
    this.active=active;
    // The durable request receipt exists before any process or model is started.
    active.done=Promise.resolve().then(async()=>{
      let errorCode:string|null=null;
      try{await runtime.drain(runId);}
      catch(error){errorCode=safeErrorCode(error);}
      finally{
        try{await active.cancellation;}catch(error){errorCode=safeErrorCode(error);}
        try{await runtime.stop();}catch(error){errorCode=safeErrorCode(error);}
        try{this.store.finishUiExecution(runId,input.requestId,this.closed?'SERVICE_STOPPED':errorCode);}
        catch{/* A durable running intent remains visible as recovery-required. */}
        if(this.active===active)this.active=undefined;
        this.changed();
      }
    });
    this.changed();return this.detail(runId);
  }
  pause(runId:string,input:{requestId:string}):OrchestrationDetail {
    this.assertOpen();
    this.store.requestUiPause(runId,input,this.active?.runId===runId);
    this.changed();return this.detail(runId);
  }
  cancel(runId:string,input:CancelOrchestrationRequest):OrchestrationDetail {
    this.assertOpen();
    this.store.requestUiCancel(runId,input);
    const active=this.active;
    // The durable cancellation closes the write/dispatch gate before any
    // best-effort remote interrupt. Replays share the same cleanup operation.
    if(active?.runId===runId&&!active.cancellation){
      active.cancellation=active.runtime.requestCancellation(runId);
      void active.cancellation.catch(()=>{}).finally(()=>this.changed());
    }
    this.changed();return this.detail(runId);
  }
  retry(runId:string,input:RetryOrchestrationRequest):OrchestrationDetail {
    this.assertOpen();
    if(!this.adapters)throw fault('EXECUTOR_UNAVAILABLE',503);
    this.store.requestUiRetry(runId,input,!this.active);this.changed();return this.detail(runId);
  }
  accept(runId:string,input:AcceptOrchestrationRequest):OrchestrationDetail {
    this.assertOpen();
    if(this.active?.runId===runId)throw fault('REPORT_NOT_SETTLED');
    const owner=this.store.ownerForRun(runId);
    if(input.decision==='accept'&&owner){
      if(!this.smart)throw fault('OWNED_RUN_ACCEPTANCE_REQUIRES_PARENT');
      const parent=this.smart.detail(owner.id);
      if(parent.mainAgent)throw fault('OWNED_RUN_ACCEPTANCE_REQUIRES_PARENT');
      if(parent.outputContract){
        const report=this.detail(runId).run.finalReport;
        if(!report||checkResultContract(report,parent.outputContract).some(check=>check.status==='failed'))throw fault('TEXT_OUTPUT_CONTRACT_FAILED');
      }
    }
    this.store.acceptUiReport(runId,input);this.changed();return this.detail(runId);
  }
  async waitForIdle():Promise<void>{await this.active?.done;}
  agentSessions(runId:string){this.assertOpen();return runSessions(this.store,runId,this.active?.runId===runId?this.active.runtime:undefined);}
  guide(runId:string,input:SessionGuidanceInput){this.assertOpen();return guideRun(this.store,runId,input,this.active?.runId===runId?this.active.runtime:undefined);}
  close():Promise<void>{
    return this.closing??=(async()=>{
      this.closed=true;
      try{
        await this.smart?.close();
        const active=this.active;
        if(active){
          try{await active.runtime.stop();}finally{await active.done;}
        }
      }finally{this.store.close();this.releaseLock();}
    })();
  }
}
