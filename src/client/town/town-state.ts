import {sessionActivity} from '../server-session-activity';
import {sessionProjectIds} from '../app-workspace-client';
import {needsNativeRunState,type AppWorkspaceDirectory,type AppWorkspaceSession} from '../../shared/agent-workspace';
import type {SessionDetail} from '../../shared/types';
import {normalizeOfficeBounds,type OfficeBounds} from './office-layout';

import {BUILTIN_BUILDINGS,townBuildingIdSchema,townBuildingsSchema,townMapPointSchema,type TownBuildingId} from '../../shared/town-buildings';
export const BUILDINGS=BUILTIN_BUILDINGS;
export type BuildingId=TownBuildingId;
import {hiddenBuildingsSchema,type TownLayout} from '../../shared/town-layout';
export type {TownLayout} from '../../shared/town-layout';
type StorageLike=Pick<Storage,'getItem'|'setItem'>;
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const building=(value:unknown):value is BuildingId=>townBuildingIdSchema.safeParse(value).success;
function normalize(value:unknown):TownLayout {
 const raw=value&&typeof value==='object'?value as Partial<TownLayout>:{};
 const positions:Record<string,OfficeBounds>={};for(const [id,value]of Object.entries(raw.positions&&typeof raw.positions==='object'?raw.positions:{})){const rect=normalizeOfficeBounds(value);if(uuid(id)&&rect)positions[id]=rect;}
 const parsedBuildings=townBuildingsSchema.safeParse(raw.buildings);
 const hidden=hiddenBuildingsSchema.safeParse(raw.hiddenBuildings);
 const market=townMapPointSchema.safeParse(raw.marketPosition);
 return {...(hidden.success?{hiddenBuildings:hidden.data}:{}),...(market.success?{marketPosition:market.data}:{}),...(parsedBuildings.success?{buildings:parsedBuildings.data}:{}),version:1,assignments:Object.fromEntries(Object.entries(raw.assignments&&typeof raw.assignments==='object'?raw.assignments:{}).filter(([id,where])=>uuid(id)&&building(where))),windows:Array.isArray(raw.windows)?[...new Set(raw.windows.filter(uuid))]:[],columns:raw.columns===1||raw.columns===3?raw.columns:2,positions};
}
export function readTownLayout(storage:StorageLike|undefined,key:string):TownLayout {try{return normalize(JSON.parse(storage?.getItem(key)??'null'));}catch{return normalize(null);}}
export function saveTownLayout(storage:StorageLike|undefined,key:string,layout:TownLayout):boolean {try{if(!storage)return false;storage.setItem(key,JSON.stringify(normalize(layout)));return true;}catch{return false;}}
export function assignTownProject(layout:TownLayout,id:string,where:BuildingId):TownLayout {return {...layout,assignments:{...layout.assignments,[id]:where}};}
export function townProjects(directory:AppWorkspaceDirectory|null,layout:TownLayout,where:BuildingId){return directory?.projects.filter(project=>(layout.assignments[project.id]??'office')===where)??[];}
export function townSessions(directory:AppWorkspaceDirectory|null,layout:TownLayout,where:BuildingId){
 const projects=new Set(townProjects(directory,layout,where).map(project=>project.id));
 return (directory?.sessions??[]).filter(session=>session.archived?where==='archive':sessionProjectIds(session).some(id=>projects.has(id)));
}
export function taskState(session:AppWorkspaceSession,detail?:SessionDetail|null):{key:'waiting'|'running'|'completed'|'failed'|'paused'|'unknown';label:string}{
 if((session.pendingInteractionCount??session.summary?.pendingInteractionCount??0)>0||['approval','input'].includes(detail?.nativeActivity?.phase??''))return {key:'waiting',label:'等待你'};
 const status=detail?.latestTurn?.status??detail?.session.latestTurn?.status??session.summary?.latestTurn?.status;
 if(status==='inProgress'&&needsNativeRunState(session)&&session.nativeRunState!=='active'){
  return {key:'unknown',label:session.nativeRunState==='inactive'?'当前未运行':'运行状态待确认'};
 }
 if(status==='inProgress'||!status&&sessionActivity(session)==='running')return {key:'running',label:'进行中'};
 if(status==='completed')return {key:'completed',label:'本轮完成'};
 if(status==='failed')return {key:'failed',label:'需处理'};
 if(status==='interrupted')return {key:'paused',label:'已中断'};
 return {key:'unknown',label:session.archived?'已归档':'暂无运行状态'};
}
