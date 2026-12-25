export const OFFICE_DIRECTORY='cloustra-office-directory';

/** A deliberate horizontal swipe returns to the directory without replacing the Session. */
export function installOfficeDirectoryGesture(sessionId:string,open?:()=>void,surface?:HTMLElement){
 let start:{x:number;y:number;time:number;id:number}|null=null;
 const clear=()=>{start=null;};
 const begin=(event:TouchEvent)=>{
  clear();
  if((window.parent===window&&!open)||!matchMedia('(max-width:760px)').matches||event.touches.length!==1||event.defaultPrevented)return;
  const target=event.target;
  if(!(target instanceof Element)||(surface&&!surface.contains(target))||target.closest('input,textarea,select,button,a,[contenteditable]:not([contenteditable="false"]),[role="dialog"],[role="slider"],canvas,video'))return;
  if(!target.closest('.office-session-page .topbar,.office-session-page .main-body'))return;
  // Tables, code blocks and editors keep their native horizontal interaction.
  for(const node of event.composedPath())if(node instanceof HTMLElement&&node.scrollWidth>node.clientWidth+2&&/auto|scroll|overlay/.test(getComputedStyle(node).overflowX))return;
  const touch=event.touches[0];start={x:touch.clientX,y:touch.clientY,time:performance.now(),id:touch.identifier};
 };
 const move=(event:TouchEvent)=>{
  if(!start)return;
  if(event.touches.length!==1){clear();return;}
  const touch=event.touches[0];
  if(touch.identifier!==start.id||Math.abs(touch.clientY-start.y)>32)clear();
 };
 const end=(event:TouchEvent)=>{
  const origin=start;clear();if(!origin||event.touches.length||event.defaultPrevented)return;
  const touch=Array.from(event.changedTouches).find(t=>t.identifier===origin.id);if(!touch)return;
  const dx=touch.clientX-origin.x,dy=touch.clientY-origin.y;
  if(Math.abs(dx)>=80&&Math.abs(dx)>Math.abs(dy)*2.5&&performance.now()-origin.time<900){
   if(open)open();
   else window.parent.postMessage({type:OFFICE_DIRECTORY,sessionId},location.origin);
  }
 };
 // Passive listeners preserve vertical scrolling, focus and browser zoom/edge gestures.
 window.addEventListener('touchstart',begin,{passive:true,capture:true});window.addEventListener('touchmove',move,{passive:true,capture:true});window.addEventListener('touchend',end,{passive:true,capture:true});window.addEventListener('touchcancel',clear,true);window.addEventListener('blur',clear);
 return()=>{window.removeEventListener('touchstart',begin,true);window.removeEventListener('touchmove',move,true);window.removeEventListener('touchend',end,true);window.removeEventListener('touchcancel',clear,true);window.removeEventListener('blur',clear);};
}
