import {it,expect} from 'vitest';
import {FUEL_BUILDING_ID} from '../src/shared/fuel';
import {COLLABORATION_BUILDING_ID} from '../src/shared/collaboration';
import {COMMUNITY_HALL_ID,visibleTownBuildings,removeTownBuilding,restoreTownBuilding,isProjectBuilding} from '../src/client/town/workspace-buildings';
import {withTownMarket} from '../src/client/town/building-art';
import {applyTownLayoutPatch,diffTownLayout,emptyTownLayout,townLayoutSchema} from '../src/shared/town-layout';
import {townSnapshotForClient} from '../src/shared/town-layout-compat';
import {townRecoverySchema} from '../src/client/town/town-layout-sync';

const id='11111111-1111-4111-8111-111111111111',project='22222222-2222-4222-8222-222222222222';
it('starts with six destinations and a single default project building, preserving user buildings',()=>{
 const layout=emptyTownLayout(),items=visibleTownBuildings(layout);
 expect(withTownMarket(items).map(b=>b.name).sort()).toEqual(['AI中心','协作中心','邮局','小镇集市','LLM额度中心','邻里会馆'].sort());
 expect(items.filter(isProjectBuilding).map(b=>b.id)).toEqual(['office']);
 expect(visibleTownBuildings({...layout,assignments:{[project]:'library'}}).some(b=>b.id==='library')).toBe(true);
});
it('deletes a custom building on replay without deleting sessions or moving a concurrently reassigned project',()=>{
 const before={...emptyTownLayout(),buildings:{[id]:{kind:'office' as const,name:'工作室',x:750,y:900}},assignments:{[project]:id},windows:[project]};
 const patch=diffTownLayout(before,removeTownBuilding(before,id));
 const [saved]=townRecoverySchema.parse({version:1,legacy:false,patches:[patch]}).patches;
 const next=applyTownLayoutPatch(before,saved);
 expect(next.windows).toEqual([project]);expect(next.buildings?.[id]).toBeUndefined();
 expect(next.assignments[project]).toBeUndefined();
 expect(applyTownLayoutPatch({...before,assignments:{[project]:'research'}},saved).assignments[project]).toBe('research');
 expect(applyTownLayoutPatch({...before,assignments:{[project]:id,[id]:id}},saved).assignments).toEqual({});
});
it('hides and restores fixed entrances across saves, merging independent edits and shielding strict clients',()=>{
 const before=emptyTownLayout(),after=removeTownBuilding(before,'office');
 const saved=townLayoutSchema.parse(applyTownLayoutPatch(removeTownBuilding(before,'library'),diffTownLayout(before,after)));
 expect(saved.hiddenBuildings?.sort()).toEqual(['library','office']);
 expect(visibleTownBuildings(saved).some(b=>b.id==='office')).toBe(false);
 expect(townSnapshotForClient({revision:2,layout:saved},true,true,true).layout).not.toHaveProperty('hiddenBuildings');
 expect(townSnapshotForClient({revision:2,layout:saved},true,true,true,true).layout).toEqual(saved);
 expect(restoreTownBuilding(saved,'office').hiddenBuildings).toEqual(['library']);
});

it('restores the five system entrances and ignores stale names and removals without losing positions',()=>{
 const names=new Map([['post-office','邮局'],[FUEL_BUILDING_ID,'LLM额度中心'],[COLLABORATION_BUILDING_ID,'协作中心'],[COMMUNITY_HALL_ID,'邻里会馆'],['market','小镇集市']]);
 const layout=townLayoutSchema.parse({...emptyTownLayout(),hiddenBuildings:[...names.keys(),'office'],
  buildings:{
   'post-office':{kind:'post-office',name:'旧邮局',x:300,y:400},
   [FUEL_BUILDING_ID]:{kind:'research',name:'旧额度',x:300,y:700},
   [COMMUNITY_HALL_ID]:{kind:'library',name:'旧会馆',x:650,y:400},
   [COLLABORATION_BUILDING_ID]:{kind:'research',name:'旧协作',x:650,y:700},
  },marketPosition:{x:900,y:900},assignments:{[project]:COLLABORATION_BUILDING_ID}});
 const visible=withTownMarket(visibleTownBuildings(layout),layout.marketPosition);
 expect(new Map(visible.map(b=>[b.id,b.name]))).toEqual(names);
 for(const key of names.keys())expect(removeTownBuilding(layout,key)).toEqual(layout);
 const next=applyTownLayoutPatch(layout,{buildings:{[COLLABORATION_BUILDING_ID]:null,'post-office':{name:'测试',x:490}},hiddenBuildings:{market:true}});
 expect(next.hiddenBuildings).toEqual(['office']);
 expect(next.assignments).toEqual(layout.assignments);
 expect(next.marketPosition).toEqual(layout.marketPosition);
 for(const [key,b] of Object.entries(layout.buildings!)){
  expect(next.buildings?.[key]).toEqual({...b,name:names.get(key),x:key==='post-office'?490:b.x});
 }
});
