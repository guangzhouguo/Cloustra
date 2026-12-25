interface DocumentZoomOptions {
  getZoom:()=>number;
  onZoom:(zoom:number)=>void;
  cancelDrawing:()=>void;
  /** Drawing surfaces disable native panning so Pencil contacts cannot scroll. */
  touchPan?:()=>boolean;
  contentSelector?:string;
}

interface Point {x:number;y:number}
interface PageAnchor {page:HTMLElement;x:number;y:number;offsetX:number;offsetY:number}
interface Pinch {ids:[number,number];distance:number;zoom:number;anchor:PageAnchor|null}
interface PendingZoom {zoom:number;anchor:PageAnchor|null;point:Point}
interface GestureContact {scale:number;point:Point}
interface GestureZoom {scale:number;zoom:number;anchor:PageAnchor|null}
type SafariGestureEvent=Event&{scale?:number;clientX?:number;clientY?:number};
const clampZoom=(zoom:number)=>Math.max(50,Math.min(400,Math.round(zoom)));
const midpoint=(a:Touch,b:Touch):Point=>({x:(a.clientX+b.clientX)/2,y:(a.clientY+b.clientY)/2});
const distance=(a:Touch,b:Touch)=>Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);

/** Keep document gestures inside its scroller, independent of browser/page zoom. */
export function installDocumentZoom(root:HTMLElement,options:DocumentZoomOptions) {
  let pinch:Pinch|null=null,pending:PendingZoom|null=null;
  let suppressDrawing=false,disposed=false;
  let contacts:Touch[]=[];
  let penId:number|null=null,penUntil=0,pan:Touch|null=null;
  const touchPointers=new Set<number>();
  let multiplePointers=false;
  const penOwnsInput=()=>penId!==null||Date.now()<penUntil;
  let gestureActive=false,gestureFromTouch=false;
  let gestureContact:GestureContact|null=null,gestureZoom:GestureZoom|null=null;
  const removals:Array<()=>void>=[];
  const readZoom=()=>{const value=options.getZoom();return Number.isFinite(value)&&value>0?clampZoom(value):100;};
  const anchorAt=(point:Point):PageAnchor|null=>{
    let anchor:PageAnchor|null=null,nearest=Infinity;
    for(const page of root.querySelectorAll<HTMLElement>(options.contentSelector??'.uw-document-page')) {
      const rect=page.getBoundingClientRect();
      if(!(rect.width>0&&rect.height>0))continue;
      const x=Math.max(0,Math.min(1,(point.x-rect.left)/rect.width));
      const y=Math.max(0,Math.min(1,(point.y-rect.top)/rect.height));
      const offsetX=point.x-(rect.left+x*rect.width),offsetY=point.y-(rect.top+y*rect.height);
      const separation=Math.hypot(offsetX,offsetY);
      if(separation<nearest){nearest=separation;anchor={page,x,y,offsetX,offsetY};}
      if(separation===0)break;
    }
    return anchor;
  };
  const applyZoom=()=>{
    // React may coalesce several movements or commit after the final touchend.
    if(disposed||!pending||readZoom()!==pending.zoom)return;
    const {anchor,point}=pending;pending=null;
    if(anchor){
      const rect=anchor.page.getBoundingClientRect();
      if(rect.width>0&&rect.height>0){
        root.scrollLeft+=rect.left+anchor.x*rect.width+anchor.offsetX-point.x;
        root.scrollTop+=rect.top+anchor.y*rect.height+anchor.offsetY-point.y;
      }
    }
    // A new pair can arrive before the previous gesture's last render. Rebase
    // only after its geometry and scroll position are committed together.
    if(!pinch&&contacts.length>=2)startPinch(contacts);
    if(gestureContact&&!gestureZoom&&!gestureFromTouch)startGesture(gestureContact);
  };
  const requestZoom=(value:number,anchor:PageAnchor|null,point:Point)=>{
    if(!Number.isFinite(value)||!Number.isFinite(point.x)||!Number.isFinite(point.y))return;
    const zoom=clampZoom(value),previous=pending?.zoom??readZoom();
    pending={zoom,anchor,point};
    if(zoom!==previous)options.onZoom(zoom);
    // Translation and rounding at the bounds need no React render.
    applyZoom();
  };
  const suppress=(event:Event)=>{if(event.cancelable)event.preventDefault();};
  const startPinch=(touches:Touch[])=>{
    if(pending&&readZoom()!==pending.zoom){pinch=null;return;}
    const [a,b]=touches,length=distance(a,b);
    if(!Number.isFinite(length)||length<1){pinch=null;return;}
    pinch={ids:[a.identifier,b.identifier],distance:length,zoom:pending?.zoom??readZoom(),anchor:anchorAt(midpoint(a,b))};
  };
  const touch=(event:TouchEvent)=>{
    if(disposed)return;
    // Safari may expose Pencil in both Touch Events and Pointer Events.
    if(penOwnsInput()){suppress(event);contacts=[];pinch=null;pan=null;return;}
    const touches=contacts=Array.from(event.touches).filter(item=>(item as Touch&{touchType?:string}).touchType!=='stylus');
    if(options.touchPan?.()&&touches.length===1){
      const current=touches[0];suppress(event);
      if(event.type==='touchmove'&&pan?.identifier===current.identifier){
        const dx=pan.clientX-current.clientX,dy=pan.clientY-current.clientY;
        root.scrollLeft+=dx;root.scrollTop+=dy;
        // A delayed zoom commit must retain the finger's subsequent translation.
        if(pending)pending.point={x:pending.point.x-dx,y:pending.point.y-dy};
      }
      pan=current;
    }else pan=null;
    if(gestureActive&&touches.length){gestureFromTouch=true;gestureZoom=null;gestureContact=null;}
    if(touches.length>=2) {
      suppress(event);
      if(!suppressDrawing){suppressDrawing=true;options.cancelDrawing();}
      const a=pinch&&touches.find(item=>item.identifier===pinch!.ids[0]);
      const b=pinch&&touches.find(item=>item.identifier===pinch!.ids[1]);
      if(!pinch||!a||!b){startPinch(touches);return;}
      if(event.type==='touchmove')requestZoom(pinch.zoom*distance(a,b)/pinch.distance,pinch.anchor,midpoint(a,b));
    } else {
      if(suppressDrawing)suppress(event);
      pinch=null;
      // Keep the remaining finger from starting an accidental drawing stroke.
      if(!touches.length)suppressDrawing=false;
    }
  };
  const pointer=(event:PointerEvent)=>{
    if(disposed)return;
    if(event.pointerType==='pen'){
      if(event.type==='pointerdown'){
        penId=event.pointerId;pan=null;pinch=null;pending=null;contacts=[];suppressDrawing=false;
        gestureActive=false;gestureContact=null;gestureZoom=null;
        options.cancelDrawing();
      }else if(event.pointerId===penId){penId=null;penUntil=Date.now()+350;}
      return;
    }
    if(event.pointerType!=='touch')return;
    if(event.type==='pointerdown'){
      touchPointers.add(event.pointerId);
      if(touchPointers.size>1&&!penOwnsInput()){
        multiplePointers=true;options.cancelDrawing();
      }
    }else touchPointers.delete(event.pointerId);
    const blocked=penOwnsInput()||multiplePointers||suppressDrawing;
    if(!touchPointers.size)multiplePointers=false;
    if(blocked){suppress(event);event.stopImmediatePropagation();}
  };
  const wheel=(event:WheelEvent)=>{
    if(disposed||!event.ctrlKey&&!event.metaKey)return;
    suppress(event);
    if(penOwnsInput()||suppressDrawing||gestureActive||!Number.isFinite(event.deltaY))return;
    const unit=event.deltaMode===1?16:event.deltaMode===2?root.clientHeight:1;
    const point={x:event.clientX,y:event.clientY};
    const zoom=pending?.zoom??readZoom(),anchor=pending?.anchor??anchorAt(point);
    options.cancelDrawing();
    // Bound the exponent as well as the percentage, including extreme wheel deltas.
    requestZoom(zoom*Math.exp(Math.max(-10,Math.min(10,-event.deltaY*unit*.002))),anchor,point);
  };
  const startGesture=(contact:GestureContact)=>{
    if(pending&&readZoom()!==pending.zoom){gestureZoom=null;return;}
    gestureZoom={scale:contact.scale,zoom:readZoom(),anchor:anchorAt(contact.point)};
  };
  const gesture=(event:SafariGestureEvent)=>{
    if(disposed)return;
    suppress(event);
    if(penOwnsInput())return;
    if(event.type==='gestureend'){
      gestureActive=false;gestureFromTouch=false;gestureContact=null;gestureZoom=null;return;
    }
    if(event.type==='gesturestart'){
      gestureActive=true;gestureFromTouch=contacts.length>0;gestureContact=null;gestureZoom=null;
      if(!gestureFromTouch)options.cancelDrawing();
    }
    // iOS emits both streams. Keep touch ownership through gestureend, even if
    // the last touchend arrives before WebKit's final gesturechange.
    if(gestureFromTouch||contacts.length)return;
    const scale=event.scale;
    if(scale===undefined||!Number.isFinite(scale)||scale<=0)return;
    const rect=root.getBoundingClientRect();
    const point={x:Number.isFinite(event.clientX)?event.clientX!:rect.left+rect.width/2,y:Number.isFinite(event.clientY)?event.clientY!:rect.top+rect.height/2};
    gestureContact={scale,point};
    if(!gestureZoom){startGesture(gestureContact);return;}
    requestZoom(gestureZoom.zoom*scale/gestureZoom.scale,gestureZoom.anchor,point);
  };
  const listen=(type:string,handler:EventListener,capture=false)=>{
    const settings={passive:false,capture};
    root.addEventListener(type,handler,settings);
    removals.push(()=>root.removeEventListener(type,handler,settings));
  };
  for(const type of ['touchstart','touchmove','touchend','touchcancel'])listen(type,touch as EventListener,true);
  for(const type of ['pointerdown','pointerup','pointercancel','lostpointercapture'])listen(type,pointer as EventListener,true);
  listen('wheel',wheel as EventListener);
  for(const type of ['gesturestart','gesturechange','gestureend'])listen(type,gesture);
  return {applyZoom,zoomTo(value:number){
    const rect=root.getBoundingClientRect(),point={x:rect.left+root.clientWidth/2,y:rect.top+root.clientHeight/2};
    requestZoom(value,anchorAt(point),point);
  },dispose(){
    if(disposed)return;
    disposed=true;penId=null;touchPointers.clear();pan=null;pinch=null;pending=null;suppressDrawing=false;contacts=[];
    gestureActive=false;gestureContact=null;gestureZoom=null;
    for(const remove of removals)remove();
  }};
}
