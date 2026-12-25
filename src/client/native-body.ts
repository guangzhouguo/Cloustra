import type {NativeCursor,NativeFrame} from '../shared/native-body';
import type {NativeActivity,SessionDetail,SessionItem,SessionTurn} from '../shared/types';
import {expandActivityItems} from '../shared/conversation';
import {sessionItemKey} from '../shared/session-sync';

// Transient overlays never become cursor baselines or durable offline records.
// The owner and the embedded workspace can be separate JS realms.
const preview=Symbol.for('cloustra.native.preview.base');
export const nativeBase=(detail:SessionDetail)=>(detail as SessionDetail & {[preview]?:SessionDetail})[preview];
export const isNativePreview=(detail:SessionDetail)=>!!nativeBase(detail);
const invalid=():never=>{throw Error('Native stream requires reconciliation');};
const terminal=(turn?:SessionTurn|null)=>turn&&turn.status!=='inProgress'&&turn.status!=='unknown';

const isToolResult=(item:SessionItem)=>item.role==='tool'&&
 (item.activityStatus==='completed'||item.activityStatus==='failed'||item.activityStatus==='declined');

export class NativeBody {
 private rows=new Map<string,{item:SessionItem;retired:boolean}>();
 private turn?:SessionTurn;
 private needsConfirmation=false;
 private at='';
 private observedTurn?:string;
 private phase?:NativeActivity['phase'];
 cursor?:NativeCursor;
 constructor(private id:string){}
 private retainedBytes=0;
 get textBytes(){return this.retainedBytes;}
 private clearRows(){this.rows.clear();this.retainedBytes=0;}
 private dropRow(key:string){
  this.retainedBytes-=(this.rows.get(key)?.item.text.length??0)*2;
  this.rows.delete(key);
 }
 receive(frame:NativeFrame){
  if(frame.threadId!==this.id||!frame.epoch||!Number.isSafeInteger(frame.seq)||frame.seq<0)return invalid();
  const {epoch,seq,turnId}=frame;
  if(frame.kind==='reset'){
   this.clearRows();this.phase=frame.phase;this.observedTurn=undefined;this.turn=turnId&&frame.status?{id:turnId,status:frame.status}:undefined;
   for(const item of frame.items)this.put(item,turnId);
   this.needsConfirmation=frame.status==='inProgress'&&frame.items.length>0&&frame.items.every(isToolResult);
  }else{
   if(!turnId||!this.cursor||this.cursor.epoch!==epoch)return invalid();
   if(seq<=this.cursor.seq)return false;
   if(seq!==this.cursor.seq+1)return invalid();
   // Older hosts could infer a new turn from a late tool result, followed
   // by a phase update. Consume their sequence numbers without losing our
   // active reply, including the offset for its next text delta.
   const followUp=frame.kind==='activity'||(frame.kind==='item'&&isToolResult(frame.item));
   const ending=frame.kind==='turn'&&frame.status!=='inProgress';
   if(this.turn?.id!==turnId){
    if(followUp||(ending&&this.turn?.status==='inProgress'&&!this.needsConfirmation)){
     this.cursor={epoch,seq};return false;
    }
    this.clearRows();
    this.needsConfirmation=ending;
    this.phase=undefined;this.observedTurn=undefined;this.turn={id:turnId,status:'inProgress'};
   }else if(!followUp&&!ending)this.needsConfirmation=false;
   if(frame.kind==='turn')this.turn={id:turnId,status:frame.status};
   else if(frame.kind==='activity')this.phase=frame.phase;
   else if(frame.kind==='item')this.put(frame.item,turnId);
   else if(frame.kind==='append'){
    const {id,from,text}=frame,key=sessionItemKey({id,turnId}),prior=this.rows.get(key)?.item;
    if(typeof text!=='string'||!id||from!==(prior?.text.length??0)||prior&&prior.role!=='assistant'||from+text.length>32768)return invalid();
    this.put({id,turnId,kind:'agentMessage',role:'assistant',timestamp:frame.timestamp??null,...prior,text:(prior?.text??'')+text},turnId);
   }else return invalid();
  }
  this.at=new Date().toISOString();this.cursor={epoch,seq};return true;
 }
 private put(item:SessionItem,turnId:string){
  if(!item.id||item.turnId!==turnId||typeof item.text!=='string'||item.activityItems||item.imageSources)return invalid();
  const key=sessionItemKey(item),existing=this.rows.get(key);
  this.retainedBytes+=(item.text.length-(existing?.item.text.length??0))*2;
  if(existing)existing.item=item;
  else this.rows.set(key,{item,retired:false});
  if(this.rows.size>200)this.dropRow(this.rows.keys().next().value!);
 }
 private superseded(base:SessionDetail,last:SessionTurn){
  // An idle journal may miss a later desktop turn. The history order, or
  // an unambiguously newer host timestamp, beats a replay of the old turn.
  const prior=base.items.findLastIndex(item=>item.turnId===this.turn?.id);
  if(prior!==-1&&prior<base.items.findLastIndex(item=>item.turnId===last.id))return true;
  if(!terminal(this.turn))return false;
  const latest=last.endedAt??last.completedAt??base.items.findLast(i=>i.turnId===last.id&&i.timestamp)?.timestamp;
  if(!latest||!this.rows.size)return false;
  const before=Date.parse(latest);
  for(const {item} of this.rows.values())if(!item.timestamp||!(Date.parse(item.timestamp)<before))return false;
  return true;
 }
 project(base:SessionDetail):SessionDetail{
  if(base.session.id!==this.id||base.session.provider!=='codex')return invalid();
  const last=base.latestTurn??base.session.latestTurn;
  if(!this.turn||base.session.archived||base.workspace?.source==='saved')return base;
  // A reset with only tool results or a lone end event is meaningful
  // only for a turn already identified by the history snapshot.
  if(this.needsConfirmation&&last?.id!==this.turn.id)return base;
  // The persisted terminal turn wins even if an old native delta is replayed.
  if(last?.id===this.turn.id)this.observedTurn=last.id;
  if((last&&last.id!==this.turn.id&&this.superseded(base,last))||
     (last?.id===this.turn.id&&terminal(last))||(last&&this.observedTurn&&last.id!==this.observedTurn)){
   this.clearRows();this.turn=undefined;return base;
  }
  const items=expandActivityItems(base.items);
  const positions=new Map(items.map((item,i)=>[sessionItemKey(item),i]));
  const turn=this.turn;
  // A locally echoed send can be assigned a different persisted item ID.
  // Match only its exact request in this turn, never by message text.
  const requests=new Map<string,number>();
  items.forEach((item,i)=>{
   if(item.turnId===turn.id&&item.role==='user'&&item.clientRequestId)requests.set(item.clientRequestId,i);
  });
  for(const [key,{item}] of this.rows){
   if(item.role!=='user'||!item.clientRequestId||positions.has(key))continue;
   const index=requests.get(item.clientRequestId);
   if(index!==undefined)positions.set(key,index);
  }
  // Steering and async questions can interrupt an answer without closing
  // its turn or persisting the partial answer. Only the unconfirmed suffix
  // of the native stream may extend history. Keep offsets for late deltas.
  let anchor:string|undefined;
  for(const key of this.rows.keys())if(positions.has(key))anchor=key;
  const boundary=items.findLast(i=>i.turnId===turn.id&&i.timestamp&&(i.role==='user'||i.asyncQuestions?.length));
  const boundaryTime=boundary?.timestamp?Date.parse(boundary.timestamp):NaN;
  for(const [key,row] of this.rows){
   const {item}=row;
   const index=positions.get(key),stored=index===undefined?undefined:items[index];
   if(key===anchor)anchor=undefined;
   if(!stored){
    const interrupted=item.role==='assistant'&&item.timestamp&&Date.parse(item.timestamp)<boundaryTime;
    if(anchor!==undefined||interrupted)row.retired=true;
   }
   // A delayed snapshot can omit the boundary again. Keep any real history
   // for this ID, but never resurrect its displaced preview.
   if(row.retired&&!item.readWarning)continue;
   if(stored?.role==='user')continue;
   if(stored?.turnStatus&&stored.turnStatus!=='inProgress'){this.dropRow(key);continue;}
   // Joining mid-item can yield a suffix with no native start offset. Never
   // replace a known prefix or guess overlap. The next full item/snapshot
   // supplies the missing boundary.
   if(stored?.role==='assistant'&&!item.readWarning&&!item.text.startsWith(stored.text))continue;
   if(stored?.activityStatus&&stored.activityStatus!=='inProgress'&&item.activityStatus==='inProgress')continue;
   const next={...stored,...item,timestamp:stored?.timestamp??item.timestamp,
    turnStatus:item.turnId===turn.id&&turn.status!=='unknown'?turn.status:stored?.turnStatus};
   if(stored?.assistantPhase&&!item.assistantPhase)next.assistantPhase=stored.assistantPhase;
   if(index===undefined){if(item.text)items.push(next);}else items[index]=next;
  }
  const latestTurn={...(last?.id===turn.id?last:{}),...turn};
  const tail=items.at(-1);
  const phase=tail?.turnId!==turn.id?'working':tail.role==='assistant'?'responding':tail.activityStatus==='inProgress'?'executing':'working';
  const result:SessionDetail={...base,items,latestTurn,observedAt:this.at,
   nativeActivity:terminal(turn)?null:{phase:this.phase??phase,threadId:this.id,turnId:turn.id,observedAt:this.at}};
  Object.defineProperty(result,preview,{value:base});return result;
 }
}
