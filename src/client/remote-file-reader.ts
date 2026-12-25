import {sha256} from '@noble/hashes/sha2.js';
import {downloadManifestSchema,type DownloadManifest,type TransferBlock} from '../shared/remote/transfers';
import type {RemoteFile,TransferOptions} from './remote-transport-types';
export interface RemoteFileBlocks {
 /** The adapter captures its transport once, before opening the snapshot. */
 read(index:number,signal:AbortSignal):Promise<TransferBlock>;
 /** Negotiated 1 MiB ranges; index is still in 64 KiB blocks. */
 readRange?(index:number,signal:AbortSignal):Promise<TransferBlock>;
 /** Releases the snapshot and the captured peer, including on verification failure. */
 release():Promise<void>;
}
const hex=(bytes:Uint8Array)=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
/** Native-save demand starts reads. Negotiated peers retain at most two 1 MiB
 * ranges, so network latency is amortized without buffering the whole file. */
export function createRemoteFile(manifest:DownloadManifest,source:RemoteFileBlocks,options:TransferOptions={}):RemoteFile {
 manifest={...manifest};
 const abort=new AbortController(),digest=sha256.create();let offset=0,index=0,closed=false,detached=false,releasing:Promise<void>|undefined;
 let controller:ReadableStreamDefaultController<Uint8Array>;
 const detachAbort=()=>{if(detached)return;detached=true;options.signal?.removeEventListener('abort',onAbort);};
 const ranges=new Map<number,Promise<TransferBlock>>();
 const release=()=>releasing??=(async()=>{ranges.clear();digest.destroy();try{await source.release();}finally{detachAbort();}})();
 const range=(start:number)=>{
  let pending=ranges.get(start);if(pending)return pending;
  pending=Promise.resolve().then(()=>{abort.signal.throwIfAborted();return source.readRange!(start,abort.signal);}).then(block=>{
   abort.signal.throwIfAborted();
   if(!(block.bytes instanceof Uint8Array)||block.index!==start||block.offset!==start*65536||block.bytes.length!==Math.min(1048576,manifest.size-start*65536)||hex(sha256(block.bytes))!==block.sha256)throw Error('文件范围校验失败。');
   return block;
  });
  // Read-ahead can fail before the sink asks for that range; keep the failure
  // attached to its future read without an unhandled rejection.
  void pending.catch(()=>{});ranges.set(start,pending);return pending;
 };
 const readBlock=async()=>{
  if(!source.readRange)return source.read(index,abort.signal);
  const start=Math.floor(index/16)*16,block=await range(start);abort.signal.throwIfAborted();
  if(index-start>=7&&(start+16)*65536<manifest.size)range(start+16);
  const bytes=block.bytes.slice((index-start)*65536,(index-start+1)*65536);
  if(index-start===15||offset+bytes.length===manifest.size)ranges.delete(start);
  return {index,offset,bytes,sha256:hex(sha256(bytes))};
 };
 const cancel=async(reason:unknown=new DOMException('下载已取消。','AbortError'))=>{
  if(!closed){closed=true;detachAbort();abort.abort(reason);controller.error(reason);}await release();
 };
 const onAbort=()=>{void cancel(options.signal?.reason).catch(()=>{});};
 const stream=new ReadableStream<Uint8Array>({
  start(value){controller=value;options.signal?.addEventListener('abort',onAbort,{once:true});if(options.signal?.aborted)onAbort();},
  async pull(value){
   try{
    abort.signal.throwIfAborted();downloadManifestSchema.parse(manifest);
    if(manifest.version!==manifest.sha256)throw Error('文件快照版本校验失败。');
    if(offset<manifest.size){
     const block=await readBlock();abort.signal.throwIfAborted();
     if(!(block.bytes instanceof Uint8Array)||block.index!==index||block.offset!==offset||block.bytes.length!==Math.min(65536,manifest.size-offset)||hex(sha256(block.bytes))!==block.sha256)throw Error('文件块校验失败。');
     digest.update(block.bytes);offset+=block.bytes.length;index++;
     if(offset===manifest.size&&hex(digest.digest())!==manifest.sha256)throw Error('文件完整性校验失败。');
     options.onProgress?.(offset,manifest.size);value.enqueue(block.bytes);
    }else if(manifest.size===0&&hex(digest.digest())!==manifest.sha256)throw Error('文件完整性校验失败。');
    if(offset===manifest.size){await release();abort.signal.throwIfAborted();closed=true;value.close();}
   }catch(error){await cancel(error);}
  },
  async cancel(reason){closed=true;detachAbort();abort.abort(reason);await release();},
 },{highWaterMark:0});
 return {name:manifest.name,mime:manifest.mime,size:manifest.size,version:manifest.version,stream,cancel};
}
