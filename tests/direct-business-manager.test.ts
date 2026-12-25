import {encodeOwnedBrowserPacket,decodeOwnedBrowserPacket} from '../src/shared/direct-browser-stream';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DirectTransfers} from '../src/server/direct-transfers.js';
import {it,expect,afterEach,vi} from 'vitest';
import {DirectManager,type DirectPrincipal} from '../src/server/direct-manager.js';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher.js';
import {BUSINESS_VERSION,encodeBusinessControl} from '../src/shared/direct-business-protocol.js';
import {splitBinary,BinaryAssembler} from '../src/shared/direct-binary-frames.js';
import {DirectBufferBudget} from '../src/shared/direct-frames.js';
import type {BrowserStreamWire} from '../src/server/browser/stream/session.js';
import type {DirectWorkerCallbacks,DirectWorkerTransport} from '../src/server/direct-worker-port.js';
const managers:DirectManager[]=[];afterEach(async()=>{await Promise.all(managers.splice(0).map(m=>m.close()));});
function fixture(overrides:Partial<import('../src/server/direct-business-manager.js').DirectBusinessOptions>={},sendHook?:(channel:string,frame:string|Uint8Array)=>Promise<void>){
 let now=1000,revoked=false,calls=0;const principal:DirectPrincipal={computerId:randomUUID(),sessionId:randomUUID(),origin:'https://fixture.invalid',preview:false};
 const identities=new Set([JSON.stringify(principal)]);
 const sent:{id:string;channel:string;frame:string|Uint8Array}[]=[],closed:string[]=[];let callbacks!:DirectWorkerCallbacks;
 const worker={open:async()=>({answer:'synthetic'}),signal:async()=>({candidates:[],complete:true}),send:async()=>{},sendBusiness:async(id:string,channel:string,frame:string|Uint8Array)=>{sent.push({id,channel,frame});await sendHook?.(channel,frame);},closePeer:(id:string)=>closed.push(id),close:async()=>{}};
 const manager=new DirectManager({config:{enabled:true,stunServers:[]},now:()=>now,authorize:p=>!revoked&&identities.has(JSON.stringify(p))?{csrfToken:'synthetic'}:null,execute:async()=>({status:200,body:{}}),business:{execute:createRemoteDispatcher({'core.bootstrap':async(_call,context)=>{context.assertAuthorized();calls++;return {kind:'json',status:200,body:{ok:true},httpHeaders:{'Set-Cookie':'never-on-wire'}};}}),logout:()=>{revoked=true;},...overrides},workerFactory:c=>{callbacks=c;return worker;}});managers.push(manager);
 const control=(p:any,value:any)=>manager.onBusinessFrame(p.peerId,'control',encodeBusinessControl({version:BUSINESS_VERSION,peerEpoch:p.peerEpoch,...value}));
 const connect=async(identity=principal,nativeNetwork=false,downloadRanges=false,uploadRanges=false)=>{const p=await manager.create(identity,{type:'offer',sdp:'synthetic'},{version:BUSINESS_VERSION,maxFrameBytes:16384});callbacks.onState(p.peerId,'connected',{localCandidateType:'host',remoteCandidateType:'host',controlOpen:true,interactionOpen:true,bulkOpen:true});await control(p,{type:'authorize',grant:p.grant,maxFrameBytes:16384,...(nativeNetwork?{nativeNetwork:true}:{}),...(downloadRanges?{downloadRanges:true}:{}),...(uploadRanges?{uploadRanges:true}:{})});return p;};
 let sequence=1;const command=async(p:any,command:any,callId=randomUUID())=>{const payload={version:BUSINESS_VERSION,peerEpoch:p.peerEpoch,callId,command};for(const frame of splitBinary('json',sequence++,new TextEncoder().encode(JSON.stringify(payload))))await manager.onBusinessFrame(p.peerId,'interaction',frame);};const request=async(p:any,call:any={operation:'core.bootstrap',params:{},query:{}})=>{const payload={version:BUSINESS_VERSION,peerEpoch:p.peerEpoch,callId:randomUUID(),command:{kind:'call',call}};for(const frame of splitBinary('json',sequence++,new TextEncoder().encode(JSON.stringify(payload))))await manager.onBusinessFrame(p.peerId,'interaction',frame);};
 return {allow:(p:DirectPrincipal)=>identities.add(JSON.stringify(p)),manager,principal,sent,closed,control,connect,request,command,calls:()=>calls,setTime:(value:number)=>now=value,revoke:()=>revoked=true};
}
it('authorizes v2, dispatches via shared handlers and strips server-only response headers',async()=>{const f=fixture(),p=await f.connect();await f.request(p);expect(f.calls()).toBe(1);const assembly=new BinaryAssembler(new DirectBufferBudget());let body:any;for(const item of f.sent.filter(s=>s.channel==='interaction')){const result=assembly.accept(item.frame as Uint8Array);if(result)body=JSON.parse(new TextDecoder().decode(result.bytes));}expect(body).toMatchObject({status:200,body:{ok:true}});expect(body.httpHeaders).toBeUndefined();expect(JSON.stringify(body)).not.toContain('never-on-wire');});
it('renews a 300000 ms lease at 120000 ms entirely in band and fails closed after expiry',async()=>{const f=fixture(),p=await f.connect();f.setTime(121000);await f.control(p,{type:'renew',id:randomUUID()});const response=f.sent.filter(s=>s.channel==='control').map(s=>JSON.parse(s.frame as string)).find(s=>s.type==='renewed');expect(response.leaseExpiresAt).toBe(421000);f.setTime(301001);await f.request(p);expect(f.calls()).toBe(1);f.setTime(421000);await f.request(p);expect(f.calls()).toBe(1);expect(f.closed).toContain(p.peerId);});
it('never dispatches cross-peer epochs, client authority, revoked sessions or disabled preview identities',async()=>{for(const failure of ['epoch','authority','revoke'] as const){const f=fixture(),p=await f.connect();if(failure==='epoch')p.peerEpoch=randomUUID();if(failure==='revoke')f.revoke();await f.request(p,{operation:'core.bootstrap',params:{},query:{},...(failure==='authority'?{principal:f.principal}:{})});expect(f.calls()).toBe(0);expect(f.closed).toContain(p.peerId);}const f=fixture();for(const field of ['computerId','sessionId','preview'] as const)await expect(f.manager.create({...f.principal,[field]:field==='preview'?true:randomUUID()},{type:'offer',sdp:'synthetic'},{version:BUSINESS_VERSION,maxFrameBytes:16384})).rejects.toThrow();});
it('aggregates paired browser admissions across v1 and v2 and does not advertise absent files',async()=>{const f=fixture();await f.manager.create(f.principal,{type:'offer',sdp:'synthetic'});await f.connect();await expect(f.connect()).rejects.toMatchObject({status:429});expect(f.manager.capabilities().business).toMatchObject({version:BUSINESS_VERSION,files:false,json:true});});
it('acknowledges logout then closes on client acknowledgement without accepting more business',async()=>{const f=fixture(),p=await f.connect(),id=randomUUID();await f.control(p,{type:'logout',id});expect(f.sent.some(s=>typeof s.frame==='string'&&JSON.parse(s.frame).type==='logged-out')).toBe(true);await f.control(p,{type:'logout-ack',id});expect(f.closed).toContain(p.peerId);await f.request(p);expect(f.calls()).toBe(0);});
const turn=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
it('reclaims abandoned download slots after repeated peer disconnects',async()=>{
 const root=await mkdtemp(join(tmpdir(),'range-disconnect-')),bytes=Buffer.alloc(31,41);
 const transfers=new DirectTransfers({dataDir:root,resolveFile:async()=>({bytes,size:bytes.length,name:'small.bin',mime:'application/octet-stream'}),finalize:async()=>({status:200,body:{}}),lookupReceipt:async()=>undefined});
 const cleanup=vi.spyOn(transfers,'abandonDownload'),opened=vi.spyOn(transfers,'openDownload'),f=fixture({transfers});
 try{for(let i=0;i<4;i++){
  const p=await f.connect(f.principal,false,true);await f.command(p,{kind:'download-open',call:{operation:'core.attachment',params:{id:randomUUID()},query:{}}});await expect(opened.mock.results.at(-1)!.value).resolves.toHaveProperty('id');
  f.manager.remove(f.principal,p.peerId);expect(cleanup).toHaveBeenCalledTimes(i+1);await cleanup.mock.results.at(-1)!.value;
 }}finally{await f.manager.close();transfers.close();await rm(root,{recursive:true,force:true});}
});
it('negotiates range downloads without adding unknown capabilities to legacy authorization',async()=>{
 const root=await mkdtemp(join(tmpdir(),'range-wire-')),bytes=Buffer.alloc(1048576,41);
 const transfers=new DirectTransfers({dataDir:root,resolveFile:async()=>({bytes,size:bytes.length,name:'range.bin',mime:'application/octet-stream'}),finalize:async()=>({status:200,body:{}}),lookupReceipt:async()=>undefined});
 try{
  const f=fixture({transfers});expect(f.manager.capabilities().downloadRanges).toBe(true);
  const old=await f.connect();const authorization=f.sent.filter(s=>s.id===old.peerId&&typeof s.frame==='string').map(s=>JSON.parse(s.frame as string)).find(s=>s.type==='authorized');expect(authorization.capabilities).not.toHaveProperty('downloadRanges');
  const p=await f.connect(f.principal,false,true);const json=()=>{const a=new BinaryAssembler(new DirectBufferBudget());return f.sent.filter(s=>s.id===p.peerId&&s.channel==='interaction').flatMap(s=>{const r=a.accept(s.frame as Uint8Array);return r?[JSON.parse(new TextDecoder().decode(r.bytes))]:[];});};
  await f.command(p,{kind:'download-open',call:{operation:'core.attachment',params:{id:randomUUID()},query:{}}});const id=json().at(-1).body.id;
  const reading=f.command(p,{kind:'download-read-range',id,index:0});await expect.poll(()=>f.sent.filter(s=>s.id===p.peerId&&typeof s.frame==='string').map(s=>JSON.parse(s.frame as string)).find(s=>s.type==='stream-open')).toBeTruthy();
  const open=f.sent.filter(s=>s.id===p.peerId&&typeof s.frame==='string').map(s=>JSON.parse(s.frame as string)).find(s=>s.type==='stream-open');expect(open.size).toBe(1048576);
  const assembly=new BinaryAssembler(new DirectBufferBudget(),2,1048576);let cursor=0,received=0,result:Uint8Array|undefined;
  for(let offset=0;offset<1048576;offset=received){await f.control(p,{type:'credit',streamId:open.streamId,offset,bytes:262144});await expect.poll(()=>f.sent.filter(s=>s.id===p.peerId&&s.channel==='bulk').reduce((n,s)=>n+(s.frame as Uint8Array).length-24,0)).toBeGreaterThan(offset);
   await turn();const frames=f.sent.filter(s=>s.id===p.peerId&&s.channel==='bulk');for(;cursor<frames.length;cursor++){const frame=frames[cursor].frame as Uint8Array;received+=frame.length-24;result=assembly.accept(frame)?.bytes??result;}
  }
  await reading;expect(Buffer.compare(result!,bytes)).toBe(0);expect(f.closed).toEqual([]);await f.command(p,{kind:'transfer-release',id});
 }finally{transfers.close();await rm(root,{recursive:true,force:true});}
});
it('runs at most eight short handlers and waits a ninth until the prior response retires',async()=>{let starts=0;const release:(()=>void)[]=[];const f=fixture({execute:async()=>{starts++;await new Promise<void>(r=>release.push(r));return {kind:'json',status:200,body:{}};}}),p=await f.connect();const pending=Array.from({length:8},()=>f.request(p));await turn();expect(starts).toBe(8);const ninth=f.request(p);await turn();expect(starts).toBe(8);expect(f.closed).toEqual([]);release.shift()!();await turn();expect(starts).toBe(9);for(const r of release)r();await Promise.all([...pending,ninth]);});
it('serializes mutations to the same actual session across peers while another session progresses',async()=>{const active:string[]=[],release:(()=>void)[]=[];const f=fixture({execute:async call=>{active.push(call.params.id);await new Promise<void>(r=>release.push(r));return {kind:'json',status:202,body:{}};}}),a=await f.connect(),b=await f.connect(),target=randomUUID(),other=randomUUID();const call=(id:string)=>({operation:'codex.send',params:{id},query:{},body:{requestId:randomUUID(),text:'synthetic'}});const one=f.request(a,call(target));await turn();const two=f.request(b,call(target));const three=f.request(a,call(other));await turn();expect(active).toEqual([target,other]);release.shift()!();await turn();expect(active).toEqual([target,other,target]);for(const r of release)r();await Promise.all([one,two,three]);});
it('cancels one pending read without tearing down unrelated interactive work',async()=>{let finish!:()=>void;const f=fixture({execute:async call=>{if(call.operation==='core.system')await new Promise<void>(r=>finish=r);return {kind:'json',status:200,body:{ok:true}};}}),p=await f.connect(),id=randomUUID();const waiting=f.command(p,{kind:'call',call:{operation:'core.system',params:{},query:{}}},id);await turn();await f.control(p,{type:'cancel',callId:id});finish();await waiting;expect(f.closed).toEqual([]);await f.request(p);expect(f.closed).toEqual([]);});
it('admits more downloads while keeping ping and JSON responsive during bulk backpressure',async()=>{
 const ids=[randomUUID(),randomUUID()],bulkRelease:(()=>void)[]=[];let created=0;const block=new Uint8Array(65536),hash='a'.repeat(64);
 const service:import('../src/server/direct-business-manager.js').DirectTransferService={createUpload:async()=>{throw Error('unused');},writeChunk:async()=>{throw Error('unused');},status:async()=>{throw Error('unused');},completeUpload:async()=>{throw Error('unused');},openDownload:async(_context,_call,id)=>{created++;return {id:ids[created-1]??id!,name:'synthetic.bin',mime:'application/octet-stream',size:65536,version:'v1',sha256:hash,blockBytes:65536};},readDownload:async()=>({index:0,offset:0,bytes:block,sha256:hash}),release:async()=>{},prune:async()=>{}};
 const f=fixture({transfers:service},async(channel)=>{if(channel==='bulk')await new Promise<void>(r=>bulkRelease.push(r));}),p=await f.connect();for(const id of ids)await f.command(p,{kind:'download-open',call:{operation:'core.attachment',params:{id},query:{}}});const reads=ids.map(id=>f.command(p,{kind:'download-read',id,index:0}));await turn();const opens=f.sent.filter(s=>s.channel==='control').map(s=>JSON.parse(s.frame as string)).filter(s=>s.type==='stream-open');expect(opens).toHaveLength(2);for(const open of opens)await f.control(p,{type:'credit',streamId:open.streamId,offset:0,bytes:262144});await turn();expect(bulkRelease).toHaveLength(2);const before=f.sent.length;await f.control(p,{type:'ping',nonce:randomUUID()});await f.request(p);expect(f.sent.slice(before).some(s=>s.channel==='interaction')).toBe(true);expect(f.sent.slice(before).some(s=>s.channel==='control'&&JSON.parse(s.frame as string).type==='pong')).toBe(true);
 for(const open of opens)await f.control(p,{type:'cancel',callId:open.callId,downloadStreamId:open.streamId});for(const release of bulkRelease)release();await Promise.all(reads);expect(f.closed).toEqual([]);
 await f.command(p,{kind:'download-open',call:{operation:'core.attachment',params:{id:randomUUID()},query:{}}});expect(created).toBe(3);
});
it('enforces eight total host peers across simultaneous v1 and v2 paired browsers',async()=>{const f=fixture();for(let i=0;i<4;i++){const principal={...f.principal,sessionId:randomUUID()};f.allow(principal);await f.manager.create(principal,{type:'offer',sdp:'synthetic'});await f.connect(principal);}await expect(f.connect()).rejects.toMatchObject({status:429});});
it('allows independent browser jobs to progress while serializing commands for one job',async()=>{const starts:string[]=[],release:(()=>void)[]=[];const f=fixture({execute:async call=>{starts.push(call.params.id);await new Promise<void>(r=>release.push(r));return {kind:'json',status:200,body:{}};}}),p=await f.connect(),a=randomUUID(),b=randomUUID();const call=(id:string)=>({operation:'browser.postBrowserJobsByIdStop',params:{id},query:{},body:{expectedTurnId:'synthetic'}});const first=f.request(p,call(a)),second=f.request(p,call(a)),third=f.request(p,call(b));await turn();expect(starts).toEqual([a,b]);release.shift()!();await turn();for(const r of release)r();await Promise.all([first,second,third]);});
it('charges queued JSON responses before a slow interaction channel can retain them',async()=>{let unblock!:()=>void;let held=false;const f=fixture({execute:async()=>({kind:'json',status:200,body:{text:'x'.repeat(7*1024*1024)}})},async channel=>{if(channel==='interaction'&&!held){held=true;await new Promise<void>(r=>unblock=r);}}),p=await f.connect();const first=f.request(p),second=f.request(p);await turn();try{expect(f.closed).toContain(p.peerId);}finally{unblock?.();await Promise.all([first,second]);}});
it('revokes sibling peers immediately but preserves only the logout acknowledgment grace',async()=>{const f=fixture(),a=await f.connect(),b=await f.connect(),id=randomUUID();await f.control(a,{type:'logout',id});f.manager.closeInvalid();expect(f.closed).toEqual([b.peerId]);await f.control(a,{type:'logout-ack',id});expect(f.closed).toContain(a.peerId);});
function uploadService(writeChunk:import('../src/server/direct-business-manager.js').DirectTransferService['writeChunk']):import('../src/server/direct-business-manager.js').DirectTransferService {
 return {writeChunk,status:async(_c,id)=>({id,state:'uploading',confirmedBytes:0}),createUpload:async()=>{throw Error('unused');},completeUpload:async()=>{throw Error('unused');},openDownload:async()=>{throw Error('unused');},readDownload:async()=>{throw Error('unused');},release:async()=>{},prune:async()=>{}};
}
it('drains cancelled uploads overtaken by control while unrelated JSON survives',async()=>{
 let writes=0;const f=fixture({transfers:uploadService(async(_c,id)=>{writes++;return {id,state:'uploading',confirmedBytes:20000};})}),p=await f.connect(),id=randomUUID(),callId=randomUUID();
 await f.command(p,{kind:'upload-status',id});await f.control(p,{type:'stream-open',streamId:20,callId,id,index:0,size:20000,sha256:'a'.repeat(64)});
 const frames=[...splitBinary('stream',20,new Uint8Array(20000))];await f.manager.onBusinessFrame(p.peerId,'bulk',frames[0]);
 await f.control(p,{type:'cancel',callId,uploadStreamId:20});await f.manager.onBusinessFrame(p.peerId,'bulk',frames[1]);await f.request(p);
 expect(f.closed).toEqual([]);expect(f.calls()).toBe(1);expect(writes).toBe(0);
 // An unrelated late frame is still a protocol violation.
 await f.manager.onBusinessFrame(p.peerId,'bulk',[...splitBinary('stream',21,new Uint8Array(1))][0]);expect(f.closed).toContain(p.peerId);
});
it('holds two cancelled writes in admission until actual service work settles',async()=>{
 const releases:(()=>void)[]=[],writes:number[]=[];const f=fixture({transfers:uploadService(async(_c,id,index)=>{writes.push(index);await new Promise<void>(r=>releases.push(r));return {id,state:'uploading',confirmedBytes:1};})}),p=await f.connect(),id=randomUUID();await f.command(p,{kind:'upload-status',id});
 const begin=async(index:number)=>{const callId=randomUUID();await f.control(p,{type:'stream-open',streamId:10+index,callId,id,index,size:1,sha256:'a'.repeat(64)});return callId;};
 const pending:Promise<void>[]=[];for(let i=0;i<2;i++){const callId=await begin(i);pending.push(f.manager.onBusinessFrame(p.peerId,'bulk',[...splitBinary('stream',10+i,new Uint8Array(1))][0]));await turn();await f.control(p,{type:'cancel',callId,uploadStreamId:10+i});}
 const state=(f.manager as any).business.peers.get(p.peerId);expect(state.uploads.size).toBe(2);expect(state.host.budget.bufferedBytes).toBe(2);
 try{await begin(2);expect(writes).toEqual([0,1]);expect(f.closed).toEqual([]);const assembly=new BinaryAssembler(new DirectBufferBudget());const replies:any[]=[];for(const s of f.sent.filter(s=>s.channel==='interaction')){const value=assembly.accept(s.frame as Uint8Array);if(value)replies.push(JSON.parse(new TextDecoder().decode(value.bytes)));}expect(replies.some(r=>r.status===429)).toBe(true);}
 finally{for(const r of releases)r();await Promise.all(pending);}
 expect(state.uploads.size).toBe(0);expect(state.host.budget.bufferedBytes).toBe(0);await begin(3);const third=f.manager.onBusinessFrame(p.peerId,'bulk',[...splitBinary('stream',13,new Uint8Array(1))][0]);await turn();expect(writes).toEqual([0,1,3]);releases[2]();await third;expect(f.closed).toEqual([]);
});
it('broadens both session and document scopes coalesced behind a stalled response',async()=>{
 let release!:()=>void,held=false;const f=fixture({},async channel=>{if(channel==='interaction'&&!held){held=true;await new Promise<void>(r=>release=r);}}),p=await f.connect(),waiting=f.request(p);await turn();
 for(const threadId of [randomUUID(),randomUUID()]){f.manager.broadcast({type:'session.changed',app:'codex',threadId});f.manager.broadcast({type:'documents.changed',threadId});}
 release();await waiting;await turn();const assembly=new BinaryAssembler(new DirectBufferBudget()),events:any[]=[];for(const s of f.sent.filter(s=>s.channel==='interaction')){const value=assembly.accept(s.frame as Uint8Array);if(value){const message=JSON.parse(new TextDecoder().decode(value.bytes));if(message.type==='event')events.push(message.event);}}
 expect(events).toEqual([{type:'session.changed',app:'codex'},{type:'documents.changed'}]);
});
it('releases partial JSON reservation on cancel and drains the queued remainder before another call',async()=>{
 const f=fixture(),p=await f.connect(),callId=randomUUID();const payload={version:BUSINESS_VERSION,peerEpoch:p.peerEpoch,callId,command:{kind:'call',call:{operation:'codex.send',params:{id:randomUUID()},query:{},body:{requestId:randomUUID(),text:'x'.repeat(20000)}}}};
 const bytes=new TextEncoder().encode(JSON.stringify(payload)),frames=[...splitBinary('json',40,bytes)],state=(f.manager as any).business.peers.get(p.peerId);await f.manager.onBusinessFrame(p.peerId,'interaction',frames[0]);expect(state.host.budget.bufferedBytes).toBe(bytes.length);
 await f.control(p,{type:'cancel',callId,requestStreamId:40});expect(state.incoming.size).toBe(0);expect(state.host.budget.bufferedBytes).toBe(0);await f.manager.onBusinessFrame(p.peerId,'interaction',frames[1]);
 const next={version:BUSINESS_VERSION,peerEpoch:p.peerEpoch,callId:randomUUID(),command:{kind:'call',call:{operation:'core.bootstrap',params:{},query:{}}}};for(const frame of splitBinary('json',41,new TextEncoder().encode(JSON.stringify(next))))await f.manager.onBusinessFrame(p.peerId,'interaction',frame);expect(f.calls()).toBe(1);expect(f.closed).toEqual([]);
});
it('does not cancel an upload when an opposite-direction download has the same numeric ID',async()=>{
 let writes=0;const f=fixture({transfers:uploadService(async(_c,id)=>{writes++;return {id,state:'uploading',confirmedBytes:1};})}),p=await f.connect(),id=randomUUID(),callId=randomUUID();await f.command(p,{kind:'upload-status',id});await f.control(p,{type:'stream-open',streamId:10,callId,id,index:0,size:1,sha256:'a'.repeat(64)});
 await f.control(p,{type:'cancel',callId:randomUUID(),downloadStreamId:10});await f.manager.onBusinessFrame(p.peerId,'bulk',[...splitBinary('stream',10,new Uint8Array(1))][0]);expect(writes).toBe(1);expect(f.closed).toEqual([]);
});
it('drains an upload cancelled before the first frame without reserving its declared payload',async()=>{
 const f=fixture({transfers:uploadService(async()=>{throw Error('cancelled-write');})}),p=await f.connect(),id=randomUUID(),callId=randomUUID();await f.command(p,{kind:'upload-status',id});await f.control(p,{type:'stream-open',streamId:10,callId,id,index:0,size:20000,sha256:'a'.repeat(64)});await f.control(p,{type:'cancel',callId,uploadStreamId:10});const state=(f.manager as any).business.peers.get(p.peerId);
 for(const frame of splitBinary('stream',10,new Uint8Array(20000))){await f.manager.onBusinessFrame(p.peerId,'bulk',frame);expect(state.host.budget.bufferedBytes).toBe(0);}await f.request(p);expect(f.calls()).toBe(1);expect(f.closed).toEqual([]);
});
it('finishes an already-started JSON response after abort so the client discards it and releases reassembly',async()=>{
 const {NativeDirectBusinessPeer}=await import('../src/client/direct-business-peer');const failures:Error[]=[];const peer=new NativeDirectBusinessPeer({signal:async()=>{},onFailure:e=>failures.push(e),onEvent:()=>{}}),client=peer as any;
 let release!:()=>void,held=false,delivery=Promise.resolve();const f=fixture({execute:async()=>({kind:'json',status:200,body:{text:'x'.repeat(20000)}})},async(channel,frame)=>{if(channel==='interaction'){client.onInteraction(frame);if(!held){held=true;await new Promise<void>(r=>release=r);}}}),p=await f.connect();client.authorized=client.ready=true;client.epoch=p.peerEpoch;
 client.queues.set('control',{enqueue:async(frame:string)=>{await f.manager.onBusinessFrame(p.peerId,'control',frame);},close:()=>{}});client.queues.set('interaction',{enqueue:async(frame:Uint8Array)=>{delivery=f.manager.onBusinessFrame(p.peerId,'interaction',frame);},close:()=>{}});
 try{const abort=new AbortController(),result=peer.requestRemote({operation:'core.bootstrap',params:{},query:{}},abort.signal);void result.catch(()=>{});await turn();expect(client.incoming.size).toBe(1);expect(client.budget.bufferedBytes).toBeGreaterThan(20000);abort.abort();await expect(result).rejects.toMatchObject({name:'AbortError'});release();await delivery;await turn();expect(client.incoming.size).toBe(0);expect(client.budget.bufferedBytes).toBe(0);expect(client.pending.size).toBe(0);expect(f.closed).toEqual([]);expect(failures).toEqual([]);await expect(peer.requestRemote({operation:'core.bootstrap',params:{},query:{}})).resolves.toMatchObject({status:200});}
 finally{release?.();await delivery;peer.close();}
});
it('honors abort before the first queued response frame and does not drain after revocation',async()=>{
 for(const revoke of [false,true]){let release!:()=>void,held=false;const f=fixture({execute:async()=>({kind:'json',status:200,body:{text:'x'.repeat(20000)}})},async channel=>{if(channel==='interaction'&&!held){held=true;await new Promise<void>(r=>release=r);}}),p=await f.connect(),firstId=randomUUID(),secondId=randomUUID();const command={kind:'call',call:{operation:'core.bootstrap',params:{},query:{}}};const first=f.command(p,command,firstId);await turn();const second=f.command(p,command,secondId);await turn();
 await f.control(p,{type:'cancel',callId:secondId});if(revoke){await f.control(p,{type:'cancel',callId:firstId});f.revoke();}release();await Promise.all([first,second]);const frames=f.sent.filter(s=>s.channel==='interaction');
 if(revoke){expect(frames).toHaveLength(1);f.manager.closeInvalid();expect(f.closed).toContain(p.peerId);}else{const assembler=new BinaryAssembler(new DirectBufferBudget()),responses:any[]=[];for(const frame of frames){const result=assembler.accept(frame.frame as Uint8Array);if(result)responses.push(JSON.parse(new TextDecoder().decode(result.bytes)));}expect(responses.map(r=>r.callId)).toEqual([firstId]);expect(f.closed).toEqual([]);}
 }
});

it('confirms one actual disk block only after all small transport frames arrive and resumes it on a new peer',async()=>{
 const root=await mkdtemp(join(tmpdir(),'direct-framed-disk-')),transfers=new DirectTransfers({dataDir:root,finalize:async()=>({status:201,body:{}}),lookupReceipt:async()=>undefined,resolveFile:async()=>{throw Error('unused');}});
 const f=fixture({transfers}),p=await f.connect(),id=randomUUID(),bytes=Buffer.alloc(65536,31),sha256=createHash('sha256').update(bytes).digest('hex'),callId=randomUUID();
 const ctx={accessMode:'public' as const,principal:f.principal,csrfToken:'synthetic',signal:new AbortController().signal,assertAuthorized(){}};
 try{
  await f.command(p,{kind:'upload-create',metadata:{id,purpose:{operation:'core.uploadAttachment',params:{},query:{uploadId:randomUUID()}},name:'fixture.bin',mime:'application/octet-stream',size:bytes.length,sha256}});
  await f.control(p,{type:'stream-open',streamId:10,callId,id,index:0,size:65536,sha256});
  const frames=[...splitBinary('stream',10,bytes)];expect(frames.length).toBeGreaterThan(3);
  for(const frame of frames.slice(0,-1)){await f.manager.onBusinessFrame(p.peerId,'bulk',frame);expect((await transfers.status(ctx,id)).confirmedBytes).toBe(0);}
  await f.manager.onBusinessFrame(p.peerId,'bulk',frames.at(-1)!);expect((await transfers.status(ctx,id)).confirmedBytes).toBe(65536);
  f.manager.remove(f.principal,p.peerId);const resumed=await f.connect();await f.command(resumed,{kind:'upload-status',id});expect((await transfers.status(ctx,id)).confirmedBytes).toBe(65536);expect(f.manager.capabilities().business?.files).toBe(true);
 }finally{await f.manager.close();transfers.close();await rm(root,{recursive:true,force:true});}
});
it('sends verification metadata only on interaction and raw frame bytes only to the owning peer on bulk',async()=>{
 const {bindVerificationSession}=await import('../src/server/browser/verification-session');const {encodeVerificationPacket,decodeVerificationPacket}=await import('../src/shared/direct-verification');const {decodeBinaryFrame}=await import('../src/shared/direct-binary-frames');
 const verificationId=randomUUID(),jobId=randomUUID(),owner=randomUUID(),frameId=randomUUID(),jpeg=Buffer.from([255,216,255,217]);
 const service={get:()=>({status:'waiting',verification:{id:verificationId}}),openVerificationStream:async(_a:string,_b:string,publish:any)=>{publish({id:frameId,verificationId,width:480,height:800,image:'data:image/jpeg;base64,'+jpeg.toString('base64')});return {input:async()=>{},refresh:async()=>{},close:async()=>{}};}};
 const f=fixture({verification:(wire,authorized)=>bindVerificationSession(wire,service as any,authorized)}),a=await f.connect(),b=await f.connect();
 for(const frame of splitBinary('verification',500,encodeVerificationPacket(owner,{type:'verification.open',jobId,verificationId})))await f.manager.onBusinessFrame(a.peerId,'interaction',frame);await turn();
 const assembly=new BinaryAssembler(new DirectBufferBudget()),messages:any[]=[];for(const s of f.sent.filter(s=>s.channel==='interaction')){const result=assembly.accept(s.frame as Uint8Array);if(result)messages.push(decodeVerificationPacket(result.bytes));}
 const descriptor=messages.find(m=>m.message.type==='verification.frame-metadata');expect(descriptor?.message.frame.id).toBe(frameId);expect(descriptor?.message.frame.image).toBeUndefined();
 await f.control(a,{type:'credit',streamId:descriptor.message.streamId,offset:0,bytes:262144});await turn();
 const bulk=f.sent.filter(s=>s.channel==='bulk');expect(bulk).toHaveLength(1);expect(bulk[0].id).toBe(a.peerId);expect(decodeBinaryFrame(bulk[0].frame as Uint8Array).bytes).toEqual(new Uint8Array(jpeg));expect(f.sent.filter(s=>s.id===b.peerId&&s.channel!=='control')).toEqual([]);
 // Reliable control can deliver an already-issued replenishment after the last bulk send settled.
 await f.control(a,{type:'credit',streamId:descriptor.message.streamId,offset:1,bytes:262144});expect(f.closed).toEqual([]);
});
it('delivers a JPEG above 1MiB on bulk and coalesces unshown frames under shared file and JSON pressure',async()=>{
 const {bindVerificationSession}=await import('../src/server/browser/verification-session');const {encodeVerificationPacket,decodeVerificationPacket}=await import('../src/shared/direct-verification');const {decodeBinaryFrame}=await import('../src/shared/direct-binary-frames');
 const verificationId=randomUUID(),jobId=randomUUID(),owner=randomUUID();let publish!:(frame:any)=>void;
 const jpeg=await (await import('sharp')).default(Buffer.alloc(1200*1200*3).map((_,i)=>(i*73+(i>>>5)*31)%256),{raw:{width:1200,height:1200,channels:3}}).jpeg({quality:100,chromaSubsampling:'4:4:4'}).toBuffer();expect(jpeg.length).toBeGreaterThan(1048576);
 const service={get:()=>({status:'waiting',verification:{id:verificationId}}),openVerificationStream:async(_a:string,_b:string,frame:any)=>{publish=frame;return {input:async()=>{},refresh:async()=>{},close:async()=>{}};}};
 const f=fixture({verification:(wire,authorized)=>bindVerificationSession(wire,service as any,authorized)}),p=await f.connect();for(const part of splitBinary('verification',500,encodeVerificationPacket(owner,{type:'verification.open',jobId,verificationId})))await f.manager.onBusinessFrame(p.peerId,'interaction',part);await turn();
 const state=(f.manager as any).business.peers.get(p.peerId),image='data:image/jpeg;base64,'+jpeg.toString('base64');
 // Real partial JSON assembly and a retained file block share the same budget.
 const json=new TextEncoder().encode(JSON.stringify({payload:'x'.repeat(8*1024*1024-100)}));await f.manager.onBusinessFrame(p.peerId,'interaction',[...splitBinary('json',600,json)][0]);state.host.budget.reserve(65536);
 publish({id:randomUUID(),verificationId,width:1200,height:1200,image});await turn();expect(f.closed).toEqual([]);expect(f.sent.filter(s=>s.channel==='bulk')).toEqual([]);expect(state.host.budget.bufferedBytes).toBeLessThanOrEqual(state.host.budget.limit);
 await f.control(p,{type:'ping',nonce:randomUUID()});expect(JSON.parse(f.sent.at(-1)!.frame as string).type).toBe('pong');state.incoming.clear();state.host.budget.release(65536);
 const frameId=randomUUID();publish({id:frameId,verificationId,width:1200,height:1200,image});await turn();const assembly=new BinaryAssembler(new DirectBufferBudget()),messages:any[]=[];
 for(const item of f.sent.filter(s=>s.channel==='interaction')){const packet=assembly.accept(item.frame as Uint8Array);if(packet)messages.push(decodeVerificationPacket(packet.bytes).message);}
 const descriptor=messages.find(m=>m.type==='verification.frame-metadata');expect(descriptor?.frame.id).toBe(frameId);expect(descriptor.size).toBe(jpeg.length);
 await f.control(p,{type:'credit',streamId:descriptor.streamId,offset:0,bytes:262144});let consumed=0,seen=0;
 for(let rounds=0;consumed<jpeg.length&&rounds<1000;rounds++){await turn();expect(f.closed,`consumed ${consumed} seen ${seen}`).toEqual([]);const parts=f.sent.filter(s=>s.channel==='bulk');for(const item of parts.slice(seen)){const part=decodeBinaryFrame(item.frame as Uint8Array);consumed+=part.bytes.length;expect((item.frame as Uint8Array).length).toBeLessThanOrEqual(16384);}seen=parts.length;if(consumed<jpeg.length)await f.control(p,{type:'credit',streamId:descriptor.streamId,offset:consumed,bytes:262144});}
 await turn();const delivered=Buffer.concat(f.sent.filter(s=>s.channel==='bulk').map(s=>Buffer.from(decodeBinaryFrame(s.frame as Uint8Array).bytes)));expect(delivered.length).toBe(jpeg.length);expect(delivered.equals(jpeg),'reassembled JPEG bytes match the source').toBe(true);expect(state.host.budget.bufferedBytes).toBe(0);expect(f.closed).toEqual([]);
});
it('admits the existing maximal frame with smaller negotiated chunks and releases a credit-stalled source on close',async()=>{
 const {encodeVerificationPacket,decodeVerificationPacket,VERIFICATION_JPEG_LIMIT}=await import('../src/shared/direct-verification');const {decodeBinaryFrame}=await import('../src/shared/direct-binary-frames');let wire!:import('../src/server/browser/verification-session').VerificationWire;
 const f=fixture({verification:(value)=>{wire=value;value.onMessage(()=>{});return()=>{};}}),p=await f.connect(),owner=randomUUID();for(const part of splitBinary('verification',500,encodeVerificationPacket(owner,{type:'verification.open',jobId:randomUUID(),verificationId:randomUUID()})))await f.manager.onBusinessFrame(p.peerId,'interaction',part);
 const state=(f.manager as any).business.peers.get(p.peerId);state.host.maxFrameBytes=1024;const bytes=Buffer.alloc(VERIFICATION_JPEG_LIMIT,7),frameId=randomUUID();let source:any={type:'verification.frame',frame:{id:frameId,verificationId:randomUUID(),width:480,height:800,image:'data:image/jpeg;base64,'+bytes.toString('base64')}};
 const delivery=Promise.resolve(wire.send(source));void delivery.catch(()=>{});source=undefined;await turn();expect(state.host.budget.bufferedBytes).toBeGreaterThan(8*1024*1024);expect(state.host.budget.bufferedBytes).toBeLessThan(state.host.budget.limit);
 const assembler=new BinaryAssembler(new DirectBufferBudget());let descriptor:any;for(const item of f.sent.filter(s=>s.channel==='interaction')){const result=assembler.accept(item.frame as Uint8Array);if(result)descriptor=decodeVerificationPacket(result.bytes).message;}
 expect(descriptor.size).toBe(VERIFICATION_JPEG_LIMIT);await f.control(p,{type:'credit',streamId:descriptor.streamId,offset:0,bytes:262144});for(let i=0;i<100;i++)await turn();
 const bulk=f.sent.filter(s=>s.channel==='bulk');expect(bulk.length).toBeGreaterThan(1);for(const item of bulk){expect((item.frame as Uint8Array).length).toBeLessThanOrEqual(1024);expect(decodeBinaryFrame(item.frame as Uint8Array).bytes.every(value=>value===7)).toBe(true);}
 await f.control(p,{type:'ping',nonce:randomUUID()});expect(JSON.parse(f.sent.at(-1)!.frame as string).type).toBe('pong');for(const part of splitBinary('verification',501,encodeVerificationPacket(owner,{type:'verification.close'}),1024))await f.manager.onBusinessFrame(p.peerId,'interaction',part);await expect(delivery).rejects.toBeDefined();expect(state.host.budget.bufferedBytes).toBe(0);expect(f.closed).toEqual([]);
});
it('encodes actual no-content upload diagnostic results with an explicit body in the strict v2 envelope',async()=>{
 const {businessResponseSchema}=await import('../src/shared/direct-business-protocol');
 const f=fixture({execute:createRemoteDispatcher({'core.uploadDiagnostic':async()=>({kind:'json',status:204,body:undefined})})}),p=await f.connect();
 await f.request(p,{operation:'core.uploadDiagnostic',params:{},query:{},body:{id:randomUUID(),stage:'read-start',bytes:10,clientBuild:'fixture',transport:'fetch',elapsedMs:0}});
 const assembly=new BinaryAssembler(new DirectBufferBudget());let response:any;
 for(const item of f.sent.filter(s=>s.channel==='interaction')){const result=assembly.accept(item.frame as Uint8Array);if(result)response=JSON.parse(new TextDecoder().decode(result.bytes));}
 expect(response.status).toBe(204);expect(businessResponseSchema.safeParse(response).success).toBe(true);expect(response.body).toBeNull();expect(f.closed).toEqual([]);
});
it('bounds host waiting to eight and explicitly refuses excess valid work before domain execution',async()=>{
 let starts=0;const release:(()=>void)[]=[];const f=fixture({execute:async()=>{starts++;await new Promise<void>(r=>release.push(r));return {kind:'json',status:200,body:{}};}}),p=await f.connect();
 const pending=Array.from({length:16},()=>f.request(p));await turn();expect(starts).toBe(8);await f.request(p);expect(starts).toBe(8);expect(f.closed).toEqual([]);
 const assembler=new BinaryAssembler(new DirectBufferBudget()),responses:any[]=[];for(const row of f.sent.filter(s=>s.channel==='interaction')){const value=assembler.accept(row.frame as Uint8Array);if(value)responses.push(JSON.parse(new TextDecoder().decode(value.bytes)));}expect(responses).toEqual([expect.objectContaining({status:429,body:expect.objectContaining({notDispatched:true})})]);
 release.splice(0).forEach(r=>r());await expect.poll(()=>starts).toBe(16);release.splice(0).forEach(r=>r());await Promise.all(pending);expect(f.closed).toEqual([]);
});
it('cancels queued host work and rechecks authorization before admitting the remaining queue',async()=>{
 let starts=0;const release:(()=>void)[]=[];const f=fixture({execute:async()=>{starts++;await new Promise<void>(r=>release.push(r));return {kind:'json',status:200,body:{}};}}),p=await f.connect();
 const pending=Array.from({length:8},()=>f.request(p));await turn();const id=randomUUID(),cancelled=f.command(p,{kind:'call',call:{operation:'codex.send',params:{id:randomUUID()},query:{},body:{requestId:randomUUID(),text:'queued write must not execute'}}},id);await turn();await f.control(p,{type:'cancel',callId:id});await cancelled;expect(starts).toBe(8);
 const queued=f.request(p);await turn();f.revoke();release.splice(0).forEach(r=>r());await Promise.all([...pending,queued]);expect(starts).toBe(8);expect(f.closed).toContain(p.peerId);
});
it('still fails closed for malformed JSON ingress while ordinary calls are at capacity',async()=>{
 const release:(()=>void)[]=[];const f=fixture({execute:async()=>{await new Promise<void>(r=>release.push(r));return {kind:'json',status:200,body:{}};}}),p=await f.connect();const pending=Array.from({length:8},()=>f.request(p));await turn();await f.manager.onBusinessFrame(p.peerId,'interaction',[...splitBinary('json',999,new TextEncoder().encode('{"unexpected":true}'))][0]);expect(f.closed).toContain(p.peerId);release.splice(0).forEach(r=>r());await Promise.all(pending);
});
it('bounds outstanding overload refusals and fails closed on sustained ingress beyond that bound',async()=>{
 const release:(()=>void)[]=[];let releaseSend!:()=>void,hold=true;const f=fixture({execute:async()=>{await new Promise<void>(r=>release.push(r));return {kind:'json',status:200,body:{}};}},async channel=>{if(channel==='interaction'&&hold){hold=false;await new Promise<void>(r=>releaseSend=r);}}),p=await f.connect();
 const pending=Array.from({length:16},()=>f.request(p));await turn();const refused=Array.from({length:8},()=>f.request(p));await turn();expect(f.closed).toEqual([]);await f.request(p);expect(f.closed).toContain(p.peerId);releaseSend();release.splice(0).forEach(r=>r());await Promise.all([...pending,...refused]);
});
it('charges host waiting against the original call deadline rather than restarting it on execution',async()=>{
 vi.useFakeTimers();let starts=0;const release:(()=>void)[]=[];const f=fixture({execute:async()=>{starts++;await new Promise<void>(r=>release.push(r));return {kind:'json',status:200,body:{}};}}),p=await f.connect();
 const pending=Array.from({length:8},()=>f.request(p));await turn();await vi.advanceTimersByTimeAsync(10000);const ninth=f.request(p);await turn();await vi.advanceTimersByTimeAsync(10000);release.shift()!();await turn();expect(starts).toBe(9);release.splice(0,7).forEach(r=>r());await Promise.all(pending);
 try{await vi.advanceTimersByTimeAsync(19999);expect(f.closed).toEqual([]);await vi.advanceTimersByTimeAsync(1);expect(f.closed).toContain(p.peerId);}finally{release.splice(0).forEach(r=>r());await ninth;vi.useRealTimers();}
});
it('retains refusal call identity until its response acknowledgement and fails closed on a duplicate',async()=>{
 const release:(()=>void)[]=[];let releaseSend!:()=>void,hold=true;const f=fixture({execute:async()=>{await new Promise<void>(r=>release.push(r));return {kind:'json',status:200,body:{}};}},async channel=>{if(channel==='interaction'&&hold){hold=false;await new Promise<void>(r=>releaseSend=r);}}),p=await f.connect();
 const pending=Array.from({length:16},()=>f.request(p));await turn();const id=randomUUID(),command={kind:'call',call:{operation:'core.bootstrap',params:{},query:{}}},first=f.command(p,command,id);await turn();const duplicate=f.command(p,command,id);await turn();
 try{expect(f.closed).toContain(p.peerId);}finally{if(f.manager.hasPeers())f.manager.remove(f.principal,p.peerId);releaseSend();release.splice(0).forEach(r=>r());await Promise.all([...pending,first,duplicate]);}
});

it.each([39999,40000])('bounds v2 authorization from host creation at %s ms',async(elapsed)=>{
 const f=fixture(),p=await f.manager.create(f.principal,{type:'offer',sdp:'synthetic'},{version:BUSINESS_VERSION,maxFrameBytes:16384});f.setTime(1000+elapsed);
 f.manager.onState(p.peerId,'connected',{localCandidateType:'host',remoteCandidateType:'host',controlOpen:true,interactionOpen:true,bulkOpen:true});await f.control(p,{type:'authorize',grant:p.grant,maxFrameBytes:16384});
 if(elapsed===39999){expect(f.closed).toEqual([]);expect(f.sent.map(s=>typeof s.frame==='string'?JSON.parse(s.frame).type:'binary')).toContain('authorized');}else expect(f.closed).toContain(p.peerId);
});
it('retains a v2 peer before the 40 second authorization ceiling and closes at it',async()=>{
 const f=fixture(),p=await f.manager.create(f.principal,{type:'offer',sdp:'synthetic'},{version:BUSINESS_VERSION,maxFrameBytes:16384});f.setTime(40999);(f.manager as any).tick();expect(f.closed).toEqual([]);f.setTime(41000);(f.manager as any).tick();expect(f.closed).toContain(p.peerId);
});

it('v2 disconnect grace gates new requests without aborting the original handler and resumes the same peer',async()=>{
 vi.useFakeTimers();let finish!:()=>void,starts=0;const f=fixture({execute:async()=>{starts++;await new Promise<void>(r=>finish=r);return {kind:'json',status:200,body:{original:true}};}}),p=await f.connect();const original=f.request(p);await turn();f.manager.onState(p.peerId,'disconnected');expect(f.closed).toEqual([]);await f.request(p);expect(starts).toBe(1);expect(f.closed).toEqual([]);finish();await original;await vi.advanceTimersByTimeAsync(2999);f.manager.onState(p.peerId,'connected',{localCandidateType:'host',remoteCandidateType:'host',controlOpen:true,interactionOpen:true,bulkOpen:true});await vi.advanceTimersByTimeAsync(2);expect(f.closed).toEqual([]);await f.manager.close();vi.useRealTimers();
});
it('v2 duplicate disconnects cannot extend grace and authorization/lease/health remain hard limits',async()=>{
 vi.useFakeTimers();try{const f=fixture(),p=await f.connect();f.manager.onState(p.peerId,'disconnected');await vi.advanceTimersByTimeAsync(2000);f.manager.onState(p.peerId,'disconnected');await vi.advanceTimersByTimeAsync(999);expect(f.closed).toEqual([]);await vi.advanceTimersByTimeAsync(1);expect(f.closed).toEqual([p.peerId]);const g=fixture(),q=await g.connect();g.manager.onState(q.peerId,'disconnected');g.revoke();g.manager.closeInvalid();expect(g.closed).toContain(q.peerId);}finally{vi.useRealTimers();}
});
it('holds one consumed v2 grant during suspension until a verified reconnect',async()=>{
 vi.useFakeTimers();try{const f=fixture(),p=await f.manager.create(f.principal,{type:'offer',sdp:'synthetic'},{version:BUSINESS_VERSION,maxFrameBytes:16384}),details={localCandidateType:'host' as const,remoteCandidateType:'host' as const,controlOpen:true,interactionOpen:true,bulkOpen:true};f.manager.onState(p.peerId,'connected',details);f.manager.onState(p.peerId,'disconnected');await f.control(p,{type:'authorize',grant:p.grant,maxFrameBytes:16384});expect(f.sent).toEqual([]);await vi.advanceTimersByTimeAsync(1000);f.manager.onState(p.peerId,'connected',details);await turn();expect(f.sent.filter(s=>s.channel==='control').map(s=>JSON.parse(s.frame as string).type)).toEqual(['authorized']);expect(f.closed).toEqual([]);}finally{vi.useRealTimers();}
});
it('keeps the ninth host admission waiting during suspension and resumes its original owner',async()=>{
 vi.useFakeTimers();try{const release:Array<()=>void>=[];let starts=0;const f=fixture({execute:async()=>{starts++;await new Promise<void>(r=>release.push(r));return {kind:'json',status:200,body:{}};}}),p=await f.connect();const requests=Array.from({length:9},()=>f.request(p));await turn();expect(starts).toBe(8);f.manager.onState(p.peerId,'disconnected');release.shift()!();await turn();expect(starts).toBe(8);expect(f.closed).toEqual([]);f.manager.onState(p.peerId,'connected',{localCandidateType:'host',remoteCandidateType:'host',controlOpen:true,interactionOpen:true,bulkOpen:true});await turn();expect(starts).toBe(9);for(const done of release)done();await Promise.all(requests);expect(f.closed).toEqual([]);}finally{vi.useRealTimers();}
});
it('does not resume v2 grace after an outstanding heartbeat deadline before its periodic tick',async()=>{
 const f=fixture(),p=await f.connect();f.setTime(15000);f.manager.onState(p.peerId,'disconnected');f.setTime(16000);f.manager.onState(p.peerId,'connected',{localCandidateType:'host',remoteCandidateType:'host',controlOpen:true,interactionOpen:true,bulkOpen:true});expect(f.closed).toEqual([p.peerId]);await f.request(p);expect(f.calls()).toBe(0);
});
it('returns a known not-dispatched conflict for suspended work so a mutation does not become an unknown outcome',async()=>{
 const f=fixture(),p=await f.connect(),id=randomUUID();f.manager.onState(p.peerId,'disconnected');await f.command(p,{kind:'call',call:{operation:'core.bootstrap',params:{},query:{}}},id);const assembly=new BinaryAssembler(new DirectBufferBudget()),replies:any[]=[];for(const s of f.sent.filter(s=>s.channel==='interaction')){const body=assembly.accept(s.frame as Uint8Array);if(body)replies.push(JSON.parse(new TextDecoder().decode(body.bytes)));}expect(replies).toContainEqual(expect.objectContaining({callId:id,status:409,body:expect.objectContaining({code:'DIRECT_SUSPENDED',notDispatched:true})}));expect(f.calls()).toBe(0);expect(f.closed).toEqual([]);
});
it('bounds suspended rejection responses behind a stalled interaction channel',async()=>{
 let release!:()=>void;let blocked=false;const f=fixture({},async channel=>{if(channel==='interaction'&&!blocked){blocked=true;await new Promise<void>(r=>release=r);}}),p=await f.connect();f.manager.onState(p.peerId,'disconnected');const requests=Array.from({length:9},()=>f.request(p));await turn();try{expect(f.closed).toEqual([p.peerId]);expect(f.calls()).toBe(0);}finally{release?.();await Promise.all(requests);}
});
it('routes browser stream controls and binary data under the paired peer, independent of verification',async()=>{
 const messages:unknown[]=[];let identity:unknown,disposed=0;
 const f=fixture({browser:(wire:BrowserStreamWire,context)=>{identity=context.principal;wire.onMessage(value=>messages.push(value));void wire.send(new Uint8Array([9,8,7]),'resource');return()=>{disposed++;};}}),p=await f.connect(),scope={tabId:randomUUID(),documentId:randomUUID(),leaseId:randomUUID()},subscriptionId=randomUUID();
 const control={type:'browser.subscribe',subscriptionId,scope,afterRevision:0,cursor:0};
 for(const frame of splitBinary('browser',1,encodeOwnedBrowserPacket(subscriptionId,new TextEncoder().encode(JSON.stringify(control)))))await f.manager.onBusinessFrame(p.peerId,'interaction',frame);
 expect(messages).toEqual([control]);expect(identity).toEqual(f.principal);expect(f.closed).toEqual([]);const assembly=new BinaryAssembler(new DirectBufferBudget(),2,32768);const packet=assembly.accept(f.sent.find(v=>v.channel==='bulk')!.frame as Uint8Array)!;expect(decodeOwnedBrowserPacket(packet.bytes)).toEqual({owner:subscriptionId,bytes:new Uint8Array([9,8,7])});
 f.revoke();f.manager.closeInvalid();expect(disposed).toBe(1);expect(f.closed).toContain(p.peerId);
});

it('negotiates native TCP only for opted-in peers and invalidates its wire on revoke',async()=>{
 let wire:any,owner:any;
 const f=fixture({nativeNetwork:(value:any,context:any)=>{wire=value;owner=context.principal;}} as any);
 const old=await f.connect();expect(JSON.parse(f.sent.find(s=>s.id===old.peerId&&typeof s.frame==='string')!.frame as string).capabilities.nativeNetwork).toBeUndefined();
 const p=await f.connect(f.principal,true);expect(JSON.parse(f.sent.find(s=>s.id===p.peerId&&typeof s.frame==='string')!.frame as string).capabilities.nativeNetwork).toBe(true);
 const packet=Buffer.from([1,0,0,0,1]);for(const frame of splitBinary('network',100,packet))await f.manager.onBusinessFrame(p.peerId,'bulk',frame);
 expect(owner).toEqual(f.principal);expect(wire.readyState).toBe(1);f.revoke();f.manager.closeInvalid();expect(wire.readyState).toBe(3);
});

it.each([196608,1048576])('negotiates %i byte upload ranges and grants only credits needed before the durable ACK',async size=>{
 const root=await mkdtemp(join(tmpdir(),'direct-upload-range-')),bytes=Buffer.alloc(size,73),hash=createHash('sha256').update(bytes).digest('hex');
 const transfers=new DirectTransfers({dataDir:root,resolveFile:async()=>{throw Error('unused');},finalize:async()=>({status:201,body:{saved:true}}),lookupReceipt:async()=>undefined});
 try{
  const f=fixture({transfers});expect(f.manager.capabilities().uploadRanges).toBe(true);
  const old=await f.connect();const oldAuth=f.sent.filter(s=>s.id===old.peerId&&s.channel==='control').map(s=>JSON.parse(s.frame as string)).find(c=>c.type==='authorized');expect(oldAuth.capabilities).not.toHaveProperty('uploadRanges');
  const p=await f.connect(f.principal,false,false,true),id=randomUUID(),callId=randomUUID();
  await f.command(p,{kind:'upload-create',metadata:{id,purpose:{operation:'core.uploadAttachment',params:{},query:{uploadId:id}},name:'large.bin',mime:'application/octet-stream',size:bytes.length,sha256:hash}});
  const write=vi.spyOn(transfers,'writeRange');await f.control(p,{type:'stream-open',streamId:90,callId,id,index:0,size:bytes.length,sha256:hash});
  for(const frame of splitBinary('stream',90,bytes))await f.manager.onBusinessFrame(p.peerId,'bulk',frame);
  expect(f.closed).toEqual([]);expect(write).toHaveBeenCalledOnce();
  const credits=f.sent.filter(s=>s.id===p.peerId&&s.channel==='control').map(s=>JSON.parse(s.frame as string)).filter(c=>c.type==='credit');if(size>262144)expect(credits.length).toBeGreaterThan(4);else expect(credits).toHaveLength(1);expect(credits.every(c=>c.bytes<=262144&&(c.offset===0||c.offset+c.bytes<=bytes.length))).toBe(true);
  const result=new BinaryAssembler(new DirectBufferBudget());let ack:any;for(const s of f.sent.filter(s=>s.id===p.peerId&&s.channel==='interaction')){const parsed=result.accept(s.frame as Uint8Array);if(parsed){const response=JSON.parse(new TextDecoder().decode(parsed.bytes));if(response.callId===callId)ack=response;}}
  expect(ack).toMatchObject({status:200,body:{confirmedBytes:size}});
 }finally{transfers.close();await rm(root,{recursive:true,force:true});}
});

it('streams ten concurrent downloads through the real client and direct manager',async()=>{
 const {NativeDirectBusinessPeer}=await import('../src/client/direct-business-peer');
 const bytes=new Uint8Array(65536).fill(37),sha256=createHash('sha256').update(bytes).digest('hex');
 const service:import('../src/server/direct-business-manager.js').DirectTransferService={
  createUpload:async()=>{throw Error('unused');},writeChunk:async()=>{throw Error('unused');},status:async()=>{throw Error('unused');},completeUpload:async()=>{throw Error('unused');},
  openDownload:async(_context,_call,id)=>({id:id!,name:'test.bin',mime:'application/octet-stream',size:bytes.length,version:sha256,sha256,blockBytes:65536}),
  readDownload:async()=>({index:0,offset:0,bytes,sha256}),release:async()=>{},prune:async()=>{}
 };
 const failures:Error[]=[],peer=new NativeDirectBusinessPeer({signal:async()=>{},onFailure:error=>failures.push(error),onEvent:()=>{}}),client=peer as any;
 let connected=false;const deliveries:Promise<unknown>[]=[];
 const f=fixture({transfers:service},async(channel,frame)=>{if(!connected)return;if(channel==='control')client.onControl(frame);else if(channel==='interaction')client.onInteraction(frame);else client.onBulk(frame);}),p=await f.connect();
 client.authorized=client.ready=true;client.epoch=p.peerEpoch;client.capabilities={files:true};connected=true;
 client.queues.set('control',{enqueue:async(frame:string)=>{await f.manager.onBusinessFrame(p.peerId,'control',frame);},close:()=>{}});
 client.queues.set('interaction',{enqueue:async(frame:Uint8Array)=>{deliveries.push(f.manager.onBusinessFrame(p.peerId,'interaction',frame));},close:()=>{}});
 try{
  await Promise.all(Array.from({length:10},async()=>{
   const opened=await peer.transfer({kind:'download-open',call:{operation:'core.attachment',params:{id:randomUUID()},query:{}}});expect(opened.status).toBe(200);
   const id=(opened.body as {id:string}).id,block=await peer.readStream(id,0);expect(block.bytes).toEqual(bytes);expect((await peer.transfer({kind:'transfer-release',id})).status).toBe(200);
  }));
  await Promise.all(deliveries);expect(f.closed).toEqual([]);expect(failures).toEqual([]);expect(client.budget.bufferedBytes).toBe(0);
 }finally{peer.close();}
});
