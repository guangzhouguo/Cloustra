import {expect,it,vi} from 'vitest';
import {SessionRepository} from './session-repository';
import {offlineSession} from './cloud-session';
const detail=(id:string)=>({...offlineSession({id,title:id}),observedAt:'2026-11-08',coverage:'complete' as const});
it('coalesces warm-up and foreground reads without one subscriber cancelling the other',async()=>{
 let finish!:(v:unknown)=>void,calls=0;let source!:AbortSignal;
 const cache=new SessionRepository({read:(_path,signal)=>{calls++;source=signal;return new Promise(r=>{finish=r;});}});
 const warm=new AbortController(),foreground=new AbortController();
 const first=cache.read('a',warm.signal),second=cache.read('a',foreground.signal);
 const cancelled=expect(first).rejects.toMatchObject({name:'AbortError'});warm.abort();await cancelled;
 expect(source.aborted).toBe(false);finish({type:'snapshot',cursor:'v1',detail:detail('a')});
 const result=await second;expect(calls).toBe(1);expect(cache.peek('a')).toBe(result);
 await cache.read('a',new AbortController().signal);expect(calls).toBe(1);
});
it('aborts abandoned work and rejects late responses after removal',async()=>{
 let finish!:(v:unknown)=>void;const cache=new SessionRepository({read:()=>new Promise(r=>{finish=r;})});
 const control=new AbortController(),pending=cache.read('a',control.signal),rejected=expect(pending).rejects.toMatchObject({name:'AbortError'});
 cache.remove('a');finish({type:'snapshot',cursor:'v1',detail:detail('a')});await rejected;expect(cache.peek('a')).toBeUndefined();
});
it('invalidates fresh snapshots on notifications and bounds retained memory',async()=>{
 let calls=0;const cache=new SessionRepository({maxEntries:2,read:async path=>{calls++;const id=path.split('/')[5];return {type:'snapshot',cursor:'v'+calls,detail:detail(id)};}});
 const signal=new AbortController().signal;
 await cache.read('a',signal);await cache.read('a',signal);expect(calls).toBe(1);
 cache.invalidate('a');await cache.read('a',signal);expect(calls).toBe(2);
 await cache.read('b',signal);await cache.read('c',signal);expect(cache.peek('a')).toBeUndefined();expect(cache.peek('c')).toBeDefined();
});
it('recovers from failed warm-up instead of retaining a rejected flight',async()=>{
 let calls=0;const cache=new SessionRepository({read:async()=>{if(++calls===1)throw Error('offline');return {type:'snapshot',cursor:'v1',detail:detail('a')};}});
 const signal=new AbortController().signal;await expect(cache.read('a',signal)).rejects.toThrow('offline');await expect(cache.read('a',signal)).resolves.toMatchObject({session:{id:'a'}});expect(calls).toBe(2);
});
it('keeps an in-flight snapshot stale when a change notification arrives before it finishes',async()=>{
 let finish!:(v:unknown)=>void,calls=0;const cache=new SessionRepository({read:()=>{calls++;return new Promise(r=>{finish=r;});}});
 const signal=new AbortController().signal,first=cache.read('a',signal);cache.invalidate('a');finish({type:'snapshot',cursor:'old',detail:detail('a')});await first;
 const trailing=cache.read('a',signal);expect(calls).toBe(2);finish({type:'snapshot',cursor:'new',detail:detail('a')});await trailing;
});

it('shares selected-session deltas, suppresses invalidation reads, and releases the last subscriber',async()=>{
 let update!:(value:unknown)=>void,lost!:()=>void,subscriptions=0,stops=0;
 const reads:string[]=[];
 const cache=new SessionRepository({read:async path=>{reads.push(path);return {type:'snapshot',cursor:'one',detail:detail('a')};},watch:(_id,_cursor,onUpdate,onLost)=>{subscriptions++;update=onUpdate;lost=onLost;return()=>{stops++;};}});
 const observed:string[][]=[];
 const stopA=cache.watch('a',value=>observed.push(value.items.map(item=>item.text)),()=>{});
 expect(subscriptions).toBe(0);
 await cache.read('a',new AbortController().signal);
 const stopB=cache.watch('a',value=>observed.push(value.items.map(item=>item.text)),()=>{});
 expect(subscriptions).toBe(1);
 const {items,...meta}=detail('a');
 update({type:'delta',baseCursor:'one',cursor:'two',meta,order:['turn:reply'],removed:[],upserts:[{id:'reply',turnId:'turn',role:'assistant',kind:'message',timestamp:null,text:'streamed reply'}]});
 expect(cache.peek('a')?.items.map(item=>item.text)).toEqual(['streamed reply']);
 expect(observed.slice(-2)).toEqual([['streamed reply'],['streamed reply']]);
 const resumed:string[]=[];const stopResumed=cache.watch('a',value=>resumed.push(value.items[0]?.text),()=>{});
 expect(resumed).toEqual(['streamed reply']);stopResumed();
 cache.invalidate('a');
 await cache.read('a',new AbortController().signal);expect(reads).toHaveLength(1);
 stopA();expect(stops).toBe(0);stopB();expect(stops).toBe(1);
 update({type:'snapshot',cursor:'late',detail:{...detail('a'),items:[]}});
 expect(cache.peek('a')?.items.map(item=>item.text)).toEqual(['streamed reply']);
});
it('recovers a rejected live delta with a snapshot and resumes from only the applied cursor',async()=>{
 let update!:(value:unknown)=>void,lost!:(()=>void),ready!:(()=>void),reads=0;
 const paths:string[]=[],cursors:Array<string|undefined>=[],failures=vi.fn();
 const cache=new SessionRepository({read:async path=>{paths.push(path);return {type:'snapshot',cursor:++reads===1?'one':'recovered',detail:detail('a')};},watch:(_id,cursor,onUpdate,onLost)=>{cursors.push(cursor);update=onUpdate;lost=onLost;return()=>{};},onLiveReady:callback=>{ready=callback;return()=>{};}});
 const stop=cache.watch('a',()=>{},failures);await cache.read('a',new AbortController().signal);
 update({type:'delta',baseCursor:'not-one',cursor:'bad',meta:{},order:[],removed:[],upserts:[]});
 expect(failures).toHaveBeenCalledTimes(1);expect(cache.live('a')).toBe(false);
 await cache.read('a',new AbortController().signal);
 expect(paths[1]).not.toContain('cursor=');expect(cursors).toEqual(['one','recovered']);
 lost();expect(cache.live('a')).toBe(false);ready();expect(cursors.at(-1)).toBe('recovered');
 stop();
});
it('rejects cross-session live content without replacing the selected history',async()=>{
 let update!:(value:unknown)=>void;
 const cache=new SessionRepository({read:async()=>({type:'snapshot',cursor:'one',detail:detail('a')}),watch:(_id,_cursor,onUpdate)=>{update=onUpdate;return()=>{};}});
 const stop=cache.watch('a',()=>{},()=>{});await cache.read('a',new AbortController().signal);
 update({type:'snapshot',cursor:'other',detail:detail('b')});
 expect(cache.peek('a')?.session.id).toBe('a');expect(cache.live('a')).toBe(false);stop();
});

it('resumes the applied cursor after a body disconnect without starting a competing HTTP read',async()=>{
 vi.useFakeTimers();
 try{
  let lost!:(reason?:'disconnect')=>void,ready!:()=>void;
  const cursors:string[]=[],fallback=vi.fn();
  const cache=new SessionRepository({read:async()=>({type:'snapshot',cursor:'stable',detail:detail('a')}),
   watch:(_id,cursor,_update,onLost)=>{cursors.push(cursor);lost=onLost;return()=>{};},
   onLiveReady:fn=>{ready=fn;return()=>{};}});
  const stop=cache.watch('a',()=>{},fallback);
  await cache.read('a',new AbortController().signal);
  lost('disconnect');expect(fallback).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(320);ready();
  await vi.advanceTimersByTimeAsync(2500);expect(cursors).toEqual(['stable','stable']);expect(fallback).not.toHaveBeenCalled();
  lost('disconnect');await vi.advanceTimersByTimeAsync(2500);expect(fallback).toHaveBeenCalledOnce();
  stop();
 }finally{vi.useRealTimers();}
});

it('does not restart the recovery budget when repeated body handshakes yield no data',async()=>{
 vi.useFakeTimers();
 try{
  let lost!:(reason?:'disconnect')=>void,ready!:()=>void;
  const fallback=vi.fn();
  const cache=new SessionRepository({read:async()=>({type:'snapshot',cursor:'stable',detail:detail('a')}),
   watch:(_id,_cursor,_update,onLost)=>{lost=onLost;return()=>{};},onLiveReady:fn=>{ready=fn;return()=>{};}});
  const stop=cache.watch('a',()=>{},fallback);await cache.read('a',new AbortController().signal);
  lost('disconnect');await vi.advanceTimersByTimeAsync(900);ready();
  await vi.advanceTimersByTimeAsync(200);lost('disconnect');await vi.advanceTimersByTimeAsync(150);
  expect(fallback).toHaveBeenCalledOnce();stop();
 }finally{vi.useRealTimers();}
});

it('shows native text while a history read stalls and does not let a late snapshot undo it',async()=>{
 let history!:(value:unknown)=>void,stream:any;
 const cache=new SessionRepository({read:async()=>({type:'snapshot',cursor:'a1',detail:detail('a')}),
  watch:(_id,_cursor,update,_lost,native)=>{history=update;stream=native;return()=>{};}});
 const rendered:string[][]=[];
 const stop=cache.watch('a',v=>rendered.push(v.items.map(i=>i.text)),()=>{});
 await cache.read('a',new AbortController().signal);
 expect(stream).toBeDefined();
 const base={threadId:'a',epoch:'epoch1',turnId:'turn'};
 stream.receive({...base,seq:0,kind:'reset',items:[]});
 const first={...base,seq:1,kind:'append',id:'reply',from:0,text:'读到'};
 stream.receive(first);stream.receive(first);
 expect(rendered.at(-1)).toEqual(['读到']);
 history({type:'snapshot',cursor:'a2',detail:detail('a')});
 stream.receive({...first,seq:2,from:2,text:'文件'});
 expect(rendered.at(-1)).toEqual(['读到文件']);
 const item={role:'assistant',turnId:'turn',id:'reply',kind:'agentMessage',text:'读到文件',timestamp:null};
 history({type:'snapshot',cursor:'a3',detail:{...detail('a'),items:[item]}});
 stream.receive({...first,seq:3,from:4,text:'了'});
 expect(rendered.at(-1)).toEqual(['读到文件了']);
 stop();
});

it('does not retain provisional rows in paged history on a native stream reset',async()=>{
 const {SessionCache}=await import('./session-cache');
 let stream!:import('../shared/native-body').NativeWatch;
 const prior={...detail('a'),historyPage:{hasMore:true,before:'earlier'},items:[{id:'saved',kind:'agentMessage',text:'已存',role:'assistant' as const,timestamp:null}]};
 const recent=new SessionRepository({read:async()=>({type:'snapshot',cursor:'c',detail:prior}),
  watch:(_id,_cursor,_update,_lost,native)=>{stream=native!;return()=>{};}});
 const cache=new SessionCache({recent}),entry=cache.activate('codex','a');
 const stop=cache.watch(entry,()=>{},()=>{});
 await cache.read(entry,new AbortController().signal);
 const base={threadId:'a',turnId:'t',epoch:'old'};
 stream.receive({...base,kind:'reset',seq:0,items:[]});
 stream.receive({...base,kind:'append',id:'preview',seq:1,from:0,text:'暂存'});
 expect(entry.detail!.items.map(i=>i.text)).toEqual(['已存','暂存']);
 stream.receive({...base,kind:'reset',seq:0,epoch:'new',turnId:'',items:[]});
 expect(entry.detail!.items.map(i=>i.text)).toEqual(['已存']);
 stop();
});
it('rejects missing native increments immediately, resetting the replay cursor and keeping the last good text',async()=>{
 let stream!:import('../shared/native-body').NativeWatch;
 const lost=vi.fn();
 const cache=new SessionRepository({read:async()=>({type:'snapshot',cursor:'c',detail:detail('a')}),
  watch:(_id,_cursor,_update,_lost,native)=>{stream=native!;return()=>{};}});
 const stop=cache.watch('a',()=>{},lost);await cache.read('a',new AbortController().signal);
 const base={threadId:'a',turnId:'t',epoch:'old'};
 stream.receive({...base,kind:'reset',seq:0,items:[]});
 stream.receive({...base,kind:'append',id:'preview',seq:1,from:0,text:'已读'});
 stream.receive({...base,kind:'append',id:'preview',seq:3,from:2,text:'缺失'});
 expect(lost).toHaveBeenCalledOnce();expect(cache.peek('a')?.items[0].text).toBe('已读');
 await cache.read('a',new AbortController().signal);expect(stream.after).toBeUndefined();
 stop();
});

it('uses the twenty-item Codex display window and keeps a revisited session ahead of speculative reads',async()=>{
 const paths:string[]=[];
 const cache=new SessionRepository({maxEntries:2,read:async path=>{
   paths.push(path);return {type:'snapshot',cursor:'v'+paths.length,detail:detail(path.split('/')[5])};
 }});
 const signal=new AbortController().signal;
 await cache.read('a',signal);await cache.read('b',signal);
 const shown:string[]=[];
 const stop=cache.watch('a',value=>shown.push(value.session.id),()=>{});
 expect(shown).toEqual(['a']);stop();
 await cache.read('c',signal);
 expect(cache.peek('a')?.session.id).toBe('a');
 expect(paths[0]).toContain('/sync?limit=20');
});

it('keeps the last snapshot of an active imported session ahead of a cold entry, without a live listener',async()=>{
 const started=detail('a');
 const running={...started,latestTurn:{id:'running',status:'inProgress' as const}};
 const cache=new SessionRepository({maxEntries:2,read:async()=>{throw Error('must not block on history')}});
 cache.remember(running);cache.remember(detail('b'));cache.remember(detail('c'));
 const seen:string[]=[];
 const stop=cache.watch('a',value=>seen.push(value.session.id),()=>{});
 expect(seen).toEqual(['a']);
 expect(cache.peek('b')).toBeUndefined();
 stop();cache.remove('a');expect(cache.peek('a')).toBeUndefined();
});

it('lets a warm selection rejoin a restarting body connection before falling back to a read',async()=>{
 vi.useFakeTimers();
 try{
  let online=true,ready!:()=>void;
  const read=vi.fn(async()=>({type:'snapshot',cursor:'one',detail:detail('a')}));
  const cursors:string[]=[],lost=vi.fn();
  const cache=new SessionRepository({freshMs:0,read,onLiveReady:callback=>{ready=callback;return()=>{};},
   watch:(_id,cursor)=>{if(!online)return;cursors.push(cursor);return()=>{};}});
  const signal=new AbortController().signal;
  const stop=cache.watch('a',()=>{},lost);
  await cache.read('a',signal);stop();online=false;
  const shown:string[]=[];
  const close=cache.watch('a',d=>shown.push(d.session.id),lost);
  if(!cache.live('a'))await cache.read('a',signal);
  expect(shown).toEqual(['a']);
  await vi.advanceTimersByTimeAsync(300);online=true;ready();
  await vi.advanceTimersByTimeAsync(1500);
  expect(read).toHaveBeenCalledOnce();expect(cursors).toEqual(['one','one']);
  expect(lost).not.toHaveBeenCalled();
  close();online=false;
  const release=cache.watch('a',()=>{},lost);
  await vi.advanceTimersByTimeAsync(1300);
  expect(lost).toHaveBeenCalledOnce();expect(cache.live('a')).toBe(false);
  release();
 }finally{vi.useRealTimers();}
});

it('shows the first native text immediately, batches matching appends before projection, and flushes at boundaries',async()=>{
 const {NativeBody}=await import('./native-body');
 const {SessionCache}=await import('./session-cache');
 const callbacks=new Map<number,FrameRequestCallback>();let frame=0;
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{callbacks.set(++frame,callback);return frame;});
 vi.stubGlobal('cancelAnimationFrame',(id:number)=>callbacks.delete(id));
 const paint=()=>{for(const [id,callback] of [...callbacks]){callbacks.delete(id);callback(0);}};
 const project=vi.spyOn(NativeBody.prototype,'project');
 try{
  let stream!:import('../shared/native-body').NativeWatch,history!:(response:unknown)=>void;
  const recent=new SessionRepository({read:async()=>({type:'snapshot',cursor:'one',detail:detail('a')}),
   watch:(_id,_cursor,update,_lost,native)=>{stream=native!;history=update;return()=>{};}});
  const cache=new SessionCache({recent}),entry=cache.activate('codex','a'),shown:string[]=[],lost=vi.fn();
  const stop=cache.watch(entry,d=>shown.push(d.items.map(i=>i.text).join('/')),lost);
  await cache.read(entry,new AbortController().signal);
  const start={threadId:'a',epoch:'epoch',turnId:'turn'};
  stream.receive({...start,kind:'reset',seq:0,status:'inProgress',items:[]});
  project.mockClear();
  const append=(seq:number,from:number,text:string,id='r')=>stream.receive({...start,kind:'append',seq,from,text,id});
  append(1,0,'甲');expect(shown.at(-1)).toBe('甲');
  append(2,1,'乙');append(3,2,'丙');
  expect(project).toHaveBeenCalledOnce();expect(callbacks.size).toBe(1);
  paint();expect(shown.at(-1)).toBe('甲乙丙');expect(project).toHaveBeenCalledTimes(2);
  const current=recent.peek('a');
  history({type:'unchanged',cursor:'one'});
  expect(recent.peek('a')).toBe(current);expect(project).toHaveBeenCalledTimes(2);
  append(4,3,'丁');
  stream.receive({...start,kind:'activity',seq:5,phase:'executing'});
  expect(shown.at(-1)).toBe('甲乙丙丁');expect(entry.detail?.nativeActivity?.phase).toBe('executing');
  expect(callbacks.size).toBe(0);
  append(6,4,'戊');append(7,5,'己');append(8,0,'新','s');
  expect(shown.at(-1)).toBe('甲乙丙丁戊己/新');expect(callbacks.size).toBe(0);
  append(9,1,'增','s');
  stop();paint();expect(recent.peek('a')?.items.at(-1)?.text).toBe('新增');
  const release=cache.watch(entry,d=>shown.push(d.items.at(-1)?.text??''),lost);
  expect(shown.at(-1)).toBe('新增');expect(stream.after).toEqual({epoch:'epoch',seq:9});
  append(10,2,'一','s');append(11,3,'二','s');
  append(12,9,'错位','s');
  expect(lost).toHaveBeenCalledOnce();expect(shown.at(-1)).toBe('新增一二');
  expect(callbacks.size).toBe(0);
  release();
 }finally{project.mockRestore();vi.unstubAllGlobals();}
});

it('keeps pending text on disconnect, accepts an authoritative terminal snapshot, and cancels revoked frames',async()=>{
 const callbacks=new Map<number,FrameRequestCallback>();let frame=0;
 vi.stubGlobal('requestAnimationFrame',(callback:FrameRequestCallback)=>{callbacks.set(++frame,callback);return frame;});
 vi.stubGlobal('cancelAnimationFrame',(id:number)=>callbacks.delete(id));
 try{
  let stream!:import('../shared/native-body').NativeWatch,history!:(response:unknown)=>void;
  let disconnect!:(reason?:'disconnect')=>void,ready!:()=>void;
  const cache=new SessionRepository({read:async()=>({type:'snapshot',cursor:'one',detail:detail('a')}),
   onLiveReady:fn=>{ready=fn;return()=>{};},
   watch:(_id,_cursor,update,lost,native)=>{stream=native!;history=update;disconnect=lost;return()=>{};}});
  const shown:string[]=[],lost=vi.fn();
  const stop=cache.watch('a',d=>shown.push(d.items.at(-1)?.text??''),lost);
  await cache.read('a',new AbortController().signal);
  const start={threadId:'a',epoch:'epoch',turnId:'turn'};
  const append=(seq:number,from:number,text:string)=>stream.receive({...start,kind:'append',seq,from,text,id:'r'});
  stream.receive({...start,kind:'reset',seq:0,status:'inProgress',items:[]});
  append(1,0,'a');append(2,1,'b');disconnect('disconnect');
  expect(shown.at(-1)).toBe('ab');expect(callbacks.size).toBe(0);
  ready();expect(stream.after).toEqual({epoch:'epoch',seq:2});
  append(3,2,'c');append(4,3,'d');
  stream.receive({...start,kind:'turn',seq:5,status:'completed'});
  expect(shown.at(-1)).toBe('abcd');
  expect(cache.peek('a')?.latestTurn?.status).toBe('completed');expect(callbacks.size).toBe(0);
  stream.receive({...start,kind:'reset',seq:6,status:'inProgress',items:[]});
  append(7,0,'x');append(8,1,'y');
  history({type:'snapshot',cursor:'two',detail:{...detail('a'),latestTurn:{id:'turn',status:'completed'},
   items:[{id:'r',turnId:'turn',text:'final',role:'assistant',kind:'agentMessage',timestamp:null}]}});
  expect(shown.at(-1)).toBe('final');expect(callbacks.size).toBe(0);
  stream.receive({...start,turnId:'next',kind:'reset',seq:9,status:'inProgress',items:[]});
  stream.receive({...start,turnId:'next',kind:'append',seq:10,id:'next',from:0,text:'1'});
  stream.receive({...start,turnId:'next',kind:'append',seq:11,id:'next',from:1,text:'2'});
  expect(callbacks.size).toBe(1);
  cache.remove('a');expect(callbacks.size).toBe(0);expect(cache.peek('a')).toBeUndefined();
  expect(lost).not.toHaveBeenCalled();stop();
 }finally{vi.unstubAllGlobals();}
});

it('delivers the initial unchanged window once, and batches only counters for the same running command', async()=>{
 const callbacks=new Map<number,FrameRequestCallback>();
 vi.stubGlobal('requestAnimationFrame',(cb:FrameRequestCallback)=>{callbacks.set(1,cb);return 1;});
 vi.stubGlobal('cancelAnimationFrame',(id:number)=>callbacks.delete(id));
 try{
  let stream!:import('../shared/native-body').NativeWatch,history!:(r:unknown)=>void;
  const cache=new SessionRepository({read:async()=>({type:'snapshot',cursor:'one',detail:detail('a')}),
   watch:(_id,_cursor,update,_lost,native)=>{stream=native!;history=update;return()=>{};}});
  const shown=vi.fn(),stop=cache.watch('a',shown,vi.fn());
  await cache.read('a',new AbortController().signal);
  const frame={epoch:'e',threadId:'a',turnId:'t'};
  stream.receive({...frame,turnId:'',kind:'reset',seq:0,items:[]});
  history({type:'unchanged',cursor:'one'});history({type:'unchanged',cursor:'one'});
  expect(shown).toHaveBeenCalledOnce();
  const progress=(seq:number,done=false)=>stream.receive({...frame,kind:'item',seq,item:{
   id:'cmd',turnId:'t',kind:'commandExecution',role:'tool',timestamp:null,text:String(seq),
   activityStatus:done?'completed':'inProgress'}});
  for(let i=1;i<=100;i++)progress(i);
  expect(shown).toHaveBeenCalledTimes(2);expect(callbacks.size).toBe(1);
  progress(101,true);expect(callbacks.size).toBe(0);expect(shown).toHaveBeenCalledTimes(3);
  expect(cache.peek('a')?.items.at(-1)?.text).toBe('101');
  stop();
 }finally{vi.unstubAllGlobals();}
});

function runningRepository(maxEntries=32,maxBytes?:number,keepRunning=(_id:string)=>true){
 const streams=new Map<string,{native:import('../shared/native-body').NativeWatch;update:(v:unknown)=>void;lost:(reason?:'disconnect')=>void}>();
 const stops:string[]=[],cursors:string[]=[],save=vi.fn();
 const running=(id:string)=>({...detail(id),latestTurn:{id:'turn',status:'inProgress' as const}});
 const read=vi.fn(async(path:string)=>({type:'snapshot',cursor:'first',detail:running(path.split('/')[5])}));
 const cache=new SessionRepository({read,save,maxEntries,maxBytes,keepRunning,
  watch:(id,cursor,update,lost,native)=>{
   cursors.push(cursor);streams.set(id,{native:native!,update,lost});
   return ()=>{stops.push(id);};
  }});
 async function visit(id:string){
  const shown=vi.fn(),lost=vi.fn(),stop=cache.watch(id,shown,lost);
  await cache.read(id,new AbortController().signal);
  const stream=streams.get(id)!;
  const frame={threadId:id,epoch:'epoch',turnId:'turn'};
  stream.native.receive({...frame,seq:0,kind:'reset',status:'inProgress',items:[]});
  return {shown,stop,lost,stream,frame};
 }
 return {cache,visit,read,save,stops,cursors};
}

it('keeps only running sessions on their existing body stream and immediately shows missed text without a refresh',async()=>{
 const {cache,visit,read,save,stops,cursors}=runningRepository();
 const a=await visit('a');a.stop();a.shown.mockClear();save.mockClear();
 const b=await visit('b');b.shown.mockClear();save.mockClear();
 for(let i=0;i<50;i++)a.stream.native.receive({...a.frame,seq:i+1,kind:'append',id:'r',from:i,text:'a'});
 expect(stops).toEqual([]);expect(a.shown).not.toHaveBeenCalled();expect(b.shown).not.toHaveBeenCalled();
 expect(save).not.toHaveBeenCalled();
 const shown=vi.fn(),stop=cache.watch('a',shown,vi.fn());
 expect(shown).toHaveBeenCalledTimes(1);expect(shown.mock.calls[0][0].items[0].text).toBe('a'.repeat(50));
 expect(cursors).toHaveLength(2);expect(read).toHaveBeenCalledTimes(2);
 stop();
 a.stream.native.receive({...a.frame,seq:51,kind:'turn',status:'completed'});
 a.stream.update({type:'snapshot',cursor:'finished',detail:{...detail('a'),latestTurn:{id:'turn',status:'completed'}}});
 expect(stops).toEqual(['a']);expect(cache.peek('a')?.latestTurn?.status).toBe('completed');
 expect(save).toHaveBeenCalledOnce();b.stop();cache.clear();
});

it('releases background watches on eviction, disconnect, suspension and revocation and ignores late frames',async()=>{
 const {cache,visit,read,stops}=runningRepository(2);
 const a=await visit('a');a.stop();
 const b=await visit('b');b.stop();
 const c=await visit('c');
 expect(stops).toEqual(['a']);expect(cache.peek('a')).toBeUndefined();
 b.stream.lost('disconnect');expect(stops).toEqual(['a','b']);
 expect(b.lost).not.toHaveBeenCalled();expect(cache.live('b')).toBe(false);
 cache.pauseBackground();expect(cache.live('c')).toBe(true);
 c.stop();cache.pauseBackground();expect(stops).toEqual(['a','b','c']);
 c.stream.native.receive({...c.frame,kind:'append',id:'late',seq:1,from:0,text:'late'});
 expect(cache.peek('c')?.items).toEqual([]);expect(read).toHaveBeenCalledTimes(3);
 const d=await visit('d');d.stop();cache.clear();
 expect(stops).toEqual(['a','b','c','d']);expect(cache.peek('d')).toBeUndefined();
});

it('discards an invalid background cursor and rechecks only when the session returns',async()=>{
 const {cache,visit,read,stops}=runningRepository();
 const a=await visit('a');a.stop();
 a.stream.update({type:'snapshot',cursor:'wrong',detail:detail('b')});
 expect(stops).toEqual(['a']);expect(read).toHaveBeenCalledOnce();expect(a.lost).not.toHaveBeenCalled();
 expect(cache.peek('a')?.session.id).toBe('a');
 const stop=cache.watch('a',vi.fn(),vi.fn());await cache.read('a',new AbortController().signal);
 expect(read.mock.calls[1][0]).not.toContain('cursor=');stop();cache.clear();
});

it('checks eligibility on switch and reconciliation, without scanning the directory on every delta',async()=>{
 const eligible=vi.fn(()=>true);
 const {cache,visit,stops}=runningRepository(32,undefined,eligible);
 const a=await visit('a');a.stop();
 for(let i=0;i<40;i++)a.stream.native.receive({...a.frame,kind:'append',seq:i+1,id:'r',from:i,text:'x'});
 expect(eligible).toHaveBeenCalledTimes(1);
 eligible.mockReturnValue(false);
 a.stream.update({type:'unchanged',cursor:'first',observedAt:'2026-11-08'});
 expect(stops).toEqual(['a']);expect(cache.peek('a')?.items[0].text).toBe('x'.repeat(40));
});

it('stops an unobserved terminal stream on an unchanged history acknowledgement',async()=>{
 const {cache,visit,stops}=runningRepository();
 const a=await visit('a');a.stop();
 a.stream.native.receive({...a.frame,kind:'turn',status:'completed',seq:1});
 a.stream.update({type:'unchanged',cursor:'first',observedAt:'2026-11-08'});
 expect(stops).toEqual(['a']);expect(cache.peek('a')?.latestTurn?.status).toBe('completed');
});

it('accounts for the growing tail of an unmounted stream even within a single message',async()=>{
 const {cache,visit,stops}=runningRepository(32,8192);
 const a=await visit('a');a.stop();
 a.stream.native.receive({...a.frame,kind:'append',seq:1,id:'r',from:0,text:'a'});
 expect(stops).toEqual([]);
 a.stream.native.receive({...a.frame,kind:'append',seq:2,id:'r',from:1,text:'b'.repeat(5000)});
 expect(stops).toEqual(['a']);expect(cache.peek('a')).toBeUndefined();
});

it('keeps the hidden stream when a new answer precedes the previous turn acknowledgement',async()=>{
 const {cache,visit,stops,cursors,read}=runningRepository();
 const a=await visit('a');a.stop();
 a.stream.native.receive({...a.frame,kind:'turn',status:'completed',seq:1});
 const next={...a.frame,turnId:'next',kind:'append' as const,id:'next-reply'};
 a.stream.native.receive({...next,seq:2,from:0,text:'hello'});
 a.stream.update({type:'unchanged',cursor:'first',observedAt:'2026-11-08'});
 expect(stops).toEqual([]);
 a.stream.native.receive({...next,seq:3,from:5,text:' world'});
 const shown=vi.fn(),stop=cache.watch('a',shown,vi.fn());
 expect(shown).toHaveBeenCalledTimes(1);
 expect(shown.mock.calls[0][0]).toMatchObject({latestTurn:{id:'next',status:'inProgress'},items:[{text:'hello world'}]});
 expect(cursors).toHaveLength(1);expect(read).toHaveBeenCalledOnce();
 stop();cache.clear();
});

it('retains a running workspace stream through a session switch and releases it at completion',async()=>{
 let push!:(update:unknown)=>void;
 const stopped=vi.fn();
 const snapshot=(state:string)=>({type:'snapshot',cursor:state,detail:{...detail('a'),session:{...detail('a').session,provider:'zcode',state}}});
 const cache=new SessionRepository({
  provider:()=>'zcode',keepRunning:()=>true,read:async()=>snapshot('running'),
  watch:(_id,_cursor,update)=>{push=update;return stopped;}
 });
 const leave=cache.watch('a',vi.fn(),vi.fn());
 await cache.read('a',new AbortController().signal);
 leave();
 expect(stopped).not.toHaveBeenCalled();
 push(snapshot('idle'));
 expect(stopped).toHaveBeenCalledTimes(1);
 expect(cache.peek('a')?.session.state).toBe('idle');
});
