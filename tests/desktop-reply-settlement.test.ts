import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach,expect,it,vi} from 'vitest';
import {WorkspaceStore} from '../src/server/agent-workspace';
import {AppWorkspaceService} from '../src/server/app-workspace-service';
import type {DesktopRuntime} from '../src/server/desktop-runtime';
import {DesktopCompletions} from '../src/server/notifications/sources';
import type {SessionTurn} from '../src/shared/types';

const cleanup:(()=>void)[]=[];
afterEach(()=>{while(cleanup.length)cleanup.pop()!();vi.useRealTimers();});
const reply=(ordinal:number):SessionTurn=>({id:'reply-'+ordinal,status:'completed',ordinal,completedAt:new Date().toISOString()});

async function setup(agent:'antigravity'|'zcode'='antigravity'){
  vi.useFakeTimers();
  const cwd=mkdtempSync(join(tmpdir(),'desktop-settlement-')),source=(agent==='zcode'?'sess_':'')+randomUUID();
  cleanup.push(()=>rmSync(cwd,{recursive:true,force:true}));
  const store=new WorkspaceStore(join(cwd,'room.sqlite')),project=store.importProject('test','Room',[cwd]);
  cleanup.push(()=>store.close());
  const completions=new DesktopCompletions(),notify=vi.fn();
  let turn:SessionTurn|undefined=reply(2),finish!:(ok:boolean)=>void;
  const observers=new Map<AbortSignal,Parameters<NonNullable<DesktopRuntime['observe']>>[2]>();
  const history=vi.fn(()=>({items:[],totalItems:0,coverage:'visible' as const,coverageNote:'',latestTurn:turn}));
  const runtime:DesktopRuntime={
    desktop:true,readsTurnState:true,available:()=>true,list:()=>[{id:source,title:'Session'}],history,
    create:async()=>{},send:async()=>({sessionId:source,finished:new Promise<boolean>(resolve=>finish=resolve)}),
    observe(_id,_cwd,changed,signal){
      if(!signal)return;
      observers.set(signal,changed);
      signal.addEventListener('abort',()=>observers.delete(signal),{once:true});
    }
  };
  const service=new AppWorkspaceService({store,[agent]:runtime,read:async()=>{throw Error('Unexpected fallback');},
    onSessionChanged:id=>{
      const event=completions.observe(store.getSession(id)??null,()=>source);
      if(event)notify(event);
    }});
  cleanup.push(()=>service.closeDeliveries());
  const {session:{id}}=await service.createSession({projectId:project.id,title:'Imported',agent,requestId:randomUUID(),
    ...(agent==='antigravity'?{sourceSessionId:source}:{zcodeSessionId:source})});
  await service.read(id);
  const page=new AbortController();
  service.watchManaged(id,page.signal);
  const send=()=>service.sendManaged(agent,id,{text:'test',requestId:randomUUID()});
  await send();
  // ZCode can report an idle owner before its send receipt is available.
  if(agent==='zcode')for(const changed of observers.values())changed('idle');
  page.abort();
  return {service,id,send,observers,notify,history,summary:()=>store.getSession(id)!.summary,
    finish:async(ok=true)=>{finish(ok);await vi.advanceTimersByTimeAsync(0);},
    publish:(value?:SessionTurn)=>{
      turn=value;
      for(const changed of [...observers.values()]){
        if(agent==='zcode')changed('idle');
        else changed('unknown','history');
      }
    },
    setTurn:(value?:SessionTurn)=>{turn=value;}};
}

it.each(['antigravity','zcode'] as const)('follows a delayed %s desktop reply after the sender left the room',async agent=>{
  const f=await setup(agent);
  await f.finish(); // Native history still points at the previous reply.
  expect(f.notify).not.toHaveBeenCalled();
  expect(f.observers.size).toBe(1);
  f.publish();
  f.publish(reply(2));
  expect(f.notify).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2000);
  const final=reply(4);
  f.publish(final);
  expect(f.summary()).toMatchObject({state:'idle',latestTurn:final});
  expect(f.notify).toHaveBeenCalledWith(expect.objectContaining({sessionId:f.id,ordinal:4}));
  expect(f.observers.size).toBe(0);
  await vi.advanceTimersByTimeAsync(7000);
  expect(f.notify).toHaveBeenCalledTimes(1);
});

it('does not settle a rejected desktop task from a late transcript',async()=>{
  const f=await setup();
  await f.finish(false);
  expect(f.observers.size).toBe(0);
  f.history.mockClear();
  f.publish(reply(4));
  await vi.advanceTimersByTimeAsync(6100);
  expect(f.notify).not.toHaveBeenCalled();
  expect(f.history).not.toHaveBeenCalled();
  expect(f.summary()?.state).toBe('failed');
});

it.each([true,false])('bounds retries when the initial history read fails (final reply available: %s)',async available=>{
  const f=await setup();
  f.history.mockImplementationOnce(()=>{throw Error('Index busy');});
  await f.finish();
  f.setTurn(available?reply(4):undefined);
  await vi.advanceTimersByTimeAsync(6100);
  expect(f.summary()?.state).toBe('idle');
  expect(f.summary()?.latestTurn?.ordinal).toBe(available?4:undefined);
  expect(f.notify).toHaveBeenCalledTimes(available?1:0);
  expect(f.observers.size).toBe(0);
  f.history.mockClear();
  await vi.advanceTimersByTimeAsync(60000);
  expect(f.history).not.toHaveBeenCalled();
});

it.each(['send','archive','close'] as const)('cancels the pending desktop history retry on %s',async action=>{
  const f=await setup();
  f.setTurn();
  await f.finish();
  expect(f.observers.size).toBe(1);
  if(action==='archive')await f.service.archiveSession(f.id,{archived:true});
  else if(action==='close')f.service.closeDeliveries();
  else await f.send();
  expect(f.observers.size).toBe(0);
  f.history.mockClear();
  f.setTurn(reply(4));
  await vi.advanceTimersByTimeAsync(6100);
  expect(f.notify).not.toHaveBeenCalled();
  expect(f.history).not.toHaveBeenCalled();
  if(action==='send'){
    expect(f.summary()?.state).toBe('running');
    f.setTurn(reply(6));
    await f.finish();
    expect(f.notify).toHaveBeenCalledOnce();
    expect(f.summary()?.latestTurn?.ordinal).toBe(6);
  }
});
