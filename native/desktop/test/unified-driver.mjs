import {app,BrowserWindow,Menu} from 'electron';
import {readFileSync,writeFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {createDesktopApp} from '../app.mjs';
import {connectLocal} from '../host.mjs';
let fatal;process.on('uncaughtException',error=>{fatal=error.stack;process.stderr.write('FIXTURE_FATAL '+fatal+'\n');app.exit(1);});
const config=JSON.parse(readFileSync(process.argv[2],'utf8'));if(config.testCertificateSPKI)app.commandLine.appendSwitch('ignore-certificate-errors-spki-list',config.testCertificateSPKI);app.setPath('userData',config.profile);
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
async function main(){
await app.whenReady();
let popup;
if(config.accountProbe)Menu.prototype.popup=function(){popup=this;};
const host=config.remoteOnly?undefined:{homeURL:config.home,start:async()=>{},stop:async()=>{},connect:(s,f)=>connectLocal(config.home,s,f),pairingURL:async()=>null};
const browser=await createDesktopApp({profile:config.profile,homeURL:config.gateway,host,exposeControl:!config.accountProbe,accountOrigin:config.accountOrigin,cloudConnector:config.accountProbe?undefined:config.offlineCarrier?async()=>{throw Error('Fixture carrier unavailable');}:(s,f,target)=>connectLocal(target?.url??config.carrierHome??config.home,s,f)});
send({ready:true});
createInterface({input:process.stdin}).on('line',async line=>{let r;try{
 r=JSON.parse(line);let value;
 if(r.op==='action')value=await browser.window.webContents.executeJavaScript(`window.butlerBrowser.action(${JSON.stringify(r.action)})`);
 else if(r.op==='popup'){
  if(!popup)throw Error('No open native menu');
  value=popup.items.filter(item=>item.label).map(item=>item.label);
  if(r.label){const item=popup.items.find(item=>item.label===r.label);if(!item?.enabled)throw Error('Unavailable menu item');popup=undefined;item.click();}
 }
 else if(r.op==='tabs')value=browser.tabs.snapshot();
 else if(r.op==='content-bounds')value=browser.tabs.current().view.getBounds();
 else if(r.op==='evaluate')value=await (r.tab?browser.tabs.items.find(t=>t.id===r.tab):browser.tabs.current()).view.webContents.executeJavaScript(r.script,true);
 else if(r.op==='evaluate-social'){const view=browser.window.contentView.children.find(v=>v.webContents?.getURL().startsWith(config.accountOrigin+'/social/'));if(!view)throw Error('No social view');value=await view.webContents.executeJavaScript(r.script,true);}
 else if(r.op==='local-has-account-cookie')value=(await browser.tabs.current().view.webContents.session.cookies.get({url:config.accountOrigin,name:'__Host-cloustra-account'})).length>0;
 else if(r.op==='control-fetch'){const response=await browser.tabs.current().view.webContents.session.fetch(r.url);value=response.status;}
 else if(r.op==='select-save'){browser.tabs.current().view.webContents.session.once('will-download',(_event,item)=>item.setSavePath(r.path));value=true;}
 else if(r.op==='set-test-cookie'){await browser.tabs.current().view.webContents.session.cookies.set({url:r.url,name:'fixture-cookie',value:'local-only'});value=true;}
 else if(r.op==='get-test-cookie')value=await browser.tabs.current().view.webContents.session.cookies.get({url:r.url,name:'fixture-cookie'});
 else if(r.op==='host-state'){browser.setHostState(r.value);value=true;}
 else if(r.op==='capture'){if(r.width)browser.window.setSize(r.width,850);await new Promise(resolve=>setTimeout(resolve,150));writeFileSync(r.path,(await browser.window.webContents.capturePage()).toPNG());value=true;}
 else if(r.op==='shell')value=await browser.window.webContents.executeJavaScript(r.script);
 else if(r.op==='read')value=await browser.tabs.read(r.idToRead);
 else if(r.op==='windows')value=BrowserWindow.getAllWindows().length;
 else if(r.op==='deep-link')value=await browser.selectApplication(r.app);
 else if(r.op==='quit'){await browser.close();send({id:r.id,value:true});app.exit(fatal?1:0);return;}
 else throw Error('unsupported');send({id:r.id,value});
 }catch(e){send({id:r?.id,error:e.message});}});

}
void main().catch(e=>{process.stderr.write(e.stack);app.exit(1);});
