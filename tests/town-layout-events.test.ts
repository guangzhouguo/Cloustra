import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {emptyTownLayout,type TownLayoutSnapshot} from '../src/shared/town-layout';
import {TownLayoutSync} from '../src/client/town/town-layout-sync';
import {watchTownLayout} from '../src/client/town/watch-town-layout';

const transport=vi.hoisted(()=>({available:true,receive:undefined as ((value:unknown)=>void)|undefined}));
vi.mock('../src/client/layout-events',()=>({
 layoutPushAvailable:()=>transport.available,
 subscribeLayoutUpdates:(_kind:string,receive:(value:unknown)=>void)=>{
  transport.receive=receive;
  return ()=>{transport.receive=undefined;};
 },
}));

beforeEach(()=>{
 vi.useFakeTimers();
 vi.stubGlobal('window',new EventTarget());
 vi.stubGlobal('document',Object.assign(new EventTarget(),{hidden:false}));
 vi.stubGlobal('navigator',{onLine:true});
 transport.available=true;
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});

function start(){
 let reads=0,writes=0;
 const host:TownLayoutSnapshot={revision:1,layout:emptyTownLayout()};
 const engine=new TownLayoutSync({initial:emptyTownLayout(),legacy:false,onChange(){},io:{
  read:async()=>{reads++;return structuredClone(host);},
  write:async({revision,layout})=>{
   if(++writes===1)throw Error('connection lost');
   host.revision=revision+1;host.layout=layout;
   return structuredClone(host);
  }
 }});
 const observer=watchTownLayout('town',engine);
 return {observer,engine,host,get reads(){return reads;},get writes(){return writes;}};
}

it('uses the first socket snapshot, stays idle and retries an interrupted edit without another push',async()=>{
 const test=start();
 try{
  transport.receive!(test.host);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(test.reads).toBe(0);expect(test.engine.loaded).toBe(true);
  test.engine.change(layout=>({...layout,columns:3}));test.observer.edit();
  await vi.advanceTimersByTimeAsync(200);
  expect(test.writes).toBe(1);expect(test.engine.pending).toBe(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(test.host.layout?.columns).toBe(3);expect(test.engine.pending).toBe(false);
  expect(test.reads).toBe(1);expect(test.writes).toBe(2);
 }finally{test.observer.stop();}
});

it('recovers missing initial snapshots, follows capability changes and stops after disposal',async()=>{
 const test=start();
 await vi.advanceTimersByTimeAsync(60_000);
 expect(test.reads).toBe(1);
 transport.available=false;
 transport.receive!(undefined);
 await vi.advanceTimersByTimeAsync(31_000);
 expect(test.reads).toBeGreaterThan(2);
 transport.available=true;
 transport.receive!({revision:3,layout:{...emptyTownLayout(),columns:1}});
 const reads=test.reads;
 await vi.advanceTimersByTimeAsync(60_000);
 expect(test.engine.layout.columns).toBe(1);expect(test.reads).toBe(reads);
 window.dispatchEvent(new Event('focus'));
 await vi.advanceTimersByTimeAsync(1_000);
 expect(test.reads).toBe(reads+1);
 test.observer.stop();expect(transport.receive).toBeUndefined();
 window.dispatchEvent(new Event('online'));
 await vi.advanceTimersByTimeAsync(60_000);
 expect(test.reads).toBe(reads+1);
});

it('reopens the same layout immediately after an in-flight read was cancelled',async()=>{
 let reads=0;
 transport.available=false;
 const engine=new TownLayoutSync({initial:emptyTownLayout(),legacy:false,onChange(){},io:{
  read:async()=>({revision:++reads,layout:{...emptyTownLayout(),columns:3}}),
  write:async()=>{throw Error('unexpected write');}
 }});
 const first=watchTownLayout('town',engine);
 first.stop();
 const second=watchTownLayout('town',engine);
 try{
  await vi.advanceTimersByTimeAsync(100);
  expect(engine.layout.columns).toBe(3);expect(engine.loaded).toBe(true);
 }finally{second.stop();}
});

it('does not keep retrying a failed initial GET after a healthy socket supplied the layout',async()=>{
 let reads=0,rejectRead!:(error:Error)=>void;
 transport.available=false;
 const engine=new TownLayoutSync({initial:emptyTownLayout(),legacy:false,onChange(){},io:{
  read:()=>{reads++;return new Promise((_,reject)=>rejectRead=reject);},
  write:async()=>{throw Error('unexpected write');}
 }});
 const observer=watchTownLayout('town',engine);
 try{
  transport.available=true;
  transport.receive!({revision:3,layout:{...emptyTownLayout(),columns:1}});
  rejectRead(Error('connection replaced'));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(reads).toBe(1);expect(engine.layout.columns).toBe(1);
 }finally{observer.stop();}
});
