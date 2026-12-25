import {workspaceSessionActivity} from './workspace-session-summary';
import {useSessionAttention} from './use-session-attention';
import {SessionStatus} from './SessionStatus';
import {SessionListButton} from './town/OfficeSessionLink';
import {useOfficeListRename} from './town/OfficeListRename';
import {uiText} from './language';
import {useMemo,useState} from 'react';
import {workspaceAgentName,type AppWorkspaceDirectory,type AppWorkspaceSession} from '../shared/agent-workspace';
import {dateTime} from './formatting';
import {Icon} from './icons';
import {readRecentSessions,recentWorkspaceRecords} from './recent-sessions';

const pageSize=30;

export function RecentSessionsPage({directory,ready,error,onRetry,onOpen}:{
 directory:AppWorkspaceDirectory|null; ready:boolean; error:string; onRetry:()=>void; onOpen:(session:AppWorkspaceSession)=>void;
}){
 const rename=useOfficeListRename(directory,ready);
 const [limit,setLimit]=useState(pageSize);
 const attention=useSessionAttention();
 const sessions=useMemo(()=>recentWorkspaceRecords(directory?.sessions??[],readRecentSessions()),[directory?.sessions]);
 const projects=useMemo(()=>new Map(directory?.projects.map(project=>[project.id,project.name])),[directory?.projects]);
 return <main className="recent-sessions-page" aria-labelledby="recent-sessions-title">
  {rename.dialog}
  <h1 id="recent-sessions-title">{uiText('最近会话')}</h1>
  {error?<p role="alert">{uiText(error)} <button className="button" onClick={onRetry}>{uiText('重试')}</button></p>
   :!directory?<p role="status">{ready?uiText('正在读取最近会话…'):uiText('正在连接工作台…')}</p>
   :!directory.sync.available&&directory.sync.note?<p role="status">{directory.sync.note}</p>
   :!sessions.length&&<p role="status">{uiText('暂无最近会话')}</p>}
  {sessions.length>0&&<ul>{sessions.slice(0,limit).map(session=><li key={session.id}>
   <SessionListButton onRename={rename.action(session)} session={session} online={ready} onClick={()=>onOpen(session)}>
    <span className="recent-session-icon"><Icon name="chat" size={20}/></span>
    <span className="recent-session-copy"><strong>{session.title||uiText('未命名会话')}</strong>
     <small>{[projects.get(session.projectId),workspaceAgentName(session.agent)].filter(Boolean).join(' · ')} <SessionStatus state={workspaceSessionActivity(session,attention)}/></small></span>
    <time dateTime={session.updatedAt}>{dateTime(session.updatedAt)}</time>
   </SessionListButton>
  </li>)}</ul>}
  {sessions.length>limit&&<button className="button" onClick={()=>setLimit(limit+pageSize)}>{uiText('显示更多会话')}</button>}
 </main>;
}
