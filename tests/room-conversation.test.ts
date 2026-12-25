import {expect,it} from 'vitest';
import type {SessionItem} from '../src/shared/types';
import {roomConversationEntries} from '../src/client/room-coordinator/room-conversation';

const question=(id:string,text:string,timestamp:string):SessionItem=>({id,text,timestamp,role:'user',kind:'userMessage'});
const reply=(id:string,source:SessionItem):SessionItem=>({id,text:'answer '+id,timestamp:'2026-11-23T01:00:00Z',role:'assistant',kind:'agentMessage',roomReplyContext:{sourceMessageId:source.id,sourceQuestion:source.text,sourceAt:source.timestamp!,taskId:id,executorTitle:'Original worker',appSessionId:null,excerpts:[]}});

it('orders each answer under its own original question even when the later answer arrives first',()=>{
 const q1=question('q1','First question','2026-11-23T00:00:00Z'),q2=question('q2','Second question','2026-11-23T00:01:00Z');
 const pending=roomConversationEntries([q1,q2,reply('r2',q2)]);
 expect(pending.map(entry=>'question'in entry?[entry.question.id,...entry.replies.map(item=>item.id)]:[entry.id])).toEqual([['q1'],['q2','r2']]);
 const complete=roomConversationEntries([q1,q2,reply('r2',q2),reply('r1',q1)]);
 expect(complete.map(entry=>'question'in entry?[entry.question.id,...entry.replies.map(item=>item.id)]:[entry.id])).toEqual([['q1','r1'],['q2','r2']]);
});

it('uses the saved original question outside a history page and replaces it without duplication when that page loads',()=>{
 const q1=question('q1','Original first question','2026-11-23T00:00:00Z'),q2=question('q2','Second question','2026-11-23T00:01:00Z'),r1=reply('r1',q1),r2=reply('r2',q2);
 const partial=roomConversationEntries([q2,r2,r1]);
 expect(partial.map(entry=>'question'in entry?[entry.question.id,entry.question.text,...entry.replies.map(item=>item.id)]:[entry.id])).toEqual([['q1','Original first question','r1'],['q2','Second question','r2']]);
 const full=roomConversationEntries([q1,q2,r2,r1,r1]);
 expect(full).toHaveLength(2);expect('question'in full[0]&&full[0].question).toBe(q1);expect('question'in full[0]&&full[0].replies.map(item=>item.id)).toEqual(['r1']);
});

it('retains unattributed legacy records in order instead of assigning them to the nearest question',()=>{
 const q=question('q','Question','2026-11-23T00:00:00Z'),before:SessionItem={id:'before',role:'assistant',kind:'agentMessage',text:'Legacy introduction',timestamp:null},after:SessionItem={...before,id:'after',text:'Unknown original speaker'};
 expect(roomConversationEntries([before,q,after])).toEqual([{id:'before',item:before},{id:'q',question:q,replies:[]},{id:'after',item:after}]);
});

it('uses original question ordinals when off-page questions share a timestamp and replies arrive in reverse order',()=>{
 const at='2026-11-23T00:00:00Z',q1=question('q1','First question',at),q2=question('q2','Second question',at),r1=reply('r1',q1),r2=reply('r2',q2);
 Object.assign(r1.roomReplyContext!,{sourceSeq:10});Object.assign(r2.roomReplyContext!,{sourceSeq:11});
 expect(roomConversationEntries([r2,r1]).map(entry=>'question'in entry?[entry.question.id,...entry.replies.map(item=>item.id)]:[entry.id])).toEqual([['q1','r1'],['q2','r2']]);
});
