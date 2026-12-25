import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
const fixture=vi.hoisted(()=>({calls:[] as any[],events:undefined as undefined|((event:any)=>void),closes:0}));
vi.mock('../src/client/direct-business-peer',()=>({NativeDirectBusinessPeer:class {
 capabilities={version:'direct-business-v2',json:true,files:true,events:true,access:true,verification:true};
 constructor(options:any){fixture.events=options.onEvent;}async start(){}close(){fixture.closes++;}
 async requestRemote(call:any){fixture.calls.push(call);return {status:200,body:call.operation==='core.bootstrap'?{csrfToken:'synthetic'}:{ok:true}};}
 async refreshAccess(){return {mode:'public',paired:true,enabled:true};}async logout(){}
}}));
beforeEach(()=>{vi.resetModules();fixture.calls=[];fixture.closes=0;const localStorage=new Map<string,string>();vi.stubGlobal('indexedDB',new IDBFactory());vi.stubGlobal('window',Object.assign(new EventTarget(),{location:new URL('https://fixture.invalid/computers/11111111-1111-4111-8111-111111111111/'),localStorage:{getItem:(k:string)=>localStorage.get(k)??null,setItem:(k:string,v:string)=>localStorage.set(k,v)}}));vi.stubGlobal('fetch',vi.fn(async()=>{throw Error('HTTP blocked');}));});
afterEach(async()=>{const api=await import('../src/client/api');api.getDirectController().dispose();vi.unstubAllGlobals();});
async function ready(){const api=await import('../src/client/api');api.setAccessMode('public');api.setToken('synthetic');api.setDirectActive(true);api.getDirectController().setPreference('direct');await Promise.resolve();await Promise.resolve();return api;}
it('automatically checks confirmed receipts without replay and retains unknown native approvals with bounded lookup attempts',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport'),{refreshPendingRemoteOperations}=await import('../src/client/remote-pending-reconciliation');
 const lease=api.getDirectController().captureBusiness();let confirmed=false;
 let didPost!:()=>void,drop!:()=>void;
 const posted=new Promise<void>(resolve=>{didPost=resolve;}),dropped=new Promise<void>(resolve=>{drop=resolve;});
 lease.peer.requestRemote=async call=>{fixture.calls.push(call);if(call.operation==='core.mutationReceipt')return confirmed?{status:200,body:{threadId:'11111111-1111-4111-8111-111111111111',requestId:'native-fixture',status:'resolved'}}:{status:409,body:{reconcileRequired:true}};didPost();await dropped;throw Error('response lost');};lease.release();
 const answer={operation:'codex.answer',params:{id:'11111111-1111-4111-8111-111111111111'},query:{},body:{requestId:'native-fixture',decision:'once'}};
 const failed=expect(transport.requestRemote(answer)).rejects.toThrow(),nextLookup=new Map<string,number>();
 await posted;
 try{await refreshPendingRemoteOperations('direct',{nextLookup});expect(fixture.calls).toHaveLength(1);}
 finally{drop();await failed;}
 expect(await refreshPendingRemoteOperations('cloud',{nextLookup})).toHaveLength(1);expect(fixture.calls).toHaveLength(1);
 expect(await refreshPendingRemoteOperations('direct',{nextLookup})).toHaveLength(1);expect(fixture.calls.filter(c=>c.operation==='core.mutationReceipt')).toHaveLength(1);
 expect(await refreshPendingRemoteOperations('direct',{nextLookup})).toHaveLength(1);expect(fixture.calls.filter(c=>c.operation==='core.mutationReceipt')).toHaveLength(1);
 confirmed=true;nextLookup.clear();expect(await refreshPendingRemoteOperations('direct',{nextLookup})).toEqual([]);expect(fixture.calls.filter(c=>c.operation==='codex.answer')).toHaveLength(1);
});
it('routes global bootstrap and settings through the v2 peer with business HTTP blocked',async()=>{const api=await ready();await expect(api.apiServiceBootstrap()).resolves.toEqual({csrfToken:'synthetic'});await expect(api.apiPost('/api/settings',{model:'deepseek-v4-pro'})).resolves.toEqual({ok:true});expect(fixture.calls.map(c=>c.operation)).toEqual(['core.bootstrap','core.settings']);expect(fetch).not.toHaveBeenCalled();expect(api.getDirectController().snapshot).toMatchObject({version:'direct-business-v2',capabilities:{files:true}});});
it('fails an unmapped business route before fetch and refreshes established access directly',async()=>{const api=await ready();await expect(api.apiGet('/api/not-registered')).rejects.toThrow();expect(fetch).not.toHaveBeenCalled();await expect(api.apiGet('/api/mobile/access')).resolves.toMatchObject({paired:true});expect(fetch).not.toHaveBeenCalled();});
it('retains uncertain ledger identity across reload and mode switch, allowing only lookup',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport');
 const peer=api.getDirectController().captureBusiness();const original=peer.peer.requestRemote.bind(peer.peer);peer.peer.requestRemote=async call=>{if(call.operation==='core.settings'){fixture.calls.push(call);throw Error('lost result');}return original(call);};peer.release();
 const call={operation:'core.settings',params:{},query:{},body:{model:'deepseek-v4-pro'}};
 await expect(transport.requestRemote(call)).rejects.toThrow();const id=fixture.calls.at(-1).requestId;expect(id).toMatch(/^[a-f0-9-]{36}$/);
 await expect(transport.requestRemote(call)).rejects.toThrow();expect(fixture.calls.filter(c=>c.operation==='core.settings')).toHaveLength(1);
 api.getDirectController().setPreference('cloud');await expect(transport.requestRemote(call)).rejects.toThrow();expect(fetch).not.toHaveBeenCalled();
 expect((await transport.pendingRemoteMutations()).some(item=>item.requestId===id&&item.owner==='direct')).toBe(true);
});
it('fails new ledger admissions before dispatch when IndexedDB is unavailable',async()=>{const api=await ready();vi.stubGlobal('indexedDB',undefined);await expect(api.apiPost('/api/settings',{model:'deepseek-v4-flash'})).rejects.toThrow();expect(fixture.calls).toEqual([]);expect(fetch).not.toHaveBeenCalled();});
it('captures upload and download peers for their whole lifetime across a manual switch',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport');const {sha256}=await import('@noble/hashes/sha2.js');const bytes=new Uint8Array(70000).fill(7),hash=(b:Uint8Array)=>Array.from(sha256(b),v=>v.toString(16).padStart(2,'0')).join('');
 const lease=api.getDirectController().captureBusiness(),peer=lease.peer;lease.release();let transferId='',confirmed=0;const writes:number[]=[];
 peer.transfer=async command=>{if(command.kind==='upload-create'){transferId=command.metadata.id;return {status:200,body:{id:transferId,state:'uploading',confirmedBytes:0}};}if(command.kind==='upload-complete')return {status:201,body:{saved:true}};throw Error('unexpected');};
 peer.writeStream=async(id,index,block)=>{expect(id).toBe(transferId);writes.push(index);confirmed+=block.length;if(index===0)api.getDirectController().setPreference('cloud');expect(fixture.closes).toBe(0);expect(transport.getRemoteTransfers()).toEqual([expect.objectContaining({owner:'direct',kind:'upload',name:'synthetic.bin',total:70000})]);return {status:200,body:{id,state:'uploading',confirmedBytes:confirmed}};};
 expect(await transport.uploadRemote({operation:'core.uploadAttachment',params:{},query:{}},new File([bytes],'synthetic.bin'))).toMatchObject({body:{saved:true}});expect(writes).toEqual([0,1]);expect(transport.getRemoteTransfers()).toEqual([]);expect(fixture.closes).toBe(1);expect(fetch).not.toHaveBeenCalled();
 api.getDirectController().setPreference('direct');await Promise.resolve();const next=api.getDirectController().captureBusiness(),p=next.peer;next.release();let releases=0;
 p.transfer=async command=>{if(command.kind==='download-open')return {status:200,body:{id:crypto.randomUUID(),name:'synthetic.bin',mime:'application/octet-stream',size:bytes.length,version:hash(bytes),sha256:hash(bytes),blockBytes:65536}};if(command.kind==='transfer-release'){releases++;return {status:200,body:{released:true}};}throw Error('unexpected');};
 p.readStream=async(_id,index)=>{const block=bytes.slice(index*65536,(index+1)*65536);return {index,offset:index*65536,bytes:block,sha256:hash(block)};};
 const file=await transport.readRemoteFile({operation:'core.attachment',params:{id:crypto.randomUUID()},query:{}});api.getDirectController().setPreference('cloud');expect(fixture.closes).toBe(1);expect(transport.getRemoteTransfers()).toEqual([expect.objectContaining({owner:'direct',kind:'download'})]);expect(new Uint8Array(await new Response(file.stream).arrayBuffer())).toEqual(bytes);expect(transport.getRemoteTransfers()).toEqual([]);expect(releases).toBe(1);expect(fixture.closes).toBe(2);expect(fetch).not.toHaveBeenCalled();
});
it('loads a conversation thumbnail without announcing a download at any point',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport');
 const bytes=new Uint8Array([21,42]),digest=Buffer.from((await import('@noble/hashes/sha2.js')).sha256(bytes)).toString('hex');
 const lease=api.getDirectController().captureBusiness(),peer=lease.peer;lease.release();
 const announcements:string[]=[];
 const unsubscribe=transport.subscribeRemoteTransfers(()=>{announcements.push(...transport.getRemoteTransfers().map(row=>row.name));});
 peer.transfer=async command=>command.kind==='download-open'
  ?{status:200,body:{id:crypto.randomUUID(),name:'image',mime:'image/png',size:bytes.length,version:digest,sha256:digest,blockBytes:65536}}
  :{status:200,body:{released:true}};
 peer.readStream=async()=>({index:0,offset:0,bytes,sha256:digest});
 try{
  const image=await api.apiImage('/api/session-images/'+crypto.randomUUID()+'?quality=thumbnail');
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(bytes);
  expect(announcements).toEqual([]);
 }finally{unsubscribe();}
});
it('cleans a captured peer and snapshot when a malformed download manifest is refused',async()=>{
 const api=await ready(),{readRemoteFile}=await import('../src/client/remote-transport'),capture=api.getDirectController().captureBusiness(),id=crypto.randomUUID(),released:string[]=[];capture.release();
 capture.peer.transfer=async command=>{if(command.kind==='download-open')return {status:200,body:{id,size:-1}};if(command.kind==='transfer-release'){released.push(command.id);return {status:200,body:{}};}throw Error('unexpected');};
 await expect(readRemoteFile({operation:'core.attachment',params:{id:crypto.randomUUID()},query:{}})).rejects.toThrow();await Promise.resolve();expect(released).toEqual([id]);
});
it('reuses verified download ranges after a failed save while reauthorizing the file and its current version',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport'),{sha256}=await import('@noble/hashes/sha2.js'),hash=(b:Uint8Array)=>Array.from(sha256(b),v=>v.toString(16).padStart(2,'0')).join('');
 const lease=api.getDirectController().captureBusiness(),peer=lease.peer;lease.release();peer.capabilities!.downloadRanges=true;
 let bytes=new Uint8Array(2*1048576+19).fill(37),fail=true,opened=0;const requested:number[]=[];
 peer.transfer=async command=>{if(command.kind==='download-open'){opened++;const digest=hash(bytes);return {status:200,body:{id:crypto.randomUUID(),name:'resume.bin',mime:'application/octet-stream',size:bytes.length,version:digest,sha256:digest,blockBytes:65536}};}return {status:200,body:{released:true}};};
 peer.readStream=async()=>{throw Error('legacy read');};peer.readStreamRange=async(_id,index)=>{requested.push(index);if(index===16&&fail)throw Error('connection lost');const chunk=bytes.slice(index*65536,index*65536+1048576);return {index,offset:index*65536,bytes:chunk,sha256:hash(chunk)};};
 const call={operation:'core.attachment',params:{id:crypto.randomUUID()},query:{}},options={retainDownload:true};
 const first=await transport.readRemoteFile(call,options);await expect(new Response(first.stream).arrayBuffer()).rejects.toThrow('connection lost');
 fail=false;requested.length=0;const retry=await transport.readRemoteFile(call,options);expect(Buffer.compare(Buffer.from(await new Response(retry.stream).arrayBuffer()),bytes)).toBe(0);expect(requested).toEqual([16,32]);expect(opened).toBe(2);
 bytes=new Uint8Array(bytes.length).fill(38);requested.length=0;const changed=await transport.readRemoteFile(call,options);expect(Buffer.compare(Buffer.from(await new Response(changed.stream).arrayBuffer()),bytes)).toBe(0);expect(requested).toEqual([0,16,32]);
 await(await import('../src/client/document-read-cache')).documentReadCache.clear();requested.length=0;const revoked=await transport.readRemoteFile(call,options);await new Response(revoked.stream).arrayBuffer();expect(requested).toEqual([0,16,32]);expect(fetch).not.toHaveBeenCalled();
});
it('uses negotiated ranges for preview images without enabling persistent download storage',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport'),{sha256}=await import('@noble/hashes/sha2.js'),hash=(b:Uint8Array)=>Buffer.from(sha256(b)).toString('hex');
 const lease=api.getDirectController().captureBusiness(),peer=lease.peer;lease.release();peer.capabilities!.downloadRanges=true;
 const bytes=new Uint8Array(2*1048576+19).fill(42),digest=hash(bytes),requested:number[]=[];let releases=0;
 peer.transfer=async command=>{if(command.kind==='download-open')return {status:200,body:{id:crypto.randomUUID(),name:'preview.png',mime:'image/png',size:bytes.length,version:digest,sha256:digest,blockBytes:65536}};releases++;return {status:200,body:{released:true}};};
 peer.readStream=async(_id,index)=>{requested.push(index);const chunk=bytes.slice(index*65536,(index+1)*65536);return {index,offset:index*65536,bytes:chunk,sha256:hash(chunk)};};
 peer.readStreamRange=async(_id,index)=>{requested.push(index);const chunk=bytes.slice(index*65536,index*65536+1048576);return {index,offset:index*65536,bytes:chunk,sha256:hash(chunk)};};
 const file=await transport.readRemoteFile({operation:'core.attachment',params:{id:crypto.randomUUID()},query:{}});
 expect(hash(new Uint8Array(await new Response(file.stream).arrayBuffer()))).toBe(digest);
 expect(requested).toEqual([0,16,32]);expect(releases).toBe(1);
 const cache=await(await import('../src/client/document-read-cache')).documentReadCache.stats();expect(cache.bytes).toBe(0);
});
it('cloud resumes verified ranges after interruption beyond 80 MiB without replaying the prefix',async()=>{
 const api=await ready();api.getDirectController().setPreference('cloud');
 const transport=await import('../src/client/remote-transport'),{sha256}=await import('@noble/hashes/sha2.js'),hash=(b:Uint8Array)=>Array.from(sha256(b),v=>v.toString(16).padStart(2,'0')).join('');
 const bytes=new Uint8Array(81*1048576+19).fill(37),digest=hash(bytes),requested:number[]=[];let fail=true,opened=0,released=0;
 vi.stubGlobal('fetch',vi.fn(async(path:string,init?:RequestInit)=>{
  if(path.endsWith('/api/download-transfers')&&init?.method==='POST'){opened++;return Response.json({id:JSON.parse(String(init.body)).id,name:'large.bin',mime:'application/octet-stream',size:bytes.length,version:digest,sha256:digest,blockBytes:65536},{status:201});}
  if(path.endsWith('/api/download-transfers'))return Response.json({version:1,rangeBytes:1048576});
  if(init?.method==='DELETE'){released++;return new Response(null,{status:204});}
  const index=Number(path.split('/').at(-1));requested.push(index);if(fail&&index===1280)return new Response(null,{status:409});
  const part=bytes.slice(index*65536,index*65536+1048576);return new Response(part,{headers:{'Content-Length':String(part.length),'X-Cloustra-Range-Offset':String(index*65536),'X-Cloustra-Range-Sha256':hash(part)}});
 }));
 const call={operation:'core.attachment',params:{id:crypto.randomUUID()},query:{}};
 const first=await transport.readRemoteFile(call,{retainDownload:true});await expect(new Response(first.stream).arrayBuffer()).rejects.toThrow();expect(requested.at(-1)).toBe(1280);
 fail=false;requested.length=0;const resumed=await transport.readRemoteFile(call,{retainDownload:true});expect(hash(new Uint8Array(await new Response(resumed.stream).arrayBuffer()))).toBe(digest);expect(requested).toEqual([1280,1296]);expect(opened).toBe(2);expect(released).toBe(2);
},30000);
it('does not turn an uncertain direct upload into a new cloud upload',async()=>{
 const api=await ready(),{uploadRemote}=await import('../src/client/remote-transport'),capture=api.getDirectController().captureBusiness();capture.release();capture.peer.transfer=async()=>{throw Error('lost create');};
 const file=new File(['synthetic upload'],'synthetic.bin'),call={operation:'core.uploadAttachment',params:{},query:{}};
 await expect(uploadRemote(call,file)).rejects.toThrow();api.getDirectController().setPreference('cloud');await expect(uploadRemote(call,file)).rejects.toThrow();expect(fetch).not.toHaveBeenCalled();
});
it('retains the original request across module reload and missing receipts until explicit state reconciliation',async()=>{
 let api=await ready(),transport=await import('../src/client/remote-transport');const call={operation:'core.settings',params:{},query:{},body:{model:'deepseek-v4-pro'}};
 const lease=api.getDirectController().captureBusiness();lease.release();lease.peer.requestRemote=async input=>{fixture.calls.push(input);throw Error('lost');};
 await expect(transport.requestRemote(call)).rejects.toThrow();const id=fixture.calls.at(-1).requestId;api.getDirectController().dispose();vi.resetModules();api=await ready();transport=await import('../src/client/remote-transport');
 await expect(transport.requestRemote(call)).rejects.toMatchObject({requestId:id});expect(fixture.calls.filter(c=>c.operation==='core.settings')).toHaveLength(1);
 const next=api.getDirectController().captureBusiness();next.release();next.peer.requestRemote=async input=>{fixture.calls.push(input);return input.operation==='core.mutationReceipt'?{status:404,body:{state:'missing',reconcileRequired:true}}:{status:200,body:{ok:true}};};
 await expect(transport.lookupRemoteMutation(id)).rejects.toMatchObject({requestId:id});await expect(transport.requestRemote(call)).rejects.toMatchObject({requestId:id});
 await transport.reconcileRemoteMutation(id);await transport.requestRemote(call);expect(fixture.calls.filter(c=>c.operation==='core.settings')).toHaveLength(2);expect(fixture.calls.at(-1).requestId).not.toBe(id);expect(fetch).not.toHaveBeenCalled();
});
it('discards events delivered by a previous direct generation after manual reconnect',async()=>{
 const api=await ready(),{subscribeRemote}=await import('../src/client/remote-transport'),events:any[]=[];const stop=subscribeRemote(event=>events.push(event)),old=fixture.events!;
 api.getDirectController().setPreference('cloud');api.getDirectController().setPreference('direct');await Promise.resolve();old({type:'documents.changed'});fixture.events!({type:'documents.changed'});expect(events).toEqual([{type:'documents.changed'}]);stop();
});
it('never falls back to HTTP verification when the selected direct peer lacks its wire',async()=>{
 await ready();const {createLiveVerificationSession}=await import('../src/client/browser-verification-live');const session=createLiveVerificationSession(crypto.randomUUID(),crypto.randomUUID());await session.refresh();expect(session.getSnapshot().syncStatus).toBe('unavailable');expect(fetch).not.toHaveBeenCalled();session.close();
});
it('preserves an existing domain upload identity when creating its transfer',async()=>{
 const api=await ready(),{uploadRemote,prepareRemoteUpload}=await import('../src/client/remote-transport'),capture=api.getDirectController().captureBusiness(),id=(await prepareRemoteUpload({operation:'core.uploadAttachment',params:{},query:{}},new File(['test'],'synthetic.bin'))).requestId;capture.release();
 capture.peer.transfer=async command=>{expect(command.kind).toBe('upload-create');if(command.kind!=='upload-create')throw Error('unexpected');expect(command.metadata.id).toBe(id);expect(command.metadata.purpose.query.uploadId).toBe(id);return {status:200,body:{id,state:'complete',confirmedBytes:4,result:{status:201,body:{saved:true}}}};};
 await expect(uploadRemote({operation:'core.uploadAttachment',params:{},query:{uploadId:id}},new File(['test'],'synthetic.bin'))).resolves.toMatchObject({status:201});
});
it('keeps the original domain upload ID on explicit resume and fences its reconciled identity against replay',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport'),capture=api.getDirectController().captureBusiness(),id=(await transport.prepareRemoteUpload({operation:'core.uploadAttachment',params:{},query:{}},new File(['test'],'synthetic.bin'))).requestId,commands:any[]=[];capture.release();
 const call={operation:'core.uploadAttachment',params:{},query:{uploadId:id}},file=new File(['test'],'synthetic.bin');
 capture.peer.transfer=async command=>{commands.push(command);if(command.kind==='upload-create')throw Error('lost admission');if(command.kind==='upload-status')return {status:200,body:{id,state:'uploading',confirmedBytes:4}};if(command.kind==='upload-complete')return {status:201,body:{saved:true}};throw Error('unexpected');};
 await expect(transport.uploadRemote(call,file)).rejects.toThrow();await expect(transport.uploadRemote(call,file,{resumeId:id})).resolves.toMatchObject({status:201});expect(commands.map(c=>c.kind)).toEqual(['upload-create','upload-status','upload-complete']);expect(commands[0].metadata.id).toBe(id);expect(commands.slice(1).every(c=>c.id===id)).toBe(true);expect((await transport.pendingRemoteMutations()).find(row=>row.requestId===id)).toBeUndefined();
 await expect(transport.uploadRemote(call,file)).rejects.toMatchObject({requestId:id});expect(commands.map(c=>c.kind)).toEqual(['upload-create','upload-status','upload-complete','upload-status']);expect(fetch).not.toHaveBeenCalled();
});
it('captures queued direct uploads before switching and never reads the entire direct source',async()=>{
 const api=await ready(),{uploadRemote}=await import('../src/client/remote-transport'),capture=api.getDirectController().captureBusiness();capture.release();const starts:string[]=[],releases:(()=>void)[]=[];
 capture.peer.transfer=async command=>{if(command.kind!=='upload-create')throw Error('unexpected');starts.push(command.metadata.name);await new Promise<void>(resolve=>releases.push(resolve));return {status:200,body:{id:command.metadata.id,state:'complete',confirmedBytes:command.metadata.size,result:{status:201,body:{saved:true}}}};};
 const files=['one','two','three'].map(name=>new File([name],name)),whole=files.map(file=>vi.spyOn(file,'arrayBuffer').mockRejectedValue(Error('whole file forbidden'))),pending=files.map(file=>uploadRemote({operation:'core.uploadAttachment',params:{},query:{}},file));await vi.waitFor(()=>expect(starts).toHaveLength(2));api.getDirectController().setPreference('cloud');expect(fixture.closes).toBe(0);releases.shift()!();await vi.waitFor(()=>expect(starts).toHaveLength(3));for(const release of releases)release();await Promise.all(pending);expect(whole.every(spy=>spy.mock.calls.length===0)).toBe(true);expect(fetch).not.toHaveBeenCalled();expect(fixture.closes).toBe(1);
});
it('rejects an unknown supplied upload UUID without creating or dispatching any transfer',async()=>{
 const api=await ready(),{uploadRemote}=await import('../src/client/remote-transport'),capture=api.getDirectController().captureBusiness();capture.release();capture.peer.transfer=vi.fn();await expect(uploadRemote({operation:'core.uploadAttachment',params:{},query:{uploadId:crypto.randomUUID()}},new File(['test'],'unknown.bin'))).rejects.toThrow();expect(capture.peer.transfer).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();
});
it('refuses an explicit upload identity when original file metadata or bytes differ',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport'),call={operation:'core.uploadAttachment',params:{},query:{}},original=new File(['test'],'original.bin'),identity=await transport.prepareRemoteUpload(call,original),capture=api.getDirectController().captureBusiness();capture.release();capture.peer.transfer=vi.fn();for(const changed of [new File(['changed'],'original.bin'),new File(['test'],'renamed.bin'),new File(['test'],'original.bin',{type:'image/png'})])await expect(transport.uploadRemote(call,changed,{resumeId:identity.requestId})).rejects.toThrow();expect(capture.peer.transfer).not.toHaveBeenCalled();
});
it('keeps an explicitly reconciled upload ID lookup-only even if its durable server state is still uploading',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport'),call={operation:'core.uploadAttachment',params:{},query:{}},file=new File(['test'],'reconciled.bin'),identity=await transport.prepareRemoteUpload(call,file),capture=api.getDirectController().captureBusiness();capture.release();await transport.reconcileRemoteMutation(identity.requestId);const commands:string[]=[];
 capture.peer.transfer=async command=>{commands.push(command.kind);if(command.kind==='upload-status')return {status:200,body:{id:identity.requestId,state:'uploading',confirmedBytes:4}};return {status:201,body:{saved:true}};};await expect(transport.uploadRemote(call,file,{resumeId:identity.requestId})).rejects.toThrow();expect(commands).toEqual(['upload-status']);
});
it('never replaces a supplied domain upload identity with a different resume identity',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport'),call={operation:'core.uploadAttachment',params:{},query:{}},file=new File(['test'],'identity.bin'),old=await transport.prepareRemoteUpload(call,file);await transport.reconcileRemoteMutation(old.requestId);const fresh=await transport.prepareRemoteUpload(call,file),capture=api.getDirectController().captureBusiness();capture.release();capture.peer.transfer=vi.fn(async()=>({status:200,body:{id:fresh.requestId,state:'complete',confirmedBytes:4,result:{status:201,body:{saved:true}}}}));await expect(transport.uploadRemote({...call,query:{uploadId:old.requestId}},file,{resumeId:fresh.requestId})).rejects.toThrow();expect(capture.peer.transfer).not.toHaveBeenCalled();
});
it('allows read-only ledger receipt reconciliation for a raw upload without resending its bytes',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport'),call={operation:'paint.postPaintCanvas',params:{},query:{}},identity=await transport.prepareRemoteUpload(call,new File(['synthetic'],'canvas.psd'));await expect(transport.lookupRemoteMutation(identity.requestId)).resolves.toMatchObject({status:200});expect(fixture.calls.map(c=>c.operation)).toEqual(['core.mutationReceipt']);expect((await transport.pendingRemoteMutations()).some(row=>row.requestId===identity.requestId)).toBe(false);expect(fetch).not.toHaveBeenCalled();
});
it('bounds a stalled cloud file handle to 120000ms after switching to direct without changing its owner',async()=>{
 vi.useFakeTimers();const api=await ready();api.getDirectController().setPreference('cloud');const {readRemoteFile}=await import('../src/client/remote-transport'),cancel=vi.fn();let fetchSignal!:AbortSignal;
 vi.mocked(fetch).mockImplementation(async(_path,init)=>{fetchSignal=init!.signal! as AbortSignal;return new Response(new ReadableStream({pull:()=>new Promise(()=>{}),cancel}),{headers:{'Content-Length':'1'}});});
 const file=await readRemoteFile({operation:'core.attachment',params:{id:crypto.randomUUID()},query:{}}),reader=file.stream.getReader();let outcome:unknown;const pending=reader.read().catch(error=>{outcome=error;});
 try{api.getDirectController().setPreference('direct');await vi.advanceTimersByTimeAsync(119999);expect(fetchSignal.aborted).toBe(false);expect(cancel).not.toHaveBeenCalled();api.getDirectController().setPreference('cloud');await vi.advanceTimersByTimeAsync(1);expect(fetchSignal.aborted).toBe(true);await pending;expect(outcome).toMatchObject({name:'AbortError'});expect(cancel).toHaveBeenCalledOnce();expect(fetch).toHaveBeenCalledOnce();expect(fixture.calls).toEqual([]);}finally{await file.cancel();vi.useRealTimers();}
});
it('bounds a healthy retired cloud verification wire and forbids reconnect or input after its deadline',async()=>{
 vi.useFakeTimers();const api=await ready();api.getDirectController().setPreference('cloud');const {createLiveVerificationSession}=await import('../src/client/browser-verification-live');const sent:any[]=[];let opens=0;const wire:any={readyState:1,onopen:null,onmessage:null,onclose:null,onerror:null,send:(value:string)=>sent.push(JSON.parse(value)),close:vi.fn(()=>{wire.readyState=3;wire.onclose?.({code:1006});})};
 const id=crypto.randomUUID(),frame={id:crypto.randomUUID(),verificationId:id,width:480,height:800,image:'data:image/jpeg;base64,/9j/2Q=='},session=createLiveVerificationSession(crypto.randomUUID(),id,()=>{opens++;return wire;});
 try{await session.refresh();wire.onopen();wire.onmessage({data:JSON.stringify({type:'verification.ready'})});wire.onmessage({data:JSON.stringify({type:'verification.frame',frame})});session.presented(frame.id);api.getDirectController().setPreference('direct');for(let i=0;i<11;i++){await vi.advanceTimersByTimeAsync(10000);wire.onmessage({data:JSON.stringify({type:'verification.ping'})});}await vi.advanceTimersByTimeAsync(9999);expect(wire.close).not.toHaveBeenCalled();await vi.advanceTimersByTimeAsync(1);expect(wire.close).toHaveBeenCalledOnce();const count=sent.length;await session.input({kind:'click',x:10,y:20},frame.id);await session.refresh();await vi.advanceTimersByTimeAsync(30000);expect(sent).toHaveLength(count);expect(opens).toBe(1);expect(session.getSnapshot().syncStatus).toBe('paused');expect(fetch).not.toHaveBeenCalled();}finally{session.close();vi.useRealTimers();}
});
it.each(['authorization','pagehide'] as const)('immediately cancels captured cloud files and verification on %s disposal',async(disposal)=>{
 vi.useFakeTimers();const api=await ready();api.getDirectController().setPreference('cloud');const {readRemoteFile}=await import('../src/client/remote-transport'),{createLiveVerificationSession}=await import('../src/client/browser-verification-live'),cancel=vi.fn();vi.mocked(fetch).mockResolvedValue(new Response(new ReadableStream({pull:()=>new Promise(()=>{}),cancel}),{headers:{'Content-Length':'1'}}));const file=await readRemoteFile({operation:'core.attachment',params:{id:crypto.randomUUID()},query:{}}),reading=file.stream.getReader().read().catch(e=>e);
 let opens=0;const wire:any={readyState:1,send:vi.fn(),close:vi.fn(),onopen:null,onmessage:null,onclose:null,onerror:null},session=createLiveVerificationSession(crypto.randomUUID(),crypto.randomUUID(),()=>{opens++;return wire;});await session.refresh();
 try{if(disposal==='authorization')api.clearAccess();else window.dispatchEvent(new Event('pagehide'));expect(await reading).toMatchObject({name:'AbortError'});expect(cancel).toHaveBeenCalledOnce();expect(wire.close).toHaveBeenCalledOnce();await session.refresh();await vi.advanceTimersByTimeAsync(130000);expect(opens).toBe(1);expect(session.getSnapshot().syncStatus).toBe('paused');}finally{session.close();await file.cancel();vi.useRealTimers();}
});
it('releases cloud selection subscriptions when a file completes, open fails, or verification closes',async()=>{
 const api=await ready(),controller=api.getDirectController();controller.setPreference('cloud');let subscriptions=0;const subscribe=controller.subscribe;vi.spyOn(controller,'subscribe').mockImplementation(listener=>{subscriptions++;const stop=subscribe(listener);return()=>{subscriptions--;stop();};});const {readRemoteFile}=await import('../src/client/remote-transport');vi.mocked(fetch).mockResolvedValue(new Response(new Uint8Array([1]),{headers:{'Content-Length':'1'}}));const file=await readRemoteFile({operation:'core.attachment',params:{id:crypto.randomUUID()},query:{}});expect(subscriptions).toBe(1);await new Response(file.stream).arrayBuffer();expect(subscriptions).toBe(0);
 vi.mocked(fetch).mockRejectedValue(Error('unavailable'));await expect(readRemoteFile({operation:'core.attachment',params:{id:crypto.randomUUID()},query:{}})).rejects.toThrow();expect(subscriptions).toBe(0);const {createLiveVerificationSession}=await import('../src/client/browser-verification-live'),session=createLiveVerificationSession(crypto.randomUUID(),crypto.randomUUID(),()=>({readyState:1,send:()=>{},close:()=>{},onopen:null,onmessage:null,onclose:null,onerror:null}));expect(subscriptions).toBe(2);session.close();expect(subscriptions).toBe(0);session.close();expect(subscriptions).toBe(0);
});
it('fences App creation after form remount and manual channel change even when the form generates a new domain UUID',async()=>{
 let api=await ready();let app=await import('../src/client/app-workspace-mutations');
 const lease=api.getDirectController().captureBusiness();lease.release();lease.peer.requestRemote=async call=>{fixture.calls.push(call);throw Error('lost App result');};
 const makeBody=()=>({requestId:crypto.randomUUID(),name:'Preserved draft',path:'/synthetic/project',createDirectory:true});
 await expect(app.workspaceMutation('/api/workspace/projects',makeBody())).rejects.toMatchObject({code:'REMOTE_UNCERTAIN'});const id=fixture.calls.at(-1).requestId;
 api.getDirectController().dispose();vi.resetModules();api=await ready();app=await import('../src/client/app-workspace-mutations');
 await expect(app.workspaceMutation('/api/workspace/projects',makeBody())).rejects.toMatchObject({requestId:id});
 api.getDirectController().setPreference('cloud');await expect(app.workspaceMutation('/api/workspace/projects',makeBody())).rejects.toMatchObject({requestId:id,owner:'direct'});
 await expect(app.checkWorkspaceMutation(id)).rejects.toMatchObject({requestId:id});
 expect(fixture.calls.filter(call=>call.operation==='workspace.createProject')).toHaveLength(1);expect(fetch).not.toHaveBeenCalled();
});
it.each([
 ['Text/Plain; charset=utf-8','text/plain'],['application/json; charset="utf-8"','application/json'],
 ['image/png; broken','application/octet-stream'],['image/png, text/html','application/octet-stream'],
 ['text/html; charset=utf-8','text/html'],['text/plain; charset="bad\r\nvalue"','application/octet-stream'],
])('normalizes only valid declared HTTP MIME %s without trusting the filename',async(declared,expected)=>{
 const api=await ready();api.getDirectController().setPreference('cloud');const bytes=new Uint8Array([1,2,3]);
 vi.mocked(fetch).mockResolvedValue(new Response(bytes,{headers:{'Content-Type':declared.replace(/[\r\n]/g,'\u0001'),'Content-Length':'3','Content-Disposition':'attachment; filename="picture.png"'}}));
 const file=await(await import('../src/client/remote-transport')).readRemoteFile({operation:'core.attachment',params:{id:crypto.randomUUID()},query:{}});expect(file.mime).toBe(expected);expect(new Uint8Array(await new Response(file.stream).arrayBuffer())).toEqual(bytes);
});
it('keeps routine refresh as current-state reconciliation after success and response loss without a pending journal identity',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport'),call={operation:'documents.postCodexSessionsByThreadIdDocumentsRefresh',params:{threadId:crypto.randomUUID()},query:{},body:{}};
 const capture=api.getDirectController().captureBusiness();capture.release();let count=0;capture.peer.requestRemote=async value=>{fixture.calls.push(value);if(++count===2)throw Error('lost refresh response');return {status:200,body:{items:[]}};};
 expect((await transport.requestRemote(call)).status).toBe(200);await expect(transport.requestRemote(call)).rejects.toThrow('lost refresh response');expect((await transport.requestRemote(call)).status).toBe(200);
 expect(fixture.calls).toHaveLength(3);expect(fixture.calls.every(value=>value.requestId===undefined)).toBe(true);expect(await transport.pendingRemoteMutations()).toEqual([]);
});
it.each((['cloud','direct'] as const).flatMap(mode=>(['Preview','Resolve'] as const).map(operation=>[mode,operation] as const)))('allows reopening a disposable file %s %s after a lost response without a pending write',async(mode,operation)=>{
 const api=await ready(),transport=await import('../src/client/remote-transport');
 const call={operation:'documents.postCodexSessionsByThreadIdDocuments'+operation,params:{threadId:crypto.randomUUID()},query:{},body:{path:'/synthetic/SKILL.md'}};
 let attempts=0;const read=async()=>{if(++attempts===1)throw Error('lost preview response');return {status:200,body:{name:'SKILL.md',kind:'file',textKind:'md'}};};
 if(mode==='cloud'){api.getDirectController().setPreference('cloud');vi.mocked(fetch).mockImplementation(async()=>{const result=await read();return Response.json(result.body,{status:result.status});});}
 else{const capture=api.getDirectController().captureBusiness();capture.release();capture.peer.requestRemote=read;}
 await expect(transport.requestRemote(call)).rejects.toThrow('lost preview response');
 expect(attempts).toBe(1);expect(await transport.pendingRemoteMutations()).toEqual([]);
 await expect(transport.requestRemote(call)).resolves.toMatchObject({status:200,body:{name:'SKILL.md'}});
 expect(attempts).toBe(2);expect(await transport.pendingRemoteMutations()).toEqual([]);
});
it.each((['cloud','direct'] as const).flatMap(mode=>(['preview','resolve'] as const).map(action=>[mode,action] as const)))('reads documents over %s %s on a legacy host without a persistent write identity',async(mode,action)=>{
 const api=await ready(),transport=await import('../src/client/remote-transport'),ids:string[]=[];
 const read=(id:unknown)=>{if(typeof id!=='string')return {status:400,body:{error:'Legacy host requires an envelope ID'}};ids.push(id);return {status:200,body:{read:ids.length}};};
 if(mode==='cloud'){api.getDirectController().setPreference('cloud');vi.mocked(fetch).mockImplementation(async(_path,init)=>{const result=read(new Headers(init?.headers).get('X-Butler-Request-Id'));return Response.json(result.body,{status:result.status});});}
 else{const capture=api.getDirectController().captureBusiness();capture.release();capture.peer.requestRemote=async call=>read(call.requestId);}
 vi.stubGlobal('indexedDB',undefined); // Safe reads must not depend on write-journal admission.
 const path=`/api/uw/codex/sessions/${crypto.randomUUID()}/documents/${action}`;
 await expect(api.apiPost(path,{path:'/synthetic/SKILL.md'})).resolves.toEqual({read:1});
 await expect(api.apiPost(path,{path:'/synthetic/SKILL.md'})).resolves.toEqual({read:2});
 expect(ids).toHaveLength(2);expect(new Set(ids).size).toBe(2);for(const id of ids)expect(id).toMatch(/^[a-f0-9-]{36}$/);
 vi.stubGlobal('indexedDB',new IDBFactory());expect(await transport.pendingRemoteMutations()).toEqual([]);
});
it.each([
 ['documents.postCodexSessionsByThreadIdDocumentsByDocIdMembership',{threadId:'11111111-1111-4111-8111-111111111111',docId:'22222222-2222-4222-8222-222222222222'},{member:false}],
 ['browser.postBrowserJobsByIdStop',{id:'11111111-1111-4111-8111-111111111111'},{expectedTurnId:'turn'}],
])('does not bypass a legacy unknown write when %s opts into display pages',async(operation,params,body)=>{
 const api=await ready(),transport=await import('../src/client/remote-transport'),capture=api.getDirectController().captureBusiness();capture.release();capture.peer.requestRemote=async call=>{fixture.calls.push(call);throw Error('lost original response');};
 const call={operation,params,query:{},body};await expect(transport.requestRemote(call)).rejects.toThrow();await expect(transport.requestRemote({...call,query:{pages:'true'}})).rejects.toThrow();expect(fixture.calls).toHaveLength(1);api.getDirectController().setPreference('cloud');await expect(transport.requestRemote({...call,query:{pages:'true'}})).rejects.toThrow();expect(fetch).not.toHaveBeenCalled();expect(await transport.pendingRemoteMutations()).toHaveLength(1);
});
it.each(['cloud','direct'])('negotiates bootstrap only for the preceding strict v2 read schema over %s',async(mode)=>{
 const api=await ready(),paths:string[]=[];
 if(mode==='cloud'){api.getDirectController().setPreference('cloud');vi.mocked(fetch).mockImplementation(async path=>{paths.push(String(path));return Response.json(String(path).includes('pages=')?{error:'请求参数不正确。'}:{csrfToken:'legacy-v2'},{status:String(path).includes('pages=')?400:200});});}
 else{const capture=api.getDirectController().captureBusiness();capture.release();capture.peer.requestRemote=async call=>{paths.push(JSON.stringify(call.query));return call.query.pages?{status:400,body:{error:'请求参数不正确。'}}:{status:200,body:{csrfToken:'legacy-v2'}};};}
 await expect(api.apiServiceBootstrap()).resolves.toEqual({csrfToken:'legacy-v2'});expect(paths).toHaveLength(2);if(mode==='direct')expect(fetch).not.toHaveBeenCalled();
});
it('does not mark a fresh locally refused ledger call unknown or release an older unknown fence',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport'),capture=api.getDirectController().captureBusiness();capture.release();let attempts=0;
 capture.peer.requestRemote=async()=>{attempts++;throw Object.assign(Error('not dispatched'),{status:429,notDispatched:true});};const call={operation:'core.settings',params:{},query:{},body:{model:'deepseek-v4-pro'}};
 await expect(transport.requestRemote(call)).rejects.toMatchObject({notDispatched:true});expect(await transport.pendingRemoteMutations()).toEqual([]);
 capture.peer.requestRemote=async()=>{attempts++;throw Error('lost result');};await expect(transport.requestRemote(call)).rejects.toMatchObject({code:'REMOTE_UNCERTAIN'});
 capture.peer.requestRemote=async()=>{attempts++;throw Object.assign(Error('not dispatched'),{status:429,notDispatched:true});};await expect(transport.requestRemote(call)).rejects.toMatchObject({code:'REMOTE_UNCERTAIN'});expect(attempts).toBe(2);expect(await transport.pendingRemoteMutations()).toHaveLength(1);
});
it('keeps the selected Session when a public image upload starts on HTTPS',async()=>{
 const api=await ready();api.getDirectController().setPreference('cloud');
 const threadId=crypto.randomUUID(),imageId=crypto.randomUUID(),file=new File(['image'],'image.png',{type:'image/png'});
 const attachment={id:imageId,name:file.name,mimeType:file.type,size:file.size,url:'/api/attachments/'+imageId};
 let uploadId='',storedThread:unknown;
 vi.mocked(fetch).mockImplementation(async(path,init)=>{
  if(String(path).endsWith('/capabilities'))return Response.json({sessionFiles:true,preparedInputs:true});
  if(String(path).endsWith('/api/upload-transfers')){
   const metadata=JSON.parse(String(init?.body));uploadId=metadata.id;storedThread=metadata.threadId;
   return Response.json({id:uploadId,status:'uploading',nextIndex:0,receivedBytes:0});
  }
  if(String(path).endsWith('/chunks/0'))return Response.json({id:uploadId,status:'uploading',nextIndex:1,receivedBytes:file.size});
  if(String(path).endsWith('/complete'))return Response.json({id:uploadId,status:'complete',nextIndex:1,receivedBytes:file.size,attachment});
  throw Error('Unexpected route');
 });
 expect(await api.uploadCodexImage(file,undefined,undefined,threadId)).toEqual(attachment);
 expect(storedThread).toBe(threadId);
});
it('keeps a WebSocket-owned upload pending when only HTTP is available',async()=>{
 const api=await ready();api.getDirectController().setPreference('cloud');
 const transport=await import('../src/client/remote-transport'),journal=await import('../src/client/remote-mutation-journal'),{sha256}=await import('@noble/hashes/sha2.js');
 const bytes=new TextEncoder().encode('pending websocket file'),file=new File([bytes],'ws-pending.txt',{type:'text/plain'}),call={operation:'core.uploadAttachment',params:{},query:{}};
 const content={size:file.size,sha256:Array.from(sha256(bytes),value=>value.toString(16).padStart(2,'0')).join(''),name:file.name,mime:file.type};
 const ownership=await journal.admitRemote(call,'cloud','upload',content);await journal.cloudUploadBackend(ownership.entry,'websocket',true);
 await expect(transport.uploadRemote(call,file,{resumeId:ownership.entry.requestId})).rejects.toMatchObject({code:'REMOTE_UNCERTAIN',requestId:ownership.entry.requestId});
 expect(fetch).not.toHaveBeenCalled();expect(await journal.readRemoteOwnership(ownership.entry.requestId)).toMatchObject({pending:true,owner:'cloud'});
});
it('keeps direct ownership when a cloud WebSocket capability is also present',async()=>{
 const api=await ready(),wire=await import('../src/client/session-sync-socket');
 const socket=Object.assign(new EventTarget(),{readyState:1,bufferedAmount:0,send:vi.fn(),close(){}}) as unknown as WebSocket;
 const detach=wire.attachSessionSyncSocket(socket,()=>{});socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'sync.transport',version:1,operations:['codex.interactions'],files:true})}));
 try{expect(await api.apiGet('/api/apps/codex/sessions/11111111-1111-4111-8111-111111111111/interactions')).toEqual({ok:true});expect(fixture.calls.at(-1)).toMatchObject({operation:'codex.interactions'});expect(socket.send).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();}finally{detach();}
});

it('uses negotiated MiB ranges while retaining the original upload identity and finalizes only after confirmation',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport'),capture=api.getDirectController().captureBusiness();capture.release();
 capture.peer.capabilities!.uploadRanges=true;const ranges:number[]=[],commands:string[]=[];let id='';
 capture.peer.transfer=async command=>{commands.push(command.kind);if(command.kind==='upload-create'){id=command.metadata.id;return {status:200,body:{id,state:'uploading',confirmedBytes:0}};}expect(ranges).toEqual([1048576,1048576,19]);return {status:201,body:{saved:true}};};
 capture.peer.writeStream=async(uploadId,index,bytes)=>{expect(uploadId).toBe(id);ranges.push(bytes.length);return {status:200,body:{id,state:'uploading',confirmedBytes:index*65536+bytes.length}};};
 expect(await transport.uploadRemote({operation:'core.uploadAttachment',params:{},query:{}},new File([new Uint8Array(2*1048576+19)],'large.bin'))).toMatchObject({status:201});expect(commands).toEqual(['upload-create','upload-complete']);expect(fetch).not.toHaveBeenCalled();
});

it.each(['cloud','direct'] as const)('completes an explicit UW submit on its original %s connection after verifying the old fence',async owner=>{
 const api=await ready(),transport=await import('../src/client/remote-transport');
 const threadId='11111111-1111-4111-8111-111111111111',requestId='async:'+'a'.repeat(64),qid='question-1';
 const call={operation:'codex.answer',params:{id:threadId},query:{},body:{requestId,answers:{[qid]:['A']}}};
 const writes:string[]=[];
 let historyReady=false,accepted=false;
 const handle=(operation:string,id?:string)=>{
  if(operation==='codex.answer'){
   writes.push(id!);
   if(writes.length===1)throw Error('lost response');
   return {status:200,body:{threadId,requestId,status:'resolved'}};
  }
  if(operation==='core.mutationReceipt')return {status:409,body:{reconcileRequired:true,state:'uncertain'}};
  if(operation==='codex.interactions')return {status:200,body:{threadId,source:'history',warning:historyReady?undefined:'history incomplete',questionHistory:[{threadId,id:requestId,kind:'question',sourceItemId:'native-source',questions:[{id:qid}],answers:{},state:'unanswered',responding:false,...(accepted?{deliveryStatus:'submitting'}:{})}]}};
  throw Error('unexpected read '+operation);
 };
 if(owner==='direct'){
  const lease=api.getDirectController().captureBusiness();lease.peer.requestRemote=async c=>handle(c.operation,c.requestId);lease.release();
 }else{
  api.getDirectController().setPreference('cloud');
  vi.stubGlobal('fetch',vi.fn(async(input,init)=>{
   const path=String(input);
   const op=path.includes('/interactions/answer')?'codex.answer':path.includes('/interactions?')?'codex.interactions':'core.mutationReceipt';
   const r=handle(op,new Headers(init?.headers).get('X-Butler-Request-Id')??undefined);
   return Response.json(r.body,{status:r.status});
  }));
 }
 await expect(transport.requestRemote(call)).rejects.toThrow();
 await expect(transport.requestRemote(call)).rejects.toThrow();
 expect(await transport.pendingRemoteMutations()).toHaveLength(1);
 historyReady=true;accepted=true;
 await expect(transport.requestRemote(call)).rejects.toThrow();
 expect(await transport.pendingRemoteMutations()).toHaveLength(1);
 accepted=false;
 expect(writes).toHaveLength(1);
 expect(await transport.requestRemote(call)).toMatchObject({status:200,body:{status:'resolved'}});
 expect(await transport.pendingRemoteMutations()).toHaveLength(0);
 expect(writes).toHaveLength(2);expect(new Set(writes).size).toBe(2);
});

async function cloudComposer(){
 const api=await ready();api.getDirectController().setPreference('cloud');
 const wire=await import('../src/client/session-sync-socket'),files=await import('../src/client/session-file-socket');
 const socket=Object.assign(new EventTarget(),{readyState:1,bufferedAmount:0,send:vi.fn(),close(){}}) as unknown as WebSocket;
 const detach=wire.attachSessionSyncSocket(socket,()=>{});
 socket.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({type:'sync.transport',version:1,operations:['codex.interactions'],files:true})}));
 const written:Uint8Array[]=[],controller=new AbortController(),close=vi.fn(()=>controller.abort()),commands:string[]=[];
 const peer={signal:controller.signal,capabilities:{files:true,downloadRanges:true,uploadRanges:true,uploadWindow:2},close,
  transfer:async(c:any)=>{commands.push(c.kind);return c.kind==='upload-create'?{status:200,body:{state:'uploading',id:c.metadata.id,confirmedBytes:0}}:{status:201,body:{saved:true}};},
  writeStream:async(id:string,index:number,bytes:Uint8Array)=>{written.push(bytes);return {status:200,body:{id,state:'uploading',confirmedBytes:index*65536+bytes.length}};},
  readStream:vi.fn(),readStreamRange:vi.fn()} as const;
 const open=vi.spyOn(files,'openSessionFileSocket').mockResolvedValue(peer);
 const transport=await import('../src/client/remote-transport');
 return {api,detach,open,peer,commands,written,transport};
}
it('warms one exclusive file connection without transferring anything and reads a composer image only once',async()=>{
 const {transport,detach,open,peer,commands,written}=await cloudComposer();
 const bytes=new Uint8Array(1454777).fill(63),file=new File([bytes],'photo.png',{type:'image/png'});
 const slices=vi.spyOn(file,'slice'),read=vi.spyOn(file,'arrayBuffer');
 try{
  transport.warmComposerUpload();transport.warmComposerUpload();
  expect(open).toHaveBeenCalledTimes(1);expect(commands).toEqual([]);
  await transport.uploadRemote({operation:'core.uploadCodexImage',params:{},query:{}},file);
  expect(open).toHaveBeenCalledTimes(1);expect(commands).toEqual(['upload-create','upload-complete']);
  expect(Buffer.concat(written).equals(bytes)).toBe(true);
  expect(read).toHaveBeenCalledTimes(1);expect(slices).not.toHaveBeenCalled();expect(peer.close).toHaveBeenCalledOnce();
 }finally{detach();open.mockRestore();}
});
it('starts reading during a cold file handshake and preserves cancellation before creating a transfer',async()=>{
 const {transport,detach,open,peer,commands}=await cloudComposer(),cancel=new AbortController();
 let finish!:(p:typeof peer)=>void;
 open.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 const file=new File(['sample'],'photo.png',{type:'image/png'}),read=vi.spyOn(file,'arrayBuffer');
 try{
  const pending=transport.uploadRemote({operation:'core.uploadCodexImage',params:{},query:{}},file,{signal:cancel.signal});
  await Promise.resolve();const started=read.mock.calls.length;
  cancel.abort();finish(peer);await expect(pending).rejects.toMatchObject({name:'AbortError'});
  await vi.waitFor(()=>expect(peer.close).toHaveBeenCalled());
  expect(commands).toEqual([]);expect(started).toBe(1);
 }finally{detach();open.mockRestore();}
});
it('discards idle handshakes on page exit, expiry and access change',async()=>{
 const {api,transport,detach,open,peer,commands}=await cloudComposer();
 try{
  vi.useFakeTimers();
  const fresh=()=>{const abort=new AbortController();return {...peer,signal:abort.signal,close:vi.fn(()=>abort.abort())};};
  const second=fresh(),third=fresh();
  open.mockResolvedValueOnce(peer).mockResolvedValueOnce(second).mockResolvedValueOnce(third);
  transport.warmComposerUpload();await vi.advanceTimersByTimeAsync(44000);expect(peer.close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);expect(peer.close).toHaveBeenCalledOnce();
  transport.warmComposerUpload();await vi.advanceTimersByTimeAsync(1);expect(second.close).not.toHaveBeenCalled();
  window.dispatchEvent(new Event('pagehide'));await vi.advanceTimersByTimeAsync(1);expect(second.close).toHaveBeenCalledOnce();
  transport.warmComposerUpload();await vi.advanceTimersByTimeAsync(1);expect(third.close).not.toHaveBeenCalled();
  api.cancelRemoteTransfers();await vi.advanceTimersByTimeAsync(1);expect(third.close).toHaveBeenCalledOnce();expect(commands).toEqual([]);
 }finally{vi.useRealTimers();detach();open.mockRestore();}
});
it('prepares capabilities once for the active composer without sending any file data',async()=>{
 const {api,commands,open,detach}=await cloudComposer();
 try{
  const id=crypto.randomUUID();
  vi.mocked(fetch).mockResolvedValue(Response.json({sessionFiles:true,preparedInputs:true}));
  api.prepareComposerUpload(id);api.prepareComposerUpload(id);
  await vi.waitFor(()=>expect(fetch).toHaveBeenCalledOnce());
  expect(String(vi.mocked(fetch).mock.calls[0][0])).toContain('/'+id+'/documents/inputs/capabilities');
  expect(await api.sessionFilesAvailable(id)).toBe(true);expect(fetch).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledOnce();expect(commands).toEqual([]);
 }finally{api.cancelRemoteTransfers();detach();open.mockRestore();}
});
it('keeps clipboard upload identity on a file peer and uses an authenticated POST for the cloud download fallback',async()=>{
 const api=await ready(),transport=await import('../src/client/remote-transport');
 const {boardPayload}=await import('../src/shared/clipboard');
 const {validateRemoteCall}=await import('../src/shared/remote/registry');
 const id=crypto.randomUUID(),lease=api.getDirectController().captureBusiness(),peer=lease.peer;
 lease.release();
 peer.transfer=async command=>{
  if(command.kind==='upload-create'){
   const {metadata}=command;
   expect(metadata.id).not.toBe(id);
   expect(validateRemoteCall(metadata.purpose)).toMatchObject({operation:'clipboard.boardUpload',query:{requestId:id,uploadId:metadata.id}});
   return {status:200,body:{id:metadata.id,state:'uploading',confirmedBytes:0}};
  }
  if(command.kind==='upload-complete')return {status:200,body:{saved:true}};
  throw Error('unexpected transfer');
 };
 peer.writeStream=async(transferId,_index,bytes)=>({status:200,body:{id:transferId,state:'uploading',confirmedBytes:bytes.length}});
 const file=boardPayload('',[new File(['xyz'],'a.txt')]);
 const signal=new AbortController().signal;
 expect(await api.uploadClipboardBatch(file,id,signal)).toEqual({saved:true});
 api.getDirectController().setPreference('cloud');
 const fallback=vi.fn(async()=>new Response('xyz',{headers:{'Content-Length':'3','Content-Type':'application/octet-stream'}}));
 vi.stubGlobal('fetch',fallback);
 const result=await transport.readRemoteFile({operation:'clipboard.boardFile',params:{id},query:{},body:{}});
 expect(await new Response(result.stream).text()).toBe('xyz');
 expect(fallback).toHaveBeenCalledWith(expect.stringContaining('/api/clipboard/board/items/'+id),expect.objectContaining({
  method:'POST',body:'{}',headers:expect.objectContaining({'X-Butler-Token':'synthetic'}),
 }));
});
