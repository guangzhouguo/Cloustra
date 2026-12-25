import {DirectBufferBudget} from './direct-frames.js';
import {directByteLength} from './direct-protocol.js';
import {BUSINESS_LIMITS,parseBusinessFrame,type BusinessChannel,type BusinessFrame} from './direct-business-protocol.js';
export interface BinaryFrame {kind:'json'|'stream'|'verification'|'browser'|'network';streamId:number;offset:number;total:number;bytes:Uint8Array}
const HEADER=24,MAGIC=0x44423200;
export function encodeBinaryFrame(frame:BinaryFrame,max:number=16384):Uint8Array{
 if(!Number.isSafeInteger(max)||max<=HEADER||frame.bytes.length+HEADER>Math.min(16384,max))throw Error('binary-length');
 const output=new Uint8Array(HEADER+frame.bytes.length),view=new DataView(output.buffer);
 view.setUint32(0,MAGIC);view.setUint8(4,frame.kind==='json'?1:frame.kind==='stream'?2:frame.kind==='verification'?3:frame.kind==='browser'?4:5);view.setUint32(8,frame.streamId);view.setUint32(12,frame.offset);view.setUint32(16,frame.total);view.setUint32(20,frame.bytes.length);output.set(frame.bytes,HEADER);
 for(const n of [frame.streamId,frame.offset,frame.total])if(!Number.isSafeInteger(n)||n<0||n>0xffffffff)throw Error('binary-range');
 decodeBinaryFrame(output,max);return output;
}
export function decodeBinaryFrame(bytes:Uint8Array,max:number=16384):BinaryFrame{
 if(bytes.byteLength<=HEADER||bytes.byteLength>Math.min(16384,max))throw Error('binary-length');
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),kind=view.getUint8(4),streamId=view.getUint32(8),offset=view.getUint32(12),total=view.getUint32(16),length=view.getUint32(20);
 if(view.getUint32(0)!==MAGIC||![1,2,3,4,5].includes(kind)||view.getUint8(5)||view.getUint16(6)||!streamId||!total||offset+length>total||length!==bytes.byteLength-HEADER)throw Error('binary-header');
 return {kind:kind===1?'json':kind===2?'stream':kind===3?'verification':kind===4?'browser':'network',streamId,offset,total,bytes:bytes.subarray(HEADER)};
}
export function* splitBinary(kind:BinaryFrame['kind'],streamId:number,bytes:Uint8Array,max:number=16384){
 const chunk=Math.min(16384,max)-HEADER;if(chunk<1)throw Error('binary-max');
 for(let offset=0;offset<bytes.length;offset+=chunk)yield encodeBinaryFrame({kind,streamId,offset,total:bytes.length,bytes:bytes.subarray(offset,offset+chunk)},max);
}
/** Ordered channels allow a monotonic ID high-water mark without an unbounded replay set. */
export class BinaryAssembler {
 private active=new Map<number,{bytes:Uint8Array;offset:number;kind:BinaryFrame['kind']}>();private last=0;
 private cancelled=new Map<number,{kind:BinaryFrame['kind'];total?:number;offset:number;expires:number}>();
 constructor(private budget:DirectBufferBudget,private slots=8,private maxBytes:number=BUSINESS_LIMITS.jsonBytes,private now=Date.now){}
 private expire(){for(const [id,state] of this.cancelled)if(this.now()>=state.expires){this.cancelled.delete(id);this.last=Math.max(this.last,id);}}
 /** Release payload memory immediately, retaining only bounded, direction-local drain metadata. */
 drain(id:number,kind:BinaryFrame['kind'],total?:number){
  this.expire();const state=this.active.get(id);if(this.cancelled.has(id)||!state&&id<=this.last)return;
  if(this.cancelled.size>=64||total!==undefined&&total>this.maxBytes||state&&state.kind!==kind)throw Error('binary-cancel');
  this.cancelled.set(id,{kind,total:state?.bytes.length??total,offset:state?.offset??0,expires:this.now()+15000});
  if(state){this.active.delete(id);this.budget.release(state.bytes.length);}
 }
 discardCancelled(raw:Uint8Array,max:number=16384):boolean{
  this.expire();const f=decodeBinaryFrame(raw,max),state=this.cancelled.get(f.streamId);if(!state)return false;
  if(f.kind!==state.kind||f.offset!==state.offset||f.total>this.maxBytes||state.total!==undefined&&f.total!==state.total)throw Error('binary-cancel-offset');
  state.total=f.total;state.offset+=f.bytes.length;this.last=Math.max(this.last,f.streamId);if(state.offset===state.total)this.cancelled.delete(f.streamId);return true;
 }
 accept(raw:Uint8Array,max:number=16384):{streamId:number;bytes:Uint8Array}|null{
  if(this.discardCancelled(raw,max))return null;const f=decodeBinaryFrame(raw,max);let state=this.active.get(f.streamId);
  if(!state){if(f.offset!==0||f.streamId<=this.last||this.active.size>=this.slots||f.total>this.maxBytes)throw Error('binary-stream');this.budget.reserve(f.total);try{state={bytes:new Uint8Array(f.total),offset:0,kind:f.kind};}catch(e){this.budget.release(f.total);throw e;}this.active.set(f.streamId,state);this.last=f.streamId;}
  if(state.offset!==f.offset||state.bytes.length!==f.total||state.kind!==f.kind)throw Error('binary-offset');state.bytes.set(f.bytes,f.offset);state.offset+=f.bytes.length;
  if(state.offset!==f.total)return null;this.active.delete(f.streamId);this.budget.release(f.total);return {streamId:f.streamId,bytes:state.bytes};
 }
 cancel(id:number){const s=this.active.get(id);if(s){this.active.delete(id);this.budget.release(s.bytes.length);}this.last=Math.max(this.last,id);}
 clear(){for(const id of this.active.keys())this.cancel(id);this.cancelled.clear();}
 get size(){return this.active.size;}
}
/** Absolute consumed offsets prevent duplicate grants from growing a send window. */
export class StreamCredit {
 private consumed=-1;private sent=0;private end=0;
 grant(offset:number,bytes:number){if(!Number.isSafeInteger(offset)||offset<0||offset<=this.consumed||offset>this.sent||!Number.isSafeInteger(bytes)||bytes<0||bytes>1048576||this.consumed<0&&bytes>262144)throw Error('stream-credit');this.consumed=offset;this.end=offset+bytes;}
 take(bytes:number){if(!Number.isSafeInteger(bytes)||bytes<0||this.sent+bytes>this.end)throw Error('stream-credit-exhausted');this.sent+=bytes;}
 get available(){return this.end-this.sent;}
}
interface Sink {bufferedAmount():number;send(frame:BusinessFrame):boolean|void}
interface Queued {frame:BusinessFrame;bytes:number;charge:number;resolve():void;reject(error:Error):void}
/** Independent SCTP streams and queues preserve interactive/control headroom. */
export class BusinessSendQueue {
 private queue:Queued[]=[];private stopped=false;private paused=false;private queued=0;
 private high:number;private low:number;
 constructor(private channel:BusinessChannel,private sink:Sink,private budget:DirectBufferBudget,private max:number=16384){this.high=channel==='control'?65536:channel==='interaction'?262144:1048576;this.low=this.high/4;budget.reserve(this.high);}
 enqueue(frame:BusinessFrame):Promise<void>{return new Promise((resolve,reject)=>{try{if(this.stopped)throw Error('queue-closed');parseBusinessFrame(this.channel,frame,this.max);const bytes=typeof frame==='string'?directByteLength(frame):frame.byteLength,charge=bytes*(typeof frame==='string'?2:1);if(this.queued+bytes>this.high)throw Error('queue-quota');this.budget.reserve(charge);this.queued+=bytes;this.queue.push({frame,bytes,charge,resolve,reject});this.flush();}catch(e){reject(e instanceof Error?e:Error('queue-invalid'));}});}
 flush(){if(this.stopped)return;try{let amount=this.sink.bufferedAmount();if(!Number.isFinite(amount)||amount<0||amount>this.high)throw Error('native-overflow');if(this.paused&&amount>this.low)return;this.paused=false;while(this.queue.length){const item=this.queue[0];if(amount+item.bytes>this.high){this.paused=true;return;}this.sink.send(item.frame);this.queue.shift();this.queued-=item.bytes;this.budget.release(item.charge);item.resolve();amount=this.sink.bufferedAmount();if(!Number.isFinite(amount)||amount<0||amount>this.high)throw Error('native-overflow');}}catch{this.close(Error('native-send'));}}
 close(error=Error('queue-closed')){if(this.stopped)return;this.stopped=true;for(const item of this.queue.splice(0)){this.budget.release(item.charge);item.reject(error);}this.queued=0;this.budget.release(this.high);}
}
