import {stableWorkspace} from '../workspace-release';
import {uiText} from '../language';
import {readWorkspaceSelection,sessionInProject} from '../app-workspace-client';
import {useEffect,useMemo,useState,type ReactNode} from 'react';
import type {AppWorkspaceDirectory,AppWorkspaceSession,StoredWorkspaceProject} from '../../shared/agent-workspace';
import {emptyTownLayout,type TownLayout} from '../../shared/town-layout';
import {OfficeBoard} from './OfficeBoard';
import {apiPost,errorText} from '../api';
import {rememberSharedWorkspaceDirectory} from '../workspace-session-cache';

/** Rooms use the same original Session documents without changing the Office's saved mappings. */
export function RoomConversations({project,directory,active,ready,requestedSession,onCreate,onBack,onTown,onOffice,onFiles,onDesk,onSession,onProjects,onImportContext,onOpenThread,sessionImport}:{sessionImport?:ReactNode;project:StoredWorkspaceProject;directory:AppWorkspaceDirectory|null;active:boolean;ready:boolean;requestedSession?:string;onCreate:()=>void;onBack:()=>void;onTown:()=>void;onOffice?:()=>void;onFiles?:()=>void;onDesk:(id:string)=>void;onSession:(session:AppWorkspaceSession)=>void;onProjects:()=>void;onImportContext?:(text:string)=>void;onOpenThread?:(id:string)=>void}){
 const [order,setOrder]=useState<string[]>([]);
 const [created,setCreated]=useState<AppWorkspaceSession|null>(null),[error,setError]=useState(''),[attempt,setAttempt]=useState(0);
 const main=stableWorkspace?null:directory?.sessions.find(s=>s.projectId===project.id&&s.agent==='deepseek')??(created?.projectId===project.id?created:null);
 useEffect(()=>{if(stableWorkspace||!active||!ready||!directory?.capabilities?.roomCoordinator||main)return;const abort=new AbortController();setError('');void apiPost<AppWorkspaceSession>(`/api/workspace/projects/${project.id}/main`,{},undefined,abort.signal).then(session=>{if(!abort.signal.aborted)setCreated(session);}).catch(cause=>{if(!abort.signal.aborted)setError(errorText(cause));});return()=>abort.abort();},[active,ready,directory?.capabilities?.roomCoordinator,project.id,main?.id,attempt]);
 const all=directory&&main&&!directory.sessions.some(s=>s.id===main.id)?{...directory,sessions:[...directory.sessions,main]}:directory;
 useEffect(()=>{if(all)rememberSharedWorkspaceDirectory(all);},[directory,main]);
 const sessions=(all?.sessions??[]).filter(s=>sessionInProject(s,project.id)).sort((a,b)=>Number(b.archived)-Number(a.archived)||a.updatedAt.localeCompare(b.updatedAt));
 const ids=new Set(sessions.map(s=>s.id));
 const windows=[...order.filter(id=>ids.has(id)),...sessions.filter(s=>!order.includes(s.id)).map(s=>s.id)];
 const lastProjectSession=useMemo(()=>active?readWorkspaceSelection()?.id:undefined,[active,project.id]);
 const resume=lastProjectSession&&sessions.some(s=>s.id===lastProjectSession&&!s.archived)?lastProjectSession:undefined;
 const layout:TownLayout={...emptyTownLayout(),windows};
 const change=(update:(current:TownLayout)=>TownLayout)=>setOrder(update(layout).windows);
 return <>{error&&<p role="alert">{uiText('主会话暂未准备好：')}{uiText(error)}<button onClick={()=>setAttempt(n=>n+1)}>{uiText('重试')}</button></p>}<OfficeBoard directory={all?{...all,sessions}:null} layout={layout} onChange={change} active={active} connectionReady={ready} picker={false} onPickerChange={()=>{}} requestedSession={requestedSession||resume||main?.id}
  room={{name:project.name,ready,sessionImport,onCreate,onBack,onFiles,onDesk}} onTown={onTown} onOffice={onOffice} onSession={onSession} onProjects={onProjects} onImportContext={onImportContext} onOpenThread={onOpenThread}/></>;
}
