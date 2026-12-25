import {stableWorkspace} from './workspace-release';
import {isSessionAgent} from '../shared/agent-workspace';
import type {AppWorkspaceDirectory,AppWorkspaceSession} from '../shared/agent-workspace';
import type {WorkspaceProjectState} from '../shared/agent-workspace';
import {UNGROUPED_PROJECT_ID} from '../shared/agent-workspace';
import type {ArchivedFilter} from './application-routing';
import {computerStorageKey} from './computer-scope';
export type WorkspaceSelection={id:string;nativeThreadId:string|null};
const uuid=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
type SessionLocation=Pick<AppWorkspaceSession,'projectId'|'linkedProjectIds'>;
/** A link changes directory membership only. Reads and writes always use the original session. */
export function sessionProjectIds(session:SessionLocation){
  return [session.projectId,...session.linkedProjectIds??[]];
}
export function sessionInProject(session:SessionLocation,projectId:string|undefined){
  return !!projectId&&(session.projectId===projectId||!!session.linkedProjectIds?.includes(projectId));
}
export function validateWorkspaceDirectory(value:unknown):AppWorkspaceDirectory {
  const data=value as AppWorkspaceDirectory,bad=()=>{throw Error('项目与会话记录不完整，请重新同步。');};
  if(!data||!Array.isArray(data.projects)||!Array.isArray(data.sessions)||!data.sync||typeof data.sync.available!=='boolean'||typeof data.sync.note!=='string'||typeof data.observedAt!=='string')return bad();
  if(data.liveCursor!==undefined&&(typeof data.liveCursor!=='string'||!data.liveCursor||data.liveCursor.length>4096))return bad();
  if(data.capabilities?.projectOrdering===true&&(typeof data.projectOrderRevision!=='string'||!/^[a-f0-9]{64}$/.test(data.projectOrderRevision)))return bad();
  const projects=new Set<string>(),sessions=new Set<string>(),bindings=new Set<string>();
  for(const p of data.projects){if(!p||!uuid(p.id)||projects.has(p.id)||typeof p.name!=='string'||!Array.isArray(p.roots)||p.roots.some(root=>typeof root!=='string')||p.nativeProjectId!==null&&typeof p.nativeProjectId!=='string')return bad();
    if(p.systemGroup!==undefined&&p.systemGroup!=='ungrouped'||(p.id===UNGROUPED_PROJECT_ID)!==(p.systemGroup==='ungrouped')||p.systemGroup==='ungrouped'&&(p.roots.length!==0||p.nativeProjectId!==null))return bad();
    projects.add(p.id);}
  for(const s of data.sessions){
    if(!s||!uuid(s.id)||sessions.has(s.id)||!projects.has(s.projectId)||typeof s.title!=='string'||typeof s.cwd!=='string'||typeof s.updatedAt!=='string'||typeof s.archived!=='boolean'||s.agent!=='deepseek'&&!isSessionAgent(s.agent)||!['execute_reply','execute_wait_reply','no_execute'].includes(s.collaboration))return bad();
    if(s.linkedProjectIds!==undefined&&(!Array.isArray(s.linkedProjectIds)||new Set(s.linkedProjectIds).size!==s.linkedProjectIds.length||
      s.linkedProjectIds.some(id=>!uuid(id)||id===s.projectId)))return bad();
    if(s.nativeThreadId!==null&&(!uuid(s.nativeThreadId)||bindings.has(s.nativeThreadId)))return bad();
    if(s.agent==='deepseek'&&s.nativeThreadId!==null)return bad();
    if(s.executionDriver!==undefined&&s.executionDriver!=='codex-server'||s.executionDriver==='codex-server'&&(s.agent!=='codex'||s.nativeThreadId!==null))return bad();
    if(s.summary&&(s.summary.id!==((s.agent==='deepseek'||s.agent!=='codex'&&!s.nativeThreadId||s.executionDriver==='codex-server')?s.id:s.nativeThreadId)||s.summary.provider!==s.agent))return bad();
    sessions.add(s.id);if(s.nativeThreadId)bindings.add(s.nativeThreadId);
  }
  return data;
}
// Keep the complete live baseline for applying server deltas, but project
// only supported sessions into navigation, choosers and restored desktop views.
export function visibleWorkspaceDirectory(data:AppWorkspaceDirectory):AppWorkspaceDirectory {
  if(!stableWorkspace||!data.capabilities?.roomCoordinator&&!data.sessions.some(s=>s.agent==='deepseek'))return data;
  return {...data,sessions:data.sessions.filter(s=>s.agent!=='deepseek'),
    capabilities:data.capabilities&&{...data.capabilities,roomCoordinator:false},liveCursor:undefined};
}
export function resolveWorkspaceSelection(data:AppWorkspaceDirectory,selection:WorkspaceSelection|null,legacyId:string|null):AppWorkspaceSession|null {
  if(selection)return data.sessions.find(s=>s.id===selection.id)||data.sessions.find(s=>!!selection.nativeThreadId&&s.nativeThreadId===selection.nativeThreadId)||null;
  if(!legacyId)return null;
  return data.sessions.find(s=>s.nativeThreadId===legacyId)||null;
}
export function workspaceReadPath(path:string,data:AppWorkspaceDirectory|null,direct:boolean):string {
  if(!data)return path;
  const match=path.match(/^\/api\/apps\/codex\/sessions\/([^/]+)(\/(?:sync|history)(?:\?.*)?)$/);
  const session=match&&data.sessions.find(s=>s.agent==='codex'&&s.nativeThreadId===match[1]);
  return session?`/api/workspace/sessions/${encodeURIComponent(session.id)}${match![2]}`:path;
}
export function filterWorkspaceDirectory(data:AppWorkspaceDirectory,search:string,archived:ArchivedFilter){
  const query=search.trim().toLocaleLowerCase(),matches=(s:string)=>s.toLocaleLowerCase().includes(query);
  const matchedProjects=new Set(data.projects.filter(p=>matches(p.name)).map(p=>p.id));
  const sessions=data.sessions.filter(s=>(archived==='all'||s.archived===(archived==='true'))&&(!query||matches(s.title)||sessionProjectIds(s).some(id=>matchedProjects.has(id))));
  if(query)for(const s of sessions)if(matches(s.title))for(const id of sessionProjectIds(s))matchedProjects.add(id);
  const projects=data.projects.filter(p=>!query||matchedProjects.has(p.id));
  return {projects,sessions};
}
const memory='butler:workspace-session',directoryMemory='butler:workspace-directory';
const projectUndoMemory='butler:workspace-project-undo';
export function readWorkspaceProjectUndo():(WorkspaceProjectState&{name:string})|null {
  try{const value=JSON.parse(window.localStorage?.getItem(computerStorageKey(projectUndoMemory))??'null');return value&&uuid(value.projectId)&&value.removed===true&&Number.isSafeInteger(value.preservedSessions)&&value.preservedSessions>=0&&typeof value.name==='string'?value:null;}catch{return null;}
}
export function rememberWorkspaceProjectUndo(value:(WorkspaceProjectState&{name:string})|null){
  try{if(value)window.localStorage?.setItem(computerStorageKey(projectUndoMemory),JSON.stringify(value));else window.localStorage?.removeItem(computerStorageKey(projectUndoMemory));}catch{/* Undo stays available in memory if storage is disabled. */}
}
export function readWorkspaceSelection():WorkspaceSelection|null {
  try{
    const explicit=new URLSearchParams(window.location.search).get('workspaceSession');
    if(uuid(explicit))return {id:explicit,nativeThreadId:null};
    const value=JSON.parse(window.sessionStorage?.getItem(computerStorageKey(memory))??window.localStorage?.getItem(computerStorageKey(memory))??'null');
    return value&&uuid(value.id)&&(value.nativeThreadId===null||uuid(value.nativeThreadId))?value:null;
  }catch{return null;}
}
export function writeWorkspaceSessionLocation(id:string|null){
  try{
    const url=new URL(window.location.href);
    url.searchParams.delete('workspaceSession');
    if(id)url.searchParams.set('workspaceSession',id);
    if(url.href!==window.location.href)window.history.replaceState(window.history.state,'',url);
  }catch{/* Native shell may not expose a URL. */}
}
export function rememberWorkspaceSelection(session:WorkspaceSelection){
  for(const key of ['sessionStorage','localStorage'] as const)try{window[key]?.setItem(computerStorageKey(memory),JSON.stringify({id:session.id,nativeThreadId:session.nativeThreadId}));}catch{/* Storage may be disabled. */}
  writeWorkspaceSessionLocation(session.id);
}
export function readWorkspaceCache():AppWorkspaceDirectory|null {
  try{const value=validateWorkspaceDirectory(JSON.parse(window.localStorage?.getItem(computerStorageKey(directoryMemory))??'null'));return {...visibleWorkspaceDirectory(value),sync:{available:false,note:'此设备已保存的项目目录'}};}catch{return null;}
}
export function rememberWorkspaceCache(data:AppWorkspaceDirectory){try{const encoded=JSON.stringify(data);if(encoded.length<2*1024*1024)window.localStorage?.setItem(computerStorageKey(directoryMemory),encoded);}catch{/* Cache is optional. */}}

export function clearWorkspaceSelection(){
  for(const key of ['sessionStorage','localStorage'] as const)try{window[key]?.removeItem?.(computerStorageKey(memory));}catch{}
  writeWorkspaceSessionLocation(null);
}

export async function readWorkspaceDirectory(read:(path:string)=>Promise<unknown>):Promise<AppWorkspaceDirectory>{
  return visibleWorkspaceDirectory(await readWorkspaceBaseline(read));
}
/** Publish only a complete revision-consistent catalog; a failed page preserves the prior UI. */
export async function readWorkspaceBaseline(read:(path:string)=>Promise<unknown>):Promise<AppWorkspaceDirectory>{
  for(let attempt=0;attempt<2;attempt++){
    try{return await readWorkspaceDirectoryPages(read);}
    catch(error){if(attempt||!error||typeof error!=='object'||!('status'in error)||error.status!==409)throw error;}
  }
  throw Error('目录尚未完整同步。');
}
async function readWorkspaceDirectoryPages(read:(path:string)=>Promise<unknown>):Promise<AppWorkspaceDirectory>{
  const projects:AppWorkspaceDirectory['projects']=[],sessions:AppWorkspaceDirectory['sessions']=[],seen=new Set<string>();
  let cursor:string|null=null,first:AppWorkspaceDirectory|undefined;
  do{
    let page:AppWorkspaceDirectory;
    try{page=await read('/api/workspace/directory?pages=true'+(cursor?'&cursor='+encodeURIComponent(cursor):'')) as AppWorkspaceDirectory;}catch(error){
      if(first||(error as {status?:number}).status!==400||!(error instanceof Error)||error.message!=='请求参数不正确。')throw error;
      return validateWorkspaceDirectory(await read('/api/workspace/directory'));
    }
    if(!page||!Array.isArray(page.projects)||!Array.isArray(page.sessions))throw Error('项目目录分页无效。');
    if(!first)first=page;
    if(!page.page)return validateWorkspaceDirectory(page);
    if(page.page.totalProjects!==first.page?.totalProjects||page.page.totalSessions!==first.page?.totalSessions||page.projectOrderRevision!==first.projectOrderRevision||page.liveCursor!==first.liveCursor)throw Error('项目目录已改变，请重新同步。');
    projects.push(...page.projects);sessions.push(...page.sessions);
    cursor=page.page.nextCursor;
    if(cursor&&(typeof cursor!=='string'||seen.has(cursor)))throw Error('项目目录分页无效。');
    if(cursor)seen.add(cursor);
  }while(cursor);
  if(projects.length!==first!.page!.totalProjects||sessions.length!==first!.page!.totalSessions)throw Error('项目目录尚未完整同步。');
  return validateWorkspaceDirectory({...first!,projects,sessions,page:undefined});
}
