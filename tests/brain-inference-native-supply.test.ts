import {afterEach,expect,it,vi} from 'vitest';
import {NativeCodexSupply} from '../src/server/brain-inference/native-supply';
const identity='a'.repeat(64),owner='fixture-owner';
const models=[{id:'fixture-model',label:'Fixture',efforts:['low','high','ultra'],defaultEffort:'high'},{id:'second-model',label:'Second',efforts:['medium','max'],defaultEffort:'medium'}];
afterEach(()=>vi.useRealTimers());

it('serves concurrent inference while the optional model catalog is still downloading',async()=>{
 const f=fixture(),original=f.request.getMockImplementation()!;
 let resolve!:(r:Response)=>void;
 f.request.mockImplementation(async input=>input.operation==='models'?new Promise<Response>(r=>resolve=r):original(input));
 try{
  const status=await Promise.race([f.supply.status(owner),new Promise<null>(r=>setTimeout(()=>r(null),100))]);
  expect(status).toMatchObject({authorized:true,available:true,catalogState:'loading',models:[]});
  const body={model:'selected-model',reasoning:{effort:'xhigh'},stream:true,input:[]};
  const replies=await Promise.all([1,2].map(()=>f.supply.stream(owner,body,new AbortController().signal)));
  expect(await Promise.all(replies.map(r=>r.text()))).toEqual([expect.stringContaining('response.completed'),expect.stringContaining('response.completed')]);
  expect(f.request.mock.calls.filter(([v])=>v.operation==='responses').map(([v])=>v.body)).toEqual([body,body]);
  await f.supply.status(owner);expect(f.request.mock.calls.filter(([v])=>v.operation==='models')).toHaveLength(1);
 }finally{resolve?.(Response.json({identity,nativeVersion:'0.166.0-alpha.6',models}));}
});

it('does not fetch a catalog for a model request and preserves upstream rejections',async()=>{
 const f=fixture(),original=f.request.getMockImplementation()!;
 f.request.mockImplementation(async input=>input.operation==='responses'?Response.json({error:{code:'native_upstream_rejected',upstreamStatus:400}},{status:400}):original(input));
 const response=await f.supply.stream(owner,{model:'selected-model',reasoning:{effort:'xhigh'}},new AbortController().signal);
 expect(response.status).toBe(400);expect(await response.json()).toMatchObject({error:{code:'native_upstream_rejected'}});
 expect(f.request.mock.calls.map(([v])=>v.operation)).toEqual(['status','responses']);
});

it('keeps inference usable and backs off failed optional catalog discovery',async()=>{
 const f=fixture(),original=f.request.getMockImplementation()!;
 f.request.mockImplementation(async input=>input.operation==='models'?Response.json({error:{code:'native_catalog_unavailable'}},{status:503}):original(input));
 expect(await f.supply.status(owner)).toMatchObject({available:true});
 await vi.waitFor(async()=>expect(await f.supply.status(owner)).toMatchObject({available:true,catalogState:'unavailable',models:[]}));
 expect(await (await f.supply.stream(owner,{model:'selected-model'},new AbortController().signal)).text()).toContain('response.completed');
 expect(f.request.mock.calls.filter(([v])=>v.operation==='models')).toHaveLength(1);
});

it('never exposes a late optional catalog from the previous native login',async()=>{
 const f=fixture(),original=f.request.getMockImplementation()!;
 let resolve!:(r:Response)=>void;
 f.request.mockImplementation(async input=>input.operation==='models'&&input.expectedIdentity===identity?new Promise<Response>(r=>resolve=r):original(input));
 const old=f.supply.status(owner);await vi.waitFor(()=>expect(resolve).toBeTypeOf('function'));
 f.changeLogin();resolve(Response.json({identity,nativeVersion:'0.166.0-alpha.6',models:[{...models[0],id:'old-private-model'}]}));
 await old.catch(()=>{});await f.supply.status(owner);
 await vi.waitFor(async()=>{const status=await f.supply.status(owner);expect(status.catalogState).toBe('ready');expect(status.models).toEqual(models);});
});

it.each([
 ['status','native_signed_out','signed-out','登录'],
 ['status','native_config_not_qualified','unavailable','配置'],
] as const)('reports a safe cause for an unavailable host (%s, %s)',async(stage,code,loginState,text)=>{
 const f=fixture(),original=f.request.getMockImplementation()!;
 f.request.mockImplementation(async input=>input.operation===stage
  ?Response.json({error:{code,message:'private-debug-detail'}},{status:503})
  :original(input));
 const supply=await f.supply.status(owner);
 expect(supply).toMatchObject({available:false,loginState,models:[]});
 expect(supply.reason).toContain(text);
 expect(JSON.stringify(supply)).not.toMatch(/private-debug-detail|opaque-private-error/);
 expect(f.request.mock.calls.every(([call])=>call.operation!=='responses')).toBe(true);
});
function fixture(){
 let currentOwner:string|null=owner,currentIdentity=identity;
 const request=vi.fn(async(input:any,_signal?:AbortSignal)=>input.operation==='status'?Response.json({nativeVersion:'0.166.0-alpha.6',loginState:'subscription',identity:currentIdentity,email:'fixture@example.invalid',planType:'pro',untrustedExtra:'private'}):input.operation==='models'?Response.json({nativeVersion:'0.166.0-alpha.6',identity:currentIdentity,models,untrustedExtra:'private'}):new Response('event: response.completed\ndata: {"type":"response.completed"}\n\n',{headers:{'Content-Type':'text/event-stream'}}));
 const supply=new NativeCodexSupply({native:{request},ownerAccountId:()=>currentOwner});
 return {supply,request,changeLogin:()=>{currentIdentity='b'.repeat(64);supply.invalidate();},revoke:()=>currentOwner=null};
}
it('uses the live native catalog and hides its internal identity',async()=>{
 const f=fixture();await ready(f);const status=await f.supply.status(owner);
 expect(status).toMatchObject({authorized:true,available:true,loginState:'subscription',models});
 expect(f.request.mock.calls[1]?.[0]).toEqual({operation:'models',expectedIdentity:identity});
 expect(JSON.stringify(status)).not.toContain(identity);expect(JSON.stringify(status)).not.toContain('private');
});
it('checks the provider connection once until an explicit login or configuration change',async()=>{
 vi.useFakeTimers();const f=fixture(),signal=new AbortController().signal;
 await Promise.all([f.supply.status(owner),f.supply.status(owner)]);
 await (await f.supply.stream(owner,{model:'fixture-model'},signal)).text();
 vi.advanceTimersByTime(60_000);await f.supply.status(owner);
 await (await f.supply.stream(owner,{model:'fixture-model'},signal)).text();
 expect(f.request.mock.calls.map(([input])=>input.operation)).toEqual(['status','models','responses','responses']);
 f.supply.invalidate();await f.supply.status(owner);
 expect(f.request.mock.calls.map(([input])=>input.operation)).toEqual(['status','models','responses','responses','status','models']);
});

it('denies another Cloustra account before reading native status',async()=>{
 const f=fixture();await expect(f.supply.status('other-owner')).rejects.toMatchObject({status:403});expect(f.request).not.toHaveBeenCalled();
});
it('preserves original engine requests and pins the verified native identity',async()=>{
 const f=fixture(),body={model:'fixture-model',stream:true,store:false,input:[{type:'custom_tool_call_output',call_id:'c1',output:'receiver result'}],tools:[{type:'function',name:'receiver_shell'}]};
 const result=await f.supply.stream(owner,body,new AbortController().signal);expect(await result.text()).toContain('response.completed');
 expect(f.request.mock.calls.at(-1)?.[0]).toEqual({operation:'responses',expectedIdentity:identity,body});
});
it('forwards a model absent from the optional catalog to the upstream service',async()=>{
 const f=fixture();await ready(f);await (await f.supply.stream(owner,{model:'other'},new AbortController().signal)).text();expect(f.request.mock.calls.at(-1)?.[0].body).toEqual({model:'other'});
});
it('accepts catalog models and efforts absent from the original transport smoke test',async()=>{
 const f=fixture(),body={model:'second-model',reasoning:{effort:'max'},stream:true,store:false,input:[]};
 const response=await f.supply.stream(owner,body,new AbortController().signal);
 expect(await response.text()).toContain('response.completed');
 expect(f.request.mock.calls.at(-1)?.[0]).toEqual({operation:'responses',expectedIdentity:identity,body});
});
it('rejects malformed reasoning efforts before inference',async()=>{
 for(const effort of [123,{},[]]){
  const f=fixture();await expect(f.supply.stream(owner,{model:'fixture-model',reasoning:{effort}},new AbortController().signal)).rejects.toMatchObject({status:409});
  expect(f.request.mock.calls.some(([input])=>input.operation==='responses')).toBe(false);
 }
});
it('discards invalid catalog entries without disabling inference',async()=>{
 for(const result of [
  {identity:'b'.repeat(64),models}, {nativeVersion:'other-version',models},
  {models:[{...models[0],defaultEffort:'invented'}]}, {models:[models[0],models[0]]},
  {models:[{...models[0],efforts:['low','low']}]}, {models:[]}, {models:[{...models[0],efforts:undefined}]},
 ]){
  const f=fixture(),original=f.request.getMockImplementation()!;
  f.request.mockImplementation(async(input:any)=>input.operation==='models'?Response.json({identity,nativeVersion:'0.166.0-alpha.6',...result}):original(input));
  await unavailable(f);const status=await f.supply.status(owner);expect(status.available).toBe(true);expect(status.models).toEqual([]);
 }
 const f=fixture(),original=f.request.getMockImplementation()!;
 f.request.mockImplementation(async(input:any)=>input.operation==='models'?Response.json({private:'do not expose'},{status:503}):original(input));
 await unavailable(f);const status=await f.supply.status(owner);expect(status.available).toBe(true);expect(JSON.stringify(status)).not.toContain('do not expose');
});
it('rechecks ownership after a pending catalog request',async()=>{
  const f=fixture(),original=f.request.getMockImplementation()!;let resolve!:(r:Response)=>void;
  const started=new Promise<void>(ready=>f.request.mockImplementation(async(input:any)=>input.operation==='models'?new Promise<Response>(r=>{resolve=r;ready();}):original(input)));
  await f.supply.status(owner);await started;f.revoke();
  resolve(Response.json({identity,nativeVersion:'0.166.0-alpha.6',models}));
  await expect(f.supply.status(owner)).rejects.toMatchObject({status:403});expect(f.request.mock.calls.some(([input])=>input.operation==='responses')).toBe(false);
});
it('invalidates a catalog on configuration change without blocking inference after discovery fails',async()=>{
 vi.useFakeTimers();const f=fixture();await f.supply.status(owner);await f.supply.status(owner);
 expect(f.request.mock.calls.filter(([input])=>input.operation==='models')).toHaveLength(1);
 vi.advanceTimersByTime(60_001);f.supply.invalidate();const original=f.request.getMockImplementation()!;
 f.request.mockImplementation(async(input:any)=>input.operation==='models'?Response.json({error:'unavailable'},{status:503}):original(input));
 expect((await f.supply.status(owner)).available).toBe(true);
 await expect((await f.supply.stream(owner,{model:'fixture-model'},new AbortController().signal)).text()).resolves.toContain('response.completed');
});
it('loads a fresh catalog after the existing host signs in with another native account',async()=>{
 const f=fixture();await f.supply.status(owner);f.changeLogin();
 expect((await f.supply.status(owner)).available).toBe(true);
 expect(f.request.mock.calls.filter(([input])=>input.operation==='models').map(([input])=>input.expectedIdentity)).toEqual([identity,'b'.repeat(64)]);
});
it('cancels an oversized optional catalog without exposing its response',async()=>{
 const f=fixture(),original=f.request.getMockImplementation()!;let cancelled=false;
 f.request.mockImplementation(async(input:any)=>input.operation==='models'?new Response(new ReadableStream({start(controller){controller.enqueue(new Uint8Array(1024*1024+1));},cancel(){cancelled=true;}})):original(input));
 await unavailable(f);const status=await f.supply.status(owner);expect(status.available).toBe(true);expect(status.models).toEqual([]);expect(cancelled).toBe(true);
});
it('stops an active response stream when the host ownership is revoked',async()=>{
 const f=fixture(),original=f.request.getMockImplementation()!;let send!:(value:Uint8Array)=>void,cancelled=false;
 f.request.mockImplementation(async(input:any)=>input.operation==='responses'?new Response(new ReadableStream({start(controller){send=chunk=>controller.enqueue(chunk);},cancel(){cancelled=true;}})):original(input));
 const response=await f.supply.stream(owner,{model:'fixture-model',reasoning:{effort:'high'}},new AbortController().signal),reader=response.body!.getReader();
 const pending=reader.read();f.revoke();f.supply.invalidate();send(new TextEncoder().encode('event: response.completed\n\n'));
 await expect(pending).rejects.toThrow();expect(cancelled).toBe(true);
});
it('rechecks ownership after a pending native status read',async()=>{
 let currentOwner:string|null=owner,resolve!:(r:Response)=>void;
 const request=vi.fn(()=>new Promise<Response>(r=>resolve=r));
 const f=new NativeCodexSupply({native:{request},ownerAccountId:()=>currentOwner});const pending=f.status(owner);currentOwner=null;
 resolve(Response.json({nativeVersion:'0.166.0-alpha.6',loginState:'subscription',identity,email:null,planType:'pro'}));
 await expect(pending).rejects.toMatchObject({status:403});
});
it('serves an authorized pool member from the designated host login across cloud account changes without a qualification file',async()=>{
 let actor='first-account';
 const fixtureNative=fixture();
 const supply=new NativeCodexSupply({native:{request:fixtureNative.request},ownerAccountId:()=>actor});
 for(const account of ['first-account','second-account']){
  actor=account;
  expect((await supply.status(account)).available).toBe(true);
  expect((await supply.stream(account,{model:models[0].id},new AbortController().signal)).ok).toBe(true);
  const fromPool=await supply.stream(account,{model:models[0].id},new AbortController().signal);
  expect(await fromPool.text()).toBeTruthy();
  const shared=await supply.stream(account,{model:models[0].id},new AbortController().signal);
  expect(await shared.text()).toContain('response.completed');
 }
 await expect(supply.status('first-account')).rejects.toMatchObject({status:403});
 expect(fixtureNative.request.mock.calls.filter(([input])=>input.operation==='responses')).toHaveLength(6);
});

it('retains the caller cancellation signal as the native process receipt key',async()=>{
 const f=fixture(),controller=new AbortController();
 await (await f.supply.stream(owner,{model:'fixture-model'},controller.signal)).text();
 const call=f.request.mock.calls.find(([input])=>input.operation==='responses');
 expect(call?.[1]).toBe(controller.signal);
});

async function ready(f:ReturnType<typeof fixture>){await vi.waitFor(async()=>expect((await f.supply.status(owner)).catalogState).toBe('ready'));}
async function unavailable(f:ReturnType<typeof fixture>){await vi.waitFor(async()=>expect((await f.supply.status(owner)).catalogState).toBe('unavailable'));}

it('retries optional discovery only after backoff and caches its later success',async()=>{
 const f=fixture(),original=f.request.getMockImplementation()!;let failed=true;
 f.request.mockImplementation(async input=>input.operation==='models'&&failed?Response.json({error:{code:'native_catalog_unavailable'}},{status:503}):original(input));
 await unavailable(f);failed=false;vi.useFakeTimers();vi.setSystemTime(Date.now()+31_000);
 await ready(f);await f.supply.status(owner);expect(f.request.mock.calls.filter(([v])=>v.operation==='models')).toHaveLength(2);
});

it('keeps concurrent streams alive when native file watching cannot cache the login',async()=>{
 const f=fixture(),original=f.request.getMockImplementation()!;let controller!:ReadableStreamDefaultController<Uint8Array>,calls=0;
 f.request.mockImplementation(async input=>input.operation==='responses'&&calls++===0?new Response(new ReadableStream({start(c){controller=c;}})):original(input));
 const supply=new NativeCodexSupply({native:{request:f.request},ownerAccountId:()=>owner,cacheAllowed:()=>false});
 const first=await supply.stream(owner,{model:'selected-model'},new AbortController().signal),reading=first.text();
 const second=await supply.stream(owner,{model:'selected-model'},new AbortController().signal);await second.text();
 controller.enqueue(new TextEncoder().encode('first response'));controller.close();await expect(reading).resolves.toBe('first response');
});

it('does not let an old account status completion cancel the current account stream or catalog',async()=>{
 let account='account-a',resolveA!:(r:Response)=>void,output!:ReadableStreamDefaultController<Uint8Array>;
 const snapshot=()=>Response.json({nativeVersion:'0.166.0-alpha.6',loginState:'subscription',identity,email:null,planType:'pro'});
 const request=vi.fn(async(input:any)=>{
  if(input.operation==='status')return account==='account-a'?new Promise<Response>(r=>resolveA=r):snapshot();
  if(input.operation==='models')return Response.json({nativeVersion:'0.166.0-alpha.6',identity,models});
  return new Response(new ReadableStream({start(c){output=c;}}));
 });
 const supply=new NativeCodexSupply({native:{request},ownerAccountId:()=>account});
 const old=supply.status(account).catch(e=>e);account='account-b';supply.invalidate();
 await vi.waitFor(async()=>expect((await supply.status(account)).catalogState).toBe('ready'));
 const response=await supply.stream(account,{model:'selected-model'},new AbortController().signal),reading=response.text();
 resolveA(snapshot());await old;
 output.enqueue(new TextEncoder().encode('new account response'));output.close();await expect(reading).resolves.toBe('new account response');
 expect((await supply.status(account)).catalogState).toBe('ready');expect(request.mock.calls.filter(([v])=>v.operation==='models')).toHaveLength(1);
});
