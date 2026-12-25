import {useTownBack} from './useTownBack';
import {sessionInProject} from '../app-workspace-client';
import {sessionFileId} from '../../shared/agent-workspace';
import {uiText,useInterfaceLanguage} from '../language';
import {isSystemBuilding} from '../../shared/town-buildings';
import {Icon} from '../icons';
import {TownFunctionContext} from './TownFunctionContext';
import {TownProjectDirectory} from './TownProjectDirectory';
import {TownProjectNavigation} from './RoomProjectSwitcher';
import {TownSyncNotice} from './TownSyncNotice';
import {openAccountMessages} from '../account-page';
import {errorText} from '../api';
import {useInterfaceTheme,useTownScenery} from '../ThemeToggle';
import {getToken,isLocalContentAccess} from '../api';
import {isPairedRoomAccess} from '../computer-scope';
import {workspaceSessionCache} from '../workspace-session-cache';
import {workspaceSessionDrafts} from '../workspace-session-drafts';
import {TownBuildingEditor} from './TownBuildingEditor';
import {TownApplications} from './TownApplications';
import {WorkspaceImport} from '../WorkspaceImport';
import {COMMUNITY_HALL_ID,isProjectBuilding,projectDestinations,visibleTownBuildings,removeTownBuilding,restoreTownBuilding,resolveWorkspaceBuildings as resolveTownBuildings} from './workspace-buildings';
import {COLLABORATION_BUILDING_ID} from '../../shared/collaboration';
import {CollaborationBuilding} from './CollaborationBuilding';
import {FUEL_BUILDING_ID} from '../../shared/fuel';
import {useFuelEntrance} from './useFuelEntrance';
import {useTownRoomLayout} from './useTownRoomLayout';
import {useTownLayout} from './useTownLayout';
import {lazy,Suspense,useCallback,useContext,useEffect,useLayoutEffect,useRef,useState} from 'react';
import type {AppWorkspaceSession,StoredWorkspaceProject} from '../../shared/agent-workspace';
import {computerStorageKey} from '../computer-scope';
import {MobileApplicationSwitcher} from '../MobileApplicationSwitcher';
import {BUILDINGS,assignTownProject,townProjects,type BuildingId} from './town-state';
import {useTownDirectory} from './town-data';
import {TownMailIndicator,TownPostOffice,type OfficeEntrance} from './TownMailIndicator';
import {TownScene} from './TownScene';
import {TownOverview} from './TownOverview';
import {readTownPosition,rememberTownPosition,type TownPosition,type OfficeReloadView} from '../application-routing';
import {ProjectSessionNavigation} from './office-session-address';
import {OfficeBoard} from './OfficeBoard';
import type {OfficeNotificationRequest} from './office-session';
import {TownRooms} from './TownRooms';
import {TownCreateDialog,type TownCreateTarget} from './TownCreateDialog';
import './town.css';
const ArchiveDirectory=lazy(()=>import('./ArchiveDirectory').then(module=>({default:module.ArchiveDirectory})));
const FileManager=lazy(()=>import('../FileManager').then(module=>({default:module.FileManagerPanel})));
// The host library can still use a connected native Codex thread after archival.
// Room and M Space actions continue to require an active session.
function libraryFileId(session:AppWorkspaceSession){
 return session.archived&&session.agent==='codex'&&session.executionDriver!=='codex-server'
  ?session.nativeThreadId:sessionFileId(session);
}
export type TownNavigationRequest={view:'projects'}|{view:'project-room';projectId:string}|{view:'resume-project';sessionId:string}|{view:'project';notification:OfficeNotificationRequest}|{view:'overview'}|{view:'room';session:AppWorkspaceSession;projectId?:string}|{view:'building';building:BuildingId}|{view:'office';notification?:OfficeNotificationRequest};
export type TownSurface='overview'|'building'|'office'|'projects'|'codex';
type Props={workspaceMenu?:boolean;phoneNavigation?:boolean;onPhoneTitleChange?:(title:string|null)=>void;initialPosition?:TownPosition;address?:OfficeReloadView|null;initialOffice?:OfficeReloadView;collaborationEmbedded?:boolean;onReconnect?:()=>void;active:boolean;ready:boolean;navigation?:TownNavigationRequest;onSurfaceChange?:(surface:TownSurface)=>void;onSession:(session:AppWorkspaceSession,openFiles?:boolean)=>void;onProjects?:()=>void;onImportContext?:(text:string)=>void;onOpenThread?:(id:string)=>void};
export function TownWorkspace(props:Props){const key=computerStorageKey('butler:town-layout:v1');return <TownContent key={key} scope={key} {...props}/>;}
function TownContent({scope,workspaceMenu,phoneNavigation=false,onPhoneTitleChange,initialPosition,address,initialOffice,collaborationEmbedded=false,onReconnect,active,ready,navigation,onSurfaceChange,onSession,onProjects:externalProjects,onImportContext,onOpenThread}:Props&{scope:string}){
 const design=useInterfaceTheme();
 const scenery=useTownScenery();
 const openProject=useContext(ProjectSessionNavigation);
 useInterfaceLanguage();
 const {layout,change,loaded:layoutLoaded,postOfficeSupported,marketPositionSupported,hiddenBuildingsSupported,refresh:refreshLayout}=useTownLayout(scope,active,ready);
 const [creatingBuilding,setCreatingBuilding]=useState(false);
 const [createdBuilding,setCreatedBuilding]=useState<string|null>(null);
 const [entryError,setEntryError]=useState('');
 // Keep custom names and layout writes in the original language.
 const buildings=resolveTownBuildings(layout).map(building=>({
  ...building,
  name:layout.buildings?.[building.id]&&!isSystemBuilding(building.id)?building.name:uiText(building.name),
  description:uiText(building.description),
 }));
 const mapBuildings=visibleTownBuildings(layout,buildings);
 const [restored]=useState(()=>{
  if(collaborationEmbedded||new URLSearchParams(location.search).has('collaboration'))return;
  const position=initialPosition??readTownPosition();
  // The quota picker opens outside the map. Back returns to the building entrance.
  return position?.place===FUEL_BUILDING_ID||position?.place===COMMUNITY_HALL_ID?undefined:position;
 });
 const [place,setPlace]=useState<BuildingId|'town'>(()=>initialOffice?'office':collaborationEmbedded||new URLSearchParams(location.search).has('collaboration')?COLLABORATION_BUILDING_ID:restored?.place??'town');
 const fuel=useFuelEntrance(active&&place==='town');
 const [desk,setDesk]=useState(!!initialOffice||!!restored?.desk),[manage,setManage]=useState(false);
 const assignmentOptions=manage?projectDestinations(layout,buildings):[];
 const [projectId,setProjectId]=useState(restored?.projectId??''),[roomSession,setRoomSession]=useState(restored?.projectId?restored.sessionId??'':'');
 const [filesSession,setFilesSession]=useState(restored?.filesSession??''),[officePicker,setOfficePicker]=useState(false),[create,setCreate]=useState<TownCreateTarget|null>(null);
 const [buildingPanel,setBuildingPanel]=useState<TownPosition['buildingPanel']>(
  restored?.buildingPanel??(restored?.place==='library'&&restored.filesSession?'library-files':undefined)
 );
 const archiveLanding=place==='archive'&&!projectId&&buildingPanel!=='archive-projects';
 const libraryFiles=place==='library'&&!projectId&&buildingPanel==='library-files';
 const [createdOfficeSession,setCreatedOfficeSession]=useState<string>();
 const positionSession=desk||projectId?address?.sessionId??(desk?initialOffice?.sessionId:roomSession)??null:null;
 const officeOverview=desk&&(address?.overview??initialOffice?.overview??false);
 useLayoutEffect(()=>{
  if(active&&!collaborationEmbedded)rememberTownPosition({place,desk,projectId,filesSession,buildingPanel,sessionId:positionSession||null,overview:officeOverview});
 },[active,collaborationEmbedded,place,desk,projectId,filesSession,buildingPanel,positionSession,officeOverview]);
 const access=useContext(TownFunctionContext);
 const localDirectory=useTownDirectory(active&&!access,ready);
 const {directory,error,loading,refresh,accept}=access?.directory??localDirectory;
 const [projectDialogOpen,setProjectDialogOpen]=useState(false);
 const onProjects=externalProjects??(()=>setProjectDialogOpen(true));
 const [dismissedNotification,setDismissedNotification]=useState<number>();
 const notification=navigation?.view==='office'||navigation?.view==='project'?navigation.notification:undefined;
 const officeRequest=notification&&notification.id!==dismissedNotification?notification:undefined;
 const targetId=navigation?.view==='resume-project'?navigation.sessionId:officeRequest?.sessionId;
 const target=targetId?directory?.sessions.find(session=>session.id===targetId)
   ??directory?.sessions.find(session=>session.nativeThreadId===targetId):undefined;
 const projectRoom=(navigation?.view==='project'||navigation?.view==='resume-project')&&target&&directory?.projects.some(p=>p.id===target.projectId&&!p.systemGroup)?target:undefined;
 const requestedRoom=navigation?.view==='room'?navigation.session:projectRoom;
 const locating=!!officeRequest&&!target;
 // Register parent-owned readers before a child frame mounts, without starting a read.
 if(ready&&getToken())workspaceSessionCache();
 workspaceSessionDrafts();
 const roomMapVisible=!desk&&!projectId&&!archiveLanding&&!libraryFiles&&place!=='town'&&place!==FUEL_BUILDING_ID&&buildings.some(b=>b.id===place&&b.kind!=='post-office');
 const roomMap=useTownRoomLayout(scope,active,ready&&layoutLoaded,directory?.projects??[],layout.assignments,layout.buildings,roomMapVisible);
 const main=useRef<HTMLElement>(null);
 useEffect(()=>{if(!createdBuilding)return;const node=main.current?.querySelector(`[data-building-id="${createdBuilding}"]`);if(node){node.scrollIntoView({block:"center",inline:"nearest"});setCreatedBuilding(null);}},[createdBuilding,layout.buildings]);
 const enter=useCallback((id:BuildingId|'town',office=false,panel?:TownPosition['buildingPanel'])=>{
  setEntryError('');
  setPlace(collaborationEmbedded&&id==='town'?COLLABORATION_BUILDING_ID:id);
  setDesk(office);setBuildingPanel(panel);
  setOfficePicker(false);setProjectDialogOpen(false);
  setProjectId('');setRoomSession('');setFilesSession('');
  main.current?.scrollTo({top:0,left:0});
 },[collaborationEmbedded]);
 const mailEntrance=useRef<OfficeEntrance>(null);
 function visitBuilding(id:BuildingId){
  if(mailEntrance.current&&mapBuildings.some(b=>b.id===id&&b.kind==='post-office')){
   mailEntrance.current.activate(()=>enter(id));return;
  }
  if(id===FUEL_BUILDING_ID){void fuel.open();return;}
  if(id!==COMMUNITY_HALL_ID){enter(id);return;}
  setEntryError('');
  void openAccountMessages().catch(error=>setEntryError(errorText(error)));
 }
 useEffect(()=>{
  if(collaborationEmbedded)return;
  const overview=()=>enter('town');
  window.addEventListener('cloustra-open-town',overview);
  return ()=>window.removeEventListener('cloustra-open-town',overview);
 },[collaborationEmbedded,enter]);
 const appliedNavigation=useRef<TownNavigationRequest|null>(null);
 const projectGroups=buildings.filter(item=>place===COLLABORATION_BUILDING_ID||collaborationEmbedded
  ?item.id===COLLABORATION_BUILDING_ID
  :isProjectBuilding(item)
 ).map(item=>({building:item.id,name:item.name,projects:townProjects(directory,layout,item.id).filter(project=>!project.systemGroup)}))
  .filter(group=>group.projects.length>0);
 // A project search result may have no session yet. Apply the same host and
 // building scope as the project directory before resolving its room.
 const searchedProject=navigation?.view==='project-room'&&projectGroups.some(group=>
  group.projects.some(project=>project.id===navigation.projectId&&(!project.collaboration||group.building===COLLABORATION_BUILDING_ID))
 )?navigation.projectId:undefined;
 const roomContext=navigation?.view==='room'?navigation.projectId:
  navigation?.view==='resume-project'&&restored?.sessionId===requestedRoom?.id?restored?.projectId:undefined;
 const roomId=requestedRoom&&sessionInProject(requestedRoom,roomContext)&&directory?.projects.some(p=>p.id===roomContext)
  ?roomContext:requestedRoom?.projectId??searchedProject;
 const sessionId=requestedRoom?.id;
 const requestedPlace=roomId?(collaborationEmbedded?COLLABORATION_BUILDING_ID:layout.assignments[roomId]??'office'):undefined;
 useLayoutEffect(()=>{
  if(!navigation||appliedNavigation.current===navigation)return;
  setManage(false);setCreatingBuilding(false);setCreate(null);
  if(roomId&&requestedPlace&&(sessionId||searchedProject)){enter(requestedPlace);setProjectId(roomId);setRoomSession(sessionId??'');}
  else if(navigation.view==='project-room'||navigation.view==='resume-project'){
   // The selected host owns the session. Wait for its directory without opening a catalog.
   if(!directory&&!error)return;
   enter('office',true);
  }
  else if(navigation.view==='office'||navigation.view==='project')enter('office',true);
  else if(navigation.view==='projects')setProjectDialogOpen(true);
  else if(navigation.view==='building')enter(navigation.building);
  else enter('town');
  if(navigation.view!=='project'||target||!officeRequest)appliedNavigation.current=navigation;
 },[navigation,roomId,requestedPlace,sessionId,searchedProject,!!target,!!officeRequest,!!directory,!!error,enter,collaborationEmbedded]);
 const requestedProject=roomId;
 const assignedBuilding=requestedPlace;
 useLayoutEffect(()=>{
  if(assignedBuilding&&projectId===requestedProject&&!desk)setPlace(assignedBuilding);
 },[assignedBuilding,requestedProject,projectId,desk]);
 const overview=place==='town'&&!desk;
 const surface:TownSurface=projectDialogOpen?'projects':desk?'office':projectId?'codex':overview?'overview':'building';
 useLayoutEffect(()=>{onSurfaceChange?.(surface);},[surface,onSurfaceChange]);
 const selectProject=(id:string)=>{
  setBuildingPanel(!id&&place==='archive'?'archive-projects':undefined);
  setProjectId(id);setRoomSession('');setFilesSession('');
  if(!desk)main.current?.scrollTo({top:0,left:0});
 };
 const sessions=directory?.sessions??[];
 const shellTitle=!!onPhoneTitleChange;
 const building=buildings.find(item=>item.id===place),fileChoices=sessions.filter(s=>!!libraryFileId(s)),fileOwner=fileChoices.find(s=>s.id===filesSession)??fileChoices.find(s=>!s.archived)??fileChoices[0];
 const archiveProjects=place==='archive'&&!projectId&&!archiveLanding;
 const panelTitle=archiveProjects?uiText('馆内项目'):libraryFiles?uiText('本机文件'):building?.name;
 const phoneTitle=active&&surface==='building'?panelTitle:null;
 const closePanel=()=>enter(place);
 useTownBack(main,active&&(archiveProjects||libraryFiles)&&!manage&&!create&&!projectDialogOpen,closePanel);
 useLayoutEffect(()=>{
  onPhoneTitleChange?.(phoneTitle??null);
 },[onPhoneTitleChange,phoneTitle]);
 useLayoutEffect(()=>()=>onPhoneTitleChange?.(null),[onPhoneTitleChange]);
 useEffect(()=>{
  if(active&&layoutLoaded&&place!=='town'&&!building)enter('town');
  else if(active&&layoutLoaded&&directory?.sync.available&&building&&projectId&&!townProjects(directory,layout,building.id).some(p=>p.id===projectId))selectProject('');
 },[active,layoutLoaded,building?.id,place,projectId,directory,layout,enter]);
 const returnBuildingId=collaborationEmbedded?COLLABORATION_BUILDING_ID:'office';
 const returnBuildingName=buildings.find(item=>item.id===returnBuildingId)!.name;
 const switchProject=(id:string)=>{
  setPlace(collaborationEmbedded?COLLABORATION_BUILDING_ID:layout.assignments[id]??'office');
  selectProject(id);
 };
 const officeProjects=directory?.projects.filter(project=>!project.systemGroup&&!project.collaboration)??[];
 const createdSession=(session:AppWorkspaceSession,open:boolean)=>{
  accept({session});refresh();
  if(create?.kind==='office-session'){
   change(current=>current.windows.includes(session.id)?current:{...current,windows:[...current.windows,session.id]});
   if(open&&desk)setCreatedOfficeSession(session.id);
  }else if(open){
   if(create?.kind==='session'&&create.project.id!==session.projectId&&sessionInProject(session,create.project.id)){
    selectProject(create.project.id);setRoomSession(session.id);
   }else if(openProject)openProject(session);
   else{selectProject(session.projectId);setRoomSession(session.id);}
  }
 };
 const createdRoom=(project:StoredWorkspaceProject,where:BuildingId)=>{accept({project});if(isPairedRoomAccess())refreshLayout();else change(current=>assignTownProject(current,project.id,where));setPlace(where);setDesk(false);selectProject(project.id);refresh();};
 const connectionNotice=isLocalContentAccess()?'':!ready?uiText('正在连接主机。'):error?uiText('目录同步暂缓：{0}。已保留上次内容。',uiText(error)):directory?.sync.available===false?uiText('{0} 当前统计为上次状态。',uiText(directory.sync.note||'目录尚未同步。')):'';
 const collaborationRooms=(online:boolean)=><><div className="town-room-actions collaboration-create"><button className="town-primary" disabled={!online} onClick={()=>setCreate(projectId?{kind:'session',project:directory!.projects.find(p=>p.id===projectId)!}:{kind:'room',building:COLLABORATION_BUILDING_ID})}>{projectId?uiText('＋ 新建会话'):uiText('＋ 新建主题房间')}</button></div><TownRooms active={active&&!create} requestedSession={roomSession} onTown={()=>collaborationEmbedded?selectProject(''):enter('town')} onOffice={()=>enter('office',true)} onImportContext={onImportContext} onOpenThread={onOpenThread} building={COLLABORATION_BUILDING_ID} kind={'research'} directory={directory} layout={layout} roomLayout={roomMap.layout} roomAnchors={roomMap.anchors} roomsEditable={online?roomMap.editable:[]} onRoomLayout={roomMap.change} projectId={projectId} ready={online} loading={loading} onProject={selectProject} onCreate={project=>setCreate(project?{kind:'session',project}:{kind:'room',building:COLLABORATION_BUILDING_ID})} onSession={onSession} onDesk={id=>{change(current=>({...current,windows:current.windows.includes(id)?current.windows:[...current.windows,id]}));enter('office',true);}} onProjects={onProjects}/></>;
 const withOverviewTools=(design!=='guo'||shellTitle)&&place==='town'&&!collaborationEmbedded;
 const inPostOffice=building?.kind==='post-office'&&!desk;
 const projectDirectory=building&&isProjectBuilding(building)&&!desk&&!projectId;
 const inlineTownTools=!projectDirectory&&!inPostOffice&&!withOverviewTools&&(!shellTitle||desk);
 const refreshButton=<button className="town-refresh" aria-label={uiText('刷新城镇目录')} disabled={!ready||loading} onClick={refresh}><Icon name="refresh" size={18}/><span>{uiText('刷新')}</span></button>;
 const overviewTools=withOverviewTools&&!workspaceMenu&&<><TownApplications/>{refreshButton}</>;
 return <TownProjectNavigation.Provider value={{id:projectId,groups:projectGroups,choose:switchProject,buildingName:building?.name??returnBuildingName,openBuilding:()=>enter(building?.id??returnBuildingId,false,place==='archive'?'archive-projects':undefined)}}><main ref={main} data-town-scenery={place==='town'&&design!=='guo'?scenery:undefined} data-phone-title={shellTitle||undefined} className={`town-workspace${collaborationEmbedded?' collaboration-embedded':''}${desk?' is-office':building&&projectId?' is-room-conversation':''}`} aria-label={uiText('云舱城镇')} hidden={!active}>
  {!collaborationEmbedded&&<>{!shellTitle&&!phoneNavigation&&<div className="town-mobile-nav"><MobileApplicationSwitcher compact/></div>}
  {inlineTownTools&&<header className="town-topbar"><div className="town-brand"><span className="town-brand-mark" aria-hidden="true">⌂</span><span><strong>{uiText('云舱小镇')}</strong><small>{uiText('一个安放工作与知识的地方')}</small></span></div><nav aria-label={uiText('城镇视图')}><button aria-current={place==='town'?'page':undefined} onClick={()=>enter('town')}>{uiText('城镇总览')}</button><button aria-label={uiText('我的办公室')} aria-current={desk?'page':undefined} onClick={()=>enter('office',true)}>{uiText('我的办公室')}{layout.windows.length>0&&<b>{layout.windows.length}</b>}</button></nav><TownApplications/>{desk&&<button className="town-primary office-add-window" aria-label={uiText('添加任务窗口')} onClick={()=>setOfficePicker(true)}>{uiText('＋ 添加任务窗口')}</button>}{refreshButton}</header>}</>}
  {connectionNotice&&<p className="town-notice" role="status">{uiText(connectionNotice)}</p>}
  {place==='town'&&<>
   {fuel.message&&<p role="alert" className="town-notice">{fuel.message}</p>}
   <TownOverview tools={overviewTools} directory={directory} onSession={onSession} onOffice={withOverviewTools?()=>enter('office',true):undefined}/>
   {access&&design==='guo'&&!shellTitle&&<div className="building-links">
    <button type="button" onClick={()=>setProjectDialogOpen(true)}>{uiText('全部项目')}</button>
    <button type="button" onClick={access.sync}>{uiText('文件同步')}</button>
   </div>}
   {access&&<TownSyncNotice ready={ready&&active} open={access.conflicts}/>}
   {entryError&&<p role="alert" className="town-notice">{uiText(entryError)}</p>}
   <TownMailIndicator enabled={ready&&active&&layoutLoaded&&!collaborationEmbedded&&mapBuildings.some(item=>item.kind==='post-office')}>
   <TownScene management={design!=='guo'&&!mapBuildings.some(b=>b.id==='library')&&!layout.hiddenBuildings?.includes('library')&&
     <button type="button" aria-label={uiText('图书馆与文件')} title={uiText('图书馆与文件')} onClick={()=>enter('library',false,'library-files')}><Icon name="library" size={16}/></button>}
    marketPosition={layout.marketPosition} marketEditable={marketPositionSupported} buildings={mapBuildings}
    removal={{
     localOnly:!hiddenBuildingsSupported,
     removed:(layout.hiddenBuildings??[]).filter(id=>!isSystemBuilding(id)).map(id=>({id,name:buildings.find(b=>b.id===id)?.name??id})),
     remove:id=>change(current=>removeTownBuilding(current,id)),
     restore:id=>change(current=>restoreTownBuilding(current,id)),
    }} editable={layoutLoaded} postOfficeEditable={postOfficeSupported===true} onCreate={()=>setCreatingBuilding(true)}
    onRename={(id,name)=>change(current=>{
     if(isSystemBuilding(id))return current;
     const b=resolveTownBuildings(current).find(building=>building.id===id);
     if(!b||name===b.name)return current;
     return {...current,buildings:{...current.buildings,[id]:{name,kind:b.kind,x:b.x,y:b.y}}};
    })}
    onMove={(id,position)=>change(current=>{if(id==='market')return {...current,marketPosition:position};const b=resolveTownBuildings(current).find(b=>b.id===id);if(!b)return current;return {...current,buildings:{...current.buildings,[id]:{name:b.name,kind:b.kind,...position}}};})} counts={Object.fromEntries(buildings.map(b=>[b.id,b.id===FUEL_BUILDING_ID?1:b.id==='archive'?sessions.filter(s=>s.archived).length:townProjects(directory,layout,b.id).filter(p=>!p.systemGroup).length])) as Record<BuildingId,number>} onEnter={visitBuilding}/>
   </TownMailIndicator>
   {design==='guo'&&!shellTitle&&<div className="town-bottom"><div><span className="town-eyebrow">QUICK ACCESS</span><h2>{uiText('让灵感落到实处')}</h2><p>{uiText('去办公室看看进度，或到图书馆找一份资料。')}</p></div><button onClick={()=>enter('office',true)}><span className="town-shortcut-icon">◫</span><span><strong>{uiText('继续工作')}</strong><small>{layout.windows.length?uiText('{0} 个任务窗口已就位', layout.windows.length):uiText('安排你的多任务办公桌')}</small></span><b>↗</b></button><button onClick={()=>enter('library',false,'library-files')}><span className="town-shortcut-icon purple">▤</span><span><strong>{uiText('查找资料')}</strong><small>{uiText('主机上的文件与参考材料')}</small></span><b>↗</b></button></div>}
  </>}
  {desk&&officeRequest&&locating&&<section className="office-empty" aria-label={uiText('办公室通知')}>
   {ready&&(error||!loading&&directory?.sync.available===true)
    ? <p role="alert">{navigation?.view==='project'
      ? error?uiText('暂时无法读取会话目录。'):uiText('当前设备的项目目录中没有找到这个会话。')
      : error?uiText('暂时无法读取通知对应的会话。'):uiText('当前办公室目录中没有这条通知对应的会话。')}</p>
    : <p role="status">{navigation?.view==='project'?uiText('正在查找会话所属的项目…'):uiText('正在打开通知对应的办公室会话…')}</p>}
   {ready&&<button className="town-secondary" onClick={refresh}>{uiText('重新读取')}</button>}
   <button className="town-secondary" onClick={()=>setDismissedNotification(officeRequest.id)}>{uiText('返回办公室')}</button>
  </section>}
  <div hidden={!desk||locating}><OfficeBoard initialView={initialOffice}
   requestedSession={createdOfficeSession} onCreateSession={officeProjects.length?()=>setCreate({kind:'office-session',projects:officeProjects}):undefined}
   notification={officeRequest&&target&&!projectRoom?{...officeRequest,sessionId:target.id}:undefined}
   connectionNotice={connectionNotice} connectionReady={ready} onTown={()=>enter('town')} onOffice={()=>enter('office',true)}
   picker={officePicker} onPickerChange={setOfficePicker} directory={directory} layout={layout} active={active&&desk&&!locating}
   onChange={change} onSession={onSession} onProjects={onProjects} onImportContext={onImportContext} onOpenThread={onOpenThread}/>
  </div>
  {(inPostOffice||place==='town'&&active&&ready&&layoutLoaded&&!collaborationEmbedded&&mapBuildings.some(item=>item.kind==='post-office'))&&
   <Suspense fallback={inPostOffice&&<div className="town-room-actions">
   <p role="status">{uiText('正在打开邮局…')}</p>
   <button type="button" className="town-secondary" onClick={()=>enter('town')}>{uiText('返回小镇')}</button>
  </div>}>
   <TownPostOffice entrance={mailEntrance} open={inPostOffice} ready={ready&&active} name={inPostOffice?building.name:mapBuildings.find(item=>item.kind==='post-office')?.name} onTown={()=>enter('town')}/>
  </Suspense>}
  {building?.id===COLLABORATION_BUILDING_ID&&!desk&&(collaborationEmbedded?collaborationRooms(ready&&active):<CollaborationBuilding onReconnect={onReconnect} name={building.name} active={active} ready={ready} onTown={()=>enter('town')}>{collaborationRooms}</CollaborationBuilding>)}
  {building&&isProjectBuilding(building)&&!desk&&<section className="town-building-content" aria-label={uiText('{0}内容', building.name)}>
   {archiveLanding?<Suspense fallback={<p role="status">{uiText('正在读取会话…')}</p>}>{directory?
    <ArchiveDirectory title={building.name} directory={directory} online={ready&&active} active={active}
     onTown={()=>enter('town')} onShowProjects={()=>enter('archive',false,'archive-projects')} onSession={onSession}/>
    :<div className="town-section-heading">
     <button type="button" className="town-secondary" onClick={()=>enter('town')}>{uiText('城镇总览')}</button>
     <p role="status">{error?uiText('暂时无法读取会话目录。'):uiText('正在读取会话…')}</p>
     {error&&refreshButton}
    </div>}</Suspense>
   :libraryFiles?<div className="town-library">
    <div className="town-section-heading">
     <button type="button" className="town-secondary" onClick={closePanel}>‹ {building.name}</button>
     {fileOwner&&<label className="town-file-owner">{uiText('文件入口')}
      <select aria-label={uiText('图书馆文件入口')} value={fileOwner.id} onChange={e=>setFilesSession(e.target.value)}>
       {fileChoices.map(s=><option key={s.id} value={s.id}>{s.title}</option>)}
      </select>
     </label>}
    </div>
    {fileOwner?<div className="town-file-panel"><Suspense fallback={<p role="status">{uiText('正在打开文件目录…')}</p>}>
     <FileManager key={`library-${fileOwner.id}`} threadId={libraryFileId(fileOwner)!} ready={ready&&active} initialScope="computer"
      sessionTitle={uiText('图书馆 · 当前主机')} onBack={closePanel} onClose={closePanel}/>
    </Suspense></div>:<p className="town-muted town-room-empty" role="status">
     {error?uiText('暂时无法读取会话目录。'):!directory?uiText('正在读取会话…'):uiText('创建并连接 Session 后，可在这里管理其资料。')}
    </p>}
   </div>:<TownRooms onRefresh={refresh} key={`rooms-${building.id}`} building={building.id} kind={building.kind} buildingName={panelTitle}
    backLabel={archiveProjects?uiText('返回档案馆'):undefined} onTown={archiveProjects?closePanel:()=>enter('town')}
    tools={place==='library'&&<button type="button" onClick={()=>enter('library',false,'library-files')}><Icon name="book" size={16}/>{uiText('本机文件')}</button>}
    onManage={()=>setManage(true)} onOffice={()=>enter('office',true)} onImportContext={onImportContext} onOpenThread={onOpenThread}
    sessionImport={<WorkspaceImport compact={projectDirectory} building={building} directory={directory} online={ready&&active&&layoutLoaded} onChanged={()=>{refresh();refreshLayout();}}/>}
    active={active&&!create} requestedSession={roomSession} directory={directory} layout={layout} roomLayout={roomMap.layout}
    roomAnchors={roomMap.anchors} roomsEditable={roomMap.editable} onRoomLayout={roomMap.change} projectId={projectId} ready={ready&&active}
    loading={loading} onProject={selectProject} onCreate={project=>setCreate(project?{kind:'session',project}:{kind:'room',building:building.id})}
    onSession={onSession} onDesk={id=>{change(current=>({...current,windows:current.windows.includes(id)?current.windows:[...current.windows,id]}));enter('office',true);}} onProjects={onProjects}/>}
  </section>}
  {projectDialogOpen&&<TownProjectDirectory groups={projectGroups} directory={directory} scoped={place===COLLABORATION_BUILDING_ID||collaborationEmbedded} ready={ready} loading={loading} error={error}
   onClose={()=>setProjectDialogOpen(false)} onRefresh={refresh} onProject={id=>{setProjectDialogOpen(false);setDesk(false);switchProject(id);}}
   onSession={(session,id)=>{
    setProjectDialogOpen(false);
    if(id&&id!==session.projectId&&sessionInProject(session,id)){setDesk(false);switchProject(id);setRoomSession(session.id);}
    else onSession(session);
   }}/>}
  {manage&&<div className="town-dialog-shade"><section role="dialog" aria-modal="true" aria-label={uiText('安排建筑项目')} className="town-dialog" onKeyDown={e=>{if(e.key==='Escape')setManage(false);}}><header><h3>{uiText('安排已有项目')}</h3><button aria-label={uiText('关闭建筑整理')} onClick={()=>setManage(false)}>×</button></header><p className="town-muted">{uiText('项目在建筑中显示为主题房间。分类保存到当前主机，文件和会话保留原位。')}</p><div className="town-assignment-list">{directory?.projects.filter(p=>!p.systemGroup).map(p=><label key={p.id}><span>{p.name}</span><select aria-label={uiText('{0} 所属建筑', p.name)} value={layout.assignments[p.id]??'office'} onChange={e=>change(current=>assignTownProject(current,p.id,e.target.value as BuildingId))}>{assignmentOptions.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>)}</div>{!directory?.projects.length&&<p>{uiText('暂无项目，可以先新建主题房间。')}</p>}<footer><button className="town-primary" onClick={()=>setManage(false)}>{uiText('完成整理')}</button></footer></section></div>}
  {creatingBuilding&&<TownBuildingEditor active={active} onClose={()=>setCreatingBuilding(false)} onSave={(name,kind)=>{
   const id=crypto.randomUUID();
   change(current=>{
    const y=Math.min(100000,Math.max(200,current.marketPosition?.y??0,...visibleTownBuildings(current).map(b=>b.y))+240);
    return {...current,buildings:{...current.buildings,[id]:{name,kind,x:550,y}}};
   });
   setCreatedBuilding(id);setCreatingBuilding(false);
  }}/>}
  {create&&<TownCreateDialog target={create} active={active} ready={ready} nativeMini={directory?.capabilities?.nativeMini===true} onClose={()=>setCreate(null)} onRoom={createdRoom} onSession={createdSession} onRefresh={refresh}/>}
 </main></TownProjectNavigation.Provider>;
}
