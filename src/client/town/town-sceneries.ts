import type {TownScenery} from '../theme';
import {COLLABORATION_BUILDING_ID} from '../../shared/collaboration';
import {FUEL_BUILDING_ID} from '../../shared/fuel';
import {COMMUNITY_HALL_ID} from './workspace-buildings';
import river from './art/street-river.svg';
import forest from './art/street-forest.svg';
import square from './art/street-square.svg';
import compactRiver from './art/street-river-compact.svg';
import compactForest from './art/street-forest-compact.svg';
import compactSquare from './art/street-square-compact.svg';

export const compactImages:Record<TownScenery,string>={river:compactRiver,forest:compactForest,square:compactSquare};
export const sceneryImages:Record<TownScenery,string>={river,forest,square};
export const townSceneries=[
 {id:'river',name:'河湾街道',image:river,detail:'雾蓝 · 默认'},
 {id:'forest',name:'林间小径',image:forest,detail:'薄荷绿'},
 {id:'square',name:'杏花广场',image:square,detail:'暖杏色'},
] as const;

// Coordinates are the door's center at ground level in each 1360 × 520 illustration.
// Use stable IDs, since the displayed name and even the building kind can change.
type Site=readonly [x:number,y:number,width:number];
const sites:Record<string,Record<TownScenery,Site>>={
 archive:{river:[109,208,135],forest:[132,409,151],square:[123,138,120]},
 office:{river:[317,180,155],forest:[925,239,170],square:[329,217,157]},
 [COMMUNITY_HALL_ID]:{river:[278,365,161],forest:[116,115,146],square:[362,439,157]},
 'post-office':{river:[93,479,116],forest:[291,328,114],square:[1006,427,118]},
 library:{river:[640,126,152],forest:[386,118,149],square:[730,219,149]},
 [FUEL_BUILDING_ID]:{river:[584,479,117],forest:[1225,378,114],square:[703,476,116]},
 school:{river:[804,420,136],forest:[667,163,133],square:[1248,348,142]},
 research:{river:[982,175,139],forest:[1191,128,129],square:[961,145,124]},
 [COLLABORATION_BUILDING_ID]:{river:[1233,232,167],forest:[1010,453,166],square:[130,351,150]},
 market:{river:[1081,470,144],forest:[705,453,134],square:[518,130,129]},
};
export const scenerySite=(id:string,scenery:TownScenery):Site|undefined=>sites[id]?.[scenery];
