import type {CodexBridgePort} from './codex-delivery.js';
import type {CodexQueueRead} from './codex-bridge.js';

export const STALE_NATIVE_RECEIPT_ERROR='原回合已不再运行，但未留下结束回执；请以原会话结果为准，不会自动重发。';
const terminal=(status:string)=>['completed','failed','interrupted'].includes(status);
type Head={id:string;status:string;completedAt:number};

async function threadIsInactive(read:CodexQueueRead,threadId:string):Promise<boolean>{
 const result=await read<{thread?:{id:string;status?:{type:string}}}>('thread/read',{threadId,includeTurns:false});
 if(result.thread?.id!==threadId)return false;
 if(result.thread.status?.type==='idle')return true;
 if(result.thread.status?.type!=='notLoaded')return false;
 // A fresh native process can report a finished thread as unloaded. Confirm
 // that no page of the same server's active thread list contains it.
 const seen=new Set<string>();
 let cursor:string|undefined;
 do{
  const page:{data?:unknown[];nextCursor?:string|null}=await read('thread/loaded/list',{limit:100,...(cursor?{cursor}:{})});
  if(!Array.isArray(page.data)||page.data.some(id=>typeof id!=='string'||id===threadId))return false;
  if(page.nextCursor===null)return true;
  if(typeof page.nextCursor!=='string'||!page.nextCursor||seen.has(page.nextCursor))return false;
  cursor=page.nextCursor;
  seen.add(cursor);
 }while(cursor);
 return false;
}

async function terminalHead(read:CodexQueueRead,threadId:string):Promise<Head|null>{
 const result=await read<{data?:Head[]}>('thread/turns/list',{threadId,sortDirection:'desc',limit:1,itemsView:'notLoaded'});
 const row=Array.isArray(result.data)&&result.data.length===1?result.data[0]:null;
 return row&&typeof row.id==='string'&&row.id.trim()&&terminal(row.status)&&Number.isFinite(row.completedAt)&&row.completedAt>0?row:null;
}
async function queueIsEmpty(read:CodexQueueRead,threadId:string):Promise<boolean>{
 const queue=await read<{data?:unknown[];nextCursor?:string|null}>('thread/queue/list',{threadId,limit:1});
 return Array.isArray(queue.data)&&queue.data.length===0&&queue.nextCursor===null;
}

/** Only a source-switch inventory uses this proof. A terminal head newer than
 * the journal's last observation, an empty queue and an inactive thread can
 * prove the queue has drained without identifying what happened to a message. */
export async function nativeQueueHasDrained(read:CodexQueueRead,threadId:string,observedAt:number):Promise<boolean>{
 if(!await threadIsInactive(read,threadId))return false;
 const first=await terminalHead(read,threadId);
 if(!first||first.completedAt*1000<=observedAt||first.completedAt*1000>Date.now()||!await queueIsEmpty(read,threadId))return false;
 const last=await terminalHead(read,threadId);
 return !!last&&last.id===first.id&&last.status===first.status&&last.completedAt===first.completedAt
  &&await queueIsEmpty(read,threadId)&&await threadIsInactive(read,threadId);
}

/** A stale persisted inProgress row is not evidence that work is still running.
 * Require a newer terminal head, an empty native queue, and repeated live reads.
 * This observes lifecycle metadata only; it never resumes or changes the thread.
 */
export async function nativeTurnWasSuperseded(bridge:CodexBridgePort,threadId:string,turnId:string,latest?:{id:string;status:string}|null):Promise<boolean>{
 if(!latest?.id||latest.id===turnId||!terminal(latest.status))return false;
 const read:CodexQueueRead=bridge.request.bind(bridge);
 if(!await threadIsInactive(read,threadId))return false;
 const first=await terminalHead(read,threadId);
 if(!first||first.id!==latest.id||first.status!==latest.status||!await queueIsEmpty(read,threadId))return false;
 if(!await threadIsInactive(read,threadId))return false;
 const last=await terminalHead(read,threadId);return !!last&&last.id===first.id&&last.status===first.status&&last.completedAt===first.completedAt;
}


/** Native GUI activity has no App delivery receipt. Read its live state only
 * while preparing a source change. A single busy or unverifiable thread
 * suffices to defer preparation. */
export async function loadedNativeWork(read:CodexQueueRead):Promise<0|1>{
 const seen=new Set<string>();let cursor:string|undefined;
 try{
  do{
   const page:{data?:unknown[];nextCursor?:string|null}=await read('thread/loaded/list',{limit:100,...cursor?{cursor}:{}});
   if(!Array.isArray(page.data))return 1;
   for(const id of page.data){
    if(typeof id!=='string'||!id||!await threadIsInactive(read,id))return 1;
    const head=await read<{data?:Array<{status:string}>}>('thread/turns/list',{threadId:id,limit:1,sortDirection:'desc',itemsView:'notLoaded'});
    if(!Array.isArray(head.data)||!head.data.every(t=>terminal(t.status))||!await queueIsEmpty(read,id))return 1;
   }
   if(page.nextCursor===null)return 0;
   if(typeof page.nextCursor!=='string'||!page.nextCursor||seen.has(page.nextCursor)||seen.size>=100)return 1;
   cursor=page.nextCursor;seen.add(cursor);
  }while(cursor);
 }catch{/* The original connection may have changed during the read. */}
 return 1;
}
