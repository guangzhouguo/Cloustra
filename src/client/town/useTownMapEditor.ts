import {isSystemBuilding} from '../../shared/town-buildings';
import {useCallback,useEffect,useRef,useState} from 'react';
import {computerStorageKey} from '../computer-scope';
import type {MapBuilding,TownMapPoint} from './building-art';
import {maxBuildingSize as maxSize} from './town-building-geometry';
import {useTownBuildingDrag} from './useTownBuildingDrag';

export const minSize=50;
type Sizes={all:number;individual:Record<string,number>};
const defaults:Sizes={all:100,individual:{}};
function valid(value:unknown):value is number{
 return typeof value==='number'&&Number.isFinite(value)&&value>=minSize&&value<=maxSize;
}
function readSizes(key:string):Sizes{
 try{
  const stored=JSON.parse(localStorage.getItem(key)??'null');
  if(valid(stored?.all)&&stored.individual&&typeof stored.individual==='object'&&!Array.isArray(stored.individual)
    &&Object.values(stored.individual).every(valid))return stored;
 }catch{/* Storage can be unavailable in private windows. */}
 return defaults;
}

// A display preference on this device. Never send geometry changes to the town layout.
function useBuildingSizes(buildings:readonly MapBuilding[]){
 const key=computerStorageKey('cloustra:building-sizes');
 const [sizes,setSizes]=useState(()=>readSizes(key));
 const [selection,select]=useState('');
 const target=buildings.some(item=>item.id===selection)?selection:'';
 const sizeOf=(id:string)=>sizes.individual[id]??sizes.all;
 const value=target?sizeOf(target):sizes.all;
 useEffect(()=>{
  if(sizes===defaults)return;
  try{localStorage.setItem(key,JSON.stringify(sizes));}catch{/* Keep the current view usable. */}
 },[key,sizes]);
 const change=useCallback((operation:(value:number)=>number)=>{
  setSizes(previous=>{
   const old=target?previous.individual[target]??previous.all:previous.all;
   const next=Math.max(minSize,Math.min(maxSize,operation(old)));
   if(!Number.isFinite(next))return previous;
   if(!target)return {all:next,individual:{}};
   const individual={...previous.individual};
   if(next===previous.all)delete individual[target];else individual[target]=next;
   return {...previous,individual};
  });
 },[target]);
 return {buildings,target,select,value,change,sizeOf};
}

export type NameTarget={item:MapBuilding;anchor:SVGGElement};
type Actions={
 editable:boolean;postOfficeEditable:boolean;marketEditable?:boolean;
 onMove?:(id:string,position:TownMapPoint)=>void;
 onRename?:(id:string,name:string)=>void;
};

export function useTownMapEditor(buildings:readonly MapBuilding[],actions:Actions){
 const svg=useRef<SVGSVGElement>(null);
 const drag=useTownBuildingDrag(svg,actions.onMove);
 const [editing,setEditing]=useState(false);
 const [renaming,setRenaming]=useState<NameTarget|null>(null);
 const sizing=useBuildingSizes(buildings);
 function edit(enabled:boolean){
  drag.cancel();setRenaming(null);sizing.select('');setEditing(enabled);
 }
 function canEdit(item:MapBuilding){
  return actions.editable&&(item.kind!=='post-office'||actions.postOfficeEditable);
 }
 function canMove(item:MapBuilding){
  return editing&&canEdit(item)&&!!actions.onMove&&(item.kind!=='market'||!!actions.marketEditable);
 }
 function canRename(item:MapBuilding){
  return editing&&canEdit(item)&&!isSystemBuilding(item.id)&&!!actions.onRename;
 }
 function rename(item:MapBuilding,anchor:SVGGElement){
  if(!canRename(item))return;
  sizing.select(item.id);
  setRenaming({item,anchor});
 }
 function finishName(value?:string){
  setRenaming(null);
  const name=value?.trim();
  if(!renaming||!name||name===renaming.item.name||!canRename(renaming.item))return;
  actions.onRename?.(renaming.item.id,name);
 }
 const height=drag.moving?.height??Math.max(680,...buildings.map(b=>b.y+160));
 return {svg,drag,editing,edit,renaming,rename,finishName,canMove,canRename,
  height,enabled:actions.editable,...sizing};
}
export type TownMapEditor=ReturnType<typeof useTownMapEditor>;
