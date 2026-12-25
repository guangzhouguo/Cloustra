import {expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RoomHistoryIndex} from '../src/server/room-coordinator/history-index';
import {RoomStore} from '../src/server/room-coordinator/store';
import type {AppWorkspaceSession} from '../src/shared/agent-workspace';

it('recovers a historical paraphrase across restart and excludes other rooms and rebound threads',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'room-history-'));let store=new RoomStore(dir);
 try{
  const worker={id:'old-session',nativeThreadId:'original'} as AppWorkspaceSession;
  const vector=Array.from({length:640},(_,i)=>Math.sin(i));
  let index=new RoomHistoryIndex(store);
  index.save('room-A',worker,{items:[{id:'old',text:'遇到降水则改参观博物馆。'}],next:null},[vector]);
  for(let i=0;i<120;i++)index.save('room-A',worker,{items:[{id:'later-'+i,text:'新话题 '+i}],next:null},[vector.map(n=>-n)]);
  index.save('room-B',worker,{items:[{id:'private',text:'不可跨房间'}],next:null},[vector]);
  // Lexically disjoint; the stored semantic vector alone must find the old fact.
  store.close();store=new RoomStore(dir);index=new RoomHistoryIndex(store);
  const find=(sessions:AppWorkspaceSession[])=>index.similar('room-A','雨天怎么办',sessions,async()=>[vector],new AbortController().signal);
  expect((await find([worker])).map(r=>r.messageId)).toContain('old');
  expect((await find([worker])).map(r=>r.messageId)).not.toContain('private');
  expect(await find([{...worker,nativeThreadId:'replacement'}])).toEqual([]);
  expect(index.find('room-A','博物馆',[worker]).map(r=>r.messageId)).toEqual(['old']);
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

it.each(['vector','lexical'] as const)('applies current worker and thread scope before the %s candidate limit',async(search)=>{
 const dir=mkdtempSync(join(tmpdir(),'room-history-scope-')),store=new RoomStore(dir);
 try{
  const index=new RoomHistoryIndex(store);
  const current={id:'worker',nativeThreadId:'current'} as AppWorkspaceSession;
  const prior={...current,nativeThreadId:'replaced'};
  const excluded={id:'excluded-worker',nativeThreadId:'excluded'} as AppWorkspaceSession;
  const vector=Array.from({length:640},(_,i)=>Math.sin(i));
  index.save('room',current,{items:[{id:'allowed',text:'博物馆的集合安排仍有效。这里还记录了开门、交通、票务、餐饮、天气、联系人与行程变更。'}],next:null},[vector]);
  // Better lexical matches and newer identical vectors must not consume the
  // candidate budget when they belong to a replaced thread or excluded worker.
  for(let i=0;i<100;i++)index.save('room',i%2?prior:excluded,{items:[{id:'stale-'+i,text:'博物馆'}],next:null},[vector]);
  const found=search==='vector'
   ?await index.similar('room','博物馆',[current],async()=>[vector],new AbortController().signal)
   :index.find('room','博物馆',[current]);
  expect(found.map(f=>f.messageId)).toEqual(['allowed']);
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

it('ranks an older exact vector above newer collisions instead of truncating by age',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'room-history-rank-')),store=new RoomStore(dir);
 try{
  const index=new RoomHistoryIndex(store),worker={id:'worker',nativeThreadId:'thread'} as AppWorkspaceSession;
  // These orthogonal vectors collide in the approximate buckets. The exact
  // match still has to win the cosine ranking after more than 80 later items.
  const exact=Array<number>(640).fill(0),collision=Array<number>(640).fill(0);
  exact[1]=1;collision[2]=1;
  index.save('room',worker,{items:[{id:'original',text:'最早的原始材料'}],next:null},[exact]);
  for(let i=0;i<100;i++)index.save('room',worker,{items:[{id:'newer-'+i,text:'后来的不同事项'}],next:null},[collision]);
  const found=await index.similar('room','查找原始材料',[worker],async()=>[exact],new AbortController().signal);
  expect(found[0]?.messageId).toBe('original');
  expect(found).toHaveLength(16);
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

it('yields and honors cancellation while ranking a crowded bucket',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'room-history-abort-')),store=new RoomStore(dir);
 const controller=new AbortController(),reason=new Error('superseded query');
 let pending:NodeJS.Immediate|undefined;
 try{
  const index=new RoomHistoryIndex(store),worker={id:'worker',nativeThreadId:'thread'} as AppWorkspaceSession;
  const vector=Array.from({length:640},(_,i)=>Math.sin(i));
  const items=Array.from({length:1000},(_,i)=>({id:'item-'+i,text:'用于大归档的历史材料'}));
  index.save('room',worker,{items,next:null},items.map(()=>vector));
  pending=setImmediate(()=>controller.abort(reason));
  await expect(index.similar('room','查找历史材料',[worker],async()=>[vector],controller.signal)).rejects.toBe(reason);
 }finally{if(pending)clearImmediate(pending);store.close();rmSync(dir,{recursive:true,force:true});}
});

it('keeps newer history first when semantic scores tie',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'room-history-tie-')),store=new RoomStore(dir);
 try{
  const index=new RoomHistoryIndex(store),worker={id:'worker',nativeThreadId:'thread'} as AppWorkspaceSession;
  const vector=Array.from({length:640},(_,i)=>Math.sin(i));
  index.save('room',worker,{items:[{id:'oldest',text:'旧记录'},{id:'middle',text:'中间记录'},{id:'newest',text:'最新记录'}],next:null},[vector,vector,vector]);
  const found=await index.similar('room','相关记录',[worker],async()=>[vector],new AbortController().signal);
  expect(found.map(f=>f.messageId)).toEqual(['newest','middle','oldest']);
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
