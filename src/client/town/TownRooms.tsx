import {sessionInProject,sessionProjectIds} from '../app-workspace-client';
import {sessionFileId} from '../../shared/agent-workspace';
import {uiText} from '../language';
import type {TownBuildingKind} from '../../shared/town-buildings';
import {RoomConversations} from './RoomConversations';
import {TownRoomMap} from './TownRoomMap';
import {useRoomManagement} from './useRoomManagement';
import {OfficeRoomDirectory} from './OfficeRoomDirectory';
import {resetRoomPositions,type RoomAnchors,type RoomLayout} from '../../shared/town-room-layout';
import {lazy,Suspense,useRef,useState,type ReactNode} from 'react';
import type {AppWorkspaceDirectory,AppWorkspaceSession,StoredWorkspaceProject} from '../../shared/agent-workspace';
import {townProjects,type BuildingId,type TownLayout} from './town-state';
const FileManager=lazy(()=>import('../FileManager').then(module=>({default:module.FileManagerPanel})));
export function TownRooms({building,kind='office',directory,layout,roomLayout,roomAnchors,roomsEditable,onRoomLayout,projectId,ready,loading,onProject,onCreate,onSession,onDesk,onProjects,active,requestedSession,onTown,onOffice,onImportContext,onOpenThread,sessionImport,buildingName,onManage,tools,backLabel,onRefresh}:{onRefresh?:()=>void;onManage?:()=>void;buildingName?:string;tools?:ReactNode;backLabel?:string;sessionImport?:ReactNode;active:boolean;requestedSession?:string;onTown:()=>void;onOffice?:()=>void;onImportContext?:(text:string)=>void;onOpenThread?:(id:string)=>void;building:BuildingId;kind?:TownBuildingKind;directory:AppWorkspaceDirectory|null;layout:TownLayout;roomLayout:RoomLayout;roomAnchors:RoomAnchors;roomsEditable:string[];onRoomLayout:(update:(layout:RoomLayout)=>RoomLayout)=>void;projectId:string;ready:boolean;loading:boolean;onProject:(id:string)=>void;onCreate:(project?:StoredWorkspaceProject)=>void;onSession:(session:AppWorkspaceSession)=>void;onDesk:(id:string)=>void;onProjects:()=>void}){
 const [search,setSearch]=useState(''),[filesSession,setFilesSession]=useState(''),[showFiles,setShowFiles]=useState(false);
 const officeScroll=useRef({beforeSearch:0,returnTo:0});
 const projects=townProjects(directory,layout,building).filter(p=>!p.systemGroup),project=projects.find(p=>p.id===projectId);
 const {manageButton,feedback,dialog}=useRoomManagement(directory,layout,building,active&&!project,ready,onRefresh);
 const sessions=(directory?.sessions??[]).filter(s=>sessionInProject(s,project?.id)),live=sessions.filter(s=>!s.archived),fileChoices=live.filter(s=>!!sessionFileId(s)),fileOwner=fileChoices.find(s=>s.id===filesSession)??fileChoices[0];
 if(project)return <section className="town-project-detail town-room-detail" aria-label={uiText('主题房间 {0}', project.name)}>
  <RoomConversations key={project.id} project={project} directory={directory} active={active&&!showFiles} ready={ready} requestedSession={requestedSession} sessionImport={sessionImport} onCreate={()=>onCreate(project)} onBack={()=>onProject('')} onTown={onTown} onOffice={onOffice} onFiles={fileOwner?()=>setShowFiles(true):undefined} onDesk={onDesk} onSession={onSession} onProjects={onProjects} onImportContext={onImportContext} onOpenThread={onOpenThread}/>
  {showFiles&&fileOwner&&<div className="town-dialog-shade"><section role="dialog" aria-modal="true" aria-label={uiText('房间文件')} className="town-room-files" onKeyDown={e=>{if(e.key==='Escape')setShowFiles(false);}}><header><h3>{project.name}{uiText(' · 文件')}</h3><button aria-label={uiText('关闭房间文件')} onClick={()=>setShowFiles(false)}>×</button></header><label className="town-file-owner">{uiText('文件入口')}<select aria-label={uiText('房间文件入口')} value={fileOwner.id} onChange={e=>setFilesSession(e.target.value)}>{fileChoices.map(s=><option key={s.id} value={s.id}>{s.title}</option>)}</select></label><div className="town-file-panel"><Suspense fallback={<p>{uiText('正在打开房间文件…')}</p>}><FileManager key={fileOwner.id} threadId={sessionFileId(fileOwner)!} ready={ready} initialScope="project" sessionTitle={project.name} onBack={()=>setShowFiles(false)} onClose={()=>setShowFiles(false)}/></Suspense></div></section></div>}
 </section>;
 const query=search.trim().toLocaleLowerCase();
 const visible=projects.filter(p=>p.name.toLocaleLowerCase().includes(query));
 const counts=new Map(projects.map(p=>[p.id,0]));
 for(const s of directory?.sessions??[]){
  if(s.archived)continue;
  const rooms=sessionProjectIds(s).filter(id=>counts.has(id));
  for(const id of rooms)counts.set(id,counts.get(id)!+1);
 }
 const openRoom=(id:string)=>{setFilesSession('');setShowFiles(false);onProject(id);};
 const ids=projects.map(p=>p.id);
 if(onManage)return <>{dialog}<OfficeRoomDirectory manageButton={manageButton} feedback={feedback} kind={kind} tools={tools} backLabel={backLabel}
  name={buildingName??''} building={building} projects={projects} counts={counts} ready={ready} loading={loading&&!directory}
  positions={roomLayout} origin={roomAnchors[building]?.y??0} editable={roomsEditable} onChange={onRoomLayout}
  search={search} onSearch={setSearch} scroll={officeScroll.current} onTown={onTown} onOpen={openRoom}
  onManage={onManage} onCreate={()=>onCreate()} onProjects={onProjects} sessionImport={sessionImport}/></>;
 const map=<TownRoomMap manageButton={manageButton} anchors={roomAnchors} editable={roomsEditable} liveIds={ids} projects={visible} positions={roomLayout} building={building} kind={kind} counts={Object.fromEntries(counts)} onOpen={openRoom} onMove={(id,position)=>onRoomLayout(current=>({...current,[id]:position}))} onReset={()=>onRoomLayout(current=>resetRoomPositions(current,ids,building,roomAnchors[building]?.y))}/>;
 return <>
  {dialog}
  <div className="town-project-toolbar"><label><span aria-hidden="true">⌕</span><input aria-label={uiText('搜索主题房间')} placeholder={uiText('搜索这里的主题房间')} value={search} onChange={e=>setSearch(e.target.value)}/></label><button className="town-text-button" onClick={onProjects}>{uiText('全部项目 ↗')}</button></div>
  {feedback}
  {visible.length>0?map:<div className="town-empty"><p>{search?uiText('没有匹配的主题房间。'):loading&&!directory?uiText('正在读取房间…'):uiText('这里还没有主题房间。点击“新建主题房间”，给工作起个名字。')}</p></div>}
 </>;
}
