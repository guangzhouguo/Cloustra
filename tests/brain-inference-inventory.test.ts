import {expect,it} from 'vitest';
import {accountInferenceInventory} from '../src/server/brain-inference/inventory';

const empty={sessions:[],inFlight:0};
const installed={rooms:[],owned:empty,harness:empty,native:empty,scopedOwned:[],pendingNative:0,legacyBusy:false,nativeGuardInstalled:true,
 ownerBodyInstalled:true,coordinatedNative:true,nativeNeedsRestore:false};

it('advertises the pinned subscription receiver only with the controlled Server, coordinated native adapter and admission guard',()=>{
 expect(accountInferenceInventory(installed)).toMatchObject({revision:'account-device-subscription-v1',groupReady:true,ready:false});
 for(const missing of ['ownerBodyInstalled','coordinatedNative','nativeGuardInstalled'] as const){
  const result=accountInferenceInventory({...installed,[missing]:false});
  expect(result.revision).not.toBe('account-device-subscription-v1');
  expect(result.groupReady).toBe(missing!=='nativeGuardInstalled');
 }
});
it('reports recorded native bindings requiring restoration without treating pending turns as ready for cutover',()=>{
 const result=accountInferenceInventory({...installed,nativeNeedsRestore:true,native:{sessions:[{id:'original',agent:'codex-native'}],inFlight:1}});
 expect(result.reason).toContain('恢复');expect(result.inFlight).toBe(1);
 expect(result.sessions).toContainEqual({id:'original',agent:'codex-native'});
});

it('includes original desktop GUI turns and queued work during a switch without an App delivery',async()=>{
 const {loadedNativeWork}=await import('../src/server/codex-stale-delivery');
 let status='active',turn='inProgress',queued=0;
 const read=async(method:string,p:any):Promise<any>=>{
  if(method==='thread/loaded/list')return p.cursor?{data:['ordinary'],nextCursor:null}:{data:[],nextCursor:'page2'};
  if(method==='thread/read')return {thread:{id:'ordinary',status:{type:status}}};
  if(method==='thread/turns/list')return {data:turn?[{status:turn}]:[],nextCursor:null};
  if(method==='thread/queue/list')return {data:Array(queued).fill({}),nextCursor:null};
  throw Error('unexpected native operation');
 };
 expect(await loadedNativeWork(read)).toBe(1);status='idle';expect(await loadedNativeWork(read)).toBe(1);
 turn='completed';queued=1;expect(await loadedNativeWork(read)).toBe(1);queued=0;expect(await loadedNativeWork(read)).toBe(0);
 turn='';expect(await loadedNativeWork(read)).toBe(0);
 expect(await loadedNativeWork(async()=>{throw Error('lost native connection');})).toBe(1);
});
