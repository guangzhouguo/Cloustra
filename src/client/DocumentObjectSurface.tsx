import {uiText} from './language';
import {useEffect,useMemo,useRef,useState,type CSSProperties,type PointerEvent,type ReactNode} from 'react';
import type {UwDocumentEdit,UwDocumentObject,UwDocumentPage,UwDocumentPoint,UwDocumentRect} from '../shared/uw-documents';
import {documentPoint,documentRect,documentTextPlacement,type DocumentTool} from './uw-document-client';
import {eraseHits,groupBounds,inside,moveObjects,objectBounds,objectInPolygon,rectanglePolygon} from './document-objects';

const style=(rect:UwDocumentRect):CSSProperties=>({left:`${rect.x*100}%`,top:`${rect.y*100}%`,width:`${rect.width*100}%`,height:`${rect.height*100}%`});
type Gesture={id:number;rect:DOMRect;start:UwDocumentPoint;last:UwDocumentPoint;points:UwDocumentPoint[];mode:'move'|'erase'|'select'|'lasso'|'text';removed:Set<string>;dx:number;dy:number};
export const objectTool=(tool:DocumentTool)=>['erase','select','lasso','text'].includes(tool);

/** One gesture is one undo frame. Pointer cancellation leaves the stored objects intact. */
export function DocumentObjectSurface({page,kind,objects,tool,color,fingerDrawing,locked,render,onChange,onAdd,onTextEdit,cancellations}:{
  page:UwDocumentPage;kind:'pdf'|'image'|'file';objects:UwDocumentObject[];tool:DocumentTool;color:string;fingerDrawing:boolean;locked:boolean;
  render:(object:UwDocumentObject)=>ReactNode;onChange:(objects:UwDocumentObject[],removed?:string[])=>void;onAdd:(edit:UwDocumentEdit)=>void;onTextEdit:(edit:UwDocumentEdit)=>void;cancellations:Set<()=>void>;
}) {
  const [selection,setSelection]=useState<string[]>([]),[gesture,setGesture]=useState<Gesture|null>(null);
  const current=useRef<Gesture|null>(null);
  const cancel=()=>{current.current=null;setGesture(null);};
  useEffect(()=>{cancellations.add(cancel);return()=>{cancellations.delete(cancel);};},[cancellations]);
  useEffect(()=>{cancel();},[tool,locked]);
  const bounds=useMemo(()=>new Map(objects.map(object=>[object.id,objectBounds(object,page)])),[objects,page.width,page.height]);
  const selected=objects.filter(object=>selection.includes(object.id)),box=groupBounds(selected,page);
  const moving=gesture?.mode==='move'?moveObjects(selected,gesture.dx,gesture.dy,page):[];
  const moved=new Map(moving.map(object=>[object.id,object]));
  const visible=objects.filter(object=>!gesture?.removed.has(object.id)).map(object=>moved.get(object.id)??object);
  const displayedBox=gesture?.mode==='move'?groupBounds(moving,page):box;
  const at=(event:PointerEvent<HTMLDivElement>,rect:DOMRect)=>documentPoint(event.clientX,event.clientY,rect);
  const erase=(gesture:Gesture,next:UwDocumentPoint)=>{
    const radius=8*page.width/gesture.rect.width;
    for(const object of objects)if(!gesture.removed.has(object.id)&&eraseHits(object,gesture.last,next,page,radius,bounds.get(object.id)))gesture.removed.add(object.id);
  };
  const begin=(event:PointerEvent<HTMLDivElement>)=>{
    if(locked||current.current||!objectTool(tool)||event.button!==0||event.isPrimary===false||(event.pointerType==='touch'&&!fingerDrawing)||(event.target as Element).closest('button,input,textarea,form'))return;
    const rect=event.currentTarget.getBoundingClientRect(),point=at(event,rect);
    const mode=(tool==='select'||tool==='lasso')&&box&&inside(point,box)?'move':tool as Gesture['mode'];
    const next:Gesture={id:event.pointerId,rect,start:point,last:point,points:[point],mode,removed:new Set(),dx:0,dy:0};
    if(mode==='erase')erase(next,point);
    event.preventDefault();event.stopPropagation();event.currentTarget.setPointerCapture(event.pointerId);current.current=next;setGesture({...next});
  };
  const move=(event:PointerEvent<HTMLDivElement>)=>{
    const value=current.current;if(!value||value.id!==event.pointerId)return;
    const next=at(event,value.rect);
    if(value.mode==='erase')erase(value,next);
    if(value.mode==='lasso'&&Math.hypot(next.x-value.last.x,next.y-value.last.y)>.002){
      if(value.points.length>=1000)value.points=value.points.filter((_,index)=>index%2===0);
      value.points.push(next);
    }
    value.dx=next.x-value.start.x;value.dy=next.y-value.start.y;value.last=next;setGesture({...value});
    event.preventDefault();event.stopPropagation();
  };
  const finish=(event:PointerEvent<HTMLDivElement>,cancelled=false)=>{
    const value=current.current;if(!value||value.id!==event.pointerId)return;
    if(!cancelled&&!locked){
      const end=at(event,value.rect);
      if(value.mode==='erase'){erase(value,end);if(value.removed.size)onChange([],Array.from(value.removed));}
      else if(value.mode==='move')onChange(moveObjects(selected,end.x-value.start.x,end.y-value.start.y,page));
      else if(value.mode==='text'){
        const placement=documentTextPlacement(page,kind,end);
        if(placement)onTextEdit({page:page.page,type:'text',color,...placement});
      }else{
        const polygon=value.mode==='select'?rectanglePolygon(documentRect(value.start,end)):[...value.points,end];
        setSelection(objects.filter(object=>objectInPolygon(object,polygon,page)).map(object=>object.id));
      }
    }
    cancel();event.stopPropagation();
    if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const polygon=gesture&&(gesture.mode==='select'||gesture.mode==='lasso')?(gesture.mode==='select'?rectanglePolygon(documentRect(gesture.start,gesture.last)):gesture.points):null;
  return <div className="uw-document-object-surface" aria-label={uiText('可编辑批注')} onPointerDown={begin} onPointerMove={move} onPointerUp={event=>finish(event)} onPointerCancel={event=>finish(event,true)} onLostPointerCapture={event=>finish(event,true)}>
    {visible.map(object=><span key={object.id} className="uw-document-object" data-object-id={object.id}>{render(object)}</span>)}
    {polygon&&<svg className="uw-document-selection-path" viewBox="0 0 1000 1000" preserveAspectRatio="none"><polygon points={polygon.map(point=>`${point.x*1000},${point.y*1000}`).join(' ')}/></svg>}
    {displayedBox&&(tool==='select'||tool==='lasso')&&<>
      <div className="uw-document-object-selection" style={style(displayedBox)}/>
      {!gesture&&<div className="uw-document-object-actions" style={{left:`clamp(0px, ${displayedBox.x*100}%, calc(100% - min(300px, 95cqw)))`,top:`max(85px, ${displayedBox.y*100}%)`}} role="group" aria-label={uiText('选中批注操作')}>
        <small>{uiText('已选 ')}{selected.length}{uiText(' 项 · 拖动可移动')}</small>
        <button type="button" disabled={locked} onClick={()=>{onChange([],selected.map(object=>object.id));setSelection([]);}}>{uiText('删除选中批注')}</button>
        {selected.length===1&&selected[0].type==='text'&&<button type="button" disabled={locked} onClick={()=>onTextEdit(selected[0])}>{uiText('编辑文字')}</button>}
        <button type="button" onClick={()=>setSelection([])}>{uiText('取消选择')}</button>
      </div>}
    </>}

  </div>;
}
