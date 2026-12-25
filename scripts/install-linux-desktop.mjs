import {mkdir,writeFile,lstat,readFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {homedir} from 'node:os';
import {delimiter,dirname,isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {findDevelopmentApp} from './open-development-app.mjs';
import {prepareLinuxDesktopSandbox} from './linux-desktop-sandbox.mjs';
import {independentCommand,startIndependent} from '../native/desktop/updates/independent-process.mjs';
import {ensureLinuxCodexDaemon} from '../native/desktop/host.mjs';
import {desktopCodexBinary,sharedDesktopEnvironment} from '../native/desktop/codex-network.mjs';
import {execFileSync} from 'node:child_process';
import {accessSync,constants} from 'node:fs';

const marker='# Cloustra development launcher';
function desktopPath(value){
 if(!value.startsWith('/')||/[\0\r\n]/.test(value))throw Error('Desktop paths must be absolute single-line paths');
 // Desktop Entry Exec uses its own quoting rules and expands percent codes.
 return '"'+value.replace(/[%]/g,'%%').replace(/[\\"`$]/g,'\\$&')+'"';
}
export function linuxDesktopEntry(executable,icon){
 desktopPath(icon);
 return `${marker}\n[Desktop Entry]\nType=Application\nName=云舱 Cloustra·开发版\nComment=本机工作台与浏览器\nExec=${desktopPath(executable)} %U\nIcon=${icon}\nTerminal=false\nCategories=Development;Network;\nStartupWMClass=cloustra-development\nMimeType=x-scheme-handler/macbutler-dev;\n`;
}
async function openSharedCodex(root,args,background=false){
 if(args.some(value=>!isAbsolute(value)&&!/^[a-z][a-z0-9+.-]*:/i.test(value)))throw Error('仅支持打开文件或链接。');
 const env={...process.env,PATH:dirname(process.execPath)+delimiter+(process.env.PATH??'')};
 for(const key of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','NODE_PATH'])delete env[key];
 const desktop=['/usr/bin/chatgpt',...env.PATH.split(delimiter).filter(isAbsolute).map(dir=>join(dir,'chatgpt'))].find(path=>{
  try{accessSync(path,constants.X_OK);return true;}catch{return false;}
 });
 if(!desktop)throw Error('未找到 ChatGPT 桌面端。请先安装桌面端。');
 const bin=desktopCodexBinary(env);
 if(bin)env.MAC_BUTLER_CODEX_BIN=bin;
 const warning=await ensureLinuxCodexDaemon(root,env);
 if(warning)throw Error(warning);
 let shared;
 for(let attempt=0;!shared;attempt++){
  try{shared=sharedDesktopEnvironment(env);}
  catch(error){
   if(error.code!=='ENOENT'||attempt>=15)throw error;
   await delay(200);
  }
 }
 // Electron may focus an existing window. Only a rejected thread resume is
 // evidence of a writer conflict. Do not inspect another process's environment.
 if(background){
  for(const key of Object.keys(shared))if(/^(MAC_BUTLER_|BUTLER_|CLOUSTRA_|OPENAI_|CODEX_(API_KEY|ACCESS_TOKEN))/.test(key))delete shared[key];
  await startIndependent('shared-codex',desktop,[],{env:shared,stdio:'ignore'});
  return;
 }
 const command=independentCommand('shared-codex',desktop,args,shared);
 process.execve(command[0],command,shared);
}
export async function installLinuxDesktop(root,{home=homedir()}={}){
 if(process.platform!=='linux')throw Error('此安装入口仅用于 Linux。');
 const {directory}=findDevelopmentApp(root);
 const xdg=process.env.XDG_DATA_HOME;
 const dataHome=xdg&&isAbsolute(xdg)?xdg:join(home,'.local/share');
 const desktop=join(dataHome,'applications/cloustra-development.desktop');
 const launcher=join(home,'.local/bin/cloustra');
 const quote=value=>"'"+value.replace(/'/g,"'\\''")+"'";
 const {env}=await prepareLinuxDesktopSandbox(directory),sandbox=env.CHROME_DEVEL_SANDBOX?`export CHROME_DEVEL_SANDBOX=${quote(env.CHROME_DEVEL_SANDBOX)}\n`:'';
 const launch=`exec ${quote(process.execPath)} ${quote(join(root,'scripts/install-linux-desktop.mjs'))} --launch "$@"\n`;
 const contents=new Map([[desktop,linuxDesktopEntry(launcher,join(root,'native/desktop/launcher.png'))],[launcher,`#!/bin/sh\n${marker}\nunset ELECTRON_RUN_AS_NODE NODE_OPTIONS NODE_PATH\n${sandbox}${launch}`]]);
 const shared=join(dirname(desktop),'cloustra-codex.desktop');
 const command=desktopPath(process.execPath)+' '+desktopPath(join(root,'scripts/install-linux-desktop.mjs'))+' --shared-codex';
 contents.set(shared,`${marker}\n[Desktop Entry]\nType=Application\nName=云舱 · 共享 Codex\nComment=使用云舱的本机 Codex 服务打开 ChatGPT。首次切换前请完全退出 ChatGPT。\nExec=${command}\nIcon=chatgpt\nTerminal=false\nCategories=Development;\n`);
 for(const file of contents.keys()){
  let previous;try{previous=await lstat(file);}catch(error){if(error.code!=='ENOENT')throw error;}
  if(previous&&(previous.isSymbolicLink()||!previous.isFile()||previous.uid!==process.getuid()||!(await readFile(file,'utf8')).includes(marker)))throw Error(`已有其他启动入口，未覆盖：${file}`);
 }
 for(const [file,content]of contents){
  await mkdir(dirname(file),{recursive:true});await writeFile(file,content,{mode:file===launcher?0o755:0o644});
 }
 return {directory,desktop,launcher,shared};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  const root=dirname(dirname(fileURLToPath(import.meta.url)));
  if(process.argv.length===3&&process.argv[2]==='--prepare-sandbox')await prepareLinuxDesktopSandbox(findDevelopmentApp(root).directory);
  else if(process.argv[2]==='--shared-codex')await openSharedCodex(root,process.argv.slice(3));
  else if(process.argv.length===3&&process.argv[2]==='--open-shared')await openSharedCodex(root,[],true);
  else if(process.argv[2]==='--launch'){
   const {directory,executable}=findDevelopmentApp(root);
   const {env}=await prepareLinuxDesktopSandbox(directory);
   const binary=desktopCodexBinary(env);
   if(binary)env.MAC_BUTLER_CODEX_BIN=binary;
   const command=independentCommand('desktop',executable,process.argv.slice(3),env);
   process.execve(command[0],command,env);
  }
  else if(process.argv.length===2)console.log(JSON.stringify(await installLinuxDesktop(root),null,2));
  else throw Error('用法：install-linux-desktop.mjs [--prepare-sandbox | --shared-codex | --launch]');
 }
 catch(error){
  console.error(error.message);
  if(process.argv[2]==='--shared-codex'){
   const message=error.code==='ENOENT'?'未找到本机 Codex 共享服务。':error.message;
   try{execFileSync('/usr/bin/notify-send',['云舱 · 共享 Codex',message],{timeout:4000});}catch{}
  }
  process.exitCode=1;
 }
}
