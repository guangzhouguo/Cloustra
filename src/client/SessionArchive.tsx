import {useMemo,useRef,useState} from 'react';
import type {AppWorkspaceDirectory,AppWorkspaceSession} from '../shared/agent-workspace';
import {apiPost,ApiResponseError,captureAccessCheck,errorText,isPairedRoomAccess} from './api';
import {sharedWorkspaceDirectory} from './workspace-directory-client';
import {readSharedWorkspaceDirectory} from './workspace-session-cache';
import {dispatchSyncEvent} from './sync-events';
import {uiText} from './language';
import {Icon} from './icons';
import './session-archive.css';

export function canArchiveSession(session?:AppWorkspaceSession){
 return !!session&&session.agent!=='deepseek'&&!isPairedRoomAccess();
}

export function archiveReason(session:AppWorkspaceSession,online:boolean,supported:boolean){
 return !canArchiveSession(session)?'暂不可恢复':session.sourceArchived?'请先在 Codex 中恢复原会话。':!online?'连接主机后可操作。':
  !supported?'请更新主机上的云舱以使用会话归档。':'';
}
export function sameArchiveBinding(a:AppWorkspaceSession,b:AppWorkspaceSession){
 return a.id===b.id&&a.projectId===b.projectId&&a.agent===b.agent&&a.nativeThreadId===b.nativeThreadId&&a.executionDriver===b.executionDriver;
}

// A batch and its undo share the same guarded operation as the session menu.
// Recheck each binding immediately before dispatch and refresh the directory once.
export async function changeSessionArchive(sessions:AppWorkspaceSession[],archived:boolean,active=()=>true){
 const check=captureAccessCheck(),reader=sharedWorkspaceDirectory();
 const confirmed:AppWorkspaceSession[]=[];
 let error='';
 try{
  for(const session of sessions){
   if(!active())break;
   check();
   const directory=reader.snapshot.directory;
   const before=directory?.sessions.find(item=>item.id===session.id);
   try{
    if(!before||!sameArchiveBinding(before,session))throw Error('会话绑定已改变，请刷新列表后重试。');
    const reason=archiveReason(before,true,directory?.capabilities?.sessionArchive===true);
    if(reason)throw Error(reason);
    if(before.archived===archived||session.archived!==before.archived)throw Error('归档状态已改变，请刷新列表后重试。');
    const result=await apiPost<AppWorkspaceSession>('/api/workspace/sessions/'+encodeURIComponent(session.id)+'/archive',{archived});
    check();
    if(!result||!sameArchiveBinding(result,session)||result.archived!==archived||result.sourceArchived){
     throw Error('会话操作结果未确认，请刷新列表核对。');
    }
    // A delayed receipt can predate another device's change. Never overwrite
    // a newer title, binding or archive flag with the contents of the receipt.
    const current=reader.snapshot.directory?.sessions.find(item=>item.id===session.id);
    if(current===before){
     const summary=current.summary?{...current.summary,archived}:null;
     if(summary&&archived)summary.capabilities={...summary.capabilities,send:false,interrupt:false};
     reader.acceptCreated({session:{...current,archived,summary}});
    }else if(!current||!sameArchiveBinding(current,session)||current.archived!==archived||current.sourceArchived){
     throw Error('归档状态已改变，请刷新列表后重试。');
    }
    confirmed.push(result);
    dispatchSyncEvent({type:'session.changed',app:'codex',threadId:session.nativeThreadId??session.id});
   }catch(cause){
    error ||= cause instanceof ApiResponseError&&[404,501].includes(cause.status)
     ?'请更新主机上的云舱以使用会话归档。':errorText(cause);
    if(!(cause instanceof ApiResponseError)||cause.status!==409)break;
   }
  }
 }catch(cause){error=errorText(cause);}
 if(error||!reader.snapshot.live)reader.refresh();
 return {confirmed,error};
}

type ActionProps={session:AppWorkspaceSession;online:boolean;menu?:boolean;onDone?:()=>void};
export function SessionArchiveAction({session,online,menu,onDone}:ActionProps){
 const lock=useRef(false);
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 if(!canArchiveSession(session))return null;
 const reason=archiveReason(session,online,typeof window!=='undefined'&&readSharedWorkspaceDirectory()?.capabilities?.sessionArchive===true);
 const archived=!session.archived;
 async function change(){
  if(reason||lock.current)return;
  lock.current=true;setBusy(true);setError('');
  try{
   const {error}=await changeSessionArchive([session],archived);
   if(error)setError(error);else onDone?.();
  }catch(cause){setError(errorText(cause));}
  finally{lock.current=false;setBusy(false);}
 }
 const label=busy?'正在保存…':session.agent==='antigravity'?(archived?'仅在云舱归档':'仅在云舱恢复'):archived?'归档会话':'恢复会话';
 return <>
  <button type="button" className={menu?undefined:'button'} role={menu?'menuitem':undefined} disabled={!!reason||busy}
   aria-busy={busy} onClick={()=>void change()}>{uiText(label)}</button>
  {(error||reason)?<p className="archive-feedback" role={error?'alert':'status'}>{uiText(error||reason)}</p>:
   menu&&archived&&<p className="archive-hint">{uiText('记录保留，可从档案馆恢复。')}</p>}
 </>;
}

export function SessionArchiveNotice({session,online}:{session?:AppWorkspaceSession|null;online:boolean}){
 return session?.archived?<div className="session-archive-notice">
  <span>{uiText('会话已归档，仅供查看。')}</span>
  <SessionArchiveAction key={session.id} session={session} online={online}/>
 </div>:null;
}

export function ArchivedSessions({directory,online,onOpen}:{directory:AppWorkspaceDirectory;online:boolean;onOpen:(session:AppWorkspaceSession)=>void}){
 const [query,setQuery]=useState(''),[limit,setLimit]=useState(30);
 const projects=useMemo(()=>new Map(directory.projects.map(p=>[p.id,p.name])),[directory.projects]);
 const term=query.trim().toLocaleLowerCase();
 const sessions=directory.sessions.filter(s=>s.archived&&(!term||[s.title,projects.get(s.projectId)].some(name=>name?.toLocaleLowerCase().includes(term))));
 return <section className="session-archive" aria-label={uiText('已归档会话')}>
  {(term||sessions.length>8)&&<input type="search" value={query} placeholder={uiText('搜索项目与会话')} aria-label={uiText('搜索已归档会话')}
   onChange={e=>{setQuery(e.target.value);setLimit(30);}}/>}
  {sessions.slice(0,limit).map(session=><div key={session.id} className="session-archive-row">
   <button type="button" className="session-archive-open" onClick={()=>onOpen(session)}>
    <Icon name="history" size={18}/><span><strong>{session.title||uiText('未命名会话')}</strong><small>{projects.get(session.projectId)}</small></span>
   </button>
   <SessionArchiveAction session={session} online={online}/>
  </div>)}
  {sessions.length>limit&&<button className="button" onClick={()=>setLimit(limit+30)}>{uiText('显示更多会话')}</button>}
  {!sessions.length&&<p role="status">{term?uiText('没有匹配的项目或会话。'):uiText('暂无已归档会话')}</p>}
 </section>;
}
