import {uiText} from './language';
import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {CachedImage} from './CachedImage';
import {installDocumentZoom} from './document-zoom';

/** Photo gestures change this viewport only; the surrounding page stays put. */
export function ImagePreviewViewport({src,placeholderSrc,name,onError,onLoad,onReadFailure,error}:{src:string;placeholderSrc?:string;name:string;onError:()=>void;onLoad?:()=>void;onReadFailure?:(status:number|undefined,preview:boolean)=>void;error?:ReactNode}){
 const root=useRef<HTMLDivElement>(null),controller=useRef<ReturnType<typeof installDocumentZoom>|null>(null);
 const [zoom,setZoom]=useState(100),currentZoom=useRef(zoom);
 const [bounds,setBounds]=useState({width:0,height:0}),[natural,setNatural]=useState({width:0,height:0});
 const drag=useRef<{id:number;x:number;y:number}|null>(null);
 useLayoutEffect(()=>{
  const element=root.current;if(!element)return;
  const measure=()=>setBounds({width:element.clientWidth,height:element.clientHeight});
  measure();const observer=new ResizeObserver(measure);observer.observe(element);
  return()=>observer.disconnect();
 },[]);
 useEffect(()=>{
  const element=root.current;if(!element)return;
  const zoomer=installDocumentZoom(element,{getZoom:()=>currentZoom.current,onZoom:setZoom,cancelDrawing:()=>{},touchPan:()=>true,contentSelector:'.image-preview-image'});
  controller.current=zoomer;
  return()=>{zoomer.dispose();controller.current=null;};
 },[]);
 useLayoutEffect(()=>{currentZoom.current=zoom;controller.current?.applyZoom();},[zoom]);
 const fit=natural.width&&natural.height?Math.min(1,bounds.width/natural.width,bounds.height/natural.height):0;
 const width=natural.width*fit*zoom/100,height=natural.height*fit*zoom/100;
 const changeZoom=(value:number)=>controller.current?.zoomTo(value);
 const endDrag=()=>{drag.current=null;};
 return <div className="image-preview-viewer">
  <nav className="image-preview-controls" aria-label={uiText('图片缩放工具')}>
   <button type="button" aria-label={uiText('缩小图片')} disabled={!!error||zoom<=50} onClick={()=>changeZoom(zoom-25)}>−</button>
   <output aria-live="polite" aria-label={uiText('图片缩放比例')}>{zoom}%</output>
   <button type="button" aria-label={uiText('放大图片')} disabled={!!error||zoom>=400} onClick={()=>changeZoom(zoom+25)}>+</button>
   <button type="button" disabled={!!error} onClick={()=>changeZoom(100)}>{uiText('适应窗口')}</button>
  </nav>
  <div ref={root} className="image-preview-scroll" role="region" aria-label={uiText('图片移动区域')} onDoubleClick={()=>changeZoom(zoom>100?100:200)}
   onPointerDown={event=>{if(event.pointerType!=='mouse'||event.button!==0)return;drag.current={id:event.pointerId,x:event.clientX,y:event.clientY};event.currentTarget.setPointerCapture(event.pointerId);event.preventDefault();}}
   onPointerMove={event=>{const previous=drag.current;if(!previous||previous.id!==event.pointerId)return;event.currentTarget.scrollLeft+=previous.x-event.clientX;event.currentTarget.scrollTop+=previous.y-event.clientY;drag.current={id:event.pointerId,x:event.clientX,y:event.clientY};}}
   onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
   <div className="image-preview-plane" aria-hidden={!!error} style={{width:Math.max(bounds.width,width),height:Math.max(bounds.height,height)}}>
    <CachedImage className="image-preview-image" src={src} placeholderSrc={placeholderSrc} alt={name} draggable={false} referrerPolicy="no-referrer" style={{width,height,visibility:fit&&!error?'visible':'hidden'}} onReadFailure={onReadFailure} onPlaceholderLoad={event=>setNatural({width:event.currentTarget.naturalWidth,height:event.currentTarget.naturalHeight})} onLoad={event=>{setNatural({width:event.currentTarget.naturalWidth,height:event.currentTarget.naturalHeight});onLoad?.();}} onError={onError}/>
   </div>
   {error&&<div className="image-preview-error">{error}</div>}
  </div>
 </div>;
}
