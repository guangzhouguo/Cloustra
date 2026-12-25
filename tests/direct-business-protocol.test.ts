import {describe,it,expect} from 'vitest';
import {DirectBufferBudget} from '../src/shared/direct-frames.js';
import {BUSINESS_VERSION,BUSINESS_CHANNELS,parseBusinessFrame,encodeBusinessControl} from '../src/shared/direct-business-protocol.js';
import {encodeBinaryFrame,decodeBinaryFrame,BinaryAssembler,BusinessSendQueue,StreamCredit} from '../src/shared/direct-binary-frames.js';
const epoch='ae7bd193-fcf0-4348-a27d-874ce69579df';
describe('v2 transport boundaries',()=>{
 it('separates all three channel identities and rejects mixed wire versions',()=>{
  expect(Object.keys(BUSINESS_CHANNELS)).toEqual(['control','interaction','bulk']);
  const frame=encodeBusinessControl({type:'ping',version:BUSINESS_VERSION,peerEpoch:epoch,nonce:epoch});
  expect(parseBusinessFrame('control',frame)).toMatchObject({type:'ping'});
  expect(()=>parseBusinessFrame('control',frame.replace(BUSINESS_VERSION,'direct-session-v1'))).toThrow();
  expect(()=>parseBusinessFrame('bulk',frame)).toThrow();
  expect(()=>parseBusinessFrame('interaction',new Uint8Array([0]))).toThrow();
 });
 it('keeps binary frames within 16384 bytes and the smaller negotiated maximum',()=>{
  const encoded=encodeBinaryFrame({kind:'stream',streamId:1,offset:0,total:16360,bytes:new Uint8Array(16360)});
  expect(encoded.byteLength).toBeLessThanOrEqual(16384);
  expect(decodeBinaryFrame(encoded)).toMatchObject({offset:0,total:16360});
  expect(()=>decodeBinaryFrame(encoded,4096)).toThrow();
  expect(()=>encodeBinaryFrame({kind:'stream',streamId:1,offset:0,total:4096,bytes:new Uint8Array(4096)},4096)).toThrow();
 });
 it('rejects offsets, reused stream IDs and mismatched lengths while releasing cancellation budgets',()=>{
  const budget=new DirectBufferBudget(),assembler=new BinaryAssembler(budget,8,8*1024*1024);
  const first=encodeBinaryFrame({kind:'json',streamId:1,offset:0,total:20,bytes:new Uint8Array(10)});
  expect(assembler.accept(first)).toBeNull();expect(budget.bufferedBytes).toBe(20);
  expect(()=>assembler.accept(first)).toThrow();assembler.cancel(1);expect(budget.bufferedBytes).toBe(0);
  expect(()=>assembler.accept(first)).toThrow();
  const bad=encodeBinaryFrame({kind:'json',streamId:2,offset:0,total:10,bytes:new Uint8Array(10)});new DataView(bad.buffer).setUint32(12,1);expect(()=>decodeBinaryFrame(bad)).toThrow();
 });
 it('withholds credit until receiver consumption and bounds the receive window',()=>{
  const credit=new StreamCredit();credit.grant(0,262144);credit.take(262144);expect(()=>credit.take(1)).toThrow();
  expect(()=>credit.grant(262145,262144)).toThrow();credit.grant(262144,1048576);credit.take(1048576);
  expect(()=>credit.grant(1310720,1048577)).toThrow();
 });
 it('bounds native sends and keeps control independent of stalled bulk',async()=>{
  const budget=new DirectBufferBudget(),sent:(string|Uint8Array)[]=[];let amount=1048576;
  const bulk=new BusinessSendQueue('bulk',{bufferedAmount:()=>amount,send:f=>{sent.push(f);}},budget);
  const control=new BusinessSendQueue('control',{bufferedAmount:()=>0,send:f=>{sent.push(f);}},budget);
  const frame=encodeBinaryFrame({kind:'stream',streamId:1,offset:0,total:10,bytes:new Uint8Array(10)});
  const pending=bulk.enqueue(frame);await control.enqueue(encodeBusinessControl({type:'ping',version:BUSINESS_VERSION,peerEpoch:epoch,nonce:epoch}));
  expect(sent).toHaveLength(1);amount=0;bulk.flush();await pending;expect(sent).toHaveLength(2);bulk.close();control.close();expect(budget.bufferedBytes).toBe(0);
 });
});
it('reserves the 128 MiB instance budget across live and still-draining peer buffers',()=>{
 const instance=new DirectBufferBudget(128*1024*1024);const peers=Array.from({length:8},()=>new DirectBufferBudget(16*1024*1024,instance));for(const peer of peers)peer.reserve(16*1024*1024);expect(instance.bufferedBytes).toBe(134217728);const replacement=new DirectBufferBudget(16*1024*1024,instance);expect(()=>replacement.reserve(1)).toThrow();peers[0].release(16*1024*1024);replacement.reserve(16*1024*1024);for(const peer of peers.slice(1))peer.release(16*1024*1024);replacement.release(16*1024*1024);expect(instance.bufferedBytes).toBe(0);
});
it('rejects a first stream grant above the initial window even when below the later maximum',()=>{expect(()=>new StreamCredit().grant(0,262145)).toThrow();});
it('admits only registered binary upload purposes within their stricter business limits',async()=>{const {uploadMetadataSchema}=await import('../src/shared/remote/transfers.js');const metadata={id:epoch,name:'synthetic.png',mime:'image/png',size:21*1024*1024,sha256:'a'.repeat(64),purpose:{operation:'core.uploadCodexImage',params:{},query:{name:'synthetic.png',mime:'image/png',uploadId:epoch}}};expect(()=>uploadMetadataSchema.parse(metadata)).toThrow();expect(()=>uploadMetadataSchema.parse({...metadata,size:1,purpose:{operation:'core.bootstrap',params:{},query:{}}})).toThrow();});
it('rejects mutation operations in the download resolver command',async()=>{const {businessCommandSchema}=await import('../src/shared/direct-business-protocol.js');expect(()=>businessCommandSchema.parse({kind:'download-open',call:{operation:'core.stopTask',params:{id:epoch},query:{},body:{}}})).toThrow();});
it('bounds cancellation drain metadata, validates late frames and expires tombstones',()=>{
 let now=0;const budget=new DirectBufferBudget(),assembler=new BinaryAssembler(budget,8,65536,()=>now);
 for(let id=1;id<=64;id++)assembler.drain(id,'stream',20);expect(budget.bufferedBytes).toBe(0);expect(()=>assembler.drain(65,'stream',20)).toThrow();
 const frame=(id:number,offset=0,total=20)=>encodeBinaryFrame({kind:'stream',streamId:id,offset,total,bytes:new Uint8Array(10)});
 expect(assembler.accept(frame(1))).toBeNull();expect(budget.bufferedBytes).toBe(0);expect(()=>assembler.accept(frame(1))).toThrow();expect(()=>assembler.accept(frame(1,10,21))).toThrow();expect(assembler.accept(frame(1,10))).toBeNull();expect(()=>assembler.accept(frame(1))).toThrow();
 now=15000;expect(()=>assembler.accept(frame(2))).toThrow();assembler.drain(65,'stream',20);expect(assembler.accept(frame(65))).toBeNull();expect(budget.bufferedBytes).toBe(0);
});
it('does not reject an earlier ordinary stream overtaken by a later cancellation on control',()=>{
 const budget=new DirectBufferBudget(),assembler=new BinaryAssembler(budget);assembler.drain(2,'json');const frame=(id:number)=>encodeBinaryFrame({kind:'json',streamId:id,offset:0,total:1,bytes:new Uint8Array(1)});expect(assembler.accept(frame(1))).toMatchObject({streamId:1});expect(assembler.accept(frame(2))).toBeNull();expect(budget.bufferedBytes).toBe(0);
});
