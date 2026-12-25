import {workspaceSessionActivity} from './workspace-session-summary';
import {useSessionAttention} from './use-session-attention';
import {ArchivedSessions} from './SessionArchive';
import {SessionListButton} from './town/OfficeSessionLink';
import {useOfficeListRename} from './town/OfficeListRename';
import {sessionInProject,sessionProjectIds} from './app-workspace-client';
import {uiText,interfaceLanguage} from './language';
import {Fragment,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode,type Ref} from 'react';
import type {AppWorkspaceConnection,AppWorkspaceDirectory,AppWorkspaceSession} from '../shared/agent-workspace';
import {workspaceAgentName} from '../shared/agent-workspace';
import {AppCreate} from './AppWorkspaceSidebar';
import {CodexQuotaCard} from './CodexQuotaCard';
import {mobileQuotaStorageKey,type QuotaAccountView} from './codex-quota';
import {apiGet,apiPost} from './api';
import type {CodexConsumeResetInput,CodexConsumeResetResult} from '../shared/codex-account';
import {AccountDeviceDialog,useAccountDevices} from './AccountDevices';
import {TownApplications} from './town/TownApplications';
import {Icon,type IconName} from './icons';
import octopus from '../../native/desktop/octopus.png';
import {usePhoneSessionSource} from './PhoneSessionSource';
import {WorkspaceHub} from './WorkspaceHub';
import {PhoneTaskDialog} from './PhoneWorkspace';
import {SetupDialog} from './SetupCenter';
import {SessionLogo} from './SessionLogo';
import {avatarTone} from './directory-avatar';
import {SessionStatus} from './SessionStatus';
import {SessionActivityContext,SessionTitle} from './SessionActivityTabs';
import type {WorkbenchTaskDraft} from './workbench-actions';
import {androidBackupEntry} from './mobile-backup';
import {computerStorageKey} from './computer-scope';
import {webWorkspaceList} from './web-workspace';
import type {AndroidTab} from './android-workspace-view';
import {AndroidTabBar, androidTabName, BrowserWorkspace, WideWebTabs, useAppList} from './AndroidWorkspaceNavigation';

export {isAndroidWorkspace} from './mobile-backup';
const consumeQuotaCredit=(body:CodexConsumeResetInput)=>apiPost<CodexConsumeResetResult>('/api/apps/codex/account/reset-credits/consume',body,20000);
const readQuota=(signal:AbortSignal)=>apiGet<QuotaAccountView>('/api/apps/codex/account',signal,30000);
export type AndroidDestination = 'files'|'multi-agent'|'town'|'mail'|'applications'|'workflow'|'settings'|'appearance'|'device'|'search'|'credentials'|'meeting'|'butler'|'paint';
interface Props {
  copilotSlot?:Ref<HTMLSpanElement>; navigationAlert?:ReactNode;
  townOverview?:boolean; showList?:()=>void;
  sessionToolbar?:(node:HTMLDivElement|null)=>void;
  mspaceHost?:(node:HTMLDivElement|null)=>void; detail:boolean; detailTitle:string; detailBackLabel?:string; detailSessionId?:string; backToList:()=>void;
  directory:AppWorkspaceDirectory|null; directoryError:string; ready:boolean; host:string; refresh:()=>void;
  unread:(session:AppWorkspaceSession)=>boolean; openSession:(session:AppWorkspaceSession)=>void;
  createdSession:(result:AppWorkspaceConnection)=>void; prepareTask:(draft:WorkbenchTaskDraft)=>void;
  navigate:(target:AndroidDestination)=>void;
}

function activityDay(value:string,now:Date) {
  const date=new Date(value);
  if(!Number.isFinite(date.getTime()))return '更早';
  if(date.toDateString()===now.toDateString())return '今天';
  const yesterday=new Date(now);yesterday.setDate(now.getDate()-1);
  return date.toDateString()===yesterday.toDateString()?'昨天':'更早';
}
function activityTime(value:string,now:Date) {
  const date=new Date(value);
  if(!Number.isFinite(date.getTime()))return '';
  if(activityDay(value,now)!=='更早')return String(date.getHours()).padStart(2,'0')+':'+String(date.getMinutes()).padStart(2,'0');
  return (date.getFullYear()===now.getFullYear()?'':date.getFullYear()+'/')+(date.getMonth()+1)+'/'+date.getDate();
}

function MenuRow({icon,tone,label,href}:{icon:IconName;tone:string;label:string;href:string}) {
  return <a className="android-menu-row" href={href}>
    <span className={'android-menu-icon '+tone}><Icon name={icon} size={23}/></span>
    <span className="android-menu-label">{label}<Icon name="chevron" size={17}/></span>
  </a>;
}

function ChatDevicePicker({host,openConnection}:{host:string;openConnection:()=>void}){
  const account=useAccountDevices();
  const [open,setOpen]=useState(false);
  const name=account?.hosts.find(item=>item.id===account.hostId)?.name;
  return <>
    <button type="button" className="chat-device" aria-haspopup="dialog" onClick={()=>account?setOpen(true):openConnection()}>
      <Icon name="computer" size={19}/><span>{uiText('连接设备 · ')}<bdi>{name??host}</bdi></span><Icon name="chevron" size={16}/>
    </button>
    {open&&account&&<AccountDeviceDialog state={account} onClose={()=>setOpen(false)}/>}
  </>;
}

function AndroidAccountRow({host,openConnection}:{host:string;openConnection:()=>void}){
  const account=useAccountDevices();
  const [open,setOpen]=useState(false);
  const identity=account?.account.email||account?.account.username||host;
  return <>
    <button type="button" className="android-profile" aria-haspopup="dialog" aria-expanded={account?open:undefined}
      onClick={()=>account?setOpen(true):openConnection()}>
      <img className="profile-octopus" src={octopus} alt=""/>
      <span className="android-profile-text">
        <strong>{uiText('账号与设备')}</strong>
        <small>{identity}</small>
      </span>
      <Icon name="chevron" size={17}/>
    </button>
    {open&&account&&<AccountDeviceDialog state={account} profile onClose={()=>setOpen(false)}/>}
  </>;
}

type FeedPosition={top:number;anchor?:{id:string;offset:number}};
function rememberVisibleRow(feed:HTMLElement):FeedPosition {
  const top=feed.scrollTop;
  if(top<=0)return {top:0};
  const edge=feed.getBoundingClientRect().top;
  for(const row of feed.querySelectorAll<HTMLElement>('[data-feed-id]')){
    const rect=row.getBoundingClientRect();
    if(rect.bottom>edge)return {top,anchor:{id:row.dataset.feedId!,offset:rect.top-edge}};
  }
  return {top};
}

export function AndroidWorkspace(props:Props) {
 const attention=useSessionAttention();
  const backupEntry=androidBackupEntry();
  const {detail,backToList,directory,ready,navigate}=props;
  const rename=useOfficeListRename(directory,ready);
  const web=useContext(BrowserWorkspace);
  const wide=useContext(WideWebTabs);
  const activity=useContext(SessionActivityContext);
  const sessionHeading=props.detailSessionId&&activity?.detailSessionId===props.detailSessionId;
  const townRoot=detail&&props.townOverview;
  const {tab,projectId,select}=useAppList(townRoot);
  const [archiveOpen,setArchiveOpen]=useState(false);
  const [menu,setMenu]=useState(false),[compose,setCompose]=useState<'session'|'project'|'task'|null>(null);
  const [createProject,setCreateProject]=useState(''),[busy,setBusy]=useState(false);
  const [limits,setLimits]=useState(()=>new Map<string,number>());
  const positions=useRef(new Map<string,FeedPosition>());
  const selectionVersion=useRef(0), scroll=useRef<HTMLElement>(null);
  const projects=directory?.projects;
  const names=useMemo(()=>new Map(projects?.map(p=>[p.id,p.name])),[projects]);
  const sessions=useMemo(()=>(directory?.sessions??[]).filter(s=>!s.archived).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id)),[directory]);
  const counts=useMemo(()=>{
    const map=new Map<string,number>();
    for(const session of sessions)for(const id of sessionProjectIds(session))map.set(id,(map.get(id)??0)+1);
    return map;
  },[sessions]);
  const project=tab==='projects'?projects?.find(p=>p.id===projectId):undefined;
  const detailSession=detail&&props.detailSessionId?directory?.sessions.find(s=>s.id===props.detailSessionId):undefined;
  const currentTabName=androidTabName(tab);
  const showArchive=directory?.sessions.some(s=>s.archived)?()=>{setMenu(false);setArchiveOpen(true);}:undefined;
  const source=usePhoneSessionSource(directory,sessions,counts,!wide&&tab==='chats'&&!detail,ready,showArchive);
  const bySource=!wide&&tab==='chats';
  const visibleSessions=project?sessions.filter(s=>sessionInProject(s,project.id)):bySource?source.sessions:sessions;
  const filtered=bySource&&source.id!=='classic';
  const feedKey=computerStorageKey('phone-feed:'+tab+':'+(bySource?source.id:projectId??''));
  const limit=limits.get(feedKey)??40;
  const createProjects=projects?.filter(p=>!p.systemGroup)??[];
  const targetProject=createProjects.find(p=>p.id===createProject)??createProjects[0];
  const quotaKey=mobileQuotaStorageKey();
  const now=new Date();

  // Keep list state only for this mounted workspace. Restore after the saved page of rows renders.
  const listTab=tab==='chats'||tab==='projects';
  const feedVisible=!detail&&(!listTab||!!directory);
  useLayoutEffect(()=>{
    const feed=scroll.current;
    if(!feedVisible||!feed)return;
    const saved=positions.current.get(feedKey),anchor=saved?.anchor;
    const row=anchor&&feed.querySelector<HTMLElement>(`[data-feed-id="${CSS.escape(anchor.id)}"]`);
    feed.scrollTop=anchor&&row?feed.scrollTop+row.getBoundingClientRect().top-feed.getBoundingClientRect().top-anchor.offset:saved?.top??0;
  },[feedKey,feedVisible]);
  // Also handle a restored tab after login, retry or a change of computer.
  useLayoutEffect(()=>{
    if(!detail&&tab==='town'&&(!web||webWorkspaceList(location.search)?.tab==='town'))navigate('town');
  },[detail,tab,web,navigate]);
  function selectTab(next:AndroidTab){
    if(townRoot&&next==='town')return;
    if(townRoot&&web&&next==='discover'&&!wide&&history.state?.cloustraWebDetail?.tab==='discover'){
      history.back();
      return;
    }
    setMenu(false);
    select(next);
    if(townRoot)props.showList?.();
  }
  function openCompose(mode:'session'|'project'|'task'){
    setMenu(false);setCreateProject(project?.id??'');setBusy(false);setCompose(mode);
  }
  function backToProjects(){
    if(web&&history.state?.cloustraWebProject)history.back();
    else select('projects');
  }
  function leaveDetail(){
    if(!window.dispatchEvent(new Event('cloustra-town-back',{cancelable:true})))return;
    if(townRoot)selectTab(wide?'chats':'discover');
    else backToList();
  }
  function back(){
    if(detail){leaveDetail();return true;}
    if(menu){setMenu(false);return true;}
    if(projectId){backToProjects();return true;}
    if(tab!=='chats'){selectTab('chats');return true;}
    return false;
  }
  useEffect(()=>{
    const handle=(event:Event)=>{
      const dialogs=document.querySelectorAll<HTMLDialogElement>('dialog[open]');
      const dialog=dialogs[dialogs.length-1];
      if(dialog){
        event.preventDefault();
        if(dialog.dispatchEvent(new Event('cancel',{cancelable:true})))dialog.close();
      }else if(back())event.preventDefault();
    };
    window.addEventListener('cloustra-android-back',handle);
    return ()=>window.removeEventListener('cloustra-android-back',handle);
  });

  const showSessions=tab==='chats'||!!project;
  const unreadIds=new Set(visibleSessions.filter(props.unread).map(s=>s.id));
  return <>
    {!detail&&rename.dialog}
    <section className="android-landing" hidden={detail} aria-label={uiText('手机云舱')}>
      <header className="android-mast">
        {project&&<button className="android-back" type="button" aria-label={uiText('返回项目列表')} onClick={backToProjects}><Icon name="chevron" size={24}/></button>}
        {bySource?source.trigger:tab==='chats'?<ChatDevicePicker host={props.host} openConnection={()=>navigate('device')}/>:<h1>{project?.name??currentTabName}</h1>}
        <div className="android-actions">
          {wide&&tab==='chats'&&showArchive&&<button type="button" aria-label={uiText('已归档会话')} title={uiText('已归档会话')}
           aria-haspopup="dialog" onClick={showArchive}><Icon name="inbox" size={22}/></button>}
          {tab!=='me'&&<button type="button" aria-label={uiText('搜索云舱')} onClick={()=>{setMenu(false);navigate('search');}}><Icon name="search" size={23}/></button>}
          {listTab&&<button type="button" aria-label={uiText('添加')} aria-expanded={menu} aria-haspopup="menu" onClick={()=>setMenu(!menu)}><span className="android-add"><Icon name="plus" size={17}/></span></button>}
        </div>
      </header>
      {bySource&&source.menu}
      {archiveOpen&&directory&&!detail&&<SetupDialog title={uiText('已归档会话')} onClose={()=>setArchiveOpen(false)}>
        <ArchivedSessions directory={directory} online={ready} onOpen={session=>{setArchiveOpen(false);props.openSession(session);}}/>
      </SetupDialog>}
      {menu&&<>
        <button className="android-menu-dismiss" aria-label={uiText('收起添加菜单')} onClick={()=>setMenu(false)}/>
        <div className="android-add-menu" aria-label={uiText('添加')} role="menu">
          <button role="menuitem" onClick={()=>openCompose('session')}><Icon name="chat"/>{uiText('新建会话')}</button>
          <button role="menuitem" onClick={()=>openCompose('project')}><Icon name="folder"/>{uiText('新建项目')}</button>
          <button role="menuitem" onClick={()=>openCompose('task')}><Icon name="activity"/>{uiText('新建任务')}</button>
        </div>
      </>}
      <main ref={scroll} onScroll={event=>{if(feedVisible)positions.current.set(feedKey,{top:event.currentTarget.scrollTop});}}
        onScrollEnd={event=>{if(feedVisible)positions.current.set(feedKey,rememberVisibleRow(event.currentTarget));}}
        className={'android-feed '+(listTab?'android-directory':'android-groups')} aria-label={project?uiText('{0}的会话',project.name):currentTabName}>
        {props.navigationAlert}
        {listTab&&props.directoryError&&<div className="android-sync-error" role="status"><span>{uiText(props.directoryError)}</span><button onClick={props.refresh}>{uiText('重试')}</button></div>}
        {listTab&&!directory&&!props.directoryError&&<p className="android-empty" role="status">{ready?uiText('正在同步项目与会话…'):uiText('正在连接工作台…')}</p>}
        {showSessions&&visibleSessions.slice(0,limit).map((session,index)=>{
          const projectName=project?.name??names.get(session.projectId),unread=unreadIds.has(session.id);
          const activity=workspaceSessionActivity(session,attention);
          const status=session.pendingInteractionCount?uiText('等待你的回复'):uiText(workspaceAgentName(session.agent));
          const day=activityDay(session.updatedAt,now);
          const startGroup=index===0||activityDay(visibleSessions[index-1].updatedAt,now)!==day;
          const endGroup=index+1>=Math.min(limit,visibleSessions.length)||activityDay(visibleSessions[index+1].updatedAt,now)!==day;
          return <Fragment key={session.id}>{startGroup&&<h2 className="android-day">{uiText(day)}</h2>}
          <SessionListButton onRename={rename.action(session)} session={session} online={ready} className="android-list-row" data-feed-id={session.id} data-group-start={startGroup} data-group-end={endGroup} type="button" onClick={()=>props.openSession(session)}>
            <span className={'android-avatar '+avatarTone(session.id)}>
              <SessionLogo agent={session.agent}/>
              {unread&&<i/>}
            </span>
            <span className="android-row-content"><span className="android-row-top"><strong>{session.title||uiText('未命名会话')}</strong><time dateTime={session.updatedAt}>{activityTime(session.updatedAt,now)}</time></span>
              <span className="android-subline android-session-meta">
                {unread&&<span className="sr-only">{uiText('未读，')}</span>}
                <span className="android-session-info">{session.pendingInteractionCount?<><span className="android-waiting">{status}</span> {projectName}</>:[projectName,status].filter(Boolean).join(' · ')}</span>
                <SessionStatus state={activity}/>
              </span>
            </span>
          </SessionListButton></Fragment>;
        })}
        {showSessions&&directory&&!visibleSessions.length&&<div className="android-empty"><Icon name="chat" size={34}/><p>{filtered?source.empty:project?uiText('项目里还没有会话'):uiText('还没有会话')}</p>{!filtered&&<button onClick={()=>openCompose('session')}>{uiText('新建会话')}</button>}</div>}
        {showSessions&&visibleSessions.length>limit&&<button className="android-load-more" onClick={()=>setLimits(previous=>new Map(previous).set(feedKey,limit+40))}>{uiText('显示更多会话')}</button>}
        {tab==='projects'&&!project&&projects?.map((p,index)=><button className="android-list-row" data-feed-id={p.id}
          data-group-start={index===0} data-group-end={index===projects.length-1} type="button" key={p.id} onClick={()=>select('projects',p.id)}>
          <span className={'android-avatar '+avatarTone(p.id)}><Icon name="folder" size={25}/></span>
          <span className="android-row-content"><span className="android-row-top"><strong>{p.name}</strong><Icon name="chevron" size={17}/></span>
            <span className="android-subline">{uiText(interfaceLanguage()==='en'&&counts.get(p.id)===1?'{0} chat':'{0} 个会话',counts.get(p.id)??0)}</span></span>
        </button>)}
        {tab==='projects'&&projects?.length===0&&<div className="android-empty"><p>{uiText('还没有项目')}</p><button onClick={()=>openCompose('project')}>{uiText('新建项目')}</button></div>}
        {tab==='discover'&&<WorkspaceHub navigate={navigate} copilotSlot={props.copilotSlot}/>}
        {tab==='me'&&!detail&&<AndroidAccountRow host={props.host} openConnection={()=>navigate('device')}/>}
        <CodexQuotaCard manualRefresh={false} key={quotaKey} storageKey={quotaKey} readAccount={readQuota} consumeCredit={consumeQuotaCredit} active={tab==='me'&&!detail}/>
        {tab==='me'&&!web&&<div className="android-group">
          <MenuRow icon="cloud" tone="teal" label={uiText(backupEntry.label)} href={backupEntry.href}/>
        </div>}
      </main>
      {!townRoot&&<AndroidTabBar tab={tab} select={selectTab} unread={unreadIds.size>0}/>}
    </section>
    {townRoot&&<AndroidTabBar tab="town" select={selectTab} unread={unreadIds.size>0}/>}
    {detail&&<header className={props.sessionToolbar?'android-session-mast':'android-mast android-detail-mast'} data-session-heading={sessionHeading||undefined}>
      {(!townRoot||!wide)&&<button className="android-back" type="button" onClick={leaveDetail} aria-label={townRoot?uiText('返回枢纽'):props.detailBackLabel??uiText('返回{0}',currentTabName)}><Icon name="chevron" size={24}/></button>}
      {props.sessionToolbar?<div className="android-session-tools" ref={props.sessionToolbar}/>:<>
      <div className="android-detail-title">{sessionHeading
        ?<SessionTitle compact id={props.detailSessionId} title={props.detailTitle}/>
        :<><h1>{props.detailTitle}</h1>{detailSession&&<SessionStatus state={workspaceSessionActivity(detailSession,attention)}/>}</>}</div>
      {!sessionHeading&&<div className="android-actions">
        <button aria-label={uiText('搜索云舱')} onClick={()=>navigate('search')}><Icon name="search" size={22}/></button>
        {townRoot&&!web&&<TownApplications phoneRefresh={props.refresh}/>}
      </div>}
      </>}
      <div className="mspace-slot" ref={props.mspaceHost}/>
    </header>}
    <PhoneTaskDialog open={compose==='task'} host={props.host} ready={ready} prepare={props.prepareTask} close={()=>setCompose(null)}/>
    {(compose==='session'||compose==='project')&&<SetupDialog title={compose==='session'?uiText('新建会话'):uiText('新建项目')} className={compose==='session'?'session-create-sheet':undefined} onClose={()=>{if(!busy)setCompose(null);}}>
      <div className="android-create">
        {compose==='session'&&createProjects.length>0&&<label>{uiText('所属项目')}<select value={targetProject?.id} disabled={busy} onChange={e=>setCreateProject(e.target.value)}>{createProjects.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
        {compose==='session'&&!targetProject?<><p>{directory?uiText('先创建项目，即可在项目中开始会话。'):uiText('正在同步项目…')}</p>{directory&&<button className="button" onClick={()=>setCompose('project')}>{uiText('新建项目')}</button>}</>:
          <AppCreate key={compose} project={compose==='session'?targetProject:undefined} online={ready} selectionVersion={selectionVersion} onBusy={setBusy} onChanged={props.refresh} onDismiss={()=>setCompose(null)} onCreated={(result,select)=>{if(select)props.createdSession(result);}}/>}
      </div>
    </SetupDialog>}
  </>;
}
