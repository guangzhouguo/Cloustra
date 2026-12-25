import {useCallback,useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react';

export const OFFICE_ZOOM='cloustra-office-zoom';
export type OfficeZoom=(factor:number,x:number,y:number)=>void;

/** Capture only zoom gestures. One-finger scrolling and ordinary wheel events stay native. */
export function installOfficeZoom(target:HTMLElement|Window,zoom:OfficeZoom){
 let distance=0,gestureScale=0,pinching=false,suppressClickUntil=0;
 const wheel=(event:Event)=>{const e=event as WheelEvent;if(!e.ctrlKey||e.defaultPrevented)return;e.preventDefault();if(!gestureScale)zoom(Math.exp(-Math.max(-400,Math.min(400,e.deltaY))*.002),e.clientX,e.clientY);};
 // Screen distances remain stable when the parent scales an iframe mid-gesture.
 const touch=(event:Event)=>{const e=event as TouchEvent;if(e.touches.length!==2){distance=0;return;}const [a,b]=Array.from(e.touches),next=Math.hypot(a.screenX-b.screenX,a.screenY-b.screenY)||Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);e.preventDefault();pinching=true;if(distance&&next&&!gestureScale)zoom(next/distance,(a.clientX+b.clientX)/2,(a.clientY+b.clientY)/2);distance=next;};
 const end=(event:Event)=>{if(pinching)suppressClickUntil=performance.now()+400;if((event as TouchEvent).touches.length<2){distance=0;pinching=false;}};
 const gesture=(event:Event)=>{const e=event as Event&{scale:number;clientX:number;clientY:number};e.preventDefault();if(event.type==='gestureend'){gestureScale=0;suppressClickUntil=performance.now()+400;return;}if(event.type==='gesturechange'&&gestureScale)zoom(e.scale/gestureScale,e.clientX,e.clientY);gestureScale=e.scale;};
 const click=(e:Event)=>{if((e as PointerEvent).pointerType!=='mouse'&&performance.now()<suppressClickUntil){e.preventDefault();e.stopPropagation();}};
 const listeners:[string,EventListener][]=[['wheel',wheel],['touchstart',touch],['touchmove',touch],['touchend',end],['touchcancel',end],['gesturestart',gesture],['gesturechange',gesture],['gestureend',gesture],['click',click]];
 for(const [type,fn]of listeners)target.addEventListener(type,fn,{capture:true,passive:false});
 return()=>{for(const [type,fn]of listeners)target.removeEventListener(type,fn,true);};
}

export function useOfficeZoom(surface:RefObject<HTMLDivElement|null>,enabled:boolean){
 const [scale,setScale]=useState(1),current=useRef(1),anchor=useRef<{x:number;y:number;clientX:number;clientY:number}|null>(null);
 const zoom=useCallback<OfficeZoom>((factor,clientX,clientY)=>{
  if(!enabled||![factor,clientX,clientY].every(Number.isFinite)||factor<=0)return;
  const next=Math.max(.25,Math.min(2,current.current*factor));if(next===current.current)return;
  const rect=surface.current?.getBoundingClientRect();
  if(rect)anchor.current={x:(clientX-rect.left)/current.current,y:(clientY-rect.top)/current.current,clientX,clientY};
  current.current=next;setScale(next);
 },[enabled,surface]);
 useEffect(()=>{if(surface.current&&enabled)return installOfficeZoom(surface.current,zoom);},[enabled,surface,zoom]);
 useLayoutEffect(()=>{const a=anchor.current,rect=surface.current?.getBoundingClientRect();anchor.current=null;if(a&&rect)surface.current?.closest('.town-workspace')?.scrollBy({left:rect.left+a.x*scale-a.clientX,top:rect.top+a.y*scale-a.clientY});},[scale,surface]);
 const reset=()=>{anchor.current=null;current.current=1;setScale(1);};
 const step=(factor:number)=>{const r=surface.current?.getBoundingClientRect();if(r)zoom(factor,r.left,r.top);};
 return {scale,zoom,reset,step};
}
