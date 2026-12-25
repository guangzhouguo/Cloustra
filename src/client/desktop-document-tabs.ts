import {useLayoutEffect,useState} from 'react';
import {TOOL_WINDOW_CLOSE,isSessionFile,type ToolWindowStore} from './tool-window-state';

export type TabDragPosition={left:number;top:number};
type Command={action:'select'|'close'|'detach';id:string|null;position?:TabDragPosition};
export function detachDocumentTab(id:string,position?:TabDragPosition){
 document.querySelector(`[data-tool-window-frame="${id}"]`)?.dispatchEvent(new CustomEvent('cloustra-detach-document',{detail:position}));
}
type Report={version:1;inline?:boolean;tabs:{id:string;title:string;dirty:boolean;session?:boolean;detachable?:boolean}[];activeId:string|null};
type Bridge={version:1;report(state:Report):Promise<boolean>;onCommand(callback:(command:Command)=>void):()=>void};
declare global {interface Window {cloustraDocumentTabs?:Bridge}}
export function requestDocumentTabClose(store:ToolWindowStore,id:string){
 store.selectDocumentTab(id);
 document.querySelector(`[data-tool-window-frame="${id}"]`)?.dispatchEvent(new Event(TOOL_WINDOW_CLOSE));
}
/** Keep the shell informed of active and dirty files even when the workspace hosts the tabs. */
export function useDesktopDocumentTabs(store:ToolWindowStore,inline:boolean){
 const [nativeSurface,setNativeSurface]=useState<'workspace'|'document'|null>(null);
 useLayoutEffect(()=>{
  const bridge=window.cloustraDocumentTabs;if(bridge?.version!==1)return;
  let disposed=false,sequence=0,last='';
  const report=()=>{
   const entries=store.getSnapshot().filter(entry=>entry.documentTab&&entry.placement!=='detached'),state:Report={version:1,...(inline?{inline:true}:{}),tabs:entries.map(entry=>({id:entry.id,title:entry.documentTab!.title.slice(0,512),dirty:entry.documentTab!.dirty,...(isSessionFile(entry)?{session:true}:{}),...(entry.tabDetachable?{detachable:true}:{})})),activeId:entries.find(entry=>entry.documentTab!.active)?.id??null};
   const key=JSON.stringify(state);if(key===last)return;last=key;const current=++sequence;
   void bridge.report(state).then(accepted=>{
    if(disposed||current!==sequence)return;
    const surface=state.activeId===null?'workspace':'document';
    setNativeSurface(accepted===true?surface:null);
   }).catch(()=>{if(!disposed&&current===sequence){last='';setNativeSurface(null);}});
  };
  const stop=bridge.onCommand(command=>{
   if(disposed||!command||!['select','close','detach'].includes(command.action))return;
   if(command.id===null){
    if(command.action==='select'){
     const active=store.getSnapshot().find(entry=>entry.documentTab?.active);
     if(active&&isSessionFile(active))store.returnToSession(active.id);else store.selectDocumentTab(null);
    }
    return;
   }
   if(!store.getSnapshot().some(entry=>entry.id===command.id&&entry.documentTab))return;
   if(command.action==='close')requestDocumentTabClose(store,command.id);else if(command.action==='detach')detachDocumentTab(command.id,command.position);else store.focus(command.id);
  }),unsubscribe=store.subscribe(report);
  report();return()=>{disposed=true;unsubscribe();stop();void bridge.report({version:1,tabs:[],activeId:null}).catch(()=>{});};
 },[store,inline]);
 useLayoutEffect(()=>{
  if(!nativeSurface)return;
  document.body.dataset.nativeDocumentTabs=nativeSurface;
  return ()=>{delete document.body.dataset.nativeDocumentTabs;};
 },[nativeSurface]);
 return nativeSurface!==null;
}
