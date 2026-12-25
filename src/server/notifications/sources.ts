import type {AppWorkspaceSession} from '../../shared/agent-workspace.js';
import {createHash} from 'node:crypto';import type {SessionSource} from '../applications.js';import type {CodexInteraction,CodexInteractionView} from '../../shared/codex-interactions.js';import type {SessionDetail,SessionSummary,SessionTurn} from '../../shared/types.js';import type {NotificationObservation} from './observer.js';import {redactError} from '../security.js';
export interface TaskNotificationState {id:string;sessionId:string;title?:string;status:string;updatedAt:string;ordinal:number;hasResult:boolean;round?:number}
export interface NotificationInputSnapshot {items:CodexInteraction[];complete:boolean}
export function notificationInputs(view:CodexInteractionView):NotificationInputSnapshot{return {items:[...view.items,...(view.retainedQuestions??[]),...(view.questionHistory??[])],complete:!view.warning};}
const inputSnapshot=(value:CodexInteraction[]|NotificationInputSnapshot):NotificationInputSnapshot=>Array.isArray(value)?{items:value,complete:true}:value;
// ZCode exposes the same reply through the native catalog and the room. Use
// the desktop binding and the assistant message ID (not a text part ID) for
// the observer's durable identity, independently of the navigation target.
const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const zcodeKey=(source:string,cwd:string)=>'zcode:desktop:'+digest(JSON.stringify([source,cwd]));
function verifiedReply(turn:SessionTurn|null|undefined){
 if(turn?.status!=='completed'||!turn.id||!turn.completedAt||turn.ordinal===undefined||
    !Number.isSafeInteger(turn.ordinal)||turn.ordinal<0)return null;
 const at=Date.parse(turn.completedAt);
 if(!Number.isFinite(at)||at>Date.now())return null;
 const completedAt=new Date(at).toISOString();
 return {runId:digest(turn.id),status:'completed' as const,updatedAt:completedAt,completedAt,ordinal:turn.ordinal,hasResult:true};
}

// A running transition is deliberately process-local. Importing a completed
// history or reconnecting after restart must never announce an old reply.
export class DesktopCompletions {
 private readonly startedAt=Date.now();
 private readonly running=new Map<string,{sessionId:string;ordinal:number}>();
 reset(){this.running.clear();}
 observe(session:AppWorkspaceSession|null,zcodeId?:()=>string):NotificationObservation|null{
  if(!session||session.agent!=='antigravity'&&session.agent!=='zcode')return null;
  const {id,summary,agent}=session;
  const native=agent==='zcode'?zcodeId?.():undefined;
  if(agent==='zcode'&&!native)return null;
  const key=native?zcodeKey(native,session.cwd):'antigravity:'+id;
  if(!session.desktopLinked||session.archived||session.sourceArchived||
     !summary||summary.provider!==agent||summary.id!==id||summary.archived){
   this.running.delete(key);return null;
  }
  const turn=summary.latestTurn;
  if(summary.state==='running'){
   const ordinal=Math.max(this.running.get(key)?.ordinal??-1,summary.lastCompletedTurn?.ordinal??-1,turn?.ordinal??-1);
   this.running.set(key,{sessionId:id,ordinal});
   return null;
  }
  if(summary.state==='needs_attention')return null;
  const previous=this.running.get(key);
  this.running.delete(key);
  if(previous?.sessionId!==id||!['idle','completed'].includes(summary.state))return null;
  const reply=verifiedReply(turn);
  if(!reply||reply.ordinal<=previous.ordinal||Date.parse(reply.completedAt)<this.startedAt)return null;
  return {key,source:native?'zcode-room':'antigravity',sessionId:id,title:native?'ZCode':'Antigravity',...reply};
 }
 // The native index can settle first. In that case the same verified result
 // must use the room's mute settings and link, even on the first dispatch.
 preferRoom(value:NotificationObservation):NotificationObservation|null{
  if(value.source!=='zcode'||value.status!=='completed'||!value.hasResult||!value.completedAt||value.ordinal===undefined)return value;
  // A newly recognized native turn after an upgrade is not a new reply.
  if(Date.parse(value.completedAt)<this.startedAt)return null;
  const room=this.running.get(value.key);
  if(!room||value.ordinal<=room.ordinal)return value;
  return {...value,source:'zcode-room',sessionId:room.sessionId,title:'ZCode'};
 }
}
interface Options {orchestration?:()=>NotificationObservation[];codex:SessionSource;zcode?:SessionSource;tasks:()=>TaskNotificationState[];uw:()=>TaskNotificationState[];discussions:()=>TaskNotificationState[];title?:(id:string)=>string;inputs?:(id:string)=>Promise<CodexInteraction[]|NotificationInputSnapshot>}
export class NotificationSources {
 private cache=new Map<string,{stamp:string;at:number;states:NotificationObservation[]}>();
 constructor(private options:Options){}
 invalidate(threadId?:string){if(threadId){this.cache.delete('codex:'+threadId);this.cache.delete('zcode:'+threadId);}else this.cache.clear();}
 private async native(source:'codex'|'zcode',adapter:SessionSource){
  const result:NotificationObservation[]=[];let offset=0,total=Infinity;
  while(offset<total){
   const page=await adapter.list({offset,limit:200,archived:false});total=page.total;if(!page.items.length)break;offset+=page.items.length;
   for(let i=0;i<page.items.length;i+=4){const chunk=await Promise.all(page.items.slice(i,i+4).map(async summary=>{
    const key=source+':'+summary.id,stamp=summary.updatedAt+':'+summary.state,cached=this.cache.get(key);
    if(cached&&cached.stamp===stamp&&Date.now()-cached.at<15000)return cached.states;
    try{
     const detail=adapter.readNotificationState?await adapter.readNotificationState(summary.id):await adapter.read(summary.id,60);if(detail.session.archived)return [];
     const states=this.fromNative(source,summary,detail);
     if(source==='codex'&&this.options.inputs){
      const inputs=inputSnapshot(await this.options.inputs(summary.id).catch(()=>[])).items;
      for(const input of inputs)if(!input.responding&&(!input.state||input.state==='unanswered')){
       const id=createHash('sha256').update(input.id).digest('hex');states.push({key:key+':input:'+id,source,sessionId:summary.id,title:redactError(Error(summary.title)).slice(0,160),runId:input.turnId??detail.latestTurn?.id??'request:'+id,status:'input',inputId:id,updatedAt:new Date().toISOString(),hasResult:false});
      }
     }
     this.cache.set(key,{stamp,at:Date.now(),states});while(this.cache.size>10000)this.cache.delete(this.cache.keys().next().value!);return states;
    }catch{return [];}
   }));for(const states of chunk)result.push(...states);}
  }return result;
 }
 private fromNative(source:'codex'|'zcode',summary:SessionSummary,detail:Pick<SessionDetail,'session'|'latestTurn'> & {items?:SessionDetail['items'];hasResult?:boolean}):NotificationObservation[]{
  const turn=detail.latestTurn??detail.session.latestTurn;
  if(source==='zcode'&&summary.sourceId&&detail.session.id===summary.id&&detail.session.cwd===summary.cwd&&detail.hasResult!==false){
   const reply=verifiedReply(turn);
   if(reply)return [{key:zcodeKey(summary.sourceId,summary.cwd),source,sessionId:summary.id,title:redactError(Error(summary.title)).slice(0,160),...reply}];
  }
  const assistant=[...(detail.items??[])].reverse().find(i=>i.role==='assistant'&&i.assistantPhase!=='commentary'&&!i.asyncQuestions?.length&&i.text.trim()&&(!turn||i.turnId===turn.id));
  if(!turn){
   // ZCode's persisted task terminal marker is usable; idle/unknown never is.
   if(source!=='zcode'||!['completed','succeeded','done','failed','error'].includes(summary.state)||!assistant)return [];
   return [{key:source+':'+summary.id,source,sessionId:summary.id,title:redactError(Error(summary.title)).slice(0,160),runId:'message:'+assistant.id,status:['failed','error'].includes(summary.state)?'failed':'completed',updatedAt:summary.updatedAt,completedAt:summary.updatedAt,hasResult:true}];
  }
  const terminalAt=turn.completedAt??turn.endedAt;
  return [{key:source+':'+summary.id,source,sessionId:summary.id,title:redactError(Error(summary.title)).slice(0,160),runId:turn.id,status:turn.status==='inProgress'?'running':turn.status==='interrupted'?'stopped':turn.status,updatedAt:terminalAt??summary.updatedAt,...(terminalAt?{completedAt:terminalAt}:{}),...(turn.ordinal!==undefined?{ordinal:turn.ordinal}:{}),hasResult:detail.hasResult??!!assistant}];
 }
 private tasks(source:'butler'|'uw'|'discussion',rows:TaskNotificationState[]):NotificationObservation[]{return rows.map(row=>({key:source+':'+row.sessionId+':'+row.id,source,sessionId:row.sessionId,title:source==='butler'?'云舱任务':redactError(Error(row.title??this.options.title?.(row.sessionId)??'会话')).slice(0,160),runId:row.id,status:['succeeded','completed'].includes(row.status)?'completed':['queued','running','thinking','dispatching','waiting','submitted'].includes(row.status)?'running':row.status==='needs_input'?'input':row.status==='failed'?'failed':['stopped','cancelled','interrupted'].includes(row.status)?'stopped':'unknown',updatedAt:row.updatedAt,...(['succeeded','completed','failed'].includes(row.status)?{completedAt:row.updatedAt}:{}),ordinal:row.ordinal,hasResult:row.hasResult,...(row.status==='needs_input'?{inputId:row.id+':'+row.round}:{}),}));}
 async inputCurrent(event:import('../../shared/notifications.js').NotificationEvent):Promise<boolean>{
  if(event.source==='orchestration'){const rows=this.options.orchestration?.()??[];return rows.some(row=>row.sessionId===event.sessionId&&row.runId===event.runId&&(event.kind==='input'?row.status==='input'&&row.inputId===event.inputId:event.kind==='completed'?row.status==='completed':row.status==='failed'));}
  if(event.source==='codex'){
   if(!this.options.inputs)throw Error('请求状态暂不可读取。');
   const snapshot=inputSnapshot(await this.options.inputs(event.sessionId));
   const matches=snapshot.items.filter(input=>createHash('sha256').update(input.id).digest('hex')===event.inputId&&(input.turnId===null||input.turnId===event.runId));
   if(matches.some(input=>!input.responding&&(!input.state||input.state==='unanswered')))return true;
   if(!snapshot.complete&&!matches.length)throw Error('请求来源暂未完整同步，稍后再核对。');
   return false;
  }
  const rows=event.source==='uw'?this.options.uw():event.source==='butler'?this.options.tasks():event.source==='discussion'?this.options.discussions():[];
  return rows.some(row=>row.sessionId===event.sessionId&&row.id===event.runId&&row.status==='needs_input'&&row.id+':'+row.round===event.inputId);
 }
 async read(){let orchestration:NotificationObservation[]=[];try{orchestration=this.options.orchestration?.()??[];}catch{/* Keep independent notification sources available during a partial host read. */}const native=await this.native('codex',this.options.codex).catch(()=>[]),zcode=this.options.zcode?await this.native('zcode',this.options.zcode).catch(()=>[]):[];return [...native,...zcode,...orchestration,...this.tasks('butler',this.options.tasks()),...this.tasks('uw',this.options.uw()),...this.tasks('discussion',this.options.discussions())];}
}
