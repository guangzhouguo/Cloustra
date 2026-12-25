import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {afterEach,expect,it,vi} from 'vitest';
import {bindVerificationSocket} from '../src/server/browser/verification-socket';

function setup(){
  vi.useFakeTimers();vi.setSystemTime(10000);
  const socket=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,send:(raw:string)=>messages.push(JSON.parse(raw)),close:()=>socket.emit('close')});
  const messages:any[]=[],jobId=randomUUID(),verificationId=randomUUID(),inputs:any[]=[];
  let publish!:(frame:any)=>void;
  const port={input:async(body:any)=>{inputs.push(body);},refresh:async()=>{},close:async()=>{}};
  const service={get:()=>({status:'waiting',verification:{id:verificationId}}),openVerificationStream:async(_id:string,_vid:string,onFrame:any)=>{publish=onFrame;return port;},restartVerification:async()=>{}};
  const close=bindVerificationSocket(socket as any,service as any,()=>true);
  const send=(value:unknown)=>socket.emit('message',Buffer.from(JSON.stringify(value)),false);
  send({type:'verification.open',jobId,verificationId});
  const frame=()=>({id:randomUUID(),verificationId,width:480,height:800,image:randomUUID(),pageKind:'challenge'});
  return {socket,messages,send,frame,close,inputs,verificationId,publish:(value:any)=>publish(value),pictures:()=>messages.filter(m=>m.type==='verification.frame').map(m=>m.frame.id)};
}
afterEach(()=>vi.useRealTimers());
it('pipelines two unique frames and cumulatively acknowledges the painted frame while keeping only the newest pending pixels',async()=>{
 const s=setup();try{
  await vi.advanceTimersByTimeAsync(0);
  const a=s.frame(),b=s.frame(),c=s.frame(),d=s.frame();s.publish(a);
  await vi.advanceTimersByTimeAsync(80);s.publish(b);
  expect(s.pictures()).toEqual([a.id,b.id]);
  s.publish(b);s.publish(c);s.publish(d);await vi.advanceTimersByTimeAsync(80);
  expect(s.pictures()).toEqual([a.id,b.id]);
  s.send({type:'verification.presented',frameId:b.id});
  expect(s.pictures()).toEqual([a.id,b.id,d.id]);
  // The renderer skipped decoding A. B is what the human actually saw, even though D was sent.
  const requestId=randomUUID();s.send({type:'verification.input',body:{requestId,verificationId:s.verificationId,frameId:b.id,action:{kind:'click',x:10,y:20}}});
  await vi.advanceTimersByTimeAsync(0);expect(s.inputs).toHaveLength(1);
  expect(s.messages.some(m=>m.type==='verification.ack'&&m.requestId===requestId)).toBe(true);
  s.send({type:'verification.presented',frameId:a.id});
  const invalid=randomUUID();s.send({type:'verification.input',body:{requestId:invalid,verificationId:s.verificationId,frameId:a.id,action:{kind:'click',x:10,y:20}}});
  expect(s.inputs).toHaveLength(1);
 }finally{s.close();}
});
it('wakes the final paced frame at its deadline without waiting for another capture or a one-second heartbeat',async()=>{
 const s=setup();try{
  await vi.advanceTimersByTimeAsync(0);const a=s.frame(),b=s.frame();s.publish(a);
  await vi.advanceTimersByTimeAsync(20);s.publish(b);
  await vi.advanceTimersByTimeAsync(20);s.send({type:'verification.presented',frameId:a.id});
  expect(s.pictures()).toEqual([a.id]);
  await vi.advanceTimersByTimeAsync(40);expect(s.pictures()).toEqual([a.id,b.id]);
 }finally{s.close();}
});
it('adapts pacing to slow acknowledgements, discards duplicate captures and clears old receipts on restart',async()=>{
 const s=setup();try{
  await vi.advanceTimersByTimeAsync(0);const a=s.frame();s.publish(a);s.publish(a);
  await vi.advanceTimersByTimeAsync(800);s.send({type:'verification.presented',frameId:a.id});
  const b=s.frame(),c=s.frame();s.publish(b);s.publish(c);
  await vi.advanceTimersByTimeAsync(80);expect(s.pictures()).toEqual([a.id,b.id]);
  await vi.advanceTimersByTimeAsync(64);expect(s.pictures()).toEqual([a.id,b.id,c.id]);
  s.send({type:'verification.restart',body:{requestId:randomUUID(),verificationId:s.verificationId}});await vi.advanceTimersByTimeAsync(0);
  s.send({type:'verification.presented',frameId:c.id});
  s.send({type:'verification.input',body:{requestId:randomUUID(),verificationId:s.verificationId,frameId:c.id,action:{kind:'click',x:10,y:20}}});
  expect(s.inputs).toHaveLength(0);
 }finally{s.close();}
});
it('bounds buffered socket bytes and delivers only the latest frame after the socket drains',async()=>{
 const s=setup();try{
  await vi.advanceTimersByTimeAsync(0);s.socket.bufferedAmount=300*1024;const a=s.frame(),b=s.frame();s.publish(a);s.publish(b);
  await vi.advanceTimersByTimeAsync(160);expect(s.pictures()).toEqual([]);
  s.socket.bufferedAmount=0;await vi.advanceTimersByTimeAsync(80);expect(s.pictures()).toEqual([b.id]);
  s.close();s.publish(a);await vi.advanceTimersByTimeAsync(2000);expect(s.pictures()).toEqual([b.id]);
 }finally{s.close();}
});
