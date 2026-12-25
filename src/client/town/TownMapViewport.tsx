import {isSystemBuilding} from '../../shared/town-buildings';
import {uiText} from '../language';
import {useTownBack} from './useTownBack';
import {isFixedEntrance} from './workspace-buildings';
import {useLayoutEffect,useRef,type ReactNode,type PointerEvent} from 'react';
import {Icon} from '../icons';
import {installOfficeZoom} from './office-zoom';
import {maxBuildingSize as maxSize} from './town-building-geometry';
import {minSize,type NameTarget,type TownMapEditor} from './useTownMapEditor';
import './town-map-viewport.css';

export function TownMapLabel({name,office}:{name:string;office:boolean}){
 const label=Array.from(name);
 const latin=/^[\x20-\x7e]+$/.test(name);
 const width=Math.min(174,label.length*(latin?12:20)+20);
 const limit=latin?17:8;
 const fontSize=!latin||label.length<=12?20:label.length<=15?16:15;
 // Keep the tall office's sign inside the doorway, clear of the roof in the next row.
 return <g className="map-pin" transform={office?'translate(0 46)':'translate(0 52)'} fill="#25382f">
  <path className="town-name-hit" d={`M${-width/2} 2h${width}`}/>
  <rect x={-width/2} y="-16" width={width} height="37" rx="14" fill="#fffffff5" stroke="#d5dccf" strokeWidth="1.5"/>
  <text y="10" textAnchor="middle" fontSize={fontSize} fontWeight="650">
   {label.length>limit?label.slice(0,limit-1).join('')+'…':name}
  </text>
 </g>;
}

function InlineName({target,finish}:{target:NameTarget;finish:(name?:string)=>void}){
 const form=useRef<HTMLFormElement>(null),input=useRef<HTMLInputElement>(null);
 const finished=useRef(false);
 function close(save:boolean,focus=false){
  if(finished.current)return;
  finished.current=true;
  finish(save?input.current?.value:undefined);
  if(focus)target.anchor.focus({preventScroll:true});
 }
 useLayoutEffect(()=>{
  const field=form.current!,view=field.parentElement!;
  function position(){
   const label=target.anchor.getBoundingClientRect(),box=view.getBoundingClientRect();
   const left=Math.max(8,Math.min(view.clientWidth-field.offsetWidth-8,label.left+label.width/2-box.left-field.offsetWidth/2));
   field.style.left=view.scrollLeft+left+'px';
   field.style.top=view.scrollTop+Math.max(0,Math.min(view.clientHeight-field.offsetHeight,label.top+label.height/2-box.top-field.offsetHeight/2))+'px';
  }
  position();input.current?.focus({preventScroll:true});input.current?.select();
  const observer=new ResizeObserver(position);observer.observe(view);
  view.addEventListener('scroll',position);
  return ()=>{observer.disconnect();view.removeEventListener('scroll',position);};
 },[target]);
 return <form ref={form} className="town-inline-name"
  onSubmit={e=>{e.preventDefault();close(true,true);}}
  onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))close(true);}}
  onKeyDown={e=>{
   e.stopPropagation();
   if(e.nativeEvent.isComposing)return;
   if(e.key==='Escape'){e.preventDefault();close(false,true);}
  }}>
  <input ref={input} defaultValue={target.item.name} maxLength={40} aria-label={uiText('建筑名称')} autoComplete="off" enterKeyHint="done"/>
  <button type="button" aria-label={uiText('取消改名')} onPointerDown={e=>e.preventDefault()} onClick={()=>close(false,true)}>×</button>
  <button type="submit" aria-label={uiText('保存名称')} onPointerDown={e=>e.preventDefault()}><Icon name="check" size={18}/></button>
 </form>;
}

export type TownRemoval={
 localOnly:boolean;
 removed:readonly {id:string;name:string}[];
 remove:(id:string)=>void;
 restore:(id:string)=>void;
};
function RemoveBuilding({id,name,onRemove,localOnly}:{localOnly:boolean;id:string;name:string;onRemove:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null);
 return <>
  <button type="button" className="town-delete-building" disabled={!id} onClick={()=>dialog.current?.showModal()}>{uiText('删除建筑')}</button>
  <dialog ref={dialog} className="town-create-dialog" aria-label={uiText('删除建筑')}>
   <form method="dialog">
    <header><h3>{uiText('删除「{0}」？',name)}</h3></header>
    <p className="town-muted">{isFixedEntrance(id)?(localOnly?uiText('主机版本较旧，只在这台设备上移除入口，可在编辑模式恢复。'):uiText('只从地图移除入口，之后可在编辑模式恢复。')):uiText('楼内项目会回到 AI 中心，建筑本身无法恢复。')}{uiText('房间、文件和会话都会保留。')}</p>
    <footer><button type="submit" className="town-secondary">{uiText('取消')}</button>
     <button type="button" className="town-primary" onClick={()=>{dialog.current?.close();onRemove();}}>{uiText('确认删除')}</button></footer>
   </form>
  </dialog>
 </>;
}
type Props={removal?:TownRemoval;navigation?:ReactNode;editor:TownMapEditor;tools:ReactNode;children:ReactNode};
export function TownMapViewport({removal,navigation,editor,tools,children}:Props){
 const viewport=useRef<HTMLDivElement>(null);
 const pan=useRef<{id:number;x:number;left:number}|null>(null);
 const {buildings,target,select,value,change,editing,edit,renaming,drag}=editor;
 useTownBack(viewport,editing,()=>{
  if(renaming)editor.finishName();
  else edit(false);
 });
 const percent=Math.round(value);
 const latestChange=useRef(change);
 useLayoutEffect(()=>{latestChange.current=change;},[change]);
 useLayoutEffect(()=>{
  const view=viewport.current;
  if(!view||!editing||renaming)return;
  // A touch on an SVG child can still start a native scroll and cancel
  // pointer capture. Only claim one-finger moves that began on movable art.
  const keepDrag=(event:TouchEvent)=>{
   if(event.touches.length===1&&event.cancelable&&(event.target as Element).closest('.town-building-entry[data-movable]'))event.preventDefault();
  };
  view.addEventListener('touchmove',keepDrag,{passive:false});
  const stopZoom=installOfficeZoom(view,factor=>{
   if(factor>0&&Number.isFinite(factor))latestChange.current(current=>current*factor);
  });
  return ()=>{view.removeEventListener('touchmove',keepDrag);stopZoom();};
 },[editing,renaming]);
 function beginPan(e:PointerEvent<HTMLDivElement>){
  const view=e.currentTarget;
  if(e.pointerType!=='mouse'||e.button!==0||(e.target as Element).closest('button,input,.town-building,[role=button]'))return;
  if(e.target===view||view.scrollWidth<=view.clientWidth)return;
  e.preventDefault();
  view.setPointerCapture(e.pointerId);
  pan.current={id:e.pointerId,x:e.clientX,left:view.scrollLeft};
 }
 return <>
  <div className="town-map-bar" data-editing={editing||undefined}>
   {editing?<><span className="town-edit-hint">{isSystemBuilding(target)?uiText('系统建筑 · 可移动和调整大小'):uiText('点名称改名 · 拖动建筑摆放')}</span>
    <div className="town-size-controls" role="group" aria-label={uiText('建筑大小')} title={uiText('按住 Ctrl 滚动滚轮，或用双指捏合，调整所选建筑')}>
     <select aria-label={uiText('选择要调整大小的建筑')} value={target} onChange={e=>select(e.target.value)}>
      <option value="">{uiText('全部建筑')}</option>
      {buildings.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
     </select>
     <div className="map-scale">
      <button type="button" aria-label={uiText('缩小建筑')} title={uiText('缩小建筑')} disabled={percent<=minSize} onClick={()=>change(v=>Math.round(v)-10)}>−</button>
      <button type="button" aria-label={uiText('重置建筑大小')} title={target?uiText('将所选建筑恢复到 100%'):uiText('将所有建筑恢复到 100%')} onClick={()=>change(()=>100)}>{percent}%</button>
      <button type="button" aria-label={uiText('放大建筑')} title={uiText('放大建筑')} disabled={percent>=maxSize} onClick={()=>change(v=>Math.round(v)+10)}>＋</button>
     </div>
    </div>
    {removal&&!isSystemBuilding(target)&&<RemoveBuilding localOnly={removal.localOnly} key={target} id={target} name={buildings.find(b=>b.id===target)?.name??''}
     onRemove={()=>{drag.cancel();select('');removal.remove(target);}}/>}
    {!!removal?.removed.length&&<select aria-label={uiText('恢复建筑')} className="town-restore-building" value="" onChange={e=>{if(e.target.value)removal.restore(e.target.value);}}>
     <option value="">{uiText('恢复建筑')}</option>
     {removal.removed.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}
    </select>}
    <button type="button" className="town-edit-done"  onClick={()=>edit(false)}><Icon name="check" size={16}/>{uiText('完成编辑')}</button>
   </>:<>
    {navigation}
    <button type="button" className="town-edit-start" disabled={!editor.enabled} onClick={()=>edit(true)}><Icon name="edit" size={16}/>{uiText('编辑建筑')}</button>
    <div className="town-map-tools">{tools}</div>
   </>}
  </div>
  <div ref={viewport} className="town-map-scroll" data-editing={editing||undefined}
     onTouchStartCapture={e=>{if(e.touches.length>1)drag.cancel();}}
     onTouchMoveCapture={e=>{if(e.touches.length>1)drag.cancel();}}
     onWheelCapture={e=>{if(e.ctrlKey){pan.current=null;drag.cancel();}}}
     onPointerDown={beginPan}
     onPointerMove={e=>{const start=pan.current;if(start?.id===e.pointerId)e.currentTarget.scrollLeft=start.left+start.x-e.clientX;}}
     onLostPointerCapture={e=>{if(pan.current?.id===e.pointerId)pan.current=null;}}>
    {children}
    {renaming&&<InlineName key={renaming.item.id} target={renaming} finish={editor.finishName}/>}
  </div>
 </>;
}
