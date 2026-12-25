import { afterEach,expect,it,vi } from 'vitest';
const state=vi.hoisted(()=>({values:[] as unknown[],effects:[] as Array<()=>void|(()=>void)>}));
vi.mock('react',()=>({
  useSyncExternalStore: (_:unknown,get:()=>unknown)=>get(),
  useLayoutEffect: (effect:()=>void)=>effect(),
  useState:(initial:unknown)=>{const index=state.values.length;state.values.push(typeof initial==='function'?(initial as ()=>unknown)():initial);return [state.values[index],(value:unknown)=>{state.values[index]=typeof value==='function'?(value as (old:unknown)=>unknown)(state.values[index]):value;}];},
  useRef:(value:unknown)=>({current:value}),useCallback:(value:unknown)=>value,useEffect:(effect:()=>void|(()=>void))=>{state.effects.push(effect);},
}));
import { useService } from '../src/client/hooks';
import {setToken} from '../src/client/api';
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();state.values=[];state.effects=[];setToken('');});
it('coalesces overlapping bootstrap reads so slow healthy replies are not perpetually discarded',async()=>{
  vi.stubGlobal('window',new EventTarget());
  let finish!:(response:Response)=>void;
  const fetcher=vi.fn(()=>new Promise<Response>(resolve=>{finish=resolve;}));vi.stubGlobal('fetch',fetcher);
  const service=useService();const first=service.refresh(),second=service.refresh();
  expect(fetcher).toHaveBeenCalledOnce();
  finish(Response.json({csrfToken:'fixture-token',messages:[]}));await Promise.all([first,second]);
  expect(state.values[0]).toEqual({csrfToken:'fixture-token',messages:[]});
  fetcher.mockImplementationOnce(()=>Promise.resolve(Response.json({csrfToken:'fixture-token',messages:['new']})));
  await service.refresh();expect(fetcher).toHaveBeenCalledTimes(2);expect(state.values[0]).toEqual({csrfToken:'fixture-token',messages:['new']});
});

function lifecycleEnvironment(){
  const page=new EventTarget() as EventTarget&{hidden:boolean};page.hidden=false;
  const browser=new EventTarget();vi.stubGlobal('window',browser);vi.stubGlobal('document',page);vi.stubGlobal('navigator',{onLine:true});
  return {page,browser};
}
it('aborts the first StrictMode setup read and starts a fresh read on effect remount',async()=>{
  lifecycleEnvironment();
  const reads:Array<{signal:AbortSignal;finish:(response:Response)=>void}>=[];
  const fetcher=vi.fn((_path:string,init:RequestInit)=>new Promise<Response>(finish=>reads.push({signal:init.signal!,finish})));vi.stubGlobal('fetch',fetcher);
  useService();const setup=state.effects[0];const firstCleanup=setup()!;firstCleanup();const cleanup=setup()!;
  expect(reads[0].signal.aborted).toBe(true);expect(fetcher).toHaveBeenCalledTimes(2);
  reads[1].finish(Response.json({csrfToken:'current',messages:['current']}));
  await vi.waitFor(()=>expect(state.values[0]).toEqual({csrfToken:'current',messages:['current']}));
  reads[0].finish(Response.json({csrfToken:'stale',messages:['stale']}));await Promise.resolve();await Promise.resolve();
  expect(state.values[0]).toEqual({csrfToken:'current',messages:['current']});cleanup();
});
it('retries a failed initial bootstrap only while visible and online, and stops after success',async()=>{
  vi.useFakeTimers();const {page,browser}=lifecycleEnvironment();
  const fetcher=vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValue(Response.json({csrfToken:'recovered',messages:[]}));vi.stubGlobal('fetch',fetcher);
  useService();const cleanup=state.effects[0]()!;await vi.advanceTimersByTimeAsync(1);expect(fetcher).toHaveBeenCalledOnce();
  page.hidden=true;await vi.advanceTimersByTimeAsync(6000);expect(fetcher).toHaveBeenCalledOnce();
  page.hidden=false;browser.dispatchEvent(new Event('pageshow'));await vi.advanceTimersByTimeAsync(1);
  expect(fetcher).toHaveBeenCalledTimes(2);expect(state.values[0]).toEqual({csrfToken:'recovered',messages:[]});
  await vi.advanceTimersByTimeAsync(30000);expect(fetcher).toHaveBeenCalledTimes(2);cleanup();
});
it('recovers an initial transient failure without requiring a page wake or manual refresh',async()=>{
  vi.useFakeTimers();lifecycleEnvironment();
  const fetcher=vi.fn().mockRejectedValueOnce(new TypeError('network interrupted')).mockResolvedValue(Response.json({csrfToken:'recovered',messages:[]}));vi.stubGlobal('fetch',fetcher);
  useService();const cleanup=state.effects[0]()!;await vi.advanceTimersByTimeAsync(6000);
  expect(fetcher).toHaveBeenCalledTimes(2);expect(state.values[0]).toEqual({csrfToken:'recovered',messages:[]});cleanup();
});
it('does not retry a pairing rejection in the background',async()=>{
  vi.useFakeTimers();lifecycleEnvironment();
  const fetcher=vi.fn(async()=>Response.json({code:'PAIRING_REQUIRED'},{status:401}));vi.stubGlobal('fetch',fetcher);
  useService();const cleanup=state.effects[0]()!;await vi.advanceTimersByTimeAsync(30000);
  expect(fetcher).toHaveBeenCalledOnce();expect(state.values[0]).toBeNull();cleanup();
});
