import {expect,it,vi,afterEach} from 'vitest';
import {randomUUID} from 'node:crypto';
import {bindVerificationSession} from '../src/server/browser/verification-session';
import {encodeVerificationPacket,decodeVerificationPacket} from '../src/shared/direct-verification';
afterEach(()=>vi.useRealTimers());
it('shares owner-scoped two-frame window, stale click rejection and acknowledged-once input over a binary wire',async()=>{
 vi.useFakeTimers();const jobId=randomUUID(),verificationId=randomUUID(),sent:any[]=[];let receive!:(v:unknown)=>void,publish!:(v:any)=>void;
 const input=vi.fn(async()=>{}),service={get:()=>({status:'waiting',verification:{id:verificationId}}),openVerificationStream:async(_a:string,_b:string,frame:any)=>{publish=frame;return {input,refresh:async()=>{},close:async()=>{}};}};
 const wire={bufferedBytes:()=>0,send:(message:any)=>{sent.push(decodeVerificationPacket(encodeVerificationPacket(jobId,message)).message);},onMessage:(f:any)=>{receive=f;return()=>{};},onClose:()=>()=>{},close:()=>{}};
 const close=bindVerificationSession(wire,service as any,()=>true);
 receive({type:'verification.open',jobId,verificationId});await Promise.resolve();await Promise.resolve();
 const frame=()=>({id:randomUUID(),verificationId,width:480,height:800,image:'data:image/jpeg;base64,/9j/2Q=='});
 const a=frame(),b=frame(),c=frame(),d=frame();publish(a);await vi.advanceTimersByTimeAsync(100);publish(b);publish(c);publish(d);await vi.advanceTimersByTimeAsync(1000);
 expect(sent.filter(x=>x.type==='verification.frame').map(x=>x.frame.id)).toEqual([a.id,b.id]);
 receive({type:'verification.presented',frameId:b.id});await vi.advanceTimersByTimeAsync(100);expect(sent.filter(x=>x.type==='verification.frame').at(-1).frame).toEqual(d);
 const requestId=randomUUID(),body={requestId,verificationId,frameId:a.id,action:{kind:'click',x:10,y:20}};receive({type:'verification.input',body});expect(input).not.toHaveBeenCalled();
 body.frameId=b.id;receive({type:'verification.input',body});await Promise.resolve();await Promise.resolve();await Promise.resolve();receive({type:'verification.input',body});await Promise.resolve();expect(input).toHaveBeenCalledOnce();expect(sent.filter(x=>x.type==='verification.ack')).toHaveLength(2);close();
});
