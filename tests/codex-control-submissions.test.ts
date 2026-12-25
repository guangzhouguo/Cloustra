import {expect,it} from 'vitest';
import {ControlSubmissions} from '../src/client/codex-control-submissions';
import {pendingCodexInteractions,type CodexInteraction,type CodexInteractionView} from '../src/shared/codex-interactions';
const item:CodexInteraction={id:'async:q',threadId:'a',turnId:'t',sourceItemId:'q',kind:'question',title:'Question',blocking:false,state:'unanswered',responding:false};
const view=(value=item):CodexInteractionView=>({threadId:'a',items:[],questionHistory:[value]});
it('withdraws one exact request immediately, shares its lock, and ignores stale unanswered snapshots',()=>{
 const state=new ControlSubmissions('a'),attempt=state.begin(item,1)!;
 expect(state.begin(item,1)).toBeUndefined();expect(state.begin({...item,threadId:'b'},1)).toBeUndefined();
 state.observe(view(),2);expect(pendingCodexInteractions(state.project(view()))).toEqual([]);
 state.accept(attempt,'pending');expect(pendingCodexInteractions(state.project(view()))).toEqual([]);
});
it('restores a late definite failure, retaining its error until a new deliberate attempt',()=>{
 const state=new ControlSubmissions('a'),attempt=state.begin(item,1)!;
 state.reject(attempt,'Denied',true,2);
 expect(pendingCodexInteractions(state.project(view()))[0]).toMatchObject({state:'unanswered',responding:false,deliveryStatus:'failed',detail:'Denied'});
 const retry=state.begin(item,2)!;state.accept(attempt,'resolved');
 expect(retry).toBeDefined();expect(pendingCodexInteractions(state.project(view()))).toEqual([]);
});
it('keeps uncertain transport failures locked until a newer same-source unsubmitted snapshot',()=>{
 const state=new ControlSubmissions('a'),attempt=state.begin(item,1)!;
 state.reject(attempt,'Unknown',false,3);state.observe(view(),3);
 expect(state.begin(item,3)).toBeUndefined();expect(pendingCodexInteractions(state.project(view()))[0].responding).toBe(true);
 state.observe(view(),4);expect(state.begin(item,4)).toBeDefined();
});
it('restores authoritative failed or unknown states after a successful pending response',()=>{
 for(const deliveryStatus of ['failed','delivery_unknown'] as const){
  const state=new ControlSubmissions('a'),attempt=state.begin(item,1)!;state.accept(attempt,'pending');
  const host=view({...item,deliveryStatus,state:deliveryStatus==='failed'?'unanswered':'pending',responding:deliveryStatus!=='failed',detail:'Host failure'});
  state.observe(host,2);expect(pendingCodexInteractions(state.project(host))[0].deliveryStatus).toBe(deliveryStatus);
 }
});
it('treats authoritative submitting and queued as nonactionable while retaining real unknown and failed recovery',()=>{
 for(const deliveryStatus of ['submitting','queued'] as const)expect(pendingCodexInteractions(view({...item,state:'pending',responding:true,deliveryStatus}))).toEqual([]);
 for(const deliveryStatus of ['failed','delivery_unknown'] as const)expect(pendingCodexInteractions(view({...item,deliveryStatus}))).toHaveLength(1);
});
it('does not reopen a host-accepted submission when its POST response is lost',()=>{
 const state=new ControlSubmissions('a'),attempt=state.begin(item,1)!;
 const accepted=view({...item,state:'pending',responding:true,deliveryStatus:'queued'});
 state.observe(accepted,2);state.reject(attempt,'Lost response',false,2);
 expect(pendingCodexInteractions(state.project(accepted))).toEqual([]);
});
it('allows ignoring an uncertain answer only after the host confirms that recovery state',()=>{
 const question={...item,canIgnore:true},state=new ControlSubmissions('a'),attempt=state.begin(question,1)!;
 state.reject(attempt,'Lost response',false,2);
 expect(pendingCodexInteractions(state.project(view(question)))[0].canIgnore).toBe(false);
 const host=view({...question,state:'pending',responding:true,deliveryStatus:'delivery_unknown'});
 state.observe(host,3);
 const visible=pendingCodexInteractions(state.project(host))[0];expect(visible.canIgnore).toBe(true);
 expect(state.begin(visible,3)).toBeUndefined();
 expect(state.begin(visible,3,crypto.randomUUID(),'ignore')).toBeDefined();
});
it('does not replace a newer authoritative failed or unknown delivery with an earlier submission acknowledgement',()=>{
 for(const deliveryStatus of ['failed','delivery_unknown'] as const){
  const state=new ControlSubmissions('a'),attempt=state.begin(item,1)!;
  const host=view({...item,deliveryStatus,state:deliveryStatus==='failed'?'unanswered':'pending',responding:deliveryStatus!=='failed'});
  state.observe(host,2);state.reject(attempt,'Lost response',false,2);
  state.recover(attempt,{threadId:'a',questionId:item.id,clientRequestId:attempt.clientRequestId,action:'answer',status:'accepted'});
  expect(pendingCodexInteractions(state.project(host))[0].deliveryStatus).toBe(deliveryStatus);
 }
});
it('recovers only the exact submission and keeps acknowledged ignores and restores in the shared projection',()=>{
 const state=new ControlSubmissions('a'),question={...item,canIgnore:true};
 const attempt=state.begin(question,1,'11111111-1111-4111-8111-111111111111','ignore')!;
 state.reject(attempt,'Unknown',false,2);
 state.recover(attempt,{threadId:'a',questionId:item.id,clientRequestId:'other',action:'ignore',status:'resolved',dismissStatus:'ignored'});
 expect(pendingCodexInteractions(state.project(view(question)))).toHaveLength(1);
 state.recover(attempt,{threadId:'a',questionId:item.id,clientRequestId:attempt.clientRequestId,action:'ignore',status:'resolved',dismissStatus:'ignored'});
 const ignored=state.project(view(question));expect(pendingCodexInteractions(ignored)).toEqual([]);expect(ignored.questionHistory?.[0].state).toBe('ignored');
 state.observe(view({...question,state:'ignored'}),3);
 const restore=state.begin({...question,state:'ignored'},3,'22222222-2222-4222-8222-222222222222','restore')!;
 state.recover(restore,{threadId:'a',questionId:item.id,clientRequestId:restore.clientRequestId,action:'restore',status:'resolved',dismissStatus:'restored'});
 expect(pendingCodexInteractions(state.project(view({...question,state:'ignored'})))[0].state).toBe('unanswered');
});
it('uses a fresh intent ID after definite failure but does not replace an uncertain one',()=>{
 const state=new ControlSubmissions('a'),first=state.begin(item,1)!;
 state.reject(first,'Unknown',false,2);expect(state.begin(item,2)).toBeUndefined();
 state.recover(first,{threadId:'a',questionId:item.id,clientRequestId:first.clientRequestId,action:'answer',status:'failed'});
 expect(state.begin(item,2)?.clientRequestId).not.toBe(first.clientRequestId);
});
it('keeps a pushed terminal question settled even when the outstanding POST and recovery response are lost',()=>{
 for(const action of ['answer','ignore'] as const){
  const state=new ControlSubmissions('a'),attempt=state.begin({...item,canIgnore:true},1,crypto.randomUUID(),action)!;
  const host=view({...item,state:action==='answer'?'answered':'ignored'});
  state.observe(host,2);state.reject(attempt,'Lost response',false,2);
  expect(pendingCodexInteractions(state.project(host))).toEqual([]);
  expect(state.project(host).questionHistory?.[0]?.state).not.toBe('pending');
 }
});
it('does not treat a prior answer delivery failure as failure of a newly acknowledged ignore',()=>{
 const state=new ControlSubmissions('a'),attempt=state.begin({...item,canIgnore:true},1,crypto.randomUUID(),'ignore')!;
 const host=view({...item,deliveryStatus:'failed'});state.observe(host,2);
 state.recover(attempt,{threadId:'a',questionId:item.id,clientRequestId:attempt.clientRequestId,action:'ignore',status:'resolved',dismissStatus:'ignored'});
 expect(pendingCodexInteractions(state.project(host))).toEqual([]);
 expect(state.project(host).questionHistory?.[0]?.state).toBe('ignored');
});
