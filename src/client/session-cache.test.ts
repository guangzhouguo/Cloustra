import {describe,expect,it,vi} from 'vitest';
import {NativeBody} from './native-body';
import type {SessionDetail} from '../shared/types';
import {SessionCache} from './session-cache';
const detail=(id:string,text=id):SessionDetail=>({session:{id,provider:'codex',title:id,cwd:'',model:null,updatedAt:'',archived:false,state:'idle',stateSource:'native',capabilities:{read:true,send:false,interrupt:false}},items:[{id:'message',turnId:'turn',role:'assistant',kind:'message',text,timestamp:null}],coverage:'complete',coverageNote:'',totalItems:1,usage:{contextWindow:null,contextUsed:null,lastInputTokens:null,lastOutputTokens:null,cumulativeTokens:null,observedAt:null,source:'native',note:''},observedAt:''});
describe('page lifetime session cache',()=>{
  it('presents only the latest streamed text per frame and never overwrites a final reply',()=>{
    let frame=0,receive!:(d:SessionDetail)=>void;
    const callbacks=new Map<number,FrameRequestCallback>();
    vi.stubGlobal('requestAnimationFrame',(f:FrameRequestCallback)=>{callbacks.set(++frame,f);return frame;});
    vi.stubGlobal('cancelAnimationFrame',(n:number)=>callbacks.delete(n));
    const runFrame=()=>{for(const [id,f] of callbacks){callbacks.delete(id);f(0);}};
    try{
      let current:SessionDetail|undefined,revoked=false;
      const cache=new SessionCache({recent:{
        peek:()=>{if(revoked)throw Error('workspace changed');return current;},
        read:async()=>detail('a'),
        watch:(_id,update)=>{receive=d=>{current=d;update(d);};return()=>{};}
      }});
      const seen:string[]=[],entry=cache.activate('codex','a');
      const lost=vi.fn(),stop=cache.watch(entry,d=>seen.push(d.items.at(-1)!.text),lost);
      const body=new NativeBody('a'),base=detail('a','');
      const stream=(text:string,seq:number)=>{
        body.receive({threadId:'a',turnId:'turn',kind:'reset',epoch:'test',seq,status:'inProgress',items:[{...base.items[0],text}]});
        receive(body.project(base));
      };
      stream('流',1);stream('流式',2);stream('流式回复',3);runFrame();
      expect(seen).toEqual(['流式回复']);
      stream('未完成',4);receive(detail('a','完成'));runFrame();
      expect(seen).toEqual(['流式回复','完成']);
      stream('已移除',5);current=undefined;runFrame();
      expect(seen).toHaveLength(2);
      stream('权限失效',6);revoked=true;runFrame();
      expect(lost).toHaveBeenCalledOnce();
      revoked=false;stream('延迟',7);stop();runFrame();
      expect(seen).toHaveLength(2);
    }finally{vi.unstubAllGlobals();}
  });
  it('returns previous detail and reader immediately when returning to a session',async()=>{
    const paths:string[]=[];const cache=new SessionCache({read:async path=>{paths.push(path);const id=path.includes('/a/')?'a':'b';return path.includes('cursor=')?{type:'unchanged',cursor:id,observedAt:'later'}:{type:'snapshot',cursor:id,detail:detail(id)};}});
    const a=cache.activate('codex','a');await cache.read(a,new AbortController().signal);const first=a.detail;
    const b=cache.activate('codex','b');await cache.read(b,new AbortController().signal);
    expect(cache.activate('codex','a')).toBe(a);expect(cache.peek('codex','a')?.detail).toBe(first);
    await cache.read(a,new AbortController().signal);expect(a.detail).toBe(first);expect(paths.at(-1)).toContain('cursor=a');
  });
  it('evicts least recently selected inactive entries and their scroll memory',async()=>{
    const cache=new SessionCache({maxEntries:2,read:async path=>{const id=path.split('/')[5];return {type:'snapshot',cursor:id,detail:detail(id)};}});
    const a=cache.activate('codex','a');await cache.read(a,new AbortController().signal);cache.setScroll(a.key,{top:320,following:false});
    cache.activate('codex','b');cache.activate('codex','a');cache.activate('codex','c');
    expect(cache.peek('codex','b')).toBeUndefined();expect(cache.getScroll(a.key)).toEqual({top:320,following:false});
    cache.activate('codex','d');expect(cache.peek('codex','a')).toBeUndefined();expect(cache.getScroll(a.key)).toBeUndefined();
  });
  it('retains sixteen histories without mounting more than six panes, including the next selection',()=>{
    const cache=new SessionCache({recent:{peek:id=>detail(id),read:async id=>detail(id)}});
    const first=cache.activate('codex','0');
    cache.setScroll(first.key,{top:55,following:false});
    for(let n=1;n<16;n++)cache.activate('codex',String(n));
    expect(cache.entries()).toHaveLength(16);
    expect(cache.mountedEntries('codex','15').map(e=>e.id)).toEqual(['10','11','12','13','14','15']);
    // Render can precede the selection's layout effect.
    expect(cache.mountedEntries('codex','0').map(e=>e.id)).toEqual(['11','12','13','14','15','0']);
    expect(cache.activate('codex','0')).toBe(first);
    expect(cache.getScroll(first.key)).toEqual({top:55,following:false});
    cache.activate('codex','16');
    expect(cache.peek('codex','1')).toBeUndefined();
    expect(cache.entries()).toHaveLength(16);
  });
  it('evicts idle histories before running ones using shared updates received while away',()=>{
    const latest=new Map<string,SessionDetail>();
    const projected:string[]=[];
    const cache=new SessionCache({maxEntries:3,recent:{peek:(id,flush=true)=>{if(flush)projected.push(id);return latest.get(id);},read:async id=>detail(id)}});
    const running=(id:string)=>({...detail(id),latestTurn:{id:'turn',status:'inProgress' as const}});
    latest.set('a',detail('a'));latest.set('b',running('b'));latest.set('c',running('c'));
    const a=cache.activate('codex','a');
    cache.activate('codex','b');cache.activate('codex','c');
    latest.set('a',running('a'));latest.set('b',detail('b'));
    projected.length=0;
    cache.activate('codex','d');
    expect(projected).toEqual(['d']);
    expect(cache.peek('codex','a')).toBe(a);
    expect(cache.peek('codex','b')).toBeUndefined();
    latest.set('d',running('d'));
    cache.activate('codex','e');
    expect(cache.peek('codex','a')).toBeUndefined();
  });
  it('charges streamed content to the memory budget when leaving a running session',()=>{
    const stream=new NativeBody('a'),base=detail('a','');
    stream.receive({threadId:'a',turnId:'turn',kind:'reset',epoch:'test',seq:1,status:'inProgress',items:[{...base.items[0],text:'x'.repeat(3000)}]});
    const preview=stream.project(base);
    const cache=new SessionCache({maxBytes:3200,recent:{peek:id=>id==='a'?preview:detail(id),read:async id=>detail(id)}});
    const idle=cache.activate('codex','idle');
    const a=cache.activate('codex','a');
    expect(a.detail?.items[0].text).toHaveLength(3000);
    cache.activate('codex','b');
    expect(cache.peek('codex','a')).toBeUndefined();
    expect(cache.peek('codex','idle')).toBe(idle);
  });
  it('drops inactive payloads to stay within its memory estimate and releases an oversized active entry on switching',async()=>{
    const cache=new SessionCache({maxBytes:2500,read:async path=>{const id=path.split('/')[5];return {type:'snapshot',cursor:id,detail:detail(id,'x'.repeat(id==='huge'?3000:250))};}});
    const a=cache.activate('codex','a');await cache.read(a,new AbortController().signal);
    const b=cache.activate('codex','b');await cache.read(b,new AbortController().signal);expect(cache.peek('codex','a')).toBeUndefined();
    const huge=cache.activate('codex','huge');await cache.read(huge,new AbortController().signal);expect(cache.entries()).toEqual([huge]);
    cache.activate('codex','next');expect(cache.peek('codex','huge')).toBeUndefined();
  });
  it('does not admit late cancelled content or cross-session snapshots',async()=>{
    let finish!:(value:unknown)=>void;const cache=new SessionCache({read:()=>new Promise(resolve=>finish=resolve)});
    const a=cache.activate('codex','a'),controller=new AbortController(),pending=cache.read(a,controller.signal),rejected=expect(pending).rejects.toThrow();
    cache.activate('codex','b');controller.abort();finish({type:'snapshot',cursor:'a',detail:detail('a')});await rejected;expect(a.detail).toBeNull();
    const next=cache.read(a,new AbortController().signal),wrong=expect(next).rejects.toThrow();finish({type:'snapshot',cursor:'b',detail:detail('b')});await wrong;expect(a.detail).toBeNull();
  });
});

it('rejects a late response for a removed session while retaining other histories',async()=>{
 let finish!:(value:unknown)=>void;const cache=new SessionCache({read:()=>new Promise(r=>{finish=r;})});
 const a=cache.activate('codex','a'),pending=cache.read(a,new AbortController().signal),assertion=expect(pending).rejects.toMatchObject({name:'AbortError'});
 cache.activate('codex','b');cache.remove('codex','a');finish({type:'snapshot',cursor:'a',detail:detail('a')});await assertion;
 expect(cache.peek('codex','a')).toBeUndefined();expect(cache.peek('codex','b')).toBeDefined();
});

it('immediately reuses a reply refreshed in another view when reactivating a visited session',()=>{
 let latest=detail('a','first reply');
 const cache=new SessionCache({recent:{peek:id=>id==='a'?latest:undefined,read:async()=>latest}});
 const entry=cache.activate('codex','a');
 cache.activate('codex','b');latest=detail('a','notified reply');
 expect(cache.activate('codex','a')).toBe(entry);
 expect(entry.detail?.items[0].text).toBe('notified reply');
});

it('reopens an unmounted history with both its loaded pages and its newest shared reply',async()=>{
 const {SessionRepository}=await import('./session-repository');
 const base={...detail('a','initial'),historyPage:{before:'page',hasMore:true}};
 const page=vi.fn(async()=>({threadId:'a',items:[{...base.items[0],id:'earlier',text:'older'}],nextCursor:null,hasMore:false,observedAt:''}));
 const read=vi.fn(async()=>({type:'snapshot',cursor:'one',detail:base}));
 let stream!:import('../shared/native-body').NativeWatch;
 const recent=new SessionRepository({read,keepRunning:()=>true,watch:(_id,_cursor,_update,_lost,native)=>{stream=native!;return()=>{};}});
 const cache=new SessionCache({recent,read:page}),signal=new AbortController().signal;
 const a=cache.activate('codex','a'),stop=cache.watch(a,vi.fn(),vi.fn());
 await cache.read(a,signal);await cache.loadOlder(a,signal);
 const frame={threadId:'a',turnId:'turn',epoch:'epoch'};
 stream.receive({...frame,kind:'reset',seq:0,status:'inProgress',items:base.items});
 stop();
 for(let i=0;i<8;i++)cache.activate('codex',String(i));
 expect(cache.mountedEntries('codex','7')).not.toContain(a);
 stream.receive({...frame,kind:'append',seq:1,id:'message',from:7,text:' + update'});
 expect(cache.activate('codex','a').detail?.items.map(item=>item.text)).toEqual(['older','initial + update']);
 expect(page).toHaveBeenCalledOnce();expect(read).toHaveBeenCalledOnce();
 recent.clear();
});

it('merges streamed revisions with older pages without allowing late history to overwrite the live tail',async()=>{
 const {SessionRepository}=await import('./session-repository');
 let update!:(value:unknown)=>void,finish!:(value:unknown)=>void;
 const recent={...detail('a','initial'),observedAt:'2026-12-09T00:00:00Z',historyPage:{before:'older',hasMore:true}};
 const repository=new SessionRepository({read:async()=>({type:'snapshot',cursor:'one',detail:recent}),watch:(_id,_cursor,receive)=>{update=receive;return()=>{};}});
 const cache=new SessionCache({recent:repository,read:()=>new Promise(resolve=>{finish=resolve;})});
 const entry=cache.activate('codex','a'),seen:string[][]=[];
 const stop=cache.watch(entry,value=>seen.push(value.items.map(item=>item.text)),()=>{});
 await cache.read(entry,new AbortController().signal);
 const older=cache.loadOlder(entry,new AbortController().signal);await Promise.resolve();
 const {items,...meta}=recent;
 update({type:'delta',baseCursor:'one',cursor:'two',meta,order:['turn:message'],removed:[],upserts:[{...items[0],text:'finished streaming'}]});
 expect(seen.at(-1)).toEqual(['finished streaming']);
 finish({threadId:'a',items:[{...items[0],id:'older',text:'earlier message'},{...items[0],text:'initial'}],nextCursor:null,hasMore:false,observedAt:'2026-12-08T00:00:00Z'});
 await older;
 expect(entry.detail?.items.map(item=>item.text)).toEqual(['earlier message','finished streaming']);
 stop();
});

it('restores paged history and resumes the last applied cursor without re-reading or merging the same window',async()=>{
 const {SessionRepository}=await import('./session-repository');
 const base={...detail('a','first'),historyPage:{before:'previous',hasMore:true}};
 const read=vi.fn(async()=>({type:'snapshot',cursor:'one',detail:base}));
 const cursors:string[]=[];
 let update!:(value:unknown)=>void;
 const recent=new SessionRepository({read,freshMs:0,watch:(_id,cursor,receive)=>{cursors.push(cursor);update=receive;return()=>{};}});
 const page=vi.fn(async()=>({threadId:'a',items:[{...base.items[0],id:'previous',text:'older'}],nextCursor:null,hasMore:false,observedAt:'2026-12-08T00:00:00Z'}));
 const cache=new SessionCache({recent,read:page}),signal=new AbortController().signal;
 const a=cache.activate('codex','a');
 const stop=cache.watch(a,()=>{},()=>{});
 await cache.read(a,signal);await cache.loadOlder(a,signal);
 cache.setScroll(a.key,{top:135,following:false});
 stop();cache.activate('codex','b');recent.invalidate('a');
 const merge=vi.spyOn(a.history!,'detail'),shown:SessionDetail[]=[];
 const returned=cache.activate('codex','a');
 const close=cache.watch(returned,value=>shown.push(value),()=>{});
 if(!cache.live(returned))await cache.read(returned,signal);
 expect(cursors).toEqual(['one','one']);
 expect(shown[0]).toBe(a.detail);
 expect(shown[0].items.map(item=>item.text)).toEqual(['older','first']);
 expect(merge).not.toHaveBeenCalled();
 expect(cache.getScroll(a.key)).toEqual({top:135,following:false});
 update({type:'snapshot',cursor:'two',detail:{...base,items:[{...base.items[0],text:'updated'}]}});
 expect(shown.at(-1)?.items.map(item=>item.text)).toEqual(['older','updated']);
 expect(read).toHaveBeenCalledOnce();expect(page).toHaveBeenCalledOnce();
 close();
});

it('retains only same-account project pages and scroll while remounted and purges them on deletion or expiry',async()=>{
 const {projectHistoryCache,workspaceSessionCache}=await import('./workspace-session-cache');
 const {setAccountScope,setPairedRoomScope}=await import('./computer-scope');
 const {clearAccess}=await import('./api');
 const {dispatchSyncEvent}=await import('./sync-events');
 const location={origin:'https://workspace.test',pathname:'/'};
 vi.stubGlobal('window',{location});
 try{
  const history=projectHistoryCache();
  workspaceSessionCache().remember(detail('a','cached'));
  const entry=history.activate('codex','a');
  history.setScroll(entry.key,{top:410,following:false});
  expect(projectHistoryCache().activate('codex','a').detail?.items[0].text).toBe('cached');
  expect(projectHistoryCache().getScroll(entry.key)?.top).toBe(410);
  location.pathname='/computers/11111111-1111-4111-8111-111111111111/';
  expect(projectHistoryCache().activate('codex','a').detail).toBeNull();
  location.pathname='/';setAccountScope('22222222-2222-4222-8222-222222222222');
  expect(projectHistoryCache().activate('codex','a').detail).toBeNull();
  setAccountScope(null);setPairedRoomScope(true);
  expect(projectHistoryCache().activate('codex','a').detail).toBeNull();
  setPairedRoomScope(false);
  dispatchSyncEvent({type:'session.deleted',app:'codex',threadId:'a'});
  expect(history.getScroll(entry.key)).toBeUndefined();
  expect(projectHistoryCache().activate('codex','a').detail).toBeNull();
  workspaceSessionCache().remember(detail('b'));
  expect(history.activate('codex','b').detail).toBeTruthy();
  clearAccess();
  expect(history.entries()).toEqual([]);
  expect(projectHistoryCache().activate('codex','b').detail).toBeNull();
 }finally{setAccountScope(null);setPairedRoomScope(false);vi.unstubAllGlobals();}
});
