import {useUpdateWorkspace} from './update-workspace';
import {CodexQuestionDraftContext} from './codex-question-drafts';
import {createContext,useContext,useEffect,useLayoutEffect,useMemo,useState,useSyncExternalStore,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {createToolWindowStore,isFilePage,type ToolWindowEntry,type ToolWindowStore} from './tool-window-state';
import {ToolWindowEnvironmentContext,TOOL_WINDOW_ENVIRONMENT} from './tool-window-environment';
import {returnToolPopout,validToolWindowId} from './tool-window-popout';
import {createToolWindowSources,ToolWindowSourcesContext,ToolWindowEvents} from './tool-window-sources';
import './tool-windows.css';
import './workbench.css';
import {DownloadTasks} from './DownloadTasks';
import {DocumentTabs} from './DocumentTabs';
import {WORKBENCH_NAVIGATE} from './workbench-actions';

const StoreContext=createContext<ToolWindowStore|null>(null);
const ReadyContext=createContext(true);
export function ToolWindowsProvider({children}:{children:ReactNode}) {
 const [store]=useState(()=>{try{return createToolWindowStore(window.localStorage);}catch{return createToolWindowStore();}}),[questionDrafts]=useState(()=>new Map());
 const [sources]=useState(createToolWindowSources);
 useEffect(()=>{const navigate=()=>store.selectDocumentTab(null);window.addEventListener(WORKBENCH_NAVIGATE,navigate);return()=>window.removeEventListener(WORKBENCH_NAVIGATE,navigate);},[store]);
 useLayoutEffect(()=>{
  const retained=new Map<string,()=>void>();const sync=()=>{const entries=store.getSnapshot(),ids=new Set(entries.map(entry=>entry.id));for(const entry of entries)if(!retained.has(entry.id))retained.set(entry.id,sources.retain(entry.request.owner));for(const [id,release]of retained)if(!ids.has(id)){release();retained.delete(id);}};
  const unsubscribe=store.subscribe(sync);sync();return()=>{unsubscribe();for(const release of retained.values())release();};
 },[store,sources]);
 useLayoutEffect(()=>{const recover=(event:Event)=>{const detail=(event as CustomEvent<{id?:string;safeToClose?:boolean}>).detail;const id=detail?.id;if(!detail||typeof id!=='string'||!validToolWindowId(id))return;returnToolPopout(id);detail.safeToClose=!store.getSnapshot().some(entry=>entry.id===id)||!!document.querySelector(`[data-tool-window-mount="${id}"]`);};window.addEventListener('butler-native-tool-window-return',recover);return()=>window.removeEventListener('butler-native-tool-window-return',recover);},[store]);
 useEffect(()=>()=>sources.dispose(),[sources]);
 return <StoreContext.Provider value={store}><ToolWindowSourcesContext.Provider value={sources}><CodexQuestionDraftContext.Provider value={questionDrafts}><ToolWindowEvents store={store} sources={sources}/>{children}<DownloadTasks/></CodexQuestionDraftContext.Provider></ToolWindowSourcesContext.Provider></StoreContext.Provider>;
}
export function useOptionalToolWindows(){return useContext(StoreContext);}
export function useToolWindows():ToolWindowStore {
 const store=useOptionalToolWindows();if(!store)throw new Error('工具窗口需要应用窗口宿主。');return store;
}
export function useToolWindowReady(){return useContext(ReadyContext);}
export function ToolWindowsHost({ready,renderWindow,documentDock}:{ready:boolean;documentDock?:HTMLDivElement|null;renderWindow:(entry:ToolWindowEntry)=>ReactNode}) {
 const store=useToolWindows(),entries=useSyncExternalStore(store.subscribe,store.getSnapshot,store.getSnapshot);
 useUpdateWorkspace(store,ready);
 const foregroundPage=entries.reduce((highest,entry)=>{
  if(entry.documentTab?.active===false||entry.placement==='detached'||!isFilePage(entry.request.kind))return highest;
  return Math.max(highest,entry.z);
 },0);
 return <ReadyContext.Provider value={ready}>
  <DocumentTabs entries={entries} store={store} dock={documentDock}/>{entries.map(entry=><ToolWindowMount key={entry.id} entry={entry} covered={entry.z<foregroundPage} layer={entries.filter(other=>other.z<entry.z).length}>{renderWindow(entry)}</ToolWindowMount>)}
 </ReadyContext.Provider>;
}
export function ToolWindowMount({entry,children,layer=0,covered=false}:{entry:ToolWindowEntry;children:ReactNode;layer?:number;covered?:boolean}) {
 const store=useToolWindows(),[appWindow]=useState(()=>window);
 const [container]=useState(()=>{const node=document.createElement('div');node.className='tool-window-mount';node.dataset.toolWindowMount=entry.id;return node;});
 const [overlayRoot]=useState(()=>{const node=document.createElement('div');node.className='tool-window-overlays';return node;});
 const [ownerDocument,setOwnerDocument]=useState(()=>document);
 useLayoutEffect(()=>{
  const dock=['document','application','office'].includes(entry.request.kind)?appWindow.document.getElementById('workbench-document-mount'):null;
  (dock??appWindow.document.body).append(container);container.dataset.workbenchDocked=String(!!dock);
  const changed=()=>{setOwnerDocument(container.ownerDocument);store.setPlacement(entry.id,container.ownerDocument===appWindow.document?'inline':'detached');};
  container.addEventListener(TOOL_WINDOW_ENVIRONMENT,changed);
  return()=>{returnToolPopout(entry.id);container.removeEventListener(TOOL_WINDOW_ENVIRONMENT,changed);container.remove();overlayRoot.remove();};
 },[container,appWindow,entry.id,overlayRoot,store]);
 const onlyOffice=entry.request.kind==='application'&&entry.request.pluginId==='onlyoffice';
 useLayoutEffect(()=>{
  const inactive=ownerDocument===appWindow.document&&!!entry.documentTab&&!entry.documentTab.active;
  container.style.zIndex=String(80+layer);
  container.dataset.documentTab=String(!!entry.documentTab&&ownerDocument===appWindow.document);
  // Docs measures its canvas during startup, even if the user has switched tabs.
  container.inert=inactive&&onlyOffice;
  container.hidden=!!entry.shelved||(inactive&&!onlyOffice)||(covered&&ownerDocument===appWindow.document);
 },[container,layer,entry.shelved,entry.documentTab,onlyOffice,covered,ownerDocument,appWindow]);
 const environment=useMemo(()=>({document:ownerDocument,window:ownerDocument.defaultView??appWindow,appWindow,overlayRoot}),[ownerDocument,appWindow,overlayRoot]);
 return createPortal(<ToolWindowEnvironmentContext.Provider value={environment}>{children}</ToolWindowEnvironmentContext.Provider>,container,entry.id);
}
