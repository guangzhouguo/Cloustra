import {afterEach,expect,it,vi} from 'vitest';
import {createServer} from 'node:http';
import {WebSocket,WebSocketServer} from 'ws';
import {bindSessionMessageSocket} from '../src/server/session-message-socket';
import {attachSessionMessageSocket,sessionMessageSocketReady,trySubmitSessionMessage} from '../src/client/session-message-socket';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
const threadId='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const close of cleanups.splice(0).reverse())await close();});
async function fixture(options:{hold?:boolean;fastThread?:string;advertise?:boolean}={}){
 const server=createServer(),wss=new WebSocketServer({server,maxPayload:16384}),calls:any[]=[];
 let authorized=true,peer:WebSocket|undefined,release:()=>void=()=>{};
 const held=new Promise<void>(resolve=>{release=resolve;});
 const execute=createRemoteDispatcher({'codex.send':async call=>{
  calls.push(call);if(options.hold&&call.params.id!==options.fastThread)await held;
  return {kind:'json',status:202,body:{threadId:call.params.id,requestId:(call.body as any).requestId,text:(call.body as any).text,status:'submitting'}};
 }});
 wss.on('connection',socket=>{peer=socket;if(options.advertise!==false)bindSessionMessageSocket(socket,{authorize:()=>authorized?{accessMode:'local',csrfToken:'fixture-token'}:null,execute});});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url=`ws://127.0.0.1:${(server.address()as {port:number}).port}`;
 const clients:WebSocket[]=[],detach:Array<()=>void>=[];
 const connect=()=>{const socket=new WebSocket(url);clients.push(socket);detach.push(attachSessionMessageSocket(socket as unknown as globalThis.WebSocket,()=>{}));return socket;};
 connect();if(options.advertise!==false)await vi.waitFor(()=>expect(sessionMessageSocketReady()).toBe(true));
 else await vi.waitFor(()=>expect(clients[0].readyState).toBe(WebSocket.OPEN));
 cleanups.push(async()=>{release();detach.forEach(fn=>fn());clients.forEach(ws=>ws.terminate());wss.clients.forEach(ws=>ws.terminate());await new Promise<void>(resolve=>wss.close(()=>resolve()));await new Promise<void>(resolve=>server.close(()=>resolve()));});
 return {calls,connect,release,client:clients[0],revoke:()=>{authorized=false;},peer:()=>peer!};
}
const request=()=>({requestId:crypto.randomUUID(),text:'原文\n请继续处理。'});
it('submits exact session input over a ready socket and returns the durable receipt',async()=>{
 const f=await fixture(),body=request();
 const result=await trySubmitSessionMessage(threadId,body,'fixture-token');
 expect(result).toMatchObject({status:202,body:{threadId,requestId:body.requestId,text:body.text,status:'submitting'}});
 expect(f.calls).toEqual([{operation:'codex.send',params:{id:threadId},query:{},body}]);
});
it('leaves old hosts and oversized messages undispatched for the existing HTTP path',async()=>{
 const old=await fixture({advertise:false});expect(trySubmitSessionMessage(threadId,request(),'fixture-token')).toBeUndefined();expect(old.calls).toEqual([]);
 const live=await fixture();expect(trySubmitSessionMessage(threadId,{...request(),text:'汉'.repeat(6000)},'fixture-token')).toBeUndefined();expect(live.calls).toEqual([]);
});
it.each(['csrf','revoked'])('rejects %s authorization before executing any message',async reason=>{
 const f=await fixture();if(reason==='revoked')f.revoke();
 const result=await trySubmitSessionMessage(threadId,request(),reason==='csrf'?'wrong-token':'fixture-token');
 expect(result?.status).toBe(403);expect(f.calls).toEqual([]);
});
it('never replays a dispatched message when the receipt is lost and the socket reconnects',async()=>{
 const f=await fixture({hold:true}),body=request();
 const result=trySubmitSessionMessage(threadId,body,'fixture-token')!.catch(error=>error);
 await vi.waitFor(()=>expect(f.calls).toHaveLength(1));f.peer().terminate();
 expect(await result).toMatchObject({code:'SESSION_SEND_UNCERTAIN'});
 f.connect();await vi.waitFor(()=>expect(sessionMessageSocketReady()).toBe(true));f.release();
 expect(f.calls).toHaveLength(1);expect(f.calls[0].body.requestId).toBe(body.requestId);
});
it('cannot accept a response for a different session even with the same request identity',async()=>{
 const f=await fixture({hold:true}),body=request();
 const raw=new Promise<any>(resolve=>f.peer().once('message',bytes=>resolve(JSON.parse(bytes.toString()))));
 const result=trySubmitSessionMessage(threadId,body,'fixture-token')!.catch(error=>error),frame=await raw;
 f.peer().send(JSON.stringify({type:'session.result',id:frame.id,threadId:other,requestId:body.requestId,result:{status:202,body:{threadId:other,requestId:body.requestId}}}));
 expect(await result).toMatchObject({code:'SESSION_SEND_UNCERTAIN'});expect(f.calls).toHaveLength(1);
});

it('accepts new submissions on the same socket while 32 other Sessions await receipts',async()=>{
 const fastThread=crypto.randomUUID(),f=await fixture({hold:true,fastThread});
 const batch=Array.from({length:32},()=>({id:crypto.randomUUID(),body:request()}));
 const pending=batch.map(({id,body})=>trySubmitSessionMessage(id,body,'fixture-token'));
 const receipts=Promise.allSettled(pending);
 try{
  await vi.waitFor(()=>expect(f.calls).toHaveLength(batch.length));
  const fast=request();
  expect(await trySubmitSessionMessage(fastThread,fast,'fixture-token')).toMatchObject({
   status:202,body:{threadId:fastThread,requestId:fast.requestId},
  });
 }finally{f.release();}
 expect(await receipts).toMatchObject(batch.map(({id,body})=>({
  status:'fulfilled',value:{status:202,body:{threadId:id,requestId:body.requestId}},
 })));
 expect(f.calls).toHaveLength(batch.length+1);
});

it('routes ZCode over the same session socket without blocking Codex while the native host resumes',async()=>{
 const f=await fixture({hold:true,fastThread:other});
 const zcode={...request(),agent:'zcode' as const,attachmentIds:[crypto.randomUUID()]};
 const codex=request();
 const pending=trySubmitSessionMessage(threadId,zcode,'fixture-token');
 try{
  await vi.waitFor(()=>expect(f.calls).toHaveLength(1));
  expect(await trySubmitSessionMessage(other,codex,'fixture-token')).toMatchObject({status:202,body:{requestId:codex.requestId}});
  expect(f.calls).toEqual([
   {operation:'codex.send',params:{id:threadId},query:{},body:zcode},
   {operation:'codex.send',params:{id:other},query:{},body:codex}
  ]);
 }finally{f.release();}
 expect(await pending).toMatchObject({status:202,body:{requestId:zcode.requestId,threadId}});
});
