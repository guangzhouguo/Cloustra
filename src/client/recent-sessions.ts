import { computerStorageKey } from './computer-scope';
import type {CodexSidebar} from '../shared/codex-sidebar';
import type {SessionSummary} from '../shared/types';
import type {AppWorkspaceSession} from '../shared/agent-workspace';

const KEY='butler:codex-recent-sessions:v1';
type Reader=Pick<Storage,'getItem'>;
type Writer=Reader&Pick<Storage,'setItem'>;
const clean=(value:unknown):string[]=>Array.isArray(value)?[...new Set(value.filter((id):id is string=>typeof id==='string'&&id.length>0&&id.length<=200))].slice(0,30):[];
function local():Storage|undefined{try{return typeof window==='undefined'?undefined:window.localStorage;}catch{return;}}
export function readRecentSessions(storage:Reader|undefined=local()):string[]{try{return clean(JSON.parse(storage?.getItem(computerStorageKey(KEY))??'[]'));}catch{return [];}}
export function rememberRecentSession(id:string,storage:Writer|undefined=local(),fallback:string[]=[]):string[]{
  const stored=readRecentSessions(storage);
  if(stored[0]===id&&!fallback.length)return stored;
  const previous=clean([...stored,...fallback]);
  const next=clean([id,...previous.filter(value=>value!==id)]);
  try{storage?.setItem(computerStorageKey(KEY),JSON.stringify(next));}catch{/* Private browsing still keeps the current in-memory order. */}
  return next;
}
export function recentCodexSessions(data:CodexSidebar,ids:string[],workspace:readonly {id:string;nativeThreadId:string|null}[]=[]):SessionSummary[]{
  const all=new Map(data.sections.flatMap(section=>[...section.threads,...section.projects.flatMap(project=>project.threads)]).map(thread=>[thread.id,thread]));
  const nativeIds=new Map(workspace.map(session=>[session.id,session.nativeThreadId]));
  const recent=clean(ids.map(id=>nativeIds.get(id)??id)).flatMap(id=>all.has(id)?[all.get(id)!]:[]);
  const seen=new Set(recent.map(thread=>thread.id));
  const remaining=[...all.values()].filter(thread=>!seen.has(thread.id)).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id));
  return [...recent,...remaining].slice(0,3);
}

export function recentWorkspaceRecords(workspace:readonly AppWorkspaceSession[],ids:readonly string[]):AppWorkspaceSession[]{
 const rank=new Map(clean(ids).map((id,index)=>[id,index]));
 // Opening a conversation from a project or its native history can record either ID.
 const position=(session:AppWorkspaceSession)=>Math.min(rank.get(session.id)??rank.size,rank.get(session.nativeThreadId??'')??rank.size);
 return workspace.filter(session=>!session.archived).sort((a,b)=>
  position(a)-position(b)||b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id));
}

export function recentWorkspaceSessions(workspace:readonly AppWorkspaceSession[],ids:string[]):SessionSummary[]{
 return recentWorkspaceRecords(workspace.filter(session=>session.agent==='codex'&&session.nativeThreadId),ids).slice(0,3).map(session=>({
  ...session.summary,id:session.nativeThreadId!,provider:session.agent,title:session.title,cwd:session.cwd,model:session.summary?.model??null,updatedAt:session.updatedAt,archived:false,state:session.summary?.state??'unknown',stateSource:session.summary?.stateSource??'app',capabilities:session.summary?.capabilities??{read:true,send:false,interrupt:false},
 }));
}
