import { afterEach, expect, it } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { p13Fixture } from './helpers/p13-code.js';
import { CodeSession, createCodeSession } from '../src/server/orchestration/code-session.js';
const fixtures:ReturnType<typeof p13Fixture>[]=[];
afterEach(()=>{for(const f of fixtures.splice(0)){f.store.close();rmSync(f.directory,{recursive:true,force:true});}});
const setup=()=>{const f=p13Fixture();fixtures.push(f);return f;};
it('creates a reusable host-configured code session independently of benchmark fixture names',async()=>{
 const f=setup(),dataDir=join(f.directory,'session'),contract={...f.contract,workspaceRoot:join(f.directory,'session-code')};
 const identity=createCodeSession({dataDir,codexBin:process.execPath,contract,objective:'Implement this declared task',model:'test-model'});
 expect(identity.kind).toBe('butler-controlled-code-v1');const session=new CodeSession({dataDir,codexBin:process.execPath});
 try{expect(session.snapshot().run.codeContract).toEqual(contract);expect(session.snapshot().run.executionContract?.requiredMode).toBe('autonomous');expect(()=>new CodeSession({dataDir,codexBin:process.execPath})).toThrow();}
 finally{await session.close();}
 const reopened=new CodeSession({dataDir,codexBin:process.execPath});try{expect(reopened.snapshot().run.id).toBe(identity.runId);}finally{await reopened.close();}
 expect(()=>createCodeSession({dataDir,codexBin:process.execPath,contract,objective:'Overwrite',model:'test-model'})).toThrow();
});
it('rejects invalid creation input before creating directories or code worktrees',()=>{
 const f=setup(),dataDir=join(f.directory,'invalid'),contract={...f.contract,workspaceRoot:join(f.directory,'invalid-code')};
 expect(()=>createCodeSession({dataDir,codexBin:process.execPath,contract,objective:' ',model:'test-model'})).toThrow();expect(existsSync(dataDir)).toBe(false);expect(existsSync(contract.workspaceRoot)).toBe(false);
});
it('refuses a different execution binary on reopening',()=>{
 const f=setup(),dataDir=join(f.directory,'session'),contract={...f.contract,workspaceRoot:join(f.directory,'session-code')};
 createCodeSession({dataDir,codexBin:process.execPath,contract,objective:'Code task',model:'test-model'});
 expect(()=>new CodeSession({dataDir,codexBin:'/bin/echo'})).toThrow(expect.objectContaining({code:'CODE_SESSION_IDENTITY_MISMATCH'}));
});
it('persists a separate code Gateway contract and cancels an idle session without any file effects',async()=>{
 const f=setup(),dataDir=join(f.directory,'gateway-session'),contract={...f.contract,workspaceRoot:join(f.directory,'gateway-code')};
 const identity=createCodeSession({dataDir,codexBin:process.execPath,contract,objective:'Implement declared slot',model:'test-model',gateway:{workerModel:'deepseek-flash',credentialSource:{kind:'butler'}}});
 const session=new CodeSession({dataDir,codexBin:process.execPath});try{expect(identity.gateway?.contract.workerProvider).toBe('deepseek-code');expect(session.snapshot().run.gatewayContract).toEqual(identity.gateway?.contract);await session.cancel('Stop before execution');expect(session.snapshot().run.status).toBe('cancelled');expect(session.snapshot().commands).toEqual([]);expect(session.receipts()).toEqual([]);}finally{await session.close();}
});


it('keeps a cleanup failure recoverable in the same session without replaying the task',async()=>{
 const f=setup(),dataDir=join(f.directory,'recovery-session'),contract={...f.contract,workspaceRoot:join(f.directory,'recovery-code')};
 createCodeSession({dataDir,codexBin:process.execPath,contract,objective:'Recover owned cleanup',model:'test-model'});
 let failCleanup=true,sends=0;
 const session=new CodeSession({dataDir,codexBin:process.execPath,adapterFactory:()=>()=>({
  async start(){},async createThread(){return 'cleanup-thread';},async resumeThread(){},
  async runTurn(request,ack){sends++;await ack('cleanup-turn');return {threadId:request.threadId,turnId:'cleanup-turn',status:'failed',text:''};},
  async reconcile(){return {kind:'not_found'};},async interrupt(){},async close(){if(failCleanup)throw Object.assign(Error('cleanup'),{code:'CODEX_PROCESS_CLEANUP_FAILED'});}
 })});
 try{
  await expect(session.drain()).rejects.toMatchObject({code:'CODEX_PROCESS_CLEANUP_FAILED'});
  await expect(session.drain()).rejects.toMatchObject({code:'CODE_RECOVERY_REQUIRED'});
  failCleanup=false;await session.drain(true);expect(sends).toBe(1);
  expect(session.snapshot().commands).toHaveLength(1);
 }finally{failCleanup=false;await session.close();}
});
