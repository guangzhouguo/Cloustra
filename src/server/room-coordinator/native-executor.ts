import {roomWorkerThread} from './context.js';
import {CodexServerBusyError,type CodexServerService} from '../agent-workbench/service.js';
import type {WorkspaceStore} from '../agent-workspace.js';
import type {AppWorkspaceService} from '../app-workspace-service.js';
import type {CodexSyncPort} from '../app.js';
import type {CodexControlsPort} from '../codex-control-routes.js';
import type {AppWorkspaceSession} from '../../shared/agent-workspace.js';
import type {CodexDelivery} from '../../shared/codex-sync.js';
import type {SessionDetail,SessionTurn} from '../../shared/types.js';
import {priorTurnBackground,visibleTurnReplies,type SessionReply,type WorkerTurn} from '../../shared/session-replies.js';
export type {SessionReply as WorkerReply} from '../../shared/session-replies.js';
import type {RoomTask} from '../../shared/room-coordinator.js';
import {pendingCodexInteractions} from '../../shared/codex-interactions.js';
import {roomError} from './store.js';
import type {RoomFact} from './matcher.js';
import {roomReferenceContext} from './references.js';
export interface WorkerObservation {background?:WorkerTurn['background'];receipt:CodexDelivery|null;turn:SessionTurn|null;pending:number;busy?:boolean;text:string;manual:boolean;replies?:SessionReply[];repliesReady?:boolean}
export interface RoomExecutor {
 historyPage?(session:AppWorkspaceSession,before:string|null):Promise<import('./history-index.js').HistoryPage>;
 settleSubmissions?(tasks:RoomTask[]):Promise<void>;
 eligible?(session:AppWorkspaceSession):boolean;
 create(projectId:string,requestId:string,title:string,guard:()=>void):Promise<AppWorkspaceSession>;
 send(task:RoomTask,guard:()=>void,references?:()=>RoomFact[]):Promise<CodexDelivery>;
 observe(task:RoomTask):Promise<WorkerObservation>;
 read(sessionId:string,before?:number):Promise<{text:string;next:number|null}>;
 stop(task:RoomTask,guard:()=>void):Promise<void>;
}
function transientPreflight(error:unknown):boolean {
 if(!(error instanceof Error))return false;
 const status='status' in error?error.status:undefined;
 if(typeof status==='number')return [502,503,504].includes(status);
 const cause=error.cause instanceof Error?error.cause:error;
 return error.name==='TimeoutError'||('code' in cause&&['ETIMEDOUT','ECONNRESET','UND_ERR_CONNECT_TIMEOUT'].includes(String(cause.code)));
}
export class NativeRoomExecutor implements RoomExecutor {
 constructor(private o:{workspace:WorkspaceStore;app:AppWorkspaceService;server?:CodexServerService;nativeInferenceStatus?:(id:string)=>SessionDetail['nativeInference'];transport?:CodexSyncPort;controls?:CodexControlsPort;read:(id:string,limit?:number)=>Promise<SessionDetail>;readWorkerTurn?:(threadId:string,turnId:string|null)=>Promise<WorkerTurn>;interrupt?:(threadId:string,turnId:string)=>Promise<void>}){}
 eligible(session:AppWorkspaceSession):boolean {
  const collaborative=!!this.o.workspace.getProject(session.projectId)?.collaboration;
  if(session.executionDriver==='codex-server'){
   if(!this.o.server?.hasSession(session.id))return false;
   return this.o.server.session(session.id).projectId===session.projectId;
  }
  return !collaborative||!!session.nativeThreadId&&this.o.nativeInferenceStatus?.(session.nativeThreadId)?.source==='owner-brain';
 }
 private session(task:RoomTask){const s=task.appSessionId?this.o.workspace.getSession(task.appSessionId):null;if(!s||s.agent!=='codex'||s.archived||!this.eligible(s)||roomWorkerThread(s)!==task.nativeThreadId||s.projectId!==this.o.workspace.getSession(task.roomId)?.projectId)throw roomError('原执行会话绑定已变化。');return s;}
 private server(session:AppWorkspaceSession){
  const port=this.o.server;
  if(!port?.hasSession(session.id))throw roomError('原 Server 会话尚未连接。',503);
  const record=port.session(session.id);
  if(record.projectId!==session.projectId)throw roomError('原 Server 会话的房间或主机绑定已变化。');
  return {port,record};
 }
 async create(projectId:string,requestId:string,title:string,guard:()=>void){guard();const result=await this.o.app.createSession({requestId,projectId,title:this.o.workspace.getProject(projectId)?.collaboration?title.slice(0,160).replace(/[\uD800-\uDBFF]$/u,''):title,agent:'codex'},guard);guard();if(!result.connected||!roomWorkerThread(result.session))throw roomError(result.note||'原执行会话尚未连接。',503);return result.session;}
 async send(task:RoomTask,guard:()=>void,references?:()=>RoomFact[]){const s=this.session(task),transport=this.o.transport;
  if(s.executionDriver==='codex-server'){
   const {port}=this.server(s);
   const required=this.o.workspace.getProject(s.projectId)?.collaboration?'owner-brain':port.sourceForSession(s.id);
   try{return await port.sendDocument(s.id,{requestId:task.requestId,text:task.input},async()=>{guard();this.session(task);},references?()=>roomReferenceContext(references()):undefined,required);}
   catch(error){
    if(!port.deliveries(s.id,[task.requestId]).length){
     let code='ROOM_NOT_SUBMITTED';
     if(error instanceof CodexServerBusyError)code='ROOM_WORKER_BUSY';
     else if(transientPreflight(error))code='ROOM_PREFLIGHT_UNAVAILABLE';
     throw Object.assign(roomError(error instanceof Error?error.message:'执行会话未接受任务。'),{code});
    }
    throw error;
   }
  }
  // The legacy queue contract has no additionalContext. Preserve its original
  // delivery; selected sources remain available through the existing Session tool.
  if(!transport)throw roomError('Codex 原会话发送连接尚未就绪。',503);guard();const input={requestId:task.requestId,text:task.input};return transport.submit?transport.submit(s.nativeThreadId!,input,'queue'):transport.send(s.nativeThreadId!,input);}
 async historyPage(s:AppWorkspaceSession,before:string|null){
  const page=before?await this.o.app.history(s.id,before,20):null;
  const first=page?null:await this.o.app.read(s.id,20);
  if((page?.threadId??first?.session.id)!==roomWorkerThread(s))throw roomError('历史来源已变化。');
  const items=(page?.items??first?.items??[]).filter(i=>i.role==='user'||i.role==='assistant'&&i.assistantPhase!=='commentary');
  return {items:items.map(i=>({id:i.id,text:i.text})),next:page?.nextCursor??first?.historyPage?.before??null};
 }
 async settleSubmissions(tasks:RoomTask[]){
  await Promise.all(tasks.map(task=>task.appSessionId?this.o.server?.submissionHandoff(task.appSessionId,task.requestId):undefined));
 }
 async observe(task:RoomTask):Promise<WorkerObservation>{
  const s=this.session(task);
  if(s.executionDriver==='codex-server'){
   let {port,record}=this.server(s);
   const receipt=port.deliveries(s.id,[task.requestId])[0]??null,owned=receipt?.turnId??task.turnId;
   if(owned&&record.turnId===owned&&record.state==='completed'&&record.replyBoundaryTurnId!==owned){
    await port.refreshWorkerReplies(s.id,owned);this.session(task);record=port.session(s.id);
   }
   const busy=['unknown','sending','running'].includes(record.state);
   const turn:SessionTurn|null=record.turnId?{id:record.turnId,status:busy?'inProgress':record.state==='failed'?'failed':'completed'}:null;
   const replies=port.turnReplies(s.id,owned);
   return {receipt,turn,pending:record.pending.length,busy,background:!owned&&turn?.status==='completed'?priorTurnBackground(record.messages,turn.id):undefined,manual:!!owned&&!!turn&&turn.id!==owned&&turn.id!==task.baselineTurnId,
    replies,repliesReady:!!owned&&turn?.id===owned&&turn.status==='completed'&&(record.replyBoundaryTurnId===owned||
     record.replyBoundaryTurnId===undefined&&replies.some(r=>r.phase!=='commentary')),
    text:replies.filter(r=>r.phase!=='commentary').map(r=>r.text).join('\n')};
  }
  const receipt=this.o.transport?.list(s.nativeThreadId!,[task.requestId]).find(r=>r.requestId===task.requestId&&r.threadId===s.nativeThreadId)??null;
  const owned=receipt?.turnId??task.turnId;
  const observation=this.o.readWorkerTurn?await this.o.readWorkerTurn(s.nativeThreadId!,owned):await this.readVisibleTurn(s.nativeThreadId!,owned);
  let pending=0;if(this.o.controls){const interactions=await this.o.controls.list(s.nativeThreadId!,undefined,'background');pending=pendingCodexInteractions(interactions).filter(i=>!i.turnId||!owned||i.turnId===owned).length;}
  const {turn,replies}=observation,manual=!!owned&&!!turn&&turn.id!==owned&&turn.id!==task.baselineTurnId;
  this.session(task);return {...observation,receipt,pending,text:replies.filter(r=>r.phase!=='commentary').map(r=>r.text).join('\n'),manual};
 }
 private async readVisibleTurn(threadId:string,owned:string|null):Promise<WorkerTurn>{
  const detail=await this.o.read(threadId,100);
  if(detail.session.id!==threadId)throw roomError('原会话来源不匹配。');
  const turn=detail.latestTurn??detail.session.latestTurn??null,replies=visibleTurnReplies(detail.items,owned);
  return {turn,replies,background:!owned&&turn?.status==='completed'?priorTurnBackground(detail.items,turn.id):undefined,repliesReady:!!owned&&turn?.id===owned&&turn.status==='completed'&&replies.some(r=>r.phase!=='commentary')};
 }
 async read(sessionId:string,before?:number){const s=this.o.workspace.getSession(sessionId);if(!s||s.agent!=='codex'||!roomWorkerThread(s))throw roomError('原执行会话不可读取。');const detail=s.executionDriver==='codex-server'?this.server(s).port.fileDetail(s.id):await this.o.read(s.nativeThreadId!,200);if(detail.session.id!==roomWorkerThread(s))throw roomError('会话来源不匹配。');const items=detail.items.filter(i=>i.role==='user'||i.role==='assistant'),end=Math.min(before??items.length,items.length),start=Math.max(0,end-10);return {text:JSON.stringify({coverage:detail.coverage,items:items.slice(start,end).map(i=>({id:i.id,turnId:i.turnId,role:i.role,text:i.text.slice(0,6000),attachmentsUnread:!!i.images?.length||i.hasUnshownAttachments}))}).slice(0,8192),next:start||null};}
 async stop(task:RoomTask,guard:()=>void){
  const session=this.session(task);const observation=await this.observe(task);guard();this.session(task);if(observation.manual)return;
  const ownedTurn=observation.receipt?.turnId??task.turnId;
  if(ownedTurn&&observation.turn?.id===ownedTurn&&observation.turn.status==='inProgress'){
   if(session.executionDriver==='codex-server'){const {port,record}=this.server(session);if(record.turnId===ownedTurn)await port.stop(session.id);return;}
   if(!this.o.interrupt)throw roomError('原会话中断连接尚未就绪。',503);
   await this.o.interrupt(task.nativeThreadId!,ownedTurn);return;
  }
  if(!ownedTurn&&session.executionDriver!=='codex-server'&&this.o.controls){
   const queue=await this.o.controls.queue(task.nativeThreadId!);guard();this.session(task);
   if(queue.threadId!==task.nativeThreadId)throw roomError('原会话队列来源不匹配。');
   const own=queue.items.find(i=>i.clientUserMessageId===task.requestId&&i.owned);
   if(own){if(!own.canDelete)throw roomError('原会话队列正在变化，稍后核对停止结果。');const result=await this.o.controls.actOnQueue(task.nativeThreadId!,{queueId:own.id,action:'delete',expectedTurnId:queue.activeTurnId,revision:own.revision});if(result.status!=='deleted')throw roomError('停止结果待核对。');return;}
  }
  if(observation.receipt&&['completed','failed','interrupted','cancelled'].includes(observation.receipt.status))return;
  throw roomError('停止结果待核对：原请求尚未确认取消，将继续核对同一回执。');
 }
}
