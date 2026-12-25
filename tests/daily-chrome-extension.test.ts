import {afterEach,describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {startDailyChromeExtension} from '../extensions/daily-chrome/controller';
import {dailyChromeApi} from './helpers/daily-chrome-api';
import {packDailyChromeMessage} from '../src/shared/daily-chrome-wire';

const cleanup:Array<()=>void>=[];afterEach(()=>{for(const f of cleanup.splice(0).reverse())f();});
async function fixture(session:Record<string,unknown>={}){const f=dailyChromeApi(session),controller=await startDailyChromeExtension(f.api);cleanup.push(()=>controller.dispose());await expect.poll(()=>f.messages.some(m=>m.type==='hello')).toBe(true);return {...f,controller};}
async function open(f:Awaited<ReturnType<typeof fixture>>,url?:string){const r=f.request({kind:'open',...(url?{url}:{})});await expect.poll(()=>f.response(r.requestId)?.ok).toBe(true);return r.sourceId;}
describe('daily Chrome extension source routing',()=>{
 it('releases source control if the Mac manually navigates it to a non-web document, leaving the real tab open',async()=>{
  const f=await fixture(),sourceId=await open(f);f.api.debugger.onEvent.emit({tabId:2},'Page.frameNavigated',{frame:{id:'frame-2',url:'file:///private/document.docx'}});await expect.poll(()=>f.events().some(e=>e.sourceId===sourceId&&e.event.kind==='source.closed')).toBe(true);expect(f.tabs.has(2)).toBe(true);expect(f.operations.some(o=>o.kind==='remove')).toBe(false);
 });
 it('creates a background source and installs network observation before navigating',async()=>{
  const f=await fixture();await open(f,'https://example.com/');
  expect(f.operations.find(x=>x.kind==='create')?.value).toEqual({url:'about:blank',active:false});expect(f.operations.filter(x=>x.kind==='Emulation.setFocusEmulationEnabled')).toEqual([{kind:'Emulation.setFocusEmulationEnabled',tabId:2,value:{enabled:true}}]);expect(f.operations.some(x=>x.kind==='Page.bringToFront'||x.kind==='update'&&x.value.active===true)).toBe(false);const network=f.operations.findIndex(x=>x.kind==='Network.enable'),navigation=f.operations.findIndex(x=>x.kind==='update'&&x.value.url==='https://example.com/');expect(network).toBeGreaterThan(-1);expect(navigation).toBeGreaterThan(network);
  expect(f.operations.some(x=>x.tabId===1)).toBe(false);expect(f.operations.some(x=>['Fetch.enable','Network.setCacheDisabled'].includes(x.kind))).toBe(false);
 });
 it('ignores Mac activity and network events from an ordinary tab',async()=>{
  const f=await fixture();await open(f);const before=f.messages.length;f.api.tabs.onActivated.emit({tabId:1,windowId:1});f.api.debugger.onEvent.emit({tabId:1},'Network.responseReceived',{requestId:'private',response:{url:'https://ordinary.example/private'}});expect(f.messages.length).toBe(before);
 });
 it('does not control an unknown source by falling back to the active Mac tab',async()=>{
  const f=await fixture();const r=f.request({kind:'close'},randomUUID());await expect.poll(()=>f.response(r.requestId)?.ok).toBe(false);expect(f.operations).toEqual([]);expect(f.tabs.has(1)).toBe(true);
 });
 it('uses the daily profile default search provider for the bound source',async()=>{
  const f=await fixture(),sourceId=await open(f),r=f.request({kind:'search',query:'相对论'},sourceId);await expect.poll(()=>f.response(r.requestId)?.ok).toBe(true);expect(f.operations.find(x=>x.kind==='search')?.value).toEqual({tabId:2,text:'相对论'});
 });
 it('confirms a normal close before publishing the source-closed event',async()=>{
  const f=await fixture(),sourceId=await open(f),r=f.request({kind:'close'},sourceId);await expect.poll(()=>f.events().some(m=>m.event.kind==='source.closed')).toBe(true);expect(f.response(r.requestId)?.ok).toBe(true);const reply=f.messages.findIndex(m=>m.type==='response'&&m.requestId===r.requestId),closed=f.messages.findIndex(m=>m.type==='event'&&m.sourceId===sourceId&&m.event.kind==='source.closed');expect(closed).toBeGreaterThan(reply);expect(f.tabs.has(1)).toBe(true);expect(f.tabs.has(2)).toBe(false);
 });
 it('stops accepting commands from a disconnected native port',async()=>{
  const f=await fixture();await open(f);f.port.onDisconnect.emit();const before=f.operations.length;f.request({kind:'open'});await new Promise(r=>setTimeout(r,20));expect(f.operations.length).toBe(before);
 });
 it('keeps only a tombstone after a completed request and never replays its effect',async()=>{
  const f=await fixture(),sourceId=await open(f),r=f.request({kind:'reload'},sourceId);await expect.poll(()=>f.response(r.requestId)?.ok).toBe(true);
  const hello=f.messages.find(m=>m.type==='hello')!;for(const p of packDailyChromeMessage({version:'daily-chrome/1',type:'request',epoch:hello.epoch,sourceId,requestId:r.requestId,command:{kind:'reload'}}))f.port.onMessage.emit(p);
  await expect.poll(()=>f.messages.filter(m=>m.type==='response'&&m.requestId===r.requestId).length).toBe(2);
  const last=f.messages.filter(m=>m.type==='response'&&m.requestId===r.requestId).at(-1);expect(last).toMatchObject({ok:false,error:{code:'REQUEST_EXPIRED'}});expect(f.operations.filter(x=>x.kind==='Page.reload')).toHaveLength(1);
 });
 it('does not reuse a previous browser session source id even if a numerical tab id exists',async()=>{
  const a=await fixture(),sourceId=await open(a);a.controller.dispose();const b=await fixture();b.tabs.set(2,{id:2,url:'https://ordinary.example/new'});const r=b.request({kind:'reload'},sourceId);await expect.poll(()=>b.response(r.requestId)?.ok).toBe(false);expect(b.operations).toEqual([]);
 });
});

describe('daily Chrome response streaming order',()=>{
 it('routes an explicit list scroll without a user gesture or native input, and rejects replay',async()=>{
  const f=await fixture(),sourceId=await open(f),documentId=randomUUID(),leaseId=randomUUID();
  const emit=(method:string,params:unknown)=>f.api.debugger.onEvent.emit({tabId:2},method,params);
  emit('Runtime.executionContextCreated',{context:{id:7,auxData:{isDefault:true,frameId:'frame-2'}}});
  emit('Runtime.bindingCalled',{name:'__butlerDailyNativeEmit',executionContextId:7,payload:JSON.stringify({
   kind:'navigation',documentId,url:'https://wx.mail.qq.com/',appliedLeaseId:leaseId,appliedSeq:12
  })});
  const before=f.operations.length,command={kind:'feedback',documentId,leaseId,seq:13,
   action:{kind:'scroll',nodeId:9,top:160,left:0,mailList:true}} as const;
  const sent=f.request(command,sourceId);
  await expect.poll(()=>f.response(sent.requestId)?.ok).toBe(true);
  const replay=f.request(command,sourceId);
  await expect.poll(()=>f.response(replay.requestId)?.ok).toBe(false);
  expect(f.response(replay.requestId)).toMatchObject({error:{code:'REQUEST_EXPIRED'}});
  expect(f.operations.slice(before)).toMatchObject([
   {kind:'Runtime.evaluate',tabId:2,value:{userGesture:false,expression:expect.stringContaining('n.scrollTop=')}},
   {kind:'Runtime.evaluate',tabId:2,value:{userGesture:false,expression:expect.stringContaining('c.mark(')}}
  ]);
 });
 it('restores the collector sequence fence before accepting feedback after worker recovery',async()=>{
  const f=await fixture(),sourceId=await open(f),documentId=randomUUID(),leaseId=randomUUID(),emit=(method:string,params:unknown)=>f.api.debugger.onEvent.emit({tabId:2},method,params);
  emit('Runtime.executionContextCreated',{context:{id:7,auxData:{isDefault:true,frameId:'frame-2'}}});emit('Runtime.bindingCalled',{name:'__butlerDailyNativeEmit',executionContextId:7,payload:JSON.stringify({kind:'navigation',documentId,url:'https://example.com/',appliedLeaseId:leaseId,appliedSeq:12})});
  const before=f.operations.length,r=f.request({kind:'feedback',documentId,leaseId,seq:12,action:{kind:'click',nodeId:1}},sourceId);await expect.poll(()=>f.response(r.requestId)?.ok).toBe(false);expect(f.response(r.requestId)).toMatchObject({error:{code:'REQUEST_EXPIRED'}});expect(f.operations.length).toBe(before);
 });
 it('recovers a cache hit whose stream command succeeds but publishes zero body bytes',async()=>{
  const f=await fixture(),original=f.api.debugger.sendCommand;f.api.debugger.sendCommand=async(...args:any[])=>args[1]==='Network.getResponseBody'?{body:'body{color:red}',base64Encoded:false}:original(args[0],args[1],args[2]);await open(f);const emit=(method:string,params:unknown)=>f.api.debugger.onEvent.emit({tabId:2},method,params);emit('Network.responseReceived',{requestId:'cached',frameId:'frame-2',type:'Stylesheet',response:{url:'https://example.com/cached.css',mimeType:'text/css',status:200,fromDiskCache:true}});await Promise.resolve();await Promise.resolve();emit('Network.loadingFinished',{requestId:'cached'});await expect.poll(()=>f.events().some(e=>e.event.kind==='network.end')).toBe(true);const chunks=f.events().flatMap(e=>e.event.kind==='network.chunk'?[Buffer.from(e.event.data,'base64')]:[]);expect(Buffer.concat(chunks).toString()).toBe('body{color:red}');
 });
 it('keeps document navigation behind previously queued response metadata',async()=>{
  const f=await fixture();await open(f);const emit=(method:string,params:unknown)=>f.api.debugger.onEvent.emit({tabId:2},method,params);
  emit('Network.responseReceived',{requestId:'r',frameId:'frame-2',type:'Document',response:{url:'https://example.com/',mimeType:'text/html',status:200}});await Promise.resolve();await Promise.resolve();
  emit('Runtime.executionContextCreated',{context:{id:7,auxData:{isDefault:true,frameId:'frame-2'}}});emit('Runtime.bindingCalled',{name:'__butlerDailyNativeEmit',executionContextId:7,payload:JSON.stringify({kind:'navigation',documentId:randomUUID(),url:'https://example.com/'})});
  await expect.poll(()=>f.events().some(x=>x.event.kind==='source.navigation')).toBe(true);expect(f.events().map(x=>x.event.kind).indexOf('network.response')).toBeLessThan(f.events().map(x=>x.event.kind).indexOf('source.navigation'));
 });
 it('does not send a stale fallback body or delete a replacement request after a redirect',async()=>{
  const f=await fixture(),original=f.api.debugger.sendCommand;let oldBody!:(value:any)=>void;
  f.api.debugger.sendCommand=async(...args:any[])=>{if(args[1]==='Network.streamResourceContent')throw Error('No stream');if(args[1]==='Network.getResponseBody')return new Promise(resolve=>{oldBody=resolve;});return original(args[0],args[1],args[2]);};
  await open(f);const emit=(method:string,params:unknown)=>f.api.debugger.onEvent.emit({tabId:2},method,params),response=(url:string)=>emit('Network.responseReceived',{requestId:'r',frameId:'frame-2',type:'Document',response:{url,mimeType:'text/html',status:200}});
  response('https://example.com/old');await new Promise(r=>setTimeout(r,5));emit('Network.loadingFinished',{requestId:'r'});await expect.poll(()=>!!oldBody).toBe(true);
  f.api.debugger.sendCommand=async(...args:any[])=>args[1]==='Network.streamResourceContent'?{bufferedData:Buffer.from('new').toString('base64')}:original(args[0],args[1],args[2]);response('https://example.com/new');await expect.poll(()=>f.events().some(m=>m.event.kind==='network.chunk')).toBe(true);
  oldBody({body:'old',base64Encoded:false});await new Promise(r=>setTimeout(r,10));emit('Network.dataReceived',{requestId:'r',data:Buffer.from('-tail').toString('base64')});emit('Network.loadingFinished',{requestId:'r'});
  await expect.poll(()=>f.events().some(m=>m.event.kind==='network.end')).toBe(true);const chunks=f.events().flatMap(m=>m.event.kind==='network.chunk'?[Buffer.from(m.event.data,'base64')]:[]);expect(Buffer.concat(chunks).toString()).toBe('new-tail');
 });
 it('sends buffered bytes first when future chunks and completion race the stream command reply',async()=>{
  const f=await fixture(),original=f.api.debugger.sendCommand;let buffered!:(value:any)=>void;f.api.debugger.sendCommand=async(...args:any[])=>args[1]==='Network.streamResourceContent'?new Promise(resolve=>{buffered=resolve;}):original(args[0],args[1],args[2]);
  const sourceId=await open(f,'https://example.com/'),emit=(method:string,params:unknown)=>f.api.debugger.onEvent.emit({tabId:2},method,params);
  emit('Network.responseReceived',{requestId:'r',frameId:'frame-2',type:'Document',response:{url:'https://example.com/',mimeType:'text/html',status:200,headers:{'content-type':'text/html; charset=utf-8'}}});await expect.poll(()=>!!buffered).toBe(true);
  emit('Network.dataReceived',{requestId:'r',data:Buffer.from('later').toString('base64')});emit('Network.loadingFinished',{requestId:'r'});buffered({bufferedData:Buffer.from('first').toString('base64')});
  await expect.poll(()=>f.events().some(m=>m.event.kind==='network.end')).toBe(true);const events=f.events().filter(m=>m.sourceId===sourceId).map(m=>m.event),chunks=events.flatMap(e=>e.kind==='network.chunk'?[Buffer.from(e.data,'base64')]:[]);expect(Buffer.concat(chunks).toString()).toBe('firstlater');expect(events.at(-1)?.kind).toBe('network.end');
 });
 it('labels completed-body fallback honestly and preserves decoded Unicode text',async()=>{
  const f=await fixture(),original=f.api.debugger.sendCommand;f.api.debugger.sendCommand=async(...args:any[])=>{if(args[1]==='Network.streamResourceContent')throw Error('Method not found');if(args[1]==='Network.getResponseBody')return {body:'中文',base64Encoded:false};return original(args[0],args[1],args[2]);};
  await open(f);const emit=(method:string,params:unknown)=>f.api.debugger.onEvent.emit({tabId:2},method,params);emit('Network.responseReceived',{requestId:'r',frameId:'frame-2',type:'Document',response:{url:'https://example.com/',mimeType:'text/html',status:200,headers:{'content-type':'text/html; charset=gbk','set-cookie':'private'}}});await new Promise(r=>setTimeout(r,10));expect(f.events().some(m=>m.event.kind==='network.chunk')).toBe(false);emit('Network.loadingFinished',{requestId:'r'});
  await expect.poll(()=>f.events().some(m=>m.event.kind==='network.end')).toBe(true);const metadata=f.events().map(m=>m.event).findLast(e=>e.kind==='network.response');expect(metadata).toMatchObject({streaming:false,charset:'utf-8'});expect(metadata).not.toHaveProperty('headers');const chunks=f.events().flatMap(m=>m.event.kind==='network.chunk'?[Buffer.from(m.event.data,'base64')]:[]);expect(Buffer.concat(chunks).toString()).toBe('中文');
 });
});
