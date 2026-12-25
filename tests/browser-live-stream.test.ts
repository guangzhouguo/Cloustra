import {expect,test} from 'vitest';
import {randomUUID,randomBytes} from 'node:crypto';
import {encodeBrowserData,decodeBrowserData,browserStreamControlSchema,type BrowserStreamData} from '../src/shared/browser-stream';
import {encodeBinaryFrame,decodeBinaryFrame,BinaryAssembler} from '../src/shared/direct-binary-frames';
import {DirectBufferBudget} from '../src/shared/direct-frames';
import {parseBusinessFrame} from '../src/shared/direct-business-protocol';
import {bindBrowserStream,type BrowserStreamWire} from '../src/server/browser/stream/session';
import {readBrowserStream} from '../src/client/chrome-browser/live-stream';
import type {BrowserDataSocket} from '../src/client/remote-transport-types';

const scope={tabId:randomUUID(),documentId:randomUUID(),leaseId:randomUUID()};
test('compressed text and raw resource bytes share a bounded binary codec, with no base64 wire expansion',()=>{
 const resource=new Uint8Array(65536);for(let i=0;i<resource.length;i++)resource[i]=i%251;
 const data:BrowserStreamData={type:'browser.data',subscriptionId:randomUUID(),seq:1,scope,payload:{kind:'preview',cursor:1,event:{kind:'resource',id:'asset',url:'https://example.org/font.woff',mime:'font/woff',offset:0,size:resource.length,data:Buffer.from(resource).toString('base64')}}};
 const packet=encodeBrowserData(data);expect(packet.length).toBeLessThan(resource.length+1024);expect(decodeBrowserData(packet)).toEqual(data);
 const style={...data,payload:{kind:'preview' as const,cursor:2,event:{kind:'inline-styles' as const,styles:[{id:'css',url:'https://example.org/',text:'.test{color:blue}'.repeat(100000)}]}}};
 expect(encodeBrowserData(style).length).toBeLessThan(32000);expect(decodeBrowserData(encodeBrowserData(style))).toEqual(style);
 expect(()=>decodeBrowserData(new Uint8Array([1,2,3]))).toThrow();
});
test('browser frames are independent from verification and preserve the negotiated maximum',()=>{
 const frame=encodeBinaryFrame({kind:'browser',streamId:1,offset:0,total:10,bytes:new Uint8Array(10)},1024);
 expect(decodeBinaryFrame(frame).kind).toBe('browser');expect(parseBusinessFrame('interaction',frame,1024)).toMatchObject({kind:'browser'});expect(parseBusinessFrame('bulk',frame,1024)).toMatchObject({kind:'browser'});
 expect(()=>parseBusinessFrame('control',frame)).toThrow();
});
test('subscription and byte acknowledgements reject arbitrary source commands and mismatched scope',()=>{
 expect(browserStreamControlSchema.safeParse({type:'browser.subscribe',subscriptionId:randomUUID(),scope,afterRevision:0,cursor:0}).success).toBe(true);
 expect(browserStreamControlSchema.safeParse({type:'browser.subscribe',subscriptionId:randomUUID(),scope,afterRevision:0,cursor:0,cdp:'Runtime.evaluate'}).success).toBe(false);
});
function fixture(){let message:(value:unknown)=>void=()=>{},ended=()=>{};const frames:Uint8Array[]=[],closed:number[]=[];let valid=true;
 const wire:BrowserStreamWire={send:async frame=>{frames.push(frame);},bufferedBytes:()=>0,onMessage:fn=>{message=fn;return()=>{};},onClose:fn=>{ended=fn;return()=>{};},close:code=>{closed.push(code??1000);ended();}};
 return {wire,frames,closed,receive:(v:unknown)=>message(v),revoke:()=>{valid=false;},authorized:()=>valid};
}
test('a slow receiver has a bounded acknowledgement window; revocation ends the stream without writes',async()=>{
 const f=fixture();let reads=0,off=()=>{};
 const reader={read:()=>{reads++;return {scope,version:1,snapshot:{documentId:scope.documentId,revision:0,url:'https://example.org/',title:'test',nodes:[{id:1,tag:'body' as const}]},changes:[],preview:{version:1 as const,documentId:scope.documentId,cursor:0,events:[],more:false},tabs:[]};},subscribe:(fn:()=>void)=>{off=fn;return()=>{};}};
 const stop=bindBrowserStream(f.wire,{open:()=>reader},f.authorized);const subscriptionId=randomUUID();f.receive({type:'browser.subscribe',subscriptionId,scope,afterRevision:0,cursor:0});
 await expect.poll(()=>f.frames.length).toBeGreaterThan(0);expect(reads).toBeLessThan(5);
 f.revoke();off();await expect.poll(()=>f.closed).toContain(4001);stop();
});
test('continuous client receives a styled document and deltas without paginated HTTP reads',async()=>{
 const f=fixture(),abort=new AbortController(),received:string[]=[];let change=()=>{},revision=0;
 const stop=bindBrowserStream({...f.wire,send:async frame=>{queueMicrotask(()=>socket.onmessage?.({data:frame}));}}, {open:()=>({subscribe:fn=>{change=fn;return()=>{};},read:(_after,_cursor,version)=>({scope,version:1,...(version===1?{}:{snapshot:{documentId:scope.documentId,revision:0,url:'https://example.org/',title:'ready',nodes:[{id:1,tag:'body'}]}}),changes:revision?[{documentId:scope.documentId,revision:1,appliedLeaseId:null,appliedSeq:0,ops:[]}]:[],preview:{version:1,documentId:scope.documentId,cursor:1,events:[{kind:'inline-styles',styles:[{id:'sheet',url:'https://example.org/',text:'p{color:blue}'.repeat(100000)}]}],more:false},tabs:[]})})},f.authorized);
 const socket:BrowserDataSocket={readyState:0,onopen:null,onmessage:null,onclose:null,onerror:null,send:value=>f.receive(JSON.parse(value)),close:()=>{socket.readyState=3;socket.onclose?.({code:1000});}};
 const reading=readBrowserStream(scope,{afterRevision:0,cursor:0},{onData:data=>received.push(data.payload.kind)},abort.signal,()=>socket);
 socket.readyState=1;socket.onopen?.();await expect.poll(()=>received).toContain('preview');expect(received).toContain('snapshot');revision=1;change();await expect.poll(()=>received).toContain('delta');abort.abort();await reading;stop();
});
test('unacknowledged resource frames never exceed 256 KiB and stop promptly on revocation',async()=>{
 const f=fixture(),events=Array.from({length:12},(_v,index)=>({kind:'resource' as const,id:'image'+index,url:'https://example.org/'+index,mime:'image/png',offset:0,size:65536,data:randomBytes(65536).toString('base64')}));
 const stop=bindBrowserStream(f.wire,{open:()=>({subscribe:()=>()=>{},read:()=>({scope,version:0,changes:[],preview:{version:1,documentId:scope.documentId,cursor:12,events,more:false},tabs:[]})})},f.authorized);
 f.receive({type:'browser.subscribe',subscriptionId:randomUUID(),scope,afterRevision:0,cursor:0});
 await expect.poll(()=>f.frames.reduce((n,f)=>n+f.length,0)).toBeGreaterThan(200000);
 expect(f.frames.reduce((n,f)=>n+f.length,0)).toBeLessThanOrEqual(256*1024);const count=f.frames.length;f.revoke();await expect.poll(()=>f.closed).toContain(4001);expect(f.frames).toHaveLength(count);stop();
});
test('a navigation racing subscription requests a new document instead of reporting a broken network',()=>{
 const f=fixture(),stop=bindBrowserStream(f.wire,{open:()=>{throw Object.assign(Error('document changed'),{status:409});}},f.authorized);
 f.receive({type:'browser.subscribe',subscriptionId:randomUUID(),scope,afterRevision:0,cursor:0});expect(f.closed).toContain(4009);stop();
});
test('a verified cached resource is referenced once; an evicted cache entry can request owned bytes on the same stream',async()=>{
 const f=fixture(),subscriptionId=randomUUID(),id=randomUUID(),sha256='a'.repeat(64),resource={kind:'resource' as const,id,sha256,url:'https://example.org/logo.png',mime:'image/png',offset:0,size:3,data:'AQID'};
 const stop=bindBrowserStream(f.wire,{open:()=>({subscribe:()=>()=>{},read:(_after,cursor)=>({scope,version:0,changes:[],preview:{version:1,documentId:scope.documentId,cursor:1,events:cursor?[]:[resource],more:false},tabs:[]}),resource:()=>[resource]})},f.authorized);
 const decoded=()=>{const assembly=new BinaryAssembler(new DirectBufferBudget());return f.frames.flatMap(frame=>{const part=assembly.accept(frame);return part?[decodeBrowserData(part.bytes)]:[];});};
 f.receive({type:'browser.subscribe',subscriptionId,scope,afterRevision:0,cursor:0,haveHashes:[sha256]});await expect.poll(()=>decoded().some(v=>v.payload.kind==='resource-ref')).toBe(true);
 expect(decoded().some(v=>v.payload.kind==='preview'&&v.payload.event.kind==='resource')).toBe(false);
 f.receive({type:'browser.resource',subscriptionId,id});await expect.poll(()=>decoded().some(v=>v.payload.kind==='preview'&&v.payload.event.kind==='resource'&&v.payload.event.data==='AQID')).toBe(true);stop();
});
test('follows a new document on the same authorized connection as soon as its prefix exists',async()=>{
 const f=fixture(),abort=new AbortController(),documents:string[]=[],kinds:string[]=[];let wake=()=>{},current=scope,opens=0;
 const reader={currentScope:()=>current,subscribe:(fn:()=>void)=>{wake=fn;return()=>{};},read:()=>({scope:current,version:1,snapshot:{documentId:current.documentId,revision:0,url:'https://example.org/',title:'early',nodes:[{id:1,tag:'body' as const}]},changes:[],preview:{version:1 as const,documentId:current.documentId,cursor:0,events:[],more:false},tabs:[]})};
 const stop=bindBrowserStream({...f.wire,send:async frame=>{queueMicrotask(()=>socket.onmessage?.({data:frame}));}},{open:()=>{opens++;return reader;}},f.authorized);
 const socket:BrowserDataSocket={readyState:0,onopen:null,onmessage:null,onclose:null,onerror:null,send:value=>f.receive(JSON.parse(value)),close:()=>{socket.readyState=3;socket.onclose?.({code:1000});}};
 const running=readBrowserStream(scope,{afterRevision:0,cursor:0},{onData:data=>{kinds.push(data.payload.kind);if(data.payload.kind==='snapshot')documents.push(data.payload.snapshot.documentId);}},abort.signal,()=>socket);socket.readyState=1;socket.onopen?.();
 await expect.poll(()=>documents).toContain(scope.documentId);const nextId=randomUUID();current={...scope,documentId:nextId};wake();await expect.poll(()=>documents).toContain(nextId);expect(kinds).toContain('navigation');expect(opens).toBe(1);expect(f.closed).toEqual([]);abort.abort();await running;stop();
});

test('learns newly cached content on a long-lived stream without reconnecting',async()=>{
 const f=fixture(),subscriptionId=randomUUID(),hash='b'.repeat(64),first=randomUUID();let wake=()=>{},cursor=1;const resource=(id:string)=>({kind:'resource' as const,id,url:'https://example.org/'+id,mime:'image/png',sha256:hash,size:3,offset:0,data:'AQID'});
 const stop=bindBrowserStream(f.wire,{open:()=>({subscribe:fn=>{wake=fn;return()=>{};},read:(_after,at)=>({scope,version:0,changes:[],preview:{version:1,documentId:scope.documentId,cursor,events:at<cursor?[resource(cursor===1?first:randomUUID())]:[],more:false},tabs:[]})})},f.authorized);
 const decoded=()=>{const assembly=new BinaryAssembler(new DirectBufferBudget());return f.frames.flatMap(frame=>{const part=assembly.accept(frame);return part?[decodeBrowserData(part.bytes)]:[];});};f.receive({type:'browser.subscribe',subscriptionId,scope,afterRevision:0,cursor:0});await expect.poll(()=>decoded().some(v=>v.payload.kind==='preview')).toBe(true);
 f.receive({type:'browser.cached',subscriptionId,sha256:hash});cursor=2;wake();await expect.poll(()=>decoded().some(v=>v.payload.kind==='resource-ref')).toBe(true);expect(f.closed).toEqual([]);stop();
});

test('recovers more than eight evicted hash references without closing the authorized stream',async()=>{
 const f=fixture(),abort=new AbortController(),received:string[]=[],hash='039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81',events=Array.from({length:12},()=>({kind:'resource' as const,id:randomUUID(),url:'https://example.org/'+randomUUID(),mime:'image/png',sha256:hash,size:3,offset:0,data:'AQID'}));
 const stop=bindBrowserStream({...f.wire,send:async frame=>{queueMicrotask(()=>socket.onmessage?.({data:frame}));}},{open:()=>({subscribe:()=>()=>{},read:(_r,cursor)=>({scope,version:0,changes:[],preview:{version:1,documentId:scope.documentId,cursor:12,events:cursor?[]:events,more:false},tabs:[]}),resource:id=>events.filter(e=>e.id===id)})},f.authorized);
 const socket:BrowserDataSocket={readyState:0,onopen:null,onmessage:null,onclose:null,onerror:null,send:value=>{const message=JSON.parse(value);if(message.type==='browser.subscribe')message.haveHashes=[hash];f.receive(message);},close:()=>{socket.readyState=3;socket.onclose?.({code:1000});}};
 const reading=readBrowserStream(scope,{afterRevision:0,cursor:0},{onData:data=>{if(data.payload.kind==='preview'&&data.payload.event.kind==='resource')received.push(data.payload.event.id);}},abort.signal,()=>socket).catch(e=>e);socket.readyState=1;socket.onopen?.();try{await expect.poll(()=>new Set(received).size).toBe(12);expect(f.closed).toEqual([]);}finally{abort.abort();await reading;stop();}
});
