import {afterEach,expect,it,vi} from 'vitest';
import {CodexVoiceCalls} from '../src/server/codex-voice';
import type {CodexNotification} from '../src/server/codex-bridge';
import {createCodexControlHandlers} from '../src/server/remote/codex';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';

const thread='11111111-1111-4111-8111-111111111111',callId='22222222-2222-4222-8222-222222222222',otherId='33333333-3333-4333-8333-333333333333';
const offer={callId,sdp:'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n'};
function setup(){
 const listeners=new Set<(e:CodexNotification)=>void>();
 const rpc={request:vi.fn(async(_method:string,_params:Record<string,unknown>)=>({})),onEvent:(fn:(e:CodexNotification)=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn);};}};
 const calls=new CodexVoiceCalls(async()=>({threadId:thread,rpc}));
 const emit=(method:string,params:Record<string,unknown>={})=>listeners.forEach(fn=>fn({method:'thread/realtime/'+method,params:{threadId:thread,...params}}));
 async function open(id=callId){
  const task=calls.start(thread,'phone',{...offer,callId:id},()=>{});
  await Promise.resolve();emit('started',{realtimeSessionId:id});emit('sdp',{sdp:'v=0\r\nanswer'});
  return task;
 }
 return {calls,rpc,emit,open,listeners};
}
afterEach(()=>vi.useRealTimers());
it('negotiates audio on the selected native thread and only its owning call can keep it alive or stop it',async()=>{
 const {calls,rpc,open,listeners}=setup();
 expect(await open()).toEqual({callId,sdp:'v=0\r\nanswer'});
 expect(rpc.request).toHaveBeenCalledWith('thread/realtime/start',{threadId:thread,realtimeSessionId:callId,voiceSessionId:callId,outputModality:'audio',version:'v3',transport:{type:'webrtc',sdp:offer.sdp}});
 await expect(calls.start(thread,'desktop',{...offer,callId:otherId},()=>{})).rejects.toThrow('已有语音');
 await calls.stop(thread,'desktop',callId);await calls.stop(thread,'phone',otherId);
 expect(()=>calls.touch(thread,'desktop',callId)).toThrow();expect(calls.touch(thread,'phone',callId)).toEqual({callId});
 await calls.stop(thread,'phone',callId);expect(listeners.size).toBe(0);
 expect(rpc.request.mock.calls.map(([m])=>m)).toEqual(['thread/realtime/start','thread/realtime/stop']);
 await open(otherId);await calls.stop(thread,'phone',callId);expect(calls.touch(thread,'phone',otherId)).toEqual({callId:otherId});
 await calls.close();
});
it('expires an abandoned call and ignores another thread’s answer',async()=>{
 vi.useFakeTimers();const {calls,emit,rpc}=setup();let resolved=false;
 const task=calls.start(thread,'phone',offer,()=>{}).then(value=>{resolved=true;return value;});
 await Promise.resolve();emit('started',{realtimeSessionId:callId});emit('sdp',{threadId:'other',sdp:'v=0 other'});
 await vi.advanceTimersByTimeAsync(1000);expect(resolved).toBe(false);
 emit('sdp',{sdp:'v=0 ok'});await task;
 await vi.advanceTimersByTimeAsync(29000);calls.touch(thread,'phone',callId);
 await vi.advanceTimersByTimeAsync(46000);
 expect(()=>calls.touch(thread,'phone',callId)).toThrow();expect(rpc.request.mock.calls.at(-1)?.[0]).toBe('thread/realtime/stop');
});
it('cleans up when hung up during negotiation, and never stops a different native client',async()=>{
 const {calls,emit,rpc}=setup();
 const pending=calls.start(thread,'phone',offer,()=>{});const rejected=expect(pending).rejects.toThrow();
 await Promise.resolve();await calls.stop(thread,'phone',callId);await rejected;
 rpc.request.mockClear();
 const another=calls.start(thread,'phone',offer,()=>{});const closed=expect(another).rejects.toThrow();
 await Promise.resolve();emit('started',{realtimeSessionId:otherId});await closed;
 expect(rpc.request.mock.calls.map(([m])=>m)).toEqual(['thread/realtime/start']);
});
it('validates remote signaling, rechecks authorization, and never exposes raw provider diagnostics',async()=>{
 const {calls,emit,rpc}=setup();
 const execute=createRemoteDispatcher(createCodexControlHandlers({voice:calls,list:vi.fn(),answer:vi.fn(),queue:vi.fn(),actOnQueue:vi.fn()}));
 const context={accessMode:'local' as const,csrfToken:'',fileOwner:'phone',signal:new AbortController().signal,assertAuthorized(){}};
 const call={operation:'codex.voiceStart',params:{id:thread},query:{}};
 expect((await execute({...call,body:{...offer,sdp:'invalid'}},context)).status).toBe(400);
 await expect(calls.start(thread,'phone',offer,()=>{throw Error('已撤销');})).rejects.toThrow('已撤销');
 expect(rpc.request).not.toHaveBeenCalled();
 const task=execute({...call,body:offer},context);await Promise.resolve();await Promise.resolve();
 emit('error',{message:'internal-private-transport-url'});const result=await task;
 expect(result.status).toBe(503);expect(JSON.stringify(result)).not.toContain('internal-private');
});
