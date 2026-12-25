import { expect, it } from 'vitest';
import { DirectFrameAssembler, encodeDirectPayload, DirectSendQueue, DirectBufferBudget } from '../src/shared/direct-frames.js';
const id='ae7bd193-fcf0-4348-a27d-874ce69579df';
it('round trips large multibyte JSON within every serialized frame limit',()=>{
 const payload={text:'你好🙂'.repeat(15000)}; const frames=Array.from(encodeDirectPayload('response',id,payload));expect(frames.length).toBeGreaterThan(3);const assembler=new DirectFrameAssembler(['response']);let result;for(const frame of frames){expect(new TextEncoder().encode(frame).length).toBeLessThanOrEqual(16384);result=assembler.accept(frame)??result;}expect(result).toEqual({kind:'response',callId:id,payload});expect(assembler.bufferedBytes).toBe(0);
});
it('rejects oversized payload, malformed, replayed, out of order and excess active calls',()=>{
 expect(()=>Array.from(encodeDirectPayload('request',id,{text:'x'.repeat(524288)}))).toThrow();const frames=Array.from(encodeDirectPayload('response',id,{text:'x'.repeat(30000)}));const assembler=new DirectFrameAssembler(['response']);expect(()=>assembler.accept(frames[1])).toThrow();expect(()=>assembler.accept('{')).toThrow();assembler.accept(frames[0]);expect(()=>assembler.accept(frames[0])).toThrow();
 const many=new DirectFrameAssembler(['response']);for(let i=0;i<8;i++)many.accept(Array.from(encodeDirectPayload('response',`ae7bd193-fcf0-4348-a27d-${String(i).padStart(12,'0')}`,{text:'x'.repeat(30000)}))[0]);expect(()=>many.accept(Array.from(encodeDirectPayload('response',id,{text:'x'.repeat(30000)}))[0])).toThrow();many.clear();expect(many.bufferedBytes).toBe(0);
});
it('bounds both outgoing queue and channel watermarks and preserves order',async()=>{
 let buffered=1048576;const sent:string[]=[];const queue=new DirectSendQueue('data',{bufferedAmount:()=>buffered,send:frame=>{sent.push(frame);return true;}});const frame=Array.from(encodeDirectPayload('request',id,{ok:true}))[0];const pending=queue.enqueue(frame);expect(sent).toEqual([]);buffered=300000;queue.flush();expect(sent).toEqual([]);buffered=0;queue.flush();await pending;expect(sent).toEqual([frame]);queue.close();await expect(queue.enqueue(frame)).rejects.toThrow();
 const stalled=new DirectSendQueue('control',{bufferedAmount:()=>65536,send:()=>true});const control=JSON.stringify({type:'ping',peerEpoch:id,nonce:id});const promises:Promise<void>[]=[];let refused=false;for(let i=0;i<1000;i++){const p=stalled.enqueue(control).catch(()=>{refused=true;});promises.push(p);}await Promise.resolve();expect(refused).toBe(true);stalled.close();await Promise.all(promises);
});
it('shares an aggregate budget across assembly and sending and releases it on cancellation',()=>{
 const budget=new DirectBufferBudget(50000),assembler=new DirectFrameAssembler(['response'],budget);
 const frames=Array.from(encodeDirectPayload('response',id,{text:'x'.repeat(30000)}));assembler.accept(frames[0]);expect(budget.bufferedBytes).toBeGreaterThan(30000);
 expect(()=>Array.from(encodeDirectPayload('response','be7bd193-fcf0-4348-a27d-874ce69579df',{text:'x'.repeat(30000)},budget))).toThrow();assembler.cancel(id);expect(budget.bufferedBytes).toBe(0);
 const iterator=encodeDirectPayload('response',id,{text:'x'.repeat(30000)},budget);iterator.next();expect(budget.bufferedBytes).toBeGreaterThan(30000);iterator.return();expect(budget.bufferedBytes).toBe(0);
});
it('rejects invalid UTF8 and completed-call replay without accepting a partial result',()=>{
 const assembler=new DirectFrameAssembler(['response']);expect(()=>assembler.accept(JSON.stringify({type:'chunk',kind:'response',callId:id,index:0,count:1,bytes:1,data:'/w=='}))).toThrow();assembler.clear();
 const frame=Array.from(encodeDirectPayload('response',id,{ok:true}))[0];expect(assembler.accept(frame)).toEqual({kind:'response',callId:id,payload:{ok:true}});expect(()=>assembler.accept(frame)).toThrow();assembler.clear();expect(assembler.bufferedBytes).toBe(0);
});
it('allows more than 4096 events while rejecting recent replay with a bounded FIFO window',()=>{
 const assembler=new DirectFrameAssembler(['event']);let first='',latest='';
 for(let i=0;i<4100;i++){
  const callId=`ae7bd193-fcf0-4348-a27d-${String(i).padStart(12,'0')}`;
  const frame=Array.from(encodeDirectPayload('event',callId,{sequence:i}))[0];if(i===0)first=frame;latest=frame;
  expect(assembler.accept(frame)).toEqual({kind:'event',callId,payload:{sequence:i}});
 }
 expect(()=>assembler.accept(latest)).toThrow();
 expect(assembler.accept(first)).toEqual({kind:'event',callId:'ae7bd193-fcf0-4348-a27d-000000000000',payload:{sequence:0}});
 expect(()=>assembler.accept(first)).toThrow();expect(assembler.bufferedBytes).toBe(0);
});
