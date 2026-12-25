import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {createAgentWorkspaceHandlers} from '../src/server/agent-workspace-routes';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {matchRemoteCall} from '../src/shared/remote/registry';
import type {RemoteContext} from '../src/server/remote/types';
import {SessionAttentionStore} from '../src/client/session-attention';
import {flushSessionAttention,pullSessionAttention} from '../src/client/session-attention-sync';
const resources:Array<()=>void>=[];
afterEach(()=>{for(const close of resources.splice(0))close();});
function fixture(){const dir=mkdtempSync(join(tmpdir(),'attention-'));const file=join(dir,'workspace.db');const store=new WorkspaceStore(file);resources.push(()=>{store.close();rmSync(dir,{recursive:true,force:true});});return {store,file};}
const receipt=(ordinal:number)=>({sessionId:'codex:thread-a',turnId:`turn-${ordinal}`,ordinal});
it('persists monotonic per-session reads and survives host restart',()=>{
 const {store,file}=fixture();store.mergeSessionReads({receipts:[receipt(3)]});store.mergeSessionReads({receipts:[receipt(1)]});
 expect(store.sessionReads()).toEqual({receipts:[receipt(3)]});
 const reopened=new WorkspaceStore(file);try{expect(reopened.sessionReads()).toEqual({receipts:[receipt(3)]});}finally{reopened.close();}
 expect(()=>store.mergeSessionReads({receipts:[receipt(-1)]})).toThrow();
});
it('serves the same authenticated read state through the shared HTTP/direct contracts',async()=>{
 const {store}=fixture(),execute=createRemoteDispatcher(createAgentWorkspaceHandlers({workspace:store,read:async()=>{throw Error('must not fetch conversation');}}));
 let allowed=true;const context:RemoteContext={accessMode:'local',csrfToken:'test',signal:new AbortController().signal,assertAuthorized(){if(!allowed)throw Object.assign(Error('Denied'),{status:403});}};
 const write=matchRemoteCall('POST','/api/workspace/session-reads',{receipts:[receipt(2)]});expect(write).toBeTruthy();
 expect(await execute(write!,context)).toMatchObject({status:200,body:{receipts:[receipt(2)]}});
 const read=matchRemoteCall('GET','/api/workspace/session-reads');expect(read).toBeTruthy();
 expect(await execute(read!,context)).toMatchObject({status:200,body:{receipts:[receipt(2)]}});
 allowed=false;expect(await execute(write!,context)).toMatchObject({status:403});
});

it('recovers offline read acknowledgements without uploading historical baselines or reverting a newer view',async()=>{
 const {SessionAttentionStore}=await import('../src/client/session-attention');
 const {syncSessionAttention}=await import('../src/client/session-attention-sync');
 const {store}=fixture();let available=false;
 const io={read:async()=>{if(!available)throw Error('Offline');return store.sessionReads();},write:async(receipts:any)=>{if(!available)throw Error('Offline');return store.mergeSessionReads({receipts});}};
 const phone=new SessionAttentionStore(),desktop=new SessionAttentionStore();
 const thread={id:'thread-a',provider:'codex',latestTurn:{id:'turn-2',ordinal:2,status:'completed'}} as any;
 phone.markViewed({session:thread,latestTurn:thread.latestTurn,coverage:'complete'} as any,true);
 await expect(syncSessionAttention(phone,io)).rejects.toThrow('Offline');
 available=true;await syncSessionAttention(phone,io);await syncSessionAttention(desktop,io);
 expect(desktop.indicator(thread)).toBeUndefined();
 expect(desktop.indicator({...thread,latestTurn:{id:'turn-3',ordinal:3,status:'completed'}})).toBe('unread');
 expect(store.sessionReads().receipts).toEqual([receipt(2)]);
});

const view=(store:SessionAttentionStore,ordinal:number)=>store.markViewed({session:{id:'thread-a',provider:'codex'},latestTurn:{id:`turn-${ordinal}`,ordinal,status:'completed'},coverage:'complete'} as any,true);
it('coalesces concurrent uploads, drains newer reads and never lets a stale pull restore the dot',async()=>{
 const phone=new SessionAttentionStore(),{store}=fixture();let release!:()=>void;
 const stalled=new Promise<void>(resolve=>{release=resolve;}),writes:number[]=[];
 const io={write:async(receipts:any)=>{writes.push(receipts[0].ordinal);await stalled;return store.mergeSessionReads({receipts});}};
 view(phone,1);const first=flushSessionAttention(phone,io);await Promise.resolve();
 view(phone,2);const second=flushSessionAttention(phone,io);expect(writes).toEqual([1]);
 release();await Promise.all([first,second]);expect(writes).toEqual([1,2]);
 await pullSessionAttention(phone,{read:async()=>({receipts:[receipt(1)]})});
 await flushSessionAttention(phone,io);expect(writes).toEqual([1,2]);
 expect(phone.indicator({id:'thread-a',provider:'codex',latestTurn:{id:'turn-2',ordinal:2,status:'completed'}} as any)).toBeUndefined();
 expect(store.sessionReads().receipts).toEqual([receipt(2)]);
});
it('does not merge acknowledgements after access is revoked, and retries unconfirmed views',async()=>{
 const phone=new SessionAttentionStore();view(phone,2);let allowed=true;
 const check=()=>{if(!allowed)throw Error('Revoked');};
 await expect(flushSessionAttention(phone,{write:async()=>{allowed=false;return {receipts:[receipt(3)]};}},check)).rejects.toThrow('Revoked');
 expect(phone.indicator({id:'thread-a',provider:'codex',latestTurn:{id:'turn-3',ordinal:3,status:'completed'}} as any)).toBe('unread');
 allowed=true;
 await expect(flushSessionAttention(phone,{write:async()=>({receipts:[]})},check)).rejects.toThrow('Host did not acknowledge');
 const {store}=fixture();await flushSessionAttention(phone,{write:async receipts=>store.mergeSessionReads({receipts})},check);
 expect(store.sessionReads().receipts).toEqual([receipt(2)]);
});

it('keeps a previous reply unread during the next turn until the shared read receipt catches up',()=>{
 const observed='2026-12-12T01:00:00Z';
 let memory:string|null=null;
 const storage={getItem:()=>memory,setItem:(_key:string,value:string)=>{memory=value;}};
 const attention=new SessionAttentionStore(storage);
 const thread=(ordinal:number,status:'completed'|'inProgress')=>({
  provider:'codex',id:'thread-a',latestTurn:{id:'turn-'+ordinal,ordinal,status}
 }) as import('../src/shared/types').SessionSummary;
 attention.observe([thread(1,'completed')],observed);
 attention.observe([thread(2,'completed')],observed);
 const active=thread(3,'inProgress');
 attention.observe([active],observed);
 const resumed=new SessionAttentionStore(storage);
 expect(resumed.indicator(active)).toBe('running');
 expect(resumed.hasUnread(active)).toBe(true);
 expect(resumed.lastCompletion(active)?.id).toBe('turn-2');
 expect(resumed.viewedReceipts()).toEqual([]);
 resumed.mergeShared([receipt(2)]);
 expect(resumed.hasUnread(active)).toBe(false);
 expect(resumed.indicator(active)).toBe('running');
});
