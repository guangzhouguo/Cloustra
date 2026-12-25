import type {AgentActivity} from '../../shared/agent-session.js';
import type {RpcEvent} from './rpc-client.js';

const obj=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
const text=(value:unknown)=>typeof value==='string'?value:'';
/** Bounded, per-turn projection of the public app-server stream. No raw reasoning/content fields. */
export class SessionObservations {
  private items=new Map<string,AgentActivity>();
  private bytes=0;
  constructor(private emit:(item:AgentActivity)=>void){}
  clear(){this.items.clear();this.bytes=0;}
  observe(event:RpcEvent,threadId:string,turnId:string){
    const p=obj(event.params),item=obj(p.item);
    if(p.threadId!==threadId||p.turnId!==turnId)return;
    const itemId=text(p.itemId)||text(item.id);
    if(!itemId||itemId.length>256)return;
    let kind:AgentActivity['kind'],value:string,append=false;
    if(event.method==='item/reasoning/summaryTextDelta'){kind='summary';value=text(p.delta);append=true;}
    else if(event.method==='item/agentMessage/delta'){kind='message';value=text(p.delta);append=true;}
    else if(event.method==='item/plan/delta'){kind='plan';value=text(p.delta);append=true;}
    else if(['item/started','item/completed'].includes(event.method)){
      if(item.type==='reasoning'){
        if(Array.isArray(item.summary))item.summary.slice(0,128).forEach((v,index)=>this.save(itemId+':summary:'+index,'summary',typeof v==='string'?v:text(obj(v).text),false,event.method==='item/completed',threadId,turnId));
        return;
      }
      else if(item.type==='agentMessage'||item.type==='plan'){kind=item.type==='plan'?'plan':'message';value=text(item.text);}
      else if(item.type==='mcpToolCall'){kind='tool';value=[text(item.tool),text(item.status)].filter(Boolean).join(' · ');}
      else return;
    }else return;
    const id=itemId+':'+kind+(kind==='summary'?':'+(Number.isSafeInteger(p.summaryIndex)?p.summaryIndex:0):'');
    const progress=kind==='message'&&event.method==='item/completed'&&item.phase==='commentary'
      &&value.startsWith('[进度摘要]')&&value.slice('[进度摘要]'.length).trim().length>0;
    this.save(id,kind,value,append,event.method==='item/completed',threadId,turnId,progress);
  }
  private save(id:string,kind:AgentActivity['kind'],value:string,append:boolean,complete:boolean,threadId:string,turnId:string,progress=false){
    if(!value)return;
    const key=threadId+':'+turnId+':'+id,old=this.items.get(key);if(!old&&this.items.size>=128)return;
    if(append&&old?.complete)return;
    const full=(append?old?.text??'':'')+value,next=full.slice(0,6000);
    const bytes=Buffer.byteLength(next)-Buffer.byteLength(old?.text??'');if(this.bytes+bytes>128000)return;
    const observation:AgentActivity={id,threadId,turnId,kind,text:next,at:old?.at??Date.now(),complete,...(progress?{summarySource:'agent-progress' as const}:{}),...(full.length>next.length||old?.truncated?{truncated:true}:{})};
    this.bytes+=bytes;this.items.set(key,observation);
    try{this.emit(observation);}catch{/* Observability cannot change execution outcomes. */}
  }
}
