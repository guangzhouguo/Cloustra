import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {IDBFactory} from 'fake-indexeddb';
beforeEach(()=>{vi.resetModules();vi.stubGlobal('indexedDB',new IDBFactory());});
afterEach(()=>vi.unstubAllGlobals());
const call={operation:'core.settings',params:{},query:{},body:{model:'synthetic'}};
it('prunes confirmed history beyond 10000 lifetime admissions but preserves every unresolved fence',async()=>{
 const j=await import('../src/client/remote-mutation-journal'),{IndexedDbRoutingJournal}=await import('../src/client/routing-journal'),{directBrowserScope}=await import('../src/client/message-route');const first=await j.admitRemote(call,'cloud');
 const completed=Array.from({length:10001},()=>({...first.entry,requestId:crypto.randomUUID(),pending:false,settledAt:Date.now()})),pending={...first.entry,requestId:crypto.randomUUID()};
 const db=new IndexedDbRoutingJournal(),key=`butler:remote-ownership-v2:${directBrowserScope()}`;await db.transact(key,()=>({value:[pending,...completed],result:null}));
 const next=await j.admitRemote({...call,body:{model:'new paint save'}},'cloud');expect(next.admitted).toBe(true);const rows=await db.read(key) as any[];expect(rows.filter(r=>!r.pending)).toHaveLength(512);expect(rows.find(r=>r.requestId===pending.requestId)).toEqual(pending);
 await expect(j.admitRemote({...call,requestId:completed[0].requestId},'cloud')).rejects.toThrow();expect((await j.admitRemote(call,'direct')).entry.owner).toBe('cloud');
});
it('expires only completed metadata after seven days and refuses an absent supplied identity',async()=>{
 const j=await import('../src/client/remote-mutation-journal');const old=await j.admitRemote(call,'cloud');await j.reconcileRemoteMutation(old.entry.requestId);vi.spyOn(Date,'now').mockReturnValue(Date.now()+7*86400000+1);
 await j.admitRemote({...call,body:{model:'new'}},'cloud');expect(await j.readRemoteOwnership(old.entry.requestId)).toBeUndefined();await expect(j.admitRemote({...call,requestId:old.entry.requestId},'cloud')).rejects.toThrow();vi.restoreAllMocks();
});
it('never applies a completed-history cap or expiry to unresolved rows, including after reload',async()=>{
 let j=await import('../src/client/remote-mutation-journal');const first=await j.admitRemote(call,'cloud'),{IndexedDbRoutingJournal}=await import('../src/client/routing-journal'),{directBrowserScope}=await import('../src/client/message-route');const pending=Array.from({length:10001},()=>({...first.entry,requestId:crypto.randomUUID()}));await new IndexedDbRoutingJournal().transact(`butler:remote-ownership-v2:${directBrowserScope()}`,()=>({value:pending,result:null}));vi.resetModules();j=await import('../src/client/remote-mutation-journal');await j.admitRemote({...call,body:{model:'new'}},'cloud');expect(await j.pendingRemoteMutations()).toHaveLength(10002);expect((await j.admitRemote({...call,requestId:pending[0].requestId},'direct')).entry.owner).toBe('cloud');
});
it('does not turn a pending pre-correction upload fingerprint into a new intent after metadata hashing changes',async()=>{
 const j=await import('../src/client/remote-mutation-journal'),{IndexedDbRoutingJournal}=await import('../src/client/routing-journal'),{directBrowserScope}=await import('../src/client/message-route'),{sha256}=await import('@noble/hashes/sha2.js');const upload={operation:'core.uploadAttachment',params:{},query:{}},content={size:4,sha256:'a'.repeat(64)},first=await j.admitRemote(upload,'cloud','upload',content);
 const canonical=(value:any):any=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,canonical(v)])):value;
 const hash=Array.from(sha256(new TextEncoder().encode(JSON.stringify(canonical({...upload,content})))),n=>n.toString(16).padStart(2,'0')).join('');const legacy={...first.entry,fingerprint:hash};delete legacy.prepared;await new IndexedDbRoutingJournal().transact(`butler:remote-ownership-v2:${directBrowserScope()}`,()=>({value:[legacy],result:null}));
 await expect(j.admitRemote(upload,'cloud','upload',{...content,name:'original.bin',mime:'application/octet-stream'})).rejects.toThrow();expect(await j.pendingRemoteMutations()).toHaveLength(1);
});
it('does not extend completed retention when the same receipt is reconciled again',async()=>{
 const j=await import('../src/client/remote-mutation-journal'),created=Date.now(),first=await j.admitRemote(call,'cloud');await j.reconcileRemoteMutation(first.entry.requestId);vi.spyOn(Date,'now').mockReturnValue(created+6*86400000);await j.reconcileRemoteMutation(first.entry.requestId);vi.mocked(Date.now).mockReturnValue(created+8*86400000);expect(await j.readRemoteOwnership(first.entry.requestId)).toBeUndefined();vi.restoreAllMocks();
});
it('retires only obsolete disposable-preview write fences in the current computer scope after reload',async()=>{
 let j=await import('../src/client/remote-mutation-journal');const first=await j.admitRemote(call,'cloud');
 const {IndexedDbRoutingJournal}=await import('../src/client/routing-journal'),{directBrowserScope}=await import('../src/client/message-route'),db=new IndexedDbRoutingJournal(),key=`butler:remote-ownership-v2:${directBrowserScope()}`;
 const preview='documents.postCodexSessionsByThreadIdDocumentsPreview';
 const cloud={...first.entry,requestId:crypto.randomUUID(),operation:preview},direct={...cloud,requestId:crypto.randomUUID(),owner:'direct' as const},lookup={...cloud,requestId:crypto.randomUUID(),operation:'documents.postCodexSessionsByThreadIdDocumentsResolve'};
 const upload={...cloud,requestId:crypto.randomUUID(),kind:'upload' as const},unknown={...cloud,requestId:crypto.randomUUID(),operation:'future.unknownWrite'},otherRead={...cloud,requestId:crypto.randomUUID(),operation:'core.bootstrap'};
 const retained=[first.entry,upload,unknown,otherRead];await db.transact(key,()=>({value:[cloud,direct,lookup,...retained],result:null}));
 const otherKey=key+'-another-computer';await db.transact(otherKey,()=>({value:[cloud],result:null}));
 vi.resetModules();j=await import('../src/client/remote-mutation-journal');expect(await j.pendingRemoteMutations()).toEqual(retained);
 const saved=await db.read(key) as any[];
 for(const old of [cloud,direct,lookup])expect(saved.find(row=>row.requestId===old.requestId)).toMatchObject({...old,pending:false,prepared:false,settledAt:expect.any(Number)});
 for(const row of retained)expect(saved.find(saved=>saved.requestId===row.requestId)).toEqual(row);
 expect(await db.read(otherKey)).toEqual([cloud]);expect(await j.pendingRemoteMutations()).toEqual(retained);expect(await db.read(key)).toEqual(saved);
});

it('claims a verified UW retry only once across concurrent submissions',async()=>{
 const j=await import('../src/client/remote-mutation-journal');
 const call={operation:'codex.answer',params:{id:'thread'},query:{},body:{requestId:'async:'+'a'.repeat(64),answers:{q:['A']}}};
 const {entry}=await j.admitRemote(call,'cloud'),original={...call,requestId:entry.requestId};
 expect(await j.renewVerifiedQuestionAnswer(original,'direct')).toBeNull();
 const attempts=await Promise.all([j.renewVerifiedQuestionAnswer(original,'cloud'),j.renewVerifiedQuestionAnswer(original,'cloud')]);
 expect(attempts.filter(Boolean)).toHaveLength(1);
 expect((await j.pendingRemoteMutations()).map(row=>row.requestId)).toEqual(attempts.filter(Boolean));
});
