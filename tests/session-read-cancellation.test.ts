import {expect,it,vi} from 'vitest';
import {shareSessionReads,SessionSync} from '../src/server/session-sync.js';

it('waits for the in-flight revision instead of overlapping history reads, then loads the newest body',async()=>{
 let revision=1,active=0,peak=0,release!:()=>void;
 const read=shareSessionReads(async()=>{
  const observed=revision;peak=Math.max(peak,++active);
  if(observed===1)await new Promise<void>(resolve=>{release=resolve;});
  active--;return {revision:observed};
 },()=>revision);
 const first=read('codex','one',100);await vi.waitFor(()=>expect(release).toBeTypeOf('function'));
 revision=2;const second=read('codex','one',100),third=read('codex','one',100);
 await Promise.resolve();expect(peak).toBe(1);release();
 expect(await first).toEqual({revision:1});expect(await second).toEqual({revision:2});expect(await third).toEqual({revision:2});expect(peak).toBe(1);
});

it('cancels an abandoned consumer without aborting another reader of the same history',async()=>{
 let release!:()=>void,underlying!:AbortSignal;
 const read=shareSessionReads(async(_app:string,_id:string,_limit:number,signal:AbortSignal)=>{
  underlying=signal;await new Promise<void>(resolve=>{release=resolve;});signal.throwIfAborted();return {text:'reply'};
 });
 const abort=new AbortController(),first=read('codex','one',100,abort.signal).catch(error=>error),second=read('codex','one',100);
 await vi.waitFor(()=>expect(release).toBeTypeOf('function'));abort.abort();
 expect(await Promise.race([first,new Promise(resolve=>setTimeout(()=>resolve('still blocked'),100))])).toMatchObject({name:'AbortError'});
 expect(underlying.aborted).toBe(false);release();expect(await second).toEqual({text:'reply'});
});

it('stops post-read work when the last consumer leaves, and lets the next request recover',async()=>{
 let release!:()=>void,underlying!:AbortSignal,presented=0;
 const read=shareSessionReads(async(_app:string,_id:string,_limit:number,signal:AbortSignal)=>{
  underlying=signal;await new Promise<void>(resolve=>{release=resolve;});signal.throwIfAborted();presented++;return {text:'reply'};
 });
 const abort=new AbortController(),first=read('codex','one',100,abort.signal).catch(error=>error);
 await vi.waitFor(()=>expect(release).toBeTypeOf('function'));abort.abort();
 expect(await Promise.race([first,new Promise(resolve=>setTimeout(()=>resolve('still blocked'),100))])).toMatchObject({name:'AbortError'});
 expect(underlying.aborted).toBe(true);release();await Promise.resolve();await Promise.resolve();expect(presented).toBe(0);
});
