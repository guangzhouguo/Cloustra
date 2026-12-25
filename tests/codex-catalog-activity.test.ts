import {expect,it,vi} from 'vitest';
import {CodexCatalogActivity} from '../src/server/codex-catalog-activity';
import type {AppWorkspaceSession} from '../src/shared/agent-workspace';
import type {CodexQueueRead} from '../src/server/codex-bridge';

const session=(id:string,turn='turn-1')=>({agent:'codex',nativeThreadId:id,summary:{stateSource:'persisted',latestTurn:{id:turn,status:'inProgress'}}}) as AppWorkspaceSession;

it('reads runtime metadata only for candidate native sessions and shares concurrent observations',async()=>{
 const read=vi.fn(async(_method:string,{threadId}:{threadId:string})=>({thread:{id:threadId,status:{type:threadId==='old'?'idle':'active'}}}));
 const verified=vi.fn(async(work:(read:CodexQueueRead)=>Promise<unknown>)=>work(read as CodexQueueRead));
 const catalog=new CodexCatalogActivity({withVerifiedQueueReads:verified,request:()=>{throw Error('unverified');}} as any);
 const rows=[session('old'),session('busy'),{...session('hidden'),archived:true},{...session('managed'),executionDriver:'codex-server' as const}];
 const [a,b]=await Promise.all([catalog.inspect(rows),catalog.inspect([...rows].reverse())]);
 expect([...a]).toEqual([['old','inactive'],['busy','active']]);expect(b).toEqual(a);
 expect(read.mock.calls).toEqual(['old','busy'].map(threadId=>['thread/read',{threadId,includeTurns:false}]));
 expect(verified).toHaveBeenCalledTimes(1);
});

it('invalidates between turns, expires idle observations and rejects unverified identity or connection',async()=>{
 let now=0,id='file',type='active',offline=false;
 const catalog=new CodexCatalogActivity({request:async()=>{if(offline)throw Error('offline');return {thread:{id,status:{type}}};}} as any,()=>now);
 const read=(turn='first')=>catalog.inspect([session('file',turn)]).then(states=>states.get('file'));
 expect(await read()).toBe('active');type='idle';
 expect(await read('next')).toBe('inactive');now+=6000;id='other';
 expect(await read('next')).toBeUndefined();now+=6000;id='file';type='notLoaded';
 expect(await read('next')).toBe('inactive');now+=6000;offline=true;
 expect(await read('next')).toBeUndefined();
});

it('returns an unconfirmed result while a slow host responds and reuses the outstanding read',async()=>{
 vi.useFakeTimers();
 try{
  let done!:(value:unknown)=>void;
  const request=vi.fn(()=>new Promise(resolve=>{done=resolve;}));
  const catalog=new CodexCatalogActivity({request} as any);
  const first=catalog.inspect([session('id')]);await vi.advanceTimersByTimeAsync(260);
  expect((await first).size).toBe(0);
  const next=catalog.inspect([session('id')]);done({thread:{id:'id',status:{type:'active'}}});
  expect((await next).get('id')).toBe('active');expect(request).toHaveBeenCalledTimes(1);
 }finally{vi.useRealTimers();}
});
