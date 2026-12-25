import type {CodexAutoApprovalView} from '../shared/codex-interactions.js';
import type {CodexNotification} from './codex-bridge.js';
import type {CodexInteractions} from './codex-interactions.js';
const delay=30_000;
interface Options {
  interactions:Pick<CodexInteractions,'eligible'|'answer'>;
  bridge:{subscribeThread(id:string):Promise<void>;onEvent(listener:(event:CodexNotification)=>void):()=>void};
  onChange?:(threadId:string)=>void;
  now?:()=>number;
}
/** In-memory, single-thread opt-in. A disconnect/restart never replays approvals. */
export class CodexAutoApprovals {
  private active:{threadId:string;activity:number;seen:Map<string,number>;attempted:Set<string>;retired:Set<string>;completed:Set<string>}|null=null;
  private timer:ReturnType<typeof setTimeout>|null=null;
  private last=new Map<string,NonNullable<CodexAutoApprovalView['lastAction']>>();
  private unsubscribe:()=>void;
  private generation=0;
  private now:()=>number;
  constructor(private options:Options){
    this.now=options.now??Date.now;
    this.unsubscribe=options.bridge.onEvent(event=>{
      if(event.method==='butler/connectionClosed'||event.method==='butler/serverRequestsCleared'){this.disable();return;}
      if(event.method==='turn/completed'||event.method==='thread/closed'){
        const p=event.params as {threadId?:string;turn?:{id?:string};turnId?:string}|undefined;
        if(p?.threadId===this.active?.threadId){
          if(event.method==='thread/closed')this.disable();
          else if(this.active){
            const turnId=p?.turn?.id??p?.turnId;
            if(turnId)this.active.completed.add(turnId);
            for(const item of this.options.interactions.eligible(this.active.threadId))if(!item.turnId||!turnId||item.turnId===turnId)this.active.retired.add(item.requestId);
            // Bound completed history; live IDs remain retired independently.
            while(this.active.completed.size>256)this.active.completed.delete(this.active.completed.values().next().value!);
            this.schedule();this.options.onChange?.(this.active.threadId);
          }
        }return;
      }
      if(event.method.startsWith('butler/serverRequest')||event.method==='serverRequest/resolved')this.schedule();
    });
  }
  private clearTimer(){if(this.timer)clearTimeout(this.timer);this.timer=null;}
  private disable(){const previous=this.active;this.generation++;this.active=null;this.clearTimer();if(previous)this.options.onChange?.(previous.threadId);}
  close(){this.disable();this.unsubscribe();}
  async set(threadId:string,enabled:boolean):Promise<CodexAutoApprovalView>{
    const generation=++this.generation;
    if(!enabled){if(this.active?.threadId===threadId)this.disable();return this.view(threadId);}
    await this.options.bridge.subscribeThread(threadId);
    if(generation!==this.generation)return this.view(threadId);
    const previous=this.active?.threadId;
    this.clearTimer();this.active={threadId,activity:this.now(),seen:new Map(),attempted:new Set(),retired:new Set(),completed:new Set()};
    if(previous&&previous!==threadId)this.options.onChange?.(previous);
    this.schedule();this.options.onChange?.(threadId);return this.view(threadId);
  }
  activity(threadId:string):CodexAutoApprovalView{
    if(this.active?.threadId===threadId){this.active.activity=this.now();this.schedule();this.options.onChange?.(threadId);}
    return this.view(threadId);
  }
  view(threadId:string):CodexAutoApprovalView{
    const active=this.active?.threadId===threadId?this.active:null;
    const due=active?this.candidates(active).map(item=>Math.max(active.activity,active.seen.get(item.requestId)!)+delay):[];
    return {enabled:!!active,idleSeconds:30,observedAt:new Date(this.now()).toISOString(),nextAt:due.length?new Date(Math.min(...due)).toISOString():null,...this.last.has(threadId)?{lastAction:this.last.get(threadId)}:{}};
  }
  private candidates(active:NonNullable<CodexAutoApprovals['active']>){
    const items=this.options.interactions.eligible(active.threadId);
    const ids=new Set(items.map(item=>item.requestId));
    for(const id of active.seen.keys())if(!ids.has(id)){active.seen.delete(id);active.attempted.delete(id);active.retired.delete(id);}
    for(const item of items)if(!active.seen.has(item.requestId))active.seen.set(item.requestId,this.now());
    return items.filter(item=>!active.attempted.has(item.requestId)&&!active.retired.has(item.requestId)&&(!item.turnId||!active.completed.has(item.turnId)));
  }
  private schedule(){
    this.clearTimer();const active=this.active;if(!active)return;
    const due=this.candidates(active).map(item=>Math.max(active.activity,active.seen.get(item.requestId)!)+delay);
    if(!due.length)return;
    this.timer=setTimeout(()=>{this.timer=null;void this.run(active);},Math.max(0,Math.min(...due)-this.now()));this.timer.unref?.();
  }
  private async run(active:NonNullable<CodexAutoApprovals['active']>){
    if(active!==this.active)return;
    for(const item of this.candidates(active)){
      const due=Math.max(active.activity,active.seen.get(item.requestId)!)+delay;
      if(due>this.now())continue;
      const allowed=()=>active===this.active&&!active.retired.has(item.requestId)&&(!item.turnId||!active.completed.has(item.turnId))&&Math.max(active.activity,active.seen.get(item.requestId)??Infinity)+delay<=this.now();
      active.attempted.add(item.requestId);
      try{
        const result=await this.options.interactions.answer(active.threadId,{requestId:item.requestId,decision:item.decision},allowed);
        this.last.set(active.threadId,{at:new Date(this.now()).toISOString(),status:result.status,message:result.status==='resolved'?'30 秒未操作 UW，已同意一次授权。':'已提交一次同意，等待 Codex 确认；不会重复提交。'});
      }catch{
        // If user activity won the race before dispatch, allow a new full idle period.
        if(active===this.active&&!allowed())active.attempted.delete(item.requestId);
        else {this.last.set(active.threadId,{at:new Date(this.now()).toISOString(),status:'failed',message:'自动同意未确认，已暂停；请核对请求后手动处理。'});if(active===this.active)this.disable();}
      }
      while(this.last.size>20)this.last.delete(this.last.keys().next().value!);
      this.options.onChange?.(active.threadId);
      if(active!==this.active)break;
    }
    if(active===this.active)this.schedule();
  }
}
