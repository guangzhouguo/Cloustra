import {uiText} from './language';
import {useEffect,useRef,useState} from 'react';
import {apiPost,errorText,getAccessSignal,isLocalContentAccess} from './api';
import {isPairedRoomAccess} from './computer-scope';
import type {FilePreviewSource} from './file-preview-client';
import {sessionFileAt} from './session-file-target';
import {documentBase} from './uw-document-client';
import './session-file-location.css';

interface Target {element:HTMLElement;thread:string;application?:string;source:FilePreviewSource}
const targetOf=(event:Event)=>event.target instanceof Element?event.target.closest<HTMLElement>('[data-session-file]'):null;

export function SessionFileLocation(){
  const [target,setTarget]=useState<Target|null>(null);
  useEffect(()=>{
    let timer:ReturnType<typeof setTimeout>|undefined,press:{element:HTMLElement;x:number;y:number;id:number}|null=null;
    let consumed:HTMLElement|null=null;
    const cancel=()=>{clearTimeout(timer);press=null;};
    const display=(element:HTMLElement)=>{
      const file=sessionFileAt(element);
      cancel();
      if(file&&element.isConnected){
        consumed=element;
        setTarget({element,...file});
      }
    };
    const context=(event:MouseEvent)=>{const el=targetOf(event);if(el&&sessionFileAt(el)){event.preventDefault();display(el);}};
    const down=(event:PointerEvent)=>{
      cancel();consumed=null;
      const element=targetOf(event);
      if(!element||event.pointerType==='mouse'||!event.isPrimary||event.button!==0)return;
      press={element,x:event.clientX,y:event.clientY,id:event.pointerId};
      timer=setTimeout(()=>display(element),520);
    };
    const move=(event:PointerEvent)=>{if(press&&press.id===event.pointerId&&Math.hypot(event.clientX-press.x,event.clientY-press.y)>9)cancel();};
    const click=(event:MouseEvent)=>{if(consumed&&event.detail>0){event.preventDefault();event.stopImmediatePropagation();consumed=null;}};
    document.addEventListener('contextmenu',context,true);
    document.addEventListener('pointerdown',down,true);
    document.addEventListener('pointermove',move,true);
    document.addEventListener('pointerup',cancel,true);
    document.addEventListener('pointercancel',cancel,true);
    document.addEventListener('scroll',cancel,true);
    document.addEventListener('dragstart',cancel,true);
    document.addEventListener('click',click,true);
    return ()=>{
      cancel();document.removeEventListener('contextmenu',context,true);document.removeEventListener('pointerdown',down,true);
      document.removeEventListener('pointermove',move,true);document.removeEventListener('pointerup',cancel,true);
      document.removeEventListener('pointercancel',cancel,true);document.removeEventListener('scroll',cancel,true);
      document.removeEventListener('dragstart',cancel,true);document.removeEventListener('click',click,true);
    };
  },[]);
  return target?<LocationDialog target={target} close={()=>setTarget(null)}/>:null;
}

function LocationDialog({target,close}:{target:Target;close:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null),pending=useRef<AbortController|null>(null);
  const [result,setResult]=useState<{path?:string;notice?:string}|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const closeRef=useRef(close);closeRef.current=close;
  useEffect(()=>{
    const element=dialog.current!,access=getAccessSignal();
    const dismiss=()=>closeRef.current();
    if(access.aborted){dismiss();return;}
    element.showModal();access.addEventListener('abort',dismiss,{once:true});
    // A session switch can remove the originating message while the dialog is open.
    const observer=new MutationObserver(()=>{if(!target.element.isConnected)dismiss();});
    observer.observe(document.body,{childList:true,subtree:true});
    return ()=>{observer.disconnect();access.removeEventListener('abort',dismiss);pending.current?.abort();element.close();};
  },[target]);
  async function act(reveal=false){
    if(pending.current)return;
    const controller=new AbortController();pending.current=controller;
    const signal=AbortSignal.any([controller.signal,getAccessSignal()]);
    setBusy(true);setError('');
    try{
      if(reveal&&result?.path&&isLocalContentAccess()){
        await apiPost('/api/host/files/reveal',{path:result.path},undefined,signal);
        if(!signal.aborted)close();return;
      }
      const source=target.source;
      if('url' in source&&!source.url){setResult({notice:'这条会话记录没有可定位的文件。'});return;}
      if('url' in source&&/^https?:\/\//i.test(source.url)){setResult({notice:source.url});return;}
      if(isPairedRoomAccess()){setResult({notice:'此文件位于共享房间，主机路径仅对所有者可见。'});return;}
      const endpoint=target.application?`/api/uw/apps/${encodeURIComponent(target.application)}/sessions/${encodeURIComponent(target.thread)}/file-location`:documentBase(target.thread)+'/location';
      const {path}=await apiPost<{path:string|null}>(endpoint,source,undefined,signal);
      if(!signal.aborted)setResult(path?{path}:{notice:'图片保存在会话记录中，没有独立的文件路径。'});
    }catch(cause){if(!signal.aborted)setError(errorText(cause)||'暂时无法查看文件位置。');}
    finally{pending.current=null;if(!signal.aborted)setBusy(false);}
  }
  const local=!!result?.path&&isLocalContentAccess();
  return <dialog ref={dialog} className="session-file-location" aria-label={uiText('文件位置')} onCancel={e=>{e.preventDefault();close();}} onClick={e=>{if(e.target===dialog.current)close();}}>
    <section><button type="button" className="location-close" aria-label={uiText('关闭文件位置')} onClick={close}>×</button>
    {result?<><strong>{uiText('文件位置')}</strong>{local?<button type="button" className="location-path" title={uiText('在文件管理器中定位')} disabled={busy} onClick={()=>void act(true)}>{result.path}</button>:<p className="location-value">{result.path??result.notice}</p>}
    {local&&<button type="button" disabled={busy} onClick={()=>void act(true)}>{uiText('在文件管理器中定位')}</button>}</>:<button type="button" disabled={busy} onClick={()=>void act()}>{busy?uiText('正在查找…'):uiText('查看文件位置')}</button>}
    {error&&<p role="alert">{uiText(error)}</p>}</section>
  </dialog>;
}
