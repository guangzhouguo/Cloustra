import {afterEach,it,expect,vi} from 'vitest';
import {createConnectionProbe} from '../src/client/connection-probe';
afterEach(()=>vi.useRealTimers());
it('measures only the fixed same-origin cloud endpoint and throttles repeated failures',async()=>{
 vi.useFakeTimers();const records:any[]=[],fetcher=vi.fn(async(url:string)=>Response.json({service:'cloustra-cloud-edge',version:1,nonce:new URL(url).searchParams.get('nonce')}));
 const probe=createConnectionProbe({origin:'https://fixture.invalid',check(){},fetch:fetcher as typeof fetch,record:r=>records.push(r)});
 await probe.run();await probe.run();expect(fetcher).toHaveBeenCalledOnce();expect(new URL(fetcher.mock.calls[0][0]).pathname).toBe('/_connection-probe');expect(records[0]).toMatchObject({event:'cloud-probe',outcome:'ok',transport:'https'});
 await vi.advanceTimersByTimeAsync(60000);await probe.run();expect(fetcher).toHaveBeenCalledTimes(2);probe.close();
});
it('records unsupported old gateways without confusing an HTML 200 with cloud reachability',async()=>{
 const records:any[]=[],probe=createConnectionProbe({origin:'https://fixture.invalid',check(){},fetch:vi.fn(async()=>new Response('<html>old host</html>')) as typeof fetch,record:r=>records.push(r)});
 await probe.run();expect(records[0]).toMatchObject({event:'cloud-probe',outcome:'unsupported'});probe.close();
});
it('bounds a stalled probe and stops reporting after authorization is revoked',async()=>{
 vi.useFakeTimers();const records:any[]=[];let authorized=true;
 const probe=createConnectionProbe({origin:'https://fixture.invalid',check(){if(!authorized)throw Error('revoked');},fetch:vi.fn((_url,init)=>new Promise((_resolve,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason)))) as typeof fetch,record:r=>records.push(r)});
 const first=probe.run();await vi.advanceTimersByTimeAsync(4000);await first;expect(records[0]).toMatchObject({outcome:'timeout'});
 await vi.advanceTimersByTimeAsync(60000);const second=probe.run();authorized=false;await vi.advanceTimersByTimeAsync(4000);await second;expect(records).toHaveLength(1);probe.close();
});

it('bounds an unresponsive body reader as well as the fetch handshake',async()=>{
 vi.useFakeTimers();const records:any[]=[],body=new ReadableStream({pull(){return new Promise(()=>{});}});
 const probe=createConnectionProbe({origin:'https://fixture.invalid',check(){},fetch:vi.fn(async()=>new Response(body)) as typeof fetch,record:r=>records.push(r)});
 const result=probe.run();await vi.advanceTimersByTimeAsync(4000);await result;expect(records[0]).toMatchObject({outcome:'timeout'});probe.close();
});
it('treats malformed origins and observer failures as best-effort diagnostics',async()=>{
 const fetcher=vi.fn(async()=>Response.json({}));const bad=createConnectionProbe({origin:'null',check(){},fetch:fetcher as typeof fetch,record(){throw Error('observer');}});await expect(bad.run()).resolves.toBeUndefined();expect(fetcher).not.toHaveBeenCalled();
 const good=createConnectionProbe({origin:'https://fixture.invalid',check(){},fetch:fetcher as typeof fetch,record(){throw Error('observer');}});await expect(good.run()).resolves.toBeUndefined();good.close();bad.close();
});
it('cancels an unfinished error response body after receiving its headers',async()=>{
 const cancelled=vi.fn(),body=new ReadableStream({cancel:cancelled}),records:any[]=[];
 const probe=createConnectionProbe({origin:'https://fixture.invalid',check(){},fetch:vi.fn(async()=>new Response(body,{status:503})) as typeof fetch,record:r=>records.push(r)});
 await probe.run();expect(cancelled).toHaveBeenCalledOnce();expect(records[0]).toMatchObject({outcome:'failed',status:503});probe.close();
});
