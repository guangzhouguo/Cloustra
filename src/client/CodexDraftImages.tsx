import {uiText} from './language';
import {DraftMagicSpaceButton} from './ComposerMagicFiles';
import {CachedImage} from './CachedImage';
import {ImagePreviewViewport} from './ImagePreviewViewport';
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import type { CodexDraftImage } from './codex-sync';
import { consoleDownloadBridge } from './DesktopTransferProgress';
import { Icon } from './icons';
import './codex-draft-images.css';
import './synced-images.css';

import {draftProgress} from './draft-progress';
import type {DraftPicker} from './DraftClipboard';

// Clicking the photo or its toolbar while composing should keep the current
// caret/selection. Keyboard navigation can still focus each button normally.
function keepComposerFocus(event:MouseEvent<HTMLElement>) {
  const active=event.currentTarget.ownerDocument.activeElement;
  if(event.button===0 && active?.matches('.codex-composer textarea') &&
    event.currentTarget.closest('.main')?.contains(active))event.preventDefault();
}

function DraftImage({ image, onRetry, onRemove, onOpen, expanded, pick, offline }: { expanded:boolean; offline?:boolean;pick?:DraftPicker; image: CodexDraftImage; onRetry?: (id:string)=>void; onRemove: (id: string) => void; onOpen: (id: string) => void; }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = image.attachment?.url || image.previewUrl;
  const uploading=image.state==='uploading';
  const progress=draftProgress(image.name,image.progress,offline);
  const retry=image.state==='failed'&&image.sourceFile&&onRetry;
  return <div className={`codex-draft-image ${image.state}`} style={uploading?progress.style:undefined} title={image.error || image.name}>
    <button type="button" className="codex-draft-image-open" aria-label={uiText('放大查看 {0}', image.name)} aria-expanded={expanded} onMouseDown={keepComposerFocus} onClick={() => onOpen(image.id)}>{failedSrc === src ? <span className="codex-draft-image-placeholder"><Icon name="file" size={20}/></span> : <CachedImage src={src} alt={image.name} onError={() => setFailedSrc(src)}/>}</button>
    <button type="button" className="codex-draft-image-remove" aria-label={uiText('移除图片 {0}', image.name)} onClick={() => onRemove(image.id)}><Icon name="close" size={12}/></button>
    {pick?.(image,'图片')}
    {retry?<button type="button" className="codex-draft-image-state draft-upload-retry" aria-label={uiText('重试上传 {0}',image.name)}
      onMouseDown={keepComposerFocus} onClick={()=>retry(image.id)}>{uiText('重试')}</button>:
      (image.state==='failed'||uploading)&&<span className="codex-draft-image-state">{uploading?progress.label:uiText('上传失败')}</span>}
    {uploading&&<span className="codex-draft-image-progress" {...progress.meter}><span/></span>}
  </div>;
}

export function DraftImagePreview({image,onClose,threadId,viewport}:{image:CodexDraftImage;onClose:()=>void;threadId?:string;viewport?:HTMLElement|null}) {
  const dialog=useRef<HTMLDialogElement>(null),[failedSrc,setFailedSrc]=useState<string|null>(null);
  const src=image.attachment?.url||image.previewUrl;
  useLayoutEffect(()=>{
    const panel=dialog.current,main=viewport?.parentElement;
    if(!panel||!main||!viewport)return;
    // Stay in this session's transcript even when the composer grows or the
    // keyboard, transfer queue or split view changes the available space.
    const place=()=>{
      panel.style.setProperty('--photo-space',viewport.offsetHeight+'px');
      panel.style.bottom=(main.clientHeight-viewport.offsetTop-viewport.offsetHeight)+'px';
    };
    place();
    const resize=new ResizeObserver(place);
    resize.observe(main);
    resize.observe(viewport);
    return()=>resize.disconnect();
  },[viewport]);
  useEffect(()=>{
    const panel=dialog.current;
    if(!panel)return;
    const owner=viewport?.parentElement??panel;
    const escape=(event:KeyboardEvent)=>{
      if(event.key!=='Escape'||event.isComposing||event.defaultPrevented)return;
      const target=event.target as HTMLElement|null;
      if(target&&(panel.contains(target)||target.closest('.codex-composer'))){
        event.preventDefault();
        panel.close();
      }
    };
    owner.addEventListener('keydown',escape);
    return()=>owner.removeEventListener('keydown',escape);
  },[viewport]);
  return <dialog open ref={dialog} className="synced-image-preview codex-draft-preview" aria-label={uiText('图片预览：{0}', image.name)} onMouseDown={keepComposerFocus} onClose={onClose}>
    <div className="synced-image-preview-content">
      <div className="synced-image-preview-heading"><span>{image.name}</span>{threadId&&image.state==='ready'&&image.attachment?.url&&<DraftMagicSpaceButton threadId={threadId} url={image.attachment.url}/>}<button type="button" aria-label={uiText('关闭图片预览')} onClick={()=>dialog.current?.close()}><Icon name="close" size={20}/></button></div>
      <ImagePreviewViewport key={src} src={src} name={image.name} onLoad={()=>setFailedSrc(null)} onError={()=>setFailedSrc(src)} error={failedSrc===src?<div className="synced-image-unavailable"><Icon name="file" size={20}/><span>{uiText('图片暂不可用')}{image.state==='uploading'&&<small>{uiText('上传完成后会自动显示。')}</small>}</span></div>:undefined}/>
    </div>
  </dialog>;
}

export function CodexDraftImages({ images, onRetry, onRemove, threadId, pick, offline, active=true, viewport }: {
  images: readonly CodexDraftImage[]; onRetry?: (id:string)=>void; onRemove: (id:string)=>void; threadId?:string; pick?:DraftPicker;
  offline?:boolean; active?:boolean; viewport?:HTMLElement|null;
}) {
  const [preview,setPreview]=useState<{id:string;threadId?:string}|null>(null);
  const selected=active&&preview&&preview.threadId===threadId?images.find(image=>image.id===preview.id):undefined;
  useEffect(()=>{if(preview&&!selected)setPreview(null);},[preview,selected]);
  const toggle=(id:string)=>setPreview(selected?.id===id?null:{id,threadId});
  if (!images.length) return null;
  const toolbarUpload=!!consoleDownloadBridge()?.uploads;
  const uploading = images.filter(image => image.state === 'uploading').length;
  const failed = images.filter(image => image.state === 'failed');
  return <div className="codex-draft-images-wrap">
    <div className="codex-draft-images" role="group" aria-label={uiText('待发送的图片')}>{images.map(image => <DraftImage offline={offline} pick={pick} key={image.id} image={image} onRetry={onRetry} onRemove={onRemove} expanded={selected?.id===image.id} onOpen={toggle}/>)}</div>
    {uploading > 0 && images.length>1 && !toolbarUpload && <p className="codex-image-upload-status" role="status">{offline&&images.filter(image=>image.state==='uploading').every(image=>image.progress?.phase==='queued')?uiText('已选图片，等待连接'):uiText('正在上传图片 · {0}/{1} 张已就绪', images.length - uploading - failed.length, images.length)}</p>}
    {failed.length > 0 && <p className="codex-image-upload-error" role="alert">{uiText(failed[0].error || '图片上传失败。')}</p>}
    {selected&&createPortal(<DraftImagePreview key={selected.id} viewport={viewport} threadId={threadId} image={selected} onClose={()=>setPreview(null)}/>,viewport?.parentElement??document.body)}
  </div>;
}
