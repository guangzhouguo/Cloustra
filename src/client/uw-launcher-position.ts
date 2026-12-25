import { computerStorageKey } from './computer-scope';
import { MOBILE_VIEWPORT_CHANGE } from './mobile';
import { useCallback,useLayoutEffect,useRef,useState,type CSSProperties } from 'react';
export interface LauncherPoint {x:number;y:number}
export interface LauncherBounds {left:number;top:number;right:number;bottom:number}
interface LauncherSize {width:number;height:number}
const finite=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
export function clampLauncher(point:LauncherPoint,bounds:LauncherBounds,size:LauncherSize):LauncherPoint {
  return {x:Math.max(bounds.left,Math.min(Math.max(bounds.left,bounds.right-size.width),point.x)),y:Math.max(bounds.top,Math.min(Math.max(bounds.top,bounds.bottom-size.height),point.y))};
}
export function launcherFraction(point:LauncherPoint,bounds:LauncherBounds,size:LauncherSize):LauncherPoint {
  const clamped=clampLauncher(point,bounds,size);
  return {x:(clamped.x-bounds.left)/Math.max(1,bounds.right-bounds.left-size.width),y:(clamped.y-bounds.top)/Math.max(1,bounds.bottom-bounds.top-size.height)};
}
export function restoreLauncherPosition(raw:string|null,bounds:LauncherBounds,size:LauncherSize):LauncherPoint|null {
  try {const value:unknown=JSON.parse(raw??'null');if(!value||typeof value!=='object')return null;
    const {x,y,top,width}=value as LauncherPoint&{top?:number;width?:number};if(!finite(x)||!finite(y)||x<0||x>1||y<0||y>1)return null;
    // A keyboard or browser toolbar changes height, not the user's chosen
    // distance from the top. Use fractions only for a genuinely different width.
    const anchored=finite(top)&&top>=0&&finite(width)&&width>0&&Math.abs(width-(bounds.right-bounds.left))<1;
    return clampLauncher({x:bounds.left+x*Math.max(0,bounds.right-bounds.left-size.width),y:anchored?top:bounds.top+y*Math.max(0,bounds.bottom-bounds.top-size.height)},bounds,size);
  }catch{return null;}
}
function launcherPreference(point:LauncherPoint,bounds:LauncherBounds,size:LauncherSize) {
  return {...launcherFraction(point,bounds,size),top:Math.max(0,point.y),width:bounds.right-bounds.left};
}
interface DragOptions {position:()=>LauncherPoint;bounds:()=>LauncherBounds;size:()=>LauncherSize;onMove:(point:LauncherPoint)=>void;onPersist:(point:LauncherPoint)=>void}
export function installLauncherDrag(handle:HTMLElement,options:DragOptions) {
  let tracked:{pointerId:number;start:LauncherPoint;origin:LauncherPoint;dragged:boolean}|null=null;
  let suppressClick=false,disposed=false;
  const move=(event:PointerEvent)=>{
    if(!tracked||event.pointerId!==tracked.pointerId)return;
    const dx=event.clientX-tracked.start.x,dy=event.clientY-tracked.start.y;
    if(!tracked.dragged&&Math.hypot(dx,dy)<6)return;
    tracked.dragged=true;suppressClick=true;event.preventDefault();
    options.onMove(clampLauncher({x:tracked.origin.x+dx,y:tracked.origin.y+dy},options.bounds(),options.size()));
  };
  const down=(event:PointerEvent)=>{
    if(disposed||tracked||event.isPrimary===false||event.button!==0)return;
    suppressClick=false;tracked={pointerId:event.pointerId,start:{x:event.clientX,y:event.clientY},origin:options.position(),dragged:false};
    try{handle.setPointerCapture(event.pointerId);}catch{/* Pointer capture can be unavailable for a cancelled touch. */}
  };
  const finish=(event:PointerEvent)=>{
    if(!tracked||event.pointerId!==tracked.pointerId)return;
    const current=tracked;tracked=null;
    if(current.dragged)options.onPersist(options.position());
    try{handle.releasePointerCapture(event.pointerId);}catch{/* Already released by the browser. */}
  };
  const click=(event:MouseEvent)=>{if(suppressClick&&event.detail!==0){suppressClick=false;event.preventDefault();event.stopImmediatePropagation();}};
  handle.addEventListener('pointerdown',down);handle.addEventListener('pointermove',move,{passive:false});
  handle.addEventListener('pointerup',finish);handle.addEventListener('pointercancel',finish);handle.addEventListener('lostpointercapture',finish);
  handle.addEventListener('click',click,true);
  return {clamp(){if(!disposed)options.onMove(clampLauncher(options.position(),options.bounds(),options.size()));},destroy(){disposed=true;tracked=null;handle.removeEventListener('pointerdown',down);handle.removeEventListener('pointermove',move);handle.removeEventListener('pointerup',finish);handle.removeEventListener('pointercancel',finish);handle.removeEventListener('lostpointercapture',finish);handle.removeEventListener('click',click,true);}};
}
/** The closed launcher moves; the open dialog keeps its own usable, bounded layout. */
export function useUwLauncherPosition(open:boolean,active:boolean,storageKey='butler:uw-launcher-position') {
  const [handle,setHandle]=useState<HTMLButtonElement|null>(null);
  const [position,setPosition]=useState<LauncherPoint|null>(null);
  const memory=useRef<{key:string;manual:boolean;preferred:ReturnType<typeof launcherPreference>;widths:Map<number,ReturnType<typeof launcherPreference>>}|null>(null);
  const handleRef=useCallback((element:HTMLButtonElement|null)=>setHandle(element),[]);
  useLayoutEffect(()=>{
    if(open||!active||!handle)return;
    const mast=handle.closest<HTMLElement>('.android-session-mast');
    const parent=handle.closest<HTMLElement>(mast?'.android-workspace':'.main');if(!parent)return;
    const size=()=>({width:handle.offsetWidth,height:handle.offsetHeight});
    // Measure in visual-viewport coordinates. The main area can move when
    // mobile navigation hides, even though the user's chosen screen point does not.
    const origin=()=>{
      const area=parent.getBoundingClientRect(),viewport=window.visualViewport;
      return {x:area.left-(viewport?.offsetLeft??0),y:area.top-(viewport?.offsetTop??0)};
    };
    const bounds=()=>{
      const area=parent.getBoundingClientRect(),viewport=window.visualViewport,offset=origin();
      const width=viewport?.width??window.innerWidth,height=viewport?.height??window.innerHeight;
      const style=getComputedStyle(handle);const inset=(edge:string)=>Math.max(12,parseFloat(style.getPropertyValue(`--uw-safe-${edge}`))||0);
      return {left:Math.max(0,offset.x)+inset('left'),top:Math.max(0,offset.y)+inset('top'),right:Math.min(width,offset.x+area.width)-inset('right'),bottom:Math.min(height,offset.y+area.height)-inset('bottom')};
    };
    const key=computerStorageKey(storageKey),button=handle.getBoundingClientRect(),viewport=window.visualViewport;
    let saved:string|null=null;try{saved=localStorage.getItem(key);}catch{/* Private mode still supports dragging. */}
    const restored=restoreLauncherPosition(saved,bounds(),size());
    let point=restored??clampLauncher({x:button.left-(viewport?.offsetLeft??0),y:button.top-(viewport?.offsetTop??0)},bounds(),size());
    const stored=restored?JSON.parse(saved!) as ReturnType<typeof launcherPreference>:null;
    if(!memory.current||memory.current.key!==key){
      const preferred=stored&&finite(stored.top)&&stored.top>=0&&finite(stored.width)&&stored.width>0?stored:launcherPreference(point,bounds(),size());
      memory.current={key,manual:!!restored,preferred,widths:new Map([[Math.round(preferred.width),preferred]])};
    }
    const preference=memory.current;
    const apply=(next:LauncherPoint)=>{
      point=next;const offset=origin(),local={x:next.x-offset.x,y:next.y-offset.y};
      // The top row is also a drop target. Keep the launcher out of the message text until moved.
      if(mast&&local.y<mast.offsetHeight+handle.offsetHeight/2){setPosition(null);return;}
      setPosition(previous=>previous&&Math.abs(previous.x-local.x)<.5&&Math.abs(previous.y-local.y)<.5?previous:local);
    };
    const drag=installLauncherDrag(handle,{
      position:()=>point,bounds,size,onMove:next=>{preference.manual=true;apply(next);},
      onPersist:next=>{
        preference.preferred=launcherPreference(next,bounds(),size());
        preference.widths.clear();preference.widths.set(Math.round(preference.preferred.width),preference.preferred);
        try{localStorage.setItem(key,JSON.stringify(preference.preferred));}catch{/* Movement need not depend on persistence. */}
      },
    });
    // The transcript resizes when the composer mounts, expands or the keyboard opens.
    // Only the default launcher yields to it. Dragged anchors retain the full viewport.
    const transcript=parent.closest('.application-workspace')&&
      parent.querySelector(':scope > .main-body, :scope > .room-main > .room-main-history');
    const resize=()=>{
      const area=bounds(),width=Math.round(area.right-area.left);
      let preferred=preference.widths.get(width);
      if(!preferred){
        const adapted=restoreLauncherPosition(JSON.stringify(preference.preferred),area,size())??point;
        preferred=launcherPreference(adapted,area,size());preference.widths.set(width,preferred);
      }
      const next=restoreLauncherPosition(JSON.stringify(preferred),area,size())??clampLauncher(point,area,size());
      if(transcript&&!preference.manual){
        const bottom=transcript.getBoundingClientRect().bottom-(window.visualViewport?.offsetTop??0)-6;
        return apply(clampLauncher(next,{...area,bottom:Math.min(area.bottom,bottom)},size()));
      }
      apply(next);
    };
    const observer=typeof ResizeObserver==='function'?new ResizeObserver(resize):undefined;observer?.observe(parent);observer?.observe(handle);
    if(transcript&&!preference.manual)observer?.observe(transcript);
    window.addEventListener(MOBILE_VIEWPORT_CHANGE,resize);window.addEventListener('resize',resize);window.visualViewport?.addEventListener('resize',resize);window.visualViewport?.addEventListener('scroll',resize);
    resize();
    return ()=>{drag.destroy();observer?.disconnect();window.removeEventListener(MOBILE_VIEWPORT_CHANGE,resize);window.removeEventListener('resize',resize);window.visualViewport?.removeEventListener('resize',resize);window.visualViewport?.removeEventListener('scroll',resize);};
  },[open,active,handle,storageKey]);
  const style:CSSProperties|undefined=!open&&position?{left:position.x,top:position.y,right:'auto',bottom:'auto'}:undefined;
  return {handleRef,style};
}
