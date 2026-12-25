import {needsNativeRunState,type AppWorkspaceSession,type NativeRunState} from '../shared/agent-workspace.js';
import type {CodexBridge} from './codex-platform.js';
import type {CodexQueueRead} from './codex-bridge.js';

type States=Map<string,NativeRunState>;
export const NATIVE_ACTIVITY_CACHE_MS=5000;

/** The directory only needs live thread status. Never load turns, queue bodies or resume a thread. */
export class CodexCatalogActivity {
 private cached?:{key:string;at:number;pending:boolean;notifying?:boolean;result:Promise<States>};
 constructor(private bridge:Pick<CodexBridge,'request'|'withVerifiedQueueReads'>,private now=Date.now,private onSettled?:(ids:Iterable<string>)=>void){}
 invalidate(){this.cached=undefined;}
 async inspect(sessions:AppWorkspaceSession[]):Promise<States>{
  const candidates=new Map<string,string>();
  for(const session of sessions){
   if(needsNativeRunState(session))candidates.set(session.nativeThreadId!,session.summary!.latestTurn!.id);
  }
  if(!candidates.size){this.cached=undefined;return new Map();}
  const key=JSON.stringify([...candidates].sort());
  if(this.cached?.key!==key||(!this.cached.pending&&this.now()-this.cached.at>=NATIVE_ACTIVITY_CACHE_MS)){
   const entry={key,at:this.now(),pending:true,result:this.read([...candidates.keys()])};
   this.cached=entry;
   void entry.result.then(()=>{entry.pending=false;entry.at=this.now();});
  }
  // A slow or unavailable host must not hold up the project and session list.
  let timer:ReturnType<typeof setTimeout>|undefined;
  const entry=this.cached;
  try{return await Promise.race([entry.result,new Promise<States>(resolve=>{timer=setTimeout(()=>{
     resolve(new Map());
     if(!entry.notifying){
       entry.notifying=true;void entry.result.then(states=>{if(this.cached===entry&&states.size)this.onSettled?.(states.keys());});
     }
   },250);})]);}
  finally{clearTimeout(timer);}
 }
 private async read(ids:string[]):Promise<States>{
  const inspect=async(read:CodexQueueRead)=>{
   const states:States=new Map();
   const inspectOne=async(id:string)=>{
    try{
     const result=await read<{thread?:{id:string;status?:{type:string}}}>('thread/read',{threadId:id,includeTurns:false});
     if(result.thread?.id!==id)return;
     const status=result.thread.status?.type;
     if(status==='active')states.set(id,'active');
     else if(status==='idle'||status==='notLoaded')states.set(id,'inactive');
    }catch{/* Unconfirmed rows remain unknown. */}
   };
   for(let i=0;i<ids.length;i+=4)await Promise.all(ids.slice(i,i+4).map(inspectOne));
   return states;
  };
  try{return this.bridge.withVerifiedQueueReads?await this.bridge.withVerifiedQueueReads(inspect):await inspect(this.bridge.request.bind(this.bridge));}
  catch{return new Map();}
 }
}
