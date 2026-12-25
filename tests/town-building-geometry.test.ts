import {expect,it} from 'vitest';
import {buildingFrame,layoutY,mapY} from '../src/client/town/town-building-geometry';
import {resolveWorkspaceBuildings} from '../src/client/town/workspace-buildings';
import {withTownMarket} from '../src/client/town/building-art';
import {townMapPointSchema} from '../src/shared/town-buildings';

for(const style of ['campus','original'] as const)it(`keeps the roof in view and saved positions reversible for all buildings (${style})`,()=>{
 const buildings=resolveWorkspaceBuildings({});
 for(const item of style==='campus'?withTownMarket(buildings):buildings){
  for(const size of [50,87.5,100,130]){
   const {top,foot,height,scale}=buildingFrame(item,size,style);
   const roof=mapY(200,top)+foot-height*scale;
   expect(roof).toBeGreaterThanOrEqual(8);
   expect(roof).toBeLessThan(9);
   expect(layoutY(-1000,top)).toBe(200);
   expect(layoutY(100001,top)).toBe(100000);
   expect(mapY(400,top)).toBe(400);
   expect(mapY(975,top)).toBe(975);
   for(let y=200;y<=401;y++){
    const displayed=mapY(y,top);
    if(layoutY(displayed,top)!==y||mapY(y+1,top)<=displayed)throw Error(`Position drift at ${item.name} ${size}% y=${y}`);
   }
   expect(townMapPointSchema.safeParse({x:item.x,y:layoutY(top,top)}).success).toBe(true);
  }
 }
});
