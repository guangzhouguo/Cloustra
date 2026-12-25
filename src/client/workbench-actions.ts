import {useEffect,useRef} from 'react';
import type {ToolWindowEntry} from './tool-window-state';

export const WORKBENCH_NAVIGATE='cloustra-workbench-navigate';
const ASSIST='cloustra-workbench-file-assist';
export interface WorkbenchTaskDraft {id:string;objective:string;kind:'text'|'code'}
interface AssistRequest {entryId:string;note:string;toggle:boolean;handled:boolean}
const pendingAssistance=new Map<string,AssistRequest>();
export function leaveWorkbenchDocument(){window.dispatchEvent(new Event(WORKBENCH_NAVIGATE));}
export function requestWorkbenchAssistance(entry:ToolWindowEntry,note='',toggle=false){
 const detail:AssistRequest={entryId:entry.id,note,toggle,handled:false};
 window.dispatchEvent(new CustomEvent(ASSIST,{detail}));return detail.handled;
}
export function queueWorkbenchAssistance(entry:ToolWindowEntry,note=''){
 if(requestWorkbenchAssistance(entry,note))return;
 if(pendingAssistance.size>=50)pendingAssistance.delete(pendingAssistance.keys().next().value!);
 pendingAssistance.set(entry.id,{entryId:entry.id,note,toggle:false,handled:false});
}
/** A request opens this editor's existing assistant. Sending still uses its
 * saved revision, owner, lock checks and durable delivery receipt. */
export function useWorkbenchAssistance(entryId:string,enabled:boolean,onRequest:(note:string,toggle:boolean)=>boolean|void){
 const callback=useRef(onRequest);callback.current=onRequest;
 useEffect(()=>()=>{pendingAssistance.delete(entryId);},[entryId]);
 useEffect(()=>{
  const receive=(event:Event)=>{const detail=(event as CustomEvent<AssistRequest>).detail;if(!enabled||detail?.entryId!==entryId||typeof detail.note!=='string'||detail.note.length>12000)return;detail.handled=callback.current(detail.note,detail.toggle)!==false;};
  window.addEventListener(ASSIST,receive);
  const pending=pendingAssistance.get(entryId);if(enabled&&pending){pendingAssistance.delete(entryId);callback.current(pending.note,false);}
  return()=>window.removeEventListener(ASSIST,receive);
 },[entryId,enabled]);
}
