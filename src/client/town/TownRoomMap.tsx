import {uiText} from '../language';
import type {TownBuildingKind} from '../../shared/town-buildings';
import {useEffect,useId,useRef,useState,type PointerEvent as ReactPointerEvent,type CSSProperties,type ReactNode} from 'react';
import type {StoredWorkspaceProject} from '../../shared/agent-workspace';
import {helixX,ROOM_STEP,type RoomLayout,type RoomAnchors,type RoomPosition} from '../../shared/town-room-layout';
import type {BuildingId} from './town-state';
import {TownRoomIcon} from './TownRoomIcon';
import './town-room-map.css';
type Drag={id:string;pointer:number;startX:number;startY:number;scroll:number;start:RoomPosition;current:RoomPosition;width:number;minY:number;height:number};
const clamp=(n:number,min:number,max:number)=>Math.min(max,Math.max(min,n));
export function TownRoomMap({projects,liveIds,editable,positions,anchors,building,kind='office',counts,onOpen,onMove,onReset,manageButton}:{manageButton?:(room:StoredWorkspaceProject)=>ReactNode;projects:StoredWorkspaceProject[];liveIds:string[];editable:string[];positions:RoomLayout;anchors:RoomAnchors;building:BuildingId;kind?:TownBuildingKind;counts:Record<string,number>;onOpen:(id:string)=>void;onMove:(id:string,value:RoomPosition)=>void;onReset:()=>void}){
 const trailId=useId(),period=ROOM_STEP*4;
 const root=useRef<HTMLDivElement>(null),drag=useRef<Drag|null>(null),[moving,setMoving]=useState<Drag|null>(null),[width,setWidth]=useState(800),[notice,setNotice]=useState('');
 useEffect(()=>{const element=root.current;if(!element)return;const observer=new ResizeObserver(()=>setWidth(element.clientWidth));observer.observe(element);setWidth(element.clientWidth);return()=>observer.disconnect();},[]);
 const cardWidth=Math.min(240,Math.max(144,width*.43)),travel=Math.max(1,width-cardWidth-16);
 const all=liveIds.map(id=>positions[id]).filter(Boolean),minY=moving?.minY??anchors[building]?.y??(all.length?Math.min(...all.map(p=>p.y)):0),height=moving?.height??Math.max(340,(all.length?Math.max(...all.map(p=>p.y)):0)-minY+240);
 const scrollTop=()=>((root.current?.closest('.town-workspace') as HTMLElement|null)?.scrollTop??0)+window.scrollY;
 const cancel=()=>{drag.current=null;setMoving(null);};
 useEffect(()=>{const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')cancel();};window.addEventListener('keydown',escape);window.addEventListener('blur',cancel);return()=>{window.removeEventListener('keydown',escape);window.removeEventListener('blur',cancel);};},[]);
 const start=(event:ReactPointerEvent<HTMLButtonElement>,id:string)=>{
  if(!editable.includes(id)||event.button!==0)return;event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);
  const position=positions[id];drag.current={id,pointer:event.pointerId,startX:event.clientX,startY:event.clientY,scroll:scrollTop(),start:position,current:position,width:travel,minY,height};setMoving({...drag.current});
 };
 const move=(event:ReactPointerEvent<HTMLButtonElement>)=>{const d=drag.current;if(!d||event.pointerId!==d.pointer)return;const dy=event.clientY-d.startY+(scrollTop())-d.scroll;d.current={...d.start,x:clamp(d.start.x+(event.clientX-d.startX)/d.width,0,1),y:Math.round(clamp(d.start.y+dy,d.minY,100000000))};setMoving({...d});};
 const end=(event:ReactPointerEvent<HTMLButtonElement>)=>{const d=drag.current;if(!d||d.pointer!==event.pointerId)return;drag.current=null;setMoving(null);if(d.current.x!==d.start.x||d.current.y!==d.start.y){onMove(d.id,d.current);setNotice('房间位置已调整');}};
 const path=(mirror:boolean)=>{const points:string[]=[];for(let y=0;y<=period;y+=8){const x=helixX(y),px=8+cardWidth/2+(mirror?1-x:x)*travel;points.push(`${points.length?'L':'M'}${px.toFixed(1)} ${y}`);}return points.join(' ');};
 return <>
  <div className="town-room-map-tools"><span>{uiText('拖动手柄自由摆放 · 点击房间进入')}</span><button className="town-text-button" disabled={projects.some(p=>!editable.includes(p.id))} onClick={onReset}>{uiText('恢复双螺旋排列')}</button></div>
  <div ref={root} className={`town-room-map room-theme-${kind}`} style={{height}} aria-label={uiText('房间布局')}>
   <svg className="town-room-trails" width="100%" height={height} aria-hidden="true"><defs><pattern id={trailId} x="0" y={(24-minY)%period} width={width} height={period} patternUnits="userSpaceOnUse"><path d={path(false)}/><path d={path(true)}/></pattern></defs><rect width="100%" height="100%" fill={`url(#${trailId})`}/></svg>
   {projects.map(p=>{const pos=moving?.id===p.id?moving.current:positions[p.id];if(!pos)return null;return <article key={p.id} className={`town-room-node${moving?.id===p.id?' is-moving':''}`} data-room-id={p.id} data-world-y={pos.y} style={{left:8+pos.x*travel,top:24+pos.y-minY,width:cardWidth} as CSSProperties}>
    <button className="town-room-open" aria-label={uiText('进入房间 {0}', p.name)} onClick={()=>onOpen(p.id)}><TownRoomIcon building={kind}/><strong>{p.name}</strong><small>{counts[p.id]??0}{uiText(' 条 Session ')}<span aria-hidden="true">↗</span></small></button>
    {manageButton?.(p)}
    <button className="town-room-drag" disabled={!editable.includes(p.id)} aria-label={uiText('移动房间 {0}', p.name)} title={uiText('拖动摆放；方向键微调，Esc 取消')} onPointerDown={e=>start(e,p.id)} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel} onLostPointerCapture={cancel} onKeyDown={e=>{if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key))return;e.preventDefault();const delta=e.shiftKey?48:16;onMove(p.id,{...pos,x:clamp(pos.x+(e.key==='ArrowLeft'?-delta:e.key==='ArrowRight'?delta:0)/travel,0,1),y:Math.round(clamp(pos.y+(e.key==='ArrowUp'?-delta:e.key==='ArrowDown'?delta:0),minY,100000000))});}}><svg width="16" height="20" viewBox="0 0 16 20" aria-hidden="true"><path d="M5 5h0m6 0h0M5 10h0m6 0h0M5 15h0m6 0h0" stroke="currentColor" strokeWidth="3" strokeLinecap="round"/></svg></button>
   </article>;})}
  </div><span className="town-room-announcement" role="status">{uiText(notice)}</span>
 </>;
}
