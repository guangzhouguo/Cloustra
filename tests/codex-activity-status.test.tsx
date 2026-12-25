import {it,expect} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {CodexActivityStatus} from '../src/server/codex-activity-status';
import {NativeActivityStatus,resolveNativeActivity} from '../src/client/NativeActivityStatus';
import type {SessionDetail} from '../src/shared/types';
import {setPairedRoomScope} from '../src/client/computer-scope';
function fixture(onChange?:(id?:string)=>void){let now=1000;let emit:(event:any)=>void=()=>{};const tracker=new CodexActivityStatus({bridge:{onEvent:fn=>{emit=fn;return()=>{};}},onChange,now:()=>now});return {tracker,emit,advance:()=>{now+=120001;}};}
it('resubscribes only previously watched active turns once after connection recovery',async()=>{
 let emit:(event:any)=>void=()=>{};const ids:string[]=[];
 const tracker=new CodexActivityStatus({bridge:{onEvent:fn=>{emit=fn;return()=>{};},subscribeActiveThread:async id=>{ids.push(id);return true;}}});
 tracker.watch('idle');tracker.watch('active');
 for(const threadId of ['active','unwatched'])emit({method:'turn/started',params:{threadId,turn:{id:'live'}}});
 emit({method:'butler/connectionClosed'});tracker.restoreActive();tracker.restoreActive();
 expect(ids).toEqual(['idle','active','active']);tracker.close();
});
function detail(id='a',status='inProgress',turn='t'):SessionDetail{return {session:{id},latestTurn:{id:turn,status},items:[]} as unknown as SessionDetail;}
it('tracks native thinking, tools and retry recovery independently for each thread without exposing raw payloads',()=>{
 const f=fixture();f.emit({method:'turn/started',params:{threadId:'a',turn:{id:'t'}}});
 f.emit({method:'item/started',params:{threadId:'a',turnId:'t',item:{id:'r',type:'reasoning',text:'private'}}});
 expect(f.tracker.snapshot(detail())?.phase).toBe('thinking');expect(JSON.stringify(f.tracker.snapshot(detail()))).not.toContain('private');
 f.emit({method:'error',params:{threadId:'b',turnId:'b1',willRetry:true,error:{codexErrorInfo:{responseStreamDisconnected:{}},message:'secret URL'}}});
 expect(f.tracker.snapshot(detail('a'))?.phase).toBe('thinking');expect(f.tracker.snapshot(detail('b','inProgress','b1'))?.phase).toBe('reconnecting');
 f.emit({method:'item/agentMessage/delta',params:{threadId:'b',turnId:'b1',delta:'private'}});
 expect(f.tracker.snapshot(detail('b','inProgress','b1'))?.phase).toBe('responding');
 f.emit({method:'item/started',params:{threadId:'a',turnId:'t',item:{id:'cmd',type:'commandExecution'}}});
 expect(f.tracker.snapshot(detail())?.phase).toBe('executing');
});
it('clears terminal and disconnected states, expires old specific states, and does not invent thinking from an in-progress turn',()=>{
 const f=fixture();expect(f.tracker.snapshot(detail())?.phase).toBe('working');
 f.emit({method:'item/started',params:{threadId:'a',turnId:'t',item:{id:'r',type:'reasoning'}}});
 f.advance();expect(f.tracker.snapshot(detail())?.phase).toBe('working');
 f.emit({method:'turn/completed',params:{threadId:'a',turn:{id:'t',status:'completed'}}});
 f.emit({method:'item/reasoning/summaryTextDelta',params:{threadId:'a',turnId:'t'}});
 expect(f.tracker.snapshot(detail())).toBeNull();
 f.emit({method:'turn/started',params:{threadId:'a',turn:{id:'t2'}}});
 expect(f.tracker.snapshot(detail('a','completed','t'))?.phase).toBe('working');
 expect(f.tracker.snapshot(detail('a','completed','t2'))).toBeNull();
 f.emit({method:'butler/connectionClosed'});expect(f.tracker.snapshot(detail(),false)).toBeNull();
});
it('syncs approval and native network failure without labelling every retry as network trouble',()=>{
 const f=fixture();f.emit({method:'thread/status/changed',params:{threadId:'a',status:{type:'active',activeFlags:['waitingOnApproval']}}});
 expect(f.tracker.snapshot(detail())?.phase).toBe('approval');
 f.emit({method:'error',params:{threadId:'a',turnId:'t',willRetry:true,error:{codexErrorInfo:'rateLimitExceeded'}}});
 expect(f.tracker.snapshot(detail())?.phase).toBe('retrying');
 f.emit({method:'thread/status/changed',params:{threadId:'a',status:{type:'idle'}}});expect(f.tracker.snapshot(detail())).toBeNull();
});
it('renders one compact native status, hides it for offline or other sessions, and never locks the composer',()=>{
 const state={threadId:'a',turnId:'t',phase:'reconnecting' as const,observedAt:new Date().toISOString()};
 const html=renderToStaticMarkup(<NativeActivityStatus activity={resolveNativeActivity({state,threadId:'a',online:true})}/>);
 expect(html).toContain('Codex 正在重连');expect(html).not.toContain('队列');expect(html).not.toContain('disabled');
 expect(renderToStaticMarkup(<NativeActivityStatus activity={resolveNativeActivity({state,threadId:'b',online:true})}/>)).toBe('');
 expect(renderToStaticMarkup(<NativeActivityStatus activity={resolveNativeActivity({state,threadId:'a',online:false})}/>)).toBe('');
});
it('does not regress a new native turn when late events arrive from a completed one',()=>{
 const f=fixture();f.emit({method:'turn/started',params:{threadId:'a',turn:{id:'old'}}});
 f.emit({method:'turn/completed',params:{threadId:'a',turn:{id:'old'}}});
 f.emit({method:'turn/started',params:{threadId:'a',turn:{id:'new'}}});
 f.emit({method:'item/started',params:{threadId:'a',turnId:'new',item:{id:'r',type:'reasoning'}}});
 f.emit({method:'error',params:{threadId:'a',turnId:'old',willRetry:true,error:{codexErrorInfo:'httpConnectionFailed'}}});
 expect(f.tracker.snapshot(detail('a','inProgress','new'))?.phase).toBe('thinking');
});
it.each(['cold','completed'])('does not revive a finished session from an unseen command result (%s)',state=>{
 const notices:Array<string|undefined>=[];
 const f=fixture(id=>notices.push(id));
 if(state==='completed')f.emit({method:'turn/completed',params:{threadId:'a',turn:{id:'new'}}});
 notices.length=0;
 f.emit({method:'item/completed',params:{threadId:'a',turnId:'old',item:{type:'commandExecution',id:'late',status:'failed'}}});
 expect(f.tracker.snapshot(detail('a','completed','new'))).toBeNull();
 expect(notices).toEqual([]);
});
it('keeps a newer active turn and its approval prompt when an earlier tool finishes',()=>{
 const f=fixture();
 f.emit({method:'turn/started',params:{threadId:'a',turn:{id:'new'}}});
 f.emit({method:'thread/status/changed',params:{threadId:'a',status:{type:'active',activeFlags:['waitingOnApproval']}}});
 f.emit({method:'item/completed',params:{threadId:'a',turnId:'old',item:{type:'mcpToolCall',id:'late'}}});
 expect(f.tracker.snapshot(detail('a','inProgress','new'))).toMatchObject({turnId:'new',phase:'approval'});
 f.emit({method:'turn/completed',params:{threadId:'a',turn:{id:'new'}}});
 expect(f.tracker.snapshot(detail('a','inProgress','new'))).toBeNull();
});
it('ends execution only for a completion explicitly identifying the current turn',()=>{
 const f=fixture(),item={type:'commandExecution',id:'cmd'};
 f.emit({method:'item/started',params:{threadId:'a',turnId:'t',item}});
 f.emit({method:'item/completed',params:{threadId:'a',item}});
 expect(f.tracker.snapshot(detail())?.phase).toBe('executing');
 f.emit({method:'item/completed',params:{threadId:'a',turnId:'t',item}});
 expect(f.tracker.snapshot(detail())?.phase).toBe('working');
});
it('shows context compaction until its completion without treating it as generic work',()=>{
 const f=fixture();f.emit({method:'item/started',params:{threadId:'a',turnId:'t',item:{id:'compact',type:'contextCompaction'}}});
 expect(f.tracker.snapshot(detail())?.phase).toBe('compacting');
 const html=renderToStaticMarkup(<NativeActivityStatus activity={resolveNativeActivity({state:f.tracker.snapshot(detail()),threadId:'a',online:true})}/>);
 expect(html).toContain('正在压缩对话');
 f.emit({method:'thread/compacted',params:{threadId:'a',turnId:'t'}});
 expect(f.tracker.snapshot(detail())?.phase).toBe('working');
});
it('accepts a new active snapshot after idle and does not inherit a previous turn phase',()=>{
 const f=fixture();
 f.emit({method:'thread/status/changed',params:{threadId:'a',status:{type:'idle'}}});
 f.emit({method:'butler/threadSnapshot',params:{threadId:'a',status:{type:'active',activeFlags:[]}}});
 expect(f.tracker.snapshot(detail())?.phase).toBe('working');
 f.emit({method:'item/reasoning/textDelta',params:{threadId:'a',turnId:'t',itemId:'r',delta:'private reasoning'}});
 expect(f.tracker.snapshot(detail())?.phase).toBe('thinking');
 expect(JSON.stringify(f.tracker.snapshot(detail()))).not.toContain('private reasoning');
});
it('starts observing a viewed session once and resubscribes after disconnect',async()=>{
 let emit:(event:any)=>void=()=>{},count=0;
 const tracker=new CodexActivityStatus({bridge:{onEvent:fn=>{emit=fn;return()=>{};},subscribeActiveThread:async()=>{count++;return true;}}});
 tracker.watch('a');tracker.watch('a');expect(count).toBe(1);
 emit({method:'butler/connectionClosed'});tracker.watch('a');expect(count).toBe(2);tracker.close();
});

it('wakes only the changed session across concurrent turns, and all sessions on disconnect',()=>{
 const notices:Array<string|undefined>=[];
 const f=fixture(id=>notices.push(id));
 for(const threadId of ['a','b','c'])f.emit({method:'turn/started',params:{threadId,turn:{id:'t'}}});
 f.emit({method:'item/agentMessage/delta',params:{threadId:'b',turnId:'t'}});
 f.emit({method:'item/agentMessage/delta',params:{threadId:'b',turnId:'t'}});
 f.emit({method:'butler/connectionClosed'});
 expect(notices).toEqual(['a','b','c','b',undefined]);
});
it('shows one stop action from a native event or an active history turn, even when the other source has not arrived',()=>{
 const event={threadId:'a',turnId:'t',phase:'executing' as const,observedAt:'now'};
 const running={id:'t',status:'inProgress' as const};
 for(const [state,latestTurn] of [[event,null],[event,undefined],[null,running],[undefined,running],[event,running],[{...event,turnId:null},running]] as const){
  const activity=resolveNativeActivity({state,threadId:'a',latestTurn,canStop:true,online:true});
  const html=renderToStaticMarkup(<NativeActivityStatus activity={activity}/>);
  expect(html).toContain(state?'Codex 正在执行':'Codex 正在处理');
  expect(activity?.stopTurnId).toBe('t');
  expect(html).not.toContain('<button');
 }
});
it('does not guess a target for conflicting, finished or unauthorized turns',()=>{
 const state={threadId:'a',turnId:'t',phase:'working' as const,observedAt:'now'};
 const resolve=(props:Partial<Parameters<typeof resolveNativeActivity>[0]>)=>
  resolveNativeActivity({state,threadId:'a',canStop:true,online:true,...props});
 for(const activity of [
  resolve({latestTurn:{id:'other',status:'inProgress'}}),resolve({latestTurn:{id:'other',status:'completed'}}),
  resolve({latestTurn:{id:'t',status:'completed'}}),resolve({latestTurn:{id:'t',status:'interrupted'}}),
  resolve({state:null,latestTurn:null}),resolve({state:null,latestTurn:{id:'t',status:'unknown'}}),
  resolve({state:{...state,turnId:null}}),resolve({state:{...state,phase:'failed'}}),
  resolve({canStop:false}),resolve({online:false}),resolve({threadId:'b'}),
 ])expect(activity?.stopTurnId).toBeFalsy();
 expect(resolve({canStop:false})?.phase).toBe('working');
 expect(resolve({latestTurn:{id:'other',status:'inProgress'}})?.checking).toBe(true);
 setPairedRoomScope(true);
 try{
  const paired=resolve({latestTurn:{id:'t',status:'inProgress'}});
  expect(paired?.phase).toBe('working');expect(paired?.stopTurnId).toBeNull();
 }finally{setPairedRoomScope(false);}
});
