import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import type {RemoteContext,RemoteFileSource} from './remote/types.js';
import {BLOCK_BYTES,DirectTransferStore,transferError} from './direct-transfer-store.js';
import {fileSourceVersion} from './remote/source-file.js';
/** Copy independently while checking the authorized source did not change.
 * An open descriptor or hard link alone cannot freeze in-place writes. */
export async function freezeDownload(store:DirectTransferStore,id:string,source:RemoteFileSource,context:RemoteContext):Promise<string>{
 const target=await store.file(id,true),hash=createHash('sha256');let offset=0;
 try{
  const copy=async(bytes:Uint8Array)=>{context.assertAuthorized();context.signal.throwIfAborted();let written=0;while(written<bytes.length){const result=await target.write(bytes,written,bytes.length-written,offset+written);if(!result.bytesWritten)throw transferError('DIRECT_DISK_WRITE',503);written+=result.bytesWritten;}hash.update(bytes);offset+=bytes.length;};
  if(source.bytes){if(source.bytes.length!==source.size)throw transferError('DIRECT_SOURCE_CHANGED');for(let start=0;start<source.size;start+=BLOCK_BYTES)await copy(source.bytes.subarray(start,start+BLOCK_BYTES));}
  else{
   const input=await open(source.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
   try{
    const before=await input.stat();if(!before.isFile()||before.size!==source.size||source.expectedFileVersion&&fileSourceVersion(before)!==source.expectedFileVersion)throw transferError('DIRECT_SOURCE_CHANGED');
    const buffer=Buffer.alloc(BLOCK_BYTES);
    while(offset<source.size){const {bytesRead}=await input.read(buffer,0,Math.min(BLOCK_BYTES,source.size-offset),offset);if(!bytesRead)throw transferError('DIRECT_SOURCE_CHANGED');await copy(buffer.subarray(0,bytesRead));}
    const after=await input.stat();if(after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)throw transferError('DIRECT_SOURCE_CHANGED');
   }finally{await input.close();}
  }
  await target.sync();context.assertAuthorized();context.signal.throwIfAborted();const sha256=hash.digest('hex');if(source.expectedSha256!==undefined&&source.expectedSha256!==sha256)throw transferError('DIRECT_SOURCE_CHANGED');return sha256;
 }finally{await target.close();}
}
export async function hashStaging(store:DirectTransferStore,id:string,size:number,context:RemoteContext){
 const file=await store.file(id),hash=createHash('sha256'),buffer=Buffer.alloc(BLOCK_BYTES);let offset=0;
 try{if((await file.stat()).size!==size)throw transferError('DIRECT_UPLOAD_SIZE');while(offset<size){context.assertAuthorized();context.signal.throwIfAborted();const {bytesRead}=await file.read(buffer,0,Math.min(BLOCK_BYTES,size-offset),offset);if(!bytesRead)throw transferError('DIRECT_UPLOAD_SIZE');hash.update(buffer.subarray(0,bytesRead));offset+=bytesRead;}return hash.digest('hex');}finally{await file.close();}
}
