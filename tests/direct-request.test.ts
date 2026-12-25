import {beforeEach,expect,it} from 'vitest';
import {mapDirectOperation} from '../src/client/direct-request';
import {MessageRoutes,ReceiptBatches,IndexedDbRoutingJournal,type RoutingJournal} from '../src/client/message-route';
import {IDBFactory} from 'fake-indexeddb';
let journal:IndexedDbRoutingJournal;beforeEach(()=>{journal=new IndexedDbRoutingJournal(new IDBFactory());});
const memoryStorage=()=>{const data=new Map<string,string>();return {getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>{data.set(key,value);}};};
const thread='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000002';
it('maps only exact session operations with strict methods, query keys and bodies',async()=>{
 expect(mapDirectOperation('/api/bootstrap','GET')).toEqual({type:'bootstrap'});
 expect(mapDirectOperation('/api/apps/codex/sessions?limit=20','GET')).toEqual({type:'sessions',query:{limit:'20'}});
 expect(mapDirectOperation(`/api/apps/codex/sessions/${thread}/messages`,'POST',{requestId:id,text:'你好'})).toEqual({type:'send',sessionId:thread,request:{requestId:id,text:'你好'}});
 for(const path of ['/api/apps/zcode/sessions','/api/apps/codex/sessions?limit=2&limit=3','/api/apps/codex/sessions?other=1','/api/bootstrap?x=1','/api/bootstrap/','https://evil/api/bootstrap',`/api/apps/codex/sessions/${thread}/documents`])expect(mapDirectOperation(path,'GET')).toBeNull();
 expect(mapDirectOperation('/api/bootstrap','POST')).toBeNull();
 expect(mapDirectOperation(`/api/apps/codex/sessions/${thread}/messages`,'POST',{requestId:id,text:'x',accessMode:'local'})).toBeNull();
});
it('retains original logical owner and request id across switch and reload, without content',async()=>{
 const data=new Map<string,string>(),storage={getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>{data.set(k,v);}};
 const first=new MessageRoutes('computerA',storage,journal);expect(await first.claim(thread,id,'cloud')).toBe(true);expect(await first.claim(thread,id,'host')).toBe(false);
 const reloaded=new MessageRoutes('computerA',storage,journal);await reloaded.refresh();expect(reloaded.owner(thread,id)).toBe('cloud');expect(await reloaded.claim(thread,id,'host')).toBe(false);
 expect(new MessageRoutes('computerB',storage,journal).owner(thread,id)).toBeUndefined();
 expect([...data.values()].join('')).not.toContain('你好');expect(reloaded.ids(thread,'cloud')).toEqual([id]);
});
it('retains accepted and unknown owners, retires terminal receipts only after UI reconciliation and keeps reload tombstones',async()=>{
 const data=new Map<string,string>(),storage={getItem:(k:string)=>data.get(k)??null,setItem:(k:string,v:string)=>{data.set(k,v);}};
 const routes=new MessageRoutes('terminal',storage,journal);await routes.claim(thread,id,'cloud');await routes.reconcile([{threadId:thread,requestId:id,status:'accepted'}]);expect(routes.ids(thread)).toEqual([id]);
 await routes.reconcile([{threadId:thread,requestId:id,status:'completed'}]);expect(routes.ids(thread)).toEqual([]);
 const reload=new MessageRoutes('terminal',storage,journal);await reload.refresh();expect(reload.owner(thread,id)).toBe('cloud');expect(await reload.claim(thread,id,'host')).toBe(false);
});
it('never evicts unknown ownership to make room for another write',async()=>{
 const routes=new MessageRoutes('full',memoryStorage(),journal);for(let i=0;i<2000;i++)await routes.claim(thread,`00000000-0000-4000-8000-${i.toString(16).padStart(12,'0')}`,'host');
 await expect(routes.claim(thread,'00000000-0000-4000-8000-ffffffffffff','cloud')).rejects.toThrow('核对');expect(routes.owner(thread,'00000000-0000-4000-8000-000000000000')).toBe('host');
// This checks capacity and preservation across 2000 real transactions, not throughput.
},15000);
it('bounds only settled tombstones and never retires unknown or merely accepted work',async()=>{
 const routes=new MessageRoutes('fifo',memoryStorage(),journal);await routes.claim(thread,id,'host');
 for(const status of ['queued','submitting','accepted','running','delivery_unknown'] as const)await routes.reconcile([{threadId:thread,requestId:id,status}]);
 for(let i=0;i<257;i++){const rid=`10000000-0000-4000-8000-${i.toString(16).padStart(12,'0')}`;await routes.claim(thread,rid,'cloud');await routes.reconcile([{threadId:thread,requestId:rid,status:'cancelled'}]);}
 expect(routes.owner(thread,id)).toBe('host');expect(routes.ids(thread)).toEqual([id]);expect(routes.owner(thread,'10000000-0000-4000-8000-000000000000')).toBeUndefined();expect(routes.owner(thread,'10000000-0000-4000-8000-000000000100')).toBe('cloud');
});

it.each(['missing','read','write','quota'] as const)('refuses failed IndexedDB %s admission without a phantom and recovers atomically',async failure=>{
 const storage=memoryStorage();let broken=true;const port:RoutingJournal={read:async key=>{if(broken)throw Error(failure);return journal.read(key);},transact:async(key,change)=>{if(broken)throw new DOMException('denied',failure==='quota'?'QuotaExceededError':'SecurityError');return journal.transact(key,change);}};
 const routes=new MessageRoutes('denied',storage,port);await expect(routes.claim(thread,id,'cloud')).rejects.toThrow('存储');expect(routes.owner(thread,id)).toBeUndefined();await expect(new MessageRoutes('denied',storage,port).claim(thread,id,'host')).rejects.toThrow('存储');broken=false;expect(await routes.claim(thread,id,'cloud')).toBe(true);expect(await new MessageRoutes('denied',storage,port).claim(thread,id,'host')).toBe(false);
});
it('adopts authoritative cloud receipts read-only during journal denial, preserving them after recovery',async()=>{
 let blocked=true;const port:RoutingJournal={read:key=>journal.read(key),transact:async(key,change)=>{if(blocked)throw Error('denied');return journal.transact(key,change);}},storage=memoryStorage();
 const routes=new MessageRoutes('adopt',storage,port);await routes.adopt(thread,id,'cloud');expect(routes.owner(thread,id)).toBe('cloud');expect(await routes.claim(thread,id,'host')).toBe(false);const other='00000000-0000-4000-8000-000000000003';await expect(routes.claim(thread,other,'host')).rejects.toThrow('存储');expect(routes.owner(thread,other)).toBeUndefined();blocked=false;expect(await routes.claim(thread,other,'host')).toBe(true);const reload=new MessageRoutes('adopt',storage,journal);await reload.refresh();expect(reload.owner(thread,id)).toBe('cloud');
});
it('rotates <=200 receipt IDs over all pending owners and current cloud IDs without starving older/newer work',async()=>{
 const routes=new MessageRoutes('rotate',memoryStorage(),journal),batch=new ReceiptBatches();const ids=Array.from({length:450},(_,i)=>`20000000-0000-4000-8000-${i.toString(16).padStart(12,'0')}`);
 for(const [i,rid] of ids.entries())await routes.claim(thread,rid,i%2?'host':'cloud');
 const observed=new Set<string>();const cloud=[...ids.slice(-10),'30000000-0000-4000-8000-000000000001'];
 for(let round=0;round<4;round++){const values=batch.next(thread,routes.ids(thread),cloud);expect(values.length).toBeLessThanOrEqual(200);for(const value of values)observed.add(value);if(round===0){await routes.reconcile(ids.slice(0,100).map(requestId=>({threadId:thread,requestId,status:'completed' as const})));const fresh='40000000-0000-4000-8000-000000000001';await routes.claim(thread,fresh,'host');ids.push(fresh);}}
 expect([...ids,...cloud].every(rid=>observed.has(rid))).toBe(true);
});
it('serializes two same-scope journal instances and rejects concurrent duplicate admission',async()=>{
 const storage=memoryStorage(),a=new MessageRoutes('same-tabs',storage,journal),b=new MessageRoutes('same-tabs',storage,journal),second='50000000-0000-4000-8000-000000000001';expect(await Promise.all([a.claim(thread,id,'cloud'),b.claim(thread,second,'host')])).toEqual([true,true]);const duplicate='60000000-0000-4000-8000-000000000001';expect((await Promise.all([a.claim(thread,duplicate,'cloud'),b.claim(thread,duplicate,'host')])).sort()).toEqual([false,true]);const reload=new MessageRoutes('same-tabs',storage,journal);await reload.refresh();expect(reload.owner(thread,id)).toBe('cloud');expect(reload.owner(thread,second)).toBe('host');
});
it('keeps durable unknowns intact when transactional terminal cleanup aborts',async()=>{
 let blocked=false;const storage=memoryStorage(),port:RoutingJournal={read:key=>journal.read(key),transact:async(key,change)=>{if(blocked)throw Error('denied');return journal.transact(key,change);}},routes=new MessageRoutes('cleanup',storage,port);await routes.claim(thread,id,'host');blocked=true;await routes.reconcile([{threadId:thread,requestId:id,status:'completed'}]);expect(routes.ids(thread)).toEqual([id]);const reload=new MessageRoutes('cleanup',storage,journal);await reload.refresh();expect(reload.owner(thread,id)).toBe('host');blocked=false;await routes.reconcile([{threadId:thread,requestId:id,status:'completed'}]);expect(routes.ids(thread)).toEqual([]);
});
it('does not resurrect a stale durable pending owner after another tab settles it and rolls its tombstone out',async()=>{
 const storage=memoryStorage(),a=new MessageRoutes('stale-tab',storage,journal),b=new MessageRoutes('stale-tab',storage,journal);await a.claim(thread,id,'host');await a.claim(thread,'c0000000-0000-4000-8000-000000000001','cloud');await b.refresh();expect(b.owner(thread,id)).toBe('host');
 await b.reconcile([{threadId:thread,requestId:id,status:'completed'}]);
 for(let i=0;i<256;i++){const rid=`a0000000-0000-4000-8000-${i.toString(16).padStart(12,'0')}`;await b.claim(thread,rid,'cloud');await b.reconcile([{threadId:thread,requestId:rid,status:'completed'}]);}
 await a.refresh();expect(a.ids(thread)).not.toContain(id);expect(a.owner(thread,id)).toBeUndefined();expect(a.owner(thread,'c0000000-0000-4000-8000-000000000001')).toBe('cloud');await a.claim(thread,'b0000000-0000-4000-8000-000000000001','host');const reload=new MessageRoutes('stale-tab',storage,journal);await reload.refresh();expect(reload.ids(thread)).not.toContain(id);
});

it('preserves genuine memory-only authoritative adoption across a new durable baseline',async()=>{
 let denied=true;const storage=memoryStorage(),port:RoutingJournal={read:key=>journal.read(key),transact:async(key,change)=>{if(denied)throw Error('denied');return journal.transact(key,change);}};
 const a=new MessageRoutes('memory-adoption',storage,port),b=new MessageRoutes('memory-adoption',storage,journal);await a.adopt(thread,id,'cloud');await b.claim(thread,'d0000000-0000-4000-8000-000000000001','host');await a.refresh();expect(a.owner(thread,id)).toBe('cloud');denied=false;await a.claim(thread,'e0000000-0000-4000-8000-000000000001','host');const reload=new MessageRoutes('memory-adoption',storage,journal);await reload.refresh();expect(reload.owner(thread,id)).toBe('cloud');
});
it('imports legacy pending metadata once and then uses only the atomic journal authority',async()=>{
 const storage=memoryStorage(),key='butler:message-routes-v1:legacy';storage.setItem(key,JSON.stringify({pending:[{threadId:thread,requestId:id,owner:'cloud'}],settled:[]}));const routes=new MessageRoutes('legacy',storage,journal);expect(await routes.claim(thread,id,'host')).toBe(false);await routes.reconcile([{threadId:thread,requestId:id,status:'completed'}]);storage.setItem(key,JSON.stringify({pending:[{threadId:thread,requestId:id,owner:'host'}],settled:[]}));const reload=new MessageRoutes('legacy',storage,journal);await reload.refresh();expect(reload.owner(thread,id)).toBe('cloud');expect(reload.ids(thread)).toEqual([]);
});
