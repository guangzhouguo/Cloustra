import {computerBasePath,getAccountScope} from './computer-scope';
import {directIdSchema} from '../shared/direct-protocol';
import type {CodexDelivery} from '../shared/codex-sync';
export type MessageOwner='cloud'|'host';
type StoragePort=Pick<Storage,'getItem'|'setItem'>;
interface Route {threadId:string;requestId:string;owner:MessageOwner}
const validRoute=(r:unknown):r is Route=>!!r&&typeof r==='object'&&Object.keys(r).length===3&&'threadId'in r&&'requestId'in r&&'owner'in r&&directIdSchema.safeParse(r.threadId).success&&directIdSchema.safeParse(r.requestId).success&&(r.owner==='cloud'||r.owner==='host');
export {IndexedDbRoutingJournal,type RoutingJournal} from './routing-journal';
import {IndexedDbRoutingJournal,type RoutingJournal} from './routing-journal';
const storageError=()=>Error('浏览器事务存储不可用，暂不能安全发送。请允许网站存储并使用支持 IndexedDB 的浏览器后重试，草稿已保留。');
const routeKey=(route:Route)=>route.threadId+':'+route.requestId;
const mergeRoutes=(a:Route[],b:Route[])=>[...new Map([...a,...b].map(route=>[routeKey(route),route])).values()];
interface JournalState {pending:Route[];settled:Route[]}
/** One transactional journal is authoritative; localStorage is read only for
 * one-time migration of the unreleased pending/settled metadata format. */
export class MessageRoutes {
  private pending:Route[]=[];
  private settled:Route[]=[];
  private memoryOnly=new Map<string,Route>();
  private readonly key:string;
  constructor(scope:string,private readonly legacyStorage?:StoragePort,private readonly journal:RoutingJournal=new IndexedDbRoutingJournal()){this.key=`butler:message-routes-v1:${scope}`;}
  private parse(value:unknown):JournalState {
    if(Array.isArray(value))value={pending:value,settled:[]};
    if(!value||typeof value!=='object'||Object.keys(value).length!==2||!('pending'in value)||!('settled'in value)||!Array.isArray(value.pending)||!Array.isArray(value.settled)||!value.pending.every(validRoute)||!value.settled.every(validRoute))throw storageError();
    return {pending:value.pending,settled:value.settled.slice(-256)};
  }
  private initial(current:unknown):JournalState {
    if(current!==undefined)return this.parse(current);
    if(!this.legacyStorage)throw storageError();
    const legacy=this.legacyStorage.getItem(this.key);
    return legacy===null?{pending:[],settled:[]}:this.parse(JSON.parse(legacy));
  }
  private apply(state:JournalState){
    const durableKeys=new Set([...state.pending,...state.settled].map(routeKey));
    for(const key of durableKeys)this.memoryOnly.delete(key);
    this.pending=mergeRoutes(state.pending,[...this.memoryOnly.values()]);this.settled=state.settled;
  }
  async refresh():Promise<void>{
    try{this.apply(this.initial(await this.journal.read(this.key)));}catch{/* Known in-memory owners remain available for read-only reconciliation. */}
  }
  private lookup(threadId:string,requestId:string){return [...this.pending,...this.settled].find(r=>r.threadId===threadId&&r.requestId===requestId)?.owner;}
  owner(threadId:string,requestId:string){return this.lookup(threadId,requestId);}
  ids(threadId:string,owner?:MessageOwner){return this.pending.filter(r=>r.threadId===threadId&&(!owner||r.owner===owner)).map(r=>r.requestId);}
  private async mutate<T>(change:(state:JournalState)=>T):Promise<T>{
    const committed=await this.journal.transact(this.key,current=>{
      const state=this.initial(current),known=new Set([...state.pending,...state.settled].map(routeKey));
      state.pending=mergeRoutes(state.pending,[...this.memoryOnly.values()].filter(route=>!known.has(routeKey(route))));
      return {value:state,result:change(state)};
    });
    this.apply(this.parse(committed.value));return committed.result;
  }
  async claim(threadId:string,requestId:string,owner:MessageOwner):Promise<boolean>{
    directIdSchema.parse(threadId);directIdSchema.parse(requestId);
    try{return await this.mutate(state=>{
      if([...state.pending,...state.settled].some(route=>route.threadId===threadId&&route.requestId===requestId))return false;
      if(state.pending.length>=2000)throw Error('待核对发送记录过多，请先核对原会话。');
      state.pending.push({threadId,requestId,owner});return true;
    });}catch(error){
      // A known owner may still be reconciled during storage denial, never resent.
      if(this.lookup(threadId,requestId))return false;
      throw error instanceof Error&&error.message.includes('待核对')?error:storageError();
    }
  }
  async adopt(threadId:string,requestId:string,owner:MessageOwner):Promise<void>{
    directIdSchema.parse(threadId);directIdSchema.parse(requestId);
    try{await this.mutate(state=>{if(![...state.pending,...state.settled].some(route=>route.threadId===threadId&&route.requestId===requestId))state.pending.push({threadId,requestId,owner});});}
    catch{if(!this.lookup(threadId,requestId)){const route={threadId,requestId,owner};this.memoryOnly.set(routeKey(route),route);this.pending.push(route);}}
  }
  async reconcile(receipts:readonly Pick<CodexDelivery,'threadId'|'requestId'|'status'>[]):Promise<void>{
    try{await this.mutate(state=>{
      for(const receipt of receipts){
        if(!['completed','failed','interrupted','cancelled'].includes(receipt.status))continue;
        const index=state.pending.findIndex(route=>route.threadId===receipt.threadId&&route.requestId===receipt.requestId);if(index<0)continue;
        state.settled.push(...state.pending.splice(index,1));state.settled=state.settled.slice(-256);
      }
    });}catch{/* Failed transaction cannot erase durable unknown ownership. */}
  }
}
/** One bounded rotating batch per existing scheduler pass; pending owners share the same queue. */
export class ReceiptBatches {
  private queues=new Map<string,string[]>();
  next(threadId:string,pendingIds:readonly string[],cloudIds:readonly string[]):string[]{
    const current=new Set([...pendingIds,...cloudIds]);
    const queue=(this.queues.get(threadId)??[]).filter(id=>current.has(id));
    const queued=new Set(queue);
    for(const id of current)if(!queued.has(id)){queue.push(id);queued.add(id);}
    const batch=queue.splice(0,200);queue.push(...batch);
    this.queues.delete(threadId);this.queues.set(threadId,queue);
    // Session navigation cannot retain unbounded old queue snapshots.
    if(this.queues.size>32)this.queues.delete(this.queues.keys().next().value!);
    return batch;
  }
}
const scopes=new Map<string,MessageRoutes>();
export function directBrowserScope():string {return typeof window==='undefined'||!window.location?'server':window.location.origin+computerBasePath()+(getAccountScope()?'#account='+getAccountScope():'');}
export function getMessageRoutes():MessageRoutes {
  const scope=directBrowserScope();let routes=scopes.get(scope);
  if(!routes){
    // Resolve browser storage at each operation so permission recovery does not require reload.
    const storage:StoragePort={getItem:key=>window.localStorage.getItem(key),setItem:(key,value)=>window.localStorage.setItem(key,value)};
    routes=new MessageRoutes(scope,storage);scopes.set(scope,routes);
  }
  return routes;
}
