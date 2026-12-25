import {afterEach,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {OrchestrationService} from '../src/server/orchestration/service.js';
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{vi.restoreAllMocks();for(const fn of cleanup.splice(0).reverse())await fn();});
function fixture(){
  const dir=mkdtempSync(join(tmpdir(),'smart-start-'));let starts=0;
  const adapterFactory=()=>({start:async()=>{starts++;throw Error('TEST_BEFORE_SUBMISSION');},createThread:async()=>'',resumeThread:async()=>{},reconcile:async()=>({kind:'not_found' as const}),interrupt:async()=>{},close:async()=>{},runTurn:async()=>{throw Error('MODEL_FORBIDDEN');}});
  const options={dataDir:dir,adapterFactory,smart:{model:'fixture',credential:async()=> 'test-key'}};
  let host=new OrchestrationService(options);
  cleanup.push(async()=>{await host.close();rmSync(dir,{recursive:true,force:true});});
  return {get host(){return host;},get smart(){return host.smart!;},get starts(){return starts;},async reopen(){await host.close();host=new OrchestrationService(options);}};
}
const create=(f:ReturnType<typeof fixture>)=>f.smart.create({requestId:randomUUID(),objective:'核对提供的文字。',mode:'codex',executionMode:'direct'});
const start=()=>({requestId:randomUUID(),action:'start' as const});
it('persists parent binding before a busy rejection, then starts that exact run once',async()=>{
  const f=fixture(),task=create(f),op=start();
  vi.spyOn(f.host,'resume').mockImplementationOnce(()=>{throw Object.assign(Error('busy'),{code:'SERVICE_BUSY'});});
  expect(()=>f.smart.action(task.id,op)).toThrow('busy');
  const bound=f.smart.detail(task.id);expect(bound.startState).toMatchObject({phase:'rejected',errorCode:'SERVICE_BUSY',runId:bound.codexRunId});
  expect(bound.codexRunId).toBeTruthy();expect(f.starts).toBe(0);expect(f.host.list()).toHaveLength(1);
  await f.reopen();f.smart.action(task.id,op);await f.host.waitForIdle();f.smart.action(task.id,op);
  expect(f.smart.detail(task.id).codexRunId).toBe(bound.codexRunId);expect(f.starts).toBe(1);expect(f.host.list()).toHaveLength(1);
  expect(f.host.detail(bound.codexRunId!).commands).toHaveLength(1);
});
it('recovers a committed host creation by exact owner after the parent bind was not saved',async()=>{
  const f=fixture(),task=create(f),original=f.host.createOwned.bind(f.host);
  vi.spyOn(f.host,'createOwned').mockImplementationOnce((...args)=>{original(...args);throw Error('CREATE_ACK_LOST');});
  expect(()=>f.smart.action(task.id,start())).toThrow('CREATE_ACK_LOST');
  expect(f.smart.detail(task.id)).toMatchObject({codexRunId:null,startState:{phase:'prepared'}});expect(f.host.list()).toHaveLength(1);
  const runId=f.host.list()[0].id;await f.reopen();
  f.smart.action(task.id,{requestId:randomUUID(),action:'reconcile'});
  expect(f.smart.detail(task.id).codexRunId).toBe(runId);expect(f.starts).toBe(0);
  f.smart.action(task.id,start());await f.host.waitForIdle();expect(f.starts).toBe(1);expect(f.host.list()).toHaveLength(1);
});
it('distinguishes a bound run with no start receipt from a submitted run whose acknowledgement was lost',async()=>{
  for(const committed of [false,true]){
    const f=fixture(),task=create(f),op=start(),resume=f.host.resume.bind(f.host);
    vi.spyOn(f.host,'resume').mockImplementationOnce((...args)=>{if(committed)resume(...args);throw Error('START_ACK_LOST');});
    expect(()=>f.smart.action(task.id,op)).toThrow('START_ACK_LOST');await f.host.waitForIdle();
    expect(f.smart.detail(task.id).startState?.phase).toBe('unknown');
    expect(()=>f.smart.action(task.id,op)).toThrow('SMART_START_REQUIRES_RECONCILIATION');
    const before=f.starts;await f.reopen();f.smart.action(task.id,{requestId:randomUUID(),action:'reconcile'});
    expect(f.starts).toBe(before);expect(f.smart.detail(task.id).startState?.phase).toBe(committed?'submitted':'bound');
    f.smart.action(task.id,op);await f.host.waitForIdle();f.smart.action(task.id,op);
    expect(f.starts).toBe(1);expect(f.host.list()).toHaveLength(1);
  }
});
