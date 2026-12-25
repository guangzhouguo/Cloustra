import {afterEach,expect,it,vi} from 'vitest';
import type {AppWorkspaceDirectory} from '../src/shared/agent-workspace';
import {WorkspaceDirectoryController} from '../src/client/workspace-directory-controller';
const project='11111111-1111-4111-8111-111111111111',session='22222222-2222-4222-8222-222222222222',native='33333333-3333-4333-8333-333333333333';
const directory=(cursor='cursor-1'):AppWorkspaceDirectory=>({projects:[{id:project,name:'Project',roots:[],nativeProjectId:null}],sessions:[{id:session,projectId:project,nativeThreadId:native,title:'Before',cwd:'',agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'2026-12-09',summary:null}],observedAt:'2026-12-09',sync:{available:true,note:''},liveCursor:cursor});
const cleanups:(()=>void)[]=[];
afterEach(()=>{cleanups.splice(0).forEach(fn=>fn());vi.restoreAllMocks();});
function fixture(initial:AppWorkspaceDirectory|null=null){
 let push:((value:unknown)=>void)|undefined,lost:(()=>void)|undefined,ready:(()=>void)|undefined,legacy:(()=>void)|undefined,available=true,allowed=true;
 const read=vi.fn(async()=>directory()),save=vi.fn(),watch=vi.fn((_cursor:string,onUpdate:(value:unknown)=>void,onLost:()=>void)=>{if(!available)return;push=onUpdate;lost=onLost;return vi.fn();});
 const reader=new WorkspaceDirectoryController({initial,read,save,check:()=>{if(!allowed)throw Error('revoked');},watch,onReady:fn=>{ready=fn;return()=>{};},onLegacy:fn=>{legacy=fn;return()=>{};}});
 cleanups.push(()=>reader.dispose());
 return {reader,read,save,watch,push:(value:unknown)=>push?.(value),lose:()=>{available=false;lost?.();},ready:()=>{available=true;ready?.();},legacy:()=>legacy?.(),revoke:()=>{allowed=false;},setAvailable:(value:boolean)=>{available=value;}};
}
it('shares one initial read and subscription across project and office consumers',async()=>{
 const f=fixture(),a=vi.fn(),b=vi.fn();f.reader.subscribe(a);f.reader.subscribe(b);
 await vi.waitFor(()=>expect(f.watch).toHaveBeenCalledTimes(1));
 expect(f.read).toHaveBeenCalledTimes(1);expect(a.mock.lastCall?.[0].directory).toEqual(directory());expect(b.mock.lastCall?.[0].directory).toEqual(directory());
 f.legacy();await new Promise(resolve=>setTimeout(resolve,230));expect(f.read).toHaveBeenCalledTimes(1);
});
it('resumes a complete cached directory and resubscribes on reconnect without another snapshot',async()=>{
 const f=fixture(directory());f.reader.subscribe(()=>{});expect(f.watch).toHaveBeenCalledTimes(1);expect(f.read).not.toHaveBeenCalled();
 f.lose();f.ready();expect(f.watch).toHaveBeenCalledTimes(2);expect(f.watch.mock.lastCall?.[0]).toBe('cursor-1');expect(f.read).not.toHaveBeenCalled();
});
it('uses the old directory reader when live support is unavailable',async()=>{
 const f=fixture();f.setAvailable(false);f.reader.subscribe(()=>{});await vi.waitFor(()=>expect(f.reader.snapshot.loading).toBe(false));
 expect(f.read).toHaveBeenCalledTimes(1);f.legacy();await vi.waitFor(()=>expect(f.read).toHaveBeenCalledTimes(2));
});
it('does not publish a late initial read after the authorization scope is revoked',async()=>{
 const f=fixture();let done!:(value:AppWorkspaceDirectory)=>void;f.read.mockImplementation(()=>new Promise(resolve=>{done=resolve;}));
 f.reader.subscribe(()=>{});f.revoke();done(directory());await new Promise(resolve=>setTimeout(resolve,0));
 expect(f.reader.snapshot.directory).toBeNull();expect(f.save).not.toHaveBeenCalled();expect(f.watch).not.toHaveBeenCalled();
});
it('shares local rename/create/removal mutations without advancing the authoritative cursor',async()=>{
 const f=fixture(directory()),changed=vi.fn();f.reader.subscribe(changed);
 const rename=f.reader.beginRename(native,'New');expect(f.reader.snapshot.directory?.sessions[0].title).toBe('New');
 f.reader.finishRename(rename,'New');expect(f.reader.snapshot.directory?.liveCursor).toBe('cursor-1');expect(f.read).not.toHaveBeenCalled();
 f.reader.removeNative(native);expect(f.reader.snapshot.directory?.sessions).toEqual([]);expect(changed.mock.lastCall?.[0].directory.sessions).toEqual([]);
});
const renameUpdate=(base:string,cursor:string,title:string)=>({type:'delta',base,cursor,changes:[{observedAt:'2026-12-09T00:00:01Z',sessions:{remove:[],edits:[{index:0,id:session,set:{title},unset:[]}]}}]});
it('applies a pushed rename to both listeners without HTTP and rejects a late older write receipt',()=>{
 const f=fixture(directory()),a=vi.fn(),b=vi.fn();f.reader.subscribe(a);f.reader.subscribe(b);
 const pending=f.reader.beginRename(native,'Mine');
 f.push(renameUpdate('cursor-1','cursor-2','Mine'));
 f.push(renameUpdate('cursor-2','cursor-3','Other device'));
 expect(f.reader.finishRename(pending,'Mine')).toBe('Other device');
 expect(a.mock.lastCall?.[0].directory.sessions[0].title).toBe('Other device');expect(b.mock.lastCall?.[0].directory.sessions[0].title).toBe('Other device');
 expect(f.reader.snapshot.directory?.liveCursor).toBe('cursor-3');expect(f.read).not.toHaveBeenCalled();
});
it('rebuilds only the directory when its cursor is reset and drops late events from the retired watch',async()=>{
 const f=fixture(directory());f.reader.subscribe(()=>{});const stale=f.watch.mock.lastCall![1];
 f.read.mockResolvedValue(directory('new-base'));f.push({type:'reset',cursor:'restart'});
 stale(renameUpdate('cursor-1','bad','Late'));
 await vi.waitFor(()=>expect(f.watch).toHaveBeenCalledTimes(2));
 expect(f.read).toHaveBeenCalledTimes(1);expect(f.reader.snapshot.directory?.liveCursor).toBe('new-base');expect(f.reader.snapshot.directory?.sessions[0].title).toBe('Before');
});
it('cancels abandoned reads and never persists an optimistic title as an authoritative cursor baseline',async()=>{
 const f=fixture(directory());const off=f.reader.subscribe(()=>{});f.reader.beginRename(native,'Optimistic');
 expect(f.save.mock.lastCall?.[0].sessions[0].title).toBe('Optimistic');expect(f.save.mock.lastCall?.[1].sessions[0].title).toBe('Before');
 off();expect(f.reader.snapshot.live).toBe(false);
});
it('finishes an in-flight baseline before subscribing even when readiness and old notifications race it',async()=>{
 const f=fixture();let done!:(value:AppWorkspaceDirectory)=>void;f.read.mockImplementationOnce(()=>new Promise(resolve=>{done=resolve;}));
 f.reader.subscribe(()=>{});f.legacy();f.ready();expect(f.watch).not.toHaveBeenCalled();done(directory());
 await vi.waitFor(()=>expect(f.watch).toHaveBeenCalledTimes(1));await new Promise(resolve=>setTimeout(resolve,230));expect(f.read).toHaveBeenCalledTimes(1);
});

function nativeRun(cursor='cached'){
 const data=directory(cursor),row=data.sessions[0];
 row.nativeRunState='active';
 row.summary={id:native,provider:'codex',title:row.title,cwd:'',model:null,updatedAt:row.updatedAt,archived:false,state:'inProgress',
  stateSource:'persisted',latestTurn:{id:'turn',status:'inProgress'},capabilities:{read:true,send:true,interrupt:true}};
 return data;
}
it('keeps cached native activity unconfirmed until a fresh read, including after a disconnect',async()=>{
 const cached=nativeRun(),f=fixture(cached);
 const activity=()=>f.reader.snapshot.directory?.sessions[0].nativeRunState;
 expect(activity()).toBe('unknown');
 f.read.mockResolvedValueOnce(nativeRun('live'));
 f.reader.subscribe(()=>{});
 expect(f.watch).not.toHaveBeenCalled();expect(f.read).toHaveBeenCalledTimes(1);
 await vi.waitFor(()=>expect(activity()).toBe('active'));
 expect(cached.sessions[0].nativeRunState).toBe('active');
 f.lose();expect(activity()).toBe('unknown');
 f.read.mockResolvedValueOnce(directory('done'));f.ready();
 await vi.waitFor(()=>expect(f.reader.snapshot.directory?.liveCursor).toBe('done'));
 expect(f.read).toHaveBeenCalledTimes(2);expect(f.watch.mock.lastCall?.[0]).toBe('done');
 expect(activity()).toBeUndefined();
});
it('rechecks a quiet native run by cursor, stopping on completion and on backgrounding',async()=>{
 vi.useFakeTimers();
 try{
  const f=fixture();f.read.mockResolvedValue(nativeRun('running'));
  const off=f.reader.subscribe(()=>{});await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(30000);
  expect(f.watch).toHaveBeenCalledTimes(2);expect(f.watch.mock.lastCall?.[0]).toBe('running');expect(f.read).toHaveBeenCalledTimes(1);
  f.push({type:'unchanged',cursor:'running'});
  expect(f.reader.snapshot.directory?.sessions[0].nativeRunState).toBe('active');
  off();await vi.advanceTimersByTimeAsync(60000);expect(f.watch).toHaveBeenCalledTimes(2);
  expect(f.reader.snapshot.directory?.sessions[0].nativeRunState).toBe('unknown');
  f.reader.subscribe(()=>{});await vi.advanceTimersByTimeAsync(0);
  expect(f.read).toHaveBeenCalledTimes(2);
  f.push({type:'delta',base:'running',cursor:'done',changes:[{observedAt:'2026-12-09T00:00:01Z',sessions:{remove:[],edits:[{index:0,id:session,set:{summary:null},unset:['nativeRunState']}]}}]});
  expect(f.reader.snapshot.directory?.liveCursor).toBe('done');
  await vi.advanceTimersByTimeAsync(90000);expect(f.watch).toHaveBeenCalledTimes(3);expect(f.read).toHaveBeenCalledTimes(2);
 }finally{vi.useRealTimers();}
});
it('retains the list but drops unverified activity when the wake-up read fails, and retries',async()=>{
 vi.useFakeTimers();
 try{
  const f=fixture(nativeRun());f.read.mockRejectedValueOnce(Error('offline'));
  f.reader.subscribe(()=>{});await vi.advanceTimersByTimeAsync(0);
  expect(f.reader.snapshot.error).toBeTruthy();expect(f.reader.snapshot.directory?.sessions[0]).toMatchObject({title:'Before',nativeRunState:'unknown'});
  await vi.advanceTimersByTimeAsync(30000);
  expect(f.read).toHaveBeenCalledTimes(2);expect(f.reader.snapshot.error).toBeNull();
 }finally{vi.useRealTimers();}
});
it('opens the current row when a delayed detail still holds the old running record',()=>{
 const stale=nativeRun().sessions[0],current=directory('done');
 current.sessions[0].updatedAt='2026-12-09T23:40:49Z';
 const f=fixture(current);
 f.reader.subscribe(()=>{});
 expect(f.reader.forNavigation(stale)).toBe(current.sessions[0]);
 expect(f.reader.snapshot.directory?.sessions).toEqual(current.sessions);
 expect(f.reader.snapshot.directory?.sessions[0].nativeRunState).toBeUndefined();
});
