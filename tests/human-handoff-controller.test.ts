import {it,expect} from 'vitest';
import {connectNativeBrowser} from '../src/client/human-browser/controller';
it('keeps the native result after a lost reply instead of executing the website action again',async()=>{
 let executed=0,exchanges=0,ack=0,done=()=>{};const complete=new Promise<void>(r=>done=r);
 const job={id:'job',taskId:'task',kind:'command',command:{kind:'click',selector:'button'}};
 const bridge={version:1,begin:async()=>'lease',end:async()=>{},state:async()=>({clientId:'client',label:'Test'}),execute:async()=>{executed++;return {id:'job',ok:true};},ack:async()=>{ack++;done();}};
 const stop=connectNativeBrowser(bridge as any,async(path,body:any)=>{expect(path).toBe('/api/browser/human/client');exchanges++;if(exchanges===1)return {job};if(exchanges===2){expect(body.result.id).toBe('job');throw Error('lost reply');}expect(body.result.id).toBe('job');return {job:null,ack:'job'};},()=>{},1);
 await complete;stop();expect(executed).toBe(1);expect(ack).toBe(1);
});
it('keeps the paired client heartbeat active while a native page is still loading',async()=>{let finish=(v:any)=>{},calls=0;const held=new Promise<any>(r=>finish=r),job={id:'long',taskId:'task',kind:'open',url:'https://example.com'};const bridge={version:1,begin:async()=>'lease',end:async()=>{},state:async()=>({clientId:'client',label:'Test'}),execute:()=>held,ack:async()=>{}};const stop=connectNativeBrowser(bridge as any,async()=>{calls++;return {job};},()=>{},1);await new Promise(r=>setTimeout(r,40));const observed=calls;finish({id:'long',ok:true});stop();expect(observed).toBeGreaterThan(2);});
it('does not dispatch a queued native command after the bridge stops during acknowledgement',async()=>{let entered=()=>{},release=()=>{},executions=0;const gate=new Promise<void>(r=>release=r),waiting=new Promise<void>(r=>entered=r);const first={id:'first',taskId:'task',kind:'command',command:{kind:'read'}},second={...first,id:'second',command:{kind:'click',selector:'button'}};const bridge={version:1,begin:async()=>'lease',end:async()=>{},state:async()=>({clientId:'client',label:'Test'}),execute:async(job:any)=>{executions++;return {id:job.id,ok:true};},ack:async()=>{entered();await gate;}};let calls=0;const stop=connectNativeBrowser(bridge as any,async()=>++calls===1?{job:first}:{ack:'first',job:second},()=>{},1);await waiting;stop();release();await new Promise(r=>setTimeout(r,10));expect(executions).toBe(1);});

it('wakes the idle host via its existing channel and flushes the receipt without another polling interval',async()=>{
 const {vi}=await import('vitest');vi.useFakeTimers();
 let wake=()=>{},ipc=()=>{},connected=true,jobs=0,acks=0,calls=0,detach=0;
 const bridge={version:1,begin:async()=>'lease',end:async()=>{},state:async()=>({clientId:'host',label:'Mini'}),execute:async()=>{jobs++;return {id:'one',ok:true};},ack:async()=>{acks++;},onWake:(f:()=>void)=>{ipc=f;return ()=>{detach++;};}};
 const stop=connectNativeBrowser(bridge as any,async(_,body:any)=>{
  calls++;
  if(body.result)return {ack:body.result.id};
  return calls===2?{job:{id:'one'}}:{};
 },()=>{},400,{available:()=>connected,subscribe:f=>{wake=f;return ()=>{detach++;};}});
 try{
  await vi.advanceTimersByTimeAsync(1200);
  expect(calls).toBe(1);
  wake();wake();await vi.advanceTimersByTimeAsync(20);
  expect([jobs,acks]).toEqual([1,1]);
  expect(calls).toBeLessThanOrEqual(4);
  const before=calls;ipc();await vi.advanceTimersByTimeAsync(20);expect(calls).toBe(before+1);
  connected=false;wake();await vi.advanceTimersByTimeAsync(430);expect(calls).toBeGreaterThanOrEqual(before+3);
  stop();expect(detach).toBe(2);const final=calls;wake();ipc();await vi.advanceTimersByTimeAsync(8000);expect(calls).toBe(final);
 }finally{stop();vi.useRealTimers();}
});
