import {constants,type Stats} from 'node:fs';
import {open,type FileHandle} from 'node:fs/promises';
import {basename} from 'node:path';
import {createHash} from 'node:crypto';
import type {RemoteFileSource} from './types.js';

const fail=(status:number,message:string)=>Object.assign(Error(message),{status});
export const fileSourceVersion=(info:Stats)=>createHash('sha256').update([info.dev,info.ino,info.size,info.mtimeMs,info.ctimeMs].join(':')).digest('hex');
/** Source authorization is the caller's responsibility. No preview, import or full-file allocation. */
export async function describeSourceFile(path:string):Promise<RemoteFileSource>{
 const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const info=await handle.stat();if(!info.isFile())throw fail(400,'请选择普通文件。');
  if(!Number.isSafeInteger(info.size)||info.size>4*1024**3)throw fail(413,'原文件下载目前支持不超过 4 GiB 的文件。');
  return {path,name:basename(path),mime:'application/octet-stream',size:info.size,expectedFileVersion:fileSourceVersion(info),disposition:'attachment',sandbox:true};
 }finally{await handle.close();}
}
export async function openSourceFile(file:RemoteFileSource):Promise<FileHandle>{
 if(!file.path)throw fail(400,'文件地址无效。');
 const handle=await open(file.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const info=await handle.stat();if(!info.isFile()||info.size!==file.size||file.expectedFileVersion&&fileSourceVersion(info)!==file.expectedFileVersion)throw fail(409,'原文件已变化，请重新下载。');return handle;}catch(error){await handle.close();throw error;}
}
/** Keep the final block until validation so a changed source cannot complete Content-Length. */
export async function* sourceFileChunks(handle:FileHandle,file:RemoteFileSource){
 const buffer=Buffer.alloc(65536);let offset=0;
 while(offset<file.size){const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,file.size-offset),offset);if(!bytesRead)throw fail(409,'原文件在下载时发生变化，请重试。');offset+=bytesRead;if(offset===file.size&&fileSourceVersion(await handle.stat())!==file.expectedFileVersion)throw fail(409,'原文件在下载时发生变化，请重试。');yield Buffer.from(buffer.subarray(0,bytesRead));}
}
