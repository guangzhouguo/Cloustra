import {afterEach,expect,it,vi} from 'vitest';
import {ApiTransportError,setToken} from '../src/client/api';
import {submitCodexInteraction} from '../src/client/CodexInteractions';

afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();setToken('');});
it.each(['headers','body'])('bounds a stalled question answer %s without replaying the selected answer',async stage=>{
  vi.useFakeTimers();setToken('fixture-token');
  let signal:AbortSignal|undefined,settled=false;
  const never=new Promise(()=>{});
  const fetcher=vi.fn(async(_url:string,init:RequestInit)=>{signal=init.signal!;return stage==='headers'?never:{ok:true,status:200,json:()=>never};});
  vi.stubGlobal('fetch',fetcher);
  const result=submitCodexInteraction('thread',{requestId:'async:original',answers:{question:['M 空间']}}).catch(error=>{settled=true;return error;});
  await vi.advanceTimersByTimeAsync(16000);
  expect(settled).toBe(true);expect(signal?.aborted).toBe(true);expect(await result).toBeInstanceOf(ApiTransportError);
  await vi.advanceTimersByTimeAsync(60000);expect(fetcher).toHaveBeenCalledOnce();
  expect(JSON.parse(fetcher.mock.calls[0][1].body as string)).toEqual({requestId:'async:original',answers:{question:['M 空间']}});
});
