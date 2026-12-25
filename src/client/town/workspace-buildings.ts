import type {TownLayout} from '../../shared/town-layout';
import {COMMUNITY_HALL_ID,SYSTEM_BUILDING_NAMES,isSystemBuilding,isBuiltinBuilding,type TownBuilding,type TownMapPoint} from '../../shared/town-buildings';
import {resolveCollaborationBuildings} from './collaboration-building';

export {COMMUNITY_HALL_ID};
export const COMMUNITY_HALL_NAME=SYSTEM_BUILDING_NAMES[COMMUNITY_HALL_ID];

export function freeBuildingPosition(start:TownMapPoint,neighbors:readonly TownMapPoint[]):TownMapPoint {
 let y=start.y;
 const column=neighbors.filter(point=>Math.abs(point.x-start.x)<255).sort((a,b)=>a.y-b.y);
 for(const point of column)if(Math.abs(point.y-y)<225)y=point.y+225;
 return {x:start.x,y};
}

export function resolveWorkspaceBuildings(layout:Partial<TownLayout>):TownBuilding[] {
 const buildings=resolveCollaborationBuildings(layout).filter(building=>building.id!==COMMUNITY_HALL_ID);
 const saved=layout.buildings?.[COMMUNITY_HALL_ID];
 const neighbors=buildings.filter(b=>onMap(layout,b.id));
 const position=saved??freeBuildingPosition({x:905,y:485},layout.marketPosition?[...neighbors,layout.marketPosition]:neighbors);
 return [...buildings,{
  id:COMMUNITY_HALL_ID,kind:'library',name:COMMUNITY_HALL_NAME,label:COMMUNITY_HALL_NAME,
  x:position.x,y:position.y,color:'#bd8059',description:'消息与好友',
 }];
}

export function isProjectBuilding(building:TownBuilding):boolean {
 return building.kind!=='post-office'&&!isSystemBuilding(building.id);
}

// Keep old links resolvable even when the corresponding entrance is off the map.
function onMap(layout:Partial<TownLayout>,id:string){
 if(isSystemBuilding(id))return true;
 if(layout.hiddenBuildings?.includes(id))return false;
 return id==='office'||!!layout.buildings?.[id]||Object.values(layout.assignments??{}).includes(id);
}
export function visibleTownBuildings(layout:TownLayout,buildings=resolveWorkspaceBuildings(layout)){
 return buildings.filter(b=>onMap(layout,b.id));
}
// A hidden entrance must never strand a room or a selected source on another device.
export function projectDestinations(layout:TownLayout,buildings=resolveWorkspaceBuildings(layout)){
 const assigned=new Set(Object.values(layout.assignments));
 return buildings.filter(b=>isProjectBuilding(b)&&(b.id==='office'||assigned.has(b.id)||onMap(layout,b.id)));
}
export function isFixedEntrance(id:string){return isSystemBuilding(id)||isBuiltinBuilding(id);}
export function removeTownBuilding(layout:TownLayout,id:string):TownLayout {
 if(isSystemBuilding(id))return layout;
 if(isFixedEntrance(id))return {...layout,hiddenBuildings:[...new Set([...(layout.hiddenBuildings??[]),id])]};
 if(!layout.buildings?.[id])return layout;
 const buildings={...layout.buildings};
 delete buildings[id];
 const assignments=Object.fromEntries(Object.entries(layout.assignments).filter(([,building])=>building!==id));
 return {...layout,buildings,assignments};
}
export function restoreTownBuilding(layout:TownLayout,id:string):TownLayout {
 const next={...layout,hiddenBuildings:layout.hiddenBuildings?.filter(item=>item!==id)};
 if(!next.hiddenBuildings?.length)delete next.hiddenBuildings;
 return next;
}
