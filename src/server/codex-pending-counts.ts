import type {CodexControlsPort} from './codex-control-routes.js';
import type {CodexInteractionView} from '../shared/codex-interactions.js';
import type {SessionSummary} from '../shared/types.js';
import type {CodexSidebar} from '../shared/codex-sidebar.js';
import {pendingCodexInteractions} from '../shared/codex-interactions.js';
type CatalogThread=Pick<SessionSummary,'id'>&Partial<Pick<SessionSummary,'updatedAt'|'latestTurn'|'state'>>;
type Observation={count?:number;at:number;revision?:string};
const catalogBatchSize=4;
function revision(thread:CatalogThread){
 const turn=thread.latestTurn;
 return JSON.stringify([thread.updatedAt,thread.state,turn?.id,turn?.status]);
}
function terminal(thread:CatalogThread){
 const state=thread.latestTurn?.status??thread.state;
 return state==='completed'||state==='interrupted'||state==='failed';
}
/** One host cache for both catalogs. Never hold up navigation on native RPC. */
export class CodexPendingCounts {
  private values=new Map<string,Observation>();
  private flights=new Map<string,Promise<void>>();
  private queue: Array<()=>void>=[];
  private cold=new Map<string,CatalogThread>();
  private filling=false;
  private active=0;
  private nextCatalogBatch=0;
  constructor(private controls?:Pick<CodexControlsPort,'list'>,private now=Date.now,private onCountChanged?:(id:string)=>void){}
  observe(view:CodexInteractionView){
    if(view.warning||view.source)return;
    const id=view.threadId,count=pendingCodexInteractions(view).length,previous=this.values.get(id);
    this.values.set(id,{...previous,at:this.now(),count});
    if(count!==(previous?.count??0))this.onCountChanged?.(id);
  }
  private invalidated=new Set<string>();
  async refreshChanged(id:string){
    if(this.invalidated.has(id))return;
    this.invalidated.add(id);
    await this.flights.get(id);
    this.invalidated.delete(id);
    const value=this.values.get(id);if(value)value.at=-Infinity;
    await this.refresh([id]);
  }
  get(id:string):number|undefined{return this.values.get(id)?.count;}
  async refresh(ids:readonly string[],revisions?:ReadonlyMap<string,string>):Promise<void>{
    if(!this.controls)return;
    const flights=[...new Set(ids)].map(id=>{
      const existing=this.flights.get(id);if(existing)return existing;
      const before=this.values.get(id);if(before&&this.now()-before.at<5000)return;
      const flight=new Promise<void>(resolve=>{
        this.queue.push(()=>{this.active++;void(async()=>{
          try{
            const view=await this.controls!.list(id,undefined,'background');
            if(view.threadId===id)this.observe(view);
          }catch{/* Preserve the last complete count while reconnecting. */}
          this.values.set(id,{...this.values.get(id),at:this.now(),revision:revisions?.get(id)??this.values.get(id)?.revision});
          this.flights.delete(id);this.active--;resolve();this.drain();
        })();});
      });
      this.flights.set(id,flight);return flight;
    });
    this.drain();await Promise.all(flights);
  }
  private drain(){while(this.active<2&&this.queue.length)this.queue.shift()!();}
  // Finish the initial badge snapshot in small batches even when the client stays idle.
  private async fillColdCounts(){
    if(this.filling||!this.controls)return;
    this.filling=true;
    try{
      while(this.cold.size){
        await new Promise<void>(resolve=>setTimeout(resolve,1000).unref());
        const batch:CatalogThread[]=[];
        for(const [id,thread] of this.cold){
          this.cold.delete(id);
          if(!this.values.has(id)&&!this.flights.has(id))batch.push(thread);
          if(batch.length===catalogBatchSize)break;
        }
        await this.refresh(batch.map(t=>t.id),new Map(batch.map(t=>[t.id,revision(t)])));
      }
    }finally{this.filling=false;}
  }
  refreshCatalog(threads:readonly CatalogThread[]){
    for(const thread of threads)if(this.controls&&!this.values.has(thread.id)&&!this.flights.has(thread.id))this.cold.set(thread.id,thread);
    if(this.cold.size)void this.fillColdCounts();
    const capacity=catalogBatchSize-this.flights.size;
    if(capacity<=0||!this.controls)return;
    const now=this.now();
    if(now<this.nextCatalogBatch)return;
    const candidates=[...new Map(threads.map(thread=>[thread.id,thread])).values()].filter(thread=>{
      if(this.flights.has(thread.id))return false;
      const last=this.values.get(thread.id);
      if(!last)return true;
      // Even a completed turn can contain an unanswered question. Read its
      // history on changes, and periodically catch edits made on another device.
      const unchangedIdle=last.count===0&&terminal(thread)&&last.revision===revision(thread);
      return now-last.at>=(unchangedIdle?60000:5000);
    }).sort((a,b)=>(this.values.get(a.id)?.at??-1)-(this.values.get(b.id)?.at??-1)||Number(terminal(a))-Number(terminal(b)));
    const batch=candidates.slice(0,capacity);
    if(!batch.length)return;
    for(const thread of batch)this.cold.delete(thread.id);
    this.nextCatalogBatch=now+1000;
    void this.refresh(batch.map(t=>t.id),new Map(batch.map(t=>[t.id,revision(t)])));
  }
  summaries(threads:SessionSummary[]):SessionSummary[]{
    this.refreshCatalog(threads.filter(t=>t.provider==='codex'&&!t.archived));
    return this.withCounts(threads);
  }
  private withCounts(threads:SessionSummary[]):SessionSummary[]{
    return threads.map(thread=>{
      const count=thread.provider==='codex'&&!thread.archived?this.get(thread.id):undefined;
      return count===undefined?thread:{...thread,pendingInteractionCount:count};
    });
  }
  sidebar(sidebar:CodexSidebar):CodexSidebar{
    const threads=sidebar.sections.flatMap(section=>[...section.threads,...section.projects.flatMap(project=>project.threads)]);
    this.refreshCatalog(threads.filter(t=>t.provider==='codex'&&!t.archived));
    return {...sidebar,sections:sidebar.sections.map(section=>({...section,threads:this.withCounts(section.threads),projects:section.projects.map(project=>({...project,threads:this.withCounts(project.threads)}))}))};
  }
}
