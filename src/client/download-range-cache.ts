import {sha256} from '@noble/hashes/sha2.js';
import {documentReadCache} from './document-read-cache';
import type {DownloadManifest,TransferBlock} from '../shared/remote/transfers';
const digest=(bytes:Uint8Array)=>Array.from(sha256(bytes),n=>n.toString(16).padStart(2,'0')).join('');

/** Called only after the current host authorizes and hashes the source again.
 * The existing bounded, computer-scoped read cache owns disk eviction and logout
 * revocation. Cached bytes never authorize a download or replace a new manifest. */
export async function cachedDownloadRange(manifest:DownloadManifest,index:number,signal:AbortSignal,read:()=>Promise<TransferBlock>):Promise<TransferBlock>{
 const key=`download-range/${manifest.sha256}/${manifest.size}/${index}`;
 const valid=(block:TransferBlock)=>block.index===index&&block.offset===index*65536&&block.bytes instanceof Uint8Array&&block.bytes.length===Math.min(1048576,manifest.size-index*65536)&&digest(block.bytes)===block.sha256;
 signal.throwIfAborted();const saved=await documentReadCache.read<ArrayBuffer>(key);signal.throwIfAborted();
 if(saved instanceof ArrayBuffer){const block={index,offset:index*65536,bytes:new Uint8Array(saved,Math.min(saved.byteLength,64)),sha256:new TextDecoder().decode(saved.slice(0,64))};if(valid(block))return block;await documentReadCache.invalidate([key]);}
 const block=await read();signal.throwIfAborted();if(!valid(block))throw Error('文件范围校验失败。');
 // ArrayBuffer works in WebKit stores that refuse Blob/File persistence.
 const stored=new Uint8Array(64+block.bytes.length);stored.set(new TextEncoder().encode(block.sha256));stored.set(block.bytes,64);
 await documentReadCache.remember(key,stored.buffer,{quality:'original'});signal.throwIfAborted();return block;
}
