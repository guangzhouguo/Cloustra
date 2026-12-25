import {uiText} from './language';
import {useEffect,useLayoutEffect,useRef,useState,type RefObject,type ReactNode} from 'react';

export type PaintToolPosition={side:'start'|'end'|'current';request:number};
// Large iPads still need touch navigation, including in landscape and with a trackpad.
const compactPaintQuery='(max-width:1000px), (any-pointer:coarse)';
export function useCompactPaint(){
 const [compact,setCompact]=useState(()=>typeof window!=='undefined'&&typeof window.matchMedia==='function'&&window.matchMedia(compactPaintQuery).matches);
 useEffect(()=>{if(typeof window.matchMedia!=='function')return;const query=window.matchMedia(compactPaintQuery),update=()=>setCompact(query.matches);update();query.addEventListener('change',update);return()=>query.removeEventListener('change',update);},[]);
 return compact;
}

/** The upstream UI is one WebGL canvas: native page scrolling cannot reveal
 * clipped controls. Give it a desktop-sized viewport only while using tools,
 * and navigate outside the iframe so touch drags never become brush strokes. */
export function PaintViewport({path,frame,started,attempt,position,onCanvas,children}:{path:string;frame:RefObject<HTMLIFrameElement|null>;started:boolean;attempt:number;position:PaintToolPosition|null;onCanvas:()=>void;children:ReactNode}){
 const viewport=useRef<HTMLDivElement>(null),drag=useRef<{id:number;x:number;y:number;left:number;top:number}|null>(null);
 const expanded=!!position;
 const scrollTo=(side:'start'|'end')=>{const el=viewport.current;if(el){el.scrollLeft=side==='end'?el.scrollWidth-el.clientWidth:0;el.scrollTop=0;}};
 useLayoutEffect(()=>{drag.current=null;if(position){if(position.side!=='current')scrollTo(position.side);}else {const el=viewport.current;if(el){el.scrollLeft=0;el.scrollTop=0;}}},[position]);
 return <>
  <div className={`paint-stage${expanded?' paint-stage-tools':''}`}>
   <div ref={viewport} className="paint-viewport">
    {started&&<iframe key={attempt} ref={frame} src={path} title={uiText('PhotoCraft 绘画编辑器')} allow="fullscreen; clipboard-read; clipboard-write"/>}
   </div>
   {expanded&&<div className="paint-tools-navigation"><button type="button" onClick={onCanvas}>{uiText('返回画布')}</button><button type="button" aria-label={uiText('向左查看工具')} onClick={()=>viewport.current?.scrollBy({left:-Math.max(160,viewport.current.clientWidth*.7),behavior:'smooth'})}>‹</button><div className="paint-tools-drag" role="button" tabIndex={0} aria-label={uiText('拖动查看工具，或用方向键移动')}
    onKeyDown={e=>{const el=viewport.current;if(!el)return;const steps:Record<string,number[]>={ArrowLeft:[-80,0],ArrowRight:[80,0],ArrowUp:[0,-80],ArrowDown:[0,80]};if(steps[e.key]){e.preventDefault();el.scrollBy(...steps[e.key] as [number,number]);}}}
    onPointerDown={e=>{const el=viewport.current;if(!el||e.button!==0||drag.current)return;e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,left:el.scrollLeft,top:el.scrollTop};}}
    onPointerMove={e=>{const start=drag.current,el=viewport.current;if(!start||start.id!==e.pointerId||!el)return;e.preventDefault();el.scrollLeft=start.left+start.x-e.clientX;el.scrollTop=start.top+start.y-e.clientY;}}
    onPointerUp={e=>{if(drag.current?.id===e.pointerId)drag.current=null;}} onPointerCancel={()=>{drag.current=null;}} onLostPointerCapture={()=>{drag.current=null;}}>
     <span>{uiText('↔ 拖动查看工具 ↕')}</span>
   </div><button type="button" aria-label={uiText('向右查看工具')} onClick={()=>viewport.current?.scrollBy({left:Math.max(160,viewport.current.clientWidth*.7),behavior:'smooth'})}>›</button></div>}
   {children}
  </div>
 </>;
}
