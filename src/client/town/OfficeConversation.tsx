import {uiText} from '../language';
import {useContext,useEffect,useLayoutEffect,useMemo,useRef,type ComponentProps} from 'react';
import type {AppWorkspaceSession} from '../../shared/agent-workspace';
import type {HistorySearchTarget} from '../../shared/history-search';
import type {ApplicationInfo,SessionDetail} from '../../shared/types';
import {ApplicationWorkspace} from '../ApplicationWorkspace';
import {installOfficeDirectoryGesture} from './office-directory-gesture';
import {OfficeProjectOutlet} from './office-session-address';
import './office-session.css';

const application:ApplicationInfo={
 id:'codex',name:'项目',description:'原 Session',mode:'local-sessions',installed:true,localHistory:true,connectionNote:'',
};

export function OfficeConversation({present,session,active,ready,searchTarget,onSearchConsumed,uwRequest,onCatalog,onFiles,directoryLabel,onImportContext,onOpenThread,onOpenWorker,onViewedSession}:{
 present:boolean;
 session:AppWorkspaceSession;
 active:boolean;
 ready:boolean;
 searchTarget:HistorySearchTarget|null;
 uwRequest?:ComponentProps<typeof ApplicationWorkspace>['uwRequest'];
 onSearchConsumed:(requestId:string)=>void;
 onCatalog:()=>void;onFiles?:()=>void;directoryLabel:string;
 onImportContext?:(text:string)=>void;
 onOpenThread?:(id:string)=>void;
 onOpenWorker?:(record:AppWorkspaceSession)=>void;
 onViewedSession:(detail:SessionDetail)=>void;
}){
 const surface=useRef<HTMLElement>(null);
 const publish=useContext(OfficeProjectOutlet);
 const callbacks=useRef({onSearchConsumed,onViewedSession,onOpenWorker,onOpenThread,onCatalog,onFiles});
 callbacks.current={onSearchConsumed,onViewedSession,onOpenWorker,onOpenThread,onCatalog,onFiles};
 const handlers=useMemo(()=>({
  onHistoryTargetConsumed:(id:string)=>callbacks.current.onSearchConsumed(id),
  onViewedSession:(detail:SessionDetail)=>callbacks.current.onViewedSession(detail),
  onOpenWorker:(record:AppWorkspaceSession)=>callbacks.current.onOpenWorker?.(record),
  onOpenThread:(id:string)=>callbacks.current.onOpenThread?.(id),
 }),[]);
 const historyTarget=searchTarget?.sessionId===session.id?searchTarget:undefined;
 const uwId=uwRequest?.id,uwTab=uwRequest?.tab;
 useLayoutEffect(()=>{
  const host=surface.current;
  if(!publish||!present||!host)return;
  publish({host,session,active,ready,historyTarget,directory:{label:directoryLabel,open:()=>callbacks.current.onCatalog(),files:onFiles?()=>callbacks.current.onFiles?.():undefined},...handlers,uwRequest:uwId!==undefined&&uwTab?{id:uwId,tab:uwTab}:undefined});
  return ()=>publish(current=>current?.host===host?null:current);
 },[publish,present,session,active,ready,historyTarget,handlers,uwId,uwTab,directoryLabel,!!onFiles]);
 useEffect(()=>{
  if(active&&surface.current)return installOfficeDirectoryGesture(session.id,onCatalog,surface.current);
 },[active,session.id,onCatalog]);
 return <section ref={surface} className="office-session-page is-fitted-conversation" aria-label={uiText('办公室会话')} data-office-active={active}>
  {!publish&&<ApplicationWorkspace app="codex" application={application} active={active} ready={ready}
   sessionOnly retainHistory workspaceMode embeddedSession={session} uwRequest={uwRequest}
   historyTarget={searchTarget?.sessionId===session.id?searchTarget:undefined}
   onHistoryTargetConsumed={onSearchConsumed} onViewedSession={onViewedSession}
   onImportContext={text=>onImportContext?.(text)} onOpenThread={onOpenThread} onOpenWorker={onOpenWorker}/>}
 </section>;
}
