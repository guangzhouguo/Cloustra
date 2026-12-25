import {uiText} from './language';
import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {ManagedFile} from '../shared/file-manager';
import type {UwDocument} from '../shared/uw-documents';
import {apiGet,errorText,getAccessSignal} from './api';
import {DocumentOpenWith} from './application-center/DocumentOpenWith';
import {computerBasePath} from './computer-scope';
import {Icon} from './icons';
import {useToolWindowEnvironment} from './tool-window-environment';
import {documentBase,validateDocument} from './uw-document-client';
import './file-manager.css';

type Props={file:UwDocument|ManagedFile;sessionTitle?:string;disabled?:boolean;onClose:()=>void};

/** Resolve a catalog entry only when the user asks for its openers. A document
 * from another session must retain that session's identity and save route. */
export function FileOpenWithDialog({file,sessionTitle,disabled,onClose}:Props){
 const dialog=useRef<HTMLDialogElement>(null);
 const {overlayRoot}=useToolWindowEnvironment();
 const [loaded,setLoaded]=useState<UwDocument|null>(null);
 const [error,setError]=useState('');
 const known='kind' in file?file:null;
 const id=known?.id??('documentId' in file?file.documentId:undefined);
 const threadId=file.threadId;
 useEffect(()=>{
  const node=dialog.current;
  node?.showModal();
  return()=>node?.close();
 },[]);
 useEffect(()=>{
  const access=getAccessSignal();
  access.addEventListener('abort',onClose);
  return()=>access.removeEventListener('abort',onClose);
 },[onClose]);
 useEffect(()=>{
  if(known||!id)return;
  const controller=new AbortController();
  setError('');
  void apiGet<UwDocument>(documentBase(threadId,id),controller.signal)
   .then(value=>validateDocument(value,threadId,id))
   .then(value=>{if(!controller.signal.aborted)setLoaded(value);})
   .catch(reason=>{if(!controller.signal.aborted)setError(errorText(reason));});
  return()=>controller.abort();
 },[known,id,threadId]);
 const doc=known??(loaded?.threadId===threadId&&loaded.id===id?loaded:null);
 const owner={computerBase:computerBasePath(),threadId,sessionTitle:sessionTitle||'来源会话'};
 return createPortal(<dialog ref={dialog} className="file-manager-dialog" data-tool-window-local-dialog aria-label={uiText('打开方式 · {0}', file.name)} onCancel={event=>{event.preventDefault();onClose();}}>
  <header><strong>{uiText('打开方式 · ')}{file.name}</strong><button type="button" aria-label={uiText('关闭打开方式')} onClick={onClose}><Icon name="close" size={20}/></button></header>
  <div className="file-manager-dialog-body">
   {error?<p role="alert">{uiText(error)}</p>:doc?<DocumentOpenWith document={doc} owner={owner} disabled={disabled} variant="buttons" onOpened={onClose}/>:<p role="status">{id?uiText('正在读取来源文件…'):uiText('请先将文件加入会话 M 空间。')}</p>}
  </div>
 </dialog>,overlayRoot);
}
