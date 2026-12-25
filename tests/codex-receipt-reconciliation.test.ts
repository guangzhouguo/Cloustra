import {expect,it,vi,afterEach} from 'vitest';
import {reconcileCodexQueue,submitCodexQueueAction} from '../src/client/CodexInteractions';
import {mergeCodexDeliverySnapshot,mergeThreadDeliveries} from '../src/client/codex-sync';
import {setToken,ApiTransportError} from '../src/client/api';
import type {CodexQueueView} from '../src/shared/codex-interactions';
import type {CodexDelivery} from '../src/shared/codex-sync';
const view:CodexQueueView={threadId:'a',activeTurnId:'turn',canSteer:true,items:[{id:'q',clientUserMessageId:'r',text:'same text',imageCount:0,revision:'v',owned:true,canSteer:true,canDelete:true}]};
const receipt:CodexDelivery={id:'receipt',threadId:'a',requestId:'r',queueId:'q',text:'edited text',status:'running',turnId:'turn',createdAt:'2026-10-12T10:00:00Z',updatedAt:'2026-10-12T10:01:00Z',error:null};
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();setToken('');});
it.each(['accepted','running','completed','failed','interrupted','cancelled'] as const)('removes stale queue controls once native receipt confirms %s',status=>{
 expect(reconcileCodexQueue(view,[{...receipt,status,turnId:status==='cancelled'?null:'turn'}],new Set())?.items).toEqual([]);
});
it('keeps unconfirmed or differently identified work actionable, even if its text matches',()=>{
 for(const other of [{...receipt,threadId:'b'},{...receipt,requestId:'other'}, {...receipt,id:'cloud:r'}, {...receipt,status:'queued' as const,turnId:null}])expect(reconcileCodexQueue(view,[other],new Set())).toBe(view);
 expect(reconcileCodexQueue({...view,items:[{...view.items[0],owned:false}]},[receipt],new Set())?.items).toHaveLength(1);
});
it('immediately removes an acknowledged queue action even when a later poll is stale',()=>{
 expect(reconcileCodexQueue(view,[],new Set(['q']))?.items).toEqual([]);
 expect(reconcileCodexQueue(view,[],new Set(['different']))).toBe(view);
});
it('retains newer receipts over stale snapshots and never loses native acceptance to pending handoff',()=>{
 const old={...receipt,status:'queued' as const,turnId:null,updatedAt:receipt.createdAt};
 expect(mergeCodexDeliverySnapshot([receipt],[old])).toEqual([receipt]);
 expect(mergeCodexDeliverySnapshot([receipt],[{...old,updatedAt:receipt.updatedAt}])).toEqual([receipt]);
 expect(mergeCodexDeliverySnapshot([receipt],[])).toEqual([receipt]);
 const completed={...receipt,status:'completed' as const,updatedAt:'2026-10-12T10:02:00Z'};
 expect(mergeCodexDeliverySnapshot([receipt],[completed])).toEqual([completed]);
});
it.each(['headers','body'])('bounds a lost queue-action %s response without replaying the mutation',async stage=>{
 vi.useFakeTimers();setToken('test');let signal:AbortSignal|undefined;
 const fetcher=vi.fn(async(_path:string,init:RequestInit)=>{signal=init.signal!;const hung=new Promise(()=>{});return stage==='headers'?hung:{ok:true,status:200,json:()=>hung};});
 vi.stubGlobal('fetch',fetcher);
 const result=submitCodexQueueAction('a',{queueId:'q',action:'steer',revision:'v',expectedTurnId:'turn'}).catch(error=>error);
 await vi.advanceTimersByTimeAsync(16000);
 expect(await result).toBeInstanceOf(ApiTransportError);expect(signal?.aborted).toBe(true);expect(fetcher).toHaveBeenCalledOnce();
});

it('keeps confirmed receipts per session across switches and late responses from another session',()=>{
 let saved=mergeThreadDeliveries({},'a',[receipt]);
 saved=mergeThreadDeliveries(saved,'b',[{...receipt,id:'b',requestId:'b',threadId:'b'}]);
 expect(reconcileCodexQueue(view,saved.a,new Set())?.items).toEqual([]);
 saved=mergeThreadDeliveries(saved,'a',[{...receipt,status:'queued',turnId:null,updatedAt:receipt.createdAt}]);
 expect(reconcileCodexQueue(view,saved.a,new Set())?.items).toEqual([]);
 expect(saved.b[0].threadId).toBe('b');
 expect(()=>mergeThreadDeliveries(saved,'a',[{...receipt,threadId:'b'}])).toThrow();
});
