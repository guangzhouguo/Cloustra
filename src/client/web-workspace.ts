import {readAndroidTab,type AndroidTab} from './android-workspace-view';
import {readColorPreference,readInterfaceTheme} from './theme';
import {isAndroidWorkspace} from './mobile-backup';

export interface WebWorkspaceList {tab:AndroidTab;projectId:string|null}
const tabs=new Set<string>(['chats','projects','town','discover','me']);

export function isBrowserWorkspace(){
  return window.top===window.self && !isAndroidWorkspace() && !window.cloustraWorkspaceView &&
    !window.cloustraWorkspaceBar && !window.webkit?.messageHandlers?.butlerApps && !/\bElectron\//.test(navigator.userAgent);
}

// Older account portals link to ?app=codex even when no conversation was selected.
export function webWorkspaceList(search:string):WebWorkspaceList|null {
  const query=new URLSearchParams(search);
  for(const [key,value] of query){
    if((key==='app'&&value==='codex')||key==='workspaceTab'||key==='workspaceProject')continue;
    return null;
  }
  const tab=query.get('workspaceTab');
  const projectId=query.get('workspaceProject');
  return {tab:tabs.has(tab??'')?tab as AndroidTab:'chats',
    projectId:tab==='projects'&&projectId&&projectId.length<=256?projectId:null};
}

function webListURL(target:string,tab:AndroidTab,projectId:string|null=null){
  const url=new URL(target,location.href);
  url.search='';url.hash='';
  if(tab!=='chats')url.searchParams.set('workspaceTab',tab);
  if(tab==='projects'&&projectId)url.searchParams.set('workspaceProject',projectId);
  return url;
}

/** The caller supplies a device URL from the validated directory. */
export function webDeviceURL(target:string){
  const tab=webWorkspaceList(location.search)?.tab??readAndroidTab();
  const url=webListURL(target,tab);
  url.searchParams.set('workspaceTab',tab);
  url.hash='mobile-view='+[tab,readColorPreference(),readInterfaceTheme()].join(',');
  return url.href;
}

export function showWebList(tab:AndroidTab,projectId:string|null,replace=false){
  const url=webListURL(location.href,tab,projectId);
  if(replace)history.replaceState(null,'',url);
  else if(url.href!==location.href){
    const parent=webWorkspaceList(location.search);
    history.pushState(projectId&&parent?.tab==='projects'&&!parent.projectId?{cloustraWebProject:true}:null,'',url);
  }
}

export function enterWebDetail(){
  const list=webWorkspaceList(location.search);
  if(!list||history.state?.cloustraWebDetail)return;
  // Town renders in the workbench, but its tab already owns a history entry.
  if(list.tab==='town')history.replaceState({cloustraWebDetail:list},'',location.pathname);
  else history.pushState({cloustraWebDetail:list},'',location.pathname);
}

/** Remove only list navigation metadata when returning to the regular workspace. */
export function leaveWebNavigation(){
  const url=new URL(location.href),state={...history.state};
  url.searchParams.delete('workspaceTab');
  url.searchParams.delete('workspaceProject');
  delete state.cloustraWebDetail;
  delete state.cloustraWebProject;
  history.replaceState(state,'',url);
}
