import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {afterEach,expect,it} from 'vitest';
import {CodexDeliveryService,CodexDeliveryStore} from '../src/server/codex-delivery.js';
import type {CodexQueueRead} from '../src/server/codex-bridge.js';
import {OwnerInferenceDevice} from '../src/server/brain-inference/device.js';

const cleanup:Array<()=>unknown>=[];
afterEach(async()=>{for(const close of cleanup.splice(0).reverse())await close();});
function fixture(){
 const directory=mkdtempSync(join(tmpdir(),'native-drain-')),filename=join(directory,'receipts.sqlite');
 const store=new CodexDeliveryStore(filename),db=new DatabaseSync(filename);
 cleanup.push(()=>{db.close();store.close();rmSync(directory,{recursive:true,force:true});});
 const seed=(requestId='request',threadId='thread')=>{
  store.create(threadId,{requestId,text:'original message'},undefined,true);
  store.update(requestId,{status:'delivery_unknown',queueId:'queue-'+requestId});
  db.prepare("UPDATE codex_deliveries SET createdAt='2026-01-01T00:00:00.000Z',updatedAt='2026-01-02T00:00:00.000Z' WHERE requestId=?").run(requestId);
 };
 seed();
 const state={status:'idle',identity:'thread',queue:[] as unknown[],nextCursor:null as string|null,loaded:[] as string[],
  completedAt:Date.UTC(2026,0,3)/1000,headStatus:'completed',headId:'head',queues:0,heads:0,connections:0,fail:false,
  onQueue:()=>{},onHead:()=>{}};
 const read:CodexQueueRead=async<T>(method:string,params:unknown):Promise<T>=>{
  if(state.fail)throw Error('offline');
  if(method==='thread/read'){expect(params).toEqual({threadId:'thread',includeTurns:false});return {thread:{id:state.identity,status:{type:state.status}}} as T;}
  if(method==='thread/loaded/list')return (params as {cursor?:string}).cursor?{data:state.loaded,nextCursor:null} as T:{data:['another'],nextCursor:'second'} as T;
  if(method==='thread/queue/list'){state.queues++;state.onQueue();return {data:[...state.queue],nextCursor:state.nextCursor} as T;}
  if(method==='thread/turns/list'){
   expect(params).toEqual({threadId:'thread',sortDirection:'desc',limit:1,itemsView:'notLoaded'});
   state.heads++;state.onHead();return {data:[{id:state.headId,status:state.headStatus,completedAt:state.completedAt}]} as T;
  }
  throw Error('Unexpected native method '+method);
 };
 const bridge={status:async()=>({state:'ready' as const,canSend:true,reason:''}),request:async()=>{throw Error('Unverified connection');},
  withVerifiedQueueReads:async<T>(work:(r:CodexQueueRead)=>Promise<T>)=>{state.connections++;return work(read);}};
 const service=new CodexDeliveryService({store,bridge,adapter:{read:async()=>{throw Error('No history reads');},readTurn:async()=>{throw Error('No turn content');}}});
 return {directory,db,seed,store,state,bridge,service};
}

it('reports a confirmed empty spool only while switching and checks it again after preparation',async()=>{
 const f=fixture(),before=f.store.get('request'),accountId=randomUUID(),hostId=randomUUID(),poolId=randomUUID();
 let draining=false,prepared=0,newNativeWork=true;
 const observations:number[]=[];
 const policy=()=>({mode:'personal',brainId:null,state:draining?'draining':'active',revision:1,...draining?{pending:{mode:'group-pool',brainId:null,poolId}}:{}});
 const inventory=(inFlight:number)=>({inFlight,ready:false,groupReady:true,revision:'device',sessions:[],engines:[],reason:''});
 const device=new OwnerInferenceDevice({directory:join(f.directory,'device'),inventory:()=>inventory(f.store.pendingInferenceWork()),
  transitionInventory:async()=>inventory(await f.service.pendingWorkForTransition()),prepare:async()=>{if(newNativeWork)f.state.status='active';},
  call:async(op,body)=>{
   if(op==='device-state')return {accountId,hostId,brainId:null,policy:policy()};
   if(op==='group-capabilities')return {protocol:1,groupReadiness:true};
   if(op==='observe'){observations.push((body as {inFlight:number}).inFlight);return policy();}
   if(op==='prepared'){prepared++;return {};}
   throw Error(op);
  }});
 cleanup.push(()=>device.close());
 await device.refresh();expect(f.state.connections).toBe(0);
 draining=true;await device.refresh();
 expect(observations).toEqual([1,0]);expect(prepared).toBe(0);
 expect(f.state.connections).toBe(2);expect(f.state.queues).toBeGreaterThanOrEqual(2);
 newNativeWork=false;f.state.status='idle';await device.refresh();
 expect(observations).toEqual([1,0,0]);expect(prepared).toBe(1);
 expect(f.store.get('request')).toEqual(before);
});

it.each(['idle','notLoaded'])('leaves the native receipt intact when the %s thread has a stable newer terminal head and empty queue',async status=>{
 const f=fixture(),before=f.store.get('request');f.state.status=status;
 expect(await f.service.pendingWorkForTransition()).toBe(0);
 expect(f.state.queues).toBeGreaterThanOrEqual(2);expect(f.state.heads).toBeGreaterThanOrEqual(2);
 expect(f.store.get('request')).toEqual(before);expect(f.store.pendingInferenceWork()).toBe(1);
});
it.each(['no-queue-id','turn-known','legacy','queued','active','wrong-thread','loaded','queue','more-pages','old-head','head-running','head-changed','queue-changed','journal-changed','offline','unverified'] as const)('holds the switch with incomplete or changing evidence (%s)',async scenario=>{
 const f=fixture();
 switch(scenario){
  case 'no-queue-id':f.store.update('request',{queueId:null});break;
  case 'turn-known':f.store.update('request',{turnId:'turn'});break;
  case 'legacy':f.db.exec('UPDATE codex_deliveries SET nativeEventsOnly=0');break;
  case 'queued':f.store.update('request',{status:'queued'});break;
  case 'active':f.state.status='active';break;
  case 'wrong-thread':f.state.identity='other';break;
  case 'loaded':f.state.status='notLoaded';f.state.loaded=['thread'];break;
  case 'queue':f.state.queue.push({id:'still-queued'});break;
  case 'more-pages':f.state.nextCursor='more';break;
  case 'old-head':f.state.completedAt=Date.UTC(2026,0,2)/1000;break;
  case 'head-running':f.state.headStatus='inProgress';break;
  case 'head-changed':f.state.onHead=()=>{if(f.state.heads===2)f.state.headId='different';};break;
  case 'queue-changed':f.state.onQueue=()=>{if(f.state.queues===2)f.state.queue.push({id:'new'});};break;
  case 'journal-changed':f.state.onQueue=()=>{if(f.state.queues===2)f.db.exec("UPDATE codex_deliveries SET queueId='replacement'");};break;
  case 'offline':f.state.fail=true;break;
  case 'unverified':Reflect.deleteProperty(f.bridge,'withVerifiedQueueReads');break;
 }
 expect(await f.service.pendingWorkForTransition()).toBe(1);
});
it('counts other pending deliveries and unresolved queue actions or edits without paging through message bodies',async()=>{
 const f=fixture();for(let i=0;i<100;i++)f.seed('old-'+i);
 f.store.create('thread',{requestId:'live',text:'new message'},undefined,true);
 f.db.exec("INSERT INTO codex_queue_actions VALUES('thread','q','a','delete',NULL,'r','unknown',NULL,0,NULL); INSERT INTO codex_queue_edits VALUES('thread','q','a','r',NULL,'edit','[]','pending')");
 expect(f.store.pendingInferenceWork()).toBe(104);expect(await f.service.pendingWorkForTransition()).toBe(104);
 expect(f.state.connections).toBe(0);
});
