import {app,dialog,session,shell} from 'electron';
import {macFileAccess} from './mac-file-access.mjs';
import {createRequire} from 'node:module';
import {join,dirname,isAbsolute,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {existsSync,readFileSync,lstatSync,realpathSync} from 'node:fs';
import {createDesktopApp} from './app.mjs';
import {recoverPendingUpdate} from './updates/manager.mjs';
import {createDesktopUpdates} from './updates/notifications.mjs';
import {createHost,desktopQuitHandler,openNativeDesktopPresence,resolveHostRuntime,parseDeepLink,startBrowserWithHost,refreshDesktopHost,showUpdateResult} from './host.mjs';
import {applicationDirectory} from './updates/layout.mjs';
import {desktopInstallation,linuxAboutPanelOptions} from './installation.mjs';
import {windowsProduct} from './windows-product.mjs';
const hostConfig=join(process.resourcesPath,'cloustra-host.json');
const devRoot=!app.isPackaged?process.argv.find(value=>value.startsWith('--cloustra-host-root='))?.slice('--cloustra-host-root='.length):undefined;
const devNode=!app.isPackaged?process.argv.find(value=>value.startsWith('--cloustra-host-node='))?.slice('--cloustra-host-node='.length):undefined;
const bundledHost=existsSync(hostConfig)?JSON.parse(readFileSync(hostConfig,'utf8')):undefined;
const unified=!!bundledHost||!!(devRoot&&devNode);
const desktopChannel=bundledHost?.channel??'development';
const windowsDesktop=windowsProduct(desktopChannel);
const stableInstallerHost=unified&&app.isPackaged&&desktopChannel==='stable';
const stableMac=stableInstallerHost&&process.platform==='darwin';
const accountConfig=join(process.resourcesPath,'cloustra-account.json');
const accountOrigin=existsSync(accountConfig)?JSON.parse(readFileSync(accountConfig,'utf8')).origin:undefined;
// A missing installer resource must never open the development profile.
if(process.platform==='darwin'&&app.isPackaged){
 const installed=JSON.parse(readFileSync(join(app.getAppPath(),'package.json'),'utf8')).cloustraChannel==='stable';
 if(installed!==stableMac||installed&&(bundledHost.layout!=='macos-resources-v1'||!accountOrigin?.startsWith('https://')||new URL(accountOrigin).origin!==accountOrigin)){
  throw Error('安装包不完整，请重新安装云舱。 Reinstall Cloustra to restore missing application files.');
 }
}
app.setName(stableInstallerHost?'Cloustra':unified?windowsDesktop.title:'Cloustra Browser Dev');
if(process.platform==='linux'){
 const id=stableInstallerHost?'cloustra':'cloustra-development';
 app.setDesktopName(id+'.desktop');app.commandLine.appendSwitch('class',id);
}
const runtimeVersion=globalThis[Symbol.for('cloustra.runtime')]?.metadata?.version;
if(runtimeVersion)app.setAboutPanelOptions({applicationVersion:runtimeVersion,version:''});
const smokePath=!stableMac&&process.argv.find(value=>value.startsWith('--cloustra-update-smoke='))?.slice('--cloustra-update-smoke='.length);
const requestedProfile=process.platform==='win32'||!app.isPackaged?app.commandLine.getSwitchValue('user-data-dir'):undefined;
if(requestedProfile&&!isAbsolute(requestedProfile))throw Error('Browser profile must be an absolute path');
const profile=smokePath?join(dirname(smokePath),'smoke-profile'):requestedProfile||join(app.getPath('appData'),process.platform==='win32'||stableInstallerHost?windowsDesktop.name:'Butler Browser Dev');app.setPath('userData',profile);
if(process.platform==='win32')app.setAppUserModelId(windowsDesktop.appUserModelId);
let browser,pending,updates,pendingPackage;
const unavailableUpdate=()=>dialog.showMessageBox(browser?.language==='en'
 ?{type:'info',title:'Updates not configured',message:'This local development build cannot install update packages. To enable updates, rebuild it with the maintainer’s update verification key.'}
 :{type:'info',title:'更新尚未配置',message:'此本机开发安装暂不接收安装包更新。取得维护者的更新验签公钥后，可重新构建并启用更新。'});
app.on('open-file',(event,path)=>{event.preventDefault();if(stableInstallerHost||!path.endsWith('.cloustra-update'))return;if(browser){if(updates)void updates.install(browser.window,path);else void unavailableUpdate();}else pendingPackage=path;});
function receive(value){const id=parseDeepLink(value,desktopChannel);if(!id)return;pending=id;if(browser){browser.selectApplication(id);pending=undefined;browser.window.show();browser.window.focus();}}
app.on('open-url',(event,url)=>{event.preventDefault();receive(url);});
// Linux protocol handlers supply the initial deep link through argv.
for(const value of process.argv)receive(value);
if(!app.requestSingleInstanceLock())app.quit();
else{
 let closing=false,host,presence,macUpdater;
 app.on('second-instance',(_event,argv)=>{
  for(const value of argv)receive(value);
  browser?.window.show();browser?.window.focus();
  if(process.platform==='linux'&&browser&&host&&!closing)void refreshDesktopHost(host,browser);
 });
 if(!smokePath){
  app.on('window-all-closed',()=>app.quit());
  const quit=desktopQuitHandler(async()=>{
   closing=true;
   try{await (await presence)?.();}finally{await browser?.close();}
  },()=>app.exit());
  app.on('before-quit',event=>{
   if(macUpdater&&!macUpdater.canQuit()){event.preventDefault();return;}
   return quit(event);
  });
 }
 void app.whenReady().then(async()=>{
  let config=devRoot&&devNode?{root:resolve(devRoot),node:resolve(devNode)}:bundledHost;
  if(stableMac){
   const root=join(process.resourcesPath,'app');
   config={root,node:join(root,'runtime/bin/node'),channel:desktopChannel};
  }
  if(config?.layout==='windows-resources-v1')config={root:join(process.resourcesPath,'host'),node:join(process.resourcesPath,'host/runtime/node.exe'),channel:desktopChannel};
  if(process.platform==='win32'&&config){const {secureDirectory}=await import(pathToFileURL(join(config.root,'src/shared/private-files.mjs')).href);secureDirectory(profile);}
  host=config?createHost(process.platform==='darwin'&&!stableMac?config:await resolveHostRuntime(config),{resolveProxy:url=>session.defaultSession.resolveProxy(url)}):undefined;
  let windowsValidation,windowsUpdates;
  if(host&&process.platform==='win32'){
   windowsUpdates=await import('./windows-update/controller.mjs');
   windowsValidation=await windowsUpdates.recoverWindowsUpdate({app,host,validationToken:app.commandLine.getSwitchValue('cloustra-windows-update-validation')});
   if(windowsValidation===false)return;
   updates=windowsUpdates.createWindowsUpdateActions({app,host,dialog,getBrowser:()=>browser});
  }
  if(stableMac){
   macUpdater=createRequire(import.meta.url)(join(process.resourcesPath,'cloustra-sparkle.node'));
   const {promise:recovered,resolve:resolveRecovery}=Promise.withResolvers();
   if(!macUpdater.initialize(host.root,host.dataDir,resolveRecovery))throw Error('无法初始化更新服务。 Cloustra could not start the updater.');
   // The previous installer owns the service until it commits or restores it.
   if(macUpdater.isRecovering())await recovered;
   updates={check:()=>macUpdater.check()};
  }else if(host&&stableInstallerHost){
   const {stableInstaller}=await import('./updates/stable-installer.mjs');
   const linux=!windowsUpdates?await import('./updates/stable-linux.mjs'):undefined;
   if(linux)await linux.recoverLinuxOnline(host);
   const install=windowsUpdates?(await import('./windows-update/online.mjs')).installWindowsOnline:linux.installLinuxOnline;
   updates=stableInstaller({app,host,dialog,shell,getBrowser:()=>browser,windows:windowsUpdates,prepared:updates,install});
  }
  const installation=host&&!stableInstallerHost&&process.platform!=='win32'&&!devRoot?desktopInstallation(process.resourcesPath):undefined;
  function localizeAbout(language,title){
   macUpdater?.setLanguage(language);
   // Only the display name changes. Keep Electron's profile and application ID intact.
   const name=stableInstallerHost?(language==='en'?'Cloustra':'云舱'):language==='en'?title:app.getName();
   if(process.platform==='linux'&&installation){
    app.setAboutPanelOptions(linuxAboutPanelOptions(process.resourcesPath,{
     name,language,version:app.getVersion(),localInstall:installation.localInstall,
    }));
   }else app.setAboutPanelOptions({applicationName:name,applicationVersion:runtimeVersion||app.getVersion(),version:''});
  }
  if(smokePath){
   const file=lstatSync(smokePath),directory=lstatSync(dirname(smokePath));
   if(!host||!isAbsolute(smokePath)||!file.isFile()||file.isSymbolicLink()||file.uid!==process.getuid()||file.mode&0o077||!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==process.getuid()||directory.mode&0o077)throw Error('Invalid update smoke configuration');
   const config=JSON.parse(readFileSync(smokePath,'utf8'));
   if(realpathSync(config.appPath)!==realpathSync(applicationDirectory(process.resourcesPath))||config.root!==host.root)throw Error('Update smoke identity mismatch');
   // Validation has no Agent client. Avoid a Unix socket under the transaction
   // directory, whose path can exceed macOS's 104-byte socket address limit.
   browser=await createDesktopApp({profile,host,accountOrigin,restore:false,visible:false,exposeControl:false});
   if(!await browser.window.webContents.executeJavaScript('window.butlerBrowser.action({type:"state"})'))throw Error('Updated application shell did not initialize');
   await browser.close();app.exit(0);return;
  }
  const transactionRoot=installation?join(app.getPath('appData'),'Cloustra Updates'):null;
  if((transactionRoot||stableMac)&&process.platform==='darwin'){presence=openNativeDesktopPresence(profile);await presence;}
  if(transactionRoot){
   await recoverPendingUpdate(transactionRoot,host.node);
   const runtime=globalThis[Symbol.for('cloustra.runtime')];
   if(installation.updatesEnabled){
    const manager=await import(process.platform==='linux'?'./updates/linux-manager.mjs':'./updates/manager.mjs');
    const options={language:()=>browser?.language,host,root:host.root,node:host.node,appPath:applicationDirectory(process.resourcesPath),runtime,transactionRoot,dialog,quit:()=>app.quit()};
    let installed=runtime?.metadata;
    if(process.platform==='linux'){
     try{
      const info=JSON.parse(readFileSync(join(process.resourcesPath,'cloustra-runtime.json'),'utf8'));
      if(info.version===app.getVersion())installed=info;
     }catch{/* Keep manual package selection on older installations. */}
    }
    updates=app.isPackaged&&host.channel==='development'&&installed
     ?createDesktopUpdates({...options,profile,installed,blocked:()=>browser.updateBlocked()},manager):manager.createUpdateActions(options);
   }
  }
  const normalLaunch=!pending&&!pendingPackage;
  const fileAccess=(installation||stableMac)&&process.platform==='darwin'?macFileAccess({
   platform:process.platform,packaged:app.isPackaged,profile,appPath:applicationDirectory(process.resourcesPath),
   interactive:normalLaunch&&!app.isHidden()&&!app.getLoginItemSettings().wasOpenedAtLogin,
   systemVersion:process.getSystemVersion(),language:app.getLocale().startsWith('zh')?'zh-CN':'en',
   showDialog:(parent,options)=>dialog.showMessageBox(parent,options),openExternal:url=>shell.openExternal(url),
   showMessage:text=>browser?.showMessage(text),
  }):undefined;
  // The fixed shell can predate its active signed runtime. Unpackaged Electron reports its own version.
  const desktopVersion=runtimeVersion||(app.isPackaged?app.getVersion():undefined);
  async function retryHost(error){
   const zh=app.getLocale().startsWith('zh');
   const {response}=await dialog.showMessageBox({
    type:'error',message:zh?'无法启动云舱后台':'Cloustra could not start its local service',detail:zh?error.message:
     /后台仍是旧版本/.test(error.message)?'Stop the previous service and retry to use this version.':'Check the application installation and make sure port 4317 is available.',
    buttons:zh?['重试','停止原后台并重试','退出']:['Retry','Stop the previous service and retry','Quit'],
    defaultId:0,cancelId:2,
   });
   return ['retry','restart','quit'][response];
  }
  browser=await startBrowserWithHost(host,()=>createDesktopApp({profile,host,updates,desktopVersion,accountOrigin,visible:!windowsValidation,localizeAbout,fileAccess,openFeatureStatus:normalLaunch&&!fileAccess?.offer}),retryHost);
  if(!browser){app.quit();return;}
  macUpdater?.hostReady();
  if(pending){browser.selectApplication(pending);pending=undefined;}
  else if(!pendingPackage&&fileAccess)void fileAccess.present(browser.window).catch(()=>{});
  if(windowsValidation)void windowsUpdates.showValidatedWindow({app,browser,config:windowsValidation}).catch(error=>{console.error(error.message);app.quit();});
  if(transactionRoot)void showUpdateResult(transactionRoot,browser.showMessage);
  browser.window.on('closed',()=>app.quit());if(pendingPackage){if(updates)void updates.install(browser.window,pendingPackage);else void unavailableUpdate();pendingPackage=undefined;}
 }).catch(error=>{if(smokePath){console.error(error.message);app.exit(1);return;}dialog.showErrorBox(browser?.language==='en'?'Cloustra couldn’t start':'云舱无法启动',error.message);app.exit(1);});
}
