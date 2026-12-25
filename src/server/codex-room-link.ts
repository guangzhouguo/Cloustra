import {isAbsolute,win32} from 'node:path';
import {uuidParams} from '../shared/remote/contracts.js';
import type {SessionSummary} from '../shared/types.js';
import type {CodexSidebar} from '../shared/codex-sidebar.js';
import {codexSidebarProjectIds} from './adapters/codex-sidebar.js';
import type {WorkspaceStore} from './agent-workspace.js';

const unavailable=()=>Object.assign(Error('请在普通项目房间中关联会话。'),{status:409});
type LinkOption={id:string;title:string;workspaceSessionId?:string;projectName?:string};
type Candidate={option:LinkOption;summary?:SessionSummary};

export function isCodexLinkSummary(summary:SessionSummary,id:string){
 return summary.id===id&&summary.provider==='codex'&&summary.archived===false&&
  summary.capabilities?.read===true&&typeof summary.cwd==='string'&&!!summary.cwd.trim()&&!summary.cwd.includes('\0')&&
  typeof summary.title==='string'&&!!summary.title.trim();
}

function label(text:string,cwd:string){
 const value=text.trim();
 if(!value||isAbsolute(value)||win32.isAbsolute(value)||cwd&&value.includes(cwd))return;
 return value;
}

// Resolve on the host both for the picker and on submit. A pinned copy of a
// thread must not make an excluded project, binding or archived thread visible.
export function codexRoomCandidates(store:WorkspaceStore,projectId:string,sidebar?:CodexSidebar){
 const directory=store.directory();
 const rooms=new Map(directory.projects.filter(p=>!p.systemGroup&&!p.collaboration).map(p=>[p.id,p]));
 if(!rooms.has(projectId))throw unavailable();
 const bound=new Map(directory.sessions.flatMap(s=>s.nativeThreadId?[[s.nativeThreadId,s] as const]:[]));
 const choices=new Map<string,Candidate>(),blocked=new Set<string>();
 const add=(id:string,title:string,cwd:string,projectName?:string,workspaceSessionId?:string,summary?:SessionSummary)=>{
  if(blocked.has(id)||!uuidParams.safeParse({id}).success||store.isNativeSessionDeleted(id))return;
  const name=projectName&&label(projectName,cwd);
  const option={id,title:label(title,cwd)??'Codex',...(name?{projectName:name}:{}),...(workspaceSessionId?{workspaceSessionId}:{})};
  choices.set(id,{option,summary});
 };
 for(const [id,s] of bound){
  const owner=rooms.get(s.projectId);
  if(!owner||s.projectId===projectId||s.linkedProjectIds?.includes(projectId)||s.archived||
    s.agent!=='codex'||s.executionDriver||!s.cwd.trim()||s.cwd.includes('\0')||s.summary&&!isCodexLinkSummary(s.summary,id))continue;
  add(id,s.title,s.cwd,owner.name,s.id);
 }
 const restrictions=new Map<string,boolean>();
 const restricted=(id:string)=>{
  const cached=restrictions.get(id);
  if(cached!==undefined)return cached;
  const owner=store.projectForNative(store.resolveNativeProjectId(id)??id);
  const excluded=!!owner&&!rooms.has(owner.id);
  restrictions.set(id,excluded);
  return excluded;
 };
 const inspect=(summary:SessionSummary,projectName?:string,excluded=false)=>{
  const {id,title,cwd}=summary;
  const prior=bound.get(id),seen=choices.get(id)?.summary;
  if(excluded||codexSidebarProjectIds(summary)?.some(restricted)||!isCodexLinkSummary(summary,id)||
     prior&&prior.cwd!==cwd||seen&&seen.cwd!==cwd){
   blocked.add(id);choices.delete(id);return;
  }
  if(!prior&&!seen)add(id,title,cwd,projectName,undefined,summary);
 };
 for(const section of sidebar?.sections??[])for(const project of section.projects){
  const excluded=project.source==='codex-project'&&restricted(project.nativeProjectId??project.id);
  for(const summary of project.threads)inspect(summary,project.name,excluded);
 }
 for(const section of sidebar?.sections??[])for(const summary of section.threads)inspect(summary);
 return choices;
}
