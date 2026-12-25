import {resolveFuelBuildings} from './fuel-building';
import {COLLABORATION_BUILDING_ID,COLLABORATION_BUILDING_POSITION} from '../../shared/collaboration';
import {SYSTEM_BUILDING_NAMES,type TownBuilding,type TownBuildingDefinition} from '../../shared/town-buildings';
export function resolveCollaborationBuildings(layout:{buildings?:Record<string,TownBuildingDefinition>}):TownBuilding[]{
 const all=resolveFuelBuildings(layout),saved=layout.buildings?.[COLLABORATION_BUILDING_ID];
 const name=SYSTEM_BUILDING_NAMES[COLLABORATION_BUILDING_ID];
 return [...all.filter(b=>b.id!==COLLABORATION_BUILDING_ID),{
  id:COLLABORATION_BUILDING_ID,name,label:name,kind:'research',
  x:saved?.x??COLLABORATION_BUILDING_POSITION.x,y:saved?.y??COLLABORATION_BUILDING_POSITION.y,
  color:'#4b8495',description:'连接自己的设备，在同一房间继续工作。',
 }];
}
