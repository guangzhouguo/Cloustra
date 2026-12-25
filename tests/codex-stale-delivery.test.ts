import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {afterEach,expect,it} from 'vitest';
import {CodexDeliveryService,CodexDeliveryStore} from '../src/server/codex-delivery.js';
import {desktopUpgradeWorkPending} from '../src/server/desktop-updates.js';

const cleanup:(()=>void)[]=[];
afterEach(()=>{for(const close of cleanup.splice(0))close();});
function fixture(){
 const dir=mkdtempSync(join(tmpdir(),'stale-delivery-')),store=new CodexDeliveryStore(join(dir,'codex-deliveries.sqlite'));
 cleanup.push(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 store.create('thread',{requestId:'old-request',text:'original input'});store.update('old-request',{status:'running',turnId:'old-turn',queueId:'old-queue'});
 const state={loaded:[] as string[],nativeState:'idle',identity:'thread',latest:{id:'new-turn',status:'completed',completedAt:100},indexed:{id:'new-turn',status:'completed'},queue:[] as unknown[],cursor:null as string|null,fail:false,reads:0,heads:0,changeOnConfirm:false,changeHead:false,onConfirm:()=>{}};
 const bridge={status:async()=>({canSend:true,state:'ready' as const,reason:''}),request:async<T>(method:string,params:unknown):Promise<T>=>{
  if(state.fail)throw Error('Unavailable');
  if(method==='thread/read'){state.reads++;if(state.reads===2){state.onConfirm();if(state.changeOnConfirm)state.nativeState='active';}return {thread:{id:state.identity,status:{type:state.nativeState}}} as T;}
  if(method==='thread/turns/list'){expect(params).toMatchObject({threadId:'thread',itemsView:'notLoaded',sortDirection:'desc'});state.heads++;return {data:[{...state.latest,...(state.heads===2&&state.changeHead?{id:'later-turn'}:{})}]} as T;}
  if(method==='thread/loaded/list')return (params as {cursor?:string}).cursor?{data:state.loaded,nextCursor:null} as T:{data:['another'],nextCursor:'page2'} as T;
  if(method==='thread/queue/list')return {data:state.queue,nextCursor:state.cursor} as T;
  throw Error('Reconciliation must never send, resume, start or interrupt: '+method);
 }};
 const adapter={read:async()=>({session:{id:'thread',archived:false}}),readTurn:async()=>({status:'inProgress'}),readTurnStatus:async()=>({status:'inProgress',latestTurn:state.indexed})};
 return {dir,store,state,service:new CodexDeliveryService({store,bridge,adapter})};
}
it('retires a receipt with a missing terminal event only after a newer finished turn and two live idle checks',async()=>{
 const f=fixture();expect(desktopUpgradeWorkPending(f.dir,0)).toBe(true);
 await f.service.reconcile();
 expect(f.store.get('old-request')).toMatchObject({status:'failed',turnId:'old-turn',queueId:'old-queue',text:'original input',error:expect.stringContaining('结束回执')});
 expect(desktopUpgradeWorkPending(f.dir,0)).toBe(false);
 await f.service.reconcile();expect(f.store.get('old-request')?.status).toBe('failed');
});
it.each(['active','unknown','same-turn','head-running','head-mismatch','head-changed','missing-completion','indexed-unknown','queue','queue-page','wrong-thread','new-work','unavailable'] as const)('retains the receipt when proof is incomplete: %s',async scenario=>{
 const f=fixture();
 if(scenario==='active'||scenario==='unknown')f.state.nativeState=scenario;
 if(scenario==='same-turn')f.state.indexed.id='old-turn';
 if(scenario==='head-running')f.state.latest.status='inProgress';
 if(scenario==='head-mismatch')f.state.latest.id='another-turn';
 if(scenario==='head-changed')f.state.changeHead=true;
 if(scenario==='missing-completion')f.state.latest.completedAt=0;
 if(scenario==='indexed-unknown')f.state.indexed.status='unknown';
 if(scenario==='queue')f.state.queue=[{id:'pending'}];
 if(scenario==='queue-page')f.state.cursor='more';
 if(scenario==='wrong-thread')f.state.identity='other';
 if(scenario==='new-work')f.state.changeOnConfirm=true;
 if(scenario==='unavailable')f.state.fail=true;
 await f.service.reconcile();expect(f.store.get('old-request')?.status).toBe('running');expect(desktopUpgradeWorkPending(f.dir,0)).toBe(true);
});
it('does not overwrite a receipt resolved by another observation while native proof is pending',async()=>{
 const f=fixture();f.state.onConfirm=()=>{f.store.update('old-request',{status:'completed',error:null});};
 await f.service.reconcile();expect(f.store.get('old-request')?.status).toBe('completed');
});

it.each([false,true])('requires an unloaded thread to be absent from every native loaded page (present=%s)',async(present)=>{
 const f=fixture();f.state.nativeState='notLoaded';if(present)f.state.loaded.push('thread');
 await f.service.reconcile();
 expect(desktopUpgradeWorkPending(f.dir,0)).toBe(present);
 expect(f.store.get('old-request')?.status).toBe(present?'running':'failed');
});
