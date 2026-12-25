import {constants} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {lstat,mkdir,open,readFile,rename,rm} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {checkedPaintPath,readComputerPaintFile} from './paint-files.js';

const fail=(status:number,message:string)=>Object.assign(Error(message),{status});
export const paintDigest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const queues=new Map<string,Promise<void>>();
/** One source lock covers different regions, HTTP retries and router instances. */
export async function withPaintOriginalLock<T>(directory:string,path:string,run:()=>Promise<T>):Promise<T>{
 const previous=queues.get(path)??Promise.resolve();let release!:()=>void;
 const current=new Promise<void>(done=>{release=done;});queues.set(path,current);await previous;
 let handle;const lock=join(directory,`source-${paintDigest(Buffer.from(path))}.lock`);
 try{
  await mkdir(directory,{recursive:true,mode:0o700});
  for(let attempt=0;attempt<2;attempt++){
   try{handle=await open(lock,'wx',0o600);break;}catch(error){
    if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
    let dead=false;try{const pid=Number(await readFile(lock,'utf8'));if(Number.isInteger(pid)&&pid>0){try{process.kill(pid,0);}catch(error){dead=(error as NodeJS.ErrnoException).code==='ESRCH';}}}catch{}
    if(!dead)throw fail(409,'原图正在保存，请稍后重试。');await rm(lock,{force:true});
   }
  }
  if(!handle)throw fail(409,'原图正在保存，请稍后重试。');await handle.writeFile(String(process.pid));return await run();
 }finally{
  try{if(handle){await handle.close();await rm(lock,{force:true});}}
  finally{release();if(queues.get(path)===current)queues.delete(path);}
 }
}
async function syncDirectory(path:string){
 // The file is flushed before rename. Windows cannot fsync a directory handle.
 if(process.platform==='win32')return;
 const handle=await open(path,constants.O_RDONLY);
 try{await handle.sync();}finally{await handle.close();}
}
export async function writePaintJournal(path:string,value:unknown){
 const temporary=path+`.${randomUUID()}.tmp`,handle=await open(temporary,'wx',0o600);
 try{
  try{await handle.writeFile(JSON.stringify(value));await handle.sync();}finally{await handle.close();}
  await rename(temporary,path);await syncDirectory(dirname(path));
 }finally{await rm(temporary,{force:true});}
}
/** Atomic replacement, with a durable exact-byte backup and optimistic conflict check. */
export async function replacePaintOriginal(options:{home:string;path:string;before:Buffer;after:Buffer;backupPath:string;prepare:()=>Promise<void>}){
 const {home,path,before,after,backupPath}=options;
 await checkedPaintPath(home,path);const initial=await lstat(path);
 if(!initial.isFile()||initial.nlink!==1)throw fail(409,'原图位置已改变，请重新选择。');
 const verify=async()=>{
  const bytes=(await readComputerPaintFile(home,path,200*1024*1024)).bytes,now=await lstat(path);
  if(paintDigest(bytes)!==paintDigest(before)||now.dev!==initial.dev||now.ino!==initial.ino||now.mtimeMs!==initial.mtimeMs||now.ctimeMs!==initial.ctimeMs||now.size!==initial.size)throw fail(409,'原图已更新，请重新选择区域。');
 };
 await verify();
 let backup;
 try{backup=await open(backupPath,'wx',0o600);await backup.writeFile(before);await backup.sync();}
 catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;if(paintDigest(await readFile(backupPath))!==paintDigest(before))throw fail(409,'原图备份发生变化，未覆盖原图。');}
 finally{await backup?.close();}
 await syncDirectory(dirname(backupPath));
 const temporary=join(dirname(path),`.paint-${randomUUID()}.tmp`);let staged;
 try{
  await checkedPaintPath(home,dirname(path));staged=await open(temporary,'wx',initial.mode&0o777);await staged.writeFile(after);await staged.sync();await staged.close();staged=undefined;
  await options.prepare();await verify();await rename(temporary,path);await syncDirectory(dirname(path));
 }finally{await staged?.close();await rm(temporary,{force:true});}
}
