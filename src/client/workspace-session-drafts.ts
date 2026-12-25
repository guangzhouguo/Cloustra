import {useCallback,useState,useSyncExternalStore} from 'react';
import {CodexDrafts,WorkspaceSubmissions} from './codex-sync';
import {CodexMessageContinuity} from './message-continuity';
import {ownWorkspaceValue,parentWorkspaceValue,subscribeWorkspaceOwner} from './workspace-read-runtime';

/** One shared composer per original Session, regardless of its organizational view. */
function createDrafts(){
 const current=new CodexDrafts(),listeners=new Set<()=>void>();let revision=0;
 const clipboard:{current?:{key:string;files:File[];text:string}}={};
 const notify=()=>{for(const listener of listeners)listener();};
 return {current,clipboard,submissions:new WorkspaceSubmissions(),managedMessages:new CodexMessageContinuity(undefined,'workspace'),get:()=>revision,subscribe:(listener:()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};},
  editText(id:string,text:string){
   const before=current.get(id);
   if(before.text===text)return;
   current.edit(id,text);
   // The toolbar needs empty/nonempty transitions and exact retry matches.
   // Text subscribers read the live draft; normal typing leaves history alone.
   if(!!before.text.trim()!==!!text.trim()||before.attempt)revision++;
   notify();
  },
  update:(_action:number|((previous:number)=>number))=>{revision++;notify();}};
}
type DraftOwner=ReturnType<typeof createDrafts>;
export function workspaceSessionDrafts(){return parentWorkspaceValue<DraftOwner>('drafts')??ownWorkspaceValue('drafts',createDrafts);}
export function useWorkspaceSessionDrafts(){
 const [owner]=useState(workspaceSessionDrafts);
 const subscribe=useCallback((listener:()=>void)=>subscribeWorkspaceOwner(owner.subscribe,listener),[owner]);
 useSyncExternalStore(subscribe,owner.get,owner.get);
 return owner;
}

export function useSessionText(owner:DraftOwner,id:string){
 const subscribe=useCallback((listener:()=>void)=>subscribeWorkspaceOwner(owner.subscribe,listener),[owner]);
 const snapshot=()=>owner.current.get(id).text;
 return useSyncExternalStore(subscribe,snapshot,snapshot);
}
