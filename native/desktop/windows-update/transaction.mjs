import {createServer,connect} from 'node:net';
import {randomUUID} from 'node:crypto';
import {cp,copyFile,readFile,writeFile,readdir,unlink,open} from 'node:fs/promises';
import {join,dirname,resolve,basename} from 'node:path';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {desktopUpgradeWorkPending} from '../../../src/shared/desktop-update-work.mjs';
import {windowsProduct} from '../windows-product.mjs';
import {exists,samePath,inside,sha,inventory,verifyTree,verifyWindowsUpdateStage,verifyManifest,newerWindowsVersion,privateJSON,atomicJSON,move,regularPath,assertPrivateDirectory,updateDirectory,secureDirectory,windowsScript} from './files.mjs';

const execute=promisify(execFile);
const terminal=new Set(['committed','restored','cancelled']);
const json=async path=>JSON.parse(await readFile(path,'utf8'));
const releasePath=directory=>join(directory,'resources/host/dist/server/release-info.json');
const cleanEnvironment=()=>{const env={...process.env};for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH'])delete env[key];return env;};
function hostEnvironment(config){
 const port=new URL(config.origin).port;
 const runtime=config.channel==='stable'?{MAC_BUTLER_DATA_DIR:config.dataDir,MAC_BUTLER_PORT:port}:{BUTLER_DEV_DATA_DIR:config.dataDir,BUTLER_DEV_PORT:port};
 return {...cleanEnvironment(),...runtime};
}
async function copyContents(source,destination){
 for(const name of await readdir(source))await cp(join(source,name),join(destination,name),{recursive:true,errorOnExist:true,force:false});
}

export async function withUpdateLock(directory,operation){
 const lock=createServer(socket=>socket.destroy());
 const name='\\\\.\\pipe\\cloustra-windows-update-'+sha(resolve(directory).toLowerCase()).slice(0,32);
 try{
  await new Promise((done,fail)=>{lock.once('error',fail);lock.listen(name,done);});
  return await operation();
 }catch(error){if(error.code==='EADDRINUSE')throw Object.assign(Error('另一个更新助手正在运行。'),{code:'UPDATER_BUSY'});throw error;}
 finally{if(lock.listening)await new Promise(done=>lock.close(done));}
}

export async function readConfig(path){
 const config=await privateJSON(path);
 if(config.format!==1||!/^[a-f0-9-]{36}$/.test(config.id)||!samePath(path,join(config.directory,'config.json'))||!samePath(dirname(config.directory),updateDirectory(config.dataDir))||basename(config.directory)!==config.id)throw Error('更新事务路径无效。');
 if(!samePath(config.stage,config.install+'.new-'+config.id)||!samePath(config.backup,config.install+'.before-'+config.id)||!samePath(config.node,join(config.directory,'node.exe')))throw Error('更新程序路径无效。');
 if(basename(config.install).toLowerCase()!==windowsProduct(config.channel??'development').name.toLowerCase()||[config.dataDir,config.profile].some(path=>samePath(path,config.install)||inside(config.install,path)||inside(path,config.install))||samePath(config.profile,config.dataDir))throw Error('更新安装目录或数据目录无效。');
 for(const path of [dirname(config.install),config.directory,dirname(config.dataDir),dirname(config.profile)])await regularPath(path,true);
 for(const path of [config.dataDir,config.profile])if(await exists(path))await regularPath(path,true);
 await assertPrivateDirectory(updateDirectory(config.dataDir));await assertPrivateDirectory(config.directory);
 await regularPath(config.node);
 const origin=new URL(config.origin);
 if(origin.protocol!=='http:'||origin.hostname!=='127.0.0.1'||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password)throw Error('更新后台地址无效。');
 return config;
}

export async function prepareWindowsUpdate({packageDirectory,manifestPath,install,dataDir,profile,origin,expectedChannel,workerPath,bootstrapPublicKey}){
 install=resolve(install);dataDir=resolve(dataDir);profile=resolve(profile);packageDirectory=resolve(packageDirectory);
 if(samePath(install,packageDirectory)||inside(install,packageDirectory)||inside(packageDirectory,install))throw Error('安装包必须位于当前应用目录之外。');
 const directory=updateDirectory(dataDir);secureDirectory(directory);
 return withUpdateLock(directory,async()=>{
  for(const file of ['active.json','ready.json'])if(await exists(join(directory,file)))throw Error('已有待处理的更新，请先在云舱更新菜单完成或取消。');
  for(const path of [install,dataDir,profile,dirname(install)])await regularPath(path,true);
  const installedKey=join(install,'resources/cloustra-windows-update-public.pem');
  const bootstrap=!await exists(installedKey);
  const oldRelease=await json(releasePath(install));
  const channel=oldRelease.channel,product=windowsProduct(channel);
  if(expectedChannel&&expectedChannel!==channel)throw Error('已安装程序与所选更新通道不匹配。');
  origin??='http://127.0.0.1:'+product.port+'/';
  if(basename(install).toLowerCase()!==product.name.toLowerCase()||bootstrap&&channel==='stable')throw Error('安装通道、程序目录或签名信任根不匹配。');
  const publicKey=await readFile(bootstrap?bootstrapPublicKey??installedKey:installedKey);
  const envelope=await json(manifestPath),manifest=verifyManifest(envelope,publicKey,channel);
  if(channel==='stable'&&!newerWindowsVersion(manifest.version,oldRelease.version))throw Error('请选择比当前版本更新的云舱安装包。');
  if(oldRelease.buildId===manifest.buildId)throw Error('请选择新构建的 Windows 更新包。');
  const id=randomUUID(),transaction=join(directory,id),stage=install+'.new-'+id;
  secureDirectory(transaction);
  const config={format:1,id,channel,directory:transaction,install,stage,backup:install+'.before-'+id,dataDir,profile,origin,newBuild:manifest.buildId,version:manifest.version,oldBuild:oldRelease.buildId,oldVersion:oldRelease.version,node:join(transaction,'node.exe'),validationToken:randomUUID(),bootstrap};
  await copyFile(join(install,'resources/host/runtime/node.exe'),config.node);
  await copyFile(workerPath,join(transaction,'worker.mjs'));
  await writeFile(join(transaction,'public.pem'),publicKey,{mode:0o600});
  await atomicJSON(join(transaction,'manifest.json'),envelope);
  if(await exists(stage)||await exists(config.backup))throw Error('更新暂存或备份目录已存在。');
  secureDirectory(stage);
  await copyContents(packageDirectory,stage);
  await verifyWindowsUpdateStage(install,stage,manifest.files);
  if(!Buffer.from(await readFile(join(stage,'resources/cloustra-windows-update-public.pem'))).equals(Buffer.from(publicKey)))throw Error('更新不能替换本机签名信任根。');
  const release=await json(releasePath(stage)),client=await json(join(stage,'resources/host/dist/client/release-info.json'));
  if([release,client].some(info=>info.buildId!==manifest.buildId||info.channel!==channel)||release.revision!==manifest.revision)throw Error('更新的前后端构建不一致。');
  if(channel==='stable'&&[release,client].some(info=>info.version!==manifest.version||info.tag!=='v'+manifest.version||info.revision!==manifest.revision))throw Error('更新的稳定版本、标签或修订号不一致。');
  await atomicJSON(join(transaction,'config.json'),config);await readConfig(join(transaction,'config.json'));
  await atomicJSON(join(transaction,'journal.json'),{phase:'prepared',id,oldBuild:config.oldBuild,newBuild:config.newBuild});
  await atomicJSON(join(directory,'ready.json'),{format:1,id,version:manifest.version,buildId:manifest.buildId,configPath:join(transaction,'config.json')});
  return config;
 });
}

export async function updateRequest(config,path,token){
 const response=await fetch(new URL('api/desktop-updates/'+path,config.origin),{method:token?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(15000),...(token?{headers:{'Content-Type':'application/json','X-Butler-Token':token,Origin:new URL(config.origin).origin},body:'{}'}:{})});
 if(!response.ok)throw Error('暂时无法确认本机后台的更新状态。');return response.json();
}
export async function assertIdle(config){
 const status=await updateRequest(config,'status');
 if(!status.owned||!samePath(status.projectRoot,join(config.install,'resources/host'))||status.buildId!==config.oldBuild)throw Error('当前后台与待更新应用不匹配。');
 const drain=await updateRequest(config,'drain',status.csrfToken);
 if(drain.busy!==false){
  // The first migration predates live receipt checks. Use the installed,
  // trusted native bridge for read-only proof and the same persisted-work
  // guard as the new backend. The lifecycle still drains HTTP on shutdown.
  if(!config.bootstrap||drain.liveReceiptsChecked||await legacyWorkPending(config,true))throw Object.assign(Error('仍有任务进行中，将在任务完成后更新。'),{code:'UPDATE_BUSY'});
 }
 return status;
}
async function legacyWorkPending(config,requireReceiptEvidence=false){
 const path=join(config.dataDir,'codex-deliveries.sqlite');let records=[];
 if(await exists(path)){
  const db=new DatabaseSync(path,{readOnly:true});
  try{records=db.prepare("SELECT requestId,threadId,turnId,status FROM codex_deliveries WHERE status IN ('accepted','running')").all();}finally{db.close();}
 }
 if(!records.length)return requireReceiptEvidence||desktopUpgradeWorkPending(config.dataDir,0);
 // Exit this reader before exchanging directories. Native optional modules
 // loaded by the old bridge must not remain mapped in the recovery worker.
 const reader=`
  import {pathToFileURL} from 'node:url';
  import {join} from 'node:path';
  import {DatabaseSync} from 'node:sqlite';
  const [install,dataDir]=process.argv.slice(1);
  const {WindowsCodexRpcBridge}=await import(pathToFileURL(join(install,'resources/host/dist/server/server/windows-codex-bridge.js')).href);
  const db=new DatabaseSync(join(dataDir,'codex-deliveries.sqlite'),{readOnly:true});
  const bridge=new WindowsCodexRpcBridge(),idle=[];
  try{
   const records=db.prepare("SELECT requestId,threadId,turnId,status FROM codex_deliveries WHERE status IN ('accepted','running')").all();
   for(const record of records){
    if(!record.turnId)continue;
    const state=await bridge.request('thread/read',{threadId:record.threadId,includeTurns:false});
    if(!['idle','notLoaded'].includes(state.thread?.status?.type))continue;
    const queue=await bridge.request('thread/queue/list',{threadId:record.threadId});
    if(Array.isArray(queue.data)&&queue.data.length===0&&!queue.nextCursor)idle.push(record.requestId);
   }
   console.log(JSON.stringify(idle));
  }finally{await bridge.close();db.close();}
 `;
 try{
  const result=await execute(config.node,['--input-type=module','--eval',reader,config.install,config.dataDir],{cwd:config.directory,env:cleanEnvironment(),windowsHide:true,timeout:60000,maxBuffer:1024*1024});
  return desktopUpgradeWorkPending(config.dataDir,0,new Set(JSON.parse(result.stdout.trim())));
 }catch{return true;}
}
export async function assertDesktopIdle(profile){
 const descriptor=await privateJSON(join(profile,'control.json'));
 const tabs=await new Promise((done,fail)=>{
  const socket=connect(descriptor.path);let buffer='';
  socket.setTimeout(5000,()=>socket.destroy(Error('桌面状态检查超时。')));
  socket.on('connect',()=>socket.write(JSON.stringify({token:descriptor.token,command:'tabs'})+'\n'));
  socket.on('data',bytes=>{buffer+=bytes;if(buffer.length>1024*1024)socket.destroy(Error('桌面状态超过限制。'));});
  socket.on('error',fail);socket.on('end',()=>{try{done(JSON.parse(buffer));}catch(error){fail(error);}});
 });
 if(!Array.isArray(tabs))throw Error('桌面状态检查失败。');
 if(tabs.some(tab=>tab.taskId||tab.documentTabs?.tabs?.some(document=>document.dirty)))throw Object.assign(Error('请先保存文档并结束任务浏览器，再更新云舱。'),{code:'UPDATE_BUSY'});
}
export async function armUpdate(config){
 return withUpdateLock(updateDirectory(config.dataDir),async()=>{
  const ready=await privateJSON(join(updateDirectory(config.dataDir),'ready.json'));
  if(ready.id!==config.id)throw Error('待安装更新已取消或变化。');
  await assertIdle(config);
  await assertDesktopIdle(config.profile);
  const file=join(updateDirectory(config.dataDir),'active.json');
  if(await exists(file))throw Error('另一个更新事务尚未完成。');
  await atomicJSON(file,{format:1,id:config.id,dataDir:config.dataDir,projectRoot:join(config.install,'resources/host'),directory:config.directory,phase:'preparing',oldVersion:config.oldVersion});
  try{await assertIdle(config);}catch(error){await unlink(file);throw error;}
 });
}
export async function launchWorker(config,action='apply'){
 const log=await open(join(config.directory,'worker.log'),'a',0o600);
 try{
  const child=spawn(config.node,[join(config.directory,'worker.mjs'),action,join(config.directory,'config.json')],{cwd:config.directory,env:cleanEnvironment(),detached:true,windowsHide:true,stdio:['ignore',log.fd,log.fd]});
  await new Promise((done,fail)=>{child.once('spawn',done);child.once('error',fail);});child.unref();
 }finally{await log.close();}
}
export async function waitAndInstall(config,{timeout=30*60*1000,interval=2000,arm=armUpdate,apply=runTransaction}={}){
 return withUpdateLock(updateDirectory(config.dataDir)+'-waiting',async()=>{
  await atomicJSON(join(config.directory,'waiting.json'),{startedAt:new Date().toISOString(),pid:process.pid});
  try{
   const deadline=Date.now()+timeout;
   while(Date.now()<deadline){
    const readyPath=join(updateDirectory(config.dataDir),'ready.json');
    if(!await exists(readyPath)||(await privateJSON(readyPath)).id!==config.id)return {phase:'cancelled'};
    try{await arm(config);return await apply(config);}
    catch(error){if(error.code!=='UPDATE_BUSY')throw error;}
    await delay(interval);
   }
   throw Error('等待任务完成已超过 30 分钟，请在菜单中重新发起更新。');
  }finally{await unlink(join(config.directory,'waiting.json')).catch(()=>{});}
 });
}

export function installedProcesses(install){
 const value=windowsScript('@(Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -and $_.ExecutablePath.StartsWith($env:CLOUSTRA_UPDATE_INSTALL+"\\",[StringComparison]::OrdinalIgnoreCase)} | Select-Object ProcessId,ExecutablePath) | ConvertTo-Json -Compress',{env:{CLOUSTRA_UPDATE_INSTALL:resolve(install)}});
 return [].concat(JSON.parse(value||'[]'));
}
// Electron can exit between enumeration and WM_CLOSE. Check the live image
// before sending the request, then keep failures from a still-running process.
export const closeDesktopScript=`
 $exe=$env:CLOUSTRA_UPDATE_EXE
 Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $exe } | ForEach-Object {
  $p=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
  if ($p) {
   try {
    if (!$p.HasExited -and $p.Path -eq $exe -and $p.MainWindowHandle -ne 0) {
     [void]$p.CloseMainWindow()
    }
   } catch {
    if (!$p.HasExited) { throw }
   }
  }
 }
`;
async function stopInstalled(config){
 // CloseMainWindow sends the normal close request. A refused close aborts
 // the update; the updater never terminates an unrelated process by name.
 windowsScript(closeDesktopScript,{env:{CLOUSTRA_UPDATE_EXE:join(config.install,'Cloustra.exe')}});
 const host=join(config.install,'resources/host');
 if(await exists(join(config.dataDir,'server-process.json'))){
  const record=await json(join(config.dataDir,'server-process.json'));
  if(!samePath(record.root,host))throw Error('后台进程属于另一个安装目录。');
  await execute(config.node,[join(record.root,'scripts/lifecycle.mjs'),'stop'],{cwd:record.root,windowsHide:true,timeout:45000,env:hostEnvironment(config)});
 }
 const deadline=Date.now()+30000;
 while(installedProcesses(config.install).length){if(Date.now()>deadline)throw Error('云舱仍在退出，请保留更新目录并重试。');await delay(500);}
}
async function copyVerified(source,destination){
 if(await exists(destination))throw Error('备份目标已经存在。');
 secureDirectory(destination);const files=await inventory(source);
 await copyContents(source,destination);
 await verifyTree(destination,files);return files;
}
function checkDatabases(root,files){
 for(const file of files){
  if(!file.path.endsWith('.sqlite')||file.size===0)continue;
  const db=new DatabaseSync(join(root,file.path),{readOnly:true});
  try{if(Object.values(db.prepare('PRAGMA quick_check').get())[0]!=='ok')throw Error('数据备份中的数据库完整性检查失败。');}finally{db.close();}
 }
}
async function startInstalled(config,validation=false){
 const args=['--user-data-dir='+config.profile,...(validation?['--cloustra-windows-update-validation='+config.validationToken]:[])];
 const log=await open(join(config.directory,'desktop.log'),'a',0o600);
 try{
  const child=spawn(join(config.install,'Cloustra.exe'),args,{cwd:config.install,env:hostEnvironment(config),detached:true,windowsHide:false,stdio:['ignore',log.fd,log.fd]});
  await new Promise((done,fail)=>{child.once('spawn',done);child.once('error',fail);});child.unref();
 }finally{await log.close();}
}
async function healthCheck(config){
 const deadline=Date.now()+90000;
 let observed={};
 while(Date.now()<deadline){
  try{
   const response=await fetch(new URL('api/health',config.origin),{signal:AbortSignal.timeout(2000)}),health=await response.json();
   const record=await json(join(config.dataDir,'server-process.json'));
   const ui=await privateJSON(join(config.directory,'ui-ready.json'));
   const processes=installedProcesses(config.install);
   observed={clientBuild:health.clientBuild,expectedBuild:config.newBuild,launchMatched:health.launchId===record.launchId,uiBuild:ui.buildId,uiVersion:ui.version,uiProcessAlive:processes.some(process=>process.ProcessId===ui.pid)};
   if(health.clientBuild===config.newBuild&&health.launchId===record.launchId&&samePath(record.root,join(config.install,'resources/host'))&&ui.buildId===config.newBuild&&ui.version===config.version&&processes.some(process=>process.ProcessId===ui.pid))return;
  }catch{}
  await delay(500);
 }
 await atomicJSON(join(config.directory,'health-failure.json'),observed);
 throw Error('新版本启动校验超时。');
}
async function writePhase(config,journal,phase){
 journal.phase=phase;journal.updatedAt=new Date().toISOString();await atomicJSON(join(config.directory,'journal.json'),journal);
 const file=join(updateDirectory(config.dataDir),'active.json');
 const active=await privateJSON(file);
 if(active.id!==config.id)throw Error('更新事务已经变化。');
 await atomicJSON(file,{...active,phase});
}
async function finish(config,journal){
 const root=updateDirectory(config.dataDir);
 await atomicJSON(join(root,'last-result.json'),{id:config.id,phase:journal.phase,version:config.version,buildId:config.newBuild,error:journal.error??'',directory:config.directory,finishedAt:new Date().toISOString()});
 for(const name of ['ready.json','active.json']){
  const path=join(root,name);
  if(await exists(path)&&(await privateJSON(path)).id===config.id)await unlink(path);
 }
}

export async function runTransaction(config,{recover=false,stop=stopInstalled,start=startInstalled,health=healthCheck,checkpoint=async()=>{}}={}){
 return withUpdateLock(updateDirectory(config.dataDir),async()=>{
  const journal=await privateJSON(join(config.directory,'journal.json'),64*1024*1024);
  if(journal.id!==config.id)throw Error('恢复记录与更新不匹配。');
  if(terminal.has(journal.phase)){await finish(config,journal);return journal;}
  const active=await privateJSON(join(updateDirectory(config.dataDir),'active.json'));
  if(active.id!==config.id)throw Error('更新授权已变化。');
  try{
   if(recover)throw Error('检测到中断的更新，正在恢复之前的版本。');
   const manifest=verifyManifest(await privateJSON(join(config.directory,'manifest.json'),32*1024*1024),await readFile(join(config.directory,'public.pem')),config.channel??'development');
   if(manifest.buildId!==config.newBuild)throw Error('更新版本不匹配。');
   await verifyTree(config.stage,manifest.files);
   if((await json(releasePath(config.install))).buildId!==config.oldBuild)throw Error('当前安装已发生变化。');
   await assertIdle(config);
   await stop(config);
   if(config.bootstrap&&await legacyWorkPending(config))throw Error('关闭后的任务状态仍待确认，已取消替换。');
   await writePhase(config,journal,'backing-up');
   journal.hostFiles=await copyVerified(config.dataDir,join(config.directory,'host-before'));
   journal.desktopFiles=await copyVerified(config.profile,join(config.directory,'desktop-before'));
   checkDatabases(join(config.directory,'host-before'),journal.hostFiles);
   journal.hostFiles=await inventory(join(config.directory,'host-before'));
   journal.backupComplete=true;
   await writePhase(config,journal,'installing');await checkpoint('before-swap');
   await verifyTree(config.stage,manifest.files);
   const account=join(config.install,'resources/cloustra-account.json');
   // A stable package already binds the public account origin in its signed
   // inventory. User credentials and connection identity live outside the app.
   if(config.channel!=='stable'&&await exists(account))await copyFile(account,join(config.stage,'resources/cloustra-account.json'));
   await move(config.install,config.backup);await checkpoint('old-moved');
   await move(config.stage,config.install);await checkpoint('new-moved');
   await writePhase(config,journal,'validating');
   await start(config,true);await health(config);
   checkDatabases(config.dataDir,await inventory(config.dataDir));
   await writePhase(config,journal,'committed');await finish(config,journal);
   return journal;
  }catch(error){
   journal.error=error.message;
   const swapped=await exists(config.backup)||journal.rollback===true;
   if(swapped){
    if(!journal.backupComplete)throw Error('更新备份未完整核验，需要保留现场。');
    journal.rollback=true;await writePhase(config,journal,'restoring');
    await stop(config);
    if(await exists(config.backup)){
     if(await exists(config.install))await move(config.install,config.install+'.failed-'+config.id);
     await move(config.backup,config.install);
    }else if((await json(releasePath(config.install))).buildId!==config.oldBuild)throw Error('原程序恢复状态不明确，请保留恢复目录。');
    for(const [source,target,files] of [['host-before',config.dataDir,journal.hostFiles],['desktop-before',config.profile,journal.desktopFiles]]){
     await verifyTree(join(config.directory,source),files);
     const restored=target+'.restore-'+randomUUID();
     await copyVerified(join(config.directory,source),restored);
     if(await exists(target))await move(target,target+'.failed-'+randomUUID());
     await move(restored,target);
    }
   }
   await writePhase(config,journal,swapped?'restored':'cancelled');await finish(config,journal);
   if(!installedProcesses(config.install).length)await start(config,false);
   return journal;
  }
 });
}
