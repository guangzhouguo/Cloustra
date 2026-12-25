import {uiText} from './language';
import {useEffect,useLayoutEffect} from 'react';
import {isOfficeWorkspace} from '../shared/office-workspace';
import {subscribeOfficeDocuments} from './office-document-sync';
import {createPortal} from 'react-dom';
import {isSessionFile,type ToolWindowEntry,type ToolWindowStore} from './tool-window-state';
import {detachDocumentTab,requestDocumentTabClose,useDesktopDocumentTabs} from './desktop-document-tabs';

export function DocumentTabs({entries,store,dock:headerDock}:{dock?:HTMLDivElement|null;entries:readonly ToolWindowEntry[];store:ToolWindowStore}){
 const dock=headerDock??(typeof document!=='undefined'&&entries.some(entry=>entry.documentTab)?document.getElementById('workbench-document-tabs'):null);
 const tabs=entries.filter(entry=>entry.documentTab&&entry.placement!=='detached'),active=tabs.find(entry=>entry.documentTab?.active);
 const activeId=active?.id;
 const native=useDesktopDocumentTabs(store,!!headerDock);
 useLayoutEffect(()=>{
  if(activeId)headerDock?.querySelector('.document-tab[data-active=true]')?.scrollIntoView({block:'nearest',inline:'nearest'});
 },[activeId,headerDock]);
 const followsOffice=entries.some(({request})=>request.kind==='document'&&isOfficeWorkspace(request.owner.threadId));
 useEffect(()=>{if(followsOffice)return subscribeOfficeDocuments();},[followsOffice]);
 useLayoutEffect(()=>{
  const workspace=document.querySelector<HTMLElement>('.workbench-views')??document.querySelector<HTMLElement>('.workspace-shell');if(!workspace)return;
  const previous=workspace.inert;workspace.inert=!!activeId;return()=>{workspace.inert=previous;};
 },[activeId]);
 if(!tabs.length||native&&!headerDock&&(active||!dock))return null;
 return createPortal(<nav className={'document-tab-strip'+(dock?' is-docked':'')} role="tablist" aria-label={uiText('工作区与文档')} onKeyDown={event=>{
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)||(event.target as Element).getAttribute('role')!=='tab')return;
  const buttons=[...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')],index=buttons.indexOf(event.target as HTMLButtonElement);
  const next=event.key==='Home'?0:event.key==='End'?buttons.length-1:(index+(event.key==='ArrowRight'?1:-1)+buttons.length)%buttons.length;
  event.preventDefault();buttons[next]?.click();buttons[next]?.focus();
 }}>
  <button type="button" role="tab" aria-selected={!active} tabIndex={active?-1:0} onClick={()=>active&&isSessionFile(active)?store.returnToSession(active.id):store.selectDocumentTab(null)}>{isSessionFile(active)?uiText('‹ 返回会话'):uiText('工作区')}</button>
  {tabs.map(entry=><div className="document-tab" role="presentation" key={entry.id} data-active={entry.id===activeId}>
   <button type="button" role="tab" aria-selected={entry.id===activeId} tabIndex={entry.id===activeId?0:-1} title={`${entry.documentTab!.title} · ${isOfficeWorkspace(entry.request.owner.threadId)?uiText('文档空间'):entry.request.owner.sessionTitle}${entry.tabDetachable?uiText(' · 拖动文件名可移出窗口'):''}`} onClick={()=>store.focus(entry.id)}
    onPointerDown={event=>{
     if(!entry.tabDetachable||event.button!==0||event.pointerType!=='mouse')return;
     const button=event.currentTarget,startX=event.clientX,startY=event.clientY;
     button.setPointerCapture(event.pointerId);
     const finish=()=>{button.removeEventListener('pointerup',drop);button.removeEventListener('lostpointercapture',finish);};
     const drop=(next:PointerEvent)=>{
      if(Math.hypot(next.clientX-startX,next.clientY-startY)<8)return;
      finish();button.addEventListener('click',click=>click.stopPropagation(),{once:true});detachDocumentTab(entry.id,{left:next.screenX-60,top:next.screenY-16});
     };
     button.addEventListener('pointerup',drop);button.addEventListener('lostpointercapture',finish);
    }} data-detachable={entry.tabDetachable||undefined}>
    <span>{entry.documentTab!.title}</span>{entry.documentTab!.dirty&&<span className="document-tab-dirty" aria-label={uiText('有未保存修改')}>●</span>}
   </button>
   <button type="button" className="document-tab-close" aria-label={uiText('关闭 {0}', entry.documentTab!.title)} title={uiText('关闭文档')} onClick={()=>requestDocumentTabClose(store,entry.id)}>×</button>
  </div>)}
 </nav>,dock??document.body);
}
