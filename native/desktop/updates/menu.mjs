import {workspaceEntryURL} from '../device-workspaces.mjs';

// Opening a signed file is a separate OS event, not a second step in an online update.
export function updateMenuItems(updates,window,labelFor,check=()=>updates.check(window)){
 if(updates?.check){
  const items=[{id:'cloustra-update',label:labelFor('检查更新…','Check for updates…'),click:check}];
  if(updates.cancel)items.push({label:labelFor('取消待安装更新','Cancel pending update'),click:()=>updates.cancel(window)});
  return items;
 }
 // Keep the prepared Windows update and its status watcher, and legacy Linux file installs.
 if(updates?.label||process.platform==='linux'&&updates?.install){
  const items=[{id:'cloustra-update',label:updates.label??labelFor('安装小更新包…','Install update…'),click:()=>updates.install(window)}];
  if(updates.cancel)items.push({label:labelFor('取消待安装更新','Cancel pending update'),click:()=>updates.cancel(window)});
  return items;
 }
 return [{id:'cloustra-update',label:labelFor('检查更新…','Check for updates…'),enabled:false}];
}

// One set of actions for the native menu and About, even when a language switch rebuilds the menu.
export function desktopMenuActions({host,window,updates,fileAccess,language,onError,platform=process.platform}){
 let busy=false;
 function action(run){
  return async()=>{
   if(busy||window.isDestroyed())return false;
   busy=true;
   try{return (await run())!==false;}
   catch(error){onError(error);return false;}
   finally{busy=false;}
  };
 }
 const check=typeof updates?.check==='function'?action(()=>updates.check(window)):undefined;
 const openFullDiskAccess=platform==='darwin'&&typeof fileAccess?.open==='function'?action(()=>fileAccess.open(language())):undefined;
 const quitAndStop=typeof host?.stop==='function'?action(async()=>{
  if(await host.stop()===false)return false;
  if(!window.isDestroyed())window.close();
 }):undefined;
 return {check,openFullDiskAccess,quitAndStop,items:labelFor=>[
  ...(openFullDiskAccess?[{label:labelFor('完全磁盘访问权限…','Full Disk Access…'),click:openFullDiskAccess}]:[]),
  ...updateMenuItems(updates,window,labelFor,check),
  ...(quitAndStop?[{label:labelFor('退出并停止后台','Quit and stop host'),click:quitAndStop}]:[]),
 ]};
}

// The renderer cannot select a host, supply a URL, or invoke arbitrary menu commands.
export function workbenchAbout({host,homeTab,tabs,window,actions,version}){
 const home=URL.parse(host?.homeURL);
 const local=home?.protocol==='http:'&&['127.0.0.1','[::1]'].includes(home.hostname)&&home.href===home.origin+'/';
 return async(event,action)=>{
  const denied=action==='info'?null:false;
  if(!local||!version||!['development','stable'].includes(host.channel))return denied;
  if(!homeTab?.home||!homeTab.workspace||homeTab.context?.mode!=='local'||homeTab.context.outdated
   ||homeTab.view?.webContents!==event.sender||!event.senderFrame||event.senderFrame!==event.sender.mainFrame)return denied;
  if(!workspaceEntryURL(event.senderFrame.url,home.href))return denied;
  if(action==='info')return {version,channel:host.channel,canCheck:!!actions.check,
   canOpenFullDiskAccess:!!actions.openFullDiskAccess,canQuitAndStop:!!actions.quitAndStop};
  if(tabs.hidden||tabs.current()!==homeTab||!homeTab.view.getVisible()||!event.sender.isFocused()||!window.isFocused())return false;
  if(action==='check')return actions.check?.()??false;
  if(action==='openFullDiskAccess')return actions.openFullDiskAccess?.()??false;
  if(action==='quitAndStop')return actions.quitAndStop?.()??false;
  return false;
 };
}
