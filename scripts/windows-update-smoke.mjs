import {_electron} from 'playwright-core';
import {mkdtempSync,cpSync,mkdirSync,readFileSync,writeFileSync,symlinkSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import {signWindowsPackage} from './windows-update-package.mjs';
import {prepareWindowsUpdate,installedProcesses} from '../native/desktop/windows-update/transaction.mjs';
import {secureDirectory,updateDirectory,inside,sha} from '../native/desktop/windows-update/files.mjs';
import {pathToFileURL} from 'node:url';

const source=process.argv.find(value=>value.startsWith('--app-dir='))?.slice(10);
if(process.platform!=='win32'||!source)throw Error('Expected --app-dir=<built Windows package>');
const repository=resolve('.');
const reuse=process.argv.find(value=>value.startsWith('--reuse='))?.slice(8);
const directory=reuse?resolve(reuse):mkdtempSync(join(repository,'.local/windows-verification/update-package-'));
if(!inside(join(repository,'.local/windows-verification'),directory)||!directory.split(/[\\/]/).at(-1).startsWith('update-package-'))throw Error('Isolated smoke directory required');
secureDirectory(directory);
const install=join(directory,'Cloustra Development'),target=join(directory,'next-package'),dataDir=join(directory,'host-data'),profile=join(directory,'profile');
for(const path of [dataDir,profile])secureDirectory(path);
const migratedUpdates=process.argv.includes('--migrated-updates');
if(migratedUpdates){
 const logical=join(directory,'host-data Updates'),target=join(directory,'migrated-update-records');
 if(!existsSync(logical)){secureDirectory(target);symlinkSync(target,logical,'junction');}
 assert.equal(updateDirectory(dataDir),target);
}
if(reuse){
 if(installedProcesses(install).length)throw Error('Isolated application is still running');
 for(const path of ['Cloustra.exe','resources/app.asar','resources/host/dist/server/release-info.json'])assert.equal(sha(readFileSync(join(install,path))),sha(readFileSync(join(source,path))));
 console.log('Reusing the stopped isolated application and test package.');
}else{console.log('Copying isolated applications.');cpSync(source,install,{recursive:true});cpSync(source,target,{recursive:true});}
const oldRelease=JSON.parse(readFileSync(join(install,'resources/host/dist/server/release-info.json'),'utf8'));
const buildId='development-'+new Date().toISOString().replace(/[-:.TZ]/g,'')+'-c0decafe';
const next={...oldRelease,buildId};
for(const path of ['dist/server/release-info.json','dist/client/release-info.json'])writeFileSync(join(target,'resources/host',path),JSON.stringify(next));
const buildInfo=JSON.parse(readFileSync(join(source,'resources/host/dist/client/build-info.json'),'utf8'));
writeFileSync(join(target,'resources/host/dist/client/build-info.json'),JSON.stringify({...buildInfo,buildId}));
const {readBuildInfo}=await import(pathToFileURL(join(target,'resources/host/dist/server/server/developer-versions.js')).href);
assert.equal(readBuildInfo(join(target,'resources/host/dist/client'))?.buildId,buildId);
writeFileSync(join(target,'resources/host/installation.json'),JSON.stringify({format:1,application:'mac-butler',channel:'development',buildId}));
const build=JSON.parse(readFileSync(join(target,'windows-build.json'),'utf8'));build.release=next;writeFileSync(join(target,'windows-build.json'),JSON.stringify(build));
const {extractFile}=await import('../native/desktop/node_modules/@electron/asar/lib/asar.js');
const version=JSON.parse(extractFile(join(target,'resources/app.asar'),'package.json').toString()).version;
const manifestPath=await signWindowsPackage(repository,target,next,version);
const portProbe=createServer();await new Promise(done=>portProbe.listen(0,'127.0.0.1',done));const port=portProbe.address().port;await new Promise(done=>portProbe.close(done));
const origin='http://127.0.0.1:'+port+'/';
Object.assign(process.env,{APPDATA:join(directory,'roaming'),LOCALAPPDATA:join(directory,'local'),CODEX_HOME:join(directory,'codex'),BUTLER_DEV_DATA_DIR:dataDir,BUTLER_DEV_PORT:String(port)});
const env={...process.env};for(const name of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH'])delete env[name];
const until=async(check,label,timeout=180000)=>{const end=Date.now()+timeout;while(Date.now()<end){try{const result=await check();if(result)return result;}catch{}await delay(300);}throw Error(label+' timed out');};
const health=async()=>{const response=await fetch(new URL('api/health',origin),{signal:AbortSignal.timeout(2000)});return response.json();};
let app;
try{
 app=await _electron.launch({executablePath:join(install,'Cloustra.exe'),args:['--user-data-dir='+profile],env,timeout:30000});
 await until(async()=>(await health()).clientBuild===oldRelease.buildId,'initial host');
 console.log('Preparing signed update for the running isolated app.');
 const config=await prepareWindowsUpdate({packageDirectory:target,manifestPath,install,dataDir,profile,origin,workerPath:join(repository,'native/desktop/generated/windows-update-worker.mjs')});
 // Confirm through the actual installed menu entry. The OS dialog choice is
 // replaced only in this isolated test application.
 await app.evaluate(({dialog})=>{dialog.showMessageBox=async(_window,options)=>{if(options.type==='error')throw Error(options.message);return {response:0};};});
 await until(()=>app.evaluate(({Menu})=>Menu.getApplicationMenu().getMenuItemById('cloustra-update')?.enabled),'update menu');
 await app.evaluate(({Menu,BrowserWindow})=>{Menu.getApplicationMenu().getMenuItemById('cloustra-update').click(null,BrowserWindow.getAllWindows()[0]);});
 console.log('Waiting for external worker and app restart.');
 const result=await until(()=>{try{const value=JSON.parse(readFileSync(join(updateDirectory(dataDir),'last-result.json'),'utf8'));return value.id===config.id?value:null;}catch{return null;}},'update transaction',240000);
 assert.equal(result.phase,'committed',JSON.stringify(result));
 await until(async()=>(await health()).clientBuild===buildId,'updated backend');
 await until(async()=>{const native=await (await fetch(new URL('api/browser/chrome/status',origin))).json();return native.connected&&native.source==='native-browser';},'restarted native browser');
 const installed=JSON.parse(readFileSync(join(install,'resources/host/dist/server/release-info.json'),'utf8'));
 assert.equal(installed.buildId,buildId);assert.equal(JSON.parse(readFileSync(join(config.backup,'resources/host/dist/server/release-info.json'),'utf8')).buildId,oldRelease.buildId);
 const evidence={passed:true,desktopVersion:version,sourceBuild:oldRelease.buildId,installedBuild:buildId,realMenu:true,externalWorker:true,automaticExit:true,automaticRestart:true,backup:true,nativeBridge:true,migratedUpdates,isolatedData:true,modelMessagesSent:false,checkedAt:new Date().toISOString()};
 writeFileSync(join(directory,'result.json'),JSON.stringify(evidence,null,2));console.log(JSON.stringify({...evidence,evidence:directory}));
}finally{
 // A preparation failure can leave the original host alive. Stop that owned
 // child before waiting for Playwright to close its Electron process.
 if(app?.process().exitCode===null){
  await promisify(execFile)(join(install,'resources/host/runtime/node.exe'),[join(install,'resources/host/scripts/lifecycle.mjs'),'stop'],{cwd:join(install,'resources/host'),env,windowsHide:true,timeout:30000}).catch(()=>{});
  await app.close().catch(()=>{});
 }
 // The restarted process is a child of the external worker, not Playwright.
 const {windowsScript}=await import('../src/shared/private-files.mjs');
 // Validation may finish just before the restarted window becomes visible.
 // Wait for normal close to take effect, including that initial visibility gap.
 const closeDeadline=Date.now()+30000;
 while(installedProcesses(install).some(p=>p.ExecutablePath.toLowerCase().endsWith('\\cloustra.exe'))){
  windowsScript('Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -and $_.ExecutablePath.Equals($env:CLOUSTRA_UPDATE_EXE,[StringComparison]::OrdinalIgnoreCase)} | ForEach-Object {try{$p=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue;if($p -and $p.MainWindowHandle -ne 0){[void]$p.CloseMainWindow()}}catch{}}',{env:{CLOUSTRA_UPDATE_EXE:join(install,'Cloustra.exe')}});
  if(Date.now()>closeDeadline)throw Error('Isolated updated desktop did not close normally');
  await delay(500);
 }
 await promisify(execFile)(join(install,'resources/host/runtime/node.exe'),[join(install,'resources/host/scripts/lifecycle.mjs'),'stop'],{cwd:join(install,'resources/host'),env,windowsHide:true,timeout:30000}).catch(()=>{});
}
