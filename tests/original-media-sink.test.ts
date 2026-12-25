import {expect,test,vi} from 'vitest';
import {OriginalMediaSink} from '../src/client/chrome-browser/original-media';
class BufferPort extends EventTarget {
 updating=false;mode:AppendMode='segments';timestampOffset=0;start=0;end=10;calls:any[]=[];buffered={length:0,start:()=>0,end:()=>200};
 get appendWindowStart(){return this.start;}set appendWindowStart(v:number){if(v>=this.end)throw Error('invalid start');this.start=v;}
 get appendWindowEnd(){return this.end;}set appendWindowEnd(v:number){if(v<=this.start)throw Error('invalid end');this.end=v;}
 appendBuffer(bytes:Uint8Array){this.calls.push(['append',[...bytes],this.start,this.end]);this.updating=true;}
 complete(){this.updating=false;this.dispatchEvent(new Event('updateend'));}
 remove(start:number,end:number){this.calls.push(['remove',start,end]);this.buffered={length:0,start:()=>end,end:()=>200};this.updating=true;}
 changeType(mime:string){this.calls.push(['type',mime]);}
}
function fixture(){const buffers:BufferPort[]=[],removed:BufferPort[]=[],errors:unknown[]=[],source={readyState:'open',addSourceBuffer:()=>{const b=new BufferPort();buffers.push(b);return b;},removeSourceBuffer:(b:BufferPort)=>removed.push(b),endOfStream:()=>{source.readyState='ended';}};let time=0;const sink=new OriginalMediaSink(source as unknown as MediaSource,[{id:0,mime:'video/mp4'}],e=>errors.push(e),()=>time);return {buffers,removed,errors,source,sink,time:(v:number)=>time=v};}
test('assembles transport chunks before changing append windows, and appends again after end',()=>{
 const f=fixture(),part={cursor:1,track:0,append:1,data:btoa('a'),mime:'video/mp4',start:10,end:20};
 f.sink.append({...part,final:false});expect(f.buffers[0].calls).toEqual([]);f.sink.append({...part,cursor:2,data:btoa('b'),final:true});expect(f.buffers[0].calls).toEqual([['append',[97,98],10,20]]);f.sink.end();f.buffers[0].complete();expect(f.source.readyState).toBe('ended');f.sink.append({...part,cursor:3,append:2,data:btoa('c'),start:0,end:null});expect(f.buffers[0].calls.at(-1)).toEqual(['append',[99],0,Infinity]);expect(f.errors).toEqual([]);
});
test('changes codecs at append boundaries, supports tracks added later, and retires removed tracks after pending data',()=>{
 const f=fixture();f.sink.updateTracks([{id:0,mime:'video/mp4'},{id:1,mime:'audio/mp4'}]);f.sink.append({cursor:1,track:0,append:1,data:btoa('a'),mime:'video/mp4'});f.sink.append({cursor:2,track:0,append:2,data:btoa('b'),mime:'video/mp4;codecs="avc1.42001E"'});f.sink.updateTracks([{id:0,mime:'video/mp4',active:false},{id:1,mime:'audio/mp4'}]);expect(f.removed).toEqual([]);f.buffers[0].complete();expect(f.buffers[0].calls.at(-2)).toEqual(['type','video/mp4;codecs="avc1.42001E"']);f.buffers[0].complete();expect(f.removed).toEqual([f.buffers[0]]);expect(f.errors).toEqual([]);
});
test('evicts decoded media behind playback before appending more compressed data',()=>{
 const f=fixture();f.time(100);f.buffers[0].buffered={length:1,start:()=>0,end:()=>200};f.sink.append({cursor:1,track:0,append:1,data:btoa('a')});expect(f.buffers[0].calls).toEqual([['remove',0,70]]);f.buffers[0].complete();expect(f.buffers[0].calls.at(-1)?.[0]).toBe('append');expect(f.errors).toEqual([]);
});

test('stops requesting bytes while the native decoder reports quota pressure',async()=>{
 vi.useFakeTimers();const f=fixture();try{const b=f.buffers[0],append=b.appendBuffer.bind(b);b.buffered={length:1,start:()=>0,end:()=>10};let blocked=true;b.appendBuffer=(bytes)=>{if(blocked)throw new DOMException('full','QuotaExceededError');append(bytes);};f.sink.append({cursor:1,track:0,append:1,data:btoa('a')});expect(f.sink.needsData).toBe(false);expect(f.errors).toEqual([]);blocked=false;await vi.advanceTimersByTimeAsync(250);expect(f.sink.needsData).toBe(true);expect(b.calls.at(-1)?.[0]).toBe('append');}finally{f.sink.dispose();vi.useRealTimers();}
});

test('independent quota retries unblock both audio and video tracks',async()=>{
 vi.useFakeTimers();const f=fixture();try{f.sink.updateTracks([{id:0,mime:'video/mp4'},{id:1,mime:'audio/mp4'}]);let blocked=true;for(const [id,b]of f.buffers.entries()){const append=b.appendBuffer.bind(b);b.buffered={length:1,start:()=>0,end:()=>10};b.appendBuffer=bytes=>{if(blocked)throw new DOMException('full','QuotaExceededError');append(bytes);};f.sink.append({cursor:id+1,track:id,append:id+1,data:btoa('a')});}expect(f.sink.needsData).toBe(false);blocked=false;await vi.advanceTimersByTimeAsync(250);expect(f.sink.needsData).toBe(true);expect(f.buffers.every(b=>b.calls.at(-1)?.[0]==='append')).toBe(true);expect(f.errors).toEqual([]);}finally{f.sink.dispose();vi.useRealTimers();}
});
