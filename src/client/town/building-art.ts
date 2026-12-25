import {uiText} from '../language';
import {SYSTEM_BUILDING_NAMES,type TownBuilding,type TownBuildingKind,type TownMapPoint} from '../../shared/town-buildings';
import {COLLABORATION_BUILDING_ID} from '../../shared/collaboration';
import {FUEL_BUILDING_ID} from '../../shared/fuel';
import market from './art/market.webp';
import office from './art/office.webp';
import research from './art/research.webp';
import school from './art/school.webp';
import library from './art/library.webp';
import archive from './art/archive.webp';
import postOffice from './art/post-office.webp';
import fuel from './art/fuel.webp';
import collaboration from './art/collaboration.webp';
import communityHall from './art/community-hall.webp';
import {COMMUNITY_HALL_ID,freeBuildingPosition} from './workspace-buildings';

export type {TownMapPoint} from '../../shared/town-buildings';
const byKind:Record<TownBuildingKind,string> = {office,research,school,library,archive,'post-office':postOffice};

// The market has a map position, but owns no project rooms.
const marketBuilding = {
 id:'market', kind:'market', name:SYSTEM_BUILDING_NAMES.market, description:'应用中心', x:195, y:485,
} as const;
export type MapBuilding = TownBuilding | (Omit<typeof marketBuilding,'x'|'y'|'name'> & TownMapPoint & {name:string});

export function withTownMarket(buildings:readonly TownBuilding[],position?:TownMapPoint):MapBuilding[] {
 return [...buildings,{...marketBuilding,name:uiText(marketBuilding.name),...(position??freeBuildingPosition(marketBuilding,buildings))}];
}

export function buildingArt(building:MapBuilding):string {
 if (building.kind === 'market') return market;
 if (building.id === COMMUNITY_HALL_ID) return communityHall;
 if (building.id === FUEL_BUILDING_ID) return fuel;
 if (building.id === COLLABORATION_BUILDING_ID) return collaboration;
 return byKind[building.kind];
}
