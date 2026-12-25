import {useContext,useLayoutEffect,useMemo,useSyncExternalStore} from 'react';
import type {ServerAnswer,ServerSession} from '../../shared/agent-workbench';
import {apiPost,errorText} from '../api';
import {computerBasePath} from '../computer-scope';
import {ToolWindowSourcesContext,type ToolWindowSources} from '../tool-window-sources';

type Answers=Record<string,string>;
type State={drafts:Record<string,Answers>;busy:boolean;error:string};
function createPrompts(release?:()=>void){
 const listeners=new Set<()=>void>();
 let state:State={drafts:{},busy:false,error:''},generation=0;
 const update=(patch:Partial<State>)=>{state={...state,...patch};for(const listener of listeners)listener();};
 return {
  subscribe(listener:()=>void){
   listeners.add(listener);
   return ()=>{listeners.delete(listener);queueMicrotask(()=>{if(!listeners.size)release?.();});};
  },
  snapshot:()=>state,
  generation:()=>generation,
  edit(id:string,answers:Answers){if(!state.busy)update({drafts:{...state.drafts,[id]:answers}});},
  discard(){if(!state.busy)update({drafts:{}});},
  reconcile(session:ServerSession){
   const drafts=Object.entries(state.drafts).filter(([id])=>session.pending.some(p=>p.id===id));
   if(drafts.length!==Object.keys(state.drafts).length)update({drafts:Object.fromEntries(drafts)});
  },
  async answer(session:ServerSession,input:ServerAnswer,accept:(value:ServerSession)=>void){
   if(state.busy||!session.pending.some(p=>p.id===input.promptId))return;
   generation++;update({busy:true,error:''});
   try{
    const result=await apiPost<ServerSession>(`/api/codex-server/sessions/${session.id}/answer`,input);
    if(result.id!==session.id)throw Error('回答结果与当前 Server 会话不匹配。');
    accept(result);
   }catch(e){update({error:errorText(e)});}
   finally{generation++;update({busy:false});}
  },
 };
}

// Keep answers (including secret fields) only as long as the active workspace
// or a pinned UW owns this exact computer/session. A portal move is not a close.
const stores=new WeakMap<ToolWindowSources,Map<string,ReturnType<typeof createPrompts>>>();
export function useServerPrompts(id:string,session:ServerSession|null){
 const sources=useContext(ToolWindowSourcesContext),key=JSON.stringify([computerBasePath(),id]);
 const controller=useMemo(()=>{
  if(!sources||!id)return createPrompts();
  let group=stores.get(sources);
  if(!group){group=new Map();stores.set(sources,group);}
  const existing=group.get(key);if(existing)return existing;
  const prompts=createPrompts(()=>group.delete(key));group.set(key,prompts);return prompts;
 },[sources,id,key]);
 const state=useSyncExternalStore(controller.subscribe,controller.snapshot,controller.snapshot);
 useLayoutEffect(()=>{if(session?.id===id)controller.reconcile(session);},[controller,id,session]);
 return {controller,...state};
}
