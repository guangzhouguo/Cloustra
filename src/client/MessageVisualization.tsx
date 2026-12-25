import {uiText,useInterfaceLanguage} from './language';
import {sessionFileTarget} from './session-file-target';
import {useContext,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {apiPost,getAccessSignal} from './api';
import {UwDocumentScope} from './uw-document-client';
import {readRemoteFile} from './remote-transport';
import {computerAssetUrl} from './computer-scope';
import type {UwDocument} from '../shared/uw-documents';
import './message-visualization.css';

const MAX_BYTES=1_000_000;
/** A deliberate read uses the existing disposable document preview, not M-space membership. */
export function MessageVisualization({path}:{path?:string}){
 useInterfaceLanguage();
 const [attempt,setAttempt]=useState(0);
 const threadId=useContext(UwDocumentScope),[html,setHtml]=useState<string>(),[busy,setBusy]=useState(false),[error,setError]=useState(''),[expanded,setExpanded]=useState(false),[loaded,setLoaded]=useState(false);
 const active=useRef<AbortController|undefined>(undefined),frame=useRef<HTMLIFrameElement>(null),preview=useRef<HTMLDialogElement>(null);
 const instance=useRef(''),initialized=useRef<HTMLIFrameElement|null>(null);
 const access=getAccessSignal();
 useEffect(()=>{setHtml(undefined);setError('');setBusy(false);setExpanded(false);setLoaded(false);const revoke=()=>{active.current?.abort();setHtml(undefined);setExpanded(false);};access.addEventListener('abort',revoke);return()=>{access.removeEventListener('abort',revoke);active.current?.abort();};},[path,threadId,access]);
 useLayoutEffect(()=>{
  initialized.current=null;
  if(html===undefined)return;
  instance.current=crypto.randomUUID();
  let failed=false;
  const receive=(event:MessageEvent)=>{
   if(event.source!==frame.current?.contentWindow||event.data?.id!==instance.current)return;
   switch(event.data.type){
    case 'butler-visualization-loaded':
     if(!failed){setLoaded(true);setError('');clearTimeout(timer);}
     break;
    case 'butler-visualization-failed':
     failed=true;
     clearTimeout(timer);
     setError('草图未能完整显示，请检查网络连接后重试。');
     break;
    case 'butler-visualization-collapse':setExpanded(false);break;
   }
  };
  const timer=setTimeout(()=>setError('草图预览未能启动，请刷新；旧主机需要更新后才能显示。'),10000);
  window.addEventListener('message',receive);return()=>{clearTimeout(timer);window.removeEventListener('message',receive);};
 },[html,attempt]);
 useEffect(()=>{
  const element=preview.current;if(!element)return;
  // Promote the existing element to the top layer. Moving/remounting the iframe
  // on expansion would restart the sketch and lose its current interactions.
  if(expanded){element.close();element.showModal();}
  else{if(element.matches(':modal'))element.close();element.setAttribute('open','');}
 },[expanded]);
 async function open(){
  if(!path||!threadId||busy)return;
  const controller=new AbortController();active.current?.abort();active.current=controller;
  const signal=AbortSignal.any([controller.signal,getAccessSignal(),AbortSignal.timeout(60000)]);
  setBusy(true);setError('');
  try{
   const doc=await apiPost<UwDocument>(`/api/uw/codex/sessions/${threadId}/documents/preview`,{path},undefined,signal);
   if(!/^[a-f0-9-]{36}$/i.test(doc.id)||doc.threadId!==threadId||!doc.name.match(/\.html?$/i))throw Error('Invalid visualization');
   const file=await readRemoteFile({operation:'documents.getCodexSessionsByThreadIdDocumentsPreviewsByDocIdOriginalDownload',params:{threadId,docId:doc.id},query:{}},{signal});
   try{
    if(file.size<1||file.size>MAX_BYTES)throw Error('Visualization size');
    const reader=file.stream.getReader(),chunks:Uint8Array<ArrayBuffer>[]=[];let size=0;
    try{for(;;){const part=await reader.read();signal.throwIfAborted();if(part.done)break;size+=part.value.length;if(size>MAX_BYTES)throw Error('Visualization size');chunks.push(new Uint8Array(part.value));}}
    finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    const source=new TextDecoder('utf-8',{fatal:true}).decode(await new Blob(chunks).arrayBuffer());signal.throwIfAborted();setLoaded(false);setHtml(source);
   }finally{await file.cancel().catch(()=>{});}
  }catch{if(!controller.signal.aborted&&!getAccessSignal().aborted)setError('草图文件暂时无法读取，请重试。');}
  finally{if(active.current===controller){setBusy(false);active.current=undefined;}}
 }
 if(!path||!threadId)return <div className="message-visualization-unavailable">{uiText('交互草图暂不可用')}</div>;
 return <dialog ref={preview} open className={`message-visualization${expanded?' is-expanded':''}`} aria-modal={expanded?true:undefined} aria-label={uiText('交互草图')} onCancel={event=>{event.preventDefault();setExpanded(false);}} onClose={event=>{if(!event.currentTarget.open)setExpanded(false);}}>
  <div {...sessionFileTarget(threadId,{path})} className="message-visualization-toolbar"><strong>{uiText('交互草图')}</strong><div>{html!==undefined?<><button type="button" onClick={()=>setExpanded(value=>!value)}>{expanded?uiText('收起'):uiText('展开查看')}</button><button type="button" onClick={()=>{active.current?.abort();setHtml(undefined);setExpanded(false);setError('');}}>{uiText('关闭草图')}</button></>:<button type="button" disabled={busy} onClick={()=>void open()}>{busy?uiText('正在读取…'):error?uiText('重试打开草图'):uiText('查看交互草图')}</button>}</div></div>
  {error&&<p role="alert">{uiText(error)}{html!==undefined&&<> <button type="button" onClick={()=>{setError('');setLoaded(false);setAttempt(value=>value+1);}}>{uiText('重试')}</button></>}</p>}
  {html!==undefined&&<>{!loaded&&!error&&<p role="status">{uiText('正在加载草图…')}</p>}<iframe key={attempt} ref={frame} title={uiText('交互草图内容')} sandbox="allow-scripts" referrerPolicy="no-referrer" src={computerAssetUrl('/tools/visualization/1/index.html')} onLoad={event=>{
   // Send the file only on initial load, never after a navigation in the frame.
   if(initialized.current===event.currentTarget)return;
   initialized.current=event.currentTarget;
   event.currentTarget.contentWindow?.postMessage({type:'butler-visualization-init',id:instance.current,html},'*');
  }}/></>}
 </dialog>;
}
