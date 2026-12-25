import {createRequire} from 'node:module';
import {basename,dirname,join} from 'node:path';
import {readFile,realpath,stat} from 'node:fs/promises';
import {macOfficeSandbox} from './legacy-office.js';
import {kitName,kitModules,executable,officeRoot} from './office-paths.js';
import {officeCatalog} from './office-downloads.js';

const localRequire=createRequire(import.meta.url);
type Kit={cli:string;engine:string;modules?:string};
const json=async(file:string)=>JSON.parse(await readFile(file,'utf8'));

/** Resolve the same engine as the adapter. Reading readiness must never install software.
 * A managed install becomes visible to the next child, without mutating the host NODE_PATH. */
export async function macOfficeKit():Promise<Kit|undefined>{
 if(process.platform!=='darwin')return;
 try{
  const cli=await realpath(localRequire.resolve('@deepseek-ai/libreoffice-kit/cli'));
  const name=kitName(),version=officeCatalog().kit;
  let engine:string,modules:string|undefined;
  try{
   engine=dirname(await realpath(createRequire(cli).resolve(name+'/package.json')));
  }catch{
   const receipt=await json(join(officeRoot(),'kit','cloustra-install.json'));
   if(receipt.owner!=='cloustra'||receipt.id!=='kit'||receipt.version!==version)return;
   modules=await realpath(kitModules());
   engine=join(modules,name);
   if(await realpath(engine)!==engine)return;
  }
  const pkg=await json(join(engine,'package.json')),pre=await json(join(engine,'prebuilds.json'));
  if(pkg.name!==name||pkg.version!==version||pre.version!==version||pre.platform!=='darwin-'+process.arch||
     pre.engine?.executable!=='bin/libreoffice-kit'||!await executable(join(engine,'bin/libreoffice-kit'))||
     !(await stat(join(engine,'program/LibreOfficeDev.app/Contents/Resources'))).isDirectory())return;
  return {cli,engine,modules};
 }catch{return;}
}

export async function kitInvocation(kit:Kit,work:string,input:string,output:string,timeout:number,maxBytes:number){
 const root=await realpath(work),node=await realpath(process.execPath);
 // The CLI imports sibling JS dependencies (fontkit, fflate etc.). Keep
 // the read grant inside the dependency tree and away from app/user data.
 const dependencies=join(dirname(kit.cli),'../../..');
 if(basename(dependencies)!=='node_modules')throw Error('Unexpected OfficeKit dependency layout');
 const sandbox=macOfficeSandbox(node,root,[node,dependencies,kit.engine]);
 const args=[...sandbox.prefix,kit.cli,'convert','--input',input,'--output',output,
  '--timeout-ms',String(timeout),'--max-input-bytes',String(maxBytes),'--max-output-bytes',String(maxBytes),
  '--max-archive-entries','10000','--max-uncompressed-bytes',String(200*1024*1024)];
 const env:NodeJS.ProcessEnv={HOME:root,TMPDIR:root,PATH:'/usr/bin:/bin',LANG:'en_US.UTF-8'};
 if(kit.modules)env.NODE_PATH=kit.modules;
 return {command:sandbox.command,args,env};
}
