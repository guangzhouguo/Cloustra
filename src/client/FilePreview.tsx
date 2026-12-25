import {uiText} from './language';
import {isPairedRoomAccess} from './computer-scope';
import {RemoteDownload} from './RemoteDownload';
import {useEffect,useRef,useState} from 'react';
import {DetachedFileActions,ToolWindowFrame} from './ToolWindowFrame';
import {useToolWindows} from './ToolWindows';
import {useRegisterToolWindowSource,useToolWindowSource} from './tool-window-sources';
import type {ToolWindowEntry} from './tool-window-state';
import {documentSnapshotLink,type UwDocument} from '../shared/uw-documents';
import {ApiResponseError,ApiTransportError,errorText,getAccessSignal,isLocalContentAccess} from './api';
import {Icon} from './icons';
import {UwDocumentPages} from './UwDocumentPages';
import {TextFileReadOnlyPreview} from './TextFileReadOnlyPreview';
import {documentBase,documentReadBase,openUwDocument} from './uw-document-client';
import {addToMagicSpace,magicDocumentKind,readMagicSpaceTransfer} from './magic-space-client';
import {cachedFilePreview,captureFilePreviewCheck,forgetFilePreview,officePreviewLabel,revalidateFilePreview,type FilePreviewSource} from './file-preview-client';
import {DOCUMENT_READ_CACHE_CLEARED} from './document-read-cache';
import './uw-documents.css';
import './file-preview.css';
import {remoteFileUrl} from '../shared/remote-file-links';

export function FilePreviewHost({threadId,sessionTitle}:{threadId:string;sessionTitle:string;ready?:boolean}) {
  useRegisterToolWindowSource(threadId,sessionTitle);return null;
}
export function FilePreviewWindow({entry,ready}:{entry:ToolWindowEntry;ready:boolean}) {
  const store=useToolWindows(),source=useToolWindowSource(entry.request.owner);
  if(entry.request.kind!=='file-preview')return null;
  return <FilePreview entry={entry} threadId={entry.request.owner.threadId} sessionTitle={source.title} ready={ready&&!source.archived&&!source.unavailable} source={entry.request.source} onClose={()=>store.remove(entry.id)}/>;
}

function FilePreview({entry,threadId,sessionTitle,ready,source,onClose}:{entry:ToolWindowEntry;threadId:string;sessionTitle:string;ready:boolean;source:FilePreviewSource;onClose:()=>void}) {
  const adding=useRef(false);
  const close=useRef(onClose);close.current=onClose;
  const [doc,setDoc]=useState<UwDocument|null>(null),[inSpace,setInSpace]=useState(false),[error,setError]=useState(''),[retry,setRetry]=useState(0),[zoom,setZoom]=useState(100);
  const [savedCopy,setSavedCopy]=useState<{id:string;sourceMissing:boolean}|null>(null);
  const [retainedId,setRetainedId]=useState<string|null>(null);
  const [verification,setVerification]=useState<'checking'|'verified'|'offline'>('checking');
  const [readSnapshot,setReadSnapshot]=useState(true);
  const requestedPage=entry.request.kind==='file-preview'?entry.request.page:undefined;
  const remote='url' in source?remoteFileUrl(source.url):null;
  const remoteOriginal=remote&&requestedPage?`${remote}#page=${requestedPage}`:remote;
  const snapshot='url' in source?documentSnapshotLink(source.url):null;
  const sourceDownload='path' in source?`${documentBase(threadId)}/source/download?${new URLSearchParams({path:source.path})}`:remote||(snapshot&&snapshot.threadId!==threadId)?null:source.url;
  const downloadPath=doc?(doc.nativeDownloadUrl??doc.originalDownloadUrl??`${documentReadBase(doc,readSnapshot)}/original/download`):sourceDownload;
  const unrenderedOffice=doc?.kind==='file'&&!doc.textKind?officePreviewLabel(doc.name):undefined;
  const [page,setPage]=useState(1),[jump,setJump]=useState<{page:number;request:number}|null>(null),jumpClock=useRef(0);
  const pageAnchor=useRef(requestedPage);pageAnchor.current=requestedPage;
  const targetPage=doc?.kind==='pdf'&&requestedPage?Math.min(requestedPage,doc.pageCount):undefined;
  useEffect(()=>{
    if(targetPage===undefined)return;
    setPage(targetPage);setJump({page:targetPage,request:++jumpClock.current});
  },[entry.request,doc?.id,targetPage]);
  useEffect(()=>{
    let cancelled=false,settled=false,cached:UwDocument|undefined;
    const check=captureFilePreviewCheck(threadId,source),access=getAccessSignal(),revoke=()=>{cancelled=true;setDoc(null);setVerification('checking');setError('文件访问权限已变更，请重新连接后打开。');};
    const cacheChanged=()=>{try{check();}catch{cancelled=true;setDoc(null);setVerification('checking');setError('文件缓存或连接已变更，请重新打开。');}};
    // pagehide cancels transfers but preserves authorization/cache. BFCache
    // restoration must reattach to the new transfer signal; logout must not.
    const resume=()=>{if(access.aborted){try{check();setRetry(value=>value+1);}catch{/* Actual revocation stays closed. */}}};
    setDoc(null);setSavedCopy(null);setInSpace(false);setRetainedId(null);setError('');setPage(1);setJump(null);setReadSnapshot(true);setZoom(100);setVerification('checking');
    access.addEventListener('abort',revoke,{once:true});if(access.aborted)revoke();
    window.addEventListener('storage',cacheChanged);window.addEventListener(DOCUMENT_READ_CACHE_CLEARED,cacheChanged);window.addEventListener('pageshow',resume);
    const warm=cachedFilePreview(threadId,source).then(value=>{cached=value;if(!cancelled&&!settled&&value)setDoc(value);}).catch(()=>{});
    void revalidateFilePreview(threadId,source).then(value=>{
      settled=true;if(cancelled)return;
      if(value.redirect&&pageAnchor.current===undefined){close.current();openUwDocument(threadId,{documentId:value.document.id});return;}
      setReadSnapshot(!value.redirect);
      setSavedCopy(value.savedCopyId?{id:value.savedCopyId,sourceMissing:!!value.sourceMissing}:null);
      setRetainedId(value.retainedId);setInSpace(value.inSpace);setDoc(value.document);setVerification('verified');
    }).catch(async cause=>{
      settled=true;await warm;if(cancelled)return;cacheChanged();if(cancelled)return;
      const transient=cause instanceof ApiTransportError||cause instanceof ApiResponseError&&(cause.status>=500||cause.status===408||cause.status===429);
      if(transient&&(cached||cause instanceof ApiTransportError&&isLocalContentAccess())){setDoc(cached??null);setVerification('offline');return;}
      setDoc(null);setError(cause instanceof ApiResponseError&&cause.status===413?'文件超过当前预览处理的大小上限（50 MB），可直接下载原文件。':errorText(cause));
      if(!transient)await forgetFilePreview(threadId,source);
    });
    return()=>{cancelled=true;access.removeEventListener('abort',revoke);window.removeEventListener('storage',cacheChanged);window.removeEventListener(DOCUMENT_READ_CACHE_CLEARED,cacheChanged);window.removeEventListener('pageshow',resume);};
  },[threadId,source,retry]);
  const add=()=>{
    if(!doc||!ready||verification!=='verified'||inSpace||adding.current)return;
    adding.current=true;onClose();addToMagicSpace(threadId,snapshot?{documentId:snapshot.documentId}:retainedId?{documentId:retainedId}:remote?{url:`${documentReadBase(doc,true)}/original/download`}:source,{open:true,edit:true});
  };
  return <ToolWindowFrame entry={entry} title={doc?.name??uiText('文件预览')} subtitle={`${doc?`${magicDocumentKind(doc)} · ${doc.kind==='file'?uiText('原文件'):uiText('{0} 页', doc.pageCount)} · `:''}${sessionTitle}`} ariaLabel={uiText('文件预览：{0}',doc?.name??uiText('正在打开'))} closeLabel={uiText('关闭文件预览')} canDetach={!!doc} onRequestClose={onClose}><div className="uw-document-dialog file-preview-dialog">
    {savedCopy?.sourceMissing&&<p className="file-preview-state">{uiText('原路径的文件已移除，当前显示 M 空间保存的副本。')}</p>}
    {verification==='offline'&&<p className="file-preview-state">{doc&&<span>{uiText('缓存版本')}</span>}<button type="button" onClick={()=>setRetry(value=>value+1)}>{uiText('刷新文件')}</button></p>}
    {doc?.notabilityFormat&&<details className="uw-notability-info"><summary>{uiText('Notability 实验预览 · 加入空间后可批注')}</summary>{doc.notabilityWarnings?.map((warning,index)=><p key={index}>{uiText(warning)}</p>)}</details>}
    {doc&&doc.kind!=='file'&&<nav className="uw-document-toolbar" aria-label={uiText('预览阅读工具')}>
      <button type="button" aria-label={uiText('缩小预览')} disabled={zoom<=50} onClick={()=>setZoom(value=>Math.max(50,value-25))}>−</button>
      <button type="button" onClick={()=>setZoom(100)} aria-label={uiText('恢复预览大小')}>{zoom}%</button>
      <button type="button" aria-label={uiText('放大预览')} disabled={zoom>=400} onClick={()=>setZoom(value=>Math.min(400,value+25))}>+</button>
      <form className="uw-document-page-select" onSubmit={event=>{event.preventDefault();if(Number.isInteger(page)&&page>=1&&page<=doc.pageCount)setJump({page,request:++jumpClock.current});}}><label>{uiText('页')}<input aria-label={uiText('预览页码')} type="number" min={1} max={doc.pageCount} value={page} onChange={event=>setPage(Number(event.target.value))}/></label><span>/ {doc.pageCount}</span><button type="submit">{uiText('跳转')}</button></form>
    </nav>}
    {error?<div className="file-preview-state" role="alert"><p>{uiText(error)}</p><button type="button" onClick={()=>setRetry(value=>value+1)}>{uiText('重新打开预览')}</button></div>
      :doc?.kind==='file'&&(doc.textKind==='md'||doc.textKind==='txt')?<TextFileReadOnlyPreview doc={doc} preview={readSnapshot}/>
      :doc?.kind==='file'?<div className="uw-document-body generic-file-preview">
        <Icon name="file" size={36}/><strong>{doc.name}</strong>
        {unrenderedOffice?<><p role="status">{uiText('未能生成 ')}{unrenderedOffice}{uiText(' 预览。请检查文件是否完整、主机是否已安装办公预览组件，或下载原文件。')}</p>
          {verification==='verified'&&<button type="button" onClick={()=>setRetry(value=>value+1)}>{uiText('重新打开预览')}</button>}</>:<p>{uiText('暂不支持预览此格式，可下载原文件。')}</p>}
      </div>
      :doc?<div className="uw-document-body"><UwDocumentPages key={doc.id} preview={readSnapshot} composed doc={doc} tool="view" color="#ffe066" zoom={zoom} onZoomChange={setZoom} locked edits={[]} onAdd={()=>{}} jump={jump}/></div>:verification==='checking'&&<p className="file-preview-state" role="status">{uiText('正在打开预览…')}</p>}
    {remoteOriginal&&<p className="file-preview-origin"><a href={remoteOriginal} target="_blank" rel="noopener noreferrer">{uiText('在浏览器打开原链接')}</a></p>}
    <footer className="file-preview-footer"><div><small>{doc?(verification!=='verified'?uiText('已缓存'):ready?uiText('预览不会自动加入空间'):uiText('连接恢复后可加入空间')):uiText('下载无需预览成功，也不会自动加入空间')}</small>{downloadPath?<RemoteDownload path={downloadPath} download={doc?.name}>{uiText('下载原文件')}</RemoteDownload>:remote&&<a href={remote} target="_blank" rel="noopener noreferrer" download>{uiText('下载原文件')}</a>}
      <DetachedFileActions entry={entry} onClose={onClose} closeLabel={uiText('关闭文件预览')}/>
    </div>{savedCopy&&inSpace?<button type="button" disabled={!ready||verification!=='verified'} onClick={()=>{onClose();openUwDocument(threadId,{documentId:savedCopy.id});}}>{uiText('打开 M 空间副本')}</button>:doc&&!isPairedRoomAccess()&&<button type="button" className="primary" disabled={!ready||inSpace||verification!=='verified'} onClick={add}>{inSpace?uiText('已在 Magic Space'):savedCopy&&retainedId?uiText('恢复 M 空间副本'):uiText('加入 Magic Space')}</button>}</footer>
  </div></ToolWindowFrame>;
}
