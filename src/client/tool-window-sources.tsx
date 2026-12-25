import type {SessionSettingsState} from './CodexSessionSettings';
import {APP_SURFACE_CHANGE,appIsForeground} from './app-surface-visibility';
import type {ServerCatalog,ServerDirectory,ServerSession} from '../shared/agent-workbench';
import type {SessionDetail} from '../shared/types';
import type {AppWorkspaceSession} from '../shared/agent-workspace';
import type {CodexDelivery} from '../shared/codex-sync';
import type {CodexQueueView,CodexQueueItem,CodexQueueActionResult} from '../shared/codex-interactions';
import {createContext,useContext,useEffect,useLayoutEffect,useSyncExternalStore} from 'react';
import {computerBasePath} from './computer-scope';
import {UW_DOCUMENT_OPEN} from './uw-document-client';
import {FILE_PREVIEW_OPEN} from './file-preview-client';
import {MAGIC_SPACE_ADD,MAGIC_SPACE_OPEN,readMagicSpaceTransfer,type MagicSpaceTransfer} from './magic-space-client';
import {apiGet} from './api';
import {sharedWorkspaceDirectory} from './workspace-directory-client';
import type {CodexQueueDrafts} from './CodexInteractions';
import type {ToolWindowOwner,ToolWindowStore} from './tool-window-state';

import {isOfficeWorkspace,isLibraryWorkspace} from '../shared/office-workspace';

export type ToolWindowSeed={sessionActions?:{tools:React.ReactNode;fork:React.ReactNode};composerSettings?:SessionSettingsState;nativeThreadId?:string;queueTarget?:HTMLElement|null;queueDrafts?:CodexQueueDrafts;detail:SessionDetail|null;appSession?:AppWorkspaceSession|null;deliveries?:readonly CodexDelivery[];onSettingsBusy?:(threadId:string,busy:boolean)=>void;onQueueObserved?:(view:CodexQueueView)=>void;onQueueAccepted?:(view:CodexQueueView,item:CodexQueueItem,result:CodexQueueActionResult)=>void};
export type ServerWorkspaceSource={
 session:ServerSession;catalog:ServerCatalog|null;catalogLoading:boolean;catalogError:string;refreshCatalog:()=>void;
 locked:boolean;settingsBusy:boolean;onSettingsBusy:(saving:boolean)=>void;accept:(session:ServerSession)=>void;
};
type SourceInfo={server?:ServerWorkspaceSource;showingInteractions?:boolean;engine?:'codex-server'|'room';title:string;archived:boolean;unavailable:boolean;pendingCount:number;working:boolean};
export function createToolWindowSources(){
 const pendingTransfers=new Map<string,MagicSpaceTransfer[]>(),transferListeners=new Map<string,(value:MagicSpaceTransfer)=>void>();
 const seeds=new Map<string,ToolWindowSeed>(),registrations=new Map<string,number>(),pins=new Map<string,number>();
 const values=new Map<string,SourceInfo>(),watchers=new Map<string,{owner:ToolWindowOwner;count:number}>(),listeners=new Set<()=>void>();
 let timer:ReturnType<typeof setInterval>|undefined,reading=false,controller:AbortController|undefined;
 let directoryReader:ReturnType<typeof sharedWorkspaceDirectory>|undefined,directoryStop:(()=>void)|undefined;
 const key=(owner:ToolWindowOwner)=>JSON.stringify([owner.computerBase,owner.threadId]);
 const trim=(current?:string)=>{for(const id of values.keys()){if(values.size<=128)break;if(id!==current&&!registrations.has(id)&&!pins.has(id)&&!watchers.has(id))values.delete(id);}};
 const releaseUnused=(id:string)=>{if(!registrations.has(id)&&!pins.has(id)&&seeds.delete(id))for(const listener of listeners)listener();trim();};
 const get=(owner:ToolWindowOwner)=>{const id=key(owner);let value=values.get(id);if(!value){value={title:owner.sessionTitle||'来源会话',archived:false,unavailable:false,pendingCount:0,working:false};values.set(id,value);trim(id);}return value;};
 const update=(owner:ToolWindowOwner,patch:Partial<SourceInfo>)=>{const previous=get(owner),next={...previous,...patch};if(previous.server===next.server&&previous.showingInteractions===next.showingInteractions&&previous.engine===next.engine&&previous.title===next.title&&previous.archived===next.archived&&previous.unavailable===next.unavailable&&previous.pendingCount===next.pendingCount&&previous.working===next.working)return;values.set(key(owner),next);for(const listener of listeners)listener();};
 const applyDirectory=({directory,loading,error}:ReturnType<typeof sharedWorkspaceDirectory>['snapshot'])=>{
  if(loading)return;
  if(error&&[404,405,501].includes((error as {status?:number}).status??0))return;
  for(const {owner}of watchers.values()){
   if(owner.computerBase!==computerBasePath()||get(owner).engine==='codex-server')continue;
   const session=directory?.sessions.find(item=>item.nativeThreadId===owner.threadId||item.id===owner.threadId);
   update(owner,{...(session?{title:session.title,archived:session.archived,engine:session.agent==='deepseek'?'room' as const:session.executionDriver==='codex-server'?'codex-server' as const:undefined}:{}),unavailable:!!error||!session||session.agent==='codex'&&!directory?.sync.available});
  }
 };
 const refresh=async()=>{
  if(!appIsForeground()){controller?.abort();return;}
  if(reading||!watchers.size)return;
  reading=true;const abort=new AbortController();controller=abort;
  try{
   // An explicitly bound native session already has a directory owner.
   if([...watchers.values()].some(({owner})=>!seeds.get(key(owner))?.nativeThreadId||get(owner).engine==='codex-server')){
    try{
     const server=await apiGet<ServerDirectory>('/api/codex-server',abort.signal);
     if(abort.signal.aborted)return;
     for(const {owner}of watchers.values()){
      const session=server.sessions.find(s=>s.id===owner.threadId);
      if(session)update(owner,{engine:'codex-server',title:session.title,archived:false,unavailable:false,pendingCount:session.pendingCount??0,working:['running','sending'].includes(session.state)});
     }
    }catch{if(abort.signal.aborted)return;}
   }
   if(![...watchers.values()].some(({owner})=>get(owner).engine!=='codex-server'))return;
   const current=sharedWorkspaceDirectory();
   if(directoryReader!==current){
    directoryStop?.();directoryReader=current;directoryStop=current.subscribe(applyDirectory);
   }else applyDirectory(current.snapshot);
  }finally{reading=false;if(controller===abort)controller=undefined;}
 };
 const wake=()=>{
  if(appIsForeground())directoryReader?.foreground();
  void refresh();
 };
 const stop=()=>{directoryStop?.();directoryStop=undefined;directoryReader=undefined;if(timer)clearInterval(timer);timer=undefined;controller?.abort();window.removeEventListener('focus',wake);window.removeEventListener(APP_SURFACE_CHANGE,wake);if(typeof document!=='undefined')document.removeEventListener('visibilitychange',wake);};
 return {
  transfer(owner:ToolWindowOwner,value:MagicSpaceTransfer){const id=key(owner),listener=transferListeners.get(id);if(listener)listener(value);else pendingTransfers.set(id,[...(pendingTransfers.get(id)??[]),value]);},
  subscribeTransfers(owner:ToolWindowOwner,listener:(value:MagicSpaceTransfer)=>void){const id=key(owner);transferListeners.set(id,listener);const pending=pendingTransfers.get(id)??[];pendingTransfers.delete(id);for(const value of pending)listener(value);return()=>{if(transferListeners.get(id)===listener)transferListeners.delete(id);};},
  get,setRuntime:(owner:ToolWindowOwner,patch:Partial<SourceInfo>)=>update(owner,patch),getSeed:(owner:ToolWindowOwner)=>seeds.get(key(owner))??null,hasInlineQueue:(owner:ToolWindowOwner)=>registrations.has(key(owner))&&!!seeds.get(key(owner))?.queueTarget,
  register(owner:ToolWindowOwner,value:ToolWindowSeed){const id=key(owner);registrations.set(id,(registrations.get(id)??0)+1);seeds.set(id,value);const archived=value.detail?.session?.archived??value.appSession?.archived;update(owner,{title:owner.sessionTitle,...typeof archived==='boolean'?{archived}:{}});for(const listener of listeners)listener();return()=>{const n=(registrations.get(id)??1)-1;if(n)registrations.set(id,n);else registrations.delete(id);releaseUnused(id);for(const listener of listeners)listener();};},
  retain(owner:ToolWindowOwner){const id=key(owner);pins.set(id,(pins.get(id)??0)+1);return()=>{const n=(pins.get(id)??1)-1;if(n)pins.set(id,n);else pins.delete(id);releaseUnused(id);};},
  remember(owner:ToolWindowOwner){update(owner,{title:owner.sessionTitle||get(owner).title});},
  subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};},
  watch(owner:ToolWindowOwner){
   if(isOfficeWorkspace(owner.threadId)||isLibraryWorkspace(owner.threadId))return()=>{};
   const id=key(owner),existing=watchers.get(id);watchers.set(id,{owner,count:(existing?.count??0)+1});
   if(!timer){timer=setInterval(refresh,10000);window.addEventListener('focus',wake);window.addEventListener(APP_SURFACE_CHANGE,wake);if(typeof document!=='undefined')document.addEventListener('visibilitychange',wake);}void refresh();
   return()=>{const item=watchers.get(id);if(item&&item.count>1)watchers.set(id,{...item,count:item.count-1});else watchers.delete(id);if(!watchers.size)stop();};
  },
  dispose(){stop();watchers.clear();listeners.clear();transferListeners.clear();pendingTransfers.clear();seeds.clear();registrations.clear();pins.clear();values.clear();},
 };
}
export type ToolWindowSources=ReturnType<typeof createToolWindowSources>;
export const ToolWindowSourcesContext=createContext<ToolWindowSources|null>(null);
const emptySubscribe=()=>()=>{};
export function useRegisterToolWindowSource(threadId:string,sessionTitle:string,engine?:'codex-server'|'room'){
 const sources=useContext(ToolWindowSourcesContext),base=computerBasePath();
 useLayoutEffect(()=>{if(threadId){const owner={computerBase:base,threadId,sessionTitle};sources?.remember(owner);if(engine)sources?.setRuntime(owner,{engine,unavailable:false});}},[sources,base,threadId,sessionTitle,engine]);
}
export function useToolWindowRuntime(owner:ToolWindowOwner){const sources=useContext(ToolWindowSourcesContext);return useSyncExternalStore(sources?.subscribe??emptySubscribe,()=>sources?.get(owner)??null,()=>null);}
export function useToolWindowInlineQueue(owner:ToolWindowOwner){const sources=useContext(ToolWindowSourcesContext);return useSyncExternalStore(sources?.subscribe??emptySubscribe,()=>sources?.hasInlineQueue(owner)??false,()=>false);}
export function useToolWindowSeed(owner:ToolWindowOwner){const sources=useContext(ToolWindowSourcesContext);return useSyncExternalStore(sources?.subscribe??emptySubscribe,()=>sources?.getSeed(owner)??null,()=>null);}
export function useToolWindowSource(owner:ToolWindowOwner){
 const sources=useContext(ToolWindowSourcesContext);
 const value=useSyncExternalStore(sources?.subscribe??emptySubscribe,()=>sources?.get(owner)??null,()=>null);
 useEffect(()=>sources?.watch(owner),[sources,owner.computerBase,owner.threadId]);
 return value??{title:owner.sessionTitle,archived:false,unavailable:false};
}
export function ToolWindowEvents({store,sources}:{store:ToolWindowStore;sources:ToolWindowSources}){
 useEffect(()=>{
  const receive=(kind:'document'|'file-preview')=>(event:Event)=>{
   const detail=(event as CustomEvent).detail,base=computerBasePath();
   if(!detail||typeof detail.threadId!=='string'||!detail.threadId||detail.threadId.length>256||/[\u0000-\u001f]/.test(detail.threadId)||(detail.computer??base)!==base)return;
   const owner={computerBase:base,threadId:detail.threadId,sessionTitle:''};owner.sessionTitle=sources.get(owner).title;
   if(kind==='document'&&detail.source===null){store.open({owner,kind,source:null});return;}
   let parsed;try{parsed=readMagicSpaceTransfer(JSON.stringify({...detail,computer:base}),detail.threadId,true);}catch{return;}
   if(!parsed)return;
   if(kind==='document')store.open({owner,kind,source:parsed.source,followSource:detail.followSource!==false});
   else if(!('documentId'in parsed.source)){
    const page=Number.isSafeInteger(detail.page)&&detail.page>0?detail.page as number:undefined;
    store.open({owner,kind,source:parsed.source,page});
   }
  };
  const magic=(event:Event)=>{const detail=(event as CustomEvent).detail,base=computerBasePath();if(!detail||typeof detail.threadId!=='string'||!detail.threadId||(detail.computer??base)!==base)return;const owner={computerBase:base,threadId:detail.threadId,sessionTitle:''};owner.sessionTitle=sources.get(owner).title;store.open({kind:'magic-space',owner});};
  const add=(event:Event)=>{const detail=(event as CustomEvent).detail;if(!detail||typeof detail.threadId!=='string')return;const parsed=readMagicSpaceTransfer(JSON.stringify(detail),detail.threadId);if(!parsed)return;const owner={computerBase:computerBasePath(),threadId:parsed.threadId,sessionTitle:''};owner.sessionTitle=sources.get(owner).title;store.open({kind:'magic-space',owner});sources.transfer(owner,parsed);};
  window.addEventListener(MAGIC_SPACE_ADD,add);window.addEventListener(MAGIC_SPACE_OPEN,magic);
  const document=receive('document'),preview=receive('file-preview');
  window.addEventListener(UW_DOCUMENT_OPEN,document);window.addEventListener(FILE_PREVIEW_OPEN,preview);
  return()=>{window.removeEventListener(MAGIC_SPACE_ADD,add);window.removeEventListener(MAGIC_SPACE_OPEN,magic);window.removeEventListener(UW_DOCUMENT_OPEN,document);window.removeEventListener(FILE_PREVIEW_OPEN,preview);};
 },[store,sources]);
 return null;
}
