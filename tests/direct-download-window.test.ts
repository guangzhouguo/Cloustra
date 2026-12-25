import {createHash,randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {createRemoteFile} from '../src/client/remote-file-reader';
import type {TransferBlock} from '../src/shared/remote/transfers';
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const turn=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
function fixture(size=4*1048576+17){
 const bytes=Uint8Array.from({length:size},(_,i)=>i%251),sha256=hash(bytes),reads:number[]=[];let released=0;
 const source={read:async()=>{throw Error('legacy per-block roundtrip used');},readRange:async(index:number,_signal:AbortSignal):Promise<TransferBlock>=>{reads.push(index);const chunk=bytes.slice(index*65536,index*65536+1048576);return {index,offset:index*65536,bytes:chunk,sha256:hash(chunk)};},release:async()=>{released++;}};
 const file=()=>createRemoteFile({id:randomUUID(),name:'test.bin',mime:'application/octet-stream',size,sha256,version:sha256,blockBytes:65536},source);
 return {bytes,source,file,reads,get released(){return released;}};
}
it('downloads verified bytes with bounded range requests instead of a roundtrip for every 64 KiB',async()=>{
 const f=fixture(),file=f.file();expect(f.reads).toEqual([]);const reader=file.stream.getReader(),chunks:Uint8Array[]=[];
 for(;;){const {value,done}=await reader.read();if(done)break;expect(value.length).toBeLessThanOrEqual(65536);chunks.push(value);}
 expect(Buffer.compare(Buffer.concat(chunks),f.bytes)).toBe(0);expect(f.reads).toEqual([0,16,32,48,64]);expect(f.released).toBe(1);
});
it('stops bounded read-ahead when the native download sink stops asking for bytes',async()=>{
 const f=fixture(),file=f.file(),reader=file.stream.getReader();for(let i=0;i<8;i++)await reader.read();await turn();
 expect(f.reads.length).toBeGreaterThan(0);expect(f.reads.length).toBeLessThanOrEqual(2);const before=[...f.reads];await turn();expect(f.reads).toEqual(before);
 await reader.cancel();expect(f.released).toBe(1);
});
it('aborts a pending read-ahead and releases once when cancelled by the native sink',async()=>{
 const f=fixture();let signal:AbortSignal|undefined;const read=f.source.readRange;
 f.source.readRange=async(index,s)=>{if(index===0)return read(index,s);signal=s;return new Promise((_resolve,reject)=>s.addEventListener('abort',()=>reject(s.reason),{once:true}));};
 const file=f.file(),reader=file.stream.getReader();for(let i=0;i<12;i++)await reader.read();await turn();expect(signal?.aborted).toBe(false);
 await reader.cancel();expect(signal?.aborted).toBe(true);expect(f.released).toBe(1);
});
it.each(['hash','length','offset'])('rejects a corrupt range (%s) before exposing any of its bytes',async(corruption)=>{
 const f=fixture(),read=f.source.readRange;f.source.readRange=async(index,signal)=>{const block=await read(index,signal);if(corruption==='hash')block.sha256='0'.repeat(64);if(corruption==='length')block.bytes=block.bytes.slice(0,-1);if(corruption==='offset')block.offset++;return block;};
 await expect(f.file().stream.getReader().read()).rejects.toThrow();expect(f.released).toBe(1);
});
it('removes per-block latency without consuming the whole file ahead of the sink',async()=>{
 vi.useFakeTimers();try{const f=fixture(8*1048576),read=f.source.readRange;f.source.readRange=async(index,signal)=>{await new Promise(r=>setTimeout(r,200));return read(index,signal);};let completed=false;
 const consuming=new Response(f.file().stream).arrayBuffer().then(bytes=>{expect(Buffer.compare(Buffer.from(bytes),f.bytes)).toBe(0);completed=true;});void consuming.catch(()=>{});
 await vi.advanceTimersByTimeAsync(1800);await consuming;expect(completed).toBe(true);expect(f.reads).toHaveLength(8);
 }finally{vi.useRealTimers();}
});
