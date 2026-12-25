import {uiText} from './language';
import type {DraftPicker} from './DraftClipboard';
import {RemoteDownload} from './RemoteDownload';
import {useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {CodexDraftFile} from './codex-sync';
import {DraftMagicSpaceButton} from './ComposerMagicFiles';
import {Icon} from './icons';
import {UwDocumentPages} from './UwDocumentPages';
import {documentBase} from './uw-document-client';
import {magicDocumentKind} from './magic-space-client';
import {draftProgress} from './draft-progress';
import './uw-documents.css';
import './file-preview.css';
import './composer-file-drop.css';

export function DraftFilePreview({file,onClose}:{file:CodexDraftFile;onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null),[zoom,setZoom]=useState(100),doc=file.document;
 useEffect(()=>{const element=dialog.current;element?.showModal();return()=>element?.close();},[]);
 if(!doc)return null;
 return <dialog ref={dialog} className="uw-document-dialog file-preview-dialog codex-draft-file-preview" aria-label={uiText('文件预览：{0}', file.name)} onClose={event=>{if(!event.currentTarget.open)onClose();}} onClick={event=>{if(event.target===event.currentTarget)dialog.current?.close();}}>
  <header><Icon name="file" size={22}/><div><strong>{file.name}</strong><small>{magicDocumentKind(doc)}{uiText(' · 待发送附件')}</small></div><button type="button" autoFocus aria-label={uiText('关闭文件预览')} onClick={()=>dialog.current?.close()}><Icon name="close" size={20}/></button></header>
  {doc.kind==='file'?<div className="uw-document-body generic-file-preview"><Icon name="file" size={36}/><strong>{file.name}</strong><p>{uiText('此文件将随消息发送。')}</p></div>:<div className="uw-document-body"><UwDocumentPages doc={doc} tool="view" color="#ffe066" zoom={zoom} onZoomChange={setZoom} locked edits={[]} onAdd={()=>{}} jump={null}/></div>}
  <footer className="file-preview-footer"><div><small>{uiText('附件保留在当前消息草稿中')}</small><RemoteDownload path={`${documentBase(doc.threadId,doc.id)}/original/download`} download={file.name}>{uiText('下载原文件')}</RemoteDownload></div><DraftMagicSpaceButton threadId={doc.threadId} document={doc}/></footer>
 </dialog>;
}

export function CodexDraftFiles({files,onRemove,onRetry,pick,offline}:{offline?:boolean;pick?:DraftPicker;files:readonly CodexDraftFile[];onRetry?(id:string):void;onRemove(id:string):void}){
  const [selectedId,setSelectedId]=useState<string|null>(null),selected=files.find(file=>file.id===selectedId);
  useEffect(()=>{if(selectedId&&!selected)setSelectedId(null);},[selectedId,selected]);
  if(!files.length)return null;
  return <div className="codex-draft-files" aria-label={uiText('待发送文件')}>{files.map(file=>{
    const progress=file.state==='uploading'?draftProgress(file.name,file.progress,offline):undefined;
    return <div className="codex-draft-file" key={file.id}>
    {pick?.(file,'文件')}
    <button type="button" className="codex-draft-file-open" aria-label={uiText('预览文件 {0}', file.name)} disabled={file.state!=='ready'||!file.document} onClick={()=>setSelectedId(file.id)}>
    <span className="draft-file-icon" style={progress?.style} data-transferring={!!progress||undefined}><Icon name="file" size={20}/></span>
    <span className="codex-draft-file-info"><strong title={file.name}>{file.name}</strong>
    <small role={file.state==='failed'?'alert':'status'}>{file.state==='ready'?file.centerSource||uiText('已上传 · 随消息发送'):file.state==='failed'?uiText(file.error||'上传失败'):progress?.label}</small></span></button>
    {file.state==='failed'&&file.sourceFile&&onRetry&&<button type="button" className="draft-upload-retry"
      aria-label={uiText('重试上传 {0}',file.name)} onClick={()=>onRetry(file.id)}>{uiText('重试')}</button>}
    {progress&&<span className="draft-file-meter" style={progress.style} {...progress.meter}/>}
    <button type="button" className="icon-button" aria-label={uiText('移除文件 {0}', file.name)} onClick={()=>onRemove(file.id)}><Icon name="close" size={14}/></button>
  </div>;})}{selected&&createPortal(<DraftFilePreview key={selected.id} file={selected} onClose={()=>setSelectedId(null)}/>,document.body)}</div>;
}
