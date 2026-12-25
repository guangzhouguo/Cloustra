import {spawnSync} from 'node:child_process';
import {accessSync,closeSync,constants,existsSync,fstatSync,lstatSync,openSync,readFileSync} from 'node:fs';
import {dirname,isAbsolute,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {readRelease,readInstallation,runtimeEnvironment,assertRuntimeBuilds,assertStableBuild,privateRuntimePath as privatePath} from './release-lib.mjs';

const root=dirname(dirname(fileURLToPath(import.meta.url)));
// Local opt-in for the native app, whose login environment does not contain
// terminal-only orchestration flags. This file stores references, never keys.
function orchestrationStartup(release,env){
 if(release.channel!=='development')return {};
 const file=join(env.MAC_BUTLER_DATA_DIR,'orchestration-startup.json');
 let fd;
 try{fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
 catch(error){if(error.code==='ENOENT')return {};throw Error('无法安全读取本机多 Agent 启动配置。');}
 try{
  const directory=lstatSync(env.MAC_BUTLER_DATA_DIR),stat=fstatSync(fd),pathInfo=lstatSync(file);
  if(!directory.isDirectory()||!privatePath(env.MAC_BUTLER_DATA_DIR,directory)||
     !stat.isFile()||stat.nlink!==1||!privatePath(file,pathInfo)||stat.ino!==pathInfo.ino||stat.dev!==pathInfo.dev||stat.size>16384)throw Error();
  const path=z.string().min(1).max(4096).refine(value=>isAbsolute(value)&&!/[\r\n\0]/.test(value));
  const model=z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/);
  const config=z.object({version:z.literal(1),enabled:z.literal(true),codexBin:path,mainModel:model,workerModel:model,credentialFile:path,profilesFile:path,decisionTransport:z.enum(['json-v1','plugin-v1']).optional()}).strict().parse(JSON.parse(readFileSync(fd,'utf8')));
  accessSync(config.codexBin,constants.X_OK);
  for(const reference of [config.credentialFile,config.profilesFile]){
   const s=lstatSync(reference);
   if(!s.isFile()||!privatePath(reference,s)||s.nlink!==1)throw Error();
  }
  return {MAC_BUTLER_ORCHESTRATION_ENABLED:'1',MAC_BUTLER_CODE_TASKS_ENABLED:'1',
   MAC_BUTLER_ORCHESTRATION_CODEX:config.codexBin,MAC_BUTLER_CODE_MODEL:config.mainModel,
   MAC_BUTLER_CODE_WORKER_MODEL:config.workerModel,MAC_BUTLER_CODE_CREDENTIAL_FILE:config.credentialFile,
   MAC_BUTLER_CODE_PROFILES:config.profilesFile,...config.decisionTransport?{MAC_BUTLER_DSH_DECISION_TRANSPORT:config.decisionTransport}:{}};
 }catch{throw Error('本机多 Agent 启动配置无效，请检查格式、私有权限与现有凭据/合同路径；未更改正在运行的服务。');}
 finally{closeSync(fd);}
}
try{
 const release=existsSync(join(root,'dist/server/release-info.json'))?readRelease(join(root,'dist/server')):{channel:'stable'};
 if(process.env.BUTLER_NATIVE_CHANNEL){
  if(process.env.BUTLER_NATIVE_CHANNEL!==release.channel)throw Error('桌面入口与构建通道不一致，请重建对应的开发版或稳定版应用。');
  if(release.channel==='development')assertRuntimeBuilds(root);
  else if(process.platform==='win32')assertStableBuild(root);
  else if(process.platform==='darwin'&&root.endsWith('.app/Contents/Resources/app')){
   if(!readInstallation(root,release))throw Error('缺少稳定版安装标记。 Missing Mac installation receipt.');
   // Keep portable.sh's optional signed product binding. It already verifies
   // both inventories when present. Unsigned descriptors are never accepted.
   const {readPackageProduct}=await import('./product-package-lib.mjs');
   if(!readPackageProduct(root))assertStableBuild(root);
  }
 }
 const env=runtimeEnvironment(root,release,process.env,{desktop:!!process.env.BUTLER_NATIVE_CHANNEL});
 Object.assign(env,orchestrationStartup(release,env));
 const run=name=>{
  const result=spawnSync(process.execPath,[join(root,'scripts',name),...(name==='lifecycle.mjs'?['start']:[])],{cwd:root,env,stdio:'inherit',windowsHide:true});
  if(result.error)throw result.error;
  if(result.status!==0)throw Error(`${name} exited ${result.status??result.signal}`);
 };
 run('lifecycle.mjs');
 // An optional app-scoped TCP uplink has its own lifecycle on Linux; accepted
 // business work remains owned by the existing backend.
 if(process.platform==='linux'&&release.channel==='development'){
  const recovery=spawnSync('/usr/bin/python3',[join(root,'scripts/computer-tunnel-recovery.py'),root,'--launch'],{cwd:root,env,stdio:'ignore',timeout:10000});
  if(recovery.error||recovery.status!==0)console.warn('连接恢复监测暂不可用；本机后台继续运行。');
 }
 // Development uses only its own explicitly enabled computer connector (owned by the server).
 // Never resume the stable installation’s legacy cloud login process.
 if(release.channel==='stable'&&process.platform!=='win32')run('cloud-inbox-login.mjs');
}catch(error){console.error(error.message);process.exitCode=1;}
