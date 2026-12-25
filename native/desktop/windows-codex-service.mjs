import {execFile} from 'node:child_process';
import {access,readFile} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {promisify} from 'node:util';

const run=promisify(execFile);
const version='0.165.0-alpha.1.2';

/** Prepare the already-installed shared service. No installer, shell or login-file access. */
export async function prepareWindowsCodexService({
 platform=process.platform,localAppData=process.env.LOCALAPPDATA,environment=process.env,
 read=readFile,check=access,execute=run,background=false,
}={}){
 if(platform!=='win32')return {ready:false,reason:'not-windows'};
 if(!localAppData||!isAbsolute(localAppData))return {ready:false,reason:'missing-package'};
 const modules=join(localAppData,'Programs','Cloustra Codex Service',version,'node_modules','@openai');
 const packageRoot=join(modules,'codex');
 const executable=join(modules,'codex-win32-x64','vendor','x86_64-pc-windows-msvc','bin','codex.exe');
 try{
  const metadata=JSON.parse(await read(join(packageRoot,'package.json'),'utf8'));
  if(metadata.name!=='@openai/codex'||metadata.version!==version)return {ready:false,reason:'unsupported-package'};
  await check(executable);
 }catch{return {ready:false,reason:'missing-package'};}
 const env={...environment,CODEX_MANAGED_PACKAGE_ROOT:packageRoot,CODEX_MANAGED_BY_NPM:'1'};
 for(const key of ['NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE'])delete env[key];
 try{
  const started=execute(executable,['app-server','daemon','start'],{env,windowsHide:true,timeout:30000,maxBuffer:65536});
  if(background){
   // Only the pinned executable has been verified here. The bridge still checks
   // actual connectivity and handles recovery before it allows sending.
   void started.catch(()=>console.warn('Codex 共享服务启动失败，请在功能状态中检查连接。'));
   return {ready:false,starting:true,executable};
  }
  await started;
  return {ready:true,executable};
 }catch{
  // Local tools remain usable; capability checks report the unavailable connection.
  return {ready:false,reason:'startup-failed'};
 }
}
