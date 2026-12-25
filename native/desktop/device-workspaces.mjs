import {isNewTabURL} from './new-tab-url.mjs';
import {targetPartition} from './browser-target.mjs';

// Match a workbench landing page only. Other documents served by the same
// computer (including embedded tools) must keep their own navigation rules.
export function workspaceEntryURL(value,entry){
 if(!value||!entry)return false;
 try{
  const page=new URL(value),base=new URL(entry);
  if(!['http:','https:'].includes(page.protocol)||page.protocol!==base.protocol||page.origin!==base.origin||
     page.username||page.password||base.username||base.password||
     page.pathname.replace(/\/$/,'')!==base.pathname.replace(/\/$/,''))return false;
  return !['hostBrowser','officeSession','wordProjection','collaborationFrame','butlerToolWindow','social','workspaceTab','townPage']
   .some(key=>page.searchParams.has(key));
 }catch{return false;}
}

// Only portable navigation state may cross from a paired alias to the
// selected entrance. Never forward fragments, auth callbacks or opaque data.
function portableRoute(page){
 const route=new URLSearchParams();
 for(const key of ['app','workspaceSession','home','town','mail','files','applications','recents','codexServer','multiAgent']){
  const values=page.searchParams.getAll(key);
  if(values.length!==1)continue;
  const value=values[0];
  if(key==='app'){
   if(!['codex','butler','zcode','paint'].includes(value))continue;
  }else if(key==='workspaceSession'){
   if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value))continue;
  }else if(!/^[01]$/.test(value))continue;
  route.set(key,value);
 }
 return route;
}

// Popup reuse and startup deduplication must preserve login callbacks and
// independent windows carrying state we do not recognise.
export function plainWorkspaceURL(value,entry){
 if(!workspaceEntryURL(value,entry))return false;
 const page=new URL(value);
 return !page.hash&&portableRoute(page).size===page.searchParams.size;
}

/** Selection changes visibility, never the identity/session of an existing page. */
export class DeviceWorkspaces {
 constructor({catalog,tabs,home,homeSession,localContext,getContext,onChange,websiteURL,openWebsite,refreshDevices,phoneForTab=()=>undefined,onConsoleRoute=()=>{},developmentAllowed=true,developmentMode=false,developmentDevices,onDevelopmentChange=async()=>{},connectionDeviceId=null,onConnectionChange=async()=>{}}){
  Object.assign(this,{catalog,tabs,home,homeSession,localContext,getContext,onChange,websiteURL,openWebsite,refreshDevices,phoneForTab,onConsoleRoute,developmentAllowed,onDevelopmentChange,connectionDeviceId,onConnectionChange});
  this.workspaceSide=catalog.get(catalog.selectedId)?.local&&localContext?'local':'connected';
  this.lastTabs=new Map();this.contexts=new Map([['local',localContext]]);this.consoleContexts=new Map([['local',localContext]]);this.generation=0;this.consoleGeneration=0;this.browserGeneration=0;this.status='ready';this.managementOpen=false;this.devicesOpen=false;
  this.developmentDevices=new Set(developmentAllowed?(developmentDevices??(developmentMode?[catalog.selectedId]:[])):[]);
  this.developmentMode=false;this.environments=new Map();if(this.usesDevelopment(catalog.get(catalog.selectedId)))this.activateEnvironment(true);
 }
 usesDevelopment(device){return !!(this.developmentAllowed&&device?.developmentTarget&&this.developmentDevices.has(device.id));}
 targetFor(device){const target=this.developmentMode?device?.developmentTarget:device?.target;if(!target)throw Error(this.developmentMode?'这台设备尚未提供开发入口，请更新主机后刷新设备列表':'请先将本机加入帐号或完成云端接入');return target;}
 activateEnvironment(enabled){
  if(this.developmentMode===enabled)return;
  this.environments.set(this.developmentMode,{contexts:this.contexts,consoleContexts:this.consoleContexts,lastTabs:this.lastTabs});
  const saved=this.environments.get(enabled)??{contexts:new Map(),consoleContexts:new Map(),lastTabs:new Map()};
  Object.assign(this,saved);this.developmentMode=enabled;++this.generation;
 }
 async setDevelopmentMode(enabled){
  if(typeof enabled!=='boolean')throw Error('开发模式无效');
  if(this.activePhone)throw Error('请先选择电脑再切换开发入口。');
  if(enabled&&!this.developmentAllowed)throw Error('此安装使用稳定通道。');
  if(enabled&&!this.selected?.developmentTarget)throw Error('这台设备尚未提供开发入口，请更新主机后刷新设备列表');
  if(enabled)this.developmentDevices.add(this.catalog.selectedId);else this.developmentDevices.delete(this.catalog.selectedId);
  this.activateEnvironment(enabled);await this.onDevelopmentChange(enabled,[...this.developmentDevices]);
  await this.select(this.catalog.selectedId,{projects:true,connection:true});
 }
 resetEnvironments(){this.phoneTabId=null;this.connectionDeviceId=null;this.environments.clear();this.developmentDevices.clear();this.developmentMode=false;this.contexts=new Map(this.localContext?[['local',this.localContext]]:[]);this.consoleContexts=new Map(this.contexts);this.lastTabs=new Map();++this.generation;}
 get selected(){return this.catalog.get(this.catalog.selectedId);}
 get activePhone(){return this.phoneForTab(this.tabs.current());}
 get phoneTab(){return this.phoneTabId&&this.tabs.items.find(t=>t.id===this.phoneTabId&&this.phoneForTab(t));}
 get connectionDevice(){
  if(this.connectionDeviceId)return this.catalog.get(this.connectionDeviceId)??{id:this.connectionDeviceId,name:'设备已移除',available:false};
  if(this.selected?.target&&!this.selected.local)return this.selected;
  const brain=this.catalog.brainId&&this.catalog.get(this.catalog.brainId);
  return brain?.target?brain:this.selected?.target?this.selected:null;
 }
 async connectRememberedBrowser(){
  const device=this.connectionDevice;
  if(!device?.available)return;
  const target=this.usesDevelopment(device)?device.developmentTarget:device.target;
  if(!target)return;
  const context=await this.getContext(target);
  const current=this.connectionDevice;
  const currentTarget=this.usesDevelopment(current)?current?.developmentTarget:current?.target;
  if(current?.available&&current.id===device.id&&currentTarget&&targetPartition(currentTarget)===context.id&&!context.outdated)context.warmup?.({check:false});
 }
 async switchWorkspace(side,deviceId){
  if(!['local','connected'].includes(side))throw Error('项目入口无效');
  this.devicesOpen=false;
  if(side==='local'){if(!this.localContext)throw Error('此客户端没有本机项目');return this.select('local',{projects:true});}
  const phoneTab=this.phoneTab;
  if(!deviceId&&phoneTab){this.tabs.select(phoneTab.id);this.display();return;}
  const device=deviceId?this.catalog.get(deviceId):this.connectionDevice;
  if(!device?.available||!device.target){this.devicesOpen=true;this.display();return;}
  return this.select(device.id,{projects:true,connection:true});
 }
 get context(){return this.localWorkspace?this.localContext:this.contexts.get(this.catalog.selectedId);}
 get consoleContext(){return this.localWorkspace?this.localContext:this.consoleContexts.get(this.catalog.selectedId);}
 get localWorkspace(){return this.workspaceSide==='local'&&!!this.selected?.local&&!!this.localContext;}
 ownsTab(tab,activePhone=this.activePhone){
  if(!tab||tab.management)return false;
  const phone=this.phoneForTab(tab);
  if(phone||activePhone)return !!activePhone&&phone?.id===activePhone.id;
  return this.catalog.resolve(tab.deviceId)===this.catalog.selectedId&&(!tab.context||tab.context===(tab.workspace||tab.gateway||tab.home?this.consoleContext:this.context));
 }
 // Only ordinary webpages from this device and browser connection belong in its workbench.
 isWorkspaceWebTab(tab){
  return !!tab&&!tab.workspace&&!tab.home&&!tab.gateway&&!tab.management&&!tab.loginPending&&!tab.sensitive&&!tab.handoffPrepared&&!tab.context?.outdated&&this.ownsTab(tab);
 }
 permitsWebTabAction(tab,action){
  return !!tab&&!tab.closing&&((action==='select-tab'||action==='close-tab')&&this.isWorkspaceWebTab(tab));
 }
 workspaceWebTabs(states){
  const snapshots=new Map(states.map(row=>[row.id,row])),rows=[];
  for(const tab of this.tabs.items){
   const state=snapshots.get(tab.id);
   if(!state)continue;
   const {id,title,closing}=state;
   if(this.isWorkspaceWebTab(tab))rows.push({id,title:title.slice(0,200),closing:!!closing});
  }
  return rows;
 }
 canReturnToSession(tab){
  if(!this.consoleTab||!tab||this.activePhone||tab.workspace||tab.management||tab.home||tab.gateway||
     tab.handoffPrepared||tab.context?.outdated||this.consoleTab.context?.outdated||!this.ownsTab(tab))return false;
  return !!(tab.handoffReceived||tab.loginPending||this.isWorkspaceWebTab(tab));
 }
 websiteContextFor(id,source){
  if(source===this.localContext)return this.localContext;
  const enabled=!!source?.target?.development,maps=enabled===this.developmentMode?this:this.environments.get(enabled);
  const candidate=maps?.contexts.get(this.catalog.resolve(id));
  return candidate?.mode==='connected'&&!candidate.outdated&&source?.mode==='connected'&&candidate.id===source.id?candidate:source;
 }
 get consoleTab(){return this.tabs.items.find(t=>t.workspace&&t.deviceId===this.catalog.selectedId&&t.context===this.consoleContext);}
 // The shell can open Settings from an ordinary web tab. Always send the
 // command to the selected device's workbench, never to the covered website.
 navigationTarget(overlayOpen=false,command='workspace'){
  if(this.activePhone||this.managementOpen||this.status==='switching')return;
  const tab=this.consoleTab,current=this.tabs.current();
  if(!tab?.simpleWorkspace||tab.context?.outdated||tab.loadFailed||tab.readinessFailed||!tab.view||tab.view.webContents.isDestroyed())return;
  const covered=this.devicesOpen||overlayOpen;
  if(current===tab)return covered?tab:undefined;
  if((covered||command==='workspace')&&this.isWorkspaceWebTab(current))return tab;
 }
 navigateFromOverlay(command,overlayOpen=false){
  const tab=this.navigationTarget(overlayOpen,command);
  if(!tab||!['town','workspace'].includes(command))return;
  this.devicesOpen=false;
  if(this.tabs.current()!==tab)this.show(tab);
  this.display();
  if(this.tabs.current()===tab&&!this.tabs.hidden){
   tab.view.webContents.focus();
   tab.view.webContents.send('workspace-bar:command',command);
  }
 }
 get workspaceStatus(){
  const tab=this.consoleTab;
  if(tab?.loadFailed&&['ready','unknown'].includes(this.status))return 'offline';
  if(this.status!=='unknown')return this.status;
  // Restoring a live tab skips bootstrap. Re-evaluate the selected connection
  // on each published snapshot so later carrier events reach the device picker.
  const device=this.selected,context=tab?.context;
  if(!device?.available||context?.outdated)return 'removed';
  if(tab?.readinessFailed||tab?.view?.webContents.isDestroyed())return 'offline';
  if(context?.mode==='connected'&&tab.view&&tab.documentCommitted){
   const target=this.developmentMode?device.developmentTarget:device.target;
   if(!target||targetPartition(target)!==context.id)return 'removed';
   const route=tab.consoleState;
   if(tab.consoleRequested)return 'unknown';
   if(route?.preference==='direct'){
    if(route.state==='ready')return 'ready';
    if(['disconnected','unavailable'].includes(route.state))return 'offline';
    return 'unknown';
   }
   if(context.route==='cloud'&&context.carrierReady)return 'ready';
  }
  return (device.local?device.online===false:device.status==='offline')?'offline':'unknown';
 }
 snapshot({accountOpen=false,pageDirectoryOpen=false}={}){
  const tab=this.consoleTab,phone=this.activePhone,selected=phone??this.selected;
  return {...this.catalog.snapshot(),selectedId:phone?.id??this.catalog.selectedId,selectedDevice:selected,connectionDevice:phone??this.phoneForTab(this.phoneTab)??this.connectionDevice,
   workspaceSide:phone?'connected':this.workspaceSide,developmentAllowed:this.developmentAllowed,developmentMode:this.developmentMode,localWorkspace:!phone&&this.localWorkspace,
   workspaceDocumentFailed:!!(phone?this.tabs.current():tab)?.loadFailed,
   workspaceStatus:phone?(phone.paused?'paused':phone.online&&!this.tabs.current()?.loadFailed?'ready':'offline'):this.workspaceStatus,managementOpen:this.managementOpen,devicesOpen:this.devicesOpen,deviceNavigationReady:!!this.navigationTarget(accountOpen||pageDirectoryOpen),
   browserContextId:this.context?.id,visibleTabIds:this.tabs.items.filter(t=>this.ownsTab(t,phone)).map(t=>t.id),
   consoleRoute:this.consoleContext?.mode==='connected'?(tab?.consoleRequested??tab?.consoleState?.preference??'cloud'):'local',consoleState:this.consoleContext?.mode==='connected'?(tab?.consoleRequested?'正在切换连接…':tab?.consoleState?.label??'等待控制台报告连接状态'):'本地连接',browserRoute:this.context?.mode==='connected'?this.context.route:'local'};
 }
 display(){const current=this.tabs.current();this.tabs.hidden=this.devicesOpen||(!this.activePhone&&this.status==='switching')||!current||(!this.managementOpen&&!this.ownsTab(current));this.tabs.layout();this.onChange();}
 async refresh(){
  if(this.refreshDevices){await this.refreshDevices();this.display();return;}
  const fetchJSON=async path=>{const response=await this.homeSession.fetch(new URL(path,this.home).href,{redirect:'error',signal:AbortSignal.timeout(8000)});if(!response.ok)throw Error('设备列表暂时不可用');return response.json();};
  const results=await Promise.allSettled([fetchJSON('api/computers/setup'),fetchJSON('api/computers/admin')]);
  this.catalog.refresh({setup:results[0].status==='fulfilled'?results[0].value:undefined,computers:results[1].status==='fulfilled'?results[1].value.computers:undefined});
  if(!this.selected?.available)this.status='removed';
  await this.catalog.save();this.display();
 }
 async readiness(device,context){
  if(!device?.available||context?.outdated)return 'removed';
  if(device.local&&context?.mode!=='connected')return 'ready';
  if(targetPartition(this.targetFor(device))!==context.id)return 'removed';
  try{
   const response=await context.controlSession.fetch(new URL('api/bootstrap',context.target.url).href,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)});
   if(response.status===401||response.status===403)return device.target?.accountId?'login':'pairing';
   if(context.target.development&&response.status===409){
    const error=await response.json().catch(()=>null);
    if(/^开发者预览已关闭/.test(error?.error??''))return 'preview-disabled';
   }
   if(!response.ok)return 'offline';
   const data=await response.json();if(!this.catalog.get(device.id)?.available)return 'removed';return typeof data.csrfToken==='string'&&data.csrfToken?'ready':'pairing';
  }catch{return 'offline';}
 }
 project(context,device){
  const tab=this.tabs.items.find(t=>t.workspace&&t.deviceId===device.id&&t.context===context);
  if(tab)return tab;
  const connected=context?.mode==='connected',url=new URL(connected?context.target.url:this.home).href;
  return this.tabs.add(url,{home:!connected,gateway:connected,workspace:true,deviceId:device.id,context,lazy:true});
 }
 remember(tab){if(tab.management)return;if(tab.context===this.localContext)this.localLastTab=tab.id;else this.lastTabs.set(this.catalog.resolve(tab.deviceId),tab.id);}
 show(tab){this.selecting=true;try{this.tabs.select(tab.id);}finally{this.selecting=false;}this.remember(tab);}
 follow(tab,previous){
  if(this.selecting||tab.management)return;
  if(this.phoneForTab(tab)){
   // A phone shares its host's gateway partition, even when opened from another workspace.
   if(previous&&previous!==tab){
    tab.returnTabId=previous.id;
    tab.returnWorkspaceId=previous.workspace?previous.id:previous.returnWorkspaceId??this.consoleTab?.id;
   }
   this.phoneTabId=tab.id;this.managementOpen=false;++this.generation;return;
  }
  const id=this.catalog.resolve(tab.deviceId);if(!this.catalog.get(id))return;
  const previousSide=this.workspaceSide,connected=tab.context!==this.localContext&&tab.context?.mode==='connected';
  if(connected){
   const enabled=!!tab.context.target?.development;
   if(enabled&&(!this.developmentAllowed||!this.catalog.get(id)?.developmentTarget))return;
   this.phoneTabId=null;
   this.connectionDeviceId=id;this.workspaceSide='connected';void this.onConnectionChange(id).catch(()=>{});
   if(enabled)this.developmentDevices.add(id);else this.developmentDevices.delete(id);
   this.activateEnvironment(enabled);void this.onDevelopmentChange(enabled,[...this.developmentDevices]).catch(()=>{});
  }else{this.workspaceSide='local';this.activateEnvironment(this.usesDevelopment(this.catalog.get(id)));}
  this.remember(tab);this.managementOpen=false;
  const map=tab.workspace||tab.gateway||tab.home?this.consoleContexts:this.contexts;
  if(this.catalog.selectedId!==id||previousSide!==this.workspaceSide||connected&&map.get(id)!==tab.context){++this.generation;this.catalog.select(id);if(connected)map.set(id,tab.context);this.status=tab.context?.outdated||!this.selected.available?'removed':connected?'unknown':'ready';void this.catalog.save().catch(()=>{});}else if(!connected)this.status='ready';
 }
 async select(id,{projects=false,connection=false,recheck=false,notifyPage=true}={}){
  if(!id){this.tabs.active=null;this.status='login';this.display();return;}
  const device=this.catalog.select(id);this.activateEnvironment(this.usesDevelopment(device));const generation=++this.generation;
  if(connection||!device.local)this.phoneTabId=null;
  this.workspaceSide=device.local&&!connection?'local':'connected';
  if(this.workspaceSide==='connected')this.connectionDeviceId=device.id;
  if(projects&&connection&&(device.local?device.online===false:['offline','unknown'].includes(device.status)))recheck=true;
  this.managementOpen=false;
  // A loaded entrance owns a live document, not just cached response bytes.
  // Restore it before persistence or network work; its existing connection
  // reports health. Explicit reconnect and new/invalid entrances still probe.
  let cachedContext=this.localWorkspace?this.localContext:this.consoleContexts.get(device.id);
  if(!this.localWorkspace&&cachedContext?.mode!=='connected')cachedContext=undefined;
  if(cachedContext?.mode==='connected'){
   try{if(cachedContext.outdated||cachedContext.id!==targetPartition(this.targetFor(device)))cachedContext=undefined;}catch{cachedContext=undefined;}
  }
  const cachedProject=!recheck&&device.available&&cachedContext&&this.tabs.items.find(t=>t.workspace&&t.deviceId===device.id&&t.context===cachedContext&&t.view&&!t.view.webContents.isDestroyed()&&!t.loadFailed&&!t.readinessFailed);
  if(cachedProject){
   if(this.workspaceSide==='connected'&&(!this.contexts.get(device.id)||this.contexts.get(device.id)?.outdated))this.contexts.set(device.id,cachedContext);
   const previous=this.tabs.items.find(t=>t.id===(this.localWorkspace?this.localLastTab:this.lastTabs.get(device.id))&&t.context===(t.workspace||t.gateway||t.home?cachedContext:this.context)&&!t.management);
   if(!this.localWorkspace)this.context?.warmup?.({check:false});
   this.status=this.localWorkspace?'ready':'unknown';this.show(!projects&&previous?previous:cachedProject);this.display();
   if(this.workspaceSide==='connected')await this.onConnectionChange(device.id);
   await this.catalog.save();return;
  }
  this.status='switching';this.display();
  let context;
  try{
   if(this.workspaceSide==='connected')await this.onConnectionChange(device.id);
   await this.catalog.save();
   if(device.local&&!connection)context=this.localContext;
   else{const target=this.targetFor(device),partition=targetPartition(target);context=this.consoleContexts.get(device.id);if(!context||context.mode!=='connected'||context.outdated||context.id!==partition)context=this.tabs.items.find(t=>t.workspace&&t.deviceId===device.id&&t.context?.mode==='connected'&&!t.context.outdated&&t.context.id===partition)?.context??await this.getContext(target);}
  }
  catch(error){if(generation===this.generation){this.status='offline';this.tabs.active=null;this.display();}throw error;}
  if(generation!==this.generation)return;
  if(this.workspaceSide==='connected'){
   this.consoleContexts.set(device.id,context);
   if(!this.contexts.get(device.id)||this.contexts.get(device.id)?.mode!=='connected'||this.contexts.get(device.id)?.outdated)this.contexts.set(device.id,context);
  }
  const status=await this.readiness(this.catalog.get(device.id),context);
  if(generation!==this.generation)return;
  this.status=status;
  if(status==='ready'&&!this.localWorkspace)this.context?.warmup?.({check:false});
  if(status==='preview-disabled'||status==='removed'){this.tabs.active=null;this.devicesOpen=true;this.display();return;}
  const previous=this.tabs.items.find(t=>t.id===(this.localWorkspace?this.localLastTab:this.lastTabs.get(device.id))&&t.context===(t.workspace||t.gateway||t.home?context:this.context)&&!t.management);
  const project=this.project(context,device);
  const notify=notifyPage&&(recheck||project.readinessFailed)&&project.documentCommitted&&!project.loadFailed&&project.view?.webContents;
  project.readinessFailed=status!=='ready';
  this.show(!projects&&status==='ready'&&previous?previous:project);this.display();
  if(notify&&!notify.isDestroyed()&&this.tabs.current()===project)notify.send('workspace-bar:reconnect');
 }
 async routeContext(value){
  if(!['local','cloud','direct'].includes(value))throw Error('无效连接方式');
  const device=this.selected;
  if(!device?.available)throw Error('此设备入口已失效，请重新选择设备');
  if(value==='local')throw Error('请点击顶部项目打开本机后台');
  if(this.localWorkspace)throw Error('本机项目直接使用本地后台和网络；请从章鱼面板选择云端设备');
  return this.getContext(this.targetFor(device));
 }
 async changeConsoleRoute(value){
  const id=this.catalog.selectedId,generation=this.generation,selection=++this.consoleGeneration,context=await this.routeContext(value);
  const current=()=>generation===this.generation&&selection===this.consoleGeneration&&id===this.catalog.selectedId;
  if(!current())return;
  const device=this.selected,status=await this.readiness(device,context);
  if(!current())return;
  if(status==='preview-disabled'){this.status=status;this.tabs.active=null;this.devicesOpen=true;this.display();return;}
  this.consoleContexts.set(id,context);this.status=status;this.managementOpen=false;this.devicesOpen=false;
  const tab=this.project(context,device);this.show(tab);
  if(value!=='local')this.onConsoleRoute(tab,value);
  this.display();
 }
 async changeBrowserRoute(value){
  const id=this.catalog.selectedId,generation=this.generation,selection=++this.browserGeneration,context=await this.routeContext(value);
  const current=()=>generation===this.generation&&selection===this.browserGeneration&&id===this.catalog.selectedId;
  if(!current())return;
  const status=await this.readiness(this.selected,context);
  if(!current())return;
  if(status!=='ready'){this.status=status;this.display();throw Error(status==='login'?'请重新登录帐号':status==='pairing'?'请先通过控制台完成配对':'此设备暂时无法连接');}
  if(value!=='local')await context.changeRoute(value);
  if(!current())return;
  const changed=this.context!==context;this.contexts.set(id,context);this.status=status;
  // Never reload a form submission, download or task into a different carrier.
  if(changed&&this.tabs.current()&&!this.tabs.current().workspace&&!this.tabs.current().gateway&&!this.tabs.current().home&&!this.tabs.current().management)await this.browse('about:blank',{newTab:true});
  this.display();
 }
 async browsingContext(){
  const id=this.catalog.selectedId,generation=this.generation,context=this.context;
  // The selected host authorizes each website stream. A fresh bootstrap adds a
  // cloud round trip even when its authenticated heartbeat is already healthy.
  const device=this.selected;
  const ready=context?.carrierReady&&device?.available&&!context.outdated&&context.id===targetPartition(this.targetFor(device));
  const status=ready?'ready':await this.readiness(device,context);
  if(generation!==this.generation||id!==this.catalog.selectedId)throw Error('设备已切换，请在当前设备重试');
  this.status=status;this.display();
  if(status!=='ready')throw Error(status==='login'?'请在章鱼设备面板重新登录帐号':status==='pairing'?'请先在此设备的项目页完成配对':status==='removed'?'此设备入口已失效，请重新选择设备':'此设备暂时离线，请连接后重试');
  return context;
 }
 workspaceDestination(url,{plain=false}={}){
  const device=this.selected;
  if(!device||!/^https?:\/\//i.test(url))return;
  const match=plain?plainWorkspaceURL:workspaceEntryURL;
  const requested=new URL(url),local=device.local&&match(requested,this.home);
  const selected=this.developmentMode?device.developmentTarget:device.target;
  const other=this.developmentMode?device.target:device.developmentTarget;
  if(!local&&!match(requested,selected?.url)){
   if(!device.available||!selected?.accountId||selected.accountId!==other?.accountId||
      !selected.id||selected.id!==other.id||!match(requested,other.url)||new URL(selected.url).hostname!==requested.hostname)return;
   requested.search=portableRoute(requested).toString();requested.hash='';
  }
  return {connection:!local,requested};
 }
 async openWorkspace({connection,requested}){
  const id=this.catalog.selectedId,device=this.selected;
  const selecting=this.select(id,{projects:true,connection}),generation=this.generation;
  await selecting;if(this.catalog.selectedId!==id||this.generation!==generation)return;
  const tab=this.consoleTab;
  // Reopening a device keeps its selected conversation and unsent draft mounted.
  if(!requested.search&&!requested.hash&&tab&&new URL(tab.url).searchParams.has('workspaceSession'))return;
  const target=new URL(connection?this.targetFor(device).url:this.home);target.search=requested.search;target.hash=requested.hash;
  if(tab&&tab.url!==target.href)void tab.view.webContents.loadURL(target.href).catch(()=>{});
 }
 async browse(value='about:blank',{newTab=false}={}){
  const url=value==='about:blank'?value:this.websiteURL(value);
  const destination=this.workspaceDestination(url);
  if(destination)return this.openWorkspace(destination);
  const context=isNewTabURL(url)?this.context:await this.browsingContext(),deviceId=this.catalog.selectedId;
  if(this.openWebsite&&(/^https?:\/\//.test(url)||context?.mode==='connected'&&isNewTabURL(url))){this.openWebsite(url,{context,deviceId,newTab});this.managementOpen=false;this.display();return;}
  let tab=this.tabs.current();
  if(newTab||!tab||tab.home||tab.gateway||tab.management||tab.hostBrowser||tab.deviceId!==deviceId){tab=this.tabs.add(url,{context,deviceId});this.managementOpen=false;this.show(tab);}
  else{tab.url=url;void tab.view.webContents.loadURL(url).catch(()=>{});}
  this.display();
 }
 async close(){++this.generation;await this.catalog.save();}
}
