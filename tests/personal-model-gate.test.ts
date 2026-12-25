import {expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PersonalModelGate} from '../src/server/brain-inference/personal-model-gate';
import {ChatGptWebCreator} from '../src/server/browser/chatgpt/creator';
import {ChatGptProvider} from '../src/server/chatgpt/provider';
import {NativeChatGateway} from '../src/server/uw-chatgpt/native-gateway';

it('counts work through permission checking and completion even when the operation fails',async()=>{
 const gate=new PersonalModelGate(async()=>{expect(gate.inFlight).toBe(1);});
 await expect(gate.run(async()=>{expect(gate.inFlight).toBe(1);throw Error('model unavailable');})).rejects.toThrow('model unavailable');
 expect(gate.inFlight).toBe(0);
});
it('blocks personal providers before sending and permits native history reads',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'fuel-personal-gate-')),send=vi.fn();
 const gate=new PersonalModelGate(async()=>{throw Error('当前使用共享额度池');});
 const provider=new ChatGptProvider({directory,personalGate:gate,fetch:send});
 const creator=new ChatGptWebCreator({personalGate:gate,host:{withPage:send} as never,getGeneration:()=>'current'});
 const call=vi.fn(async()=>({structuredContent:{items:[]}}));
 const gateway=new NativeChatGateway({nativeAppTool:call,nativeAppCapabilities:async()=>({canSend:true} as never)},gate);
 try{
  const signal=new AbortController().signal;
  await expect(provider.complete({input:[{role:'user',content:'hello'}],instructions:'',signal,onDelta:()=>{}})).rejects.toThrow('共享额度池');
  expect((await creator.dispatchNewChat({generation:'current',prompt:'hello',signal,beforeDispatch:async()=>{}})).phase).toBe('not-sent');
  await expect(gateway.call('t','send_message_to_thread',{threadId:'t',prompt:'hello'})).rejects.toThrow('共享额度池');
  expect(send).not.toHaveBeenCalled();expect(call).not.toHaveBeenCalled();
  expect(await gateway.call('t','list_threads',{limit:10})).toEqual({items:[]});
  expect(gate.inFlight).toBe(0);
 }finally{await provider.close();rmSync(directory,{recursive:true,force:true});}
});
