import {ownWorkspaceValue,parentWorkspaceValue,subscribeWorkspaceOwner} from './workspace-read-runtime';
import {attachConnectionDiagnostics,recordConnectionDiagnostic} from './connection-diagnostics';
import {watchWorkspaceService} from './workspace-service';
import {APP_SURFACE_CHANGE,appIsForeground} from './app-surface-visibility';
import {mergeMessagePage,prependMessagePage,type MessagePage} from './message-pages';
import {subscribeRemote,publishRemoteEvent} from './remote-transport';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Bootstrap, SessionPage } from '../shared/types';
import {isPairedRoomAccess,directSelected,getDirectController,setDirectActive,cancelRemoteTransfers} from './api';
import { apiGet, apiServiceBootstrap, ApiResponseError, errorText, serviceEventsUrl, setToken } from './api';
import { acceptCloudServiceEvent, SERVICE_RECONNECT_EVENT, serviceRetryDelay } from './service-connection';
import { readSessionPrefix } from './session-pages';
import { sessionListPath, type ArchivedFilter, type LocalApplicationId } from './application-routing';
import { subscribeSyncEvents, dispatchSyncEvent, dispatchSyncReconnect } from './sync-events';
import {captureAccessCheck} from './api';

type ServiceState=ReturnType<typeof useOwnService>;
type SharedService={direct:()=>boolean;get:()=>ServiceState;subscribe:(listener:()=>void)=>()=>void;publish:(value:ServiceState)=>void;events:(listener:(event:unknown)=>void)=>()=>void};
const noSubscription=()=>()=>{},noSnapshot=()=>undefined;
/** An authenticated Office document borrows the live host connection, not a saved authorization. */
export function useService(){
 const candidate=directSelected()?undefined:parentWorkspaceValue<SharedService>('service'),parent=candidate&&!candidate.direct()?candidate:undefined;
 const local=useOwnService(!parent);
 const subscribe=useCallback((listener:()=>void)=>parent?subscribeWorkspaceOwner(parent.subscribe,listener):noSubscription(),[parent]);
 const shared=useSyncExternalStore(subscribe,parent?.get??noSnapshot,parent?.get??noSnapshot);
 const source=!parent?ownWorkspaceValue<SharedService>('service',()=>{
  let value=local;const listeners=new Set<()=>void>();
  return {direct:directSelected,get:()=>value,subscribe:listener=>{listeners.add(listener);return()=>{listeners.delete(listener);};},publish:next=>{value=next;for(const listener of listeners)listener();},events:listener=>{
   const stops=[subscribeSyncEvents('directory','*',()=>listener({type:'directory.changed'})),subscribeSyncEvents('session','*',threadId=>listener({type:'session.changed',app:'codex',threadId})),subscribeSyncEvents('documents','*',threadId=>listener({type:'documents.changed',threadId})),subscribeSyncEvents('session-deleted','*',threadId=>listener({type:'session.deleted',app:'codex',threadId}))];return()=>stops.forEach(stop=>stop());
  }};
 }):undefined;
 useLayoutEffect(()=>{if(source)source.publish(local);else if(shared?.data)setToken(shared.data.csrfToken);});
 useEffect(()=>parent?subscribeWorkspaceOwner(()=>parent.events(dispatchSyncEvent),dispatchSyncReconnect):undefined,[parent]);
 return shared??local;
}
function useOwnService(enabled=true) {
  const [data, setData] = useState<Bootstrap | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const [authorized,setAuthorized]=useState(true);
  const [connectionHealth,setConnectionHealth]=useState<import('../shared/connection-health').ConnectionHealth>('connecting');
  const connectionHealthRef=useRef<import('../shared/connection-health').ConnectionHealth>('connecting');
  const roomDirectoryRevision=useRef<string|undefined>(undefined);
  const generation = useRef(0);
  const mounted = useRef(true);
  const refreshing=useRef<Promise<void>|null>(null);
  const refreshAbort=useRef<AbortController|null>(null);
  const automaticRefreshAllowed=useRef(true);
  const retryTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const retryAttempt=useRef(0);
  const refresh = useCallback((recovering=false,explicit=false):Promise<void> => {
    if(!enabled||!automaticRefreshAllowed.current&&!explicit)return Promise.resolve();
    // Only the first transport loss supersedes an obsolete read. Subsequent
    // failed handshakes share its deadline instead of starving a slow reply.
    if(recovering&&retryAttempt.current===0){
      generation.current++;refreshAbort.current?.abort();refreshAbort.current=null;refreshing.current=null;
      retryAttempt.current=1;
    }
    // Streaming notifications, wake events and fallback polling share the same
    // bounded read; a slower valid response must not be superseded repeatedly.
    if(refreshing.current)return refreshing.current;
    clearTimeout(retryTimer.current);retryTimer.current=undefined;
    const request = ++generation.current;
    const controller=new AbortController();
    refreshAbort.current=controller;
    const work=(async()=>{
      try {
        const recovering=retryAttempt.current>0;
        const result = await apiServiceBootstrap(controller.signal,recovering?5000:15000);
        if (!mounted.current || generation.current !== request) return;
        if(isPairedRoomAccess()&&result.roomDirectoryRevision){
          if(roomDirectoryRevision.current!==undefined&&roomDirectoryRevision.current!==result.roomDirectoryRevision)dispatchSyncEvent({type:'directory.changed'});
          roomDirectoryRevision.current=result.roomDirectoryRevision;
        }
        const restartNotifications=!automaticRefreshAllowed.current;
        automaticRefreshAllowed.current=true;setAuthorized(true);
        retryAttempt.current=0;
        setToken(result.csrfToken);setData(previous=>mergeMessagePage(previous,result));setError('');
        if(restartNotifications)window.dispatchEvent(new Event(SERVICE_RECONNECT_EVENT));
        if(recovering&&(isPairedRoomAccess()||directSelected()||connectionHealthRef.current==='healthy'))dispatchSyncReconnect();
      } catch (error) {
        if (mounted.current && generation.current === request && !controller.signal.aborted) {
          automaticRefreshAllowed.current=!(error instanceof ApiResponseError && [401,403].includes(error.status));
          if(!automaticRefreshAllowed.current)setAuthorized(false);
          setError(errorText(error));
          // An OPEN socket only proves that notifications are arriving. A
          // failed bootstrap still needs its own bounded recovery, even when
          // the socket carries only heartbeats and no application changes.
          if(automaticRefreshAllowed.current){
            const delay=serviceRetryDelay(retryAttempt.current++);
            retryTimer.current=setTimeout(()=>{
              retryTimer.current=undefined;
              if(mounted.current&&appIsForeground()&&navigator.onLine!==false)void refresh();
            },delay);
          }else window.dispatchEvent(new Event(SERVICE_RECONNECT_EVENT));
        }
      } finally {
        if(refreshAbort.current===controller)refreshAbort.current=null;
        if (mounted.current && generation.current === request) setLoading(false);
      }
    })();
    refreshing.current=work;
    void work.finally(()=>{if(refreshing.current===work)refreshing.current=null;});
    return work;
  }, [enabled]);
  const reconnect=useCallback(()=>{
    generation.current++;refreshAbort.current?.abort();refreshAbort.current=null;refreshing.current=null;
    clearTimeout(retryTimer.current);retryTimer.current=undefined;retryAttempt.current=1;
    window.dispatchEvent(new Event(SERVICE_RECONNECT_EVENT));
    void refresh(false,true);
  },[refresh]);
  const [loadingMessages,setLoadingMessages]=useState(false);
  const loadOlderMessages=async()=>{
    const before=data?.messagePage?.before;if(!before||loadingMessages)return;
    const request=generation.current;setLoadingMessages(true);
    try{const page=await apiGet<MessagePage>('/api/messages?before='+encodeURIComponent(before));
      if(mounted.current&&request===generation.current)setData(current=>current?prependMessagePage(current,page):current);
    }catch(error){if(mounted.current&&request===generation.current)setError(errorText(error));}finally{if(mounted.current)setLoadingMessages(false);}
  };
  useEffect(() => {
    if(!enabled)return;
    mounted.current = true;
    let disposed=false;
    const active=()=>!disposed&&appIsForeground()&&navigator.onLine!==false;
    const cancelRead=()=>{
      // A picker or suspended page must not carry a stale read into its next
      // foreground. Invalidate first so even a late reply cannot change state.
      generation.current++;
      clearTimeout(retryTimer.current);retryTimer.current=undefined;
      const controller=refreshAbort.current;
      refreshAbort.current=null;refreshing.current=null;
      controller?.abort();
    };
    const foreground = () => {
      if(!active()){cancelRead();return;}
      if(automaticRefreshAllowed.current)void refresh();
    };
    const backOnline = () => { setOnline(true); foreground(); };
    const offline = () => { setOnline(false); setConnected(false); cancelRead(); };
    window.addEventListener('online', backOnline);
    window.addEventListener('offline', offline);
    window.addEventListener('pageshow', foreground);window.addEventListener(APP_SURFACE_CHANGE,foreground);
    document.addEventListener('visibilitychange', foreground);
    foreground();
    return () => {
      disposed=true;
      mounted.current = false;
      cancelRead();
      window.removeEventListener('online', backOnline);
      window.removeEventListener('offline', offline);
      window.removeEventListener('pageshow', foreground);window.removeEventListener(APP_SURFACE_CHANGE,foreground);
      document.removeEventListener('visibilitychange', foreground);
    };
  }, [refresh]);
  useEffect(()=>{
    if(!enabled)return;
    const controller=getDirectController();let previous=controller.snapshot;
    const unsubscribe=controller.subscribe(()=>{const next=controller.snapshot;if(next!==previous){if(next.preference!==previous.preference){generation.current++;refreshAbort.current?.abort();refreshAbort.current=null;refreshing.current=null;clearTimeout(retryTimer.current);}const changed=next.state==='ready'&&previous.state!=='ready'||next.preference==='cloud'&&previous.preference!=='cloud';previous=next;if(changed&&appIsForeground()&&navigator.onLine!==false){dispatchSyncReconnect();}}});
    const active=()=>setDirectActive(appIsForeground()&&navigator.onLine!==false);
    const restore=(event:Event)=>{if(event.type==='pageshow'&&'persisted'in event&&event.persisted)setDirectActive(false);active();};
    const hide=()=>{cancelRemoteTransfers();setDirectActive(false);};
    document.addEventListener('visibilitychange',active);window.addEventListener(APP_SURFACE_CHANGE,active);window.addEventListener('online',active);window.addEventListener('offline',active);window.addEventListener('pageshow',restore);window.addEventListener('pagehide',hide);active();
    return()=>{unsubscribe();setDirectActive(false);document.removeEventListener('visibilitychange',active);window.removeEventListener(APP_SURFACE_CHANGE,active);window.removeEventListener('online',active);window.removeEventListener('offline',active);window.removeEventListener('pageshow',restore);window.removeEventListener('pagehide',hide);};
  },[refresh]);
  const csrfToken = data?.csrfToken;
  useEffect(() => {
    if (!enabled||!csrfToken) return;
    if(isPairedRoomAccess()){
      const sync=()=>{if(appIsForeground()&&navigator.onLine!==false&&automaticRefreshAllowed.current){void refresh();dispatchSyncReconnect(false);}};
      const timer=setInterval(sync,10000);
      return ()=>clearInterval(timer);
    }
    const checkScope=captureAccessCheck();
    return watchWorkspaceService({
      window,document,isOnline:()=>navigator.onLine!==false,
      csrfToken,onHealth:state=>{connectionHealthRef.current=state;setConnectionHealth(state);},
      isForeground:appIsForeground,foregroundEvent:APP_SURFACE_CHANGE,canReconnect:()=>automaticRefreshAllowed.current,
      onDiagnostic:recordConnectionDiagnostic,
      refresh:recovering=>{if(automaticRefreshAllowed.current)void refresh(recovering);},onConnected:setConnected,
      onEvent:event=>{dispatchSyncEvent(event);if(!directSelected())publishRemoteEvent(event as import('../shared/session-sync').ServerEvent);},onReconnect:dispatchSyncReconnect,
      direct:getDirectController(),subscribeDirect:subscribeRemote,
      acceptEvent:event=>acceptCloudServiceEvent(event,directSelected()),
      check:()=>{
        checkScope();
        if(directSelected()||isPairedRoomAccess())throw Error('Workspace connection changed');
      },
      open:protocol=>{
        const url=serviceEventsUrl(window.location.href,csrfToken);
        const socket=protocol?new WebSocket(url,protocol):new WebSocket(url);
        if(!protocol)attachConnectionDiagnostics(socket,checkScope,csrfToken);
        return socket;
      },
    });
  }, [csrfToken, refresh, enabled]);
  return { data, setData, loadOlderMessages, loadingMessages, error, loading, connected, online, authorized, connectionHealth, refresh, reconnect };
}

export function useSessions(search: string, refreshKey: number, app?: LocalApplicationId, archived: ArchivedFilter = 'all', enabled = true) {
  const [page, setPage] = useState<SessionPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const morePending = useRef(false);
  const loadedCount = useRef(30);
  const query = `${app ?? 'all'}:${archived}:${search}`;
  const previousSearch = useRef(query);
  useEffect(() => {
    if (!enabled) return;
    const current = ++generation.current;
    const controller = new AbortController();
    const changed = previousSearch.current !== query;
    previousSearch.current = query;
    if (changed) { setPage(null); loadedCount.current = 30; }
    setLoading(true);
    setLoadingMore(false);
    morePending.current = false;
    setError('');
    const timer = setTimeout(async () => {
      try {
        const result = await readSessionPrefix(search, loadedCount.current, controller.signal, app, archived);
        if (generation.current === current) { loadedCount.current = Math.max(30, result.items.length); setPage(result); }
      } catch (error) {
        if (!controller.signal.aborted && generation.current === current) setError(errorText(error));
      } finally {
        if (generation.current === current) setLoading(false);
      }
    }, changed ? 220 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [search, query, app, archived, refreshKey, enabled]);
  const loadMore = async () => {
    if (!page || morePending.current || loading || page.items.length >= page.total) return;
    morePending.current = true;
    setLoadingMore(true);
    setError('');
    const current = generation.current;
    try {
      const result = await apiGet<SessionPage>(sessionListPath(search, page.items.length, 30, app, archived));
      if (current !== generation.current) return;
      const combined = { ...result, offset: 0, items: [...page.items, ...result.items.filter(item => !page.items.some(old => old.id === item.id))] };
      loadedCount.current = Math.max(30, combined.items.length);
      setPage(combined);
    } catch (error) {
      if (current === generation.current) setError(errorText(error));
    } finally {
      if (current === generation.current) { morePending.current = false; setLoadingMore(false); }
    }
  };
  return { page, loading, error, loadingMore, loadMore };
}
