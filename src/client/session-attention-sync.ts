import {sessionReadsSchema,type SessionRead} from '../shared/session-reads';
import type {SessionAttentionStore} from './session-attention';
type IO={read():Promise<unknown>;write(receipts:SessionRead[]):Promise<unknown>};
type SharedState={known:Map<string,number>;writing?:Promise<void>};
const shared=new WeakMap<SessionAttentionStore,SharedState>();
function state(store:SessionAttentionStore){let value=shared.get(store);if(!value){value={known:new Map()};shared.set(store,value);}return value;}
function merge(store:SessionAttentionStore,value:unknown,check:()=>void){
 const snapshot=sessionReadsSchema.parse(value);check();
 const known=state(store).known;
 // Record the host acknowledgement before notifying local subscribers.
 for(const receipt of snapshot.receipts)known.set(receipt.sessionId,Math.max(known.get(receipt.sessionId)??-1,receipt.ordinal));
 while(known.size>10000)known.delete(known.keys().next().value!);
 store.mergeShared(snapshot.receipts);
}
/** Flush explicit views independently of directory/history polling or page visibility. */
export function flushSessionAttention(store:SessionAttentionStore,io:Pick<IO,'write'>,check:()=>void=()=>{}):Promise<void>{
 const current=state(store);
 if(current.writing)return current.writing;
 const pending=()=>store.viewedReceipts().filter(r=>r.ordinal>(current.known.get(r.sessionId)??-1)).slice(0,100);
 if(!pending().length)return Promise.resolve();
 current.writing=Promise.resolve().then(async()=>{
  for(let batch=pending();batch.length;batch=pending()){
   check();merge(store,await io.write(batch),check);
   if(batch.some(r=>r.ordinal>(current.known.get(r.sessionId)??-1)))throw Error('Host did not acknowledge session reads');
  }
 }).finally(()=>{current.writing=undefined;});
 return current.writing;
}
export async function pullSessionAttention(store:SessionAttentionStore,io:Pick<IO,'read'>,check:()=>void=()=>{}){
 check();merge(store,await io.read(),check);
}
/** Monotonic explicit views can safely be retried after an interrupted connection. */
export async function syncSessionAttention(store:SessionAttentionStore,io:IO,check:()=>void=()=>{}){
 await flushSessionAttention(store,io,check);
 await pullSessionAttention(store,io,check);
 await flushSessionAttention(store,io,check);
}
