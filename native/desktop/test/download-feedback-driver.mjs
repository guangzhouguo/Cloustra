import {app} from 'electron';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createDesktopApp} from '../app.mjs';
import {connectCloud} from '../network/cloud.mjs';
const config=JSON.parse(readFileSync(process.argv[2],'utf8'));app.setPath('userData',config.profile);
app.commandLine.appendSwitch('use-mock-keychain');app.on('window-all-closed',()=>{});
const until=async check=>{for(let i=0;i<500;i++){if(await check())return;await new Promise(r=>setTimeout(r,20));}throw Error('Download feedback fixture timed out');};
async function main(){let browser;try{
 await app.whenReady();browser=await createDesktopApp({profile:config.profile,homeURL:config.home,cloudConnector:(signal,failed)=>connectCloud({url:config.carrier,headers:{}},signal,failed),visible:false,restore:false,exposeControl:false});
 const tabs=browser.tabs,shell=browser.window.webContents,parent=tabs.current(),consolePage=parent.view.webContents;
 await until(()=>consolePage.getTitle()==='Guo console fixture');const baseline=[...tabs.items];const identity=await consolePage.executeJavaScript('performance.timeOrigin');
 await consolePage.executeJavaScript("document.querySelector('#download').click()",true);
 await until(()=>shell.executeJavaScript("document.getElementById('download-list').textContent.includes('/host/Downloads/Cloustra/archive.zip')"));
 assert.equal(await shell.executeJavaScript("document.getElementById('download-panel').hidden"),false,'foreground attachment must show download feedback, not a blank tab');
 assert.deepEqual(tabs.items.map(t=>t.id),baseline.map(t=>t.id),'download-only child must retire after completion');
 assert.equal(tabs.current(),parent);assert.equal(await consolePage.executeJavaScript('performance.timeOrigin'),identity);
 assert.equal(await consolePage.executeJavaScript("document.querySelector('#draft').value"),'keep console');
 await shell.executeJavaScript("document.getElementById('downloads-close').click()");await until(()=>parent.view.getVisible());
 assert.equal(await shell.executeJavaScript("document.getElementById('download-panel').hidden"),true);
 // A real website reached through the console must survive its own download.
 await consolePage.executeJavaScript("window.open('http://download.test/ordinary');true",true);
 await until(()=>tabs.current()!==parent&&tabs.current()?.view?.webContents.getTitle()==='Ordinary website');
 const website=tabs.current(),sitePage=website.view.webContents;
 await sitePage.executeJavaScript("location.href='http://download.test/download'");
 await until(()=>shell.executeJavaScript("[...document.querySelectorAll('#download-list code')].length===2"));
 assert(tabs.items.includes(website),'a committed website must not be closed after download');
 assert.equal(await sitePage.executeJavaScript("document.querySelector('input').value"),'keep website');
 await shell.executeJavaScript("document.getElementById('downloads-close').click()");await until(()=>website.view.getVisible());
 // Downloading from an inactive console must not steal focus from a website.
 await consolePage.executeJavaScript("document.querySelector('#download').click()",true);
 await until(()=>shell.executeJavaScript("[...document.querySelectorAll('#download-list code')].length===3"));
 assert.equal(tabs.current(),website);assert.deepEqual(tabs.items.map(t=>t.id),[...baseline,website].map(t=>t.id));
 assert.equal(await shell.executeJavaScript("document.getElementById('download-panel').hidden"),true);
 // A cancelled source also retires only its empty child and keeps the receipt.
 tabs.select(parent.id);
 browser.websiteSession.once('will-download',(_event,item)=>item.cancel());
 await consolePage.executeJavaScript("document.querySelector('#download').click()",true);
 await until(()=>shell.executeJavaScript("document.getElementById('download-list').textContent.includes('已取消')"));
 assert.equal(tabs.current(),parent);assert.deepEqual(tabs.items.map(t=>t.id),[...baseline,website].map(t=>t.id));
 assert.equal(await shell.executeJavaScript("document.getElementById('download-panel').hidden"),false);
 assert.equal(await consolePage.executeJavaScript('performance.timeOrigin'),identity);
 console.log('download-feedback:passed');
 }catch(error){console.error(error.stack);process.exitCode=1;}finally{await browser?.close();app.exit(process.exitCode??0);}}
void main();
