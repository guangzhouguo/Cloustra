import {uiText} from './language';
import {useEffect,useRef,useState,type FormHTMLAttributes} from 'react';
import {createFileDropHandlers} from './composer-file-drop';
import {prepareComposerUpload} from './api';
import './composer-file-drop.css';

export function ComposerDropForm({uploadThreadId,disabled=false,onFiles,onDropError,children,className='',...props}:FormHTMLAttributes<HTMLFormElement>&{
  uploadThreadId?:string;disabled?:boolean;onFiles(files:File[]):void;onDropError(message:string):void;
}){
  const [dragging,setDragging]=useState(false);
  const options=useRef({disabled,onFiles,onError:onDropError,onActive:setDragging});
  options.current={disabled,onFiles,onError:onDropError,onActive:setDragging};
  const [handlers]=useState(()=>createFileDropHandlers(()=>options.current));
  useEffect(()=>{if(disabled)handlers.reset();},[disabled,handlers]);
  useEffect(()=>{const reset=handlers.reset;window.addEventListener('dragend',reset);window.addEventListener('drop',reset);window.addEventListener('blur',reset);return()=>{window.removeEventListener('dragend',reset);window.removeEventListener('drop',reset);window.removeEventListener('blur',reset);};},[handlers]);
  const prepare=()=>{if(uploadThreadId&&!disabled&&!document.hidden)prepareComposerUpload(uploadThreadId);};
  useEffect(()=>{
    if(!uploadThreadId||disabled)return;
    // Never delay a foreground selection, and skip sessions passed during rapid navigation.
    const timer=setTimeout(prepare,350);
    return ()=>clearTimeout(timer);
  },[uploadThreadId,disabled]);
  const {reset,...events}=handlers;
  const isAttachmentControl=(target:EventTarget)=>target instanceof Element&&target.closest('[data-prepare-upload]');
  return <form {...props} {...events}
    onFocusCapture={event=>{props.onFocusCapture?.(event);if(event.target instanceof HTMLTextAreaElement||isAttachmentControl(event.target))prepare();}}
    onDragEnterCapture={event=>{props.onDragEnterCapture?.(event);if(event.dataTransfer.types.includes('Files'))prepare();}}
    onPointerDownCapture={event=>{props.onPointerDownCapture?.(event);if(isAttachmentControl(event.target))prepare();}}
    className={`${className} composer-file-drop${dragging?' is-file-dragging':''}`}>
    {children}
    {dragging&&<div className="composer-drop-hint" role="status">{uiText('松开即可上传图片或文件')}</div>}
  </form>;
}
