interface ResizeSubscription { observe(element:Element):void;disconnect():void }
interface ScrollOptions {
  window?:Window;
  resizeObserver?:(callback:()=>void)=>ResizeSubscription;
  onPaused?:(paused:boolean)=>void;
  initial?:ConversationPosition;
  onPosition?:(position:ConversationPosition)=>void;
  onUserTop?:()=>void;
}
export interface ConversationPosition {top:number;following:boolean}
export interface ConversationScroll { sync():void;reset(behavior?:ScrollBehavior):void;snapshot():ConversationPosition;preparePrepend(onlyIfPaused?:boolean):void;restorePrepend():void;destroy():void }
/** Owns one measured scroll area; it never moves the page or another conversation. */
export function installConversationScroll(viewport:HTMLElement,content:HTMLElement,options:ScrollOptions={}):ConversationScroll {
  const surface=options.window ?? window;
  let following=options.initial?.following??true,disposed=false;
  let jumpTarget:number|undefined;
  let restoreTop=options.initial&&!following?options.initial.top:undefined;
  let lastTop=viewport.scrollTop,lastHeight=viewport.scrollHeight,lastViewport=viewport.clientHeight;
  let userUpUntil=0,touchY:number|undefined;
  let prepend:{top:number;height:number;anchors:Array<{key:string;offset:number;group:boolean;innerOffset?:number}>}|undefined;
  const snapshot=()=>({top:restoreTop??lastTop,following});
  const remember=()=>{lastTop=viewport.scrollTop;lastHeight=viewport.scrollHeight;lastViewport=viewport.clientHeight;options.onPosition?.(snapshot());};
  const setFollowing=(value:boolean)=>{if(!value)jumpTarget=undefined;if(following!==value){following=value;options.onPaused?.(!value);}};
  const sync=()=>{
    if(disposed || viewport.clientHeight<=0 || prepend)return;
    const bottom=Math.max(0,viewport.scrollHeight-viewport.clientHeight);
    if(restoreTop!==undefined){
      // The first layout can be just a placeholder, before the cached rows,
      // images or the moved project portal have reached their full height.
      viewport.scrollTop=Math.min(bottom,Math.max(0,restoreTop));
      if(bottom>=restoreTop)restoreTop=undefined;
      remember();options.onPaused?.(!following);return;
    }
    // A user can move before the browser dispatches its scroll event. Detect it
    // before a React layout/ResizeObserver callback writes the bottom position.
    // A smaller document can clamp scrollTop; that is not a manual upward move.
    if(viewport.scrollTop < Math.min(lastTop,bottom)-1)setFollowing(false);
    // Only an explicit jump animates. Streaming/layout updates must not restart
    // the browser's current animation on every render or resize.
    if(jumpTarget!==undefined){
      if(viewport.scrollTop<Math.min(bottom,jumpTarget)-1){remember();return;}
      jumpTarget=undefined;
    }
    if(following && Math.abs(viewport.scrollTop-bottom)>1)viewport.scrollTop=bottom;
    remember();
  };
  const onScroll=()=>{
    if(disposed || viewport.clientHeight<=0 || prepend)return;
    const bottom=Math.max(0,viewport.scrollHeight-viewport.clientHeight);
    if(restoreTop!==undefined){
      // A programmatic clamp to the temporary bottom is not a request to follow.
      if(Math.abs(viewport.scrollTop-Math.min(bottom,restoreTop))<=1)return;
      restoreTop=undefined;
    }
    const atBottom=bottom-viewport.scrollTop<=4;
    const layoutChanged=viewport.scrollHeight!==lastHeight || viewport.clientHeight!==lastViewport;
    const requestOlder=!layoutChanged&&Date.now()<userUpUntil&&viewport.scrollTop<lastTop-1&&viewport.scrollTop<=48;
    if(jumpTarget!==undefined&&viewport.scrollTop>=Math.min(bottom,jumpTarget)-1){jumpTarget=undefined;sync();return;}
    if(atBottom)setFollowing(true);
    else if(viewport.scrollTop<Math.min(lastTop,bottom)-1)setFollowing(false);
    // Browser scroll anchoring or keyboard resizing can also move scrollTop.
    // Keep the follow decision across those changes and let measured layout settle.
    if(layoutChanged && following)sync();else remember();
    if(requestOlder){userUpUntil=0;options.onUserTop?.();}
  };
  const arm=()=>{restoreTop=undefined;userUpUntil=Date.now()+1500;};
  const onWheel=(event:WheelEvent)=>{if(event.deltaY)restoreTop=undefined;if(event.deltaY<0)arm();};
  const onTouchStart=(event:TouchEvent)=>{touchY=event.touches[0]?.clientY;};
  const onTouchMove=(event:TouchEvent)=>{restoreTop=undefined;const y=event.touches[0]?.clientY;if(y!==undefined&&touchY!==undefined&&y>touchY)arm();touchY=y;};
  const onPointer=(event:PointerEvent)=>{if(event.target===viewport)arm();};
  const onKey=(event:KeyboardEvent)=>{
    const target=event.target as HTMLElement|null;
    if(target?.closest?.('input,textarea,select,[contenteditable=true]'))return;
    if(['ArrowUp','PageUp','Home'].includes(event.key)||event.key===' '&&event.shiftKey)arm();
  };
  const anchorNodes=()=>[...content.querySelectorAll<HTMLElement>('[data-conversation-key]')];
  const resizeFactory=options.resizeObserver ?? (typeof ResizeObserver==='function'?callback=>new ResizeObserver(callback):undefined);
  const observer=resizeFactory?.(sync);
  observer?.observe(viewport);observer?.observe(content);
  viewport.addEventListener('scroll',onScroll,{passive:true});
  viewport.addEventListener('wheel',onWheel,{passive:true});
  viewport.addEventListener('touchstart',onTouchStart,{passive:true});
  viewport.addEventListener('touchmove',onTouchMove,{passive:true});
  viewport.addEventListener('pointerdown',onPointer,{passive:true});
  viewport.addEventListener('keydown',onKey);
  content.addEventListener('load',sync,true);
  content.addEventListener('toggle',sync,true);
  surface.addEventListener('resize',sync);
  sync();
  return {
    sync,
    snapshot,
    preparePrepend(onlyIfPaused=false){
      if(disposed||prepend)return;
      if(onlyIfPaused){
        const bottom=Math.max(0,viewport.scrollHeight-viewport.clientHeight);
        if(viewport.scrollTop<Math.min(lastTop,bottom)-1)setFollowing(false);
        if(following)return;
      }
      restoreTop=undefined;
      const bounds=viewport.getBoundingClientRect();
      const anchors=anchorNodes().flatMap(node=>{
        const rect=node.getBoundingClientRect(),key=node.getAttribute('data-conversation-key');
        if(node.closest('details:not([open])'))return [];
        const inner=node.closest<HTMLElement>('[data-conversation-scroll]')?.getBoundingClientRect();
        const top=Math.max(bounds.top,inner?.top??bounds.top),bottom=Math.min(bounds.bottom,inner?.bottom??bounds.bottom);
        return key&&rect.height>0&&rect.bottom>top&&rect.top<bottom?[{key,offset:rect.top-bounds.top,group:node.hasAttribute('data-conversation-group'),...(inner?{innerOffset:rect.top-inner.top}:{})}]:[];
      }).sort((a,b)=>Number(a.group)-Number(b.group));
      prepend={top:viewport.scrollTop,height:viewport.scrollHeight,anchors};setFollowing(false);userUpUntil=0;
    },
    restorePrepend(){
      if(disposed||!prepend)return;
      const saved=prepend;prepend=undefined;
      const bounds=viewport.getBoundingClientRect(),nodes=anchorNodes();
      const anchor=saved.anchors.map(saved=>({saved,node:nodes.find(node=>node.getAttribute('data-conversation-key')===saved.key&&!node.closest('details:not([open])')&&node.getBoundingClientRect().height>0)})).find(anchor=>anchor.node);
      if(anchor?.node&&anchor.saved.innerOffset!==undefined){
        const inner=anchor.node.closest<HTMLElement>('[data-conversation-scroll]');
        if(inner)inner.scrollTop+=anchor.node.getBoundingClientRect().top-inner.getBoundingClientRect().top-anchor.saved.innerOffset;
      }
      viewport.scrollTop=anchor?viewport.scrollTop+anchor.node!.getBoundingClientRect().top-bounds.top-anchor.saved.offset:saved.top+viewport.scrollHeight-saved.height;
      remember();
    },
    reset(behavior='auto'){
      if(disposed)return;
      restoreTop=undefined;jumpTarget=undefined;remember();setFollowing(true);
      const bottom=Math.max(0,viewport.scrollHeight-viewport.clientHeight);
      if(behavior==='smooth'&&viewport.clientHeight>0&&Math.abs(viewport.scrollTop-bottom)>1
        &&typeof viewport.scrollTo==='function'&&!surface.matchMedia?.('(prefers-reduced-motion: reduce)').matches){
        jumpTarget=bottom;viewport.scrollTo({top:bottom,behavior:'smooth'});
      }else sync();
    },
    destroy(){disposed=true;observer?.disconnect();viewport.removeEventListener('scroll',onScroll);viewport.removeEventListener('wheel',onWheel);viewport.removeEventListener('touchstart',onTouchStart);viewport.removeEventListener('touchmove',onTouchMove);viewport.removeEventListener('pointerdown',onPointer);viewport.removeEventListener('keydown',onKey);content.removeEventListener('load',sync,true);content.removeEventListener('toggle',sync,true);surface.removeEventListener('resize',sync);},
  };
}
