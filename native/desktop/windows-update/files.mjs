import {createHash,verify,randomUUID} from 'node:crypto';
import {copyFile,lstat,readdir,readFile,rename,open} from 'node:fs/promises';
import {constants,lstatSync,realpathSync} from 'node:fs';
import {resolve,join,dirname,relative,isAbsolute,sep} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {privatePath,secureDirectory,windowsScript} from '../../../src/shared/private-files.mjs';

export {privatePath,secureDirectory,windowsScript};
export const samePath=(left,right)=>resolve(left).toLowerCase()===resolve(right).toLowerCase();
export const inside=(parent,child)=>resolve(child).toLowerCase().startsWith(resolve(parent).toLowerCase()+sep);
export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
export async function exists(path){try{await lstat(path);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}

export async function regularPath(path,directory=false){
 const info=await lstat(path);
 if(info.isSymbolicLink()||!(directory?info.isDirectory():info.isFile()))throw Error('更新路径包含不受支持的链接或文件类型。');
 return info;
}
export async function privateJSON(path,limit=1024*1024){
 const info=await regularPath(path);
 if(info.nlink!==1||info.size>limit||!privatePath(path,info))throw Error('更新记录需要当前用户的私有权限。');
 return JSON.parse(await readFile(path,'utf8'));
}
export async function atomicJSON(path,value){
 const temporary=path+'.tmp-'+randomUUID();
 const file=await open(temporary,'wx',0o600);
 try{await file.writeFile(JSON.stringify(value,null,2)+'\n');await file.sync();}finally{await file.close();}
 await move(temporary,path);
}
export async function move(source,destination){
 for(let attempt=0;;attempt++){
  try{return await rename(source,destination);}catch(error){
   if(!['EPERM','EBUSY','EACCES'].includes(error.code)||attempt===20)throw error;
   await delay(250);
  }
 }
}
export async function inventory(root){
 await regularPath(root,true);
 const files=[];
 async function visit(directory){
  for(const item of await readdir(directory,{withFileTypes:true})){
   const path=join(directory,item.name),info=await regularPath(path,item.isDirectory());
   if(info.isDirectory())await visit(path);
   else files.push({path:relative(root,path).split(sep).join('/'),size:info.size,sha256:sha(await readFile(path))});
  }
 }
 await visit(root);return files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
}
export function verifyManifest(envelope,publicKey,expectedChannel='development'){
 if(envelope?.format!==1||typeof envelope.payload!=='string'||envelope.payload.length>24*1024*1024||typeof envelope.signature!=='string'||!verify(null,Buffer.from(envelope.payload),publicKey,Buffer.from(envelope.signature,'base64')))throw Error('Windows 更新包签名无效。');
 return validateWindowsPayload(envelope.payload,expectedChannel);
}

// Build-time validation alone never authorizes installation. The updater uses verifyManifest.
export function validateWindowsPayload(payload,expectedChannel){
 if(typeof payload!=='string'||Buffer.byteLength(payload)>24*1024*1024)throw Error('Windows 更新包清单大小无效。');
 const manifest=JSON.parse(payload);
 const build=/^(stable|development)-\d{17}-[a-f0-9]{8}$/.exec(manifest.buildId);
 if(manifest.format!==1||manifest.platform!=='win32'||manifest.arch!=='x64'||!build||build[1]!==expectedChannel||manifest.channel!==expectedChannel||!/^\d+\.\d+\.\d+$/.test(manifest.version)||!Array.isArray(manifest.files)||!manifest.files.length||manifest.files.length>100000)throw Error('Windows 更新包格式或通道不匹配。');
 if(expectedChannel==='stable'&&!/^[0-9a-f]{40}$/.test(manifest.revision))throw Error('Windows 更新包的版本标识无效。');
 const names=new Set();
 for(const file of manifest.files){
  const parts=typeof file.path==='string'?file.path.split('/'):[];
  if(!parts.length||isAbsolute(file.path)||parts.some(part=>!part||part==='.'||part==='..'||/[\\:\x00-\x1f]|[. ]$/.test(part)||/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))||names.has(file.path.toLowerCase())||!Number.isSafeInteger(file.size)||file.size<0||!/^[a-f0-9]{64}$/.test(file.sha256))throw Error('Windows 更新包包含无效路径或校验记录。');
  names.add(file.path.toLowerCase());
 }
 for(const path of ['cloustra.exe','resources/app.asar','resources/host/runtime/node.exe','resources/host/dist/server/release-info.json','resources/cloustra-windows-update-public.pem'])if(!names.has(path))throw Error('Windows 更新包缺少运行组件。');
 return manifest;
}
export function newerWindowsVersion(candidate, installed) {
 const valid=value=>/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(value);
 if(!valid(candidate)||!valid(installed))return false;
 const current=installed.split('.').map(Number);
 return candidate.split('.').map((value,i)=>Number(value)-current[i]).find(delta=>delta!==0)>0;
}

export async function verifyTree(root,files){
 const actual=await inventory(root);
 if(JSON.stringify(actual)!==JSON.stringify([...files].sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)))throw Error('更新文件的数量或 SHA-256 校验不符。');
}
export async function assertPrivateDirectory(path){
 await regularPath(path,true);
 if(!privatePath(path))throw Error('更新目录需要当前用户的私有权限。');
}
export function updateDirectory(dataDir){
 const directory=join(dirname(resolve(dataDir)),resolve(dataDir).split(sep).at(-1)+' Updates');
 // Storage migration may leave a compatibility junction at the old update
 // root. Bind the transaction to its private, canonical local destination.
 // Other package/data paths still reject links, and readConfig re-resolves
 // this root so changing the junction cannot redirect an existing update.
 if(process.platform==='win32'){
  let info;try{info=lstatSync(directory);}catch(error){if(error.code==='ENOENT')return directory;throw error;}
  if(info.isSymbolicLink()){
   const target=realpathSync(directory),stat=lstatSync(target);
   if(!/^[A-Za-z]:[\\/]/.test(target)||!stat.isDirectory()||stat.isSymbolicLink()||!privatePath(target,stat))throw Error('迁移后的更新目录需要当前用户的本机私有权限。');
   return target;
  }
 }
 return directory;
}

// A Full Windows update archive can omit this entire immutable group. The
// signed manifest still describes the complete installation, including Codex.
const receiverPath='resources/host/dist/server/server/brain-inference/';
export const windowsCodexFiles=['cloustra-codex-body.exe','codex-code-mode-host.exe','body-build-info.json',
 'body-upstream-LICENSE','body-upstream-NOTICE'].map(name=>receiverPath+name);

export async function verifyWindowsUpdateStage(install,stage,files){
 const required=files.filter(file=>windowsCodexFiles.includes(file.path));
 if(!required.length){
  if(await exists(join(install,windowsCodexFiles[0])))throw Error('A Lite update cannot remove the installed Codex component.');
 }else{
  if(required.length!==windowsCodexFiles.length)throw Error('Incomplete Windows Codex manifest.');
  if(!await exists(join(stage,windowsCodexFiles[0]))){
   // Never write through an alias in a partial archive. Accept only a complete
   // omission, then verify every restored byte against the signed target tree.
   for(const dir of [install,stage]){
    let parent=dir;
    for(const part of receiverPath.split('/').filter(Boolean)){
     parent=join(parent,part);
     await regularPath(parent,true);
    }
   }
   for(const name of windowsCodexFiles){
    await regularPath(join(install,name));
    if(await exists(join(stage,name)))throw Error('Partial Windows Codex payload.');
   }
   for(const name of windowsCodexFiles)await copyFile(join(install,name),join(stage,name),constants.COPYFILE_EXCL);
  }
 }
 await verifyTree(stage,files);
}
