import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,readFile,realpath,rename,unlink,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {isAbsolute,join,dirname,delimiter,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {connectCloud} from './network/cloud.mjs';
import {prepareWindowsCodexService} from './windows-codex-service.mjs';
import {homedir} from 'node:os';
import {codexDaemonEnvironment,desktopCodexBinary} from './codex-network.mjs';

const run=promisify(execFile);
// Closing the last window and Cmd-Q can both request termination. Hold every
// request until the desktop has finished publishing its exit to native Codex.
export function desktopQuitHandler(cleanup,exit){
 let pending;
 return event=>{
  event.preventDefault();
  pending??=Promise.resolve().then(cleanup)
   .catch(()=>console.warn('云舱桌面退出清理未完成。')).finally(exit);
  return pending;
 };
}

// Only the unified, interactive desktop owns this signal. The host service can
// remain alive after Cmd-Q, and an update smoke window uses its own profile.
export async function openNativeDesktopPresence(profile){
 const path=join(profile,'native-desktop-presence.json');
 await mkdir(profile,{recursive:true,mode:0o700});
 async function publish(state){
  const temp=path+'.'+randomUUID()+'.tmp';
  try{
   await writeFile(temp,JSON.stringify({version:1,...state}),{flag:'wx',mode:0o600});
   await rename(temp,path);
  }finally{await unlink(temp).catch(error=>{if(error.code!=='ENOENT')throw error;});}
 }
 await publish({active:true,pid:process.pid});
 let closing;
 return ()=>closing??=publish({active:false});
}

export async function showUpdateResult(transactionRoot,showMessage){
 const path=join(transactionRoot,'last-result.json');
 try{
  const result=JSON.parse(await readFile(path,'utf8'));
  if(result.status==='rolled-back')showMessage('上次更新未能完成，已恢复原版本。恢复材料仍保留在本机。');
  await unlink(path);
 }catch(error){
  if(error.code!=='ENOENT')console.warn('无法读取或清理上次更新通知。');
 }
}

async function startState(host){
 try{return [await host.start()||'本机后台已就绪',true];}
 catch(error){return [error.message,false];}
}
export async function startBrowserWithHost(host,createBrowser,prompt){
 // Like the previous Mac installer, never give the workbench or its browser
 // bridge to a listener on 4317 before lifecycle has verified the host.
 if(process.platform==='darwin'&&host?.channel==='stable'){
  const ready=await startHostWithRecovery(host,prompt??(error=>{throw error;}));
  if(!ready)return null;
  const browser=await createBrowser();
  browser.setHostState(typeof ready==='string'?ready:'本机后台已就绪',true);
  return browser;
 }
 // Begin window creation first, but don't serialize Node startup behind shell.html.
 const opening=createBrowser();
 const state=host&&startState(host);
 const browser=await opening;
 if(state)void state.then(result=>browser.setHostState(...result));
 return browser;
}
export async function refreshDesktopHost(host,browser){
 browser.setHostState(...await startState(host));
}
export async function ensureLinuxCodexDaemon(root,env,resolveProxy){
 if(process.platform!=='linux')return;
 const socket=join(env.CODEX_HOME||join(homedir(),'.codex'),'app-server-control','app-server-control.sock');
 if(env.MAC_BUTLER_CODEX_SOCKET && resolve(env.MAC_BUTLER_CODEX_SOCKET)!==resolve(socket))return;
 const bin=env.MAC_BUTLER_CODEX_BIN || 'codex';
 if(env.MAC_BUTLER_CODEX_BIN && !isAbsolute(bin))return '本机后台已就绪；请将 MAC_BUTLER_CODEX_BIN 设为 Codex CLI 的绝对路径。';
 let cliEnv;
 try{cliEnv=await codexDaemonEnvironment(env,{resolveProxy});}
 catch{return '本机后台已就绪；无法读取系统代理，未启动 Codex 共享后台。请检查系统网络代理后重试。';}
 try{
  // The CLI owns the startup lock and reuses a running daemon.
  cliEnv.PATH=cliEnv.PATH.split(delimiter).filter(isAbsolute).join(delimiter);
  await run(bin,['app-server','daemon','start'],{cwd:root,env:cliEnv,timeout:15000,maxBuffer:65536});
 }catch(error){
  return error.code==='ENOENT'?'本机后台已就绪；未找到 Codex CLI，请安装后重试。':'本机后台已就绪；Codex 共享守护进程启动失败，请在本机运行 codex app-server daemon start 查看原因。';
 }
}
export const LOCAL_HOME='http://127.0.0.1:4327/';
const macStableHome='http://127.0.0.1:4317/';
const invalidMacHost=()=>Error('正式版主机与应用不匹配，请重新安装完整应用。 Reinstall the complete application. The bundled host does not match this Mac release.');
async function checkMacBundle({root,node}){
 // app.asar contains Electron. Only its sibling app/ can supply real files
 // that the external Node process and the legacy update supervisor both see.
 const bundle=dirname(dirname(dirname(root)));
 if(!isAbsolute(root)||!bundle.endsWith('.app')||root!==join(bundle,'Contents/Resources/app')||node!==join(root,'runtime/bin/node'))throw invalidMacHost();
 const payload=join(await realpath(bundle),'Contents/Resources/app');
 for(const file of ['runtime/bin/node','scripts/release-lib.mjs','scripts/service-start.mjs','scripts/lifecycle.mjs']){
  if(await realpath(join(root,file))!==join(payload,file))throw invalidMacHost();
 }
}
// Use the lifecycle's resolver so installed and source desktops read the same
// private registration as their backend, including an explicit development port.
async function hostRuntime(config,environment){
 if(process.platform==='darwin'&&config.channel==='stable')await checkMacBundle(config);
 const {readRelease,readInstallation,runtimeEnvironment}=await import(pathToFileURL(join(config.root,'scripts/release-lib.mjs')).href);
 const release=readRelease(join(config.root,'dist/server'));
 if(release.channel!==(config.channel??'development'))throw Error('桌面入口与后台构建通道不一致。');
 if(release.channel==='stable'&&!readInstallation(config.root,release))throw Error('缺少稳定版安装标记。');
 return {release,env:runtimeEnvironment(config.root,release,environment,{desktop:true})};
}
export async function resolveHostRuntime(config,{environment=process.env}={}){
 const {release,env}=await hostRuntime(config,environment);
 return {...config,channel:release.channel,buildId:release.buildId,dataDir:env.MAC_BUTLER_DATA_DIR,homeURL:`http://127.0.0.1:${env.MAC_BUTLER_PORT??4317}/`};
}
export function createHost(config,{prepareSharedService=prepareWindowsCodexService,environment=process.env,resolveProxy,keychain=run}={}){
 if(!config||!isAbsolute(config.root??'')||!isAbsolute(config.node??''))throw Error('Host root and Node must be absolute paths');
 if(config.dataDir!==undefined&&!isAbsolute(config.dataDir))throw Error('Host data must be an absolute path');
 const {root,node,dataDir,buildId,channel='development',homeURL=LOCAL_HOME}=config;
 const macStable=process.platform==='darwin'&&channel==='stable';
 if(macStable&&(!dataDir||!buildId||homeURL!==macStableHome))throw invalidMacHost();
 let starting;
 async function execute(script,args=[]){
  let base=environment;
  if(macStable){
   // A complete application may have replaced this bundle since launch. Never
   // start or stop a different build, or follow a changed parent environment.
   const runtime=await hostRuntime({root,node,channel},{...environment,MAC_BUTLER_DATA_DIR:dataDir});
   if(runtime.release.buildId!==buildId||runtime.env.MAC_BUTLER_DATA_DIR!==dataDir||runtime.env.MAC_BUTLER_PORT!=='4317')throw invalidMacHost();
   base=runtime.env;
  }else{
   const release=JSON.parse(await readFile(join(root,'dist/server/release-info.json'),'utf8'));
   if(release.channel!==channel||channel!=='development'&&!(['win32','linux'].includes(process.platform)&&channel==='stable'))throw Error('桌面入口与后台构建通道不一致。');
  }
  const service=script==='service-start.mjs'?await prepareSharedService({background:channel==='development'}):undefined;
  const bins=[dirname(node),...(process.platform==='linux'?[join(homedir(),'.local/bin')]:[])];
  if(macStable)bins.push(join(base.HOME||homedir(),'.local/bin'),join(base.HOME||homedir(),'.npm-global/bin'),'/opt/homebrew/bin','/usr/local/bin');
  const env={...base,PATH:[...bins,base.PATH??(macStable?'/usr/bin:/bin':'')].join(delimiter),BUTLER_NATIVE_CHANNEL:channel};delete env.NODE_OPTIONS;delete env.NODE_PATH;
  if(macStable)delete env.ELECTRON_RUN_AS_NODE;
  // A signed desktop update can still be started from an older source launcher.
  if(process.platform==='darwin')env.MAC_BUTLER_CODEX_TRANSPORT='daemon';
  const binary=desktopCodexBinary(env,{service});
  if(binary)env.MAC_BUTLER_CODEX_BIN=binary;
  // The daemon and the authenticated local server have independent launch locks.
  // Keep daemon readiness separate from the local host's health/launchId checks.
  const warning=script==='service-start.mjs'?ensureLinuxCodexDaemon(root,env,resolveProxy):undefined;
  try{await run(node,[join(root,'scripts',script),...args],{windowsHide:true,cwd:root,env,timeout:120000,maxBuffer:1024*1024});}
  catch(error){
   if(script!=='service-start.mjs')throw Error('云舱后台停止失败，请重试。');
   if(/后台仍是旧版本/.test(error.stderr??''))throw Error('后台仍是旧版本。请选择“停止后台后重试”以启动当前版本。');
   throw Error(channel==='stable'?'本机后台暂时不可用':'云舱后台启动失败，请检查开发目录构建后重试。');
  }
  return warning;
 }
 return {homeURL,root,node,channel,dataDir,browserSourceConfig:join(dataDir??join(root,'.local','development'),'native-browser.json'),
  start(){return starting??=(execute('service-start.mjs').finally(()=>{starting=undefined;}));},
  stop:()=>execute('lifecycle.mjs',['stop']),
  connect:(signal,failed)=>connectLocal(homeURL,signal,failed),
  async pairingURL(){if(process.platform!=='darwin')return null;try{const {stdout}=await keychain('/usr/bin/security',['find-generic-password','-s',macStable?'com.macbutler.zcode':'com.macbutler.zcode.development','-a','remote-url','-w'],{timeout:10000,maxBuffer:16384});const url=stdout.trim();return validPairingURL(url)?url:null;}catch{return null;}}
 };
}
export async function connectLocal(homeURL,signal,failed,{fetch:request=fetch,connect=connectCloud}={}){
 const response=await request(new URL('api/bootstrap',homeURL).href,{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000),redirect:'error'});
 if(!response.ok)throw Error('本机后台暂时不可用');
 const {csrfToken}=await response.json();if(typeof csrfToken!=='string'||!csrfToken)throw Error('本机后台认证未就绪');
 const url=new URL('events',homeURL);url.protocol='ws:';url.searchParams.set('token',csrfToken);
 return connect({url:url.href,headers:{Origin:new URL(homeURL).origin}},signal,failed);
}
export function parseDeepLink(value,channel='development'){try{const url=new URL(value);return url.protocol===(channel==='stable'?'macbutler:':'macbutler-dev:')&&url.hostname==='app'&&!url.port&&!url.username&&!url.password&&!url.search&&!url.hash&&['butler','chatgpt','codex','zcode','paint'].includes(url.pathname.slice(1))?url.pathname.slice(1):null;}catch{return null;}}
export function validPairingURL(value){try{if(typeof value!=='string'||value.length>8192||/[\x00-\x20]/.test(value))return false;const url=new URL(value);return url.protocol==='https:'&&url.hostname==='zcode.z.ai'&&!url.port&&!url.username&&!url.password&&!url.hash&&url.pathname==='/remote/v4'&&['sid','hash'].every(key=>url.searchParams.getAll(key).length===1&&!!url.searchParams.get(key).trim());}catch{return false;}}
export async function startHostWithRecovery(host,prompt){
 let failure;
 for(;;){
  if(!failure)try{return await host.start() || true;}catch(error){failure=error;}
  const choice=await prompt(failure);if(choice==='quit')return false;
  if(choice==='restart')try{await host.stop();}catch(error){failure=error;continue;}
  failure=undefined;
 }
}
