import {uiText} from '../language';
import {useState} from 'react';
import type {ServerDirectory,ServerSessionSummary} from '../../shared/agent-workbench';
import {Icon} from '../icons';
import {serverSessionActivity} from '../server-session-activity';
import {SessionStatus,sessionStatusLabel} from '../SessionStatus';
import {SessionPendingBadge} from '../SessionPendingBadge';
import {WorkspaceProjectCreate} from '../AppWorkspaceSidebar';
import {MobileApplicationSwitcher} from '../MobileApplicationSwitcher';
import {CodexAccountSettings} from '../CodexAccountSettings';
import '../codex-sidebar.css';
export function ServerSidebar({directory,selected,open,onClose,onSelect,onNew,onRefresh}:{directory:ServerDirectory|null;selected:string;open:boolean;onClose:()=>void;onSelect:(id:string)=>void;onNew:(projectId?:string)=>void;onRefresh:()=>void}){
 const [query,setQuery]=useState(''),[collapsed,setCollapsed]=useState<string[]>([]);
 const term=query.trim().toLocaleLowerCase();
 const projects=directory?.projects??[];
 const projectNames=new Map(projects.map(project=>[project.id,project.name.toLocaleLowerCase()]));
 const byProject=new Map<string,ServerSessionSummary[]>(),independent:ServerSessionSummary[]=[];
 for(const session of directory?.sessions??[]){
  const projectId=session.projectId,project=projectId&&projectNames.get(projectId);
  if(term&&!session.title.toLocaleLowerCase().includes(term)&&!project?.includes(term))continue;
  if(!projectId||project==null){independent.push(session);continue;}
  const rows=byProject.get(projectId);
  if(rows)rows.push(session);else byProject.set(projectId,[session]);
 }
 const visible=projects.filter(p=>!term||projectNames.get(p.id)?.includes(term)||byProject.has(p.id));
 const row=(s:ServerSessionSummary,recent=false)=>{
  const activity=serverSessionActivity(s);
  const current=selected===s.id&&(!recent||!!s.projectId&&projectNames.has(s.projectId)&&collapsed.includes(s.projectId));
  return <button key={s.id} className={'cs-session-row '+(current?'active':'')} aria-label={s.title} aria-description={sessionStatusLabel(activity)} aria-current={current?'page':undefined} onClick={()=>onSelect(s.id)}><Icon name="chat" size={17}/><span>{s.title}</span><SessionPendingBadge count={s.pendingCount}/><SessionStatus state={activity}/></button>;
 };
 return <aside className={`sidebar cs-project-sidebar ${open?'open':''}`} aria-label={uiText('Codex Server 会话列表')}>
  <MobileApplicationSwitcher onChoose={onClose}/>
  <div className="source-sidebar-head"><div className="brand"><Icon name="folder" size={25}/><div><strong>{uiText('项目与会话')}</strong><small>Codex Server</small></div></div><CodexAccountSettings active accountPath="/api/codex-server/account" online={!!directory?.catalog.connected}/></div>
  <div className="sidebar-divider"/>
  <div className="sidebar-search-controls"><label className="search"><Icon name="search" size={17}/><input aria-label={uiText('搜索项目与会话')} placeholder={uiText('搜索项目与会话…')} value={query} onChange={e=>setQuery(e.target.value)}/>{query&&<button aria-label={uiText('清空搜索')} onClick={()=>setQuery('')}><Icon name="close" size={13}/></button>}</label><button className="icon-button sidebar-refresh" aria-label={uiText('刷新会话目录')} onClick={onRefresh}><Icon name="refresh" size={16}/></button></div>
  <div className="cs-project-tree"><div className="cs-section-heading"><span>{term?uiText('搜索结果'):uiText('最近使用')}</span><button className="icon-button" aria-label={uiText('新建会话')} onClick={()=>onNew()}><Icon name="plus" size={17}/></button></div>{!term&&directory?.sessions.slice(0,5).map(s=>row(s,true))}
  <div className="cs-section-heading"><span>{uiText('项目')}</span><WorkspaceProjectCreate online={!!directory} onChanged={onRefresh}/></div>
  {visible.map(p=>{const children=byProject.get(p.id)??[],expanded=!!term||!collapsed.includes(p.id);return <section key={p.id} className="cs-project-group"><div className="cs-project-heading"><button aria-expanded={expanded} onClick={()=>setCollapsed(c=>c.includes(p.id)?c.filter(id=>id!==p.id):[...c,p.id])}><Icon name="folder" size={20}/><strong>{p.name}</strong><small>{children.length}</small><Icon name="chevron" style={{transform:expanded?'rotate(90deg)':undefined}} size={12}/></button><button className="icon-button" aria-label={uiText('在 {0} 中新建会话', p.name)} onClick={()=>onNew(p.id)}><Icon name="plus" size={16}/></button></div>{expanded&&<div className="cs-project-children">{children.map(s=>row(s))}{!children.length&&<p className="cs-muted">{uiText('暂无 Server 会话')}</p>}</div>}</section>;})}
  {independent.length>0&&<section className="cs-project-group"><div className="cs-section-heading">{uiText('独立会话')}</div>{independent.map(s=>row(s))}</section>}
  {term&&!visible.length&&!independent.length&&<p className="empty-note">{uiText('没有匹配的会话')}</p>}</div><div className="source-footer"><span className={`status-dot ${directory?.catalog.connected?'online':'offline'}`}/>{directory?.catalog.connected?uiText('已连接主机'):uiText('等待连接主机')}</div>
 </aside>;
}
