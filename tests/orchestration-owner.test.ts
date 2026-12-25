import {afterEach,expect,it,vi} from 'vitest';
import express from 'express';
import {orchestrationRoutes} from '../src/server/orchestration/routes.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {OrchestrationStore} from '../src/server/orchestration/store.js';

const cleanup:(()=>void)[]=[];afterEach(()=>cleanup.splice(0).reverse().forEach(f=>f()));
function fixture(){const dir=mkdtempSync(join(tmpdir(),'native-owner-')),path=join(dir,'ledger.sqlite');let store=new OrchestrationStore(path);cleanup.push(()=>{store.close();rmSync(dir,{recursive:true,force:true});});return {get store(){return store;},reopen(){store.close();store=new OrchestrationStore(path);}};}
it('commits a host owner with creation and recovers identity after parent binding or start ACK loss',()=>{
 const f=fixture(),id=randomUUID(),owner={kind:'text' as const,id,createRequestId:'smart-codex-'+id},input={requestId:owner.createRequestId,objective:'Provided text only',parallelWorkers:1};
 const created=f.store.createUiRun(input,true,owner);f.reopen();
 expect(f.store.findOwned(owner)).toBe(created.runId);expect(f.store.ownerForRun(created.runId)).toEqual(owner);
 expect(f.store.snapshot(created.runId).commands).toHaveLength(0);
 expect(f.store.createUiRun(input,true,owner)).toEqual({...created,replayed:true});
 const requestId=randomUUID();f.store.requestUiResume(created.runId,{requestId,mode:'continuous'});f.reopen();
 expect(f.store.hasResumeReceipt(created.runId,requestId)).toBe(true);
 expect(f.store.hasResumeReceipt(randomUUID(),requestId)).toBe(false);
 expect(f.store.snapshot(created.runId).commands).toHaveLength(0);
 expect(()=>f.store.createUiRun({...input,objective:'Changed'},true,owner)).toThrow('different input');
});
it('can project a legacy exact create identity without changing old payload hashes or replaying execution',()=>{
 const f=fixture(),id=randomUUID(),owner={kind:'text' as const,id,createRequestId:'smart-codex-'+id},input={requestId:owner.createRequestId,objective:'Legacy',parallelWorkers:1};
 const old=f.store.createUiRun(input,true);f.reopen();
 expect(f.store.findOwned(owner)).toBe(old.runId);
 expect(f.store.createUiRun(input,true,owner).replayed).toBe(true);
 expect(f.store.snapshot(old.runId).commands).toHaveLength(0);
 const unrelated=f.store.createUiRun({requestId:randomUUID(),objective:'Legacy',parallelWorkers:1});
 expect(f.store.ownerForRun(unrelated.runId)).toBeNull();
 expect(()=>f.store.createUiRun({...input,requestId:randomUUID()},true,owner)).toThrow('exact create key');
});

it('does not mistake step or reconciliation receipts for a submitted continuous start',()=>{
 const f=fixture();
 for(const mode of ['step','reconcile'] as const){
  const run=f.store.createUiRun({requestId:randomUUID(),objective:'Receipt identity',parallelWorkers:1},true),requestId=randomUUID();
  if(mode==='reconcile'){
   const lease=f.store.acquireLease(run.runId,'receipt-fixture',10000);
   const command=f.store.schedule(lease,[],[{dedupeKey:'main:1',role:'main',input:'Saved command only; no provider.'}])[0];f.store.claimCommand(lease,command.id);f.store.releaseLease(lease);
  }
  f.store.requestUiResume(run.runId,{requestId,mode});
  expect(f.store.hasResumeReceipt(run.runId,requestId)).toBe(false);
 }
 const upper=f.store.createUiRun({requestId:'SMART-CODEX-'+randomUUID().toUpperCase(),objective:'Not a legacy owner',parallelWorkers:1},true);
 expect(f.store.ownerForRun(upper.runId)).toBeNull();
});
it('rejects reserved host creation identities regardless of casing at the HTTP native route',async()=>{
 const create=vi.fn(),app=express();app.use((_req,res,next)=>{res.locals.accessMode='local';next();});app.use(orchestrationRoutes({create} as any));
 const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
 try{for(const prefix of ['smart-codex-','SMART-CODEX-','Smart-Codex-']){
  const response=await fetch('http://127.0.0.1:'+(server.address() as any).port+'/runs',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestId:prefix+randomUUID(),objective:'Reserved owner',parallelWorkers:1})});
  expect(response.status).toBe(400);
 }expect(create).not.toHaveBeenCalled();}finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
