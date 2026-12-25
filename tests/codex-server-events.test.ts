import {describe,expect,it} from 'vitest';
import {applyNativeNotification} from '../src/server/agent-workbench/events.js';
import {serverSessionDetail,type ServerSession} from '../src/shared/agent-workbench.js';
const session=():ServerSession=>({id:'local',projectId:null,title:'Progress',cwd:'/tmp',nativeThreadId:'native',state:'running',turnId:'turn',model:'',effort:'',messages:[],pending:[],error:'',updatedAt:''});
describe('native execution notifications',()=>{
 it('streams command output and public reasoning while ignoring private reasoning',()=>{
  const s=session();s.messages.push({id:'cmd',turnId:'turn',kind:'commandExecution',role:'tool',text:'pwd',activityStatus:'inProgress'});
  expect(applyNativeNotification(s,'item/commandExecution/outputDelta',{threadId:'native',turnId:'turn',itemId:'cmd',delta:'\n/tmp'})).toBe(true);
  expect(s.messages[0].text).toBe('pwd\n/tmp');
  applyNativeNotification(s,'item/reasoning/summaryTextDelta',{threadId:'native',turnId:'turn',itemId:'r',summaryIndex:0,delta:'Public'});
  applyNativeNotification(s,'item/reasoning/summaryTextDelta',{threadId:'native',turnId:'turn',itemId:'r',summaryIndex:1,delta:'Next'});
  expect(applyNativeNotification(s,'item/reasoning/textDelta',{threadId:'native',turnId:'turn',itemId:'r',delta:'private'})).toBe(false);
  expect(s.messages.at(-1)?.text).toBe('Public\nNext');
  s.messages[0].activityStatus='completed';expect(applyNativeNotification(s,'item/commandExecution/outputDelta',{threadId:'native',turnId:'turn',itemId:'cmd',delta:'stale'})).toBe(false);
 });
 it('projects the latest execution plan once and handles repeated tool progress',()=>{
  const s=session(),p={threadId:'native',turnId:'turn',explanation:'Verify',plan:[{step:'Read',status:'completed'},{step:'Test',status:'inProgress'}]};
  applyNativeNotification(s,'turn/plan/updated',p);applyNativeNotification(s,'turn/plan/updated',p);
  expect(serverSessionDetail(s).items.filter(i=>i.kind==='plan')).toHaveLength(1);
  expect(serverSessionDetail(s).items.at(-1)?.text).toContain('Test');
  s.messages.push({id:'mcp',turnId:'turn',role:'tool',kind:'mcpToolCall',text:'Reading',activityStatus:'inProgress'});
  const progress={threadId:'native',turnId:'turn',itemId:'mcp',message:'Page 2'};
  applyNativeNotification(s,'item/mcpToolCall/progress',progress);applyNativeNotification(s,'item/mcpToolCall/progress',progress);
  expect(s.messages.at(-1)?.text).toBe('Reading\nPage 2');
 });
 it('ignores token notifications without changing or waking the session',()=>{
  const s=session(),before=structuredClone(s);
  const p={threadId:'native',turnId:'turn',tokenUsage:{total:{totalTokens:100},last:{totalTokens:20,inputTokens:15,outputTokens:5},modelContextWindow:1000}};
  expect(applyNativeNotification(s,'thread/tokenUsage/updated',p)).toBe(false);
  expect(s).toEqual(before);
  expect(serverSessionDetail(s).usage.cumulativeTokens).toBeNull();
 });
 it('rejects stale turns and malformed plans without losing prior state',()=>{
  const s=session(),before=structuredClone(s);
  expect(applyNativeNotification(s,'turn/plan/updated',{threadId:'native',turnId:'old',plan:[{step:'late',status:'pending'}]})).toBe(false);
  expect(applyNativeNotification(s,'turn/plan/updated',{threadId:'native',turnId:'turn',plan:[{step:'bad',status:'unknown'}]})).toBe(false);
  expect(applyNativeNotification(s,'item/reasoning/summaryTextDelta',{threadId:'native',turnId:'turn',itemId:'bad',summaryIndex:-1,delta:'bad'})).toBe(false);
  expect(applyNativeNotification(s,'constructor',{threadId:'native',turnId:'turn',itemId:'bad',delta:'not a protocol event'})).toBe(false);
  expect(s).toEqual(before);
 });
});
