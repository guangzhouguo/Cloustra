import {uiText} from './language';
import {useEffect,useRef,useState,useSyncExternalStore,type ButtonHTMLAttributes} from 'react';
import {downloadTasks} from './download-tasks';
import {computerBasePath} from './computer-scope';
import {matchRemoteCall,remoteContract} from '../shared/remote/registry';
import {readRemoteFile} from './remote-transport';
import {saveRemoteFile} from './direct-download';
import {captureAccessCheck,directSelected,errorText,getAccessSignal} from './api';

const INLINE_MIMES=new Set(['application/pdf','text/plain','image/png','image/jpeg','image/webp','image/gif']);
const MAX_PREVIEW_BYTES=8*1024*1024;

/** A file action, not a URL proxy. Only registered read-only files are accepted. */
export function RemoteDownload({path,download,open=false,children,...props}:Omit<ButtonHTMLAttributes<HTMLButtonElement>,'onClick'>&{path:string;download?:string|boolean;open?:boolean}){
 const [state,setState]=useState({busy:false,owner:'',received:0,total:0,error:''});
 const tasks=useSyncExternalStore(downloadTasks.subscribe,downloadTasks.snapshot,downloadTasks.snapshot),task=!open?[...tasks].reverse().find(row=>row.scope===computerBasePath()&&row.path===path):undefined;
 const active=useRef<AbortController|null>(null),urls=useRef(new Set<string>()),previewWindow=useRef<Window|null>(null);
 useEffect(()=>{const access=getAccessSignal(),clear=()=>{active.current?.abort();previewWindow.current?.close();previewWindow.current=null;for(const url of urls.current)URL.revokeObjectURL(url);urls.current.clear();};access.addEventListener('abort',clear,{once:true});return()=>{access.removeEventListener('abort',clear);clear();};},[]);
 const run=async()=>{
  if(!open){downloadTasks.start(path,typeof download==='string'?download:undefined);return;}
  if(active.current)return;
  const controller=new AbortController(),signal=AbortSignal.any([controller.signal,getAccessSignal()]),check=captureAccessCheck(signal);
  active.current=controller;
  // Open synchronously to retain the user's popup permission. Never navigate to an API URL.
  const preview=open?window.open('about:blank','_blank'):null;
  if(preview)preview.opener=null;
  setState({busy:true,owner:directSelected()?'直连':'云端',received:0,total:0,error:''});
  try{
   const call=matchRemoteCall('GET',path);if(!call||remoteContract(call.operation)?.responseKind!=='file')throw Error('文件地址无效。');
   const file=await readRemoteFile(call,{signal,onProgress:(received,total)=>{if(!signal.aborted)setState(s=>({...s,received,total}));}});check();
   const presented=typeof download==='string'&&download?{...file,name:download}:file;
   // Exact MIME allowlist, never extension or content sniffing. Everything else
   // keeps its original MIME and goes to the native save sink on this handle.
   if(open&&INLINE_MIMES.has(file.mime.toLowerCase())&&file.size<=MAX_PREVIEW_BYTES){
    if(!preview){await file.cancel();throw Error('请允许打开文件窗口，或使用下载。');}
    const blob=await new Response(file.stream).blob();check();previewWindow.current?.close();previewWindow.current=preview;for(const url of urls.current)URL.revokeObjectURL(url);urls.current.clear();const url=URL.createObjectURL(new Blob([blob],{type:file.mime}));urls.current.add(url);preview.location.replace(url);
   }else{preview?.close();await saveRemoteFile(presented,signal);}
  }catch(error){preview?.close();if(!signal.aborted)setState(s=>({...s,error:errorText(error)}));}
  finally{if(active.current===controller){active.current=null;setState(s=>({...s,busy:false}));}}
 };
 const current=task?{busy:task.state==='running',owner:task.owner,received:task.received,total:task.total,error:task.error}:state;
 return <><button {...props} type="button" disabled={props.disabled||current.busy} onClick={()=>void run()}>{children}</button>{current.busy&&<small role="status">{current.owner} · {current.total?uiText('{0} / {1} 字节', current.received, current.total):uiText('正在读取文件…')}</small>}{current.error&&<small role="alert">{uiText(current.error)}</small>}</>;
}
