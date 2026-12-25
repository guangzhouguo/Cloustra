import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {expect,it,vi} from 'vitest';
import {WorkspaceStore} from '../src/server/agent-workspace.js';
import {AppWorkspaceService} from '../src/server/app-workspace-service.js';
import {WorkspaceDirectoryPager} from '../src/server/workspace-directory-pager.js';
import {needsNativeRunState,type AppWorkspaceSession} from '../src/shared/agent-workspace.js';
import {EMPTY_SESSION_USAGE,type SessionSummary} from '../src/shared/types.js';
import {applyWorkspaceDirectoryUpdate} from '../src/shared/workspace-directory-live.js';

function liveFixture(){
  const folder=mkdtempSync(join(tmpdir(),'workspace-live-')),store=new WorkspaceStore(join(folder,'catalog.sqlite'));
  const running:SessionSummary={id:randomUUID(),provider:'codex',title:'A',cwd:'/work',model:null,updatedAt:'2026-12-01T18:11:00Z',
    archived:false,state:'inProgress',stateSource:'persisted',latestTurn:{id:'first',status:'inProgress'},capabilities:{read:true,send:true,interrupt:true}};
  const a=store.importSession(running);
  const b=store.importSession({...running,id:randomUUID(),title:'B',updatedAt:'2026-12-01T20:00:00Z',state:'completed',latestTurn:{id:'second',status:'completed'}});
  store.importSession({...running,id:randomUUID(),title:'C'}); // persisted inProgress, already confirmed inactive
  const active=new Set([a.id]);
  const inspect=vi.fn(async(rows:AppWorkspaceSession[])=>new Map(rows.filter(needsNativeRunState).map(row=>
    [row.nativeThreadId!,active.has(row.id)?'active':'inactive'] as const)));
  const service=new AppWorkspaceService({store,read:async()=>{throw Error('must not read history');},nativeActivity:{inspect}});
  const full=vi.spyOn(store,'directory');
  const close=async()=>{await store.close();rmSync(folder,{recursive:true,force:true});};
  return {store,service,running,a,b,active,inspect,full,close};
}

it('includes a committed terminal mirror in the next unrelated delta without reading the whole catalog',async()=>{
  const {store,service,running,a,b,inspect,full,close}=liveFixture();
  try{
    const before=await service.list('live');
    expect(before.sessions.find(s=>s.id===a.id)?.nativeRunState).toBe('active');
    const updatedAt='2026-12-01T23:40:49Z';
    await store.captureKnownAsync({session:{...running,updatedAt,state:'completed'},latestTurn:{id:'first',status:'completed'},
      observedAt:updatedAt,items:[],totalItems:0,coverage:'complete',coverageNote:'',usage:EMPTY_SESSION_USAGE});
    store.renameNativeSession(b.nativeThreadId!,'B changed');
    service.invalidateLiveDirectory([b.id]);
    const after=applyWorkspaceDirectoryUpdate(before,await service.readDirectoryUpdate(before.liveCursor!))!;
    const corrected=after.sessions.find(row=>row.id===a.id);
    expect(corrected).toMatchObject({updatedAt,summary:{latestTurn:{status:'completed'}}});
    expect(corrected?.nativeRunState).toBeUndefined();
    expect(after.sessions.map(row=>row.id)).toEqual(store.directorySessionOrder());
    expect(after.sessions.find(row=>row.id===b.id)?.title).toBe('B changed');
    expect(inspect.mock.calls.at(-1)![0].map(row=>row.id).sort()).toEqual([a.id,b.id].sort());
    expect(full).toHaveBeenCalledTimes(1);
  }finally{await close();}
});

it('rechecks only active rows on a same-cursor reconnect after five seconds and stops after idle',async()=>{
  const {service,active,inspect,full,a,close}=liveFixture();
  vi.useFakeTimers({toFake:['Date']});
  try{
    const start=Date.now(),before=await service.list('live'),read=()=>service.readDirectoryUpdate(before.liveCursor!);
    vi.setSystemTime(start+4999);
    expect((await read()).type).toBe('unchanged');
    expect(inspect).toHaveBeenCalledTimes(1);
    vi.setSystemTime(start+5000);
    expect((await read()).type).toBe('unchanged');
    expect(inspect).toHaveBeenCalledTimes(2);
    active.clear();
    vi.setSystemTime(start+10000);
    const [one,two]=await Promise.all([read(),read()]);
    expect(one).toEqual(two);
    const after=applyWorkspaceDirectoryUpdate(before,one)!;
    expect(after.sessions.find(row=>row.id===a.id)).toMatchObject({nativeRunState:'inactive',summary:{latestTurn:{status:'inProgress'}}});
    expect(inspect.mock.calls.at(-1)![0].map(row=>row.id)).toEqual([a.id]);
    vi.setSystemTime(start+20000);
    expect((await service.readDirectoryUpdate(after.liveCursor!)).type).toBe('unchanged');
    expect(inspect).toHaveBeenCalledTimes(3);
    expect(full).toHaveBeenCalledTimes(1);
  }finally{vi.useRealTimers();await close();}
});

it('queues a shared full baseline when fresh readers arrive during a partial directory read',async()=>{
  const {service,store,active,inspect,full,a,b,close}=liveFixture();
  let release!:()=>void;
  const paused=new Promise<void>(resolve=>{release=resolve;});
  try{
    active.clear();
    const before=await service.list('live');
    service.invalidateLiveDirectory([b.id]);
    inspect.mockImplementationOnce(async()=>{await paused;return new Map();});
    const partial=service.readDirectoryUpdate(before.liveCursor!);
    expect(inspect.mock.calls.at(-1)![0].map(row=>row.id)).toEqual([b.id]);
    store.renameNativeSession(a.nativeThreadId!,'A updated');
    const fresh=Promise.all([service.list('live'),service.list('live')]);
    release();
    await partial;
    const [first,second]=await fresh;
    expect(first).toEqual(second);
    expect(first.sessions.find(s=>s.id===a.id)?.title).toBe('A updated');
    expect(full).toHaveBeenCalledTimes(2);
    expect(inspect).toHaveBeenCalledTimes(3);
  }finally{release();await close();}
});

it('pins the live cursor to every page and replays rename, lifecycle, insertion and deletion to the same snapshot',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'workspace-live-')),store=new WorkspaceStore(join(folder,'catalog.sqlite'));
  try{
    const native=randomUUID();
    const summary={id:native,provider:'codex' as const,title:'before',cwd:'/work',model:null,updatedAt:'2026-12-01',archived:false,state:'idle' as const,stateSource:'native',capabilities:{read:true,send:true,interrupt:true}};
    const original=store.importSession(summary);
    for(let i=0;i<105;i++){
      const draft=store.createSessionDraft(randomUUID(),original.projectId,'local '+i,'/work');
      store.publishSession(draft.id);
    }
    const service=new AppWorkspaceService({store,read:async()=>{throw Error('directory must not read conversation');}});
    const pager=new WorkspaceDirectoryPager();
    const first=await pager.read({pages:'true'},'paired device',()=>service.list('live'));
    expect(first.liveCursor).toEqual(expect.any(String));
    store.renameNativeSession(native,'renamed');
    service.invalidateLiveDirectory([native]);
    const updated=await Promise.all([service.readDirectoryUpdate(first.liveCursor!),service.readDirectoryUpdate(first.liveCursor!)]);
    expect(updated[0]).toEqual(updated[1]);
    expect(updated[0].type).toBe('delta');
    expect(JSON.stringify(updated[0])).not.toContain('local 0');
    const next=await pager.read({pages:'true',cursor:first.page!.nextCursor!},'paired device',()=>{throw Error('unexpected reread');});
    expect(next.liveCursor).toBe(first.liveCursor);
    const baseline={...first,page:undefined,projects:[...first.projects,...next.projects],sessions:[...first.sessions,...next.sessions]};
    const renamed=applyWorkspaceDirectoryUpdate(baseline,updated[0])!;
    expect(renamed.sessions.find(s=>s.id===original.id)?.title).toBe('renamed');
    expect(applyWorkspaceDirectoryUpdate(renamed,updated[0])).toBe(renamed);
    expect(await service.readDirectoryUpdate(renamed.liveCursor!)).toEqual({type:'unchanged',cursor:renamed.liveCursor});
    store.importSession({...summary,title:'renamed',updatedAt:'2099-01-01',state:'inProgress'});
    service.invalidateLiveDirectory([native]);
    const active=applyWorkspaceDirectoryUpdate(renamed,await service.readDirectoryUpdate(renamed.liveCursor!))!;
    expect(active.sessions.find(s=>s.id===original.id)?.summary?.state).toBe('inProgress');
    store.deleteNativeSession(native);
    const replacement=store.importSession({...summary,id:randomUUID(),title:'replacement'});
    service.invalidateLiveDirectory();
    const recovered=applyWorkspaceDirectoryUpdate(baseline,await service.readDirectoryUpdate(first.liveCursor!))!;
    const fresh=await service.list('live');
    expect(recovered.sessions).toEqual(fresh.sessions);
    expect(recovered.sessions.some(s=>s.id===replacement.id)).toBe(true);
    expect(recovered.sessions.some(s=>s.id===original.id)).toBe(false);
    expect((await service.readDirectoryUpdate('other-host')).type).toBe('reset');
    expect(applyWorkspaceDirectoryUpdate({...baseline,liveCursor:'other-host'},updated[0])).toBeNull();
  }finally{await store.close();rmSync(folder,{recursive:true,force:true});}
});

it('shares authoritative reads for simultaneous clients and retains an invalidation arriving during the read',async()=>{
  const folder=mkdtempSync(join(tmpdir(),'workspace-live-')),store=new WorkspaceStore(join(folder,'catalog.sqlite'));
  try{
    let release!:()=>void;
    const paused=new Promise<void>(resolve=>{release=resolve;});
    const inspect=vi.fn(async()=>new Map());
    const service=new AppWorkspaceService({store,read:async()=>{throw Error('unused');},nativeActivity:{inspect}});
    const initial=await service.list('live');
    const project=store.importProject('p','One',['/work'],'p');
    service.invalidateLiveDirectory();
    inspect.mockImplementationOnce(async()=>{await paused;return new Map();});
    const calls=Array.from({length:8},()=>service.readDirectoryUpdate(initial.liveCursor!));
    await vi.waitFor(()=>expect(inspect).toHaveBeenCalledTimes(2));
    store.importProject('p','Two',['/work'],'p');
    service.invalidateLiveDirectory();
    const newest=service.readDirectoryUpdate(initial.liveCursor!);
    release();
    await Promise.all(calls);
    const merged=applyWorkspaceDirectoryUpdate(initial,await newest)!;
    expect(merged.projects.find(p=>p.id===project.id)?.name).toBe('Two');
    expect(inspect).toHaveBeenCalledTimes(3);
  }finally{await store.close();rmSync(folder,{recursive:true,force:true});}
});
