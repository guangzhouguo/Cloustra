import {uiText} from './language';
import {useEffect,useRef,useState} from 'react';
import type {OfficeEditorProps} from './OfficeWorkspace';
import {apiFile,apiSaveNativeDocument,errorText,getAccessSignal} from './api';
import {documentBase,documentMutationFailure,validateDocument} from './uw-document-client';
import {useOfficeSave} from './office-save';
import {usePaintCanvas} from './paint-package';
import {bridgePaintPen,capturePaintSaves,openPaintFile,paintReady,savePaintFile} from './paint-engine';
import './library-image-editor.css';

const stem=(name:string)=>name.replace(/\.[^.]*$/,'');
function waitForCanvas(frame:HTMLIFrameElement,signal:AbortSignal):Promise<void>{
 return new Promise((resolve,reject)=>{
  const stop=()=>{clearInterval(timer);signal.removeEventListener('abort',abort);};
  const abort=()=>{stop();reject(signal.reason);};
  const deadline=Date.now()+60000,timer=setInterval(()=>{
   if(paintReady(frame)){stop();resolve();}
   else if(Date.now()>deadline){stop();reject(Error('PS 画布未启动，请重试并检查浏览器的图形加速。'));}
  },70);
  if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
 });
}

/** The paint engine edits a uniquely named canvas. An export from another
 * engine tab can never replace the library entry, even after switching files. */
export function LibraryImageEditor(props:OfficeEditorProps){
 const path=usePaintCanvas();
 if(!path)return <p role="status">{uiText('正在准备 PS 画布…')}</p>;
 return <LibraryCanvas key={props.doc.threadId+props.doc.id} {...props} enginePath={path}/>;
}
function LibraryCanvas(props:OfficeEditorProps&{enginePath:string}){
 const {doc,locked}=props,callbacks=useRef(props);callbacks.current=props;
 const frame=useRef<HTMLIFrameElement>(null),revision=useRef(-1),inflight=useRef(false);
 const pending=useRef<{requestId:string;file:File;bytes:ArrayBuffer;revision:number}|null>(null);
 const dirtyRef=useRef(false),[dirty,setDirty]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false);
 const controller=useRef<AbortController|null>(null),canvasName=useRef('');
 const [ready,setReady]=useState(false),[issue,setIssue]=useState(''),[retry,setRetry]=useState(0);
 const setChanged=(value:boolean)=>{dirtyRef.current=value;setDirty(value);callbacks.current.onDirtyChange(value);};
 const actions=useRef({save:(_?:File)=>Promise.resolve(false)});
 // Keep the actual canvas (layers and undo) across our own acknowledged saves.
 // Other heads replace a clean canvas only; the parent holds dirty drafts.
 const [source,setSource]=useState(doc);
 useEffect(()=>{if(doc.revision!==source.revision&&doc.revision!==revision.current&&!dirtyRef.current&&!inflight.current)setSource(doc);},[doc,source.revision]);
 useEffect(()=>{
  const ctrl=new AbortController();controller.current=ctrl;
  const signal=AbortSignal.any([ctrl.signal,getAccessSignal()]),el=frame.current!,cleanups:Array<()=>void>=[];
  setReady(false);setIssue('');
  void (async()=>{
   const base=documentBase(source.threadId,source.id),path=base+'/native/download?revision='+source.revision;
   if(source.nativeDownloadUrl!==path)throw Error('图片来源已更改，请重新打开。');
   const [blob]=await Promise.all([apiFile(path,signal),waitForCanvas(el,signal)]);
   signal.throwIfAborted();
   const marker='original-'+crypto.randomUUID(),suffix=source.name.match(/\.(?:png|jpe?g|webp)$/i)?.[0];
   if(!suffix)throw Error('此图片格式无法保存回原件。');
   canvasName.current=marker;
   openPaintFile(el,new File([blob],marker+suffix,{type:blob.type}));
   const win=el.contentWindow!;
   const changed=(e:Event)=>{if(e.isTrusted&&!inflight.current&&!pending.current)setChanged(true);};
   const key=(e:KeyboardEvent)=>{
    if(!e.isTrusted)return;
    if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&e.key.toLowerCase()==='s'){e.preventDefault();e.stopImmediatePropagation();void actions.current.save();}
    else changed(e);
   };
   win.addEventListener('pointerdown',changed,true);win.addEventListener('keydown',key,true);
   cleanups.push(()=>{win.removeEventListener('pointerdown',changed,true);win.removeEventListener('keydown',key,true);},bridgePaintPen(el),
    capturePaintSaves(el,file=>{if(!signal.aborted)void actions.current.save(file);},e=>{if(!signal.aborted)setIssue(errorText(e));},{download:false,acceptName:name=>name===marker+'.psd'}));
   revision.current=source.revision;setReady(true);
  })().catch(e=>{if(!signal.aborted)setIssue(errorText(e));});
  return ()=>{ctrl.abort();for(const dispose of cleanups.reverse())dispose();};
 },[source,retry]);
 const save=async(nativeExport?:File)=>{
  if(inflight.current||locked||!ready||!frame.current||!controller.current)return false;
  if(!dirtyRef.current&&!nativeExport)return true;
  const signal=AbortSignal.any([controller.current.signal,getAccessSignal()]);if(signal.aborted)return false;
  inflight.current=true;setBusy(true);callbacks.current.onBusyChange(true);setIssue('');
  try{
   if(!pending.current){
    const file=nativeExport??await savePaintFile(frame.current,signal);
    if(stem(file.name)!==canvasName.current||!/\.psd$/i.test(file.name))throw Error('请选回刚打开的原件画布，再保存图片。');
    pending.current={file,requestId:crypto.randomUUID(),revision:revision.current,bytes:await file.arrayBuffer()};
   }
   const p=pending.current,path=documentBase(doc.threadId,doc.id)+'/native?revision='+p.revision+'&requestId='+p.requestId;
   const next=validateDocument(await apiSaveNativeDocument(path,p.bytes,p.file.name,'application/octet-stream',signal),doc.threadId,doc.id);
   if(next.kind!=='image'||next.revision<=p.revision)throw Error('原件保存结果待核对。');
   signal.throwIfAborted();revision.current=next.revision;pending.current=null;setUncertain(false);setChanged(false);callbacks.current.onSaved(next);return true;
  }catch(e){if(!signal.aborted){
    const unknown=!!pending.current&&documentMutationFailure(e,uncertain)==='uncertain';
    if(!unknown)pending.current=null;
    setUncertain(unknown);setIssue(errorText(e)+' 当前画布仍保留。');
   }return false;
  }finally{inflight.current=false;if(!signal.aborted){setBusy(false);callbacks.current.onBusyChange(false);}}
 };
 actions.current.save=save;useOfficeSave(save,props.onRegisterSave);
 return <section className="library-image-editor" aria-label={uiText('PS 图片原件编辑器')}>
  <div className="library-image-actions"><button type="button" className="button primary" disabled={!ready||locked||busy||(!dirty&&!uncertain)} onClick={()=>void save()}>{busy?uiText('正在保存…'):uncertain?uiText('核对图片保存'):uiText('保存图片原件')}</button>
   <small>{uiText('保存会合并图层并保留上一版本。JPEG 将重新压缩；原图附带的信息可能不会保留。')}</small>
  </div>
  {issue&&<p role="alert">{issue} {!ready&&<button onClick={()=>setRetry(x=>x+1)}>{uiText('重新打开画布')}</button>}</p>}
  {!ready&&!issue&&<p role="status">{uiText('正在载入原图与 PS 画布…')}</p>}
  <div className="library-image-stage" inert={busy||uncertain||locked||!ready}>
   <iframe key={source.id+':'+source.revision+':'+retry} ref={frame} title={uiText('PhotoCraft 原件画布')} src={props.enginePath}/>
  </div>
 </section>;
}
