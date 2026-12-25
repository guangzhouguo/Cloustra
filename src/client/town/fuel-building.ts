import {SYSTEM_BUILDING_NAMES,resolveTownBuildings,type TownBuilding,type TownBuildingDefinition} from '../../shared/town-buildings';
import {FUEL_BUILDING_ID} from '../../shared/fuel';
export function resolveFuelBuildings(layout:{buildings?:Record<string,TownBuildingDefinition>}):TownBuilding[]{
 const buildings=resolveTownBuildings(layout),saved=layout.buildings?.[FUEL_BUILDING_ID];
 const name=SYSTEM_BUILDING_NAMES[FUEL_BUILDING_ID];
 const fuel:TownBuilding={id:FUEL_BUILDING_ID,name,label:name,kind:'research',x:saved?.x??550,y:saved?.y??485,color:'#b28d48',description:'进入 GPT 房间，选择额度池。'};
 return [...buildings.filter(b=>b.id!==FUEL_BUILDING_ID),fuel];
}
