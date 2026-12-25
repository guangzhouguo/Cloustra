import {it,expect} from 'vitest';
import {createServer} from 'vite';
import {chromium,webkit} from 'playwright-core';
import {WebSocketServer} from 'ws';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {bindSessionFileSocket} from '../src/server/session-file-socket';
import {DirectTransfers} from '../src/server/direct-transfers';
import {FILE_REQUEST_BYTES,SESSION_FILE_PROTOCOL,SESSION_FILE_RANGE_PROTOCOL,SESSION_FILE_BINARY_PROTOCOL} from '../src/shared/session-file-socket';

it.each(['chrome','webkit'] as const)('uploads negotiated ranges from %s without an HTTP payload or gateway query',async engine=>{
 const root=await mkdtemp(join(tmpdir(),'browser-upload-ranges-')),bytes=Buffer.alloc(2*1048576+19,43);
 let saved:Buffer|undefined;const protocols:string[]=[],urls:string[]=[],socketEvents:string[]=[];
 const transfers=new DirectTransfers({dataDir:root,lookupReceipt:async()=>undefined,resolveFile:async()=>{throw Error('unused');},finalize:async(_call,file)=>{saved=await readFile(file.path!);return {status:201,body:{saved:true}};}});
 const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.invalid',preview:false};
 // Load the document from the real loopback server so Chrome assigns its actual
 // local address space before opening the file WebSocket.
 const vite=await createServer({plugins:[{name:'upload-fixture',configureServer(server){server.middlewares.use('/upload-fixture',(_req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>File upload fixture</title>');});}}],server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();
 const sockets=new WebSocketServer({noServer:true,maxPayload:FILE_REQUEST_BYTES});
 vite.httpServer!.on('upgrade',(request,socket,head)=>{
  urls.push(request.url!);if(request.url!=='/events'){socket.destroy();return;}
  const protocol=String(request.headers['sec-websocket-protocol']);if(![SESSION_FILE_PROTOCOL,SESSION_FILE_RANGE_PROTOCOL,SESSION_FILE_BINARY_PROTOCOL].includes(protocol)){socket.destroy();return;}
  protocols.push(protocol);sockets.handleUpgrade(request,socket,head,ws=>{ws.on('close',(code,reason)=>socketEvents.push(`close ${code}: ${reason}`));ws.on('error',error=>socketEvents.push(error.message));bindSessionFileSocket(ws,{transfers,uploadRanges:protocol!==SESSION_FILE_PROTOCOL,binaryFiles:protocol===SESSION_FILE_BINARY_PROTOCOL,authorize:()=>({accessMode:'public',csrfToken:'synthetic',principal})});});
 });
 const browser=engine==='chrome'?await chromium.launch({channel:'chrome',headless:true}):await webkit.launch({headless:true});
 try{
  const page=await browser.newPage();page.on('websocket',socket=>socket.on('socketerror',error=>socketEvents.push('client: '+error)));const port=(vite.httpServer!.address() as {port:number}).port;
  await page.route('**/api/**',route=>route.abort());await page.goto(`http://127.0.0.1:${port}/upload-fixture`);
  const result=await page.evaluate(async()=>{
   const {openSessionFileSocket}=await(new Function('return import("/src/client/session-file-socket.ts")'))();
   const {writeRemoteUpload}=await(new Function('return import("/src/client/remote-upload-writer.ts")'))();
   const digest=async(bytes:Uint8Array)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes).buffer)),n=>n.toString(16).padStart(2,'0')).join('');
   const peer=await openSessionFileSocket({url:`ws://${location.host}/events`,token:'synthetic',check(){}}),bytes=new Uint8Array(2*1048576+19).fill(43),id=crypto.randomUUID(),confirmed:number[]=[];
   try{
    await peer.transfer({kind:'upload-create',metadata:{id,purpose:{operation:'core.uploadAttachment',params:{},query:{uploadId:id}},name:'large.bin',mime:'application/octet-stream',size:bytes.length,sha256:await digest(bytes)}});
    await writeRemoteUpload(new File([bytes],'large.bin'),0,{rangeBytes:1048576,window:2,signal:peer.signal,check(){},onConfirmed:(n:number)=>confirmed.push(n),write:async(offset:number,part:Uint8Array,signal:AbortSignal)=>{const result=await peer.writeStream(id,offset/65536,part,await digest(part),signal);if(result.status!==200)throw Error('Upload rejected');return result.body.confirmedBytes;}});
    const complete=await peer.transfer({kind:'upload-complete',id});return {capabilities:peer.capabilities,confirmed,complete};
   }finally{peer.close();}
  }).catch(error=>{throw Error(`${error.message}\nFile socket diagnostics: ${JSON.stringify({protocols,urls,socketEvents})}`);});
  expect(result.capabilities).toMatchObject({uploadRanges:true,uploadWindow:2});expect(result.confirmed).toEqual([1048576,2097152,bytes.length]);expect(result.complete).toMatchObject({status:201,body:{saved:true}});
  expect(createHash('sha256').update(saved!).digest('hex')).toBe(createHash('sha256').update(bytes).digest('hex'));expect(protocols).toEqual([SESSION_FILE_BINARY_PROTOCOL]);expect(urls).toEqual(['/events']);
 }finally{await browser.close();for(const socket of sockets.clients)socket.terminate();await new Promise<void>(resolve=>sockets.close(()=>resolve()));await vite.close();transfers.close();await rm(root,{recursive:true,force:true});}
},30000);
