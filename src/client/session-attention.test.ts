import {expect,it} from 'vitest';
import type {SessionDetail,SessionSummary,SessionTurn} from '../shared/types';
import {SessionAttentionStore} from './session-attention';

const observed='2026-10-11T10:00:00.000Z';
function session(status:SessionTurn['status'],id='turn-1',ordinal=1,completedAt?:string):SessionSummary{
  return {id:'a',provider:'codex',title:'A',cwd:'/a',model:null,updatedAt:observed,archived:false,state:status,stateSource:'persisted',capabilities:{read:true,send:false,interrupt:false},latestTurn:{id,status,ordinal,...(completedAt?{completedAt}:{})}};
}
const detail=(thread:SessionSummary):SessionDetail=>({session:thread,latestTurn:thread.latestTurn,items:[],coverage:'complete',coverageNote:'fixture',totalItems:0,observedAt:observed,
  usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'fixture',note:''}});
function memory(){let value:string|null=null;return {getItem:()=>value,setItem:(_key:string,next:string)=>{value=next;}};}

it('starts quietly for old completed tasks and lights only when a running task completes',()=>{
  const store=new SessionAttentionStore(memory());
  const old=session('completed');store.observe([old],observed);expect(store.indicator(old)).toBeUndefined();
  const running=session('inProgress','turn-2',2);store.observe([running],observed);expect(store.indicator(running)).toBe('running');
  const done=session('completed','turn-2',2);store.observe([done],observed);expect(store.indicator(done)).toBe('unread');
});
it('retains completion until its actual conversation is loaded and visible, not just selected or fetched in background',()=>{
  const store=new SessionAttentionStore(memory());
  const running=session('inProgress');store.observe([running],observed);
  store.markViewed(detail(running),true);
  const done=session('completed');store.observe([done],observed);
  store.markViewed(detail(done),false);expect(store.indicator(done)).toBe('unread');
  store.markViewed({...detail(done),coverage:'unknown'},true);expect(store.indicator(done)).toBe('unread');
  store.markViewed(detail(done),true);expect(store.indicator(done)).toBeUndefined();
});
it('clears only the viewed task and preserves read receipts through reloads',()=>{
  const storage=memory(),store=new SessionAttentionStore(storage);
  const a=session('inProgress'),b={...a,id:'b'};store.observe([a,b],observed);
  const done=session('completed'),other={...done,id:'b'};store.observe([done,other],observed);
  store.markViewed(detail(done),true);
  const reloaded=new SessionAttentionStore(storage);
  expect(reloaded.indicator(done)).toBeUndefined();expect(reloaded.indicator(other)).toBe('unread');
  const later=session('completed','turn-2',2);expect(reloaded.indicator(later)).toBe('unread');
});
it('does not consume a new completion when only an older cached conversation was viewed',()=>{
  const store=new SessionAttentionStore(memory()),old=session('completed');store.observe([old],observed);
  const newer=session('completed','turn-2',2);store.observe([newer],observed);
  store.markViewed(detail(old),true);expect(store.indicator(newer)).toBe('unread');
  store.markViewed(detail(newer),true);store.markViewed(detail(old),true);
  expect(store.indicator(newer)).toBeUndefined();expect(store.indicator(old)).toBeUndefined();
});
it('notifies about a task completed while absent, without lighting newly discovered historical tasks',()=>{
  const storage=memory(),store=new SessionAttentionStore(storage);store.observe([],observed);
  const reloaded=new SessionAttentionStore(storage);
  const recent=session('completed','new',4,'2026-10-11T10:02:00.000Z');
  const ancient={...session('completed','old',1,'2026-10-01T10:00:00.000Z'),id:'old'};
  reloaded.observe([recent,ancient],'2026-10-11T10:03:00.000Z');
  expect(reloaded.indicator(recent)).toBe('unread');expect(reloaded.indicator(ancient)).toBeUndefined();
});
it('never treats interrupted, failed, unknown or metadata-only changes as a completed task',()=>{
  const store=new SessionAttentionStore(memory()),old=session('completed');store.observe([old],observed);
  expect(store.indicator({...old,title:'Renamed',updatedAt:'later'})).toBeUndefined();
  for(const status of ['failed','interrupted','unknown'] as const)expect(store.indicator(session(status,'new',2))).toBeUndefined();
});
it('still works when browser storage is unavailable or malformed',()=>{
  const storage={getItem:()=>'{broken',setItem:()=>{throw new Error('Storage blocked');}};
  const store=new SessionAttentionStore(storage);store.observe([session('inProgress')],observed);
  const done=session('completed');expect(store.indicator(done)).toBe('unread');
  store.markViewed(detail(done),true);expect(store.indicator(done)).toBeUndefined();
});

it('merges read receipts across office frames without stale observers restoring blue dots',()=>{
 const storage=memory(),office=new SessionAttentionStore(storage),project=new SessionAttentionStore(storage);
 const running=session('inProgress'),other={...running,id:'b'};
 office.observe([running,other],observed);project.observe([running,other],observed);
 const done=session('completed'),doneB={...done,id:'b'};
 project.markViewed(detail(done),true);
 // A different frame observes another task after this conversation has been read.
 office.observe([{...running,id:'c'}],observed);
 expect(new SessionAttentionStore(storage).indicator(done)).toBeUndefined();
 office.markViewed(detail(doneB),true);
 project.observe([{...running,id:'d'}],observed);
 const fresh=new SessionAttentionStore(storage);
 expect(fresh.indicator(done)).toBeUndefined();expect(fresh.indicator(doneB)).toBeUndefined();
});


it('shares explicit views across independent devices without acknowledging preloaded or future turns',async()=>{
 const phone=new SessionAttentionStore(memory()),desktop=new SessionAttentionStore(memory());
 const running=session('inProgress');phone.observe([running],observed);desktop.observe([running],observed);
 const done=session('completed');phone.observe([done],observed);desktop.observe([done],observed);
 expect(phone.viewedReceipts()).toEqual([]);
 phone.markViewed(detail(done),true);
 desktop.mergeShared(phone.viewedReceipts());
 expect(desktop.indicator(done)).toBeUndefined();
 expect(desktop.indicator(session('completed','next',2))).toBe('unread');
 expect(desktop.indicator(session('inProgress','next',2))).toBe('running');
 desktop.mergeShared([{sessionId:'codex:a',turnId:'old',ordinal:0}]);
 expect(desktop.indicator(done)).toBeUndefined();
 expect(desktop.viewedReceipts()).toEqual([]);
});
it('publishes a real view even when first observation silently baselined historical tasks',()=>{
 const storage=memory(),phone=new SessionAttentionStore(storage),done=session('completed');
 phone.observe([done],observed);expect(phone.viewedReceipts()).toEqual([]);
 phone.markViewed(detail(done),true);
 expect(new SessionAttentionStore(storage).viewedReceipts()).toEqual([{sessionId:'codex:a',turnId:'turn-1',ordinal:1}]);
});

it('keeps legacy native and app-id receipts locally without exporting baselines as actual views',()=>{
 const storage=memory();storage.setItem('',JSON.stringify({version:1,since:Date.parse(observed),receipts:[['app-id',{turnId:'turn-2',ordinal:2}],['native-id',{turnId:'turn-2',ordinal:2}]]}));
 const store=new SessionAttentionStore(storage),done=session('completed','turn-2',2,'2026-10-11T10:03:00.000Z');
 const app={...done,id:'a',attentionLegacyId:'app-id'},native={...done,id:'native-id'};
 store.observe([app,native],observed);expect(store.indicator(app)).toBeUndefined();expect(store.indicator(native)).toBeUndefined();expect(store.viewedReceipts()).toEqual([]);
});
it('merges the newest legacy alias even when an older shared read arrived first',()=>{
 for(const remoteFirst of [false,true]){
  const storage=memory();storage.setItem('',JSON.stringify({version:1,since:Date.parse(observed),receipts:[['app-id',{turnId:'turn-2',ordinal:2}],['a',{turnId:'turn-5',ordinal:5}]]}));
  const store=new SessionAttentionStore(storage),done={...session('completed','turn-5',5,'2026-10-11T10:03:00.000Z'),attentionLegacyId:'app-id'};
  if(remoteFirst)store.mergeShared([{sessionId:'codex:a',turnId:'turn-1',ordinal:1}]);
  store.observe([done],observed);expect(store.indicator(done)).toBeUndefined();expect(store.viewedReceipts()).toEqual([]);
 }
});
