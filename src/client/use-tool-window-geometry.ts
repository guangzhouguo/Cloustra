import {useLayoutEffect,useRef,useSyncExternalStore,type RefObject} from 'react';
import {useToolWindows} from './ToolWindows';
import {useToolWindowEnvironment} from './tool-window-environment';
import {clampToolRect,placeUwByLauncher,uwToolbarBottom} from './tool-window-geometry';
import type {ToolWindowRect} from './tool-window-state';
import type {PopoutPosition} from './tool-window-popout';
import {MOBILE_VIEWPORT_CHANGE} from './mobile';
export const TOOL_WINDOW_RESET='butler-tool-window-reset';
const directions:Record<string,[number,number]>={ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16]};
const within=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));

export function useToolWindowGeometry(id:string,element:RefObject<HTMLElement|null>,onDragOut?:(position:PopoutPosition)=>void,filePage=false,enabled=true):void {
 const store=useToolWindows(),environment=useToolWindowEnvironment();
 const entry=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot).find(value=>value.id===id);
 const applyRef=useRef<()=>void>(()=>{});
 const launchLayout=useRef<'new'|'anchored'|'manual'>('new');
 const launcher=entry?.request.kind==='uw'?entry.request.launcher:undefined;
 // A saved user layout takes precedence over automatic launcher placement.
 useLayoutEffect(()=>{launchLayout.current=launcher&&store.getSnapshot().find(v=>v.id===id)?.rect?'manual':'new';},[id,store,launcher]);
 useLayoutEffect(()=>{
  const root=element.current;if(!root)return;
  if(!enabled){applyRef.current=()=>{};for(const property of ['position','left','top','right','bottom','width','height','transform','max-width','max-height'])root.style.removeProperty(property);return;}
  let disposed=false;
  const view=environment.window,viewport=view.visualViewport,minimum={width:280,height:240};
  const mount=filePage?null:root.closest<HTMLElement>('[data-tool-window-mount]');
  const bounds=(visible=true):ToolWindowRect=>{
   const current=visible?view.visualViewport:null,style=view.getComputedStyle(root);
   const inset=(edge:string)=>Math.max(8,parseFloat(style.getPropertyValue(`--tool-safe-${edge}`))||0);
   const strip=environment.document.querySelector('.document-tab-strip')?.getBoundingClientRect();
   const toolbar=root.dataset.toolKind==='uw'?uwToolbarBottom(environment.document):0;
   const reservedTop=Math.max(mount?.getBoundingClientRect().top??0,strip?.bottom??0,toolbar>0?toolbar+8:0);
   const left=inset('left'),top=Math.max(inset('top'),reservedTop-(current?.offsetTop??0)),right=inset('right'),bottom=inset('bottom');
   return {x:(current?.offsetLeft??0)+left,y:(current?.offsetTop??0)+top,width:Math.max(0,Math.min(current?.width??view.innerWidth,view.innerWidth)-left-right),height:Math.max(0,Math.min(current?.height??view.innerHeight,view.innerHeight)-top-bottom)};
  };
  const current=()=>store.getSnapshot().find(value=>value.id===id);
  const read=():ToolWindowRect=>{const r=root.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};};
  let revealFrame:number|null=null;
  const revealEditing=()=>{
   revealFrame=null;
   const input=environment.document.activeElement;
   if(root.dataset.toolKind!=='uw'||!input||!root.contains(input)||!input.matches('textarea,input:not([type=radio],[type=checkbox],[type=button],[type=submit]),[contenteditable="true"]'))return;
   const area=bounds(),windowRect=root.getBoundingClientRect();
   // Scroll only UW's own panes. scrollIntoView would also move the main page
   // and fight Safari's native focus/keyboard movement.
   for(let pane=input.parentElement;pane&&pane!==root;pane=pane.parentElement){
    if(!/^(auto|scroll)$/.test(view.getComputedStyle(pane).overflowY)||pane.scrollHeight<=pane.clientHeight)continue;
    const box=pane.getBoundingClientRect(),field=input.getBoundingClientRect();
    const top=Math.max(area.y,windowRect.top,box.top+pane.clientTop)+8;
    const bottom=Math.min(area.y+area.height,windowRect.bottom,box.top+pane.clientTop+pane.clientHeight)-8;
    if(bottom<=top)continue;
    const delta=field.height>bottom-top?field.top-top:field.bottom>bottom?field.bottom-bottom:field.top<top?field.top-top:0;
    if(delta)pane.scrollTop+=delta;
   }
  };
  const scheduleReveal=()=>{if(revealFrame===null)revealFrame=view.requestAnimationFrame(revealEditing);};
  let automaticRect:ToolWindowRect|undefined;
  const apply=()=>{
   const value=current();if(disposed||!value||!root.isConnected)return;
   if(filePage){
    const visible=view.visualViewport;
    Object.assign(root.style,{left:(visible?.offsetLeft??0)+'px',top:(visible?.offsetTop??0)+'px',width:(visible?.width??view.innerWidth)+'px',height:(visible?.height??view.innerHeight)+'px'});
    scheduleReveal();return;
   }
   const area=bounds(),detached=environment.document!==environment.appWindow.document;
   // Keep the user's normal rectangle; a keyboard/rotation is temporary.
   const anchor=value.request.kind==='uw'?value.request.launcher:undefined;
   const preferred=value.rect??automaticRect??clampToolRect(read(),bounds(false),minimum);
   // Reuse the normal dimensions on rotation without persisting a default as a user edit.
   if(!detached&&!value.rect){
    if(anchor)automaticRect=preferred;
    else store.setGeometry(id,preferred,value.maximized);
   }
   const normal=anchor&&launchLayout.current!=='manual'?placeUwByLauncher(preferred,anchor,area,minimum):clampToolRect(preferred,area,minimum);
   const next=detached||value.maximized?area:normal;
   Object.assign(root.style,{position:'fixed',left:`${next.x}px`,top:`${next.y}px`,right:'auto',bottom:'auto',width:`${next.width}px`,height:`${next.height}px`,transform:'none',maxWidth:'none',maxHeight:'none'});
   if(anchor&&!detached&&launchLayout.current==='new'){
    launchLayout.current='anchored';
    if(view.matchMedia('(prefers-reduced-motion: no-preference)').matches){
     const x=within(anchor.x+anchor.width/2-next.x,0,next.width),y=within(anchor.y+anchor.height/2-next.y,0,next.height);
     root.animate([{clipPath:`inset(${y}px ${next.width-x}px ${next.height-y}px ${x}px round 16px)`,opacity:0.4},{clipPath:'inset(0 round 16px)',opacity:1}],{duration:160,easing:'ease-out'});
    }
   }
   scheduleReveal();
  };
  applyRef.current=apply;
  let tracked:{pointerId:number;handle:HTMLElement;edge:string;startX:number;startY:number;rect:ToolWindowRect}|null=null;
  const resize=(rect:ToolWindowRect,edge:string,dx:number,dy:number):ToolWindowRect=>{
   const area=bounds(),result={...rect},minWidth=Math.min(area.width,minimum.width),minHeight=Math.min(area.height,minimum.height);
   if(edge==='move')return clampToolRect({...rect,x:rect.x+dx,y:rect.y+dy},area,minimum);
   if(edge.includes('w')){result.x=within(rect.x+dx,area.x,rect.x+rect.width-minWidth);result.width=rect.x+rect.width-result.x;}
   if(edge.includes('e'))result.width=within(rect.width+dx,minWidth,area.x+area.width-rect.x);
   if(edge.includes('n')){result.y=within(rect.y+dy,area.y,rect.y+rect.height-minHeight);result.height=rect.y+rect.height-result.y;}
   if(edge.includes('s'))result.height=within(rect.height+dy,minHeight,area.y+area.height-rect.y);
   return clampToolRect(result,area,minimum);
  };
  const handleFor=(target:EventTarget|null)=>target&&'closest'in target?(target as Element).closest<HTMLElement>('[data-tool-window-drag],[data-tool-window-resize]'):null;
  const down=(event:PointerEvent)=>{
   const value=current(),handle=handleFor(event.target);
   if(!value||!handle||tracked||(filePage&&!onDragOut)||(value.maximized&&(!onDragOut||!handle.hasAttribute('data-tool-window-drag')))||environment.document!==environment.appWindow.document||event.button!==0||event.isPrimary===false)return;
   event.preventDefault();tracked={pointerId:event.pointerId,handle,edge:handle.dataset.toolWindowResize??'move',startX:event.clientX,startY:event.clientY,rect:read()};
   try{handle.setPointerCapture(event.pointerId);}catch{/* Synthetic/cancelled touch may not have capture. */}
  };
  const release=(event:PointerEvent,detach:boolean)=>{
   const previous=tracked;if(!previous)return;
   tracked=null;
   delete root.dataset.detachAtEdge;
   if(detach&&!filePage)store.setGeometry(id,previous.rect,false);
   try{previous.handle.releasePointerCapture(event.pointerId);}catch{/* Browser already cancelled it. */}
   if(detach)onDragOut?.({left:event.screenX-(previous.startX-previous.rect.x),top:event.screenY-(previous.startY-previous.rect.y)});
  };
  const isDrag=(event:PointerEvent)=>!!tracked&&Math.hypot(event.clientX-tracked.startX,event.clientY-tracked.startY)>=8;
  // M Space remains movable inside the workspace. Only a deliberate mouse
  // drop at or beyond the window boundary opens a separate window.
  const atEdge=(event:PointerEvent)=>event.pointerType==='mouse'&&
   (event.clientX<=4||event.clientX>=view.innerWidth-4||event.clientY<=4||event.clientY>=view.innerHeight-4);
  const move=(event:PointerEvent)=>{
   if(!tracked||tracked.pointerId!==event.pointerId)return;
   event.preventDefault();launchLayout.current='manual';
   if(onDragOut&&!filePage&&tracked.edge==='move'){
    if(isDrag(event)&&atEdge(event))root.dataset.detachAtEdge='true';
    else delete root.dataset.detachAtEdge;
   }
   if(onDragOut&&filePage&&tracked.edge==='move'){
    // Mouse activation starts on down. Touch activation arrives on up, after a possible cancel.
    if(event.pointerType==='mouse'&&isDrag(event))release(event,true);
    return;
   }
   if(!current()?.maximized)store.setGeometry(id,resize(tracked.rect,tracked.edge,event.clientX-tracked.startX,event.clientY-tracked.startY),false);
  };
  const finish=(event:PointerEvent)=>{
   if(!tracked||tracked.pointerId!==event.pointerId)return;
   release(event,event.type==='pointerup'&&!!onDragOut&&tracked.edge==='move'&&isDrag(event)&&(filePage||atEdge(event)));
  };
  const keyboard=(event:KeyboardEvent)=>{
   const handle=handleFor(event.target),direction=directions[event.key],value=current();
   if(filePage||!handle||!direction||!value||value.maximized||environment.document!==environment.appWindow.document)return;
   event.preventDefault();event.stopPropagation();launchLayout.current='manual';store.setGeometry(id,resize(read(),handle.dataset.toolWindowResize??'move',...direction),false);
  };
  const reset=()=>{
   if(environment.document!==environment.appWindow.document)return;
   launchLayout.current='anchored';
   for(const property of ['left','top','right','bottom','width','height','transform','max-width','max-height'])root.style.removeProperty(property);
   store.setGeometry(id,clampToolRect(read(),bounds(false),minimum),false);apply();
  };
  root.addEventListener('pointerdown',down);root.addEventListener('pointermove',move,{passive:false});root.addEventListener('pointerup',finish);root.addEventListener('pointercancel',finish);root.addEventListener('lostpointercapture',finish);root.addEventListener('keydown',keyboard);root.addEventListener(TOOL_WINDOW_RESET,reset);
  root.addEventListener('focusin',scheduleReveal);
  let resizeFrame:number|null=null;const observer=new ResizeObserver(()=>{if(resizeFrame===null)resizeFrame=view.requestAnimationFrame(()=>{resizeFrame=null;apply();});});observer.observe(root);observer.observe(environment.document.documentElement);
  // The desktop can show or hide its native title bar while this window is open.
  if(mount)observer.observe(mount);
  view.addEventListener('resize',apply);view.addEventListener(MOBILE_VIEWPORT_CHANGE,apply);viewport?.addEventListener('resize',apply);viewport?.addEventListener('scroll',apply);
  // The parent attaches the portal in its layout effect. Measure it before paint,
  // even when the browser has not delivered its first resize notification.
  if(root.isConnected)apply();else queueMicrotask(apply);
  return()=>{
   // A tab can take over before the floating frame's queued first measurement.
   disposed=true;tracked=null;delete root.dataset.detachAtEdge;
   if(resizeFrame!==null)view.cancelAnimationFrame(resizeFrame);
   if(revealFrame!==null)view.cancelAnimationFrame(revealFrame);
   observer.disconnect();
   root.removeEventListener('focusin',scheduleReveal);
   root.removeEventListener('pointerdown',down);
   root.removeEventListener('pointermove',move);
   root.removeEventListener('pointerup',finish);
   root.removeEventListener('pointercancel',finish);
   root.removeEventListener('lostpointercapture',finish);
   root.removeEventListener('keydown',keyboard);
   root.removeEventListener(TOOL_WINDOW_RESET,reset);
   view.removeEventListener('resize',apply);
   view.removeEventListener(MOBILE_VIEWPORT_CHANGE,apply);
   viewport?.removeEventListener('resize',apply);
   viewport?.removeEventListener('scroll',apply);
  };
 },[id,element,store,environment,onDragOut,filePage,enabled]);
 useLayoutEffect(()=>{applyRef.current();},[entry?.rect,entry?.maximized,launcher]);
}
