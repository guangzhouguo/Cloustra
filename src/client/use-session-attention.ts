import {onResourceChange,resourcePushAvailable} from './workspace-live-client';
import {useEffect,useMemo,useState} from 'react';
import {SessionAttentionStore,subscribeSessionAttention} from './session-attention';
import {flushSessionAttention,pullSessionAttention} from './session-attention-sync';
import {apiGet,apiPost,captureAccessCheck,getAccessSignal} from './api';
import {computerStorageKey} from './computer-scope';
import {appIsForeground,APP_SURFACE_CHANGE} from './app-surface-visibility';

const stores=new Map<string,{store:SessionAttentionStore;users:number;stop?:()=>void}>();
function entry(scope:string){
 let value=stores.get(scope);if(!value){value={store:new SessionAttentionStore(),users:0};stores.set(scope,value);}
 return value;
}
function start(store:SessionAttentionStore,scope:string){
 const controller=new AbortController();let busy=false,dirty=false,timer:ReturnType<typeof setTimeout>|undefined;
 const schedule=(delay=5000)=>{if(!controller.signal.aborted){clearTimeout(timer);timer=setTimeout(run,delay);}};
 const checkScope=()=>{if(computerStorageKey('session-attention-runtime')!==scope)throw Error('Session scope changed');};
 const flush=()=>{
  if(controller.signal.aborted)return;
  // A completed view remains valid when its UI unmounts. Only authorization or
  // host/account changes cancel this bounded, idempotent acknowledgement.
  const signal=getAccessSignal(),authorized=captureAccessCheck(signal);
  void flushSessionAttention(store,{write:receipts=>apiPost('/api/workspace/session-reads',{receipts},8000,signal)},()=>{authorized();checkScope();})
   .catch(()=>schedule(15000));
 };
 const run=async()=>{
  if(controller.signal.aborted)return;
  if(busy){dirty=true;return;}
  flush();
  if(!appIsForeground()||computerStorageKey('session-attention-runtime')!==scope)return;
  busy=true;let delay=0;
  const signal=AbortSignal.any([controller.signal,getAccessSignal()]),authorized=captureAccessCheck(signal);
  try{await pullSessionAttention(store,{read:()=>apiGet('/api/workspace/session-reads',signal,8000)},()=>{authorized();checkScope();});}
  catch{delay=15000;}
  finally{
   busy=false;
   if(dirty){dirty=false;schedule(0);}
   else if(delay||!resourcePushAvailable())schedule(delay||5000);
  }
 };
 // Do not debounce writes: phones may suspend timers as soon as the user leaves.
 const changed=()=>flush(),recover=()=>{flush();schedule(0);},stop=subscribeSessionAttention(changed);
 const stopPush=onResourceChange(resource=>{
  if(resource==='reads'||(!resource&&resourcePushAvailable()))schedule(60);
  else if(!resource)schedule();
 });
 window.addEventListener('online',recover);window.addEventListener('focus',recover);
 document.addEventListener('visibilitychange',recover);window.addEventListener(APP_SURFACE_CHANGE,recover);
 flush();schedule(0);
 return()=>{controller.abort();clearTimeout(timer);stop();stopPush();window.removeEventListener('online',recover);window.removeEventListener('focus',recover);document.removeEventListener('visibilitychange',recover);window.removeEventListener(APP_SURFACE_CHANGE,recover);};
}
export function useSessionAttention(){
 const scope=computerStorageKey('session-attention-runtime'),value=useMemo(()=>entry(scope),[scope]),[,redraw]=useState(0);
 useEffect(()=>{
  const stop=subscribeSessionAttention(()=>{value.store.refresh();redraw(n=>n+1);});
  if(++value.users===1)value.stop=start(value.store,scope);
  return()=>{
   stop();
   if(--value.users===0){
    value.stop?.();
    // StrictMode can reattach the same memoized store during this commit.
    // Keep later room mounts on its single receipt queue in that case.
    queueMicrotask(()=>{if(!value.users&&stores.get(scope)===value)stores.delete(scope);});
   }
  };
 },[value,scope]);
 return value.store;
}
