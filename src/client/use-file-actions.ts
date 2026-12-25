import {useEffect,useRef,type MouseEvent,type PointerEvent} from 'react';
import {createFileCardGesture} from './magic-space-gestures';

/** Let the file name handle a short tap while keeping a long press out of the open action. */
export function useFileActions(show:()=>void) {
 const action=useRef(show);action.current=show;
 const ref=useRef<ReturnType<typeof createFileCardGesture>|null>(null);
 const gesture=ref.current??=createFileCardGesture(()=>action.current());
 useEffect(()=>()=>gesture.cancel(),[gesture]);
 return {
  onContextMenu:(e:MouseEvent)=>{e.preventDefault();gesture.context(e.clientX,e.clientY);},
  onPointerDown:(e:PointerEvent)=>{if(e.button!==0)return;if(e.pointerType==='mouse')gesture.consumeClick();else gesture.start(e.pointerId,e.clientX,e.clientY);},
  onPointerMove:(e:PointerEvent)=>gesture.move(e.pointerId,e.clientX,e.clientY),
  onPointerUp:gesture.end,
  onPointerCancel:gesture.cancel,
  onClickCapture:(e:MouseEvent)=>{if(gesture.consumeClick()){e.preventDefault();e.stopPropagation();}},
 };
}
