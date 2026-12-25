import {isNewTabURL,NEW_TAB_URL} from './new-tab-url.mjs';
import {WebContentsView} from 'electron';
import {randomUUID} from 'node:crypto';
import {createWebsiteView,createWorkbenchView,createConsoleView,createHostBrowserView,websitePreferences} from './engine.mjs';
import {allowsControlURL} from './browser-target.mjs';
import {observeOpener} from './page-handoff/opener.mjs';
import {guardToolWindow,toolWindowId} from './tool-windows.mjs';

export function websiteURL(value){
 const trimmed=String(value).trim();if(!trimmed)return 'about:blank';
 let url;try{url=new URL(trimmed);}catch{if(/^[\w.-]+\.[a-z]{2,}(?:[/:]|$)/i.test(trimmed))url=new URL('https://'+trimmed);else url=new URL('https://www.google.com/search?q='+encodeURIComponent(trimmed));}
 if(isNewTabURL(url.href))return NEW_TAB_URL;
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('请输入 HTTP 或 HTTPS 网页地址');return url.href;
}
const navigable=url=>isNewTabURL(url)||url==='about:blank'||/^https?:\/\//i.test(url)||/^blob:https?:\/\//i.test(url);
const READ=`(()=>{const text=(document.body?.innerText||'').slice(0,40000);return {source:'untrusted-website',url:location.href,title:document.title,text,truncated:(document.body?.innerText||'').length>40000,links:Array.from(document.querySelectorAll('a[href]')).slice(0,100).map(a=>({text:(a.innerText||'').slice(0,200),url:a.href}))};})()`;

const siteSession=(context,officialMail)=>{
 if(!officialMail||context?.mode!=='connected')return context?.session;
 if(!context.mailSession||context.mailSession===context.session)throw Error('Missing isolated mailbox session');
 return context.mailSession;
};
export class BrowserTabs {
 constructor({window,websiteSession,homeSession,homeURL,gatewayURL,gatewaySession,homePreload,consolePreload,hostBrowserPreload,onHomeNavigate,onWorkspaceLink,readHost,onCloseTab,onWebsitePopup,websiteContextFor,defaultContext,pinHome=false,showHeader=()=>true,showConnectionBar=()=>true,showAddressBar=()=>true,onSelect=()=>{},onChange=()=>{},onError=()=>{},onLayout=()=>{}}){Object.assign(this,{window,websiteSession,homeSession,homeURL,gatewayURL,gatewaySession,homePreload,consolePreload,hostBrowserPreload,onHomeNavigate,onWorkspaceLink,readHost,onCloseTab,onWebsitePopup,websiteContextFor,defaultContext,pinHome,showHeader,showConnectionBar,showAddressBar,onSelect,onChange,onError,onLayout});this.lastContext=defaultContext;this.items=[];this.active=null;this.hidden=false;}
 snapshot(){return this.items.map(t=>{const source=t.view?.webContents,wc=source&&!source.isDestroyed()?source:undefined;return ({id:t.id,home:t.home,documentTabs:t.documentTabs,deviceId:t.deviceId,workspace:!!t.workspace,management:!!t.management,gateway:!!t.gateway,context:t.context?{id:t.context.id,mode:t.context.mode,target:t.context.target,outdated:!!t.context.outdated}:undefined,sensitive:!!t.sensitive,officialMail:!!t.officialMail,loginPending:!!t.loginPending,popup:!!t.popup,hostBrowser:!!t.hostBrowser,handoffPrepared:!!t.handoffPrepared,handoffRecovery:!!t.handoffRecovery,closing:!!t.closing,hostRequestId:t.hostRequestId,hostTabId:t.hostTabId,title:t.hostBrowser?(t.hostState?.title||'网页'):wc?.getTitle()||t.title||'新标签',url:t.hostBrowser?t.url:t.sensitive?new URL(t.url).origin+new URL(t.url).pathname:wc?.getURL()||t.url,active:t.id===this.active,loading:t.hostBrowser?(t.hostState?.loading??!t.hostReady):!!wc?.isLoading(),canGoBack:t.hostBrowser?!!t.hostState?.selected:!!wc?.navigationHistory.canGoBack(),canGoForward:t.hostBrowser?!!t.hostState?.selected:!!wc?.navigationHistory.canGoForward()});});}
 add(url='about:blank',{home=false,gateway=false,id=randomUUID(),lazy=false,preferences={},context,popup=false,deviceId,workspace=false,management=false,hostBrowser=false,hostHome,hostSession,hostRequestId,hostTabId,handoffPrepared=false,preparedWebsite,officialMail=!!preparedWebsite}={}){
  if(this.items.length>=50)throw Error('最多打开 50 个标签');
  const selectedContext=context??this.lastContext??this.defaultContext;
  if(preparedWebsite&&(lazy||home||gateway||workspace||management||hostBrowser||popup||!context?.session||preparedWebsite.webContents.session!==siteSession(context,officialMail)))throw Error('Invalid prepared website');
  const tab={id,handoffPrepared,officialMail,home,gateway,workspace,management,hostBrowser,hostHome,hostSession,hostRequestId,hostTabId,deviceId:deviceId??(selectedContext?.mode==='connected'?selectedContext.target.id:'local'),url,popup,context:selectedContext,sensitive:this.sensitiveURL(url),title:home?(this.pinHome?'工作台':'云舱'):gateway?'本机连接网页版':'新标签',view:null};this.items.push(tab);
  if(!lazy)this.materialize(tab,preferences,preparedWebsite);this.onChange();return tab;
 }
 materialize(tab,preferences={},preparedWebsite){
  if(tab.view)return tab.view;
  const initialURL=tab.url;
  const control=tab.home||tab.gateway||tab.management||tab.hostBrowser,controlURL=tab.hostBrowser?tab.hostHome:tab.gateway?(tab.context?.target?.url??this.gatewayURL):this.homeURL,ses=tab.hostBrowser?tab.hostSession:(tab.gateway?(tab.context?.controlSession??this.gatewaySession):tab.home||tab.management?this.homeSession:(siteSession(tab.context,tab.officialMail)??this.websiteSession));
  if(!control&&!isNewTabURL(initialURL))tab.context?.activate?.();
  const view=preparedWebsite??(tab.hostBrowser?createHostBrowserView(ses,this.hostBrowserPreload,tab.hostHome,isNewTabURL(initialURL),tab.hostRequestId):tab.home&&this.homePreload?createWorkbenchView(ses,this.homePreload,new URL(this.homeURL).origin):tab.gateway&&this.consolePreload?createConsoleView(ses,this.consolePreload,controlURL):createWebsiteView(ses,preferences));tab.view=view;view.setVisible(false);view.setBackgroundColor('#ffffff');this.window.contentView.addChildView(view);
  const wc=view.webContents;
  const current=()=>tab.view===view&&this.items.includes(tab)&&!wc.isDestroyed();
  wc.once('destroyed',()=>{
   if(tab.view!==view)return;tab.view=null;tab.documentTabs=undefined;this.window.contentView.removeChildView(view);
   // Native popups and renderer-owned pages may close without the shell button.
   // Retire them before another page publishes the shared tab list.
   if(!this.items.includes(tab))return;
   if(tab.workspace||this.pinHome&&tab.home){tab.loadFailed=true;if(!this.destroying)this.onChange();}
   else this.close(tab.id,{localOnly:true});
  });
  if(tab.updatePosition&&!control){
   const {url,position}=tab.updatePosition;delete tab.updatePosition;
   wc.once('did-finish-load',()=>{
    if(current()&&wc.getURL()===url&&position.length===2&&position.every(Number.isFinite)){
     void wc.executeJavaScriptInIsolatedWorld(4321,[{code:'scrollTo(...'+JSON.stringify(position)+')'}]).catch(()=>{});
    }
   });
  }
  if(tab.home&&this.homePreload)wc.setBackgroundThrottling(false);
  const networkReady=preparedWebsite?undefined:tab.workspace&&tab.gateway?tab.context?.prepareWorkspace?.(wc):!control?tab.context?.track?.(wc,{popup:tab.popup,restore:tab.handoffPrepared}):undefined;
  for(const event of ['page-title-updated','did-start-loading','did-stop-loading','did-navigate-in-page'])wc.on(event,()=>{if(!current())return;if(!tab.hostBrowser)tab.url=wc.getURL()||tab.url;tab.sensitive ||= this.sensitiveURL(tab.url);this.onChange();});
  wc.on('render-process-gone',()=>{if(current()){if(tab.workspace||tab.phoneURL)tab.loadFailed=true;tab.simpleWorkspace=false;tab.inlineToolbar=false;this.layout();this.onChange();}});
  wc.on('did-start-navigation',(_e,_url,inPlace,main)=>{
   if(!current()||!main||inPlace)return;
   tab.navigation=(tab.navigation??0)+1;tab.loadFailed=false;
   if(tab.hostBrowser)tab.hostReady=false;
   this.onChange();
  });
  wc.on('did-navigate',(_event,url,status)=>{
   if(!current())return;
   // A cancelled navigation, download or 204 keeps the existing document.
   // Its toolbar and document tabs belong to it until a replacement commits.
   tab.consoleState=undefined;tab.consoleDownloads=undefined;tab.documentTabs=undefined;
   if(!tab.hostBrowser)tab.url=wc.getURL()||tab.url;
   tab.sensitive ||= this.sensitiveURL(tab.url);
   if(url!=='about:blank'){
    tab.documentCommitted=true;
    if(tab.workspace||tab.phoneURL){tab.failedURL=status>=400?url:undefined;tab.loadFailed=status>=400;}
   }
   if(tab.workspace){
    tab.simpleWorkspace=false;tab.inlineToolbar=false;tab.townMessages=false;
    this.layout();
   }
   this.onChange();
  });
  wc.on('did-fail-load',(_e,code,description,url,main)=>{if(current()&&main&&code!==-3){tab.loadFailed=true;if(tab.workspace||tab.phoneURL)tab.failedURL=url;this.onChange();this.onError(`网页加载失败（${code}）。请检查网页网络连接后重新加载。`);}});
  const reuseWorkspace=url=>tab.workspace&&(tab.home||tab.gateway)&&!tab.management&&
   !tab.context?.outdated&&this.active===tab.id&&this.onWorkspaceLink?.(url,tab);
  const guardNavigation=(event,url,_inPlace=true,main=true,redirect=false)=>{
   if(!current()||!main)return;
   // Until the first destination commits, getURL() still names the homepage.
   // Its HTTP redirects already belong to the chosen browser; do not hand them
   // off a second time and cancel the navigation currently in flight.
   if(!redirect&&!control&&isNewTabURL(wc.getURL())&&/^https?:\/\//.test(url)&&this.onHomeNavigate){event.preventDefault();void Promise.resolve(this.onHomeNavigate(url,tab)).catch(e=>this.onError(e.message));return;}
   if(!navigable(url)){event.preventDefault();return;}
   if(control&&url!=='about:blank'&&!allowsControlURL(controlURL,url)){event.preventDefault();if(!redirect&&reuseWorkspace(url))return;if(new URL(url).origin===new URL(controlURL).origin){this.onError('此链接不属于当前电脑的连接入口。');return;}const child=this.openConsoleLink(url,tab);if(this.active===tab.id)this.select(child.id);}
  };
  wc.on('will-navigate',(event,url,inPlace,main)=>guardNavigation(event,url,inPlace,main,false));wc.on('will-redirect',(event,url,inPlace,main)=>guardNavigation(event,url,inPlace,main,true));
  const allowsToolWindows=(tab.home||tab.gateway);
  if(allowsToolWindows)wc.on('did-create-window',(child,details)=>{
   const id=toolWindowId(wc.getURL(),details);
   if(!id)return;
   // Each WebContents needs its own installed assets. The opener and the
   // carrier must run the same build, using the selected host's session.
   if(tab.gateway&&tab.workspace&&tab.context?.prepareWorkspace){
    const context=tab.context;
    void context.prepareWorkspace(child.webContents).catch(()=>{
     if(!child.isDestroyed())child.destroy();
     if(current())this.onError('独立窗口加载失败，原页面已保留。');
    });
   }
   guardToolWindow(child,wc,id,details.url,url=>{
    if(!current())return;
    try{
     const website=this.openConsoleLink(url,tab);
     this.select(website.id);this.window.focus();
    }catch(error){this.onError(error.message);}
   });
  });
  wc.setWindowOpenHandler(details=>{
   if(!current()||!navigable(details.url))return {action:'deny'};
   if(!details.postBody&&reuseWorkspace(details.url))return {action:'deny'};
   if(control&&details.url!=='about:blank'&&!allowsControlURL(controlURL,details.url)){if(new URL(details.url).origin!==new URL(controlURL).origin)queueMicrotask(()=>{const child=this.openConsoleLink(details.url,tab);if(this.active===tab.id)this.select(child.id);});else this.onError('此链接不属于当前电脑的连接入口。');return {action:'deny'};}
   if(allowsToolWindows&&toolWindowId(wc.getURL(),details))return {action:'allow',overrideBrowserWindowOptions:{
    title:'云舱工具',frame:true,modal:false,resizable:true,
    webPreferences:{session:ses,preload:'',nodeIntegration:false,nodeIntegrationInSubFrames:false,contextIsolation:true,sandbox:true,webSecurity:true},
   }};
   if(tab.home&&this.homePreload){queueMicrotask(()=>this.select(this.add(details.url,{home:true,context:tab.context}).id));return {action:'deny'};}
   // Preserve Chromium's native opener, POST body and about:blank lifecycle.
   return {action:'allow',overrideBrowserWindowOptions:{webPreferences:websitePreferences(ses)},createWindow:options=>{
    const child=this.add('about:blank',{home:tab.home,gateway:tab.gateway,preferences:options,context:tab.context,deviceId:tab.deviceId,popup:true,officialMail:tab.officialMail});
    observeOpener(child,wc,()=>this.onChange());
    if(tab.loginPending){child.loginPending=true;child.sensitive=true;}this.onWebsitePopup?.(tab,child);setImmediate(()=>{if(current()&&this.items.includes(child)&&this.active===tab.id)this.select(child.id);});return child.view.webContents;
   }};
  });
  tab.closeHandler=event=>{event.preventDefault();if(current())this.close(tab.id);};wc.on('close',tab.closeHandler);
  wc.on('enter-html-full-screen',()=>{this.fullscreen=true;this.layout();});wc.on('leave-html-full-screen',()=>{this.fullscreen=false;this.layout();});
  const loadURL=tab.hostBrowser?(()=>{const target=new URL(tab.hostHome);target.searchParams.set('hostBrowser','1');return target.href;})():initialURL;
  if(!preparedWebsite&&loadURL!=='about:blank')void Promise.resolve(networkReady).then(()=>{
   if(!current())return;
   // The address bar can navigate while the connected session prepares its new tab.
   if(isNewTabURL(loadURL)&&tab.url!==initialURL&&tab.url!=='about:blank')return;
   return wc.loadURL(loadURL);
  },()=>{
   if(!current()||!tab.workspace)return;
   tab.loadFailed=true;tab.failedURL=loadURL;this.onChange();
   this.onError('工作台加载失败，请重新连接。');
  }).catch(()=>{});
  return view;
 }
 openConsoleLink(url,parent){
  const child=this.add(url,{context:this.websiteContextFor?.(parent.deviceId,parent)??parent.context,deviceId:parent.deviceId});
  child.downloadParentId=parent.id;return child;
 }
 downloadStarted(contents,item){
  const tab=this.items.find(candidate=>candidate.view?.webContents===contents);
  if(!tab||tab.loginPending)return false;
  const foreground=this.current()===tab&&!this.hidden,navigation=tab.navigation;
  // An attachment never commits a document. Keep its contents alive until the
  // transfer ends, then retire only the empty child created by a console link.
  // Login pages, ordinary documents and subsequent user navigations stay open.
  if(tab.downloadParentId&&!tab.documentCommitted)item.once('done',()=>{
   if(this.destroying||!this.items.includes(tab)||tab.documentCommitted||tab.navigation!==navigation)return;
   const selected=this.current()===tab,parent=this.items.find(candidate=>candidate.id===tab.downloadParentId);
   this.close(tab.id);
   if(selected&&parent)this.select(parent.id);
  });
  return foreground;
 }
 replaceWebsiteView(tab){
  const view=tab.view;if(!view)return;const wc=view.webContents;tab.view=null;tab.documentTabs=undefined;
  this.window.contentView.removeChildView(view);
  if(wc&&!wc.isDestroyed()){wc.removeListener('close',tab.closeHandler);wc.close({waitForBeforeUnload:false});}
 }
 workspaceRetryURL(tab){
  const entry=new URL(tab.gateway?tab.context.target.url:this.homeURL),url=tab.failedURL||tab.url;
  if(!allowsControlURL(entry,url))return entry.href;
  const target=new URL(url);
  // Only reopen a workbench document. A failed API or form navigation belongs to its caller.
  const root=entry.pathname.replace(/\/$/,'');
  const path=target.pathname.slice(root.length);
  const landing=/^(?:\/?|\/index\.html|\/_developer-preview\/(?:r\/[A-Za-z0-9][A-Za-z0-9._-]{0,95}\/)?(?:index\.html)?)$/.test(path);
  return landing&&target.protocol===entry.protocol?target.href:entry.href;
 }
 retryWorkspace(tab){
  if(!(tab.workspace||tab.phoneURL)||!tab.loadFailed||tab.context?.outdated)return;
  // Chromium treats loadURL of the same fragment as an in-page jump, even on
  // a 503 document. Recreate only the failed view with a fresh GET in its session.
  tab.url=tab.phoneURL??this.workspaceRetryURL(tab);tab.loadFailed=false;tab.failedURL=undefined;
  tab.simpleWorkspace=false;tab.inlineToolbar=false;tab.documentCommitted=false;
  this.replaceWebsiteView(tab);this.materialize(tab);this.layout();this.onChange();
 }
 select(id){const tab=this.items.find(t=>t.id===id);if(!tab)throw Error('标签已关闭');const previous=this.current();this.active=id;this.onSelect(tab,previous);if(tab.context)this.lastContext=tab.context;if((tab.workspace||tab.phoneURL)&&tab.loadFailed)this.retryWorkspace(tab);else this.materialize(tab);this.layout();this.onChange();}
 layout(){for(const tab of this.items)if(tab.view&&tab.id!==this.active&&tab.view.getVisible())tab.view.setVisible(false);const [width,height]=this.window.getContentSize(),top=this.fullscreen?0:(this.showHeader()?48:0)+(this.showAddressBar()?56:0)+(this.showConnectionBar()?44:0)+(this.current()?.loginHandoffBar?44:0);for(const tab of this.items)if(tab.view){
  const active=tab.id===this.active,visible=!this.hidden&&active;
  // Inactive documents keep their viewport; another entrance's toolbar must
  // not trigger their responsive layout or resize handlers.
  const sourceViewport=!active&&tab.nativeSourceId&&tab.nativeViewport;
  if(active||sourceViewport||tab.handoffPrepared){const bounds={x:0,y:top,width:sourceViewport?sourceViewport.width:width,height:sourceViewport?sourceViewport.height:Math.max(0,height-top)},previous=tab.view.getBounds();if(Object.keys(bounds).some(key=>bounds[key]!==previous[key]))tab.view.setBounds(bounds);}
  if(tab.view.getVisible()!==visible)tab.view.setVisible(visible);
 }this.onLayout();}
 current(){return this.items.find(t=>t.id===this.active);}
 navigate(value){const url=websiteURL(value);if(this.homeURL&&url!=='about:blank'&&allowsControlURL(this.homeURL,url)){const home=this.items.find(t=>t.home)??this.add(url,{home:true,context:this.defaultContext});this.select(home.id);void home.view.webContents.loadURL(url).catch(()=>{});return;}let tab=this.current();if(!tab||tab.home||tab.gateway){tab=this.add(url);this.select(tab.id);}else{tab.url=url;void tab.view.webContents.loadURL(url).catch(()=>{});}this.onChange();}
 sensitiveURL(url){try{const u=new URL(url);return u.hostname==='zcode.z.ai'&&u.pathname==='/remote/v4';}catch{return false;}}
 close(id,{released=false,localOnly=false}={}){
  const index=this.items.findIndex(tab=>tab.id===id);
  if(index<0)return;
  const tab=this.items[index];
  if(!this.destroying&&(tab.workspace||this.pinHome&&this.items.find(t=>t.home)===tab))return;
  if(!this.destroying&&tab.hostBrowser&&this.onCloseTab&&!released&&!localOnly){
   if(tab.closing)return;
   tab.closing=true;this.onChange();
   return Promise.resolve().then(()=>this.onCloseTab(tab)).then(()=>{
    tab.closing=false;this.close(id,{released:true});
   },error=>{tab.closing=false;this.onError('网页尚未关闭：'+error.message+'。请重试关闭。');this.onChange();});
  }
  this.items.splice(index,1);
  if(!this.destroying&&!released&&!localOnly)this.onCloseTab?.(tab);
  this.replaceWebsiteView(tab);
  if(this.active===id){
   const foreground=this.items;
   const available=target=>foreground.find(t=>t.id===target&&!t.closing&&!t.context?.outdated);
   const next=available(tab.returnTabId)??available(tab.returnWorkspaceId)
    ??foreground.filter(t=>t.deviceId===tab.deviceId&&t.context===tab.context&&!t.management).at(-1)
    ??foreground[Math.min(index,foreground.length-1)];
   this.active=null;
   if(next&&!this.destroying)this.select(next.id);
  }
  if(!this.destroying)this.onChange();
 }
 async read(id){const tab=this.items.find(t=>t.id===id);if(tab?.loginPending)throw Error('登录正在交接，禁止读取登录页面。');if(tab?.hostBrowser&&this.readHost)return this.readHost(tab);if(!tab?.view||tab.home||tab.gateway||tab.management)throw Error('只能读取已经打开的网站标签');return tab.view.webContents.executeJavaScriptInIsolatedWorld(4321,[{code:READ}]);}
 destroy(){this.destroying=true;for(const tab of [...this.items])this.close(tab.id);this.active=null;}
}
