import {createHash,randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {digestFile} from '../src/client/file-digest';
import {createRemoteFile} from '../src/client/remote-file-reader';
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
it.each([0,3,65537,20971520])('hashes %i bytes with bounded reads against Node crypto',async size=>{
 const bytes=Uint8Array.from({length:size},(_,i)=>i%251),blob=new Blob([bytes]);let max=0,reads=0;
 blob.arrayBuffer=async()=>{throw Error('whole-file read');};const slice=blob.slice.bind(blob);
 blob.slice=(start=0,end=size)=>{max=Math.max(max,end-start);reads++;return slice(start,end);};
 expect(await digestFile(blob,new AbortController().signal)).toBe(hash(bytes));expect(max).toBeLessThanOrEqual(65536);expect(reads).toBe(Math.ceil(size/65536));
});
it('stops hashing after cancellation during a slice read',async()=>{
 const abort=new AbortController(),blob=new Blob([new Uint8Array(200000)]);let reads=0;const slice=blob.slice.bind(blob);
 blob.slice=(a,b)=>{reads++;const part=slice(a,b),read=part.arrayBuffer.bind(part);part.arrayBuffer=async()=>{abort.abort();return read();};return part;};
 await expect(digestFile(blob,abort.signal)).rejects.toMatchObject({name:'AbortError'});expect(reads).toBe(1);
});
function fixture(size=65539){
 const bytes=Uint8Array.from({length:size},(_,i)=>i%251);let released=0,reads=0;
 const manifest={id:randomUUID(),name:'中文🙂.bin',mime:'application/octet-stream',size,version:hash(bytes),sha256:hash(bytes),blockBytes:65536 as const};
 const source={read:async(index:number)=>{reads++;const part=bytes.slice(index*65536,(index+1)*65536);return {index,offset:index*65536,bytes:part,sha256:hash(part)};},release:async()=>{released++;}};
 return {bytes,manifest,source,get released(){return released;},get reads(){return reads;}};
}
it('reads only on demand, validates blocks and full digest, releases one frozen snapshot',async()=>{
 const f=fixture(),file=createRemoteFile(f.manifest,f.source);expect(f.reads).toBe(0);const reader=file.stream.getReader();
 expect((await reader.read()).value).toEqual(f.bytes.slice(0,65536));expect(f.reads).toBe(1);expect((await reader.read()).value).toEqual(f.bytes.slice(65536));expect((await reader.read()).done).toBe(true);await file.cancel();expect(f.released).toBe(1);
});
it.each(['block','full','offset','short','long','index','version'])('rejects %s corruption and releases snapshot',async kind=>{
 const f=fixture(12),read=f.source.read;
 if(kind==='full')f.manifest.version=f.manifest.sha256='0'.repeat(64);
 if(kind==='version')f.manifest.version='other';
 f.source.read=async i=>{const block=await read(i);if(kind==='block')block.bytes[0]^=1;if(kind==='offset')block.offset=1;if(kind==='index')block.index=1;if(kind==='short')block.bytes=block.bytes.slice(1);if(kind==='long')block.bytes=new Uint8Array(13);return block;};
 const file=createRemoteFile(f.manifest,f.source);await expect(file.stream.getReader().read()).rejects.toThrow();expect(f.released).toBe(1);
});
it('aborts an outstanding read and releases even when its source ignores abort',async()=>{
 const f=fixture(),abort=new AbortController();let finish!:()=>void,seen:AbortSignal|undefined;
 f.source.read=async(_i:number,signal?:AbortSignal)=>{seen=signal;await new Promise<void>(r=>finish=r);return {index:0,offset:0,bytes:f.bytes.slice(0,65536),sha256:hash(f.bytes.slice(0,65536))};};
 const file=createRemoteFile(f.manifest,f.source,{signal:abort.signal}),reader=file.stream.getReader(),pending=reader.read();void pending.catch(()=>{});await Promise.resolve();abort.abort();await expect(pending).rejects.toMatchObject({name:'AbortError'});expect(seen?.aborted).toBe(true);expect(f.released).toBe(1);finish();await file.cancel();expect(f.released).toBe(1);
});
it('verifies and releases an empty file',async()=>{const f=fixture(0);expect((await createRemoteFile(f.manifest,f.source).stream.getReader().read()).done).toBe(true);expect(f.reads).toBe(0);expect(f.released).toBe(1);});
it('keeps cancellation live while snapshot release is still pending',async()=>{
 const f=fixture(12),abort=new AbortController();let finish!:()=>void;f.source.release=()=>new Promise<void>(r=>finish=r);
 const file=createRemoteFile(f.manifest,f.source,{signal:abort.signal}),reader=file.stream.getReader();await reader.read();const pending=reader.read().then(()=> 'closed',e=>e.name);abort.abort();const state=await Promise.race([pending,new Promise(r=>setTimeout(()=>r('waiting'),20))]);finish();await pending;expect(state).toBe('AbortError');
});
it('captures manifest identity once so outside mutation cannot change the reader snapshot',async()=>{
 const f=fixture(),file=createRemoteFile(f.manifest,f.source);f.manifest.sha256='0'.repeat(64);f.manifest.version='changed';const reader=file.stream.getReader();expect((await reader.read()).value).toEqual(f.bytes.slice(0,65536));expect((await reader.read()).value).toEqual(f.bytes.slice(65536));expect((await reader.read()).done).toBe(true);
});

it('withholds the final block when aggregate hash disagrees despite valid block hashes and matching version',async()=>{
 const f=fixture();f.manifest.version=f.manifest.sha256='0'.repeat(64);const file=createRemoteFile(f.manifest,f.source),reader=file.stream.getReader();
 expect((await reader.read()).value).toEqual(f.bytes.slice(0,65536));expect(f.reads).toBe(1);
 await expect(reader.read()).rejects.toThrow('文件完整性校验失败。');expect(f.reads).toBe(2);expect(f.released).toBe(1);
});
