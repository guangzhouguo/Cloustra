import {sha256} from '@noble/hashes/sha2.js';
/** Matches transfer blocks; never materializes a complete upload in memory. */
export async function digestFile(file:Blob,signal:AbortSignal):Promise<string>{
 const digest=sha256.create();
 try{
  signal.throwIfAborted();
  for(let offset=0;offset<file.size;offset+=65536){
   const bytes=new Uint8Array(await file.slice(offset,Math.min(file.size,offset+65536)).arrayBuffer());
   signal.throwIfAborted();digest.update(bytes);
  }
  return Array.from(digest.digest(),byte=>byte.toString(16).padStart(2,'0')).join('');
 }finally{digest.destroy();}
}
