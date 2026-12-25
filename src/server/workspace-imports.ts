import type {CodexSidebar,CodexSidebarProject} from '../shared/codex-sidebar.js';
import type {ManagedSessionAgent,WorkspaceImportCandidate} from '../shared/agent-workspace.js';
import type {WorkspaceImportInput} from '../shared/remote/workspace.js';
import {createHash,randomUUID} from 'node:crypto';
import {basename} from 'node:path';
import type {WorkspaceStore} from './agent-workspace.js';

export function sidebarProjectSource(p:CodexSidebarProject){
 const native=p.source==='codex-project'?p.nativeProjectId??p.id:null;
 return {native,key:native?`codex:${p.id}`:p.source==='workspace-fallback'&&p.rootPaths.length===1?`cwd:${p.rootPaths[0]}`:`sidebar:${p.id}`};
}
/** Discovery describes native records; it never creates App identities. */
export function workspaceImportCandidates(sidebar:CodexSidebar,store:WorkspaceStore):WorkspaceImportCandidate[]{
 const projects=new Map<string,WorkspaceImportCandidate>(),sessions=new Map<string,WorkspaceImportCandidate>();
 for(const section of sidebar.sections)for(const p of section.projects){
  const {key,native}=sidebarProjectSource(p);
  projects.set(key,{kind:'project',id:key,name:p.name,roots:p.rootPaths,imported:store.hasSidebarProject(key,native)});
  for(const t of p.threads)if(!sessions.has(t.id)&&!store.isNativeSessionDeleted(t.id))sessions.set(t.id,{kind:'session',id:t.id,projectKey:key,title:t.title,cwd:t.cwd,archived:t.archived,imported:store.hasNativeSession(t.id)});
 }
 for(const section of sidebar.sections)for(const t of section.threads)if(!sessions.has(t.id)&&!store.isNativeSessionDeleted(t.id))sessions.set(t.id,{kind:'session',id:t.id,projectKey:null,title:t.title,cwd:t.cwd,archived:t.archived,imported:store.hasNativeSession(t.id)});
 return [...projects.values(),...sessions.values()];
}
export function selectedSidebar(sidebar:CodexSidebar,store:WorkspaceStore,input:WorkspaceImportInput):CodexSidebar {
 const candidates=workspaceImportCandidates(sidebar,store),projects=new Set(input.projectKeys),sessions=new Set(input.sessionIds);
 const projectKeys=new Set(candidates.filter(c=>c.kind==='project').map(c=>c.id)),sessionIds=new Set(candidates.filter(c=>c.kind==='session').map(c=>c.id));
 if(input.projectKeys.some(id=>!projectKeys.has(id))||input.sessionIds.some(id=>!sessionIds.has(id)))throw Object.assign(Error('所选 Agent 项目或会话已改变，请刷新候选列表后重试。'),{status:409});
 for(const c of candidates)if(c.kind==='session'&&sessions.has(c.id)&&c.projectKey)projects.add(c.projectKey);
 // A project selection creates its structure only. The explicit session IDs
 // are the complete selection, including when a client checks a project group.
 const assigned=new Set<string>(),owner=new Map(candidates.flatMap(c=>c.kind==='session'?[[c.id,c.projectKey] as const]:[]));
 return {...sidebar,sections:sidebar.sections.map(section=>({...section,projects:section.projects.flatMap(p=>{
  const {key}=sidebarProjectSource(p);if(!projects.has(key))return [];
  const threads=p.threads.filter(t=>sessions.has(t.id)&&owner.get(t.id)===key&&!assigned.has(t.id));threads.forEach(t=>assigned.add(t.id));
  return [{...p,threads,count:threads.length}];
 }),threads:section.threads.filter(t=>sessions.has(t.id)&&owner.get(t.id)===null&&!assigned.has(t.id)&&(assigned.add(t.id),true))}))};
}

export type ImportSource={
 items:WorkspaceImportCandidate[];
 partial:boolean;
 apply:(input:WorkspaceImportInput)=>void;
};
export function codexImports(sidebar:CodexSidebar,store:WorkspaceStore):ImportSource{
 return {items:workspaceImportCandidates(sidebar,store),partial:sidebar.partial,apply(input){
   store.importSidebar(selectedSidebar(sidebar,store,input),{includeEmptyFallbacks:true,buildingId:input.buildingId});
 }};
}

export function desktopEnrollment(agent:ManagedSessionAgent,store:WorkspaceStore){
 const directory=store.directory(),bound=store.boundDesktopIds(agent);
 const enrolled=new Map(directory.sessions.filter(s=>s.agent===agent&&!s.nativeThreadId)
   .map(s=>[store.desktopBinding(s.id,agent).id,s]));
 return {directory,bound,enrolled};
}

// The host resolves IDs again at submit time. Never accept a project path,
// title or native binding supplied by the picker.
export function desktopImports(agent:ManagedSessionAgent,records:{id:string;title:string;cwd:string}[],store:WorkspaceStore):ImportSource{
 const {directory,bound,enrolled}=desktopEnrollment(agent,store);
 const projects=new Map<string,Extract<WorkspaceImportCandidate,{kind:'project'}>>();
 const sessions=new Map<string,Extract<WorkspaceImportCandidate,{kind:'session'}>>();
 const existing=new Map<string,string>();
 const roots=new Map<string,string|null>();
 for(const p of directory.projects){
  if(p.collaboration||p.systemGroup||p.roots.length!==1)continue;
  const cwd=p.roots[0];
  roots.set(cwd,roots.has(cwd)?null:p.id);
 }
 for(const {id,title,cwd} of records){
  const linked=enrolled.get(id);
  if(bound.has(id)&&(!linked||linked.archived||linked.cwd!==cwd))continue;
  const room=linked?.projectId??roots.get(cwd);
  const project=room?directory.projects.find(p=>p.id===room):undefined;
  if(room&&(!project||project.systemGroup||project.collaboration))continue;
  const key=agent+':'+createHash('sha256').update(cwd).digest('hex');
  const projectKey=room&&room!==roots.get(cwd)?agent+':room:'+room:key;
  if(room)existing.set(projectKey,room);
  projects.set(projectKey,{kind:'project',id:projectKey,name:project?.name||basename(cwd)||cwd,roots:[cwd],imported:!!room});
  sessions.set(id,{kind:'session',id,projectKey,title:linked?.desktopLinked?linked.title:title,cwd,archived:false,imported:!!linked});
 }
 return {items:[...projects.values(),...sessions.values()],partial:false,apply(input){
  const selected=new Set(input.projectKeys);
  const stale=()=>Object.assign(Error('所选 Agent 项目或会话已改变，请刷新候选列表后重试。'),{status:409});
  for(const id of input.sessionIds){
   const row=sessions.get(id);
   if(!row?.projectKey)throw stale();
   selected.add(row.projectKey);
  }
  store.importRooms(input.buildingId,true,rooms=>{
   const targets=new Map<string,string>();
   for(const key of selected){
    const project=projects.get(key);
    if(!project)throw stale();
    const room=existing.get(key)??store.importProject(key,project.name,project.roots).id;
    if(store.displayProjectId(room)!==room||store.getProject(room)?.collaboration)throw stale();
    rooms.add(room);targets.set(key,room);
   }
   for(const id of input.sessionIds){
    const session=sessions.get(id)!;
    if(session.imported)continue;
    const room=targets.get(session.projectKey!);
    if(!room)throw stale();
    const draft=store.createSessionDraft(randomUUID(),room,session.title,session.cwd,undefined,undefined,{agent,sessionId:id});
    store.publishSession(draft.id);
   }
  });
 }};
}
