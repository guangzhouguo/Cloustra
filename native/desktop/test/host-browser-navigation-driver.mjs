import {app,BrowserWindow,session,ipcMain} from 'electron';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {BrowserTabs,websiteURL} from '../tabs.mjs';
import {DeviceWorkspaces} from '../device-workspaces.mjs';
import {HostBrowserController} from '../host-browser.mjs';
import {NEW_TAB_URL} from '../new-tab-url.mjs';
import {targetPartition} from '../browser-target.mjs';
import {installNewTabProtocol} from '../new-tab-protocol.mjs';
const config=JSON.parse(readFileSync(process.argv[2],'utf8'));app.setPath('userData',config.profile);
const until=async check=>{for(let i=0;i<400;i++){if(await check())return;await new Promise(r=>setTimeout(r,20));}throw Error('Host portal probe timed out');};
let tabs,window,host;const timer=setTimeout(()=>app.exit(2),20000);
async function main(){try{
 await app.whenReady();window=new BrowserWindow({show:false,width:1000,height:740});
 const device={id:'remote',available:true,target:{url:config.origin,id:config.origin}},catalog={selectedId:'remote',get:()=>device,resolve:id=>id,select:()=>device,snapshot:()=>({}),save:async()=>{}};
 const context={id:targetPartition(device.target),mode:'connected',target:device.target,session:session.fromPartition('website'),controlSession:session.fromPartition('control')};let manager;
 installNewTabProtocol(context.session);
 let closeError='';tabs=new BrowserTabs({window,hostBrowserPreload:fileURLToPath(new URL('../host-browser-preload.cjs',import.meta.url)),onCloseTab:tab=>tab.hostBrowser?host.closeTab(tab):undefined,onError:error=>closeError=error,onSelect:t=>manager.follow(t)});host=new HostBrowserController({tabs});host.register(ipcMain);
 manager=new DeviceWorkspaces({catalog,tabs,getContext:async()=>context,websiteURL,onChange(){},openWebsite:(url,options)=>host.open(url,options)});
 await manager.select('remote',{projects:true,connection:true});const consoleTab=tabs.current();await until(()=>consoleTab.view.webContents.getTitle()==='Project console');
 const attach=window.contentView.addChildView.bind(window.contentView);let attachedVisible=false;
 window.contentView.addChildView=view=>{attachedVisible ||= view.getVisible();return attach(view);};
 await manager.browse(NEW_TAB_URL,{newTab:true});const tab=tabs.current();
 assert.equal(attachedVisible,false,'A new page must be hidden before it enters the native view tree');
 assert.equal(tab.hostBrowser,false,'An ordinary connected page must use a native website view');
 const view=tab.view,wc=view.webContents;await until(()=>wc.getURL()===NEW_TAB_URL&&!wc.isLoading());
 assert.equal(await wc.executeJavaScript('typeof window.cloustraHostBrowser'),'undefined');
 let destroyed=false,navigations=0;wc.on('destroyed',()=>destroyed=true);wc.on('did-start-navigation',(_e,_url,inPlace,main)=>{if(main&&!inPlace)navigations++;});
 for(const url of [config.origin+'site-one',config.origin+'site-two']){
  await manager.browse(url);await until(()=>wc.getURL()===url&&!wc.isLoading());
  assert.equal(tab.view,view);assert.equal(tabs.current(),tab);assert.equal(consoleTab.view.getVisible(),false);assert.equal(view.getVisible(),true);
 }
 assert.equal(destroyed,false);assert.equal(navigations,2,'Search must navigate the existing native view without an intermediate console');
 const ordinary=host.open(config.origin+'direct',{context,deviceId:'remote',newTab:true});tabs.close(ordinary.id);assert(!tabs.items.includes(ordinary),'Closing a native website must complete immediately');
 const direct=tabs.add(config.origin+'direct',{context,deviceId:'remote',hostBrowser:true,hostHome:config.origin,hostSession:context.controlSession,hostRequestId:'legacy-fixture'});tabs.select(direct.id);await until(()=>direct.hostState?.url===config.origin+'direct');
 const closing=tabs.close(direct.id);assert.equal(direct.closing,true);assert(tabs.items.includes(direct));await closing;
 assert.match(closeError,/offline/);assert(tabs.items.includes(direct),'A failed host close must keep a retryable native tab');assert.equal(direct.closing,false);
 await tabs.close(direct.id);assert.equal(tabs.items.includes(direct),false);
 const invalid=host.open(config.origin+'invalid',{context,deviceId:'remote',newTab:true});context.outdated=true;tabs.close(invalid.id,{localOnly:true});assert.equal(tabs.items.includes(invalid),false,'Account/device invalidation must synchronously remove the local portal without waiting for revoked remote access');
 console.log('native-view-retained');
}catch(error){console.error(error.stack);process.exitCode=1;}finally{clearTimeout(timer);host?.close();tabs?.destroy();window?.destroy();app.exit(process.exitCode??0);}}
void main();
