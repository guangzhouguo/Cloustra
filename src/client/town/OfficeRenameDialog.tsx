import {uiText} from '../language';
import {type ReactNode,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import type {AppWorkspaceSession} from '../../shared/agent-workspace';
import {apiPost,captureAccessCheck,errorText} from '../api';
import {validateSessionAction} from '../CodexSessionMenu';
import {dispatchSyncEvent} from '../sync-events';
import {beginWorkspaceRename,finishWorkspaceRename} from '../workspace-directory-client';
import {sessionTitleKey} from '../workspace-directory-controller';
import {workspaceSessionCache} from '../workspace-session-cache';
import {SessionTitleMenu} from '../SessionActivityTabs';
import {useOfficeSessionMenu} from './OfficeSessionLink';

export function OfficeTitleMenu({session,online,children}:{session?:AppWorkspaceSession;online:boolean;children:ReactNode}){
 const [target,setTarget]=useState<AppWorkspaceSession|null>(null);
 const {actions,popup}=useOfficeSessionMenu({session,online,title:session?.title??'',onRename:session&&!session.archived?()=>setTarget(session):undefined});
 return <SessionTitleMenu.Provider value={session?{id:session.id,name:session.title,actions}:null}>
  {children}{popup}
  {target&&session?.id===target.id&&<OfficeRenameDialog session={target} online={online} onClose={()=>setTarget(null)}/>}
 </SessionTitleMenu.Provider>;
}

export function OfficeRenameDialog({session,online,onClose}:{session:AppWorkspaceSession;online:boolean;onClose:()=>void}){
 const [name,setName]=useState(session.title),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const input=useRef<HTMLInputElement>(null),lock=useRef(false),attempt=useRef<{title:string;requestId:string}|null>(null);
 const original=session.agent==='antigravity'&&session.desktopLinked?session.antigravityTitle:undefined;
 const title=name.trim(),syncZCode=session.agent==='zcode'&&session.desktopLinked&&title===session.title;
 const disabled=busy||!online||!title||(!syncZCode&&title===session.title)||title.length>200;
 useLayoutEffect(()=>{
  input.current?.focus();input.current?.select();
 },[]);
 const save=async()=>{
  if(lock.current||disabled)return;
  lock.current=true;setBusy(true);setError('');
  const check=captureAccessCheck(),native=session.nativeThreadId,id=native??session.id;
  const pending=beginWorkspaceRename(sessionTitleKey(session),title);
  try{
   if(attempt.current?.title!==title)attempt.current={title,requestId:crypto.randomUUID()};
   const result=await apiPost(native?`/api/apps/codex/sessions/${encodeURIComponent(id)}/rename`:`/api/workspace/sessions/${encodeURIComponent(id)}/rename`,
    native?attempt.current:{title,expectedTitle:session.title},60000);
   check();
   const confirmed=validateSessionAction(id,'rename',result).title!;
   finishWorkspaceRename(pending,confirmed);
   // A newly-created room main may still be absent from the first directory page.
   if(!pending.token)pending.reader.acceptCreated({session:{...session,title:confirmed,summary:session.summary?{...session.summary,title:confirmed}:null}});
   workspaceSessionCache().invalidate(session.id);
   dispatchSyncEvent({type:'session.changed',app:'codex',threadId:id});
   pending.reader.refresh();onClose();
  }catch(reason){
   finishWorkspaceRename(pending);pending.reader.refresh();
   setError(errorText(reason)||'名称未保存，请重试。');
  }finally{lock.current=false;setBusy(false);}
 };
 return createPortal(<div className="codex-session-dialog-backdrop" onClick={e=>{if(!busy&&e.target===e.currentTarget)onClose();}}>
  <div className="codex-session-dialog" role="dialog" aria-modal="true" aria-label={uiText('重命名会话')} onKeyDown={e=>{
   if(e.key==='Escape'&&!e.nativeEvent.isComposing){e.stopPropagation();if(!busy)onClose();}
   if(e.key==='Tab'){
    const fields=e.currentTarget.querySelectorAll<HTMLElement>('input,button:not(:disabled)');
    const first=fields[0],last=fields[fields.length-1];
    if(e.target===(e.shiftKey?first:last)){e.preventDefault();(e.shiftKey?last:first)?.focus();}
   }
  }}>
   <form onSubmit={e=>{e.preventDefault();void save();}}>
    <h3>{uiText('重命名会话')}</h3>
    {session.agent==='antigravity'&&session.desktopLinked&&<p>{uiText('仅更改云舱中的名称。Antigravity 原会话保留原名。')}</p>}
    <label>{uiText('新名称')}<input ref={input} aria-label={uiText('会话新名称')} value={name} maxLength={200} readOnly={busy} onChange={e=>{setName(e.target.value);setError('');}}/></label>
    {original&&original!==session.title&&<button type="button" disabled={busy||title===original}
      onClick={()=>{setName(original);setError('');input.current?.focus();}}>{uiText('使用 Antigravity 原名')}</button>}
    {!online?<p role="status">{uiText('连接主机后可保存名称。')}</p>:error&&<p role="alert">{uiText(error)}</p>}
    <div className="codex-session-dialog-actions">
     <button type="button" disabled={busy} onClick={onClose}>{uiText('取消')}</button>
     <button type="submit" disabled={disabled}>{busy?uiText('正在保存…'):syncZCode?uiText('同步到 ZCode'):uiText('保存名称')}</button>
    </div>
   </form>
  </div>
 </div>,document.body);
}
