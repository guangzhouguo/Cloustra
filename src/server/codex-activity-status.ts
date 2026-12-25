import type {CodexBridge} from './codex-platform.js';
import type {CodexNotification} from './codex-bridge.js';
import type {NativeActivity,SessionDetail} from '../shared/types.js';
const object=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
interface Entry {value:NativeActivity|null;at:number;turnId:string|null;itemId?:string;terminal?:boolean}
const networkErrors=new Set(['httpConnectionFailed','responseStreamConnectionFailed','responseStreamDisconnected','responseTooManyFailedAttempts']);
/** Metadata only: no reasoning text, command arguments, error messages or credentials leave this observer. */
export class CodexActivityStatus {
 private interrupted=new Set<string>();
 private entries=new Map<string,Entry>();private completed=new Set<string>();private watching=new Map<string,Promise<boolean>>();private unsubscribe:()=>void;
 constructor(private options:{bridge:Pick<CodexBridge,'onEvent'|'subscribeActiveThread'>;onActivity?:(id:string,turn:string|null,phase:NativeActivity['phase'])=>void;onChange?:(threadId?:string)=>void;onRunChange?:(threadId?:string)=>void;now?:()=>number}){this.unsubscribe=options.bridge.onEvent(event=>this.observe(event));}
 close(){this.unsubscribe();this.entries.clear();this.completed.clear();this.watching.clear();this.interrupted.clear();}
 restoreActive(){
  for(const id of this.interrupted)this.watch(id);
  this.interrupted.clear();
 }
 watch(threadId:string){
  if(!this.options.bridge.subscribeActiveThread||this.watching.has(threadId))return;
  const task=this.options.bridge.subscribeActiveThread(threadId);
  this.watching.set(threadId,task);while(this.watching.size>512)this.watching.delete(this.watching.keys().next().value!);
  const forget=()=>{if(this.watching.get(threadId)===task)this.watching.delete(threadId);};
  void task.then(joined=>{if(!joined)forget();},forget);
 }
 private now(){return (this.options.now??Date.now)();}
 private set(threadId:string,phase:NativeActivity['phase']|null,turnId:string|null,itemId?:string,terminal=false){
  const previous=this.entries.get(threadId),at=this.now();
  const value=phase?{threadId,turnId,phase,observedAt:new Date(at).toISOString()}:null;
  this.entries.delete(threadId);this.entries.set(threadId,{value,at,turnId,itemId,terminal});
  while(this.entries.size>512)this.entries.delete(this.entries.keys().next().value!);
  if(phase&&(previous?.value?.phase!==phase||previous.turnId!==turnId))this.options.onActivity?.(threadId,turnId,phase);
  if((previous?.value!=null)!==(value!=null)||(previous?.turnId??null)!==turnId||!!previous?.terminal!==terminal)this.options.onRunChange?.(threadId);
  // Streaming deltas refresh freshness but only phase changes invalidate clients.
  if((previous?.value?.phase??null)!==phase||previous?.turnId!==turnId)this.options.onChange?.(threadId);
 }
 private finish(threadId:string,turnId:string|null){if(!turnId)return;this.completed.add(JSON.stringify([threadId,turnId]));while(this.completed.size>1024)this.completed.delete(this.completed.values().next().value!);}
 private observe(event:CodexNotification){
  if(event.method==='butler/connectionClosed'){
   for(const id of this.watching.keys()){
    const entry=this.entries.get(id);
    if(entry?.value&&entry.turnId&&!entry.terminal&&entry.value.phase!=='failed')this.interrupted.add(id);
   }
   this.entries.clear();this.watching.clear();this.options.onRunChange?.();this.options.onChange?.();return;}
  const p=object(event.params),threadId=p.threadId;
  if(typeof threadId!=='string'||!threadId||threadId.length>200)return;
  if(event.method==='thread/closed'||event.method==='thread/deleted'){this.interrupted.delete(threadId);this.watching.delete(threadId);this.entries.delete(threadId);return;}
  const previous=this.entries.get(threadId),turn=object(p.turn),item=object(p.item);
  const eventTurnId=typeof p.turnId==='string'?p.turnId:typeof turn.id==='string'?turn.id:null;
  const turnId=eventTurnId??previous?.turnId??null;
  const method=event.method;
  if(turnId&&this.completed.has(JSON.stringify([threadId,turnId]))&&method!=='thread/status/changed'&&method!=='butler/threadSnapshot')return;
  if(method==='turn/completed'){this.finish(threadId,turnId);if(!previous?.turnId||previous.turnId===turnId)this.set(threadId,null,turnId,undefined,true);return;}
  if(method==='turn/started'){if(previous?.turnId&&previous.turnId!==turnId)this.finish(threadId,previous.turnId);this.set(threadId,'working',turnId);return;}
  if(method==='thread/status/changed'||method==='butler/threadSnapshot'){
   const status=object(p.status);
   if(status.type==='idle'||status.type==='notLoaded'){this.set(threadId,null,turnId,undefined,true);return;}
   if(status.type==='systemError'){this.set(threadId,'failed',turnId);return;}
   if(status.type==='active'){
    const flags=Array.isArray(status.activeFlags)?status.activeFlags:[];
    this.set(threadId,flags.includes('waitingOnApproval')?'approval':flags.includes('waitingOnUserInput')?'input':previous?.value?.phase&&!['approval','input','failed'].includes(previous.value.phase)?previous.value.phase:'working',turnId,previous?.itemId);
   }return;
  }
  if(previous?.terminal&&previous.turnId===turnId)return;
  if(method==='error'){
   const info=object(p.error).codexErrorInfo;
   const network=typeof info==='string'?networkErrors.has(info):Object.keys(object(info)).some(key=>networkErrors.has(key));
   this.set(threadId,p.willRetry===true?network?'reconnecting':'retrying':'failed',turnId);return;
  }
  if(method==='item/started'){
   const kind=item.type;
   const phase=kind==='reasoning'?'thinking':kind==='contextCompaction'?'compacting':kind==='agentMessage'?'responding':['commandExecution','fileChange','mcpToolCall','dynamicToolCall','webSearch','collabAgentToolCall'].includes(String(kind))?'executing':'working';
   this.set(threadId,phase,turnId,typeof item.id==='string'?item.id:undefined);
  }else if(method.startsWith('item/reasoning/'))this.set(threadId,'thinking',turnId,typeof p.itemId==='string'?p.itemId:undefined);
  else if(method==='thread/compacted'&&previous?.value?.phase==='compacting')this.set(threadId,'working',turnId);
  else if(method==='item/agentMessage/delta')this.set(threadId,'responding',turnId,typeof p.itemId==='string'?p.itemId:undefined);
  // Detached commands may finish after another turn has taken over or after
  // a reconnect. Only an explicitly matched completion can advance a live turn.
  else if(method==='item/completed'&&eventTurnId&&previous?.value&&previous.turnId===eventTurnId&&
          (!previous.itemId||item.id===previous.itemId))this.set(threadId,'working',eventTurnId);
 }
 snapshot(detail:SessionDetail,connected=true):NativeActivity|null{
  if(!connected)return null;
  const id=detail.session.id,entry=this.entries.get(id),turn=detail.latestTurn??detail.session.latestTurn;
  if(entry){
   if(turn&&turn.status!=='inProgress'&&turn.status!=='unknown'&&entry.turnId===turn.id){this.finish(id,turn.id);this.set(id,null,turn.id,undefined,true);return null;}
   if(entry.terminal&&(!turn||entry.turnId===turn.id||entry.turnId===null))return null;
   if(this.now()-entry.at<120000&&entry.value)return entry.value;
  }
  if(turn?.status==='inProgress')return {threadId:id,turnId:turn.id,phase:'working',observedAt:detail.observedAt};
  return null;
 }
}
