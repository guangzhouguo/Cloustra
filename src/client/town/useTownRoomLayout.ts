import {useEffect,useRef,useState} from 'react';
import {roomLayoutSchema,roomAnchorsSchema,ensureRoomPositions,syncRoomAnchors,type RoomAnchors,type RoomLayout} from '../../shared/town-room-layout';
import type {TownLayout} from '../../shared/town-layout';
import {TownRoomSync} from './town-room-sync';
import {createTownRoomLayoutIO} from './town-layout-io';
import {layoutPushAvailable} from '../layout-events';
import {watchTownLayout} from './watch-town-layout';
export function useTownRoomLayout(scope:string,active:boolean,ready:boolean,projects:ReadonlyArray<{id:string;systemGroup?:string}>,assignments:TownLayout['assignments'],buildings?:TownLayout['buildings'],visible=true){
 const [,render]=useState(0),mounted=useRef(true),watch=useRef<ReturnType<typeof watchTownLayout>|null>(null);
 const definitions=useRef(buildings);definitions.current=buildings;
 const [{sync,io}]=useState(()=>{
  const key=scope+':rooms:v1';let tab='session',initial:RoomLayout={},anchors:RoomAnchors={},recovery:unknown;
  try{tab=sessionStorage.getItem('butler:office-client')??crypto.randomUUID();sessionStorage.setItem('butler:office-client',tab);const parsed=roomLayoutSchema.safeParse(JSON.parse(localStorage.getItem(key)??'{}'));if(parsed.success)initial=parsed.data;const origin=roomAnchorsSchema.safeParse(JSON.parse(localStorage.getItem(key+':anchors')??'{}'));if(origin.success)anchors=origin.data;recovery=JSON.parse(localStorage.getItem(key+':pending:'+tab)??'{}');}catch{/* Storage optional. */}
  const io=createTownRoomLayoutIO(()=>definitions.current);
  const engine=new TownRoomSync({initial,anchors,recovery,io,onChange(){
   try{localStorage.setItem(key,JSON.stringify(engine.layout));localStorage.setItem(key+':anchors',JSON.stringify(engine.anchors));localStorage.setItem(key+':pending:'+tab,JSON.stringify(engine.recovery));}catch{/* Keep in memory. */}if(mounted.current)render(n=>n+1);}});
  return {sync:engine,io};
 });
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 // Complete queued edits even after the user enters a conversation.
 const needed=visible||sync.pending;
 useEffect(()=>{
  if(!active||!ready||!needed)return;
  const observer=watchTownLayout('rooms',sync);watch.current=observer;
  return()=>{observer.stop();watch.current=null;};
 },[active,ready,sync,needed]);
 const membership=projects.map(p=>p.id).join(','),classification=JSON.stringify(assignments);
 useEffect(()=>{if(sync.loaded&&!layoutPushAvailable())watch.current?.refresh();},[sync,membership,classification]);
 const rooms=projects.filter(p=>!p.systemGroup),layout=ensureRoomPositions(sync.layout,rooms,assignments);
 const fallback=syncRoomAnchors({},layout,rooms,assignments),anchors={...fallback,...sync.anchors};
 // A provisional new room may extend the top; a delayed directory must never compact the host origin.
 for(const building of Object.keys(fallback) as Array<keyof RoomAnchors>){const local=fallback[building]!,saved=anchors[building]!;if(local.members.length&&local.y<saved.y)anchors[building]={...saved,y:local.y};}
 return {layout,anchors,editable:sync.loaded?Object.keys(sync.layout).filter(id=>sync.layout[id].building===(assignments[id]??'office')):[],postOfficeSupported:io.postOfficeSupported,change:(update:(layout:RoomLayout)=>RoomLayout)=>{if(!sync.loaded)return;sync.change(update);watch.current?.edit();}};
}
