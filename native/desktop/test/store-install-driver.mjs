import {app,dialog} from 'electron';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {createDesktopApp} from '../app.mjs';
import {extensionFixture} from './extensions-fixture.mjs';
app.setPath('userData',join(process.argv[2],'electron'));app.on('window-all-closed',()=>{});
async function main(){
 const fixture=extensionFixture(),url='https://chromewebstore.google.com/detail/fixture/'+fixture.id,otherURL='https://chromewebstore.google.com/detail/other/'+'b'.repeat(32);
 const server=createServer((_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Isolated fixture</title><h1>Fixture website</h1>');});
 server.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+server.address().port+'/';
 const originalDialog=dialog.showMessageBox;let browser,confirm=false,downloads=0,permissions=[],release,slow=false;
 const until=async(check,label)=>{for(let n=0;n<200;n++){if(await check())return;await new Promise(done=>setTimeout(done,30));}throw Error('Timeout: '+label);};
 const timer=setTimeout(()=>app.exit(2),25000);
 try{
  await app.whenReady();browser=await createDesktopApp({profile:process.argv[2],host:{homeURL:origin,start:async()=>{},stop:async()=>{}},visible:false,restore:false,exposeControl:false});
  dialog.showMessageBox=async(_parent,options)=>{permissions.push(options.detail);return {response:confirm?1:0};};
  await browser.websiteSession.protocol.handle('https',async request=>{
   if(new URL(request.url).hostname==='clients2.google.com'){downloads++;assert.equal(request.headers.get('cookie'),null,'public package download omits website cookies');if(slow)await new Promise(done=>release=done);return new Response(fixture.bytes);}
   return new Response('<!doctype html><title>Store detail fixture</title><h1>Store fixture</h1>',{headers:{'Content-Type':'text/html'}});
  });
  await browser.websiteSession.cookies.set({url:'https://clients2.google.com/',name:'fixture_login',value:'must-not-send',secure:true});
  const shell=code=>browser.window.webContents.executeJavaScript(code),button=()=>shell('({hidden:document.getElementById("install-store-extension").hidden,disabled:document.getElementById("install-store-extension").disabled,text:document.getElementById("install-store-extension").textContent,message:document.getElementById("message").textContent})');
  const tab=browser.tabs.add('https://chromewebstore.google.com/category/extensions');browser.tabs.select(tab.id);const wc=tab.view.webContents;await until(()=>wc.getURL()==='https://chromewebstore.google.com/category/extensions'&&!wc.isLoadingMainFrame(),'store category');await until(async()=>(await button()).hidden,'category has no install button');
  await wc.loadURL(url);await until(async()=>!(await button()).hidden,'detail offers install');
  assert.deepEqual(await wc.executeJavaScript('[typeof butlerBrowser,typeof cloustraBrowserExtensions,typeof require]'),['undefined','undefined','undefined']);
  await shell('document.getElementById("install-store-extension").click();true');await until(async()=>(await button()).message.includes('已取消'),'cancelled installation');assert.equal(browser.websiteSession.extensions.getExtension(fixture.id),null);
  confirm=true;slow=true;await shell('document.getElementById("install-store-extension").click();document.getElementById("install-store-extension").click();true');await until(()=>!!release,'download began');assert.equal((await button()).text,'正在安装…');release();slow=false;
  await until(async()=>(await button()).text==='已安装','extension installed');assert.equal((await button()).disabled,true);assert.equal(downloads,2);assert.equal(permissions.length,2);assert.ok(permissions[1].includes('可选权限'));assert.ok(permissions[1].includes(fixture.id));assert.ok(browser.websiteSession.extensions.getExtension(fixture.id));
  const owner=browser.tabs.items.find(t=>t.home);await owner.view.webContents.executeJavaScript(`window.cloustraBrowserExtensions.request({action:'enable',id:'${fixture.id}',enabled:false})`);await until(async()=>(await button()).text==='启用扩展','disabled extension offers enable');
  await shell('document.getElementById("install-store-extension").click();true');await until(async()=>(await button()).text==='已安装','re-enabled without download');assert.equal(downloads,2);
  slow=true;release=null;await wc.loadURL(otherURL);await until(async()=>(await button()).text==='安装到云舱','other extension offers install');await shell('document.getElementById("install-store-extension").click();true');await until(()=>!!release,'late download began');await wc.loadURL(url);release();slow=false;
  await until(async()=>(await button()).text==='已安装','navigation keeps correct extension state');await new Promise(done=>setTimeout(done,100));assert.equal(permissions.length,2,'navigating away stops before confirmation');
  await wc.loadURL(origin+'website');await until(async()=>(await button()).hidden,'ordinary site has no install button');await until(()=>wc.executeJavaScript("document.documentElement.dataset.extensionFixture==='loaded'"),'actual installed content script runs');
  assert.equal(await browser.homeSession.extensions.getExtension(fixture.id),null);console.log(JSON.stringify({storeInstallChecksPassed:true,shellClick:true,cancel:true,signedInstall:true,enable:true,navigationFenced:true,webpageUnprivileged:true,controlIsolated:true}));
 }catch(error){console.error(error.stack);process.exitCode=1;}
 finally{clearTimeout(timer);dialog.showMessageBox=originalDialog;await browser?.close();server.closeAllConnections();await new Promise(done=>server.close(done));app.exit(process.exitCode??0);}
}
void main().catch(error=>{console.error(error.stack);app.exit(1);});
