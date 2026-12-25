import {registerBrowserExtensions} from './generated/browser-extensions.mjs';
import {keyringNavigation} from './keyring-navigation.mjs';
import {createWebsitePasswords,workbenchKeyring,readSshAuthorization} from './web-passwords.mjs';
import {deviceSshPermissions} from './device-ssh.mjs';
import {accountPhoneForTab,loadAccountDirectory,renameAccountDevice} from './account-phones.mjs';
import {createNativeFileSync} from './file-sync.mjs';
import {captionInsets,createWindowCaption,windowsTitlebarOverlay} from './window-caption.mjs';
import {CollaborationView} from './collaboration-view.mjs';
import {CollaborationAccess,collaborationDirectory,trustedCollaborationCaller,nativeCollaborationURL} from './collaboration.mjs';
import {SpaceReceiver} from './spaces/receiver.mjs';
import {SpaceReceiverWindow,trustedSpaceCaller} from './spaces/window.mjs';
import {PageClient,hostPageConnection} from './page-handoff/client.mjs';
import {PageEndpoint} from './page-handoff/endpoint.mjs';
import {createPageReceiver,receiverHostId} from './page-handoff/receiver.mjs';
import {hasUnsavedInput} from './page-handoff/input-state.mjs';
import {hostname,release} from 'node:os';
import {LoginHandoff} from './login-handoff.mjs';
import {registerWebmail} from './webmail-window.mjs';
import {createOfficialMail} from './official-mail.mjs';
import {openGoogleMailOAuth} from './mail-oauth.mjs';
import {createNativeBrowserRuntime} from './native-browser/runtime.mjs';
import {DevicePageDirectory,refreshPageReceivers} from './device-page-directory.mjs';
import {HostBrowserController} from './host-browser.mjs';
import {setNewTabLanguage} from './new-tab-protocol.mjs';
import {NEW_TAB_URL,isNewTabURL} from './new-tab-url.mjs';
import {AccountClient} from './accounts.mjs';
import {MeetingOutline} from './meeting-view.mjs';
import {MeetingCapturePicker} from './meeting-capture-picker.mjs';
import {createRequire} from 'node:module';
import {AccountSocialView} from './social-view.mjs';
import {openSocialSession} from './social-session.mjs';
import {app,BrowserWindow,WebContentsView,session,ipcMain,dialog,Menu,net,clipboard,ClipboardItem,powerMonitor,safeStorage,nativeImage,nativeTheme,desktopCapturer,screen,systemPreferences,globalShortcut,shell} from 'electron';
import {readFile,writeFile,rename,mkdir,lstat,realpath} from 'node:fs/promises';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {createMacOwnerConfirmation} from './mac-owner-confirmation.mjs';
import {join,dirname,extname,isAbsolute} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {desktopPaintPackage} from './generated/paint-package.mjs';
import {createHash,randomUUID} from 'node:crypto';
import {createConsoleView,createWebsiteSession,createWebsiteView,createAccountSpaceView,websiteRequestMethod,recordWebsiteRequest} from './engine.mjs';
import {createUpdateWork} from './update-work.mjs';
import {desktopMenuActions,workbenchAbout} from './updates/menu.mjs';
import {BrowserTabs,websiteURL} from './tabs.mjs';
import {createRemoteContext,restrictControlSession} from './browser-context.mjs';
import {parseBrowserTarget,targetPartition,allowsControlURL} from './browser-target.mjs';
import {usesLegacyRemoteSession} from './browser-migration.mjs';
import {startHostWithRecovery,validPairingURL} from './host.mjs';
import {zcodePairing} from './zcode-pairing.mjs';
import {startControl} from './control.mjs';
import {TaskBrowserController} from './task-browser.mjs';
import {createTaskTabAdapter} from './task-tab-adapter.mjs';
import {createOfflineRemoval,DeviceAliases,DeviceCatalog,workspaceDeviceChoices} from './devices.mjs';
import {DeviceWorkspaces,plainWorkspaceURL} from './device-workspaces.mjs';
import {restoreOwnedWebsiteEntries} from './browser-state.mjs';
import {requestConsoleRoute,reportConsoleRoute} from './console-route.mjs';
import {createClipboardFiles} from './clipboard-files.mjs';
import {inlineWorkspaceBar,allowWorkbenchClipboardWrite,documentTabCaller,reportDocumentTabs,requestDocumentTab} from './document-tabs.mjs';
import {AccountHostConnection} from './account-host-connection.mjs';
import {requestLocalJSON} from './local-request.mjs';
import {createDeviceQuotaReader,deviceQuotaSource} from './device-quota.mjs';
import {createDownloads} from './downloads.mjs';
import {ScreenshotController} from './screenshots.mjs';
import {DesktopScreenshotSources,bindScreenshotShortcut} from './desktop-screenshot-sources.mjs';
import {DesktopScreenshotFrame} from './desktop-screenshot-frame.mjs';
import {storeConsoleDownloads,consoleDownloadRows} from './console-downloads.mjs';
import {desktopWorkspaceAssets,installDesktopWorkspaceAssets} from './workspace-assets.mjs';
import {workspacePresentation} from './workspace-presentation.mjs';

const root=dirname(fileURLToPath(import.meta.url));
const newTabURL=NEW_TAB_URL;
export async function createDesktopApp({profile,homeURL,cloudConnector,host,updates,desktopVersion,restore=true,visible=true,exposeControl=true,accountOrigin,screenshotShortcuts=visible,localizeAbout,fileAccess,openFeatureStatus}){
 // Electron derives its HTTP identity from the localized application name.
 // Keep the display name and actual engine versions; HTTP products must be ASCII.
 app.userAgentFallback=app.userAgentFallback.replace(/[^\x20-\x7e]/g,'');
 await mkdir(profile,{recursive:true,mode:0o700});
 const loginClientFile=join(profile,'login-client.json');let loginClientId;
 try{loginClientId=JSON.parse(await readFile(loginClientFile,'utf8')).id;}catch{}
 if(typeof loginClientId!=='string'||!/^[-a-f0-9]{36}$/.test(loginClientId)){loginClientId=randomUUID();await writeFile(loginClientFile,JSON.stringify({id:loginClientId}),{mode:0o600});}
 const pageClients=new Map();
 let home=host?new URL(host.homeURL):undefined,homeSession,defaultContext,downloadManager,accountHostConnection,accountConnection;
 let message='',tabs,window,closed=false,persistTimer,taskBrowser,taskAdapter,downloads=[],downloadsOpen=false,hostState=host?'正在准备本机后台':'';
 let spaceReceiver,spaceUI,collaborationView,keyringOverlay,meetingPicker;
 let webmail,officialMail,websitePasswords,browserExtensions,workspaces,fileSync,hostBrowser,nativeBrowser,pageDirectory,loginHandoff,screenshots,screenshotHotkey,socialView;
 const developmentAllowed=host?.channel!=='stable';
 const catalog=new DeviceCatalog({profile,developmentAllowed,allowHTTP:!!cloudConnector,local:!!host,accountOnly:!!host});
 let localSetup,deviceSsh,accountRecovery=null,pendingWebsiteEntries=[];
 const accounts=new AccountClient({profile,developmentAllowed,safeStorage,origin:accountOrigin,onChange:()=>{webmail?.onOwnerChange();websitePasswords?.prepareReader();publish();void socialView?.startInbox();},onInvalid:clearAccountContexts});
 const deviceQuota=createDeviceQuotaReader({
  source:()=>{
   const source=deviceQuotaSource(workspaces,catalog,accounts);
   return source?.local&&accountHostConnection?.hostStatus!=='ready'?null:source;
  },
  connection:async({local,target})=>{
   if(local&&homeSession&&home)return {session:homeSession,entry:home};
   if(!target)throw Error('主机入口暂不可用');
   if(target.accountId){
    try{accounts.credential(target.accountId);}catch(error){throw Object.assign(error,{status:401});}
   }
   const context=await getContext(target);
   if(context.outdated)throw Object.assign(Error('主机入口已失效'),{status:403});
   return {session:context.controlSession,entry:new URL(target.url)};
  },
 });
 catalog.onAccountSelect=id=>accounts.select(id);
 // Stable installations must wait for lifecycle to verify the local service
 // before restoring any account or deciding where to send credentials.
 let awaitingGateway=!developmentAllowed;
 if(!awaitingGateway)await accounts.load();
 if(catalog)await catalog.load();
 const contexts=new Map(),contextPromises=new Map(),permissionCleanups=[],blockedOrigins=home?[home.origin]:[];
 const presentation=await workspacePresentation(profile,{openFeatureStatus});
 setNewTabLanguage(presentation.language);
 const labelFor=(zh,en)=>presentation.language==='en'?en:zh;
 const workspaceAssets=host?.root?desktopWorkspaceAssets(join(host.root,'dist','client')):null;
 const clientTargetFile=join(profile,'browser-target.json');
 if(host){
  homeSession=session.fromPartition('persist:cloustra-workbench-'+createHash('sha256').update(home.origin).digest('hex').slice(0,16));await homeSession.setProxy({mode:'direct'});restrictControlSession(homeSession,home.href);
  defaultContext={id:'local',mode:'local',session:await createWebsiteSession('persist:websites')};
 }
 function permissions(ses,capture){
  ses.setPermissionCheckHandler(()=>false);
  ses.setPermissionRequestHandler((contents,permission,callback,details)=>{
   if(officialMail?.isPreparing(contents))return callback(false);
   if(permission==='clipboard-sanitized-write')return callback(allowWorkbenchClipboardWrite(contents,details,tabs,home?.href));
   if(!['fullscreen','media','clipboard-read','notifications','geolocation'].includes(permission)||!contents||contents.isDestroyed())return callback(false);
   void dialog.showMessageBox(window,{type:'question',title:labelFor('网站权限','Site permissions'),message:new URL(contents.getURL()).origin+'\n'+labelFor('请求 '+permission,'Requests access to '+({fullscreen:'full screen',media:'the camera or microphone','clipboard-read':'the clipboard',notifications:'notifications',geolocation:'your location'})[permission]),buttons:[labelFor('不允许','Don’t allow'),labelFor('允许本次','Allow once')],defaultId:0,cancelId:0}).then(r=>callback(r.response===1)).catch(()=>callback(false));
  });
  if(capture){ses.on('will-download',capture);permissionCleanups.push(()=>ses.removeListener('will-download',capture));}
 }
 async function getContext(target){
  const key=targetPartition(target);if(contexts.has(key))return contexts.get(key);if(contextPromises.has(key))return contextPromises.get(key);
  const generation=accounts.generation;
  const promise=Promise.resolve().then(async()=>createRemoteContext({target,profile,cloudConnector,workspaceAssets,account:target.accountId?accounts.credential(target.accountId):undefined,legacy:!host&&await usesLegacyRemoteSession(profile,target),onChange:publish,onDownload:captureDownload,configureMail:permissions,
   isBusy:()=>downloadManager?.isBusy(target.id)||tabs?.items.some(t=>!t.home&&!t.gateway&&!t.management&&t.context?.id===key&&(t.view?.webContents?.isLoading())),
  })).then(async context=>{if(target.accountId&&generation!==accounts.generation){await context.close();throw Error('帐号已切换');}contexts.set(key,context);if(browserExtensions)await browserExtensions.initialize(context.session);attachPageContext(context);permissions(context.session);permissions(context.controlSession);const origin=new URL(target.url).origin;if(!blockedOrigins.includes(origin))blockedOrigins.push(origin);return context;}).finally(()=>contextPromises.delete(key));
  contextPromises.set(key,promise);return promise;
 }
 function savedTarget(value){
  const target=parseBrowserTarget(value?.url,{name:value?.name,allowHTTP:!!cloudConnector});
  if(value?.accountId)accounts.credential(value.accountId);
  return {...target,id:parseBrowserTarget(value?.id,{allowHTTP:!!cloudConnector}).id,...(value?.accountId?{accountId:value.accountId}:{})};
 }
 async function configureRemoteClient(value,{persist=true}={}){
  const target=parseBrowserTarget(value,{allowHTTP:!!cloudConnector});
  const context=await getContext(target);
  if(persist){await writeFile(clientTargetFile+'.tmp',JSON.stringify({version:1,url:target.url}),{mode:0o600});await rename(clientTargetFile+'.tmp',clientTargetFile);}
  home=new URL(target.url);homeSession=context.controlSession;defaultContext=context;catalog.add({url:target.url,name:target.name});catalog.select(target.id);
  if(tabs){Object.assign(tabs,{homeURL:home.href,homeSession,defaultContext:context,lastContext:context});tabs.select(tabs.add(home.href,{home:true,context}).id);}
 }
 if(!host){
  if(homeURL)await configureRemoteClient(homeURL,{persist:false});
  else try{const saved=JSON.parse(await readFile(clientTargetFile,'utf8'));await configureRemoteClient(saved.url,{persist:false});}catch{}
 }
 downloadManager=await createDownloads({profile,home:host?home:undefined,homeSession:host?homeSession:undefined,onChange:records=>{downloads=records;publish();},resolveTarget:async target=>{
  const context=contexts.get(targetPartition(savedTarget(target)));
  if(!context?.active)throw Object.assign(Error('请先打开原下载目标的连接网页版，再继续保存。'),{code:'TARGET_UNAVAILABLE'});
  return {home:new URL(context.target.url),homeSession:context.controlSession};
 }});
 function captureDownload(event,item,destination,target,contents){
  if(officialMail?.isPreparing(contents)){event.preventDefault();return;}
  downloadManager.capture(event,item,destination,target);
  if(!tabs?.downloadStarted(contents,item))return;
  downloadsOpen=true;tabs.hidden=true;tabs.layout();publish();
 }
 const captureClient=(event,item,contents)=>captureDownload(event,item,'client',undefined,contents);
 if(host){permissions(defaultContext.session,captureClient);permissions(homeSession,captureClient);}
 const hasWindowMenu=process.platform!=='darwin';
 const windowTitle=()=>host
  ?host.channel==='stable'?labelFor('云舱','Cloustra'):labelFor('云舱 Cloustra·开发版','Cloustra · Development')
  :labelFor('云舱浏览器 Cloustra · 开发版','Cloustra Browser · Development');
 const mergedTitlebar=!!host&&['linux','win32'].includes(process.platform);
 // Windows 11 needs native maximize hit testing for the Snap Layouts flyout.
 const localCaption=mergedTitlebar&&(process.platform==='linux'||
  (Number(release().split('.')[2])<22000&&!nativeTheme.shouldUseHighContrastColors));
 const titlebarOverlay=()=>windowsTitlebarOverlay(nativeTheme.shouldUseDarkColors);
 const titlebarCSS=mergedTitlebar?(await Promise.all(['window-titlebar.css','workspace-toolbar.css'].map(file=>readFile(join(root,file),'utf8')))).join('\n'):'';
 let styledWorkspace;
 function styleWorkspaceTitlebar(contents){
  if(contents?.isDestroyed())contents=undefined;
  const zoom=localCaption&&contents?contents.getZoomFactor():1;
  if(styledWorkspace?.contents===contents&&(!contents||styledWorkspace.zoom===zoom))return;
  if(styledWorkspace){
   const {contents:previous,key}=styledWorkspace;
   void key.then(id=>{if(id&&!previous.isDestroyed())return previous.removeInsertedCSS(id);}).catch(()=>{});
  }
  styledWorkspace=contents?{contents,zoom,key:contents.insertCSS(titlebarCSS+(localCaption?captionInsets(zoom):'')).catch(()=>null)}:undefined;
 }
 window=new BrowserWindow({show:visible,...(localCaption?{frame:false}:mergedTitlebar?{titleBarStyle:'hidden',titleBarOverlay:titlebarOverlay()}:{}),...(hasWindowMenu?{autoHideMenuBar:true,icon:join(root,'launcher.png')}:{}),width:1280,height:900,minWidth:650,minHeight:450,title:windowTitle(),backgroundColor:'#f5f7f4',webPreferences:{preload:join(root,'preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true}});
 const layoutCaption=localCaption?createWindowCaption(window):null;
 if(mergedTitlebar)window.on('page-title-updated',event=>event.preventDefault());
 if(localCaption){
  window.webContents.on('did-finish-load',()=>void window.webContents.insertCSS(captionInsets()));
 }else if(mergedTitlebar){
  const updateTitlebarColors=()=>window.setTitleBarOverlay(titlebarOverlay());
  nativeTheme.on('updated',updateTitlebarColors);
  window.once('closed',()=>nativeTheme.off('updated',updateTitlebarColors));
 }
 function currentContext(){
  const tab=tabs?.current();
  return workspaces?.activePhone?tab.context:workspaces?.context??tab?.context??tabs?.lastContext??defaultContext;
 }
 function publishDownloadProgress(){
  if(!window||window.isDestroyed()||!tabs)return;
  const tab=tabs.current();
  const rows=tab&&!tabs.hidden?[...consoleDownloadRows(tab),...(collaborationView?.downloadProgress(tab.view?.webContents)??[])]:[];
  window.webContents.send('console-downloads:progress',rows);
 }
 let deviceDirectory=[],accountPhones=[],directoryVersion=0;
 function namedAccount(){
  if(!accounts.data)return null;
  return {...accounts.data,hosts:accounts.data.hosts.map(host=>{
   const row=deviceDirectory.find(h=>h.owner===accounts.data.account.id&&h.hostId===host.id);
   const local=localSetup?.hostId===host.id&&Object.hasOwn(localSetup,'displayName');
   const alias=local?localSetup.displayName:row?.alias;
   return {...host,name:alias??host.name};
  })};
 }
 function useDeviceDirectory(rows,{subscribe=true}={}){
  deviceDirectory=rows;accountPhones=rows.flatMap(row=>row.phones);
  if(accounts.data){
   catalog.useAccount({...namedAccount(),origin:accounts.origin,selectedId:accounts.selectedId},localSetup);
   if(subscribe)connectPageDirectories();
  }
 }
 async function refreshNames(){
  const version=++directoryVersion,account=accounts.data,generation=accounts.generation;
  if(!account)return;
  const rows=await loadAccountDirectory(accounts,deviceDirectory);
  if(accounts.data?.account.id===account.account.id&&accounts.generation===generation&&directoryVersion===version)useDeviceDirectory(rows);
 }

 let presenceRead;
 function refreshDevicePresence(){
  const owner=accounts.data?.account.id,generation=accounts.generation;
  if(!owner)return Promise.resolve();
  if(presenceRead?.generation===generation)return presenceRead.promise;
  const promise=accounts.refresh().then(()=>{
   if(accounts.data?.account.id===owner&&accounts.generation===generation)return refreshNames();
  }).finally(()=>{if(presenceRead?.promise===promise)presenceRead=undefined;});
  presenceRead={generation,promise};return promise;
 }

 const phoneForTab=tab=>accountPhoneForTab(tab,accounts,accountPhones);
 let expandedTools=false;
 const workspaceActive=()=>!!host&&!!tabs?.current()?.workspace&&!socialView?.opened;
 const addressVisible=()=>!socialView?.opened&&!workspaces?.activePhone&&(!workspaceActive()||expandedTools||!tabs.current()?.simpleWorkspace);
 const routesVisible=()=>expandedTools&&!workspaces?.activePhone&&!socialView?.opened&&!!workspaces?.selected&&!workspaces.localWorkspace&&!workspaces.managementOpen;
 // Connectivity checks and the optional address controls do not take
 // ownership of the tab strip away from an already mounted workspace.
 const inlineToolbar=()=>workspaceActive()&&inlineWorkspaceBar(tabs.current())&&!tabs.hidden;
 const deviceAliases=new DeviceAliases();
 const displayName=device=>deviceAliases.name(device,accounts.snapshot(),presentation.language);
 let nameRecipient,lastDeviceName;
 function publishWorkspaceName(force=false){
  const tab=tabs.current(),recipient=inlineToolbar()&&!tab.context?.outdated?tab.view?.webContents:undefined;
  if(!recipient||recipient.isDestroyed()){nameRecipient=undefined;return;}
  const name=deviceAliases.workspaceName(tab,catalog.get(tab.deviceId),accounts.snapshot(),presentation.language);
  if(force||recipient!==nameRecipient||name!==lastDeviceName){
   nameRecipient=recipient;lastDeviceName=name;
   recipient.send('workspace-bar:device-name',name);
  }
 }
 let webTabsRecipient,webTabsStamp;
 function publishWorkspaceTabs(tabStates,force=false){
  const workspace=tabs.current(),recipient=inlineToolbar()&&!workspace.context?.outdated?workspace.view?.webContents:undefined;
  if(!recipient||recipient.isDestroyed()){webTabsRecipient=undefined;return;}
  const rows=workspaces?.workspaceWebTabs(tabStates)??[];
  if(socialView?.hasActiveConference())rows.unshift({id:'active-conference',title:'返回会议',conference:true});
  const stamp=JSON.stringify(rows);
  if(force||recipient!==webTabsRecipient||stamp!==webTabsStamp){
   webTabsRecipient=recipient;webTabsStamp=stamp;recipient.send('workspace-bar:web-tabs',rows);
  }
 }
 function publish(){
  if(!window||window.isDestroyed()||!tabs)return;
  officialMail?.onChange();
  const context=currentContext(),connected=context?.mode==='connected',hostPage=tabs.current()?.hostBrowser?tabs.current():undefined;
  if(socialView?.opened||pageDirectory?.visible||downloadsOpen){
   tabs.hidden=true;tabs.layout();socialView?.layout();
  }
  keyringOverlay?.refresh();
  meetingPicker?.refresh();
  websitePasswords?.changed();
  const titlebarVisible=mergedTitlebar&&!window.isFullScreen()&&!tabs.fullscreen;
  const inline=inlineToolbar();
  const tabStates=tabs.snapshot().map(tab=>{
   const phone=phoneForTab(tab);
   return phone?{...tab,phoneName:phone.name}:tab;
  });
  publishWorkspaceName();
  publishWorkspaceTabs(tabStates);
  styleWorkspaceTitlebar(titlebarVisible&&inline?tabs.current().view?.webContents:undefined);
  const current=tabs.current();
  const appearanceOwner=current?.workspace?current:tabs.items.find(tab=>tab.workspace&&tab.id===current?.returnWorkspaceId)??workspaces?.consoleTab;
  const appearance=appearanceOwner?.appearance;
  layoutCaption?.(titlebarVisible,inline||appearance?.design==='navigator'?appearance?.color??null:null,presentation.language);
  const workspaceState=workspaces?.snapshot({accountOpen:socialView?.opened,pageDirectoryOpen:pageDirectory?.visible});
  if(workspaceState?.localWorkspace&&accountHostConnection?.hostStatus==='starting'){
   workspaceState.workspaceStatus='starting';
   workspaceState.workspaceDocumentFailed=false;
  }
  window.webContents.send('browser:state',{language:presentation.language,collapseTools:expandedTools&&workspaceActive()&&!tabs.hidden,storeExtension:browserExtensions?.storeStatus(current)??null,websitePasswords:websitePasswords?.state(),appearance,canReturnToWorkspace:!!workspaces?.canReturnToSession(tabs.current()),windowTitlebar:titlebarVisible,workspaceActive:workspaceActive(),inlineToolbar:inline,simpleWorkspace:workspaceActive()&&!!tabs.current().simpleWorkspace&&!tabs.hidden&&!expandedTools&&!tabs.current().documentTabs?.tabs?.length,expandedTools,addressVisible:addressVisible(),routesVisible:routesVisible(),systemScreenshot:true,screenshotAvailable:screenshots?.systemAvailable??false,screenshotShortcutRegistered:screenshotHotkey?.registered??null,socialOpen:!!socialView?.opened,conferenceActive:!!socialView?.hasActiveConference(),socialURL:socialView?.conferencePage()?accounts.origin+new URL(socialView.view.webContents.getURL()).pathname:accounts.origin?accounts.origin+'/social/':null, ...workspaceState,deviceQuotaHost:deviceQuota.state(),canNameLocal:!!localSetup&&Object.hasOwn(localSetup,'displayName'),nameableHosts:deviceDirectory.filter(d=>d.owner===accounts.data?.account.id&&d.csrfToken).map(d=>d.hostId),accountPhones:accountPhones.filter(p=>p.owner===accounts.data?.account.id),pageDirectory:pageDirectory?.snapshot(),loginHandoff:loginHandoff?.snapshot(),account:accounts.snapshot(),accountConnection,accountRecovery,devicesEnabled:true,hasLocalHost:!!host,tabs:tabStates,state:connected?(context.outdated?'旧入口 · ':'')+context.state:host?'本机浏览器 · 使用本机网络':'请填写自己的电脑连接入口',message,route:connected?context.route:'local',mode:connected?'connected':'local',switching:!!context?.switching,home:home?.href,...(hostPage?.hostState?{browserRoute:hostPage.hostState.route??(connected?'cloud':'local'),route:hostPage.hostState.route??(connected?'cloud':'local'),state:hostPage.hostState.error||'网页与登录保存在当前主机'}:{}),unified:!!host,needsTarget:!host&&!home,hostState,downloads:downloads.filter(item=>!item.target?.accountId||item.target.accountId===accounts.data?.account.id),downloadsOpen});
  publishDownloadProgress();
 }
 async function openConnection(){if(host&&workspaces)await workspaces.select('local',{projects:true,connection:true});}
 async function changeRoute(value){
  if(workspaces){await workspaces.changeBrowserRoute(value);return;}
  const context=currentContext();if(context?.mode!=='connected')throw Error('请先打开本机连接网页版。');await context.changeRoute(value);
 }
 const reconnect=()=>{for(const context of contexts.values())context.resume();},check=()=>{currentContext()?.check?.();};
 powerMonitor.on('resume',reconnect);window.on('focus',check);
 const stateFile=join(profile,'tabs.json');let saving=Promise.resolve();
 function changed(){publish();if(closed)return;for(const client of pageClients.values())client.changed();clearTimeout(persistTimer);persistTimer=setTimeout(()=>void persist(),400);}
 function persist(){if(!tabs)return saving;const value=JSON.stringify({version:2,tabs:[...tabs.snapshot().filter(t=>!t.gateway&&!t.management&&!t.sensitive&&!t.officialMail).map(t=>({id:t.id,url:t.url,home:t.home,deviceId:t.deviceId,context:t.context,hostBrowser:t.hostBrowser,hostRequestId:t.hostRequestId,hostTabId:t.hostTabId})),...pendingWebsiteEntries.filter(t=>awaitingGateway||t.context?.target?.accountId===accounts.data?.account.id)],active:tabs.active});saving=saving.catch(()=>{}).then(async()=>{await writeFile(stateFile+'.tmp',value,{mode:0o600});await rename(stateFile+'.tmp',stateFile);});return saving;}
 async function restorePendingPages(directoryReady){
  if(awaitingGateway)return;
  const entries=pendingWebsiteEntries;pendingWebsiteEntries=[];
  pendingWebsiteEntries.push(...await restoreOwnedWebsiteEntries(entries,{catalog,accountId:accounts.data?.account.id,directoryReady,getContext,
   hasWorkspace:(id,target)=>tabs.items.some(tab=>tab.workspace&&tab.deviceId===id&&!tab.context?.outdated&&
    tab.view&&!tab.view.webContents.isDestroyed()&&!tab.loadFailed&&!tab.readinessFailed&&
    tab.context?.target?.accountId===target.accountId&&tab.context?.target?.id===target.id),
   add:(url,options)=>{const entry=entries.find(item=>item.id===options.id);return entry?.hostBrowser?hostBrowser.restore(url,entry,options):tabs.add(url,options);}}));
 }
 function onWorkspaceLink(url,tab){
  if(!host||workspaces?.consoleTab!==tab||tabs.hidden)return false;
  const destination=workspaces.workspaceDestination(url,{plain:true});
  if(!destination)return false;
  // Do not rebuild the active session just to open its own link.
  if(tab.view.webContents.getURL()!==url)queueMicrotask(()=>{
   if(tab!==tabs.current()||tab!==workspaces.consoleTab||tab.context?.outdated||tabs.hidden)return;
   void workspaces.openWorkspace(destination).catch(error=>{message=error.message;publish();});
  });
  return true;
 }
 tabs=new BrowserTabs({window,onWorkspaceLink,websiteSession:defaultContext?.session,homeSession,homeURL:home?.href,defaultContext,homePreload:join(root,'workbench-preload.cjs'),consolePreload:join(root,'console-preload.cjs'),hostBrowserPreload:join(root,'host-browser-preload.cjs'),onHomeNavigate:(url,tab)=>{if(tab!==tabs.current())throw Error('请在当前标签打开网页');return workspaces?workspaces.browse(url):hostBrowser.open(url,{context:defaultContext,deviceId:tab.deviceId});},readHost:tab=>hostBrowser.read(tab),onCloseTab:tab=>{if(tab.hostBrowser)return hostBrowser.closeTab(tab);},onWebsitePopup:(parent,child)=>nativeBrowser?.popup(parent,child),websiteContextFor:(id,tab)=>workspaces?.websiteContextFor(id,tab?.context),pinHome:!!host,onLayout:()=>{collaborationView?.refresh();layoutCaption?.(!tabs?.fullscreen);keyringOverlay?.refresh();},showHeader:()=>!inlineToolbar(),showAddressBar:addressVisible,showConnectionBar:routesVisible,onSelect:(tab,previous)=>{if(previous!==tab)expandedTools=false;workspaces?.follow(tab,previous);presentation.activate(tab);},onChange:changed,onError:error=>{message=error;publish();}});
 const desktopFrame=new DesktopScreenshotFrame({BrowserWindow,session,imageFromPNG:bytes=>nativeImage.createFromBuffer(bytes)});
 const desktopSources=new DesktopScreenshotSources({desktopCapturer,screen,systemPreferences,captureFrame:source=>desktopFrame.capture(source),closeCapture:()=>desktopFrame.close()});
 screenshots=new ScreenshotController({language:()=>presentation.language,window,tabs,BrowserWindow,ipc:ipcMain,dialog,blocked:()=>!!keyringOverlay?.opened,
  writeClipboardPNG:png=>clipboard.write([new ClipboardItem({'image/png':new Blob([png],{type:'image/png'})})]),
  downloadsPath:()=>app.getPath('downloads'),imageFromPNG:bytes=>nativeImage.createFromBuffer(bytes),desktopSources,onChange:publish});
 if(screenshotShortcuts)screenshotHotkey=bindScreenshotShortcut({globalShortcut,run:()=>screenshots.openSystem(),onError:showScreenshotError});
 async function showScreenshotError(error){
  if(closed||window.isDestroyed())return;
  message=error.message;publish();window.show();
  try{
   const permission=error.code==='SCREEN_PERMISSION',result=await dialog.showMessageBox(window,{type:'warning',title:labelFor('无法截取屏幕','Unable to capture the screen'),message:labelFor(error.message,permission?'Allow screen recording for Cloustra in System Settings.':'Couldn’t take a screenshot. Try again.'),buttons:permission?[labelFor('打开系统设置','Open System Settings'),labelFor('取消','Cancel')]:[labelFor('知道了','OK')],defaultId:0,cancelId:permission?1:0});
   if(permission&&result.response===0)await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
  }catch{}
 }
 // This channel can only *ask*. Neither web content nor the agent can
 // supply a package path, choose a button or handle a system password.
 const macConfirmation=process.platform==='darwin'&&host?createMacOwnerConfirmation({
  identity:()=>{
   const session=accounts.data?.session;
   const device=namedAccount()?.hosts.find(h=>h.id===localSetup?.hostId);
   if(!device||!session||session.expiresAt<=Date.now()||window.isDestroyed()||
      powerMonitor.getSystemIdleState(60)==='locked')return null;
   return {deviceId:device.id,deviceName:device.name,accountId:accounts.data.account.id,generation:accounts.generation};
  },
  stillRequested:async input=>(await localJSON('api/credentials/mac-request-live',input)).live===true,
  confirm:async({deviceName,sessionId,operation,signal})=>{
   const storage=operation==='safe-storage';
   if(window.isMinimized())window.restore();
   window.show();
   const choice=await dialog.showMessageBox(window,{
    signal,type:'question',defaultId:0,cancelId:0,noLink:true,
    title:labelFor('云舱 · 本次确认','Cloustra · One-time approval'),
    message:storage?labelFor('允许云舱检查系统安全存储？','Let Cloustra check secure storage?'):
     labelFor('选择安装包并在系统安装器中打开？','Choose a package to open in Installer?'),
    detail:labelFor('本机','This Mac')+' · '+deviceName+'\n'+labelFor('会话','Session')+' · '+sessionId+'\n\n'+
     (storage?labelFor('只检查云舱能否使用 Safe Storage。','Only check access to Cloustra Safe Storage.'):
       labelFor('由你选择本机的 .pkg 文件，安装前请在系统安装器中核对。','Choose a local .pkg yourself and review it in Installer before installing.'))+
     labelFor('如需密码，请在 macOS 中完成验证。Agent 只会收到操作状态。',' Authenticate in macOS if prompted. Only the status goes back to the agent.'),
    buttons:[labelFor('拒绝','Deny'),storage?labelFor('仅允许本次','Allow once'):labelFor('选择安装包','Choose package')]
   });
   return choice.response===1&&!signal.aborted;
  },
  checkStorage:()=>{
   if(!safeStorage.isEncryptionAvailable())throw Error();
   const marker=randomUUID(),sealed=safeStorage.encryptString(marker);
   try{if(safeStorage.decryptString(sealed)!==marker)throw Error();}
   finally{sealed.fill(0);}
  },
  choosePackage:async()=>{
   const {canceled,filePaths}=await dialog.showOpenDialog(window,{properties:['openFile'],
    filters:[{name:labelFor('安装包','Installer package'),extensions:['pkg']}]});
   if(canceled||filePaths.length!==1)return;
   const path=filePaths[0];
   if(!isAbsolute(path)||extname(path).toLowerCase()!=='.pkg'||!(await lstat(path)).isFile()||await realpath(path)!==path)throw Error();
   return path;
  },
  openInstaller:async path=>{
   await promisify(execFile)('/usr/bin/open',['-a','/System/Library/CoreServices/Installer.app',path],
    {timeout:10000,env:{PATH:'/usr/bin:/bin'},maxBuffer:16384});
  },
 }):undefined;
 deviceSsh=host?.browserSourceConfig?deviceSshPermissions({
  accounts,hostId:()=>localSetup?.hostId,
  local:(body,assertCurrent)=>localJSON('api/credentials/device-ssh',body,{assertCurrent}),
  readStatus:p=>readSshAuthorization(accounts,p),
 }):undefined;
 if(host?.browserSourceConfig)nativeBrowser=await createNativeBrowserRuntime({tabs,context:defaultContext,configPath:host.browserSourceConfig,onChange:changed,macConfirmation,checkDeviceSsh:deviceSsh?.check});
 hostBrowser=new HostBrowserController({tabs,nativeLocal:nativeBrowser,homeURL:host?home?.href:undefined,homeSession:host?homeSession:undefined,onChange:changed});hostBrowser.register(ipcMain);
 function directoryScopes(){
  const generation=accounts.generation,account=accounts.data?.account.id;
  const scopes=[];
  for(const d of catalog.snapshot().devices){
   if(!d.available)continue;
   const local=!!host&&d.local;
   const target=workspaces?.usesDevelopment(d)?d.developmentTarget:d.target;
   if(!local&&(!target||account&&target.accountId!==account||!account&&d.id!==catalog.selectedId))continue;
   const hostId=receiverHostId(accounts,catalog,d);
   const valid=()=>{
    if(closed||generation!==accounts.generation||account!==accounts.data?.account.id)return false;
    const device=catalog.get(d.id);
    if(!device?.available||device.hostId!==d.hostId||hostId!==receiverHostId(accounts,catalog,device))return false;
    if(local)return !!device.local;
    const next=workspaces?.usesDevelopment(device)?device.developmentTarget:device.target;
    return !!next&&next.accountId===target.accountId&&targetPartition(next)===targetPartition(target);
   };
   scopes.push({deviceId:d.id,hostId,local,name:d.name,isOffline:()=>!local&&catalog.get(d.id)?.status==='offline',valid,resolve:async()=>{
    if(!valid())throw Error('设备目录已变化。');
    return local?defaultContext:await getContext(target);
   }});
  }
  return scopes;
 }
 // Subscribe to metadata only. Selecting a remote workspace is a separate user action.
 function connectPageDirectories(){
  if(!workspaces||!accounts.data||closed)return;
  for(const d of directoryScopes())if(!d.local&&catalog.get(d.deviceId)?.status==='online')void d.resolve().catch(()=>{});
 }
 function acceptsPage(context){
  if(closed||context.outdated)return false;
  if(context.mode==='local')return context===defaultContext;
  const device=catalog.get(context.target.id);
  const target=workspaces?.usesDevelopment(device)?device?.developmentTarget:device?.target;
  return !!device?.available&&!!target&&target.accountId===accounts.data?.account.id&&
   (target.accountId||context===currentContext())&&targetPartition(target)===context.id;
 }
 pageDirectory=new DevicePageDirectory({tabs,scopes:directoryScopes,activate:async group=>{
   if(!group.valid())throw Error('设备授权已变化。');
   await workspaces.select(group.deviceId,{projects:true,connection:!group.local});
  },getScope:()=>({context:currentContext(),deviceId:workspaces?.catalog.selectedId??tabs.current()?.deviceId??'local',name:workspaces?.selected?.name??'本机'}),
  load:async({context},{signal})=>{const entry=context?.mode==='connected'?new URL(context.target.url):home,ses=context?.mode==='connected'?context.controlSession:homeSession;if(!entry||!ses)throw Error('主机目录暂不可用');return requestLocalJSON(ses,entry,'api/browser/pages',undefined,{signal});},
  open:(url,options)=>{const tab=hostBrowser.open(url,options);workspaces?.display();return tab;},
  onChange:()=>{if(pageDirectory?.visible){tabs.hidden=true;tabs.layout();}else if(workspaces)workspaces.display();else{tabs.hidden=false;tabs.layout();}publish();},
 });
 function attachPageContext(context){
  if(!tabs||!context||context.pageChannel||!context.pageConnection&&!(context.mode==='local'&&host?.browserSourceConfig))return;
  const endpoint=new PageEndpoint({tabs,context,method:websiteRequestMethod,background:context.mode==='local'?()=>nativeBrowser?.pageSources()??new Map():undefined,canReceive:()=>acceptsPage(context),
   localContext:()=>host&&context.mode==='connected'&&context.target.accountId&&acceptsPage(context)&&
    defaultContext?.mode==='local'&&defaultContext.pageChannel?.ready?defaultContext:undefined,
   canFocus:receiving=>acceptsPage(context)&&currentContext()===receiving&&!pageDirectory?.visible,onActivate:()=>{if(pageDirectory?.visible)pageDirectory.hide();workspaces?.display();}});
  const connectReceiver=host&&context.mode==='local'&&context===defaultContext?createPageReceiver({
   accounts,local:context,scopes:directoryScopes,acceptsPage,
   refresh:()=>refreshPageReceivers(accounts,()=>{
    if(!closed){useDeviceDirectory(deviceDirectory,{subscribe:false});publish();}
   }),
  }):undefined;
  const client=new PageClient({endpoint,connectReceiver,clientId:loginClientId,name:hostname(),connection:context.pageConnection??(()=>hostPageConnection(host.browserSourceConfig)),onChange:()=>pageDirectory?.update?.(context)});context.pageChannel=client;pageClients.set(context,client);
 }
 attachPageContext(defaultContext);for(const context of contexts.values())attachPageContext(context);
 loginHandoff=new LoginHandoff({tabs,clientId:loginClientId,getScope:()=>pageDirectory.getScope(),request:async(scope,path,body)=>{
  const {context}=scope,entry=context?.mode==='connected'?new URL(context.target.url):home,ses=context?.mode==='connected'?context.controlSession:homeSession;
  if(!entry||!ses)throw Error('主机连接暂不可用');return requestLocalJSON(ses,entry,path,body,{assertCurrent:()=>loginHandoff.assert(scope)});
 },open:(url,options)=>{const tab=hostBrowser.open(url,options);workspaces?.display();return tab;},onChange:()=>{tabs.layout();publish();}});
 ipcMain.handle('console-route:state',(event,value)=>{
  const tab=tabs.items.find(t=>t.gateway&&t.view?.webContents===event.sender),target=tab?.context?.target;
  if(!target||tab.context.outdated||event.senderFrame!==event.sender.mainFrame)throw Error('Untrusted console caller');
  const url=new URL(event.senderFrame.url),expected=new URL(target.url);
  if(url.origin!==expected.origin||url.pathname!==expected.pathname)throw Error('Untrusted console page');
  if(target.accountId)accounts.credential(target.accountId);
  const selection=reportConsoleRoute(tab,value);publish();return selection;
 });
 webmail=registerWebmail({BrowserWindow,session,ipcMain,profile,safeStorage,tabs,accounts,getHome:()=>home?.href});
 officialMail=createOfficialMail({tabs,home:home?.href,accounts,workspace:()=>workspaces,createView:createWebsiteView});
 ipcMain.handle('official-mail:open',(event,provider,address,action)=>officialMail.open(event,provider,address,action));
 ipcMain.handle('mail-oauth:open-google',(event,value)=>openGoogleMailOAuth(event,value,{tabs,home:home?.href,accounts,openExternal:url=>shell.openExternal(url)}));
 const localKeyring=workbenchKeyring(accounts,event=>{
  const tab=documentTabCaller(event,tabs,home?.href);
  if(!host||!tab.home||tab.gateway||tab.context?.mode!=='local'||tab!==tabs.current()||tabs.hidden||
     new URL(event.senderFrame.url).pathname!==home.pathname)throw Error('请从本机工作台打开个人密码串。');
 },profile,brainId=>{
  const devices=namedAccount()?.hosts??[];
  const local=devices.find(h=>h.id===localSetup?.hostId);
  return {brain:devices.find(h=>h.id===brainId)?.name,localBrain:local?.id===brainId,
   ...(process.platform==='darwin'?{mac:local?.name||localSetup?.name||'Mac'}:{})};
 },undefined,deviceSsh);
 // A connected workspace can only request a new local view. No local trust
 // storage is available to that view, even through a crafted send operation.
 const remoteKeyring=workbenchKeyring(accounts,event=>keyringOverlay.assertOverlay(event),undefined,
  ()=>keyringOverlay.devices(namedAccount().hosts),()=>{
   // A separate overlay has no renderer refresh callback. Refresh only metadata
   // on this device after the broker confirms an initial save on the host.
   if(host)void localJSON('api/model-service').catch(()=>{});
  });
 ipcMain.handle('keyring:operation',(event,...args)=>keyringOverlay?.owns(event)
  ?remoteKeyring(event,...args):localKeyring(event,...args));
 ipcMain.handle('paint:package',(event,action,digest,bytes)=>{
  const tab=documentTabCaller(event,tabs,home?.href),context=tab.context;
  if(tab.home&&host&&context?.mode==='local'&&!context.outdated){
   const key=createHash('sha256').update('local:'+home.origin).digest('hex').slice(0,32);
   return desktopPaintPackage(profile,key,action,digest,bytes);
  }
  if(!tab.gateway||!context?.target||context.outdated)throw Error('请在已连接的主机工作台管理 PS 插件。');
  if(context.target.accountId)accounts.credential(context.target.accountId);
  return desktopPaintPackage(profile,targetPartition(context.target),action,digest,bytes);
 });
 ipcMain.handle('onlyoffice:relay-origin',async(event)=>{
  const tab=documentTabCaller(event,tabs,home?.href);
  if(!tab.gateway||tab.context?.outdated||!tab.context?.officeRelayOrigin)throw Error('请在所连接主机的工作区打开编辑器。');
  if(tab.context.target?.accountId)accounts.credential(tab.context.target.accountId);
  return tab.context.officeRelayOrigin();
 });
 ipcMain.handle('workspace-view:action',(event,action,value)=>{
  const tab=documentTabCaller(event,tabs,home?.href);
  if(!host||!tab.workspace||new URL(event.senderFrame.url).pathname!==new URL(tab.gateway?tab.context.target.url:home).pathname)return null;
  if(tab.context?.target?.accountId)accounts.credential(tab.context.target.accountId);
  if(action==='read')return presentation.read(tab);
  if(action==='surface'){presentation.surface(tab,value);return;}
  if(tab===tabs.current()&&(action==='update'||action==='seed')){
   const before=presentation.language;
   const saved=presentation.update(value,action==='seed');
   if(before!==presentation.language){setNewTabLanguage(presentation.language);socialView?.setLanguage(presentation.language);window.setTitle(windowTitle());installMenu();publish();}
   return saved;
  }
 });
 ipcMain.handle('workspace-bar:enabled',(event,enabled,inline=false,townMessages=false)=>{
  const tab=documentTabCaller(event,tabs,home?.href);
  if(!host||!tab.workspace||typeof enabled!=='boolean')return false;
  if(tab.context?.target?.accountId)accounts.credential(tab.context.target.accountId);
  tab.simpleWorkspace=enabled;tab.inlineToolbar=enabled&&inline===true;tab.townMessages=enabled&&townMessages===true;tabs.layout();publish();return enabled;
 });
 ipcMain.handle('workspace-bar:appearance',(event,design,color,scenery='river')=>{
  const tab=documentTabCaller(event,tabs,home?.href);
  if(!host||!tab.workspace||!['guo','classic','navigator'].includes(design)||!['light','dark'].includes(color)||!['river','forest','square'].includes(scenery))return false;
  if(tab.context?.target?.accountId)accounts.credential(tab.context.target.accountId);
  if(tab.appearance?.design!==design||tab.appearance?.color!==color||tab.appearance?.scenery!==scenery){
   tab.appearance={design,color,scenery};publish();
  }
  return true;
 });
 ipcMain.handle('workspace-bar:menu',async(event,menu,id)=>{
  const tab=documentTabCaller(event,tabs,home?.href);
  if(tab!==tabs.current())return false;
  if(tab.context?.target?.accountId)accounts.credential(tab.context.target.accountId);
  if(menu==='messages'){
   if(!tab.workspace||tabs.hidden)return false;
   await runShellAction({type:'social',fromHall:true});return true;
  }
  if(!inlineToolbar())return false;
  if(menu==='device-name'){publishWorkspaceName(true);return true;}
  if(menu==='list-tabs'){publishWorkspaceTabs(tabs.snapshot(),true);return true;}
  if(menu==='select-tab'&&id==='active-conference')return socialView.resumeConference();
  if(menu==='select-tab'||menu==='close-tab'){
   const page=tabs.items.find(item=>item.id===id);
   if(!workspaces?.permitsWebTabAction(page,menu))return false;
   await runShellAction({type:menu==='select-tab'?'select':'close',id});return true;
  }
  const type={account:'devices',device:'workspace-devices',more:'workspace-more','new-tab':'new'};
  if(typeof menu!=='string'||!Object.hasOwn(type,menu))return false;
  await runShellAction({type:type[menu]});return true;
 });
 if(process.platform==='darwin'){
  const format='electron application/osclipboard;format="public.file-url"';
  const files=createClipboardFiles(app.getPath('temp'),url=>clipboard.write([new ClipboardItem({[format]:new Blob([url])})]));
  app.once('will-quit',files.dispose);
  permissionCleanups.push(()=>{
   ipcMain.removeHandler('clipboard:copy-file');
   app.removeListener('will-quit',files.dispose);
   files.dispose();
  });
  ipcMain.handle('clipboard:copy-file',async(event,name,bytes)=>{
   const frame=event.senderFrame;
   const allowed=()=>!!frame&&event.sender.mainFrame===frame&&
    allowWorkbenchClipboardWrite(event.sender,{isMainFrame:true,requestingUrl:frame.url},tabs,home?.href);
   try{await files.copy(name,bytes,allowed);}catch{throw Error('File copy failed');}
  });
 }
 ipcMain.handle('document-tabs:state',(event,value)=>{
  const tab=documentTabCaller(event,tabs,home?.href);
  if(tab.context?.target?.accountId)accounts.credential(tab.context.target.accountId);
  const accepted=reportDocumentTabs(tab,value);tabs.layout();publish();return accepted;
 });
 taskAdapter=createTaskTabAdapter({tabs,blockedOrigins,getContext:()=>defaultContext,
  bindLogin:()=>host&&websitePasswords?.bindTaskLogin(localSetup?.hostId),
  verifyLogin:async(verifyLogin,assertCurrent)=>{
   const reply=await localJSON('api/browser/human/client',{clientId:taskBrowser.clientId,label:taskBrowser.label,verifyLogin},{assertCurrent});
   if(reply?.valid!==true)throw Error('任务网页或会话已变化。');
  },
 });
 taskBrowser=new TaskBrowserController({adapter:taskAdapter,onChange:()=>defaultContext?.pageChannel?.changed()});
 ipcMain.handle('page:show',async(event,id)=>{
  const tab=documentTabCaller(event,tabs,home?.href);
  if(!tab||tab!==tabs.current()||typeof id!=='string'||id.length!==36)throw Error('请在当前工作台打开网页。');
  const context=tab.gateway&&tab===workspaces?.consoleTab?workspaces.context:tab.home?defaultContext:undefined;
  if(!context||context!==currentContext())throw Error('设备已切换，请重新打开网页。');
  await pageDirectory.openById(context,id);
  return true;
 });
 let taskLease;
 ipcMain.handle('task-browser:action',async(event,request)=>{
  const tab=tabs.items.find(t=>t.home&&t.view?.webContents===event.sender);
  if(!tab||event.senderFrame!==event.sender.mainFrame||(!home||!allowsControlURL(home.href,event.senderFrame.url)))throw Error('Untrusted task browser caller');
  if(!request||typeof request!=='object'||Array.isArray(request))throw Error('Invalid task bridge request');
  if(request.action==='state')return taskBrowser.state();
  if(request.action==='begin'){if(tab!==tabs.items.find(t=>t.home))throw Error('请在第一个云舱工作台连接任务网页');taskLease={id:randomUUID(),sender:event.sender,frame:event.senderFrame};return taskLease.id;}
  if(request.action==='end'){if(taskLease?.id===request.lease)taskLease=undefined;return true;}
  if(request.action==='execute')return taskBrowser.execute(request.job,()=>{if(!taskLease||taskLease.id!==request.lease||taskLease.sender!==event.sender||event.sender.isDestroyed()||taskLease.frame!==event.sender.mainFrame||(!home||!allowsControlURL(home.href,event.sender.getURL())))throw Error('任务连接已结束，旧命令不会执行。');});
  if(request.action==='ack'){taskBrowser.acknowledge(request.id);return true;}
  throw Error('Unsupported task bridge command');
 });
 workspaces=new DeviceWorkspaces({developmentAllowed,catalog,tabs,home:host?home:undefined,homeSession,localContext:host?defaultContext:undefined,getContext,phoneForTab,onChange:publish,websiteURL,openWebsite:(url,options)=>hostBrowser.open(url,options),refreshDevices,onConsoleRoute:requestConsoleRoute,developmentMode:accounts.developmentMode,developmentDevices:accounts.developmentDevices,onDevelopmentChange:(value,devices)=>accounts.setDevelopmentMode(value,devices),connectionDeviceId:accounts.connectionDeviceId,onConnectionChange:id=>accounts.data?accounts.setConnectionDevice(id):Promise.resolve()});
 keyringOverlay=keyringNavigation({tabs,accounts,window,home:host?home.href:undefined,workspaces,
  blocked:()=>closed||screenshots.opened,language:()=>presentation.language,
  createView:(url,{language,mode})=>new WebContentsView({webPreferences:{session:homeSession,preload:join(root,'keyring-overlay-preload.cjs'),
   additionalArguments:['--cloustra-keyring-url='+url,'--cloustra-language='+language,'--cloustra-keyring-mode='+mode],
   contextIsolation:true,sandbox:true,nodeIntegration:false,webSecurity:true,devTools:false}})});
 ipcMain.handle('keyring:navigate',keyringOverlay.navigate);
 let homeTab;
 if(host)homeTab=workspaces.project(defaultContext,catalog.get('local'));
 else if(home)homeTab=tabs.add(new URL(home).href,{home:true,deviceId:defaultContext.target.id,lazy:true,context:defaultContext});
 const menuActions=desktopMenuActions({host,window,updates,fileAccess,language:()=>presentation.language,
  onError:error=>{message=error.message;publish();}});
 ipcMain.handle('workbench:about',workbenchAbout({host,homeTab,tabs,window,actions:menuActions,version:desktopVersion}));
 if(!awaitingGateway)await refreshLocalDevice().catch(()=>{});
 if(host)accountHostConnection=new AccountHostConnection({accounts,channel:host.channel,local:localJSON,waitForHost:!localSetup,onUpdated:refreshDevices,onState:value=>{accountConnection=value;publish();}});
 if(accounts.data)useDeviceDirectory(deviceDirectory);else catalog.refresh({setup:localSetup});
 const directoryReady=false; // Cloud verification runs after the local workbench is ready.
 if(restore){try{
  const saved=JSON.parse(await readFile(stateFile,'utf8'));
  for(const entry of saved.tabs.slice(0,49)){
   if(entry.home||entry.gateway||entry.taskId||tabs.sensitiveURL(entry.url)||!(/^https?:\/\//.test(entry.url)||isNewTabURL(entry.url)))continue;
   let context=defaultContext;
   if(entry.context?.mode==='connected'){if(entry.context.target?.accountId){pendingWebsiteEntries.push(entry);continue;}try{if(catalog.accountOnly)continue;context=await getContext(savedTarget(entry.context.target));}catch{continue;}}
   if(!context)continue;
   if(homeTab?.workspace&&!entry.hostBrowser&&context===homeTab.context&&plainWorkspaceURL(entry.url,home?.href))continue;
   const options={id:entry.id,lazy:true,context,deviceId:context.mode==='connected'?catalog.resolve(context.target.id):'local'};if(entry.hostBrowser)hostBrowser.restore(entry.url,entry,options);else tabs.add(entry.url,options);
  }
 }catch{}await restorePendingPages(directoryReady);}
 const updateWork=process.platform==='linux'&&host?.channel==='development'&&homeTab&&restore&&exposeControl?
  createUpdateWork({profile,tabs,homeTab,home:home.href,window,ipcMain,storage:safeStorage,persist,requestMethod:websiteRequestMethod,
   owner:()=>[host.root,loginClientId,accounts.data?.account.id??null],
   blocked:()=>!!(socialView?.opened||socialView?.hasActiveConference()||downloads.some(item=>item.state==='progressing')||pageDirectory?.visible||collaborationView?.opened||screenshots?.opened)
  }):null;
 updateWork?.prepare();
 if(homeTab){if(workspaces)workspaces.show(homeTab);else tabs.select(homeTab.id);}
 // Local startup must not restore a cloud-selected workspace before shell IPC is ready.
 // connectionDeviceId still remembers the remote device for an explicit switch.
 if(workspaces)await workspaces.select(host?'local':catalog.selectedId);
 ipcMain.handle('workspace-bar:show',async(event,panel)=>{
  const tab=documentTabCaller(event,tabs,home?.href);
  if(!workspaces||tab!==tabs.current()||tabs.hidden||!inlineWorkspaceBar(tab))return false;
  if(tab.context?.target?.accountId)accounts.credential(tab.context.target.accountId);
  if(panel==='tools'){expandedTools=true;tabs.layout();publish();}
  else if(panel==='devices'){workspaces.devicesOpen=true;workspaces.display();await workspaces.refresh();}
  else return false;
  return true;
 });
 fileSync=host?createNativeFileSync({catalog,getContext,home,homeSession,localJSON,dialog,window}):undefined;
 ipcMain.handle('file-sync:action',async(event,request)=>{
  const tab=tabs.items.find(t=>t.home&&t.view?.webContents===event.sender);
  if(!fileSync||!tab||event.senderFrame!==event.sender.mainFrame||!allowsControlURL(home.href,event.senderFrame.url))throw Error('请从本机工作台配置同步。');
  if(request?.action==='targets')return fileSync.targets();
  if(request?.action==='configure')return fileSync.configure(request.input);
  if(request?.action==='reauthorize')return fileSync.reauthorize(request.input);
  if(request?.action==='folders')return fileSync.folders(request.input);
  throw Error('不支持的同步操作。');
 });
 if(!awaitingGateway&&!accounts.data&&host)void workspaces?.connectRememberedBrowser().catch(()=>{});
 let pendingSelection;
 function selectApplication(id){socialView?.hide();if(workspaces&&id!=='butler'){return workspaces.select(catalog.selectedId,{projects:true,connection:workspaces.workspaceSide==='connected'}).then(()=>{const tab=tabs.current();if(!tab?.workspace||!tab.view)return false;if(tab.home){pendingSelection=id;tab.view.webContents.send('workbench:select',id);}else{const url=new URL(tab.context.target.url);url.searchParams.set('app',id);if(tab.url!==url.href)void tab.view.webContents.loadURL(url.href).catch(()=>{});}return true;});}if(!host||!['butler','codex','chatgpt','zcode','paint'].includes(id))return false;const tab=tabs.items.find(t=>t.home);tabs.select(tab.id);pendingSelection=id;tab.view.webContents.send('workbench:select',id);return true;}
 const localCollaborationId=()=>host?collaborationDirectory({localSetup})?.localHostId:undefined;
 const collaborationDevice=id=>{if(id&&id===localCollaborationId())return {...catalog.get('local'),id:'local',local:true,available:true,hostId:id};const device=catalog.snapshot().devices.find(d=>d.hostId===id);if(!device?.available)throw Error('设备已移除。');return device;};
 const collaboration=new CollaborationAccess({refresh:refreshDevices,refreshLocal:refreshLocalDevice,localId:localCollaborationId,directory:()=>collaborationDirectory({localSetup:host?localSetup:undefined,account:namedAccount(),status:accounts.status,currentHostId:catalog.get(tabs.current()?.deviceId)?.hostId}),
  probe:async id=>{const device=collaborationDevice(id);if(device.local){const value=await localJSON('api/codex-server');if(value?.capabilities?.collaborationFrame!==1)throw Error('请更新目标设备的协作组件。');return value;}const target=workspaces.developmentDevices.has(device.id)?device.developmentTarget:device.target;if(!target)throw Error('设备入口尚未准备好。');const context=await getContext(target);const value=await requestLocalJSON(context.controlSession,new URL(target.url),'api/codex-server');if(value?.capabilities?.collaborationFrame!==1)throw Error('请更新目标设备的协作组件。');return value;},
  open:async(id,accountId,{event,lease})=>{const device=collaborationDevice(id);if(!device.local)accounts.credential(accountId);const target=device.local?null:workspaces.developmentDevices.has(device.id)?device.developmentTarget:device.target;const context=device.local?null:await getContext(target);const url=nativeCollaborationURL(device.local?home.href:target.url,id,!device.local&&target===device.developmentTarget);await collaborationView.open(event.sender,lease,{url,session:device.local?homeSession:context.controlSession});return {kind:'native',hostId:id,lease};},
 });
 collaborationView=new CollaborationView({container:window.contentView,createView:(ses,url)=>createConsoleView(ses,join(root,'collaboration-preload.cjs'),url),onOpenURL:(_entry,url)=>void shell.openExternal(url),onDownloadProgress:publishDownloadProgress});
 ipcMain.handle('console-downloads:report',(event,source,rows)=>{
  if(typeof source!=='string'||!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/.test(source)
   ||!Array.isArray(rows)||rows.length>10||rows.some(row=>!row
   ||!(Object.keys(row).sort().join(',')===(row.kind==='upload'?'kind,name,percent':'name,percent'))
   ||typeof row.name!=='string'||row.name.length>240||!(row.percent===null||Number.isInteger(row.percent)&&row.percent>=0&&row.percent<=100)))throw Error('Invalid transfer progress');
  if(trustedCollaborationCaller(event,tabs.items,home?.href)){
   const tab=tabs.items.find(tab=>tab.view?.webContents===event.sender);
   if(tab.context?.target?.accountId)accounts.credential(tab.context.target.accountId);
   if(storeConsoleDownloads(tab,source,rows)&&tab===tabs.current())publishDownloadProgress();
  }else if(!collaborationView.reportDownloads(event,source,rows))throw Error('Untrusted transfer progress caller');
 });
 ipcMain.handle('collaboration:action',async(event,request)=>{
  const guard=()=>{if(!trustedCollaborationCaller(event,tabs.items,home?.href))throw Error('Untrusted collaboration caller');};guard();
  if(!request||typeof request!=='object')throw Error('Invalid collaboration request');
  if(request.action==='devices'&&Object.keys(request).length===1){const result=await collaboration.devices();guard();const tab=tabs.items.find(t=>t.view?.webContents===event.sender);return {...result,currentHostId:tab?.home?localSetup?.hostId:catalog.get(tab?.deviceId)?.hostId};}
  if(typeof request.lease!=='string'||!/^[-a-f0-9]{36}$/.test(request.lease))throw Error('Invalid collaboration lease');
  if(request.action==='close'&&Object.keys(request).sort().join(',')==='action,lease'){collaborationView.close(event.sender,request.lease);return;}
  if(request.action==='layout'&&Object.keys(request).sort().join(',')==='action,bounds,lease'){collaborationView.layout(event.sender,request.lease,request.bounds);return;}
  if(request.action==='open'&&Object.keys(request).sort().join(',')==='action,id,lease'&&typeof request.id==='string'){
   const tab=tabs.items.find(t=>t.view?.webContents===event.sender),accountId=accounts.data?.account.id,isLocal=!!request.id&&request.id===localCollaborationId();
   const targetGuard=()=>{guard();if(isLocal?request.id!==localCollaborationId():accounts.data?.account.id!==accountId||!accounts.data?.hosts.some(h=>h.id===request.id))throw Error('设备授权已改变。');};
   collaborationView.reserve(event.sender,request.lease,tab.view,targetGuard);
   try{return await collaboration.open(request.id,()=>{targetGuard();collaborationView.current(event.sender,request.lease);},{event,lease:request.lease});}catch(error){collaborationView.close(event.sender,request.lease);throw error;}
  }
  throw Error('Invalid collaboration request');
 });
 ipcMain.handle('workbench:action',async(event,request)=>{
  const tab=tabs.items.find(t=>t.home&&t.view?.webContents===event.sender);
  if(!tab||event.senderFrame!==event.sender.mainFrame||(!home||!allowsControlURL(home.href,event.senderFrame.url)))throw Error('Untrusted workbench caller');
  if(!request||typeof request!=='object'||Array.isArray(request))return false;
  if(request.action==='show'&&Object.keys(request).sort().join(',')==='action,app'&&['chatgpt','zcode'].includes(request.app)){
   let url=request.app==='chatgpt'?'https://chatgpt.com/':await host?.pairingURL();
   if(!url){
    if(!host||defaultContext?.mode!=='local')return false;
    const account=accounts.data?.account.id;
    const pair=zcodePairing({profile,origin:accounts.origin,account,storage:safeStorage});
    const saved=await pair.load();
    const buttons=saved?[labelFor('打开已保存的配对',"Open saved pairing"),labelFor('忘记配对',"Forget pairing"),labelFor('取消','Cancel')]:[labelFor('从剪贴板打开',"Open from clipboard"),labelFor('取消','Cancel')];
    const choice=await dialog.showMessageBox(window,{type:'question',title:'ZCode',buttons,cancelId:buttons.length-1,defaultId:saved?0:1,
     message:saved?labelFor('使用这台电脑上保存的 ZCode 配对？',"Use the ZCode pairing saved on this computer?"):labelFor('请先复制 ZCode 官方配对链接',"Copy your official ZCode pairing link first"),
     detail:saved?labelFor('要更换链接，请先忘记此配对。',"To use a different link, forget this pairing first."):labelFor('仅在你点击打开后读取剪贴板，且只接受 zcode.z.ai 的官方配对链接。',"Cloustra will read the clipboard only when you choose Open. Only pairing links from zcode.z.ai are accepted."),
     ...(!saved&&pair.supported()?{checkboxLabel:labelFor('在这台电脑上加密保存配对',"Save an encrypted copy on this computer"),checkboxChecked:false}:{})});
    if(account!==accounts.data?.account.id||tabs.current()!==tab)return false;
    if(saved&&choice.response===1){await pair.forget();return false;}
    if(choice.response!==0)return false;
    url=saved||clipboard.readText().trim();
    if(!validPairingURL(url)){await dialog.showMessageBox(window,{type:'warning',message:labelFor('未找到有效的 ZCode 官方配对链接，请重新复制。',"Copy a valid ZCode pairing link and try again.")});return false;}
    if(!saved&&choice.checkboxChecked)await pair.remember(url);
    if(account!==accounts.data?.account.id||tabs.current()!==tab)return false;
   }
   const existing=tabs.items.find(t=>!t.home&&!t.gateway&&t.context===defaultContext&&t.url===url);if(existing)tabs.select(existing.id);else if(request.app==='chatgpt')hostBrowser.open(url,{context:defaultContext,deviceId:host?'local':defaultContext.target.id,newTab:true});else tabs.select(tabs.add(url,{context:defaultContext}).id);return true;
  }
  if(Object.keys(request).join(',')!=='action')return false;
  if(request.action==='conference'){await socialView.openConference();publish();return true;}
  if(request.action==='fuel'){await socialView.openFuel();publish();return true;}
  if(request.action==='browser'){tabs.select(tabs.add(newTabURL,{context:defaultContext}).id);return true;}
  if(request.action==='ready'){if(pendingSelection){event.sender.send('workbench:select',pendingSelection);pendingSelection=undefined;}return true;}
  return request.action==='hide';
 });
 async function localJSON(path,body,{assertCurrent=()=>{}}={}){
  if(!host||!homeSession)throw Error('此客户端没有本机后台');
  return requestLocalJSON(homeSession,home,path,body,{assertCurrent,cache:path==='api/computers/setup'?'no-store':undefined});
 }
 function connectAccountHost(){
  return accountHostConnection?.connect();
 }
 async function clearAccountContexts(){
  deviceSsh?.clear();
  keyringOverlay?.clear();
  officialMail?.reset();webmail?.reset();
  for(const tab of tabs?.items??[]){
   const wc=tab.home&&tab.view?.webContents;
   if(wc&&!wc.isDestroyed())wc.send('keyring:lock');
  }
  collaborationView?.refresh();spaceUI?.invalidate();await spaceReceiver?.pauseAll();
  ++directoryVersion;deviceDirectory=[];accountPhones=[];catalog.clearAccount();
  const socialCleanup=socialView?.clear();
  pendingWebsiteEntries=[];
  accountConnection=undefined;accountRecovery=null;await fileSync?.lockAccounts().catch(()=>console.warn('本机后台未确认同步任务已锁定'));
  if(workspaces)++workspaces.generation;
  for(const id of new Set([...contexts.values()].map(context=>context.target?.accountId).filter(Boolean)))downloadManager?.cancelAccount(id);
  for(const tab of [...(tabs?.items??[])])if(tab.context?.target?.accountId){tab.workspace=false;tabs.close(tab.id,{localOnly:true});}
  for(const [key,context] of contexts)if(context.target?.accountId){context.outdated=true;await context.close();contexts.delete(key);}
  if(workspaces){workspaces.resetEnvironments();await workspaces.select(catalog.selectedId);}
  await socialCleanup;
 }
 async function refreshLocalDevice(){
  if(!host)return;
  const assertReady=()=>{if(!developmentAllowed&&(closed||accountHostConnection?.hostStatus!=='ready'))throw Error('本机后台尚未就绪，请重试本机连接。');};
  assertReady();
  let setup;
  try{setup=await localJSON('api/computers/setup',undefined,{assertCurrent:assertReady});}
  catch{localSetup=undefined;throw Error('本机后台暂未连接，请等待后台恢复。');}
  if(!developmentAllowed){
   await accounts.useStableHost(setup);
   assertReady();
   localSetup=setup;
   if(awaitingGateway){
    awaitingGateway=false;
    workspaces.connectionDeviceId=accounts.connectionDeviceId;
    if(accounts.data)useDeviceDirectory(deviceDirectory,{subscribe:false});
   }
  }else{
   localSetup=setup;
   if(!accounts.origin&&setup.origin)accounts.setOrigin(setup.origin);
  }
 }
 async function refreshDevices(){
  let directoryReady=false;
  if(!developmentAllowed)await refreshLocalDevice();
  else if(accountHostConnection?.hostStatus!=='starting')await refreshLocalDevice().catch(()=>{});
  if(accounts.data){
   let failure;try{await accounts.refresh();directoryReady=!!accounts.data&&accounts.status==='online';}catch(error){failure=error;}
   if(accounts.data){await refreshNames();}
   if(accounts.data){
    for(const [key,context] of contexts)if(context.target?.accountId&&!accounts.data.hosts.some(host=>host.url===context.target.id&&(context.target.development?host.developmentUrl===context.target.url:host.url===context.target.url))){context.outdated=true;await context.close();contexts.delete(key);for(const tab of [...tabs.items])if(tab.context===context){tab.workspace=false;tabs.close(tab.id,{localOnly:true});}}
   }
   if(failure&&accounts.data)message='帐号服务暂时离线；本机仍可使用，远端连接稍后重试。';
  }else if(host){catalog.refresh({setup:localSetup});}
  await catalog.save();if(workspaces&&!workspaces.selected?.available){workspaces.status='removed';workspaces.tabs.active=null;}
  if(directoryReady&&!closed)void workspaces?.connectRememberedBrowser().catch(()=>{});
  await restorePendingPages(directoryReady);return directoryReady;
 }
 function assertShell(event){if(event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame||event.senderFrame.url!==pathToFileURL(join(root,'shell.html')).href)throw Error('Untrusted caller');}
 browserExtensions=registerBrowserExtensions({ipc:ipcMain,tabs,home:()=>home?.href,profile,dialog,window,BrowserWindow,netRequest:options=>net.request(options),onChange:publish,
  assertAccount:context=>{if(context?.target?.accountId)accounts.credential(context.target.accountId);},
  openWebsite:(url,tab)=>{const created=tabs.add(url,{context:tab.context,deviceId:tab.deviceId});tabs.select(created.id);workspaces?.display();},
 });
 if(defaultContext)await browserExtensions.initialize(defaultContext.session);
 for(const context of contexts.values())await browserExtensions.initialize(context.session);
 websitePasswords=createWebsitePasswords({language:()=>presentation.language,BrowserWindow,ipc:ipcMain,window,tabs,accounts,root,profile,assertShell,refresh:publish,
  blocked:origin=>blockedOrigins.includes(origin)||origin===accounts.origin,notify:value=>{message=value;publish();}});
 const removeOfflineDevice=createOfflineRemoval({accounts,catalog,localSetup:()=>localSetup,
  isOpen:()=>!!workspaces?.devicesOpen,refresh:refreshDevices});
 ipcMain.handle('devices:remove-offline',async(event,request)=>{
  assertShell(event);
  try{return await removeOfflineDevice(request);}
  finally{publish();}
 });
 ipcMain.handle('device-quota:read',(event,key)=>{assertShell(event);return deviceQuota.read(key);});
 ipcMain.handle('device-quota:consume-reset-credit',(event,key,body)=>{assertShell(event);return deviceQuota.consume(key,body);});
 const action=(event,request)=>{
  assertShell(event);
  if(request?.type==='device-aliases'){
   if(!deviceAliases.update(request,accounts.snapshot(),catalog.snapshot().devices))return false;
   publishWorkspaceName();return true;
  }
  return runShellAction(request);
 };
 const runShellAction=async request=>{
  if(!request||typeof request.type!=='string')throw Error('Invalid command');message='';
  if(request.type==='development-mode'&&!developmentAllowed)return false;
  if(!developmentAllowed&&['account-login','account-resend','account-activate','account-email'].includes(request.type))await refreshLocalDevice();
  // Only the shell knows which overlay owns the row. Validate before hiding it.
  const accountOpen=!!socialView?.opened;
  const directoryOpen=!!pageDirectory.visible;
  const destination=request.type==='devices-town'?'town':request.type==='devices-workspace'?'workspace':null;
  const navigationOverlay=accountOpen||(directoryOpen&&destination==='workspace');
  if(destination&&!workspaces?.navigationTarget(navigationOverlay,destination))return false;
  if(request.type==='resume-conference')return socialView.resumeConference();
  if(request.type==='return-workspace'&&accountOpen&&socialView.conferencePage()){
   socialView.hide();
   const current=tabs.current();
   if(workspaces?.canReturnToSession(current)&&workspaces.consoleTab){
    workspaces.show(workspaces.consoleTab);workspaces.display();
   }
   const tab=tabs.current();
   if(tab?.workspace&&tab.simpleWorkspace)tab.view.webContents.send('workspace-bar:command','conference-return');
   tab?.view?.webContents.focus();
   publish();return true;
  }
  // Device space covers the current page. Keep its view and navigation state until the user goes elsewhere.
  const deviceSpaceAction=request.type==='devices'||(workspaces?.devicesOpen&&['account-refresh','rename-device','brain-device'].includes(request.type));
  if(!deviceSpaceAction){
   if((socialView?.opened||socialView?.opening)&&!['state','social','reload','workspace-devices'].includes(request.type))socialView.hide();
   if(downloadsOpen&&['social','navigate','new','pages','select','return-workspace','devices-town','devices-workspace','document-tab','home','workspace','connection','back','forward','reload','select-device','select-phone','local-management'].includes(request.type)){downloadsOpen=false;tabs.hidden=false;tabs.layout();}
   if(pageDirectory.visible&&!['state','pages','page-open','page-send','page-close','page-dismiss','page-refresh','login-open','workspace-devices'].includes(request.type))pageDirectory.hide();
  }
  const current=tabs.current(),wc=current?.view?.webContents;
  switch(request.type){
   case 'state':break;
   case 'collapse-tools':if(expandedTools){expandedTools=false;tabs.layout();wc?.focus();}break;
   case 'devices-town':
   case 'devices-workspace':
    expandedTools=false;
    workspaces.navigateFromOverlay(destination,navigationOverlay);
    break;
   case 'workspace-search':
   case 'workspace-more':
   case 'workspace-devices':{
    const hasWorkspaceCommands=()=>!!current?.simpleWorkspace&&tabs.current()===current&&workspaceActive()&&!tabs.hidden&&wc&&!wc.isDestroyed();
    if(!workspaces||!host||request.type!=='workspace-devices'&&!hasWorkspaceCommands())break;
    const command=value=>{if(hasWorkspaceCommands())wc.send('workspace-bar:command',value);};
    const web=(label,value)=>({label,click:()=>command(value)});
    const accountGeneration=accounts.generation;
    const native=(label,type,args={})=>({label,click:()=>{if(tabs.current()===current&&accounts.generation===accountGeneration)void runShellAction({type,...args}).catch(error=>{message=error.message;publish();});}});
    if(request.type==='workspace-search'){command('search');break;}
    if(request.type==='workspace-devices'){
     const choices=()=>workspaceDeviceChoices(catalog.snapshot(),accountPhones,accounts.data?.account.id,displayName,presentation.language);
     const first=choices(),cursor=screen.getCursorScreenPoint(),bounds=window.getContentBounds();
     const position={window,x:cursor.x-bounds.x,y:cursor.y-bounds.y};
     let popup;
     const show=rows=>{
      const next=Menu.buildFromTemplate([
       ...rows.map(({label,type,...args})=>native(label,type,args)),
       {type:'separator'},native(labelFor('管理设备','Manage devices'),'devices',{open:true}),
       ...(hasWorkspaceCommands()?[web(labelFor('连接方式','Connection'),'device')]:
        workspaces.isWorkspaceWebTab(current)&&workspaces.consoleTab?.simpleWorkspace
         ?[native(labelFor('连接方式','Connection'),'return-workspace',{connectionSettings:true})]:[]),
      ]);
      const previous=popup;popup=next;previous?.closePopup(window);
      next.once('menu-will-close',()=>{if(popup===next)popup=null;});
      next.popup(position);
     };
     show(first);
     void refreshDevicePresence().then(()=>{
      if(!popup||closed||window.isDestroyed()||tabs.current()!==current||accounts.generation!==accountGeneration)return;
      const updated=choices();
      if(JSON.stringify(updated)!==JSON.stringify(first))show(updated);
     }).catch(()=>{});
     break;
    }
    const menu=[web(labelFor('总览','Overview'),'workflow'),web(labelFor('应用','Apps'),'applications'),native(labelFor('后台网页','Background tabs'),'pages'),native(labelFor('截取当前屏幕','Capture screen'),'screenshot'),web(labelFor('设置','Settings'),'settings'),
     {type:'separator'},web(labelFor('其他应用与工具','More apps and tools'),'more'),...(current.townMessages?[]:[native(labelFor('消息与好友','Messages and friends'),'social')]),native(labelFor('浏览器工具','Browser tools'),'toggle-workspace-tools')];
    if(request.type==='workspace-more'&&current.documentTabs?.tabs.length){
     menu.push({label:labelFor('已打开的文档','Open documents'),submenu:current.documentTabs.tabs.map(doc=>native(doc.title,'document-tab',{ownerId:current.id,action:'select',id:doc.id}))});
    }
    if(request.type==='workspace-more'&&hasWindowMenu){
     const applicationMenu=Menu.getApplicationMenu();
     if(applicationMenu)menu.push({label:labelFor('应用菜单','Application menu'),submenu:applicationMenu});
    }
    Menu.buildFromTemplate(menu).popup({window});break;
   }
   case 'toggle-workspace-tools':expandedTools=!expandedTools;tabs.layout();break;
   case 'social':{
    if(socialView.opened&&!socialView.conferencePage()){socialView.hide();break;}
    if(!accounts.data||accounts.data.account.activation==='pending'){if(workspaces){workspaces.devicesOpen=true;workspaces.display();}throw Error('请先在章鱼头像中登录并激活云舱账号。');}
    if(workspaces){workspaces.devicesOpen=false;workspaces.display();}await socialView.openMessages({fromHall:request.fromHall});break;
   }
   case 'account-login':{
    if(developmentAllowed&&host)await refreshLocalDevice().catch(()=>{});
    const result=await accounts.login(request.action,{username:request.username,password:request.password,deviceName:localSetup?.name||'云舱客户端',...(request.action==='recover'?{recoveryCode:request.recoveryCode}:{})});
    accountRecovery=result.recoveryCode??null;useDeviceDirectory(deviceDirectory);await workspaces.select(catalog.selectedId);workspaces.devicesOpen=true;workspaces.display();void connectAccountHost();break;
   }
   case 'account-resend':if(!accounts.data)throw Error('请先登录帐号');await accounts.mutate('activation/resend',{});await refreshDevices();break;
   case 'account-activate':if(!accounts.data)throw Error('请先登录帐号');await accounts.mutate('activate',{code:request.code});await refreshDevices();void connectAccountHost();break;
   case 'account-email':if(!accounts.data)throw Error('请先登录帐号');await accounts.mutate('email',{email:request.email,password:request.password});await refreshDevices();break;
   case 'account-recovery-saved':accountRecovery=null;break;
   case 'account-logout':{
    accountRecovery=null;
    const remote=developmentAllowed||await refreshLocalDevice().then(()=>true,()=>false);
    if(accounts.data)await accounts.logout({remote});
    break;
   }
   case 'account-refresh':await refreshDevices();break;
   case 'account-link':
    if(!host||!accounts.data)throw Error('请先在本机登录帐号');
    await connectAccountHost();
    if(accountHostConnection.hostStatus==='failed')await runShellAction({type:'retry-host'});
    break;
   case 'devices':if(!workspaces)throw Error('请在统一版管理设备');workspaces.devicesOpen=request.open??!workspaces.devicesOpen;workspaces.display();if(workspaces.devicesOpen)await workspaces.refresh();break;
   case 'development-mode':if(workspaces){await workspaces.setDevelopmentMode(request.enabled);}break;
   case 'rename-device':{
    const device=catalog.get(request.id)??accountPhones.find(p=>p.id===request.id&&p.owner===accounts.data?.account.id);
    if(!device?.available)throw Error('请选择已接入的设备。');
    const name=request.name;
    if(name!==null&&(typeof name!=='string'||!name.trim()||name.length>80))throw Error('请输入 1 到 80 个字符的设备名称。');
    let saved=name;
    if(device.local){
     if(!localSetup||!Object.hasOwn(localSetup,'displayName'))throw Error('请先更新本机后台。');
     await localJSON('api/device-name',{name});await refreshLocalDevice();
    }else saved=await renameAccountDevice(accounts,deviceDirectory,device,name);
    ++directoryVersion;
    if(accounts.data){
     const updated=deviceDirectory.map(row=>{
      if(row.hostId!==device.hostId||row.owner!==accounts.data.account.id)return row;
      if(device.kind!=='phone')return {...row,alias:saved};
      return {...row,phones:row.phones.map(phone=>phone.id===device.id?{...phone,name:saved}:phone)};
     });
     useDeviceDirectory(updated);
    }else catalog.refresh({setup:localSetup});
    break;
   }
   case 'select-phone':{
    const phone=accountPhones.find(p=>p.id===request.id&&p.owner===accounts.data?.account.id);
    const device=phone&&catalog.snapshot().devices.find(d=>d.hostId===phone.hostId);
    if(!device?.target||!phone)throw Error('手机设备不属于当前账号。');
    const fromPicker=workspaces.devicesOpen,selection=++workspaces.generation;
    const context=await getContext(device.target);accounts.credential(phone.owner);
    if(selection!==workspaces.generation||tabs.current()!==current||fromPicker!==workspaces.devicesOpen)break;
    const url=new URL('api/phone-devices/'+phone.phoneId+'/conversation',device.target.url).href;
    workspaces.devicesOpen=false;
    const tab=tabs.items.find(t=>t.gateway&&t.context===context&&(t.phoneURL??t.url)===url)??tabs.add(url,{gateway:true,context,deviceId:device.id,lazy:true});
    tab.phoneURL=url;
    tabs.select(tab.id);workspaces.display();break;
   }
   case 'select-device':if(workspaces){workspaces.devicesOpen=false;await workspaces.select(request.id,{projects:true,connection:true});}break;
   case 'workspace':if(!host||!workspaces)throw Error('此客户端没有本机项目切换');await workspaces.switchWorkspace(request.side,request.id);break;
   case 'add-device':if(accounts.data)throw Error('请在目标电脑登录同一帐号并点击加入本机');if(!catalog)throw Error('请在统一版管理设备');catalog.add({url:request.url,name:request.name});await catalog.save();break;
   case 'brain-device':if(accounts.data){const device=catalog.get(request.id);if(!device?.hostId)throw Error('请先将这台电脑加入帐号');await accounts.mutate('brain',{hostId:device.hostId});await refreshDevices();break;}if(!catalog)throw Error('请在统一版管理设备');catalog.setBrain(request.id,request.label);await catalog.save();break;
   case 'local-management':if(host&&workspaces)await workspaces.select('local',{projects:true});break;
   case 'connection':await openConnection();break;
   case 'configure-target':if(host||home)throw Error('连接入口已由当前电脑确定');await configureRemoteClient(request.value);break;
   case 'retry-host':if(host)void startHostWithRecovery(host,async error=>{const choice=await dialog.showMessageBox(window,{type:'error',title:'本机后台未就绪',message:error.message,buttons:['重试','停止旧后台后重试','继续浏览'],defaultId:0,cancelId:2});return ['retry','restart','quit'][choice.response];}).then(ready=>setHostState(typeof ready==='string'?ready:ready?'本机后台已就绪':'本机后台尚未就绪，可继续本机浏览。',!!ready)).catch(error=>setHostState(error.message,false));break;
   case 'navigate':if(workspaces){if(typeof request.value!=='string'||request.value.length>16384)throw Error('Invalid URL');await workspaces.browse(request.value);break;}if(!defaultContext)throw Error('请先填写自己的连接入口');if(typeof request.value!=='string'||request.value.length>16384)throw Error('Invalid URL');hostBrowser.open(websiteURL(request.value),{context:defaultContext,deviceId:defaultContext.mode==='local'?'local':defaultContext.target.id});break;
   case 'new':{
    if(workspaces)await workspaces.browse(newTabURL,{newTab:true});
    else{if(!defaultContext)throw Error('请先填写自己的连接入口');tabs.select(tabs.add(newTabURL).id);}
    const opened=tabs.current();
    if(current?.workspace&&opened&&opened!==current)opened.returnTabId=current.id;
    break;
   }
   case 'return-workspace':{
    // Closing a directory that already covers the session only needs to restore focus.
    if(accountOpen||(directoryOpen&&current?.workspace)){if(current?.view?.getVisible())wc?.focus();break;}
    const owner=workspaces?.consoleTab;
    if(owner&&workspaces.canReturnToSession(current)){
     workspaces.devicesOpen=false;workspaces.show(owner);workspaces.display();
     // Connection settings belong to the workbench, never the website.
     if(request.connectionSettings&&owner.simpleWorkspace&&tabs.current()===owner&&!tabs.hidden){
      owner.view.webContents.send('workspace-bar:command','device');
     }
    }
    break;
   }
   case 'select':{
    tabs.select(request.id);
    // A click on the tab strip leaves focus in the shell. Return it to the
    // selected personal website, without focusing a specific form control.
    const selected=tabs.current();
    if(selected?.id===request.id&&window.isFocused()&&selected.view?.getVisible()&&websitePasswords.state().available)
     selected.view.webContents.focus();
    break;
   }
   case 'document-tab':{
    const tab=tabs.items.find(tab=>tab.id===request.ownerId&&(tab.home||tab.gateway)&&!tab.management);
    if(tab?.context?.target?.accountId)accounts.credential(tab.context.target.accountId);
    requestDocumentTab(tab,request.action,request.id,request.position);
    if(workspaces)workspaces.devicesOpen=false;tabs.select(tab.id);workspaces?.display();break;
   }
   case 'close':
    tabs.close(request.id);if(!tabs.items.length&&home)tabs.select(tabs.add(home.href,{home:true,context:defaultContext}).id);break;
   case 'install-store-extension':await browserExtensions.installCurrent({tabId:request.tabId,url:request.url});break;
   case 'home':if(workspaces){workspaces.devicesOpen=false;await workspaces.select(catalog.selectedId,{projects:true,connection:!workspaces.localWorkspace});break;}if(home)tabs.select(tabs.items.find(t=>t.home)?.id??tabs.add(home.href,{home:true,context:defaultContext}).id);break;
   case 'back':if(current?.hostBrowser){hostBrowser.command(current,'back');break;}if(wc?.navigationHistory.canGoBack())wc.navigationHistory.goBack();break;
   case 'forward':if(current?.hostBrowser){hostBrowser.command(current,'forward');break;}if(wc?.navigationHistory.canGoForward())wc.navigationHistory.goForward();break;
   case 'reload':
    if(socialView?.opened){socialView.reload();break;}
    if(workspaces?.selected&&!workspaces.activePhone&&(workspaces.devicesOpen||!current||current.workspace&&(current.loadFailed||current.readinessFailed))){
     await runShellAction({type:'reconnect'});break;
    }
    if(current?.hostBrowser)hostBrowser.command(current,'reload');else wc?.reload();
    break;
   case 'login-open':{const id=await pageDirectory.login(request.id);await loginHandoff.claim(pageDirectory.scope,id);break;}
   case 'login-complete':await loginHandoff.complete();break;
   case 'login-detach':await loginHandoff.perform('detach');break;
   case 'login-cancel':await loginHandoff.perform('cancel');break;
   case 'pages':if(pageDirectory.visible)pageDirectory.hide();else await pageDirectory.show();break;
   case 'page-open':if(typeof request.id!=='string')throw Error('Invalid page');await pageDirectory.open(request.id);break;
   case 'page-send':if(typeof request.id!=='string'||typeof request.destination!=='string')throw Error('无效网页目标');await pageDirectory.send(request.id,request.destination);break;
   case 'page-close':if(typeof request.id!=='string')throw Error('Invalid page');await pageDirectory.closeTab(request.id);break;
   case 'page-refresh':await pageDirectory.show();break;
   case 'page-dismiss':pageDirectory.hide();break;
   case 'copy-read':if(tabs.current()?.home||tabs.current()?.gateway||tabs.current()?.management)throw Error('请选择网站标签');clipboard.writeText(JSON.stringify(await tabs.read(tabs.active),null,2));message='已复制当前网页内容（只读）';break;
   case 'screenshot':await screenshots.openSystem();break;
   case 'screenshot-page':await screenshots.open();break;
   case 'downloads':if(workspaces)workspaces.devicesOpen=false;downloadsOpen=!downloadsOpen;tabs.hidden=downloadsOpen||!!workspaces?.devicesOpen;tabs.layout();break;
   case 'download-retry':{const record=downloads.find(item=>item.id===request.id);if(record?.target?.accountId)accounts.credential(record.target.accountId);downloadManager.retry(request.id);}break;
   case 'route':if(current?.hostBrowser){hostBrowser.command(current,'route',{value:request.value});break;}await changeRoute(request.value);break;
   case 'console-route':if(workspaces)await workspaces.changeConsoleRoute(request.value);break;
   case 'reconnect':{
    if(workspaces?.activePhone){
     current.context?.reconnect?.();current.context?.check?.();
     if(current.loadFailed&&!request.automatic){
      accounts.credential(workspaces.activePhone.owner);workspaces.devicesOpen=false;tabs.select(current.id);workspaces.display();
     }
     break;
    }
    if(current?.hostBrowser&&!workspaces?.devicesOpen){hostBrowser.reconnect(current);break;}
    currentContext()?.reconnect?.();currentContext()?.check?.();
    if(workspaces){
     const fromPicker=workspaces.devicesOpen&&!request.automatic;
     if(fromPicker)workspaces.devicesOpen=false;
     if(!request.automatic&&host&&workspaces.localWorkspace&&hostState&&!/已就绪|正在准备/.test(hostState))await runShellAction({type:'retry-host'});
     await workspaces.select(catalog.selectedId,{projects:fromPicker,connection:!workspaces.localWorkspace,recheck:true,notifyPage:!request.automatic});
    }
    break;
   }
   default:throw Error('Unsupported command');
  }publish();return true;
 };
 const prepareMessages=workspaceAssets?(contents,url)=>installDesktopWorkspaceAssets(contents,url,workspaceAssets):undefined;
 meetingPicker=new MeetingCapturePicker({window,WebContentsView,desktopCapturer,screen,appearance:()=>{
  const color=presentation.read(tabs.current()??{}).preferences.color;
  return {language:presentation.language,dark:color==='dark'||color!=='light'&&nativeTheme.shouldUseDarkColors};
 }});
 socialView=new AccountSocialView({window,accounts,prepareMessages,onChange:publish,
  chooseMeetingCapture:(owner,current)=>meetingPicker.choose(owner,current),
  meetingOutline:new MeetingOutline({BrowserWindow,screen,systemPreferences,
   observePicker:process.platform==='darwin'&&host?.root?callback=>{
    const observe=createRequire(import.meta.url)(join(host.root,'dist','server','native','CloustraMeetingPicker.node'));
    if(observe(callback))return ()=>observe();
   }:undefined,
   nativeOutline:process.platform==='darwin'&&host?.root?(kind,id,unavailable)=>{
    const binary=join(host.root,'dist','server','native','CloustraMeetingOutline');
    const child=spawn(binary,[kind,String(id)],{stdio:['pipe','ignore','ignore']});
    let closing=false;
    const failed=()=>{if(!closing){closing=true;unavailable();}};
    child.once('error',failed);
    child.once('exit',failed);
    child.stdin.on('error',failed);
    return ()=>{closing=true;child.stdin.end();};
   }:undefined,
  }),
  createSetupView:ses=>new WebContentsView({webPreferences:{session:ses,contextIsolation:true,sandbox:true,nodeIntegration:false}}),localFuelDevice:localCollaborationId,isCovered:()=>!!workspaces?.devicesOpen,sessionFor:id=>session.fromPartition(id),createView:ses=>createAccountSpaceView(ses,join(root,'space-preload.cjs'),accounts.origin,presentation.language),onVisibility:visible=>{tabs.hidden=visible||downloadsOpen||!!workspaces?.devicesOpen;tabs.layout();},confirmMeetingMedia:async types=>(await dialog.showMessageBox(window,{type:'question',title:labelFor('云舱会议','Cloustra Meetings'),message:labelFor('会议请求使用','This meeting requests access to your ')+types.map(t=>t==='audio'?labelFor('麦克风','microphone'):labelFor('摄像头','camera')).join(labelFor('和',' and ')),buttons:[labelFor('不允许','Don’t allow'),labelFor('允许本次','Allow once')],defaultId:0,cancelId:0})).response===1,onLoginRequired:()=>{if(workspaces){workspaces.devicesOpen=true;workspaces.display();}publish();},openExternal:url=>shell.openExternal(url),onOpenSession:target=>openSocialSession({accounts,tabs,workspaces},target),onError:error=>{message=String(error);publish();}});
 if(accounts.data&&accounts.status==='offline')void accounts.refresh().catch(()=>{});
 else void socialView.startInbox();
 spaceReceiver=new SpaceReceiver({profile,currentAccount:()=>accounts.data?.account.id,seal:value=>{if(!safeStorage.isEncryptionAvailable())throw Error('系统安全存储暂不可用');return safeStorage.encryptString(value).toString('base64');},unseal:value=>safeStorage.decryptString(Buffer.from(value,'base64'))});await spaceReceiver.load();
 spaceUI=new SpaceReceiverWindow({language:()=>presentation.language,receiver:spaceReceiver,currentAccount:()=>accounts.data?.account.id,root,parent:window,BrowserWindow,dialog,shell,session});
 ipcMain.handle('spaces:open',async(event,request)=>{const workbench=tabs.items.find(t=>t.home&&t.view?.webContents===event.sender)?.view.webContents;if(!trustedSpaceCaller(event,{workbench,home:home?.href,social:socialView.view?.webContents,socialOrigin:accounts.origin,socialAccount:socialView.accountId,account:accounts.data?.account.id})||!request||Object.keys(request).join(',')!=='invitation')throw Error('Untrusted space caller');return spaceUI.open(request.invitation??'');});
 ipcMain.handle('spaces:share',async(event,request)=>{const workbench=tabs.items.find(t=>t.home&&t.view?.webContents===event.sender)?.view.webContents;if(!trustedSpaceCaller(event,{workbench,home:home?.href})||!request||Object.keys(request).join(',')!=='card')throw Error('Untrusted card caller');await socialView.draftSpace(request.card);return true;});
 ipcMain.handle('fuel:close',event=>{if(!trustedSpaceCaller(event,{social:socialView.view?.webContents,socialOrigin:accounts.origin,socialAccount:socialView.accountId,account:accounts.data?.account.id}))throw Error('Untrusted fuel caller');socialView.hide();publish();return true;});
 ipcMain.handle('spaces:action',async(event,request)=>{if(!spaceUI.trusted(event))throw Error('Untrusted receiver caller');try{return await spaceUI.handle(request);}catch(error){return {error:error.message};}});
 ipcMain.handle('browser:action',async(event,request)=>{try{return await action(event,request);}catch(e){message=e.message;publish();if(request?.type==='screenshot')await showScreenshotError(e);return false;}});
 window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',e=>e.preventDefault());
 window.on('enter-full-screen',publish);window.on('leave-full-screen',publish);
 window.webContents.on('did-finish-load',publish);window.on('resize',()=>{tabs.layout();socialView?.layout();});
 window.on('close',event=>{if(updateWork&&!updateWork.beforeClose(event))return;keyringOverlay?.clear();officialMail?.reset();webmail?.dispose();websitePasswords.close();collaborationView?.clear();spaceUI?.invalidate();void spaceReceiver?.pauseAll();void socialView?.clear();closed=true;screenshotHotkey?.close();screenshots.close();for(const client of pageClients.values())client.close();accountHostConnection?.close();clearTimeout(persistTimer);void persist();tabs.destroy();});
 await window.loadFile(join(root,'shell.html'));
 let nextBackgroundRefresh=0;
 const nameTimer=setInterval(()=>{
  if(closed||!accounts.data)return;
  if(window.isFocused()){
   const setup=refreshLocalDevice();
   void (developmentAllowed?setup.catch(()=>{}):setup).then(refreshDevicePresence).then(publish).catch(()=>{});
  }
  else if(Date.now()>=nextBackgroundRefresh){
   nextBackgroundRefresh=Date.now()+60_000;
   void refreshPageReceivers(accounts,()=>{
    if(!closed){useDeviceDirectory(deviceDirectory);publish();}
   }).catch(()=>{});
  }
 },30000);
 nameTimer.unref();
 if(accounts.data)void collaboration.refresh().then(ready=>{if(ready&&!closed)return connectAccountHost();}).catch(()=>{});
 const stopControl=exposeControl?await startControl(profile,async(command,id)=>{
  if(command==='status'&&id==='website-timing-v1')return websitePasswords.timing();
  if(command==='status')return {engine:'Chromium',...(updateWork?{updateWork:await updateWork.status(id)}:{}),version:process.versions.chrome,mode:currentContext()?.mode,route:currentContext()?.route??'local',state:currentContext()?.state??'本机浏览器 · 使用本机网络'};
  return command==='tabs'?tabs.snapshot().filter(row=>!tabs.items.find(tab=>tab.id===row.id)?.taskLogin):tabs.read(id);
 }):async()=>{};
 const reloadCurrent=()=>void runShellAction({type:'reload'}).catch(error=>{message=error.message;publish();});
 function installMenu(){
 localizeAbout?.(presentation.language,windowTitle());
 Menu.setApplicationMenu(Menu.buildFromTemplate([
  {label:host?labelFor(host.channel==='stable'?'云舱':'云舱 Cloustra','Cloustra'):labelFor('云舱浏览器','Cloustra Browser'),submenu:[
   {role:'about',label:labelFor('关于云舱','About Cloustra')},...(host?menuActions.items(labelFor):[]),
   {type:'separator'},{role:'quit',label:labelFor('退出','Quit')}]},
  {label:labelFor('编辑','Edit'),submenu:[{role:'undo',label:labelFor('撤销','Undo')},{role:'redo',label:labelFor('重做','Redo')},{type:'separator'},{role:'cut',label:labelFor('剪切','Cut')},{role:'copy',label:labelFor('复制','Copy')},{role:'paste',label:labelFor('粘贴','Paste')},{role:'selectAll',label:labelFor('全选','Select all')}]},
  {label:labelFor('浏览','Browse'),submenu:[{label:labelFor('新标签','New tab'),accelerator:'CmdOrCtrl+T',click:()=>{socialView?.hide();if(workspaces)void workspaces.browse(newTabURL,{newTab:true}).catch(e=>{message=e.message;publish();});else if(defaultContext)tabs.select(tabs.add(newTabURL).id);}},{label:labelFor('云舱','Cloustra'),click:()=>{socialView?.hide();if(workspaces)void workspaces.select(catalog.selectedId,{projects:true,connection:!workspaces.localWorkspace}).catch(error=>{message=error.message;publish();});else if(home)tabs.select(tabs.items.find(t=>t.home)?.id??tabs.add(home.href,{home:true,context:defaultContext}).id);}},{label:labelFor('地址栏','Address bar'),accelerator:'CmdOrCtrl+L',click:()=>{if(socialView?.opened)return;if(!addressVisible()){expandedTools=true;tabs.layout();publish();}window.webContents.focus();window.webContents.send('browser:focus-address');}},{label:labelFor('重新加载','Reload'),accelerator:'CmdOrCtrl+R',click:reloadCurrent},{label:labelFor('刷新','Refresh'),accelerator:'F5',visible:false,acceleratorWorksWhenHidden:true,click:reloadCurrent},{role:'togglefullscreen',label:labelFor('切换全屏','Toggle full screen')}]},
  {label:labelFor('工具','Tools'),submenu:[{label:labelFor('网页密码','Website passwords'),click:()=>websitePasswords.open()},{label:labelFor('截取当前屏幕','Capture screen'),accelerator:'CmdOrCtrl+Shift+S',click:()=>void screenshots.openSystem().catch(showScreenshotError)}]},
  {label:labelFor('窗口','Window'),submenu:[{role:'minimize',label:labelFor('最小化','Minimize')},{role:'zoom',label:labelFor('缩放','Zoom')}]},
 ]));
 updates?.watch?.(Menu.getApplicationMenu()?.getMenuItemById('cloustra-update'));
 }
 installMenu();
 if(hasWindowMenu){
  window.setAutoHideMenuBar(false);
  window.setMenuBarVisibility(false);
 }
 function setHostState(value,ready){
  if(closed)return;
  hostState=value;
  void accountHostConnection?.setHostReady(ready);
  publish();
  if(!ready)return;
  if(awaitingGateway)void collaboration.refresh().then(verified=>{
   if(closed)return;
   publish();
   if(verified)return connectAccountHost();
   if(localSetup?.configured&&!accounts.data&&!accounts.gatewayWarning)void workspaces.connectRememberedBrowser().catch(()=>{});
  }).catch(error=>{message=error.message;publish();});
  updates?.start?.(window);
  const tab=tabs.items.find(t=>t.home&&t.workspace)??tabs.items.find(t=>t.home);
  if(tab?.workspace&&tab.loadFailed)tabs.retryWorkspace(tab);
  else if(tab?.view&&!tab.view.webContents.getURL()&&!tab.view.webContents.isLoading())void tab.view.webContents.loadURL(home.href).catch(()=>{});
 }
 // Only inspect edit flags after the user asks to restart. No page text leaves its renderer.
 async function updateBlocked(){
  const active=()=>closed||socialView?.hasActiveConference()||screenshots?.opened||downloads.some(row=>row.state==='progressing')
   ||tabs.items.some(tab=>tab.loginPending||tab.documentTabs?.tabs.some(doc=>doc.dirty));
  if(active())return true;
  const pages=tabs.items.filter(tab=>tab.view&&!tab.home&&!tab.gateway&&!tab.management&&!tab.hostBrowser&&!isNewTabURL(tab.url));
  const edits=await Promise.all(pages.map(tab=>hasUnsavedInput(tab.view.webContents).catch(()=>true)));
  return active()||edits.some(Boolean);
 }
 return {window,tabs,taskBrowser,updateBlocked,get language(){return presentation.language;},get websiteSession(){return defaultContext?.session;},get homeSession(){return homeSession;},get proxy(){return defaultContext?.proxy;},reconnect,selectApplication,setHostState,showMessage(value){message=value;publish();},close:async()=>{
  ipcMain.removeHandler('workbench:about');
  keyringOverlay?.clear();officialMail?.reset();webmail?.dispose();updateWork?.dispose();await updates?.close?.();deviceQuota.close();
  websitePasswords.close();screenshotHotkey?.close();screenshots.close();  collaborationView?.clear();spaceUI?.invalidate();await spaceReceiver?.pauseAll();await socialView?.clear();hostBrowser?.close();accountHostConnection?.close();for(const client of pageClients.values())client.close();
  powerMonitor.removeListener('resume',reconnect);window.removeListener('focus',check);for(const cleanup of permissionCleanups)cleanup();
  await downloadManager.close();if(!closed){closed=true;clearTimeout(persistTimer);await persist();tabs.destroy();}
  clearInterval(nameTimer);await nativeBrowser?.close();await saving;await accounts.writes;await workspaces?.close();await presentation.close();await stopControl();await Promise.allSettled([...contexts.values()].map(context=>context.close()));
  if(!window.isDestroyed())window.destroy();
  ipcMain.removeHandler('devices:remove-offline');
  browserExtensions?.close();ipcMain.removeHandler('workspace-bar:show');ipcMain.removeHandler('mail-oauth:open-google');ipcMain.removeHandler('official-mail:open');
  ipcMain.removeHandler('file-sync:action');ipcMain.removeHandler('workspace-view:action');ipcMain.removeHandler('keyring:operation');ipcMain.removeHandler('keyring:navigate');ipcMain.removeHandler('workspace-bar:enabled');ipcMain.removeHandler('workspace-bar:appearance');ipcMain.removeHandler('workspace-bar:menu');ipcMain.removeHandler('document-tabs:state');ipcMain.removeHandler('onlyoffice:relay-origin');ipcMain.removeHandler('paint:package');
  ipcMain.removeHandler('collaboration:action');ipcMain.removeHandler('fuel:close');ipcMain.removeHandler('spaces:open');ipcMain.removeHandler('spaces:share');ipcMain.removeHandler('spaces:action');ipcMain.removeHandler('browser:action');ipcMain.removeHandler('device-quota:read');ipcMain.removeHandler('device-quota:consume-reset-credit');ipcMain.removeHandler('task-browser:action');ipcMain.removeHandler('page:show');ipcMain.removeHandler('workbench:action');ipcMain.removeHandler('console-route:state');ipcMain.removeHandler('console-downloads:report');
 }};
}
