import {expect,it} from 'vitest';
import {TownLayoutSync} from '../src/client/town/town-layout-sync';
import {emptyTownLayout,type TownLayoutSnapshot,type TownLayout} from '../src/shared/town-layout';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
const rect={x:8,y:8,width:700,height:640};
const seed:TownLayout={...emptyTownLayout(),windows:[a,b],positions:{[a]:rect,[b]:{...rect,x:720}}};
it('applies a pushed office immediately and keeps it when an older read completes',async()=>{
 let finish!:(value:TownLayoutSnapshot)=>void;
 const read=new Promise<TownLayoutSnapshot>(resolve=>finish=resolve);
 const one=new TownLayoutSync({initial:emptyTownLayout(),legacy:false,io:{read:()=>read,write:async()=>{throw Error('unexpected write');}},onChange(){}});
 const loading=one.sync();
 expect(one.receive({revision:4,layout:seed})).toBe(true);
 expect(one.layout).toEqual(seed);
 finish({revision:2,layout:emptyTownLayout()});
 await loading;
 expect(one.receive({revision:3,layout:emptyTownLayout()})).toBe(true);
 expect(one.receive({revision:5,layout:{columns:1}})).toBe(false);
 expect(one.layout).toEqual(seed);
});
it('keeps a newer office push across a delayed write receipt and rebases the next local edit',async()=>{
 let release!:()=>void,started!:()=>void,reads=0;
 const writing=new Promise<void>(resolve=>started=resolve),gate=new Promise<void>(resolve=>release=resolve);
 const writes:number[]=[];
 const one=new TownLayoutSync({initial:emptyTownLayout(),legacy:false,onChange(){},io:{
  read:async()=>{reads++;return {revision:1,layout:seed};},
  write:async({revision,layout})=>{writes.push(revision);if(revision===1){started();await gate;}return {revision:revision+1,layout};}
 }});
 await one.sync();one.change(layout=>({...layout,columns:3}));
 const sending=one.sync(undefined,true);await writing;
 one.change(layout=>({...layout,positions:{...layout.positions,[a]:{...rect,x:111}}}));
 one.receive({revision:3,layout:{...seed,columns:1,positions:{...seed.positions,[b]:{...rect,y:222}}}});
 expect(one.layout.positions[a].x).toBe(111);
 expect(one.layout.positions[b].y).toBe(222);
 release();await sending;
 expect(writes).toEqual([1,3]);expect(reads).toBe(1);expect(one.pending).toBe(false);
 expect(one.layout.columns).toBe(1);expect(one.layout.positions[a].x).toBe(111);expect(one.layout.positions[b].y).toBe(222);
});
function server(){let state:TownLayoutSnapshot={revision:1,layout:structuredClone(seed)},offline=false,lose=false;const io={read:async()=>{if(offline)throw Error('offline');return structuredClone(state);},write:async(input:{revision:number;layout:TownLayout})=>{if(offline)throw Error('offline');if(input.revision!==state.revision)throw Object.assign(Error('conflict'),{status:409});state={revision:state.revision+1,layout:structuredClone(input.layout)};if(lose){lose=false;throw Error('lost');}return structuredClone(state);}};return {io,get state(){return state;},set:(value:TownLayoutSnapshot)=>{state=value;},offline:(v:boolean)=>{offline=v;},lose:()=>{lose=true;}};}
function client(s:ReturnType<typeof server>,initial=emptyTownLayout(),legacy=false){return new TownLayoutSync({initial,legacy,io:s.io,onChange(){}});}
it('migrates the first legacy layout, but an existing or intentionally empty host office wins on other devices',async()=>{const s=server();s.set({revision:0,layout:null});const first=client(s,seed,true);await first.sync();expect(s.state.layout).toEqual(seed);const other=client(s,{...seed,windows:[b]},true);await other.sync();expect(other.layout).toEqual(seed);s.set({revision:3,layout:emptyTownLayout()});await other.sync();expect(other.layout.windows).toEqual([]);});
it('merges concurrent edits to separate windows and makes another device converge without reload',async()=>{const s=server(),one=client(s),two=client(s);await Promise.all([one.sync(),two.sync()]);one.change(l=>({...l,positions:{...l.positions,[a]:{...rect,x:110}}}));two.change(l=>({...l,positions:{...l.positions,[b]:{...rect,y:220}}}));await Promise.all([one.sync(),two.sync()]);await one.sync();expect(one.layout.positions[a].x).toBe(110);expect(one.layout.positions[b].y).toBe(220);expect(two.layout).toEqual(one.layout);});
it('keeps offline edits and lost acknowledgements, without resurrecting a window removed on another device',async()=>{const s=server(),one=client(s),two=client(s);await Promise.all([one.sync(),two.sync()]);s.offline(true);one.change(l=>({...l,positions:{...l.positions,[a]:{...rect,x:110}}}));await one.sync();expect(one.layout.positions[a].x).toBe(110);expect(one.pending).toBe(true);s.offline(false);two.change(l=>({...l,windows:[b]}));await two.sync();s.lose();await one.sync();await one.sync();expect(s.state.layout!.windows).toEqual([b]);expect(one.pending).toBe(false);});
it('applies rapid focus and geometry edits atomically and ignores a stale read until queued changes are replayed',async()=>{const s=server(),one=client(s);await one.sync();one.change(l=>({...l,windows:[b,a]}));one.change(l=>({...l,positions:{...l.positions,[a]:{...rect,x:200}}}));expect(one.layout.windows).toEqual([b,a]);await one.sync();expect(one.layout.positions[a].x).toBe(200);expect(one.layout.windows).toEqual([b,a]);});
it('persists pending patches across a browser reload and does not re-import old cache after successful migration',async()=>{const s=server(),one=client(s);await one.sync();s.offline(true);one.change(l=>({...l,positions:{...l.positions,[a]:{...rect,x:88}}}));await one.sync();const recovery=one.recovery;const reloaded=new TownLayoutSync({initial:one.layout,legacy:true,recovery,io:s.io,onChange(){}});s.offline(false);await reloaded.sync();expect(s.state.layout!.positions[a].x).toBe(88);expect(reloaded.recovery.legacy).toBe(false);});
it('restores this tab’s pending office windows over a shared cache before the host is reachable',async()=>{
 const s=server(),one=client(s);await one.sync();s.offline(true);
 one.change(l=>({...l,windows:[b],positions:{[b]:{...rect,x:250}}}));
 const shared={...seed,columns:3 as const};
 const reopened=new TownLayoutSync({initial:shared,legacy:false,recovery:one.recovery,io:s.io,onChange(){}});
 expect(reopened.layout.windows).toEqual([b]);
 expect(reopened.layout.positions[b].x).toBe(250);
 expect(reopened.layout.columns).toBe(3);
 await reopened.sync();expect(reopened.pending).toBe(true);expect(reopened.layout.windows).toEqual([b]);
 s.set({revision:2,layout:shared});s.offline(false);await reopened.sync();
 expect(reopened.pending).toBe(false);expect(s.state.layout).toEqual(reopened.layout);
});
it('materializes missing legacy window geometry before a focus/reorder so the first drag cannot change its default position',async()=>{
 const s=server();s.set({revision:1,layout:{...seed,positions:{}}});const one=client(s);await one.sync();const before=one.layout.positions[a];expect(before).toBeDefined();
 one.change(l=>({...l,windows:[b,a]}));await one.sync();const two=client(s);await two.sync();expect(two.layout.positions[a]).toEqual(before);expect(one.layout.positions[a]).toEqual(before);
});

it('distinguishes a failed refresh from unsaved edits and skips unchanged layout notifications',async()=>{
 const host=server();let changes=0;
 const one=new TownLayoutSync({initial:emptyTownLayout(),legacy:false,io:host.io,onChange:()=>changes++});
 await one.sync();const initial=changes;expect(initial).toBeGreaterThan(0);
 await one.sync();expect(changes).toBe(initial);
 host.offline(true);await one.sync();expect(one.layout.windows).toEqual([a,b]);expect(changes).toBe(initial);expect(one.pending).toBe(false);
 one.change(l=>({...l,windows:[a]}));const edited=changes;await one.sync();expect(changes).toBe(edited);expect(one.pending).toBe(true);
 host.offline(false);await one.sync();expect(one.pending).toBe(false);expect(host.state.layout?.windows).toEqual([a]);
});
