import {uiText} from '../language';
import type {HistorySearchTarget} from '../../shared/history-search';
import {useSharedWorkspaceDirectory} from '../workspace-directory-client';
import {CopilotEntry} from '../copilot/CopilotEntry';
import {officeSessionUrl} from './office-session';
import {OFFICE_ZOOM,installOfficeZoom} from './office-zoom';
import {installOfficeDirectoryGesture} from './office-directory-gesture';
import {installOfficeContentScroll} from './office-scroll';
import {OFFICE_NAVIGATION,officeNavigationEvents} from './office-navigation';
import {setAppSurfaceActive} from '../app-surface-visibility';
import {useEffect,useState} from 'react';
import {ApplicationWorkspace} from '../ApplicationWorkspace';
import {errorText} from '../api';
import {useService} from '../hooks';
import {useMobileAccess} from '../MobileAccess';
import {DirectConnection,useDirectConnection} from '../DirectConnection';
import {HostReadinessProvider} from '../host-readiness';
import {ToolWindowsProvider,ToolWindowsHost} from '../ToolWindows';
import {renderToolWindow} from '../ToolWindowContents';
import {OFFICE_SEARCH_TARGET,OFFICE_SEARCH_CONSUMED,validHistorySearchTarget,OFFICE_OPEN,OFFICE_IMPORT,OFFICE_ACTIVE,OFFICE_FOCUS,OFFICE_READY,officeSessionId} from './office-session';
import './office-session.css';

/** A separate document keeps UW portals, keyboard handlers isolated while the original Session data and drafts are shared. */
export function OfficeSessionPage(){
 const id=officeSessionId(window.location.search),service=useService(),access=useMobileAccess(),direct=useDirectConnection();
 const [searchTarget,setSearchTarget]=useState<HistorySearchTarget|null>(null);
 const [copilotOpen,setCopilotOpen]=useState(false);
 const [opened,setOpened]=useState(window.parent===window);
 const [fitted,setFitted]=useState(false),[active,setActive]=useState(window.parent===window);
 useEffect(()=>{if(active)setOpened(true);},[active]);
 useEffect(()=>{if(id&&active)return installOfficeContentScroll(id,fitted);},[id,active,fitted]);
 useEffect(()=>{if(id&&active&&fitted)return installOfficeDirectoryGesture(id);},[id,active,fitted]);
 useEffect(()=>{if(id&&active&&window.parent!==window)return installOfficeZoom(window,(factor,x,y)=>window.parent.postMessage({type:OFFICE_ZOOM,sessionId:id,factor,x,y},location.origin));},[id,active]);
 useEffect(()=>{setAppSurfaceActive(active);return()=>setAppSurfaceActive(true);},[active]);
 const ready=!!service.data&&service.authorized&&(direct.state==='ready'||access.mode==='local'||service.online);
 const shared=useSharedWorkspaceDirectory(!!id&&active&&ready);
 const record=shared.directory?.sessions.find(s=>s.id===id)??null;
 const error=shared.error?errorText(shared.error):!shared.loading&&shared.directory&&!record?'此会话已不在当前主机目录中。':'';
 useEffect(()=>{
  if(!id||window.parent===window)return;
  const receive=(event:MessageEvent)=>{if(event.source===window.parent&&event.origin===location.origin&&event.data?.type===OFFICE_SEARCH_TARGET&&event.data.sessionId===id&&validHistorySearchTarget(event.data.target)&&event.data.target.sessionId===id)setSearchTarget(event.data.target);if(event.source===window.parent&&event.origin===window.location.origin&&event.data?.type===OFFICE_ACTIVE&&event.data.sessionId===id&&typeof event.data.active==='boolean'){setActive(event.data.active);if(typeof event.data.fitted==='boolean')setFitted(event.data.fitted);}};
  const focus=()=>window.parent.postMessage({type:OFFICE_FOCUS,sessionId:id},window.location.origin);
  window.addEventListener('message',receive);window.addEventListener('pointerdown',focus,true);window.addEventListener('focus',focus);
  window.parent.postMessage({type:OFFICE_READY,sessionId:id},window.location.origin);
  return()=>{window.removeEventListener('message',receive);window.removeEventListener('pointerdown',focus,true);window.removeEventListener('focus',focus);};
 },[id]);
 useEffect(()=>{if(!id||window.parent===window||!active)return;const forward=(event:Event)=>window.parent.postMessage({type:OFFICE_NAVIGATION,sessionId:id,kind:event.type,detail:(event as CustomEvent).detail},location.origin);for(const event of officeNavigationEvents)window.addEventListener(event,forward);return()=>{for(const event of officeNavigationEvents)window.removeEventListener(event,forward);};},[id,active]);
 const application={id:'codex' as const,name:'项目',description:'原 Session',mode:'local-sessions' as const,installed:true,localHistory:true,connectionNote:''};
 return <section className={`office-session-page${fitted?' is-fitted-conversation':''}`} aria-label={uiText('办公室会话')} data-office-active={active}>
  {window.parent===window&&<CopilotEntry open={copilotOpen} onOpenChange={setCopilotOpen} sessionId={id??undefined} onOpenSession={target=>{if(target!==id)location.assign(officeSessionUrl(location.href,target));}}/>}
  {window.parent===window&&!window.cloustraConsoleRoute&&access.mode==='public'?<details className="office-standalone-connection"><summary>{uiText('连接设置')}</summary><DirectConnection compact ready={!!service.data}/></details>:<DirectConnection compact quiet ready={!!service.data}/>}
  {!id?<p role="alert">{uiText('会话编号无效，请从办公室重新添加。')}</p>:error?<div className="office-session-notice" role="alert"><p>{uiText(error)}</p><button onClick={()=>shared.reader.refresh()}>{uiText('重新读取')}</button></div>:!record||!opened?<p role="status" aria-label={ready?uiText('正在打开原会话…'):uiText('正在连接主机…')} className="office-session-notice office-session-loading"><span className="office-loading-spinner" aria-hidden="true"/><span className="office-loading-text">{ready?uiText('正在打开原会话…'):uiText('正在连接主机…')}</span></p>:<ToolWindowsProvider><HostReadinessProvider writesReady={ready} active={active}><ApplicationWorkspace historyTarget={searchTarget?.nativeThreadId===record.nativeThreadId?searchTarget:undefined} onHistoryTargetConsumed={requestId=>window.parent.postMessage({type:OFFICE_SEARCH_CONSUMED,sessionId:id,requestId},location.origin)} onOpenThread={window.parent===window?undefined:threadId=>window.parent.postMessage({type:OFFICE_OPEN,sessionId:id,threadId},location.origin)} sessionOnly app="codex" application={application} workspaceMode embeddedSession={record} active={active} ready={ready} onImportContext={text=>window.parent.postMessage({type:OFFICE_IMPORT,sessionId:id,text},location.origin)}/><ToolWindowsHost ready={ready&&active} renderWindow={entry=>renderToolWindow(entry,ready&&active)}/></HostReadinessProvider></ToolWindowsProvider>}
 </section>;
}
