import { expect, it } from 'vitest';
import { dispatchSyncEvent, dispatchSyncReconnect, subscribeSyncEvents } from './sync-events';

it('updates the session list for any task without notifying an unrelated open conversation',()=>{
  const calls:string[]=[];
  const stops=[subscribeSyncEvents('session','*',()=>calls.push('list')),subscribeSyncEvents('session','open',()=>calls.push('open'))];
  try{
    dispatchSyncEvent({type:'session.changed',app:'codex',threadId:'other'});
    expect(calls).toEqual(['list']);
    dispatchSyncEvent({type:'documents.changed',threadId:'other'});
    expect(calls).toEqual(['list']);
  }finally{stops.forEach(stop=>stop());}
});

it('routes session/document notifications only to matching scopes and fans out reconnects',()=>{
  const calls:string[]=[];
  const stops=[subscribeSyncEvents('session','a',()=>calls.push('session-a')),subscribeSyncEvents('session','b',()=>calls.push('session-b')),subscribeSyncEvents('documents','a',()=>calls.push('documents-a'))];
  try {
    dispatchSyncEvent({type:'heartbeat'});dispatchSyncEvent({type:'session.changed',app:'zcode',threadId:'a'});expect(calls).toEqual([]);
    dispatchSyncEvent({type:'session.changed',app:'codex',threadId:'a'});expect(calls).toEqual(['session-a']);
    dispatchSyncEvent({type:'documents.changed',threadId:'a'});expect(calls.at(-1)).toBe('documents-a');
    dispatchSyncEvent({type:'session.changed',app:'codex'});expect(calls.slice(-2)).toEqual(['session-a','session-b']);
    dispatchSyncReconnect();expect(calls.slice(-3)).toEqual(['session-a','session-b','documents-a']);
  } finally {stops.forEach(stop=>stop());}
  const count=calls.length;dispatchSyncReconnect();expect(calls).toHaveLength(count);
});

it('delivers targeted deletion events but never treats reconnect as a deletion',()=>{
 const ids:Array<string|undefined>=[];const stop=subscribeSyncEvents('session-deleted','*',id=>ids.push(id));
 try{dispatchSyncReconnect();dispatchSyncEvent({type:'session.deleted',app:'codex'});expect(ids).toEqual([]);dispatchSyncEvent({type:'session.deleted',app:'codex',threadId:'removed'});expect(ids).toEqual(['removed']);}finally{stop();}
});
