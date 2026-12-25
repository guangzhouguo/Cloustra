import {copyFileSync,cpSync,existsSync,lstatSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {secureDirectory} from '../../shared/private-files.mjs';

export function windowsCodeSandbox(root:string,files:string[],args:string[],project?:{dependencies:string;temp:string}){
 const parent=dirname(resolve(root)),stage=mkdtempSync(join(parent,'.cloustra-check-'));
 const helper=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../../../.local/windows-owned-process/native/CloustraOwnedProcess.exe':'../../native/CloustraOwnedProcess.exe',import.meta.url));
 const name='Cloustra.Check.'+randomUUID().replaceAll('-',''),workspace=join(stage,'workspace'),temp=join(stage,'temp'),node=join(stage,'node.exe');
 const cleanup=()=>{
  spawnSync(helper,['--sandbox-cleanup',name],{windowsHide:true,stdio:'ignore',timeout:5000});
  if(dirname(resolve(stage))!==parent||!isAbsolute(stage)||lstatSync(stage).isSymbolicLink())throw Error('CODE_SANDBOX_CLEANUP_PATH_INVALID');
  rmSync(stage,{recursive:true,force:true});
 };
 try{
  secureDirectory(stage);mkdirSync(workspace);mkdirSync(temp);
  copyFileSync(realpathSync(process.execPath),node);
  for(const file of files){
   const source=resolve(root,file),part=relative(resolve(root),source);
   if(isAbsolute(part)||part==='..'||part.startsWith('..'+sep))throw Error('CODE_SANDBOX_PATH_INVALID');
   if(!existsSync(source))continue;
   const info=lstatSync(source);if(!info.isFile()||info.isSymbolicLink())throw Error('CODE_SANDBOX_FILE_INVALID');
   const target=join(workspace,part);mkdirSync(dirname(target),{recursive:true});copyFileSync(source,target);
  }
  let childArgs=args;
  if(project){
   // Copy dependencies, so no container ACL is ever granted on the source tree.
   const deps=join(workspace,'node_modules');cpSync(project.dependencies,deps,{recursive:true,dereference:false,filter:path=>{if(lstatSync(path).isSymbolicLink())throw Error('CODE_SANDBOX_DEPENDENCY_LINK');return true;}});
   childArgs=args.map(arg=>arg.startsWith(project.dependencies+sep)||arg.startsWith(project.dependencies+'/')?join(deps,relative(project.dependencies,arg)):arg);
   mkdirSync(join(workspace,'.local/test-vite-cache'),{recursive:true});
  }
  // Deny child spawning before libuv enters its unsupported AppContainer pipe
  // path. Windows still enforces the same restriction at token level; Node's
  // permission checks are only an early, readable error, not the OS boundary.
  const config=join(stage,'sandbox.json');writeFileSync(config,JSON.stringify({Name:name,Root:stage,Workspace:workspace,Temp:temp,Executable:node,Args:['--preserve-symlinks','--preserve-symlinks-main',...childArgs],Parent:process.pid,Project:!!project,Timeout:project?180000:12000}));
  const nodeOptions=project?'--preserve-symlinks --preserve-symlinks-main --permission --allow-fs-read=* --allow-fs-write=* --allow-worker --allow-addons':undefined;
  return {command:helper,args:['--sandbox',config],env:{SystemRoot:process.env.SystemRoot||'C:\\Windows',WINDIR:process.env.WINDIR||'C:\\Windows',PATH:stage,TEMP:temp,TMP:temp,HOME:temp,USERPROFILE:temp,APPDATA:temp,LOCALAPPDATA:temp,TZ:'UTC',LANG:'C',CI:'1',...(nodeOptions?{NODE_OPTIONS:nodeOptions}:{})},cleanup};
 }catch(error){cleanup();throw error;}
}
