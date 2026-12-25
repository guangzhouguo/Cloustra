import { afterEach,expect,it,vi } from 'vitest';
import { apiGet,apiPost,errorText,ApiTransportError,setToken,PAIRING_REQUIRED_EVENT } from '../src/client/api';

afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();setToken('');});

it('bounds a hanging GET and aborts it so polling can resume, without retrying',async()=>{
  vi.useFakeTimers();let signal:AbortSignal|undefined;
  const fetcher=vi.fn((_path:string,init:RequestInit)=>{signal=init.signal!;return new Promise<Response>((_resolve,reject)=>signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))));});
  vi.stubGlobal('fetch',fetcher);
  const result=apiGet('/hung').catch(error=>error);
  await vi.advanceTimersByTimeAsync(20000);
  expect(signal?.aborted).toBe(true);expect(await result).toBeInstanceOf(ApiTransportError);expect(fetcher).toHaveBeenCalledOnce();
});
it('applies the GET deadline through the response body and preserves caller cancellation',async()=>{
  vi.useFakeTimers();let calls=0;let lastSignal:AbortSignal|undefined;
  vi.stubGlobal('fetch',async(_path:string,init:RequestInit)=>{calls++;lastSignal=init.signal!;return {ok:true,status:200,json:()=>new Promise((_resolve,reject)=>init.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))))};});
  const timed=apiGet('/hung-body').catch(error=>error);await vi.advanceTimersByTimeAsync(20000);
  expect(lastSignal?.aborted).toBe(true);expect(await timed).toBeInstanceOf(ApiTransportError);
  const controller=new AbortController(),cancelled=apiGet('/cancel-body',controller.signal).catch(error=>error);
  await Promise.resolve();await Promise.resolve();controller.abort();
  expect(await cancelled).toMatchObject({name:'AbortError'});expect(calls).toBe(2);
});
it('does not impose the read deadline on a long save or repost it',async()=>{
  vi.useFakeTimers();let finish!:(response:Response)=>void,settled=false;
  const fetcher=vi.fn((_path:string,init:RequestInit)=>{expect(init.signal).toBeUndefined();return new Promise<Response>(resolve=>{finish=resolve;});});
  vi.stubGlobal('fetch',fetcher);setToken('test');
  const saved=apiPost('/document/save',{}).then(()=>{settled=true;});
  await vi.advanceTimersByTimeAsync(60000);expect(settled).toBe(false);expect(fetcher).toHaveBeenCalledOnce();
  finish(Response.json({saved:true}));await saved;
});


it('does not begin a cancelled read and bounds a stalled non-JSON error body',async()=>{
  vi.useFakeTimers();const controller=new AbortController();controller.abort();
  const fetcher=vi.fn(async(_path:string,init:RequestInit)=>({ok:false,status:503,json:()=>new Promise((_resolve,reject)=>init.signal?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))))}));
  vi.stubGlobal('fetch',fetcher);
  await expect(apiGet('/already-cancelled',controller.signal)).rejects.toMatchObject({name:'AbortError'});expect(fetcher).not.toHaveBeenCalled();
  const result=apiGet('/stalled-error').catch(error=>error);await vi.advanceTimersByTimeAsync(20000);expect(await result).toBeInstanceOf(ApiTransportError);expect(fetcher).toHaveBeenCalledOnce();
});

it.each(['headers','body'])('ignores a late pairing rejection after the GET %s deadline',async(stage)=>{
  vi.useFakeTimers();const browser=new EventTarget(),pairing=vi.fn();browser.addEventListener(PAIRING_REQUIRED_EVENT,pairing);vi.stubGlobal('window',browser);
  let finish!:(value:any)=>void;
  const delayed=new Promise(resolve=>{finish=resolve;});
  const rejected={ok:false,status:401,json:()=>stage==='body'?delayed:Promise.resolve({code:'PAIRING_REQUIRED'})};
  vi.stubGlobal('fetch',vi.fn(()=>stage==='headers'?delayed:Promise.resolve(rejected)));
  const result=apiGet('/delayed-auth').catch(error=>error);await vi.advanceTimersByTimeAsync(16000);expect(await result).toBeInstanceOf(ApiTransportError);
  setToken('newly-recovered-access');finish(stage==='headers'?rejected:{code:'PAIRING_REQUIRED'});await vi.advanceTimersByTimeAsync(1);
  expect(pairing).not.toHaveBeenCalled();
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({ok:true})));await expect(apiPost('/still-authorized',{})).resolves.toEqual({ok:true});
});

it.each(['headers','body'])('ignores late queue mutation pairing errors after its %s observation deadline',async stage=>{
 vi.useFakeTimers();setToken('test');
 const browser=new EventTarget(),pairing=vi.fn();browser.addEventListener(PAIRING_REQUIRED_EVENT,pairing);vi.stubGlobal('window',browser);
 let finish!:(value:unknown)=>void;const delayed=new Promise(resolve=>{finish=resolve;});
 const rejected={ok:false,status:401,json:()=>stage==='body'?delayed:Promise.resolve({code:'PAIRING_REQUIRED'})};
 const fetcher=vi.fn(()=>stage==='headers'?delayed:Promise.resolve(rejected));vi.stubGlobal('fetch',fetcher);
 const result=apiPost('/api/apps/codex/sessions/a/queue/action',{},15000).catch(error=>error);
 await vi.advanceTimersByTimeAsync(16000);expect(await result).toBeInstanceOf(ApiTransportError);
 setToken('new-access');finish(stage==='headers'?rejected:{code:'PAIRING_REQUIRED'});await vi.advanceTimersByTimeAsync(1);
 expect(pairing).not.toHaveBeenCalled();expect(fetcher).toHaveBeenCalledOnce();
});

it('cancels an explicitly aborted verification POST without resending or treating a late response as success',async()=>{
 setToken('test');const controller=new AbortController();let used:AbortSignal|undefined;
 const fetcher=vi.fn((_path:string,init:RequestInit)=>{used=init.signal!;return new Promise<Response>((_resolve,reject)=>used?.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError'))));});vi.stubGlobal('fetch',fetcher);
 const result=apiPost('/api/browser/jobs/test/verification/input',{},20000,controller.signal).catch(error=>error);
 controller.abort();await Promise.resolve();expect(used?.aborted).toBe(true);expect(fetcher).toHaveBeenCalledOnce();
 expect(await result).toMatchObject({name:'AbortError'});
});
it('reports a delayed local read without claiming the entire service is reconnecting',async()=>{
 vi.useFakeTimers();vi.stubGlobal('fetch',()=>new Promise(()=>{}));
 const pending=apiGet('/hung-local-control',undefined,10000).catch(error=>error);
 await vi.advanceTimersByTimeAsync(10001);const error=await pending as Error;expect(error).toMatchObject({code:'TIMEOUT'});expect(errorText(error)).toBe('');
});
