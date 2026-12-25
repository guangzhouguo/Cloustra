import {useLayoutEffect} from 'react';
import type {CodexDelivery} from '../shared/codex-sync';
import {workspaceLiveTarget} from '../shared/workspace-live';
import {captureAccessCheck,isLocalContentAccess,isLoopbackPage} from './api';
import {computerStorageKey} from './computer-scope';
import type {ToolWindowStore} from './tool-window-state';
import {captureDocuments,restoreDocuments} from './update-documents';
import {workspaceSessionDrafts} from './workspace-session-drafts';
import {watchWorkspaceLive} from './workspace-live-client';

type SavedWork={scope:string;texts:[string,string][];documents:Awaited<ReturnType<typeof captureDocuments>>};
type Request={action:'capture'}|{action:'restore';work:SavedWork};
type Bridge={listen:(handle:(request:Request)=>Promise<SavedWork|true>)=>()=>void};
declare global {interface Window {cloustraUpdateWork?:Bridge}}
const scope=()=>computerStorageKey('update-work:v1');

// No form values are serialized. Only the original draft model may provide recoverable text.
export function checkEditors(page:Document,texts:[string,string][]){
 if(page.querySelector('dialog[open],[aria-modal=true],[role=alertdialog]'))return false;
 const drafts=new Map(texts);
 for(const el of page.querySelectorAll<HTMLElement>('input,textarea,[contenteditable=true],[role=textbox],iframe')){
  if(el.closest('.text-file-content')&&el.matches('.cm-content,textarea'))continue;
  if(el instanceof HTMLInputElement){
   if(el.files?.length)return false;
   if(el.type==='hidden'||el.readOnly||['button','submit','reset','range','color','radio','checkbox'].includes(el.type))continue;
   if(el.value)return false;
  }else if(el instanceof HTMLTextAreaElement){
   if(!el.readOnly&&el.value&&(!el.dataset.updateSession||drafts.get(el.dataset.updateSession)!==el.value))return false;
  }else if(el instanceof HTMLIFrameElement){
   if(!el.closest('.office-rich')&&el.getClientRects().length)return false;
  }else if(el.isContentEditable&&el.textContent)return false;
 }
 for(const button of page.querySelectorAll('button[aria-label]')){
  if(/^(移除附件|移除图片|删除待发送|取消录音|停止录音)/.test(button.getAttribute('aria-label')??''))return false;
 }
 return true;
}

// A single exact snapshot on the existing local connection. HTTP fallback
// would also retrieve unrelated recent messages, so keep protection on failure.
async function readUpdateReceipts(id:string,requestIds:string[]):Promise<CodexDelivery[]>{
 if(!isLocalContentAccess()||!isLoopbackPage())return [];
 const target=workspaceLiveTarget.safeParse({kind:'deliveries',id,requestIds});
 if(!target.success)return [];
 let stop:(()=>void)|undefined,timer:ReturnType<typeof setTimeout>|undefined;
 try{
  return await new Promise<CodexDelivery[]>(resolve=>{
   const unavailable=()=>resolve([]);
   timer=setTimeout(unavailable,1500);
   stop=watchWorkspaceLive(target.data,'initial',message=>{
    const value=message as {cursor?:string;value?:CodexDelivery[]};
    if(typeof value?.cursor==='string'&&Array.isArray(value.value))resolve(value.value);
    else unavailable();
   },unavailable);
   if(!stop)unavailable();
  });
 }finally{clearTimeout(timer);stop?.();}
}

export async function captureWorkspace(store:ToolWindowStore):Promise<SavedWork>{
 const source=scope(),drafts=workspaceSessionDrafts(),check=captureAccessCheck();
 const completed=await drafts.current.completedForUpdate(readUpdateReceipts);
 check();
 const documents=await captureDocuments(store);
 check();
 const texts=drafts.current.updateTexts(completed);
 if(!texts||source!==scope()||!checkEditors(document,texts))throw Error('Editing in progress');
 return {scope:source,texts,documents};
}

export async function restoreWorkspace(store:ToolWindowStore,work:SavedWork){
 const drafts=workspaceSessionDrafts();
 if(work.scope!==scope()||drafts.current.updateTexts()?.length!==0||store.getSnapshot().length||
    !Array.isArray(work.texts)||work.texts.some(([id,text])=>!id||typeof id!=='string'||typeof text!=='string')||
    new Set(work.texts.map(([id])=>id)).size!==work.texts.length)throw Error('Workspace changed');
 for(const [id,text] of work.texts)drafts.editText(id,text);
 await restoreDocuments(store,work.documents);
 if(scope()!==work.scope||work.texts.some(([id,text])=>drafts.current.get(id).text!==text))throw Error('Draft changed');
}

export function useUpdateWorkspace(store:ToolWindowStore,ready:boolean){
 useLayoutEffect(()=>{
  if(!ready||!window.cloustraUpdateWork)return;
  let composing=false;
  const begin=()=>{composing=true;},end=()=>{composing=false;};
  document.addEventListener('compositionstart',begin,true);
  document.addEventListener('compositionend',end,true);
  const stop=window.cloustraUpdateWork.listen(async request=>{
   if(composing)throw Error('Composing');
   if(request.action==='capture')return captureWorkspace(store);
   await restoreWorkspace(store,request.work);
   return true;
  });
  return ()=>{
   stop();
   document.removeEventListener('compositionstart',begin,true);
   document.removeEventListener('compositionend',end,true);
  };
 },[ready,store]);
}
