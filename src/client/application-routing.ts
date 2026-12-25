import {townBuildingIdSchema} from '../shared/town-buildings';
import { computerStorageKey } from './computer-scope';
import {marketFrom,marketKeys,type MarketPage} from './personal/market-page';
import type {AppWorkspaceSession,SessionAgent} from '../shared/agent-workspace';
import type { ApplicationId } from '../shared/types';

export type LocalApplicationId = SessionAgent;
export type ArchivedFilter = 'all' | 'true' | 'false';
type NativeAppMessage = { action: 'show'; app: 'chatgpt' } | { action: 'hide' } | { action: 'ready' };

declare global {
  interface Window { webkit?: { messageHandlers?: { butlerApps?: { postMessage: (message: NativeAppMessage) => void } } } }
}

export function isApplicationId(value: unknown): value is ApplicationId {
  return typeof value === 'string' && ['butler', 'chatgpt', 'codex', 'zcode', 'paint'].includes(value);
}
type TabStorage = Pick<Storage, 'getItem' | 'setItem'>;
function tabStorage():TabStorage|undefined {
  if(typeof window==='undefined')return;
  return {getItem:key=>{try{const value=window.sessionStorage?.getItem(key);if(value)return value;}catch{}try{return window.localStorage?.getItem(key)??null;}catch{return null;}},
    setItem:(key,value)=>{try{window.sessionStorage?.setItem(key,value);}catch{}try{window.localStorage?.setItem(key,value);}catch{}}};
}
const applicationMemory='butler:last-application';
const sessionMemory=(app:LocalApplicationId)=>`butler:last-session:${app}`;
function savedValue(key:string,storage:Pick<Storage,'getItem'>|undefined):string|null {try{return storage?.getItem(computerStorageKey(key))??null;}catch{return null;}}
function supportedApplication(value:unknown):value is 'butler'|'codex'|'zcode'|'paint' {return value==='butler'||value==='codex'||value==='zcode'||value==='paint';}
export function initialApplication(search: string,storage:TabStorage|undefined=tabStorage(),fallback:ApplicationId='butler'): ApplicationId {
  const target = new URLSearchParams(search).get('app');
  if(target!==null)return supportedApplication(target)?target:'butler';
  if(new URLSearchParams(search).has('workspaceSession')||readStartPage()==='codex')return 'codex';
  const saved=savedValue(applicationMemory,storage);
  return supportedApplication(saved)?saved:fallback;
}
export type StartPage='recent'|'codex'|'workflow'|'town';
export function readStartPage():StartPage{
  try{const value=localStorage.getItem(computerStorageKey('cloustra:start-page'));if(value==='codex'||value==='workflow'||value==='town')return value;}catch{}
  return 'recent';
}
export function saveStartPage(value:StartPage){try{localStorage.setItem(computerStorageKey('cloustra:start-page'),value);}catch{}}
export function initialHome(search:string,storage:Pick<Storage,'getItem'>|undefined=tabStorage()):boolean {
 const query=new URLSearchParams(search);if(query.get('mail')==='1')return true;if(query.has('planConnect'))return true;if(query.has('app'))return false;if(query.get('town')==='1'||query.get('applications')==='1'||query.get('codexServer')==='1')return true;if(query.get('multiAgent')==='1')return true;if(query.get('home')==='1')return true;if(query.get('home')==='0')return false;if(query.has('inbox')||query.has('workspaceSession'))return false;
 if(['files','recents'].some(key=>query.get(key)==='1'))return true;
 const start=readStartPage();if(start!=='recent')return start!=='codex';
 const saved=savedValue(applicationMemory,storage);return saved==='home'||!supportedApplication(saved);
}
export function rememberHome(storage:TabStorage|undefined=tabStorage()):void {try{storage?.setItem(computerStorageKey(applicationMemory),'home');}catch{}}
const homeSurfaceParams={files:'files',town:'town',applications:'applications','codex-server':'codexServer','multi-agent':'multiAgent',mail:'mail',recents:'recents'} as const;
export type HomeSurface=keyof typeof homeSurfaceParams|'workflow';
export function initialHomeSurface(search:string,storage:TabStorage|undefined=tabStorage()):HomeSurface {
 const query=new URLSearchParams(search);
 if(query.get('recents')==='1')return 'recents';
 if(query.get('files')==='1')return 'files';if(query.get('mail')==='1')return 'mail';if(query.get('town')==='1')return 'town';if(query.has('planConnect')||query.get('multiAgent')==='1')return 'multi-agent';if(query.get('codexServer')==='1')return 'codex-server';if(query.get('applications')==='1')return 'applications';if(query.get('home')==='1')return 'workflow';const start=readStartPage();if(start==='workflow'||start==='town')return start;const saved=savedValue('butler:last-home-surface',storage);
 return saved==='workflow'||(saved&&Object.hasOwn(homeSurfaceParams,saved))?saved as HomeSurface:'town';
}
export function initialWorkspaceRoute(search:string,fallback:ApplicationId,storage:TabStorage|undefined=tabStorage()):{application:ApplicationId|null;surface:HomeSurface} {
 const query=new URLSearchParams(search);
 const projectLink=!query.has('app')&&(query.has('workspaceSession')||query.has('inbox'));
 const application=initialHome(search,storage)?null:projectLink?'codex':initialApplication(search,storage,fallback);
 return {application,surface:initialHomeSurface(search,storage)};
}
export function rememberHomeSurface(surface:HomeSurface,storage:TabStorage|undefined=tabStorage()){try{storage?.setItem(computerStorageKey('butler:last-home-surface'),surface);}catch{}}
// Shell-only panels can participate in Back/Forward without creating shareable links.
export function readMarketPage(query:URLSearchParams):MarketPage {
 const state=window.history.state;
 const panel=state?.cloustraMarketPanel;
 if((panel==='manage'||panel==='extensions')&&state.cloustraMarket===computerStorageKey('market'))return panel;
 return marketFrom(query);
}
export function updateMarketLocation(page:MarketPage,replace=false):void {
 const {location,history}=window;
 const url=new URL(location.href);
 const current=readMarketPage(url.searchParams);
 const detail=page!=='catalog'&&page!=='manage'&&page!=='files'&&page!=='extensions';
 const scope=computerStorageKey('market');
 if(page==='catalog'&&current!=='catalog'&&history.state?.cloustraMarket===scope){
  history.back();
  return;
 }
 if((page==='manage'||page==='extensions')&&history.state?.cloustraWebDetail&&current==='catalog'&&!replace){
  history.pushState({...history.state,cloustraMarket:scope,cloustraMarketPanel:page},'',url);
  return;
 }
 for(const key of marketKeys)url.searchParams.delete(key);
 if(detail){
  url.searchParams.set('applications','1');
  url.searchParams.set(page==='itinerary'?'trip':page,'1');
 }
 if(url.href===location.href)return;
 const state={...history.state};
 delete state.cloustraMarketPanel;
 if(detail&&!replace&&current==='catalog')history.pushState({...state,cloustraMarket:scope},'',url);
 else{
  if(!detail||replace)delete state.cloustraMarket;
  history.replaceState(state,'',url);
 }
}
export function updateHomeSurfaceLocation(surface:HomeSurface){
 updateApplicationLocation(null,surface==='town');
 if(surface==='workflow')return;
 const url=new URL(window.location.href);
 if(surface==='recents'){url.searchParams.delete('workspaceSession');url.searchParams.delete('planConnect');}
 url.searchParams.set(homeSurfaceParams[surface],'1');
 window.history.replaceState(window.history.state,'',url);
}
export interface TownPosition {
 place:string;
 desk:boolean;
 projectId:string;
 filesSession:string;
 buildingPanel?:'archive-projects'|'library-files';
 sessionId:string|null;
 overview:boolean;
}

const townPositionKey='butler:town-position';
function validTownPosition(value:unknown):value is TownPosition {
 if(!value||typeof value!=='object')return false;
 const p=value as Partial<TownPosition>;
 return (p.place==='town'||townBuildingIdSchema.safeParse(p.place).success)
  &&typeof p.desk==='boolean'&&typeof p.overview==='boolean'
  &&typeof p.projectId==='string'&&typeof p.filesSession==='string'
  &&(p.buildingPanel===undefined||p.buildingPanel==='archive-projects'||p.buildingPanel==='library-files')
  &&(p.sessionId===null||typeof p.sessionId==='string');
}
export function readTownPosition():TownPosition|undefined {
 const query=new URLSearchParams(location.search);
 const key=computerStorageKey(townPositionKey);
 const marker=history.state?.cloustraTown;
 if(marker?.scope===key&&validTownPosition(marker.position)){
  const p=marker.position;
  // The same session can also be opened as a standalone project link.
  if(query.has('app')){
   const sameSession=p.sessionId!==null&&p.sessionId===query.get('workspaceSession');
   return query.get('app')==='codex'&&(p.desk||p.projectId)&&sameSession?p:undefined;
  }
  // A room can select its first session before a full app URL has been written.
  const roomSession=query.get('workspaceSession');
  if(query.size===1&&roomSession&&p.projectId&&!p.desk&&(!p.sessionId||p.sessionId===roomSession))
   return {...p,sessionId:roomSession};
  if(query.get('town')==='1'||!query.size)return p;
 }
 if(query.size)return;
 try {
  const saved=JSON.parse(savedValue(townPositionKey,tabStorage())??'null');
  if(validTownPosition(saved))return saved;
 }catch{/* A missing or obsolete bookmark opens the town overview. */}
}
export function rememberTownPosition(position:TownPosition){
 const scope=computerStorageKey(townPositionKey);
 const previous=history.state?.cloustraTown;
 const state={...history.state,cloustraTown:{scope,position}};
 // Opening a building, the office or a saved room from the map takes one step.
 // Further updates within that destination replace the same entry.
 if(state.cloustraWebDetail&&previous?.scope===scope&&previous.position?.place==='town'
   &&position.place!=='town'){
  history.pushState({...state,cloustraTownChild:'building'},'');
 }else{
  if(position.place==='town')delete state.cloustraTownChild;
  history.replaceState(state,'');
 }
 tabStorage()?.setItem(scope,JSON.stringify(position));
}
export interface OfficeReloadView {sessionId:string|null;overview:boolean}
// Restore the desk layout only on its own route. Legacy history entries can
// still carry an office marker on an explicit project session link.
function officeMarker(overview:boolean,address:string){
 return {scope:computerStorageKey('office'),address,overview,view:'office'};
}
export function rememberOfficeView(overview:boolean){
 const office=officeMarker(overview,location.pathname+location.search);
 history.replaceState({...history.state,cloustraOffice:office},'');
}
export function readOfficeView():OfficeReloadView|undefined {
 const office=history.state?.cloustraOffice;
 if(new URLSearchParams(location.search).has('workspaceSession')&&office?.view!=='office')return;
 if(office?.scope!==computerStorageKey('office')||office.address!==location.pathname+location.search)return;
 return {sessionId:new URLSearchParams(location.search).get('workspaceSession'),overview:office.overview===true};
}
function applicationLocation(app:ApplicationId|null,insideTown:boolean){
 const query=new URLSearchParams(window.location.search);query.delete('app');query.delete('home');query.delete('applications');query.delete('codexServer');query.delete('multiAgent');query.delete('town');query.delete('mail');query.delete('recents');query.delete('files');query.delete('workspaceTab');query.delete('workspaceProject');
 for(const key of marketKeys)query.delete(key);
 if(app===null){query.delete('inbox');query.set('home','1');}else query.set('app',app);
 let state=window.history.state;
 if(state?.cloustraMarket||state?.cloustraOffice||state?.cloustraTownChild||(!insideTown&&state?.cloustraTown)){
  state={...state};
  delete state.cloustraMarket;delete state.cloustraMarketPanel;delete state.cloustraOffice;
  if(!insideTown)delete state.cloustraTown;
  if(!insideTown||state.cloustraTownChild!=='building')delete state.cloustraTownChild;
 }
 return {state,query};
}
export function updateApplicationLocation(app:ApplicationId|null,insideTown=false):void {
 const {state,query}=applicationLocation(app,insideTown);
 window.history.replaceState(state,'',window.location.pathname+'?'+query.toString()+window.location.hash);
}
// Commit the session URL and its reload marker together. Intermediate addresses
// delay delivery of an already downloaded history response in Chromium.
export function updateTownSessionLocation(sessionId:string|null,officeOverview?:boolean){
 const {state,query}=applicationLocation(sessionId?'codex':null,true);
 query.delete('workspaceSession');
 if(sessionId)query.set('workspaceSession',sessionId);
 else query.set('town','1');
 const address=window.location.pathname+'?'+query.toString();
 const next=officeOverview===undefined?state:{...state,cloustraOffice:officeMarker(officeOverview,address)};
 window.history.replaceState(next,'',address+window.location.hash);
}
export interface WorkflowSessionRequest {id:number;threadId:string;workspaceSession?:AppWorkspaceSession;openFiles?:boolean;openUw?:'chat'|'gpt'|'supervision';historyTarget?:import('../shared/history-search').HistorySearchTarget}
export function rememberApplication(app:ApplicationId,storage:TabStorage|undefined=tabStorage()):void {
  if(!supportedApplication(app))return;
  try{storage?.setItem(computerStorageKey(applicationMemory),app);}catch{/* Private tabs may deny storage. */}
}
function validSessionId(app:LocalApplicationId,id:unknown):id is string {
  return typeof id==='string' && (app==='codex'?/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id):id.length<=200&&/^[a-z0-9_-]+::[a-f0-9]{16}$/i.test(id));
}
export function initialApplicationSession(app:LocalApplicationId,storage:TabStorage|undefined=tabStorage()):string|null {
  const saved=savedValue(sessionMemory(app),storage);return validSessionId(app,saved)?saved:null;
}
export function forgetApplicationSession(app:LocalApplicationId,id:string):void {const storage=tabStorage();if(savedValue(sessionMemory(app),storage)===id)try{storage?.setItem(computerStorageKey(sessionMemory(app)),'');}catch{}}
export function rememberApplicationSession(app:LocalApplicationId,id:string,storage:TabStorage|undefined=tabStorage()):void {
  if(!validSessionId(app,id))return;
  try{storage?.setItem(computerStorageKey(sessionMemory(app)),id);}catch{/* Keep navigation usable without storage. */}
}

export function applicationActionPath(app: ApplicationId, action: 'context' | 'open' | 'desktop') {
  return `/api/apps/${app}/${action}`;
}
export function applicationSessionPath(app: LocalApplicationId, sessionId: string) {
  return `/api/apps/${app}/sessions/${encodeURIComponent(sessionId)}`;
}
export function sessionListPath(search: string, offset: number, limit: number, app?: LocalApplicationId, archived: ArchivedFilter = 'all') {
  return `${app ? `/api/apps/${app}/sessions` : '/api/sessions'}?search=${encodeURIComponent(search)}&offset=${offset}&limit=${limit}&archived=${archived}`;
}
export function butlerChatEndpoint(app: ApplicationId) {
  if (app !== 'butler') throw new Error('请在对应应用的原会话中继续对话。');
  return '/api/chat';
}
export function hasNativeApps() {
  return typeof window !== 'undefined' && typeof window.webkit?.messageHandlers?.butlerApps?.postMessage === 'function';
}
export function hideNativeApplication() {
  window.webkit?.messageHandlers?.butlerApps?.postMessage({ action: 'hide' });
}
export function showApplication(app: ApplicationId) {
  if (!hasNativeApps()) return false;
  if (app === 'chatgpt') {
    window.webkit!.messageHandlers!.butlerApps!.postMessage({ action: 'show', app });
    return true;
  }
  hideNativeApplication();
  return false;
}

export function notifyNativeReady() {
  window.webkit?.messageHandlers?.butlerApps?.postMessage({ action: 'ready' });
}

export function listenToNativeApplications(onSelect: (id: ApplicationId) => void,onConnections?:()=>void) {
  const select = (event: Event) => {
    const id: unknown = (event as CustomEvent<{ id?: unknown }>).detail?.id;
    if (isApplicationId(id)) onSelect(id);
  };
  const localHistory = () => { hideNativeApplication(); };
  const connections=()=>onConnections?.();
  window.addEventListener('butler-select-app', select);
  window.addEventListener('butler-local-history', localHistory);
  window.addEventListener('cloustra-open-connections',connections);
  notifyNativeReady();
  return () => {
    window.removeEventListener('butler-select-app', select);
    window.removeEventListener('butler-local-history', localHistory);
    window.removeEventListener('cloustra-open-connections',connections);
  };
}
