import {expect,it} from 'vitest';
import type {CodexInteraction,CodexInteractionView} from '../shared/codex-interactions.js';
import {CodexPendingCounts} from './codex-pending-counts.js';
const input=(id:string,patch:Partial<CodexInteraction>={}):CodexInteraction=>({id,threadId:'a',turnId:'turn',kind:'question',title:'问题',blocking:false,...patch});
it('counts each pending request once and removes answered or ignored questions',async()=>{
 let now=0;
 let view:CodexInteractionView={threadId:'a',items:[input('approval',{kind:'approval'}),input('popup',{sourceItemId:'source'})],retainedQuestions:[input('expired')],questionHistory:[input('history',{sourceItemId:'source',state:'unanswered'}),input('answered',{state:'answered'}),input('ignored',{state:'ignored'})]};
 const counts=new CodexPendingCounts({list:async()=>view},()=>now);
 expect(counts.get('a')).toBeUndefined();
 await counts.refresh(['a','a']);expect(counts.get('a')).toBe(3);
 now=5001;view={threadId:'a',items:[]};await counts.refresh(['a']);expect(counts.get('a')).toBe(0);
});
it('keeps the last complete count on failure or incomplete data and rejects a different session',async()=>{
 let now=0,mode='ok';
 const counts=new CodexPendingCounts({list:async id=>{
  if(mode==='fail')throw Error('offline');
  return {threadId:mode==='wrong'?'other':id,items:mode==='ok'?[input('q')]:[],...(mode==='partial'?{warning:'history unavailable'}:{})};
 }},()=>now);
 await counts.refresh(['a']);expect(counts.get('a')).toBe(1);
 for(const next of ['partial','wrong','fail']){mode=next;now+=5001;await counts.refresh(['a']);expect(counts.get('a')).toBe(1);}
});
it('returns cached counts without waiting for native history and deduplicates overlapping refreshes',async()=>{
 let release!:()=>void,reads=0;
 const gate=new Promise<void>(resolve=>release=resolve);
 const counts=new CodexPendingCounts({list:async id=>{reads++;await gate;return {threadId:id,items:[]};}});
 const first=counts.refresh(['a']),second=counts.refresh(['a']);
 expect(counts.get('a')).toBeUndefined();release();await Promise.all([first,second]);
 expect(counts.get('a')).toBe(0);expect(reads).toBe(1);
});
it('checks at most two native histories at once and leaves other providers and archived sessions alone',async()=>{
 let active=0,peak=0;const release:Array<()=>void>=[];
 const counts=new CodexPendingCounts({list:async id=>{active++;peak=Math.max(active,peak);await new Promise<void>(resolve=>release.push(resolve));active--;return {threadId:id,items:[]};}});
 const flight=counts.refresh(['a','b','c','d']);expect(peak).toBe(2);
 while(release.length){release.shift()!();await new Promise(resolve=>setTimeout(resolve,0));}
 await flight;expect(peak).toBe(2);
});
it('does not queue every background history on a directory read and eventually covers the whole directory',async()=>{
 let now=10000;
 const seen=new Set<string>();
 const counts=new CodexPendingCounts({list:async id=>{seen.add(id);return {threadId:id,items:[]};}},()=>now);
 const rows=Array.from({length:75},(_,i)=>({id:String(i),provider:'codex' as const,archived:false,title:'',cwd:'',model:null,state:'completed',stateSource:'codex',updatedAt:'one',latestTurn:{id:'turn',status:'completed' as const},capabilities:{read:true,send:true,interrupt:false}}));
 counts.summaries(rows);
 await new Promise(done=>setTimeout(done,0));
 expect(seen.size).toBeLessThan(10);
 const firstBatch=seen.size;
 counts.summaries(rows);await new Promise(done=>setTimeout(done,0));expect(seen.size).toBe(firstBatch);
 for(let i=0;i<75&&seen.size<75;i++){now+=1000;counts.summaries(rows);await new Promise(done=>setTimeout(done,0));}
 expect(seen.size).toBe(75);
});
it('refreshes changed and active sessions without rescanning unchanged completed histories every five seconds',async()=>{
 let now=0;
 const reads:string[]=[];
 const counts=new CodexPendingCounts({list:async id=>{reads.push(id);return {threadId:id,items:[]};}},()=>now);
 const row={id:'first',provider:'codex' as const,archived:false,title:'',cwd:'',model:null,state:'completed',stateSource:'codex',updatedAt:'one',latestTurn:{id:'turn',status:'completed' as const},capabilities:{read:true,send:true,interrupt:false}};
 const active={...row,id:'active',state:'inProgress',latestTurn:{id:'next',status:'inProgress' as const}};
 const second={...row,id:'second'};
 counts.summaries([row,second,active]);await new Promise(done=>setTimeout(done,0));
 reads.length=0;now+=5001;
 counts.summaries([row,{...second,updatedAt:'two'},active]);await new Promise(done=>setTimeout(done,0));
 expect(reads.sort()).toEqual(['active','second']);
 now+=120000;reads.length=0;counts.summaries([row,second,active]);await new Promise(done=>setTimeout(done,0));
 expect(reads).toContain('first');
});
