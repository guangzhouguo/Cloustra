import {existsSync,lstatSync,readFileSync,accessSync,constants} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {applicationExecutable,resourcesDirectory} from '../native/desktop/updates/layout.mjs';
import {parseDeepLink} from '../native/desktop/host.mjs';
import {prepareLinuxDesktopSandbox} from './linux-desktop-sandbox.mjs';
import {startIndependent} from '../native/desktop/updates/independent-process.mjs';

export function findDevelopmentApp(root,{platform=process.platform,arch=process.arch,env=process.env}={}){
 if(platform==='win32'){
  const candidates=[];
  if(env.LOCALAPPDATA)candidates.push(join(env.LOCALAPPDATA,'Programs/Cloustra Development'));
  try{const release=JSON.parse(readFileSync(join(root,'dist/server/release-info.json'),'utf8'));if(/^[A-Za-z0-9-]+$/.test(release.buildId))candidates.push(join(root,'.local/windows-build',release.buildId,'Cloustra Development-win32-x64'));}catch{}
  for(const directory of candidates){const executable=join(directory,'Cloustra.exe');if(!existsSync(executable))continue;const config=JSON.parse(readFileSync(join(directory,'resources/cloustra-host.json'),'utf8'));if(config.layout==='windows-resources-v1')return {directory,executable};}
  throw Error('未找到 Windows 云舱开发版。请先运行 npm run build 和 npm run package:windows。');
 }
 const name='云舱 Cloustra·开发版';
 const candidates=platform==='darwin'
  ?[join(root,'.local/desktop-build',`${name}-darwin-${arch}`,name+'.app'),join(root,'.local',name+'.app')]
  :platform==='linux'?[join(root,'.local/desktop-build',name+'-linux-'+arch)]:[];
 for(const directory of candidates){
  const config=join(resourcesDirectory(directory,platform),'cloustra-host.json');
  if(!existsSync(config))continue;
  const host=JSON.parse(readFileSync(config,'utf8'));
  if(host.root!==root)throw Error('统一应用绑定了其他源码目录，未启动。');
  const executable=applicationExecutable(directory,platform);
  try{accessSync(executable,constants.X_OK);}catch{continue;}
  return {directory,executable};
 }
 throw Error('未找到本机统一云舱开发版。请先运行 npm run app:development -- --update-public-key <public.pem>。');
}
export function pendingDesktopRuntime(root){
 const pointer=join(root,'.local/pending-desktop-runtime.json');
 let stat;
 try{stat=lstatSync(pointer);}catch(error){if(error.code==='ENOENT')return;throw error;}
 if(!stat.isFile()||stat.uid!==process.getuid()||(stat.mode&0o077))throw Error('Invalid pending module record');
 const path=JSON.parse(readFileSync(pointer,'utf8')).packagePath;
 if(typeof path!=='string'||!path.startsWith('/')||/[\r\n\0]/.test(path)||!path.endsWith('.cloustra-update'))throw Error('Invalid module package path');
 return path;
}
export async function openDevelopmentApp(root,args=[]){
 if(args.some(value=>!parseDeepLink(value)))throw Error('仅接受 macbutler-dev://app/ 应用链接。');
 const app=findDevelopmentApp(root),{env}=await prepareLinuxDesktopSandbox(app.directory);
 delete env.NODE_TEST_CONTEXT;
 if(process.platform==='linux')await startIndependent('desktop',app.executable,args,{cwd:root,env,stdio:'ignore'});
 else{
 const update=process.platform==='darwin'&&!args.length?pendingDesktopRuntime(root):undefined;
 const child=process.platform==='darwin'?spawn('/usr/bin/open',update?['-a',app.directory,update]:[app.directory,...(args.length?['--args',...args]:[])],{env,stdio:'ignore'}):spawn(app.executable,args,{cwd:app.directory,env,detached:true,windowsHide:true,stdio:'ignore'});
  await new Promise((done,fail)=>{child.once('spawn',done);child.once('error',fail);});child.unref();
 }
 console.log('已启动云舱 Cloustra·开发版。');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{await openDevelopmentApp(dirname(dirname(fileURLToPath(import.meta.url))),process.argv.slice(2));}
 catch(error){console.error(error.message);process.exitCode=1;}
}
