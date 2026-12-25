import {expect,it} from 'vitest';
import {runOfficeHistorySearch,type OfficeSearchState} from './office-history-search';
const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
const sessions=[{id:a,nativeThreadId:a,title:'A'},{id:b,nativeThreadId:b,title:'B'}];
const page=(id:string,overrides:any={})=>({sessionId:id,nativeThreadId:id,hits:[],nextCursor:null,scanned:200,source:'native',partial:false,note:'',...overrides});
it('searches every Office session beyond the recent page with bounded concurrency',async()=>{
 const paths:string[]=[];let active=0,max=0;const controller=new AbortController();const state=await runOfficeHistorySearch(sessions,'old needle',{signal:controller.signal,read:async(path)=>{paths.push(path);active++;max=Math.max(max,active);await new Promise(r=>setTimeout(r,5));active--;const u=new URL(path,'https://fixture'),id=u.pathname.includes(a)?a:b;return page(id,id===a&&!u.searchParams.has('before')?{nextCursor:'older'}:id===a?{hits:[{itemId:'old',turnId:'turn',role:'user',kind:'userMessage',timestamp:null,snippet:'old needle',before:'source-page'}]}:{});}});
 expect(max).toBeLessThanOrEqual(2);expect(paths).toHaveLength(3);expect(state.hits.map(hit=>hit.itemId)).toEqual(['old']);expect(state.remaining).toEqual([]);expect(state.completed).toHaveLength(2);
});
it('never presents an unavailable or mismatched source as an exhaustive empty result',async()=>{
 const state=await runOfficeHistorySearch(sessions,'needle',{signal:new AbortController().signal,read:async path=>path.includes(a)?Promise.reject(Error('offline')):page(a)});expect(state.partial).toBe(true);expect(Object.keys(state.errors)).toHaveLength(2);expect(state.hits).toEqual([]);
});
it('stops stale queries and rejects repeating cursors',async()=>{
 const controller=new AbortController();await expect(runOfficeHistorySearch(sessions,'needle',{signal:controller.signal,read:async()=>{controller.abort();return page(a);}})).rejects.toMatchObject({name:'AbortError'});
 const state=await runOfficeHistorySearch([sessions[0]],'needle',{signal:new AbortController().signal,read:async()=>page(a,{nextCursor:'again'})});expect(state.partial).toBe(true);expect(state.errors[a]).toContain('重复');
});
it('bounds sparse scans and resumes older pages without repeating work',async()=>{let calls=0;const read=async()=>{if(++calls>3)throw Error('request budget exceeded');return page(a,{nextCursor:'cursor-'+calls});},signal=new AbortController().signal;const first=await runOfficeHistorySearch([sessions[0]],'rare needle',{signal,read,batchPages:3});expect(calls).toBe(3);expect(first.remaining).toHaveLength(1);const nextRead=async()=>page(a,{nextCursor:'cursor-'+(++calls)});const second=await runOfficeHistorySearch([sessions[0]],'rare needle',{signal,read:nextRead,batchPages:3,previous:first});expect(calls).toBe(6);expect(second.scanned).toBe(1200);});

const hit=(itemId:string)=>({itemId,role:'user',kind:'userMessage',timestamp:null,snippet:'needle',before:null});
it('continues through sparse batches after an early hit and stops at the shared hit budget',async()=>{
 const cursors:number[]=[],signal=new AbortController().signal;
 const read=async(path:string)=>{
  const index=Number(new URL(path,'https://fixture').searchParams.get('before')??1);
  cursors.push(index);
  return page(a,{hits:index===1||index===23?[hit('first')]:index===42?[hit('deep')]:[],nextCursor:index<43?String(index+1):null});
 };
 const first=await runOfficeHistorySearch([sessions[0]],'needle',{signal,read,batchHits:2});
 expect(first.hits.map(item=>item.itemId)).toEqual(['first','deep']);
 expect(cursors).toHaveLength(42);
 expect(first.remaining).toEqual([{sessionId:a,before:'43'}]);
 const last=await runOfficeHistorySearch([sessions[0]],'needle',{signal,read,previous:first});
 expect(cursors).toEqual(Array.from({length:43},(_,i)=>i+1));
 expect(last.remaining).toEqual([]);
 expect(last.scanned).toBe(43*200);
});

it('checks later sessions when the first twenty have no results, including unreadable sessions',async()=>{
 const sources=Array.from({length:27},(_,i)=>({id:String(i),nativeThreadId:String(i),title:'Fixture '+i}));
 const state=await runOfficeHistorySearch(sources,'needle',{signal:new AbortController().signal,read:async path=>{
  const id=new URL(path,'https://fixture').pathname.split('/')[4];
  if(id==='0')throw Error('offline');
  return page(id,{hits:id==='26'?[hit('last')]:[]});
 }});
 expect(state.hits.map(item=>item.sessionId)).toEqual(['26']);
 expect(state.completed).toHaveLength(26);
 expect(state.remaining).toEqual([]);
 expect(state.errors['0']).toBe('offline');
 expect(state.partial).toBe(true);
});

it('resumes an interrupted search with the parallel request still pending',async()=>{
 const controller=new AbortController();
 let saved:OfficeSearchState|undefined;
 await expect(runOfficeHistorySearch(sessions,'needle',{
  signal:controller.signal,
  read:async(path,signal)=>{
   if(path.includes(a))return page(a,{hits:[hit('A')]});
   return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  },
  onProgress:state=>{saved=state;controller.abort();}
 })).rejects.toMatchObject({name:'AbortError'});
 expect(saved?.remaining).toEqual([{sessionId:b}]);
 const resumed=await runOfficeHistorySearch(sessions,'needle',{
  previous:saved,signal:new AbortController().signal,read:async()=>page(b,{hits:[hit('B')]})
 });
 expect(resumed.hits.map(item=>item.itemId)).toEqual(['A','B']);
 expect(resumed.errors).toEqual({});
 expect(resumed.scanned).toBe(400);
});

it('does not start another batch after a query is cancelled',async()=>{
 const controller=new AbortController();
 let calls=0;
 await expect(runOfficeHistorySearch([sessions[0]],'needle',{
  signal:controller.signal,
  read:async()=>{
   calls++;
   if(calls===20)queueMicrotask(()=>controller.abort());
   return page(a,{nextCursor:calls<50?String(calls):null});
  }
 })).rejects.toMatchObject({name:'AbortError'});
 expect(calls).toBe(20);
});
