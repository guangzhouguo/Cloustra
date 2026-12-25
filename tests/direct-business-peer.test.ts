import {randomUUID} from 'node:crypto';
import {it,expect,afterEach,vi} from 'vitest';
import {NativeDirectBusinessPeer} from '../src/client/direct-business-peer';
import {BUSINESS_VERSION} from '../src/shared/direct-business-protocol';
import {BinaryAssembler,splitBinary,decodeBinaryFrame} from '../src/shared/direct-binary-frames';
import {DirectBufferBudget} from '../src/shared/direct-frames';
const peers:NativeDirectBusinessPeer[]=[];afterEach(()=>{for(const p of peers.splice(0))p.close();});
const turn=async()=>{for(let i=0;i<16;i++)await Promise.resolve();};
function fixture(){const sent:{channel:string;frame:any}[]=[],failures:Error[]=[];const peer=new NativeDirectBusinessPeer({signal:async()=>{},onFailure:e=>failures.push(e),onEvent:()=>{}});peers.push(peer);const p=peer as any;p.authorized=p.ready=true;p.epoch=randomUUID();p.capabilities={files:true};for(const channel of ['control','interaction','bulk'])p.queues.set(channel,{enqueue:async(frame:any)=>{sent.push({channel,frame});},close:()=>{}});return {p,peer,sent,failures,control:(value:any)=>p.onControl(JSON.stringify({version:BUSINESS_VERSION,peerEpoch:p.epoch,...value}))};}
it('renews account authority through the gateway before extending the direct peer lease',async()=>{
 const f=fixture(),events:string[]=[];f.p.options.accountAuthorization=true;
 f.p.options.signal=async(path:string,method:string)=>{events.push(method+' '+path);return {enabled:true};};
 f.p.controlCall=async()=>{events.push('peer renewal');return {type:'renewed',leaseExpiresAt:123};};
 await expect(f.peer.renewLease()).resolves.toEqual({leaseExpiresAt:123});expect(events).toEqual(['GET /api/direct/capabilities','peer renewal']);
 f.p.options.signal=async()=>{throw Error('account revoked');};events.length=0;
 await expect(f.peer.renewLease()).rejects.toThrow('account revoked');expect(events).toEqual([]);
});
it('receives a negotiated 1 MiB download with rolling credit and verifies its bytes',async()=>{
 const f=fixture();f.p.capabilities.downloadRanges=true;const bytes=new Uint8Array(1048576).fill(37),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join(''),id=randomUUID();
 const downloading=f.peer.readStreamRange(id,16);void downloading.catch(()=>{});await turn();const callId=[...f.p.pending.keys()][0];
 f.control({type:'stream-open',streamId:80,callId,id,index:16,size:bytes.length,sha256:hash});
 for(const frame of splitBinary('stream',80,bytes))f.p.onBulk(frame);
 for(const frame of splitBinary('json',81,new TextEncoder().encode(JSON.stringify({version:BUSINESS_VERSION,peerEpoch:f.p.epoch,callId,status:200,body:{}}))))f.p.onInteraction(frame);
 const result=await downloading;expect(result).toMatchObject({index:16,offset:1048576,sha256:hash});expect(Buffer.compare(result.bytes,bytes)).toBe(0);await turn();
 const credits=f.sent.filter(s=>s.channel==='control').map(s=>JSON.parse(s.frame)).filter(c=>c.type==='credit');expect(credits.length).toBeGreaterThan(1);expect(credits.every(c=>c.bytes<=262144)).toBe(true);expect(credits.at(-1).offset+credits.at(-1).bytes).toBe(1048576);expect(f.p.budget.bufferedBytes).toBe(0);expect(f.failures).toEqual([]);
});
it('rejects a range response on an ordinary 64 KiB request even when the peer supports ranges',async()=>{
 const f=fixture();f.p.capabilities.downloadRanges=true;const id=randomUUID(),reading=f.peer.readStream(id,0);void reading.catch(()=>{});await turn();const callId=[...f.p.pending.keys()][0];
 expect(()=>f.control({type:'stream-open',streamId:80,callId,id,index:0,size:1048576,sha256:'a'.repeat(64)})).toThrow();f.peer.close();await expect(reading).rejects.toThrow();
});
it('attaches a partial JSON request stream to abort before its stalled send settles',async()=>{
 const f=fixture(),budget=new DirectBufferBudget(),assembler=new BinaryAssembler(budget);let release!:()=>void;f.p.queues.set('interaction',{enqueue:async(frame:Uint8Array)=>{f.sent.push({channel:'interaction',frame});assembler.accept(frame);await new Promise<void>(r=>release=r);},close:()=>{}});
 const abort=new AbortController(),result=f.peer.requestRemote({operation:'codex.send',params:{id:randomUUID()},query:{},body:{requestId:randomUUID(),text:'x'.repeat(20000)}},abort.signal);void result.catch(()=>{});await turn();expect(assembler.size).toBe(1);abort.abort();await expect(result).rejects.toMatchObject({name:'AbortError'});
 try{const cancel=JSON.parse(f.sent.find(s=>s.channel==='control')!.frame);expect(cancel.requestStreamId).toBe(decodeBinaryFrame(f.sent[0].frame).streamId);(assembler as any).drain(cancel.requestStreamId,'json');expect(budget.bufferedBytes).toBe(0);expect(assembler.size).toBe(0);}finally{release();await turn();}expect(f.sent.filter(s=>s.channel==='interaction')).toHaveLength(1);
});
it('discards cancelled download frames without disturbing a separate call or permitting unrelated frames',async()=>{
 const f=fixture(),id=randomUUID(),abort=new AbortController(),result=f.peer.readStream(id,0,abort.signal);void result.catch(()=>{});await turn();const callId=[...f.p.pending.keys()][0];f.control({type:'stream-open',streamId:50,callId,id,index:0,size:20000,sha256:'a'.repeat(64)});const frames=[...splitBinary('stream',50,new Uint8Array(20000))];f.p.onBulk(frames[0]);abort.abort();await expect(result).rejects.toMatchObject({name:'AbortError'});expect(()=>f.p.onBulk(frames[1])).not.toThrow();expect(f.p.bulk.size).toBe(0);expect(f.p.budget.bufferedBytes).toBe(0);
 const other=f.peer.requestRemote({operation:'core.bootstrap',params:{},query:{}});await turn();const otherId=[...f.p.pending.keys()][0];for(const frame of splitBinary('json',51,new TextEncoder().encode(JSON.stringify({version:BUSINESS_VERSION,peerEpoch:f.p.epoch,callId:otherId,status:200,body:{ok:true}}))))f.p.onInteraction(frame);await expect(other).resolves.toMatchObject({status:200});expect(f.failures).toEqual([]);expect(()=>f.p.onBulk([...splitBinary('stream',52,new Uint8Array(1))][0])).toThrow();
});
it('accepts only the expected late upload credit after abort',async()=>{
 const f=fixture(),abort=new AbortController(),result=f.peer.writeStream(randomUUID(),0,new Uint8Array(1),'a'.repeat(64),abort.signal);void result.catch(()=>{});await turn();const open=JSON.parse(f.sent.find(s=>s.channel==='control')!.frame);abort.abort();await expect(result).rejects.toMatchObject({name:'AbortError'});
 expect(()=>f.control({type:'credit',streamId:open.streamId,offset:0,bytes:262144})).not.toThrow();expect(()=>f.control({type:'credit',streamId:open.streamId+1,offset:0,bytes:262144})).toThrow();
});
it('drains a download cancelled before its stream descriptor arrives',async()=>{
 const f=fixture(),id=randomUUID(),abort=new AbortController(),result=f.peer.readStream(id,0,abort.signal);void result.catch(()=>{});await turn();const callId=[...f.p.pending.keys()][0];abort.abort();await expect(result).rejects.toMatchObject({name:'AbortError'});
 expect(()=>f.control({type:'stream-open',streamId:70,callId,id,index:0,size:1,sha256:'a'.repeat(64)})).not.toThrow();expect(()=>f.p.onBulk([...splitBinary('stream',70,new Uint8Array(1))][0])).not.toThrow();expect(f.failures).toEqual([]);
});
it('settles a rejected upload admission while waiting for initial credit',async()=>{
 const f=fixture(),result=f.peer.writeStream(randomUUID(),0,new Uint8Array(1),'a'.repeat(64));await turn();const open=JSON.parse(f.sent.find(s=>s.channel==='control')!.frame);for(const frame of splitBinary('json',1,new TextEncoder().encode(JSON.stringify({version:BUSINESS_VERSION,peerEpoch:f.p.epoch,callId:open.callId,status:429,body:{code:'DIRECT_STREAM_LIMIT'}}))))f.p.onInteraction(frame);await expect(result).resolves.toMatchObject({status:429});expect(f.p.uploads.size).toBe(0);
});
it('keeps the opposite-direction upload alive when cancelling a colliding download ID',async()=>{
 const f=fixture(),upload=f.peer.writeStream(randomUUID(),0,new Uint8Array(1),'a'.repeat(64));void upload.catch(()=>{});await turn();const abort=new AbortController(),id=randomUUID(),download=f.peer.readStream(id,0,abort.signal);void download.catch(()=>{});await turn();const callId=[...f.p.pending.keys()][1];f.control({type:'stream-open',streamId:1,callId,id,index:0,size:1,sha256:'a'.repeat(64)});abort.abort();await expect(download).rejects.toMatchObject({name:'AbortError'});expect(f.p.uploads.has(1)).toBe(true);expect(()=>f.control({type:'credit',streamId:1,offset:0,bytes:262144})).not.toThrow();expect(()=>f.p.onBulk([...splitBinary('stream',1,new Uint8Array(1))][0])).not.toThrow();f.peer.close();await expect(upload).rejects.toThrow();
});
it('presents only correlated bulk JPEG bytes and ignores an old verification owner after reconnect',async()=>{
 const {encodeVerificationPacket,decodeVerificationPacket}=await import('../src/shared/direct-verification');const f=fixture();f.p.capabilities.verification=true;let closed=0;
 const socket=f.peer.openVerification(()=>closed++),received:any[]=[];socket.onmessage=event=>received.push(typeof event.data==='string'?JSON.parse(event.data):event.data);await turn();socket.send(JSON.stringify({type:'verification.open',jobId:randomUUID(),verificationId:randomUUID()}));await turn();
 const outbound=new BinaryAssembler(new DirectBufferBudget());let owner='';for(const s of f.sent.filter(s=>s.channel==='interaction')){const packet=outbound.accept(s.frame);if(packet)owner=decodeVerificationPacket(packet.bytes).owner;}
 const verificationId=randomUUID(),frameId=randomUUID(),bytes=new Uint8Array(6291438).fill(7);const descriptor={type:'verification.frame-metadata',streamId:90,size:bytes.length,frame:{id:frameId,verificationId,width:480,height:800}};
 for(const part of splitBinary('verification',50,encodeVerificationPacket(owner,descriptor)))f.p.onInteraction(part);expect(received).toEqual([]);
 for(const part of splitBinary('verification',90,bytes))f.p.onBulk(part);await turn();expect(received).toHaveLength(1);expect(received[0].frame).toMatchObject({id:frameId,verificationId});expect(Buffer.from(received[0].frame.image.split(',')[1],'base64').equals(Buffer.from(bytes))).toBe(true);expect(f.p.budget.bufferedBytes).toBe(0);
 expect(f.sent.filter(s=>s.channel==='control').map(s=>JSON.parse(s.frame)).filter(c=>c.type==='credit').length).toBeGreaterThan(2);
 for(const part of splitBinary('verification',51,encodeVerificationPacket(owner,{...descriptor,streamId:91,size:20000})))f.p.onInteraction(part);const abandoned=[...splitBinary('verification',91,new Uint8Array(20000))];f.p.onBulk(abandoned[0]);expect(f.p.budget.bufferedBytes).toBeGreaterThan(20000);socket.close();expect(f.p.budget.bufferedBytes).toBeLessThan(1000);expect(()=>f.p.onBulk(abandoned[1])).not.toThrow();await turn();expect(f.p.budget.bufferedBytes).toBe(0);expect(closed).toBe(1);const next=f.peer.openVerification(()=>closed++);await turn();const nextMessages:any[]=[];next.onmessage=e=>nextMessages.push(e.data);
 for(const part of splitBinary('verification',52,encodeVerificationPacket(owner,{type:'verification.ready'})))f.p.onInteraction(part);expect(nextMessages).toEqual([]);next.close();
});
it.each([false,true])('drains metadata arriving after its owner closed without reserving bytes or credit, replacement already open=%s',async(replacementOpen)=>{
 const {encodeVerificationPacket}=await import('../src/shared/direct-verification');const f=fixture();f.p.capabilities.verification=true;const a=f.peer.openVerification(()=>{});await turn();const oldOwner=f.p.verification.owner;a.close();await turn();let b=replacementOpen?f.peer.openVerification(()=>{}):undefined;await turn();const messages:any[]=[];
 const descriptor=(streamId:number)=>({type:'verification.frame-metadata',streamId,size:20000,frame:{id:randomUUID(),verificationId:randomUUID(),width:480,height:800}});
 for(const part of splitBinary('verification',50,encodeVerificationPacket(oldOwner,descriptor(90))))f.p.onInteraction(part);await turn();expect(f.p.budget.bufferedBytes).toBe(0);expect(f.p.verificationFrames.size).toBe(0);expect(f.sent.filter(s=>s.channel==='control').map(s=>JSON.parse(s.frame)).filter(c=>c.type==='credit'&&c.streamId===90)).toEqual([]);
 b??=f.peer.openVerification(()=>{});await turn();const owner=f.p.verification.owner;b.onmessage=e=>messages.push(e.data);
 const oldBulk=[...splitBinary('verification',90,new Uint8Array(20000))];expect(()=>f.p.onBulk(oldBulk[0])).not.toThrow(); // The aborted sender never supplies the remaining bytes.
 for(const part of splitBinary('verification',51,encodeVerificationPacket(owner,descriptor(91))))f.p.onInteraction(part);expect(f.p.verificationFrames.size).toBe(1);b.close();await turn();expect(f.p.budget.bufferedBytes).toBe(0);expect(f.p.verificationFrames.size).toBe(0);expect(messages).toEqual([]);expect(f.failures).toEqual([]);
});
it('proves a strict prior v2 host with a same-peer legacy bootstrap read',async()=>{
 const f=fixture();f.p.authorized=f.p.ready=false;const capabilities={version:BUSINESS_VERSION,json:true,files:true,events:true,access:true,verification:true};
 f.control({type:'authorized',leaseExpiresAt:Date.now()+300000,maxFrameBytes:16384,capabilities});await turn();const assembly=new BinaryAssembler(new DirectBufferBudget()),requests:any[]=[];
 const collect=()=>{for(const item of f.sent.splice(0).filter(s=>s.channel==='interaction')){const body=assembly.accept(item.frame);if(body)requests.push(JSON.parse(new TextDecoder().decode(body.bytes)));}};collect();expect(requests).toHaveLength(1);
 const reply=(n:number,status:number,body:any)=>{for(const part of splitBinary('json',n+1,new TextEncoder().encode(JSON.stringify({version:BUSINESS_VERSION,peerEpoch:f.p.epoch,callId:requests[n].callId,status,body}))))f.p.onInteraction(part);};
 reply(0,400,{error:'请求参数不正确。'});await turn();collect();expect(requests).toHaveLength(2);expect(requests[1].command.call.query).toEqual({});reply(1,200,{csrfToken:'fixture'});await turn();expect(f.p.readProof).toBe(true);expect(f.p.ready).toBe(false);expect(f.p.capabilities).toEqual(capabilities);expect(f.failures).toEqual([]);
});

it('preserves the 30 second business request deadline without replaying a submitted operation',async()=>{
 vi.useFakeTimers();const f=fixture();try{const result=f.peer.requestRemote({operation:'core.bootstrap',params:{},query:{}});const outcome=result.catch(e=>e);await turn();expect(f.sent.filter(s=>s.channel==='interaction')).toHaveLength(1);await vi.advanceTimersByTimeAsync(29999);expect(f.failures).toEqual([]);await vi.advanceTimersByTimeAsync(1);expect((await outcome).message).toContain('未确认');expect(f.failures).toHaveLength(1);expect(f.sent.filter(s=>s.channel==='interaction')).toHaveLength(1);}finally{f.peer.close();vi.useRealTimers();}
});
it('holds queued same-peer admissions during suspension while existing responses may settle',async()=>{
 const f=fixture(),results=Array.from({length:9},()=>f.peer.requestRemote({operation:'core.bootstrap',params:{},query:{}}).catch(e=>e));await turn();await turn();expect(f.sent.filter(s=>s.channel==='interaction')).toHaveLength(8);f.p.disconnect.update('disconnected');const id=[...f.p.pending.keys()][0];for(const frame of splitBinary('json',90,new TextEncoder().encode(JSON.stringify({version:BUSINESS_VERSION,peerEpoch:f.p.epoch,callId:id,status:200,body:{original:true}}))))f.p.onInteraction(frame);await turn();expect(f.sent.filter(s=>s.channel==='interaction')).toHaveLength(8);expect(await results[0]).toMatchObject({body:{original:true}});f.p.lastPong=Date.now();f.p.lease=Date.now()+300000;f.p.disconnect.update('connected');await turn();expect(f.sent.filter(s=>s.channel==='interaction')).toHaveLength(9);f.peer.close();await Promise.all(results);
});
it('drains multiple delayed credits after cancelling a partially sent MiB upload',async()=>{
 const f=fixture();f.p.capabilities.uploadRanges=true;const abort=new AbortController(),work=f.peer.writeStream(randomUUID(),0,new Uint8Array(1048576),'a'.repeat(64),abort.signal);void work.catch(()=>{});await turn();
 const open=JSON.parse(f.sent.find(s=>s.channel==='control')!.frame);f.control({type:'credit',streamId:open.streamId,offset:0,bytes:262144});
 await vi.waitFor(()=>expect(f.sent.filter(s=>s.channel==='bulk')).toHaveLength(16));
 f.control({type:'credit',streamId:open.streamId,offset:147240,bytes:262144});await vi.waitFor(()=>expect(f.sent.filter(s=>s.channel==='bulk')).toHaveLength(25));
 abort.abort();await expect(work).rejects.toMatchObject({name:'AbortError'});
 for(const offset of [294480,409000])expect(()=>f.control({type:'credit',streamId:open.streamId,offset,bytes:262144})).not.toThrow();
 expect(f.p.budget.bufferedBytes).toBe(0);expect(f.failures).toEqual([]);
 expect(()=>f.control({type:'credit',streamId:open.streamId,offset:409000,bytes:262144})).toThrow();
});
it('gives a MiB stream enough time for a link that exceeds the old small-block deadline',async()=>{
 vi.useFakeTimers();const f=fixture();f.p.capabilities.uploadRanges=true;const abort=new AbortController(),work=f.peer.writeStream(randomUUID(),0,new Uint8Array(1048576),'a'.repeat(64),abort.signal);void work.catch(()=>{});
 try{await vi.advanceTimersByTimeAsync(35000);expect(f.failures).toEqual([]);abort.abort();await expect(work).rejects.toMatchObject({name:'AbortError'});}finally{f.peer.close();vi.useRealTimers();}
});
