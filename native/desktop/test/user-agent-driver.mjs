// Test-only: exercise the real desktop initialization with a localized app name.
import {app} from 'electron';
import {readFileSync} from 'node:fs';
import {createDesktopApp} from '../app.mjs';
const config=JSON.parse(readFileSync(process.argv[2],'utf8'));
app.setName('云舱 Cloustra·开发版');app.setPath('userData',config.profile);
const timer=setTimeout(()=>app.exit(2),20000);
async function main(){let browser;try{
 await app.whenReady();browser=await createDesktopApp({profile:config.profile,host:{homeURL:config.origin,start:async()=>{},stop:async()=>{}},restore:false,visible:false,exposeControl:false});
 const tab=browser.tabs.add('about:blank');browser.tabs.select(tab.id);const wc=tab.view.webContents;wc.setBackgroundThrottling(false);
 await wc.loadURL(config.origin+'login');
 const result=await wc.executeJavaScript(`(async()=>{const r=await fetch('/qr');let polling=false;if(r.ok)polling=await new Promise(resolve=>{window.qrResult=()=>resolve(true);const s=document.createElement('script');s.src='/poll';s.onerror=()=>resolve(false);document.head.append(s)});return {qrStatus:r.status,polling,ua:navigator.userAgent}})()`);
 console.log(JSON.stringify({result:{...result,displayName:app.getName(),chrome:process.versions.chrome,electron:process.versions.electron}}));
}catch(error){console.error(error.stack);process.exitCode=1;}finally{clearTimeout(timer);await browser?.close();app.exit(process.exitCode??0);}}
void main();
