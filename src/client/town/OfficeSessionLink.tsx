import {canArchiveSession,SessionArchiveAction} from '../SessionArchive';
import {agentNotice,uiText} from '../language';
import {sessionDriver} from '../session-drivers';
import {useAgentReadiness} from '../host-readiness';
import {errorText,isLocalContentAccess} from '../api';
import type {AppWorkspaceSession} from '../../shared/agent-workspace';
import {useEffect,useLayoutEffect,useRef,useState,type ButtonHTMLAttributes,type HTMLAttributes,type KeyboardEvent,type MouseEvent,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {createFileCardGesture} from '../magic-space-gestures';
import '../codex-session-menu.css';

interface Props {
 session?:AppWorkspaceSession;
 online?:boolean;
 title:string;
 current:boolean;
 description?:string;
 href?:string;
 className?:string;
 children:ReactNode;
 onSelect:()=>void;
 tab?:boolean;
 onRename?:()=>void;
 onRemove?:()=>void;
 onOpenProject?:()=>void;
}

export function useOfficeSessionMenu({session,online=true,title,onRename,onRemove,onOpenProject}:Pick<Props,'online'|'session'|'title'|'onRename'|'onRemove'|'onOpenProject'>){
 const [at,setAt]=useState<{x:number;y:number}|null>(null);
 const menu=useRef<HTMLDivElement>(null);
 const trigger=useRef<HTMLElement|null>(null);
 const [gesture]=useState(()=>createFileCardGesture((x,y)=>setAt({x,y})));
 const driver=online&&session?.desktopLinked&&!session.archived&&isLocalContentAccess()?sessionDriver(session):undefined;
 const managed=driver?.transport==='workspace'?driver:undefined;
 // A linked transcript may be read-only. Reuse the host snapshot without
 // starting a connection check for every entry in the sidebar.
 const {connection}=useAgentReadiness(managed,false);
 const desktop=connection?.desktop==='shared'&&connection.state==='ready'?managed?.desktop:undefined;
 const enabled=!!(onRename||onRemove||desktop||canArchiveSession(session));
 const [opening,setOpening]=useState(false),[failure,setFailure]=useState<{at:typeof at;message:string}>();
 useEffect(()=>{setAt(null);},[session?.id]);
 const openDesktop=async()=>{
  if(!desktop||!session||opening||!isLocalContentAccess())return;
  setOpening(true);setFailure(undefined);
  try{
   await desktop.openSession(session.id);
   setAt(current=>current===at?null:current);
  }catch(reason){setFailure({at,message:errorText(reason)});}
  finally{setOpening(false);}
 };
 useEffect(()=>{
  if(!enabled)setAt(null);
  return ()=>gesture.cancel();
 },[enabled,gesture]);

 useLayoutEffect(()=>{
  const panel=menu.current;
  if(!at||!panel)return;
  const place=()=>{
   const view=window.visualViewport;
   const left=view?.offsetLeft??0,top=view?.offsetTop??0;
   panel.style.left=Math.max(left+8,Math.min(at.x+4,left+(view?.width??innerWidth)-panel.offsetWidth-8))+'px';
   panel.style.top=Math.max(top+8,Math.min(at.y+4,top+(view?.height??innerHeight)-panel.offsetHeight-8))+'px';
  };
  place();
  const resize=new ResizeObserver(place);
  resize.observe(panel);
  (panel.querySelector<HTMLButtonElement>('button:not(:disabled)')??panel).focus({preventScroll:true});
  const close=()=>setAt(null);
  const outside=(event:Event)=>{if(!panel.contains(event.target as Node))close();};
  document.addEventListener('pointerdown',outside,true);
  // A touch release can focus the original link before delivering its synthetic click.
  const focusOutside=(event:FocusEvent)=>{if(event.target!==trigger.current)outside(event);};
  document.addEventListener('focusin',focusOutside);
  window.addEventListener('blur',close);
  window.addEventListener('resize',close);
  window.addEventListener('scroll',close,true);
  return ()=>{
   resize.disconnect();
   document.removeEventListener('pointerdown',outside,true);
   document.removeEventListener('focusin',focusOutside);
   window.removeEventListener('blur',close);
   window.removeEventListener('resize',close);
   window.removeEventListener('scroll',close,true);
  };
 },[at]);

 const actions:HTMLAttributes<HTMLElement>=enabled?{
   title:uiText('右击或长按查看会话操作'),'aria-haspopup':'menu' as const,'aria-expanded':!!at,
   onContextMenu:event=>{event.preventDefault();trigger.current=event.currentTarget;gesture.context(event.clientX,event.clientY);},
   onPointerDown:event=>{
    if(event.button!==0)return;
    trigger.current=event.currentTarget;
    if(event.pointerType==='mouse')gesture.consumeClick();
    else gesture.start(event.pointerId,event.clientX,event.clientY);
   },
   onPointerMove:event=>gesture.move(event.pointerId,event.clientX,event.clientY),
   onPointerUp:()=>gesture.end(),onPointerCancel:()=>gesture.cancel(),
   onKeyDown:event=>{
    if(event.key==='Enter'||event.key===' ')gesture.consumeClick();
    if(event.key!=='ContextMenu'&&!(event.shiftKey&&event.key==='F10'))return;
    event.preventDefault();trigger.current=event.currentTarget;
    const rect=event.currentTarget.getBoundingClientRect();gesture.context(rect.left,rect.bottom);
   }
 }:{};
 const menuKey=(event:KeyboardEvent<HTMLDivElement>)=>{
  if(event.key==='Escape'){
   event.preventDefault();event.stopPropagation();setAt(null);trigger.current?.focus({preventScroll:true});return;
  }
  if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  const items=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
  const index=items.indexOf(document.activeElement as HTMLButtonElement);
  const next=event.key==='Home'?0:event.key==='End'?items.length-1:(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;
  event.preventDefault();items[next]?.focus();
 };
 const popup=enabled&&at&&createPortal(<div ref={menu} tabIndex={-1} className="codex-session-menu" role="menu" aria-label={title+uiText('的操作')} onKeyDown={menuKey}>
   {onRename&&<button type="button" role="menuitem" onClick={()=>{setAt(null);onRename();}}>{uiText('重命名')}</button>}
   {desktop&&driver&&<button type="button" role="menuitem" disabled={opening} onClick={()=>void openDesktop()}>
    {opening?uiText('正在打开…'):uiText('在 {0} 中打开',driver.name)}
   </button>}
   {failure?.at===at&&<p role="alert">{agentNotice(failure.message)}</p>}
   {onOpenProject&&<button type="button" role="menuitem" onClick={()=>{setAt(null);onOpenProject();}}>{uiText('在项目中打开')}</button>}
   {session&&<SessionArchiveAction key={session.id} session={session} online={online} menu onDone={()=>setAt(current=>current===at?null:current)}/>}
   {onRemove&&<button type="button" role="menuitem" onClick={()=>{setAt(null);onRemove();}}>{uiText('移出办公室')}</button>}
  </div>,trigger.current?.closest('[role="dialog"]')??document.body);
 const consumeClick=()=>{
  if(!gesture.consumeClick())return false;
  menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({preventScroll:true});return true;
 };
 return {actions,popup,consumeClick};
}

// Feed rows keep their own accessible name, status and scroll anchor.
export function SessionListButton({session,online,onRename,onClick,...props}:ButtonHTMLAttributes<HTMLButtonElement>&{session:AppWorkspaceSession;online:boolean;onRename?:()=>void}){
 const {actions,popup,consumeClick}=useOfficeSessionMenu({session,online,onRename,title:session.title});
 return <><button {...props} {...actions} type="button" onClick={event=>{
  if(consumeClick()){event.preventDefault();return;}
  onClick?.(event);
 }}/>{popup}</>;
}

export function OfficeSessionLink(props:Props){
 const {title,current,description,href,className,children,onSelect,tab}=props;
 const {actions,popup,consumeClick}=useOfficeSessionMenu(props);
 const choose=(event:MouseEvent<HTMLElement>)=>{
  if(consumeClick()){event.preventDefault();return;}
  if(href&&(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey))return;
  event.preventDefault();onSelect();
 };
 const rowProps:HTMLAttributes<HTMLElement>={
  ...actions,className,'aria-description':description,onClick:choose,
  ...(tab?{role:'tab','aria-selected':current}:{'aria-label':uiText('查看 {0}',title),'aria-current':current?'page' as const:undefined})
 };
 return <>{href?<a {...rowProps} href={href}>{children}</a>:<button {...rowProps} type="button">{children}</button>}{popup}</>;
}
