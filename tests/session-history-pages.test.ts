import {describe,expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {SessionConversation} from '../src/client/SessionConversation';
import {SessionCache} from '../src/client/session-cache';
import type {SessionDetail,SessionHistoryPage,SessionItem} from '../src/shared/types';
import {presentSessionItems} from '../src/server/session-presentation';
import {activitySummary,conversationEntries} from '../src/shared/conversation';

const item=(n:number,text=`message ${n}`):SessionItem=>({id:String(n),turnId:'turn',role:'assistant',kind:'agentMessage',text,timestamp:null});
const items=(from:number,to:number)=>Array.from({length:Math.max(0,to-from+1)},(_,index)=>item(from+index));
const detail=(from:number,to:number,id='a'):SessionDetail=>({session:{id,provider:'codex',title:id,cwd:'',model:null,updatedAt:'',archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:false,interrupt:false}},items:items(from,to),historyPage:{before:from>1?String(from):null,hasMore:from>1},coverage:'partial',coverageNote:'',totalItems:to,usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'native',note:''},observedAt:''});
const page=(from:number,to:number,threadId='a'):SessionHistoryPage=>({threadId,items:items(from,to),nextCursor:from>1?String(from):null,hasMore:from>1,observedAt:'now'});
const signal=()=>new AbortController().signal;
const ids=(entry:{detail:SessionDetail|null})=>entry.detail!.items.map(item=>Number(item.id));
function deferred<T>(){let resolve!:(value:T)=>void;let reject!:(reason:unknown)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}

describe('history pages in the session cache',()=>{
  for(const status of ['completed','interrupted'] as const)it(`updates retained long-turn metadata when a recent window becomes ${status}`,async()=>{
    const tool=(n:number,turnStatus:SessionItem['turnStatus']):SessionItem=>({...item(n),role:'tool',kind:'commandExecution',turnStatus,...(turnStatus==='inProgress'?{}:{turnDurationMs:90000,turnCompletedAt:'2026-10-16T10:02:00Z'})});
    let live={...detail(101,200),items:items(101,200).map((_,index)=>tool(index+101,'inProgress')),observedAt:'2026-10-16T10:01:00Z'};
    live.items[0]={...live.items[0],role:'assistant',kind:'agentMessage',assistantPhase:'commentary',text:'Retained progress'};
    const cache=new SessionCache({read:async()=>({type:'snapshot',cursor:live.observedAt,detail:live})});
    const entry=cache.activate('codex','a');await cache.read(entry,signal());
    live={...detail(151,250),items:items(151,250).map((_,index)=>tool(index+151,status)),observedAt:'2026-10-16T10:02:01Z'};await cache.read(entry,signal());
    expect(entry.detail!.items[0]).toMatchObject({id:'101',turnStatus:status,turnDurationMs:90000});
    expect(activitySummary(entry.detail!.items)).toMatchObject({running:false,timed:status==='completed',label:status==='completed'?'用时 1分30秒':'处理已中断'});
    const html=renderToStaticMarkup(createElement(SessionConversation,{application:'codex',items:entry.detail!.items}));
    expect(html).not.toContain('class="activity-running"');expect(html).not.toContain('class="conversation-progress-live"');
    expect(html).toContain(status==='completed'?'用时 1分30秒':'处理已中断');
    const retained=entry.detail!.items[0];live={...live,observedAt:'2026-10-16T10:03:00Z'};await cache.read(entry,signal());expect(entry.detail!.items[0]).toBe(retained);
  });
  it('reconciles a newer page observation but does not regress terminal turn state from an older in-flight page',async()=>{
    const tool=(n:number,status:SessionItem['turnStatus']):SessionItem=>({...item(n),role:'tool',kind:'commandExecution',turnStatus:status,...(status==='completed'?{turnDurationMs:90000}:{})});
    let live={...detail(201,300),items:items(201,300).map((_,n)=>tool(n+201,'inProgress')),observedAt:'2026-10-16T10:01:00Z'};
    let response={...page(101,200),items:items(101,200).map((_,n)=>tool(n+101,'completed')),observedAt:'2026-10-16T10:02:00Z'};
    const cache=new SessionCache({read:async path=>path.includes('/history?')?response:{type:'snapshot',cursor:live.observedAt,detail:live}});
    const entry=cache.activate('codex','a');await cache.read(entry,signal());await cache.loadOlder(entry,signal());
    expect(entry.detail!.items.every(item=>item.turnStatus==='completed')).toBe(true);
    response={...page(1,100),items:items(1,100).map((_,n)=>tool(n+1,'inProgress')),observedAt:'2026-10-16T10:01:30Z'};await cache.loadOlder(entry,signal());
    expect(entry.detail!.items.every(item=>item.turnStatus==='completed'&&item.turnDurationMs===90000)).toBe(true);
  });
  it('deduplicates concurrent page reads and preserves older rows while updating live overlap',async()=>{
    let live=detail(101,200);let reads=0;const pending=deferred<SessionHistoryPage>();
    const cache=new SessionCache({read:async path=>path.includes('/history?')?(reads++,pending.promise):{type:'snapshot',cursor:String(live.totalItems),detail:live}});
    const entry=cache.activate('codex','a');await cache.read(entry,signal());
    const recent=entry.detail!.items[0];
    const first=cache.loadOlder(entry,signal()),second=cache.loadOlder(entry,signal());
    pending.resolve(page(1,100));await Promise.all([first,second]);expect(reads).toBe(1);expect(entry.detail!.items[100]).toBe(recent);
    const old=entry.detail!.items[0];live=detail(102,201);live.items[0]={...live.items[0],text:'updated overlapping message'};
    await cache.read(entry,signal());
    expect(ids(entry)).toEqual(Array.from({length:201},(_,n)=>n+1));
    expect(entry.detail!.items[0]).toBe(old);expect(entry.detail!.items[101].text).toBe('updated overlapping message');
    expect(entry.detail!.historyPage).toEqual({before:null,hasMore:false});
    expect(entry.liveDetail!.items).toHaveLength(100);expect(entry.liveDetail!.items[0].id).toBe('102');
  });
  it('keeps every unresolved boundary when multiple nonoverlapping live windows arrive',async()=>{
    let live=detail(101,200);const cursors:string[]=[];
    const cache=new SessionCache({read:async path=>{
      if(!path.includes('/history?'))return {type:'snapshot',cursor:String(live.totalItems),detail:live};
      const before=new URL(path,'http://fixture').searchParams.get('before')!;cursors.push(before);
      const end=Number(before)-1;return page(Math.max(1,end-99),end);
    }});
    const entry=cache.activate('codex','a');await cache.read(entry,signal());await cache.loadOlder(entry,signal());
    live=detail(351,450);await cache.read(entry,signal());live=detail(601,700);await cache.read(entry,signal());
    for(let n=0;n<4;n++)await cache.loadOlder(entry,signal());
    expect(cursors).toEqual(['101','601','501','351','251']);
    expect(ids(entry)).toEqual(Array.from({length:700},(_,n)=>n+1));
    expect(entry.detail!.historyPage?.hasMore).toBe(false);
  });
  it('merges split projected activity groups by native item key',async()=>{
    const tool=(n:number):SessionItem=>({...item(n),role:'tool',kind:'commandExecution',activityLabel:'运行命令'});
    let live={...detail(3,4),items:presentSessionItems([tool(3),tool(4)])};
    const cache=new SessionCache({read:async path=>path.includes('/history?')?{...page(1,2),items:presentSessionItems([tool(1),tool(2)])}:{type:'snapshot',cursor:String(live.totalItems),detail:live}});
    const entry=cache.activate('codex','a');await cache.read(entry,signal());await cache.loadOlder(entry,signal());
    live={...detail(4,5),items:presentSessionItems([{...tool(4),text:'updated'},tool(5)])};await cache.read(entry,signal());
    expect(ids(entry)).toEqual([1,2,3,4,5]);expect(entry.detail!.items[3].text).toBe('updated');
    const entries=conversationEntries(entry.detail!.items);expect(entries).toHaveLength(1);
    expect(entries[0].type==='activity'&&entries[0].items).toHaveLength(5);
  });
  it('keeps the farther boundary when a bridging page covers a whole earlier window',async()=>{
    let live=detail(450,499);
    const cache=new SessionCache({read:async path=>path.includes('/history?')?page(401,500):{type:'snapshot',cursor:String(live.totalItems),detail:live}});
    const entry=cache.activate('codex','a');await cache.read(entry,signal());live=detail(501,600);await cache.read(entry,signal());
    await cache.loadOlder(entry,signal());
    expect(entry.detail!.historyPage?.before).toBe('401');expect(ids(entry)).toEqual(Array.from({length:200},(_,n)=>n+401));
  });
  it('preserves item identity when another older page shifts already retained rows',async()=>{
    const cache=new SessionCache({read:async path=>{
      if(!path.includes('/history?'))return {type:'snapshot',cursor:'live',detail:detail(201,300)};
      return path.includes('before=201')?page(101,200):page(1,100);
    }});
    const entry=cache.activate('codex','a');await cache.read(entry,signal());await cache.loadOlder(entry,signal());
    const retained=entry.detail!.items[50];await cache.loadOlder(entry,signal());expect(entry.detail!.items[150]).toBe(retained);
  });
  it('retains the current boundary after failure and rejects pages for another session',async()=>{
    let failure:unknown=new Error('offline');
    const cache=new SessionCache({read:async path=>{if(path.includes('/history?')){if(failure instanceof Error)throw failure;return failure;}return {type:'snapshot',cursor:'live',detail:detail(101,200)};}});
    const entry=cache.activate('codex','a');await cache.read(entry,signal());
    await expect(cache.loadOlder(entry,signal())).rejects.toThrow('offline');expect(entry.detail!.historyPage?.before).toBe('101');
    failure=page(1,100,'b');await expect(cache.loadOlder(entry,signal())).rejects.toThrow();expect(ids(entry)[0]).toBe(101);
    failure=page(1,100);await cache.loadOlder(entry,signal());expect(ids(entry)[0]).toBe(1);
  });
  it('does not admit aborted or evicted pages and releases accumulated pages on eviction',async()=>{
    let pending=deferred<SessionHistoryPage>();
    const cache=new SessionCache({maxEntries:1,read:async path=>path.includes('/history?')?pending.promise:{type:'snapshot',cursor:'live',detail:detail(101,200)}});
    const entry=cache.activate('codex','a');await cache.read(entry,signal());const controller=new AbortController();
    const request=cache.loadOlder(entry,controller.signal);controller.abort();pending.resolve(page(1,100));await expect(request).rejects.toThrow();expect(ids(entry)[0]).toBe(101);
    pending=deferred<SessionHistoryPage>();const next=cache.loadOlder(entry,signal());cache.activate('codex','b');pending.resolve(page(1,100));
    await expect(next).rejects.toThrow();expect(cache.peek('codex','a')).toBeUndefined();
    expect(cache.activate('codex','a').detail).toBeNull();
  });
  it('lets another subscriber finish a shared page when one caller cancels',async()=>{
    const pending=deferred<SessionHistoryPage>();let requests=0;
    const cache=new SessionCache({read:async path=>path.includes('/history?')?(requests++,pending.promise):{type:'snapshot',cursor:'live',detail:detail(101,200)}});
    const entry=cache.activate('codex','a');await cache.read(entry,signal());const cancelled=new AbortController();
    const first=cache.loadOlder(entry,cancelled.signal),second=cache.loadOlder(entry,signal());cancelled.abort();pending.resolve(page(1,100));
    await expect(first).rejects.toThrow();await second;expect(requests).toBe(1);expect(ids(entry)[0]).toBe(1);
  });
  it('applies an in-flight older page without losing a newer live snapshot or changing another session',async()=>{
    let live=detail(101,200);const pending=deferred<SessionHistoryPage>();
    const cache=new SessionCache({read:async path=>path.includes('/history?')?pending.promise:{type:'snapshot',cursor:String(live.totalItems),detail:live}});
    const entry=cache.activate('codex','a');await cache.read(entry,signal());const request=cache.loadOlder(entry,signal());
    live=detail(151,250);await cache.read(entry,signal());const other=cache.activate('codex','b');pending.resolve(page(1,100));await request;
    expect(ids(entry)).toEqual(Array.from({length:250},(_,n)=>n+1));expect(other.detail).toBeNull();
  });
  it('keeps legacy hosts on bounded replacement behavior without requesting unsupported pages',async()=>{
    let live=detail(101,200);delete live.historyPage;
    const cache=new SessionCache({read:async()=>({type:'snapshot',cursor:String(live.totalItems),detail:live})});
    const entry=cache.activate('codex','a');await cache.read(entry,signal());
    await expect(cache.loadOlder(entry,signal())).rejects.toThrow();
    live=detail(201,300);delete live.historyPage;await cache.read(entry,signal());expect(ids(entry)).toHaveLength(100);expect(ids(entry)[0]).toBe(201);
  });
});

it('keeps a paged-out table at its stored position when an older native preview is replayed',async()=>{
  const {SessionHistoryPages}=await import('../src/client/session-history-pages');
  const {NativeBody}=await import('../src/client/native-body');
  const pages=new SessionHistoryPages(),body=new NativeBody('a');
  const table=item(1,'| A | B |\n|---|---|\n| 1 | 2 |');
  pages.recent({...detail(1,3),items:[table,...items(2,3)]});
  const base=detail(2,4);
  pages.recent(base);
  body.receive({kind:'reset',threadId:'a',epoch:'e',turnId:'turn',seq:1,status:'inProgress',
    items:[item(1,'| A | B |'),item(5,'最新输出')]});
  const projected=pages.detail(body.project(base));
  expect(projected.items.map(i=>i.id)).toEqual(['1','2','3','4','5']);
  expect(projected.items[0].text).toBe(table.text);
});
