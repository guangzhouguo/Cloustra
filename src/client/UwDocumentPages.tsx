import {uiText} from './language';
import {documentSurfaceVisible,watchDocumentSurface} from './app-surface-visibility';
import {PdfOriginalPage} from './PdfOriginalPage';
import {computerStorageKey} from './computer-scope';
import {DocumentQualityQueue,watchVisibleDocumentPages} from './document-quality';
import {documentReadCache} from './document-read-cache';
import {useToolWindowEnvironment} from './tool-window-environment';
import {DocumentObjectSurface,objectTool} from './DocumentObjectSurface';
import {MOBILE_VIEWPORT_CHANGE} from './mobile';
import {inkSamples} from './document-ink-input';
import {LiveDocumentInk} from './document-ink-live';
import {defaultDocumentPen,inkPoint,inkPath,type DocumentPen} from './document-ink';
import {CachedImage} from './CachedImage';
import {documentPagePath,readDocumentPage,readDocumentSizes} from './document-reads';
import {memo,useCallback,useMemo,useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type PointerEvent as ReactPointerEvent} from 'react';
import type {UwDocument,UwDocumentObject,UwDocumentEdit,UwDocumentPage,UwDocumentPageSize,UwDocumentRect,UwDocumentMark,UwDocumentComment,UwDocumentPoint} from '../shared/uw-documents';
import {apiDocumentSource,apiGet,errorText,getAccessSignal} from './api';
import {DocumentDrawing,documentAssetUrl,documentReadBase,documentReadRevision,documentPoint,validateDocumentPage,validateDocumentPageSizes,watchDocumentPages,type DocumentTool} from './uw-document-client';
import {CommentMarkers} from './UwDocumentComments';
import {installDocumentZoom} from './document-zoom';

function originalPaths(imageUrl:string){
  const path=imageUrl+(imageUrl.includes('?')?'&':'?')+'quality=original';
  return {path,pdfPath:path.replace(/\/pages\/\d+\/image/,'/pages/1/image')};
}

async function cachedOriginalSource(doc:UwDocument,imageUrl:string){
  const {path,pdfPath}=originalPaths(imageUrl);
  if(doc.kind==='pdf'&&path!==pdfPath){
    const shared=await documentReadCache.read<Blob>(pdfPath);
    if(shared?.type==='application/pdf')return shared;
  }
  return documentReadCache.read<Blob>(path);
}

const rectStyle=(rect:UwDocumentRect):CSSProperties=>({left:`${rect.x*100}%`,top:`${rect.y*100}%`,width:`${rect.width*100}%`,height:`${rect.height*100}%`});
export const EditOverlay=memo(function EditOverlay({edit,page}:{edit:UwDocumentEdit;page:UwDocumentPage}) {
  if(edit.type==='ink'&&(edit.strokeWidth!==undefined||edit.points?.some(p=>p.width!==undefined)))return <svg className="uw-document-ink" viewBox={`0 0 ${page.width} ${page.height}`} preserveAspectRatio="none"><path d={inkPath(edit,page.width,page.height)} fill={edit.color??'#d24d43'} fillRule="nonzero"/></svg>;
  if(edit.type==='ink')return <svg className="uw-document-ink" viewBox="0 0 1000 1000" preserveAspectRatio="none"><polyline points={edit.points?.map(point=>`${point.x*1000},${point.y*1000}`).join(' ')} fill="none" stroke={edit.color??'#d24d43'} strokeWidth="2" vectorEffect="non-scaling-stroke"/></svg>;
  if(!edit.rect)return null;
  if(edit.type==='highlight')return <span className="uw-document-highlight" style={{...rectStyle(edit.rect),backgroundColor:edit.color??'#ffe066',opacity:.32}}/>;
  if(edit.type==='rect')return <span className="uw-document-rect" style={{...rectStyle(edit.rect),borderColor:edit.color??'#d24d43'}}/>;
  const original=edit.type==='replaceText'?page.blocks.find(block=>block.id===edit.blockId)?.rect:null;
  return <>{original&&<span className="uw-document-original-mask" style={rectStyle(original)}/>}<span className="uw-document-text-overlay" style={{...rectStyle(edit.rect),color:edit.color??'#202720',fontSize:`${(edit.fontSize??14)/page.width*100}cqw`}}>{edit.text}</span></>;
});

type CommentProps={marks?:UwDocumentMark[];comments?:UwDocumentComment[];selectedComment?:string|null;onCommentSelect?:(id:string)=>void};
type InkProps={pen?:DocumentPen;fingerDrawing?:boolean;objects?:UwDocumentObject[];onObjectsChange?:(objects:UwDocumentObject[],removed?:string[])=>void;onTextEdit?:(edit:UwDocumentEdit)=>void};
type CancelDrawing = (reason?: 'layout') => void;
type PageGesture = {surface:HTMLDivElement;rect:DOMRect;time:number;pressure:number};
function sameDrawingSurface({surface,rect}:PageGesture) {
  const current=surface.getBoundingClientRect();
  return current.left===rect.left&&current.top===rect.top&&current.width===rect.width&&current.height===rect.height;
}
type PageProps=CommentProps&InkProps&{preview?:boolean;background:boolean;doc:UwDocument;size:UwDocumentPageSize;geometryPending:boolean;near:boolean;visible:boolean;foreground:boolean;qualityQueue:DocumentQualityQueue;tool:DocumentTool;color:string;zoom:number;locked:boolean;edits:UwDocumentEdit[];onAdd:(edit:UwDocumentEdit)=>void;cancellations:Set<CancelDrawing>};
function DocumentPageCanvas({objects=[],onObjectsChange,onTextEdit,pen=defaultDocumentPen,fingerDrawing=false,preview=false,background,doc,size,geometryPending,near,visible,foreground,qualityQueue,tool,color,zoom,locked,edits,onAdd,cancellations,marks=[],comments=[],selectedComment=null,onCommentSelect}:PageProps) {
  const environment=useToolWindowEnvironment();
  const readKey=documentPagePath(doc,size.page,preview,background);
  const [loaded,setLoaded]=useState<{key:string;page:UwDocumentPage}|null>(null),[error,setError]=useState(''),[retry,setRetry]=useState(0),[imageReady,setImageReady]=useState(false);
  const [quality,setQuality]=useState<{key:string;mode:'preview'|'loading'|'original'|'error';failure?:string}>({key:readKey,mode:'preview'});
  const qualityMode=quality.key===readKey?quality.mode:'preview';
  const [failedDirect,setFailedDirect]=useState<string|null>(null);
  const sourceBytes=size.sourceBytes??0;
  const adaptive=doc.kind==='image'&&Number.isSafeInteger(sourceBytes)&&sourceBytes>0;
  // Avoid a second transfer for small files while bounding the decoded pixel footprint.
  const directOriginal=adaptive&&sourceBytes<=512*1024&&size.width*size.height<=2*1024*1024&&failedDirect!==readKey;
  const [original,setOriginal]=useState<{key:string;url:string;blob:Blob}|null>(null),originalRef=useRef<{key:string;url:string;resolve?:()=>void;reject?:(error:Error)=>void;release?:()=>void}|null>(null),manual=useRef<(()=>void)|null>(null),currentReadKey=useRef(readKey);currentReadKey.current=readKey;
  const highReady=qualityMode==='original'&&visible&&foreground&&original?.key===readKey;
  const surfaceReady=imageReady||highReady,surfaceError=highReady?'':error;
  const dropOriginal=useCallback(()=>{const item=originalRef.current;originalRef.current=null;if(item){item.release?.();URL.revokeObjectURL(item.url);item.reject?.(new DOMException('Cancelled','AbortError'));}setOriginal(null);},[]);
  const [stroke,setStroke]=useState<UwDocumentEdit|null>(null),drawing=useRef(new DocumentDrawing());
  const frame=useRef<{view:Window;id:number}|null>(null),liveCanvas=useRef<HTMLCanvasElement>(null),live=useRef<LiveDocumentInk|null>(null),queued=useRef<UwDocumentPoint[]>([]),input=useRef<PageGesture|null>(null),committing=useRef(false);
  const clearLive=()=>{live.current?.clear();queued.current=[];input.current=null;committing.current=false;};
  const flushInk=()=>{live.current?.append(queued.current,pen.width);queued.current=[];};
  useLayoutEffect(()=>{if(committing.current)clearLive();},[edits]);
  const clearFrame=()=>{if(frame.current!==null){frame.current.view.cancelAnimationFrame(frame.current.id);frame.current=null;}};
  const currentPage=loaded?.key===readKey?loaded.page:null;
  // After a rotation, wait for the new geometry before allowing marks on the page.
  const page=geometryPending&&currentPage&&(size.width!==currentPage.width||size.height!==currentPage.height)?null:currentPage;
  useEffect(()=>{
    const cancel:CancelDrawing=reason=>{
      const gesture=input.current;
      // A save notice can resize the scroll container while the page under the pen stays put.
      if(reason==='layout'&&gesture&&sameDrawingSurface(gesture))return;
      clearFrame();drawing.current.cancel();clearLive();setStroke(null);
    };
    cancellations.add(cancel);
    return()=>{cancellations.delete(cancel);clearFrame();drawing.current.cancel();clearLive();};
  },[cancellations,environment.window]);
  useLayoutEffect(()=>{clearFrame();drawing.current.cancel();clearLive();setStroke(null);},[doc.revision,tool,zoom,locked,pen.width,pen.style,pen.smoothing,fingerDrawing,size.width,size.height]);
  useEffect(()=>{
    if(!near){setImageReady(false);return;}
    if(!foreground||page)return;
    const controller=new AbortController();setError('');setImageReady(false);
    void readDocumentPage(doc,size.page,preview,background,size).then(value=>{if(!controller.signal.aborted)setLoaded({key:readKey,page:value});}).catch(error=>{if(!controller.signal.aborted)setError(errorText(error));});
    return()=>controller.abort();
  },[readKey,near,retry,foreground]);
  const pageKey=`${doc.threadId}:${doc.id}:${size.page}`;
  const [warmKey,setWarmKey]=useState<string|null>(null);
  useEffect(()=>{
    let cancelled=false;const access=getAccessSignal();setWarmKey(null);
    if(!directOriginal&&page&&visible&&foreground&&!access.aborted)void cachedOriginalSource(doc,page.imageUrl).then(blob=>{if(blob&&!cancelled&&!access.aborted)setWarmKey(readKey);}).catch(()=>{});
    return()=>{cancelled=true;};
  },[readKey,page?.imageUrl,visible,foreground,directOriginal]);
  const warm=warmKey===readKey,qualityReady=!directOriginal&&!!page&&(imageReady||warm);

  const loadOriginal=useCallback(async(signal:AbortSignal,fresh=false)=>{
    if(!page)return;
    setQuality({key:readKey,mode:'loading'});
    let abort:(()=>void)|undefined,release:(()=>void)|undefined;
    const {path,pdfPath}=originalPaths(page.imageUrl);
    let stage:'read'|'paint'='read';
    let discardCached:(()=>Promise<void>)|undefined;
    try{
      const cached=fresh?undefined:await cachedOriginalSource(doc,page.imageUrl);
      signal.throwIfAborted();
      const blob=cached??await apiDocumentSource(path,signal);
      signal.throwIfAborted();
      const cachePath=blob.type==='application/pdf'?pdfPath:path;
      const checkCache=documentReadCache.captureReadCheck(cachePath);
      release=documentReadCache.retainUsage(cachePath);
      if(cached)discardCached=()=>{checkCache();return documentReadCache.invalidate([cachePath]);};
      stage='paint';
      await new Promise<void>((resolve,reject)=>{
        dropOriginal();const item={key:readKey,url:URL.createObjectURL(blob),resolve,reject,release};release=undefined;originalRef.current=item;
        abort=()=>{if(originalRef.current===item){dropOriginal();if(currentReadKey.current===readKey)setQuality({key:readKey,mode:'preview'});}reject(new DOMException('Cancelled','AbortError'));};signal.addEventListener('abort',abort,{once:true});
        setOriginal({key:readKey,url:item.url,blob});
      });
      // Store only sources the viewer has actually decoded and painted.
      signal.throwIfAborted();
      checkCache();
      if(!cached)await documentReadCache.remember(cachePath,blob).catch(()=>{});
    }catch(error){
      if(!signal.aborted&&currentReadKey.current===readKey){
        // Older releases could persist an unreadable source before its first paint.
        if(discardCached)await discardCached();
        if(!signal.aborted&&currentReadKey.current===readKey)setQuality({key:readKey,mode:'error',failure:stage==='paint'?'高清内容显示失败':'高清文件读取失败'});
      }
      throw error;
    }
    finally{release?.();if(abort)signal.removeEventListener('abort',abort);}
  },[readKey,page?.imageUrl,doc.kind,dropOriginal]);
  useEffect(()=>qualityQueue.schedule({documentKey:`${doc.threadId}:${doc.id}`,pageKey,visible,foreground,previewReady:qualityReady,cached:warm,load:loadOriginal}),[qualityQueue,pageKey,readKey,visible,foreground,qualityReady,warm,loadOriginal]);
  useEffect(()=>{if(!visible||!foreground){manual.current?.();manual.current=null;dropOriginal();setQuality({key:readKey,mode:'preview'});}},[visible,foreground,readKey,dropOriginal]);
  useEffect(()=>()=>{manual.current?.();manual.current=null;dropOriginal();},[readKey,dropOriginal]);
  useEffect(()=>{const access=getAccessSignal(),revoke=()=>{manual.current?.();manual.current=null;qualityQueue.suppress(pageKey);dropOriginal();setQuality({key:readKey,mode:'preview'});setImageReady(false);};access.addEventListener('abort',revoke,{once:true});return()=>access.removeEventListener('abort',revoke);},[readKey,pageKey,qualityQueue,dropOriginal]);
  const changeQuality=()=>{
    manual.current?.();manual.current=null;
    if(qualityMode==='original'){qualityQueue.suppress(pageKey);dropOriginal();setQuality({key:readKey,mode:'preview'});}
    else manual.current=qualityQueue.request({documentKey:`${doc.threadId}:${doc.id}`,pageKey,visible,foreground,previewReady:!!page,load:signal=>loadOriginal(signal,qualityMode==='error')});
  };
  const originalPainted=()=>{
    const item=originalRef.current;
    if(!item||item.url!==original?.url||item.key!==currentReadKey.current)return;
    setQuality({key:readKey,mode:'original'});
    item.resolve?.();item.resolve=undefined;item.reject=undefined;
  };
  const originalFailed=()=>{
    const item=originalRef.current;
    if(!item||item.url!==original?.url||item.key!==currentReadKey.current)return;
    if(item.reject)item.reject(new Error('原文件显示失败'));
    else setQuality({key:readKey,mode:'error',failure:'高清内容显示失败'});
    dropOriginal();
  };
  const point=(event:Pick<PointerEvent,'clientX'|'clientY'|'pressure'|'pointerType'>,rect:DOMRect)=>{
    const value=documentPoint(event.clientX,event.clientY,rect);
    return tool==='ink'&&doc.inkVersion===1?inkPoint(value,pen,event.pressure,event.pointerType):value;
  };
  const begin=(event:ReactPointerEvent<HTMLDivElement>)=>{
    if(!near||!page||!surfaceReady||surfaceError||locked||!['ink','highlight','rect'].includes(tool)||event.button!==0||event.isPrimary===false||(event.pointerType==='touch'&&!fingerDrawing)||(event.target as Element).closest('button'))return;
    if(!inkSamples(event.nativeEvent).length)return;
    clearLive();const rect=event.currentTarget.getBoundingClientRect();
    const preview=drawing.current.begin(event.pointerId,size.page,tool==='ink'?'ink':'highlight',color,point(event,rect),tool==='ink'&&doc.inkVersion===1?pen:undefined,size,event.timeStamp);if(!preview)return;
    input.current={surface:event.currentTarget,rect,time:event.timeStamp,pressure:event.pressure};
    event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);
    if(tool==='ink'&&doc.inkVersion===1&&liveCanvas.current){live.current=new LiveDocumentInk(liveCanvas.current,size);live.current.begin(rect,color);live.current.append(preview.points??[],pen.width);}
    else setStroke(tool==='rect'?{...preview,type:'rect'}:preview);
  };
  const end=(event:ReactPointerEvent<HTMLDivElement>,reason:'up'|'cancel'|'lost'='up')=>{
    if(!drawing.current.matches(event.pointerId))return;
    clearFrame();
    const current=input.current;
    // A pointer can be released before the next resize observer callback.
    if(reason==='cancel'||reason==='lost'&&tool!=='ink'||!current||!sameDrawingSurface(current)){drawing.current.cancel();clearLive();setStroke(null);return;}
    // The release pressure is often zero even though the last drawn segment wasn't.
    const release={clientX:event.clientX,clientY:event.clientY,pressure:event.pressure||current.pressure,pointerType:event.pointerType};
    // Capture can end before pointerup. Keep the sampled path without adding
    // synthetic coordinates from lostpointercapture or closing an open stroke.
    const valid=reason==='up'&&event.timeStamp>=current.time&&inkSamples(event.nativeEvent).length>0;
    let edit=valid?drawing.current.finish(event.pointerId,point(release,current.rect),size.page,event.timeStamp):drawing.current.finishAtLast(event.pointerId,size.page);
    // A Pencil tap can intentionally place a dot. A finger resting on the page
    // should not create a comment, even when pressure produced duplicate points.
    if(edit?.type==='ink'&&(!valid||event.pointerType!=='pen')&&!edit.points?.some((p,_,points)=>p.x!==points[0].x||p.y!==points[0].y))edit=null;
    setStroke(null);
    flushInk();input.current=null;committing.current=!!edit&&!locked;
    if(!committing.current)clearLive();
    if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
    if(edit&&!locked)onAdd(tool==='rect'?{...edit,type:'rect'}:edit);
  };
  return <section className="uw-document-sheet" data-document-page={size.page} style={{width:`${zoom}%`}} aria-label={uiText('第 {0} 页', size.page)}>
    <div className="uw-document-page-label">{uiText('第 ')}{size.page} / {doc.pageCount}{uiText(' 页 ')}{near&&!directOriginal&&<button type="button" disabled={!page||qualityMode==='loading'} aria-busy={qualityMode==='loading'} onClick={changeQuality}>{qualityMode==='original'?uiText('切回预览'):qualityMode==='loading'?uiText('正在加载…'):qualityMode==='error'?(doc.kind==='image'?uiText('重试原图'):uiText('重试高清页')):doc.kind==='image'?uiText('加载原图'):uiText('加载高清页')}</button>}{qualityMode==='error'&&<small role="status">{quality.failure??uiText('高清内容显示失败')}{uiText('，预览与批注保留')}</small>}</div>
    <div className={`uw-document-page tool-${tool}`} style={{aspectRatio:`${size.width}/${size.height}`}} onPointerDown={begin} onPointerMove={event=>{
      if(!drawing.current.matches(event.pointerId))return;
      const current=input.current;if(!current)return;
      let batch:PointerEvent[]=[];try{batch=event.nativeEvent.getCoalescedEvents?.()??[];}catch{/* Some WebKit versions expose a throwing method. */}
      for(const sample of inkSamples(event.nativeEvent,batch,current.time)){
        const next=drawing.current.sample(event.pointerId,point(sample,current.rect),false,sample.timeStamp);
        if(next&&tool==='ink'&&doc.inkVersion===1)queued.current.push(next);
        current.time=sample.timeStamp;current.pressure=sample.pressure;
      }
      if(frame.current===null){const pointerId=event.pointerId,view=environment.window;frame.current={view,id:view.requestAnimationFrame(()=>{frame.current=null;if(tool==='ink'&&doc.inkVersion===1)flushInk();else{const preview=drawing.current.preview(pointerId);setStroke(preview&&tool==='rect'?{...preview,type:'rect'}:preview);}})};}
    }} onPointerUp={event=>end(event)} onPointerCancel={event=>end(event,'cancel')} onLostPointerCapture={event=>end(event,'lost')}>
      {near&&page&&<CachedImage key={`${page.imageUrl}:${retry}`} className={directOriginal&&imageReady?'uw-document-preview-image uw-document-original-image is-ready':highReady?'uw-document-preview-image is-covered':'uw-document-preview-image'} src={page.imageUrl+(directOriginal?'&quality=original':adaptive?'&quality=compact':'')} alt={uiText('{0} 第 {1} 页', doc.name, size.page)} draggable={false} onLoad={()=>{setImageReady(true);setError('');}} onError={()=>{setImageReady(false);if(directOriginal)setFailedDirect(readKey);else setError('这页图片暂不可用。');}}/>}
      {visible&&foreground&&page&&original?.key===readKey&&(original.blob.type==='application/pdf'
        ?<PdfOriginalPage blob={original.blob} page={size.page} className={`uw-document-original-image${highReady?' is-ready':''}`} onLoad={originalPainted} onError={originalFailed}/>
        :<img key={original.url} className={`uw-document-original-image${highReady?' is-ready':''}`} src={original.url} alt={uiText('{0} 第 {1} 页{2}', doc.name, size.page, doc.kind==='image'?uiText('原图'):uiText('高清页'))} draggable={false} onLoad={originalPainted} onError={originalFailed}/>)}

      {near&&page&&edits.filter(edit=>edit.page===size.page&&!(objectTool(tool)&&onObjectsChange&&objects.some(object=>object.id===edit.id))).map((edit,index)=><EditOverlay key={index} edit={edit} page={page}/>)}
      {near&&page&&surfaceReady&&objectTool(tool)&&onObjectsChange&&<DocumentObjectSurface key={`${doc.id}:${doc.revision}:${size.page}`} page={page} kind={doc.kind} objects={objects.filter(object=>object.page===size.page)} tool={tool} color={color} fingerDrawing={fingerDrawing} locked={locked} render={object=><EditOverlay edit={object} page={page}/>} onChange={onObjectsChange} onAdd={onAdd} onTextEdit={onTextEdit??(()=>{})} cancellations={cancellations}/>}
      {near&&page&&stroke&&<EditOverlay edit={stroke} page={page}/>}
      <canvas ref={liveCanvas} width={0} height={0} className="uw-document-ink-live" aria-hidden="true"/>
      {near&&page&&surfaceReady&&onCommentSelect&&<CommentMarkers page={size.page} marks={marks} comments={comments} selected={selectedComment} onSelect={onCommentSelect}/>}
      {surfaceError?<div className="uw-document-page-status" role="alert"><span>{uiText(surfaceError)}</span><button type="button" onClick={()=>{setLoaded(null);setError('');setImageReady(false);setRetry(value=>value+1);}}>{uiText('重试第 ')}{size.page}{uiText(' 页')}</button></div>:near&&(!page||!surfaceReady)?<div className="uw-document-page-status" role="status">{uiText('正在读取第 ')}{size.page}{uiText(' 页…')}</div>:!near?<div className="uw-document-page-status">{uiText('第 ')}{size.page}{uiText(' 页')}</div>:null}
    </div>
  </section>;
}

const emptyPageSizes:UwDocumentPageSize[]=[];
export function UwDocumentPages({objects,onObjectsChange,onTextEdit,fitPage=false,pen=defaultDocumentPen,fingerDrawing=false,preview=false,composed=false,doc,tool,color,zoom,onZoomChange,locked,edits,onAdd,jump,marks,comments,selectedComment,onCommentSelect}:CommentProps&InkProps&{preview?:boolean;composed?:boolean;fitPage?:boolean;doc:UwDocument;tool:DocumentTool;color:string;zoom:number;onZoomChange:(zoom:number)=>void;locked:boolean;edits:UwDocumentEdit[];onAdd:(edit:UwDocumentEdit)=>void;jump:{page:number;request:number}|null}) {
  const environment=useToolWindowEnvironment();
  const qualityLifetime=useMemo(()=>({queue:new DocumentQualityQueue({delayMs:1000,maxConcurrent:2}),epoch:0}),[doc.id,environment.document]);
  useEffect(()=>{qualityLifetime.epoch++;return()=>{const epoch=++qualityLifetime.epoch;queueMicrotask(()=>{if(qualityLifetime.epoch===epoch)qualityLifetime.queue.dispose();});};},[qualityLifetime]);
  const [foreground,setForeground]=useState(()=>documentSurfaceVisible(environment.document)),[visible,setVisible]=useState<Set<number>>(()=>new Set());
  useEffect(()=>{
    setForeground(documentSurfaceVisible(environment.document));
    return watchDocumentSurface(environment.document,setForeground);
  },[environment.document]);
  const root=useRef<HTMLDivElement>(null),cancellations=useRef(new Set<CancelDrawing>()),measuredGeometry=useRef<string|null>(null);
  const inputSettings=useRef({tool,fingerDrawing});inputSettings.current={tool,fingerDrawing};
  const zoomSettings=useRef({zoom,onZoomChange}),zoomController=useRef<ReturnType<typeof installDocumentZoom>|null>(null);
  const [fitZoom,setFitZoom]=useState(100);const displayZoom=fitPage?fitZoom:zoom;
  const background=!preview&&!composed&&doc.documentFormat==='ink-v1';
  const sizeScope=computerStorageKey(`${documentReadBase(doc,preview)}:${background?'background':'pages'}:${doc.kind}:${doc.pageCount}`);
  const sizeRevision=documentReadRevision(doc,background),access=getAccessSignal();
  const [loadedSizes,setLoadedSizes]=useState<{scope:string;revision:number;access:AbortSignal;pages:UwDocumentPageSize[]}|null>(null);
  const previousSizes=loadedSizes?.scope===sizeScope&&loadedSizes.access===access?loadedSizes:null;
  const currentSizes=previousSizes?.revision===sizeRevision;
  // A PDF save may keep its geometry. Page data and pixels still come from the new revision.
  // Images require current source sizes for choosing the download quality.
  const sizes=previousSizes&&(currentSizes||doc.kind==='pdf')?previousSizes.pages:emptyPageSizes;
  const [error,setError]=useState(''),[retry,setRetry]=useState(0),[near,setNear]=useState<Set<number>>(()=>new Set([1]));
  useLayoutEffect(()=>{
    const element=root.current;if(!element)return;
    const pageGeometry=sizes.map(size=>`${size.page}:${size.width}:${size.height}`).join(';');
    const measure=()=>{
      const size=sizes.find(value=>value.page===jump?.page)??sizes[0];if(!size)return;
      const style=environment.window.getComputedStyle(element),width=element.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight),height=element.clientHeight-parseFloat(style.paddingTop)-parseFloat(style.paddingBottom)-48;
      const rect=element.getBoundingClientRect(),geometry=[rect.left,rect.top,rect.width,rect.height,width,height,style.padding,style.borderWidth,pageGeometry].join('|');
      if(measuredGeometry.current!==geometry){measuredGeometry.current=geometry;for(const cancel of cancellations.current)cancel('layout');}
      setFitZoom(Math.max(5,Math.min(100,height*size.width/size.height/Math.max(1,width)*100)));
    };
    measure();let frame:number|null=null;const observer=new ResizeObserver(()=>{if(frame===null)frame=environment.window.requestAnimationFrame(()=>{frame=null;measure();});});observer.observe(element);environment.window.addEventListener(MOBILE_VIEWPORT_CHANGE,measure);return()=>{if(frame!==null)environment.window.cancelAnimationFrame(frame);observer.disconnect();environment.window.removeEventListener(MOBILE_VIEWPORT_CHANGE,measure);};
  },[sizes,jump?.page,environment.window]);
  useEffect(()=>{
    if(!root.current)return;
    const controller=installDocumentZoom(root.current,{
      getZoom:()=>zoomSettings.current.zoom,
      touchPan:()=>inputSettings.current.tool!=='view'&&!inputSettings.current.fingerDrawing,
      onZoom:value=>zoomSettings.current.onZoomChange(value),
      cancelDrawing:()=>{for(const cancel of cancellations.current)cancel();},
    });
    zoomController.current=controller;
    return()=>{controller.dispose();zoomController.current=null;};
  },[doc.id,doc.revision,environment.document]);
  useLayoutEffect(()=>{zoomSettings.current={zoom:displayZoom,onZoomChange};zoomController.current?.applyZoom();},[displayZoom,onZoomChange]);
  useEffect(()=>{
    const clear=()=>setLoadedSizes(null);
    access.addEventListener('abort',clear,{once:true});
    return()=>access.removeEventListener('abort',clear);
  },[access]);
  useEffect(()=>{
    if(!foreground||currentSizes)return;
    const controller=new AbortController();setError('');
    void readDocumentSizes(doc,preview,background).then(pages=>{
      if(!controller.signal.aborted&&!access.aborted)setLoadedSizes({scope:sizeScope,revision:sizeRevision,access,pages});
    }).catch(error=>{if(!controller.signal.aborted&&!access.aborted)setError(errorText(error));});
    return()=>controller.abort();
  },[sizeScope,sizeRevision,access,foreground,currentSizes,retry]);
  useEffect(()=>{if(!root.current||!sizes.length)return;return watchVisibleDocumentPages(root.current,entries=>setVisible(previous=>{const next=new Set(previous);for(const item of entries){if(item.visible)next.add(item.page);else next.delete(item.page);}return next.size===previous.size&&[...next].every(value=>previous.has(value))?previous:next;}));},[doc.id,sizes,environment.document]);
  useEffect(()=>{if(!root.current||!sizes.length)return;return watchDocumentPages(root.current,entries=>setNear(previous=>{const next=new Set(previous);for(const item of entries){if(item.near)next.add(item.page);else next.delete(item.page);}return next.size===previous.size&&[...next].every(value=>previous.has(value))?previous:next;}));},[doc.id,doc.revision,sizes,environment.document]);
  useEffect(()=>{
    if(!jump||!sizes.length||!root.current)return;
    const element=root.current.querySelector<HTMLElement>(`[data-document-page="${jump.page}"]`);if(!element)return;
    for(const cancel of cancellations.current)cancel();
    root.current.scrollTo({top:root.current.scrollTop+element.getBoundingClientRect().top-root.current.getBoundingClientRect().top-8,behavior:'instant'});
  },[jump?.request,sizes.length]);
  return <div ref={root} className="uw-document-canvas-scroll" onScroll={()=>{for(const cancel of cancellations.current)cancel();}} aria-label={uiText('文件连续阅读区')}>
    {error&&<div className="uw-document-error" role="alert">{uiText(error)} <button type="button" onClick={()=>setRetry(value=>value+1)}>{uiText('重新读取页面列表')}</button></div>}
    {!sizes.length&&!error&&<p className="uw-document-loading">{uiText('正在读取页面列表…')}</p>}
    {sizes.filter(size=>size.page<=doc.pageCount).map(size=><DocumentPageCanvas key={documentPagePath(doc,size.page,preview,background)} objects={objects} onObjectsChange={onObjectsChange} onTextEdit={onTextEdit} pen={pen} fingerDrawing={fingerDrawing} preview={preview} background={background} doc={doc} size={size} geometryPending={!currentSizes} near={near.has(size.page)} visible={visible.has(size.page)} foreground={foreground} qualityQueue={qualityLifetime.queue} tool={tool} color={color} zoom={displayZoom} locked={locked} edits={edits} onAdd={onAdd} cancellations={cancellations.current} marks={marks} comments={comments} selectedComment={selectedComment} onCommentSelect={onCommentSelect}/>) }
  </div>;
}
