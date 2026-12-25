import {constants,cp,lstat,mkdir,open,readFile,readdir,rm,writeFile,realpath} from './raw-fs.mjs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {DELTA_LIMITS,inventoryRoots,verifyDeltaTarget} from './delta.mjs';

export const runtimePath=root=>join(root,'.local/desktop-runtime/current');
const fail=message=>{throw Error('Desktop runtime: '+message);};
const present=async path=>{try{return await lstat(path);}catch(error){if(error.code==='ENOENT')return null;throw error;}};
async function directory(path,{privatePath=false}={}){
 const info=await lstat(path);
 if(!info.isDirectory()||info.isSymbolicLink())fail('ordinary directory required; symlinks are forbidden');
 if(info.uid!==process.getuid()||info.mode&(privatePath?0o077:0o022))fail('directory ownership or permissions invalid');
}
async function roots(root){
 if(!root||resolve(root)!==root||await realpath(root)!==root)fail('canonical host root required');
 await directory(root);await directory(join(root,'.local'));await directory(join(root,'.local/desktop-runtime'),{privatePath:true});
}
async function privateFile(path){
 const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const info=await handle.stat();
  if(!info.isFile()||info.nlink!==1||info.uid!==process.getuid()||info.mode&0o077)fail('proof must be a private ordinary file');
  if(info.size>DELTA_LIMITS.compressedBytes)fail('proof size limit exceeded');
  const value=await handle.readFile(),after=await handle.stat();
  if(value.length!==info.size||after.size!==info.size||after.mtimeMs!==info.mtimeMs||after.ctimeMs!==info.ctimeMs)fail('proof changed during verification');
  return value;
 }finally{await handle.close();}
}
async function runtimeTree(path){
 let count=0;
 async function walk(file){
  if(++count>DELTA_LIMITS.entries)fail('runtime entry limit exceeded');
  const info=await lstat(file);
  if(info.isSymbolicLink()||info.uid!==process.getuid()||info.mode&0o022)fail('runtime ownership or permissions invalid');
  if(info.isDirectory()){for(const name of await readdir(file))await walk(join(file,name));}
  else if(!info.isFile()||info.nlink!==1)fail('runtime must contain ordinary files without hard links');
 }
 await walk(path);
}
async function sameBundle(resources,original){
 const [actual,expected]=await Promise.all([inventoryRoots({shell:resources}),inventoryRoots({shell:original})]);
 if(!isDeepStrictEqual(actual,expected))fail('bundled mirror inventory mismatch');
}
/** No credentials are read here. All external code is verified before import. */
export async function resolveRuntime({root,resourcesPath,publicKey,compatibility}){
 const slot=runtimePath(root),info=await present(slot);
 if(!info)return {resources:resourcesPath,metadata:null,bundled:true};
 await roots(root);await directory(slot,{privatePath:true});
 const resources=join(slot,'resources');await directory(resources);await runtimeTree(resources);
 const names=(await readdir(slot)).sort();
 if(isDeepStrictEqual(names,['bundled.json','resources'])){
  let marker;try{marker=JSON.parse(await privateFile(join(slot,'bundled.json')));}catch{fail('invalid bundled runtime proof');}
  if(!isDeepStrictEqual(marker,{format:'cloustra-bundled-runtime-v1'}))fail('invalid bundled runtime proof');
  await sameBundle(resources,resourcesPath);return {resources,metadata:null,bundled:true};
 }
 if(!isDeepStrictEqual(names,['proof.cloustra-update','resources']))fail('missing or unexpected runtime proof');
 const buffer=await privateFile(join(slot,'proof.cloustra-update'));
 const manifest=await verifyDeltaTarget({buffer,publicKey,targetRoots:{shell:resources}});
 if(manifest.metadata.channel!=='development')fail('wrong runtime release channel');
 if(!compatibility||!isDeepStrictEqual(manifest.metadata.compatibility,compatibility))fail('engine or runtime compatibility mismatch');
 for(const name of ['cloustra-host.json','cloustra-update-public.pem','cloustra-account.json','cloustra-bootstrap.json']){
  const original=await present(join(resourcesPath,name)),external=await present(join(resources,name));
  if(!!original!==!!external||original&&!(await readFile(join(resourcesPath,name))).equals(await readFile(join(resources,name))))fail('runtime cannot replace fixed host configuration or trust roots');
 }
 return {resources,metadata:manifest.metadata,bundled:false};
}

/** Create the first equivalent slot, never overwrite an existing slot. A crash
 * during this one-time mirror fails closed; a subsequent prepare can diagnose it. */
export async function initializeRuntime(options){
 const {root,resourcesPath}=options,slot=runtimePath(root);
 if(await present(slot)){await resolveRuntime(options);return slot;}
 await mkdir(join(root,'.local'),{recursive:true,mode:0o700});await directory(join(root,'.local'));
 await mkdir(join(root,'.local/desktop-runtime'),{mode:0o700}).catch(error=>{if(error.code!=='EEXIST')throw error;});
 await roots(root);
 await inventoryRoots({shell:resourcesPath});
 let created;
 try{await mkdir(slot,{mode:0o700});created=await lstat(slot);}
 catch(error){if(error.code==='EEXIST'){await resolveRuntime(options);return slot;}throw error;}
 try{
  await cp(resourcesPath,join(slot,'resources'),{recursive:true,dereference:false,errorOnExist:true,force:false});
  await sameBundle(join(slot,'resources'),resourcesPath);
  await writeFile(join(slot,'bundled.json'),JSON.stringify({format:'cloustra-bundled-runtime-v1'}),{mode:0o600,flag:'wx'});
  return slot;
 }catch(error){const current=await present(slot);if(current&&current.dev===created.dev&&current.ino===created.ino)await rm(slot,{recursive:true,force:true});throw error;}
}
