import {z} from 'zod';
import {townBuildingSchema,type TownLayout} from './town-layout.js';
import {townBuildingIdSchema} from './town-buildings.js';
export const roomPositionSchema=z.object({building:townBuildingIdSchema,x:z.number().min(0).max(1),y:z.number().int().min(-100000000).max(100000000)}).strict();
export type RoomPosition=z.infer<typeof roomPositionSchema>;
export const roomLayoutSchema=z.record(z.string().uuid(),roomPositionSchema);
export type RoomLayout=z.infer<typeof roomLayoutSchema>;
export const roomAnchorsSchema=z.record(townBuildingIdSchema,z.object({y:z.number().int().min(-100000000).max(100000000),members:z.array(z.string().uuid())}).strict());
export type RoomAnchors=z.infer<typeof roomAnchorsSchema>;
export const roomLayoutSnapshotSchema=z.object({revision:z.number().int().nonnegative(),layout:roomLayoutSchema,anchors:roomAnchorsSchema.optional()}).strict();
export type RoomLayoutSnapshot=z.infer<typeof roomLayoutSnapshotSchema>;
export const roomLayoutWriteSchema=z.object({revision:z.number().int().nonnegative(),layout:roomLayoutSchema}).strict();
export const ROOM_STEP=184;
export function helixX(y:number){return .5+.4*Math.sin(y/ROOM_STEP*Math.PI/2+Math.PI/4);}
/** Prepend new rooms without moving manually placed peers, including peers later in the directory. */
export function ensureRoomPositions(layout:RoomLayout,projects:ReadonlyArray<{id:string}>,assignments:TownLayout['assignments']):RoomLayout {
 const next={...layout};
 const tops=new Map<string,number>();
 for(const {id} of projects){
  const point=layout[id];
  if(point&&point.building===(assignments[id]??'office'))tops.set(point.building,Math.min(point.y,tops.get(point.building)??Infinity));
 }
 for(const project of projects){
  const building=assignments[project.id]??'office';if(next[project.id]?.building===building)continue;
  const top=tops.get(building);
  const y=top===undefined?0:Math.max(-100000000,top-ROOM_STEP);
  next[project.id]={building,x:helixX(y),y};
  tops.set(building,y);
 }
 return next;
}
export function resetRoomPositions(layout:RoomLayout,ids:string[],building:RoomPosition['building'],origin=-(ids.length-1)*ROOM_STEP):RoomLayout {
 const next={...layout};ids.forEach((id,index)=>{const y=origin+(ids.length-1-index)*ROOM_STEP;next[id]={building,x:helixX(y),y};});return next;
}

/** A shared viewport origin changes with membership, not when its first room moves down. */
export function syncRoomAnchors(previous:RoomAnchors,layout:RoomLayout,projects:ReadonlyArray<{id:string}>,assignments:TownLayout['assignments']):RoomAnchors {
 const result:RoomAnchors={};
 for(const building of new Set([...townBuildingSchema.options,...Object.values(assignments),...Object.values(layout).map(p=>p.building)])){
  const members=projects.filter(p=>(assignments[p.id]??'office')===building&&layout[p.id]).map(p=>p.id),old=previous[building];
  const top=members.length?Math.min(...members.map(id=>layout[id].y)):0;
  const memberSet=new Set(members);
  const removed=old?.members.some(id=>!memberSet.has(id));
  result[building]={y:!old||removed||!members.length?top:Math.min(old.y,top),members};
 }
 return result;
}
