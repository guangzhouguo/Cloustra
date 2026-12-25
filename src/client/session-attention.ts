import {sessionReadsSchema,type SessionRead} from '../shared/session-reads';
import { computerStorageKey } from './computer-scope';
import type {SessionActivity} from './server-session-activity';
import type {SessionDetail,SessionSummary,SessionTurn} from '../shared/types';

export type AttentionSession=SessionSummary&{attentionLegacyId?:string};
export type SessionIndicator=SessionActivity|'unread';
type StoragePort=Pick<Storage,'getItem'|'setItem'>;
type Receipt={turnId:string|null;ordinal:number};
const KEY='butler:codex-session-attention:v1';
const CHANGE='butler-session-attention-change';
export function subscribeSessionAttention(listener:()=>void){
 const changed=(event:StorageEvent)=>{if(event.key===null||event.key===computerStorageKey(KEY))listener();};
 window.addEventListener('storage',changed);window.addEventListener(CHANGE,listener);
 return()=>{window.removeEventListener('storage',changed);window.removeEventListener(CHANGE,listener);};
}
const LIMIT=10000;
function local():StoragePort|undefined{try{return typeof window==='undefined'?undefined:window.localStorage;}catch{return;}}
const ordinal=(turn:SessionTurn|null|undefined):number|undefined=>Number.isSafeInteger(turn?.ordinal)&&turn!.ordinal!>=0?turn!.ordinal:undefined;

/** Local cache plus explicit views shared through the host; native history is never modified. */
export class SessionAttentionStore{
  private readonly storageKey=computerStorageKey(KEY);
  private since:number|null=null;
  private receipts=new Map<string,Receipt>();
  private completed=new Map<string,Receipt>();
  private viewed=new Map<string,Receipt>();
  private key(thread:SessionSummary){return `${thread.provider}:${thread.id}`;}
  constructor(private storage:StoragePort|undefined=local()){this.refresh();}
  /** Merge other same-origin windows monotonically; a stale frame must never restore unread state. */
  refresh():boolean{
    let changed=false;
    try{
      const text=this.storage?.getItem(this.storageKey);if(!text||text.length>2_000_000)return false;
      const value=JSON.parse(text);
      if(value?.version!==1||!Array.isArray(value.receipts))return false;
      if(typeof value.since==='number'&&Number.isFinite(value.since)&&(this.since===null||value.since<this.since)){this.since=value.since;changed=true;}
      for(const [map,entries] of [[this.receipts,value.receipts],[this.viewed,Array.isArray(value.viewed)?value.viewed:[]],[this.completed,Array.isArray(value.completed)?value.completed:[]]] as const)for(const entry of entries.slice(-LIMIT)){
        if(!Array.isArray(entry)||entry.length!==2)continue;
        const [id,receipt]=entry;
        if(typeof id!=='string'||!id||id.length>220||!receipt||!Number.isSafeInteger(receipt.ordinal)||receipt.ordinal< -1)continue;
        if(receipt.turnId!==null&&(typeof receipt.turnId!=='string'||receipt.turnId.length>200))continue;
        const before=map.get(id);
        if(!before||receipt.ordinal>before.ordinal){map.set(id,{turnId:receipt.turnId,ordinal:receipt.ordinal});changed=true;}
      }
    }catch{/* Storage restrictions must not prevent in-memory task indicators. */}
    return changed;
  }
  observe(threads:AttentionSession[],observedAt:string):boolean{
    const refreshed=this.refresh();
    const stamp=Date.parse(observedAt);if(!Number.isFinite(stamp))return false;
    const first=this.since===null;let changed=first;
    if(first)this.since=stamp;
    for(const thread of threads){
      const key=this.key(thread);
      for(const alias of [thread.id,thread.attentionLegacyId]){
        const legacy=alias?this.receipts.get(alias):undefined,current=this.receipts.get(key);
        if(legacy&&(!current||legacy.ordinal>current.ordinal)){this.receipts.set(key,legacy);changed=true;}
      }
      const turn=thread.latestTurn,index=ordinal(turn);
      if(!turn||index===undefined||turn.status==='unknown')continue;
      if(turn.status==='completed'&&index>(this.completed.get(key)?.ordinal??-1)){
        this.completed.set(key,{turnId:turn.id,ordinal:index});changed=true;
      }
      if(this.receipts.has(key))continue;
      const completed=Date.parse(turn.completedAt??'');
      const historical=turn.status==='completed'&&(first||!Number.isFinite(completed)||completed<this.since!);
      this.receipts.set(this.key(thread),historical?{turnId:turn.id,ordinal:index}:{turnId:null,ordinal:-1});changed=true;
    }
    if(changed)this.save();return changed||refreshed;
  }
  lastCompletion(thread:SessionSummary):SessionTurn|undefined{
    const seen=this.completed.get(this.key(thread));
    return seen?.turnId?{id:seen.turnId,ordinal:seen.ordinal,status:'completed'}:undefined;
  }
  hasUnread(thread:SessionSummary):boolean{
    const key=this.key(thread),receipt=this.receipts.get(key),last=this.completed.get(key);
    const turn=thread.latestTurn;
    const latest=turn?.status==='completed'?ordinal(turn):undefined;
    return !!receipt&&Math.max(last?.ordinal??-1,latest??-1)>receipt.ordinal;
  }
  indicator(thread:SessionSummary):SessionIndicator|undefined{
    const turn=thread.latestTurn;
    if(turn?.status==='inProgress')return 'running';
    const index=ordinal(turn),receipt=this.receipts.get(this.key(thread));
    if(turn?.status==='completed'&&index!==undefined&&receipt&&receipt.turnId!==turn.id&&index>receipt.ordinal)return 'unread';
    return;
  }
  markViewed(detail:Pick<SessionDetail,'session'|'coverage'|'latestTurn'>|null,visible:boolean):boolean{
    this.refresh();
    const turn=detail?.latestTurn,index=ordinal(turn);
    if(!visible||!detail||detail.coverage==='unknown'||turn?.status!=='completed'||index===undefined)return false;
    const key=this.key(detail.session),before=this.receipts.get(key),viewed=this.viewed.get(key);
    if(viewed&&viewed.ordinal>=index)return false;
    this.viewed.set(key,{turnId:turn.id,ordinal:index});
    if(!before||before.ordinal<index)this.receipts.set(key,{turnId:turn.id,ordinal:index});
    this.save();return true;
  }
  viewedReceipts():SessionRead[]{
    this.refresh();return [...this.viewed].flatMap(([sessionId,r])=>r.turnId===null?[]:[{sessionId,turnId:r.turnId,ordinal:r.ordinal}]);
  }
  mergeShared(value:SessionRead[]):boolean{
    const parsed=sessionReadsSchema.parse({receipts:value});this.refresh();let changed=false;
    for(const r of parsed.receipts){const before=this.receipts.get(r.sessionId);if(!before||before.ordinal<r.ordinal){this.receipts.set(r.sessionId,{turnId:r.turnId,ordinal:r.ordinal});changed=true;}}
    if(changed)this.save();return changed;
  }
  private save():void{
    this.refresh();
    while(this.receipts.size>LIMIT)this.receipts.delete(this.receipts.keys().next().value!);
    while(this.completed.size>LIMIT)this.completed.delete(this.completed.keys().next().value!);
    while(this.viewed.size>LIMIT)this.viewed.delete(this.viewed.keys().next().value!);
    try{this.storage?.setItem(this.storageKey,JSON.stringify({version:1,since:this.since,receipts:[...this.receipts],viewed:[...this.viewed],completed:[...this.completed]}));}catch{/* Keep current state when local storage is full or blocked. */}
    if(typeof window!=='undefined')window.dispatchEvent(new Event(CHANGE));
  }
}
