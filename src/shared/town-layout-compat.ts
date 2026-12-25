import type {TownLayout,TownLayoutSnapshot} from './town-layout.js';
import type {RoomLayoutSnapshot} from './town-room-layout.js';
// The original five kinds are a wire-version boundary, not the current catalog.
export const isLegacyTownBuilding=(id:string)=>['office','research','school','library','archive'].includes(id);
export const isPostalTownBuilding=(id:string,buildings?:TownLayout['buildings'])=>id==='post-office'||buildings?.[id]?.kind==='post-office';
/** Older clients parse strict schemas and must never receive unknown building identities. */
export function legacyTownSnapshot(snapshot:TownLayoutSnapshot):TownLayoutSnapshot{
 if(!snapshot.layout)return snapshot;const {buildings:_,marketPosition:__,hiddenBuildings:___,...layout}=snapshot.layout;
 return {...snapshot,layout:{...layout,assignments:Object.fromEntries(Object.entries(layout.assignments).filter(([,id])=>isLegacyTownBuilding(id)))}};
}
export function townSnapshotForClient(snapshot:TownLayoutSnapshot,custom:boolean,postOffice=false,marketPosition=false,hiddenBuildings=false):TownLayoutSnapshot{
 if(!custom)return legacyTownSnapshot(snapshot);
 if(!snapshot.layout)return snapshot;
 const layout={...snapshot.layout};
 if(!hiddenBuildings)delete layout.hiddenBuildings;
 if(!marketPosition)delete layout.marketPosition;
 if(postOffice)return {...snapshot,layout};
 const visible=(id:string)=>!isPostalTownBuilding(id,layout.buildings);
 return {...snapshot,layout:{...layout,...(layout.buildings?{buildings:Object.fromEntries(Object.entries(layout.buildings).filter(([id])=>visible(id)))}:{}),assignments:Object.fromEntries(Object.entries(layout.assignments).filter(([,id])=>visible(id)))}};
}
export function roomSnapshotForClient(snapshot:RoomLayoutSnapshot,custom:boolean,anchors:boolean,postOffice=false,buildings?:TownLayout['buildings']):RoomLayoutSnapshot{
 const visible=(id:string)=>custom?(postOffice||!isPostalTownBuilding(id,buildings)):isLegacyTownBuilding(id);
 return {revision:snapshot.revision,layout:Object.fromEntries(Object.entries(snapshot.layout).filter(([,p])=>visible(p.building))),...(anchors&&snapshot.anchors?{anchors:Object.fromEntries(Object.entries(snapshot.anchors).filter(([id])=>visible(id)))}:{})};
}
