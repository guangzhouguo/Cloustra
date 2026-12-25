export const OFFICE_SCROLL='cloustra-office-scroll';
/** Gate history wheel input only; every click still reaches its original control. */
export function installOfficeContentScroll(id:string,hover=false){
 let armed:HTMLElement|null=null;
 const historyAt=(target:EventTarget|null)=>target instanceof Element?target.closest<HTMLElement>('.office-session-page > .application-workspace > .main > .main-body'):null;
 const clear=()=>{armed=null;};
 const click=(event:PointerEvent)=>{if(event.button===0)armed=historyAt(event.target);};
 const leave=(event:PointerEvent)=>{if(armed&&(!(event.relatedTarget instanceof Node)||!armed.contains(event.relatedTarget)))clear();};
 const wheel=(event:WheelEvent)=>{
  if(event.ctrlKey||event.defaultPrevented||window.parent===window)return;
  const scale=event.deltaMode===1?16:event.deltaMode===2?innerHeight:1;
  const dx=event.deltaX*scale,dy=event.deltaY*scale;
  if(!Number.isFinite(dx)||!Number.isFinite(dy)||!dx&&!dy)return;
  const horizontal=Math.abs(dx)>Math.abs(dy),delta=horizontal?dx:dy;
  const history=historyAt(event.target);
  // Single-conversation views scroll on hover; free windows retain deliberate activation.
  if(!history||history===armed||hover){
   let contained=!!history;
   for(const node of event.composedPath()){
    if(!(node instanceof HTMLElement))continue;
    const style=getComputedStyle(node),overflow=horizontal?style.overflowX:style.overflowY;
    if(/^(auto|scroll|overlay)$/.test(overflow)){
     const pos=horizontal?node.scrollLeft:node.scrollTop,max=horizontal?node.scrollWidth-node.clientWidth:node.scrollHeight-node.clientHeight;
     if(max>1){contained=true;if(delta>0?pos<max-1:pos>1)return;}
    }
    if(node===history)break;
   }
   // History and nested editors stop at their edges; never jump to the office.
   if(contained){if(event.cancelable)event.preventDefault();return;}
  }
  if(event.cancelable)event.preventDefault();
  window.parent.postMessage({type:OFFICE_SCROLL,sessionId:id,dx,dy},location.origin);
 };
 window.addEventListener('pointerdown',click,true);window.addEventListener('pointerout',leave,true);window.addEventListener('blur',clear);
 window.addEventListener('wheel',wheel,{passive:false,capture:true});
 return()=>{window.removeEventListener('pointerdown',click,true);window.removeEventListener('pointerout',leave,true);window.removeEventListener('blur',clear);window.removeEventListener('wheel',wheel,true);};
}
