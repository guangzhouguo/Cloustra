import {useCallback,useSyncExternalStore} from 'react';
import {getAccessMode} from './api';
import {ownWorkspaceValue,parentWorkspaceValue,subscribeWorkspaceOwner} from './workspace-read-runtime';

type Count = {value:number; complete:boolean; timer:ReturnType<typeof setTimeout>};
const retentionMs=60000; // Covers the 30s live refresh and a visit to the phone directory.
function createCounts(){
  const rows=new Map<string,Count>();
  const listeners=new Map<string,Set<()=>void>>();
  const notify=(id:string)=>listeners.get(id)?.forEach(listener=>listener());
  return {
    observe(id:string,value:number,complete:boolean){
      const old=rows.get(id);
      // A partial read can reveal more work, but cannot clear a known question.
      if(!complete && (value===0 || old && (old.value>value || old.complete && old.value===value)))return;
      if(old)clearTimeout(old.timer);
      const timer=setTimeout(()=>{rows.delete(id);notify(id);},retentionMs);
      rows.set(id,{value,complete,timer});
      if(old?.value!==value || old.complete!==complete)notify(id);
    },
    count(id:string,fallback:number|undefined){
      const row=rows.get(id);
      if(!row)return fallback;
      return row.complete?row.value:Math.max(row.value,fallback??0);
    },
    subscribe(id:string,listener:()=>void){
      const group=listeners.get(id)??new Set();
      group.add(listener);listeners.set(id,group);
      return ()=>{group.delete(listener);if(!group.size)listeners.delete(id);};
    },
  };
}

export function workspacePendingCounts(){
  if(typeof window==='undefined')return;
  const key='uw-pending-counts:'+getAccessMode();
  return parentWorkspaceValue<ReturnType<typeof createCounts>>(key)??ownWorkspaceValue(key,createCounts);
}
export function useSessionPendingCount(id:string|undefined,fallback:number|undefined){
  const counts=id?workspacePendingCounts():undefined;
  const subscribe=useCallback((listener:()=>void)=>{
    if(!id||!counts)return ()=>{};
    if(window===window.parent)return counts.subscribe(id,listener);
    return subscribeWorkspaceOwner(notify=>counts.subscribe(id,notify),listener);
  },[counts,id]);
  return useSyncExternalStore(subscribe,()=>id&&counts?counts.count(id,fallback):fallback,()=>fallback);
}
