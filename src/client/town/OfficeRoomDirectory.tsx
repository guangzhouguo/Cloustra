import {Fragment,useEffect,useId,useLayoutEffect,useRef,useState,type CSSProperties,type KeyboardEvent,type PointerEvent,type ReactNode} from 'react';
import type {StoredWorkspaceProject} from '../../shared/agent-workspace';
import type {TownBuildingKind} from '../../shared/town-buildings';
import {resetRoomPositions,type RoomLayout} from '../../shared/town-room-layout';
import {uiText} from '../language';
import {Icon} from '../icons';
import {OfficeRoomArt,OfficeRoomArtDefs} from './OfficeRoomArt';
import {OfficeRoomTracks} from './OfficeRoomTracks';
import {useTownBack} from './useTownBack';
import {officeDrop,officeMetrics,officeRoomPoints,officeTop,roomGap,type OfficePoint} from './office-room-layout';
import type {BuildingId} from './town-state';
import './office-room-directory.css';

interface Props {
 name:string;
 building:BuildingId;
 kind?:TownBuildingKind;
 tools?:ReactNode;
 backLabel?:string;
 projects:StoredWorkspaceProject[];
 counts:Map<string,number>;
 ready:boolean;
 loading:boolean;
 positions:RoomLayout;
 origin:number;
 editable:string[];
 onChange:(update:(layout:RoomLayout)=>RoomLayout)=>void;
 search:string;
 onSearch:(query:string)=>void;
 scroll:{beforeSearch:number;returnTo:number};
 onTown:()=>void;
 onOpen:(id:string)=>void;
 onManage:()=>void;
 onCreate:()=>void;
 onProjects:()=>void;
 sessionImport:ReactNode;
 manageButton?:(room:StoredWorkspaceProject)=>ReactNode;
 feedback?:ReactNode;
}
interface Drag {
 pointer:number;
 node:HTMLElement;
 start:OfficePoint;
 current:OfficePoint;
 x:number;
 y:number;
 scroll:number;
 frame:number;
 target?:HTMLElement;
}
const workspace=(node:HTMLElement)=>node.closest<HTMLElement>('.town-workspace')!;
function roomCount(total:number,filtered:boolean){
 if(filtered)return total===1?uiText('找到 1 个房间'):uiText('找到 {0} 个房间',total);
 return total===1?uiText('1 个主题房间'):uiText('{0} 个主题房间',total);
}

function roomTitle(name:string){
 if(!/^[a-zA-Z]{12,}$/.test(name))return name;
 return name.split(/(?=[A-Z])/).map((word,i)=><Fragment key={i}>{i>0&&<wbr/>}{word}</Fragment>);
}

export function OfficeRoomDirectory({name,building,kind='office',tools,backLabel,projects,counts,ready,loading,positions,origin,editable,onChange,search,onSearch,scroll,onTown,onOpen,onManage,onCreate,onProjects,sessionImport,manageButton,feedback}:Props){
 const prefix=useId(),floor=useRef<HTMLDivElement>(null),toolbar=useRef<HTMLDivElement>(null);
 const drag=useRef<Drag|null>(null);
 const [width,setWidth]=useState(900),[notice,setNotice]=useState('');
 const query=search.trim().toLocaleLowerCase();
 const rooms=new Map(projects.map(p=>[p.id,p]));
 const visible=projects.filter(p=>positions[p.id]&&p.name.toLocaleLowerCase().includes(query));
 const enabled=new Set(editable);
 const m=officeMetrics(width);
 const {points,ordered,bottom,shift,links,head}=officeRoomPoints(visible.map(p=>p.id),positions,origin,m,!!query);
 const maxHeight=Math.max(bottom,182);
 const pendingScroll=useRef<number|null>(scroll.returnTo);
 const previousIds=useRef<Set<string>>(new Set());

 function cancel(){
  const d=drag.current;
  if(!d)return;
  cancelAnimationFrame(d.frame);
  d.target?.classList.remove('is-target');
  d.node.classList.remove('is-moving');
  d.node.style.removeProperty('transform');
  d.node.parentElement?.style.removeProperty('min-height');
  drag.current=null;
 }
 useLayoutEffect(()=>{
  const node=floor.current!;
  const resize=()=>{
   if(!node.clientWidth)return;
   setWidth(node.clientWidth);
  };
  const observer=new ResizeObserver(resize);
  resize();observer.observe(node);
  return ()=>observer.disconnect();
 },[]);
 useLayoutEffect(()=>{
  const node=floor.current!;
  const scroller=workspace(node);
  if(!query&&ordered.length&&previousIds.current.size&&!previousIds.current.has(ordered[0]))pendingScroll.current=0;
  if(!query)previousIds.current=new Set(ordered);
  if(pendingScroll.current!==null&&node.clientWidth===width){
   scroller.scrollTop=pendingScroll.current;
   pendingScroll.current=null;
  }
 });
 useEffect(()=>{
  const escape=(event:globalThis.KeyboardEvent)=>{if(event.key==='Escape')cancel();};
  window.addEventListener('keydown',escape);window.addEventListener('blur',cancel);
  return ()=>{cancel();window.removeEventListener('keydown',escape);window.removeEventListener('blur',cancel);};
 },[width,query,origin]);

 useTownBack(floor,!!query,()=>filter(''));
 function filter(value:string){
  if(!query&&value.trim())scroll.beforeSearch=workspace(floor.current!).scrollTop;
  pendingScroll.current=value.trim()?0:scroll.beforeSearch;
  onSearch(value);
 }
 function reset(){
  pendingScroll.current=0;
  onSearch('');
  // Preserve the current reading order, independent of the project directory's sort order.
  const ids=projects.map(p=>p.id).sort((a,b)=>positions[b].y-positions[a].y);
  onChange(current=>resetRoomPositions(current,ids,building,origin));
  workspace(floor.current!).scrollTop=0;
 }
 function swapTarget(id:string,point:OfficePoint){
  return ordered.find(other=>{
   if(other===id||!enabled.has(other))return false;
   const p=points.get(other)!;
   return Math.abs(p.left-point.left)<m.cardWidth*.44&&Math.abs(p.top-point.top)<m.height*.48;
  });
 }
 function save(id:string,point:OfficePoint){
  if(!enabled.has(id)||query)return;
  const target=swapTarget(id,point);
  if(!target&&ordered.some(other=>{
   const p=points.get(other)!;
   return other!==id&&Math.abs(p.left-point.left)<m.cardWidth+roomGap&&Math.abs(p.top-point.top)<m.height+roomGap;
  })){
   setNotice(uiText('该位置没有足够空间'));
   return;
  }
  const drop=officeDrop(point,m,origin,shift);
  if(point.top===points.get(id)!.top)drop.y=positions[id].y;
  onChange(current=>{
   if(current[id]?.building!==building)return current;
   if(target&&current[target]?.building===building)return {...current,[id]:current[target],[target]:current[id]};
   return {...current,[id]:{building,...drop}};
  });
  setNotice(uiText('房间位置已调整'));
 }
 function start(event:PointerEvent<HTMLButtonElement>,id:string){
  if(event.button!==0||drag.current||query||!enabled.has(id))return;
  const node=event.currentTarget.parentElement!,point=points.get(id)!;
  event.preventDefault();
  event.currentTarget.setPointerCapture(event.pointerId);
  drag.current={pointer:event.pointerId,node,start:point,current:point,x:event.clientX,y:event.clientY,scroll:workspace(node).scrollTop,frame:0};
 }
 function move(event:PointerEvent<HTMLButtonElement>){
  const d=drag.current;
  if(!d||d.pointer!==event.pointerId)return;
  const {clientX,clientY}=event;
  const scroller=workspace(d.node),map=d.node.parentElement!;
  cancelAnimationFrame(d.frame);
  // Paint only the moving card. Commit one layout patch on release.
  const paint=()=>{
   if(drag.current!==d||!d.node.isConnected)return;
   const rect=scroller.getBoundingClientRect();
   const edge=Math.max(rect.top,toolbar.current!.getBoundingClientRect().bottom);
   const speed=Math.max(-12,Math.min(12,Math.min(clientY-edge-32,0)+Math.max(clientY-rect.bottom+32,0)));
   const before=scroller.scrollTop;
   const left=Math.round(Math.max(7,Math.min(7+m.travel,d.start.left+clientX-d.x)));
   const top=Math.round(Math.max(officeTop,Math.min(maxHeight+2*m.step,d.start.top+clientY-d.y+before-d.scroll)));
   d.current={left,top};
   const target=swapTarget(d.node.dataset.roomId!,d.current);
   if(target!==d.target?.dataset.roomId){
    d.target?.classList.remove('is-target');
    d.target=target?map.querySelector<HTMLElement>('[data-room-id="'+target+'"]')??undefined:undefined;
    d.target?.classList.add('is-target');
   }
   d.node.classList.add('is-moving');
   d.node.style.transform='translate('+(left-d.start.left)+'px,'+(top-d.start.top)+'px)';
   map.style.minHeight=Math.ceil(top+m.height+28)+'px';
   if(speed){
    scroller.scrollTop+=Math.sign(speed)*Math.ceil(Math.abs(speed)/3);
    if(scroller.scrollTop!==before)d.frame=requestAnimationFrame(paint);
   }
  };
  paint();
 }
 function end(event:PointerEvent<HTMLButtonElement>,id:string){
  const d=drag.current;
  if(!d||event.pointerId!==d.pointer)return;
  cancel();
  if(d.start.left!==d.current.left||d.start.top!==d.current.top)save(id,d.current);
 }
 function nudge(event:KeyboardEvent<HTMLButtonElement>,id:string){
  if(drag.current||!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))return;
  event.preventDefault();
  const point=points.get(id)!,amount=event.shiftKey?48:16;
  save(id,{
   left:Math.max(7,Math.min(7+m.travel,point.left+(event.key==='ArrowLeft'?-amount:event.key==='ArrowRight'?amount:0))),
   top:Math.max(officeTop,point.top+(event.key==='ArrowUp'?-amount:event.key==='ArrowDown'?amount:0)),
  });
 }
 const resetName=uiText('恢复双螺旋排列');
 const style={
  height:maxHeight,
  '--room-title-size':(m.cardWidth<131?12.5:m.cardWidth<174?13.5:m.cardWidth<215?14:15)+'px',
  '--room-padding':m.cardWidth<205?'8px':'10px',
  '--room-art-width':Math.min(96,Math.max(57,Math.round(m.cardWidth*.345)))+'px',
 } as CSSProperties;
 return <div className="office-room-directory">
  <div className="office-directory-head">
   <div className="office-directory-title">
    <button type="button" onClick={onTown} aria-label={backLabel??uiText('城镇总览')} title={backLabel??uiText('返回城镇总览')}><Icon name="chevron" size={19}/></button>
    <h1>{name}</h1>
    <span role="status">{roomCount(visible.length,!!query)}</span>
   </div>
   {sessionImport}
   <button type="button" className="office-place" aria-label={uiText('安排已有项目')} onClick={onManage}><Icon name="folder" size={16}/><span>{uiText('安排已有项目')}</span><span>{uiText('安排项目')}</span></button>
   <button type="button" className="office-new" aria-label={uiText('新建主题房间')} disabled={!ready} onClick={()=>{scroll.returnTo=0;filter('');onCreate();}}><Icon name="plus" size={17}/>{uiText('新建主题房间')}</button>
  </div>
  <div className="office-room-floor" ref={floor}>
   <div className="office-room-toolbar" ref={toolbar}>
    <label><Icon name="search" size={16}/><input type="search" value={search} onChange={e=>filter(e.target.value)} placeholder={tools&&width<310?uiText('搜索'):uiText('搜索主题房间')} aria-label={uiText('搜索主题房间')}/></label>
    {tools}
    <button type="button" className="office-all" onClick={onProjects} aria-label={uiText('全部项目')} title={uiText('全部项目')}><span>{uiText('全部项目')}</span><span aria-hidden="true">↗</span></button>
    <button type="button" className="office-reset" title={resetName} aria-label={resetName} disabled={!!query||!projects.length||projects.some(p=>!enabled.has(p.id)||!positions[p.id])} onClick={reset}><Icon name="refresh" size={16}/><span>{resetName}</span></button>
   </div>
   {feedback}
   {ordered.length?<div className="town-room-map office-room-map" style={style} data-shape={m.shape} data-columns={m.slim?1:m.pairs*2} role="region" aria-label={uiText('房间布局')}>
    <OfficeRoomArtDefs prefix={prefix}/>
    {ordered.length>1&&!m.slim&&<OfficeRoomTracks prefix={prefix} metrics={m} links={links} head={head}/>}
    {ordered.map(id=>{
     const room=rooms.get(id)!,p=points.get(id)!;
     return <article key={id} className="town-room-node" data-room-id={id} data-world-y={positions[id].y} style={{...p,width:m.cardWidth,height:m.height}}>
      <button className="town-room-open" type="button" title={room.name} aria-label={uiText('进入房间 {0}',room.name)} onClick={()=>{scroll.returnTo=workspace(floor.current!).scrollTop;onOpen(id);}}>
       <OfficeRoomArt prefix={prefix} kind={kind} index={parseInt(id.slice(0,8),16)||0}/>
       <span className="office-room-info"><strong>{roomTitle(room.name)}</strong><small><Icon name="chat" size={13}/>{counts.get(id)===1?uiText('1 条会话'):uiText('{0} 条会话',counts.get(id)??0)}</small></span>
      </button>
      {!query&&<button className="town-room-drag" type="button" disabled={!enabled.has(id)} aria-label={uiText('移动房间 {0}',room.name)} title={uiText('拖动摆放；方向键微调，Esc 取消')}
       onPointerDown={e=>start(e,id)} onPointerMove={move} onPointerUp={e=>end(e,id)} onPointerCancel={cancel} onLostPointerCapture={cancel} onKeyDown={e=>nudge(e,id)}>
       <svg width="16" height="20" viewBox="0 0 16 20" aria-hidden="true"><path d="M5 5h0m6 0h0M5 10h0m6 0h0M5 15h0m6 0h0" stroke="currentColor" strokeWidth="3" strokeLinecap="round"/></svg>
      </button>}
      {manageButton?.(room)}
     </article>;
    })}
   </div>:<div className="town-empty" role="status">
    <p>{query?uiText('没有匹配的主题房间。'):loading?uiText('正在读取房间…'):uiText('这里还没有主题房间。点击“新建主题房间”，给工作起个名字。')}</p>
    {query&&<button className="town-text-button" type="button" onClick={()=>filter('')}>{uiText('清除搜索')}</button>}
   </div>}
   <span className="town-room-announcement" role="status">{notice}</span>
  </div>
 </div>;
}
