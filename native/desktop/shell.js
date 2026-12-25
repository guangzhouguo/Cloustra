let storeExtension;
const $=id=>document.getElementById(id),send=(type,extra={})=>window.butlerBrowser.action({type,...extra});let active,addressDirty=false;
const renderDirectory=window.createPageDirectoryView(send);
const picker=window.createDevicePicker(send),accountPicker=window.createAccountPicker(send),workspaceSwitcher=window.createWorkspaceSwitcher(send);
for(const id of ['workspace-devices','workspace-search','workspace-more','devices-town','devices-workspace'])$(id).addEventListener('click',()=>send(id));
$('workspace-retry').addEventListener('click',()=>send($('workspace-retry').dataset.command));
$('workspace-tools').addEventListener('click',()=>send('toggle-workspace-tools'));
for(const id of ['collapse-tools','login-complete','login-detach','login-cancel','social','resume-conference','home','return-workspace','new','back','forward','reload','copy-read','screenshot','pages','downloads','retry-host'])$(id).addEventListener('click',()=>send(id));
$('console-mode').addEventListener('change',()=>send('console-route',{value:$('console-mode').value}));
$('browser-mode').addEventListener('change',()=>send('route',{value:$('browser-mode').value}));
$('remote-entry').addEventListener('submit',event=>{event.preventDefault();send('configure-target',{value:$('remote-url').value.trim()});});
$('route').addEventListener('click',()=>send('reconnect'));
$('page-refresh').addEventListener('click',()=>send('page-refresh'));
$('page-dismiss').addEventListener('click',()=>send('page-dismiss'));
$('downloads-close').addEventListener('click',()=>send('downloads'));
window.addEventListener('online',()=>send('reconnect',{automatic:true}));
$('address').addEventListener('input',()=>{addressDirty=true;});
$('install-store-extension').addEventListener('click',()=>{if(storeExtension)send('install-store-extension',{tabId:storeExtension.tabId,url:storeExtension.url});});
$('web-passwords').addEventListener('click',()=>window.butlerBrowser.openWebsitePasswords());
$('navigation').addEventListener('submit',event=>{event.preventDefault();addressDirty=false;send('navigate',{value:$('address').value});});
window.butlerBrowser.onAddress(()=>{$('address').focus();$('address').select();});
window.butlerBrowser.onDownloadProgress?.(rows=>{
 const progress=$('console-download-progress');
 progress.hidden=rows.length===0;
 if(progress.hidden){progress.textContent='';progress.removeAttribute('title');}
 else{
  const describe=(action,percent)=>percent===null?(document.documentElement.lang==='en'?action+'ing':`正在${action}`):`${action} ${percent}%`;
  const uploads=rows.filter(row=>row.kind==='upload'),downloads=rows.filter(row=>row.kind!=='upload');
  const labels=[[uploads,shellText('上传')],[downloads,shellText('下载')]].filter(([items])=>items.length)
   .map(([items,action])=>items.length>1?(document.documentElement.lang==='en'?`${action} ${items.length} items`:`${action} ${items.length} 项`):describe(action,items[0].percent));
  const label=labels.join(' · ');
  if(progress.textContent!==label)progress.textContent=label;
  progress.title=rows.map(({name,percent,kind})=>`${name} · ${kind==='upload'?describe(shellText('上传'),percent):percent===null?shellText('正在下载'):percent+'%'}`).join('\n');
 }
});
let lastShellState,aliasStamp;
function syncDeviceAliases(value){
 const stamp=JSON.stringify(value);
 if(aliasStamp===stamp)return;
 aliasStamp=stamp;
 void send('device-aliases',value);
}
function renderShell(raw){
 window.setShellLanguage(raw.language);
 $('collapse-tools').hidden=!raw.collapseTools;
 lastShellState=raw;const state=window.deviceDisplayNames.decorate(raw,syncDeviceAliases);
 const root=document.documentElement;
 if(state.appearance?.design==='classic'&&state.appearance.scenery){
  root.dataset.interfaceTheme='classic';root.dataset.theme=state.appearance.color;
  root.dataset.townScenery=state.appearance.scenery;
 }else{
  delete root.dataset.townScenery;
  if(state.appearance?.design==='navigator'){
   root.dataset.interfaceTheme='navigator';root.dataset.theme=state.appearance.color;
  }else{
   delete root.dataset.interfaceTheme;delete root.dataset.theme;
  }
 }
 $('social').setAttribute('aria-pressed',String(!!state.socialOpen));
 const conferenceOpen=state.socialOpen&&(state.conferenceOpen??state.socialURL?.includes('/social/conferences'));
 const closeMessages=state.socialOpen&&!conferenceOpen;
 $('resume-conference').hidden=!state.conferenceActive||conferenceOpen||state.devicesOpen||!!state.pageDirectory?.open;
 $('social').textContent=closeMessages?shellText('返回工作区'):shellText('消息');
 $('social').setAttribute('aria-label',closeMessages?shellText('返回工作区'):shellText('消息与好友'));
 $('social').title=closeMessages?shellText('关闭消息并返回原工作区'):shellText('打开账号消息与好友');
 picker.render(state,raw);accountPicker.render(state);workspaceSwitcher.render(state);$('home').hidden=!!state.unified;$('home').textContent=state.unified?shellText('项目 · ')+(state.hasLocalHost?(state.devices.find(d=>d.local)?.name||shellText('本机')):(state.selectedDevice?.id===state.brainId?state.brainLabel:state.selectedDevice?.name||shellText('设备'))):shellText('◎ 云舱');$('home').title=state.hostState||shellText('打开云舱工作台');
 if(!state.account?.profile&&state.account?.gatewayWarning){
  const notice=$('account-connection-status');
  notice.hidden=false;notice.textContent=shellText(state.account.gatewayWarning);
 }
 const title=state.unified?(state.developmentAllowed===true?shellText('云舱 Cloustra·开发版'):shellText('云舱')):shellText('云舱浏览器 · Cloustra');
 if(document.title!==title)document.title=title;
 if($('welcome-title').textContent!==title)$('welcome-title').textContent=title;
 $('remote-entry').hidden=!state.needsTarget||!!state.account?.profile;$('retry-host').hidden=!state.unified||!state.hostState||/已就绪|正在准备/.test(state.hostState);$('retry-host').title=shellText(state.hostState||'');
 const current=state.tabs.find(tab=>tab.active);
 $('pages').disabled=state.needsTarget||!!state.switching;
 $('screenshot').disabled=!state.screenshotAvailable||!state.systemScreenshot;
 $('screenshot').title=!state.systemScreenshot?shellText('系统截图已更新，请重新打开云舱后使用。'):state.screenshotShortcutRegistered===false?shellText('截取当前屏幕，拖动调整截图范围；全局快捷键暂不可用，可点击此按钮截图。'):shellText('截取当前屏幕，拖动调整截图范围（全局快捷键 Ctrl / ⌘ + Alt + A）');
 const directory=state.pageDirectory;$('page-panel').hidden=!directory?.open||!!state.devicesOpen;
 renderDirectory(directory);
 $('login-list').replaceChildren();
 for(const item of directory?.requests??[]){const row=document.createElement('article'),label=document.createElement('div'),title=document.createElement('strong'),note=document.createElement('small'),button=document.createElement('button');title.textContent=shellText('GitHub 登录 · ')+(item.hostName||shellText('主机日常账号'));note.textContent=shellText(item.error||'')||(item.state==='lost'?shellText('原页面已结束'):item.state==='claimed'&&!item.mine?shellText('另一设备正在处理'):shellText('等待你完成登录并交还'));label.append(title,note);button.textContent=item.mine?shellText('继续登录'):shellText('接手登录');button.disabled=['opening','lost','verifying'].includes(item.state)||item.state==='claimed'&&!item.mine;button.onclick=()=>send('login-open',{id:item.id});row.append(label,button);$('login-list').append(row);}
 const login=state.loginHandoff;$('login-bar').hidden=!login;$('login-status').textContent=login?(shellText(login.error||'')||(login.busy?shellText('正在核对主机登录…'):login.state==='done'?shellText('主机已确认 GitHub 登录，已交还'):login.state==='cancelled'?shellText('登录交接已取消'):shellText('请在当前 GitHub 网页完成登录，再点击完成'))):'';
 for(const id of ['login-complete','login-detach','login-cancel']){$(id).hidden=!!login&&['done','cancelled'].includes(login.state);$(id).disabled=!!login?.busy;}
 $('tabs').replaceChildren();
 const visibleTab=tab=>state.visibleTabIds?state.visibleTabIds.includes(tab.id):tab.deviceId===state.selectedDevice?.id&&(!state.browserContextId||tab.context?.id===state.browserContextId);
 window.renderDocumentTabs(state,$('tabs'),send,visibleTab);
 for(const tab of state.tabs.filter(t=>!t.handoffPrepared&&!t.workspace&&(!state.unified||(t.management?state.managementOpen:visibleTab(t))))){
  const wrapper=document.createElement('div'),select=document.createElement('button');
  wrapper.className='tab work-web-tab'+(tab.active?' active':'');
  if(tab.active)select.setAttribute('aria-current','page');
  if(tab.management)wrapper.dataset.managementTab='true';
  if(tab.phoneName){
   select.textContent=tab.phoneName+shellText(' · 手机对话');select.title=select.textContent;
  }else{
   select.textContent=tab.management?shellText('本机管理'):tab.home?shellText('云舱'):tab.gateway?shellText('连接网页版'):(tab.handoffRecovery?shellText('待确认 · '):'')+(tab.context?.mode==='connected'?'↗ ':'')+(tab.closing?shellText('正在关闭…'):tab.loading?shellText('加载中…'):tab.title);
   select.title=tab.title+(tab.context?.mode==='connected'?shellText(' · 连接到 ')+tab.context.target.name:shellText(' · 本机浏览器'));
  }
  select.addEventListener('click',()=>send('select',{id:tab.id}));wrapper.append(select);
  if((!state.unified||!tab.home||tab.id!==state.tabs.find(t=>t.home)?.id)){
   const close=document.createElement('button');close.textContent='×';close.ariaLabel=shellText('关闭标签');close.disabled=!!tab.closing;
   close.addEventListener('click',()=>tab.management?send('local-management'):send('close',{id:tab.id}));wrapper.append(close);
  }
  $('tabs').append(wrapper);
 }
 if(!addressDirty||document.activeElement!==$('address')||active!==current?.id){addressDirty=false;$('address').value=(current?.url==='about:blank'||current?.url==='cloustra://newtab/')?'':current?.url||'';}
 const key=$('web-passwords'),passwords=state.websitePasswords;
 key.hidden=!passwords?.available;
 key.title=passwords?.pending?shellText('重新打开保存密码提示'):passwords?.multiple?shellText('选择要填入的账号'):shellText('网页密码');
 key.setAttribute('aria-label',key.title);
 key.classList.toggle('has-passwords',!!(passwords?.pending||passwords?.multiple));
 active=current?.id;$('back').disabled=!!state.socialOpen||!current?.canGoBack;$('forward').disabled=!!state.socialOpen||!current?.canGoForward;$('copy-read').disabled=!!state.socialOpen||!!(current?.home||current?.gateway||current?.management||current?.loginPending);
 storeExtension=state.storeExtension?.tabId===current?.id?state.storeExtension:null;
 $('install-store-extension').hidden=!storeExtension;
 $('install-store-extension').disabled=!storeExtension||storeExtension.busy||storeExtension.mode==='installed';
 $('install-store-extension').textContent=storeExtension?.busy?shellText('正在安装…'):storeExtension?.mode==='installed'?shellText('已安装'):storeExtension?.mode==='enable'?shellText('启用扩展'):storeExtension?.mode==='retry'?shellText('重试启用'):shellText('安装到云舱');
 $('install-store-extension').title=shellText(storeExtension?.message||'')||shellText('安装当前商店扩展到此客户端的网页会话');
 $('route').textContent=shellText(state.state||'');$('route').title=shellText(state.state||'');$('message').textContent=shellText(storeExtension?.message||state.message||'');
 $('downloads').setAttribute('aria-expanded',String(state.downloadsOpen));$('download-panel').hidden=!state.downloadsOpen||!!state.devicesOpen;$('download-list').replaceChildren();
 if(!state.downloads.length)$('download-list').textContent=shellText('还没有下载记录。每笔下载会显示实际保存位置。');
 for(const item of [...state.downloads].reverse()){
  const row=document.createElement('article'),name=document.createElement('strong'),status=document.createElement('p');name.textContent=item.name;status.textContent=window.downloadStatus(item);row.append(name,status);
  if(item.savedPath){const path=document.createElement('code');path.textContent=item.savedPath;row.append(path);}
  if(item.retryable){const retry=document.createElement('button');retry.textContent=shellText('继续保存到 ')+(item.target?.name||shellText('原主机'));retry.onclick=()=>send('download-retry',{id:item.id});row.append(retry);}
  $('download-list').append(row);
 }
 const simple=state.simpleWorkspace===true;
 document.body.classList.toggle('unified-desktop',!!state.unified);
 document.body.classList.toggle('native-window-titlebar',state.windowTitlebar===true);
 document.querySelector('body>header').hidden=state.inlineToolbar===true;
 $('simple-workspace-bar').hidden=!simple;document.body.classList.toggle('simple-workspace-active',simple);
 const localSide=state.workspaceSide==='local'||!state.workspaceSide&&state.localWorkspace;
 const device=localSide?state.devices?.find(item=>item.local):state.selectedDevice??state.connectionDevice;
 const phoneDevice=!localSide&&device?.kind==='phone';
 const kind=localSide?shellText('本机'):phoneDevice?shellText('手机'):device&&device.id===state.brainId?shellText('主机'):shellText('连接设备');
 const deviceButton=$('workspace-devices');
 deviceButton.hidden=!state.unified&&!simple;
 deviceButton.dataset.kind=phoneDevice?'phone':'computer';
 $('workspace-device-name').textContent=device?kind+' · '+device.name:localSide?shellText('本机'):shellText('选择设备');
 const hostProblem=localSide&&!$('retry-host').hidden,routeProblem=state.workspaceDocumentFailed||!!state.selectedDevice&&!phoneDevice&&['offline','login','pairing'].includes(state.workspaceStatus);
 $('workspace-retry').hidden=!hostProblem&&!routeProblem;$('workspace-retry').dataset.command=hostProblem?'retry-host':'reconnect';
 const showConnections=state.routesVisible===true;
 $('navigation').hidden=state.addressVisible===false;
 const phone=state.selectedDevice?.kind==='phone';
 const deviceNavigation=!!(state.devicesOpen||state.socialOpen)&&!!state.deviceNavigationReady;
 const accountNavigation=deviceNavigation&&state.socialOpen&&!state.devicesOpen;
 const webNavigation=state.unified&&!phone&&!state.devicesOpen&&!state.socialOpen&&
  (directory?.open||state.canReturnToWorkspace||(current&&!current.workspace&&!current.management));
 document.body.classList.toggle('workspace-navigation',deviceNavigation);
 const back=$('return-workspace');
 const directoryOverSession=directory?.open&&state.workspaceActive;
 back.hidden=!!state.devicesOpen||
  (state.socialOpen?!accountNavigation&&!conferenceOpen:!state.canReturnToWorkspace&&!directoryOverSession);
 const returnLabel=accountNavigation
  ?(conferenceOpen?shellText('返回会话'):!current?.workspace?shellText('返回网页'):/[?&]workspaceSession=/.test(current.url)?shellText('返回会话'):shellText('返回工作区'))
  :shellText('‹ 返回会话');
 if(back.textContent!==returnLabel){
  back.textContent=returnLabel;
  back.setAttribute('aria-label',accountNavigation?returnLabel:shellText('返回会话'));
 }
 back.title=conferenceOpen&&state.conferenceActive?shellText('返回会话，保持会议连接'):accountNavigation?returnLabel:shellText('返回打开网页前的会话');
 $('devices-town').hidden=!deviceNavigation;
 $('devices-workspace').hidden=!deviceNavigation&&!(webNavigation&&state.deviceNavigationReady);
 $('social').hidden=deviceNavigation||webNavigation;
 $('new').hidden=phone;$('pages').hidden=phone||deviceNavigation;
 $('workspace-tools').hidden=phone||deviceNavigation||webNavigation||(!state.workspaceActive&&!state.selectedDevice);
 $('workspace-tools').setAttribute('aria-expanded',String(!!state.expandedTools));
 $('workspace-tools').textContent=!state.expandedTools&&!$('retry-host').hidden?shellText('后台需处理'):shellText('工具');
 $('connection-bar').hidden=!showConnections;document.documentElement.style.setProperty('--content-top',((state.inlineToolbar?0:48)+($('navigation').hidden?0:56)+(showConnections?44:0))+'px');
 for(const id of ['console-mode','browser-mode'])$(id).disabled=!!state.switching||!state.selectedDevice;
 $('console-mode').value=state.consoleRoute||'cloud';$('browser-mode').value=state.browserRoute||state.route;
 $('console-state').textContent=shellText(state.consoleState||'')||shellText('等待控制台连接');$('console-state').title=shellText(state.consoleState||'');
 $('home').style.background=current?.workspace&&(state.localWorkspace||!state.hasLocalHost)?'var(--shell-home-selected, #edf0ff)':'';
}
window.butlerBrowser.onState(renderShell);
window.addEventListener('device-display-names-changed',()=>{if(lastShellState)renderShell(lastShellState);});
send('state');
