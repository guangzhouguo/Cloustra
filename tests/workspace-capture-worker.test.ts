import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import type {Worker} from 'node:worker_threads';
import {WorkspaceStore} from '../src/server/agent-workspace.js';
import {AppWorkspaceService} from '../src/server/app-workspace-service.js';
import type {SessionDetail} from '../src/shared/types.js';

const cleanups:Array<()=>Promise<void>>=[];
afterEach(async()=>{for(const clean of cleanups.splice(0))await clean();});
function detail(id='native-a',observedAt='2026-11-24T01:00:00Z',revision=2):SessionDetail{return {
 session:{id,provider:'codex',title:'Synthetic session',cwd:'/synthetic',model:null,updatedAt:observedAt,archived:false,state:'idle',stateSource:'test',capabilities:{read:true,send:true,interrupt:true}},
 items:[{id:'item',role:'assistant',kind:'agentMessage',text:'revision '+revision,revision,timestamp:null}],
 coverage:'partial',coverageNote:'fixture',totalItems:1,observedAt,
 usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'test',note:''},
};}
function fixture(){const root=mkdtempSync(join(tmpdir(),'workspace-worker-')),file=join(root,'workspace.sqlite'),store=new WorkspaceStore(file,{captureInWorker:true});cleanups.push(async()=>{await store.close();rmSync(root,{recursive:true,force:true});});return {file,store};}

it('delivers live text before a locked history mirror commits, then drains the accepted write',async()=>{
 const {file,store}=fixture();await store.captureAsync(detail());
 const service=new AppWorkspaceService({store,read:async()=>detail('native-a','2026-11-24T01:00:01Z',3)}),id=store.settings('native-a').sessionId;
 const lock=new DatabaseSync(file);lock.exec('BEGIN IMMEDIATE');
 const sync=service.sync(id,100);let timer:ReturnType<typeof setTimeout>|undefined;
 try{
  const reply=await Promise.race([sync,new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),300);})]);
  expect(reply).not.toBeNull();
  expect(reply).toMatchObject({type:'snapshot',detail:{items:[{text:'revision 3'}]}});
  expect(store.savedMessages('native-a')[0].text).toBe('revision 2');
 }finally{clearTimeout(timer);lock.exec('ROLLBACK');lock.close();await sync;await store.close();}
 const reopened=new WorkspaceStore(file);
 try{expect(reopened.savedMessages('native-a')[0].text).toBe('revision 3');}finally{await reopened.close();}
});

it('preserves legacy records, observation watermarks and history ordering through queued writes and draining close',async()=>{
 const {file,store}=fixture();store.capture(detail());
 const later=detail('native-a','2026-11-24T01:00:03Z');
 // An unchanged observation still forbids an older conflicting payload.
 const writes=[store.captureAsync(later),store.captureAsync({...detail('native-a','2026-11-24T01:00:02Z'),items:[{...later.items[0],text:'stale'}]}),store.capturePageAsync({threadId:'native-a',items:[{...later.items[0],id:'older',text:'history'}],nextCursor:null,hasMore:false,observedAt:later.observedAt},'before')];
 const closing=store.close();await Promise.all(writes);await closing;await store.close();
 const reopened=new WorkspaceStore(file);try{expect(reopened.savedSnapshot('native-a')?.observedAt).toBe(later.observedAt);expect(reopened.savedMessages('native-a').map(i=>i.text)).toEqual(['revision 2','history']);expect(reopened.savedPage('native-a','before')?.items[0].text).toBe('history');}finally{await reopened.close();}
 await expect(store.captureAsync(detail())).rejects.toThrow();
});

it('does not enroll unknown native sessions or revive a deletion ahead of queued capture',async()=>{
 const {store}=fixture();await store.captureKnownAsync(detail('unknown'));expect(store.hasNativeSession('unknown')).toBe(false);
 store.capture(detail());store.deleteNativeSession('native-a');await store.captureKnownAsync(detail());await store.captureAsync(detail());expect(store.hasNativeSession('native-a')).toBe(false);expect(store.savedSnapshot('native-a')).toBeNull();
});

it('rejects excess queued captures without losing accepted writes',async()=>{
 const {store}=fixture();const writes=Array.from({length:80},(_,i)=>store.captureAsync(detail('native-'+i)));
 const result=await Promise.allSettled(writes);expect(result.some(r=>r.status==='rejected')).toBe(true);expect(result.some(r=>r.status==='fulfilled')).toBe(true);
 for(const [i,r] of result.entries())if(r.status==='fulfilled')expect(store.savedSnapshot('native-'+i)?.session.id).toBe('native-'+i);
});

it('rebuilds a crashed worker on the next independent capture',async()=>{
 const {store}=fixture();await store.captureAsync(detail());
 // Kill the real worker externally; no production-only testing control is needed.
 const worker=(store as unknown as {captures:{worker:Worker}}).captures.worker;
 await worker.terminate();
 await Promise.all([store.captureAsync(detail('native-b')),store.captureAsync(detail('native-c'))]);
 expect(store.savedSnapshot('native-b')?.session.id).toBe('native-b');
 expect(store.savedSnapshot('native-c')?.session.id).toBe('native-c');
});
