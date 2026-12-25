import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {createAgentWorkspaceHandlers} from '../src/server/agent-workspace-routes';
import {createRemoteDispatcher} from '../src/server/remote/dispatcher';
import {isAllowedPublicRequest} from '../src/server/public-policy';
import {matchRemoteCall} from '../src/shared/remote/registry';
import {ensureRoomPositions,resetRoomPositions,roomLayoutSnapshotSchema,type RoomLayoutSnapshot,type RoomLayout} from '../src/shared/town-room-layout';
import {TownRoomSync} from '../src/client/town/town-room-sync';
import {emptyTownLayout} from '../src/shared/town-layout';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222',c='33333333-3333-4333-8333-333333333333';
const cleanup:Array<()=>void>=[];afterEach(()=>cleanup.splice(0).forEach(fn=>fn()));
const context={accessMode:'public' as const,csrfToken:'test',signal:new AbortController().signal,assertAuthorized(){}};
it('publishes committed snapshots for project membership, assignment and room moves only',()=>{
 const root=mkdtempSync(join(tmpdir(),'room-events-')),store=new WorkspaceStore(join(root,'workspace.sqlite'));
 cleanup.push(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 const events:Array<{kind:string;revision:number;committed:number}>=[];
 store.onLayoutChange=(kind,snapshot)=>{
  const committed=kind==='town'?store.townLayout():store.townRoomLayout();
  events.push({kind,revision:snapshot.revision,committed:committed.revision});
 };
 const first=store.importProject('first','First',[]);
 expect(events.map(e=>e.kind)).toEqual(['rooms']);
 store.updateTownLayout({revision:0,layout:{...emptyTownLayout(),assignments:{[first.id]:'research'}}});
 const rooms=store.townRoomLayout();
 expect(rooms.layout[first.id].building).toBe('research');
 store.updateTownRoomLayout({revision:rooms.revision,layout:{[first.id]:{building:'research',x:.1,y:10}}});
 expect(()=>store.updateTownRoomLayout({revision:0,layout:{}})).toThrow();
 store.removeProject(first.id);store.restoreProject(first.id);
 expect(events.map(e=>e.kind)).toEqual(['rooms','town','rooms','rooms','rooms','rooms']);
 expect(events.map(e=>e.revision)).toEqual([1,1,2,3,4,5]);
 expect(events.every(e=>e.committed===e.revision)).toBe(true);
});
it('publishes the project room when its first visible session makes a draft project appear',()=>{
 const root=mkdtempSync(join(tmpdir(),'room-publication-')),store=new WorkspaceStore(join(root,'workspace.sqlite'));
 cleanup.push(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 const project=store.createProjectDraft(a,'New room',[]),session=store.createSessionDraft(b,project.id,'New session','');
 const updates:unknown[]=[];
 store.onLayoutChange=(kind,snapshot)=>{if(kind==='rooms')updates.push(snapshot);};
 store.publishSession(session.id);
 expect(store.projectOrder().projectIds).toEqual([project.id]);
 expect(updates).toMatchObject([{revision:1,layout:{[project.id]:{building:'office'}}}]);
});
it('preserves pending moves while accepting room pushes and discards a stale write result',async()=>{
 let release!:()=>void,started!:()=>void,reads=0;
 const writing=new Promise<void>(resolve=>started=resolve),gate=new Promise<void>(resolve=>release=resolve);
 const one=new TownRoomSync({onChange(){},io:{
  read:async()=>{reads++;return {revision:1,layout:{}};},
  write:async({revision,layout})=>{started();await gate;return {revision:revision+1,layout};}
 }});
 await one.sync();one.change(layout=>({...layout,[a]:{building:'office',x:.1,y:10}}));
 const saving=one.sync(undefined,true);await writing;
 const incoming={revision:3,layout:{[a]:{building:'office',x:.2,y:20},[b]:{building:'office',x:.3,y:30}},anchors:{office:{members:[a,b],y:20}}};
 expect(one.receive(incoming)).toBe(true);expect(one.layout[a].y).toBe(10);expect(one.layout[b].y).toBe(30);
 release();await saving;
 expect(one.pending).toBe(false);expect(one.layout).toEqual(incoming.layout);expect(one.anchors).toEqual(incoming.anchors);
 expect(one.receive({revision:2,layout:{}})).toBe(true);expect(one.receive({revision:4,layout:{bad:42}})).toBe(false);
 expect(one.layout).toEqual(incoming.layout);expect(reads).toBe(1);
});
it('persists room positions independently of legacy office saves, with authorization and conflict checks',async()=>{
 const root=mkdtempSync(join(tmpdir(),'room-map-')),file=join(root,'workspace.sqlite');let store=new WorkspaceStore(file);cleanup.push(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 const exec=()=>createRemoteDispatcher(createAgentWorkspaceHandlers({workspace:store,read:async()=>{throw Error('unused');}}));
 const path='/api/workspace/town-room-layout';expect(isAllowedPublicRequest('GET',path)).toBe(true);expect(isAllowedPublicRequest('POST',path)).toBe(true);
 const read=matchRemoteCall('GET',path)!;expect(read).not.toBeNull();expect(await exec()(read,context)).toMatchObject({body:{revision:0,layout:{}}});
 const layout:RoomLayout={[a]:{building:'office',x:.3,y:-160}};
 const write=matchRemoteCall('POST',path,{revision:0,layout})!;expect(write).not.toBeNull();expect(await exec()(write,context)).toMatchObject({status:200,body:{revision:1,layout}});
 expect(await exec()(write,context)).toMatchObject({status:409});
 store.updateTownLayout({revision:0,layout:emptyTownLayout()});store.close();store=new WorkspaceStore(file);
 expect(await exec()(read,context)).toMatchObject({body:{revision:1,layout}});
 expect(await exec()(matchRemoteCall('POST',path,{revision:1,layout:{}})!,{...context,assertAuthorized(){throw Object.assign(Error('denied'),{status:403});}})).toMatchObject({status:403});
 expect(matchRemoteCall('POST',path,{revision:1,layout:{[a]:{building:'office',x:2,y:0}}})).toBeNull();
 expect(roomLayoutSnapshotSchema.parse(store.townRoomLayout())).toMatchObject({revision:1,layout});
 const legacy=await exec()(read,context);expect(legacy).toMatchObject({body:{revision:1,layout}});expect((legacy as {body:object}).body).not.toHaveProperty('anchors');
 const modern=matchRemoteCall('GET',path+'?anchors=true')!;expect(modern).not.toBeNull();expect(await exec()(modern,context)).toMatchObject({status:200,body:{anchors:expect.any(Object)}});
});
it('puts new rooms above the existing world without changing manual positions, and resets only one building',()=>{
 const initial=ensureRoomPositions({},[{id:a},{id:b}],{});expect(initial[b].y).toBeLessThan(initial[a].y);expect(initial[a].x).not.toBe(initial[b].x);
 const moved={...initial,[a]:{building:'office' as const,x:.43,y:-800}};
 const added=ensureRoomPositions(moved,[{id:a},{id:b},{id:c}],{});expect(added[a]).toEqual(moved[a]);expect(added[c].y).toBeLessThan(moved[a].y);
 const reassigned=ensureRoomPositions(added,[{id:a},{id:b},{id:c}],{[b]:'research'});expect(reassigned[b].building).toBe('research');expect(reassigned[a]).toEqual(moved[a]);
 expect(resetRoomPositions(reassigned,[a,c],'office')[b]).toEqual(reassigned[b]);
});
function host(){let state:RoomLayoutSnapshot={revision:0,layout:{}},offline=false,lose=false;return {get state(){return state;},offline:(v:boolean)=>{offline=v;},lose:()=>{lose=true;},io:{read:async()=>{if(offline)throw Error('offline');return structuredClone(state);},write:async(input:RoomLayoutSnapshot)=>{if(offline)throw Error('offline');if(input.revision!==state.revision)throw Object.assign(Error('conflict'),{status:409});state={revision:state.revision+1,layout:structuredClone(input.layout)};if(lose){lose=false;throw Error('lost');}return structuredClone(state);}}};}
it('merges two devices by room and recovers a lost write without dropping pending positions',async()=>{
 const s=host(),one=new TownRoomSync({io:s.io,onChange(){}}),two=new TownRoomSync({io:s.io,onChange(){}});await one.sync();await two.sync();
 s.offline(true);one.change(l=>({...l,[a]:{building:'office',x:.2,y:10}}));two.change(l=>({...l,[b]:{building:'office',x:.8,y:140}}));await one.sync();expect(one.pending).toBe(true);expect(one.layout[a].y).toBe(10);
 s.offline(false);s.lose();await one.sync();expect(one.pending).toBe(true);await two.sync();await one.sync();
 expect(s.state.layout).toEqual({...one.layout,...two.layout});expect(Object.keys(s.state.layout)).toHaveLength(2);expect(one.pending).toBe(false);
 const resumed=new TownRoomSync({io:s.io,onChange(){},initial:one.layout,recovery:{[c]:{building:'school',x:.5,y:0}}});await resumed.sync();expect(resumed.layout[c].building).toBe('school');
});
it('initializes rooms on the host and atomically relocates them with building assignments',()=>{
 const root=mkdtempSync(join(tmpdir(),'room-init-')),store=new WorkspaceStore(join(root,'workspace.sqlite'));cleanup.push(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 const first=store.importProject('first','First',[]),second=store.importProject('second','Second',[]);
 const initial=store.townRoomLayout();expect(Object.keys(initial.layout)).toContain(first.id);expect(initial.layout[second.id].y).toBeLessThan(initial.layout[first.id].y);
 const manual={...initial.layout,[first.id]:{building:'office' as const,x:.42,y:-900}};store.updateTownRoomLayout({revision:initial.revision,layout:manual});
 store.updateTownLayout({revision:0,layout:{...emptyTownLayout(),assignments:{[second.id]:'research'}}});
 const relocated=store.townRoomLayout();expect(relocated.layout[second.id].building).toBe('research');expect(relocated.layout[first.id]).toEqual(manual[first.id]);
 const third=store.importProject('third','Third',[]);expect(store.townRoomLayout().layout[third.id].y).toBeLessThan(-900);
});

it('persists the shared origin across a top-room move and compacts it only after membership changes',()=>{
 const root=mkdtempSync(join(tmpdir(),'room-anchor-')),store=new WorkspaceStore(join(root,'workspace.sqlite'));cleanup.push(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 const first=store.importProject('one','One',[]),initial=store.townRoomLayout();expect(initial.anchors?.office?.y).toBe(0);
 store.updateTownRoomLayout({revision:initial.revision,layout:{...initial.layout,[first.id]:{building:'office',x:.5,y:80}}});
 const moved=store.townRoomLayout();expect(moved.anchors?.office?.y).toBe(0);expect(moved.layout[first.id].y).toBe(80);
 const second=store.importProject('two','Two',[]),added=store.townRoomLayout();expect(added.anchors?.office?.y).toBe(added.layout[second.id].y);expect(added.layout[first.id].y).toBe(80);
 store.removeProject(second.id);const compact=store.townRoomLayout();expect(compact.anchors?.office?.y).toBe(80);expect(compact.layout[first.id].y).toBe(80);
});
