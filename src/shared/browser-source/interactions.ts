/** Capture input capabilities, never handler code. This starts before website
 * scripts, so addEventListener-based touch controls retain their input type. */
export function installInteractionHints(){
 if((window as any).__butlerInteraction)return;
 const listeners=new WeakMap<EventTarget,Map<string,Set<EventListenerOrEventListenerObject>>>();
 const kinds=new Set(['touchstart','mousedown','pointerdown']);
 const add=EventTarget.prototype.addEventListener,remove=EventTarget.prototype.removeEventListener;
 EventTarget.prototype.addEventListener=function(type,listener,options){
  add.call(this,type,listener,options);
  if(listener&&kinds.has(type)){let types=listeners.get(this);if(!types){types=new Map();listeners.set(this,types);}let values=types.get(type);if(!values){values=new Set();types.set(type,values);}values.add(listener);}
 };
 EventTarget.prototype.removeEventListener=function(type,listener,options){remove.call(this,type,listener,options);if(listener)listeners.get(this)?.get(type)?.delete(listener);};
 (window as any).__butlerInteraction=(node:HTMLElement)=>{
  const has=(type:string)=>typeof (node as any)['on'+type]==='function'||!!listeners.get(node)?.get(type)?.size;
  if(has('touchstart')&&!has('mousedown')&&!has('pointerdown'))return 'touch-drag';
  if(has('mousedown')||has('pointerdown'))return 'pointer-drag';
 };
}
