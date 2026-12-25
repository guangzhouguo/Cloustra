import {expect,it,vi} from 'vitest';
import {writeRemoteUpload} from '../src/client/remote-upload-writer';
it('sends two MiB before the first ACK, bounds memory, and reports only confirmed bytes',async()=>{
 const file=new File([new Uint8Array(3*1048576+19)],'large.bin'),pending:Array<()=>void>=[],offsets:number[]=[],progress:number[]=[];
 const whole=vi.spyOn(file,'arrayBuffer').mockRejectedValue(Error('whole-file read'));
 const work=writeRemoteUpload(file,0,{rangeBytes:1048576,window:2,signal:new AbortController().signal,check(){},onConfirmed:n=>progress.push(n),write:async(offset,bytes)=>{offsets.push(offset);await new Promise<void>(resolve=>pending.push(resolve));return offset+bytes.length;}});
 await vi.waitFor(()=>expect(offsets).toEqual([0,1048576]));expect(progress).toEqual([]);expect(whole).not.toHaveBeenCalled();
 pending.shift()!();await vi.waitFor(()=>expect(offsets).toHaveLength(3));expect(progress).toEqual([1048576]);
 pending.shift()!();await vi.waitFor(()=>expect(offsets).toHaveLength(4));pending.splice(0).forEach(resolve=>resolve());await work;
 expect(progress).toEqual([1048576,2097152,3145728,file.size]);
});
it('cancels outstanding writes on failure and never advances unconfirmed progress',async()=>{
 const abort=new AbortController(),writes:number[]=[],progress:number[]=[];
 const work=writeRemoteUpload(new File([new Uint8Array(3*1048576)],'large.bin'),65536,{rangeBytes:1048576,window:2,signal:abort.signal,check(){},onConfirmed:n=>progress.push(n),write:async(offset,_bytes,signal)=>{writes.push(offset);if(writes.length===2)throw Error('lost ACK');await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));return 0;}});
 await expect(work).rejects.toThrow('lost ACK');expect(writes).toEqual([65536,65536+1048576]);expect(progress).toEqual([]);
});
