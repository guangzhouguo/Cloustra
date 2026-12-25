import {randomUUID} from 'node:crypto';
import {afterEach,expect,it,vi} from 'vitest';
import {AccountModelClient} from '../src/server/account-model-client.js';

const model='deepseek-flash',revision=randomUUID();
const body={model,messages:[{role:'user',content:'fixture'}],stream:true};
const clients:AccountModelClient[]=[];
afterEach(()=>{for(const client of clients.splice(0))client.close();vi.restoreAllMocks();});

function fixture(){
 const identity={accountId:randomUUID(),brainId:randomUUID(),hostId:randomUUID()};
 const connector={origin:'https://hub.example.test',basePath:'/computers/'+identity.hostId,secret:'fixture-connector'};
 const status={configured:true,model,revision};
 const gateway={
  status:async()=>Response.json(status),
  messages:async(_signal:AbortSignal)=>new Response('data: fixture\n\n',{headers:{'Content-Type':'text/event-stream'}}),
 };
 const send=vi.fn(async(url:string|URL|Request,init?:RequestInit)=>{
  const headers=new Headers(init!.headers);
  return headers.get('X-Model-Action')==='status'?gateway.status():gateway.messages(init!.signal!);
 });
 const onChange=vi.fn();
 const client=new AccountModelClient({connector:()=>connector,identity:()=>identity,onChange,send});
 clients.push(client);
 return {client,gateway,status,identity,connector,send,onChange};
}
type Turn=Awaited<ReturnType<AccountModelClient['begin']>>;
function call(turn:Turn,extra:Record<string,string>={},payload:unknown=body,path='/v1/messages'){
 return fetch(turn.connection.baseUrl+path,{method:'POST',headers:{'Content-Type':'application/json','x-api-key':turn.connection.apiKey,...extra},
  body:typeof payload==='string'?payload:JSON.stringify(payload),redirect:'error',signal:AbortSignal.timeout(5000)});
}

it('only prompts for a key after a verified empty host response and recovers without a timer',async()=>{
 const {client,gateway,send}=fixture(),ready=gateway.status;
 gateway.status=async()=>Response.json({configured:false});
 await expect(client.prepareTurn()).rejects.toThrow('API 密钥');
 gateway.status=async()=>Response.json({code:'PUBLIC_ROUTE_DENIED',configured:true},{status:403});
 await expect(client.prepareTurn()).rejects.toThrow('当前账号网关未提供云舱模型转发');
 expect(client.view()).toBeNull();
 gateway.status=async()=>new Response(null,{status:403});
 await expect(client.prepareTurn()).rejects.toThrow('请确认账号主机在线后重试');
 gateway.status=ready;
 await expect(client.prepareTurn()).resolves.toEqual(expect.any(String));
 expect(send).toHaveBeenCalledTimes(4);
 expect(send.mock.calls.every(([,init])=>new Headers(init?.headers).get('X-Model-Action')==='status')).toBe(true);
});

it('does not carry a prepared model over to a replacement device identity',async()=>{
 const {client,gateway,identity,status}=fixture();
 gateway.status=async()=>{identity.accountId=randomUUID();return Response.json(status);};
 await expect(client.prepareTurn()).rejects.toThrow('暂时无法读取模型连接');
 expect(client.view()).toBeNull();
});

it('checks again after saving when an older status request still reports no model',async()=>{
 const f=fixture();
 const ready=f.gateway.status;
 let resolve!:(response:Response)=>void;
 f.gateway.status=()=>new Promise<Response>(done=>{resolve=done;});
 const before=f.client.refresh();
 await vi.waitFor(()=>expect(f.send).toHaveBeenCalledOnce());
 f.gateway.status=ready;
 const after=f.client.refresh(true);
 resolve(Response.json({configured:false}));
 await Promise.all([before,after]);
 expect(f.client.view()?.model).toBe(model);
 expect(f.send).toHaveBeenCalledTimes(2);
});

it('coalesces metadata reads, caches them briefly and binds the default model to the current account',async()=>{
 const f=fixture();
 const clock=vi.spyOn(performance,'now').mockReturnValue(1000);
 await Promise.all([f.client.refresh(),f.client.refresh(true),f.client.refresh()]);
 await f.client.refresh();
 expect(f.send).toHaveBeenCalledTimes(1);
 const [url,init]=f.send.mock.calls[0];
 expect(url).toBe(f.connector.origin+f.connector.basePath+'/api/hub/account-model');
 expect(init).toMatchObject({method:'POST',body:'{}',redirect:'error'});
 expect(Object.fromEntries(new Headers(init!.headers))).toEqual({
  'x-model-account':f.identity.accountId,'x-model-brain':f.identity.brainId,'x-model-action':'status',
  'content-type':'application/json',authorization:'Bearer '+f.connector.secret,origin:f.connector.origin,
 });
 const original=f.client.view()!;
 expect(original.model).toBe(model);
 expect(original.models.map(m=>m.id)).toEqual([model]);
 expect(original.revision).not.toBe(revision);
 expect(JSON.stringify(original)).not.toContain(f.connector.secret);
 clock.mockReturnValue(17000);
 await f.client.refresh();
 expect(f.send).toHaveBeenCalledTimes(2);
 expect(f.onChange).toHaveBeenCalledTimes(1);
 f.identity.accountId=randomUUID();
 expect(f.client.view()).toBeNull();
 await f.client.refresh();
 expect(f.client.view()!.revision).not.toBe(original.revision);
});

it('never asks the hub on the keeper itself, a mismatched connector or an insecure origin',async()=>{
 const f=fixture(),brain=f.identity.brainId;
 f.identity.brainId=f.identity.hostId;
 await f.client.refresh();
 f.identity.brainId=brain;
 f.connector.basePath='/computers/'+randomUUID();
 await f.client.refresh();
 f.connector.basePath='/computers/'+f.identity.hostId;
 f.connector.origin='http://hub.example.test';
 await expect(f.client.begin(model)).rejects.toThrow();
 expect(f.client.view()).toBeNull();
 expect(f.send).not.toHaveBeenCalled();
});

it('a late status cannot restore a revoked route or override its replacement',async()=>{
 const f=fixture();
 let resolve!:(response:Response)=>void;
 const pending=new Promise<Response>(done=>{resolve=done;});
 f.gateway.status=()=>pending;
 const first=f.client.refresh();
 await vi.waitFor(()=>expect(f.send).toHaveBeenCalledOnce());
 f.connector.secret='changed-fixture';
 f.gateway.status=async()=>Response.json({...f.status,model:'new-model'});
 await f.client.refresh();
 expect(f.send.mock.calls[0][1]!.signal!.aborted).toBe(true);
 resolve(Response.json(f.status));
 await first;
 expect(f.client.view()?.model).toBe('new-model');
 for(const value of [null,{configured:false},{...f.status,apiKey:'fixture-only'},{...f.status,revision:'bad\nrevision'}]){
  f.gateway.status=async()=>Response.json(value);
  await f.client.refresh(true);
  expect(f.client.view()).toBeNull();
 }
});

it('relays Anthropic SSE and JSON within one turn and rebuilds only trusted upstream headers',async()=>{
 const f=fixture(),turn=await f.client.begin(model);
 expect(turn.connection).toMatchObject({model,revision:f.client.view()!.revision,accountRelay:true});
 expect(turn.connection.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
 expect(turn.connection.apiKey).not.toBe(f.connector.secret);
 const response=await call(turn,{'x-model-account':'ignored','x-model-revision':'ignored','x-client-detail':'private'});
 expect(response.headers.get('content-type')).toMatch(/^text\/event-stream/);
 expect(await response.text()).toBe('data: fixture\n\n');
 const [url,init]=f.send.mock.calls[1];
 expect(url).toBe(f.connector.origin+f.connector.basePath+'/api/hub/account-model');
 expect(init).toMatchObject({method:'POST',body:JSON.stringify(body),redirect:'error'});
 expect(Object.fromEntries(new Headers(init!.headers))).toEqual({
  'x-model-account':f.identity.accountId,'x-model-brain':f.identity.brainId,'x-model-action':'messages',
  'x-model-revision':revision,'content-type':'application/json',authorization:'Bearer '+f.connector.secret,origin:f.connector.origin,
 });
 f.gateway.messages=async()=>Response.json({content:[]});
 expect(await (await call(turn,{},{...body,stream:false})).json()).toEqual({content:[]});
 await turn.finish('completed');
 await expect(turn.assertActive()).rejects.toThrow();
 expect((await call(turn)).status).toBe(403);
 expect(f.send).toHaveBeenCalledTimes(3);
});

it('rejects foreign callers, methods, model overrides, destination fields and oversized requests before dispatch',async()=>{
 const f=fixture(),turn=await f.client.begin(model);
 await expect(f.client.begin('other-model')).rejects.toThrow();
 expect((await call(turn,{'x-api-key':'wrong'})).status).toBe(403);
 expect((await call(turn,{origin:'https://example.test'})).status).toBe(403);
 expect((await call(turn,{authorization:'Bearer fixture-only'})).status).toBe(403);
 expect((await call(turn,{},body,'/v1/messages?redirect=1')).status).toBe(403);
 expect((await fetch(turn.connection.baseUrl+'/v1/messages')).status).toBe(403);
 for(const raw of ['{',{...body,model:'other'},{...body,messages:[]},{...body,baseUrl:'https://other.test'},{...body,apiKey:'fixture-only'}])
  expect((await call(turn,{},raw)).status).toBe(400);
 expect((await call(turn,{},' '.repeat(16*1024*1024+1))).status).toBe(413);
 expect(f.send).toHaveBeenCalledOnce();
});

it('revokes a live stream immediately if ownership, revision, or availability changes',async()=>{
 for(const change of ['brain','revision','outage','finish','close']){
  const f=fixture(),turn=await f.client.begin(model);
  f.gateway.messages=async()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: first\n\n'));}}),
   {headers:{'Content-Type':'text/event-stream'}});
  const reader=(await call(turn)).body!.getReader();
  expect((await reader.read()).done).toBe(false);
  const signal=f.send.mock.calls[1][1]!.signal!;
  if(change==='brain'){f.identity.brainId=randomUUID();expect(f.client.view()).toBeNull();}
  if(change==='revision'){f.status.revision=randomUUID();await f.client.refresh(true);}
  if(change==='outage'){f.gateway.status=async()=>{throw Error('offline')};await f.client.refresh(true);}
  if(change==='finish')await turn.finish('unknown');
  if(change==='close')f.client.close();
  expect(signal.aborted).toBe(true);
  await expect(turn.assertActive()).rejects.toThrow();
  await reader.cancel().catch(()=>{});
 }
});

it('aborts the upstream read on disconnect and never resubmits an uncertain message',async()=>{
 const f=fixture(),turn=await f.client.begin(model);
 f.gateway.messages=async()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('data: first\n\n'));}}),
  {headers:{'Content-Type':'text/event-stream'}});
 const response=await call(turn);
 await response.body!.cancel();
 await vi.waitFor(()=>expect(f.send.mock.calls[1][1]!.signal!.aborted).toBe(true));
 expect((await call(turn)).status).toBe(403);
 expect(f.send).toHaveBeenCalledTimes(2);
});

it('discards pending status after the keeper rejects a stale revision and hides upstream errors',async()=>{
 const f=fixture(),turn=await f.client.begin(model);
 let resolve!:(response:Response)=>void;
 f.gateway.status=()=>new Promise<Response>(done=>{resolve=done;});
 const refresh=f.client.refresh(true);
 await vi.waitFor(()=>expect(f.send).toHaveBeenCalledTimes(2));
 f.gateway.messages=async()=>new Response('fixture-secret',{status:409,headers:{'x-fixture':'private'}});
 const response=await call(turn);
 expect(response.ok).toBe(false);
 expect(response.headers.has('x-fixture')).toBe(false);
 expect(await response.text()).not.toContain('fixture-secret');
 resolve(Response.json(f.status));
 await refresh;
 expect(f.client.view()).toBeNull();
 expect((await call(turn)).status).toBe(403);
 expect(f.send).toHaveBeenCalledTimes(3);
});

it('does not retry or keep the old status on an uncertain submission even before headers',async()=>{
 const f=fixture(),turn=await f.client.begin(model);
 f.gateway.messages=async()=>{throw Error('fixture-secret');};
 const response=await call(turn);
 expect(response.ok).toBe(false);
 expect(await response.text()).not.toContain('fixture-secret');
 expect(f.client.view()).toBeNull();
 expect((await call(turn)).status).toBe(403);
 expect(f.send).toHaveBeenCalledTimes(2);
});
