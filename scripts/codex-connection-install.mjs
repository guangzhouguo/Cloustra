#!/usr/bin/env node
import {execFile} from 'node:child_process';
import {mkdir,readFile,writeFile,chmod,rm,cp,mkdtemp,rename,lstat,open} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,dirname,basename,resolve,relative,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {discoverCodex,codexCliEnv,defaultCodexExecutable,resolveCodexExecutable} from './codex-discovery.mjs';
import {agentLauncher,connectionAgent,sharedBridgeDirectory,managedLauncher,privateFile} from './codex-connection-paths.mjs';
const execute=promisify(execFile),root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const runtimeRevision=20;
const runtimeFiles=['codex-desktop-sidecar.mjs','codex-desktop-relay.mjs','codex-discovery.mjs','codex-native-proxy.mjs','codex-native-routing.mjs','codex-native-permissions.mjs'];
const quote=s=>`'${s.replaceAll("'","'\\''")}'`;
export function desktopOpenEntry({desktop,executable,launcher}){
 return `#!/bin/sh\nif /bin/ps -U "$(/usr/bin/id -u)" -x -o comm= | /usr/bin/grep -F -x -- ${quote(executable)} >/dev/null; then\n  printf '%s\\n' 'Codex 正在运行。请完成当前任务、正常退出 Codex 后，再运行此入口。'\n  exit 0\nfi\nexec /usr/bin/open -a ${quote(desktop)} --env ${quote('CODEX_CLI_PATH='+launcher)} "$@"\n`;
}
const xml=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function renderLauncher({node,script,dataDir,codexExecutable:executable=defaultCodexExecutable}){
 // The shell becomes the official CLI. The transport sidecar is a child, not
 // an ancestor of native tool processes; all original signature checks remain.
 return `#!/bin/sh
unset NODE_OPTIONS NODE_PATH
export MAC_BUTLER_CODEX_CLI=${quote(executable)}
if [ -x ${quote(node)} ] && [ -f ${quote(script)} ]; then
  if plan=$(${quote(node)} ${quote(script)} prepare ${quote(dataDir)} "$$" "$@"); then
    if endpoint=$(${quote(node)} ${quote(script)} endpoint "$plan" "$$"); then
      exec 3<&0 4>&1
      ${quote(node)} ${quote(script)} serve "$plan" "$$" <&3 >&4 3<&- 4>&- &
      sidecar=$!
      if ${quote(node)} ${quote(script)} ready "$plan" "$$" "$sidecar"; then
        exec 0</dev/null 1>/dev/null 3<&- 4>&-
        export CODEX_CLI_PATH=${quote(executable)}
        exec ${quote(executable)} "$@" --listen "$endpoint"
      fi
      kill "$sidecar" 2>/dev/null || :
      wait "$sidecar" 2>/dev/null || :
      exec 3<&- 4>&-
    fi
  fi
fi
export CODEX_CLI_PATH=${quote(executable)}
exec ${quote(executable)} "$@"
`;
}
const nativeLaunchctl=async args=>{try{return (await execute('/bin/launchctl',args,{timeout:5000,maxBuffer:8192})).stdout.trim();}catch(e){if(args[0]==='getenv'&&e.code===1)return '';throw e;}};
export function connectionOptions(input={}){
 const value={home:homedir(),root,node:process.execPath,env:process.env,launchctl:nativeLaunchctl,readAgentLauncher:agentLauncher,...input};
 // dataDir is retained as an explicit programmatic override, never inferred from the channel's database directory.
 const dataDir=resolve(input.bridgeDir??input.dataDir??sharedBridgeDirectory(value.home));
 return {...value,dataDir,launcher:join(dataDir,'codex-launch/codex'),agent:connectionAgent(value.home)};
}
async function directory(path){
 await mkdir(path,{recursive:true,mode:0o700});const info=await lstat(path);
 if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==process.getuid())throw Error('共享连接目录必须属于当前用户且不能是符号链接。');
 await chmod(path,0o700);
}
async function atomic(path,content,mode=0o600){
 const temp=path+'.'+randomUUID()+'.tmp';let file;
 try{file=await open(temp,'wx',mode);await file.writeFile(content);await file.sync();await file.close();file=undefined;await rename(temp,path);}
 finally{await file?.close();await rm(temp,{force:true});}
}
/** Copy only public relay code and ws. Running desktops keep their immutable runtime version. */
async function runtimeSource(o){
 const ws=realpathSync(join(o.root,'node_modules/ws'));
 const source=await Promise.all(runtimeFiles.map(name=>readFile(join(o.root,'scripts',name))));
 const version=createHash('sha256').update(Buffer.concat(source)).update(await readFile(join(ws,'package.json'))).digest('hex').slice(0,24);
 let builtAt;
 // The packaged relay root is dist/server/codex-connection, while source
 // checkouts use the project root. Both read the same release manifest.
 for(const manifest of [join(o.root,'dist/server/release-info.json'),join(o.root,'../release-info.json')]){
  try{const release=JSON.parse(await readFile(manifest,'utf8'));if(typeof release.builtAt==='string'&&Number.isFinite(Date.parse(release.builtAt)))builtAt=release.builtAt;break;}catch(error){if(error.code!=='ENOENT')throw error;}
 }
 return {ws,source,version,builtAt};
}
async function prepareRuntime(o,snapshot){
 const {ws,source,version,builtAt}=snapshot??await runtimeSource(o);
 const parent=join(o.dataDir,'runtime');await directory(parent);
 // A new private version avoids replacing modules used by a running desktop.
 const folder=await mkdtemp(join(parent,version+'-'));
 try{
  for(let index=0;index<runtimeFiles.length;index++)await writeFile(join(folder,runtimeFiles[index]),source[index],{mode:0o600,flag:'wx'});
  await mkdir(join(folder,'node_modules'),{mode:0o700});await cp(ws,join(folder,'node_modules/ws'),{recursive:true,dereference:true});
  const executable=realpathSync(o.node);
  const location=relative(realpathSync(o.root),executable);
  const bundledNode=!location.startsWith('..')&&!isAbsolute(location);
  // The bridge verifies the running executable. A separately downloaded Node
  // may have a versioned filename; pin it just like the bundled runtime.
  let node=executable;
  if(bundledNode||basename(executable)!=='node'){
   node=join(folder,'node');
   await cp(executable,node);await chmod(node,0o700);
  }
  return {folder,script:join(folder,'codex-desktop-sidecar.mjs'),node,builtAt};
 }catch(error){await rm(folder,{recursive:true,force:true});throw error;}
}
export async function installConnection(input={}){
 const o=connectionOptions(input);
 const codexExecutable=resolveCodexExecutable({dataDir:o.dataDir,env:o.env,fallback:o.fallback});
 if(!codexExecutable)throw Error(`未找到可用的 Codex 内核。请先安装独立版 Codex CLI，或设置 ${codexCliEnv} 指向它。`);
 const agent=o.readAgentLauncher(o.home),keys=['CODEX_CLI_PATH','CODEX_APP_SERVER_WS_URL','CODEX_APP_SERVER_FORCE_CLI'];
 const current=await Promise.all(keys.map(key=>o.launchctl(['getenv',key])));
 if(current[1]||current[2]||current[0]&&current[0]!==o.launcher&&!managedLauncher(current[0],agent))throw Error('已有其他 Codex 启动配置，未覆盖。请先恢复该配置后启用自动连接。');
 const oldAgent=privateFile(o.agent),previousLauncher=current[0]&&current[0]!==o.launcher?current[0]:agent&&agent!==o.launcher?agent:undefined;
 await directory(o.dataDir);await directory(dirname(o.launcher));await mkdir(dirname(o.agent),{recursive:true});
 const oldLauncher=privateFile(o.launcher),oldMarker=privateFile(join(o.dataDir,'codex-connection.json'),4096);
 const runtime=await prepareRuntime(o);
 const launcher=renderLauncher({node:runtime.node,script:runtime.script,dataDir:o.dataDir,codexExecutable});
 const desktop=discoverCodex({home:o.home,dataDir:o.dataDir,env:o.env}).bundle;
 const entry=join(o.dataDir,'codex-launch/open-codex.command');
 const plist=`<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>com.macbutler.codex-connection</string><key>ProgramArguments</key><array><string>/bin/launchctl</string><string>setenv</string><string>CODEX_CLI_PATH</string><string>${xml(o.launcher)}</string></array><key>RunAtLoad</key><true/></dict></plist>\n`;
 let touched=false;
 try{
  await atomic(o.launcher,launcher,0o700);
  if(desktop){
   const executable=discoverCodex({home:o.home,dataDir:o.dataDir,env:o.env}).desktop;
   await atomic(entry,desktopOpenEntry({desktop,executable,launcher:o.launcher}),0o700);
  }
  await atomic(o.agent,plist);touched=true;
  await o.launchctl(['bootout',`gui/${process.getuid()}`,o.agent]).catch(()=>{});
  await o.launchctl(['bootstrap',`gui/${process.getuid()}`,o.agent]);
  await o.launchctl(['setenv','CODEX_CLI_PATH',o.launcher]);
  const previous=oldMarker?JSON.parse(oldMarker):{};
  await atomic(join(o.dataDir,'codex-connection.json'),JSON.stringify({version:1,transportVersion:4,runtimeRevision,mode:'desktop-relay',runtime:runtime.folder,runtimeBuiltAt:runtime.builtAt,previousLauncher:previousLauncher??previous.previousLauncher}));
 }catch(error){
  if(touched){
   await o.launchctl(['bootout',`gui/${process.getuid()}`,o.agent]).catch(()=>{});
   if(oldAgent){await atomic(o.agent,oldAgent);await o.launchctl(['bootstrap',`gui/${process.getuid()}`,o.agent]).catch(()=>{});}else await rm(o.agent,{force:true});
   if(await o.launchctl(['getenv','CODEX_CLI_PATH'])===o.launcher)await o.launchctl(current[0]?['setenv','CODEX_CLI_PATH',current[0]]:['unsetenv','CODEX_CLI_PATH']);
  }
  if(oldLauncher)await atomic(o.launcher,oldLauncher,0o700);else await rm(o.launcher,{force:true});
  // A desktop could have started while launchctl was being updated. Keep its
  // immutable runtime even if setup rolls back; never delete files under it.
  if(!touched)await rm(runtime.folder,{recursive:true,force:true});throw error;
 }
 const previousLauncherMissing=!!previousLauncher&&!await lstat(previousLauncher).then(s=>s.isFile()).catch(()=>false);
 return {installed:true,previousLauncherMissing,launcher:o.launcher,agent:o.agent,entry:desktop?entry:null,bridgeDir:o.dataDir,restartRequired:true,message:'共享连接入口已安装。请完成任务并正常退出 Codex，再运行“打开 Codex”入口；连接验证通过后才会启用发送。'};
}
/** Monotonic upgrade of our already installed transport. No launchctl writes,
 * native app restart, settings changes or replacement of a running runtime. */
export async function refreshConnectionRuntime(input={}){
 const o=connectionOptions(input),path=join(o.dataDir,'codex-connection.json');
 const bytes=privateFile(path,4096),old=bytes?JSON.parse(bytes):null;
 if(old?.version!==1||old.mode!=='desktop-relay'||(old.transportVersion??3)>4||(old.transportVersion===4&&(old.runtimeRevision??0)>runtimeRevision)||typeof old.runtime!=='string'||!privateFile(o.launcher))return {updated:false};
 const location=relative(join(o.dataDir,'runtime'),old.runtime);
 if(!location||location.startsWith('..')||isAbsolute(location))return {updated:false};
 const current=await Promise.all(['CODEX_CLI_PATH','CODEX_APP_SERVER_WS_URL','CODEX_APP_SERVER_FORCE_CLI'].map(k=>o.launchctl(['getenv',k])));
 if(current[0]!==o.launcher||current[1]||current[2])return {updated:false};
 // Runtime folders already carry a digest of all copied modules and ws's
 // version. A packaged code change must not depend on a manual revision bump.
 const snapshot=await runtimeSource(o);
 if(Number.isFinite(Date.parse(old.runtimeBuiltAt))&&(!snapshot.builtAt||Date.parse(snapshot.builtAt)<Date.parse(old.runtimeBuiltAt)))return {updated:false};
 if(old.transportVersion===4&&old.runtimeRevision===runtimeRevision&&basename(old.runtime).startsWith(snapshot.version+'-'))return {updated:false};
 const codexExecutable=resolveCodexExecutable({dataDir:o.dataDir,env:o.env,fallback:o.fallback});if(!codexExecutable)throw Error('原生内核未找到，未更换现有连接。');
 const previous=privateFile(o.launcher),runtime=await prepareRuntime(o,snapshot);
 try{
  await atomic(o.launcher,renderLauncher({node:runtime.node,script:runtime.script,dataDir:o.dataDir,codexExecutable}),0o700);
  await atomic(path,JSON.stringify({...old,transportVersion:4,runtimeRevision,runtime:runtime.folder,runtimeBuiltAt:runtime.builtAt}));
 }catch(error){await atomic(o.launcher,previous,0o700);throw error;}
 return {updated:true,restartRequired:true};
}
export async function uninstallConnection(input={}){
 const o=connectionOptions(input),agent=o.readAgentLauncher(o.home);
 if(agent&&agent!==o.launcher)throw Error('当前登录入口不属于这份共享连接，未移除。');
 await o.launchctl(['bootout',`gui/${process.getuid()}`,o.agent]).catch(()=>{});
 if(await o.launchctl(['getenv','CODEX_CLI_PATH'])===o.launcher)await o.launchctl(['unsetenv','CODEX_CLI_PATH']);
 await rm(o.agent,{force:true});await rm(join(o.dataDir,'codex-connection.json'),{force:true});
 const executable=resolveCodexExecutable({dataDir:o.dataDir,env:o.env})??defaultCodexExecutable;
 await directory(dirname(o.launcher));await atomic(o.launcher,`#!/bin/sh\nexec ${quote(executable)} "$@"\n`,0o700);
 return {installed:false,message:'已恢复普通启动。正常退出并重新打开 Codex 后生效。'};
}
if(process.argv[1]&&realpathSync(process.argv[1])===fileURLToPath(import.meta.url)){
 const action=process.argv[2];
 if(process.platform!=='darwin'||!['install','uninstall'].includes(action)){process.stderr.write('用法（macOS）：install | uninstall\n');process.exitCode=1;}
 else if(action==='install'){
  process.stderr.write('云舱仅直连 Codex 共享守护进程，已停用旧中继安装。\n');process.exitCode=1;
 }
 else uninstallConnection().then(result=>process.stdout.write(JSON.stringify(result,null,2)+'\n')).catch(error=>{process.stderr.write(error.message+'\n');process.exitCode=1;});
}
