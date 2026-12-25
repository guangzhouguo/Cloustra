import {uiText} from './language';
import {useUpdateDraft} from './update-documents';
import {MOBILE_VIEWPORT_CHANGE} from './mobile';
import {DocumentLocation} from './DocumentLocation';
import {useLocalDocumentDraft} from './use-local-document-draft';
import {DocumentDraftStatus} from './DocumentDraftStatus';
import {isLibraryWorkspace} from '../shared/office-workspace';
import {BackButton} from './BackButton';
import {useEffect,useRef,useState} from 'react';
import {OfficeFrameClient,officeFrameUrl,prepareOfficeFrame} from './office-frame-client';
import {readOfficeFile} from './document-reads';
import {apiSaveDocx,errorText} from './api';
import {documentBase,documentMutationFailure,validateDocument} from './uw-document-client';
import type {OfficeEditorProps} from './OfficeWorkspace';
import './office-rich.css';
import {useOfficeSave} from './office-save';

export function DocxWorkspace(props:OfficeEditorProps&{onLightweight:()=>void;onLayoutReady?:()=>void;onStartupFailure?:()=>void}){
  const {doc,locked,onDone}=props;
  const localDraft=useLocalDocumentDraft(doc),draftIO=useRef(localDraft);draftIO.current=localDraft;
  const [bytes,setBytes]=useState<Promise<Uint8Array>|null>(null),[error,setError]=useState(''),[warning,setWarning]=useState(''),[dirty,setDirty]=useState(false),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[reload,setReload]=useState(0),[ready,setReady]=useState(false),[focused,setFocused]=useState(true);
  const mobile=!!props.onLayoutReady;
  const [frameKey,setFrameKey]=useState(0);
  const [frameUrl,setFrameUrl]=useState('');
  const [theme,setTheme]=useState<'dark'|'light'>(()=>document.documentElement.dataset.theme==='dark'?'dark':'light');
  const frame=useRef<HTMLIFrameElement>(null),editor=useRef<OfficeFrameClient|null>(null),actions=useRef({save:()=>{}}),callbacks=useRef(props),mounted=useRef(true),saving=useRef(false),savedRevision=useRef('');
  const attempt=useRef<{requestId:string;revision:number;bytes:ArrayBuffer}|null>(null);
  const startupRetries=useRef(0),startupFailure=useRef<(message:string)=>void>(()=>{});
  callbacks.current=props;
  useEffect(()=>{startupRetries.current=0;},[doc.id,doc.threadId]);
  useEffect(()=>{mounted.current=true;const observer=new MutationObserver(()=>setTheme(document.documentElement.dataset.theme==='dark'?'dark':'light'));observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});return()=>{mounted.current=false;observer.disconnect();};},[]);
  useEffect(()=>{
    const key=`${doc.id}:${doc.revision}`;
    if(savedRevision.current===key)return;
    let cancelled=false;setBytes(null);setFrameUrl('');editor.current=null;setReady(false);setError('');setWarning('');setDirty(false);setUncertain(false);attempt.current=null;callbacks.current.onDirtyChange(false);
    const reading=readOfficeFile(doc).then(file=>file.arrayBuffer()).then(value=>new Uint8Array(value));
    void reading.catch(error=>{if(!cancelled){setError(errorText(error));callbacks.current.onStartupFailure?.();}});
    setFrameKey(value=>value+1);setBytes(reading); // Start the frame and file transfer together, not sequentially.
    const url=officeFrameUrl(window.location.pathname)+(reload?`?office-retry=${reload}`:'');
    void prepareOfficeFrame(url,window.location.origin).then(()=>{if(!cancelled)setFrameUrl(url);});
    return()=>{cancelled=true;};
  },[doc.id,doc.threadId,doc.revision,reload]);
  useEffect(()=>{
    const target=frame.current?.contentWindow;if(!bytes||!frameUrl||!target)return;
    let opened=false;
    const failed=(message:string,automatic=false)=>{
      clearTimeout(timer);
      // Before boot there is no editable document or draft to discard.
      if(automatic&&startupRetries.current===0){startupRetries.current++;setReload(value=>value+1);}
      else {setError(message);if(!opened)callbacks.current.onStartupFailure?.();}
    };
    // Slow independent downloads must not be reported as a failed editor at 30 seconds.
    const timer=setTimeout(()=>failed('Word 编辑器加载超时，请重试加载或切换轻量模式。'),mobile?120000:30000);
    startupFailure.current=failed;
    const bridge=new OfficeFrameClient(target,window.location.origin,{bytes,title:doc.name,theme,locked}, {
      ready:()=>{opened=true;clearTimeout(timer);setReady(true);setError('');callbacks.current.onLayoutReady?.();},
      change:()=>{if(!saving.current){setDirty(true);callbacks.current.onDirtyChange(true);draftIO.current.schedule(async()=>({kind:'word',bytes:new Uint8Array(await bridge.save())}));}},
      save:()=>actions.current.save(),warning:setWarning,error:message=>failed(message),startupError:message=>failed(message,true),
    });
    editor.current=bridge;const receive=(event:MessageEvent)=>bridge.receive(event);window.addEventListener('message',receive);bridge.probe();
    return()=>{clearTimeout(timer);window.removeEventListener('message',receive);bridge.dispose();if(editor.current===bridge)editor.current=null;if(startupFailure.current===failed)startupFailure.current=()=>{};};
  },[bytes,frameUrl]);
  useEffect(()=>{
    const sync=()=>editor.current?.state(theme,busy||uncertain||locked,document.documentElement.dataset.mobileKeyboard==='true');
    sync();window.addEventListener(MOBILE_VIEWPORT_CHANGE,sync);
    return()=>window.removeEventListener(MOBILE_VIEWPORT_CHANGE,sync);
  },[theme,busy,uncertain,locked,frameUrl]);
  useEffect(()=>{
    if(!ready)return;
    const bridge=editor.current;if(!bridge)return;
    callbacks.current.onRegisterWordAssistance?.({snapshot:()=>bridge.snapshotDocument(),undoLast:()=>bridge.undoAssistance(),exportFile:async()=>new File([await bridge.save()],doc.name,{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}),apply:async(suggestion,previewId)=>{
      if(saving.current||callbacks.current.locked)throw Error('请等待保存完成后再应用建议。');
      await bridge.applyWord(suggestion,previewId);
    }});
    return()=>callbacks.current.onRegisterWordAssistance?.(null);
  },[ready,bytes,frameUrl]);
  const save=async()=>{
    if(!editor.current||!ready||saving.current||locked)return false;
    if(!dirty)return true;
    saving.current=true;setBusy(true);callbacks.current.onBusyChange(true);setError('');
    try{
      // Lock editing before serializing. Unknown outcomes retain the exact original bytes and ID.
      const request=attempt.current??{requestId:crypto.randomUUID(),revision:doc.revision,bytes:await editor.current.save()};
      if(request.bytes.byteLength>50*1024*1024)throw Error('编辑后的文件超过 50 MB。');
      attempt.current=request;await draftIO.current.persist({kind:'word',bytes:new Uint8Array(request.bytes)});
      const path=`${documentBase(doc.threadId,doc.id)}/native?requestId=${request.requestId}&revision=${request.revision}`;
      const next=validateDocument(await apiSaveDocx(path,request.bytes),doc.threadId,doc.id);
      if(next.revision<=request.revision)throw Error('保存版本未更新，请核对同一次保存。');
      if(mounted.current){savedRevision.current=`${next.id}:${next.revision}`;attempt.current=null;editor.current?.markSaved();setDirty(false);setUncertain(false);callbacks.current.onDirtyChange(false);callbacks.current.onSaved(next);void draftIO.current.clear().catch(()=>{});}
      return mounted.current;
    }catch(error){if(mounted.current){const unknown=attempt.current!==null&&documentMutationFailure(error,uncertain)==='uncertain';setUncertain(unknown);if(!unknown)attempt.current=null;setError(`${errorText(error)} 修改仍保留在编辑器中。`);}return false;}
    finally{saving.current=false;if(mounted.current){setBusy(false);callbacks.current.onBusyChange(false);}}
  };
 const restoreDraft=(mode?:'update')=>{const saved=localDraft.recovery;if(saved?.document.revision!==doc.revision)return;if(saved.payload.kind==='office'){props.onLightweight();return;}if(saved.payload.kind!=='word')return;setReady(false);setBytes(Promise.resolve(new Uint8Array(saved.payload.bytes)));setFrameKey(v=>v+1);setDirty(true);callbacks.current.onDirtyChange(true);localDraft.adopt(mode);if(mode!=='update')localDraft.schedule(()=>saved.payload);};
 useUpdateDraft(doc,localDraft,ready&&!locked&&!busy&&!uncertain,dirty,restoreDraft);
  useOfficeSave(save,props.onRegisterSave);
  actions.current.save=()=>void save();
  return <section className={`office-rich${focused?' is-focused':''}`} aria-label={uiText('Word 排版编辑器')}>
    <div className="office-rich-actions"><BackButton className="office-rich-back" onClick={onDone}>{isLibraryWorkspace(doc.threadId)?uiText('关闭原件'):uiText('浏览与批注')}</BackButton><button className="primary" disabled={!ready||!dirty||busy||locked} onClick={()=>void save()}>{busy?uiText('正在保存与更新预览…'):uncertain?uiText('核对同一次保存'):uiText('保存 Word')}</button><button type="button" className="office-rich-focus" aria-pressed={focused} onClick={()=>setFocused(value=>!value)}>{focused?uiText('退出专注'):uiText('专注编辑')}</button><>{props.onAssist&&<button type="button" onClick={props.onAssist}>{uiText('会话辅助')}</button>}</><small>{!ready?uiText('尚未打开'):dirty?uiText('有未保存修改'):uiText('已保存')}</small><details className="office-rich-note"><summary>{uiText('更多')}</summary><div className="office-rich-options"><button type="button" disabled={dirty||busy||locked} onClick={props.onLightweight}>{uiText('切换轻量模式')}</button><p>{uiText('直接在纸张上选中文字、调整格式或插入表格和图片。常用字体按需载入；未提供的字体会使用替代显示。复杂排版请在保存后核对页面。')}</p></div></details></div>
    <DocumentLocation doc={doc}/>
  <DocumentDraftStatus {...localDraft} revision={doc.revision} onDismiss={()=>void localDraft.dismiss()} onRestore={restoreDraft}/>
    {ready&&warning&&<small className="office-font-warning" role="status">{uiText(warning)}</small>}
    {error&&<p role="alert" className="office-content-error">{uiText(error)}{!ready&&!dirty&&<><button onClick={()=>setReload(value=>value+1)}>{uiText('重试')}</button><button onClick={props.onLightweight}>{uiText('使用轻量模式')}</button></>}</p>}
    {!ready&&!error&&!mobile&&<p className="office-load-status" role="status">{reload?uiText('正在重新加载 Word 编辑器…'):uiText('正在准备文档，首次打开需要下载编辑组件…')}</p>}
    {bytes&&frameUrl&&<iframe key={frameKey} ref={frame} className="office-rich-surface" onLoad={()=>editor.current?.probe()} title={uiText('Word 可视化编辑')} src={frameUrl} onError={event=>{if(event.currentTarget===frame.current)startupFailure.current('Word 编辑页面加载失败，请重试加载。');}} inert={busy||uncertain||locked||undefined}/>}

  </section>;
}
