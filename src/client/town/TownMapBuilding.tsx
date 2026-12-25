import {uiText} from '../language';
import {TownMailUnread} from './TownMailIndicator';
import {useContext,useRef,type KeyboardEvent,type ReactNode} from 'react';
import type {MapBuilding} from './building-art';
import {buildingFrame,mapY} from './town-building-geometry';
import type {StreetSlot} from './TownStreet';
import type {TownMapEditor} from './useTownMapEditor';

type Props={
 item:MapBuilding;street?:StreetSlot;style:'campus'|'original';editor:TownMapEditor;
 enter:()=>void;label:ReactNode;children:ReactNode;
};

export function TownMapBuilding({item,style,editor,street,enter,label,children}:Props){
 const {editing,drag,height,select}=editor;
 const unread=useContext(TownMailUnread)&&item.kind==='post-office'&&!editing;
 const movable=editor.canMove(item),renameable=editor.canRename(item);
 const press=useRef<{x:number;y:number;moved?:boolean}|null>(null);
 const halfWidth=style==='original'?116:item.kind==='office'?136:123;
 const selected=editing&&editor.target===item.id;
 const moving=drag.moving?.id===item.id?drag.moving:null;
 const frame=buildingFrame(item,editor.sizeOf(item.id),style);
 const {foot}=frame;
 const {scale,labelScale}=street??frame;
 const point=moving??item;
 const center=street&&(moving?street.place(moving):street.center);
 const x=center?.x??point.x,y=center?center.y-foot:mapY(point.y,frame.top);
 const aroundFoot=(factor:number)=>`translate(0 ${foot}) scale(${factor}) translate(0 ${-foot})`;
 const activate=()=>{if(!editing)enter();else if(movable)select(item.id);};
 function key(event:KeyboardEvent<SVGGElement>){
  if(event.key==='Enter'||event.key===' '){event.preventDefault();activate();}
  else if(movable&&event.key.startsWith('Arrow')){
   select(item.id);drag.nudge(event,item,frame.top,street?.shift);
  }
 }
 // A protected sign stays part of the same drag target in edit mode.
 const sign=<g transform={aroundFoot(labelScale)}>{label}</g>;
 return <g data-building-id={item.id} transform={`translate(${x} ${y})`} className="town-building"
  data-size-selected={selected||undefined} data-moving={!!moving||undefined}>
  <g className="town-building-entry" role="button" tabIndex={!editing||movable?0:-1}
   aria-label={`${editing?uiText('移动建筑'):uiText('进入')} ${item.name}`} aria-pressed={editing?selected:undefined}
   aria-description={unread?uiText('有未读邮件'):undefined}
   aria-disabled={editing&&!movable||undefined} data-movable={movable||undefined}
   aria-keyshortcuts={movable?'ArrowLeft ArrowRight ArrowUp ArrowDown':undefined}
   onPointerDown={e=>{
    if(!e.isPrimary||e.button!==0)return;
    press.current={x:e.clientX,y:e.clientY};
    if(movable){select(item.id);drag.start(e,item,height,frame.top,street?.shift);}
   }} {...drag.tracking}
   onPointerUpCapture={e=>{
    // Mobile browsers may snap the synthesized click to a nearby SVG path.
    const start=press.current;
    if(e.isPrimary&&start)start.moved=Math.hypot(e.clientX-start.x,e.clientY-start.y)>5;
   }}
   onDragStart={e=>e.preventDefault()} onClick={e=>{
    const start=press.current;
    press.current=null;
    if(e.detail&&start?.moved)return;
    activate();
   }} onKeyDown={key}>
   <title>{!editing?uiText(item.description):movable?uiText('点选调整大小，拖动或用方向键移动'):uiText('当前主机不支持移动此建筑')}</title>
   {street&&<rect x="-22" y={foot-Math.max(44,frame.height*scale)} width="44" height={Math.max(44,frame.height*scale)} fill="transparent"/>}
   <g transform={aroundFoot(scale)}>
    <rect className="town-building-focus" x={-halfWidth} y={foot-frame.height-3} width={2*halfWidth} height={frame.height+6} rx="24" fill="transparent"/>
    {children}
    {unread&&<circle data-mail-unread="" aria-hidden="true" pointerEvents="none" cx={style==='campus'?68:54} cy={foot-frame.height+28} r="12" fill="#dc3545" stroke="#fff" strokeWidth="3"/>}
   </g>
   {!renameable&&sign}
  </g>
  {renameable&&<g className="town-building-rename" role="button" tabIndex={0}
   aria-label={uiText('修改建筑名称 {0}', item.name)}
   onClick={e=>editor.rename(item,e.currentTarget)}
   onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();editor.rename(item,e.currentTarget);}}}>
   <title>{uiText('点击改名')}</title>
   {sign}
  </g>}
 </g>;
}
