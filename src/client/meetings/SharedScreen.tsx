import {uiText} from '../language';
import {useEffect,useLayoutEffect,useRef,useState,type PointerEvent,type ReactNode} from 'react';
import type {Track} from 'livekit-client';

type Screen={id:string;name:string;track:Track;dimensions?:Track.Dimensions};
type Props={current:Screen;peopleHidden:boolean;togglePeople:()=>void;floating:boolean;toggleFloating:()=>void};
const clamp=(n:number,low:number,high:number)=>Math.min(high,Math.max(low,n));

// A background subscription can pause on its last decoded frame. Keep the
// element attached and measurable while waiting for a fresh composited frame.
function protectResume(element:HTMLVideoElement){
 let hiddenAt=document.hidden?performance.now():undefined;
 let callback:number|undefined,timer:number|undefined;
 function clear(){
  if(callback!==undefined)element.cancelVideoFrameCallback(callback);
  window.clearTimeout(timer);
  callback=timer=undefined;
  element.style.removeProperty('opacity');
 }
 function changed(){
  if(document.hidden){hiddenAt=performance.now();return;}
  const elapsed=hiddenAt===undefined?0:performance.now()-hiddenAt;
  hiddenAt=undefined;
  if(elapsed<5000||document.pictureInPictureElement===element||!element.requestVideoFrameCallback)return;
  clear();
  element.style.opacity='0';
  callback=element.requestVideoFrameCallback(clear);
  // A still screen or a browser that suppresses callbacks must remain usable.
  timer=window.setTimeout(clear,1200);
 }
 document.addEventListener('visibilitychange',changed);
 return ()=>{document.removeEventListener('visibilitychange',changed);clear();};
}

export function SharedScreen({current,peopleHidden,togglePeople,floating,toggleFloating}:Props){
 const {id,track,dimensions}=current;
 const pane=useRef<HTMLDivElement>(null),video=useRef<HTMLVideoElement>(null);
 const [pip,setPip]=useState(false);
 const [error,setError]=useState(''),[height,setHeight]=useState<number>(),[zoom,setZoom]=useState(0);
 const [measured,measure]=useState(0),[stats,showStats]=useState(false),[info,setInfo]=useState('');
 const drag=useRef<{x:number;y:number;left:number;top:number}|null>(null);
 const resize=useRef<{y:number;height:number}|null>(null);

 useLayoutEffect(()=>{
  setZoom(0);setError('');setInfo('');
  const element=video.current!;
  // Attach the active presenter. LiveKit observes the element's real size.
  track.attach(element);
  void element.play().catch(()=>{});
  const reset=protectResume(element);
  return ()=>{reset();track.detach(element);};
 },[id,track]);
 useLayoutEffect(()=>{
  if(!zoom)pane.current?.scrollTo(0,0);
 },[id,zoom]);
 useEffect(()=>{
  const frame=pane.current!.parentElement!,element=video.current!;
  // Measure the space offered by the layout, not the fitted video. Measuring
  // the latter would keep the player stuck at its old width after a resize.
  const observer=new ResizeObserver(()=>measure(frame.clientHeight));
  observer.observe(frame);
  const updatePip=()=>setPip(document.pictureInPictureElement===element);
  element.addEventListener('enterpictureinpicture',updatePip);
  element.addEventListener('leavepictureinpicture',updatePip);
  return ()=>{
   observer.disconnect();
   element.removeEventListener('enterpictureinpicture',updatePip);
   element.removeEventListener('leavepictureinpicture',updatePip);
   if(document.pictureInPictureElement===element)void document.exitPictureInPicture().catch(()=>{});
  };
 },[]);
 useEffect(()=>{
  if(!stats)return;
  const element=video.current!;
  let at=performance.now(),frames=element.getVideoPlaybackQuality?.().totalVideoFrames;
  function read(){
   const now=performance.now(),count=element.getVideoPlaybackQuality?.().totalVideoFrames;
   const fps=count!=null && frames!=null && now-at>500?' · '+Math.round(1000*(count-frames)/(now-at))+' fps':'';
   setInfo(element.videoWidth?element.videoWidth+' × '+element.videoHeight+' · '+(track.currentBitrate/1e6).toFixed(2)+' Mbps'+fps:uiText('等待画面'));
   frames=count;at=now;
  }
  read();
  const timer=window.setInterval(read,1000);
  return ()=>window.clearInterval(timer);
 },[stats,track]);

 const width=dimensions?.width||video.current?.videoWidth||1920;
 const sourceHeight=dimensions?.height||video.current?.videoHeight||1080;
 const fit=()=>Math.min((pane.current?.clientWidth||width)/width,(pane.current?.clientHeight||sourceHeight)/sourceHeight);
 function step(direction:number){
  setZoom(value=>clamp(Math.round((value||100*fit())/5)*5+direction*15,10,400));
 }
 useEffect(()=>{
  const box=pane.current!;
  const wheel=(event:WheelEvent)=>{
   if(!(event.ctrlKey||event.metaKey)||!event.deltaY)return;
   event.preventDefault();
   step(event.deltaY<0?1:-1);
  };
  box.addEventListener('wheel',wheel,{passive:false});
  return ()=>box.removeEventListener('wheel',wheel);
 },[width,sourceHeight]);

 async function popOut(){
  setError('');
  try{
   if(pip)await document.exitPictureInPicture();
   else await video.current!.requestPictureInPicture();
  }catch{setError(uiText('当前无法打开画中画。'));}
 }
 function beginPan(e:PointerEvent<HTMLDivElement>){
  if(!zoom||e.button!==0||e.pointerType==='touch')return;
  const box=e.currentTarget;
  drag.current={x:e.clientX,y:e.clientY,left:box.scrollLeft,top:box.scrollTop};
  box.setPointerCapture(e.pointerId);
 }
 const min=160,max=Math.max(min,Math.round(window.innerHeight*.92));
 const adjust=(n:number)=>setHeight(clamp(n,min,max));
 const maxWidth=!height&&measured?Math.ceil(measured*16/9):undefined;
 return <div className={'meeting-shared'+(height?' sized':'')} style={{maxWidth}}>
  <div className="meeting-share-tools">
   <span className="meeting-presenter">{uiText('{0} 正在共享',current.name)}</span>
   <div className="meeting-zoom">
    <button type="button" aria-label={uiText('缩小')} disabled={zoom===10} onClick={()=>step(-1)}>−</button>
    <button type="button" aria-label={zoom?uiText('适应窗口'):uiText('放大共享画面')} title={zoom?uiText('适应窗口'):uiText('按发布尺寸显示')}
     onClick={()=>setZoom(zoom?0:100)}>{zoom?zoom+uiText('% · 适应'):uiText('原始大小')}</button>
    <button type="button" aria-label={uiText('放大')} disabled={zoom===400} onClick={()=>step(1)}>＋</button>
   </div>
   <button type="button" aria-pressed={stats} onClick={()=>showStats(v=>!v)}>{uiText('画质')}</button>
   {!peopleHidden && <button type="button" onClick={toggleFloating}>{floating?uiText('固定参会者'):uiText('悬浮参会者')}</button>}
   <button type="button" onClick={togglePeople}>{peopleHidden?uiText('显示参会者'):uiText('隐藏参会者')}</button>
   {document.pictureInPictureEnabled && <button type="button" onClick={()=>void popOut()}>{pip?uiText('返回会议画面'):uiText('画中画')}</button>}
  </div>
  {(stats||error)&&<div className="meeting-share-info">{error||info}</div>}
  <div className="meeting-share-frame">
   <div className="meeting-share-window" ref={pane} tabIndex={zoom?0:undefined} aria-label={zoom?uiText('滚动查看共享画面'):undefined}
    style={height?{height}:undefined} onPointerDown={beginPan}
    onLostPointerCapture={()=>{drag.current=null;}}
    onPointerMove={e=>{
     const start=drag.current;
     if(start)e.currentTarget.scrollTo(start.left+start.x-e.clientX,start.top+start.y-e.clientY);
    }}>
    <div className="meeting-share-content" style={zoom?{width:width*zoom/100,height:sourceHeight*zoom/100}:undefined}>
     <video ref={video} autoPlay playsInline muted aria-label={current.name+uiText('的共享画面')}/>
    </div>
   </div>
  </div>
  <div role="separator" tabIndex={0} aria-label={uiText('调整共享画面高度')} aria-orientation="horizontal"
   aria-valuemin={Math.min(min,measured||min)} aria-valuemax={max} aria-valuenow={measured||min} title={uiText('拖动调整高度，双击恢复')}
   className="meeting-share-resize" onDoubleClick={()=>setHeight(undefined)}
   onPointerDown={e=>{
    if(e.button!==0)return;
    resize.current={y:e.clientY,height:pane.current!.clientHeight};
    e.currentTarget.setPointerCapture(e.pointerId);
   }}
   onPointerMove={e=>{if(resize.current)adjust(resize.current.height+e.clientY-resize.current.y);}}
   onLostPointerCapture={()=>{resize.current=null;}}
   onKeyDown={e=>{
    if(e.key==='ArrowUp'||e.key==='ArrowDown'){
     e.preventDefault();adjust(pane.current!.clientHeight+(e.key==='ArrowUp'?-32:32));
    }else if(e.key==='Enter')setHeight(undefined);
   }}/>
 </div>;
}

// Move the existing strip so toggling layout never reconnects cameras.
export function ParticipantStrip({floating,children}:{floating:boolean;children:ReactNode}){
 const strip=useRef<HTMLDivElement>(null);
 const drag=useRef<{x:number;y:number}|null>(null);
 function position(x:number,y:number){
  const el=strip.current!,parent=el.parentElement!;
  el.style.left=clamp(x,4,parent.clientWidth-el.offsetWidth-4)+'px';
  el.style.top=clamp(y,50,parent.clientHeight-el.offsetHeight-30)+'px';
 }
 useLayoutEffect(()=>{
  const el=strip.current!;
  if(!floating)return;
  const observer=new ResizeObserver(()=>{
   if(el.offsetWidth)position(el.offsetLeft,el.offsetTop);
  });
  observer.observe(el);
  observer.observe(el.parentElement!);
  return ()=>{observer.disconnect();el.style.removeProperty('left');el.style.removeProperty('top');};
 },[floating]);
 return <div className={'meeting-people'+(floating?' floating':'')} ref={strip}>
  {floating && <button type="button" className="meeting-move" aria-label={uiText('移动参会者小窗')} title={uiText('拖动或使用方向键移动，按回车归位')}
   onPointerDown={e=>{
    if(e.button!==0)return;
    drag.current={x:e.clientX-strip.current!.offsetLeft,y:e.clientY-strip.current!.offsetTop};
    e.currentTarget.setPointerCapture(e.pointerId);
   }}
   onPointerMove={e=>{if(drag.current)position(e.clientX-drag.current.x,e.clientY-drag.current.y);}}
   onLostPointerCapture={()=>{drag.current=null;}}
   onKeyDown={e=>{
    const dx=e.key==='ArrowLeft'?-24:e.key==='ArrowRight'?24:0;
    const dy=e.key==='ArrowUp'?-24:e.key==='ArrowDown'?24:0;
    if(dx||dy){e.preventDefault();position(strip.current!.offsetLeft+dx,strip.current!.offsetTop+dy);}
   }}
   onClick={e=>{if(!e.detail)position(Infinity,Infinity);}}>⠿</button>}
  {children}
 </div>;
}
