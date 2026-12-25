import {expect,it} from 'vitest';
import {resolveFuelBuildings} from '../src/client/town/fuel-building';
import {FUEL_BUILDING_ID} from '../src/shared/fuel';
import {townBuildingsSchema} from '../src/shared/town-buildings';
it('adds one fuel application without changing persisted buildings or project rooms',()=>{
 const old={buildings:{}};const all=resolveFuelBuildings(old),fuel=all.find(b=>b.id===FUEL_BUILDING_ID)!;
 expect(fuel.name).toBe('LLM额度中心');expect(old.buildings).toEqual({});
 const saved={...fuel,name:'我的燃料室',x:490,y:900};const layout={buildings:{[fuel.id]:{name:saved.name,kind:saved.kind,x:saved.x,y:saved.y}}};
 expect(townBuildingsSchema.safeParse(layout.buildings).success).toBe(true);
 expect(resolveFuelBuildings(layout).filter(b=>b.id===fuel.id)).toEqual([expect.objectContaining({name:'LLM额度中心',x:490,y:900,description:fuel.description})]);
});
