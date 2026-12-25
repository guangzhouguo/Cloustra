import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const state=vi.hoisted(()=>({mode:'local',direct:false,generation:0,access:new AbortController(),get:vi.fn(),save:vi.fn(),stored:null as unknown}));
vi.mock('../src/client/api',()=>({apiGet:state.get,getAccessMode:()=>state.mode,directSelected:()=>state.direct,getAccessSignal:()=>state.access.signal,isPairedRoomAccess:()=>state.mode==='paired',captureAccessCheck:()=>{const generation=state.generation;return()=>{if(generation!==state.generation)throw Error('revoked');};}}));
vi.mock('../src/client/workspace-session-cache',()=>({readSharedWorkspaceDirectory:()=>state.stored,rememberSharedWorkspaceDirectory:state.save}));
import {sharedWorkspaceDirectory,readSharedWorkspaceDirectoryOnce} from '../src/client/workspace-directory-client';
import {setAccountScope,setPairedRoomScope} from '../src/client/computer-scope';
const directory={projects:[],sessions:[],observedAt:'now',sync:{available:true,note:''},liveCursor:'one'};
beforeEach(()=>{
 const values=new Map<string,string>(),storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)};
 const win={location:{pathname:'/',origin:'https://fixture.invalid',search:''},localStorage:storage,parent:null as unknown};win.parent=win;vi.stubGlobal('window',win);
 state.mode='local';state.direct=false;state.generation=0;state.access=new AbortController();state.stored=null;state.get.mockReset().mockResolvedValue(directory);state.save.mockReset();setAccountScope(null);setPairedRoomScope(false);
});
afterEach(()=>{state.access.abort();setAccountScope(null);setPairedRoomScope(false);vi.unstubAllGlobals();});
it('deduplicates simultaneous chooser reads with the project and office reader',async()=>{
 const a=readSharedWorkspaceDirectoryOnce(),b=readSharedWorkspaceDirectoryOnce();expect(await a).toEqual(directory);expect(await b).toEqual(directory);expect(state.get).toHaveBeenCalledTimes(1);
});
it('keeps paired grants, explicit direct routing and account scopes out of the full-account directory',()=>{
 state.stored=directory;
 const full=sharedWorkspaceDirectory();expect(full.snapshot.directory).toEqual(directory);
 state.mode='paired';setPairedRoomScope(true);const paired=sharedWorkspaceDirectory();expect(paired).not.toBe(full);expect(paired.snapshot.directory).toBeNull();
 state.mode='public';setPairedRoomScope(false);state.direct=true;const direct=sharedWorkspaceDirectory();expect(direct).not.toBe(full);
 state.direct=false;setAccountScope('11111111-1111-4111-8111-111111111111');const first=sharedWorkspaceDirectory();setAccountScope('22222222-2222-4222-8222-222222222222');expect(sharedWorkspaceDirectory()).not.toBe(first);
});
it('clears subscribed data immediately on access revocation and rejects an obsolete reader',async()=>{
 const reader=sharedWorkspaceDirectory(),listener=vi.fn();reader.subscribe(listener);await vi.waitFor(()=>expect(reader.snapshot.directory).toEqual(directory));
 state.generation++;state.access.abort();expect(listener.mock.lastCall?.[0].directory).toBeNull();expect(sharedWorkspaceDirectory()).not.toBe(reader);
});
it('can reenter a route after an old reader was retired while switching to direct',()=>{
 state.mode='public';const original=sharedWorkspaceDirectory();state.direct=true;original.refresh();expect(original.closed).toBe(true);state.direct=false;
 const restored=sharedWorkspaceDirectory();expect(restored).not.toBe(original);expect(restored.closed).toBe(false);
});
it('rejects a one-shot directory read if its owning grant disappears before completion',async()=>{
 state.get.mockImplementation(()=>new Promise(()=>{}));const pending=readSharedWorkspaceDirectoryOnce();state.generation++;state.access.abort();await expect(pending).rejects.toMatchObject({name:'AbortError'});
});
it('keeps an optimistic display title out of the baseline reused after a route change',()=>{
 state.mode='public';state.stored={...directory,projects:[{id:'11111111-1111-4111-8111-111111111111',name:'Project',roots:[],nativeProjectId:null}],sessions:[{id:'22222222-2222-4222-8222-222222222222',projectId:'11111111-1111-4111-8111-111111111111',nativeThreadId:'33333333-3333-4333-8333-333333333333',title:'Original',cwd:'',agent:'codex',collaboration:'no_execute',archived:false,updatedAt:'now',summary:null}]};
 state.save.mockImplementation(value=>{state.stored=value;});
 const reader=sharedWorkspaceDirectory();reader.beginRename('33333333-3333-4333-8333-333333333333','Uncommitted');expect(reader.snapshot.directory?.sessions[0].title).toBe('Uncommitted');
 state.direct=true;reader.refresh();state.direct=false;expect(sharedWorkspaceDirectory().snapshot.directory?.sessions[0].title).toBe('Original');
});
