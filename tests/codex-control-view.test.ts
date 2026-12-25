import {expect,it} from 'vitest';
import {codexControlView} from '../src/server/codex-control-view';
import {autoApprovalRemaining} from '../src/client/UwAutoApproval';
it('keeps live approvals visible when transcript questions cannot be read',async()=>{
  const live={threadId:'a',items:[{id:'r',threadId:'a',turnId:'t',kind:'approval' as const,title:'Allow?',blocking:true}]};
  expect(await codexControlView('a',()=>Promise.resolve(live),()=>Promise.reject(Error('history unavailable')))).toMatchObject({...live,warning:expect.stringContaining('实时授权仍可处理')});
});
it('keeps available questions during a bridge outage but rejects cross-thread results',async()=>{
  expect(await codexControlView('a',()=>Promise.reject(Error('bridge')),()=>Promise.resolve({threadId:'a',items:[]}))).toMatchObject({warning:expect.stringContaining('实时授权连接暂不可用')});
  await expect(codexControlView('a',()=>Promise.resolve({threadId:'b',items:[]}),()=>Promise.resolve({threadId:'a',items:[]}))).rejects.toThrow('会话不匹配');
});
it('counts down using the server observation even if the phone clock differs',()=>{
  const view={enabled:true,idleSeconds:30 as const,observedAt:'2026-10-16T00:00:00Z',nextAt:'2026-10-16T00:00:30Z'};
  expect(autoApprovalRemaining(view,1000,11000)).toBe(20);expect(autoApprovalRemaining(view,1000,40000)).toBe(0);
  expect(autoApprovalRemaining({...view,enabled:false},1000,11000)).toBeNull();
});

it('returns ready live approvals while historical questions are still pending',async()=>{
  const live={threadId:'a',items:[{id:'r',threadId:'a',turnId:'t',kind:'approval' as const,title:'Allow?',blocking:true}]};
  let release!:(view:{threadId:string;items:[]})=>void;
  const history=new Promise<{threadId:string;items:[]}>(resolve=>{release=resolve;});
  let result:unknown;
  const read=codexControlView('a',()=>Promise.resolve(live),()=>history,'live').then((value:unknown)=>{result=value;});
  try {await expect.poll(()=>result,{timeout:300}).toMatchObject({...live,source:'live'});}
  finally {release({threadId:'a',items:[]});await read;}
});

it('does not start the unselected source and validates the selected thread',async()=>{
  const unused=()=>{throw Error('Unselected source started');};
  expect(await codexControlView('a',()=>Promise.resolve({threadId:'a',items:[]}),unused,'live')).toEqual({threadId:'a',items:[],source:'live'});
  expect(await codexControlView('a',unused,()=>Promise.resolve({threadId:'a',items:[]}), 'history')).toEqual({threadId:'a',items:[],source:'history'});
  await expect(codexControlView('a',()=>Promise.resolve({threadId:'b',items:[]}),unused,'live')).rejects.toThrow('会话不匹配');
});

it('recognizes both desktop question formats and a submitted native reply',async()=>{
 const {nativeItemChangesControls:changed}=await import('../src/server/codex-control-view');
 expect(changed({type:'agentMessage',delivery:'async',questions:[{title:'继续？'}]})).toBe(true);
 expect(changed({name:'functions.request_user_input_async'})).toBe(true);
 expect(changed({type:'userMessage',content:[{type:'text',text:'<send_user_message_question_reply>[{"questionItemId":"q","question":"继续？","answer":"好"}]</send_user_message_question_reply>'}]})).toBe(true);
 expect(changed({type:'userMessage',content:[{type:'text',text:'普通消息'}]})).toBe(false);
});

it('lets an opened session bypass pending catalog history without replacing its foreground result',async()=>{
 const {CodexControlSources}=await import('../src/server/codex-control-view');
 const source=new CodexControlSources();
 const bg=source.read('a','history',async()=>({threadId:'a',items:[],warning:'catalog'}),'background');
 const front=source.read('a','history',async()=>({threadId:'a',items:[],warning:'front'}));
 expect((await front).warning).toBe('front');
 await bg;
 expect((await source.read('a','history',async()=>{throw Error('redundant')})).warning).toBe('front');
});
