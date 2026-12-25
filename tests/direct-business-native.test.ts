import {randomUUID,createHash} from 'node:crypto';
import {it,expect} from 'vitest';
import * as native from 'node-datachannel';
import {DirectWorkerPort} from '../src/server/direct-worker-port.js';
import {BUSINESS_VERSION,BUSINESS_CHANNELS,encodeBusinessControl} from '../src/shared/direct-business-protocol.js';
import {splitBinary,BinaryAssembler} from '../src/shared/direct-binary-frames.js';
import {DirectBufferBudget} from '../src/shared/direct-frames.js';
import type {DirectCandidate,DirectStateDetails} from '../src/shared/direct-protocol.js';
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function until(test:()=>boolean){const end=Date.now()+8000;while(!test()){if(Date.now()>end)throw Error('native fixture timeout');await sleep(10);}}
it.each(['extra-channel','invalid-frame'] as const)('isolated node-datachannel worker negotiates v2, returns binary SHA-256 and rejects %s',async failure=>{
 const id=randomUUID(),epoch=randomUUID(),states:DirectStateDetails[]=[],received:Uint8Array[]=[];let closed=false,pongs=0;
 const port=new DirectWorkerPort({onFrame:()=>{throw Error('mixed v1');},onBusinessFrame:(id,channel,frame)=>{void port.sendBusiness(id,channel,frame).catch(()=>{});},onState:(_id,state,details)=>{if(details)states.push(details);if(state==='closed')closed=true;},onExit:()=>{}});
 const pc=new native.PeerConnection('v2-synthetic',{iceServers:[],maxMessageSize:4096,disableAutoNegotiation:true});
 const channels=Object.fromEntries(Object.entries(BUSINESS_CHANNELS).map(([name,c])=>[name,pc.createDataChannel(c.label,{id:c.id,negotiated:true,unordered:false,protocol:BUSINESS_VERSION})]));
 const candidates:DirectCandidate[]=[];pc.onLocalCandidate((candidate,sdpMid)=>candidates.push({candidate:candidate.replace(/^a=/,''),sdpMid}));const offer=new Promise<string>(r=>pc.onLocalDescription(r));
 channels.control.onMessage(()=>pongs++);const assembly=new BinaryAssembler(new DirectBufferBudget(),2,65536);channels.bulk.onMessage(frame=>{const value=assembly.accept(new Uint8Array(frame as Buffer),4096);if(value)received.push(value.bytes);});
 try{pc.setLocalDescription('offer');const answer=await port.open({peerId:id,offer:await offer,stunServers:[],version:BUSINESS_VERSION,maxFrameBytes:4096});pc.setRemoteDescription(answer.answer,'answer');
 const end=Date.now()+8000;while(!Object.values(channels).every(c=>c.isOpen())||!states.some(s=>s.controlOpen&&s.interactionOpen&&s.bulkOpen)){if(Date.now()>end)throw Error('three v2 channels not open');const signal=await port.signal(id,candidates.splice(0));for(const c of signal.candidates)pc.addRemoteCandidate(c.candidate,c.sdpMid);await sleep(20);}
 const bytes=Uint8Array.from({length:65536},(_,i)=>i%251);for(const frame of splitBinary('stream',1,bytes,4096))channels.bulk.sendMessageBinary(Buffer.from(frame));channels.control.sendMessage(encodeBusinessControl({type:'ping',version:BUSINESS_VERSION,peerEpoch:epoch,nonce:randomUUID()}));
 await until(()=>received.length===1&&pongs===1);expect(createHash('sha256').update(received[0]).digest('hex')).toBe(createHash('sha256').update(bytes).digest('hex'));expect(states.some(s=>s.localCandidateType==='host'&&s.remoteCandidateType==='host')).toBe(true);
 if(failure==='extra-channel')pc.createDataChannel('unexpected',{protocol:BUSINESS_VERSION});else channels.interaction.sendMessage('{invalid');await until(()=>closed);
 }finally{pc.close();await port.close();native.cleanup();}
},15000);

import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {DirectManager} from '../src/server/direct-manager.js';
it('ordinary Chrome v2 exchanges JSON and binary while HTTPS business/control is unavailable',async()=>{
 const principal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.invalid',preview:false};const paths:string[]=[];let revoked=false,writes=0;const data=Uint8Array.from({length:65536},(_,i)=>i%241),hash=createHash('sha256').update(data).digest('hex');const transferId=randomUUID();
 const transfers={createUpload:async()=>({id:transferId,state:'uploading' as const,confirmedBytes:0}),writeChunk:async(_c:unknown,id:string,index:number,bytes:Uint8Array,sha:string)=>{expect(index).toBe(0);expect(createHash('sha256').update(bytes).digest('hex')).toBe(hash);expect(sha).toBe(hash);writes++;return {id,state:'uploading' as const,confirmedBytes:65536};},status:async()=>({id:transferId,state:'uploading' as const,confirmedBytes:65536}),completeUpload:async()=>({status:200,body:{saved:true}}),openDownload:async()=>({id:transferId,name:'synthetic.bin',mime:'application/octet-stream',size:65536,version:'1',sha256:hash,blockBytes:65536 as const}),readDownload:async()=>({index:0,offset:0,bytes:data,sha256:hash}),release:async()=>{},prune:async()=>{}};
 const manager=new DirectManager({config:{enabled:true,stunServers:[]},authorize:()=>revoked?null:{csrfToken:'synthetic'},execute:async()=>({status:200,body:{}}),business:{execute:async()=>({kind:'json',status:200,body:{text:'中文🙂'.repeat(10000)},httpHeaders:{'Set-Cookie':'private'}}),transfers,logout:()=>revoked=true}});
 const vite=await createServer({server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'silent'});await vite.listen();const browser=await chromium.launch({channel:'chrome',headless:true});
 try{const page=await browser.newPage();const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as {port:number}).port}/tests/fixtures/direct.html`);
 await page.exposeFunction('businessSignal',async(path:string,method:string,body:any)=>{paths.push(path);if(path.endsWith('/capabilities'))return manager.capabilities();if(path==='/api/direct/peers')return manager.create(principal,body.offer,{version:body.version,maxFrameBytes:body.maxFrameBytes});const id=path.split('/')[4];if(path.endsWith('/signal'))return manager.signal(principal,id,body);if(method==='DELETE'){manager.remove(principal,id);return;}throw Error('HTTPS unavailable');});
 await page.exposeFunction('emitBusinessEvent',()=>manager.broadcast({type:'state.changed'}));
 const result=await page.evaluate(async({transferId,hash})=>{const {NativeDirectBusinessPeer}=await(new Function('return import("/src/client/direct-business-peer.ts")'))();let failure='';const events:unknown[]=[];const peer=new NativeDirectBusinessPeer({signal:(...args:any[])=>(window as any).businessSignal(...args),onFailure:(e:Error)=>failure=e.message,onEvent:(event:unknown)=>events.push(event)});try{await peer.start();await(window as any).emitBusinessEvent();const read=await peer.requestRemote({operation:'core.bootstrap',params:{},query:{}});const lease=await peer.renewLease();const access=await peer.refreshAccess();await peer.transfer({kind:'upload-create',metadata:{id:transferId,purpose:{operation:'core.uploadAttachment',params:{},query:{name:'synthetic.bin',mime:'application/octet-stream',uploadId:transferId}},name:'synthetic.bin',mime:'application/octet-stream',size:65536,sha256:hash}});const bytes=Uint8Array.from({length:65536},(_,i)=>i%241);const progress=await peer.writeStream(transferId,0,bytes,hash);await peer.transfer({kind:'upload-complete',id:transferId});await peer.transfer({kind:'download-open',call:{operation:'core.attachment',params:{id:transferId},query:{}}});const downloaded=await peer.readStream(transferId,0);const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',downloaded.bytes))).map(b=>b.toString(16).padStart(2,'0')).join('');const stats=peer.stats;await peer.logout();return {read,lease,access,progress,digest,stats,failure,events};}finally{peer.close();}},{transferId,hash});
 expect((result.read.body as any).text.length).toBe(40000);expect(result.access).toMatchObject({paired:true});expect(result.progress.body).toMatchObject({confirmedBytes:65536});expect(result.digest).toBe(hash);expect(writes).toBe(1);expect(result.failure).toBe('');expect(result.events).toContainEqual({type:'state.changed'});expect(result.stats.localCandidateType).not.toBe('relay');expect(result.stats.remoteCandidateType).not.toBe('relay');expect(errors).toEqual([]);expect(paths.some(p=>p.endsWith('/renew')||p.includes('/mobile/'))).toBe(false);
 }finally{await browser.close();await vite.close();await manager.close();}
},20000);

import {fork} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createServer as createHttpServer} from 'node:http';
it('a real native loading failure leaves the parent HTTP server responsive',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'business-native-failure-')),loader=join(dir,'deny.mjs');writeFileSync(loader,"import {registerHooks} from 'node:module';registerHooks({resolve(name,context,next){if(name==='node-datachannel')throw Error('synthetic missing native');return next(name,context);}});");
 const server=createHttpServer((_req,res)=>res.end('synthetic-http-alive'));await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 try{const child=fork(new URL('../src/server/direct-worker.ts',import.meta.url),['--direct-worker'],{execArgv:['--import','tsx','--import',pathToFileURL(loader).href],env:{PATH:'/usr/bin:/bin',LANG:'C'},stdio:['ignore','ignore','ignore','ipc'],serialization:'advanced'});const code=await new Promise<number|null>((resolve,reject)=>{const timer=setTimeout(()=>{child.kill('SIGKILL');reject(Error('fixture failed to exit'));},3000);child.on('exit',code=>{clearTimeout(timer);resolve(code);});child.on('error',reject);});expect(code).toBe(1);expect(await(await fetch(`http://127.0.0.1:${(server.address() as {port:number}).port}/health`)).text()).toBe('synthetic-http-alive');}
 finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));rmSync(dir,{recursive:true,force:true});}
},5000);
