import {expect,it} from 'vitest';
import {needsEarlierMessageContext} from '../src/client/message-history-context';
import {SessionHistoryPages} from '../src/client/session-history-pages';
import {offlineSession} from '../src/client/cloud-session';
import type {SessionDetail,SessionItem} from '../src/shared/types';

const entry=(id:string,role:SessionItem['role'],timestamp:string,extra:Partial<SessionItem>={}):SessionItem=>({id,role,kind:role==='user'?'userMessage':role==='assistant'?'agentMessage':'commandExecution',timestamp,text:id,...extra});
const detail=(items:SessionItem[],hasMore=true):SessionDetail=>({...offlineSession({id:'thread',title:'test'}),items,historyPage:{before:hasMore?'before':null,hasMore}});

it('fetches native context instead of joining a November 3 receipt straight to November 8 replies',()=>{
 const receipt=entry('received','user','2026-11-03T13:07:00Z',{turnId:'old-turn',receiptPending:{imageCount:0,state:'received'}});
 const latest=entry('reply','assistant','2026-11-08T13:00:00Z');
 expect(needsEarlierMessageContext(detail([receipt,latest]))).toBe(true);
 expect(needsEarlierMessageContext(detail([{...receipt,turnId:undefined},entry('new-user','user','2026-11-08T12:00:00Z'),latest]))).toBe(true);
 expect(needsEarlierMessageContext(detail([entry('old-user','user','2026-11-03T13:07:00Z'),receipt,latest]))).toBe(false);
});

it('loads the latest user context when tools have pushed every user message outside the recent window',()=>{
 expect(needsEarlierMessageContext(detail([entry('tool','tool','2026-11-08T13:00:00Z')]))).toBe(true);
 expect(needsEarlierMessageContext(detail([entry('user','user','2026-11-08T12:00:00Z'),entry('reply','assistant','2026-11-08T13:00:00Z')]))).toBe(false);
});

it('stops at verified history end and does not treat pending local sends as accepted old history',()=>{
 expect(needsEarlierMessageContext(detail([entry('reply','assistant','2026-11-08T13:00:00Z')],false))).toBe(false);
 const pending=entry('pending','user','2026-11-03T13:07:00Z',{receiptPending:{imageCount:0,state:'confirming'}});
 expect(needsEarlierMessageContext(detail([entry('user','user','2026-11-08T12:00:00Z'),pending]))).toBe(false);
});

it('identifies retained nonoverlapping windows until their real history pages fill the middle',()=>{
 const pages=new SessionHistoryPages();
 pages.recent({...detail([entry('old','user','2026-11-03T13:00:00Z')]),historyPage:{before:'old',hasMore:true}});
 pages.recent({...detail([entry('new','assistant','2026-11-08T13:00:00Z')]),historyPage:{before:'new',hasMore:true}});
 expect(pages.hasGaps).toBe(true);
 pages.older('thread','new',{threadId:'thread',items:[entry('old','user','2026-11-03T13:00:00Z'),entry('middle','assistant','2026-11-04T13:00:00Z')],nextCursor:'old',hasMore:true,observedAt:'2026-11-08T13:01:00Z'});
 expect(pages.hasGaps).toBe(false);
 expect(pages.detail(detail([])).items.map(item=>item.id)).toEqual(['old','middle','new']);
});

it('recovers at most two earlier pages for an offscreen accepted receipt and still allows manual paging',()=>{
 const pages=new SessionHistoryPages(),recent=detail([entry('latest','user','2026-11-08T13:00:00Z')]);
 const receipt=entry('received','user','2026-11-03T13:07:00Z',{receiptPending:{imageCount:0,state:'received'}});
 pages.recent(recent);
 const needsReceipt=()=>pages.canAutoLoad&&needsEarlierMessageContext(pages.detail(recent),[receipt]);
 for(const day of [7,6,5]){
  expect(needsReceipt()).toBe(day>5);
  pages.older('thread',pages.before!,{threadId:'thread',items:[entry('previous-'+day,'user','2026-11-0'+day+'T13:00:00Z')],nextCursor:'day-'+day,hasMore:true,observedAt:'2026-11-08T13:01:00Z'});
 }
 expect(pages.detail(recent).items.map(item=>item.id)).toEqual(['previous-5','previous-6','previous-7','latest']);
});
