import {app,BrowserWindow,session} from 'electron';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {BrowserTabs,websiteURL} from '../tabs.mjs';
import {DeviceWorkspaces} from '../device-workspaces.mjs';
import {targetPartition} from '../browser-target.mjs';
const config=JSON.parse(readFileSync(process.argv[2],'utf8'));
process.on('uncaughtException',error=>{console.error(error.stack);app.exit(1);});
app.setPath('userData',config.profile);
const timer=setTimeout(()=>app.exit(2),25000);
const until=async check=>{for(let i=0;i<400;i++){if(await check())return;await new Promise(r=>setTimeout(r,20));}throw Error('Native workspace probe timed out');};
let tabs,window;
async function main(){try{
 await app.whenReady();console.log('probe:ready');window=new BrowserWindow({show:false,width:1000,height:740});
 const local={id:'local',local:true,available:true,target:{id:config.origin,url:config.origin+'computers/11111111-1111-4111-8111-111111111111/'}};
 const peer={id:'peer',name:'Other computer',available:true,target:{id:'peer',url:config.origin+'computers/22222222-2222-4222-8222-222222222222/'}};
 const catalog={selectedId:'local',brainId:'local',get:id=>id==='local'?local:id===peer.id?peer:undefined,resolve:id=>id==='local'||id===local.target.id?'local':id,select(id){this.selectedId=this.resolve(id);return this.get(this.selectedId);},snapshot(){return {devices:[local],selectedId:this.selectedId};},save:async()=>{}};
 const localContext={id:'local',mode:'local',session:session.fromPartition('persist:scope-local')};
 const connected={id:targetPartition(local.target),mode:'connected',target:local.target,session:session.fromPartition('persist:scope-connected'),controlSession:session.fromPartition('persist:scope-control')};
 let manager;
 tabs=new BrowserTabs({window,defaultContext:localContext,homeSession:session.fromPartition('persist:scope-home'),homeURL:config.origin,pinHome:true,showConnectionBar:()=>!!manager&&!manager.localWorkspace,websiteContextFor:(id,tab)=>manager.websiteContextFor(id,tab?.context),onSelect:(tab,previous)=>manager?.follow(tab,previous)});
 const phoneDevice={id:'phone-fixture',name:'Android',kind:'phone'};
 const phoneForTab=tab=>tab?.id==='fixture-phone'?phoneDevice:undefined;
 const peerContext={...connected,id:targetPartition(peer.target),target:peer.target,controlSession:session.fromPartition('persist:peer-control')};
 manager=new DeviceWorkspaces({catalog,tabs,home:new URL(config.origin),localContext,getContext:async target=>target===peer.target?peerContext:connected,onChange(){},websiteURL,phoneForTab});
 const ready=async tab=>{await until(()=>!tab.view.webContents.isLoading()&&tab.view.webContents.getURL()===tab.url&&tab.url!=='about:blank');assert.notEqual(tab.loadFailed,true);};
 await manager.select('local',{projects:true});console.log('probe:local-console');const localConsole=tabs.current();
 await manager.browse(config.site+'local',{newTab:true});console.log('probe:local-site');const left=tabs.current();await ready(left);
 await left.view.webContents.executeJavaScript("document.querySelector('input').value='left draft'");
 await manager.select('local',{projects:true,connection:true});console.log('probe:connected-console');const connectedConsole=tabs.current();
 await manager.browse(config.site+'connected',{newTab:true});console.log('probe:connected-site');const right=tabs.current();await ready(right);
 await right.view.webContents.executeJavaScript("document.querySelector('input').value='right draft'");
 assert.notEqual(left.view.webContents.session,right.view.webContents.session);
 // Phone control lives in the connected partition, including when opened from a local page.
 const openPhone=()=>{
  const phone=tabs.add(config.origin,{id:'fixture-phone',context:connected,gateway:true,deviceId:connectedConsole.deviceId});
  tabs.select(phone.id);
  return phone;
 };
 tabs.select(localConsole.id);
 let phone=openPhone();
 tabs.close(phone.id);
 assert.equal(tabs.current(),localConsole);
 tabs.select(right.id);
 phone=openPhone();
 tabs.select(left.id);
 await manager.switchWorkspace('connected');
 assert.equal(tabs.current(),phone);
 tabs.close(phone.id);
 assert.equal(tabs.current(),left);
 assert.equal(await left.view.webContents.executeJavaScript("document.querySelector('input').value"),'left draft');
 const temporary=tabs.add(config.site+'temporary',{deviceId:localConsole.deviceId,context:localContext});
 tabs.select(temporary.id);phone=openPhone();
 tabs.close(temporary.id);tabs.close(phone.id);
 assert.equal(tabs.current(),localConsole);
 await manager.switchWorkspace('local');manager.show(left);manager.display();
 assert.equal(manager.context,localContext);assert(manager.snapshot().visibleTabIds.includes(left.id));assert(!manager.snapshot().visibleTabIds.includes(right.id));
 assert.equal(await left.view.webContents.executeJavaScript("document.querySelector('input').value"),'left draft');
 // An inactive connected console opens a website while the local entrance is selected.
 await connectedConsole.view.webContents.executeJavaScript(`window.open(${JSON.stringify(config.site+'connected-popup')})`);
 await until(()=>tabs.items.some(t=>t.url===config.site+'connected-popup'));const connectedPopup=tabs.items.find(t=>t.url===config.site+'connected-popup');
 assert.equal(connectedPopup.context,connected);assert.equal(connectedPopup.view.webContents.session,connected.session);assert.equal(tabs.current(),left);
 await manager.switchWorkspace('connected');manager.show(right);manager.display();
 await localConsole.view.webContents.executeJavaScript(`window.open(${JSON.stringify(config.site+'local-popup')})`);
 await until(()=>tabs.items.some(t=>t.url===config.site+'local-popup'));const localPopup=tabs.items.find(t=>t.url===config.site+'local-popup');
 assert.equal(localPopup.context,localContext);assert.equal(localPopup.view.webContents.session,localContext.session);assert.equal(tabs.current(),right);
 assert.equal(await right.view.webContents.executeJavaScript("document.querySelector('input').value"),'right draft');
 assert(!manager.snapshot().visibleTabIds.includes(localPopup.id));
 // Returning to an already loaded workbench must keep its document alive and
 // must not hide it behind another bootstrap request, even on a slow network.
 await ready(localConsole);await ready(connectedConsole);
 const toolId='11111111-1111-4111-8111-111111111111',toolName='butler-tool-'+toolId;
 for(const consoleTab of [localConsole,connectedConsole]){
  const opener=consoleTab.view.webContents,sourceURL=opener.getURL();
  const toolURL=new URL(sourceURL);toolURL.search='?butlerToolWindow='+toolId;
  await opener.executeJavaScript(`window.toolReturnCount=0;window.addEventListener('butler-native-tool-window-return', event=>{if(event.detail.id===${JSON.stringify(toolId)})event.detail.safeToClose=++window.toolReturnCount>1;},{signal:(window.toolReturnListener=new AbortController()).signal});true`);
  const before=tabs.items.length;
  await opener.executeJavaScript(`window.open(${JSON.stringify(toolURL.href)},${JSON.stringify(toolName)},'popup,width=700,height=600');true`,true);
  let toolWindow;
  await until(()=>toolWindow=BrowserWindow.getAllWindows().find(candidate=>candidate!==window&&candidate.webContents.getURL()===toolURL.href));
  assert.equal(tabs.items.length,before);
  assert.equal(toolWindow.webContents.session,opener.session);
  assert.equal(toolWindow.getParentWindow(),null);
  assert.equal(toolWindow.isResizable(),true);
  assert.equal(toolWindow.isMovable(),true);
  assert.equal(toolWindow.isModal(),false);
  assert(!toolWindow.webContents.getLastWebPreferences().preload);
  assert.equal(await toolWindow.webContents.executeJavaScript('window.opener.location.href'),sourceURL);
  const link=config.site+'tool-link-'+consoleTab.deviceId;
  await toolWindow.webContents.executeJavaScript(`window.open(${JSON.stringify(link)},'_blank','noopener,noreferrer');true`,true);
  await until(()=>tabs.items.some(tab=>tab.url===link));
  const website=tabs.items.find(tab=>tab.url===link);
  assert.equal(website.context,consoleTab.context);
  assert.equal(toolWindow.webContents.getURL(),toolURL.href);
  tabs.close(website.id);
  toolWindow.close();await until(async()=>await opener.executeJavaScript('window.toolReturnCount')===1);
  assert.equal(toolWindow.isDestroyed(),false);
  toolWindow.close();await until(()=>toolWindow.isDestroyed());
  await opener.executeJavaScript('window.toolReturnListener.abort()');
 }
 const documents=[localConsole,connectedConsole,left,right],identities=new Map(),navigations=[];
 for(const tab of documents){identities.set(tab,await tab.view.webContents.executeJavaScript('performance.timeOrigin'));tab.view.webContents.on('did-start-navigation',(_e,_url,inPlace,main)=>{if(main&&!inPlace)navigations.push(tab.id);});}
 const hidden=[];manager.onChange=()=>hidden.push(tabs.hidden);
 const countProbes=async()=>await(await connected.controlSession.fetch(config.origin+'probe-count')).json(),probes=await countProbes();
 for(let i=0;i<6;i++){await manager.switchWorkspace('local');await manager.switchWorkspace('connected');}
 for(const tab of documents)assert.equal(await tab.view.webContents.executeJavaScript('performance.timeOrigin'),identities.get(tab),'switching must preserve the actual document');
 assert.deepEqual(navigations,[],'switching must not navigate/reload existing documents');
 assert.equal(hidden.includes(true),false,'warm workbench switches must not blank the page while checking readiness');
 assert.equal(await countProbes(),probes,'warm switches must not send repeated bootstrap probes');
 await manager.select('local',{projects:true,connection:true,recheck:true});
 assert.equal(await countProbes(),probes+1,'explicit reconnect must still check the endpoint');
 for(const [project,side,fault] of [[localConsole,'local','http'],[connectedConsole,'connected','network']]){
  await manager.switchWorkspace(side);
  const contents=project.view.webContents,destination=new URL(project.gateway?local.target.url:config.origin);
  destination.search='?workspaceSession=fixture&fault='+fault;destination.hash='room';
  await contents.loadURL(destination.href).catch(()=>{});
  await until(()=>!contents.isLoading());
  assert.equal(project.loadFailed,true,'failed workspace main frame must reach the native shell ('+fault+')');
  assert.equal(manager.snapshot().workspaceStatus,'offline');
  const partition=contents.session;
  if(fault==='network')await connected.controlSession.fetch(config.origin+'restore-network');
  await manager.switchWorkspace(side);
  const reopened=project.view.webContents;
  await until(()=>!reopened.isLoading()&&reopened.getTitle()==='Controlled workbench');
  assert.equal(tabs.current(),project);assert.equal(reopened.session,partition);
  assert.equal(reopened.getURL(),destination.href,'reconnect must restore the original device and deep link');
  assert.notEqual(project.loadFailed,true);
 }
 await manager.switchWorkspace('connected',peer.id);
 const peerProject=tabs.current();
 assert.equal(peerProject.context,peerContext);assert.equal(manager.status,'offline');
 await until(()=>peerProject.loadFailed);
 await peerContext.controlSession.fetch(config.origin+'restore-peer');
 await manager.switchWorkspace('connected',peer.id);
 await until(()=>peerProject.view.webContents.getTitle()==='Controlled workbench');
 assert.equal(manager.status,'ready');assert.equal(tabs.current(),peerProject);
 assert.equal(peerProject.view.webContents.getURL(),peer.target.url);
 await manager.switchWorkspace('connected','local');
 await manager.switchWorkspace('local');manager.show(left);manager.display();const localBounds=left.view.getBounds();
 await manager.switchWorkspace('connected');manager.show(right);manager.display();
 assert.deepEqual(left.view.getBounds(),localBounds,'switching another entrance must not resize the inactive page');
 // Native POST popups keep their source session and opener through Chromium's createWindow path.
 await right.view.webContents.executeJavaScript(`(()=>{const f=document.createElement('form');f.action=${JSON.stringify(config.site+'post-popup')};f.method='POST';f.target='_blank';f.rel='opener';const i=document.createElement('input');i.name='value';i.value='native popup';f.append(i);document.body.append(f);f.submit();})()`);
 await until(()=>tabs.items.some(t=>t.url===config.site+'post-popup'));const post=tabs.items.find(t=>t.url===config.site+'post-popup');await ready(post);
 assert.equal(post.context,connected);assert.equal(post.view.webContents.session,connected.session);
 assert.equal(await post.view.webContents.executeJavaScript('!!window.opener'),true);
 assert.match(await post.view.webContents.executeJavaScript('document.body.textContent'),/value=native\+popup/);
 manager.show(left);manager.display();tabs.close(left.id);assert.equal(tabs.current().context,localContext);
 tabs.select(right.id);assert.equal(manager.workspaceSide,'connected');assert.equal(manager.context,connected);
 const platformAuthenticator=await right.view.webContents.executeJavaScript('PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()');
 // Native contents can finish closing before another tab's load event asks
 // the shell for a snapshot. Retire the source, not just its visible surface.
 const doomed=tabs.add(config.site+'closing',{context:connected});await ready(doomed);
 tabs.onChange=()=>tabs.snapshot();tabs.select(doomed.id);const closingContents=doomed.view.webContents;
 // A native owner can destroy contents without the shell's user-close handler.
 closingContents.removeListener('close',doomed.closeHandler);
 await new Promise(resolve=>{closingContents.once('destroyed',resolve);closingContents.close({waitForBeforeUnload:false});});
 tabs.snapshot();assert.equal(tabs.items.includes(doomed),false,'destroyed native contents must leave the tab list');
 assert(tabs.items.includes(right),'closing a peer must retain the existing tab');
 assert.notEqual(tabs.active,doomed.id);assert.equal(tabs.current().context,connected);
 closingContents.emit('did-stop-loading');tabs.snapshot();tabs.close(doomed.id);
 const swapped=tabs.add(config.site+'swap',{context:connected});await ready(swapped);const retired=swapped.view.webContents;
 tabs.replaceWebsiteView(swapped);swapped.url=config.site+'replacement';tabs.materialize(swapped);await ready(swapped);
 retired.emit('did-stop-loading');assert.equal(swapped.url,config.site+'replacement');assert(tabs.items.includes(swapped));tabs.close(swapped.id);
 console.log(JSON.stringify({result:{separateViews:true,formStateRetained:true,popupsBoundToSource:true,nativePostOpener:true,closeStaysInScope:true,platformAuthenticator}}));
}catch(error){console.error(error.stack);process.exitCode=1;}
finally{clearTimeout(timer);try{tabs?.destroy();window?.destroy();}catch(error){console.error(error.stack);process.exitCode=1;}app.exit(process.exitCode??0);}}
void main();
