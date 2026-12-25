import type {MapBuilding} from './building-art';
import {COLLABORATION_BUILDING_ID} from '../../shared/collaboration';
import {COMMUNITY_HALL_ID} from './workspace-buildings';

export const maxBuildingSize=130;

// Distances from the drawing's foot to its roof, including flags and antennas.
// Campus images use xMidYMax: wide art fills the width before it fills the height.
export function campusHeight(item:MapBuilding){
 if(item.kind==='office')return 245;
 if(item.id===COMMUNITY_HALL_ID)return 123;
 if(item.id===COLLABORATION_BUILDING_ID)return 182;
 if(item.kind==='library')return 159;
 return 189;
}
const originalHeights={office:200,school:180,research:158,'post-office':160,archive:145,library:145};

export function buildingFrame(item:MapBuilding,size:number,style:'campus'|'original'){
 const foot=style==='campus'?47:35;
 const height=style==='campus'||item.kind==='market'?campusHeight(item):originalHeights[item.kind];
 const scale=size/maxBuildingSize;
 // Include the five-unit hover lift and a little clearance above the roof.
 const top=Math.ceil(height*scale-foot+8);
 return {foot,height,scale,labelScale:size/100,top};
}
export type BuildingFrame=ReturnType<typeof buildingFrame>;

// Older hosts and clients require integer y >= 200 for every saved building.
// Stretch only the first 200 units to the available space above the first row.
// All positions below that band keep their exact coordinates.
const firstY=200,joinY=400;
export function mapY(y:number,top:number){
 return y>=joinY?y:top+(y-firstY)*(joinY-top)/(joinY-firstY);
}
export function layoutY(y:number,top:number){
 if(y>=joinY)return Math.min(100000,Math.round(y));
 return firstY+Math.round((Math.max(y,top)-top)*(joinY-firstY)/(joinY-top));
}
