import {uiText} from './language';
import {sessionFileTarget} from './session-file-target';
import {CachedImage} from './CachedImage';
import {ImagePreviewViewport} from './ImagePreviewViewport';
import { computerBasePath } from './computer-scope';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SessionImage,SessionItem } from '../shared/types';
import { Icon } from './icons';
import { UwDocumentScope,openUwDocument } from './uw-document-client';
import { addToMagicSpace, MAGIC_SPACE_DRAG_TYPE } from './magic-space-client';
import {resolveMagicSpaceDocument} from './file-preview-client';
import {apiGet,errorText,getAccessSignal} from './api';
import './synced-images.css';

export const ImageMessageScope=createContext<{id:string;turnId?:string}|null>(null);

/** Native images use the projector; receipt-backed uploads use their exact,
 * authenticated upload ID until native history has caught up. */
export function syncedImageUrl(value: string | undefined,uploaded=false): string | null {
  return typeof value === 'string' && (/^\/api\/session-images\/[A-Za-z0-9_-]+$/.test(value)||uploaded&&/^\/api\/attachments\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) ? value : null;
}

function UnavailableImage({ name }: { name: string }) {
  return <span className="synced-image-unavailable"><Icon name="file" size={19}/><span>{uiText('图片暂不可用')}<small>{name}</small></span></span>;
}

function ImageThumbnail({image,uploaded=false}:{image:SessionImage;uploaded?:boolean}) {
  const threadId=useContext(UwDocumentScope);
  const [failed, setFailed] = useState(false);
  const [open,setOpen]=useState(false),[renewed,setRenewed]=useState<string>();
  const original=syncedImageUrl(image.url,uploaded),url=renewed??original;
  if(image.pending&&!url)return <span className="synced-image-unavailable" role="status"><Icon name="file" size={19}/><span>{uiText('图片正在加载')}<small>{image.name}</small></span></span>;
  if (!url || image.unavailable) {
    const path=image.sourceUrl?.startsWith('/')&&!image.sourceUrl.startsWith('/api/')?image.sourceUrl:null;
    return <span {...sessionFileTarget(threadId,path?{path}:{url:url??''})}><UnavailableImage name={image.name}/></span>;
  }
  const thumbnail=image.thumbnail||uploaded?url+'?quality=thumbnail':url;
  return <>
  <button {...sessionFileTarget(threadId,{url})} type="button" className="synced-image-thumbnail" aria-label={uiText('放大查看 {0}', image.name)} title={threadId?uiText('{0} · 可拖入 Magic Space', image.name):image.name} draggable={!!threadId} onDragStart={event=>{if(!threadId)return;event.dataTransfer.setData(MAGIC_SPACE_DRAG_TYPE,JSON.stringify({computer:computerBasePath(),threadId,source:{url}}));event.dataTransfer.effectAllowed='copy';}} onClick={() => setOpen(true)}>
    <CachedImage src={thumbnail} thumbnailOf={thumbnail!==url?url:undefined} alt={image.name} loading="lazy" decoding="async" referrerPolicy="no-referrer" style={failed?{display:'none'}:undefined} onLoad={()=>setFailed(false)} onError={() => setFailed(true)}/>{failed&&<UnavailableImage name={image.name}/>}
  </button>
  {open&&createPortal(<ImagePreview image={image} threadId={threadId} url={url} onRenew={setRenewed}
    placeholderSrc={original&&(image.thumbnail||uploaded)?original+'?quality=thumbnail':undefined}
    onClose={()=>setOpen(false)}/>,document.body)}
  </>;
}

function ImagePreview({image,threadId,url,placeholderSrc,onRenew,onClose}:{
  image:SessionImage;threadId:string|null;url:string;placeholderSrc?:string;onRenew:(url:string)=>void;onClose:()=>void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const origin=useContext(ImageMessageScope);
  const [failed,setFailed]=useState<'thumbnail'|'missing'|null>(null);
  const [renewing,setRenewing]=useState(false);
  const tried=useRef(false);
  const [checking,setChecking]=useState(!!threadId),[lookupError,setLookupError]=useState(''),[retry,setRetry]=useState(0);
  const close=useRef(onClose);close.current=onClose;
  // A history refresh can return exactly the same URL. Let the document
  // lookup settle first, so the expired and renewed reads cannot overlap.
  const renewable=!!threadId&&!!origin?.turnId&&url.startsWith('/api/session-images/')&&/^[a-f0-9]{32}$/.test(image.id);
  function renewIfExpired(status?:number){
    if(status!==404||tried.current||!renewable)return;
    tried.current=true;setRenewing(true);
  }
  useEffect(()=>{
    if(!renewing||!threadId||!origin?.turnId)return;
    const cancel=new AbortController(),signal=AbortSignal.any([cancel.signal,getAccessSignal()]);
    const query=new URLSearchParams({turnId:origin.turnId,itemId:origin.id,imageId:image.id});
    void apiGet<{threadId:string;image:SessionImage}>(`/api/apps/codex/sessions/${encodeURIComponent(threadId)}/history?${query}`,signal).then(result=>{
      if(signal.aborted)return;
      const fresh=result.threadId===threadId&&result.image?.id===image.id&&syncedImageUrl(result.image.url);
      if(!fresh)return;
      // Re-registering the same source can produce the same opaque URL.
      onRenew(fresh);setFailed(null);setLookupError('');setChecking(true);setRetry(n=>n+1);
    }).catch(error=>{if(!signal.aborted)setLookupError(errorText(error));})
      .finally(()=>{if(!signal.aborted)setRenewing(false);});
    return()=>cancel.abort();
  },[renewing,threadId,origin?.id,origin?.turnId,image.id,onRenew]);
  useEffect(()=>{
    if(!threadId){setChecking(false);return;}
    let cancelled=false;setChecking(true);setLookupError('');
    void Promise.resolve().then(()=>cancelled?null:resolveMagicSpaceDocument(threadId,{url})).then(existing=>{
      if(cancelled)return;
      if(existing){close.current();openUwDocument(threadId,{documentId:existing.id});}
      else setChecking(false);
    }).catch(error=>{if(!cancelled){setLookupError(errorText(error));setChecking(false);renewIfExpired(error?.status);}});
    return()=>{cancelled=true;};
  },[threadId,url,retry]);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="synced-image-preview" aria-label={uiText('图片预览：{0}', image.name)} onClose={event => {
    // StrictMode can reopen the dialog before a cleanup close event arrives.
    if (!event.currentTarget.open) onClose();
  }} onClick={event => {
    if (event.target === event.currentTarget) dialog.current?.close();
  }}>
    <div className="synced-image-preview-content">
      <div className="synced-image-preview-heading">
        <span>{image.name}</span>
        {renewing||checking?<small role="status">{uiText('正在打开…')}</small>:failed||lookupError?
          <button className="synced-image-edit" type="button" title={uiText(lookupError)} onClick={()=>{tried.current=false;setFailed(null);setChecking(!!threadId);setRetry(n=>n+1);}}>{uiText('重试打开')}</button>:
          threadId&&<button className="synced-image-edit" type="button" onClick={()=>{onClose();addToMagicSpace(threadId,{url},{open:true,edit:true});}}>{uiText('加入 Magic Space')}</button>}
        <button type="button" autoFocus aria-label={uiText('关闭图片预览')} onClick={() => dialog.current?.close()}><Icon name="close" size={20}/></button>
      </div>
      {failed==='thumbnail'&&!renewing&&<small role="status">{uiText('原图暂不可用，已显示缩略图')}</small>}
      {!(renewable&&(checking||renewing))&&<ImagePreviewViewport key={url+':'+retry} src={url} placeholderSrc={placeholderSrc} name={image.name}
        onLoad={()=>setFailed(null)} onError={()=>setFailed('missing')}
        onReadFailure={(status,preview)=>{setFailed(preview?'thumbnail':'missing');renewIfExpired(status);}}
        error={failed==='missing'&&!renewing?<UnavailableImage name={image.name}/>:undefined}/>}
    </div>
  </dialog>;
}

export function SyncedImages({ images, inline = false,uploaded=false }: { images: SessionImage[]; inline?: boolean;uploaded?:boolean }) {
  const threadId=useContext(UwDocumentScope);
  if (!images.length) return null;
  const Gallery = inline ? 'span' : 'div';
  return <Gallery className={`synced-images${inline ? ' synced-images-inline' : ''}`} role="group" aria-label={uiText('消息图片')}>
    {images.map(image => <ImageThumbnail key={`${threadId}:${image.id}:${image.url || ''}`} image={image} uploaded={uploaded}/>)}
  </Gallery>;
}

// Preserve the tool record as the preview origin when switching images.
export function GeneratedArtwork({items}:{items?:Pick<SessionItem,'id'|'turnId'|'images'>[]}){
  const [selected,select]=useState<string>();
  if(!items?.length)return null;
  const choices=items.flatMap(item=>(item.images??[]).map(image=>({item,image,key:JSON.stringify([item.turnId,item.id,image.id])})));
  const current=choices.find(choice=>choice.key===selected)??choices[0];
  if(!current)return null;
  return <div className="conversation-generated-images">
    <ImageMessageScope.Provider value={current.item}>
      <SyncedImages images={[current.image]}/>
    </ImageMessageScope.Provider>
    {choices.length>1&&<div className="generated-image-choices" role="group" aria-label={uiText('消息图片')}>
      {choices.map(({key,image},index)=>{
        const url=syncedImageUrl(image.url);
        return <button type="button" key={key} title={image.name} aria-label={uiText('图片 {0}',index+1)}
          aria-pressed={key===current.key} onClick={()=>select(key)}>
          {url&&!image.unavailable?<CachedImage src={image.thumbnail?url+'?quality=thumbnail':url} thumbnailOf={image.thumbnail?url:undefined}
            loading="lazy" decoding="async" alt=""/>:<Icon name="file" size={18}/>}
        </button>;
      })}
    </div>}
  </div>;
}
