import {stableWorkspace} from './workspace-release';
import {useZCodeComposer,ZCodeComposerSettings} from './ZCodeComposerSettings';
import {lastAntigravityRequest,useAgentModelChoice} from './agent-model-choice';
import {decodeAntigravityModel} from '../shared/antigravity-models';
import {AntigravityPermissions} from './AntigravityControls';
import {effortLabel} from './codex-setting-labels';
import {ComposerSetting} from './ComposerSetting';
import {sessionDriver} from './session-drivers';
import {useAgentConnection} from './AgentConnection';
import {UwDocumentScope} from './uw-document-client';
import {agentNotice,uiText} from './language';
import {useDraftClipboard} from './DraftClipboard';
import {isNativePreview} from './native-body';
import {canRetryCodexDelivery} from '../shared/codex-sync';
import {createPortal} from 'react-dom';
import {useDirectoryHost} from './WorkspaceNavigation';
import {MspaceDockContext,usePhoneSessionToolbar,WorkspaceToolbarSection} from './WorkspaceToolbar';
import {useVisibleReply} from './use-visible-reply';
import {SessionArchiveNotice} from './SessionArchive';
import {OfficeTitleMenu} from './town/OfficeRenameDialog';
import {TownFunctionContext} from './town/TownFunctionContext';
import {SessionActivityContext,SessionTitle} from './SessionActivityTabs';
import {CodexVoiceChat} from './CodexVoiceChat';
import {SessionDeliveryFeedback} from './SessionDeliveryFeedback';
import {isManagedSessionAgent} from '../shared/agent-workspace';
import {ComposerDeliveryHistory} from './ComposerDeliveryHistory';
import {SessionSettingsControls,useCodexSettingsState} from './CodexSessionSettings';
import {useChenSessionTools,useInterfaceTheme} from './ThemeToggle';
import {SessionUploadIndicator} from './SessionUploadIndicator';
import {CodexServerWorkspace} from './agent-workbench/CodexServerWorkspace';
import {HistorySearchView} from './HistorySearchView';
import type {HistorySearchTarget} from '../shared/history-search';
import {projectHistoryCache,readSharedWorkspaceDirectory,workspaceSessionCache} from './workspace-session-cache';
import {RoomMainSession} from './room-coordinator/RoomMainSession';
import {readSharedWorkspaceDirectoryOnce} from './workspace-directory-client';
import {useWorkspaceSessionDrafts} from './workspace-session-drafts';
import {sessionSyncSocketReady} from './session-sync-socket';
import {HumanBrowserInbox} from './human-browser/HumanBrowserPanel';
import {SessionInfo} from './SessionInfo';
import {getAccessMode,getAccessSignal,isLocalContentAccess,isPairedRoomAccess} from './api';
import {computerStorageKey} from './computer-scope';
import {RemoteDownload} from './RemoteDownload';
import {createDeliveryMonitor} from './delivery-monitor';
import {useDirectConnection} from './DirectConnection';
import {AppWorkspaceSidebar,PendingAppSession} from './AppWorkspaceSidebar';
import {useAppWorkspace} from './useAppWorkspace';
import {workspaceReadPath} from './app-workspace-client';
import type {AppWorkspaceSession,AppWorkspaceConnection} from '../shared/agent-workspace';
import {directSelected} from './api';
import {getMessageRoutes,ReceiptBatches} from './message-route';
import {openMagicSpace} from './magic-space-client';
import type {WorkflowSessionRequest} from './application-routing';
import {ComposerDropForm} from './ComposerDropForm';
import {CodexSessionMenu} from './CodexSessionMenu';
import {forgetOfflineSession,isOfflineSessionDeleted} from './offline-sessions';
import {CodexForkButton,useCodexFork} from './CodexFork';
import type {CreatedSession} from '../shared/codex-workspace';
import {CodexDraftFiles} from './CodexDraftFiles';
import {isComposerImage,validateCodexDocumentFiles} from './codex-sync';
import {validateDocument} from './uw-document-client';
import {rememberDocument} from './document-reads';
import {NativeActivityStatus,resolveNativeActivity} from './NativeActivityStatus';
import {ContinueNativeTurn} from './ContinueNativeTurn';
import {StopNativeTurn} from './StopNativeTurn';
import {FileCenterButton} from './FileCenterButton';
import { ComposerTools, ComposerSubmitButton, ComposerTurnActions } from './ComposerTools';
import {SessionDraftInput} from './SessionDraftInput';
import { shouldSendOnEnter } from './mobile';
import {CodexMessageContinuity} from './message-continuity';
import {needsEarlierMessageContext} from './message-history-context';
import type {CodexQueueView,CodexQueueItem,CodexQueueActionResult} from '../shared/codex-interactions';
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ApplicationInfo, SessionDetail } from '../shared/types';
import type { CodexBridgeStatus, CodexDelivery } from '../shared/codex-sync';
import { ApiTransportError, ApiResponseError, apiGet, apiPost, errorText, prepareCodexInputs, uploadCodexImage, uploadUwDocument,linkUploadedImagePreview } from './api';
import { isApplicationId, applicationActionPath, applicationSessionPath, initialApplicationSession, rememberApplicationSession, forgetApplicationSession, hasNativeApps, hideNativeApplication, showApplication, type ArchivedFilter, type LocalApplicationId } from './application-routing';
import { ErrorNotice } from './components';
import { SessionConversation } from './SessionConversation';
import { expandActivityItems } from '../shared/conversation';
import { coverageNames, dateTime, folderName, shortDate } from './formatting';
import { useSessions } from './hooks';
import { ApplicationMark, Icon } from './icons';
import { type CodexSubmission, canSubmitCodexDraft, CODEX_IMAGE_LIMIT, codexSendFailure, dispatchCodexMessage, isCodexRetry, mergeThreadDeliveries, validateCodexImageFiles } from './codex-sync';
import { CodexDraftImages } from './CodexDraftImages';
import { CodexSidebar } from './CodexSidebar';
import { CodexAccountSettings } from './CodexAccountSettings';
import {useOptionalToolWindows} from './ToolWindows';
import {computerBasePath} from './computer-scope';
import { readDraftImages } from './draft-clipboard-data';
import { ImageUploadTasks, DeferredImageSelections } from './image-upload-tasks';
import { FloatingUw, UwConversation } from './UwWorkspace';
import {SessionInteractionsButton} from './SessionInteractionsButton';
import { useConversationScroll } from './useConversationScroll';
import { createSyncScheduler, reuseSyncValue } from './session-sync';
import { SessionCache } from './session-cache';
import { MobileApplicationSwitcher } from './MobileApplicationSwitcher';
import { dispatchSyncEvent, subscribeSyncEvents } from './sync-events';
import { CloudPendingMessages, useCloudSession } from './CloudSession';
import {remoteCodexStatus} from './codex-connection-status';
import { cloudReceipt, offlineSession, readOfflineSessions, readOfflineSessionsPersistent, rememberOfflineSession, visibleCloudMessages } from './cloud-session';
import {preferOfflineSnapshot,readOfflineSessionPersistent} from './offline-sessions';

const deliveryLabels: Record<CodexDelivery['status'], string> = {
  queued: '等待 {0} 执行', submitting: '正在提交到 {0}', accepted: '{0} 已接收', running: '{0} 正在执行', completed: '{0} 已完成',
  failed: '执行失败', interrupted: '已中断', cancelled: '已撤回', delivery_unknown: '待送达',
};

function useCodexBridge(enabled: boolean) {
  const [bridge, setBridge] = useState<CodexBridgeStatus | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const scheduler=createSyncScheduler({intervalMs:10000,active:()=>!document.hidden&&navigator.onLine!==false,run:async signal=>{
      try {
        const result = await apiGet<CodexBridgeStatus>('/api/apps/codex/bridge', signal);
        if (!signal.aborted) setBridge(previous=>reuseSyncValue(previous,result));
      } catch (error) {
        if (!signal.aborted) setBridge(previous=>previous?.canSend&&(error instanceof ApiTransportError||error instanceof ApiResponseError&&error.status>=500)?previous:{ state: 'unavailable', canSend: false, reason: errorText(error) });
      }
    }});
    const foreground=()=>{if(!document.hidden&&navigator.onLine!==false)scheduler.trigger(true);};
    document.addEventListener('visibilitychange',foreground);window.addEventListener('pageshow',foreground);window.addEventListener('online',foreground);
    scheduler.trigger(true);
    return () => { scheduler.stop();document.removeEventListener('visibilitychange',foreground);window.removeEventListener('pageshow',foreground);window.removeEventListener('online',foreground); };
  }, [enabled]);
  return bridge;
}

function useApplicationActions(application: ApplicationInfo) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const launch = async (action: 'open' | 'desktop', sessionId?: string) => {
    if (pending) return;
    setPending(true); setError(''); setNotice('');
    try {
      await apiPost(applicationActionPath(application.id, action), sessionId ? { sessionId } : {});
      setNotice(action === 'desktop' ? `已请求在云舱中打开 ${application.name}。` : application.id === 'codex' && sessionId ? '已请求在 Codex 中打开此会话。' : `已请求打开 ${application.name}，可在原应用中选择会话。`);
    } catch (error) { setError(errorText(error)); }
    finally { setPending(false); }
  };
  return { pending, error, notice, launch };
}

function OfficialEntry({ application, ready }: { application: ApplicationInfo; ready: boolean }) {
  const actions = useApplicationActions(application);
  const native = hasNativeApps();
  return <div className="official-entry">
    <div className="button-row"><button className="button primary" disabled={!ready || actions.pending} onClick={() => { if (native) showApplication(application.id); else void actions.launch('desktop'); }}><Icon name="chat" size={15}/>{native ? uiText('打开 {0} 对话界面', application.name) : uiText('在云舱内打开 {0}', application.name)}</button>{application.officialUrl && <a className="button" href={application.officialUrl} target="_blank" rel="noreferrer">{uiText('访问官方网站')}<Icon name="external" size={13}/></a>}{application.installed && <button className="button" disabled={!ready || actions.pending} onClick={() => void actions.launch('open')}><Icon name="computer" size={14}/>{uiText('打开 ')}{application.name} App</button>}</div>
    {actions.error && <ErrorNotice>{uiText(actions.error)}</ErrorNotice>}
    {actions.notice && <p className="launch-notice" role="status">{uiText(actions.notice)}</p>}
  </div>;
}

export function OfficialWorkspace({ application, ready }: { application: ApplicationInfo; ready: boolean }) {
  const native = hasNativeApps();
  return <div className="official-workspace">
    <header className="topbar"><div className="topbar-title"><div className="eyebrow">{uiText('应用工作区 ')}<span>/</span> CHATGPT</div><h1>ChatGPT</h1></div><span className="pill muted">{uiText('官方会话')}</span></header>
    <main className="official-content"><ApplicationMark app="chatgpt"/><div className="welcome-kicker">{uiText('同一个账号，同一段对话')}</div><h2>{uiText('继续你的 ChatGPT 会话')}</h2><p>{uiText('进入 ChatGPT 官方界面，查看完整会话目录、发送消息并接收回复。')}<br/>{uiText('对话保存在你的 ChatGPT 账号中。')}</p><OfficialEntry application={application} ready={ready}/>
      <div className="connection-card"><Icon name={native ? 'chat' : 'computer'} size={20}/><div><h3>{native ? uiText('在这里使用官方 ChatGPT') : uiText('在云舱里打开完整对话界面')}</h3><p>{native ? uiText('点击上方按钮，登录你的 ChatGPT 账号。登录后可直接选择已有会话继续聊天。') : uiText('当前是浏览器工作台。打开 云舱 App 后，ChatGPT 官方界面会显示在左侧应用栏旁；也可以直接访问官方网站。')}</p><p>{application.connectionNote}</p></div></div>
    </main>
  </div>;
}

export function ApplicationWorkspace({ onCurrentSession,retainHistory=false,sharedProject=false,historyTarget,onHistoryTargetConsumed,app:directoryApp, application, active, ready:serviceReady, onImportContext, workspaceMode=false, workflowRequest,uwRequest,sessionOnly=false,onOpenThread,onOpenWorker,embeddedSession,onViewedSession }: { onCurrentSession?:(session:AppWorkspaceSession|null)=>void;retainHistory?:boolean;sharedProject?:boolean;historyTarget?:HistorySearchTarget|null;onHistoryTargetConsumed?:(requestId:string)=>void;onOpenThread?:(id:string)=>void;onOpenWorker?:(record:AppWorkspaceSession)=>void;sessionOnly?:boolean;workspaceMode?:boolean; workflowRequest?:WorkflowSessionRequest; uwRequest?:{id:number;tab:NonNullable<WorkflowSessionRequest['openUw']>}; app: LocalApplicationId & ApplicationInfo['id']; application: ApplicationInfo; active: boolean; ready: boolean; onImportContext: (text: string) => void; embeddedSession?:AppWorkspaceSession; onViewedSession?:(detail:SessionDetail)=>void }) {
  const cloud=useCloudSession();
  const receiptBatches=useRef(new ReceiptBatches()).current;
  const direct=useDirectConnection(),manualDirect=directoryApp==='codex'&&directSelected(),directReady=manualDirect&&direct.state==='ready';
  const ready=manualDirect?directReady:serviceReady;
  const sessionOffline=cloud.offline&&!directReady;


  const [offlineDetails,setOfflineDetails]=useState(readOfflineSessions);
  const [controlsTarget,setControlsTarget]=useState<HTMLDivElement|null>(null);
  const [queueTarget,setQueueTarget]=useState<HTMLDivElement|null>(null);
  const persistedDetails=useRef(new Map<string,unknown>());
  const restoredOfflineDetails=useRef(new Set<string>());
  const [search, setSearch] = useState('');
  const [archived, setArchived] = useState<ArchivedFilter>(directoryApp === 'codex' ? 'false' : 'all');
  const [refreshKey, setRefreshKey] = useState(0);
  const sessions = useSessions(search, refreshKey, directoryApp, archived, directoryApp !== 'codex');
  const [legacySelectedId, setSelectedId] = useState<string | null>(() => initialApplicationSession(directoryApp)??(directoryApp==='codex'?Object.keys(offlineDetails).at(-1)??null:null));
  const workspaceNav=useAppWorkspace(workspaceMode&&!embeddedSession,active,ready&&!sessionOffline,legacySelectedId);
  const sharedId=embeddedSession?.id,sharedThread=embeddedSession?.nativeThreadId;
  useLayoutEffect(()=>{
    if(!sharedProject||!embeddedSession||!active)return;
    workspaceNav.select(workspaceNav.forNavigation(embeddedSession));
  },[sharedProject,sharedId,sharedThread,active,workspaceNav.forNavigation,workspaceNav.select]);
  const usingAppWorkspace=workspaceMode&&(!!embeddedSession||workspaceNav.supported!==false);
  const [connectedEmbedded,setConnectedEmbedded]=useState<AppWorkspaceSession>();
  const workspaceSelected=embeddedSession
    ? !embeddedSession.nativeThreadId&&connectedEmbedded?.id===embeddedSession.id?connectedEmbedded:embeddedSession
    : usingAppWorkspace?workspaceNav.selected:null;
  const transport=sessionDriver(workspaceSelected);
  const driver=transport.transport==='workspace'?transport:undefined;
  const app=driver?.provider??directoryApp;
  const agent=useAgentConnection(driver,active&&ready&&!sessionOffline);
  // A read on a legacy host can start an extension-backed task observer.
  // Wait for a response from the native endpoint before syncing this room.
  const canSyncAgent=!driver||agent.verified;
  const [stopping,setStopping]=useState('');
  const cloudEnabled=app==='codex'&&cloud.enabled;
  const localCodex=app==='codex'&&isLocalContentAccess();
  const sessionMessaging=!!driver||app==='codex';
  useLayoutEffect(()=>{if(active)onCurrentSession?.(workspaceSelected??null);},[active,onCurrentSession,workspaceSelected]);
  // Older browsers may have saved history/receipts before App catalogs existed.
  // Restore those only while offline and before any App catalog is known; an
  // explicitly empty App catalog must never select an unrelated native task.
  const savedLegacyId=!workspaceNav.directory&&!workspaceNav.selection&&(!ready||sessionOffline)&&legacySelectedId&&(offlineDetails[legacySelectedId]||cloud.state?.threads.some(thread=>thread.id===legacySelectedId))?legacySelectedId:null;
  const selectedId=driver&&workspaceSelected?workspaceSelected.id:workspaceSelected?.executionDriver==='codex-server'?null:usingAppWorkspace?workspaceSelected?workspaceSelected.nativeThreadId:savedLegacyId:legacySelectedId;
  const managed=!!driver&&!!workspaceSelected&&!workspaceSelected.nativeThreadId;
  const writableAgent=managed&&agent.ready&&(agent.canCreate||workspaceSelected?.desktopLinked===true);
  const directoryRef=useRef(workspaceNav.directory);directoryRef.current=embeddedSession?readSharedWorkspaceDirectory():usingAppWorkspace?workspaceNav.directory:null;
  const access=getAccessSignal(),historyOwner=computerStorageKey(getAccessMode());
  const historyCache=useMemo(()=>{
    const cache=retainHistory&&(driver||app==='codex')?projectHistoryCache(driver?.provider):new SessionCache({
      recent:driver||app==='codex'?workspaceSessionCache(driver?.provider):undefined,
      read:(path,signal)=>apiGet(workspaceReadPath(path,directoryRef.current,directSelected()),signal),
    });
    if(selectedId)cache.activate(app,selectedId);
    return cache;
  },[app,driver,retainHistory,manualDirect,historyOwner,access]);
  const [, updateHistory] = useState(0);
  useEffect(()=>{
    if(app!=='codex'||embeddedSession)return;
    let active=true;
    void readOfflineSessionsPersistent().then(saved=>{
      if(!active)return;
      setOfflineDetails(previous=>{
        const next={...previous,...saved};
        for(const id of restoredOfflineDetails.current)if(previous[id])next[id]=preferOfflineSnapshot(saved[id],previous[id]);
        for(const id of persistedDetails.current.keys())if(previous[id])next[id]=previous[id];
        return next;
      });
      setSelectedId(previous=>{
        const next=previous??Object.keys(saved).at(-1)??null;
        if(next)historyCache.activate(app,next);
        return next;
      });
    });
    return()=>{active=false;};
  },[app,historyCache,!!embeddedSession]);
  useEffect(()=>{
    if(app!=='codex'||!active||!selectedId||historyCache.peek(app,selectedId)?.detail)return;
    let cancelled=false;
    void readOfflineSessionPersistent(selectedId).then(saved=>{
      if(!cancelled&&saved&&!persistedDetails.current.has(selectedId)){restoredOfflineDetails.current.add(selectedId);setOfflineDetails(previous=>({...previous,[selectedId]:preferOfflineSnapshot(previous[selectedId],saved)}));}
    });
    return()=>{cancelled=true;};
  },[app,active,selectedId,historyCache]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [contextLoading, setContextLoading] = useState(false);
  const [contextError, setContextError] = useState('');
  const [settingsBusy,setSettingsBusy] = useState<string|null>(null);
  const [deliveries, setDeliveries] = useState<Record<string,CodexDelivery[]>>({});
  const [retryingReceipt,setRetryingReceipt]=useState<string|null>(null);
  const [deliveryError, setDeliveryError] = useState('');
  const drafts = useWorkspaceSessionDrafts();
  const imagePicker = useRef<HTMLInputElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const imagePickerThread = useRef<string | null>(null);
  const imagePreviews = useRef(new Set<string>());
  const imageUploads = useRef(new ImageUploadTasks());
  const imageSelections=useRef(new DeferredImageSelections());
  const fileSelections=useRef(new DeferredImageSelections());
  const uploadsReady=useRef(ready&&!sessionOffline);uploadsReady.current=ready&&!sessionOffline;
  const mounted = useRef(true);
  const clipboardReadThreads = useRef(new Set<string>());
  const updateDrafts = drafts.update;
  const bridge = useCodexBridge(app === 'codex' && workspaceSelected?.agent!=='deepseek' && workspaceSelected?.executionDriver!=='codex-server' && active && ready);
  const detailRefresh=useRef(()=>{});
  const acceptedHistoryRefresh=useRef(()=>{});
  const olderRequest=useRef<{key:string;controller:AbortController}|null>(null);
  const [olderState,setOlderState]=useState({key:'',loading:false,error:''});
  const loadOlderRef=useRef(()=>{});
  const [searchView,setSearchView]=useState<HistorySearchTarget|null>(null),handledSearch=useRef(new Set<string>());
  useEffect(()=>{if(!active||!ready||!historyTarget||historyTarget.nativeThreadId!==selectedId||historyTarget.sessionId!==workspaceSelected?.id||handledSearch.current.has(historyTarget.requestId))return;handledSearch.current.add(historyTarget.requestId);if(handledSearch.current.size>100)handledSearch.current.delete(handledSearch.current.values().next().value!);setSearchView(historyTarget);onHistoryTargetConsumed?.(historyTarget.requestId);},[active,ready,historyTarget,selectedId,workspaceSelected?.id,onHistoryTargetConsumed]);
  const viewingHistory=searchView?.nativeThreadId===selectedId&&searchView.sessionId===workspaceSelected?.id?searchView:null;
  const historyScope=useRef('');historyScope.current=active?`${app}:${selectedId??''}`:'';
  useLayoutEffect(()=>{
    if((driver||app==='codex')&&active&&selectedId){
      const previous=historyCache.peek(app,selectedId),detail=previous?.detail;
      const entry=historyCache.activate(app,selectedId);
      if(!previous||detail!==entry.detail)updateHistory(value=>value+1);
    }
  },[app,active,embeddedSession?.id,selectedId,historyCache]);
  const historyScroll = useConversationScroll(`${app}:${selectedId ?? ''}`, active && !!selectedId&&!viewingHistory,historyCache,()=>loadOlderRef.current());
  const actions = useApplicationActions(application);
  const cloudThread=cloudEnabled?cloud.state?.threads.find(thread=>thread.id===selectedId):undefined;
  const cachedThreads=Object.values(offlineDetails).map(detail=>({id:detail.session.id,title:detail.session.title}));
  const offlineThreads=[...new Map([...cachedThreads,...cloud.state?.threads??[]].map(thread=>[thread.id,thread])).values()].filter(thread=>!isOfflineSessionDeleted(thread.id));
  const loadedDetail = selectedId ? historyCache.peek(app,selectedId)?.detail??(driver?null:(app==='codex'?workspaceSessionCache().peek(selectedId):undefined)??offlineDetails[selectedId]??(cloudThread?offlineSession(cloudThread):null)) : null;
  const currentDetail=useMemo(()=>loadedDetail&&workspaceSelected?.archived&&!loadedDetail.session.archived
    ?{...loadedDetail,session:{...loadedDetail.session,archived:true,capabilities:{...loadedDetail.session.capabilities,send:false,interrupt:false}}}
    :loadedDetail,[loadedDetail,workspaceSelected?.archived]);
  const canMarkViewed=useVisibleReply(currentDetail,historyScroll.viewport,active&&!sidebarOpen&&!detailError&&!detailLoading&&!viewingHistory);
  useEffect(()=>{
    if(canMarkViewed&&currentDetail)onViewedSession?.(currentDetail);
  },[canMarkViewed,currentDetail,onViewedSession]);
  const loadOlder=useCallback(async(automatic=false)=>{
    if(app!=='codex'||!selectedId||!active||!ready||sessionOffline)return;
    const entry=historyCache.peek(app,selectedId);
    if(!entry?.history?.before||olderRequest.current?.key===entry.key)return;
    const request={key:entry.key,controller:new AbortController()};olderRequest.current=request;
    setOlderState({key:entry.key,loading:true,error:''});
    try{
      await historyCache.loadOlder(entry,request.controller.signal);
      if(request.controller.signal.aborted||historyScope.current!==entry.key)return;
      historyScroll.preparePrepend(automatic);
      updateHistory(value=>value+1);
      setOlderState({key:entry.key,loading:false,error:''});
    }catch(error){
      // A quiet local read failure still needs an inline retry for this page.
      if(!request.controller.signal.aborted)setOlderState({key:entry.key,loading:false,error:errorText(error)||'暂时无法读取更早的消息。'});
    }
    finally{if(olderRequest.current===request)olderRequest.current=null;}
  },[app,selectedId,active,ready,sessionOffline,historyCache,historyScroll.preparePrepend]);
  loadOlderRef.current=()=>{void loadOlder();};
  useEffect(()=>{
    setOlderState({key:'',loading:false,error:''});
    return()=>{olderRequest.current?.controller.abort();olderRequest.current=null;};
  },[app,selectedId,active,ready,sessionOffline]);
  const older=olderState.key===`${app}:${selectedId}`?olderState:{loading:false,error:''};
  const nativeMessages=useRef(new CodexMessageContinuity(linkUploadedImagePreview)).current;
  const continuity=driver?drafts.managedMessages:nativeMessages;
  const presentedDetail=useMemo(()=>currentDetail&&sessionMessaging?continuity.project(currentDetail):currentDetail,[app,currentDetail,continuity,continuity.version]);
  const historyPages=selectedId?historyCache.peek(app,selectedId)?.history:undefined;
  const historyNeedsContext=app==='codex'&&!!selectedId&&!!presentedDetail&&historyPages?.canAutoLoad&&
    (historyPages.hasGaps||needsEarlierMessageContext(presentedDetail,continuity.receivedOutsideHistory(selectedId)));
  useEffect(()=>{
    if(historyNeedsContext&&active&&ready&&!sessionOffline&&!older.loading&&!older.error)void loadOlder(true);
  },[historyNeedsContext,currentDetail,active,ready,sessionOffline,older.loading,older.error,loadOlder]);
  const offlineRef=useRef(offlineDetails);offlineRef.current=offlineDetails;
  const currentDeliveries = selectedId ? deliveries[selectedId]??[] : [];
  const receiptsRef=useRef(currentDeliveries);receiptsRef.current=currentDeliveries;
  const preserveAccepted=useCallback((threadId:string)=>{
    if(!mounted.current||driver||isOfflineSessionDeleted(threadId))return;
    const detail=historyCache.peek('codex',threadId)?.liveDetail??offlineRef.current[threadId];
    if(detail){
      const projected=continuity.project(detail);
      if(projected!==detail){setOfflineDetails(previous=>({...previous,[threadId]:projected}));void rememberOfflineSession(projected);}
    }
    updateHistory(value=>value+1);
  },[driver,historyCache,continuity]);
  const observeQueue=useCallback((view:CodexQueueView)=>{
    const before=continuity.version;
    continuity.trackQueue(view);
    continuity.observe(view.threadId,receiptsRef.current);
    if(continuity.version!==before)preserveAccepted(view.threadId);
  },[continuity,preserveAccepted]);
  const acceptQueue=useCallback((view:CodexQueueView,item:CodexQueueItem,result:CodexQueueActionResult)=>{
    const before=continuity.version;continuity.acceptQueue(view,item,result);
    if(continuity.version!==before)preserveAccepted(view.threadId);
  },[continuity,preserveAccepted]);
  const draft = selectedId ? drafts.current.get(selectedId) : null;
  const antigravity=driver?.provider==='antigravity';
  const {choice,choose:setAgentModel}=useAgentModelChoice(historyOwner,access,driver?.provider,selectedId);
  const selectedModel=selectedId?choice??draft?.attempt?.model??
    (currentDetail?.session.id===selectedId?currentDetail.antigravityModel:undefined)??
    (antigravity?lastAntigravityRequest(selectedId,currentDeliveries):undefined):undefined;
  const legacyImages=antigravity&&agent.connection?.state==='ready'&&!agent.connection.antigravityImages;
  const unsupportedImages=legacyImages&&!!draft?.images.length;
  const imageError=draft?.imageError||(unsupportedImages?'请更新主机上的云舱以发送图片。':'');
  const mode=antigravity&&selectedModel?decodeAntigravityModel(selectedModel):undefined;
  const modelOption=agent.connection?.models.find(m=>m.id===(mode?.id??selectedModel));
  const agentModel=modelOption?selectedModel:undefined;
  const unavailableModel=antigravity&&!!selectedModel&&selectedModel!=='default'&&!modelOption;
  const effortText=mode?.level?effortLabel(mode.level,true):uiText(modelOption||unavailableModel?'不可调整':'先选择模型');
  const nativeZCode=driver?.provider==='zcode'&&agent.resume;
  const zcode=useZCodeComposer({
    session:driver?.provider==='zcode'?workspaceSelected:null,host:historyOwner,access,
    discover:nativeZCode&&writableAgent&&active&&!isPairedRoomAccess(),
    modes:nativeZCode&&agent.connection?.zcodeModes===true,
    reported:agent.connection?.models,current:currentDetail?.session.id===selectedId?currentDetail?.zcodeModel:undefined,
    defaultAccess:currentDetail?.session.id===selectedId?currentDetail?.zcodeAccess:undefined,
    attempt:draft?.attempt?.zcodeSettings
  });
  const steerTarget=driver&&currentDetail&&currentDetail.session.id===selectedId&&currentDetail.session.state==='running'&&
    currentDetail.workspace?.source!=='saved'?currentDetail.session.capabilities.steerTarget:undefined;
  const submissionTarget=driver?{agent:driver.provider,...(steerTarget?{steerTarget}:driver.provider==='zcode'&&zcode.settings?
    {zcodeSettings:zcode.settings}:{model:agentModel??(driver.provider==='antigravity'&&currentDetail?.antigravityModel&&
      (selectedModel===''||selectedModel==='default')?'default':undefined)})}:undefined;
  const readingClipboard = !!selectedId && clipboardReadThreads.current.has(selectedId);
  const visibleTurn=currentDetail?.latestTurn===undefined?currentDetail?.session.latestTurn:currentDetail.latestTurn;
  const canSendNative = ready && bridge?.state === 'ready' && bridge.canSend;
  const remoteConnection=remoteCodexStatus({...cloud,ready,bridge});
  const activity=useContext(SessionActivityContext);
  const phoneDetail=!!workspaceSelected&&activity?.detailSessionId===workspaceSelected.id;
  const chenTools=useChenSessionTools();
  const compactDetails=useInterfaceTheme()!=='guo'&&workspaceMode;
  const detailsInUw=workspaceMode&&(managed||app==='codex')&&workspaceSelected?.executionDriver!=='codex-server';
  const nativeComposer=app==='codex'&&!!currentDetail&&!!draft&&workspaceSelected?.executionDriver!=='codex-server';
  const inlinePending=chenTools&&app==='codex'&&!!currentDetail&&workspaceSelected?.executionDriver!=='codex-server'&&
    ready&&!sessionOffline&&!currentDetail.session.archived&&!workspaceSelected?.archived&&!viewingHistory;
  const composerSettings=useCodexSettingsState({
    inline:true,threadId:currentDetail?.session.id??'',active:chenTools&&nativeComposer&&active,
    online:ready&&!sessionOffline&&(currentDetail?.workspace?.source!=='saved'||!!canSendNative),
    archived:!!currentDetail?.session.archived,fallbackModel:currentDetail?.session.model??undefined
  });
  const submissionStage=driver&&selectedId?drafts.submissions.stage(selectedId):undefined;
  const canSend = driver ? !!selectedId&&!drafts.submissions.blocks(selectedId,steerTarget)&&writableAgent&&active&&ready&&!sessionOffline&&!workspaceSelected?.archived&&
    (!!steerTarget||!unavailableModel)&&!(driver.provider==='zcode'&&zcode.unsupported)&&
    !detailError&&!currentDetail?.session.archived&&(!!steerTarget||!!currentDetail?.session.capabilities.send&&currentDetail.session.state!=='running')&&!draft?.pending&&!readingClipboard
    : !composerSettings.busy && (currentDetail?.workspace?.source!=='saved'||canSendNative) && app === 'codex' && active && !!currentDetail && !currentDetail.session.archived && settingsBusy!==currentDetail.session.id && (!usingAppWorkspace&&!manualDirect&&cloudEnabled&&!!cloudThread&&!draft?.images.length||canSendNative) && !draft?.pending && !readingClipboard;
  const trackedCloudMessages=useRef(cloud.state?.messages??[]);trackedCloudMessages.current=cloud.state?.messages??[];
  const cloudMessages=cloudEnabled?visibleCloudMessages(cloud.state?.messages??[],selectedId,currentDeliveries,currentDetail):[];
  const checkingSend=!!draft&&(draft.returned||!!driver)&&draft.awaitingConfirmation&&isCodexRetry(draft);
  // A verified follow-up targets the existing turn and cannot change its settings.
  const managedSettingsDisabled=!writableAgent||!!submissionStage||!!draft?.pending||checkingSend||
    !currentDetail?.session.capabilities.send||currentDetail.session.state==='running';
  // A verified steer uses the original turn's settings. The picker edits
  // only the next ordinary message, even while awaiting the current reply.
  const antigravityControlsDisabled=!writableAgent||!active||!ready||sessionOffline||!!detailError||
    currentDetail?.session.id!==selectedId||!!currentDetail?.session.archived||!!workspaceSelected?.archived||
    currentDetail?.workspace?.source==='saved';
  const modelDisabled=antigravity?antigravityControlsDisabled||submissionStage==='submitting'||!!draft?.pending||checkingSend||
    (!steerTarget&&(!currentDetail?.session.capabilities.send||currentDetail.session.state==='running')):managedSettingsDisabled;
  const nextTurnHint=antigravity&&steerTarget?uiText('下轮生效，追问沿用当前任务的模型和思考强度。'):undefined;
  const canStopTurn=active&&!!canSendNative&&bridge?.interruptCurrentTurn===true&&
    !workspaceSelected?.archived&&!currentDetail?.session.archived&&currentDetail?.workspace?.source!=='saved';
  const nativeActivity=app==='codex'&&currentDetail&&selectedId===currentDetail.session.id
    ?resolveNativeActivity({state:currentDetail.nativeActivity,threadId:selectedId,latestTurn:visibleTurn,
      online:ready&&!sessionOffline&&currentDetail.workspace?.source!=='saved',canStop:canStopTurn})
    :driver&&currentDetail&&currentDetail.session.id===selectedId&&(steerTarget||submissionStage!=='submitting')&&currentDetail.session.state==='running'
      ?resolveNativeActivity({threadId:currentDetail.session.id,online:ready&&!sessionOffline&&currentDetail.workspace?.source!=='saved',
        state:currentDetail.nativeActivity??{threadId:currentDetail.session.id,phase:'working',turnId:null,observedAt:currentDetail.observedAt}})
      :null;
  const stopTurnId=nativeActivity?.stopTurnId;
  const pauseSupported=bridge?.resumeInterruptedTurn===true;
  const pausedTurnId=!driver&&pauseSupported&&visibleTurn?.status==='interrupted'&&
    currentDetail?.session.id===selectedId&&!currentDetail.nativeActivity&&!viewingHistory&&!isPairedRoomAccess()
    ?visibleTurn.id:null;
  const hasDraft=!!(draft?.text.trim()||draft?.images.length||draft?.files.length||draft?.pending||checkingSend);
  const sendLabel = checkingSend ? uiText('核对同一条消息') : draft?.error && isCodexRetry(draft,submissionTarget) ? uiText('重试同一条消息')
    : steerTarget ? uiText('追问当前任务') : driver ? uiText('发送到 {0}',driver.name) : cloudEnabled&&!manualDirect&&!usingAppWorkspace&&!remoteConnection.connected ? uiText('保存，接通后发送') : uiText('发送到原会话');

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      imageSelections.current.clear();fileSelections.current.clear();imageUploads.current.cancelAll();
      for (const url of imagePreviews.current) URL.revokeObjectURL(url);
      imagePreviews.current.clear();
    };
  }, []);
  const releasePreview = (url: string) => {
    if (imagePreviews.current.delete(url)) URL.revokeObjectURL(url);
  };

  const draftReturnDeadline=selectedId?drafts.current.nextReturnDeadline(selectedId):undefined;
  useEffect(()=>{
    if(!active||!sessionMessaging||!selectedId||draftReturnDeadline===undefined)return;
    const timer=setTimeout(()=>{
      for(const id of drafts.current.returnExpired(selectedId)){
        if(driver)drafts.submissions.failed(selectedId,id);
        continuity.fail(selectedId,id,'超时未收到送达确认，原消息已保留。',true,true);
      }
      preserveAccepted(selectedId);updateDrafts(value=>value+1);
    },Math.max(1,draftReturnDeadline-Date.now()));
    return()=>clearTimeout(timer);
  },[active,app,selectedId,draftReturnDeadline,continuity,preserveAccepted]);
  useEffect(() => {
    if (!active) { setSidebarOpen(false); return; }
    if(workspaceMode)return;
    const timer = setInterval(() => { if (!document.hidden) setRefreshKey(key => key + 1); }, 30000);
    return () => clearInterval(timer);
  }, [active,app,workspaceMode]);
  useEffect(() => {
    if (!selectedId || !active || cloudEnabled&&sessionOffline || embeddedSession&&!ready) {setDetailLoading(false);return;}
    if(!canSyncAgent){
      setDetailLoading(agent.busy);
      setDetailError(agent.busy?'':uiText('会话来源不可用。'));
      return;
    }
    const entry=historyCache.activate(app,selectedId);
    setDetailLoading(!entry.detail); setDetailError(''); setContextError('');
    setDeliveryError('');
    let historySynchronized=false,receiptsSynchronized=false,settleUntil=0;
    const canRefresh=()=>!document.hidden&&navigator.onLine!==false;
    let stopWatching:(()=>void)|undefined;
    let displayed=entry.detail;
    const showHistory=(detail:SessionDetail)=>{
      const recent=entry.liveDetail??detail;
      if(app==='codex'&&!isNativePreview(recent)&&persistedDetails.current.get(selectedId)!==recent){
        persistedDetails.current.set(selectedId,recent);
        const projected=continuity.project(recent);
        setOfflineDetails(previous=>({...previous,[selectedId]:projected}));
        void rememberOfflineSession(projected);
      }
      if(displayed!==detail){displayed=detail;updateHistory(value=>value+1);}
      setDetailError('');historySynchronized=true;setDetailLoading(false);
    };
    // History and receipts have independent in-flight work. A slow transcript
    // must not hold the next receipt check (or keep completed history loading).
    const historyScheduler=createSyncScheduler({intervalMs:()=>{
      if(historyCache.live(entry))return null;
      // A workspace receipt can precede the provider's own history write.
      // Poll only while active or briefly catching up after a receipt change.
      if(driver&&(entry.detail?.session.state==='running'||Date.now()<settleUntil))return 2000;
      // A steer can be accepted before its native turn is present on either
      // transport. Keep the short poll only while confirmation is outstanding.
      return sessionMessaging?continuity.historyRefreshInterval(selectedId,historySynchronized&&sessionSyncSocketReady()):30000;
    },active:canRefresh,run:async signal=>{
      if(historyCache.live(entry))return;
      try {
        const detail=await historyCache.read(entry,signal);
        if (signal.aborted) return;
        showHistory(detail);
      } catch(error) {historySynchronized=false;if(!signal.aborted)setDetailError(errorText(error));}
      finally {if(!signal.aborted)setDetailLoading(false);}
    }});
    const receiptScheduler=sessionMessaging?createDeliveryMonitor({threadId:selectedId,recent:true,active:canRefresh,
      fallbackMs:()=>receiptsSynchronized&&sessionSyncSocketReady()?30000:5000,
      requests:async()=>{
        await getMessageRoutes().refresh();
        return receiptBatches.next(selectedId,[...getMessageRoutes().ids(selectedId),...continuity.pendingRequestIds(selectedId)],trackedCloudMessages.current.filter(message=>message.threadId===selectedId&&message.status!=='cancelled').map(message=>message.requestId));
      },
      receive:items=>{
        const version=continuity.version,previousStage=driver&&drafts.submissions.stage(selectedId);
        if(driver)items=drafts.submissions.observe(selectedId,items,true);
        continuity.observe(selectedId,items);
        if(continuity.version!==version)preserveAccepted(selectedId);
        const before = drafts.current.retainedImages(selectedId);
        const previousDraft=drafts.current.get(selectedId);
        drafts.current.reconcile(selectedId, items);
        const changed=driver&&(continuity.version!==version||previousStage!==drafts.submissions.stage(selectedId));
        if(changed||drafts.current.get(selectedId)!==previousDraft||items.some(item=>item.status==='failed'||item.status==='delivery_unknown'))updateDrafts(value=>value+1);
        const kept = new Set(drafts.current.retainedImages(selectedId).map(image => image.id));
        for (const image of before) if (!kept.has(image.id)) releasePreview(image.previewUrl);
        setDeliveries(previous=>reuseSyncValue(previous,mergeThreadDeliveries(previous,selectedId,items))); setDeliveryError('');
        getMessageRoutes().reconcile(items);receiptsSynchronized=true;
      },error:error=>{receiptsSynchronized=false;setDeliveryError(errorText(error));}
    }):undefined;
    const watch=()=>{if(!stopWatching&&canRefresh()&&(driver||app==='codex'))stopWatching=historyCache.watch(entry,showHistory,()=>{historySynchronized=false;historyScheduler.trigger(true);});};
    const unwatch=()=>{stopWatching?.();stopWatching=undefined;};
    const refresh=(immediate=false)=>{if(!historyCache.live(entry))historyScheduler.trigger(immediate);receiptScheduler?.trigger(immediate);};
    detailRefresh.current=()=>{if(driver)unwatch();if(sessionMessaging)workspaceSessionCache(driver?.provider).invalidate(selectedId);refresh(true);watch();};
    acceptedHistoryRefresh.current=()=>{
      if(driver)settleUntil=Date.now()+4000;
      if(!historyCache.live(entry)){workspaceSessionCache(driver?.provider).invalidate(selectedId);historyScheduler.trigger(true);}
    };
    const unsubscribe=driver||app==='codex'?subscribeSyncEvents('session',selectedId,()=>refresh()):()=>{};
    const foreground=()=>{if(canRefresh()){watch();refresh(true);}else unwatch();};
    document.addEventListener('visibilitychange',foreground);window.addEventListener('pageshow',foreground);window.addEventListener('pagehide',unwatch);window.addEventListener('online',foreground);window.addEventListener('offline',unwatch);
    watch();refresh(true);
    return () => { detailRefresh.current=()=>{};acceptedHistoryRefresh.current=()=>{};unwatch();historyScheduler.stop();receiptScheduler?.stop();unsubscribe();document.removeEventListener('visibilitychange',foreground);window.removeEventListener('pageshow',foreground);window.removeEventListener('pagehide',unwatch);window.removeEventListener('online',foreground);window.removeEventListener('offline',unwatch); };
  }, [app, selectedId, active,historyCache,cloudEnabled,localCodex,sessionOffline,embeddedSession?ready:true,manualDirect,directReady,canSyncAgent,agent.busy]);
  // A session loaded in history-only mode may still have an old read-only
  // snapshot after the host reconnects. Ask for current capabilities once.
  const recheckAccess=writableAgent&&!!currentDetail&&!currentDetail.session.capabilities.send&&
    !currentDetail.session.archived&&currentDetail.session.state!=='running';
  const connectionHint=antigravity&&recheckAccess&&!detailError?uiText('仅可查看。请在 Antigravity 中核对授权文件夹和会话状态。'):
    driver&&!agent.ready&&!agent.busy&&!detailError
    ?agent.hint??uiText('请在功能状态中重新连接 {0}。',driver.name):undefined;
  useEffect(()=>{if(recheckAccess)detailRefresh.current();},[recheckAccess,selectedId]);
  // A receipt can arrive before the desktop commits its native history.
  const managedReceipts=driver&&selectedId?deliveries[selectedId]:undefined;
  useEffect(()=>{
    if(managedReceipts?.some(row=>row.turnId))acceptedHistoryRefresh.current();
  },[managedReceipts]);
  useEffect(()=>{
    // Receipt and history requests can finish in either order. A late acceptance
    // must wake the already scheduled 5/30-second timer, not only change its next interval.
    if(app==='codex'&&selectedId&&continuity.historyRefreshInterval(selectedId,false)===2000)acceptedHistoryRefresh.current();
  },[app,selectedId,continuity.acceptanceVersion]);
  useEffect(()=>{
    if(!cloudEnabled||!selectedId||!cloud.state)return;
    const receipts=cloud.state.messages.filter(message=>message.threadId===selectedId).map(cloudReceipt);
    const version=continuity.version;continuity.observe(selectedId,receipts);
    if(continuity.version!==version)preserveAccepted(selectedId);
    const previousDraft=drafts.current.get(selectedId);drafts.current.reconcile(selectedId,receipts);
    if(drafts.current.get(selectedId)!==previousDraft||continuity.version!==version)updateDrafts(value=>value+1);
    getMessageRoutes().reconcile(receipts);
  },[cloudEnabled,cloud.state,selectedId]);
  useEffect(()=>{if(refreshKey)detailRefresh.current();},[refreshKey]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setSidebarOpen(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, []);
  const selectSession = (id: string,syncWorkspace=true) => { if(workspaceMode&&syncWorkspace)workspaceNav.selectNative(id);hideNativeApplication();if(!driver)historyCache.activate(directoryApp,id);setSelectedId(id);rememberApplicationSession(directoryApp,id);setSidebarOpen(false); };
  const selectAppSession=(record:AppWorkspaceSession)=>{workspaceNav.select(record);if(record.nativeThreadId)selectSession(record.nativeThreadId,false);else {setSelectedId(null);setSidebarOpen(false);}};
  const appSessionCreated=(result:AppWorkspaceConnection,select=true)=>{const record=result.session;if(record.nativeThreadId&&!offlineRef.current[record.nativeThreadId]){const detail=offlineSession({id:record.nativeThreadId,title:record.title});detail.session.cwd=record.cwd;detail.session.state='idle';detail.session.stateSource='native-created';setOfflineDetails(previous=>({...previous,[record.nativeThreadId!]:detail}));void rememberOfflineSession(detail);}if(embeddedSession?.id===record.id)setConnectedEmbedded(record);else{workspaceNav.upsert(record);if(select)selectAppSession(record);}workspaceNav.refresh();if(cloudEnabled)void cloud.refresh();};
  const acceptCreatedSession=(result:CreatedSession)=>{if(sessionOnly&&onOpenThread){workspaceNav.refresh();onOpenThread(result.id);return;}const detail=offlineSession({id:result.id,title:result.title});detail.session.cwd=result.cwd;detail.session.state='idle';detail.session.stateSource='native-created';setOfflineDetails(previous=>({...previous,[result.id]:detail}));void rememberOfflineSession(detail);selectSession(result.id);workspaceNav.refresh();setRefreshKey(value=>value+1);if(cloudEnabled)void cloud.refresh();};
  const sessionRenamed=(id:string,title:string)=>{workspaceNav.renameNative(id,title);workspaceNav.reconcileMutation();historyCache.rename('codex',id,title);setOfflineDetails(previous=>{const detail=previous[id];return detail?{...previous,[id]:{...detail,session:{...detail.session,title}}}:previous;});setRefreshKey(value=>value+1);dispatchSyncEvent({type:'session.changed',app:'codex',threadId:id});};
  const sessionDeleted=(id:string)=>{
    workspaceNav.removeNative(id);workspaceNav.refresh();
    historyCache.remove('codex',id);persistedDetails.current.delete(id);void forgetOfflineSession(id);forgetApplicationSession('codex',id);
    for(const image of drafts.current.get(id).images){imageUploads.current.cancel(image.id);imageSelections.current.remove(image.id);releasePreview(image.previewUrl);}
    for(const file of drafts.current.get(id).files){imageUploads.current.cancel(file.id);fileSelections.current.remove(file.id);}
    drafts.current.discard(id);updateDrafts(value=>value+1);setOfflineDetails(previous=>{const next={...previous};delete next[id];return next;});setDeliveries(previous=>{const next={...previous};delete next[id];return next;});setSelectedId(previous=>previous===id?null:previous);setRefreshKey(value=>value+1);
  };
  const deletedHandler=useRef(sessionDeleted);deletedHandler.current=sessionDeleted;
  useEffect(()=>subscribeSyncEvents('session-deleted','*',id=>{if(id)deletedHandler.current(id);}),[]);
  const fork=useCodexFork(app==='codex'?selectedId:null,acceptCreatedSession);
  const forkButton=<CodexForkButton online={active&&!!canSendNative&&!sessionOffline} busy={fork.busy} onFork={()=>void fork.fork()}/>;
  const refreshHistory = () => { if(driver)detailRefresh.current();workspaceNav.refresh();historyScroll.jumpToLatest(); if(cloudEnabled)void cloud.refresh(); setRefreshKey(key => key + 1); };
  const handledWorkflow=useRef(0),openedWorkflowFiles=useRef(0);
  useLayoutEffect(()=>{
    // A lazy detail can finish mounting after Back. It must not put its
    // workspaceSession back into the list URL.
    if(!active||!workflowRequest||handledWorkflow.current===workflowRequest.id)return;
    handledWorkflow.current=workflowRequest.id;
    if(workspaceMode&&workflowRequest.workspaceSession)selectAppSession(workspaceNav.forNavigation(workflowRequest.workspaceSession));
    else selectSession(workflowRequest.threadId);
  },[active,app,workflowRequest,historyCache]);
  useEffect(()=>{
    if(!active||!workflowRequest?.openFiles||selectedId!==workflowRequest.threadId||detailLoading||openedWorkflowFiles.current===workflowRequest.id)return;
    openedWorkflowFiles.current=workflowRequest.id;openMagicSpace(workflowRequest.threadId);
  },[active,workflowRequest,selectedId,detailLoading]);
  const stopAgent = async()=>{
    if(!writableAgent||!driver?.stop||!selectedId||stopping)return;
    setStopping(selectedId);
    try{await driver.stop(selectedId);detailRefresh.current();}
    catch(e){setDetailError(errorText(e));}
    finally{setStopping('');}
  };
  const sendMessage = async (retry?:CodexDelivery) => {
    if (!canSend || unsupportedImages || !selectedId || driver&&drafts.submissions.blocks(selectedId,steerTarget) || clipboardReadThreads.current.has(selectedId) || !canSubmitCodexDraft(drafts.current.get(selectedId))) return;
    let submission:CodexSubmission|undefined,dispatched=false;const threadId=selectedId;
    let submittedImages:readonly {id:string;previewUrl:string}[]=[];
    try {
      submittedImages=drafts.current.get(threadId).images;
      const target=driver&&retry?{agent:driver.provider,model:retry.model,zcodeSettings:retry.zcodeSettings,steerTarget:retry.steerTarget}:submissionTarget;
      const preparation=drafts.current.prepare(threadId,crypto.randomUUID(),(body,lookupOnly)=>prepareCodexInputs(threadId,body,lookupOnly),
        preview=>{
          submission=preview;
          if(driver)drafts.submissions.begin(preview,draft?.attempt?.requestId===preview.requestId);
          continuity.preview(preview,undefined,currentDetail??undefined);
          preserveAccepted(threadId);
          if(driver&&historyScope.current===app+':'+threadId)historyScroll.revealOnCommit();
          updateDrafts(value=>value+1);
        },target);
      submission=await preparation;
      if(submission.draftFingerprint){continuity.preview(submission);preserveAccepted(threadId);updateDrafts(value=>value+1);}
      const owner=getMessageRoutes().owner(submission.threadId,submission.requestId);
      dispatched=true;
      const delivery=await transport.send(submission,{model:submission.model,post:cloud.post,route:{
        appOwned:usingAppWorkspace,owner,manualDirect,cloudEnabled,knownThread:cloudThread?.id===submission.threadId,hasAttachments:!!submission.attachmentIds?.length
      }});
      const before = [...submittedImages,...drafts.current.get(submission.threadId).images];
      drafts.current.accept(submission, delivery);
      if(driver)drafts.submissions.observe(threadId,[delivery]);
      getMessageRoutes().reconcile([delivery]);
      continuity.observe(submission.threadId,[delivery]);preserveAccepted(submission.threadId);
      const kept = new Set(drafts.current.retainedImages(submission.threadId).map(image => image.id));
      for (const image of before) if (!kept.has(image.id)) releasePreview(image.previewUrl);
      if(!delivery.id.startsWith('cloud:'))setDeliveries(previous=>reuseSyncValue(previous,mergeThreadDeliveries(previous,threadId,[delivery])));
    } catch (error) {
      if(driver)void agent.load();
      const failure = codexSendFailure(error,dispatched);
      if(driver&&submission)drafts.submissions.failed(threadId,submission.requestId);
      if(submission){drafts.current.fail(submission, failure.message, failure.uncertain);continuity.fail(threadId,submission.requestId,failure.message,failure.uncertain);preserveAccepted(threadId);}
    }
    finally { updateDrafts(value => value + 1);if(!localCodex)dispatchSyncEvent({type:'session.changed',app:'codex',threadId}); }
  };
  const retryReceipt=async(receipt:CodexDelivery)=>{
    if(!canSend||!driver&&!canSendNative||sessionOffline||workspaceSelected?.archived||retryingReceipt||receipt.threadId!==selectedId||!canRetryCodexDelivery(receipt)||getMessageRoutes().owner(receipt.threadId,receipt.requestId)==='cloud')return;
    if(driver&&drafts.submissions.blocks(receipt.threadId,steerTarget))return;
    if(legacyImages&&receipt.attachmentIds?.length){
      setDeliveryError(uiText('请更新主机上的云舱以发送图片。'));return;
    }
    if(driver?.provider==='zcode'&&!zcode.supported(receipt.zcodeSettings?.access)){
      setDeliveryError(uiText('此主机不支持之前选择的权限模式，请重新选择。'));return;
    }
    if(draft?.attempt?.requestId===receipt.requestId&&isCodexRetry(draft)){await sendMessage(receipt);return;}
    setRetryingReceipt(receipt.requestId);setDeliveryError('');
    const input={threadId:receipt.threadId,requestId:receipt.requestId,text:receipt.text,attachmentIds:receipt.attachmentIds,revision:0,...driver?{agent:driver.provider,model:receipt.model,zcodeSettings:receipt.zcodeSettings,steerTarget:receipt.steerTarget}:{}};
    if(driver){
      drafts.submissions.begin(input,true);
      continuity.preview(input,undefined,currentDetail??undefined);
      updateDrafts(value=>value+1);
    }
    try{
      const result=await dispatchCodexMessage(input);
      if(driver)drafts.submissions.observe(receipt.threadId,[result]);
      setDeliveries(previous=>reuseSyncValue(previous,mergeThreadDeliveries(previous,receipt.threadId,[result])));
      continuity.observe(receipt.threadId,[result]);preserveAccepted(receipt.threadId);
      getMessageRoutes().reconcile([result]);
    }catch(error){
      if(driver){
        drafts.submissions.failed(input.threadId,input.requestId);
        const failure=codexSendFailure(error,true);
        continuity.fail(input.threadId,input.requestId,failure.message,failure.uncertain);
        void agent.load();
      }
      setDeliveryError(errorText(error));
    }finally{setRetryingReceipt(null);if(driver)updateDrafts(value=>value+1);}
  };
  const flushImages=useCallback(async()=>{
    const uploads=imageSelections.current.take(uploadsReady.current);
    const documents=fileSelections.current.take(uploadsReady.current);
    await Promise.all([...uploads.map(async({threadId,id,file})=>{
      try {
        const attachment=await imageUploads.current.run(id,signal=>uploadCodexImage(file,signal,progress=>{
          if(!mounted.current)return;
          drafts.current.updateImageUploadProgress(threadId,id,progress);updateDrafts(value=>value+1);
        },threadId));
        if(!attachment||!mounted.current)return;
        drafts.current.completeImageUpload(threadId,id,attachment);
      } catch(error) {
        if(!mounted.current)return;
        drafts.current.failImageUpload(threadId,id,errorText(error));
      }
      updateDrafts(value=>value+1);
    }),...documents.map(async({threadId,id,file})=>{
      try{
        const document=await imageUploads.current.run(id,signal=>uploadUwDocument(threadId,file,signal,progress=>{
          if(!mounted.current)return;
          drafts.current.updateFileUploadProgress(threadId,id,progress);updateDrafts(value=>value+1);
        },'deferred'));
        if(!document||!mounted.current)return;
        const validated=validateDocument(document,threadId);
        drafts.current.completeFileUpload(threadId,id,validated);
        rememberDocument(validated);
      }catch(error){
        if(!mounted.current)return;
        drafts.current.failFileUpload(threadId,id,errorText(error));
      }
      updateDrafts(value=>value+1);
    })]);
  },[]);
  useEffect(()=>{if(ready&&!sessionOffline)void flushImages();},[ready,sessionOffline,flushImages]);
  const addImages = async (threadId: string, files: File[]) => {
    if (!mounted.current || !files.length) return;
    const error = validateCodexImageFiles(files, drafts.current.get(threadId).images.length);
    if (error) { drafts.current.setImageError(threadId, error); updateDrafts(value => value + 1); return; }
    // Selection is local and remains available while the remote connection recovers.
    for(const file of files){
      const id=crypto.randomUUID(),previewUrl=URL.createObjectURL(file);
      imagePreviews.current.add(previewUrl);
      drafts.current.beginImageUpload(threadId,{id,name:file.name,previewUrl,sourceFile:file});
      drafts.current.updateImageUploadProgress(threadId,id,{phase:'queued',loaded:0,total:file.size});
      imageSelections.current.add({id,threadId,file});
    }
    updateDrafts(value=>value+1);
    await flushImages();
  };
  const addFiles=async(threadId:string,files:File[])=>{
    if(!mounted.current||!files.length)return;
    const images=files.filter(isComposerImage),documents=files.filter(file=>!isComposerImage(file)),draft=drafts.current.get(threadId);
    const error=legacyImages&&images.length?'请更新主机上的云舱以发送图片。':validateCodexImageFiles(images,draft.images.length)||validateCodexDocumentFiles(documents,draft.files.length);
    if(error){drafts.current.setImageError(threadId,error);updateDrafts(value=>value+1);return;}
    for(const file of documents){
      const id=crypto.randomUUID();drafts.current.beginFileUpload(threadId,{id,name:file.name,sourceFile:file});
      drafts.current.updateFileUploadProgress(threadId,id,{phase:'queued',loaded:0,total:file.size});
      fileSelections.current.add({id,threadId,file});
    }
    // Queue the entire selection before any asynchronous work or session change.
    if(images.length)await addImages(threadId,images);
    else {updateDrafts(value=>value+1);await flushImages();}
  };
  const clipboard=useDraftClipboard({
    scope:selectedId??'',input:composerInput,images:draft?.images,files:draft?.files,
    disabled:!active||!currentDetail||currentDetail.session.archived||readingClipboard,
    addFiles:files=>{if(selectedId)void addFiles(selectedId,files);},
    edit:text=>{if(selectedId){drafts.current.edit(selectedId,text);updateDrafts(value=>value+1);}}
  });
  const retryUpload=(threadId:string,id:string,kind:'image'|'file')=>{
    if(!active||!mounted.current||currentDetail?.session.id!==threadId||currentDetail.session.archived)return;
    const file=drafts.current.retryUpload(threadId,id,kind);
    if(!file)return;
    const queue=kind==='image'?imageSelections:fileSelections;
    queue.current.add({threadId,id,file});
    updateDrafts(value=>value+1);
    void flushImages();
  };
  const removeFile=(threadId:string,id:string)=>{
    fileSelections.current.remove(id);imageUploads.current.cancel(id);drafts.current.removeFile(threadId,id);updateDrafts(value=>value+1);
  };
  const pasteImages = async () => {
    if (!active || !currentDetail || currentDetail.session.archived) return;
    const threadId = currentDetail.session.id;
    if (clipboardReadThreads.current.has(threadId)) return;
    clipboardReadThreads.current.add(threadId);
    drafts.current.setImageError(threadId, '');
    updateDrafts(value => value + 1);
    try {
      // Start the read inside the click gesture; keep its result with this session.
      const files = await readDraftImages(navigator.clipboard);
      if (files.length) await addImages(threadId, files);
      else drafts.current.setImageError(threadId, '剪贴板中没有可读取的图片，可用“添加图片”选择照片。');
    } catch (error) { drafts.current.setImageError(threadId, errorText(error)); }
    finally { clipboardReadThreads.current.delete(threadId); updateDrafts(value => value + 1); }
  };
  const removeImage = (threadId: string, id: string) => {
    const image = drafts.current.get(threadId).images.find(image => image.id === id);
    imageSelections.current.remove(id);imageUploads.current.cancel(id);
    drafts.current.removeImage(threadId, id);
    if (image) releasePreview(image.previewUrl);
    updateDrafts(value => value + 1);
  };
  const cancelCloudMessage=async(requestId:string)=>{try{await cloud.post('/api/cloud/cancel',{requestId});}catch(error){setDeliveryError(errorText(error));}};
  const addContext = async () => {
    if (!currentDetail || !isApplicationId(app) || contextLoading || !ready) return;
    setContextLoading(true); setContextError('');
    try {
      const result = await apiPost<{ text: string }>(applicationActionPath(app, 'context'), { sessionId: currentDetail.session.id });
      onImportContext(result.text);
    } catch (error) { setContextError(errorText(error)); }
    finally { setContextLoading(false); }
  };
  const directoryHost=useDirectoryHost(active&&workspaceMode&&!embeddedSession);
  const deliveryHistory=currentDetail&&currentDeliveries.length > 0 && <ComposerDeliveryHistory key={currentDetail.session.id}>
      <ol>{currentDeliveries.slice(0,10).map(delivery=><li key={delivery.id}>
        <div><strong>{canRetryCodexDelivery(delivery)?uiText('未发送'):uiText(deliveryLabels[delivery.status],transport.name)}</strong><time>{dateTime(delivery.updatedAt)}</time></div>
        {delivery.text&&<p>{delivery.text}</p>}
        {!!delivery.attachmentIds?.length&&<p>{uiText(delivery.attachmentIds.length===1?'1 张图片':'{0} 张图片',delivery.attachmentIds.length)}</p>}
        {delivery.error&&(driver||delivery.status!=='delivery_unknown')&&<p className="delivery-error">{agentNotice(delivery.error)}</p>}
        {canRetryCodexDelivery(delivery)&&getMessageRoutes().owner(delivery.threadId,delivery.requestId)!=='cloud'&&
          <button type="button" className="button" disabled={!canSend||!driver&&!canSendNative||sessionOffline||workspaceSelected?.archived||!!retryingReceipt} onClick={()=>void retryReceipt(delivery)}>
            {retryingReceipt===delivery.requestId?uiText('正在提交…'):uiText('重试发送')}
          </button>}
      </li>)}</ol>
      {deliveryError&&<p role="alert">{agentNotice(deliveryError)}</p>}
  </ComposerDeliveryHistory>;
  const compactSessionTools=chenTools&&(managed||app==='codex')&&!!selectedId&&workspaceSelected?.executionDriver!=='codex-server';
  const sessionWindows=useOptionalToolWindows();
  const mspaceDock=useContext(MspaceDockContext);
  // Standalone sessions and collaboration frames have no 找功能 menu.
  const hasFinder=!!useContext(TownFunctionContext);
  const phoneSessionBar=!!usePhoneSessionToolbar()||phoneDetail;
  const interactionCount=workspaceSelected?.pendingInteractionCount??currentDetail?.session.pendingInteractionCount;
  const compactHeader=hasFinder&&compactDetails&&sessionOnly&&compactSessionTools&&currentDetail?.nativeInference?.binding!=='needs-restore'&&(!cloudEnabled||manualDirect||remoteConnection.connected);
  const openSessionSettings=!hasFinder&&(managed||app==='codex')&&currentDetail&&draft&&sessionWindows
    ?()=>sessionWindows.open({kind:'session-settings',owner:{computerBase:computerBasePath(),threadId:currentDetail.session.id,sessionTitle:currentDetail.session.title}})
    :undefined;
  const sessionShortcuts=<>
    {app==='codex'&&selectedId&&<SessionInteractionsButton threadId={selectedId} count={interactionCount}/>}
    {openSessionSettings&&<button className="icon-button" type="button" aria-label={uiText('会话设置')} title={uiText('会话设置')} onClick={openSessionSettings}><Icon name="settings" size={17}/></button>}
  </>;
  const pagePrompt=<HumanBrowserInbox ready={active&&ready&&!sessionOffline} sessionId={workspaceSelected?.id}/>;
  const sessionTools=!phoneSessionBar&&<>
    {!compactSessionTools&&<button className="icon-button" title={uiText('刷新会话历史')} aria-label={uiText('刷新会话历史')} onClick={refreshHistory}><Icon name="refresh"/></button>}
    {!mspaceDock&&sessionShortcuts}
  </>;
  const resumeId=currentDetail?.session.sourceId??currentDetail?.session.id;
  const canResume=app==='codex'&&application.canLaunchOriginal===false&&resumeId&&/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(resumeId);
  const sessionActions=currentDetail?{
   tools:<div className="session-actions button-row">
    {app==='codex'&&(application.canLaunchOriginal===false?canResume&&<details><summary>{uiText('在主机终端继续')}</summary><code>codex resume {resumeId}</code></details>:
     <button className="button" disabled={!ready || actions.pending} onClick={() => void actions.launch('open', currentDetail.session.id)}><Icon name="external" size={14}/>{uiText('在 Codex 中查看')}</button>)}
    {isApplicationId(app)&&<button className="button" disabled={contextLoading || !ready || !currentDetail.session.capabilities.read} onClick={() => void addContext()}><Icon name="plus" size={13}/>{contextLoading ? uiText('整理上下文…') : uiText('复制到云舱草稿')}</button>}
   </div>,
   fork:app==='codex'&&<>{forkButton}{fork.notice&&<p role="status">{uiText(fork.notice)}</p>}</>
  }:undefined;
  const sessionInfo=currentDetail&&<SessionInfo app={app} name={driver?.name??application.name} detail={currentDetail}>{sessionActions?.tools}{sessionActions?.fork}</SessionInfo>;
  const sourceNote = workspaceMode?'项目和会话保存在 App；进入会话后，在会话设置中选择 Agent、模型、强度和协作处理方式。':app === 'codex' ? '会话目录来自这台电脑上的 Codex。选择项目下的原会话，把要求发送给该会话的 Codex，并在这里同步查看回复。' : '查看主机上已保存的 ZCode 会话。';

  const DirectoryTools=directoryHost?'details':'div';
  const directory=<aside className={`sidebar ${sidebarOpen ? 'open' : ''}`} aria-label={uiText('{0} 会话目录', application.name)}>
      <MobileApplicationSwitcher compact onChoose={()=>setSidebarOpen(false)}/>
      <DirectoryTools className="directory-tools">{directoryHost&&<summary>{uiText('目录工具')}</summary>}
      <div className="source-sidebar-head"><div className="brand"><>{workspaceMode?<Icon name="folder" size={25}/>:<ApplicationMark app={directoryApp} small/>}</><div><strong>{workspaceMode?uiText('项目与会话'):application.name}</strong><small>{workspaceMode?uiText('App 工作区'):uiText('你的原应用会话')}</small></div></div>
      {directoryApp==='codex'&&<CodexAccountSettings active={active} online={ready&&!sessionOffline}/>}
      {directoryApp==='codex'&&(application.canLaunchOriginal===false?<details><summary>{uiText('在主机终端继续')}</summary><code>codex</code></details>:
       <button className="source-primary" aria-label={uiText('打开 Codex')} title={uiText('打开 Codex')} disabled={!ready || actions.pending} onClick={() => void actions.launch('open')}><Icon name="chat" size={16}/>{uiText('打开 Codex')}<Icon name="external" size={12}/></button>)}
      </div>
      <div className="sidebar-divider"/>
      <div className="sidebar-search-controls">
      <label className="search"><Icon name="search" size={13}/><input value={search} onChange={event => setSearch(event.target.value)} placeholder={uiText('搜索 {0} 会话…', application.name)} aria-label={uiText('搜索 {0} 会话', application.name)}/>{search && <button aria-label={uiText('清除搜索')} onClick={() => setSearch('')}><Icon name="close" size={11}/></button>}</label>
      <label className="archive-filter"><span>{uiText('范围')}</span><select aria-label={uiText('{0} 会话归档范围', application.name)} value={archived} onChange={event => setArchived(event.target.value as ArchivedFilter)}><option value="all">{uiText('全部会话（含归档）')}</option><option value="false">{uiText('未归档')}</option><option value="true">{uiText('已归档')}</option></select></label>
      <button className="icon-button sidebar-refresh" title={uiText('刷新 {0} 会话', application.name)} aria-label={uiText('刷新 {0} 会话', application.name)} onClick={() => {workspaceNav.refresh();setRefreshKey(key => key + 1);}}><Icon name="refresh" size={16}/></button>
      </div>
      </DirectoryTools>
      {directoryApp === 'codex' ? <CodexSessionMenu online={active&&!!canSendNative&&!sessionOffline} active={active} selectedId={selectedId} onCreated={acceptCreatedSession} onRenamed={sessionRenamed} onDeleted={sessionDeleted}>{usingAppWorkspace ? <AppWorkspaceSidebar directory={workspaceNav.directory} selected={workspaceSelected} onSelect={selectAppSession} search={search} archived={archived} loading={workspaceNav.loading} error={workspaceNav.error} online={ready&&!sessionOffline} onChanged={()=>workspaceNav.refresh()} onCreated={appSessionCreated} selectionVersion={workspaceNav.selectionVersion} viewedSession={canMarkViewed?currentDetail:null}/> : <CodexSidebar eventDriven={workspaceMode} creation={{online:ready&&!sessionOffline,cwd:currentDetail?.session.cwd??'',onChanged:()=>{setRefreshKey(value=>value+1);if(cloudEnabled)void cloud.refresh();},onCreated:acceptCreatedSession}} search={search} archived={archived} refreshKey={refreshKey} active={active&&!sessionOffline} selectedId={selectedId} onSelect={selectSession} offlineThreads={!ready||sessionOffline?offlineThreads:undefined} viewedSession={canMarkViewed?currentDetail:null}/>}</CodexSessionMenu> : <div className="session-list">
        {sessions.loading && !sessions.page && <div aria-label={uiText('正在加载会话')}><div className="skeleton"/><div className="skeleton"/><div className="skeleton"/></div>}
        {sessions.page?.items.filter(session => session.provider === app).map(session => <button key={session.id} className={`session-entry ${selectedId === session.id ? 'selected' : ''}`} onClick={() => selectSession(session.id)} title={`${session.title}\n${session.cwd}\n${session.id}`}><span className={`session-entry-icon ${app}`}>Z</span><span className="session-entry-copy"><span className="session-entry-title">{session.title || uiText('未命名会话')}</span><span className="session-entry-sub"><span>{folderName(session.cwd)}{session.archived ? uiText(' · 已归档') : ''}</span><span>{shortDate(session.updatedAt)}</span></span></span></button>)}
        {!sessions.loading && sessions.page?.items.length === 0 && <p className="sidebar-empty">{search ? uiText('没有匹配的会话。换个关键词试试。') : uiText('尚未发现可读取的 {0} 本地会话。', application.name)}</p>}
        {sessions.error && <div className="sidebar-empty sidebar-error" role="alert">{uiText(sessions.error)}<button className="more-button" onClick={() => setRefreshKey(key => key + 1)}>{uiText('重新加载')}</button></div>}
        {sessions.page && sessions.page.items.length < sessions.page.total && <button className="more-button" disabled={sessions.loading || sessions.loadingMore} onClick={() => void sessions.loadMore()}>{sessions.loadingMore ? uiText('正在加载…') : uiText('更多会话 · {0} / {1}', sessions.page.items.length, sessions.page.total)}</button>}
      </div>}
      {app !== 'codex' && sessions.page && <p className="session-scope">{uiText('已载入 ')}{sessions.page.items.length} / {sessions.page.total}{uiText(' 条')}<br/>{sessions.page.scope}</p>}
      <div className="source-footer"><span className="status-dot"/><span>{workspaceMode?uiText('App 项目与会话'):uiText('{0} 本地历史', application.name)}<br/><small>{workspaceMode?uiText('Agent 负责执行，记录保存在 App'):uiText('原应用中的会话是最新依据')}</small></span></div>
    </aside>;
  const sessionMenu=<button className="icon-button mobile-menu" aria-label={uiText('打开 {0} 会话目录', application.name)} onClick={() => setSidebarOpen(true)}><Icon name="menu"/></button>;
  return <div className={`app application-workspace${sessionOnly?' session-only':''}`} data-phone-detail={phoneDetail||undefined}>
    {sidebarOpen && <button aria-label={uiText('关闭会话目录')} className="drawer-backdrop sidebar-backdrop" onClick={() => setSidebarOpen(false)}/>}
    {!embeddedSession&&(directoryHost?createPortal(directory,directoryHost):directory)}
    <main className="main">
      <OfficeTitleMenu session={usingAppWorkspace&&active?workspaceSelected??undefined:undefined} online={ready&&!sessionOffline}>
      <SessionArchiveNotice session={workspaceSelected} online={active&&ready&&!sessionOffline}/>
      {workspaceSelected?.executionDriver==='codex-server'?<CodexServerWorkspace archived={workspaceSelected.archived} key={workspaceSelected.id} sessionId={workspaceSelected.id} embedded active={active} ready={ready&&!sessionOffline}/>:workspaceSelected?.agent==='deepseek'?stableWorkspace?null:<RoomMainSession key={workspaceSelected.id} session={workspaceSelected} active={active} ready={ready&&!sessionOffline} onMenu={sessionOnly?undefined:()=>setSidebarOpen(true)} onOpenSession={async id=>{const directory=await readSharedWorkspaceDirectoryOnce();const record=directory.sessions.find(s=>s.id===id);if(!record||record.projectId!==workspaceSelected.projectId)throw Error('执行会话暂不可读取，请刷新。');workspaceNav.upsert(record);if(onOpenWorker)onOpenWorker(record);else if(sessionOnly&&onOpenThread&&record.nativeThreadId)onOpenThread(record.nativeThreadId);else selectAppSession(record);}}/>:<>
      <WorkspaceToolbarSection active={active}><header className="topbar" data-compact-session={compactHeader||undefined}>{(managed||app==='codex')&&selectedId&&<SessionUploadIndicator threadId={selectedId} header/>}
        {!phoneDetail&&<>{!phoneSessionBar&&sessionMenu}
          <div className="topbar-title"><div className="eyebrow">{driver?.name??application.name} <span>/</span> {workspaceMode?'Agent · '+(driver?.name??'GPT'):app === 'codex' ? uiText('原会话同步') : uiText('本地会话历史')}</div><SessionTitle id={workspaceSelected?.id} title={workspaceSelected?.title || currentDetail?.session.title || uiText('{0} 会话', driver?.name??application.name)}/></div>
        </>}
        <div className="topbar-controls">{cloudEnabled&&!manualDirect&&<span className="cloud-offline-badge" role="status">{`● ${uiText(remoteConnection.label)}`}</span>}<span className={currentDetail?.nativeInference?.binding==='needs-restore'?'pill muted native-inference-warning':'pill muted'} role={currentDetail?.nativeInference?.binding==='needs-restore'?'status':undefined}>{driver?uiText(agent.busy?'正在检测…':antigravity&&recheckAccess?'仅查看':agent.ready?'已连接':'未连接'):app === 'codex' ? currentDetail?.nativeInference?.binding==='needs-restore' ? uiText('Mini 推理待恢复') : bridge?.canSend ? uiText('原会话通道已连接') : uiText('可读取历史') : uiText('本地记录')}</span>{sessionTools}</div>
      </header></WorkspaceToolbarSection>
      <div className="main-body" ref={historyScroll.viewportRef}><div className="page-content application-content" ref={historyScroll.contentRef}>
        {actions.error && <ErrorNotice>{uiText(actions.error)}</ErrorNotice>}{actions.notice && <p className="launch-notice" role="status">{uiText(actions.notice)}</p>}
        {workspaceMode&&!usingAppWorkspace&&<p className="launch-notice" role="status">{workspaceNav.supported===false?workspaceNav.error:uiText('App 项目服务暂时不可达，已保存的项目和选择会继续保留。')}</p>}
        {currentDetail?.workspace?.recordUrl&&<p>{uiText('保存记录的元信息较大，显示摘要。')}<RemoteDownload path={currentDetail.workspace.recordUrl} download>{uiText('下载完整会话记录')}</RemoteDownload></p>}
         {currentDetail?.workspace?.source==='saved'&&!currentDetail.session.archived&&<p className="launch-notice" role="status">{canSendNative?uiText('历史记录暂未刷新，已保存的内容和草稿保留；仍可发送消息。'):uiText('正在显示 App 已保存的会话记录，等待 Agent 恢复连接。')}</p>}
        {workspaceSelected&&!driver&&!workspaceSelected.nativeThreadId?<PendingAppSession key={workspaceSelected.id} session={workspaceSelected} online={ready&&!sessionOffline&&!workspaceSelected.archived} onConnected={appSessionCreated}/>:!selectedId ? <div className="application-welcome">{workspaceMode?<Icon name="folder" size={40}/>:<ApplicationMark app={directoryApp}/>}<div className="welcome-kicker">{application.name.toUpperCase()} WORKSPACE</div><h2>{workspaceMode?uiText('从项目开始，选择 Agent 协作'):uiText('继续你在 {0} 的工作', application.name)}</h2><p>{uiText(sourceNote)}</p><div className="button-row">
          {app==='codex'&&<button className="button" disabled={!ready || actions.pending} onClick={() => void actions.launch('open')}><Icon name="external" size={14}/>{uiText('打开 Codex')}</button>}
          <button className="button mobile-menu" onClick={() => setSidebarOpen(true)}><Icon name="sessions" size={14}/>{uiText('选择会话')}</button>
        </div>
        {app==='codex'&&<div className="connection-card"><Icon name="sessions" size={20}/><div>
          <h3>{workspaceMode?uiText('从左侧选择项目或创建会话'):uiText('从左侧选择一段原会话')}</h3>
          <p>{workspaceMode?uiText('已有项目与会话会保留原名称和绑定。新会话先保存在 App，再由所选 Agent 接管交互。'):uiText('例如搜索「日常」，确认项目是 nrpy-main，再在下方输入要求。消息会送到这一个原会话，回复也会同步回这里。')}</p>
          <p>{bridge?.reason || uiText('正在检查 Codex 原会话连接…')}</p>
        </div></div>}</div> : <>
          {detailError && (!currentDetail||driver) && !sessionOffline && <ErrorNotice>{agentNotice(detailError)}</ErrorNotice>}
          {!currentDetail && !sessionOffline && (detailLoading || embeddedSession && !detailError) &&
            <p className="loading-note" role="status">{uiText('正在读取 ')}{driver?.name??application.name}{uiText(' 会话历史…')}</p>}
          {embeddedSession && !currentDetail && !sessionOffline && selectedId &&
            <button type="button" className="secondary" onClick={()=>detailRefresh.current()}>{uiText('重试读取会话')}</button>}
          {contextError&&<ErrorNotice>{agentNotice(contextError)}</ErrorNotice>}
          {connectionHint&&!draft?.error&&<p role="status">{connectionHint}</p>}
          {driver&&agent.ready&&agent.resume&&!detailError&&!presentedDetail?.items.length&&!draft?.error&&!draft?.pending&&currentDetail?.session.state!=='running'&&
            <p role="status">{!writableAgent?uiText('请先关联已有的 {0} 会话。',driver.name):!workspaceSelected?.desktopLinked?agent.firstMessage:agent.hint}</p>}
          {!compactDetails&&!detailsInUw&&sessionInfo}
          {!compactDetails&&currentDetail&&<div className="history-header"><h3>{driver?.name??application.name}{uiText(' 会话历史')}</h3><span>{uiText('已读取 ')}{expandActivityItems(currentDetail.items).length}{uiText(' 条')}{currentDetail.totalItems !== null ? uiText(' / 共 {0} 条记录', currentDetail.totalItems) : uiText(' · 总量未提供')}</span></div>}
        </>}
        {!viewingHistory&&app==='codex'&&currentDetail?.historyPage&&<div className="history-page-control" aria-live="polite">
          {currentDetail.historyPage.hasMore?<button type="button" className="button" disabled={older.loading||!ready||sessionOffline||!historyCache.peek(app,selectedId!)?.history} onClick={()=>void loadOlder()}>{older.loading?(historyNeedsContext?uiText('正在补齐消息…'):uiText('正在加载更早消息…')):older.error?uiText('重试加载更早消息'):historyNeedsContext?uiText('补齐这段消息'):uiText('加载更早消息')}</button>:<p>{uiText('已到最早的消息')}</p>}
          {historyPages?.hasGaps&&!historyNeedsContext&&!older.loading&&<p>{uiText('中间还有未加载的消息，可继续加载补齐。')}</p>}
          {older.error&&<p role="alert">{uiText(older.error)}</p>}
        </div>}
        {viewingHistory&&<HistorySearchView key={viewingHistory.requestId} target={viewingHistory} active={active&&ready} onClose={()=>{setSearchView(null);requestAnimationFrame(historyScroll.jumpToLatest);}}/>}
        {historyCache.mountedEntries(app,selectedId).filter(entry=>!embeddedSession||entry.id===selectedId||
          retainHistory&&!isPairedRoomAccess()&&directoryRef.current?.sessions.some(record=>record.nativeThreadId===entry.id)).map(cached=>({...cached,detail:cached.detail??offlineDetails[cached.id]??(cached.id===selectedId?currentDetail:null)})).map(entry=>({...entry,detail:entry.detail&&entry.id===selectedId?presentedDetail:entry.detail})).map(entry=>entry.detail&&<div key={entry.key} hidden={entry.id!==selectedId||!!viewingHistory} data-session-history={entry.key}>
          {entry.detail.items.length ? entry.app==='codex'||isManagedSessionAgent(entry.app)
            ? <UwConversation application={entry.app} detail={entry.detail} inlinePending={inlinePending&&!!controlsTarget&&entry.id===selectedId} active={active&&entry.id===selectedId&&!viewingHistory}/>
            : <div data-location-app={entry.app} data-location-session={entry.detail.session.id}><UwDocumentScope.Provider value={entry.id}><SessionConversation items={entry.detail.items} application={entry.app}/></UwDocumentScope.Provider></div>
            : !nativeActivity&&!draft?.error&&<div className="empty-state"><Icon name="chat" size={27}/><p>{uiText('此会话目前没有可读取的消息。')}<br/>{agentNotice(entry.detail.coverageNote)}</p></div>}
          {entry.id===selectedId&&!viewingHistory&&sessionMessaging&&draft&&<>
            <NativeActivityStatus activity={nativeActivity} name={driver?.name}/>
            <SessionDeliveryFeedback detail={entry.detail} draft={draft} agent={driver?.name} connectionHint={connectionHint} latest={currentDeliveries[0]}
              returned={drafts.current.unsubmitted(entry.id)}
              restore={requestId=>{drafts.current.restoreUnsubmitted(entry.id,requestId);updateDrafts(value=>value+1);}}/>
          </>}
          {compactDetails?!detailsInUw&&entry.id===selectedId&&!viewingHistory&&<details className="history-bottom session-details">
            <summary>{uiText('会话详情')}</summary>
            {sessionInfo}
            <p>{uiText('已读取 ')}{expandActivityItems(entry.detail.items).length}{uiText(' 条')}{entry.detail.totalItems!==null?uiText(' / 共 {0} 条记录', entry.detail.totalItems):uiText(' · 总量未提供')} · {dateTime(entry.detail.observedAt)} · {uiText(coverageNames[entry.detail.coverage])}</p>
          </details>:<p className="history-bottom">{uiText('本次读取 ')}{dateTime(entry.detail.observedAt)} · {uiText(coverageNames[entry.detail.coverage])}</p>}
        </div>)}
        {inlinePending&&<div className="conversation-pending" ref={setControlsTarget}/>}
      </div></div>
      {!viewingHistory&&historyScroll.paused && <div className="conversation-jump-row"><button type="button" aria-label={uiText('回到最新消息')} onClick={historyScroll.jumpToLatest}><Icon name="arrow" size={14}/>{uiText('回到最新')}</button></div>}
      {app==='codex'&&<div ref={setQueueTarget} className="codex-inline-queue-host">{cloudEnabled&&<CloudPendingMessages messages={cloudMessages} shown={cloudMessages.length?new Set(presentedDetail?.items.flatMap(item=>item.role==='user'&&item.clientRequestId?[item.clientRequestId]:[])):undefined} offline={cloud.offline} onCancel={id=>void cancelCloudMessage(id)}/>}</div>}
      {!driver&&app!=='codex'&&pagePrompt}
      {(managed||app==='codex') && currentDetail && !currentDetail.session.archived && draft && <section className="codex-composer-wrap" aria-label={driver?uiText('发送到 {0}',driver.name):uiText('发送到 Codex 原会话')}>
        {cloudEnabled&&!manualDirect&&remoteConnection.detail&&!remoteConnection.connected&&<p className="codex-bridge-status" role="status"><span className="status-dot offline"/>{uiText(remoteConnection.detail)}</p>}
        {pagePrompt}
        <ComposerDropForm {...clipboard.events} uploadThreadId={ready&&!sessionOffline?currentDetail.session.id:undefined} key={currentDetail.session.id} className={chenTools?'composer codex-composer session-composer':'composer codex-composer compact-composer'} disabled={!active||currentDetail.session.archived} onFiles={files=>void addFiles(currentDetail.session.id,files)} onDropError={message=>{drafts.current.setImageError(currentDetail.session.id,message);updateDrafts(value=>value+1);}} onSubmit={event => { event.preventDefault(); void sendMessage(); }}>
          {clipboard.tools}
          <CodexDraftImages active={active} viewport={historyScroll.viewport} offline={!ready||sessionOffline} pick={clipboard.pick} threadId={currentDetail.session.id} images={draft.images} onRetry={active&&!currentDetail.session.archived?id=>retryUpload(currentDetail.session.id,id,'image'):undefined} onRemove={id => removeImage(currentDetail.session.id, id)}/>
          <CodexDraftFiles offline={!ready||sessionOffline} pick={clipboard.pick} files={draft.files} onRetry={active&&!currentDetail.session.archived?id=>retryUpload(currentDetail.session.id,id,'file'):undefined} onRemove={id=>removeFile(currentDetail.session.id,id)}/>
          {unavailableModel&&!managedSettingsDisabled&&<p role="alert">{uiText('所选模型已不可用，请重新选择。')}</p>}
          {imageError&&<p className="codex-image-upload-error" role="alert">{uiText(imageError)}</p>}
          <input ref={imagePicker} type="file" multiple hidden aria-label={driver?uiText('选择图片或文件'):uiText('选择要发给 Codex 的图片或文件')} onChange={event => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            const threadId = imagePickerThread.current;
            imagePickerThread.current = null;
            if (threadId) void addFiles(threadId, files);
          }}/>
          <div className={chenTools?'session-compose-row':`codex-compose-input-row compact-composer-row${hasDraft ? ' has-content' : ''}`}>
          <SessionDraftInput input={composerInput} drafts={drafts} threadId={currentDetail.session.id} active={active}
            aria-label={driver?uiText('给 {0} 发送消息',driver.name):uiText('给 Codex 会话 {0} 发送消息', currentDetail.session.title || uiText('未命名会话'))} placeholder={chenTools?undefined:uiText('发送消息…')}
            onKeyDown={event => { if (shouldSendOnEnter(event.nativeEvent, false)) { event.preventDefault(); void sendMessage(); } }} rows={1}/>
          <div className={chenTools?'session-compose-toolbar':'composer-bottom'}>
            <ComposerTools key={currentDetail.session.id} voice={!driver&&<CodexVoiceChat threadId={currentDetail.session.id} title={currentDetail.session.title||uiText('Codex 会话')} disabled={!active||!canSendNative||sessionOffline||!!workspaceSelected?.archived||currentDetail.session.archived||currentDetail.workspace?.source==='saved'||!!currentDetail.nativeInference||isPairedRoomAccess()}/>} className={chenTools?'':'codex-compose-actions'}>
              <FileCenterButton compact={!chenTools} localDisabled={currentDetail.session.archived} pickLocal={()=>{imagePickerThread.current=currentDetail.session.id;imagePicker.current?.click();}}
               threadId={currentDetail.session.id} title={currentDetail.session.title||uiText(driver?'未命名会话':'Codex 会话')} drafts={drafts.current} changed={()=>updateDrafts(n=>n+1)} disabled={!active||!ready||sessionOffline||currentDetail.session.archived||!!workspaceSelected?.archived||draft.pending||!!draft.attempt}/>
              <button data-prepare-upload className={chenTools?undefined:'icon-button'} type="button" aria-label={readingClipboard ? uiText('正在读取剪贴板图片') : uiText('粘贴图片')} title={uiText(legacyImages?'请更新主机上的云舱以发送图片。':'从剪贴板粘贴图片')} disabled={legacyImages||currentDetail.session.archived || readingClipboard || draft.images.length >= CODEX_IMAGE_LIMIT} onClick={() => void pasteImages()}>{chenTools?<Icon name={readingClipboard?'refresh':'paste'} size={20}/>:<><span className="codex-paste-icon"><Icon name={readingClipboard ? 'refresh' : 'copy'} size={18}/></span><span className="codex-paste-label">{readingClipboard ? uiText('读取中…') : uiText('粘贴图片')}</span></>}</button>
              {!chenTools&&<span className="codex-composer-hint">{uiText('Enter 发送 · Shift + Enter 换行 · 可拖入图片或文件')}</span>}
            </ComposerTools>
            {nativeZCode?<ZCodeComposerSettings state={zcode} inline={chenTools} disabled={managedSettingsDisabled}/>
              :driver&&(antigravity||writableAgent&&!!agent.connection?.models.length)?<div className={chenTools?'composer-setting-group':'codex-session-settings-fields'}>
              <ComposerSetting label={uiText('模型')} icon={chenTools?'chip':undefined}
                hint={nextTurnHint??(antigravity&&agent.connection?.antigravityModelIds===false?uiText('重新打开主机上的 Antigravity，即可加载更多模型和思考强度。'):
                  mode?.id.startsWith('gemini-')?uiText('所选模型不可用时，Antigravity 可能改用 Flash。'):undefined)}
                value={modelOption?.name??(unavailableModel?mode?.id??selectedModel:uiText('主机默认'))}>
              <select aria-label={uiText('模型')} value={unavailableModel?'unavailable':modelOption?.id??''} disabled={modelDisabled||!agent.connection?.models.length&&!unavailableModel}
              onChange={e=>{
                const next=agent.connection?.models.find(item=>item.id===e.target.value);
                setAgentModel(e.target.value,mode?.level&&next?.reasoningLevels?.includes(mode.level)?mode.level:undefined);
              }}>
              {nextTurnHint&&<option disabled value="next-turn">{uiText('下轮生效')}</option>}
              {unavailableModel&&<option value="unavailable" disabled>{mode?.id??selectedModel}</option>}
              <option value="">{uiText('主机默认')}</option>
              {agent.connection?.models.map(model=><option key={model.id} value={model.id}>{model.name}</option>)}
              </select>
              </ComposerSetting>
              {driver.provider==='antigravity'&&<>
                <ComposerSetting label={uiText('思考强度')} icon={chenTools?'gauge':undefined} hint={nextTurnHint} value={effortText}>
                  <select aria-label={uiText('思考强度')} value={mode?.level??''}
                    disabled={modelDisabled||!modelOption?.reasoningLevels?.length}
                    onChange={e=>modelOption&&setAgentModel(modelOption.id,e.target.value)}>
                    {nextTurnHint&&!!modelOption?.reasoningLevels?.length&&<option disabled value="next-turn">{uiText('下轮生效')}</option>}
                    {modelOption?.reasoningLevels?.length?modelOption.reasoningLevels.map(level=>
                      <option key={level} value={level}>{effortLabel(level,true)}</option>):<option value="">{effortText}</option>}
                  </select>
                </ComposerSetting>
                <AntigravityPermissions key={currentDetail.session.id} disabled={antigravityControlsDisabled}
                  canRequestRead={!managedSettingsDisabled} mismatch={agent.connection?.antigravityFolderMismatch} icon={chenTools} cwd={currentDetail.session.cwd}/>
              </>}
            </div>:!driver&&chenTools&&<SessionSettingsControls inline state={composerSettings}/>}
            {deliveryHistory}
            <ComposerTurnActions hasDraft={hasDraft} controlLast={pauseSupported&&!driver} stop={pausedTurnId?
              <ContinueNativeTurn key={currentDetail.session.id+':resume:'+pausedTurnId} threadId={currentDetail.session.id} turnId={pausedTurnId}
                disabled={!canSend||!canStopTurn||!!detailError||draft.awaitingConfirmation||sessionOffline}
                onRefresh={()=>detailRefresh.current()}/>:driver?writableAgent&&driver.stop&&currentDetail.session.capabilities.interrupt&&<button type="button" className="native-turn-stop session-compose-send"
              aria-label={uiText('停止任务')} disabled={!!stopping||!active||!ready} onClick={()=>void stopAgent()}><Icon name="stop" size={20}/></button>:stopTurnId&&
              <StopNativeTurn pause={pauseSupported} key={currentDetail.session.id+':'+stopTurnId} threadId={currentDetail.session.id}
                turnId={stopTurnId} onRefresh={()=>detailRefresh.current()}/>}>
              <ComposerSubmitButton className={chenTools?'codex-send-button session-compose-send':'button primary codex-send-button compact-send'} aria-label={sendLabel} title={sendLabel} disabled={!canSend || unsupportedImages || !canSubmitCodexDraft(draft)}><Icon name={checkingSend?'refresh':'arrow'} size={chenTools?20:18}/>{!chenTools&&<><span className="codex-send-label">{sendLabel}</span><span className="compact-send-label">{checkingSend ? uiText('核对') : draft.error&&isCodexRetry(draft) ? uiText('重试') : uiText('发送')}</span></>}</ComposerSubmitButton>
            </ComposerTurnActions>
          </div>
          </div>
        {!chenTools&&<div className="codex-composer-footer">
          <div className="codex-project-address" title={currentDetail.session.cwd || undefined} aria-label={uiText('项目地址：{0}', currentDetail.session.cwd || uiText('未提供'))}><Icon name="folder" size={12}/><span>{currentDetail.session.cwd || uiText('项目地址未提供')}</span></div>
          {currentDetail.session.model && <span className="codex-model" title={currentDetail.session.model}>{currentDetail.session.model}</span>}
        </div>}
        </ComposerDropForm>
      </section>}
      {(managed||app==='codex')&&workspaceSelected?.executionDriver!=='codex-server'&&<FloatingUw
        sessionActions={sessionActions} composerSettings={chenTools&&nativeComposer?composerSettings:undefined}
        autoOpen={uwRequest??(workflowRequest?.openUw&&selectedId===workflowRequest.threadId?{id:workflowRequest.id,tab:workflowRequest.openUw}:undefined)}
        selectedThreadId={managed?null:selectedId} appSession={workspaceSelected} detail={presentedDetail} deliveries={currentDeliveries}
        controlsTarget={inlinePending?controlsTarget:null} queueTarget={app==='codex'?queueTarget:null}
        onQueueObserved={observeQueue} onQueueAccepted={acceptQueue}
        active={active} ready={ready&&!sessionOffline} onSettingsBusy={(id,busy)=>setSettingsBusy(previous=>busy?id:previous===id?null:previous)}
        onSelectSession={()=>setSidebarOpen(true)}/>}
      </>}
      </OfficeTitleMenu>
    </main>
  </div>;
}
