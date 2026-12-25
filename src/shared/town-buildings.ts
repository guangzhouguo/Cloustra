import {z} from 'zod';
import {COLLABORATION_BUILDING_ID} from './collaboration.js';
import {FUEL_BUILDING_ID} from './fuel.js';

// Only these identities are protected. A user building may share a name or artwork.
export const COMMUNITY_HALL_ID='8350d85c-6c2c-4d59-a778-c0b275eee588';
export const SYSTEM_BUILDING_NAMES={
 [COMMUNITY_HALL_ID]:'邻里会馆',
 [COLLABORATION_BUILDING_ID]:'协作中心',
 'post-office':'邮局',
 [FUEL_BUILDING_ID]:'LLM额度中心',
 market:'小镇集市',
} as const;
export function isSystemBuilding(id:string):id is keyof typeof SYSTEM_BUILDING_NAMES {
 return Object.hasOwn(SYSTEM_BUILDING_NAMES,id);
}

export const townBuildingSchema=z.enum(['office','research','school','library','archive','post-office']);
export type TownBuildingKind=z.infer<typeof townBuildingSchema>;
export const townBuildingIdSchema=z.union([townBuildingSchema,z.string().uuid()]);
export type TownBuildingId=z.infer<typeof townBuildingIdSchema>;
export const townMapPointSchema=z.object({x:z.number().int().min(115).max(985),y:z.number().int().min(200).max(100000)}).strict();
export type TownMapPoint=z.infer<typeof townMapPointSchema>;
export const townBuildingDefinitionSchema=z.object({name:z.string().trim().min(1).max(40),kind:townBuildingSchema,...townMapPointSchema.shape}).strict();
export type TownBuildingDefinition=z.infer<typeof townBuildingDefinitionSchema>;
export const townBuildingsSchema=z.record(townBuildingIdSchema,townBuildingDefinitionSchema);
export const BUILTIN_BUILDINGS=[
 {id:'office',kind:'office',name:'AI中心',label:'我的办公室',description:'项目与任务，在这里一起推进。',color:'#5b8275',x:195,y:225},
 {id:'research',kind:'research',name:'科研研究所',label:'科研研究所',description:'课题、实验、代码与研究数据。',color:'#688bb6',x:750,y:200},
 {id:'school',kind:'school',name:'学校',label:'学习空间',description:'课程、学习计划与成长记录。',color:'#bf8963',x:830,y:425},
 {id:'library',kind:'library',name:'图书馆',label:'图书馆',description:'论文、书籍与随时可查的资料。',color:'#9a7ca5',x:450,y:475},
 {id:'archive',kind:'archive',name:'档案馆',label:'档案馆',description:'完成的工作，也值得好好保存。',color:'#a69470',x:155,y:420},
 {id:'post-office',kind:'post-office',name:SYSTEM_BUILDING_NAMES['post-office'],label:SYSTEM_BUILDING_NAMES['post-office'],description:'每个邮箱一个房间，收发往来各有归处。',color:'#b47b68',x:905,y:225},
] as const;
export type TownBuilding=TownBuildingDefinition&{id:TownBuildingId;description:string;color:string;label:string};
export function resolveTownBuildings(layout:{buildings?:Record<string,TownBuildingDefinition>}):TownBuilding[]{
 const entries=new Map<string,TownBuilding>(BUILTIN_BUILDINGS.map(b=>[b.id,{...b}]));
 for(const [id,value] of Object.entries(layout.buildings??{})){
  const theme=BUILTIN_BUILDINGS.find(b=>b.kind===value.kind)!;
  const building:TownBuilding={...theme,...value,id};
  if(isSystemBuilding(id))building.name=building.label=SYSTEM_BUILDING_NAMES[id];
  entries.set(id,building);
 }
 return [...entries.values()];
}
export const isBuiltinBuilding=(id:string):id is TownBuildingKind=>townBuildingSchema.safeParse(id).success;
