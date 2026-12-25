import {APP_SURFACE_CHANGE,appIsForeground} from './app-surface-visibility';
import {createContext,useCallback,useContext,useEffect,useMemo,useState,useSyncExternalStore,type ReactNode} from 'react';
import {apiGet,apiPost,errorText,getAccessSignal} from './api';
import {computerStorageKey} from './computer-scope';
import {useMobileAccess} from './MobileAccess';
import type {CodexConnectionAction,HostCapabilitiesReport} from '../shared/host-capabilities';
import type {AgentConnection} from '../shared/agent-connection';
import {managedDrivers,type ManagedSessionDriver} from './session-drivers';
import {ReadinessSource} from './host-readiness-source';

const freshness=60000;
const unavailable:AgentConnection={state:'unavailable',models:[]};
async function readConnection(driver:ManagedSessionDriver,reconnect=false){
 const result=await driver.status(reconnect);
 if(!result||!Array.isArray(result.models))throw Error('Invalid connection status');
 if(driver.provider==='antigravity'&&result.antigravityModelIds&&Array.isArray(result.antigravityModels)){
  return {...result,models:result.antigravityModels};
 }
 return result;
}

// Connection state belongs to the authorized host. Both Codex (in the host
// report) and additional providers use the same lifecycle and request policy.
function createResources(valid:()=>boolean){
 const capabilities=()=>apiGet<HostCapabilitiesReport>('/api/host/capabilities');
 const report=new ReadinessSource(valid,capabilities);
 const agents=new Map(managedDrivers.map(driver=>[driver.provider,new ReadinessSource<AgentConnection>(valid,()=>readConnection(driver),unavailable)]));
 const refreshAgents=(maxAge=0)=>Promise.allSettled(Array.from(agents.values(),source=>source.refresh(maxAge)));
 return {report,agents,refreshAgents,capabilities};
}
type Resources=ReturnType<typeof createResources>;
const Context=createContext<{resources:Resources;writesReady:boolean}|null>(null);
const ActivityContext=createContext<(()=>()=>void)|null>(null);
const empty=()=>undefined,noop=()=>()=>{};
function useResources(){
 const shared=useContext(Context),{mode,scope,paired}=useMobileAccess();
 const signal=getAccessSignal();
 const host=computerStorageKey(mode);
 const allowed=scope!=='collaboration-rooms'&&(mode==='local'||paired);
 const resources=useMemo(()=>shared?.resources??createResources(
  ()=>allowed&&!signal.aborted&&computerStorageKey(mode)===host
 ),[shared?.resources,host,mode,allowed,signal]);
 return {resources,allowed,local:allowed&&mode==='local',writesReady:shared?.writesReady??true,shared:!!shared};
}

function useCapabilityActivity(resources:Resources,enabled:boolean){
 useEffect(()=>{
  if(!enabled)return;
  let timer:ReturnType<typeof setInterval>|undefined;
  const read=(maxAge=0)=>{
   void resources.report.refresh(maxAge).catch(()=>{});
   void resources.refreshAgents(maxAge);
  };
  const schedule=(event?:Event)=>{
   clearInterval(timer);timer=undefined;
   if(navigator.onLine===false){
    for(const source of resources.agents.values())source.disconnect();
    return;
   }
   if(!appIsForeground())return;
   read(event&&event.type!==APP_SURFACE_CHANGE?0:freshness);timer=setInterval(read,freshness);
  };
  schedule();document.addEventListener('visibilitychange',schedule);window.addEventListener('online',schedule);window.addEventListener(APP_SURFACE_CHANGE,schedule);window.addEventListener('offline',schedule);
  return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',schedule);window.removeEventListener('online',schedule);window.removeEventListener(APP_SURFACE_CHANGE,schedule);window.removeEventListener('offline',schedule);};
 },[enabled,resources]);
}

export function HostReadinessProvider({children,writesReady=true,active=true}:{children:ReactNode;writesReady?:boolean;active?:boolean}){
 const [viewers,setViewers]=useState(0);
 const subscribe=useCallback(()=>{setViewers(count=>count+1);return()=>setViewers(count=>count-1);},[]);
 const {resources,allowed,local}=useResources();
 useCapabilityActivity(resources,allowed&&(active||viewers>0));
 // Prime the local host once after bootstrap even when starting in a room.
 // Remote sessions remain demand-driven and use the same cache.
 useEffect(()=>{
  if(local&&writesReady&&appIsForeground()&&navigator.onLine!==false){
   void resources.report.refresh(freshness).catch(()=>{});
   void resources.refreshAgents(freshness);
  }
 },[resources,local,writesReady]);
 const value=useMemo(()=>({resources,writesReady}),[resources,writesReady]);
 return <ActivityContext.Provider value={subscribe}><Context.Provider value={value}>{children}</Context.Provider></ActivityContext.Provider>;
}
// A visible status dialog also needs updates while its underlying application is open.
export function useHostReadinessActivity(active=true){
 const subscribe=useContext(ActivityContext);
 useEffect(()=>active?subscribe?.():undefined,[subscribe,active]);
}
// Only an explicit host action publishes pending. Periodic capability reads
// must not trigger additional requests for optional tool settings.
export function useHostRechecking(){
 const report=useContext(Context)?.resources.report;
 const pending=()=>!!report?.getSnapshot().pending;
 return useSyncExternalStore(report?.subscribe??noop,pending,pending);
}
export function useHostReadiness(){
 const {resources,allowed,local,writesReady,shared}=useResources();
 useCapabilityActivity(resources,allowed&&!shared);
 const source=resources.report;
 const state=useSyncExternalStore(source.subscribe,source.getSnapshot,source.getSnapshot);
 const refresh=useCallback((recheck=false)=>recheck&&local
  ?source.run(()=>apiPost<HostCapabilitiesReport>('/api/host/recheck',{})):source.refresh(),[local,source]);
 const run=useCallback(async(action:'repair-codex-connection'|'open-codex'|CodexConnectionAction)=>{
  if(!local||source.getSnapshot().pending)return;
  try{return await source.run(async()=>{
   if(action==='open-codex'){await apiPost('/api/apps/codex/open',{});return resources.capabilities();}
   return apiPost<HostCapabilitiesReport>('/api/host/codex-connection',action==='repair-codex-connection'?{}:{action});
  });}catch{return;}
 },[local,source,resources]);
 return {report:state.value??null,error:state.error?errorText(state.error):'',pending:state.pending||!writesReady,refresh,run,refreshAgents:resources.refreshAgents};
}

export function useAgentReadiness(driver:ManagedSessionDriver|undefined,active:boolean){
 const {resources,allowed,writesReady}=useResources();
 const source=allowed&&driver?resources.agents.get(driver.provider):undefined;
 const snapshot=source?.getSnapshot??empty;
 const state=useSyncExternalStore(source?.subscribe??noop,snapshot,snapshot);
 const enabled=active&&!!source;
 useHostReadinessActivity(enabled);
 useEffect(()=>{
  if(enabled&&appIsForeground()&&navigator.onLine!==false)void source.refresh(freshness).catch(()=>{});
 },[enabled,source]);
 const load=useCallback(async(reconnect=false)=>{
  if(!enabled||!driver||navigator.onLine===false)return;
  try{
   if(reconnect&&writesReady)await source.run(()=>readConnection(driver,true));
   else await source.refresh();
  }catch{/* The resource publishes unavailable to every subscriber. */}
 },[driver,enabled,source,writesReady]);
 return {source,connection:state?.value,verified:!!state?.value&&state.value!==unavailable,busy:!!state?.pending,enabled:enabled&&writesReady&&navigator.onLine!==false,load};
}
