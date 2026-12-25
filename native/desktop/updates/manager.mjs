import {createHash,randomUUID} from 'node:crypto';
import {readFile as readBundledFile} from 'node:fs/promises';
import {readFile,writeFile,mkdir,cp,rm,stat,realpath,lstat,chmod,open,link,unlink} from './raw-fs.mjs';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {inspectDelta,stageDelta,verifyDeltaPair} from './delta.mjs';
import {validateTransactionConfig,syncUpdateTree} from './transaction.mjs';
import {signUpdatedApplication} from './signing.mjs';
import {prepareRuntimeUpdate} from './prepare-runtime.mjs';

const run=promisify(execFile),moduleRoot=dirname(fileURLToPath(import.meta.url));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const cleanEnvironment=()=>{const env={...process.env,BUTLER_NATIVE_CHANNEL:'development'};delete env.NODE_OPTIONS;delete env.NODE_PATH;delete env.ELECTRON_RUN_AS_NODE;return env;};
export function assertUpdatePolicy(manifest){
 const info=manifest.metadata;
 if(info?.channel!=='development')throw Error('此更新包不属于云舱开发版。');
 if(!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(info.version??'')||typeof info.buildId!=='string'||!info.buildId.startsWith('development-'))throw Error('更新包版本信息无效。');
 if(manifest.changes.some(c=>c.root==='shell'&&['cloustra-host.json','cloustra-update-public.pem'].includes(c.path)))throw Error('更新包不能更改本机配置或签名信任根。');
}
async function compatibility(appPath,root,node){
 const {stdout:electron}=await run('/usr/libexec/PlistBuddy',['-c','Print :CFBundleVersion',join(appPath,'Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/Info.plist')]);
 const {stdout:nodeMajor}=await run(node,['-p','process.versions.node.split(".")[0]'],{env:cleanEnvironment()});
 return {electron:electron.trim(),nodeMajor:Number(nodeMajor.trim()),dependencies:hash(await readFile(join(root,'package-lock.json')))};
}
export async function prepareUpdate({packagePath,appPath,root,node,transactionRoot}){
 if((await stat(packagePath)).size>128*1024*1024)throw Error('小更新包超过 128 MiB，请核对文件。');
 appPath=await realpath(appPath);root=await realpath(root);
 const resources=join(appPath,'Contents/Resources'),publicKey=await readFile(join(resources,'cloustra-update-public.pem'));
 const buffer=await readFile(packagePath),{manifest}=inspectDelta(buffer,publicKey);assertUpdatePolicy(manifest);
 let descriptor;try{descriptor=JSON.parse(await readFile(join(resources,'cloustra-bootstrap.json')));}catch(error){if(error.code!=='ENOENT')throw error;}
 if(descriptor){
  if(descriptor.format!=='cloustra-fixed-shell-v1')throw Error('固定启动程序配置无效，未替换应用。');
  const fixed=['cloustra-bootstrap.json','cloustra-account.json','cloustra-swap','cli.mjs','butler-browser'];
  if(manifest.changes.some(c=>c.root==='shell'&&fixed.includes(c.path)))throw Error('普通模块更新不能更改固定启动程序；请使用完整外壳升级。');
  return prepareRuntimeUpdate({appPath,root,node,transactionRoot,buffer,manifest,publicKey,descriptor});
 }
 if(manifest.roots.join(',')!=='client,server,shell')throw Error('更新包缺少完整的云舱组件。');
 await mkdir(transactionRoot,{recursive:true,mode:0o700});
 if(await realpath(transactionRoot)!==resolve(transactionRoot))throw Error('更新目录不能通过符号链接访问。');
 const parent=await lstat(transactionRoot);if(!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==process.getuid()||(parent.mode&0o077))throw Error('更新恢复目录权限不安全。');
 const transactionDir=join(transactionRoot,randomUUID());await mkdir(transactionDir,{mode:0o700});
 try{
  const stageApp=join(transactionDir,'next.app'),stageDist=join(transactionDir,'next-dist');
  await cp(appPath,stageApp,{recursive:true,dereference:false,verbatimSymlinks:true});
  await cp(join(root,'dist'),stageDist,{recursive:true,dereference:false,verbatimSymlinks:true});
  const destinationRoots={shell:join(stageApp,'Contents/Resources'),client:join(stageDist,'client'),server:join(stageDist,'server')};
  for(const path of Object.values(destinationRoots))await rm(path,{recursive:true});
  const result=await stageDelta({buffer,publicKey,baseRoots:{shell:resources,client:join(root,'dist/client'),server:join(root,'dist/server')},destinationRoots,expectedCompatibility:await compatibility(appPath,root,node)});
  const client=JSON.parse(await readFile(join(stageDist,'client/release-info.json'),'utf8')),server=JSON.parse(await readFile(join(stageDist,'server/release-info.json'),'utf8'));
  if(JSON.stringify(client)!==JSON.stringify(server)||client.buildId!==manifest.metadata.buildId||client.channel!=='development')throw Error('更新包的工作台与后台构建不一致。');
  await run('/usr/libexec/PlistBuddy',['-c','Set :CFBundleShortVersionString '+manifest.metadata.version,join(stageApp,'Contents/Info.plist')]);
  await run('/usr/libexec/PlistBuddy',['-c','Set :CFBundleVersion '+manifest.metadata.version,join(stageApp,'Contents/Info.plist')]);
  await signUpdatedApplication({appPath,stageApp,transactionDir});
  await verifyDeltaPair({buffer,publicKey,baseRoots:{shell:resources,client:join(root,'dist/client'),server:join(root,'dist/server')},targetRoots:destinationRoots});
  await writeFile(join(transactionDir,'payload.cloustra-update'),buffer,{mode:0o600});await writeFile(join(transactionDir,'public.pem'),publicKey,{mode:0o600});
  // These trusted source modules live inside app.asar; payload inventories use
  // raw-fs, but reading bundled code requires Electron's virtual filesystem.
  for(const file of ['worker.mjs','transaction.mjs','delta.mjs','raw-fs.mjs','signing.mjs'])await writeFile(join(transactionDir,file),await readBundledFile(join(moduleRoot,file)),{mode:0o600});
  const swapBinary=join(transactionDir,'cloustra-swap');await cp(join(resources,'cloustra-swap'),swapBinary);await chmod(swapBinary,0o700);
  const config={transactionDir,appPath,root,node,stageApp,stageDist,buildId:manifest.metadata.buildId,swapBinary,parentPid:process.pid,parentWaitMs:30000,healthTimeoutMs:30000};
  await validateTransactionConfig(config);
  const configPath=join(transactionDir,'config.json');await writeFile(configPath,JSON.stringify(config),{mode:0o600});await syncUpdateTree(transactionDir);
  return {...result,config,configPath,transactionRoot,nativeHelperChanged:manifest.changes.some(c=>c.root==='server'&&c.path.startsWith('native/'))};
 }catch(error){await rm(transactionDir,{recursive:true,force:true});throw error;}
}
export async function launchPreparedUpdate(prepared){
 const activeFile=join(prepared.transactionRoot,'active.json');
 const temp=join(prepared.transactionRoot,`.active-${randomUUID()}.tmp`),handle=await open(temp,'wx',0o600);
 try{await handle.writeFile(JSON.stringify({configPath:prepared.configPath}));await handle.sync();}finally{await handle.close();}
 try{await link(temp,activeFile);}finally{await unlink(temp);}
 const directory=await open(prepared.transactionRoot,'r');try{await directory.sync();}finally{await directory.close();}
 const log=await open(join(prepared.config.transactionDir,'worker.log'),'wx',0o600);
 try{
  const child=spawn(prepared.config.node,[join(prepared.config.transactionDir,'worker.mjs'),'apply',prepared.configPath],{cwd:prepared.config.transactionDir,env:cleanEnvironment(),detached:true,stdio:['ignore',log.fd,log.fd]});
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});child.unref();
 }catch(error){await rm(activeFile,{force:true});throw error;}finally{await log.close();}
}
export async function recoverPendingUpdate(transactionRoot,node){
 const activeFile=join(transactionRoot,'active.json');let active;
 try{const s=await lstat(activeFile);if(!s.isFile()||s.uid!==process.getuid()||(s.mode&0o077))throw Error('更新恢复记录权限无效');active=JSON.parse(await readFile(activeFile,'utf8'));}catch(error){if(error.code==='ENOENT')return;throw error;}
 const configPath=resolve(active.configPath??'');if(dirname(dirname(configPath))!==resolve(transactionRoot)||!/^[-a-f0-9]{36}$/.test(dirname(configPath).split('/').at(-1)))throw Error('更新恢复路径无效');
 for(let attempt=0;attempt<180;attempt++){
  try{const result=await run(node,[join(dirname(configPath),'worker.mjs'),'recover',configPath],{cwd:dirname(configPath),env:cleanEnvironment(),timeout:180000,maxBuffer:1024*1024});await rm(activeFile,{force:true});return result.stdout;}
  catch(error){if(/UPDATER_BUSY|Another update worker may still be running/.test(error.stderr??'')){await new Promise(r=>setTimeout(r,1000));continue;}if(error.code===2){await rm(activeFile,{force:true});return '已恢复更新前版本';}throw Error('上次更新尚未恢复，请保留恢复目录并重试。');}
 }
 throw Error('云舱更新仍在进行，请稍后重新打开。');
}
export function createUpdateActions(options){
 const {dialog,quit}=options;let installing=false;
 return {async install(window,providedPath){
  if(installing)return;installing=true;let prepared,launched=false;
  const en=options.language?.()==='en';
  try{
   const file=providedPath??(await dialog.showOpenDialog(window,{title:en?'Choose a Cloustra update package':'选择云舱小更新包',properties:['openFile'],filters:[{name:en?'Cloustra update':'云舱更新包',extensions:['cloustra-update']}]})).filePaths[0];if(!file)return;
   prepared=await prepareUpdate({...options,packagePath:file});
   const scope=prepared.config.mode==='runtime-only'?'安装时会重开界面，后台保持运行。':'安装时会退出界面并短暂停止后台，失败会恢复原版本。';
   const choice=await dialog.showMessageBox(window,{type:'info',title:en?'Install Cloustra update':'安装云舱更新',message:en?`Update to ${prepared.manifest.metadata.version}`:`更新到 ${prepared.manifest.metadata.version}`,detail:en?`Package size ${(prepared.packageBytes/1048576).toFixed(2)} MiB. The browser engine stays the same. ${prepared.config.mode==='runtime-only'?'The app will reopen while the background service keeps running.':'The app will close and the background service will pause briefly. The previous version will be restored if installation fails.'}${prepared.nativeHelperChanged?' You may need to grant system permissions again after the helper update.':''}`:`更新包 ${(prepared.packageBytes/1048576).toFixed(2)} MiB。浏览器内核沿用本机版本。${scope}${prepared.nativeHelperChanged?'\n此包包含系统助手更新，可能需要重新授予系统权限。':''}`,buttons:en?['Install and restart','Cancel']:['安装并重启','取消'],defaultId:0,cancelId:1});
   if(choice.response!==0)return;await launchPreparedUpdate(prepared);launched=true;quit();
  }catch(error){await dialog.showMessageBox(window,{type:'error',title:en?'Unable to install update':'暂时不能安装更新',message:error.message});}
  finally{if(prepared&&!launched)await rm(prepared.config.transactionDir,{recursive:true,force:true});installing=false;}
 }};
}
