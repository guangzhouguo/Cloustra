import {afterEach,expect,it,vi} from 'vitest';
import {createServer} from 'node:http';
import {WebSocket,WebSocketServer} from 'ws';
import {bindSessionSyncSocket} from '../src/server/session-sync-socket';
import {attachSessionSyncSocket,sessionSyncSocketReady,tryReadSessionSocket} from '../src/client/session-sync-socket';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import type {RemoteContext} from '../src/server/remote/types';
const id='11111111-1111-4111-8111-111111111111';
const call={operation:'codex.interactions',params:{id},query:{}};
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const cleanup of cleanups.splice(0).reverse())await cleanup();});
async function fixture(options:{legacy?:boolean;hold?:boolean;body?:unknown}={}){
 const server=createServer(),wss=new WebSocketServer({server,maxPayload:16384}),calls:any[]=[],diagnostics:any[]=[];
 let valid=true,peer:WebSocket|undefined,context:RemoteContext|undefined,release=()=>{};
 const held=new Promise<void>(resolve=>{release=resolve;});
 const execute=createRemoteDispatcher({
  'codex.interactions':async(call,ctx)=>{calls.push(call);context=ctx;if(options.hold)await held;return {kind:'json',status:200,body:options.body??{threadId:call.params.id,items:[]}};},
  'documents.getCodexSessionsByIdArtifacts':async(call)=>{calls.push(call);await held;return {kind:'json',status:200,body:{threadId:call.params.id,items:[]}};},
  'workspace.directory':async(call,ctx)=>{calls.push(call);context=ctx;if(options.hold)await held;return {kind:'json',status:200,body:{projects:[],sessions:[]}};},
 });
 wss.on('connection',socket=>{peer=socket;if(!options.legacy)bindSessionSyncSocket(socket,{onDiagnostic:record=>diagnostics.push(record),authorize:()=>valid?{accessMode:'public',csrfToken:'fixture-token'}:null,execute});});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const client=new WebSocket(`ws://127.0.0.1:${(server.address()as {port:number}).port}`);
 const detach=attachSessionSyncSocket(client as unknown as globalThis.WebSocket,()=>{});
 cleanups.push(async()=>{release();detach();client.terminate();wss.clients.forEach(ws=>ws.terminate());await new Promise<void>(resolve=>wss.close(()=>resolve()));await new Promise<void>(resolve=>server.close(()=>resolve()));});
 await vi.waitFor(()=>expect(client.readyState).toBe(WebSocket.OPEN));
 if(!options.legacy)await vi.waitFor(()=>expect(sessionSyncSocketReady()).toBe(true));
 return {calls,diagnostics,client,peer:()=>peer!,revoke:()=>{valid=false;},context:()=>context!,release};
}
it('reads exact session state over the advertised connection',async()=>{
 const f=await fixture();expect(await tryReadSessionSocket(call,'fixture-token')).toEqual({status:200,body:{threadId:id,items:[]}});expect(f.calls).toEqual([call]);
});
it('allows a document thumbnail render to finish beyond the ordinary socket deadline',async()=>{
 const f=await fixture();
 vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
 try {
  const result=tryReadSessionSocket({...call,operation:'documents.getCodexSessionsByIdArtifacts'},'fixture-token')!.catch(error=>error);
  await vi.waitFor(()=>expect(f.calls).toHaveLength(1));
  await vi.advanceTimersByTimeAsync(91_000);
  f.release();
  expect(await result).toEqual({status:200,body:{threadId:id,items:[]}});
 }finally{vi.useRealTimers();}
});
it('reassembles bounded Unicode chunks without mixing concurrent sessions',async()=>{
 const body={text:'汉🙂\\"\n'.repeat(12000)},f=await fixture({body});
 expect(await Promise.all([tryReadSessionSocket(call,'fixture-token'),tryReadSessionSocket({...call,params:{id:crypto.randomUUID()}},'fixture-token')])).toEqual([{status:200,body},{status:200,body}]);expect(f.calls).toHaveLength(2);
});
it('does not dispatch on legacy connections or unsupported writes/files',async()=>{
 const old=await fixture({legacy:true});expect(tryReadSessionSocket(call,'fixture-token')).toBeUndefined();expect(old.calls).toEqual([]);
 const live=await fixture();expect(tryReadSessionSocket({operation:'codex.answer',params:{id},query:{},body:{}},'fixture-token')).toBeUndefined();expect(tryReadSessionSocket({operation:'core.messageText',params:{id},query:{}},'fixture-token')).toBeUndefined();expect(live.calls).toEqual([]);
});
it.each(['csrf','revoked'])('rejects %s before executing reads',async reason=>{
 const f=await fixture();if(reason==='revoked')f.revoke();expect(await tryReadSessionSocket(call,reason==='csrf'?'wrong':'fixture-token')).toMatchObject({status:403});expect(f.calls).toEqual([]);
});
it('rechecks authorization before sending a result after a slow read',async()=>{
 const f=await fixture({hold:true}),result=tryReadSessionSocket(call,'fixture-token')!;await vi.waitFor(()=>expect(f.calls).toHaveLength(1));f.revoke();f.release();expect(await result).toMatchObject({status:403});
});
it('aborts a read on cancellation and never replays it',async()=>{
 const f=await fixture({hold:true}),abort=new AbortController(),result=tryReadSessionSocket(call,'fixture-token',abort.signal)!.catch(error=>error);
 await vi.waitFor(()=>expect(f.calls).toHaveLength(1));abort.abort();expect(await result).toMatchObject({name:'AbortError'});await vi.waitFor(()=>expect(f.context().signal.aborted).toBe(true));f.release();expect(f.calls).toHaveLength(1);
});
it('rejects a disconnected pending read without an HTTP replay',async()=>{
 const f=await fixture({hold:true}),result=tryReadSessionSocket(call,'fixture-token')!.catch(error=>error);await vi.waitFor(()=>expect(f.calls).toHaveLength(1));f.peer().terminate();expect(await result).toMatchObject({code:'SYNC_CONNECTION_LOST'});expect(sessionSyncSocketReady()).toBe(false);expect(f.calls).toHaveLength(1);
});
it('rejects an oversized response with a bounded error',async()=>{
 const f=await fixture({body:{text:'a'.repeat(8*1024*1024)}});expect(await tryReadSessionSocket(call,'fixture-token')).toMatchObject({status:413});await vi.waitFor(()=>expect(f.diagnostics).toHaveLength(1));expect(f.diagnostics[0]).toMatchObject({status:413,outcome:'failed'});
});

it('loads initial interaction snapshots over HTTP with the event socket ready',async()=>{
 const api=await import('../src/client/api');api.setAccessMode('local');api.setToken('fixture-token');
 const f=await fixture(),http=vi.fn(async()=>Response.json({from:'http'}));vi.stubGlobal('fetch',http);
 try{for(const source of ['live','history'])expect(await api.apiGet(`/api/apps/codex/sessions/${id}/interactions?source=${source}`)).toEqual({from:'http'});expect(f.calls).toEqual([]);expect(http).toHaveBeenCalledTimes(2);}
 finally{vi.unstubAllGlobals();api.setToken('');}
});
it('keeps HTTPS available before capability advertisement and for non-sync routes',async()=>{
 const api=await import('../src/client/api');api.setAccessMode('local');api.setToken('fixture-token');await fixture({legacy:true});
 const http=vi.fn(async()=>Response.json({from:'http'}));vi.stubGlobal('fetch',http);
 try{expect(await api.apiGet(`/api/apps/codex/sessions/${id}/interactions`)).toEqual({from:'http'});expect(await api.apiGet('/api/mobile/access')).toEqual({from:'http'});expect(http).toHaveBeenCalledTimes(2);}
 finally{vi.unstubAllGlobals();api.setToken('');}
});
it('rejects out-of-order chunks without publishing a partial snapshot',async()=>{
 const f=await fixture({hold:true});
 const raw=new Promise<any>(resolve=>f.peer().once('message',bytes=>resolve(JSON.parse(bytes.toString()))));
 const result=tryReadSessionSocket(call,'fixture-token')!.catch(error=>error),frame=await raw;
 f.peer().send(JSON.stringify({type:'sync.result',id:frame.id,operation:call.operation,index:1,done:true,data:'{"status":200,"body":{"wrong":true}}'}));
 expect(await result).toMatchObject({code:'SYNC_CONNECTION_LOST'});expect(sessionSyncSocketReady()).toBe(false);
});
it('bounds a half-open read and does not start a second request',async()=>{
 const f=await fixture();f.peer().removeAllListeners('message');vi.useFakeTimers();
 try{const result=tryReadSessionSocket(call,'fixture-token')!.catch(error=>error);await vi.advanceTimersByTimeAsync(20001);expect(await result).toMatchObject({code:'SYNC_READ_TIMEOUT'});expect(f.calls).toEqual([]);}
 finally{vi.useRealTimers();}
});
it('isolates a timed-out read so another Session can still use the same connection',async()=>{
 const f=await fixture(),listeners=f.peer().listeners('message');f.peer().removeAllListeners('message');vi.useFakeTimers();
 try{const result=tryReadSessionSocket(call,'fixture-token')!.catch(error=>error);await vi.advanceTimersByTimeAsync(20001);await result;
 expect(sessionSyncSocketReady()).toBe(true);expect(f.client.readyState).toBe(WebSocket.OPEN);
 }finally{vi.useRealTimers();}
 for(const listener of listeners)f.peer().on('message',listener as any);
 expect(await tryReadSessionSocket({...call,params:{id:crypto.randomUUID()}},'fixture-token')).toMatchObject({status:200});
});
it('leaves an overloaded send buffer undispatched for the normal pre-send fallback',async()=>{
 const f=await fixture();Object.defineProperty(f.client,'bufferedAmount',{value:262145,configurable:true});expect(tryReadSessionSocket(call,'fixture-token')).toBeUndefined();expect(f.calls).toEqual([]);
});
it('serves a new read on the same socket while 32 other Sessions await results',async()=>{
 const f=await fixture(),ids=Array.from({length:32},()=>crypto.randomUUID());
 const pending=ids.map(id=>tryReadSessionSocket({
  operation:'documents.getCodexSessionsByIdArtifacts',params:{id},query:{},
 },'fixture-token'));
 const results=Promise.allSettled(pending);
 try{
  await vi.waitFor(()=>expect(f.calls).toHaveLength(ids.length));
  expect(await tryReadSessionSocket(call,'fixture-token')).toEqual({status:200,body:{threadId:id,items:[]}});
 }finally{f.release();}
 expect(await results).toEqual(ids.map(threadId=>({
  status:'fulfilled',value:{status:200,body:{threadId,items:[]}},
 })));
 expect(f.calls).toHaveLength(ids.length+1);
});

it('processes replacement reads after cancellation in the same network batch',async()=>{
 const f=await fixture({hold:true});
 const old=Array.from({length:16},()=>crypto.randomUUID());
 const receive=f.peer().listeners('message')[0] as (data:Buffer,binary:boolean)=>void;
 const read=(requestId:string)=>receive(Buffer.from(JSON.stringify({type:'sync.read',id:requestId,csrfToken:'fixture-token',call})),false);
 for(const requestId of old)read(requestId);
 expect(f.calls).toHaveLength(16);
 // A resumed page cancels obsolete reads and sends fresh reads in one TCP batch.
 for(const requestId of old)receive(Buffer.from(JSON.stringify({type:'sync.cancel',id:requestId})),false);
 for(let i=0;i<16;i++)read(crypto.randomUUID());
 expect(f.calls).toHaveLength(32);
 expect(f.client.readyState).toBe(WebSocket.OPEN);
});

it('separates Mac read execution time from reply write time without logging contents',async()=>{
 const f=await fixture({hold:true,body:{private:'secret-content'}}),result=tryReadSessionSocket(call,'fixture-token')!;
 await vi.waitFor(()=>expect(f.calls).toHaveLength(1));await new Promise(r=>setTimeout(r,50));f.release();await result;
 await vi.waitFor(()=>expect(f.diagnostics).toHaveLength(1));expect(f.diagnostics[0]).toMatchObject({event:'sync-read',operation:'codex.interactions',status:200,outcome:'ok',executionMs:expect.any(Number),sendMs:expect.any(Number)});expect(f.diagnostics[0].executionMs).toBeGreaterThanOrEqual(50);expect(JSON.stringify(f.diagnostics)).not.toContain('secret-content');expect(JSON.stringify(f.diagnostics)).not.toContain(id);
});

it('logs serialization fallback as a failed 503 rather than the original success',async()=>{
 const body:any={};body.circular=body;const f=await fixture({body});expect(await tryReadSessionSocket(call,'fixture-token')).toMatchObject({status:503});await vi.waitFor(()=>expect(f.diagnostics).toHaveLength(1));expect(f.diagnostics[0]).toMatchObject({status:503,outcome:'failed'});
});

it.each(['disconnect','cancel','denied'] as const)('keeps directory snapshot scoped to its original HTTP request: %s',async reason=>{
 const api=await import('../src/client/api');
 api.setAccessMode('local');api.setToken('fixture-token');
 const f=await fixture(),abort=new AbortController();
 let finish!:(value:Response)=>void;
 const http=vi.fn((_url:string,init:RequestInit)=>new Promise<Response>((resolve,reject)=>{
   finish=resolve;init.signal?.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true});
 }));
 vi.stubGlobal('fetch',http);
 try{
  const result=api.apiGet('/api/workspace/directory?pages=true',abort.signal).catch(error=>error);
  await vi.waitFor(()=>expect(http).toHaveBeenCalledTimes(1));
  if(reason==='cancel')abort.abort();
  else if(reason==='denied')finish(Response.json({error:'Denied'},{status:403}));
  else {f.peer().terminate();finish(Response.json({directory:'confirmed'}));}
  if(reason==='disconnect')expect(await result).toEqual({directory:'confirmed'});
  else expect(await result).toBeInstanceOf(Error);
  expect(f.calls).toHaveLength(0);expect(http).toHaveBeenCalledTimes(1);
 }finally{vi.unstubAllGlobals();api.setToken('');}
});
