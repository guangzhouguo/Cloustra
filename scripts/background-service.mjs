import {spawn,execFileSync,execFile} from 'node:child_process';
import {promisify,isDeepStrictEqual} from 'node:util';
import {existsSync,lstatSync,mkdirSync,readFileSync,writeFileSync,renameSync,rmSync} from 'node:fs';
import {dirname,join,resolve,isAbsolute} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {assertRuntimeBuilds} from './release-lib.mjs';
const execute=promisify(execFile);
const projectRoot=dirname(dirname(fileURLToPath(import.meta.url)));
const label='local.cloustra.development.background';
const target=()=>`gui/${process.getuid()}/${label}`;
const domain=()=>`gui/${process.getuid()}`;
const cleanEnvironment=home=>({HOME:home,PATH:`${dirname(process.execPath)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,LANG:'zh_CN.UTF-8',BUTLER_DEV_PORT:'4327'});
export function serviceDefinition({root=projectRoot,home=homedir(),node=process.execPath}={}){
 if(![root,home,node].every(value=>isAbsolute(value)&&!/[\0\r\n]/.test(value)))throw Error('后台路径必须为绝对路径。');
 const server=assertRuntimeBuilds(root);
 if(server.channel!=='development')throw Error('此守护只适用于主开发版。');
 return {Label:label,ProgramArguments:[node,join(root,'scripts/background-service.mjs'),'run'],WorkingDirectory:root,
  EnvironmentVariables:cleanEnvironment(home),ProcessType:'Interactive',RunAtLoad:true,KeepAlive:true,ThrottleInterval:10,
  StandardOutPath:join(root,'.local/development/background-service.log'),StandardErrorPath:join(root,'.local/development/background-service.log')};
}
const launchctl=(...args)=>execFileSync('/bin/launchctl',args,{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:10000});
function loadedAgent(){try{return launchctl('print',target());}catch(error){if(error.status===113)return null;throw error;}}
export function assertLoadedAgent(output,definition,file){
 const field=name=>{const matches=[...output.matchAll(new RegExp('^\\t'+name+' = (.*)$','gm'))];return matches.length===1?matches[0][1]:null;};
 const argumentBlocks=[...output.matchAll(/^\targuments = \{\n([\s\S]*?)^\t\}/gm)];
 const args=argumentBlocks.length===1?argumentBlocks[0][1].split('\n').filter(Boolean).map(line=>line.startsWith('\t\t')?line.slice(2):null):null;
 if(field('path')!==file||field('program')!==definition.ProgramArguments[0]||field('working directory')!==definition.WorkingDirectory||JSON.stringify(args)!==JSON.stringify(definition.ProgramArguments))throw Error('已加载的后台服务身份不符，未停止或替换。');
}
function ownAgent(file,definition){
 const stat=lstatSync(file);if(stat.isSymbolicLink()||!stat.isFile()||stat.uid!==process.getuid())throw Error('后台启动项身份不符，未覆盖。');
 const value=JSON.parse(execFileSync('/usr/bin/plutil',['-convert','json','-o','-',file],{encoding:'utf8'}));
 if(value.Label!==label||value.WorkingDirectory!==definition.WorkingDirectory||value.ProgramArguments?.length!==3||value.ProgramArguments[1]!==definition.ProgramArguments[1]||value.ProgramArguments[2]!=='run')throw Error('已有其他后台启动配置，未覆盖。');
 return value;
}
function atomicPlist(file,value){
 const temporary=file+`.${process.pid}.tmp`;
 try{writeFileSync(temporary,JSON.stringify(value),{mode:0o600,flag:'wx'});execFileSync('/usr/bin/plutil',['-convert','xml1',temporary]);renameSync(temporary,file);}
 finally{rmSync(temporary,{force:true});}
}
export function installBackgroundService({root=projectRoot,home=homedir(),node=process.execPath}={}){
 if(process.platform!=='darwin')throw Error('后台登录守护需要 macOS。');
 const definition=serviceDefinition({root,home,node});
 const directory=join(home,'Library/LaunchAgents'),file=join(directory,label+'.plist');
 mkdirSync(directory,{recursive:true,mode:0o700});mkdirSync(join(root,'.local/development'),{recursive:true,mode:0o700});
 const old=existsSync(file)?ownAgent(file,definition):null,loaded=loadedAgent();
 if(!old&&loaded)throw Error('已有同名后台服务但没有本应用配置，未覆盖。');
 if(loaded)assertLoadedAgent(loaded,old,file);
 if(old&&loaded&&isDeepStrictEqual(old,definition))return file;
 const original=old?readFileSync(file):null;
 if(loaded)launchctl('bootout',target());
 try{atomicPlist(file,definition);launchctl('bootstrap',domain(),file);}
 catch(error){
  if(original)writeFileSync(file,original,{mode:0o600});else rmSync(file,{force:true});
  if(original&&loaded){try{launchctl('bootstrap',domain(),file);}catch{/* Preserve the previous plist for recovery. */}}
  throw error;
 }
 return file;
}
async function run(){
 const definition=serviceDefinition();
 const env=definition.EnvironmentVariables,paused=join(projectRoot,'.local/development/background-paused');
 const maintenance=join(projectRoot,'.local/development Updates/active.json');
 let stopped=false,timer,request,power,last='';
 const releasePower=()=>{power?.kill('SIGTERM');power=undefined;};
 const stop=()=>{stopped=true;clearTimeout(timer);request?.abort();releasePower();};
 process.once('SIGTERM',stop);process.once('SIGINT',stop);
 const tick=async()=>{
  if(stopped)return;request=new AbortController();let healthy=false,message='';
  try{
   const result=await execute(process.execPath,[join(projectRoot,'scripts/lifecycle.mjs'),'ensure'],{cwd:projectRoot,env,signal:request.signal,timeout:30000,maxBuffer:16384});
   message=result.stdout.trim();healthy=Boolean(message)&&!existsSync(paused);
  }catch(error){if(stopped)return;message=String(error.stderr||error.message).slice(0,2000);}
  if(stopped)return;
  if(healthy&&!power){
   // -s applies only on AC power. It does not block explicit sleep or change system settings.
   const child=spawn('/usr/bin/caffeinate',['-s','-w',String(process.pid)],{stdio:'ignore'});power=child;
   child.on('error',()=>{if(power===child)power=undefined;});child.once('close',()=>{if(power===child)power=undefined;});
  }else if(!healthy)releasePower();
  if(message&&!existsSync(maintenance)&&message!==last){console.log(new Date().toISOString(),message);last=message;}
  timer=setTimeout(()=>void tick(),15000);
 };
 await tick();
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 process.umask(0o077);
 try{
  const action=process.argv[2];
  if(action==='install'){console.log('云舱开发版后台守护已安装：',installBackgroundService());}
  else if(action==='run'){await run();}
  else if(action==='status'){
   const file=join(homedir(),'Library/LaunchAgents',label+'.plist'),loaded=loadedAgent(),installed=existsSync(file);
   if(loaded){if(!installed)throw Error('已加载后台的配置身份无法确认。');assertLoadedAgent(loaded,ownAgent(file,serviceDefinition()),file);}
   console.log(JSON.stringify({installed,registered:!!loaded,paused:existsSync(join(projectRoot,'.local/development/background-paused'))}));
  }
  else throw Error('用法：node scripts/background-service.mjs install|status|run');
 }catch(error){console.error(error.message);process.exitCode=1;}
}
