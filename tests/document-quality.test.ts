import {afterEach,beforeEach,it,expect,vi} from 'vitest';import {DocumentQualityQueue} from '../src/client/document-quality';
const queues:DocumentQualityQueue[]=[];const queue=()=>{const q=new DocumentQualityQueue({delayMs:1000,maxConcurrent:2});queues.push(q);return q;};
beforeEach(()=>vi.useFakeTimers());afterEach(async()=>{queues.splice(0).forEach(q=>q.dispose());await Promise.resolve();vi.useRealTimers();});
const task=(pageKey:string,load:(signal:AbortSignal)=>Promise<void>,documentKey='doc')=>({pageKey,documentKey,visible:true,foreground:true,previewReady:true,load});
it('waits a full visible foreground second after the preview is ready',async()=>{
 const q=queue(),loads:string[]=[];q.schedule(task('one',async()=>{loads.push('one');}));await vi.advanceTimersByTimeAsync(999);expect(loads).toEqual([]);await vi.advanceTimersByTimeAsync(1);expect(loads).toEqual(['one']);
});
it('does not load near-only, background or incomplete previews and cancels dwell on leaving',async()=>{
 const q=queue(),loads:string[]=[];for(const override of [{visible:false},{foreground:false},{previewReady:false}])q.schedule({...task('not eligible',async()=>{loads.push('bad');}),...override});const cancel=q.schedule(task('left early',async()=>{loads.push('bad');}));await vi.advanceTimersByTimeAsync(500);cancel();await vi.advanceTimersByTimeAsync(2000);expect(loads).toEqual([]);
});
it('limits the shared pool to two and each document to one new automatic load',async()=>{
 const q=queue(),other=queue(),started:string[]=[],finish=new Map<string,()=>void>();const load=(name:string)=>(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{started.push(name);finish.set(name,resolve);signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true});});
 q.schedule(task('a1',load('a1'),'A'));q.schedule(task('a2',load('a2'),'A'));other.schedule(task('b1',load('b1'),'B'));other.schedule(task('c1',load('c1'),'C'));await vi.advanceTimersByTimeAsync(1000);expect(started).toEqual(['a1','b1']);finish.get('a1')!();await vi.advanceTimersByTimeAsync(0);expect(started).toEqual(['a1','b1','a2']);finish.get('b1')!();await vi.advanceTimersByTimeAsync(0);expect(started).toEqual(['a1','b1','a2','c1']);
});
it('suppresses automatic upgrades for the opening but allows an explicit manual request',async()=>{
 const q=queue(),loads:string[]=[];q.suppress('one');q.schedule(task('one',async()=>{loads.push('auto');}));await vi.advanceTimersByTimeAsync(2000);expect(loads).toEqual([]);q.request(task('one',async()=>{loads.push('manual');}));await vi.advanceTimersByTimeAsync(0);expect(loads).toEqual(['manual']);
});
it('aborts running requests on close and does not repeatedly retry a failure',async()=>{
 const q=queue();let signal:AbortSignal|undefined,calls=0;q.schedule(task('one',async value=>{signal=value;calls++;await new Promise<void>((_resolve,reject)=>value.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true}));}));await vi.advanceTimersByTimeAsync(1000);q.dispose();expect(signal!.aborted).toBe(true);await vi.advanceTimersByTimeAsync(10000);expect(calls).toBe(1);
 const next=queue();next.schedule(task('failed',async()=>{calls++;throw Error('network');}));await vi.advanceTimersByTimeAsync(10000);expect(calls).toBe(2);
});
it('gives an explicit request the next slot ahead of waiting automatic pages',async()=>{
 const q=queue(),started:string[]=[];const blocked=(name:string)=>(signal:AbortSignal)=>new Promise<void>((_resolve,reject)=>{started.push(name);signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true});});q.schedule(task('a',blocked('a'),'A'));q.schedule(task('b',blocked('b'),'B'));q.schedule(task('c',blocked('c'),'C'));await vi.advanceTimersByTimeAsync(1000);expect(started).toEqual(['a','b']);q.request(task('manual',async()=>{started.push('manual');},'D'));await vi.advanceTimersByTimeAsync(0);expect(started.indexOf('manual')).toBe(2);expect(started.indexOf('c')).toBeGreaterThan(started.indexOf('manual'));
});

it('resumes a cached original immediately but still respects visibility, suppression and the shared pool',async()=>{
 const q=queue(),loads:string[]=[];q.schedule({...task('warm',async()=>{loads.push('warm');}),cached:true});await vi.advanceTimersByTimeAsync(0);expect(loads).toEqual(['warm']);
 q.suppress('manual-preview');q.schedule({...task('manual-preview',async()=>{loads.push('bad');}),cached:true});q.schedule({...task('hidden',async()=>{loads.push('bad');}),cached:true,visible:false});await vi.advanceTimersByTimeAsync(2000);expect(loads).toEqual(['warm']);
});
