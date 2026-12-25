import {constants} from 'node:fs';
import {mkdir,open,link,unlink,lstat,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
const absent=(error:unknown)=>(error as NodeJS.ErrnoException).code==='ENOENT';
async function read(file:string){
 const fd=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const stat=await fd.stat();
  if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid!()||(stat.mode&0o077)||stat.size>8192)throw Error('原生路由记录无效。');
  return JSON.parse(await fd.readFile('utf8'));
 }finally{await fd.close();}
}
/** Publish routing only in Cloustra's same-user bridge directory. Native login,
 * settings, history and permission configuration are never changed here. */
export async function registerNativeRoute(directory:string,threadId:string,baseUrl:string){
 const fail=()=>Error('原生推理路由登记未通过校验。'),url=new URL(baseUrl);
 if(!threadId||threadId.length>256||url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port||Number(url.port)<1024||url.username||url.password||url.search||url.hash||!/^\/[A-Za-z0-9_-]{43}\/v1$/.test(url.pathname))throw fail();
 const folder=join(directory,'native-inference-routes');await mkdir(folder,{recursive:true,mode:0o700});
 const stat=await lstat(folder);if(!stat.isDirectory()||stat.isSymbolicLink()||stat.mode&0o077||stat.uid!==process.getuid!())throw fail();
 const path=join(folder,createHash('sha256').update(threadId).digest('hex')+'.json'),temp=path+'.'+randomUUID()+'.tmp';
 const matches=(binding:{version:number;threadId:string;baseUrl:string})=>binding.version===1&&binding.threadId===threadId&&binding.baseUrl===baseUrl;
 try{
  if(!matches(await read(path)))throw fail();
  return;
 }catch(error){if(!absent(error))throw error;}
 const file=await open(temp,'wx',0o600);
 try{
  try{await file.writeFile(JSON.stringify({version:1,threadId,baseUrl}));await file.sync();}finally{await file.close();}
  // Only a real managed native resume can rebind after the GUI has returned to personal.
  try{if(!matches(await read(path+'.personal')))throw fail();return;}catch(error){if(!absent(error))throw error;}
  try{await link(temp,path);}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;}
 }finally{await unlink(temp);}
 if(!matches(await read(path)))throw fail();
}

export type NativeReturnPolicy='device'|'pinned'|'return';
/** The sidecar may release a thread only for the owner of this exact binding. */
export async function recordNativeReturnPolicy(directory:string,desktopState:string,threadId:string,baseUrl:string,policy:NativeReturnPolicy){
 const folder=join(directory,'native-inference-routes');
 const path=join(folder,createHash('sha256').update(threadId).digest('hex')+'.json');
 let binding;
 try{
  const stat=await lstat(folder);
  if(!stat.isDirectory()||stat.isSymbolicLink()||stat.mode&0o077||stat.uid!==process.getuid!())throw Error('原生路由目录无效。');
  binding=await read(path);
 }catch(error){if(absent(error))return;throw error;}
 if(binding.version!==1||binding.threadId!==threadId||binding.baseUrl!==baseUrl)throw Error('原生路由已变化。');
 const revoke=async(file:string)=>{
  try{
   const existing=await read(file);
   if(existing.threadId===threadId&&existing.baseUrl===baseUrl)await unlink(file);
  }catch(error){if(!absent(error))throw error;}
 };
 if(policy==='pinned'){await revoke(path+'.device');await revoke(path+'.restore-personal');return;}
 if(policy==='device')await revoke(path+'.restore-personal');
 const dest=path+(policy==='return'?'.restore-personal':'.device');
 const value={version:1,threadId,baseUrl,...(policy==='device'?{desktopState}:{})};
 try{
  const existing=await read(dest);
  if(existing.version===1&&existing.threadId===threadId&&existing.baseUrl===baseUrl&&existing.desktopState===value.desktopState)return;
 }catch(error){if(!absent(error))throw error;}
 const temp=dest+'.'+randomUUID()+'.tmp';
 try{
  const fd=await open(temp,'wx',0o600);
  try{await fd.writeFile(JSON.stringify(value));await fd.sync();}finally{await fd.close();}
  await rename(temp,dest);
 }finally{await unlink(temp).catch(error=>{if(!absent(error))throw error;});}
}
