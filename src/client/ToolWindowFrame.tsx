import {uiText} from './language';
import {BackButton} from './BackButton';
import {useCallback,useLayoutEffect,useRef,useState,type ReactNode} from 'react';
import {useToolWindows} from './ToolWindows';
import {useToolWindowEnvironment} from './tool-window-environment';
import {TOOL_WINDOW_CLOSE,isFilePage,isInlineTool,type ToolWindowEntry} from './tool-window-state';
import {openToolPopout,returnToolPopout,type PopoutPosition} from './tool-window-popout';
import {TOOL_WINDOW_RESET,useToolWindowGeometry} from './use-tool-window-geometry';

/** Detached file pages keep their actions beside the document controls. */
export function DetachedFileActions({entry,onClose,closeLabel}:{entry:ToolWindowEntry;onClose:()=>void;closeLabel:string}) {
 const environment=useToolWindowEnvironment();
 if(environment.document===environment.appWindow.document)return null;
 return <>
  <BackButton onClick={()=>returnToolPopout(entry.id)}>{uiText('返回网页')}</BackButton>
  <button type="button" aria-label={closeLabel} title={closeLabel} onClick={onClose}>×</button>
 </>;
}

export function ToolWindowFrame({entry,title,subtitle,children,onRequestClose,canDetach,closeLabel=uiText('关闭窗口'),ariaLabel=title}:{entry:ToolWindowEntry;title:string;subtitle?:string;children:ReactNode;onRequestClose:()=>void;canDetach:boolean;closeLabel?:string;ariaLabel?:string}) {
 const store=useToolWindows(),environment=useToolWindowEnvironment(),root=useRef<HTMLElement>(null),[notice,setNotice]=useState('');
 const detached=environment.document!==environment.appWindow.document;
 const tabbed=!!entry.documentTab&&!detached;
 const close=useRef(onRequestClose);close.current=onRequestClose;
 useLayoutEffect(()=>{const node=root.current;if(!node)return;const requested=()=>close.current();node.addEventListener(TOOL_WINDOW_CLOSE,requested);return()=>node.removeEventListener(TOOL_WINDOW_CLOSE,requested);},[]);
 useLayoutEffect(()=>{const node=root.current;if(!node)return;node.append(environment.overlayRoot);return()=>environment.overlayRoot.remove();},[environment.overlayRoot]);
 const popout=useCallback((position?:PopoutPosition)=>{
  if(detached){returnToolPopout(entry.id);return;}
  const container=root.current?.closest<HTMLElement>('[data-tool-window-mount]');if(!container)return;
  setNotice('');store.setPlacement(entry.id,'opening');
  openToolPopout({id:entry.id,container,sourceWindow:environment.appWindow,position,onReturn:()=>{store.setPlacement(entry.id,'inline');store.focus(entry.id);},onFailure:value=>{store.setPlacement(entry.id,'inline');setNotice(value);}});
 },[detached,entry.id,environment.appWindow,store]);
 useLayoutEffect(()=>{
  const frame=root.current;
  if(!frame||!tabbed||!canDetach||entry.placement!=='inline')return;
  const detach=(event:Event)=>popout((event as CustomEvent<PopoutPosition>).detail);
  store.setTabDetachable(entry.id,true);
  frame.addEventListener('cloustra-detach-document',detach);
  return ()=>{store.setTabDetachable(entry.id,false);frame.removeEventListener('cloustra-detach-document',detach);};
 },[tabbed,canDetach,entry.id,entry.placement,popout,store]);
 const compact=isInlineTool(entry.request.kind);
 const filePage=isFilePage(entry.request.kind);
 useLayoutEffect(()=>{
  if(detached&&filePage)environment.document.title=title;
 },[detached,filePage,environment.document,title]);
 const magic=entry.request.kind==='magic-space';
 const movable=canDetach&&!detached&&entry.placement==='inline';
 const dragOut=filePage&&movable,edgeDrag=magic&&movable;
 useToolWindowGeometry(entry.id,root,dragOut||edgeDrag?popout:undefined,filePage,!tabbed);
 return <section ref={root} role="dialog" aria-modal="false" aria-label={ariaLabel} aria-description={detached&&filePage?subtitle:undefined} data-tool-window-frame={entry.id} data-tool-kind={entry.request.kind} data-file-page={filePage||undefined} data-compact={compact||undefined} data-maximized={entry.maximized} data-detached={detached} data-document-tab={tabbed||undefined} className="tool-window" onPointerDownCapture={()=>{if(!detached)store.focus(entry.id);}} onKeyDown={event=>{
  const target=event.target as Element;
  if(event.key==='Escape'&&!target.closest('input,textarea,[contenteditable="true"],[data-tool-window-local-dialog]')){event.stopPropagation();event.preventDefault();onRequestClose();}
 }}>
  {!tabbed&&!(filePage&&detached)&&<header className="tool-window-header"><div role="button" tabIndex={0} data-tool-window-drag data-drag-to-open={dragOut||edgeDrag||undefined} aria-label={uiText('移动窗口')} className="tool-window-title" title={dragOut?uiText('拖动标题栏以独立打开'):edgeDrag?uiText('拖到窗口边缘松开，可独立打开 M 空间'):title} aria-keyshortcuts={dragOut?'Enter Space':undefined} onKeyDown={event=>{
   if(dragOut&&!event.repeat&&(event.key==='Enter'||event.key===' ')){event.preventDefault();popout();}
  }}><strong>{title}</strong>{subtitle&&<small>{subtitle}</small>}</div><div className="tool-window-controls">
   {!detached&&!compact&&!filePage&&<button type="button" aria-label={entry.maximized?uiText('还原窗口'):uiText('最大化窗口')} title={entry.maximized?uiText('还原'):uiText('最大化')} onClick={()=>{if(entry.rect)store.setGeometry(entry.id,entry.rect,!entry.maximized);}}>{entry.maximized?'❐':'□'}</button>}
   {!detached&&!filePage&&<button type="button" aria-label={uiText('恢复默认布局')} title={uiText('恢复默认布局')} onClick={()=>root.current?.dispatchEvent(new Event(TOOL_WINDOW_RESET))}>↺</button>}
   {((!compact&&!filePage)||(magic&&detached))&&<button type="button" aria-label={detached?uiText('返回网页'):uiText('独立打开')} title={detached?uiText('返回网页'):uiText('独立打开')} disabled={!detached&&(!canDetach||entry.placement==='opening')} onClick={()=>popout()}>{detached?'↙':'↗'}</button>}
   <button type="button" aria-label={closeLabel} title={uiText('关闭')} onClick={onRequestClose}>×</button>
  </div></header>}
  {notice&&<p className="tool-window-notice" role="status">{uiText(notice)}</p>}
  <div className="tool-window-body">{children}</div>
  {!tabbed&&!detached&&!filePage&&!entry.maximized&&['n','ne','e','se','s','sw','w','nw'].map(edge=><span key={edge} role="separator" tabIndex={0} aria-label={uiText('调整窗口 {0}', edge)} aria-orientation={edge==='e'||edge==='w'?'vertical':'horizontal'} data-tool-window-resize={edge} className={`tool-window-edge edge-${edge}`}/>)}
 </section>;
}
