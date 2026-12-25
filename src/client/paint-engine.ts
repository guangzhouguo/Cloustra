import {validatePaintFile} from './paint-library';
import {isPaintEnginePath} from './paint-package';

export {PAINT_ENGINE_URL} from './paint-package';
type EngineWindow=Window & typeof globalThis;
/** Only our pinned, same-origin iframe is a bridge target. No document data or
 * auth is exposed to a remote website or a cross-frame message listener. */
function surface(frame:HTMLIFrameElement):{win:EngineWindow;canvas:HTMLCanvasElement}{
  const win=frame.contentWindow as EngineWindow|null;
  if(!win||new URL(win.location.href).origin!==location.origin||!isPaintEnginePath(win.location.pathname))throw Error('画布尚未就绪。');
  const canvas=win.document.querySelector<HTMLCanvasElement>('#photocraft_canvas');
  if(!canvas||win.document.getElementById('photocraft_loading'))throw Error('画布正在启动，请稍候。');
  return {win,canvas};
}
export function paintReady(frame:HTMLIFrameElement):boolean {try{surface(frame);return true;}catch{return false;}}
/** eframe 0.36 consumes mousemove for position but PointerEvents for buttons;
 * PhotoCraft separately consumes the original pen events for pressure/tilt.
 * Feed position directly so a pen never waits for browser compatibility events.
 * Do not turn the pen into a mouse: that would clear PhotoCraft's pressure feed. */
export function bridgePaintPen(frame:HTMLIFrameElement):()=>void {
  const {win,canvas}=surface(frame),forwarded=new WeakSet<Event>();
  let active:PointerEvent|null=null,penOwnsMouse=false;
  const stop=(event:Event)=>{event.preventDefault();event.stopImmediatePropagation();};
  const move=(event:PointerEvent)=>{
    const input=new win.MouseEvent('mousemove',{bubbles:true,cancelable:true,view:win,clientX:event.clientX,clientY:event.clientY,buttons:event.buttons,button:event.button,ctrlKey:event.ctrlKey,shiftKey:event.shiftKey,altKey:event.altKey,metaKey:event.metaKey});
    forwarded.add(input);canvas.dispatchEvent(input);
  };
  const penMoves=(event:PointerEvent)=>{
    let samples:PointerEvent[]=[];
    try{samples=event.getCoalescedEvents?.()??[];}catch{/* Older WebKit may expose an unavailable API. */}
    // Recover recent hardware samples synchronously. No timer or extra frame:
    // native painting batches these positions once per frame, preserving pressure.
    // Bound catch-up after a stalled tab so stale samples cannot block fresh input.
    for(const sample of samples.slice(-64)){
      if(!Number.isFinite(sample.clientX)||!Number.isFinite(sample.clientY))continue;
      if(sample.clientX===event.clientX&&sample.clientY===event.clientY&&sample.pressure===event.pressure&&
        (sample.tiltX??0)===(event.tiltX??0)&&(sample.tiltY??0)===(event.tiltY??0)&&(sample.twist??0)===(event.twist??0))continue;
      const input=new win.PointerEvent('pointermove',{bubbles:true,cancelable:true,view:win,
        pointerType:'pen',pointerId:event.pointerId,isPrimary:event.isPrimary,buttons:event.buttons,button:event.button,
        clientX:sample.clientX,clientY:sample.clientY,pressure:sample.pressure,tiltX:sample.tiltX,tiltY:sample.tiltY,twist:sample.twist,
        ctrlKey:event.ctrlKey,shiftKey:event.shiftKey,altKey:event.altKey,metaKey:event.metaKey});
      move(input);forwarded.add(input);canvas.dispatchEvent(input);
    }
    move(event);
  };
  const release=()=>{
    const last=active;if(!last)return;active=null;
    const input=new win.PointerEvent('pointerup',{bubbles:true,cancelable:true,view:win,pointerType:'pen',pointerId:last.pointerId,isPrimary:true,clientX:last.clientX,clientY:last.clientY,buttons:0,button:0,pressure:0});
    forwarded.add(input);canvas.dispatchEvent(input);
  };
  const pointer=(event:PointerEvent)=>{
    if(forwarded.has(event))return;
    if(event.pointerType!=='pen'){
      if(active&&event.target===canvas){stop(event);return;}
      if(event.pointerType==='mouse'||event.type==='pointerdown')penOwnsMouse=false;
      return;
    }
    if(event.target!==canvas&&event.pointerId!==active?.pointerId)return;
    penOwnsMouse=true;event.preventDefault();
    if(event.type==='pointerdown'){
      active=event;canvas.focus({preventScroll:true});
      try{canvas.setPointerCapture(event.pointerId);}catch{/* Synthetic input has no browser capture. */}
      move(event);
    }else if(event.type==='pointermove'){
      if(active)active=event;
      penMoves(event);
    }else if(event.type==='pointerup'){
      move(event);active=null;
    }else if(event.type==='pointercancel'||event.type==='lostpointercapture')release();
    // Let the original PointerEvent reach the native pressure/tilt listener.
  };
  const mouse=(event:MouseEvent)=>{if(penOwnsMouse&&!forwarded.has(event)&&event.target===canvas)stop(event);};
  const touch=(event:TouchEvent)=>{
    const stylus=Array.from(event.changedTouches??[]).some(t=>(t as Touch&{touchType?:string}).touchType==='stylus');
    if(event.target===canvas&&(active||stylus))stop(event);
  };
  const pointers=['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'] as const;
  const touches=['touchstart','touchmove','touchend','touchcancel'] as const;
  for(const type of pointers)win.addEventListener(type,pointer,{capture:true,passive:false});
  for(const type of touches)win.addEventListener(type,touch,{capture:true,passive:false});
  win.addEventListener('mousemove',mouse,{capture:true,passive:false});win.addEventListener('blur',release);
  return()=>{release();for(const type of pointers)win.removeEventListener(type,pointer,true);for(const type of touches)win.removeEventListener(type,touch,true);win.removeEventListener('mousemove',mouse,true);win.removeEventListener('blur',release);};
}
/** Native menus are drawn inside a wider iframe in tools mode. Tell them the
 * actually visible rectangle so their contents remain reachable on a phone. */
export function bridgePaintVisibleArea(frame:HTMLIFrameElement):()=>void {
  const {win}=surface(frame),viewport=frame.parentElement;
  if(!viewport)return()=>{};
  const update=()=>{
    (win as EngineWindow&{macButlerVisibleRect:string}).macButlerVisibleRect=JSON.stringify([viewport.scrollLeft,viewport.scrollTop,viewport.clientWidth,viewport.clientHeight]);
    win.dispatchEvent(new win.Event('mac-butler-region'));
  };
  const observer=new ResizeObserver(update);observer.observe(viewport);
  viewport.addEventListener('scroll',update,{passive:true});update();
  return()=>{observer.disconnect();viewport.removeEventListener('scroll',update);};
}
/** The pinned desktop UI does not consistently activate egui controls from
 * touch. In the explicit tools view, translate a single finger into mouse
 * input. Drawing mode and pen input retain the engine's native event stream. */
export function bridgePaintToolTouch(frame:HTMLIFrameElement):()=>void {
  const {win,canvas}=surface(frame),touchAction=canvas.style.touchAction;
  const viewport=frame.parentElement;
  let active:number|null=null,last={x:0,y:0},menuDrag:{x:number;y:number;left:number;moved:boolean}|null=null;
  canvas.style.touchAction='none';
  // This eframe version listens to mousemove, but pointerdown/pointerup for
  // mouse buttons. Sending mousedown/up alone only changes hover, never clicks.
  const mouse=(type:'mousemove'|'pointerdown'|'pointerup',x:number,y:number,buttons:number)=>{
    const options={bubbles:true,cancelable:true,clientX:x,clientY:y,button:0,buttons,view:win};
    canvas.dispatchEvent(type==='mousemove'?new win.MouseEvent(type,options):new win.PointerEvent(type,{...options,pointerType:'mouse',pointerId:active??1,isPrimary:true}));
  };
  const pointer=(event:PointerEvent)=>{
    if(event.pointerType!=='touch'||event.target!==canvas&&event.pointerId!==active)return;
    event.preventDefault();event.stopImmediatePropagation();
    if(event.type==='pointerdown'){
      if(active!==null)return;
      active=event.pointerId;last={x:event.clientX,y:event.clientY};canvas.setPointerCapture(event.pointerId);canvas.focus({preventScroll:true});
      // The menu is pixels inside the WebGL canvas, not a scrollable DOM bar.
      // Delay its tap until release so a horizontal swipe never opens a menu.
      menuDrag=viewport&&event.clientY<=32&&event.clientY>=0?{x:event.clientX,y:event.clientY,left:viewport.scrollLeft,moved:false}:null;
      if(!menuDrag){mouse('mousemove',last.x,last.y,0);mouse('pointerdown',last.x,last.y,1);}
    }else if(event.pointerId===active){
      last={x:event.clientX,y:event.clientY};
      if(menuDrag){
        // Scrolling shifts the iframe's origin. Use the original page gesture
        // distance, cancelling the offset that changed since pointerdown.
        const dx=menuDrag.x-event.clientX+(viewport!.scrollLeft-menuDrag.left);
        if(Math.abs(dx)>6||Math.abs(menuDrag.y-event.clientY)>6)menuDrag.moved=true;
        if(event.type==='pointermove'&&menuDrag.moved)viewport!.scrollLeft=menuDrag.left+dx;
        if(event.type==='pointerup'||event.type==='pointercancel'){
          if(event.type==='pointerup'&&!menuDrag.moved){mouse('mousemove',last.x,last.y,0);mouse('pointerdown',last.x,last.y,1);mouse('pointerup',last.x,last.y,0);}
          active=null;menuDrag=null;
        }
      }else if(event.type==='pointermove')mouse('mousemove',last.x,last.y,1);
      else if(event.type==='pointerup'||event.type==='pointercancel'){
        if(event.type==='pointercancel'){mouse('mousemove',-1000,-1000,1);mouse('pointerup',-1000,-1000,0);}else mouse('pointerup',last.x,last.y,0);
        active=null;
      }
    }
  };
  // eframe also listens to TouchEvent. Suppress this second event stream and
  // compatibility mouse events so one finger cannot activate controls twice.
  const touch=(event:TouchEvent)=>{if(event.target===canvas){event.preventDefault();event.stopImmediatePropagation();}};
  const pointerEvents=['pointerdown','pointermove','pointerup','pointercancel'] as const,touchEvents=['touchstart','touchmove','touchend','touchcancel'] as const;
  for(const type of pointerEvents)win.addEventListener(type,pointer,{capture:true,passive:false});
  for(const type of touchEvents)win.addEventListener(type,touch,{capture:true,passive:false});
  return()=>{
    if(active!==null&&!menuDrag){mouse('mousemove',-1000,-1000,1);mouse('pointerup',-1000,-1000,0);active=null;}
    for(const type of pointerEvents)win.removeEventListener(type,pointer,true);
    for(const type of touchEvents)win.removeEventListener(type,touch,true);
    canvas.style.touchAction=touchAction;
  };
}
export function openPaintFile(frame:HTMLIFrameElement,file:File):void {
  validatePaintFile(file);const {win,canvas}=surface(frame);
  const data=new win.DataTransfer();data.items.add(new win.File([file],file.name,{type:file.type}));
  canvas.dispatchEvent(new win.DragEvent('drop',{dataTransfer:data,bubbles:true,cancelable:true}));canvas.focus();
}
export function paintKey(frame:HTMLIFrameElement,key:string,command=false,shift=false):void {
  const {win,canvas}=surface(frame);canvas.focus();
  // eframe consumes keyboard state on its next animation frame. Give keydown a
  // frame before releasing, exactly as real input does.
  const code=key==='Tab'?'Tab':/^\d$/.test(key)?`Digit${key}`:key==='['?'BracketLeft':key===']'?'BracketRight':`Key${key.toUpperCase()}`;
  const options={key,code,ctrlKey:command,metaKey:command,shiftKey:shift,bubbles:true,cancelable:true};
  canvas.dispatchEvent(new win.KeyboardEvent('keydown',options));
  win.requestAnimationFrame(()=>canvas.dispatchEvent(new win.KeyboardEvent('keyup',options)));
}
/** PhotoCraft 0.7.0's web Services.write creates a blob download and clicks an
 * anchor. Keep the original download (including on quota failure), and capture
 * a copy before upstream revokes its object URL. The region view bridge does not alter this download contract. */
export function capturePaintSaves(frame:HTMLIFrameElement,onSave:(file:File)=>void,onError:(error:unknown)=>void,options:{download?:boolean;acceptName?:(name:string)=>boolean}={}):()=>void {
  const {win}=surface(frame),proto=win.HTMLAnchorElement.prototype,original=proto.click;let active=true;
  function click(this:HTMLAnchorElement){
    if(this.download&&this.href.startsWith(`blob:${location.origin}/`)&&(!options.acceptName||options.acceptName(this.download))){
      const name=this.download;
      void win.fetch(this.href).then(r=>r.blob()).then(blob=>{if(!active)return;const file=new File([blob],name,{type:blob.type});validatePaintFile(file);onSave(file);}).catch(e=>{if(active)onError(e);});
      // Internal exports are transfer buffers, not additional user artworks.
      // Do not invoke either the browser download or the persistent listener below us.
      if(options.download===false)return;
    }
    return original.call(this);
  }
  proto.click=click;return()=>{active=false;if(proto.click===click)proto.click=original;};
}
/** Capture this save request only. A timed-out or abandoned export cannot
 * resolve a later region switch with stale bytes. The normal save/download
 * listener remains installed underneath this temporary capture. */
export function savePaintFile(frame:HTMLIFrameElement,signal?:AbortSignal):Promise<File>{
  return new Promise((resolve,reject)=>{
    let dispose=()=>{},timer:ReturnType<typeof setTimeout>|undefined,done=false;
    const finish=(error:unknown,file?:File)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);dispose();if(error)reject(error);else resolve(file!);};
    const abort=()=>finish(Error('已取消保存，局部画布仍保留。'));
    if(signal?.aborted){abort();return;}
    try{
      dispose=capturePaintSaves(frame,file=>finish(null,file),error=>finish(error),{download:false});
      signal?.addEventListener('abort',abort,{once:true});
      timer=setTimeout(()=>finish(Error('未收到当前画布的保存结果，请回到局部画布后重试。')),20000);
      paintKey(frame,'s',true);
    }catch(error){finish(error);}
  });
}
export async function blankPaintFile(size:number):Promise<File>{
  if(![512,1024,2048].includes(size))throw Error('请选择画布尺寸。');
  const canvas=document.createElement('canvas');canvas.width=canvas.height=size;
  const ctx=canvas.getContext('2d');if(!ctx)throw Error('浏览器暂时无法创建画布。');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,size,size);
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(Error('画布创建失败。')),'image/png'));
  return new File([blob],`Canvas-${Date.now()}.png`,{type:'image/png'});
}
