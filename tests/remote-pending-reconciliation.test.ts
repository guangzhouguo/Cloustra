import {afterEach,it,expect,vi} from 'vitest';
const fixture=vi.hoisted(()=>({rows:[{requestId:'fixture',owner:'cloud',operation:'codex.answer'}],signals:[] as AbortSignal[]}));
vi.mock('../src/client/remote-transport',()=>({isPostingAnswer:()=>false,pendingRemoteMutations:async()=>fixture.rows,lookupRemoteMutation:async(_id:string,signal:AbortSignal)=>{fixture.signals.push(signal);await new Promise<void>((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));}}));
vi.mock('../src/client/api',()=>({getAccessSignal:()=>new AbortController().signal,captureAccessCheck:(signal:AbortSignal)=>()=>signal.throwIfAborted()}));
afterEach(()=>{fixture.signals=[];vi.restoreAllMocks();});
it('bounds a stalled receipt lookup and keeps the unresolved approval available for manual review',async()=>{
 // Shorten only this test's standard abort deadline; production uses 5 seconds.
 const timeout=AbortSignal.timeout.bind(AbortSignal);vi.spyOn(AbortSignal,'timeout').mockImplementation(()=>timeout(10));
 const {refreshPendingRemoteOperations}=await import('../src/client/remote-pending-reconciliation'),nextLookup=new Map<string,number>();
 const rows=await refreshPendingRemoteOperations('cloud',{nextLookup});expect(rows).toEqual(fixture.rows);expect(fixture.signals).toHaveLength(1);expect(fixture.signals[0].aborted).toBe(true);
 await refreshPendingRemoteOperations('cloud',{nextLookup});expect(fixture.signals).toHaveLength(1);
});
it('cancels receipt lookups when the owning view or authorization is retired',async()=>{
 const {refreshPendingRemoteOperations}=await import('../src/client/remote-pending-reconciliation'),controller=new AbortController();
 const pending=refreshPendingRemoteOperations('cloud',{nextLookup:new Map(),signal:controller.signal});
 while(!fixture.signals.length)await Promise.resolve();controller.abort();await expect(pending).rejects.toMatchObject({name:'AbortError'});expect(fixture.signals[0].aborted).toBe(true);
});
