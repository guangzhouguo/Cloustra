import {sessionProjectIds} from '../app-workspace-client';
import {uiText} from '../language';
import {Fragment,useMemo,useRef,useState} from 'react';
import type {AppWorkspaceDirectory,AppWorkspaceSession,StoredWorkspaceProject} from '../../shared/agent-workspace';
import {AppWorkspaceSidebar} from '../AppWorkspaceSidebar';
import {SetupDialog} from '../SetupCenter';
import {Icon} from '../icons';
import {dateTime} from '../formatting';

type Props={
 groups:{building:string;name:string;projects:StoredWorkspaceProject[]}[];
 directory:AppWorkspaceDirectory|null;
 scoped:boolean;
 loading:boolean;ready:boolean;error:string;
 onClose:()=>void;onRefresh:()=>void;onProject:(id:string)=>void;onSession:(session:AppWorkspaceSession,projectId?:string)=>void;
};

export function TownProjectDirectory({groups,directory,scoped,loading,ready,error,onClose,onRefresh,onProject,onSession}:Props){
 const [query,setQuery]=useState(''),[manage,setManage]=useState(false);
 const selectionVersion=useRef(0);
 const activity=useMemo(()=>{
  const byProject=new Map<string,{count:number;latest:string}>();
  for(const session of directory?.sessions??[]){
   if(session.archived)continue;
   for(const id of sessionProjectIds(session)){
    const item=byProject.get(id);
    if(!item)byProject.set(id,{count:1,latest:session.updatedAt});
    else{
     item.count++;
     if(session.updatedAt>item.latest)item.latest=session.updatedAt;
    }
   }
  }
  return byProject;
 },[directory?.sessions]);
 const term=query.trim().toLocaleLowerCase();
 const visibleProjects=new Set(groups.flatMap(group=>group.projects.map(project=>project.id)));
 const sessionMatches=new Map<string,AppWorkspaceSession[]>();
 if(term&&!manage){
  for(const session of directory?.sessions??[]){
   if(!session.title.toLocaleLowerCase().includes(term))continue;
   for(const id of sessionProjectIds(session)){
    if(!visibleProjects.has(id))continue;
    const rows=sessionMatches.get(id);
    if(rows)rows.push(session);else sessionMatches.set(id,[session]);
   }
  }
 }
 const matches=term?groups.map(group=>({...group,projects:group.projects.filter(project=>
  project.name.toLocaleLowerCase().includes(term)||sessionMatches.has(project.id)
 )})).filter(group=>group.projects.length):groups;
 const management=scoped&&directory?{...directory,
  projects:directory.projects.filter(project=>visibleProjects.has(project.id)),
  sessions:directory.sessions.filter(session=>visibleProjects.has(session.projectId)),
  capabilities:directory.capabilities&&{...directory.capabilities,projectOrdering:false},
 }:directory;
 return <SetupDialog title={uiText('全部项目')} onClose={onClose}><div className="town-project-directory">
  <div className="town-directory-controls">
   <input type="search" aria-label={uiText('搜索项目与会话')} placeholder={uiText('搜索项目与会话')} value={query} onChange={event=>setQuery(event.target.value)}/>
   <button type="button" className="button" onClick={()=>setManage(value=>!value)}>{manage?uiText('返回项目列表'):uiText('管理项目与会话')}</button>
  </div>
  {manage?<AppWorkspaceSidebar directory={management} search={query} archived="all" selected={null} loading={loading} error={error}
   online={ready} viewedSession={null} selectionVersion={selectionVersion} onChanged={onRefresh} onSelect={onSession}
   onCreated={(result,select,projectId)=>{onRefresh();if(select)onSession(result.session,projectId);}}/>:<>
  {matches.map(group=><section key={group.building}><h3>{group.name}</h3><div className="town-choice-list">
   {group.projects.map(project=>{
    const item=activity.get(project.id);
    const summary=!item?uiText('暂无会话'):item.count===1
     ?uiText('1 个会话 · 最近 {0}',dateTime(item.latest))
     :uiText('{0} 个会话 · 最近 {1}',item.count,dateTime(item.latest));
    return <Fragment key={project.id}>
     <button type="button" aria-label={project.name} aria-description={group.name+' · '+summary} onClick={()=>onProject(project.id)}>
      <Icon name="folder" size={18}/><span><strong>{project.name}</strong><small>{summary}</small></span><Icon name="chevron" size={16}/>
     </button>
     {sessionMatches.get(project.id)?.map(session=><button key={session.id} type="button" className="town-session-match"
      aria-label={session.title} aria-description={project.name+(session.archived?uiText(' · 已归档'):'')} onClick={()=>onSession(session,project.id)}>
      <Icon name="chat" size={16}/><span>{session.title}{session.archived&&<small>{uiText('已归档')}</small>}</span>
     </button>)}
    </Fragment>;
   })}
  </div></section>)}
  {!matches.length&&<p role="status">{error||(!directory&&loading?uiText('正在读取项目…'):term?uiText('没有匹配的项目或会话。'):uiText('暂无项目。'))}</p>}
  </>}
 </div></SetupDialog>;
}
