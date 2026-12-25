import {uiText} from './language';
import {lazy,Suspense,useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {UwDocument} from '../shared/uw-documents';
import {getAccessSignal,errorText} from './api';
import {computerBasePath} from './computer-scope';
import {LIBRARY_ORIGINAL_SAVED,readLibraryOriginal} from './library-original-client';
import {OfficeWorkspace} from './OfficeWorkspace';
import type {OfficeSave} from './office-save';
import {ToolWindowFrame} from './ToolWindowFrame';
import {useToolWindows} from './ToolWindows';
import type {ToolWindowEntry} from './tool-window-state';
import './library-office.css';
const LibraryTextEditor=lazy(()=>import('./TextFileEditor').then(module=>({default:module.TextFileEditor})));
const LibraryImageEditor=lazy(()=>import('./LibraryImageEditor').then(module=>({default:module.LibraryImageEditor})));

/** Only the original file bytes are editable here. File Center owns trash,
 * history and restore; a library entry never becomes an Agent session. */
export function LibraryOriginalEditor({entry,documentId,ready}:{entry:ToolWindowEntry;documentId:string;ready:boolean}){
 const store=useToolWindows(),owner=entry.request.owner;
 const [doc,setDoc]=useState<UwDocument>(),[dirty,setDirty]=useState(false),[busy,setBusy]=useState(false);
 const [confirm,setConfirm]=useState(false),[error,setError]=useState(''),[retry,setRetry]=useState(0);
 const [reading,setReading]=useState(true),save=useRef<OfficeSave|null>(null);
 const live=useRef({dirty,busy,doc});live.current={dirty,busy,doc};
 const active=entry.documentTab?.active!==false;
 const register=useCallback((fn:OfficeSave|null)=>{save.current=fn;},[]);
 useLayoutEffect(()=>{store.setDocumentTab(entry.id,doc?.name??'文件库原件',dirty);},[store,entry.id,doc?.name,dirty]);
 useEffect(()=>{
  const signal=getAccessSignal(),revoke=()=>store.remove(entry.id);
  if(signal.aborted)revoke();else signal.addEventListener('abort',revoke,{once:true});return()=>signal.removeEventListener('abort',revoke);
 },[entry.id,store]);
 // Check the live head when the user returns. Never replace a pending save or a draft.
 useEffect(()=>{
  if(!ready||!active)return;
  const controller=new AbortController(),signal=AbortSignal.any([controller.signal,getAccessSignal()]);
  setReading(true);setError('');
  void readLibraryOriginal(documentId,signal).then(next=>{
   if(signal.aborted||owner.computerBase!==computerBasePath())return;
   const current=live.current;
   if(!current.doc||next.revision>current.doc.revision){
    if(current.dirty||current.busy)setError('文件库原件已有更新。此处未保存的修改仍然保留，不能覆盖新版。');
    else setDoc(next);
   }
  }).catch(reason=>{if(!signal.aborted)setError(errorText(reason));}).finally(()=>{if(!signal.aborted)setReading(false);});
  return()=>controller.abort();
 },[documentId,owner.computerBase,active,ready,retry]);
 useEffect(()=>{
  if(!dirty)return;const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
  window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
 },[dirty]);
 const Editor=doc?.kind==='image'?LibraryImageEditor:doc?.textEditing?LibraryTextEditor:OfficeWorkspace;
 const close=()=>{if(!busy){if(dirty)setConfirm(true);else store.remove(entry.id);}};
 return <ToolWindowFrame entry={entry} title={doc?.name??uiText('文件库原件')} ariaLabel={uiText('文件库原件编辑器')} canDetach={false} onRequestClose={close}>
  <section className="uw-document-dialog library-office-editor">
   <div className="library-office-location" role="status">{uiText('原件保存在 ')}{owner.sessionTitle}{doc&&uiText(' · 版本 ')+doc.revision}</div>
   {!ready&&<p role="status">{uiText('主机未连接。连接恢复后可保存原件。')}</p>}
   {error&&<p role="alert">{uiText(error)} <button type="button" disabled={!ready||busy||reading} onClick={()=>setRetry(n=>n+1)}>{uiText('核对原件')}</button></p>}
   {!doc&&reading&&ready&&<p role="status">{uiText('正在打开文件库原件…')}</p>}
   {doc&&<Suspense fallback={<p role="status">{uiText('正在加载编辑器…')}</p>}><Editor doc={doc} locked={!ready||reading} onDirtyChange={setDirty} onBusyChange={setBusy} onRegisterSave={register} onSaved={next=>{
    live.current={dirty:false,busy:false,doc:next};setDoc(next);setError('');window.dispatchEvent(new Event(LIBRARY_ORIGINAL_SAVED));
   }} onDone={close}/></Suspense>}
   {confirm&&<div role="alert" className="library-office-confirm">{uiText('还有未保存的修改。')}<button type="button" disabled={busy} onClick={()=>setConfirm(false)}>{uiText('继续编辑')}</button>
    <button type="button" disabled={busy} onClick={()=>store.remove(entry.id)}>{uiText('放弃修改并关闭')}</button>
    <button type="button" disabled={busy||!ready||reading} onClick={async()=>{if(await save.current?.())store.remove(entry.id);}}>{uiText('保存并退出')}</button>
   </div>}
  </section>
 </ToolWindowFrame>;
}
