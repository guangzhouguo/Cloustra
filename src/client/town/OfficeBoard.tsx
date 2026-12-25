import {sessionInProject} from '../app-workspace-client';
import {uiText} from '../language';
import {SessionLogo} from '../SessionLogo';
import {avatarTone} from '../directory-avatar';
import {RoomProjectSwitcher,TownProjectNavigation} from './RoomProjectSwitcher';
import {OfficeHistorySearch,SearchHighlight} from './OfficeHistorySearch';
import type {OfficeSearchHit} from './office-history-search';
import type {HistorySearchTarget} from '../../shared/history-search';
import {workspaceAgentName} from '../../shared/agent-workspace';
import {DirectConnection} from '../DirectConnection';
import type {OfficeReloadView} from '../application-routing';
import {OfficeSessionAddress,ProjectSessionNavigation,projectSessionHref} from './office-session-address';
import {useInterfaceTheme} from '../ThemeToggle';
import {Icon} from '../icons';
import {useContext,useId,useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {AppWorkspaceDirectory,AppWorkspaceSession} from '../../shared/agent-workspace';
import {MobileApplicationSwitcher} from '../MobileApplicationSwitcher';
import type {TownLayout} from './town-state';
import {officeBounds} from './office-layout';
import {OfficeRenameDialog} from './OfficeRenameDialog';
import {OfficeSessionLink} from './OfficeSessionLink';
import {OfficeSessionWindow} from './OfficeSessionWindow';
import {useOfficeZoom} from './office-zoom';
import './office-desktop.css';
import {useSessionAttention} from '../use-session-attention';
import {workspaceSessionActivity,workspaceSessionIndicator,workspaceSessionSummary} from '../workspace-session-summary';
import {sessionStatusLabel,SessionStatus,UnreadSessionDot} from '../SessionStatus';
import {WorkspaceSessionPendingBadge} from '../SessionPendingBadge';
import {appIsForeground} from '../app-surface-visibility';
import {OfficeConversation} from './OfficeConversation';
import type {OfficeNotificationRequest} from './office-session';



export type RoomConversationScope={sessionImport?:import('react').ReactNode;name:string;ready:boolean;onCreate:()=>void;onBack:()=>void;onFiles?:()=>void;onDesk?:(id:string)=>void};

export function OfficeBoard({initialView,connectionNotice='',connectionReady=true,room,requestedSession,notification,directory,layout:savedLayout,active,picker,onPickerChange:setPicker,onChange,onSession,onProjects,onCreateSession,onTown,onOffice,onImportContext,onOpenThread}:{initialView?:OfficeReloadView;connectionNotice?:string;connectionReady?:boolean;room?:RoomConversationScope;requestedSession?:string;notification?:OfficeNotificationRequest;directory:AppWorkspaceDirectory|null;layout:TownLayout;active:boolean;picker:boolean;onPickerChange:(open:boolean)=>void;onChange:(update:(layout:TownLayout)=>TownLayout)=>void;onSession:(s:AppWorkspaceSession)=>void;onProjects:()=>void;onCreateSession?:()=>void;onTown?:()=>void;onOffice?:()=>void;onImportContext?:(text:string)=>void;onOpenThread?:(id:string)=>void}){
 const chen=useInterfaceTheme()!=='guo';
 const [renaming,setRenaming]=useState<AppWorkspaceSession|null>(null);
 const [collapsed,setCollapsed]=useState(false);
 const sidebarId=useId();
 const roomNavigation=useContext(TownProjectNavigation);
 const catalogLabel=uiText(room?'房间目录':'办公室目录'),menuLabel=uiText(room?'房间会话列表':'办公室会话列表');
 const attention=useSessionAttention(),[,redrawAttention]=useState(0);
 useEffect(()=>{if(directory&&attention.observe(directory.sessions.map(workspaceSessionSummary),directory.observedAt))redrawAttention(n=>n+1);},[directory,attention]);
 const [searchScope,setSearchScope]=useState<'office'|'current'>('office'),[searchTarget,setSearchTarget]=useState<HistorySearchTarget|null>(null);
 const [query,setQuery]=useState(''),[pickerQuery,setPickerQuery]=useState(''),[expandedId,setExpanded]=useState<string|null>(null),[width,setWidth]=useState(()=>innerWidth<=760?innerWidth-16:900);
 const [phone,setPhone]=useState(()=>matchMedia('(max-width:760px)').matches),[overview,setOverview]=useState(initialView?.overview??false),[selectedId,setSelected]=useState<string|null>(initialView?.sessionId??null),[catalog,setCatalog]=useState(false);
 const surface=useRef<HTMLDivElement>(null),desktop=useRef<HTMLElement>(null),records=useRef(new Map<string,AppWorkspaceSession>()),visited=useRef(new Set<string>());
 const lastInlineSession=useRef<AppWorkspaceSession|null>(null);
 const [previewId,setPreviewId]=useState<string|null>(initialView?.sessionId??null);
 // Opening a reminder must not pin or reorder a window on the shared desk.
 const openProject=useContext(ProjectSessionNavigation);
 // Keep the original desk layout so restoring a conversation restores its
 // placement. Explicit links may still open an archived conversation read-only.
 const archivedIds=new Set(directory?.sessions.filter(s=>s.archived).map(s=>s.id));
 const visibleLayout=archivedIds.size?{...savedLayout,windows:savedLayout.windows.filter(id=>!archivedIds.has(id)||
   !overview&&(id===selectedId||id===requestedSession||id===previewId))}:savedLayout;
 const layout=previewId&&!visibleLayout.windows.includes(previewId)&&(!overview||!archivedIds.has(previewId))
   ? {...visibleLayout,windows:[...visibleLayout.windows,previewId]}
   : visibleLayout;
 // Apply a new notification before mounting a conversation. Restoring the desk
 // in an effect can otherwise select its last window over the explicit target.
 const [openedNotification,setOpenedNotification]=useState<OfficeNotificationRequest>();
 if(notification&&(notification.id!==openedNotification?.id||notification.sessionId!==openedNotification?.sessionId)){
  setOpenedNotification(notification);
  setPreviewId(notification.sessionId);
  setSelected(notification.sessionId);
  setOverview(false);
  setExpanded(null);
  setCatalog(false);
 }

 useEffect(()=>{
  const media=matchMedia('(max-width:760px)'),updatePhone=()=>setPhone(media.matches);
  media.addEventListener('change',updatePhone);
  updatePhone();
  return()=>{media.removeEventListener('change',updatePhone);};
 },[]);
 useEffect(()=>{if(picker)setPickerQuery('');},[picker]);
 // Stable insertion order keeps each document alive through raising, removal and re-addition.
 for(const session of directory?.sessions??[])if(layout.windows.includes(session.id)||records.current.has(session.id))records.current.set(session.id,session);
 useEffect(()=>{if(!overview||room||!desktop.current)return;const observer=new ResizeObserver(entries=>{const w=entries[0]?.contentRect.width;if(w>0)setWidth(w);});observer.observe(desktop.current);return()=>observer.disconnect();},[overview,!!room]);
 const expanded=!phone&&layout.windows.includes(expandedId??'')?expandedId:null,sessions=directory?.sessions??[];
 // On entry the conversation is mounted before effects run. Falling back to the last
 // window first would replace the current editor and lose its selection and undo history.
 const requested=requestedSession&&layout.windows.includes(requestedSession)?requestedSession:undefined;
 const selected=selectedId&&layout.windows.includes(selectedId)?selectedId:requested??layout.windows.at(-1);
 const fitted=!!room||!overview,{scale,zoom,reset,step}=useOfficeZoom(surface,active&&!expanded&&!(openProject&&fitted)),displayScale=expanded?1:scale;
 // A single conversation uses the project runtime at every viewport size.
 // Only the explicit multi-window overview needs isolated documents.
 const selectedRecord=selected?records.current.get(selected):undefined;
 if(fitted&&active&&selectedRecord)lastInlineSession.current=selectedRecord;
 const publishAddress=useContext(OfficeSessionAddress);
 const addressId=fitted?(selectedRecord?.id??(!directory?selectedId:null)):null;
 const inOffice=!room;
 useLayoutEffect(()=>{
  if(!active||!publishAddress)return;
  publishAddress({sessionId:addressId,inOffice,overview});
  return ()=>publishAddress(null);
 },[active,addressId,inOffice,overview,publishAddress]);
 const showInline=!!lastInlineSession.current&&fitted&&!!selectedRecord;
 const inlineSession=showInline?selectedRecord:lastInlineSession.current;
 if(!fitted)for(const id of layout.windows)visited.current.add(id);
 const sidebar=!phone&&fitted&&layout.windows.length>0;
 // Pin this device’s active conversation; remote recency updates only reorder the directory.
 useEffect(()=>{if(active&&fitted&&selected&&selectedId!==selected)setSelected(selected);},[active,fitted,selected,selectedId]);
 const select=(id:string,persist=!openProject)=>{if(persist)onChange(current=>current.windows.includes(id)&&current.windows.at(-1)!==id?{...current,windows:[...current.windows.filter(w=>w!==id),id]}:current);setSelected(id);setOverview(false);setCatalog(false);reset();surface.current?.closest('.town-workspace')?.scrollTo({left:0,top:0});};
 const remove=(id:string)=>{
  if(previewId===id)setPreviewId(null);
  if(savedLayout.windows.includes(id))onChange(current=>({...current,windows:current.windows.filter(window=>window!==id)}));
  if(expanded===id)setExpanded(null);
 };
 const openCatalog=()=>{setQuery('');setSearchScope('office');setCatalog(true);};
 const consumeSearch=(requestId:string)=>setSearchTarget(current=>current?.requestId===requestId?null:current);
 useEffect(()=>{if(requested){setSelected(requested);setOverview(false);setCatalog(false);reset();}},[requested]);
 const choices=sessions.filter(s=>!s.archived&&!layout.windows.includes(s.id)&&(!pickerQuery||`${s.title} ${directory?.projects.filter(p=>sessionInProject(s,p.id)).map(p=>p.name).join(' ')??''}`.toLocaleLowerCase().includes(pickerQuery.toLocaleLowerCase())));
 const focus=(id:string)=>{onChange(current=>current.windows.at(-1)===id||!current.windows.includes(id)?current:{...current,windows:[...current.windows.filter(w=>w!==id),id]});};
 const add=(id:string)=>{onChange(current=>current.windows.includes(id)?current:{...current,windows:[...current.windows,id],positions:{...current.positions,[id]:officeBounds(current,id,current.windows.length,width)}});setPicker(false);select(id);if(!phone&&overview)setOverview(true);};
 // Directory recency does not change the selected Session or its shared cache.
 const modified=(id:string)=>{const s=records.current.get(id);return Date.parse(s?.summary?.updatedAt??'')||Date.parse(s?.updatedAt??'')||0;};
 const running=(id:string)=>{const session=records.current.get(id);return Number(session&&workspaceSessionActivity(session,attention)==='running')||0;};
 const directorySessions=[...layout.windows].reverse().sort((left,right)=>Number(!!room&&records.current.get(right)?.agent==='deepseek')-Number(!!room&&records.current.get(left)?.agent==='deepseek')||running(right)-running(left)||modified(right)-modified(left));
 const word=query.trim(),needle=word.toLocaleLowerCase();
 const inScope=(id:string)=>!archivedIds.has(id)&&(!word||searchScope==='office'||id===selected);
 const searchSessions=!word?[]:layout.windows.filter(inScope).flatMap(id=>{const record=records.current.get(id);return record?[{id,title:record.title,nativeThreadId:record.nativeThreadId}]:[];});
 const openSearchHit=(hit:OfficeSearchHit,word:string)=>{if(!layout.windows.includes(hit.sessionId)||records.current.get(hit.sessionId)?.nativeThreadId!==hit.nativeThreadId)return;const target={...hit,query:word,requestId:crypto.randomUUID()};setSearchTarget(target);setExpanded(null);select(hit.sessionId);};
 // Only search the sessions on this desk or in this room, including an explicit notification preview.
 const shownSessions=directorySessions.filter(id=>inScope(id)&&(!word||(records.current.get(id)?.title??'').toLocaleLowerCase().includes(needle)));
 const searchField=<div className="office-history-search">
  <input type="search" maxLength={200} aria-label={uiText('搜索会话名称和正文')} placeholder={uiText('搜索会话名和正文')} value={query}
   onChange={event=>{setQuery(event.target.value);if(!event.target.value.trim())setSearchScope('office');}}/>
  <select className="office-search-scope" aria-label={uiText('搜索范围')} data-default={!word&&searchScope==='office'||undefined}
   value={searchScope} onChange={event=>setSearchScope(event.target.value==='current'?'current':'office')}>
   <option value="office">{uiText('全部会话')}</option><option value="current" disabled={!selected}>{uiText('当前会话')}</option>
  </select>
 </div>;
 const historyResults=word&&active&&!picker&&<OfficeHistorySearch sessions={searchSessions} query={word} connected={connectionReady} onOpen={openSearchHit}/>;

 const renameAction=(record?:AppWorkspaceSession)=>record&&!record.archived&&active&&!picker?()=>setRenaming(record):undefined;
 const sessionLink=(id:string,placement:'sidebar'|'directory')=>{
  const inSidebar=placement==='sidebar';
  const record=records.current.get(id);
  const summary=record&&workspaceSessionSummary(record);
  const activity=record&&workspaceSessionActivity(record,attention),unread=summary&&attention.hasUnread(summary);
  const description=[sessionStatusLabel(activity),unread&&uiText('新回复')].filter(Boolean).join(' · ');
  const canManage=!room&&active&&!picker;
  const projectName=directory?.projects.find(p=>p.id===record?.projectId)?.name;
  return <OfficeSessionLink key={id} online={connectionReady} session={active&&!picker?record:undefined} description={description||undefined} title={record?.title??uiText('会话')} current={selected===id} className={inSidebar?'office-sidebar-session':undefined}
   href={openProject?projectSessionHref(id):undefined} onSelect={()=>{setExpanded(null);select(id);}}
   onRename={renameAction(record)} onRemove={canManage?()=>remove(id):undefined} onOpenProject={canManage&&record?()=>{setCatalog(false);onSession(record);}:undefined}
  >
   <span className={'office-session-avatar '+avatarTone(id)}>
    <SessionLogo agent={record?.agent}/>
    {!activity&&unread&&<UnreadSessionDot/>}
   </span>
   <span className="office-session-name"><strong>{record&&word?<SearchHighlight text={record.title} query={word}/>:record?.title??uiText('正在读取会话…')}</strong><small>{projectName??uiText('项目')}</small></span>
   <SessionStatus state={activity}/>
   <WorkspaceSessionPendingBadge session={record}/>
   {activity&&unread&&<small className="activity-new-reply">{uiText('新回复')}</small>}
  </OfficeSessionLink>;
 };
 const navigate=(action?:()=>void)=>{setCatalog(false);action?.();};
 const navigation=()=><><button className="office-back" aria-label={uiText('返回上一级')} title={room?uiText('返回房间目录'):uiText('返回城镇')} onClick={()=>navigate(room?.onBack??onTown)}>‹</button><nav className="office-view-navigation" aria-label={uiText('城镇与办公室')}><button onClick={()=>navigate(onTown)}>{uiText('城镇')}</button><button aria-current={!room?'page':undefined} onClick={()=>navigate(onOffice??(()=>setOverview(false)))}>{uiText('办公室')}</button></nav></>;
 const compactSidebar=chen&&sidebar;
 const folded=compactSidebar&&collapsed;
 const toggleLabel=uiText(folded?'展开会话栏':'收起会话栏');
 const rects=fitted?[]:layout.windows.map((id,index)=>officeBounds(layout,id,index,1440));
 const plane=fitted?null:{width:Math.max(width,...rects.map(r=>r.x+r.width+8)),height:Math.max(360,...rects.map(r=>r.y+r.height+8))};
 const zoomControls=<div className="office-zoom-controls" role="group" aria-label={uiText('办公室缩放')}><button aria-label={uiText('缩小办公室')} disabled={!!expanded||scale<=.25} onClick={()=>step(1/1.2)}>−</button><button aria-label={uiText('恢复办公室缩放')} title={uiText('恢复大小')} disabled={!!expanded} onClick={reset}>{Math.round(scale*100)}%</button><button aria-label={uiText('放大办公室')} disabled={!!expanded||scale>=2} onClick={()=>step(1.2)}>＋</button></div>;
 const boardOverview=!phone&&!room&&!fitted;
 return <section data-board-overview={boardOverview||undefined} ref={desktop} data-sidebar-collapsed={folded||undefined} className={`town-office${fitted&&layout.windows.length?' is-conversation':''}${sidebar?' has-session-sidebar':''}`} aria-label={room?uiText('房间会话 {0}', room.name):uiText('多任务办公室')}>
  {compactSidebar&&!catalog&&!picker&&<button type="button" className="office-sidebar-toggle" aria-expanded={!folded} aria-controls={sidebarId} aria-label={toggleLabel} title={toggleLabel} onClick={()=>setCollapsed(value=>!value)}>
   <Icon name={folded?'panel-open':'panel-close'} size={18}/>
  </button>}
  {sidebar&&<aside id={sidebarId} className="office-session-sidebar" aria-label={room?uiText('房间会话'):uiText('办公室会话')} hidden={folded||catalog||picker}>
   {!chen&&<header>{navigation()}<button aria-label={uiText('打开{0}', catalogLabel)} onClick={openCatalog}>☰</button></header>}
   {room?<RoomProjectSwitcher name={room.name} onCatalog={chen?openCatalog:undefined}/>
    :chen&&<h2 className="office-project-title"><button type="button" onClick={openCatalog} aria-label={catalogLabel} title={uiText('打开办公室目录')} aria-haspopup="dialog">{uiText('我的办公室')}</button></h2>}
   {searchField}
   {!chen&&!catalog&&room?.sessionImport}
   <div className="office-sidebar-sessions">
    {shownSessions.map(id=>sessionLink(id,'sidebar'))}
    {!folded&&!catalog&&historyResults}
   </div>
   <button className="town-primary" aria-label={room?uiText('新建房间会话'):uiText('添加办公室会话')} disabled={room&&!room.ready} onClick={()=>room?room.onCreate():setPicker(true)}>{chen?<Icon name="plus" size={15}/>:'＋ '}{room?uiText('新建会话'):uiText('添加任务窗口')}</button>
  </aside>}
  <div className="office-view-tools">
   {boardOverview&&<div className="office-overview-title"><nav aria-label={uiText('办公室位置')}><button type="button" onClick={onTown}>{uiText('我的城镇')}</button><Icon name="chevron" size={13}/><span>{uiText('办公大楼')}</span></nav><h1>{uiText('我的办公室')}</h1></div>}
   {phone&&!room&&<div role="tablist" aria-label={uiText('办公室会话')} className="office-phone-tabs"><button role="tab" aria-selected={overview} onClick={()=>{setOverview(true);reset();}}>{uiText('总览')}</button>{layout.windows.filter(id=>!archivedIds.has(id)).map(id=>{
    const record=records.current.get(id),title=record?.title??'会话';
    return <OfficeSessionLink tab key={id} online={connectionReady} session={active&&!picker?record:undefined} title={title} current={!overview&&selected===id} onSelect={()=>select(id)} onRename={renameAction(record)}>{title}</OfficeSessionLink>;
   })}</div>}
   <button className="office-directory-button" onClick={()=>setCatalog(true)}>{catalogLabel}</button>
   {!boardOverview&&zoomControls}
  </div>
  {!layout.windows.length&&(room?<div className="office-empty"><button className="town-text-button" aria-label={uiText('返回房间目录')} onClick={room.onBack}>{uiText('‹ 返回房间目录')}</button><RoomProjectSwitcher name={room.name} onCatalog={chen?openCatalog:undefined}/><p>{uiText('房间准备好了，新建第一条会话开始工作。')}</p><button className="town-primary" aria-label={uiText('新建会话')} disabled={!room.ready} onClick={room.onCreate}>{uiText('＋ 新建会话')}</button></div>:<div className="office-empty"><div className="office-empty-art"><i/><i/><i/></div><h3>{uiText('你的办公桌，准备好了')}</h3><p>{uiText('添加原 Session，在窗口里聊天、处理文件和使用 UW。')}</p><button className="town-primary" onClick={()=>{setPicker(true);setQuery('');}}>{uiText('选择任务支线')}</button></div>)}
  <div ref={surface} className="office-desktop" data-fit-viewport={fitted?'css':undefined} data-office-scale={Math.round(scale*100)} hidden={!layout.windows.length} aria-label={uiText('自由办公桌')}><div className="office-scaled-space" style={!plane?undefined:{width:plane.width*displayScale,height:plane.height*displayScale,overflow:displayScale===1?undefined:"clip"}}><div className="office-desktop-plane" style={{...plane,transform:displayScale===1?undefined:`scale(${displayScale})`,transformOrigin:"0 0"}}>
   {inlineSession&&<article className="office-session-window is-fitted office-inline-session" data-session-id={inlineSession.id} hidden={!showInline} aria-label={uiText('任务窗口 {0}', inlineSession.title)}>
    {!compactSidebar&&<button type="button" className="office-phone-menu" aria-label={uiText(menuLabel)} aria-haspopup="dialog" onClick={openCatalog}>☰</button>}
    <OfficeConversation directoryLabel={catalogLabel} onFiles={room?.onFiles} present={showInline&&active} session={inlineSession} active={showInline&&active&&!catalog&&!picker}
     ready={connectionReady} searchTarget={searchTarget} onSearchConsumed={consumeSearch}
     uwRequest={notification?.sessionId===inlineSession.id&&notification.openUw?{id:notification.id,tab:notification.openUw}:undefined}
     onCatalog={openCatalog} onOpenWorker={record=>{records.current.set(record.id,record);setPreviewId(record.id);select(record.id,false);}} onImportContext={onImportContext} onOpenThread={onOpenThread}
     onViewedSession={detail=>{attention.markViewed(detail,appIsForeground());}}/>
   </article>}
   {!fitted&&[...records.current.values()].filter(session=>visited.current.has(session.id)).map(session=>{const visible=layout.windows.includes(session.id)&&(!fitted||selected===session.id);return <OfficeSessionWindow key={session.id} online={connectionReady} onRename={renameAction(session)} session={session} searchTarget={layout.windows.includes(session.id)&&searchTarget?.sessionId===session.id?searchTarget:undefined} onSearchConsumed={consumeSearch} catalogLabel={menuLabel} bounds={officeBounds(layout,session.id,Math.max(0,layout.windows.indexOf(session.id)),1440)} visible={visible&&(!expanded||expanded===session.id)} active={active&&visible&&!catalog&&!picker&&(!expanded||expanded===session.id)} front={layout.windows.indexOf(session.id)+1} expanded={expanded===session.id} scale={displayScale} fitted={fitted} overview={phone&&overview} onSelect={()=>select(session.id)} onCatalog={openCatalog} onZoom={zoom} onFocus={()=>focus(session.id)} onBounds={rect=>{if(!fitted)onChange(current=>current.windows.includes(session.id)?{...current,positions:{...current.positions,[session.id]:rect}}:current);}} onExpand={()=>phone?(fitted?setOverview(true):select(session.id)):setExpanded(expanded===session.id?null:session.id)} onRemove={()=>remove(session.id)} onSession={()=>onSession(session)} onImportContext={onImportContext} onOpenThread={onOpenThread}/>;})}
   {layout.windows.filter(id=>!records.current.has(id)).map(id=><article key={id} className="office-missing"><p>{directory?uiText('这条会话暂不在当前主机目录中。'):uiText('正在读取任务目录…')}</p><button onClick={()=>remove(id)}>{uiText('移除任务窗口')}</button></article>)}
  </div></div></div>
  {boardOverview&&<footer className="office-board-footer"><span>{layout.windows.length}{uiText(' 个任务窗口')}</span>{zoomControls}</footer>}
  {catalog&&<div className="town-dialog-shade office-directory-shade" onClick={e=>{if(e.target===e.currentTarget)setCatalog(false);}}><section role="dialog" aria-modal="true" aria-label={catalogLabel} className="town-dialog office-directory" onKeyDown={e=>{if(e.key==='Escape')setCatalog(false);}}>
   <header>{navigation()}<h3 className="office-directory-heading">{roomNavigation?catalogLabel:room?.name??catalogLabel}</h3><button aria-label={uiText('关闭{0}', catalogLabel)} onClick={()=>setCatalog(false)}>×</button></header>{room&&<RoomProjectSwitcher name={room.name}/>}
   {searchField}
   {room?.sessionImport}
   <div className="town-choice-list">
    {shownSessions.map(id=><div className="office-directory-row" key={id}>{sessionLink(id,'directory')}</div>)}
    {historyResults}
   </div>
   <div className="office-directory-shortcuts">
    {!room&&<button onClick={()=>{setOverview(true);setExpanded(null);setCatalog(false);reset();}}>{uiText('查看办公室总览')}</button>}
    {selected&&records.current.has(selected)&&<button aria-label={uiText('进入会话 {0}', records.current.get(selected)!.title)} onClick={()=>{setCatalog(false);onSession(records.current.get(selected)!);}}>{uiText('在项目中打开')}</button>}
    {room&&<button aria-label={uiText('返回房间目录')} onClick={()=>{setCatalog(false);room.onBack();}}>{uiText('返回房间目录')}</button>}
    {room?.onFiles&&<button onClick={()=>{setCatalog(false);room.onFiles?.();}}>{uiText('房间文件')}</button>}
    {room?.onDesk&&selected&&!archivedIds.has(selected)&&<button onClick={()=>room.onDesk?.(selected)}>{uiText('放到办公桌')}</button>}
    {onTown&&<button onClick={()=>{setCatalog(false);onTown();}}>{uiText('返回城镇总览')}</button>}
    <button aria-label={uiText('恢复办公室缩放')} onClick={()=>{reset();setCatalog(false);}}>{Math.round(scale*100)}{uiText('% · 恢复大小')}</button>
   </div>
   <button className="town-primary" aria-label={room?uiText('新建会话'):uiText('添加任务窗口')} disabled={room&&!room.ready} onClick={()=>{setCatalog(false);if(room)room.onCreate();else setPicker(true);}}>{room?uiText('＋ 新建会话'):uiText('添加任务窗口')}</button>
   <div className="office-directory-tools">
   <MobileApplicationSwitcher onChoose={()=>setCatalog(false)}/>
   {!window.cloustraConsoleRoute&&<details className="office-connection-details"><summary>{uiText('连接状态')}</summary>{connectionNotice&&<p role="status">{uiText(connectionNotice)}</p>}<DirectConnection compact ready={connectionReady}/></details>}
   </div>
  </section></div>}
  {active&&renaming&&<OfficeRenameDialog key={renaming.id} session={renaming} online={connectionReady} onClose={()=>setRenaming(null)}/>}
  {picker&&<div className="town-dialog-shade" onClick={e=>{if(e.target===e.currentTarget)setPicker(false);}}><section role="dialog" aria-modal="true" aria-label={uiText('选择任务支线')} className="town-dialog" onKeyDown={e=>{if(e.key==='Escape')setPicker(false);}}><header><h3>{uiText('选择任务支线')}</h3><button aria-label={uiText('关闭任务选择')} onClick={()=>setPicker(false)}>×</button></header><input aria-label={uiText('搜索任务支线')} placeholder={uiText('搜索项目或会话')} value={pickerQuery} onChange={e=>setPickerQuery(e.target.value)}/><div className="town-choice-list">{choices.map(s=><button key={s.id} aria-label={uiText('添加 {0}', s.title)} onClick={()=>add(s.id)}><span><strong>{s.title}</strong><small>{directory?.projects.find(p=>p.id===s.projectId)?.name??uiText('项目')} · {uiText(workspaceAgentName(s.agent))}</small></span><WorkspaceSessionPendingBadge session={s}/><SessionStatus state={workspaceSessionIndicator(s,attention)}/></button>)}{!choices.length&&<p className="town-muted">{pickerQuery?uiText('没有匹配的任务。'):uiText('暂无可添加支线，或已有支线都在办公桌上。')}<button className="town-text-button" onClick={onProjects}>{uiText('打开项目与会话 ↗')}</button></p>}</div>
   {onCreateSession&&<footer><button className="town-primary" disabled={!connectionReady} onClick={()=>{setPicker(false);onCreateSession();}}>{uiText('新建会话')}</button></footer>}
  </section></div>}
 </section>;
}
