import {expect,it,vi} from 'vitest';
import {createTeamPorts} from '../src/server/codex-team/adapters';
import type {CodexServerService} from '../src/server/agent-workbench/service';
import type {TeamRun,TeamCall} from '../src/shared/codex-team';

it('reconciles the exact native turn after a long approval wait without sending it again',async()=>{
 const clock=vi.spyOn(Date,'now');let now=1000,reads=0;
 clock.mockImplementation(()=>now);
 const server={catalog:()=>({connected:true,account:'chatgpt'}),send:vi.fn(),sync:vi.fn(async()=>{}),
  teamReceipt:()=>{reads++;return reads<3?{state:'running',status:'running',pending:'允许执行此命令？'}:{state:'completed',status:'completed',output:'真实回执'};}};
 const call={id:'request',sessionId:'session',state:'unknown'} as TeamCall;
 const notice=vi.fn(()=>{now+=31*60_000;});
 try{
  const result=await createTeamPorts(server as unknown as CodexServerService,'/unused').execute({} as TeamRun,call,null,new AbortController().signal,()=>{},true,notice);
  expect(result).toBe('真实回执');expect(notice).toHaveBeenCalledWith(expect.stringContaining('允许执行'));expect(server.send).not.toHaveBeenCalled();expect(server.sync).toHaveBeenCalledTimes(2);
 }finally{clock.mockRestore();}
});

it('never stops a newer manual turn in a previously assigned worker session',async()=>{
 const stop=vi.fn();
 let turnId='manual';
 const server={stop,session:()=>({state:'running',turnId,messages:[{role:'user',id:'task-request',turnId:'assigned'}]})};
 const ports=createTeamPorts(server as unknown as CodexServerService,'/unused');
 await ports.stopCodex('worker','task-request');
 expect(stop).not.toHaveBeenCalled();
 turnId='assigned';
 await ports.stopCodex('worker','task-request');
 expect(stop).toHaveBeenCalledWith('worker','assigned');
});
