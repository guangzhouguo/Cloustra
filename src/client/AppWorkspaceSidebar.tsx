import {useAgentCreation,SessionLink,SessionAgentPicker} from './SessionAgentPicker';
import {agentNotice,uiText} from './language';
import {useEffect,useLayoutEffect,useRef,useState,type MutableRefObject} from 'react';
import type {AppWorkspaceConnection,AppWorkspaceDirectory,AppWorkspaceSession,StoredWorkspaceProject} from '../shared/agent-workspace';
import type {SessionDetail} from '../shared/types';
import type {ArchivedFilter} from './application-routing';
import {ApiResponseError,errorText} from './api';
import {RemoteUncertainError} from './remote-transport';
import {workspaceMutation,checkWorkspaceMutation} from './app-workspace-mutations';
import {filterWorkspaceDirectory,sessionInProject} from './app-workspace-client';
import {RemoteDownload} from './RemoteDownload';
import {Icon} from './icons';
import {readRecentSessions,rememberRecentSession} from './recent-sessions';
import {useSessionAttention} from './use-session-attention';
import {sessionStatusLabel,SessionStatus} from './SessionStatus';
import {workspaceSessionIndicator,workspaceSessionSummary as summary} from './workspace-session-summary';
import {appIsForeground,APP_SURFACE_CHANGE} from './app-surface-visibility';
import {GptModeChoice} from './GptModeChoice';
import {CodexSessionRow} from './CodexSessionMenu';
import {OfficeSessionLink,SessionListButton} from './town/OfficeSessionLink';
import {useOfficeListRename} from './town/OfficeListRename';
import {useWorkspaceProjectRemoval} from './town/useWorkspaceProjectRemoval';
import './codex-create.css';
import './codex-sidebar.css';
import {WorkspaceSessionPendingBadge} from './SessionPendingBadge';
import {useProjectOrdering} from './ProjectOrdering';
import {WorkspaceImport} from './WorkspaceImport';
import {SessionCreationFields,useSessionCreationOptions} from './SessionCreationFields';
import {creationSelectionError,type SessionCreationSettings} from '../shared/codex-settings';

type CreateProps={online:boolean;onChanged:()=>void;onCreated:(result:AppWorkspaceConnection,select:boolean,projectId?:string)=>void;selectionVersion:MutableRefObject<number>};
type AppCreateProps=CreateProps&{project?:StoredWorkspaceProject;onDismiss?:()=>void;onBusy?:(value:boolean)=>void};
export function AppCreate(props:AppCreateProps){
  // Only the name belongs to the open dialog. Settings and pending requests belong to one project.
  const [name,setName]=useState('');
  return <ProjectCreateForm key={props.project?.id} {...props} name={name} setName={setName}/>;
}
function ProjectCreateForm({project,online,onChanged,onCreated,selectionVersion,onDismiss,onBusy,name:inputName,setName}:AppCreateProps&{name:string;setName:(value:string)=>void}){
  const [open,setOpen]=useState(false),[path,setPath]=useState('~/Projects/'),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [uncertain,setUncertain]=useState<string|null>(null);
  const [settings,setSettings]=useState<SessionCreationSettings>({});
  const link=useAgentCreation(project,online&&!!(open||onDismiss),inputName);
  const {name,title}=link;
  useEffect(()=>setError(''),[link.agent,link.linking,link.source,link.folderSessionId,link.chosenWorkspace,link.model,link.reasoningLevel,link.permission]);
  const creation=useSessionCreationOptions(!link.request&&(open||onDismiss)?project?.id:undefined,online);
  const hasSettings=!link.request&&!!(settings.model||settings.permissionMode);
  const selectionError=!link.request&&creation.options?creationSelectionError(settings,creation.options):undefined;
  const waitingForOptions=link.request?!link.ready:hasSettings&&!creation.options;
  const lock=useRef(false),mounted=useRef(true),attempt=useRef<{key:string;id:string}|null>(null),manualPath=useRef(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const close=()=>{link.choose('codex');setOpen(false);setSettings({});onDismiss?.();};
  useEffect(()=>{onBusy?.(busy);},[busy,onBusy]);
  const submit=async()=>{
    if(uncertain||lock.current||!online||!title||!project&&!path.trim()||selectionError||waitingForOptions)return;
    lock.current=true;setBusy(true);setError('');const version=selectionVersion.current;
    const body=project&&link.request?{projectId:project.id,title,...link.request}
      :project?{projectId:project.id,title,agent:'codex',...hasSettings?{settings}:{}}:{name:name.trim(),path:path.trim(),createDirectory:true};
    const key=JSON.stringify(body);if(attempt.current?.key!==key)attempt.current={key,id:crypto.randomUUID()};
    try{
      const result=await workspaceMutation(`/api/workspace/${project?'sessions':'projects'}`,{...body,requestId:attempt.current.id});
      if(!mounted.current)return;
      if(project&&link.request)link.checkResult((result as AppWorkspaceConnection).session);
      onChanged();if(project)onCreated(result as AppWorkspaceConnection,version===selectionVersion.current,project.id);
      close();setName('');attempt.current=null;
    }catch(cause){if(mounted.current){
      if(cause instanceof RemoteUncertainError)setUncertain(cause.requestId);
      if(hasSettings&&cause instanceof ApiResponseError&&cause.status===400)creation.reload();
      setError(errorText(cause));
    }}
    finally{lock.current=false;if(mounted.current)setBusy(false);}
  };
  return <div className={`codex-create ${project?'codex-project-create':'codex-new-project'}`}>
    {!onDismiss&&<button type="button" className="codex-project-add" aria-label={project?uiText('在 {0} 中新建会话', project.name):uiText('新建项目')} onClick={()=>{setOpen(value=>!value);setSettings({});setError('');}} disabled={busy}><Icon name="plus" size={16}/></button>}
    {(open||onDismiss)&&<form className="codex-create-form" onSubmit={event=>{event.preventDefault();void submit();}}>
      {!onDismiss&&<h3>{project?uiText('新会话'):uiText('新项目')}</h3>}
      <label><span>{project?uiText('会话名称'):uiText('项目名称')}{link.optional&&<small className="session-name-optional">{uiText('选填')}</small>}</span>
        <input aria-label={project?uiText('会话名称'):uiText('项目名称')} value={name} maxLength={200} readOnly={busy||link.readOnly} placeholder={link.readOnly?uiText('选择会话'):undefined} onChange={event=>{setName(event.target.value);if(!project&&!manualPath.current)setPath(`~/Projects/${event.target.value.replace(/[/\\]/g,'_')}`);}}/></label>
      {project?<>
        <SessionAgentPicker creation={link} sidebar disabled={busy||!!uncertain} onChange={()=>setSettings({})}/>
        <SessionLink creation={link} disabled={busy||!!uncertain} name={inputName} setName={setName}/>
        {!link.request&&<>
        <SessionCreationFields {...creation} settings={settings} selectionError={selectionError} onChange={value=>{setSettings(value);setError('');}} disabled={busy||!!uncertain} online={online}/>
        <GptModeChoice mode="codex" disabled={busy} label={uiText('新会话 GPT 模式')} creating/></>}
      </>:<label>{uiText('工作目录')}<input value={path} readOnly={busy} onChange={event=>{manualPath.current=true;setPath(event.target.value);}}/><small>{uiText('目标电脑上的文件夹，不存在时创建。')}</small></label>}
      {!online&&<small>{uiText('App 后台连接后即可创建。')}</small>}
      <div className="codex-create-actions"><button type="submit" disabled={!!uncertain||busy||!online||!title||!!selectionError||waitingForOptions}>{busy?uiText('正在创建…'):link.request&&link.linking?uiText('关联会话'):uiText('创建')}</button><button type="button" disabled={busy} onClick={close}>{uiText('取消')}</button></div>
      {uncertain&&<button type="button" disabled={busy||!online} onClick={()=>{setBusy(true);void checkWorkspaceMutation(uncertain).then(()=>{if(mounted.current){setUncertain(null);attempt.current=null;onChanged();setError('');}}).catch(cause=>{if(mounted.current)setError(errorText(cause));}).finally(()=>{if(mounted.current)setBusy(false);});}}>{uiText('刷新结果')}</button>}
      {error&&<p className="codex-create-error" role="status">{agentNotice(error)}</p>}
    </form>}
  </div>;
}

export function AppWorkspaceSidebar({directory,search,archived,selected,onSelect,loading,error,viewedSession,...creation}:CreateProps&{
  directory:AppWorkspaceDirectory|null;search:string;archived:ArchivedFilter;selected:AppWorkspaceSession|null;onSelect:(record:AppWorkspaceSession,projectId?:string)=>void;loading:boolean;error:string;viewedSession:SessionDetail|null;
}){
  const rename=useOfficeListRename(directory,creation.online);
  const [closed,setClosed]=useState(new Set<string>()),[expanded,setExpanded]=useState(new Set<string>()),[recent,setRecent]=useState(readRecentSessions),attention=useSessionAttention(),[,redraw]=useState(0);
  const [foreground,setForeground]=useState(appIsForeground);
  useEffect(()=>{const update=()=>setForeground(appIsForeground());document.addEventListener('visibilitychange',update);window.addEventListener(APP_SURFACE_CHANGE,update);return()=>{document.removeEventListener('visibilitychange',update);window.removeEventListener(APP_SURFACE_CHANGE,update);};},[]);
  const {projectTarget,setProjectTarget,removed,projectBusy,projectError,setProjectError,uncertainProject,projectSupported,canSubmit,runProjectAction}
    =useWorkspaceProjectRemoval(directory,creation.online,creation.onChanged);
  const ordering=useProjectOrdering({directory,online:creation.online,filtered:!!search.trim()||archived==='true',onChanged:creation.onChanged});
  const [removeConfirm,setRemoveConfirm]=useState(false);
  const projectDialog=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const dialog=projectDialog.current,tree=dialog?.closest<HTMLElement>('.codex-sidebar-tree');if(!dialog||!tree)return;
    const bounds=tree.getBoundingClientRect(),rect=dialog.getBoundingClientRect();
    // Only reveal the sidebar's own controls; do not focus or scroll the page.
    tree.scrollTop+=rect.top<bounds.top?rect.top-bounds.top:rect.bottom>bounds.bottom?Math.min(rect.bottom-bounds.bottom,rect.top-bounds.top):0;
  },[projectTarget?.id,removeConfirm]);
  useEffect(()=>{if(selected)setRecent(previous=>rememberRecentSession(selected.id,undefined,previous));},[selected?.id]);
  useEffect(()=>{
    if(!directory)return;
    let changed=attention.observe(directory.sessions.map(summary),directory.observedAt);
    if(viewedSession&&selected&&(selected.nativeThreadId??selected.id)===viewedSession.session.id)changed=attention.markViewed({...viewedSession,session:{...viewedSession.session,id:selected.nativeThreadId??selected.id}},foreground)||changed;
    if(changed)redraw(n=>n+1);
  },[directory,viewedSession,selected?.id,attention,foreground]);
  const filtered=directory?filterWorkspaceDirectory(directory,search,archived):{projects:[],sessions:[]};
  const toggle=(id:string,set:typeof setClosed)=>set(before=>{const next=new Set(before);if(next.has(id))next.delete(id);else next.add(id);return next;});
  const row=(session:AppWorkspaceSession,recentShortcut=false,projectId?:string)=>{
    const indicator=workspaceSessionIndicator(session,attention);
    const content=<><span>{session.title||uiText('未命名会话')}</span>{session.agent==='deepseek'&&<small>{uiText('调度')}</small>}<WorkspaceSessionPendingBadge session={session}/><SessionStatus state={indicator}/>{session.archived&&<small>{uiText('归档')}</small>}{!session.nativeThreadId&&session.agent==='codex'&&!session.executionDriver&&<small>{uiText('待连接')}</small>}</>;
    if(session.desktopLinked)return <OfficeSessionLink onRename={rename.action(session)} online={creation.online} key={session.id} session={session} title={session.title} description={sessionStatusLabel(indicator)} current={selected?.id===session.id}
      className={`codex-thread-row${selected?.id===session.id?' selected':''}`} onSelect={()=>onSelect(session,projectId)}>{content}</OfficeSessionLink>;
    return session.agent==='codex'&&session.nativeThreadId
      ? <CodexSessionRow key={session.id} thread={{id:session.nativeThreadId,title:session.title,workspace:session,workspaceOnline:creation.online}} selected={!recentShortcut&&selected?.id===session.id} onSelect={()=>onSelect(session,projectId)} title={session.cwd}>{content}</CodexSessionRow>
      : <SessionListButton onRename={rename.action(session)} online={creation.online} session={session} className={`codex-thread-row${selected?.id===session.id?' selected':''}`} key={session.id} aria-current={selected?.id===session.id?'page':undefined} onClick={()=>onSelect(session,projectId)} title={session.cwd}>{content}</SessionListButton>;
  };
  const recentSessions=recent.flatMap(id=>filtered.sessions.filter(s=>s.id===id||s.nativeThreadId===id)).filter((s,i,rows)=>rows.findIndex(x=>x.id===s.id)===i).slice(0,3);
  return <div className="codex-sidebar-tree" aria-label={uiText('App 项目与会话')} aria-busy={loading}>
    {rename.dialog}
    <WorkspaceImport directory={directory} online={creation.online} onChanged={creation.onChanged}/>
    <div className="codex-project-list-heading"><h3>{uiText('项目')}</h3><AppCreate {...creation}/></div>
    {ordering.notice}
    {uncertainProject&&<div className="codex-project-notice" role="status"><button type="button" disabled={projectBusy||!creation.online} onClick={()=>void runProjectAction('check')}>{uiText('刷新结果')}</button></div>}
    {removed&&!uncertainProject&&<div className="codex-project-notice" role="status"><p>{uiText('已移除「{0}」，{1} 条会话保留在未分组。',removed.name||uiText('项目'),removed.preservedSessions)}</p><button type="button" disabled={!canSubmit} onClick={()=>void runProjectAction('restore')}>{uiText('撤销移除')}</button></div>}
    {projectTarget&&ordering.supported&&!removeConfirm?<div ref={projectDialog} className="codex-create-form codex-project-removal" role="dialog" aria-label={uiText('管理项目 {0}', projectTarget.name)}>
      <h3>{projectTarget.name}</h3><div className="codex-create-actions project-order-actions">{([['up','上移'],['down','下移'],['top','置顶']] as const).map(([direction,label])=><button key={direction} type="button" disabled={!ordering.canMove(projectTarget.id,direction)} onClick={()=>{void ordering.move(projectTarget.id,direction);setProjectTarget(null);}}>{uiText(label)}</button>)}</div>
      {ordering.reason&&<p>{uiText(ordering.reason)}</p>}
      <div className="codex-create-actions"><button type="button" disabled={projectBusy||ordering.busy} onClick={()=>setRemoveConfirm(true)}>{uiText('移除项目…')}</button><button type="button" onClick={()=>setProjectTarget(null)}>{uiText('关闭')}</button></div>
    </div>:projectTarget&&<div ref={projectDialog} className="codex-create-form codex-project-removal" role="dialog" aria-label={uiText('移除项目 {0}', projectTarget.name)}>
      <h3>{uiText('移除「{0}」？',projectTarget.name)}</h3><p>{uiText('保留会话，移到未分组。磁盘文件全部保留，现有会话仍使用原工作目录。')}</p>
      {!ordering.supported&&<p>{uiText(ordering.reason)}</p>}
      {!projectSupported&&<p>{uiText('请升级电脑上的云舱后使用项目移除功能。')}</p>}
      {!creation.online&&<p>{uiText('连接主机后可操作。')}</p>}
      <div className="codex-create-actions"><button type="button" disabled={!canSubmit} onClick={()=>void runProjectAction('remove')}>{uiText('移除项目，保留会话')}</button><button type="button" disabled={projectBusy} onClick={()=>setProjectTarget(null)}>{uiText('取消')}</button></div>
    </div>}
    {projectError&&<p className="codex-create-error" role="alert">{uiText(projectError)}</p>}
    {error&&<p className="sidebar-empty sidebar-error" role="alert">{uiText(error)}</p>}
    {loading&&!directory&&<p className="sidebar-empty">{uiText('正在读取项目与会话…')}</p>}
    {!search.trim()&&!!recentSessions.length&&<section className="codex-recent-sessions" aria-label={uiText('最近使用的会话')}><h3>{uiText('最近使用')}</h3>{recentSessions.map(session=>row(session,true))}</section>}
    <section className="codex-sidebar-section projects">{filtered.projects.map(project=>{
      const threads=filtered.sessions.filter(s=>sessionInProject(s,project.id)),isClosed=closed.has(project.id)&&!search.trim();
      const shown=expanded.has(project.id)||search.trim()?threads:threads.filter((s,i)=>i<5||s.id===selected?.id);
      return <div className="codex-project" key={project.id} {...(!project.systemGroup?ordering.rowProps(project.id):{})}>
        <div className={`codex-project-heading-row${project.systemGroup?'':' codex-project-manageable'}${!project.systemGroup&&ordering.supported?' project-order-enabled':''}`}>{!project.systemGroup&&ordering.handle(project.id,project.name)}<button className="codex-project-heading" aria-label={uiText('项目 {0}', project.name)} aria-expanded={!isClosed} onClick={()=>toggle(project.id,setClosed)}><Icon name="folder" size={17}/><span>{project.name}</span><small>{threads.length}</small><Icon name="chevron" size={12} style={{transform:isClosed?'none':'rotate(90deg)'}}/></button>{!project.systemGroup&&<><AppCreate {...creation} project={project}/><button type="button" className="codex-project-add" aria-label={uiText('管理项目 {0}', project.name)} aria-haspopup="dialog" disabled={projectBusy||!!uncertainProject} onClick={()=>{setProjectTarget(project);setRemoveConfirm(false);setProjectError('');}}><Icon name="menu" size={16}/></button></>}</div>
        {!isClosed&&<div className="codex-project-threads">{shown.map(session=>row(session,false,project.id))}{shown.length<threads.length&&<button className="codex-show-more" onClick={()=>toggle(project.id,setExpanded)}>{uiText('展开显示 · 还有 ')}{threads.length-shown.length}{uiText(' 条')}</button>}{expanded.has(project.id)&&threads.length>5&&!search.trim()&&<button className="codex-show-more" onClick={()=>toggle(project.id,setExpanded)}>{uiText('收起部分会话')}</button>}{!threads.length&&<p className="codex-project-empty">{uiText('暂无会话')}</p>}</div>}
      </div>;
    })}</section>
    {directory&&!filtered.projects.length&&<p className="sidebar-empty">{search?uiText('没有匹配的项目或会话。'):uiText('从「＋」创建第一个项目。')}</p>}
    {directory&&[...filtered.projects,...filtered.sessions].filter(record=>record.recordUrl).map(record=><p key={'record-'+record.id}>{uiText('记录较大，显示摘要。')}<RemoteDownload path={record.recordUrl!} download>{uiText('下载完整项目或会话信息')}</RemoteDownload></p>)}
    {directory&&<p className="codex-sidebar-note">{directory.sessions.length}{uiText(' 条会话 · ')}{directory.sync.note}</p>}
  </div>;
}
export function PendingAppSession({session,online,onConnected}: {session:AppWorkspaceSession;online:boolean;onConnected:(result:AppWorkspaceConnection)=>void}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[uncertain,setUncertain]=useState<string|null>(null),mounted=useRef(true),lock=useRef(false);
  useEffect(()=>()=>{mounted.current=false;},[]);
  const connect=async()=>{if(uncertain||lock.current||!online)return;lock.current=true;setBusy(true);setError('');try{const result=await workspaceMutation<AppWorkspaceConnection>(`/api/workspace/sessions/${session.id}/connect`,{});if(mounted.current)onConnected(result);}catch(cause){if(mounted.current){if(cause instanceof RemoteUncertainError)setUncertain(cause.requestId);setError(errorText(cause));}}finally{lock.current=false;if(mounted.current)setBusy(false);}};
  return <div className="application-welcome"><Icon name="chat" size={30}/><h2>{session.title}</h2><p>{uiText('会话已保存在 App。连接所选 Agent 后，即可在这里继续对话。')}</p><p>Agent · GPT</p><button className="button primary" disabled={!!uncertain||!online||busy||session.archived} onClick={()=>void connect()}>{busy?uiText('正在连接…'):uiText('连接 Codex')}</button>{uncertain&&<button className="button" disabled={!online||busy} onClick={()=>{setBusy(true);void checkWorkspaceMutation(uncertain).then(result=>{if(mounted.current){setUncertain(null);onConnected(result.body as AppWorkspaceConnection);}}).catch(cause=>{if(mounted.current)setError(errorText(cause));}).finally(()=>{if(mounted.current)setBusy(false);});}}>{uiText('刷新结果')}</button>}{error&&<p className="codex-create-error" role="status">{uiText(error)}</p>}</div>;
}

/** The App owns projects; engines only create sessions inside these roots. */
export function WorkspaceProjectCreate({online,onChanged}:{online:boolean;onChanged:()=>void}){
 const version=useRef(0);return <AppCreate online={online} onChanged={onChanged} onCreated={()=>{}} selectionVersion={version}/>;
}
