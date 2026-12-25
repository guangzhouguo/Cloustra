import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionDetail, SessionItem } from '../shared/types';
import { applySessionSync, createSessionSyncReader, createSyncScheduler } from './session-sync';

const item = (id:string, text=id, turnId='turn-a'):SessionItem => ({id,text,turnId,role:'assistant',kind:'message',timestamp:null});
const detail = (items:SessionItem[] = [item('first'),item('second')]):SessionDetail => ({
  session:{id:'thread-a',provider:'codex',title:'Test',cwd:'/test',model:null,updatedAt:'2026-10-11',archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:true,interrupt:false}},
  items,coverage:'complete',coverageNote:'Complete',totalItems:items.length,
  usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'native',note:''},observedAt:'2026-10-11T00:00:00Z',
});
afterEach(()=>vi.useRealTimers());

describe('session sync projection',()=>{
  it('retains untouched message/image references while applying reordering, removals and edited rows',()=>{
    const original=detail([item('same','first','turn-a'),{...item('same','second','turn-b'),images:[{id:'photo',name:'photo',url:'/image'}]},item('old')]);
    const first=applySessionSync(null,{type:'snapshot',cursor:'one',detail:original},'thread-a');
    const {items,...meta}=detail();
    const next=applySessionSync(first,{type:'delta',cursor:'two',baseCursor:'one',meta,order:['turn-b:same','turn-a:same','turn-a:new'],upserts:[item('same','changed'),item('new')],removed:['turn-a:old']},'thread-a');
    expect(next.detail.items.map(row=>row.text)).toEqual(['second','changed','new']);
    expect(next.detail.items[0]).toBe(original.items[1]);
    expect(next.detail.items[0].images).toBe(original.items[1].images);
    expect(original.items[0].text).toBe('first');
    expect(next.cursor).toBe('two');
  });
  it('keeps the exact state on unchanged responses and reuses equal snapshot rows',()=>{
    const first=applySessionSync(null,{type:'snapshot',cursor:'one',detail:detail()},'thread-a');
    expect(applySessionSync(first,{type:'unchanged',cursor:'one',observedAt:'later'},'thread-a')).toBe(first);
    const equal=applySessionSync(first,{type:'snapshot',cursor:'two',detail:structuredClone(first.detail)},'thread-a');
    expect(equal.detail).toBe(first.detail);
    expect(equal.detail.items).toBe(first.detail.items);
  });
  it('rejects stale bases, wrong scopes, duplicate identities and incomplete deltas before publishing',()=>{
    const first=applySessionSync(null,{type:'snapshot',cursor:'one',detail:detail()},'thread-a');
    const {items,...meta}=detail();
    const delta={type:'delta' as const,cursor:'two',baseCursor:'one',meta,order:['turn-a:first','turn-a:second'],upserts:[],removed:[]};
    for(const value of [{...delta,baseCursor:'stale'},{...delta,order:['turn-a:first','missing']},{...delta,order:['turn-a:first']},{...delta,order:['turn-a:first','turn-a:first']},{...delta,removed:['turn-a:first']},{...delta,upserts:[item('first'),item('first')]}]) expect(()=>applySessionSync(first,value,'thread-a')).toThrow();
    expect(()=>applySessionSync(null,{type:'snapshot',cursor:'one',detail:detail([item('same'),item('same')])},'thread-a')).toThrow();
    expect(()=>applySessionSync(first,{type:'snapshot',cursor:'two',detail:detail()},'thread-b')).toThrow();
    expect(()=>applySessionSync(first,{type:'unchanged',cursor:'wrong',observedAt:'later'},'thread-a')).toThrow();
  });
  it('recovers a rejected delta with one full read and keeps the previous rows on a failed transport',async()=>{
    const paths:string[]=[];let call=0;
    const reader=createSessionSyncReader('thread-a',async path=>{
      paths.push(path);call++;
      if(call===1)return {type:'snapshot',cursor:'one',detail:detail()};
      if(call===2)return {type:'delta',cursor:'two',baseCursor:'bad',meta:{},order:[],upserts:[],removed:[]};
      if(call===3)return {type:'snapshot',cursor:'two',detail:detail([item('new')])};
      if(call===4)throw new Error('offline');
      return {type:'snapshot',cursor:'three',detail:detail()};
    });
    const signal=new AbortController().signal;
    await reader.read(signal);expect((await reader.read(signal)).items[0].id).toBe('new');
    expect(paths[1]).toContain('cursor=one');expect(paths[2]).not.toContain('cursor=');
    await expect(reader.read(signal)).rejects.toThrow('offline');
    await reader.read(signal);expect(paths[4]).not.toContain('cursor=');
  });
  it('does not publish a response after the selected session is disposed',async()=>{
    let finish!:(value:unknown)=>void;
    const reader=createSessionSyncReader('thread-a',()=>new Promise(resolve=>{finish=resolve;}));
    const controller=new AbortController();const pending=reader.read(controller.signal);
    controller.abort();finish({type:'snapshot',cursor:'late',detail:detail()});
    await expect(pending).rejects.toMatchObject({name:'AbortError'});
  });
  it('keeps a resumed cursor when an older cancelled request rejects late',async()=>{
    const paths:string[]=[];let rejectOld!:(error:Error)=>void;
    const reader=createSessionSyncReader('thread-a',async path=>{
      paths.push(path);
      if(paths.length===1)return {type:'snapshot',cursor:'one',detail:detail()};
      if(paths.length===2)return new Promise((_resolve,reject)=>{rejectOld=reject;});
      if(paths.length===3)return {type:'snapshot',cursor:'two',detail:detail()};
      return {type:'unchanged',cursor:'two',observedAt:'later'};
    });
    await reader.read(new AbortController().signal);
    const old=new AbortController(),pending=reader.read(old.signal);
    const rejected=expect(pending).rejects.toThrow();old.abort();
    await reader.read(new AbortController().signal);rejectOld(new DOMException('Cancelled','AbortError'));await rejected;
    await reader.read(new AbortController().signal);
    expect(paths[2]).toContain('cursor=one');expect(paths[3]).toContain('cursor=two');
  });
});

describe('coalesced sync scheduling',()=>{
  it('does not starve a scheduled read while streaming notifications continue',async()=>{
    vi.useFakeTimers();const run=vi.fn(async()=>{});
    const scheduler=createSyncScheduler({run});
    scheduler.trigger();await vi.advanceTimersByTimeAsync(150);scheduler.trigger();
    await vi.advanceTimersByTimeAsync(50);expect(run).toHaveBeenCalledOnce();scheduler.stop();
  });
  it('coalesces bursts, preserves valid slow reads and runs exactly one trailing catchup',async()=>{
    vi.useFakeTimers();const runs:Array<{signal:AbortSignal;finish:()=>void}>=[];
    const scheduler=createSyncScheduler({run:signal=>new Promise<void>(finish=>runs.push({signal,finish})),intervalMs:10000});
    scheduler.trigger();scheduler.trigger();scheduler.trigger();
    await vi.advanceTimersByTimeAsync(200);expect(runs).toHaveLength(1);
    scheduler.trigger();scheduler.trigger(true);await vi.advanceTimersByTimeAsync(1000);
    expect(runs).toHaveLength(1);expect(runs[0].signal.aborted).toBe(false);
    runs[0].finish();await vi.advanceTimersByTimeAsync(200);expect(runs).toHaveLength(2);
    runs[1].finish();await vi.advanceTimersByTimeAsync(9999);expect(runs).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);expect(runs).toHaveLength(3);scheduler.stop();
    expect(runs[2].signal.aborted).toBe(true);runs[2].finish();
  });
  it('catches up immediately in foreground and ignores queued work after disposal',async()=>{
    vi.useFakeTimers();let active=false;const run=vi.fn(async()=>{});
    const scheduler=createSyncScheduler({run,active:()=>active,intervalMs:5000});
    scheduler.trigger(true);await vi.advanceTimersByTimeAsync(5000);expect(run).not.toHaveBeenCalled();
    active=true;scheduler.trigger(true);await vi.advanceTimersByTimeAsync(0);expect(run).toHaveBeenCalledOnce();
    scheduler.trigger();scheduler.stop();await vi.advanceTimersByTimeAsync(20000);expect(run).toHaveBeenCalledOnce();
  });
});
it('an event-only scheduler does not poll on an idle page or after a failed check',async()=>{
 vi.useFakeTimers();try{let runs=0;const scheduler=createSyncScheduler({run:async()=>{runs++;if(runs===2)throw Error('offline');},intervalMs:null});scheduler.trigger(true);await vi.advanceTimersByTimeAsync(120000);expect(runs).toBe(1);scheduler.trigger();await vi.advanceTimersByTimeAsync(120000);expect(runs).toBe(2);scheduler.trigger();await vi.advanceTimersByTimeAsync(200);expect(runs).toBe(3);scheduler.stop();}finally{vi.useRealTimers();}
});
it('uses a slow healthy reconciliation sweep while events still trigger immediate catchup',async()=>{
 vi.useFakeTimers();let ready=true,runs=0;const started=Date.now();
 const scheduler=createSyncScheduler({run:async()=>{runs++;},intervalMs:()=>ready?30000:5000});
 try{scheduler.trigger(true);await vi.advanceTimersByTimeAsync(0);expect(runs).toBe(1);await vi.runOnlyPendingTimersAsync();expect(Date.now()-started).toBe(30000);expect(runs).toBe(2);
 ready=false;scheduler.trigger(true);await vi.advanceTimersByTimeAsync(0);await vi.advanceTimersByTimeAsync(5000);expect(runs).toBe(4);
 scheduler.trigger();await vi.advanceTimersByTimeAsync(200);expect(runs).toBe(5);
 }finally{scheduler.stop();vi.useRealTimers();}
});
