import {app,BrowserWindow,session} from 'electron';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {BrowserTabs} from '../tabs.mjs';
import {bindExtensionPopup} from '../extensions/popup.mjs';
import {BrowserExtensionManager} from '../extensions/manager.mjs';
import {extensionFixture} from './extensions-fixture.mjs';
const profile=process.argv[2];app.setPath('userData',join(profile,'electron'));app.on('window-all-closed',()=>{});
// Drive actual renderer-initiated navigation in an extension window. Calling
// loadURL() directly would bypass Electron's will-navigate event.
async function verifyPopupNavigation({parent,websiteSession,websiteURL,popupURL}){
 const websiteContext={id:'fixture',mode:'local',session:websiteSession};
 const tabs=new BrowserTabs({window:parent,defaultContext:websiteContext});
 const popup=new BrowserWindow({show:false,parent,webPreferences:{session:websiteSession,nodeIntegration:false,contextIsolation:true,sandbox:true}});
 const requests=[];
 try{
  bindExtensionPopup(popup.webContents,popupURL,href=>{
   requests.push(href);
   const tab=tabs.add(href,{context:websiteContext});
   tabs.select(tab.id);
  });
  await popup.loadURL(popupURL);
  assert.equal(await popup.webContents.executeJavaScript('document.querySelector("h1").textContent'),'Extension fixture popup');
  const windowCount=BrowserWindow.getAllWindows().length;
  const click=id=>popup.webContents.executeJavaScript(`document.getElementById(${JSON.stringify(id)}).click()`,true);
  await click('blocked');
  for(const link of ['new-tab','same-window']){
   const destination=new URL(link,websiteURL).href;
   await click(link);
   let opened;
   for(let attempt=0;attempt<80;attempt++){
    opened=tabs.items.find(tab=>tab.view.webContents.getURL()===destination&&!tab.view.webContents.isLoading());
    if(opened)break;
    await new Promise(done=>setTimeout(done,25));
   }
   assert.ok(opened,`Extension link ${link} did not reach a website tab`);
   assert.equal(opened.view.webContents.session,websiteSession);
   assert.notEqual(opened.view.webContents,popup.webContents);
   assert.equal(await opened.view.webContents.executeJavaScript('document.title'),'Extension test');
   assert.equal(popup.webContents.getURL(),popupURL,'The extension popup must retain its own document');
  }
  assert.deepEqual(requests,['new-tab','same-window'].map(link=>new URL(link,websiteURL).href));
  assert.equal(tabs.items.length,2);
  assert.equal(BrowserWindow.getAllWindows().length,windowCount,'Links must not create unmanaged popup windows');
 }finally{
  popup.destroy();tabs.destroy();
 }
}
async function main(){await app.whenReady();
const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<!doctype html><title>Extension test</title><h1>Isolated website</h1>');});
await new Promise(done=>server.listen(0,'127.0.0.1',done));const url='http://127.0.0.1:'+server.address().port+'/';
let page,control;
try{
 const fixture=extensionFixture({websiteURL:url}),ses=session.fromPartition('persist:extension-website'),controlSes=session.fromPartition('persist:extension-workbench');
 const options=ses=>({show:false,webPreferences:{session:ses,nodeIntegration:false,contextIsolation:true,sandbox:true}});
 page=new BrowserWindow(options(ses));control=new BrowserWindow(options(controlSes));
 const manager=new BrowserExtensionManager({profile,confirm:async()=>true,download:async()=>fixture.bytes});
 const installed=await manager.run(ses,{action:'install',id:fixture.id});if(!installed.items[0].active)throw Error('Extension was not loaded');
 await page.loadURL(url);await control.loadURL(url);
 const poll=async()=>{for(let n=0;n<40;n++){if(await page.webContents.executeJavaScript("document.documentElement.dataset.extensionFixture==='loaded'"))return;await new Promise(done=>setTimeout(done,50));}throw Error('Content script did not run');};await poll();
 if(await control.webContents.executeJavaScript("!!document.documentElement.dataset.extensionFixture"))throw Error('Control session was modified');
 const popupURL=await manager.page(ses,fixture.id,'popup');
 await verifyPopupNavigation({parent:page,websiteSession:ses,websiteURL:url,popupURL});
 await manager.run(ses,{action:'enable',id:fixture.id,enabled:false});await page.loadURL(url);if(await page.webContents.executeJavaScript("!!document.documentElement.dataset.extensionFixture"))throw Error('Disabled script still ran');
 await manager.run(ses,{action:'enable',id:fixture.id,enabled:true});ses.extensions.removeExtension(fixture.id);
 const restored=new BrowserExtensionManager({profile,confirm:async()=>true});await restored.run(ses,{action:'list'});await page.loadURL(url);await poll();
 await restored.run(ses,{action:'uninstall',id:fixture.id});await page.loadURL(url);if(await page.webContents.executeJavaScript("!!document.documentElement.dataset.extensionFixture"))throw Error('Uninstalled script still ran');
 console.log(JSON.stringify({browserExtensionChecksPassed:true,contentScript:true,controlIsolated:true,popup:true,popupWebsiteLinks:true,disable:true,restore:true,uninstall:true}));
}catch(error){console.error(error);process.exitCode=1;}
finally{page?.destroy();control?.destroy();server.closeAllConnections();await new Promise(done=>server.close(done));app.exit(process.exitCode??0);}

}
void main().catch(error=>{console.error(error);app.exit(1);});
