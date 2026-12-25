import {expect,it} from 'vitest';
import type {CodexSidebar} from '../shared/codex-sidebar';
import type {SessionSummary} from '../shared/types';
import {recentCodexSessions,rememberRecentSession,readRecentSessions} from './recent-sessions';
const threads=Array.from({length:5},(_,i)=>({id:`chat-${i}`,title:`Chat ${i}`,provider:'codex',updatedAt:`2026-10-0${i+1}`,cwd:'/work',archived:false} as SessionSummary));
const data={sections:[{threads:[threads[0]],projects:[{threads}]}]} as CodexSidebar;
it('puts recently opened chats ahead of background activity, deduplicates, and returns only three',()=>{
  expect(recentCodexSessions(data,['chat-1','chat-0','chat-1','missing']).map(t=>t.id)).toEqual(['chat-1','chat-0','chat-4']);
  expect(recentCodexSessions(data,[]).map(t=>t.id)).toEqual(['chat-4','chat-3','chat-2']);
});
it('translates App session recents to native threads without duplicating or confusing identities',()=>{
  expect(recentCodexSessions(data,['app-1','chat-1','app-0','app-pending'],[{id:'app-1',nativeThreadId:'chat-1'},{id:'app-0',nativeThreadId:'chat-0'},{id:'app-pending',nativeThreadId:null}]).map(t=>t.id)).toEqual(['chat-1','chat-0','chat-4']);
});
it('records actual opens in order and persists across reload without retaining names or content',()=>{
  let saved='';const storage={getItem:()=>saved,setItem:(_key:string,value:string)=>{saved=value;}};
  rememberRecentSession('chat-1',storage);rememberRecentSession('chat-2',storage);rememberRecentSession('chat-1',storage);
  expect(readRecentSessions(storage)).toEqual(['chat-1','chat-2']);expect(saved).not.toContain('Chat');
});
it('ignores unavailable, malformed, and filtered-out entries safely',()=>{
  expect(readRecentSessions({getItem:()=>'{'})).toEqual([]);
  expect(readRecentSessions({getItem:()=>JSON.stringify([null,3,'chat-1','chat-1'])})).toEqual(['chat-1']);
  const storage={getItem:()=>{throw new Error('denied');},setItem:()=>{throw new Error('denied');}};
  expect(rememberRecentSession('chat-2',storage,['chat-1'])).toEqual(['chat-2','chat-1']);
  expect(recentCodexSessions({...data,sections:[{id:'threads',name:'会话',kind:'threads',threads:[threads[3]],projects:[]}]},['chat-1']).map(t=>t.id)).toEqual(['chat-3']);
});
