import {chromeMediaReadSchema,chromeMediaWriteSchema} from '../../shared/remote/chrome-media';
import type {DailyMediaItem,DailyMediaStart} from '../../shared/daily-chrome-media';
import type {DailyMediaChannel} from './media';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Scope and write sequence are supplied by the authenticated browser session.
// The renderer can only address media which this document's host actually listed.
export function serveInlineMedia(port:MessagePort,channel:DailyMediaChannel,report:(message:string)=>void){
  const pending=new Map<string,AbortController>(),streams=new Map<string,string>();
  let listed=new Set<string>(),closed=false;
  port.onmessage=async({data})=>{
    if(!data||closed)return;
    if(data.type==='notice'){if(typeof data.text==='string')report(data.text.slice(0,240));return;}
    const id=data.id;
    if(typeof id!=='string'||!uuid.test(id))return;
    if(data.type==='cancel'){pending.get(id)?.abort();return;}
    if(data.type!=='request'||pending.has(id)||pending.size>=16)return;
    const abort=new AbortController();pending.set(id,abort);
    try{
      let result:unknown;
      if(data.write===true){
        const command=chromeMediaWriteSchema.shape.command.parse(data.command);
        if(command.kind==='list'||command.kind==='read'||!listed.has(command.id))throw Error('视频已切换。');
        result=await channel.write(command,command.kind==='start'?command.requestId:id,abort.signal);
        if(command.kind==='start'){
          const streamId=(result as DailyMediaStart).streamId;
          if(closed)void channel.write({kind:'stop',id:command.id,streamId},crypto.randomUUID()).catch(()=>{});
          else streams.set(command.id,streamId);
        }else if(command.kind==='stop')streams.delete(command.id);
      }else{
        const command=chromeMediaReadSchema.shape.command.parse(data.command);
        if(command.kind!=='list'&&command.kind!=='asset'&&command.kind!=='read')throw Error('无效的视频读取。');
        if(command.kind!=='list'&&!listed.has(command.id))throw Error('视频已切换。');
        result=await channel.read(command,abort.signal);
        if(command.kind==='list')listed=new Set((result as DailyMediaItem[]).map(item=>item.id));
      }
      if(!closed&&!abort.signal.aborted)port.postMessage({id,result});
    }catch(reason){
      if(!closed&&!abort.signal.aborted)port.postMessage({id,error:reason instanceof Error?reason.message:'播放连接中断。'});
    }finally{pending.delete(id);}
  };
  port.start();
  return ()=>{
    closed=true;
    for(const abort of pending.values())abort.abort();
    for(const [id,streamId] of streams)void channel.write({kind:'stop',id,streamId},crypto.randomUUID()).catch(()=>{});
    port.close();
  };
}

// A quick return to the same document must wait for its outgoing pause before
// the next player writes. No media content or login information is retained.
const leaving=new Map<string,Promise<void>>();
export function websiteMediaChannel(raw:DailyMediaChannel,key:string){
  let tail:Promise<unknown>=leaving.get(key)??Promise.resolve();
  const channel:DailyMediaChannel={
    read:async(command,signal)=>{await tail.catch(()=>{});signal.throwIfAborted();return raw.read(command,signal);},
    write:(command,id,signal)=>{
      const next=tail.catch(()=>{}).then(()=>{signal?.throwIfAborted();return raw.write(command,id,signal);});
      tail=next;return next;
    },
  };
  let stopped:Promise<void>|undefined;
  function pause(){
    if(stopped)return stopped;
    const work=(async()=>{
      const signal=AbortSignal.timeout(5000),items=await channel.read({kind:'list'},signal) as DailyMediaItem[];
      for(const item of items.filter(row=>!row.paused)){
        await channel.write({kind:'control',id:item.id,seq:(item.lastSeq??0)+1,action:{kind:'pause'}},crypto.randomUUID(),signal).catch(()=>{});
      }
    })().catch(()=>{});
    stopped=work;leaving.set(key,work);
    void work.finally(()=>{if(leaving.get(key)===work)leaving.delete(key);});
    return work;
  }
  return {channel,pause};
}
