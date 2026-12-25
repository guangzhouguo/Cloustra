import {afterEach,expect,it,vi} from 'vitest';
import {CodexAutoApprovals} from '../src/server/codex-auto-approvals';
import {CodexInteractions} from '../src/server/codex-interactions';
import type {CodexNotification,CodexServerRequest} from '../src/server/codex-bridge';
const cleanups:Array<()=>void>=[];
afterEach(()=>{cleanups.splice(0).forEach(close=>close());vi.useRealTimers();});
function fixture(){
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-10-16T00:00:00Z'));
  const requests:CodexServerRequest[]=[],listeners=new Set<(event:CodexNotification)=>void>();
  const emit=(event:CodexNotification)=>listeners.forEach(listener=>listener(event));
  const bridge={subscribeThread:vi.fn(async()=>{}),pendingServerRequests:(thread:string)=>requests.filter(r=>r.params.threadId===thread),onEvent:(listener:(event:CodexNotification)=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};},respondToServerRequest:vi.fn(async(_thread:string,id:string,_result:unknown,guard?:()=>boolean)=>{if(guard&&!guard())throw Error('cancelled');const request=requests.find(r=>r.id===id)!;if(request.responding)throw Error('duplicate');request.responding=true;emit({method:'butler/serverRequestChanged'});return 'resolved' as const;})};
  const interactions=new CodexInteractions({bridge}),auto=new CodexAutoApprovals({bridge,interactions});
  const add=(id='one',thread='a',method='item/commandExecution/requestApproval',params:Record<string,unknown>={})=>{requests.push({id,method,params:{threadId:thread,turnId:'turn',availableDecisions:['accept','decline'],...params},responding:false});emit({method:'butler/serverRequestPending',params:{threadId:thread}});};
  cleanups.push(()=>{auto.close();interactions.close();});return {auto,interactions,bridge,emit,add,requests};
}
it('never answers without opt-in and waits a full 30 seconds for the selected thread',async()=>{
  const f=fixture();f.add();await vi.advanceTimersByTimeAsync(60000);expect(f.bridge.respondToServerRequest).not.toHaveBeenCalled();
  await f.auto.set('a',true);f.add('other','b');await vi.advanceTimersByTimeAsync(29999);expect(f.bridge.respondToServerRequest).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);expect(f.bridge.respondToServerRequest).toHaveBeenCalledExactlyOnceWith('a','one',{decision:'accept'},expect.any(Function));
  await vi.advanceTimersByTimeAsync(60000);expect(f.bridge.respondToServerRequest).toHaveBeenCalledOnce();expect(f.auto.view('a').lastAction?.status).toBe('resolved');
});
it('resets the deadline for activity from any UW device and for each new request',async()=>{
  const f=fixture();await f.auto.set('a',true);f.add();await vi.advanceTimersByTimeAsync(20000);f.auto.activity('a');
  await vi.advanceTimersByTimeAsync(20000);f.add('late');await vi.advanceTimersByTimeAsync(9999);expect(f.bridge.respondToServerRequest).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);expect(f.bridge.respondToServerRequest).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(20000);expect(f.bridge.respondToServerRequest).toHaveBeenCalledTimes(2);
});
it.each(['disable','switch','disconnect','resolved','turn-completed'])('cancels stale authorization on %s',async kind=>{
  const f=fixture();await f.auto.set('a',true);f.add();await vi.advanceTimersByTimeAsync(29000);
  if(kind==='disable')await f.auto.set('a',false);
  if(kind==='switch')await f.auto.set('b',true);
  if(kind==='disconnect')f.emit({method:'butler/connectionClosed'});
  if(kind==='resolved'){f.requests.splice(0);f.emit({method:'serverRequest/resolved'});}
  if(kind==='turn-completed')f.emit({method:'turn/completed',params:{threadId:'a',turn:{id:'turn'}}});
  await vi.advanceTimersByTimeAsync(60000);expect(f.bridge.respondToServerRequest).not.toHaveBeenCalled();
});
it('does not auto-answer questions, MCP identity/form requests, root grants or persistent rules',async()=>{
  const f=fixture();await f.auto.set('a',true);
  f.add('question','a','item/tool/requestUserInput',{questions:[{id:'q',question:'choose'}]});
  f.add('mcp','a','mcpServer/elicitation/request',{mode:'form',message:'Confirm',requestedSchema:{type:'object',properties:{}}});
  f.add('verification','a','mcpServer/elicitation/request',{mode:'openai/userVerification',challenge:'private'});
  f.add('root','a','item/fileChange/requestApproval',{grantRoot:'/'});
  f.add('persistent','a','item/commandExecution/requestApproval',{availableDecisions:['acceptForSession','decline']});
  await vi.advanceTimersByTimeAsync(60000);expect(f.bridge.respondToServerRequest).not.toHaveBeenCalled();
});
it('grants only the requested turn permissions, never session permissions',async()=>{
  const f=fixture();await f.auto.set('a',true);f.add('permissions','a','item/permissions/requestApproval',{permissions:{network:{enabled:true}}});
  await vi.advanceTimersByTimeAsync(30000);expect(f.bridge.respondToServerRequest).toHaveBeenCalledWith('a','permissions',{permissions:{network:{enabled:true}},scope:'turn'},expect.any(Function));
});
it('pauses on an uncertain response instead of retrying the approval',async()=>{
  const f=fixture();f.bridge.respondToServerRequest.mockRejectedValue(Error('connection dropped after send'));
  await f.auto.set('a',true);f.add();await vi.advanceTimersByTimeAsync(90000);
  expect(f.bridge.respondToServerRequest).toHaveBeenCalledOnce();expect(f.auto.view('a')).toMatchObject({enabled:false,lastAction:{status:'failed'}});
});
it('lets a manual answer win without sending a second automatic decision',async()=>{
  const f=fixture();await f.auto.set('a',true);f.add();await vi.advanceTimersByTimeAsync(29999);
  await f.interactions.answer('a',{requestId:'one',decision:'decision-1'});await vi.advanceTimersByTimeAsync(60000);
  expect(f.bridge.respondToServerRequest).toHaveBeenCalledExactlyOnceWith('a','one',{decision:'decline'});
});
it('rechecks idle permission after async connection checks before dispatch',async()=>{
  const f=fixture();let release!:()=>void;
  f.bridge.respondToServerRequest.mockImplementationOnce(async(_thread,_id,_result,guard)=>{await new Promise<void>(resolve=>release=resolve);if(!guard?.())throw Error('activity won');return 'resolved';});
  await f.auto.set('a',true);f.add();await vi.advanceTimersByTimeAsync(30000);f.auto.activity('a');release();await vi.advanceTimersByTimeAsync(0);
  expect(f.auto.view('a').enabled).toBe(true);expect(f.auto.view('a').lastAction).toBeUndefined();
  await vi.advanceTimersByTimeAsync(30000);expect(f.bridge.respondToServerRequest).toHaveBeenCalledTimes(2);
});

it('cancels a completed turn even while its automatic answer is awaiting dispatch',async()=>{
  const f=fixture();let release!:()=>void;const dispatched=vi.fn();
  f.bridge.respondToServerRequest.mockImplementationOnce(async(_thread,_id,_result,guard)=>{await new Promise<void>(resolve=>release=resolve);if(!guard?.())throw Error('expired');dispatched();return 'resolved';});
  await f.auto.set('a',true);f.add();await vi.advanceTimersByTimeAsync(30000);
  f.emit({method:'turn/completed',params:{threadId:'a',turn:{id:'turn'}}});release();await vi.advanceTimersByTimeAsync(60000);
  expect(dispatched).not.toHaveBeenCalled();expect(f.auto.view('a').nextAt).toBeNull();
  f.add('late-old-turn');await vi.advanceTimersByTimeAsync(60000);expect(f.bridge.respondToServerRequest).toHaveBeenCalledOnce();
  f.add('new-turn','a','item/commandExecution/requestApproval',{turnId:'next'});await vi.advanceTimersByTimeAsync(30000);expect(f.bridge.respondToServerRequest).toHaveBeenCalledTimes(2);
});
