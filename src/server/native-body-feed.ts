import {withoutLegacyDevelopmentPolicy} from '../shared/legacy-development-policy.js';
import {prepareSyncedUserText} from '../shared/synced-user-content.js';
import {randomUUID} from 'node:crypto';
import type {CodexNotification} from './codex-bridge.js';
import {commandActivityLabel,commandActivitySteps} from './adapters/codex.js';
import type {NativeActivity,SessionItem,SessionTurn} from '../shared/types.js';
import type {NativeChange,NativeCursor,NativeFrame} from '../shared/native-body.js';

type Sink=(event:NativeFrame)=>void;
type Row=Record<string,unknown>;
const record=(v:unknown):Row=>v&&typeof v==='object'?v as Row:{};
const id=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=256;
const toolNames=new Map([['commandExecution','命令执行'],['fileChange','文件修改'],['mcpToolCall','工具调用'],['webSearch','网页搜索'],['dynamicToolCall','动态工具调用']]);
const maxBytes=256*1024;

// Only plain input is self-contained. Attachments and UW replies need the
// history reader's authorized references and structured rendering.
function userText(native:Row){
 if(!Array.isArray(native.content)||!native.content.length||native.content.length>256||
    native.contentTruncated||native.moderation||native.delivery==='async')return;
 const parts:string[]=[];
 let size=0;
 for(const value of native.content){
  const part=record(value);
  if(part.type!=='text'||typeof part.text!=='string'||(size+=part.text.length+1)>32768)return;
  parts.push(withoutLegacyDevelopmentPolicy(part.text));
 }
 const raw=parts.join('\n');
 if(!raw.trim()||raw.includes('<send_user_message_question_reply>'))return;
 const prepared=prepareSyncedUserText(raw);
 if(!prepared.cleaned&&!prepared.hasAttachments)return prepared.text;
}

// A stream owns only public presentation data. No native request, tool
// arguments, output text, reasoning or image paths go into the replay buffer.
class ThreadStream {
 readonly listeners=new Set<Sink>();
 readonly recoveries=new Map<Sink,()=>void>();
 private gapAt=-1;
 private recover(){
  this.gapAt=this.seq;
  for(const recover of this.recoveries.values())recover();
 }
 expire?:ReturnType<typeof setTimeout>;
 private epoch=randomUUID();
 private seq=0;
 private turnId='';
 private phase?:NativeActivity['phase'];
 private status?:SessionTurn['status'];
 private finished=new Set<string>();
 private closedItems=new Set<string>();
 private rows=new Map<string,SessionItem>();
 private rowSizes=new Map<string,number>();
 private rowBytes=0;
 private output=new Map<string,number>();
 private journal:{frame:NativeFrame;size:number}[]=[];
 private bytes=0;
 constructor(readonly threadId:string){}
 replay(after:NativeCursor|undefined,send:Sink){
  if(after?.epoch===this.epoch&&after.seq<=this.seq&&after.seq>=this.seq-this.journal.length){
   if(after.seq<=this.gapAt)this.recoveries.get(send)?.();
   for(const {frame} of this.journal)if(frame.seq>after.seq)send(frame);
  }else send({kind:'reset',threadId:this.threadId,turnId:this.turnId,status:this.status,phase:this.phase,
    items:[...this.rows.values()],epoch:this.epoch,seq:this.seq});
 }
 reset(){
  this.epoch=randomUUID();this.seq=0;this.gapAt=-1;this.turnId='';this.status=undefined;this.phase=undefined;
  this.finished.clear();this.closedItems.clear();this.clearRows();
  this.journal=[];this.bytes=0;
  for(const send of this.listeners)this.replay(undefined,send);
 }
 private emit(change:NativeChange){
  const frame:NativeFrame={threadId:this.threadId,turnId:this.turnId,epoch:this.epoch,seq:++this.seq,...change};
  const size=Buffer.byteLength(JSON.stringify(frame));
  this.journal.push({frame,size});this.bytes+=size;
  while(this.journal.length>512||this.bytes>maxBytes)this.bytes-=this.journal.shift()!.size;
  for(const send of this.listeners)send(frame);
 }
 private clearRows(){
  this.rows.clear();this.output.clear();this.rowSizes.clear();this.rowBytes=0;
 }
 private store(item:SessionItem){
  // Bound resets independently of the journal. Never stringify a growing
  // assistant message just to calculate its size on every text increment.
  const size=item.role==='assistant'?512+item.text.length*3:Buffer.byteLength(JSON.stringify(item));
  this.rowBytes+=size-(this.rowSizes.get(item.id)??0);
  this.rowSizes.set(item.id,size);this.rows.set(item.id,item);
  while(this.rows.size>100||this.rowBytes>maxBytes){
   const first=this.rows.keys().next().value!;
   this.rowBytes-=this.rowSizes.get(first)!;this.rowSizes.delete(first);
   this.rows.delete(first);this.closeItem(first);
  }
 }
 private closeItem(id:string){
  this.closedItems.add(id);this.output.delete(id);
  if(this.closedItems.size>512)this.closedItems.delete(this.closedItems.values().next().value!);
 }
 private finish(id:string){
  this.finished.add(id);
  if(this.finished.size>64)this.finished.delete(this.finished.values().next().value!);
 }
 activity(turnId:string|null,phase:NativeActivity['phase']){
  if(!this.turnId||turnId&&this.turnId!==turnId||this.status!=='inProgress'||this.phase===phase)return;
  this.phase=phase;this.emit({kind:'activity',phase});
 }
 receive(method:string,p:Row){
  const turn=record(p.turn),turnId=p.turnId??turn.id;
  if(!id(turnId)||this.finished.has(turnId))return;
  const native=record(p.item),itemId=p.itemId??native.id;
  const kind=String(native.type),started=method==='item/started',completed=method==='item/completed';
  const lifecycle=method==='turn/started'||method==='turn/completed';
  if(!lifecycle&&(!id(itemId)||!((started||completed)&&(kind==='userMessage'||kind==='agentMessage'||toolNames.has(kind))
   ||method==='item/agentMessage/delta'||method==='item/commandExecution/outputDelta')))return;
  if(this.turnId!==turnId){
   // Commands can outlive their turn and its bounded journal. A trailing
   // result is a reason to refresh history, never to switch the live turn.
   const isToolTail=completed&&toolNames.has(kind);
   if(method==='item/commandExecution/outputDelta')return;
   if(isToolTail||(this.turnId&&method==='turn/completed')){
    if(method==='turn/completed')this.finish(turnId);
    this.recover();return;
   }
   if(this.turnId)this.finish(this.turnId);
   this.turnId=turnId;this.phase=undefined;this.status='inProgress';this.clearRows();this.closedItems.clear();
  }
  if(lifecycle){
   if(method==='turn/completed'){
    this.finish(turnId);
    this.status=turn.status==='interrupted'||turn.status==='failed'?turn.status:'completed';
   }
   this.emit({kind:'turn',status:this.status??'inProgress'});return;
  }
  if(!id(itemId)||this.closedItems.has(itemId))return;
  const previous=this.rows.get(itemId);
  const common={id:itemId,turnId,timestamp:previous?.timestamp??new Date().toISOString()};
  if(kind==='userMessage'&&(started||completed)){
   // A provisional input can still gain private attachment fields or
   // moderation flags. Its native completion is independent of turn end.
   if(!completed)return;
   this.closeItem(itemId);
   const text=userText(native);
   if(!text){this.recover();return;}
   const clientRequestId=id(native.clientId)&&native.clientId.length<=200?native.clientId:undefined;
   const item:SessionItem={...common,kind,role:'user',text,...(clientRequestId?{clientRequestId}:{})};
   this.store(item);this.emit({kind:'item',item});return;
  }
  if(method==='item/agentMessage/delta'){
   if(typeof p.delta!=='string'||!p.delta||previous&&previous.role!=='assistant')return;
   const from=previous?.text.length??0,text=p.delta.slice(0,32768-from);
   if(text.length<p.delta.length){this.closeItem(itemId);this.recover();return;}
   this.store({...common,kind:'agentMessage',role:'assistant',...previous,text:(previous?.text??'')+text});
   // A subscription can begin on a delta. Keep its host time identical to
   // the reset snapshot without repeating it on each subsequent increment.
   this.emit({kind:'append',id:itemId,from,text,...(!previous?{timestamp:common.timestamp}:{})});return;
  }
  if(method==='item/commandExecution/outputDelta'){
   if(previous?.kind!=='commandExecution'||typeof p.delta!=='string'||!p.delta)return;
   const bytes=(this.output.get(itemId)??0)+Buffer.byteLength(p.delta);
   this.output.set(itemId,bytes);
   const item={...previous,activityLabel:(previous.activityLabel?.split(' · 已输出 ')[0]??previous.activitySteps?.[0]?.label??'正在运行命令')+' · 已输出 '+bytes+' 字节'};
   this.store(item);this.emit({kind:'item',item});return;
  }
  if(completed)this.closeItem(itemId);
  let item:SessionItem;
  if(kind==='agentMessage'){
   const moderation=record(native.moderation),mode=record(moderation.display).mode;
   const restricted=moderation.moderated===true||mode==='hide'||mode==='block'||
    native.phase!=null&&!['final','final_answer','commentary'].includes(String(native.phase));
   if(restricted||native.delivery==='async'){
    this.closeItem(itemId);
    this.recover();
    if(!previous)return;
    // A reconnect must never replay a withdrawn draft, even briefly.
    // Forget the old delta prefix so earlier cursors receive a clean reset.
    this.journal=[];this.bytes=0;
    item={...common,kind,role:'assistant',text:'',readWarning:'unreadable'};
   }else{
    if(typeof native.text==='string'&&native.text.length>32768){this.closeItem(itemId);this.recover();return;}
    const text=typeof native.text==='string'?native.text:previous?.text??'';
    item={...common,kind,role:'assistant',text:started&&previous?previous.text:text,
     assistantPhase:native.phase==='commentary'?'commentary':native.phase?'final':previous?.assistantPhase};
    // A completion can correct a partial message or supply its phase late.
    // Do not retransmit the entire answer when both already match.
    if(previous?.role==='assistant'&&previous.text===item.text&&previous.assistantPhase===item.assistantPhase)return;
   }
  }else{
   const activityStatus=started?'inProgress':native.status==='failed'||native.status==='declined'?native.status:'completed';
   item={...common,kind,role:'tool',text:toolNames.get(kind)!,activityStatus};
   if(kind==='commandExecution'){
    const body={status:activityStatus,exitCode:native.exitCode,commandActions:native.commandActions};
    item.activityLabel=commandActivityLabel(body);
    item.activitySteps=commandActivitySteps(body).map(({filePath:_,...step})=>step);
    if(typeof native.exitCode==='number'&&Number.isSafeInteger(native.exitCode)){
     item.exitCode=native.exitCode;item.text+=' · 退出码 '+native.exitCode;
    }
   }
  }
  this.store(item);this.emit({kind:'item',item});
 }
}

/** One journal for all authorized views of a thread, including a short
 * reconnect grace period. Idle sessions never generate a polling task. */
export class NativeBodyFeed {
 private streams=new Map<string,ThreadStream>();
 // Only streams opened by authorized views can be retained. Match the
 // snapshot lifetime without letting inactive sessions accumulate.
 private idle=new Map<string,ThreadStream>();
 private forget(threadId:string,stream:ThreadStream){
  if(this.idle.get(threadId)!==stream||stream.listeners.size)return;
  clearTimeout(stream.expire);this.idle.delete(threadId);this.streams.delete(threadId);
 }
 watch(threadId:string,after:NativeCursor|undefined,send:Sink,recover?:()=>void){
  let stream=this.streams.get(threadId);
  if(!stream){stream=new ThreadStream(threadId);this.streams.set(threadId,stream);}
  clearTimeout(stream.expire);this.idle.delete(threadId);
  if(recover)stream.recoveries.set(send,recover);
  stream.replay(after,send);stream.listeners.add(send);
  return ()=>{
   stream.recoveries.delete(send);
   if(!stream.listeners.delete(send)||stream.listeners.size)return;
   this.idle.set(threadId,stream);
   if(this.idle.size>16){
    const oldest=this.idle.entries().next().value;
    if(oldest)this.forget(...oldest);
   }
   stream.expire=setTimeout(()=>this.forget(threadId,stream),5*60_000);
   stream.expire.unref();
  };
 }
 activity(threadId:string,turnId:string|null,phase:NativeActivity['phase']){
  this.streams.get(threadId)?.activity(turnId,phase);
 }
 observe({method,params}:CodexNotification){
  const p=record(params);
  if(method==='butler/connectionClosed'){
   for(const stream of this.streams.values())stream.reset();
  }else if(id(p.threadId)){
   const stream=this.streams.get(p.threadId);
   if(method==='thread/closed'||method==='thread/deleted')stream?.reset();
   else stream?.receive(method,p);
  }
 }
}
