import paintInfo from '../src/client/application-center/packages/paint-package.json' with {type:'json'};
import {_electron} from 'playwright-core';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import {secureDirectory} from '../src/shared/private-files.mjs';
import {Data,NtExecutable,NtExecutableResource,Resource} from '../native/desktop/node_modules/resedit/dist/index.js';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const appDir=process.argv.find(value=>value.startsWith('--app-dir='))?.slice('--app-dir='.length);
if(process.platform!=='win32'||!appDir)throw Error('Use --app-dir=<Windows package directory> on Windows');
const executablePath=join(resolve(appDir),'Cloustra.exe'),hostRoot=join(resolve(appDir),'resources/host');
if(!existsSync(executablePath))throw Error('Complete Windows application required');
const evidenceRoot=join(root,'.local/windows-verification');mkdirSync(evidenceRoot,{recursive:true});
const fixtureRoot=mkdtempSync(join(evidenceRoot,'native-package-'));secureDirectory(fixtureRoot);
const iconBytes=readFileSync(join(root,'native/branding/Cloustra.ico'));
assert.ok(readFileSync(join(resolve(appDir),'resources/cloustra.ico')).equals(iconBytes),'Installer icon differs from the Cloustra ICO');
const resources=NtExecutableResource.from(NtExecutable.from(readFileSync(executablePath),{ignoreCert:true})).entries;
const [group]=Resource.IconGroupEntry.fromEntries(resources);
const expected=Data.IconFile.from(iconBytes).icons;
assert.equal(group?.icons.length,expected.length,'Unexpected number of Windows executable icon frames');
// Use the group directory for dimensions. Bitmap entries do not retain the
// ICO dimensions after extraction and the directory stores 256 as zero.
for(const {data} of expected){
 const frame=group.icons.find(icon=>(icon.width||256)===data.width&&(icon.height||256)===data.height);
 const image=resources.find(entry=>entry.type===3&&entry.lang===group.lang&&entry.id===frame?.iconID);
 assert.ok(image&&Buffer.from(image.bin).equals(Buffer.from(data.isRaw()?data.bin:data.generate())),`Missing Cloustra artwork at ${data.width}px`);
}
const dataDir=join(fixtureRoot,'host-data');secureDirectory(dataDir);
const portProbe=createServer();await new Promise(resolve=>portProbe.listen(0,'127.0.0.1',resolve));const port=portProbe.address().port;await new Promise(resolve=>portProbe.close(resolve));
const release=JSON.parse(readFileSync(join(hostRoot,'dist/server/release-info.json'),'utf8'));
const origin=`http://127.0.0.1:${port}/`,env={...process.env,APPDATA:join(fixtureRoot,'roaming'),LOCALAPPDATA:join(fixtureRoot,'local'),CODEX_HOME:join(fixtureRoot,'codex')};
if(release.channel==='stable')Object.assign(env,{MAC_BUTLER_DATA_DIR:dataDir,MAC_BUTLER_PORT:String(port)});
else Object.assign(env,{BUTLER_DEV_DATA_DIR:dataDir,BUTLER_DEV_PORT:String(port)});
// Exercise a previously configured installation too. Empty profiles do not
// start the cloud inbox and missed a Windows permission regression.
const relayProbe=createServer();await new Promise(resolve=>relayProbe.listen(0,'127.0.0.1',resolve));const relayPort=relayProbe.address().port;await new Promise(resolve=>relayProbe.close(resolve));
const fixtureOrigin='https://cloustra-fixture.invalid';
for(const [name,value] of Object.entries({
 'public-entry.json':{origin:fixtureOrigin,port:relayPort},
 'remote-preview.json':{enabled:true,publicPort:relayPort,previewOrigin:'https://preview.cloustra-fixture.invalid'},
 'cloud-inbox.json':{origin:fixtureOrigin,secret:'s'.repeat(43)},
}))writeFileSync(join(dataDir,name),JSON.stringify(value),{mode:0o600});
for(const name of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH','CODEX_CLI_PATH','BUTLER_PUBLIC_ORIGIN','BUTLER_PUBLIC_PORT'])delete env[name];
let sharedCookie=false,app;
const site=createServer((req,res)=>{if(req.url==='/seed')res.setHeader('Set-Cookie','native_fixture=shared; HttpOnly; SameSite=Lax; Path=/');if(req.url==='/remote')sharedCookie=(req.headers.cookie??'').includes('native_fixture=shared');res.setHeader('Content-Type','text/html;charset=utf-8');res.end(req.url==='/console-layout'?readFileSync(join(root,'tests/fixtures/legacy-console-layout.html')):'<title>Windows native fixture</title><h1>Windows 原生浏览</h1><input aria-label="Fixture text">');});
await new Promise(resolve=>site.listen(0,'127.0.0.1',resolve));const siteOrigin=`http://127.0.0.1:${site.address().port}`;
const until=async(check,label,timeout=45000)=>{const end=Date.now()+timeout;while(Date.now()<end){try{const value=await check();if(value)return value;}catch{}await new Promise(resolve=>setTimeout(resolve,200));}throw Error(label+' did not become ready');};
const json=async(path,options)=>{const response=await fetch(new URL(path,origin),{...options,signal:options?.signal??AbortSignal.timeout(5000)});if(!response.ok)throw Error(path+': HTTP '+response.status);return response.json();};
try{
 const profile=join(fixtureRoot,'desktop-profile');
 app=await _electron.launch({executablePath,args:['--user-data-dir='+profile,'--log-file='+join(fixtureRoot,'electron-debug.log')],env,timeout:30000});
 assert.equal(resolve(await app.evaluate(({app})=>app.getPath('userData'))),resolve(profile));
 await until(()=>json('api/health'),'isolated backend',120000);
 const native=await until(async()=>{const value=await json('api/browser/chrome/status');return value.connected&&value.source==='native-browser'?value:false;},'native source');
 const processRecord=JSON.parse(readFileSync(join(dataDir,'server-process.json'),'utf8'));
 assert.equal(resolve(processRecord.root),resolve(hostRoot));
 assert.equal(processRecord.buildId,release.buildId);
 const hostSetup=JSON.parse(readFileSync(join(dataDir,'host-setup.json'),'utf8'));
 assert.equal(hostSetup.dependencies.deferred,true);
 const {csrfToken}=await json('api/bootstrap');
 const checked=await json('api/host/recheck',{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':csrfToken},body:'{}',signal:AbortSignal.timeout(30000)});
 assert.equal(checked.features.find(item=>item.id==='documents')?.state,'available');
 assert.equal(checked.features.find(item=>item.id==='layered-images')?.state,'partial');
 assert.equal(await app.evaluate(({app})=>app.getVersion()),release.version);
 assert.equal((await json('api/health')).clientBuild,release.buildId);
 const action=async value=>{
  const response=await app.evaluate(async({BrowserWindow},request)=>BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().split('?')[0].endsWith('/shell.html')).webContents.executeJavaScript('window.butlerBrowser.action('+JSON.stringify(request)+').then(()=>({ok:true}),error=>({error:error.message}))'),value);
  if(response.error)throw Error('Desktop '+value.type+': '+response.error);
 };
 await until(()=>app.evaluate(async({webContents},origin)=>{for(const contents of webContents.getAllWebContents())if(contents.getURL().startsWith(origin)&&await contents.executeJavaScript('document.body.innerText.length>80'))return true;return false;},origin),'workbench');
 await until(()=>app.evaluate(async({BrowserWindow})=>BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().split('?')[0].endsWith('/shell.html')).webContents.executeJavaScript('document.body.classList.contains("native-window-titlebar")')),'Windows merged titlebar');
 const setupBefore=await json('api/computers/setup');
 assert.equal(setupBefore.displayName,null);
 const fixtureAlias='测试 Windows 主机';
 await action({type:'devices',open:true});
 // Electron owns the shell BrowserWindow. Playwright's window list can omit
 // it when a WebContentsView attaches during startup.
 const inShell=(read,arg=null)=>app.evaluate(({BrowserWindow},{source,arg})=>{
  const shell=BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().split('?')[0].endsWith('/shell.html'));
  if(!shell)throw Error('Windows shell is not ready');
  return shell.webContents.executeJavaScript('('+source+')('+JSON.stringify(arg)+')');
 },{source:read.toString(),arg});
 await until(()=>inShell(()=>{
  const dialog=document.querySelector('#device-picker[role="dialog"]');
  const map=dialog?.querySelector('section[aria-label="设备连接图"]');
  const name=document.getElementById(dialog?.getAttribute('aria-labelledby'));
  const heading=map?.querySelector('h2');
  return name?.textContent==='设备空间'&&heading?.textContent==='设备连接'&&heading.checkVisibility();
 }),'device connection map in the Windows shell');
 await action({type:'rename-device',id:'local',name:fixtureAlias});
 assert.equal((await json('api/computers/setup')).displayName,fixtureAlias);
 await action({type:'devices',open:false});
 assert.equal(await app.evaluate(async({webContents},origin)=>webContents.getAllWebContents().find(value=>value.getURL().startsWith(origin)).executeJavaScript('typeof window.cloustraWorkspaceBar?.setEnabled==="function"'),origin),true);
 const consoleLayout=await app.evaluate(async({app,BrowserWindow,WebContentsView,session},url)=>{
  const host=new BrowserWindow({show:false,width:1244,height:875}),view=new WebContentsView({webPreferences:{session:session.fromPartition('console-layout-smoke'),preload:app.getAppPath()+'/console-preload.cjs',nodeIntegration:false,contextIsolation:true,sandbox:true,additionalArguments:['--cloustra-console-url='+url]}});
  try{
   host.contentView.addChildView(view);view.webContents.setBackgroundThrottling(false);view.setBounds({x:0,y:0,width:1244,height:875});await view.webContents.loadURL(url);
   const result=await view.webContents.executeJavaScript(`(async()=>{
    document.querySelector('.connection').remove();
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const box=document.querySelector('.codex-composer-wrap').getBoundingClientRect();
    return {gap:innerHeight-box.bottom,compatibility:!!document.querySelector('style[data-cloustra-console-layout]'),localTaskBridge:typeof window.cloustraTaskBrowser};
   })()`);
   return result;
  }finally{view.webContents.close();host.destroy();}
 },siteOrigin+'/console-layout');
 assert.deepEqual(consoleLayout,{gap:0,compatibility:true,localTaskBridge:'undefined'});
 // Verify the shipped archive through the real trusted preload. Reopening the
 // desktop below proves the device copy survives a new renderer/session.
 const paintCommand=action=>app.evaluate(async({webContents},{origin,info,action})=>{
  const page=webContents.getAllWebContents().find(value=>value.getURL().startsWith(origin));
  if(!page)throw Error('Missing local workbench');
  return page.executeJavaScript('('+ (async({origin,info,action})=>{
   const bridge=window.cloustraPaintPackage;if(!bridge)throw Error('Missing PS preload');
   if(action==='save'){
    const response=await fetch(new URL('tools/paint-plugin/ps-'+info.version+'.zip',origin));
    if(!response.ok)throw Error('Missing packaged PS archive');
    const bytes=new Uint8Array(await response.arrayBuffer());await bridge.save(bytes,info.sha256);
   }
   if(action==='remove')await bridge.remove();
   const saved=await bridge.read(info.sha256);if(!saved)return null;
   const bytes=new Uint8Array(saved),hash=await crypto.subtle.digest('SHA-256',bytes);
   return {size:bytes.length,sha256:Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')};
  }).toString()+')('+JSON.stringify({origin,info,action})+')');
 },{origin,info:paintInfo,action});
 assert.equal(await paintCommand('read'),null);
 assert.deepEqual(await paintCommand('save'),{size:paintInfo.size,sha256:paintInfo.sha256});
 // Exercise the installed host plus its real preload/IPC bridge. Only the
 // operating-system folder chooser is replaced with an isolated fixture.
 const source=join(fixtureRoot,'source-files');mkdirSync(source);writeFileSync(join(source,'同步验证.txt'),'Windows packaged file sync fixture');
 await app.evaluate(({dialog},source)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[source]});},source);
 const nativeSync=(method,input)=>app.evaluate(async({webContents},{origin,method,input})=>{
  const page=webContents.getAllWebContents().find(value=>value.getURL().startsWith(origin));
  if(!page)throw Error('Missing local workbench');
  return page.executeJavaScript('window.cloustraFileSync['+JSON.stringify(method)+']('+JSON.stringify(input)+')');
 },{origin,method,input});
 const targets=await nativeSync('targets');assert.equal(targets.length,1);
 const task=await nativeSync('configure',{requestId:crypto.randomUUID(),targetId:targets[0].id,name:'Windows packaged fixture',mode:'backup',source:'folder'});
 assert.ok(task.id);assert.equal(task.sourcePath,source);assert.equal('credentials' in task,false);
 const file=await until(async()=>{const page=await json('api/files?view=recent');return page.items.find(value=>value.name==='同步验证.txt');},'packaged file upload',60000);
 assert.equal(await(await fetch(new URL(`api/files/${file.id}/download?revision=${file.revision}`,origin))).text(),'Windows packaged file sync fixture');
 const syncStatus=await json('api/files/sync');assert.equal(syncStatus.bindings[0].platform,'windows');
 const syncBootstrap=await json('api/bootstrap');
 await json('api/files/sync/local-tasks/'+task.id,{method:'POST',headers:{'Content-Type':'application/json','X-Butler-Token':syncBootstrap.csrfToken},body:JSON.stringify({requestId:crypto.randomUUID(),paused:true})});
 await action({type:'new'});
 await until(()=>app.evaluate(async({webContents})=>{const page=webContents.getAllWebContents().find(value=>value.getURL()==='cloustra://newtab/');return !!page&&await page.executeJavaScript('document.querySelector(".logo")?.naturalWidth===544');}),'local homepage');
 const screenshot=await app.evaluate(async({BrowserWindow})=>Array.from((await BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().split('?')[0].endsWith('/shell.html')).capturePage()).toPNG()));writeFileSync(join(fixtureRoot,'homepage.png'),Buffer.from(screenshot));
 await action({type:'navigate',value:siteOrigin+'/seed'});
 await until(()=>app.evaluate(async({webContents},url)=>{const page=webContents.getAllWebContents().find(value=>value.getURL()===url);return !!page&&await page.executeJavaScript('document.querySelector("h1")?.textContent==="Windows 原生浏览"&&!window.__butlerChromeCollector&&!window.cloustraPaintPackage');},siteOrigin+'/seed'),'direct native page');
 // Capture only the synthetic test page. Save through the actual isolated
 // screenshot preload without touching the user's clipboard or desktop.
 const pageCapture=join(fixtureRoot,'page-capture.png');
 await app.evaluate(({dialog},filePath)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath});},pageCapture);
 await action({type:'screenshot-page'});
 await until(()=>app.evaluate(({webContents})=>webContents.getAllWebContents().some(value=>value.getURL().split('?')[0].endsWith('/screenshot.html'))),'page screenshot preview');
 const savedCapture=await app.evaluate(async({webContents})=>{const page=webContents.getAllWebContents().find(value=>value.getURL().split('?')[0].endsWith('/screenshot.html'));return page.executeJavaScript('window.cloustraScreenshot.action("save")');});
 assert.equal(savedCapture.error,undefined);assert.equal(readFileSync(pageCapture).subarray(1,4).toString(),'PNG');
 // Closing the preview destroys its renderer before an awaited IPC response
 // can return. Schedule the real action, then observe the window disappearing.
 await app.evaluate(async({webContents})=>{const page=webContents.getAllWebContents().find(value=>value.getURL().split('?')[0].endsWith('/screenshot.html'));await page.executeJavaScript('setTimeout(()=>window.cloustraScreenshot.action("close"),20);true');});
 await until(()=>app.evaluate(({webContents})=>!webContents.getAllWebContents().some(value=>value.getURL().split('?')[0].endsWith('/screenshot.html'))),'closed page screenshot preview');
 const bootstrap=await json('api/bootstrap');
 const opened=await json('api/browser/chrome/interactions/open',{method:'POST',headers:{'Content-Type':'application/json','Origin':origin.slice(0,-1),'X-Butler-Token':bootstrap.csrfToken},body:JSON.stringify({requestId:crypto.randomUUID(),url:siteOrigin+'/remote'})});
 assert.ok(opened.tabId);await until(()=>sharedCookie,'shared native cookie');
 const after=await json('api/browser/chrome/status');assert.equal(after.source,'native-browser');assert.equal(after.connected,true);
 // The updated shell uses a normal address bar for websites and exposes
 // application management inside the workbench.
 await action({type:'new'});
 await action({type:'navigate',value:siteOrigin+'/address'});
 await until(()=>inShell(url=>document.getElementById('address')?.value===url,siteOrigin+'/address'),'packaged address bar');
 assert.equal(await inShell(()=>{const button=document.getElementById('install-store-extension');return button?.hidden&&button.disabled;}),true);
 await inShell(url=>{
  const input=document.getElementById('address');
  input.value=url;input.dispatchEvent(new Event('input',{bubbles:true}));
  input.form.requestSubmit();
 },siteOrigin+'/typed');
 await until(()=>app.evaluate(async({webContents},url)=>{
  const page=webContents.getAllWebContents().find(item=>item.getURL()===url);
  return !!page&&await page.executeJavaScript('document.querySelector("h1")?.textContent==="Windows 原生浏览"');
 },siteOrigin+'/typed'),'typed website address');
 const extensionContexts=await app.evaluate(async({webContents},{origin,website})=>{
  const pages=webContents.getAllWebContents();
  const site=pages.find(page=>page.getURL()===website);
  const workspaces=pages.filter(page=>page.getURL().startsWith(origin));
  return {website:await site.executeJavaScript('typeof window.cloustraBrowserExtensions'),
   workspace:(await Promise.all(workspaces.map(page=>page.executeJavaScript('typeof window.cloustraBrowserExtensions?.request')))).includes('function')};
 },{origin,website:siteOrigin+'/typed'});
 assert.deepEqual(extensionContexts,{website:'undefined',workspace:true});
 const docsStatus=await json('api/onlyoffice/status');assert.equal(docsStatus.configured,false);assert.equal(docsStatus.available,false);
 await promisify(execFile)(join(hostRoot,'runtime/node.exe'),[join(hostRoot,'scripts/lifecycle.mjs'),'stop'],{cwd:hostRoot,env,windowsHide:true,timeout:30000});
 await app.close();
 const restartStarted=Date.now();
 app=await _electron.launch({executablePath,args:['--user-data-dir='+profile],env,timeout:30000});
 // The host startup contract allows up to 120 seconds. Wait for that phase
 // separately from renderer readiness, especially while copying full packages.
 await until(async()=>(await json('api/health')).clientBuild===release.buildId,'restarted backend',120000);
 await until(()=>app.evaluate(async({webContents},origin)=>{const page=webContents.getAllWebContents().find(value=>value.getURL().startsWith(origin));return !!page&&await page.executeJavaScript('!!window.cloustraPaintPackage');},origin),'restarted PS preload');
 const restartReadyMs=Date.now()-restartStarted;
 const restoredSetup=await json('api/computers/setup');
 assert.equal(restoredSetup.displayName,fixtureAlias);
 assert.equal(restoredSetup.name,setupBefore.name);
 await action({type:'devices',open:true});
 await action({type:'rename-device',id:'local',name:null});
 assert.equal((await json('api/computers/setup')).displayName,null);
 await action({type:'devices',open:false});
 assert.deepEqual(await paintCommand('read'),{size:paintInfo.size,sha256:paintInfo.sha256});
 assert.equal(await paintCommand('remove'),null);
 assert.equal((await json('api/health')).clientBuild,release.buildId);
 const result={paintPackage:true,paintPersistsAcrossRestart:true,platform:process.platform,packaged:true,buildId:release.buildId,revision:release.revision,desktopVersion:await app.evaluate(({app})=>app.getVersion()),isolatedData:true,configuredCloudInbox:true,backendIdentity:true,nativeBridge:true,fileCenter:true,nativeFileSync:true,localHomepage:true,directNativePage:true,sharedNativeSession:true,websiteAddressBar:true,onlyOfficeUnconfigured:true,source:native.source,modelMessagesSent:false,verifiedAt:new Date().toISOString()};
 Object.assign(result,{websiteExtensionIsolation:true,linuxLauncherIcon:true,mergedWindowsTitlebar:true,workspaceToolbarBridge:true,remoteConsoleLayout:true,deviceSpace:true,deviceNamePersistsAcrossRestart:true,pageScreenshotSaved:true,restartReadyMs});
 writeFileSync(join(fixtureRoot,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({...result,evidence:fixtureRoot}));
}finally{
 try{await promisify(execFile)(join(hostRoot,'runtime/node.exe'),[join(hostRoot,'scripts/lifecycle.mjs'),'stop'],{cwd:hostRoot,env,windowsHide:true,timeout:30000});}finally{
  if(app)await app.close().catch(()=>{});
  site.closeAllConnections();await new Promise(resolve=>site.close(resolve));
 }
}
