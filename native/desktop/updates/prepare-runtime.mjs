import {randomUUID} from 'node:crypto';
import {readFile as readBundledFile} from 'node:fs/promises';
import {readFile,writeFile,mkdir,rm,realpath,lstat,cp,chmod} from './raw-fs.mjs';
import {join,resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stageDelta} from './delta.mjs';
import {initializeRuntime,resolveRuntime,runtimePath} from './runtime.mjs';
import {fixedApplicationHash} from './signing.mjs';
import {syncUpdateTree,validateTransactionConfig} from './transaction.mjs';
const moduleRoot=dirname(fileURLToPath(import.meta.url));
export async function prepareRuntimeUpdate({appPath,root,node,transactionRoot,buffer,manifest,publicKey,descriptor}){
 const immutableHash=await fixedApplicationHash(appPath),resourcesPath=join(appPath,'Contents/Resources');
 await initializeRuntime({root,resourcesPath,publicKey,compatibility:descriptor.compatibility});
 const current=await resolveRuntime({root,resourcesPath,publicKey,compatibility:descriptor.compatibility});
 const shellOnly=manifest.roots.join(',')==='shell';
 if(!shellOnly&&manifest.roots.join(',')!=='client,server,shell')throw Error('固定外壳更新包组件不完整。');
 await mkdir(transactionRoot,{recursive:true,mode:0o700});
 const info=await lstat(transactionRoot);
 if(await realpath(transactionRoot)!==resolve(transactionRoot)||!info.isDirectory()||info.isSymbolicLink()||info.uid!==process.getuid()||info.mode&0o077)throw Error('更新恢复目录权限不安全。');
 const transactionDir=join(transactionRoot,randomUUID());await mkdir(transactionDir,{mode:0o700});
 try{
  const stageApp=join(transactionDir,'next-runtime'),stageDist=join(transactionDir,'next-dist');await mkdir(stageApp,{mode:0o700});await mkdir(stageDist,{mode:0o700});
  const baseRoots={shell:current.resources},destinationRoots={shell:join(stageApp,'resources')};
  if(!shellOnly)for(const name of ['client','server']){baseRoots[name]=join(root,'dist',name);destinationRoots[name]=join(stageDist,name);}
  const result=await stageDelta({buffer,publicKey,baseRoots,destinationRoots,expectedCompatibility:descriptor.compatibility});
  if(!shellOnly){const client=JSON.parse(await readFile(join(stageDist,'client/release-info.json'))),server=JSON.parse(await readFile(join(stageDist,'server/release-info.json')));if(JSON.stringify(client)!==JSON.stringify(server)||client.channel!=='development'||client.buildId!==manifest.metadata.buildId)throw Error('更新包的工作台与后台构建不一致。');}
  await writeFile(join(stageApp,'proof.cloustra-update'),buffer,{mode:0o600});
  await writeFile(join(transactionDir,'payload.cloustra-update'),buffer,{mode:0o600});await writeFile(join(transactionDir,'public.pem'),publicKey,{mode:0o600});
  // Read our own ASAR-packaged code virtually, while keeping signed payload
  // archives and staging operations on the physical filesystem.
  for(const file of ['worker.mjs','transaction.mjs','delta.mjs','raw-fs.mjs','signing.mjs'])await writeFile(join(transactionDir,file),await readBundledFile(join(moduleRoot,file)),{mode:0o600});
  const swapBinary=join(transactionDir,'cloustra-swap');await cp(join(resourcesPath,'cloustra-swap'),swapBinary);await chmod(swapBinary,0o700);
  const config={mode:shellOnly?'runtime-only':'runtime',runtimePath:runtimePath(root),immutableHash,transactionDir,appPath,root,node,stageApp,stageDist,buildId:manifest.metadata.buildId,swapBinary,parentPid:process.pid,parentWaitMs:30000,healthTimeoutMs:30000};
  await validateTransactionConfig(config);const configPath=join(transactionDir,'config.json');await writeFile(configPath,JSON.stringify(config),{mode:0o600});await syncUpdateTree(transactionDir);
  return {...result,config,configPath,transactionRoot,nativeHelperChanged:manifest.changes.some(c=>c.root==='server'&&c.path.startsWith('native/'))};
 }catch(error){await rm(transactionDir,{recursive:true,force:true});throw error;}
}
