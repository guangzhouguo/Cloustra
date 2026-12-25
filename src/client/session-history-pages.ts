import type {SessionDetail,SessionHistoryPage,SessionItem} from '../shared/types';
import {expandActivityItems} from '../shared/conversation';
import {sessionItemKey} from '../shared/session-sync';
import {nativeBase} from './native-body';
import {reuseSyncValue} from './session-sync';

interface Segment {items:SessionItem[];before:string|null;hasMore:boolean}
type TurnFields=Pick<SessionItem,'turnStatus'|'turnStartedAt'|'turnCompletedAt'|'turnDurationMs'>;
function invalid():never {throw new Error('历史分页记录不完整，请重试。');}
function rows(items:SessionItem[]):SessionItem[] {
  if(!Array.isArray(items))invalid();
  const result=expandActivityItems(items),seen=new Set<string>();
  for(const item of result){
    if(!item||typeof item.id!=='string'||!item.id||typeof item.text!=='string'||(item.turnId!==undefined&&typeof item.turnId!=='string'))invalid();
    const key=sessionItemKey(item);if(seen.has(key))invalid();seen.add(key);
  }
  return result;
}
function boundary(before:string|null,hasMore:boolean):void {
  if(typeof hasMore!=='boolean'||(hasMore?(typeof before!=='string'||!before||before.length>8192):before!==null))invalid();
}
function overlaps(a:SessionItem[],b:SessionItem[]):boolean {
  const keys=new Set(a.map(sessionItemKey));return b.some(item=>keys.has(sessionItemKey(item)));
}
function merge(older:SessionItem[],newer:SessionItem[]):SessionItem[] {
  const before=new Map(older.map(item=>[sessionItemKey(item),item]));
  const after=new Set(newer.map(sessionItemKey));
  return [...older.filter(item=>!after.has(sessionItemKey(item))),...newer.map(item=>reuseSyncValue(before.get(sessionItemKey(item)),item)!)];
}

/** Newest segment first. Non-overlapping live windows each retain their own
 * backward boundary, so loading pages can bridge arbitrarily long poll gaps. */
export class SessionHistoryPages {
  private segments:Segment[]=[];
  private loadedPages=0;
  // Only automatic recovery is bounded. Manual paging keeps the original cursor.
  get canAutoLoad():boolean {return this.loadedPages<2;}
  private turns=new Map<string,{fields:TurnFields;at:number}>();
  recent(detail:SessionDetail):void {
    const metadata=detail.historyPage!;boundary(metadata.before,metadata.hasMore);
    const latest={items:rows(detail.items),...metadata},head=this.segments[0];
    if(!metadata.hasMore)this.segments=[latest];
    else if(head&&overlaps(head.items,latest.items))head.items=merge(head.items,latest.items);
    else this.segments.unshift(latest);
    this.join();
    this.reconcileTurns(latest.items,detail.observedAt);
  }
  get before():string|null {return this.segments.find(segment=>segment.hasMore)?.before??null;}
  get hasGaps():boolean {return this.segments.length>1;}
  older(threadId:string,before:string,page:SessionHistoryPage):void {
    if(!page||page.threadId!==threadId||typeof page.observedAt!=='string')invalid();
    boundary(page.nextCursor,page.hasMore);
    const items=rows(page.items);
    if(page.nextCursor===before||page.hasMore&&!items.length)invalid();
    const segment=this.segments.find(segment=>segment.before===before&&segment.hasMore);
    if(!segment)throw new DOMException('History boundary superseded','AbortError');
    segment.items=merge(items,segment.items);segment.before=page.nextCursor;segment.hasMore=page.hasMore;
    this.join();
    this.loadedPages++;
    this.reconcileTurns(items,page.observedAt);
  }
  detail(live:SessionDetail):SessionDetail {
    const before=this.before;
    const retained=[...this.segments].reverse().flatMap(segment=>segment.items);
    const base=nativeBase(live);
    if(base){
      // A replay may include a row that has already paged out of the recent
      // window. Its original position and full stored text take precedence.
      const recent=new Set(expandActivityItems(base.items).map(sessionItemKey));
      const positions=new Map(retained.map((item,index)=>[sessionItemKey(item),index]));
      for(const item of live.items){
        const key=sessionItemKey(item),index=positions.get(key);
        if(index===undefined)retained.push(item);
        else if(recent.has(key)||item.readWarning)retained[index]=reuseSyncValue(retained[index],item)!;
      }
    }
    return {...live,items:retained,historyPage:{before,hasMore:before!==null}};
  }
  /** Turn metadata is authoritative for every retained record of that turn,
   * even when only its newest records remain inside the live window. */
  private reconcileTurns(items:SessionItem[],observedAt:string):void {
    const at=Date.parse(observedAt);
    for(const item of items){
      if(!item.turnId||!item.turnStatus)continue;
      const previous=this.turns.get(item.turnId);
      if(previous&&at<previous.at)continue;
      // Tied/missing timestamps are not evidence that a terminal turn resumed.
      if(previous&&!(at>previous.at)&&previous.fields.turnStatus!=='inProgress'&&item.turnStatus==='inProgress')continue;
      const {turnStatus,turnStartedAt,turnCompletedAt,turnDurationMs}=item;
      const fields={turnStatus,...(turnStartedAt!==undefined?{turnStartedAt}:{}),...(turnCompletedAt!==undefined?{turnCompletedAt}:{}),...(turnDurationMs!==undefined?{turnDurationMs}:{})};
      this.turns.set(item.turnId,{fields,at});
    }
    for(const segment of this.segments)segment.items=segment.items.map(item=>{
      const turn=item.turnId?this.turns.get(item.turnId):undefined;if(!turn)return item;
      const {turnStatus:_status,turnStartedAt:_started,turnCompletedAt:_completed,turnDurationMs:_duration,...rest}=item;
      return reuseSyncValue(item,{...rest,...turn.fields});
    });
  }
  private join():void {
    for(let index=0;index<this.segments.length-1;){
      const newer=this.segments[index],older=this.segments[index+1];
      if(!overlaps(newer.items,older.items)){index++;continue;}
      const includesOldest=newer.items.some(item=>sessionItemKey(item)===sessionItemKey(older.items[0]));
      newer.items=merge(older.items,newer.items);
      if(!includesOldest){newer.before=older.before;newer.hasMore=older.hasMore;}
      this.segments.splice(index+1,1);
    }
  }
}
