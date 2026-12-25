import {it,expect} from 'vitest';
import {AsyncWorkQueue} from '../src/shared/async-work-queue';
it('queues arbitrary work, skips cancelled waiters and continues after failure',async()=>{
 const queue=new AsyncWorkQueue(2),started:number[]=[],release:Array<()=>void>=[];
 const held=(id:number)=>queue.run(async()=>{started.push(id);await new Promise<void>(done=>release.push(done));});
 const first=held(0),second=held(1),abort=new AbortController();
 const cancelled=queue.run(async()=>{started.push(-1);},abort.signal);const rejected=expect(cancelled).rejects.toMatchObject({name:'AbortError'});
 const remaining=Array.from({length:10},(_,id)=>queue.run(async()=>{started.push(id+2);if(id===0)throw Error('expected failure');}));
 const settled=Promise.allSettled(remaining);await Promise.resolve();expect(started).toEqual([0,1]);abort.abort();await rejected;
 release.forEach(done=>done());await Promise.all([first,second]);const results=await settled;
 expect(started).toEqual(Array.from({length:12},(_,i)=>i));expect(results[0].status).toBe('rejected');expect(results.slice(1).every(r=>r.status==='fulfilled')).toBe(true);
});
