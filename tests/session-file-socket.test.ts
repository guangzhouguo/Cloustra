import {afterEach,expect,it,vi} from 'vitest';
import {createServer} from 'node:http';
import {WebSocket,WebSocketServer} from 'ws';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {DirectTransfers} from '../src/server/direct-transfers';
import {bindSessionFileSocket} from '../src/server/session-file-socket';
import {openSessionFileSocket} from '../src/client/session-file-socket';
import {createRemoteFile} from '../src/client/remote-file-reader';
import {FILE_REQUEST_BYTES,SESSION_FILE_RANGE_PROTOCOL} from '../src/shared/session-file-socket';
import {downloadManifestSchema} from '../src/shared/remote/transfers';
const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const fn of cleanups.splice(0).reverse())await fn();});
async function fixture(options:{holdDownload?:boolean;holdFinalize?:boolean;legacy?:boolean;binary?:boolean}={}){
 let release=()=>{};const held=new Promise<void>(resolve=>{release=resolve;});
 const root=await mkdtemp(join(tmpdir(),'session-file-ws-')),bytes=Buffer.alloc(1100000,79);let saved:Buffer|undefined,saves=0,valid=true;
 const transfers=new DirectTransfers({dataDir:root,finalize:async(_call,source)=>{if(options.holdFinalize)await held;saved=source.path?await readFile(source.path):Buffer.from(source.bytes!);saves++;return {status:201,body:{id:'saved'}};},lookupReceipt:async()=>saved?{status:201,body:{id:'saved'}}:undefined,resolveFile:async()=>{if(options.holdDownload)await held;return {name:'fixture.bin',mime:'application/octet-stream',size:bytes.length,bytes};}});
 const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://example.test',preview:false};
 const server=createServer(),wss=new WebSocketServer({server,maxPayload:FILE_REQUEST_BYTES});
 const frames:Array<{binary:boolean;bytes:number}>=[],protocols:string[]=[];wss.on('connection',(socket,request)=>{protocols.push(socket.protocol);if(new URL(request.url!,'http://localhost').searchParams.has('uploadRanges')||!options.binary&&socket.protocol==='butler-files-v3'||options.legacy&&socket.protocol===SESSION_FILE_RANGE_PROTOCOL){socket.close(1008);return;}socket.on('message',(data,binary)=>frames.push({binary,bytes:(data as Buffer).length}));bindSessionFileSocket(socket,{transfers,uploadRanges:socket.protocol===SESSION_FILE_RANGE_PROTOCOL||socket.protocol==='butler-files-v3',binaryFiles:socket.protocol==='butler-files-v3',authorize:()=>valid?{accessMode:'public',csrfToken:'fixture-token',principal}:null});});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const clients:Array<{close:()=>void}>=[];
 const connect=async(token='fixture-token')=>{const peer=await openSessionFileSocket({url:`ws://127.0.0.1:${(server.address()as {port:number}).port}`,token,check:()=>{},createSocket:(url,protocol)=>new WebSocket(url,protocol) as unknown as globalThis.WebSocket});clients.push(peer);return peer;};
 cleanups.push(async()=>{release();clients.forEach(peer=>peer.close());wss.clients.forEach(ws=>ws.terminate());await new Promise<void>(resolve=>wss.close(()=>resolve()));await new Promise<void>(resolve=>server.close(()=>resolve()));transfers.close();await rm(root,{recursive:true,force:true});});
 return {connect,bytes,root,transfers,release,protocols,frames,url:`http://127.0.0.1:${(server.address()as {port:number}).port}/`,revoke:()=>{valid=false;},get saved(){return saved;},get saves(){return saves;}};
}
it('uploads exact durable chunks and resumes the same upload over a new socket',async()=>{
 const f=await fixture(),peer=await f.connect(),bytes=Buffer.alloc(65536+79,31),id=randomUUID();
 const metadata={id,purpose:{operation:'core.uploadAttachment',params:{},query:{uploadId:id}},name:'fixture.bin',mime:'application/octet-stream',size:bytes.length,sha256:hash(bytes)};
 expect((await peer.transfer({kind:'upload-create',metadata})).body).toMatchObject({confirmedBytes:0});
 expect((await peer.writeStream(id,0,bytes.subarray(0,65536),hash(bytes.subarray(0,65536)))).body).toMatchObject({confirmedBytes:65536});peer.close();
 const next=await f.connect();expect((await next.transfer({kind:'upload-status',id})).body).toMatchObject({confirmedBytes:65536});await next.writeStream(id,1,bytes.subarray(65536),hash(bytes.subarray(65536)));
 expect(await next.transfer({kind:'upload-complete',id})).toEqual({status:201,body:{id:'saved'}});expect(f.saved?.equals(bytes)).toBe(true);expect(f.saves).toBe(1);
});
it('downloads immutable verified ranges through the existing streaming reader',async()=>{
 const f=await fixture(),peer=await f.connect(),opened=await peer.transfer({kind:'download-open',call:{operation:'core.attachment',params:{id:randomUUID()},query:{}}});
 const manifest=downloadManifestSchema.parse(opened.body);
 const file=createRemoteFile(manifest,{read:(index,signal)=>peer.readStream(manifest.id,index,signal),readRange:(index,signal)=>peer.readStreamRange(manifest.id,index,signal),release:async()=>{await peer.transfer({kind:'transfer-release',id:manifest.id});}});
 expect(Buffer.from(await new Response(file.stream).arrayBuffer()).equals(f.bytes)).toBe(true);
});
it.each(['csrf','revoked'])('rejects file %s authorization without accepting any bytes',async reason=>{
 const f=await fixture(),peer=await f.connect(reason==='csrf'?'wrong':'fixture-token');if(reason==='revoked')f.revoke();
 expect(await peer.transfer({kind:'download-open',call:{operation:'core.attachment',params:{id:randomUUID()},query:{}}})).toMatchObject({status:403});expect(f.saves).toBe(0);
});

it('routes session upload and download through WebSocket without HTTP bytes',async()=>{
 const f=await fixture(),api=await import('../src/client/api'),transport=await import('../src/client/remote-transport'),sync=await import('../src/client/session-sync-socket'),{IDBFactory}=await import('fake-indexeddb');
 const control=Object.assign(new EventTarget(),{readyState:1,bufferedAmount:0,close(){}}) as unknown as globalThis.WebSocket;
 const detach=sync.attachSessionSyncSocket(control,()=>{});control.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'sync.transport',version:1,operations:['core.bootstrap'],files:true})}));
 vi.stubGlobal('indexedDB',new IDBFactory());vi.stubGlobal('WebSocket',WebSocket);vi.stubGlobal('window',Object.assign(new EventTarget(),{location:new URL(f.url),localStorage:{getItem:()=>null,setItem:()=>{}}}));
 const http=vi.fn(async()=>{throw Error('HTTP bytes forbidden');});vi.stubGlobal('fetch',http);api.setAccessMode('local');api.setToken('fixture-token');
 try{expect(await api.uploadAttachment(new File(['exact file'],'fixture.txt',{type:'text/plain'}))).toMatchObject({id:'saved'});expect(f.saved?.toString()).toBe('exact file');
 const file=await transport.readRemoteFile({operation:'core.attachment',params:{id:randomUUID()},query:{}});expect(Buffer.from(await new Response(file.stream).arrayBuffer()).equals(f.bytes)).toBe(true);expect(http).not.toHaveBeenCalled();}
 finally{detach();api.setToken('');api.getDirectController().dispose();vi.unstubAllGlobals();}
});

it.each([true,false])('checks the original file receipt after an uncertain completion with receipt=%s',async receiptExists=>{
 const f=await fixture({binary:true});
 const api=await import('../src/client/api'),sync=await import('../src/client/session-sync-socket');
 const control=Object.assign(new EventTarget(),{readyState:1,bufferedAmount:0,close(){}}) as unknown as globalThis.WebSocket;
 const detach=sync.attachSessionSyncSocket(control,()=>{});
 control.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'sync.transport',version:1,operations:['core.bootstrap'],files:true})}));
 const {IDBFactory}=await import('fake-indexeddb');
 vi.stubGlobal('indexedDB',new IDBFactory());vi.stubGlobal('WebSocket',WebSocket);
 vi.stubGlobal('window',Object.assign(new EventTarget(),{location:new URL(f.url),localStorage:{getItem:()=>null,setItem:()=>{}}}));
 api.setAccessMode('local');api.setToken('fixture-token');
 const finish=f.transfers.completeUpload.bind(f.transfers);
 const complete=vi.spyOn(f.transfers,'completeUpload').mockImplementation(async(context,id)=>{
  if(receiptExists)await finish(context,id);
  return {status:500,body:{error:'Finalization response unavailable'}};
 });
 const status=vi.spyOn(f.transfers,'status');
 try{
  const data=Buffer.alloc(66615,17),upload=api.uploadCodexImage(new File([data],'sample.png',{type:'image/png'}));
  if(receiptExists){
   await expect(upload).resolves.toMatchObject({id:'saved'});expect(f.saved).toEqual(data);
  }else{
   await expect(upload).rejects.toMatchObject({status:500});expect(f.saved).toBeUndefined();
  }
  expect(complete).toHaveBeenCalledOnce();expect(status).toHaveBeenCalledOnce();
  expect(status.mock.calls[0][1]).toBe(complete.mock.calls[0][1]);
 }finally{detach();api.setToken('');api.getDirectController().dispose();vi.restoreAllMocks();vi.unstubAllGlobals();}
});

it('resumes a legacy HTTP upload on its original backend after WebSocket becomes available',async()=>{
 const f=await fixture(),api=await import('../src/client/api'),transport=await import('../src/client/remote-transport'),sync=await import('../src/client/session-sync-socket'),journal=await import('../src/client/remote-mutation-journal'),{IDBFactory}=await import('fake-indexeddb');
 const control=Object.assign(new EventTarget(),{readyState:1,bufferedAmount:0,close(){}}) as unknown as globalThis.WebSocket;
 const detach=sync.attachSessionSyncSocket(control,()=>{});control.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'sync.transport',version:1,operations:['core.bootstrap'],files:true})}));
 vi.stubGlobal('indexedDB',new IDBFactory());vi.stubGlobal('WebSocket',WebSocket);vi.stubGlobal('window',Object.assign(new EventTarget(),{location:new URL(f.url),localStorage:{getItem:()=>null,setItem:()=>{}}}));api.setAccessMode('public');api.setToken('fixture-token');
 const bytes=Buffer.from('legacy pending upload'),file=new File([bytes],'legacy.txt',{type:'text/plain'}),call={operation:'core.uploadAttachment',params:{},query:{}};
 const legacy=await journal.admitRemote(call,'cloud','upload',{size:bytes.length,sha256:hash(bytes),name:file.name,mime:file.type}),id=legacy.entry.requestId,attachmentId=randomUUID();
 const attachment={id:attachmentId,name:file.name,mimeType:file.type,size:bytes.length,url:`/api/attachments/${attachmentId}`};
 const paths:string[]=[];vi.stubGlobal('fetch',vi.fn(async(path:string,init:RequestInit)=>{paths.push(`${init.method} ${path}`);return Response.json({id,status:'complete',receivedBytes:bytes.length,nextIndex:1,attachment});}));
 try{expect(await transport.uploadRemote(call,file,{resumeId:id})).toEqual({status:201,body:attachment});expect(paths).toEqual([`GET /api/upload-transfers/${id}`]);expect(f.saved).toBeUndefined();}
 finally{detach();api.setToken('');api.getDirectController().dispose();vi.unstubAllGlobals();}
});

it('cleans an immutable download opened after its socket was cancelled',async()=>{
 const f=await fixture({holdDownload:true}),opened=vi.spyOn(f.transfers,'openDownload'),peer=await f.connect();
 const result=peer.transfer({kind:'download-open',call:{operation:'core.attachment',params:{id:randomUUID()},query:{}}}).catch(error=>error);
 await vi.waitFor(()=>expect(opened).toHaveBeenCalledOnce());const id=opened.mock.calls[0][2]!;peer.close();expect(await result).toBeInstanceOf(Error);f.release();
 await Promise.allSettled([opened.mock.results[0].value]);await vi.waitFor(async()=>expect(await stat(join(f.root,'direct-transfers',id)).catch(error=>error.code)).toBe('ENOENT'));
});
it('does not expose a committed file result after pairing is revoked during finalization',async()=>{
 const f=await fixture({holdFinalize:true}),peer=await f.connect(),bytes=Buffer.from('exact'),id=randomUUID();
 await peer.transfer({kind:'upload-create',metadata:{id,purpose:{operation:'core.uploadAttachment',params:{},query:{uploadId:id}},name:'fixture.bin',mime:'application/octet-stream',size:bytes.length,sha256:hash(bytes)}});await peer.writeStream(id,0,bytes,hash(bytes));
 const complete=vi.spyOn(f.transfers,'completeUpload'),result=peer.transfer({kind:'upload-complete',id});await vi.waitFor(()=>expect(complete).toHaveBeenCalledOnce());f.revoke();f.release();expect(await result).toMatchObject({status:403});expect(f.saves).toBe(1);
});
it('closes a handshake whose captured access expires before it can be returned',async()=>{
 const f=await fixture();let checks=0,socket:WebSocket|undefined;
 await expect(openSessionFileSocket({url:f.url.replace('http:','ws:'),token:'fixture-token',check:()=>{if(++checks>=3)throw Error('access expired');},createSocket:(url,protocol)=>{socket=new WebSocket(url,protocol);return socket as unknown as globalThis.WebSocket;}})).rejects.toThrow('access expired');
 await vi.waitFor(()=>expect(socket?.readyState).toBe(WebSocket.CLOSED));
});

it('negotiates MiB uploads, pipelines two real socket writes, and resumes durable bytes',async()=>{
 const f=await fixture(),peer=await f.connect(),bytes=Buffer.alloc(2*1048576+19,17),id=randomUUID();
 expect(peer.capabilities).toMatchObject({uploadRanges:true,uploadWindow:2});
 await peer.transfer({kind:'upload-create',metadata:{id,purpose:{operation:'core.uploadAttachment',params:{},query:{uploadId:id}},name:'large.bin',mime:'application/octet-stream',size:bytes.length,sha256:hash(bytes)}});
 const results=await Promise.all([0,16].map(index=>{const range=bytes.subarray(index*65536,index*65536+1048576);return peer.writeStream(id,index,range,hash(range));}));
 expect(results.map(r=>(r.body as any).confirmedBytes)).toEqual([1048576,2097152]);peer.close();
 const next=await f.connect();expect((await next.transfer({kind:'upload-status',id})).body).toMatchObject({confirmedBytes:2097152});
 const tail=bytes.subarray(2097152);await next.writeStream(id,32,tail,hash(tail));await next.transfer({kind:'upload-complete',id});expect(f.saved?.equals(bytes)).toBe(true);expect(f.saves).toBe(1);
});
it('does not send large ranges to a legacy file host',async()=>{
 const f=await fixture({legacy:true}),peer=await f.connect();expect(peer.capabilities.uploadRanges).toBeUndefined();expect(f.protocols).toEqual(['butler-files-v3','butler-files-v2','butler-files-v1']);
 expect(()=>peer.writeStream(randomUUID(),0,new Uint8Array(1048576),'a'.repeat(64))).toThrow('File block too large');
});
it('transfers original binary bytes without base64 expansion on a negotiated file connection',async()=>{
 const f=await fixture({binary:true}),peer=await f.connect(),bytes=Buffer.alloc(1048576,173),id=randomUUID();
 await peer.transfer({kind:'upload-create',metadata:{id,purpose:{operation:'core.uploadAttachment',params:{},query:{uploadId:id}},name:'raw.bin',mime:'application/octet-stream',size:bytes.length,sha256:hash(bytes)}});
 await peer.writeStream(id,0,bytes,hash(bytes));await peer.transfer({kind:'upload-complete',id});
 expect(f.saved?.equals(bytes)).toBe(true);expect(f.saves).toBe(1);
 const payload=f.frames.find(frame=>frame.bytes>1048576)!;expect(payload.binary).toBe(true);expect(payload.bytes).toBeLessThan(1048576+4096);
 const opened=await peer.transfer({kind:'download-open',call:{operation:'core.attachment',params:{id:randomUUID()},query:{}}});
 const manifest=downloadManifestSchema.parse(opened.body),block=await peer.readStreamRange(manifest.id,0);
 expect(Buffer.from(block.bytes).equals(f.bytes.subarray(0,1048576))).toBe(true);expect(block.sha256).toBe(hash(block.bytes));
});
it('rejects malformed binary frames without writing or finalizing a file',async()=>{
 const f=await fixture({binary:true}),socket=new WebSocket(f.url.replace('http:','ws:'),'butler-files-v3');
 await new Promise<void>(resolve=>socket.once('open',resolve));const closed=new Promise<number>(resolve=>socket.once('close',resolve));
 socket.send(Buffer.from([255,255,255,255,1]),{binary:true});expect(await closed).toBe(1008);expect(f.saves).toBe(0);
});
it('rechecks pairing on binary writes after an upload was admitted',async()=>{
 const f=await fixture({binary:true}),peer=await f.connect(),bytes=Buffer.from('private bytes'),id=randomUUID();
 await peer.transfer({kind:'upload-create',metadata:{id,purpose:{operation:'core.uploadAttachment',params:{},query:{uploadId:id}},name:'raw.bin',mime:'application/octet-stream',size:bytes.length,sha256:hash(bytes)}});
 f.revoke();expect(await peer.writeStream(id,0,bytes,hash(bytes))).toMatchObject({status:403});expect(f.saved).toBeUndefined();expect(f.saves).toBe(0);
});
it.each(['staging','completion','cancel','revoked','missing','exhausted','completion-missing'] as const)('handles lost %s responses using the original upload without duplicate finalization',async stage=>{
 const f=await fixture({binary:true}),api=await import('../src/client/api'),transport=await import('../src/client/remote-transport'),sync=await import('../src/client/session-sync-socket'),{IDBFactory}=await import('fake-indexeddb');
 const control=Object.assign(new EventTarget(),{readyState:1,bufferedAmount:0,close(){}}) as unknown as globalThis.WebSocket;
 const detach=sync.attachSessionSyncSocket(control,()=>{});control.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'sync.transport',version:1,operations:['core.bootstrap'],files:true})}));
 const sockets:WebSocket[]=[];class DroppingSocket extends WebSocket{constructor(url:string,protocol:string){super(url,protocol);sockets.push(this);}}
 vi.stubGlobal('indexedDB',new IDBFactory());vi.stubGlobal('WebSocket',DroppingSocket);vi.stubGlobal('window',Object.assign(new EventTarget(),{location:new URL(f.url),localStorage:{getItem:()=>null,setItem:()=>{}}}));
 vi.stubGlobal('fetch',vi.fn(async()=>{throw Error('HTTP must not replay a WS upload');}));api.setAccessMode('local');api.setToken('fixture-token');
 const completion=stage==='completion'||stage==='completion-missing',original=completion?f.transfers.completeUpload.bind(f.transfers):f.transfers.writeRange.bind(f.transfers);let dropped=false;
 const cancelled=new AbortController();
 const create=vi.spyOn(f.transfers,'createUpload'),complete=vi.spyOn(f.transfers,'completeUpload'),write=vi.spyOn(f.transfers,'writeRange');
 const target=completion?complete:write;
 target.mockImplementation((async(...args:any[])=>{const result=await (original as any)(...args);if(!dropped||stage==='exhausted'){dropped=true;if(stage==='cancel')cancelled.abort();if(stage==='revoked')f.revoke();if(stage==='missing'||stage==='completion-missing')vi.spyOn(f.transfers,'status').mockRejectedValue(Object.assign(Error('Missing original transfer'),{status:404}));sockets.at(-1)!.terminate();await new Promise(resolve=>setTimeout(resolve,10));}return result;}) as any);
 const phases:string[]=[];try{
  const bytes=Buffer.alloc(2*1048576+19,81),file=new File([bytes],'recover.bin',{type:'application/octet-stream'});
  const result=transport.uploadRemote({operation:'core.uploadAttachment',params:{},query:{}},file,{signal:cancelled.signal,onUploadProgress:p=>phases.push(p.phase)});
  if(stage==='completion-missing'){
   await expect(result).rejects.toBeInstanceOf(Error);expect(f.saves).toBe(1);expect(complete).toHaveBeenCalledOnce();expect(create).toHaveBeenCalledOnce();
  }else if(['cancel','revoked','missing','exhausted'].includes(stage)){
   await expect(result).rejects.toBeInstanceOf(Error);expect(f.saves).toBe(0);expect(complete).not.toHaveBeenCalled();expect(create).toHaveBeenCalledOnce();
   if(stage==='cancel')expect(sockets).toHaveLength(1);
   if(stage==='exhausted'){expect(sockets).toHaveLength(3);expect(phases.filter(p=>p==='recovering')).toHaveLength(2);}
  }else{
   await expect(result).resolves.toEqual({status:201,body:{id:'saved'}});
   expect(f.saved?.equals(bytes)).toBe(true);expect(create).toHaveBeenCalledOnce();expect(complete).toHaveBeenCalledOnce();expect(f.saves).toBe(1);expect(phases).toContain('recovering');
  }
 }finally{detach();api.setToken('');api.getDirectController().dispose();vi.restoreAllMocks();vi.unstubAllGlobals();}
});
it('negotiates file capabilities without adding query parameters forbidden by public gateways',async()=>{
 const f=await fixture(),urls:string[]=[];
 const peer=await openSessionFileSocket({url:f.url.replace('http:','ws:'),token:'fixture-token',check(){},createSocket:(url,protocol)=>{urls.push(url);return new WebSocket(url,protocol) as unknown as globalThis.WebSocket;}});
 try{expect(urls).toEqual([f.url.replace('http:','ws:'),f.url.replace('http:','ws:')]);}finally{peer.close();}
});
it('keeps a slow MiB upload and its pipelined tiny tail alive beyond the old block deadline',async()=>{
 vi.useFakeTimers();let socket:EventTarget&{readyState:number;bufferedAmount:number;send:(data:string)=>void;close:()=>void},frames:any[]=[];
 const opened=openSessionFileSocket({url:'ws://fixture.invalid/events',token:'fixture-token',check(){},createSocket:()=>{socket=Object.assign(new EventTarget(),{readyState:1,bufferedAmount:0,send(data:string){frames.push(JSON.parse(data));},close(){socket.readyState=3;}});queueMicrotask(()=>socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'file.ready',version:1,uploadRanges:true})})));return socket as unknown as globalThis.WebSocket;}});
 const peer=await opened;try{const id=randomUUID(),bytes=new Uint8Array(1048576),write=Promise.all([peer.writeStream(id,0,bytes,hash(bytes)),peer.writeStream(id,16,new Uint8Array(19),hash(new Uint8Array(19)))]);void write.catch(()=>{});
 await vi.advanceTimersByTimeAsync(40000);expect(peer.signal.aborted).toBe(false);
 for(const [i,frame]of frames.entries())socket!.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'file.result',id:frame.id,status:200,body:{id,state:'uploading',confirmedBytes:bytes.length+(i?19:0)}})}));await expect(write).resolves.toMatchObject([{status:200},{status:200}]);
 }finally{peer.close();vi.useRealTimers();}
});

it('downloads ten files concurrently on one socket without a transfer-count rejection',async()=>{
 const f=await fixture(),peer=await f.connect();
 const received=await Promise.all(Array.from({length:10},async()=>{
  const opened=await peer.transfer({kind:'download-open',call:{operation:'core.attachment',params:{id:randomUUID()},query:{}}});
  expect(opened.status).toBe(200);const manifest=downloadManifestSchema.parse(opened.body);
  const file=createRemoteFile(manifest,{read:(index,signal)=>peer.readStream(manifest.id,index,signal),readRange:(index,signal)=>peer.readStreamRange(manifest.id,index,signal),release:async()=>{await peer.transfer({kind:'transfer-release',id:manifest.id});}});
  return Buffer.from(await new Response(file.stream).arrayBuffer());
 }));
 expect(received.every(bytes=>bytes.equals(f.bytes))).toBe(true);
});

it('queues downloads behind two pipelined uploads on the shared socket',async()=>{
 const f=await fixture({binary:true}),peer=await f.connect(),bytes=Buffer.alloc(2*1048576,31),ids=[randomUUID(),randomUUID()];
 for(const id of ids)expect((await peer.transfer({kind:'upload-create',metadata:{id,purpose:{operation:'core.uploadAttachment',params:{},query:{uploadId:id}},name:'upload.bin',mime:'application/octet-stream',size:bytes.length,sha256:hash(bytes)}})).status).toBe(200);
 let release!:()=>void;const held=new Promise<void>(done=>release=done),write=f.transfers.writeRange.bind(f.transfers),opened=vi.spyOn(f.transfers,'openDownload');
 const writes=vi.spyOn(f.transfers,'writeRange').mockImplementation(async(...args)=>{await held;return write(...args);});
 const uploading=Promise.all(ids.flatMap(id=>[0,16].map(index=>peer.writeStream(id,index,bytes.subarray(index*65536,index*65536+1048576),hash(bytes.subarray(index*65536,index*65536+1048576))))));
 try{
  await expect.poll(()=>writes.mock.calls.length).toBe(4);
  const downloading=peer.transfer({kind:'download-open',call:{operation:'core.attachment',params:{id:randomUUID()},query:{}}});
  await new Promise(done=>setTimeout(done,20));expect(opened).not.toHaveBeenCalled();release();
  expect((await uploading).every(result=>result.status===200)).toBe(true);expect((await downloading).status).toBe(200);
 }finally{release();await uploading;writes.mockRestore();opened.mockRestore();}
});
