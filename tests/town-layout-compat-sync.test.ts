import {expect,it} from 'vitest';
import {TownLayoutSync} from '../src/client/town/town-layout-sync';
import {TownRoomSync} from '../src/client/town/town-room-sync';
import {emptyTownLayout,type TownLayout,type TownLayoutSnapshot} from '../src/shared/town-layout';
import type {RoomLayout,RoomAnchors,RoomLayoutSnapshot} from '../src/shared/town-room-layout';
import {townSnapshotForClient,roomSnapshotForClient} from '../src/shared/town-layout-compat';
const a='11111111-1111-4111-8111-111111111111',postal='22222222-2222-4222-8222-222222222222',custom='33333333-3333-4333-8333-333333333333';
const buildings={[custom]:{kind:'post-office' as const,name:'离线邮局',x:650,y:700}};

it('keeps postal office recovery without repeatedly writing an old host, then replays it after upgrade',async()=>{
 let supported=false,writes=0,state:TownLayoutSnapshot={revision:4,layout:emptyTownLayout()};
 const project=(layout:TownLayout)=>townSnapshotForClient({revision:0,layout},true,supported).layout!;
 const io={project,read:async()=>structuredClone(state),write:async(value:{revision:number;layout:TownLayout})=>{writes++;state={revision:state.revision+1,layout:structuredClone(project(value.layout))};return structuredClone(state);}};
 const one=new TownLayoutSync({initial:{...emptyTownLayout(),buildings,assignments:{[postal]:custom}},legacy:false,recovery:{version:1,legacy:false,patches:[{buildings,assignments:{[postal]:custom},columns:3}]},io,onChange(){}});
 for(let n=0;n<5;n++)await one.sync();
 expect(writes).toBe(1);expect(state.layout!.columns).toBe(3);expect(state.layout!.buildings?.[custom]).toBeUndefined();expect(one.pending).toBe(true);expect(one.layout.buildings).toEqual(buildings);
 const resumed=new TownLayoutSync({initial:one.layout,legacy:false,recovery:one.recovery,io,onChange(){}});supported=true;await resumed.sync();
 expect(writes).toBe(2);expect(state.layout!.buildings).toEqual(buildings);expect(state.layout!.assignments[postal]).toBe(custom);expect(resumed.pending).toBe(false);
});

it('keeps postal rooms and anchors across old-host polling and reload, then syncs their draft on upgrade',async()=>{
 let supported=false,writes=0,state:RoomLayoutSnapshot={revision:3,layout:{[a]:{building:'office',x:.5,y:0}},anchors:{office:{y:0,members:[a]}}};
 const project=(layout:RoomLayout)=>roomSnapshotForClient({revision:0,layout},true,false,supported,buildings).layout;
 const projectAnchors=(anchors:RoomAnchors)=>roomSnapshotForClient({revision:0,layout:{},anchors},true,true,supported,buildings).anchors!;
 const io={project,projectAnchors,read:async()=>structuredClone(state),write:async(value:RoomLayoutSnapshot)=>{writes++;state={...state,revision:state.revision+1,layout:structuredClone(project(value.layout))};return structuredClone(state);}};
 const point={building:custom,x:.6,y:900},one=new TownRoomSync({initial:{[postal]:point},anchors:{[custom]:{y:700,members:[postal]}},recovery:{[postal]:point,[a]:{building:'office',x:.3,y:120}},io,onChange(){}});
 for(let n=0;n<5;n++)await one.sync();
 expect(writes).toBe(1);expect(state.layout[a].y).toBe(120);expect(state.layout[postal]).toBeUndefined();expect(one.recovery[postal]).toEqual(point);expect(one.anchors[custom]).toEqual({y:700,members:[postal]});
 const resumed=new TownRoomSync({initial:one.layout,anchors:one.anchors,recovery:one.recovery,io,onChange(){}});supported=true;await resumed.sync();
 expect(writes).toBe(2);expect(state.layout[postal]).toEqual(point);expect(resumed.pending).toBe(false);
});

it('retains newer office edits made while a projected write is waiting for acknowledgment',async()=>{
 let state:TownLayoutSnapshot={revision:1,layout:emptyTownLayout()},release!:()=>void,started!:()=>void;
 const gate=new Promise<void>(done=>release=done),writing=new Promise<void>(done=>started=done);
 const project=(layout:TownLayout)=>townSnapshotForClient({revision:0,layout},true,false).layout!;
 const io={project,read:async()=>structuredClone(state),write:async(value:{revision:number;layout:TownLayout})=>{if(state.revision===1){started();await gate;}state={revision:state.revision+1,layout:structuredClone(project(value.layout))};return structuredClone(state);}};
 const one=new TownLayoutSync({initial:emptyTownLayout(),legacy:false,io,onChange(){}});await one.sync();one.change(l=>({...l,columns:3,buildings}));const pending=one.sync();await writing;one.change(l=>({...l,columns:1}));release();await pending;
 expect(state.layout!.columns).toBe(1);expect(one.layout.buildings).toEqual(buildings);expect(one.pending).toBe(true);
});

it('retains a newer room move while the old host acknowledges an earlier projected position',async()=>{
 let state:RoomLayoutSnapshot={revision:1,layout:{[a]:{building:'office',x:.5,y:0}}},release!:()=>void,started!:()=>void;
 const gate=new Promise<void>(done=>release=done),writing=new Promise<void>(done=>started=done);
 const project=(layout:RoomLayout)=>roomSnapshotForClient({revision:0,layout},true,false,false,buildings).layout;
 const io={project,read:async()=>structuredClone(state),write:async(value:RoomLayoutSnapshot)=>{if(state.revision===1){started();await gate;}state={revision:state.revision+1,layout:structuredClone(project(value.layout))};return structuredClone(state);}};
 const one=new TownRoomSync({io,onChange(){}});await one.sync();one.change(l=>({...l,[a]:{building:'office',x:.2,y:120},[postal]:{building:custom,x:.6,y:900}}));const pending=one.sync();await writing;one.change(l=>({...l,[a]:{building:'office',x:.4,y:240}}));release();await pending;
 expect(state.layout[a]).toEqual({building:'office',x:.4,y:240});expect(one.recovery[postal]).toEqual({building:custom,x:.6,y:900});
});
