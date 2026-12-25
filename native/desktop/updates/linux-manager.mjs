import {randomUUID} from 'node:crypto';
import {readFile as readBundledFile} from 'node:fs/promises';
import {readFile,writeFile,mkdir,cp,rm,stat,realpath,lstat,chmod,open,link,unlink} from './raw-fs.mjs';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {inspectDelta,stageDelta,verifyDeltaPair} from './delta.mjs';
import {validateTransactionConfig,syncUpdateTree} from './transaction.mjs';
import {resourcesDirectory,desktopEnvironment} from './layout.mjs';
import {assertUpdatePolicy} from './manager.mjs';
import {startIndependent} from './independent-process.mjs';
import {assertLinuxDependencies} from './linux-dependencies.mjs';

const run=promisify(execFile),moduleRoot=dirname(fileURLToPath(import.meta.url));
const cleanEnvironment=()=>desktopEnvironment({...process.env,BUTLER_NATIVE_CHANNEL:'development'});
async function compatibility(appPath,root,node,expectedDependencies){
 if(process.platform!=='linux')throw Error('此更新仅支持 Linux。');
 const runtime=JSON.parse(await readFile(join(resourcesDirectory(appPath),'cloustra-runtime.json'),'utf8'));
 if(runtime.platform!=='linux'||runtime.arch!==process.arch||typeof runtime.electron!=='string')throw Error('桌面运行时与当前 Linux 平台不匹配。');
 const {electron,platform,arch}=runtime;
 const {stdout:nodeMajor}=await run(node,['-p','process.versions.node.split(".")[0]'],{env:cleanEnvironment()});
 const dependencies=assertLinuxDependencies(await readFile(join(root,'package-lock.json')),expectedDependencies);
 return {electron,nodeMajor:Number(nodeMajor.trim()),dependencies,platform,arch};
}
export async function prepareUpdate({packagePath,appPath,root,node,transactionRoot}){
 if((await stat(packagePath)).size>128*1024*1024)throw Error('小更新包超过 128 MiB，请核对文件。');
 appPath=await realpath(appPath);root=await realpath(root);
 const resources=resourcesDirectory(appPath),publicKey=await readFile(join(resources,'cloustra-update-public.pem'));
 const buffer=await readFile(packagePath),{manifest}=inspectDelta(buffer,publicKey);assertUpdatePolicy(manifest);
 const fixed=['cloustra-bootstrap.json','cloustra-account.json','cloustra-installation.json','cloustra-swap','cli.mjs','butler-browser'];
 if(manifest.changes.some(c=>c.root==='shell'&&fixed.includes(c.path)))throw Error('普通模块更新不能更改固定启动程序或安装配置。');
 if(manifest.roots.join(',')!=='client,server,shell')throw Error('更新包缺少完整的云舱组件。');
 const expectedCompatibility=await compatibility(appPath,root,node,manifest.metadata.compatibility.dependencies);
 await mkdir(transactionRoot,{recursive:true,mode:0o700});
 if(await realpath(transactionRoot)!==resolve(transactionRoot))throw Error('更新目录不能通过符号链接访问。');
 const parent=await lstat(transactionRoot);if(!parent.isDirectory()||parent.isSymbolicLink()||parent.uid!==process.getuid()||(parent.mode&0o077))throw Error('更新恢复目录权限不安全。');
 const transactionDir=join(transactionRoot,randomUUID());await mkdir(transactionDir,{mode:0o700});
 try{
  const stageApp=join(transactionDir,'next.app'),stageDist=join(transactionDir,'next-dist');
  await cp(appPath,stageApp,{recursive:true,dereference:false,verbatimSymlinks:true});
  await cp(join(root,'dist'),stageDist,{recursive:true,dereference:false,verbatimSymlinks:true});
  const destinationRoots={shell:resourcesDirectory(stageApp),client:join(stageDist,'client'),server:join(stageDist,'server')};
  for(const path of Object.values(destinationRoots))await rm(path,{recursive:true});
  const result=await stageDelta({buffer,publicKey,baseRoots:{shell:resources,client:join(root,'dist/client'),server:join(root,'dist/server')},destinationRoots,expectedCompatibility});
  const client=JSON.parse(await readFile(join(stageDist,'client/release-info.json'),'utf8')),server=JSON.parse(await readFile(join(stageDist,'server/release-info.json'),'utf8'));
  if(JSON.stringify(client)!==JSON.stringify(server)||client.buildId!==manifest.metadata.buildId||client.channel!=='development')throw Error('更新包的工作台与后台构建不一致。');
  const runtime=JSON.parse(await readFile(join(destinationRoots.shell,'cloustra-runtime.json'),'utf8'));
  if(runtime.version!==manifest.metadata.version||runtime.electron!==manifest.metadata.compatibility.electron||runtime.platform!=='linux'||runtime.arch!==process.arch)throw Error('更新包的 Linux 桌面版本或架构不一致。');
  await verifyDeltaPair({buffer,publicKey,baseRoots:{shell:resources,client:join(root,'dist/client'),server:join(root,'dist/server')},targetRoots:destinationRoots});
  await writeFile(join(transactionDir,'payload.cloustra-update'),buffer,{mode:0o600});await writeFile(join(transactionDir,'public.pem'),publicKey,{mode:0o600});
  // These trusted source modules live inside app.asar; payload inventories use
  // raw-fs, but reading bundled code requires Electron's virtual filesystem.
  for(const file of ['worker.mjs','transaction.mjs','delta.mjs','raw-fs.mjs','layout.mjs','independent-process.mjs','linux-dependencies.mjs'])await writeFile(join(transactionDir,file),await readBundledFile(join(moduleRoot,file==='worker.mjs'?'linux-worker.mjs':file)),{mode:0o600});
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
  await startIndependent('update',prepared.config.node,[join(prepared.config.transactionDir,'worker.mjs'),'apply',prepared.configPath],{cwd:prepared.config.transactionDir,env:cleanEnvironment(),stdio:['ignore',log.fd,log.fd]});
 }catch(error){await rm(activeFile,{force:true});throw error;}finally{await log.close();}
}
export function createUpdateActions(options){
 const {dialog,quit}=options;let installing=false;
 return {async install(window,providedPath){
  if(installing)return;installing=true;let prepared,launched=false;
  const en=options.language?.()==='en';
  try{
   const file=providedPath??(await dialog.showOpenDialog(window,{title:en?'Choose a Cloustra update package':'选择云舱小更新包',properties:['openFile'],filters:[{name:en?'Cloustra update':'云舱更新包',extensions:['cloustra-update']}]})).filePaths[0];if(!file)return;
   prepared=await prepareUpdate({...options,packagePath:file});
   const scope='安装时会退出界面并短暂停止后台，失败会恢复原版本。';
   const choice=await dialog.showMessageBox(window,{type:'info',title:en?'Install Cloustra update':'安装云舱更新',message:en?`Update to ${prepared.manifest.metadata.version}`:`更新到 ${prepared.manifest.metadata.version}`,detail:en?`Package size ${(prepared.packageBytes/1048576).toFixed(2)} MiB. The browser engine stays the same. ${prepared.config.mode==='runtime-only'?'The app will reopen while the background service keeps running.':'The app will close and the background service will pause briefly. The previous version will be restored if installation fails.'}${prepared.nativeHelperChanged?' You may need to grant system permissions again after the helper update.':''}`:`更新包 ${(prepared.packageBytes/1048576).toFixed(2)} MiB。浏览器内核沿用本机版本。${scope}${prepared.nativeHelperChanged?'\n此包包含系统助手更新，可能需要重新授予系统权限。':''}`,buttons:en?['Install and restart','Cancel']:['安装并重启','取消'],defaultId:0,cancelId:1});
   if(choice.response!==0)return;await launchPreparedUpdate(prepared);launched=true;quit();
  }catch(error){await dialog.showMessageBox(window,{type:'error',title:en?'Unable to install update':'暂时不能安装更新',message:error.message});}
  finally{if(prepared&&!launched)await rm(prepared.config.transactionDir,{recursive:true,force:true});installing=false;}
 }};
}
