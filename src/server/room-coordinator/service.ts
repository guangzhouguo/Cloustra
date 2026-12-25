import {EMPTY_SESSION_USAGE} from '../../shared/types.js';
import {realpath} from 'node:fs/promises';
import {isAbsolute,relative,sep} from 'node:path';
import {currentTopicContext,refersAcrossTopics,topicSubscriptions,type TopicContext} from './topic.js';
import {RoomHistoryIndex} from './history-index.js';
import {RoomMatcher,historicalFacts,recordsDetails,requestsNewSession,shortFollow,terms,type RoomFact} from './matcher.js';
import type {RoomChoice,ContextManifest} from '../../shared/room-coordinator.js';
import {randomUUID,createHash} from 'node:crypto';
import type {WorkspaceStore} from '../agent-workspace.js';
import type {AppWorkspaceSession} from '../../shared/agent-workspace.js';
import type {RoomReplyContext,SessionDetail,SessionHistoryPage} from '../../shared/types.js';
import {defaultExecutionSessionLimit,roomActionSchema,roomSendSchema,roomDecisionSchema,type RoomAction,type RoomCheckpoint,type RoomDecision,type RoomMessage,type RoomSend,type RoomTask,type RoomView} from '../../shared/room-coordinator.js';
import {Engine,type Trigger} from '../orchestration/superagent/upstream/index.ts';
import {RoomStore,roomError} from './store.js';
import {buildRoomContext,canExecuteRoomTask,roomWorkerThread} from './context.js';
import {summarizeRoomMessages} from './checkpoint.js';
import type {RoomRouter} from './router.js';
import type {RoomExecutor,WorkerObservation} from './native-executor.js';
type Effect=ReturnType<RoomStore['effects']>[number];
type TaskReport=Pick<RoomTask,'state'|'result'|'error'>;
async function independentDirectories(left:string,right:string){
 if(left===right||!isAbsolute(left)||!isAbsolute(right))return false;
 const [one,two]=await Promise.all([left,right].map(path=>realpath(path).catch(()=>null)));
 if(!one||!two)return false;
 const outside=(a:string,b:string)=>{
  const path=relative(a,b);
  return isAbsolute(path)||path==='..'||path.startsWith('..'+sep);
 };
 return outside(one,two)&&outside(two,one);
}
interface SavedReferences {roomId:string;taskId:string;references:RoomFact[];sourceThreads?:Record<string,string|null>}
interface Options {matcher?:RoomMatcher;dataDir:string;workspace:WorkspaceStore;executor:RoomExecutor;router:RoomRouter;collaborationRouter?:RoomRouter;onChange?:(id:string)=>void;autoStart?:boolean;pollMs?:number}
const busyStates=new Set(['queued','dispatching','unknown','running','waiting','manual']);
const requestAdded=Symbol('new room request');
const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
/** Durable task state is owned here; model output is a proposal, never an API call. */
export class RoomCoordinatorService {
 private historyIndex?:RoomHistoryIndex;private indexing?:Promise<void>;private nextIndex=0;private authEpoch=0;
 readonly store:RoomStore;private engine:Engine;private closing=false;private closed?:Promise<void>;private timer?:ReturnType<typeof setTimeout>;private flight:Promise<void>|null=null;private routing=new Map<string,Promise<void>>();private controllers=new Map<string,AbortController>();private guards=new Map<string,()=>void>();
 constructor(private options:Options){
  this.store=new RoomStore(options.dataDir);
  this.engine=new Engine({repo:this.store,policy:()=>({version:'room-explicit-v1',paused:this.closing,evalTimeoutMs:120000,gate:t=>t.source==='room'&&t.human&&t.addressed==='direct'?{admissible:true,strength:'explicit',basis:{via:'addressed',addressed:'direct'}}:{admissible:false,reason:'explicitOnly'},revalidate:m=>m.actor.source==='room',admitsInferred:()=>false}),scope:{scope:v=>v.source==='room'?{listened:true,observed:false}:{listened:false,reason:'wrongSource'}},assessor:{request:()=>{}},executor:{start:(t,a)=>this.store.enqueue('wake',t.id,{assignmentId:a.id}),deliver:(t,a)=>this.store.enqueue('wake',t.id,{assignmentId:a.id}),stop:(t,a)=>this.store.enqueue('stop',t.id,{assignmentId:a.id})},outbox:{send:m=>this.store.set('engine-reply',m.id,m),status:id=>this.store.get('engine-reply',id)?'sent':undefined,withdraw:id=>this.store.remove('engine-reply',id)}});
  if(options.matcher&&options.executor.historyPage)this.historyIndex=new RoomHistoryIndex(this.store);
  this.upgradeTranscripts();
  this.upgradeReplySources();
  this.recoverLegacyChoices();
  if(options.matcher&&!this.store.get('room-migration','search-v1'))this.store.atomic(()=>{
   for(const task of this.store.list<RoomTask>('room-task')){
    const ticket=this.store.tickets.get(task.id);
    for(const input of ticket?.inputs??[])if(input.kind==='trigger'){
     const message=this.store.message(input.triggerId);if(message)this.store.remember(task,message);
    }
   }
   this.store.set('room-migration','search-v1',true);
  });
  for(const room of this.store.rooms())if(room.status==='routing')this.store.update(room.mainSessionId,room.revision,{status:'idle',error:'主机已恢复，将继续核对上次请求。'});
  for(const task of this.store.list<RoomTask>('room-task'))if(task.state==='dispatching')this.store.saveTask({...task,state:'unknown',error:'主机已恢复，正在核对原执行回执。'});
  if(options.autoStart!==false)this.schedule();
 }
 busy(){return this.controllers.size>0;}
 private schedule(delay=this.options.pollMs??2000){if(this.closing||this.options.autoStart===false)return;clearTimeout(this.timer);this.timer=setTimeout(()=>{void this.pulse().finally(()=>this.schedule());},delay);this.timer.unref();}
 private changed(id:string){try{this.options.workspace.updateManagedSummary(id,this.read(id).session);}catch{}this.options.onChange?.(id);}
 private assertRoom(id:string){const room=this.store.room(id),s=this.options.workspace.getSession(id);if(!s||s.agent!=='deepseek'||s.archived||s.projectId!==room.projectId||this.options.workspace.displayProjectId(room.projectId)!==room.projectId)throw roomError('房间已移除或主会话不可用。');return room;}
 private roomRouter(projectId:string):RoomRouter {
  if(!this.options.workspace.getProject(projectId)?.collaboration)return this.options.router;
  if(!this.options.collaborationRouter)throw roomError('协作房间的主机调度连接尚未就绪。',503);
  return this.options.collaborationRouter;
 }
 private assertWritable(id:string){this.roomRouter(this.assertRoom(id).projectId);}
 private guard(id:string,finishingDispatch=false){this.assertWritable(id);const guard=this.guards.get(id);if(!guard)throw roomError('请重新连接房间，恢复任务授权。');guard();if(this.closing&&!finishingDispatch)throw roomError('主机正在关闭。');}
 authorize(id:string,guard:()=>void){this.assertRoom(id);guard();this.guards.set(id,guard);}
 revoke(){this.authEpoch++;this.guards.clear();for(const c of this.controllers.values())c.abort();}
 humanInput(nativeThreadId:string,requestId:string){for(const task of this.store.list<RoomTask>('room-task'))if(task.nativeThreadId===nativeThreadId&&task.requestId!==requestId&&(busyStates.has(task.state)||task.state==='review')){this.save({...task,state:'manual',error:'你已在原会话直接操作，自动跟进暂停。'});this.changed(task.roomId);}}
 ensure(projectId:string):AppWorkspaceSession {const main=this.options.workspace.ensureRoomMain(projectId);this.store.ensure(main.projectId,main.id);this.changed(main.id);return this.options.workspace.getSession(main.id)!;}
 private trigger(message:RoomMessage):Trigger {return {id:message.id,source:'room',actor:{source:'room',id:message.sessionId},human:true,addressed:'direct',at:message.at,text:message.text,threads:[{source:'room',id:`room-request:${message.id}`}],meta:{roomId:message.sessionId},channel:{source:'room',thread:message.sessionId,address:{roomId:message.sessionId}}};}
 async send(id:string,raw:RoomSend,guard:()=>void){const input=roomSendSchema.parse(raw);this.assertWritable(id);this.authorize(id,guard);if(input.taskId)this.store.task(input.taskId,id);
  const added=this.store.atomic(()=>{
   const prior=this.store.message(input.requestId);
   const message=this.store.append(id,{id:input.requestId,role:'user',text:input.text,taskId:input.taskId??null});
   if(prior)return false;
   this.engine.receive(this.trigger(message));
   this.store.enqueue('route',message.id,{roomId:id,messageId:message.id});
   return true;
  });
  if(added){this.controllers.get(id)?.abort(requestAdded);if(this.options.autoStart!==false)this.startRoutes();}
  this.changed(id);return {requestId:input.requestId,received:true};
 }
 read(id:string,limit=100):SessionDetail {const room=this.store.room(id),session=this.options.workspace.getSession(id);if(!session)throw roomError('主会话不存在。',404);const messages=this.store.messages(id,Number.MAX_SAFE_INTEGER,Math.min(200,limit)),last=messages.at(-1);let model:string|null=null,configured=false;try{model=this.roomRouter(room.projectId).snapshot().model;configured=true;}catch{}
  const latestTurn=last?{id:last.id,status:room.status==='routing'?'inProgress' as const:room.status==='error'?'failed' as const:'completed' as const,ordinal:last.seq}:null;
  return {workspace:{sessionId:id,projectId:room.projectId,source:'live'},session:{id,provider:'deepseek',title:session.title,cwd:session.cwd,model,updatedAt:room.updatedAt,archived:session.archived,state:room.status,stateSource:'room-coordinator',latestTurn,capabilities:{read:true,send:configured,interrupt:room.status==='routing',...(!configured?{reason:'房间调度连接尚未就绪。'}:{})}},items:this.store.sessionItems(id,messages),latestTurn,coverage:messages.length===this.store.countMessages(id)?'complete':'partial',coverageNote:'房间主会话，历史保存在所连主机。',totalItems:this.store.countMessages(id),historyPage:{before:messages[0]&&this.store.messages(id,messages[0].seq,1).length?String(messages[0].seq):null,hasMore:!!messages[0]&&this.store.messages(id,messages[0].seq,1).length>0},observedAt:room.updatedAt,usage:EMPTY_SESSION_USAGE};
 }
 history(id:string,before:string,limit=100):SessionHistoryPage {const n=Number(before);if(!Number.isSafeInteger(n)||n<1)throw roomError('历史位置无效。',400);const messages=this.store.messages(id,n,Math.min(200,limit));return {threadId:id,items:this.store.sessionItems(id,messages),nextCursor:messages[0]&&this.store.messages(id,messages[0].seq,1).length?String(messages[0].seq):null,hasMore:!!messages[0]&&this.store.messages(id,messages[0].seq,1).length>0,observedAt:new Date().toISOString()};}
 view(id:string):RoomView {
  const room=this.store.room(id);let model='',configured=false;try{model=this.roomRouter(room.projectId).snapshot().model;configured=true;}catch{}
  const tasks=this.store.roomTasks(id).reverse().map(task=>{
   const worker=task.appSessionId?this.options.workspace.getSession(task.appSessionId):null;
   return {...task,executorTitle:worker?.projectId===room.projectId?worker.title:undefined};
  });
  return {room,choices:this.store.list<RoomChoice>('room-choice').filter(c=>c.roomId===id),detail:this.read(id),tasks,model,configured,manifest:this.store.get('room-manifest',id)??null,pendingRequests:this.store.pendingRequests(id),failedRequests:this.store.failedRequests(id)};
 }
 /** Keep existing conversations, replacing legacy summaries only when their worker turn is identifiable. */
 private upgradeTranscripts(){
  if(this.store.get('room-migration','worker-transcript-v1'))return;
  this.store.atomic(()=>{
   const hide=this.store.db.prepare("UPDATE room_messages SET hidden=1 WHERE sessionId=? AND role='assistant' AND id=?");
   for(const task of this.store.list<RoomTask>('room-task')){
    const ticket=this.store.tickets.get(task.id);
    for(const input of ticket?.inputs??[]){
     if(input.kind==='trigger')hide.run(task.roomId,'reply:'+input.triggerId);
    }
    hide.run(task.roomId,'reply:'+task.sourceMessageId);
    if(task.state==='queued'){
     const latest=ticket?.inputs.filter(i=>i.kind==='trigger').at(-1);
     const message=this.store.message(latest?.kind==='trigger'?latest.triggerId:task.sourceMessageId);
     if(message?.sessionId===task.roomId&&message.role==='user')task.input=message.text;
    }
    const summaries=new Set([task.result,...(ticket?.assignments??[]).map(a=>a.report?.state==='ready'?a.report.summary:'')]);
    for(const turn of [task.turnId,task.baselineTurnId].filter(Boolean)){
     for(const text of summaries){
      if(!text)continue;
      const key='result:'+task.id+':'+digest(['completed',turn,0,text]);
      const row=this.store.message(key);
      if(row?.sessionId===task.roomId&&row.taskId===task.id){
       this.store.set('room-legacy-summary',key,row);
       this.store.mirror(task.roomId,key,task.id,text,'final');
      }
     }
    }
    if(task.state==='review'){
     this.engine.threadClosed({source:'room-review',id:task.id},'closed',new Date().toISOString());
     task.state='completed';
    }
    if(task.state==='queued'||task.state==='completed')this.store.saveTask(task);
   }
   this.store.db.exec("UPDATE room_messages SET hidden=1 WHERE role='assistant' AND id LIKE 'queued:%'");
   this.store.set('room-migration','worker-transcript-v1',true);
  });
 }
 /** Older tasks retain the latest dispatch ID and input IDs, even when a task was reused. */
 private upgradeReplySources(){
  if(this.store.get('room-migration','reply-sources-v1'))return;
  this.store.atomic(()=>{
   for(const task of this.store.list<RoomTask>('room-task')){
    const worker=task.appSessionId&&this.options.workspace.getSession(task.appSessionId);
    if(!worker||roomWorkerThread(worker)!==task.nativeThreadId||worker.projectId!==this.store.room(task.roomId).projectId)continue;
    if(!this.store.db.prepare("SELECT 1 FROM room_messages WHERE sessionId=? AND taskId=? AND id GLOB ? AND hidden=0 LIMIT 1")
     .get(task.roomId,task.id,'worker:'+task.requestId+':*'))continue;
    this.rememberReplyContext(task,worker,[],[],false);
   }
   this.store.set('room-migration','reply-sources-v1',true);
  });
 }
 private save(task:RoomTask){this.store.saveTask(task);const room=this.store.room(task.roomId);this.store.update(task.roomId,room.revision,{});}
 /** Legacy choices never represented dispatch authorization; resume their original queue entry. */
 private recoverLegacyChoices(){
  this.store.atomic(()=>{
   for(const choice of this.store.list<RoomChoice>('room-choice')){
    const message=this.store.message(choice.messageId),room=this.store.rooms().find(r=>r.mainSessionId===choice.roomId);
    const disposition=this.store.triggers.disposition(choice.messageId);
    const handled=disposition?.decisionId||disposition?.filtered||disposition?.fanout.length||this.store.get('room-followup',choice.messageId)
     ||this.store.list<RoomTask>('room-task').some(t=>t.sourceMessageId===choice.messageId||t.inputIds?.includes(choice.messageId));
    if(room&&message?.sessionId===room.mainSessionId&&message.role==='user'&&!handled){
     if(!this.store.triggers.get(message.id))this.engine.receive(this.trigger(message));
     if(!this.store.db.prepare("SELECT 1 FROM effects WHERE kind='route' AND id=?").get(message.id))
      this.store.enqueue('route',message.id,{roomId:room.mainSessionId,messageId:message.id,recoveredControlRevision:room.controlRevision});
    }
    this.store.remove('room-choice',choice.messageId);this.store.remove('room-reference-candidates',choice.messageId);
   }
  });
 }
 private assertWorker(roomId:string,id:string){const room=this.assertRoom(roomId),s=this.options.workspace.getSession(id);if(!s||s.projectId!==room.projectId||s.agent!=='codex'||s.archived||this.options.executor.eligible?.(s)===false)throw roomError('只能使用当前房间已绑定的原执行会话。');return s;}
 private async route(effect:Effect){const data=JSON.parse(effect.body) as {roomId:string;messageId?:string;taskId?:string;report?:TaskReport;recoveredControlRevision?:number};const {roomId}=data;this.guard(roomId);const initial=this.assertRoom(roomId),roomRouter=this.roomRouter(initial.projectId),snapshot=roomRouter.snapshot();
  if(data.recoveredControlRevision!==undefined&&data.recoveredControlRevision!==initial.controlRevision){this.store.complete(effect);return;}
  if(initial.connectionRevision&&initial.connectionRevision!==(snapshot.contextRevision??snapshot.revision))throw roomError('模型连接已改变，请确认继续使用此房间上下文。');
  if(!initial.connectionRevision)this.store.update(roomId,initial.revision,{connectionRevision:snapshot.contextRevision??snapshot.revision});
  const controller=new AbortController();this.controllers.set(roomId,controller);const control=this.store.room(roomId).controlRevision;
  let admission:import('./router.js').RoomRouterTurn|undefined,router=roomRouter,finishing:Promise<void>|undefined;const finish=()=>finishing??=admission?.finish('completed')??Promise.resolve();
  try{
   let room=this.store.room(roomId);this.store.update(roomId,room.revision,{status:'routing',error:''});
   const message=data.messageId?this.store.message(data.messageId):null;if(message&&message.sessionId!==roomId)throw roomError('消息归属不匹配。');
   if(message?.taskId){
    this.store.atomic(()=>{this.followup(roomId,message.taskId!,message);this.store.complete(effect);});
    return;
   }
   if(message&&this.options.matcher){
    const tasks=this.store.roomTasks(roomId);
    const sessions=this.options.workspace.directory().sessions.filter(s=>s.projectId===room.projectId&&canExecuteRoomTask(s)&&this.options.executor.eligible?.(s)!==false);
    const allowed=new Set(sessions.map(s=>s.id));
    const focusId=this.store.get<string>('room-focus',roomId);
    const threads=new Map(sessions.map(s=>[s.id,roomWorkerThread(s)]));
    const boundTasks=tasks.filter(t=>t.appSessionId&&t.nativeThreadId&&threads.get(t.appSessionId)===t.nativeThreadId);
    const focus=tasks.find(t=>t.id===focusId&&!['manual','stopped'].includes(t.state)
     &&(!t.appSessionId&&!t.nativeThreadId||boundTasks.some(bound=>bound.id===t.id)));
    const focusedHistory:RoomFact[]=focus?.appSessionId&&focus.input?[{sessionId:focus.appSessionId,messageId:focus.sourceMessageId,text:focus.input}]:[];
    let match=this.options.matcher.focused(message.text,sessions,focusedHistory,focus?.appSessionId??null);
    const short=shortFollow.test(message.text.trim());
    let topic:TopicContext|undefined;
    if(!match||!short){
     const facts=[...this.store.memories(roomId,message.text,boundTasks,allowed),...this.historyIndex?.find(roomId,message.text,sessions)??[]];
     const explicit=sessions.some(s=>s.title.trim().length>=2&&message.text.includes(s.title.trim()));
     const recent=focus&&facts.find(f=>f.sessionId===focus.appSessionId&&f.messageId===focus.sourceMessageId);
     const earlier=facts.filter(f=>f.sourceSeq===undefined||f.sourceSeq<message.seq);
     const subscriptions=!short&&!requestsNewSession(message.text)?topicSubscriptions(message.text,earlier,recent):undefined;
     const owner=!explicit&&subscriptions?.owner;
     const registration=!explicit&&subscriptions?.registration;
     const anchor=owner||recent;
     if(anchor&&subscriptions&&!registration){
      topic=currentTopicContext(message.text,anchor,earlier,sessions);
      if(!topic&&owner)topic={root:owner.messageId,worker:owner.sessionId,references:[]};
      if(topic&&this.historyIndex&&refersAcrossTopics.test(message.text)&&topic.references.every(r=>r.topicId===topic!.root)){
       const semantic=await this.historyIndex.similar(roomId,message.text,sessions,this.options.matcher.encode,controller.signal);
       if(semantic.length)topic=currentTopicContext(message.text,anchor,[...earlier,...semantic],sessions)??topic;
      }
     }
     if(registration){
      // A new subject can already have an independent worker. Never infer
      // ownership just from the repeated output format or another group's name.
      const known=earlier.filter(f=>f.text.normalize('NFKC').toLowerCase().includes(registration));
      const candidates=sessions.filter(s=>s.title.normalize('NFKC').toLowerCase().includes(registration)||known.some(f=>f.sessionId===s.id));
      match=candidates.length?await this.options.matcher.match(registration,candidates,known,null,controller.signal,true)
       :{route:'new',sessionId:null,references:[],ranked:sessions.map(s=>s.id)};
     }else if(topic){
      match={sessionId:topic.worker,route:'continuation',references:topic.references,ranked:[topic.worker]};
     }else{
      if(!match&&this.historyIndex&&!short&&(!explicit||/[，,；;]/u.test(message.text))){
       facts.push(...await this.historyIndex.similar(roomId,message.text,sessions,this.options.matcher.encode,controller.signal));
      }
      if(match)match.references=historicalFacts(message.text.slice(0,4000),facts,false);
      else match=await this.options.matcher.match(message.text,sessions,facts,focus?.appSessionId??null,controller.signal);
      if(match.sessionId&&/^(?:请)?(?:回到|回看|接着之前|继续之前)|^back to\b/iu.test(message.text.trim())){
       const owner=match.sessionId,ids=new Set(match.references.filter(r=>r.sessionId===owner).map(r=>r.messageId));
       const prior=facts.find(f=>f.sessionId===owner&&f.topicId&&ids.has(f.messageId));
       if(prior){
        topic=currentTopicContext(message.text,prior,facts.filter(f=>f.sourceSeq===undefined||f.sourceSeq<message.seq),sessions);
        if(topic)match.references=topic.references;
       }
      }
     }
     if(match&&subscriptions?.evidence.length)match.references=[...subscriptions.evidence,...match.references];
    }
    if(!match)throw roomError('未能确定执行会话。');
    match.references=this.includeMatchedAnswers(roomId,message.text,match.references,boundTasks,!!topic);
    const later=this.store.requestsAfter(roomId,message.seq,true);
    const manifest:ContextManifest={sources:[{kind:'message',id:message.id,revision:message.seq},...sessions.map(s=>({kind:'session',id:s.id})),...tasks.map(t=>({kind:'task',id:t.id})),...later.map(m=>({kind:'later-request',id:m.id}))],omitted:[],bytes:0,budget:0};
    const recheck=()=>{this.guard(roomId);controller.signal.throwIfAborted();if(this.store.room(roomId).controlRevision!==control||roomRouter.snapshot().revision!==snapshot.revision)throw roomError('调度期间房间或模型来源已变化。');};
    recheck();
    let decision:RoomDecision;
    const controlRequest=/^(?:请)?(?:停止|撤回|取消)(?:刚才|当前|上一|任务|执行)/u.test(message.text.trim());
    const fallback=()=>this.selection(match.canStartSeparately?null:match.ambiguity==='reference'&&focus?focus.appSessionId:match.ranked[0]??null,message,'已核对本房间候选，本次请求需要独立的执行上下文。');
    if(later.length&&/^(?:请)?(?:撤回|取消)(?:刚才的?|上一条)(?:消息|请求|任务)?[。！!\s]*$/u.test(later[0].text.trim()))decision={action:'reply',reason:'withdrawn'};
    else if(shortFollow.test(message.text.trim())&&focus&&(!focus.appSessionId||allowed.has(focus.appSessionId)))decision={action:'followup',taskId:focus.id};
    else if(match.sessionId!==undefined&&!controlRequest){
     decision=this.selection(match.sessionId,message,match.route==='new'?'这条请求需要独立的执行上下文。':undefined);
    }else{
     try{
      admission=await roomRouter.begin?.(roomId,randomUUID(),'disambiguation');router=admission?.router??roomRouter;recheck();
      if(!/^deepseek/i.test(router.snapshot().model))throw Object.assign(roomError('所选额度没有 DeepSeek。'),{code:'ROOM_DS_UNAVAILABLE'});
      const ordered=match.ranked.map(id=>sessions.find(s=>s.id===id)!);
      const relevantTasks=tasks.filter(t=>t.id===focusId||match.ranked.slice(0,8).includes(t.appSessionId??'')).slice(-16);
      const context=buildRoomContext({room:this.store.room(roomId),messages:[message],sessions:ordered.map(s=>({...s,cwd:''})),tasks:relevantTasks.map(t=>({...t,acceptance:'',result:'',objective:t.objective.slice(0,240)})),
       materials:[{id:'reference',text:JSON.stringify({focusTaskId:focus?.id??null,evidence:match.references})}],laterRequests:later});
      context.purpose='disambiguation';
      let result;
      try{result=await router.run(context,controller.signal);}catch(error){
       recheck();if(controlRequest)throw error;
       throw Object.assign(roomError('自动消歧暂不可用，使用本房间匹配结果。'),{code:'ROOM_DS_UNAVAILABLE'});
      }
      await admission?.assertActive?.();recheck();
      if(result.connectionRevision!==router.snapshot().revision)throw roomError('消歧期间模型连接已变化。');
      decision=roomDecisionSchema.parse(result.decision);
      if(decision.action==='delegate'&&decision.sessionId===null&&context.manifest.omitted.some(o=>o.startsWith('session:')))decision=this.selection(match.ranked[0]??null,message);
      if(decision.action==='read'||decision.action==='ask'){
       if(controlRequest)throw roomError('停止目标尚未确定，未向执行会话发送新任务。');
       decision=fallback();
      }
      const selectedSession=decision.action==='delegate'?decision.sessionId:null;
      if(selectedSession&&!context.manifest.sources.some(s=>s.kind==='session'&&s.id===selectedSession))throw roomError('消歧选择不在候选范围。');
     }catch(error){
      if((error as {code?:string}).code!=='ROOM_DS_UNAVAILABLE')throw error;
      await finish();recheck();
      if(controlRequest)throw error;
      decision=fallback();
     }
    }
    await finish();recheck();
    this.store.atomic(()=>{
     this.store.set('room-manifest',roomId,manifest);
     this.applyDecision(roomId,message,decision,manifest,match.references,
      topic&&decision.action==='delegate'&&decision.sessionId===topic.worker?topic.root:undefined);
     this.store.complete(effect);
    });
    return;
   }
   admission=await roomRouter.begin?.(roomId,randomUUID());router=admission?.router??roomRouter;this.guard(roomId);controller.signal.throwIfAborted();if(router.snapshot().revision!==snapshot.revision)throw roomError('准入期间模型来源已变化。');
   const materials:Array<{id:string;text:string}>=[];
   const all=this.store.messages(roomId,message?message.seq+1:Number.MAX_SAFE_INTEGER,1000);
   const laterRequests=message?this.store.requestsAfter(roomId,message.seq):[];
   let checkpoint=this.store.get<RoomCheckpoint>('room-checkpoint',roomId);
   if(message&&checkpoint&&checkpoint.throughSeq>=message.seq)checkpoint=undefined;
   if(router.summarize&&(all.length>40||Buffer.byteLength(JSON.stringify(all.filter(m=>m.seq>(checkpoint?.throughSeq??0))))>24*1024)){
    const through=all.length>40?all.at(-21)!.seq:all.at(-2)?.seq??0;
    const old=this.store.messagesAfter(roomId,checkpoint?.throughSeq??0,through,40);
    checkpoint=await summarizeRoomMessages(router,old,checkpoint,controller.signal,()=>{this.guard(roomId);controller.signal.throwIfAborted();if(this.store.room(roomId).controlRevision!==control||router.snapshot().revision!==snapshot.revision)throw roomError('摘要期间要求已变化。');});if(checkpoint){this.store.set('room-checkpoint',roomId,checkpoint);this.store.set('room-checkpoint-history',`${roomId}:${checkpoint.throughSeq}`,checkpoint);}
   }
   for(let reads=0;reads<4;reads++){
    room=this.store.room(roomId);const context=buildRoomContext({room,project:this.options.workspace.getProject(room.projectId)??undefined,messages:all,tasks:this.store.roomTasks(roomId),sessions:this.options.workspace.directory().sessions.filter(s=>s.projectId===room.projectId&&s.agent==='codex'&&this.options.executor.eligible?.(s)!==false),checkpoint,materials,laterRequests});
    context.purpose='assignment';
    this.store.set('room-manifest',roomId,context.manifest);const result=await router.run(context,controller.signal);controller.signal.throwIfAborted();await admission?.assertActive?.();this.guard(roomId);
    if(this.store.room(roomId).controlRevision!==control||result.connectionRevision!==router.snapshot().revision)throw roomError('判断期间控制或模型连接已变化，旧决定未执行。');
    const decision=roomDecisionSchema.parse(result.decision);
    if(decision.action==='read'){let value;if(decision.sessionId===roomId){const rows=this.store.messages(roomId,decision.before??Number.MAX_SAFE_INTEGER,10);value={messages:rows,next:rows[0]?.seq??null};}else{this.assertWorker(roomId,decision.sessionId);value=await this.options.executor.read(decision.sessionId,decision.before);this.guard(roomId);this.assertWorker(roomId,decision.sessionId);}materials.push({id:`session:${decision.sessionId}:${decision.before??'latest'}`,text:JSON.stringify(value)});continue;}
    if(decision.action==='delegate'||decision.action==='followup'){
     const included=new Set(context.manifest.sources.filter(s=>s.kind==='message').map(s=>s.id));
     if(this.store.hasUncoveredUser(roomId,checkpoint?.throughSeq??0,message?.seq??Number.MAX_SAFE_INTEGER,included))throw roomError('较早的用户要求尚未完整载入，已暂停派发。请重试以继续整理历史，原文已保留。');
    }
    await finish();this.guard(roomId);controller.signal.throwIfAborted();if(this.store.room(roomId).controlRevision!==control)throw roomError('判断完成前控制要求已变化。');
    this.store.atomic(()=>{if(!message)throw roomError('待转发消息不存在。');this.applyDecision(roomId,message,decision,context.manifest);this.store.complete(effect);});return;
   }
   throw roomError('路由上下文尚未读取完整，原请求已保留。');
  }catch(error){
   if(this.store.room(roomId).controlRevision!==control)throw Object.assign(roomError('旧判断已取消，新要求优先。'),{code:'ROOM_SUPERSEDED'});
   // A newer message invalidates the snapshot, not the request stored in the queue.
   if(controller.signal.reason===requestAdded)return;
   throw error;
  }finally{try{await finish();}finally{this.controllers.delete(roomId);const room=this.store.room(roomId);if(room.status==='routing')this.store.update(roomId,room.revision,{status:'idle'});this.changed(roomId);}}
 }
 private selection(sessionId:string|null,message:RoomMessage,reason?:string):RoomDecision{
  return {action:'delegate',sessionId,...(reason?{newSessionReason:reason}:{}),title:message.text.trim().slice(0,100)||'执行会话'};
 }
 private includeMatchedAnswers(roomId:string,query:string,facts:RoomFact[],tasks:RoomTask[],keepTopicSources=false):RoomFact[]{
  if(!facts.length)return facts;
  const originals=new Map(tasks.filter(t=>t.generation===1&&t.state==='completed').map(t=>[t.sourceMessageId,t]));
  const final=this.store.db.prepare("SELECT id,seq,substr(text,1,480) AS text FROM room_messages WHERE id GLOB ? AND sessionId=? AND taskId=? AND role='assistant' AND assistantPhase='final' AND hidden=0 ORDER BY seq DESC LIMIT 1");
  const selected=new Map<string,RoomFact>();
  // Independent original registrations must survive the citation budget even
  // when each worker acknowledges the same facts in its final answer.
  for(const fact of facts){
   if(keepTopicSources||originals.has(fact.messageId)&&recordsDetails(fact.text))selected.set(fact.sessionId+':'+fact.messageId,fact);
  }
  // A retrieved worker answer can mention an alias while its underlying source
  // contains the requested detail. Follow that recorded edge once, preserving scope.
  const threads=new Map(tasks.map(t=>[t.appSessionId,t.nativeThreadId]));
  const parents=new Map<string,RoomFact>();
  const sourceFor=this.store.db.prepare(`SELECT s.sourceId,s.taskId,s.excerpts FROM room_reply_sources s
   JOIN room_messages m ON m.taskId=s.taskId AND m.sessionId=s.roomId
   WHERE s.roomId=? AND s.requestId=? AND s.workerId=? AND s.threadId=? AND m.id=? AND m.hidden=0 AND m.role='assistant'`);
  const sourceForInput=this.store.db.prepare('SELECT sourceId,taskId,excerpts FROM room_reply_sources WHERE roomId=? AND requestId=? AND workerId=? AND threadId=? AND sourceId=?');
  for(const fact of facts){
   if(keepTopicSources&&fact.messageId===fact.topicId)continue;
   const original=originals.get(fact.messageId);
   const thread=threads.get(fact.sessionId);
   if(!thread)continue;
   const row=fact.messageId.startsWith('worker:')
    ?sourceFor.get(roomId,fact.messageId.split(':')[1],fact.sessionId,thread,fact.messageId)
    :original?.appSessionId===fact.sessionId&&!recordsDetails(fact.text)
     ?sourceForInput.get(roomId,original.requestId,fact.sessionId,thread,fact.messageId):undefined;
   if(!row)continue;
   const saved=this.store.get<SavedReferences>('room-references',String(row.sourceId));
   if(saved?.roomId!==roomId||saved.taskId!==row.taskId||!saved.sourceThreads)continue;
   const excerpts=JSON.parse(String(row.excerpts)) as RoomReplyContext['excerpts'];
   for(const parent of saved.references){
    if(!parent.messageId||!threads.has(parent.sessionId)||threads.get(parent.sessionId)!==saved.sourceThreads[parent.sessionId])continue;
    if(excerpts.some(excerpt=>excerpt.id===parent.messageId&&parent.text.startsWith(excerpt.text))){
     parents.set(parent.sessionId+':'+parent.messageId,parent);
    }
   }
  }
  if(parents.size){
   const words=terms(query),overlap=(fact:RoomFact)=>words.filter(word=>fact.text.includes(word)).length;
   for(const [key,parent] of [...parents].sort((a,b)=>overlap(b[1])-overlap(a[1])).slice(0,4))selected.set(key,parent);
  }
  for(const fact of keepTopicSources?[...facts].sort((a,b)=>(b.sourceSeq??0)-(a.sourceSeq??0)):facts){
   selected.set(fact.sessionId+':'+fact.messageId,fact);
   const task=originals.get(fact.messageId);
   if(task&&task.appSessionId===fact.sessionId){
    const answer=final.get('worker:'+task.requestId+':*',roomId,task.id);
    if(answer)selected.set(fact.sessionId+':'+answer.id,{sessionId:fact.sessionId,messageId:String(answer.id),text:String(answer.text),sourceSeq:Number(answer.seq)});
   }
  }
  return [...selected.values()].slice(0,8);
 }
 private recordRoute(task:RoomTask,message:RoomMessage,refs:RoomFact[],topicId?:string){
  this.store.remember(task,message,topicId);this.store.set('room-focus',task.roomId,task.id);
  const references=refs.filter(r=>r.sessionId!==task.appSessionId||r.messageId);
  const sourceThreads=Object.fromEntries(references.map(r=>{const source=this.options.workspace.getSession(r.sessionId);return [r.sessionId,source?roomWorkerThread(source):null];}));
  this.store.set('room-references',message.id,{roomId:task.roomId,taskId:task.id,references,sourceThreads});
 }
 private withModelReferences(roomId:string,retrieved:RoomFact[],selected?:string[]){
  const result=[...retrieved];
  for(const id of selected??[]){
   const s=this.assertWorker(roomId,id);
   if(!result.some(r=>r.sessionId===id))result.push({sessionId:id,messageId:'',text:s.title});
  }
  return result;
 }
 references(sessionId:string,includeSelf=false){
  const worker=this.options.workspace.getSession(sessionId);
  if(!worker||!canExecuteRoomTask(worker))return [];
  const room=this.store.rooms().find(r=>r.projectId===worker.projectId);if(!room)return [];
  const active=this.store.get<{roomId:string;messageId:string}>('worker-room-message',sessionId);
  if(!active||active.roomId!==room.mainSessionId)return [];
  const record=this.store.get<SavedReferences>('room-references',active.messageId);
  if(record?.roomId!==room.mainSessionId||this.store.get<RoomTask>('room-task',record.taskId)?.appSessionId!==sessionId)return [];
  const query=this.store.message(active.messageId)?.text??'';
  return record.references.flatMap(r=>{
   const source=this.options.workspace.getSession(r.sessionId);
   if(!source||source.projectId!==room.projectId||source.id===sessionId&&(!includeSelf||!r.messageId)||!canExecuteRoomTask(source)||this.options.executor.eligible?.(source)===false)return [];
   if(record.sourceThreads&&record.sourceThreads[source.id]!==roomWorkerThread(source))return [];
   // Old saved records predate the binding snapshot. Accept their excerpts only
   // when the original indexed message still belongs to this exact source.
   if(!record.sourceThreads&&r.messageId){
    const indexed=this.historyIndex?.fact(room.mainSessionId,source,r.messageId);
    const message=this.store.message(r.messageId),task=message?.taskId?this.store.get<RoomTask>('room-task',message.taskId):null;
    if(indexed?.text!==r.text&&!(message?.sessionId===room.mainSessionId&&task?.appSessionId===source.id&&task.nativeThreadId===roomWorkerThread(source)))return [];
   }
   if(r.messageId)return [r];
   const facts=this.historyIndex?.find(room.mainSessionId,query,[source])??[];
   return facts.length?facts:[r];
  }).slice(0,8);
 }
 private applyDecision(id:string,message:RoomMessage,d:RoomDecision,manifest:ContextManifest,references:RoomFact[]=[],topicId?:string){
  if(d.action==='read')return;
  if(d.action==='delegate'){
   const worker=d.sessionId?this.assertWorker(id,d.sessionId):null;
   const considered=new Set(manifest.sources.filter(s=>s.kind==='session').map(s=>s.id));
   if(worker&&(!canExecuteRoomTask(worker)||!considered.has(worker.id)))throw roomError('所选执行会话已变化，请重新判断。');
   if(!worker){
    const candidates=this.options.workspace.directory().sessions.filter(s=>s.projectId===this.store.room(id).projectId&&canExecuteRoomTask(s)&&this.options.executor.eligible?.(s)!==false);
    if(candidates.some(s=>!considered.has(s.id))){
     const message='房间会话目录未完整核对，暂未新建 Session。';
     if(manifest.omitted.some(key=>key.startsWith('session:'))||manifest.omitted.some(key=>key.startsWith('additional:')))throw roomError(message);
     throw Object.assign(roomError(message),{code:'ROOM_DIRECTORY_CHANGED'});
    }
    if(candidates.length&&!d.newSessionReason)throw roomError('已有执行会话。判断未说明为何不能复用，暂未新建 Session。');
   }
   const title=d.title||message.text.trim().slice(0,120)||'执行会话';
   const decision=this.engine.decide(message.id,{kind:'accept',title,scope:message.text,reason:'explicit-room-request'}),ticket=this.store.tickets.get(decision.ticketId!)!;
   this.engine.bindThread(ticket.id,{source:'room-review',id:ticket.id},true);
   const now=new Date().toISOString(),task:RoomTask={id:ticket.id,roomId:id,sourceMessageId:message.id,title,objective:message.text,acceptance:'',state:'queued',assignmentId:ticket.assignments.at(-1)!.id,generation:1,creationId:randomUUID(),requestId:randomUUID(),appSessionId:worker?.id??null,nativeThreadId:worker?roomWorkerThread(worker):null,turnId:null,baselineTurnId:null,result:'',error:'',createdAt:now,updatedAt:now,input:message.text,inputIds:[...ticket.undelivered],observedEvent:null};
   this.recordRoute(task,message,this.withModelReferences(id,references,d.referenceSessionIds),topicId);
   this.save({...task,...(!worker&&d.newSessionReason?{newSessionReason:d.newSessionReason}:{})});
  }else if(d.action==='followup')this.followup(id,d.taskId,message,this.withModelReferences(id,references,d.referenceSessionIds));
  else if(d.action==='stop'){
   const task=this.store.task(d.taskId,id);
   this.engine.stopTicket(task.id,'user stopped');
   this.save({...task,state:'stopped',stopRequested:true});
  }else if(d.action==='reply'&&d.reason==='withdrawn'&&manifest.sources.some(s=>s.kind==='later-request')){
   this.engine.decide(message.id,{kind:'ignore',reason:'withdrawn'});
  }else throw roomError('尚未选定执行会话，消息原文已保留。',503);
 }
 private followup(id:string,taskId:string,message:RoomMessage,references:RoomFact[]=[]){
  const task=this.store.task(taskId,id);if(task.state==='manual'||task.state==='stopped')throw roomError('任务已转人工或停止，请先交回管理或创建新任务。');
  if(!this.store.get('room-references',message.id))this.recordRoute(task,message,references);
  if(busyStates.has(task.state)){this.store.set('room-followup',message.id,{roomId:id,taskId,messageId:message.id});return;}
  const ticket=this.engine.attach(taskId,message.id),assignment=ticket.assignments.at(-1)!;
  this.save({...task,state:'queued',assignmentId:assignment.id,generation:task.generation+1,requestId:randomUUID(),turnId:null,baselineTurnId:task.turnId,result:'',error:'',input:message.text,inputIds:[...ticket.undelivered],observedEvent:null});
  this.store.enqueue('wake',taskId,{assignmentId:assignment.id});
 }
 private currentTask(task:RoomTask,states:string[],finishingDispatch=false){const current=this.store.task(task.id);if(current.generation!==task.generation||!states.includes(current.state))throw roomError('任务控制状态已变化，旧操作已取消。');this.guard(task.roomId,finishingDispatch);if(current.appSessionId){const worker=this.assertWorker(task.roomId,current.appSessionId);if(current.nativeThreadId&&roomWorkerThread(worker)!==current.nativeThreadId)throw roomError('原执行会话绑定已变化。');}}
 private waitForExecutor(task:RoomTask,effect:Effect,reason:string){
  if(task.queueReason!==reason){this.save({...task,queueReason:reason});this.changed(task.roomId);}
  this.store.waitForExecutor(effect);
 }
 private async blockingTask(task:RoomTask,worker:AppWorkspaceSession,threadId:string){
  for(const other of this.store.list<RoomTask>('room-task')){
   if(other.id===task.id||!(busyStates.has(other.state)||other.stopRequested))continue;
   const otherWorker=other.appSessionId?this.options.workspace.getSession(other.appSessionId):null;
   const sameSession=other.appSessionId===worker.id||other.nativeThreadId===threadId||!!otherWorker&&roomWorkerThread(otherWorker)===threadId;
   if(other.state==='queued'){
    if(sameSession&&(other.createdAt<task.createdAt||other.createdAt===task.createdAt&&other.id<task.id))return other;
    continue;
   }
   if(sameSession)return other;
   if(worker.cwd&&otherWorker?.cwd){
    if(await independentDirectories(worker.cwd,otherWorker.cwd))continue;
   }else if(other.roomId!==task.roomId)continue;
   // Manual control belongs to the thread. Only a confirmed idle observation
   // can release its directory for a different worker in the same room.
   if(other.state==='manual'&&!other.stopRequested&&other.roomId===task.roomId&&otherWorker&&roomWorkerThread(otherWorker)===other.nativeThreadId){
    this.currentTask(task,['queued']);
    const status=await this.options.executor.observe(other).catch(()=>null);
    if(status&&!status.busy&&status.pending===0&&status.turn&&['completed','failed','interrupted'].includes(status.turn.status))continue;
   }
   return other;
  }
 }
 private async wake(effect:Effect){let task=this.store.task(effect.id);if(task.state!=='queued'){this.store.complete(effect);return;}this.guard(task.roomId);const room=this.assertRoom(task.roomId);
  if(!task.appSessionId){
   const directory=this.options.workspace.directory().sessions.filter(s=>s.projectId===room.projectId&&s.agent==='codex'&&!s.archived);
   const existing=this.options.workspace.sessionCreatedBy(task.creationId);
   let session:AppWorkspaceSession;let reuseReferences:SavedReferences|undefined;
   if(!existing&&directory.length>=(room.executionSessionLimit??defaultExecutionSessionLimit)){
    const candidates=directory.filter(s=>canExecuteRoomTask(s)&&this.options.executor.eligible?.(s)!==false);
    if(!candidates.length){this.waitForExecutor(task,effect,'已达到执行会话上限，正在等房间内的会话恢复连接。');return;}
    const tasks=this.store.roomTasks(task.roomId);
    const threads=new Map(candidates.map(s=>[s.id,roomWorkerThread(s)]));
    const bound=tasks.filter(t=>t.appSessionId&&t.nativeThreadId&&threads.get(t.appSessionId)===t.nativeThreadId);
    const focusId=this.store.get<string>('room-focus',task.roomId);
    const focus=bound.find(t=>t.id===focusId);
    const facts=[...this.store.memories(task.roomId,task.input,bound,new Set(threads.keys())),...this.historyIndex?.find(task.roomId,task.input,candidates)??[]];
    const matcher=this.options.matcher??new RoomMatcher(async docs=>docs.map(()=>null));
    const match=await matcher.match(task.input,candidates,facts,focus?.appSessionId??null,undefined,true);
    this.currentTask(task,['queued']);
    session=this.assertWorker(task.roomId,match.sessionId??match.ranked[0]);
    const saved=this.store.get<SavedReferences>('room-references',task.sourceMessageId);
    if(saved?.taskId===task.id&&saved.roomId===task.roomId&&match.references.length){
     const current=this.includeMatchedAnswers(task.roomId,task.input,match.references,bound);
     const seen=new Set(saved.references.map(ref=>ref.sessionId+':'+ref.messageId));
     const extra=current.filter(ref=>!seen.has(ref.sessionId+':'+ref.messageId));
     const sourceThreads={...Object.fromEntries(extra.map(ref=>[ref.sessionId,threads.get(ref.sessionId)??null])),...saved.sourceThreads};
     reuseReferences={...saved,sourceThreads,references:[...saved.references,...extra].slice(0,8)};
    }
   }else{
    // A retry can reconnect the same persisted creation even when it now fills the last slot.
    session=await this.options.executor.create(room.projectId,task.creationId,task.title,()=>this.currentTask(task,['queued']));
   }
   this.currentTask(task,['queued']);this.assertWorker(task.roomId,session.id);
   task={...task,appSessionId:session.id,nativeThreadId:roomWorkerThread(session)};
   this.store.atomic(()=>{
    if(reuseReferences)this.store.set('room-references',task.sourceMessageId,reuseReferences);
    this.save(task);
   });this.changed(task.roomId);
   if(this.options.autoStart!==false)this.startRoutes();
  }
  this.currentTask(task,['queued']);
  const worker=this.assertWorker(task.roomId,task.appSessionId!);
  const threadId=roomWorkerThread(worker);if(!threadId)throw roomError('原会话尚未连接。',503);
  task={...task,nativeThreadId:threadId};
  const blocker=await this.blockingTask(task,worker,threadId);
  this.currentTask(task,['queued']);
  if(blocker){
   const title=blocker.roomId===task.roomId?`「${blocker.title}」`:'另一项任务';
   this.waitForExecutor(task,effect,`等待${title}释放执行会话或工作目录。`);return;
  }
  const observation=await this.options.executor.observe(task);this.currentTask(task,['queued']);
  if(observation.receipt&&observation.receipt.requestId===task.requestId){this.consume(task,observation);this.store.complete(effect);return;}
  if(task.baselineTurnId&&observation.turn&&observation.turn.id!==task.baselineTurnId){this.save({...task,state:'manual',error:'原会话已有新的人工操作，请先交回管理。'});this.store.complete(effect);return;}
  if(observation.busy||observation.turn?.status==='inProgress'||observation.pending){this.waitForExecutor(task,effect,'等待所选会话结束当前操作。');return;}
  task={...task,queueReason:undefined,baselineTurnId:observation.turn?.id??null,state:'dispatching'};this.save(task);
  const input=this.store.tickets.get(task.id)?.inputs.findLast(i=>i.kind==='trigger'&&task.inputIds.includes(i.id));
  this.store.set('worker-room-message',worker.id,{roomId:task.roomId,messageId:input?.kind==='trigger'?input.triggerId:task.sourceMessageId});
  this.rememberReplyContext(task,worker,observation.background??[],this.references(worker.id,true));
  try{const receipt=await this.options.executor.send(task,()=>this.currentTask(task,['dispatching'],true),()=>this.references(worker.id,true));this.currentTask(task,['dispatching'],true);this.engine.assignmentStarted(task.id,task.assignmentId);this.consume(task,{receipt,turn:null,pending:0,text:'',manual:false,repliesReady:false});}
  catch(error){
   if(this.store.task(task.id).state==='dispatching'){
    if(error instanceof Error&&'code' in error&&error.code==='ROOM_WORKER_BUSY'){
     this.waitForExecutor({...task,state:'queued'},effect,'等待执行会话可用，将继续投递当前任务。');
     return;
    }
    const preflight=error instanceof Error&&'code' in error&&error.code==='ROOM_PREFLIGHT_UNAVAILABLE';
    if(preflight&&effect.attempts<2){
     this.store.atomic(()=>{
      this.save({...task,state:'queued',queueReason:'执行会话暂未接收，正在重试同一请求。'});
      this.store.defer(effect);
     });
     this.changed(task.roomId);return;
    }
    if(error instanceof Error&&(preflight||'code' in error&&error.code==='ROOM_NOT_SUBMITTED')){
     this.store.atomic(()=>{this.engine.report(task.id,{state:'failed',summary:error.message});this.save({...task,state:'failed',error:error.message});});
    }
    else this.save({...task,state:'unknown',error:'投递结果待核对，将查询同一请求，避免重复执行。'});
   }
  }
  this.store.complete(effect);this.changed(task.roomId);
 }
 private rememberReplyContext(task:RoomTask,worker:AppWorkspaceSession,background:NonNullable<WorkerObservation['background']>,references:RoomFact[],usePrevious=true){
  const input=this.store.tickets.get(task.id)?.inputs.findLast(i=>i.kind==='trigger'&&task.inputIds.includes(i.id));
  if(input?.kind!=='trigger'&&task.generation!==1)return;
  const source=this.store.message(input?.kind==='trigger'?input.triggerId:task.sourceMessageId);
  if(!source||source.sessionId!==task.roomId||source.text!==task.input)return;
  const excerpts:RoomReplyContext['excerpts']=[];
  const add=(entry:RoomReplyContext['excerpts'][number])=>{
   const text=Array.from(entry.text.slice(0,1200)).slice(0,600).join('');
   if(entry.id===source.id||!text.trim()||excerpts.some(other=>entry.sourceTitle===other.sourceTitle&&text===other.text))return;
   excerpts.push({...entry,text});
  };
  for(const entry of background.length?background.map(e=>({...e,sourceTitle:worker.title})):usePrevious?this.store.previousExchange(task):[])add(entry);
  for(const ref of references.slice(0,8)){
   const session=this.options.workspace.getSession(ref.sessionId);
   if(!ref.messageId||!session||session.projectId!==worker.projectId)continue;
   add({id:ref.messageId,sourceTitle:session.title,role:'reference',text:ref.text});
  }
  this.store.saveReplySource(task,source,worker.title,excerpts);
 }
 private consume(task:RoomTask,o:WorkerObservation){
  const current=this.store.task(task.id);if(current.generation!==task.generation||['manual','stopped','completed'].includes(current.state))return;
  if(o.manual){this.save({...task,state:'manual',error:'原 Session 已有人工操作，自动跟进暂停。'});return;}
  if(task.appSessionId)this.assertWorker(task.roomId,task.appSessionId);
  const r=o.receipt;if(!r||r.requestId!==task.requestId||r.threadId!==task.nativeThreadId)return;
  const state=o.pending?'waiting':r.status==='completed'?(o.repliesReady===false?'running':'completed'):['failed','interrupted','cancelled'].includes(r.status)?'failed':r.status==='delivery_unknown'?'unknown':['queued','submitting'].includes(r.status)?'dispatching':'running';
  const event=digest([state,r.status,r.turnId,o.pending,o.text,o.replies]);if(task.observedEvent===event)return;
  const next={...task,turnId:r.turnId??task.turnId,state,result:state==='completed'?o.text:task.result,error:r.error??'',observedEvent:event} as RoomTask;
  this.store.atomic(()=>{
   this.save(next);
   if(r.turnId){this.engine.assignmentStarted(task.id,task.assignmentId);this.engine.inputsDelivered(task.id,task.assignmentId,task.inputIds);this.engine.inputsRead(task.id,task.inputIds);}
   if(r.turnId){
    const replies=o.replies??(state==='completed'&&o.text?[{id:'final',text:o.text,phase:'final' as const}]:[]);
    const visible=new Set<string>();
    for(const reply of replies){
     if(!reply.text)continue;
     const id='worker:'+task.requestId+':'+digest(reply.id);
     visible.add(id);this.store.mirror(task.roomId,id,task.id,reply.text,reply.phase??'final');
    }
    if(state==='completed'&&o.replies&&o.repliesReady)this.store.finishWorkerReplies(task.roomId,task.id,task.requestId,visible);
   }
   if(state==='completed'||state==='failed'||state==='waiting'){
    this.engine.report(task.id,{state:state==='completed'?'ready':state==='failed'?'failed':'waiting',summary:o.text||r.error||''});
    if(state==='completed')this.engine.threadClosed({source:'room-review',id:task.id},'closed',new Date().toISOString());
   }
   if(state==='completed'||state==='failed'){
    const pending=this.store.list<{roomId:string;taskId:string;messageId:string}>('room-followup').find(f=>f.taskId===task.id);
    if(pending){const message=this.store.message(pending.messageId)!;this.followup(task.roomId,task.id,message);this.store.remove('room-followup',message.id);}
   }
  });this.changed(task.roomId);
 }
 /** A test/manual drain waits for the decisions started by this pulse; polling never waits for a model. */
 async tick():Promise<void>{await this.pulse();await Promise.all([...this.routing.values()]);}
 private pulse():Promise<void>{if(this.flight)return this.flight;if(this.closing)return Promise.resolve();this.flight=this.work().finally(()=>{this.flight=null;});return this.flight;}
 private async perform(effect:Effect){
  try{
   if(effect.kind==='result'){
    // Older builds queued a second model turn. Replay only the recorded worker response.
    const {roomId,taskId,report}=JSON.parse(effect.body) as {roomId:string;taskId:string;report?:TaskReport};
    this.guard(roomId);const task=this.store.task(taskId,roomId);
    this.store.atomic(()=>{
     const result=report?.state==='review'?report.result:!report&&task.observedEvent&&effect.id===task.id+':'+task.observedEvent?task.result:'';
     if(result)this.store.mirror(roomId,'result:'+effect.id,task.id,result,'final');
     this.store.complete(effect);
    });this.changed(roomId);
   }else if(effect.kind==='route')await this.route(effect);
   else if(effect.kind==='wake')await this.wake(effect);
   else if(effect.kind==='stop'){
    const task=this.store.task(effect.id),{assignmentId}=JSON.parse(effect.body);
    if(!task.stopRequested||assignmentId!==task.assignmentId){this.store.complete(effect);return;}
    const assertCurrent=()=>this.currentTask(task,['stopped']);
    assertCurrent();const current=task.appSessionId&&task.nativeThreadId?await this.options.executor.observe(task):null;
    assertCurrent();
    if(current&&!current.manual)await this.options.executor.stop(task,assertCurrent);
    assertCurrent();
    this.save({...this.store.task(task.id),stopRequested:false,error:''});this.store.complete(effect);this.changed(task.roomId);
   }
  }catch(error){
   if(this.closing)return;
   if((error as {code?:string}).code==='ROOM_SUPERSEDED'){this.store.complete(effect);return;}
   if((error as {code?:string}).code==='ROOM_DIRECTORY_CHANGED'&&effect.attempts<2){this.store.defer(effect);return;}
   const body=JSON.parse(effect.body),roomId=body.roomId??this.store.get<RoomTask>('room-task',effect.id)?.roomId;
   this.store.atomic(()=>{
    if(roomId){const room=this.store.room(roomId);this.store.update(roomId,room.revision,{status:'error',error:error instanceof Error?error.message:'操作暂未完成。'});}
    if(effect.kind==='route'||effect.kind==='result'){this.store.set('failed-effect',effect.id,effect);this.store.complete(effect);}else this.store.defer(effect);
   });
   if(roomId)this.changed(roomId);
  }
 }
 private indexHistory(){
  if(!this.historyIndex||this.indexing||this.closing||Date.now()<this.nextIndex||!this.guards.size)return;
  this.nextIndex=Date.now()+4000;
  const index=this.historyIndex,epoch=this.authEpoch;
  const directory=this.options.workspace.directory().sessions;
  for(const roomId of this.guards.keys()){
   const room=this.store.room(roomId);
   const sessions=directory.filter(s=>s.projectId===room.projectId&&canExecuteRoomTask(s)&&this.options.executor.eligible?.(s)!==false);
   const pending=sessions.map(s=>({s,cursor:index.cursor(roomId,s)})).filter(v=>!v.cursor||v.cursor.before||Date.now()-v.cursor.checked>300000)
    .sort((a,b)=>(a.cursor?.checked??0)-(b.cursor?.checked??0))[0];
   if(!pending)continue;
   const {s,cursor}=pending;
   this.indexing=(async()=>{
    this.guard(roomId);const page=await this.options.executor.historyPage!(s,cursor?.before??null);
    if(this.closing||epoch!==this.authEpoch)return;
    const vectors=await this.options.matcher!.encode(page.items.map(i=>i.text.slice(0,480)));
    this.guard(roomId);if(epoch!==this.authEpoch||roomWorkerThread(this.assertWorker(roomId,s.id))!==roomWorkerThread(s))return;
    index.save(roomId,s,page,vectors);
   })().catch(()=>{this.nextIndex=Date.now()+10000;}).finally(()=>{this.indexing=undefined;});
   break;
  }
 }
 private async work(){
  this.indexHistory();
  // Stop effects take priority over observations and model work.
  const effects=this.store.executionEffects([...this.guards.keys()]);
  for(const effect of effects.filter(e=>e.kind==='stop')){if(this.closing)return;await this.perform(effect);}
  this.startRoutes();
  for(const task of this.store.list<RoomTask>('room-task').filter(t=>['dispatching','running','unknown','waiting'].includes(t.state))){try{this.assertRoom(task.roomId);if(task.appSessionId&&task.nativeThreadId)this.consume(task,await this.options.executor.observe(task));}catch{/* Preserve last facts when native observation is unavailable. */}}
  for(const effect of effects.filter(e=>e.kind==='wake')){
   if(this.closing)return;
   await this.perform(effect);
  }
 }
 private startRoutes(){
  if(this.closing||this.routing.size>=2)return;
  // A recovered choice is inserted later in effects, but keeps its original message order.
  for(const effect of this.store.routeEffects()){
   if(this.routing.size>=2)return;
   const {roomId}=JSON.parse(effect.body);
   if(!this.guards.has(roomId)||this.routing.has(roomId))continue;
   // The preceding registration is searchable only after its worker is bound.
   // Keep receiving requests, and resume routing at binding, not at reply time.
   if(effect.kind==='route'&&this.options.matcher){
    const focusId=this.store.get<string>('room-focus',roomId);
    const focus=focusId&&this.store.get<RoomTask>('room-task',focusId);
    if(focus&&focus.state==='queued'&&!focus.appSessionId&&this.store.db.prepare(
     "SELECT 1 FROM effects WHERE id=? AND kind='wake' AND attempts=0").get(focus.id))continue;
   }
   const pending=this.perform(effect).finally(()=>{
    this.routing.delete(roomId);
    if(this.options.autoStart!==false){this.startRoutes();this.schedule(0);}
   });
   this.routing.set(roomId,pending);
  }
 }

 async action(id:string,raw:RoomAction,guard:()=>void){const input=roomActionSchema.parse(raw);this.assertWritable(id);this.authorize(id,guard);const key=input.requestId,hash=digest({id,input}),prior=this.store.get<{hash:string}>('room-action',key);if(prior){if(prior.hash!==hash)throw roomError('请求编号已被其他操作使用。');return this.view(id);}const room=this.store.room(id);
  if(input.action==='set-execution-limit'&&input.expectedExecutionSessionLimit!==undefined){
   if(input.expectedExecutionSessionLimit!==room.executionSessionLimit)throw roomError('此房间的执行会话上限已更改，请刷新后重试。');
  }else if(room.revision!==input.revision)throw roomError('房间状态已变化，请刷新重试。');
  let resumed:WorkerObservation|null=null;if(input.action==='resume'&&input.taskId){const task=this.store.task(input.taskId,id);this.assertWorker(id,task.appSessionId!);resumed=await this.options.executor.observe(task);this.guard(id);this.assertWorker(id,task.appSessionId!);if(resumed.busy||resumed.turn?.status==='inProgress')throw roomError('请等待人工本轮结束后交回管理。');if(this.store.room(id).revision!==room.revision)throw roomError('房间状态已变化，请刷新重试。');}
  this.store.atomic(()=>{if(input.action==='choose'){
   // Stale clients may still post a choice. Its target is no longer an input.
   this.recoverLegacyChoices();
  }else if(input.action==='bind-model'){const snapshot=this.roomRouter(room.projectId).snapshot();this.store.update(id,room.revision,{connectionRevision:snapshot.contextRevision??snapshot.revision,error:'',controlRevision:room.controlRevision+1});}
   else if(input.action==='set-execution-limit'){
    if(input.executionSessionLimit===undefined)throw roomError('请输入执行会话上限。',400);
    this.store.update(id,room.revision,{executionSessionLimit:input.executionSessionLimit});
   }else if(!input.taskId){if(input.action==='stop'){this.controllers.get(id)?.abort();this.store.update(id,room.revision,{controlRevision:room.controlRevision+1,status:'idle',error:''});}else if(input.action==='retry'){for(const e of this.store.list<Effect>('failed-effect')){const b=JSON.parse(e.body);if(b.roomId===id){this.store.enqueue(e.kind,e.id,b);this.store.remove('failed-effect',e.id);}}}else throw roomError('请选择任务。',400);}
   else{const task=this.store.task(input.taskId,id);if(input.action==='stop'){this.engine.stopTicket(task.id,'user stopped');this.save({...task,state:'stopped',stopRequested:true});this.controllers.get(id)?.abort();const r=this.store.room(id);this.store.update(id,r.revision,{controlRevision:r.controlRevision+1});}
    else if(input.action==='accept'){if(task.state!=='completed'&&task.state!=='review')throw roomError('执行会话尚未完成。');this.engine.threadClosed({source:'room-review',id:task.id},'closed',new Date().toISOString());this.save({...task,state:'completed'});}
    else if(input.action==='resume'){if(task.state!=='manual')throw roomError('此任务没有转交人工。');this.engine.threadClosed({source:'room-review',id:task.id},'closed',new Date().toISOString());this.save({...task,state:'completed',turnId:resumed?.turn?.id??task.turnId,baselineTurnId:resumed?.turn?.id??task.turnId,error:'已交回管理，可在主会话发送下一步要求。'});}
    else if(input.action==='retry'){if(task.state==='unknown')return;if(task.state!=='failed')throw roomError('当前任务不能重试。');this.engine.retryTicket(task.id);const a=this.store.tickets.get(task.id)!.assignments.at(-1)!;this.save({...task,state:'queued',assignmentId:a.id,generation:task.generation+1,requestId:randomUUID(),baselineTurnId:task.turnId??task.baselineTurnId,turnId:null,error:'',observedEvent:null});}}
   this.store.set('room-action',key,{hash});});this.changed(id);return this.view(id);
 }
 close(){return this.closed??=this.shutdown();}
 private async shutdown(){
  this.closing=true;clearTimeout(this.timer);
  for(const controller of this.controllers.values())controller.abort();
  await this.flight;await Promise.all([...this.routing.values()]);
  // Reserved sends still check the room and its authorization before starting their native turn.
  await this.options.executor.settleSubmissions?.(this.store.list<RoomTask>('room-task'));
  await this.indexing;this.store.close();
 }
}
