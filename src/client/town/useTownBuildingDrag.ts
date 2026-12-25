import {useEffect,useRef,useState,type KeyboardEvent as ReactKeyboardEvent,type PointerEvent,type RefObject} from 'react';
import {layoutY,mapY} from './town-building-geometry';
import type {MapBuilding,TownMapPoint} from './building-art';

type MapPointer=PointerEvent<SVGGElement|HTMLButtonElement>;
type Shift=(dx:number,dy:number)=>TownMapPoint;
type Gesture={
 shift?:Shift;
 id:string;pointerId:number;origin:TownMapPoint;start:TownMapPoint;client:TownMapPoint;
 height:number;top:number;dragging:boolean;
};
function displaced(origin:TownMapPoint,dx:number,dy:number,top:number):TownMapPoint{
 return {x:Math.round(Math.max(115,Math.min(985,origin.x+dx))),y:layoutY(mapY(origin.y,top)+dy,top)};
}

export function useTownBuildingDrag(svg:RefObject<SVGSVGElement|null>,onMove?: (id:string,position:TownMapPoint)=>void){
 const gesture=useRef<Gesture|null>(null);
 const [moving,setMoving]=useState<(TownMapPoint&{id:string;height:number})|null>(null);
 function cancel(){
  if(!gesture.current)return;
  gesture.current=null;setMoving(null);
 }
 useEffect(()=>{
  const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')cancel();};
  window.addEventListener('keydown',escape);window.addEventListener('blur',cancel);
  return ()=>{window.removeEventListener('keydown',escape);window.removeEventListener('blur',cancel);};
 },[]);
 function mapPoint(event:MapPointer){
  const matrix=svg.current?.getScreenCTM();
  return matrix?new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse()):null;
 }
 function nudge(event:ReactKeyboardEvent,item:MapBuilding,top:number,shift?:Shift){
  const step=event.shiftKey?40:12;
  const dx=event.key==='ArrowLeft'?-step:event.key==='ArrowRight'?step:0;
  const dy=event.key==='ArrowUp'?-step:event.key==='ArrowDown'?step:0;
  if(!dx&&!dy)return;
  event.preventDefault();event.stopPropagation();
  const next=shift?shift(dx,dy):displaced(item,dx,dy,top);
  if(next.x!==item.x||next.y!==item.y)onMove?.(item.id,next);
 }
 function start(event:MapPointer,building:MapBuilding,height:number,top:number,shift?:Shift){
  if(!event.isPrimary||event.button!==0||gesture.current)return;
  if(!onMove)return;
  const point=mapPoint(event);if(!point)return;
  event.currentTarget.setPointerCapture(event.pointerId);
  gesture.current={id:building.id,pointerId:event.pointerId,origin:building,start:point,client:{x:event.clientX,y:event.clientY},height,top,shift,dragging:false};
 }
 function position(event:MapPointer,g:Gesture){
  // Measure the click tolerance in screen pixels, independently of map zoom.
  if(!g.dragging&&Math.hypot(event.clientX-g.client.x,event.clientY-g.client.y)<5)return null;
  const p=mapPoint(event);if(!p)return null;
  g.dragging=true;
  const dx=p.x-g.start.x,dy=p.y-g.start.y;
  return g.shift?g.shift(dx,dy):displaced(g.origin,dx,dy,g.top);
 }
 function move(event:MapPointer){
  const g=gesture.current;if(!g||g.pointerId!==event.pointerId)return;
  const point=position(event,g);if(point)setMoving({id:g.id,height:g.height,...point});
 }
 function end(event:MapPointer){
  const g=gesture.current;if(!g||g.pointerId!==event.pointerId)return;
  const point=position(event,g);
  gesture.current=null;setMoving(null);
  if(!g.dragging)return;
  if(point&&(point.x!==g.origin.x||point.y!==g.origin.y))onMove?.(g.id,point);
 }
 function interrupt(event:MapPointer){if(gesture.current?.pointerId===event.pointerId)cancel();}
 return {moving,nudge,start,cancel,tracking:{onPointerMove:move,onPointerUp:end,onPointerCancel:interrupt,onLostPointerCapture:interrupt}};
}
