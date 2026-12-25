import type {AppWorkspaceSession} from '../shared/agent-workspace';
import {SessionListButton} from './town/OfficeSessionLink';
import {SessionArchiveAction} from './SessionArchive';
import {uiText} from './language';
import {createContext,useContext,useEffect,useRef,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import type {SessionSummary} from '../shared/types';
import type {ForkedSession,SessionActionResult} from '../shared/codex-workspace';
import {apiPost,ApiResponseError,errorText} from './api';
import {validateForkedSession} from './CodexFork';
import {createFileCardGesture} from './magic-space-gestures';
import {dispatchSyncEvent} from './sync-events';
import {beginWorkspaceRename,finishWorkspaceRename} from './workspace-directory-client';
import {SessionUploadIndicator} from './SessionUploadIndicator';
import './codex-session-menu.css';

type Target=Pick<SessionSummary,'id'|'title'>&{workspace?:AppWorkspaceSession;workspaceOnline?:boolean};
const Context=createContext<((thread:Target,x:number,y:number)=>void)|null>(null);
export function CodexSessionRow({thread,selected,onSelect,children,title}:{thread:Target;selected:boolean;onSelect:(id:string)=>void;children:ReactNode;title?:string}){
 const open=useContext(Context),latest=useRef({open,thread});latest.current={open,thread};
 const gesture=useRef<ReturnType<typeof createFileCardGesture>|null>(null);
 if(!gesture.current)gesture.current=createFileCardGesture((x,y)=>latest.current.open?.(latest.current.thread,x,y));
 useEffect(()=>()=>gesture.current?.cancel(),[]);
 if(thread.workspace&&(!open||thread.workspace.archived))return <SessionListButton session={thread.workspace} online={!!thread.workspaceOnline}
  className={`codex-thread-row${selected?' selected':''}`} aria-current={selected?'page':undefined} onClick={()=>onSelect(thread.id)}>{children}<SessionUploadIndicator threadId={thread.id}/></SessionListButton>;
 return <button type="button" className={`codex-thread-row${selected?' selected':''}`} aria-current={selected?'page':undefined} aria-haspopup={open?'menu':undefined} title={uiText('{0}\n点击打开；右键或长按管理会话', title??thread.title)}
  onClick={event=>{if(gesture.current?.consumeClick()){event.preventDefault();return;}onSelect(thread.id);}}
  onPointerDown={event=>{if(open&&event.pointerType!=='mouse'&&event.button===0)gesture.current?.start(event.pointerId,event.clientX,event.clientY);}}
  onPointerMove={event=>gesture.current?.move(event.pointerId,event.clientX,event.clientY)} onPointerUp={()=>gesture.current?.end()} onPointerCancel={()=>gesture.current?.cancel()}
  onContextMenu={event=>{if(open){event.preventDefault();gesture.current?.context(event.clientX,event.clientY);}}}
  onKeyDown={event=>{if(open&&(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10')){event.preventDefault();const r=event.currentTarget.getBoundingClientRect();gesture.current?.context(r.left+12,r.bottom);}}}>{children}<SessionUploadIndicator threadId={thread.id}/></button>;
}
export function validateSessionAction(id:string,action:'rename'|'delete',value:unknown):SessionActionResult{
 const result=value as SessionActionResult;if(!result||result.threadId!==id||result.status!==(action==='rename'?'renamed':'deleted')||action==='rename'&&(typeof result.title!=='string'||!result.title.trim()))throw Error('会话操作结果未确认，请刷新列表核对。');return result;
}
export function CodexSessionMenu({children,online,active,selectedId,onCreated,onRenamed,onDeleted}:{children:ReactNode;online:boolean;active:boolean;selectedId:string|null;onCreated:(value:ForkedSession)=>void;onRenamed:(id:string,title:string)=>void;onDeleted:(id:string)=>void}){
 const [target,setTarget]=useState<(Target&{x:number;y:number})|null>(null),[mode,setMode]=useState<'menu'|'rename'|'delete'>('menu'),[name,setName]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const lock=useRef(false),mounted=useRef(true),attempts=useRef(new Map<string,string>()),panel=useRef<HTMLDivElement>(null),selection=useRef(selectedId);selection.current=selectedId;
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
 useEffect(()=>{if(!active&&!lock.current)setTarget(null);},[active]);
 useEffect(()=>{
  if(!target)return;
  const close=(event:Event)=>{if(!lock.current&&!panel.current?.contains(event.target as Node))setTarget(null);};
  const key=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();if(!lock.current)setTarget(null);}if(mode==='menu'&&['ArrowDown','ArrowUp','Home','End'].includes(event.key)){
   event.preventDefault();const buttons=[...panel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')??[]],index=buttons.indexOf(document.activeElement as HTMLButtonElement);buttons[event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowDown'?1:buttons.length-1))%buttons.length]?.focus({preventScroll:true});
  }};
  document.addEventListener('pointerdown',close);document.addEventListener('keydown',key,true);
  return()=>{document.removeEventListener('pointerdown',close);document.removeEventListener('keydown',key,true);};
 },[target,mode]);
 const open=(thread:Target,x:number,y:number)=>{if(lock.current)return;setTarget({...thread,x,y});setMode('menu');setName(thread.title);setError('');};
 const menuTop=target?Math.max(8,Math.min(target.y,window.innerHeight-240)):8;
 const run=async(action:'rename'|'fork'|'delete')=>{
  if(!target||!online||lock.current||action==='rename'&&!name.trim())return;
  const original=target,selected=selection.current,title=name.trim(),key=JSON.stringify([original.id,action,action==='rename'?title:'']);
  if(!attempts.current.has(key))attempts.current.set(key,crypto.randomUUID());lock.current=true;setBusy(true);setError('');
  const rename=action==='rename'?beginWorkspaceRename(original.id,title):null;
  try{
   const value=await apiPost(`/api/apps/codex/sessions/${encodeURIComponent(original.id)}/${action}`,{requestId:attempts.current.get(key),...(action==='rename'?{title}:action==='delete'?{confirmed:true}:{})},60000);
   if(action==='fork'){const result=validateForkedSession(original.id,value);if(mounted.current&&selection.current===selected)onCreated(result);}
   else{const result=validateSessionAction(original.id,action,value);const acceptedTitle=action==='rename'&&rename?finishWorkspaceRename(rename,result.title!)??result.title!:result.title!;if(mounted.current){if(action==='rename')onRenamed(original.id,acceptedTitle);else onDeleted(original.id);}}
   dispatchSyncEvent({type:action==='delete'?'session.deleted':'session.changed',app:'codex',threadId:original.id});
   attempts.current.delete(key);if(mounted.current)setTarget(null);
  }catch(reason){if(rename)finishWorkspaceRename(rename);if(mounted.current)setError(reason instanceof ApiResponseError&&(reason.status===404||reason.status===501)?'主机尚不支持此会话操作，请更新 云舱及 Codex 后重试。':errorText(reason));}
  finally{lock.current=false;if(mounted.current)setBusy(false);}
 };
 return <Context.Provider value={open}>{children}{target&&active&&createPortal(mode==='menu'?<div ref={panel} className="codex-session-menu" role="menu" aria-label={uiText('{0} 的会话操作', target.title)} style={{left:Math.max(8,Math.min(target.x,window.innerWidth-252)),top:menuTop,maxHeight:`calc(var(--mobile-viewport-height,100dvh) - ${menuTop+8}px)`}}>
  <strong>{target.title}</strong><button type="button" role="menuitem" disabled={!online||busy} onClick={()=>setMode('rename')}>{uiText('重新命名 session')}</button><button type="button" role="menuitem" disabled={!online||busy} onClick={()=>void run('fork')}>{busy?uiText('正在创建…'):uiText('开启子 session')}</button>
  {target.workspace&&<SessionArchiveAction key={target.workspace.id} session={target.workspace} online={!!target.workspaceOnline} menu onDone={()=>setTarget(current=>current===target?null:current)}/>}
  <button type="button" role="menuitem" className="danger" disabled={!online||busy} onClick={()=>setMode('delete')}>{uiText('删除 session…')}</button>{!online&&!target.workspaceOnline&&<p>{uiText('连接主机后可操作')}</p>}{error&&<p role="alert">{uiText(error)}</p>}
 </div>:<div className="codex-session-dialog-backdrop"><div ref={panel} className="codex-session-dialog" role="dialog" aria-modal="true" aria-label={mode==='rename'?uiText('重新命名 session'):uiText('删除 session')}>
  <form onSubmit={event=>{event.preventDefault();void run(mode);}}><h3>{mode==='rename'?uiText('重新命名 session'):uiText('删除 session')}</h3><p className="codex-session-target">{target.title}</p>
  {mode==='rename'?<label>{uiText('新名称')}<input aria-label={uiText('会话新名称')} value={name} maxLength={200} readOnly={busy} onChange={event=>setName(event.target.value)}/></label>:<p>{uiText('确认从 Codex 删除这个会话？此操作无法撤销，对话记录将从主机和手机列表移除。工作目录中的文件不会删除。')}</p>}
  {error&&<p role="alert">{uiText(error)}</p>}<div className="codex-session-dialog-actions"><button type="button" disabled={busy} onClick={()=>setTarget(null)}>{uiText('取消')}</button><button type="submit" className={mode==='delete'?'danger':''} disabled={!online||busy||mode==='rename'&&!name.trim()}>{busy?uiText('正在处理…'):mode==='rename'?uiText('保存名称'):uiText('确认删除此会话')}</button></div></form>
 </div></div>,document.body)}</Context.Provider>;
}
