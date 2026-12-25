import {app,BrowserWindow,session} from 'electron';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {BrowserTabs} from '../tabs.mjs';
import {HostBrowserController} from '../host-browser.mjs';
import {createRemoteContext} from '../browser-context.mjs';
import {startHostSessionSync} from '../session-sync/transport.mjs';
import {CookieAuthority} from '../session-sync/authority.mjs';
import {CookieReplica} from '../session-sync/replica.mjs';
import {cookieKey,reconcileCookie} from '../session-sync/cookies.mjs';
const config=JSON.parse(readFileSync(process.argv[2],'utf8'));app.setPath('userData',config.profile);
// Disposable synthetic identities must not read the login desktop's keychain.
app.commandLine.appendSwitch('use-mock-keychain');
app.on('window-all-closed',()=>{});
const until=async check=>{for(let i=0;i<500;i++){if(await check())return;await new Promise(r=>setTimeout(r,20));}throw Error('Native session fixture timed out');};
let context,source,window,tabs;
async function main(){try{
 await app.whenReady();console.log('fixture:ready');const host=session.fromPartition('persist:fixture-host'),local=session.fromPartition('persist:fixture-local');
 // Chromium permits these scopes to coexist when both writes originate in a
 // secure context. A Cookie without Secure is not necessarily from HTTP.
 const policySource=session.fromPartition('fixture-cookie-policy-source').cookies,policyCopy=session.fromPartition('fixture-cookie-policy-copy').cookies;
 await policySource.set({url:'https://cookie.example/',name:'same',value:'secure-host',secure:true,path:'/'});
 await policySource.set({url:'https://cookie.example/',name:'same',value:'domain',domain:'.cookie.example',secure:false,path:'/'});
 const policyAuthority=new CookieAuthority({cookies:policySource});await policyAuthority.start();const policyReplica=new CookieReplica({cookies:policyCopy,request:()=>policyAuthority.snapshot()});
 try{await policyReplica.start();const copied=await policyCopy.get({});assert.equal(copied.length,2);assert.equal(copied.find(c=>!c.hostOnly).secure,false);
  const domain=copied.find(c=>!c.hostOnly);await reconcileCookie(policyCopy,cookieKey(domain),null);const retained=await policyCopy.get({});assert.equal(retained.length,1);assert.equal(retained[0].value,'secure-host');
 }finally{policyReplica.close();policyAuthority.close();}
 console.log('fixture:cookie-policy:passed');
 const cookie={url:'http://native.test/',name:'sid',value:'host-A',httpOnly:true,sameSite:'strict',path:'/'};await host.cookies.set(cookie);await local.cookies.set({...cookie,value:'local-B'});console.log('fixture:seeded');
 source=await startHostSessionSync({cookies:host.cookies,configPath:config.configPath});console.log('fixture:source');
 context=await createRemoteContext({target:{id:config.home,url:config.home,name:'Fixture host',accountId:'fixture-account'},profile:config.profile,account:{id:'fixture-account',token:'x'.repeat(43)}});
 console.log('fixture:context');window=new BrowserWindow({show:false,width:1000,height:700});const localContext={id:'local',mode:'local',session:local};tabs=new BrowserTabs({window,defaultContext:localContext,showConnectionBar:()=>true,onError:message=>console.error(message)});
 const localTab=tabs.add('about:blank',{context:localContext,deviceId:'local'});tabs.select(localTab.id);await localTab.view.webContents.loadURL('about:blank');await localTab.view.webContents.executeJavaScript("document.body.innerHTML='<input id=local>';document.querySelector('input').value='keep my draft'");
 const controller=new HostBrowserController({tabs}),tab=controller.open('http://native.test/stream',{context,deviceId:'remote',newTab:true});
 assert.equal(!!tab.hostBrowser,false,'connected websites must use a native website view');
 await until(()=>tab.view.webContents.executeJavaScript("!!document.querySelector('#identity')").catch(()=>false));
 assert.equal(await tab.view.webContents.executeJavaScript("document.querySelector('#identity').textContent"),'sid=host-A','first request must use host identity');
 await until(()=>!tab.view.webContents.isLoading());await tab.view.webContents.executeJavaScript("document.querySelector('#draft').value='remote draft'");
 for(let i=0;i<20;i++){tabs.select(localTab.id);assert.equal(await localTab.view.webContents.executeJavaScript("document.querySelector('#local').value"),'keep my draft');tabs.select(tab.id);assert.equal(await tab.view.webContents.executeJavaScript("document.querySelector('#draft').value"),'remote draft');}
 assert.equal((await local.cookies.get({name:'sid'}))[0].value,'local-B');
 await tab.view.webContents.executeJavaScript("document.querySelector('#next').click()",true);await until(()=>tab.view.webContents.getURL().endsWith('/next')&&!tab.view.webContents.isLoading());
 assert.equal(tab.view.webContents.navigationHistory.canGoBack(),true);tab.view.webContents.navigationHistory.goBack();await until(()=>tab.view.webContents.getURL().endsWith('/stream')&&!tab.view.webContents.isLoading());
 await tab.view.webContents.executeJavaScript("(()=>{const f=document.createElement('form');f.action='/post';f.method='POST';f.target='_blank';f.rel='opener';f.innerHTML='<input name=value value=native>';document.body.append(f);f.submit()})()");
 await until(()=>tabs.items.some(t=>t.url==='http://native.test/post'&&!t.view.webContents.isLoading()));const popup=tabs.items.find(t=>t.url==='http://native.test/post');assert.equal(popup.context,context);assert.equal(await popup.view.webContents.executeJavaScript('!!window.opener'),true);assert.match(await popup.view.webContents.executeJavaScript("document.querySelector('#body').textContent"),/value=native/);
 tabs.close(popup.id);assert.equal(tabs.items.includes(popup),false,'close must not wait for host DOM release');
 await context.session.cookies.set({...cookie,value:'remote-renewal'});await until(async()=>(await host.cookies.get({name:'sid'}))[0]?.value==='remote-renewal');
 await fetch(config.home+'fixture/revoke');await until(async()=>(await context.session.cookies.get({name:'sid'})).length===0);
 assert.equal((await host.cookies.get({name:'sid'}))[0].value,'remote-renewal','revoking a replica must not clear host identity');
 await tab.view.webContents.loadURL('http://native.test/anonymous');assert.equal(await tab.view.webContents.executeJavaScript("document.querySelector('#identity').textContent"),'none','login sync unavailable must not block the independently authorized website carrier');
 await fetch(config.home+'fixture/grant');context.reconnect();await context.prepareWebsite();assert.equal((await context.session.cookies.get({name:'sid'}))[0].value,'remote-renewal','reconnect must get a fresh authoritative snapshot');
 await host.cookies.set({...cookie,value:'',expirationDate:1});await until(async()=>(await context.session.cookies.get({name:'sid'})).length===0);assert.equal((await local.cookies.get({name:'sid'}))[0].value,'local-B');
 console.log('native-session-render:passed');
}catch(error){console.error(error.stack);process.exitCode=1;}finally{tabs?.destroy();window?.destroy();await context?.close();await source?.close();app.exit(process.exitCode??0);}}
// Electron emits ready after evaluating the entry module; do not top-level await it.
void main();
