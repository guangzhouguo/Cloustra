import {isSessionAgent,type WorkspaceAgent} from '../shared/agent-workspace';
import {CODEX_RECENT_LIMIT} from '../shared/session-sync';
import type {AppWorkspaceDirectory} from '../shared/agent-workspace';
import {apiGet,captureAccessCheck,directSelected,getAccessMode,getAccessSignal,isPairedRoomAccess} from './api';
import {SessionCache} from './session-cache';
import {readWorkspaceCache,workspaceReadPath} from './app-workspace-client';
import {isOfflineSessionDeleted,rememberOfflineSession} from './offline-sessions';
import {subscribeSyncEvents} from './sync-events';
import {SessionRepository} from './session-repository';
import {ownWorkspaceValue,parentWorkspaceValue} from './workspace-read-runtime';
import {appIsForeground,APP_SURFACE_CHANGE} from './app-surface-visibility';
import {watchWorkspaceLive,onWorkspaceLiveReady} from './workspace-live-client';

type Directory={current:AppWorkspaceDirectory|null};
const ownDirectory=()=>ownWorkspaceValue<Directory>('directory',()=>({current:readWorkspaceCache()}));
export function readSharedWorkspaceDirectory(){return parentWorkspaceValue<Directory>('directory')?.current??ownDirectory().current;}
export function rememberSharedWorkspaceDirectory(directory:AppWorkspaceDirectory){
 ownDirectory().current=directory;
}
type Owner={direct:()=>boolean;get:(direct:boolean)=>SessionRepository};
// Keep managed and native readers separate even when a directory has not
// arrived yet (for example on an Office deep link).
const repositoryKey=(provider?:WorkspaceAgent)=>provider?'sessions:'+provider:'sessions';
function ownRepository(provider?:WorkspaceAgent){return ownWorkspaceValue<Owner>(repositoryKey(provider),()=>{
 const readers=new Map<boolean,SessionRepository>(),check=captureAccessCheck();
 return {direct:directSelected,get:direct=>{
  let cache=readers.get(direct);if(cache)return cache;
  const canWatch=()=>{try{check();return direct===directSelected()&&appIsForeground()&&navigator.onLine!==false;}catch{return false;}};
  cache=new SessionRepository({check,keepRunning:id=>{
   if(direct||isPairedRoomAccess()||!canWatch())return false;
   const session=readSharedWorkspaceDirectory()?.sessions.find(s=>provider?s.id===id&&s.agent===provider:s.nativeThreadId===id);
   return !!session&&!session.archived&&isSessionAgent(session.agent)&&session.executionDriver!=='codex-server';
  },provider:id=>provider??readSharedWorkspaceDirectory()?.sessions.find(s=>s.id===id&&!s.nativeThreadId)?.agent??'codex',
  read:(path,signal)=>apiGet(workspaceReadPath(path,readSharedWorkspaceDirectory(),directSelected()),signal),save:detail=>{if((detail.session.provider==='codex'||detail.session.provider==='deepseek')&&!isOfflineSessionDeleted(detail.session.id))void rememberOfflineSession(detail);},onLiveReady:callback=>onWorkspaceLiveReady(callback,'body'),watch:(id,cursor,update,lost,native)=>{
   if(direct||!canWatch())return;
   const session=readSharedWorkspaceDirectory()?.sessions.find(s=>s.nativeThreadId===id||s.agent!=='codex'&&s.id===id);
   const managed=provider?provider!=='codex':!!session&&session.agent!=='codex';
   return watchWorkspaceLive({kind:'session',operation:managed||session?'workspace.sync':'codex.sync',id:managed?id:session?.id??id,limit:managed?100:CODEX_RECENT_LIMIT},cursor,update,lost,managed||session?.executionDriver==='codex-server'?undefined:native);
  }});
  const current=cache;
  const changed=subscribeSyncEvents('session','*',id=>current.invalidate(id));
  const deleted=subscribeSyncEvents('session-deleted','*',id=>{if(id)current.remove(id);});
  const signal=getAccessSignal();
  const pause=()=>current.pauseBackground();
  const visibility=()=>{if(!canWatch())pause();};
  if(!direct&&typeof document!=='undefined'){
   document.addEventListener('visibilitychange',visibility,{signal});
   window.addEventListener(APP_SURFACE_CHANGE,visibility,{signal});
   window.addEventListener('pagehide',pause,{signal});
   window.addEventListener('offline',pause,{signal});
  }
  signal.addEventListener('abort',()=>{changed();deleted();current.clear();},{once:true});
  readers.set(direct,cache);return cache;
 }};
});}
/** Data may be borrowed across Office documents; the reader always follows the consumer's route. */
export function workspaceSessionCache(provider?:WorkspaceAgent){
 // The containing document owns the reader shared with its Office frames.
 ownRepository(provider);
 const current=()=>{const direct=directSelected(),parent=direct||isPairedRoomAccess()?undefined:parentWorkspaceValue<Owner>(repositoryKey(provider));return parent&&!parent.direct()?parent.get(false):ownRepository(provider).get(direct);};
 return {invalidate:(id:string)=>current().invalidate(id),peek:(id:string,flush=true)=>current().peek(id,flush),read:(id:string,signal:AbortSignal)=>current().read(id,signal),remember:(detail:import('../shared/types').SessionDetail)=>current().remember(detail),live:(id:string)=>current().live(id),watch:(id:string,update:(detail:import('../shared/types').SessionDetail)=>void,lost:()=>void)=>current().watch(id,update,lost)};
}

/** Only the single project surface (also used by inline Office and phone)
 * keeps paged views across remounts. Separate Office documents keep independent
 * scroll positions and never borrow their parent's history panes. */
export function projectHistoryCache(provider?:WorkspaceAgent){
 const direct=directSelected();
 return ownWorkspaceValue('project-history:'+getAccessMode()+':'+direct+':'+repositoryKey(provider),()=>{
  const cache=new SessionCache({
   recent:workspaceSessionCache(provider),
   read:(path,signal)=>apiGet(workspaceReadPath(path,readSharedWorkspaceDirectory(),direct),signal),
  });
  const deleted=subscribeSyncEvents('session-deleted','*',id=>{if(id)cache.remove(provider&&provider!=='deepseek'?provider:'codex',id);});
  getAccessSignal().addEventListener('abort',()=>{deleted();cache.clear();},{once:true});
  return cache;
 });
}
