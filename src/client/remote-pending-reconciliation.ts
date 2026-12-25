import {captureAccessCheck,getAccessSignal} from './api';
import {isPostingAnswer,lookupRemoteMutation,pendingRemoteMutations} from './remote-transport';
import {remoteReceiptOwner} from '../shared/remote/registry';
/** Read original-owner receipts only. No write replay, inferred delivery,
 * retirement of unknown approvals, or migration based on operation names. */
export async function refreshPendingRemoteOperations(owner:'cloud'|'direct',options:{nextLookup:Map<string,number>;signal?:AbortSignal}){
 const check=captureAccessCheck(options.signal??getAccessSignal()),rows=await pendingRemoteMutations();check();
 const pending=new Set(rows.map(row=>row.requestId));for(const id of options.nextLookup.keys())if(!pending.has(id))options.nextLookup.delete(id);
 const now=Date.now(),eligible=rows.filter(row=>row.owner===owner&&!isPostingAnswer(row.requestId)&&remoteReceiptOwner(row)==='ledger'&&(options.nextLookup.get(row.requestId)??0)<=now).slice(0,4);
 await Promise.all(eligible.map(async row=>{
  check();options.nextLookup.set(row.requestId,now+60000);
  const signal=AbortSignal.any([options.signal??getAccessSignal(),AbortSignal.timeout(5000)]);
  try{await lookupRemoteMutation(row.requestId,signal);}catch{/* Missing or uncertain receipts retain their original write identity. */}
  check();
 }));
 if(!eligible.length)return rows;
 const remaining=await pendingRemoteMutations();check();return remaining;
}

// Several connection controls can be mounted in the same workspace. They share
// one read-only observer for the current host, access generation and route.
type Observer={access:AbortSignal;owner:'cloud'|'direct';users:number;stop:()=>void};
let observer:Observer|undefined;
export function observeRemoteReceipts(owner:Observer['owner']){
 const access=getAccessSignal();
 if(!observer||observer.owner!==owner||observer.access!==access){
  observer?.stop();
  const controller=new AbortController(),signal=AbortSignal.any([controller.signal,access]);
  const nextLookup=new Map<string,number>();
  let reading=false;
  const refresh=async()=>{
   if(signal.aborted||reading||document.hidden||navigator.onLine===false)return;
   reading=true;
   try{await refreshPendingRemoteOperations(owner,{nextLookup,signal});}
   catch{/* The next visible refresh reads the same receipt. */}
   finally{reading=false;}
  };
  const interval=setInterval(refresh,5000);
  document.addEventListener('visibilitychange',refresh);window.addEventListener('online',refresh);
  observer={owner,access,users:0,stop:()=>{
   clearInterval(interval);controller.abort();
   document.removeEventListener('visibilitychange',refresh);window.removeEventListener('online',refresh);
  }};
  void refresh();
 }
 const current=observer;current.users++;
 return ()=>{if(--current.users===0&&observer===current){current.stop();observer=undefined;}};
}
