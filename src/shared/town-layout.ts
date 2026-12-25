import {z} from 'zod';
import {
 isSystemBuilding,SYSTEM_BUILDING_NAMES,
 townBuildingIdSchema,townBuildingDefinitionSchema,townBuildingsSchema,townMapPointSchema,BUILTIN_BUILDINGS,type TownMapPoint,type TownBuildingDefinition,
} from './town-buildings.js';
export {townBuildingSchema} from './town-buildings.js';
export const officeBoundsSchema=z.object({x:z.number().int().min(0).max(100000),y:z.number().int().min(0).max(100000),width:z.number().int().min(320).max(4000),height:z.number().int().min(360).max(4000)}).strict();
export type OfficeBounds=z.infer<typeof officeBoundsSchema>;
const id=z.string().uuid();
export const townEntranceSchema=z.union([townBuildingIdSchema,z.literal('market')]);
export const hiddenBuildingsSchema=z.array(townEntranceSchema).refine(ids=>new Set(ids).size===ids.length);
export const townLayoutSchema=z.object({version:z.literal(1),assignments:z.record(id,townBuildingIdSchema),buildings:townBuildingsSchema.optional(),hiddenBuildings:hiddenBuildingsSchema.optional(),marketPosition:townMapPointSchema.optional(),windows:z.array(id).refine(ids=>new Set(ids).size===ids.length),columns:z.union([z.literal(1),z.literal(2),z.literal(3)]),positions:z.record(id,officeBoundsSchema)}).strict();
export type TownLayout=z.infer<typeof townLayoutSchema>;
export const townLayoutSnapshotSchema=z.object({revision:z.number().int().nonnegative(),layout:townLayoutSchema.nullable()}).strict();
export type TownLayoutSnapshot=z.infer<typeof townLayoutSnapshotSchema>;
export const townLayoutWriteSchema=z.object({revision:z.number().int().nonnegative(),layout:townLayoutSchema}).strict();
export const emptyTownLayout=():TownLayout=>({version:1,assignments:{},windows:[],columns:2,positions:{}});
export function defaultOfficeBounds(index:number,viewportWidth=1440):OfficeBounds {
 const columns=viewportWidth>=1040?2:1,width=Math.max(320,Math.min(4000,(viewportWidth-8)/columns-8));
 return {x:8+(index%columns)*(width+8)+24*(Math.floor(index/columns)%6),y:8+56*(Math.floor(index/columns)%6),width:Math.round(width),height:640};
}
// Old clients may have hidden or renamed a system entrance. Keep its saved position.
function normalizeSystemBuildings(layout:TownLayout):TownLayout {
 const next={...layout};
 if(layout.hiddenBuildings?.some(isSystemBuilding)){
  const hidden=layout.hiddenBuildings.filter(id=>!isSystemBuilding(id));
  if(hidden.length)next.hiddenBuildings=hidden;
  else delete next.hiddenBuildings;
 }
 for(const [id,name] of Object.entries(SYSTEM_BUILDING_NAMES)){
  const building=layout.buildings?.[id];
  if(!building||building.name===name)continue;
  if(!next.buildings||next.buildings===layout.buildings)next.buildings={...layout.buildings};
  next.buildings[id]={...building,name};
 }
 return next;
}
/** Legacy/project shortcuts may lack bounds; freeze defaults before stacking changes. */
export function materializeTownLayout(layout:TownLayout):TownLayout {
 const positions={...layout.positions};for(const [index,id] of layout.windows.entries())positions[id]??=defaultOfficeBounds(index);
 return normalizeSystemBuildings({...layout,positions});
}
/** Edits are replayed by field, never by replacing another device's desktop. */
const defaultBuildingDefinition=(id:string)=>{const b=BUILTIN_BUILDINGS.find(b=>b.id===id);return b?{name:b.name,kind:b.kind,x:b.x,y:b.y}:undefined;};
export interface TownLayoutPatch {marketPosition?:TownMapPoint|null;hiddenBuildings?:Record<string,boolean>;buildings?:Record<string,Partial<TownBuildingDefinition>|null>;windows?:Record<string,boolean>;positions?:Record<string,OfficeBounds|null>;assignments?:Record<string,TownLayout['assignments'][string]|null>;order?:string[];columns?:TownLayout['columns']}
export function diffTownLayout(before:TownLayout,after:TownLayout):TownLayoutPatch {
 const patch:TownLayoutPatch={};
 if(before.marketPosition?.x!==after.marketPosition?.x||before.marketPosition?.y!==after.marketPosition?.y)patch.marketPosition=after.marketPosition??null;
 const hidden=new Set(after.hiddenBuildings),previous=new Set(before.hiddenBuildings);
 for(const id of new Set([...hidden,...previous]))if(hidden.has(id)!==previous.has(id))(patch.hiddenBuildings??={})[id]=hidden.has(id);
 const buildings:NonNullable<TownLayoutPatch['buildings']>={};
 for(const [id,value] of Object.entries(after.buildings??{})){const old=before.buildings?.[id]??BUILTIN_BUILDINGS.find(b=>b.id===id);const fields=Object.fromEntries(Object.entries(value).filter(([key,v])=>v!==old?.[key as keyof TownBuildingDefinition]));if(Object.keys(fields).length)buildings[id]=fields;}
 for(const id of Object.keys(before.buildings??{}))if(!after.buildings?.[id])buildings[id]=null;
 if(Object.keys(buildings).length)patch.buildings=buildings;
 const membership:Record<string,boolean>={};for(const id of new Set([...before.windows,...after.windows]))if(before.windows.includes(id)!==after.windows.includes(id))membership[id]=after.windows.includes(id);
 if(Object.keys(membership).length)patch.windows=membership;
 for(const field of ['positions','assignments'] as const){const changes:Record<string,unknown>={};for(const id of new Set([...Object.keys(before[field]),...Object.keys(after[field])]))if(JSON.stringify(before[field][id])!==JSON.stringify(after[field][id]))changes[id]=after[field][id]??null;if(Object.keys(changes).length)(patch as Record<string,unknown>)[field]=changes;}
 // Deletion detaches only projects still in that building when the edit is replayed.
 if(patch.assignments)for(const [id,value] of Object.entries(patch.assignments)){
  if(value===null&&buildings[before.assignments[id]]===null)delete patch.assignments[id];
 }
 if(before.columns!==after.columns)patch.columns=after.columns;
 if(JSON.stringify(before.windows)!==JSON.stringify(after.windows))patch.order=after.windows;
 return patch;
}
export function applyTownLayoutPatch(before:TownLayout,patch:TownLayoutPatch):TownLayout {
 const next:TownLayout={...before,windows:[...before.windows],positions:{...before.positions},assignments:{...before.assignments}};
 for(const [id,present] of Object.entries(patch.windows??{})){if(present){if(!next.windows.includes(id))next.windows.push(id);}else{next.windows=next.windows.filter(w=>w!==id);delete next.positions[id];}}
 for(const [id,bounds] of Object.entries(patch.positions??{})){if(bounds&&next.windows.includes(id))next.positions[id]=bounds;else if(bounds===null)delete next.positions[id];}
 for(const [id,building] of Object.entries(patch.assignments??{})){if(building)next.assignments[id]=building;else delete next.assignments[id];}
 if(patch.order){const members=new Set(next.windows);next.windows=[...next.windows.filter(id=>!patch.order!.includes(id)),...patch.order.filter(id=>members.has(id))];}
 if(patch.hiddenBuildings){
  const hidden=new Set(next.hiddenBuildings);
  for(const [id,removed] of Object.entries(patch.hiddenBuildings))if(removed)hidden.add(id);else hidden.delete(id);
  if(hidden.size)next.hiddenBuildings=[...hidden];else delete next.hiddenBuildings;
 }
 if(patch.buildings){
  next.buildings={...next.buildings};
  for(const [id,value] of Object.entries(patch.buildings)){
   if(value===null){
    if(isSystemBuilding(id))continue;
    delete next.buildings[id];
    for(const [project,building] of Object.entries(next.assignments))if(building===id)delete next.assignments[project];
    continue;
   }
   const parsed=townBuildingDefinitionSchema.safeParse({...defaultBuildingDefinition(id),...next.buildings[id],...value});
   if(parsed.success)next.buildings[id]=parsed.data;
  }
 }
 if(patch.marketPosition)next.marketPosition=patch.marketPosition;
 else if(patch.marketPosition===null)delete next.marketPosition;
 if(patch.columns)next.columns=patch.columns;
 return normalizeSystemBuildings(next);
}
