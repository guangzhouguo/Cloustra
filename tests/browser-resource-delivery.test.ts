import {expect,test,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {readBrowserStream} from '../src/client/chrome-browser/live-stream';
import {browserAssetDigest} from '../src/client/chrome-browser/asset-cache';
import {encodeBrowserData,type BrowserStreamPayload} from '../src/shared/browser-stream';
import {splitBinary} from '../src/shared/direct-binary-frames';
import type {BrowserDataSocket} from '../src/client/remote-transport-types';
const scope={tabId:randomUUID(),documentId:randomUUID(),leaseId:randomUUID()};
function setup(cache?:any){const abort=new AbortController(),data:BrowserStreamPayload[]=[],sent:any[]=[];let subscriptionId='',seq=0;const socket:BrowserDataSocket={readyState:0,onopen:null,onmessage:null,onclose:null,onerror:null,send:text=>{const value=JSON.parse(text);sent.push(value);if(value.type==='browser.subscribe')subscriptionId=value.subscriptionId;},close:()=>{socket.readyState=3;}};const reading=readBrowserStream(scope,{afterRevision:0,cursor:0},{onData:value=>data.push(value.payload)},abort.signal,()=>socket,{cache}).catch(e=>e);socket.readyState=1;socket.onopen?.();return {data,sent,reading,abort,ready:()=>expect.poll(()=>subscriptionId).not.toBe(''),send(payload:BrowserStreamPayload){const packet=encodeBrowserData({type:'browser.data',subscriptionId,seq:++seq,scope,payload});for(const frame of splitBinary('browser',seq*2+(payload.kind==='preview'?1:0),packet,16384))socket.onmessage?.({data:frame});}};}
const resource={kind:'resource' as const,id:randomUUID(),url:'https://fixture.test/style.css',mime:'text/css',size:3,offset:0,data:'AQID',sha256:browserAssetDigest(new Uint8Array([1,2,3]))};
const delta:BrowserStreamPayload={kind:'delta',version:1,changes:[]};
test('a prompt verified cache hit delivers the exact resource without a host fetch',async()=>{
 const value={resource,bytes:new Uint8Array([1,2,3])},cache={hashes:async()=>[resource.sha256],readVerified:vi.fn(async()=>value),remember:async()=>true,dispose(){}};
 const f=setup(cache);await f.ready();try{const {kind,offset,data,...reference}=resource;f.send({kind:'resource-ref',cursor:1,resource:reference});await expect.poll(()=>f.data.length).toBe(1);expect(f.data[0]).toMatchObject({kind:'preview',event:{id:resource.id,data:'AQID',sha256:resource.sha256}});expect(f.sent.some(v=>v.type==='browser.resource')).toBe(false);}finally{f.abort.abort();await f.reading;}
});
test('a verified cache result arriving after timeout does not duplicate the fallback resource',async()=>{
 let release:(v:any)=>void=()=>{};const cache={hashes:async()=>[resource.sha256],readVerified:()=>new Promise<any>(r=>release=r),remember:async()=>true,dispose(){}};
 const f=setup(cache);await f.ready();try{const {kind,offset,data,...reference}=resource;f.send({kind:'resource-ref',cursor:1,resource:reference});await expect.poll(()=>f.sent.filter(v=>v.type==='browser.resource').length).toBe(1);release({resource,bytes:new Uint8Array([1,2,3])});f.send({kind:'preview',cursor:1,event:resource});f.send(delta);await expect.poll(()=>f.data.map(p=>p.kind)).toEqual(['preview','delta']);}finally{release(undefined);f.abort.abort();await f.reading;}
});
test('does not install unverified bytes and preserves the earlier valid resource on a corrupt replacement',async()=>{
 const f=setup();await f.ready();f.send({kind:'preview',cursor:1,event:resource});await expect.poll(()=>f.data.length).toBe(1);f.send({kind:'preview',cursor:2,event:{...resource,id:randomUUID(),sha256:'0'.repeat(64)}});const error=await f.reading;expect(String(error)).toContain('hash');expect(f.data).toHaveLength(1);f.abort.abort();
});
test('slow optional cache persistence never blocks later DOM delivery',async()=>{
 let release=()=>{};const disk=new Promise<boolean>(r=>release=()=>r(true)),cache={hashes:async()=>[],readVerified:async()=>undefined,remember:vi.fn(()=>disk),dispose(){}};const f=setup(cache);await f.ready();try{f.send({kind:'preview',cursor:1,event:resource});f.send(delta);await expect.poll(()=>f.data.map(p=>p.kind)).toEqual(['preview','delta']);expect(cache.remember).toHaveBeenCalledOnce();}finally{release();f.abort.abort();await f.reading;}
});
test('slow optional cache lookup never blocks later DOM delivery',async()=>{
 let release:(value:any)=>void=()=>{};const disk=new Promise<any>(r=>release=r),cache={hashes:async()=>[],readVerified:vi.fn(()=>disk),remember:async()=>true,dispose(){}};const f=setup(cache);await f.ready();try{const {kind,offset,data,...reference}=resource;f.send({kind:'resource-ref',cursor:1,resource:reference});f.send(delta);await expect.poll(()=>f.data.map(p=>p.kind)).toEqual(['delta']);expect(cache.readVerified).toHaveBeenCalledOnce();release(undefined);await expect.poll(()=>f.sent.some(v=>v.type==='browser.resource')).toBe(true);}finally{release(undefined);f.abort.abort();await f.reading;}
});

test('an unresponsive optional cache index cannot delay subscribing',async()=>{
 const cache={hashes:()=>new Promise<string[]>(()=>{}),readVerified:async()=>undefined,remember:async()=>true,dispose(){}};const f=setup(cache);try{await f.ready();}finally{f.abort.abort();await f.reading;}
});
test('two stuck cache lookups fall back without starving the next document',async()=>{
 const cache={hashes:async()=>[],readVerified:vi.fn(()=>new Promise<undefined>(()=>{})),remember:async()=>true,dispose(){}};const f=setup(cache);await f.ready();try{const {kind,offset,data,...reference}=resource;for(let n=0;n<3;n++)f.send({kind:'resource-ref',cursor:n,resource:{...reference,id:crypto.randomUUID()}});await expect.poll(()=>f.sent.filter(v=>v.type==='browser.resource').length).toBe(3);expect(cache.readVerified.mock.calls.length).toBeLessThanOrEqual(2);}finally{f.abort.abort();await f.reading;}
});
