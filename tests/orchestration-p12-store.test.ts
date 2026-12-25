import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { OrchestrationStore, finalReportDigest } from '../src/server/orchestration/store.js';
import { mainInput } from '../src/server/orchestration/prompts.js';
import type { RunExecutionContract } from '../src/server/orchestration/types.js';
const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).reverse().forEach(f => f()));
const contract: RunExecutionContract = {version:2,experimentId:'experiment',trialId:'trial',requiredMode:'autonomous',model:'fixture-model',effort:'low',maxSubmissions:2};
function fixture() {
  const dir=mkdtempSync(join(tmpdir(),'p12-store-')),path=join(dir,'state.sqlite'); let now=1000;
  let store=new OrchestrationStore(path,{now:()=>now});cleanup.push(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  return {path,get store(){return store;},advance(){now+=20000;},reopen(){store.close();store=new OrchestrationStore(path,{now:()=>now});}};
}
it.each(['direct','delegated'] as const)('lets autonomous runs genuinely choose %s with no forced-mode prompt',mode=>{
  const f=fixture(),run=f.store.createRun({objective:'Task facts',coordinationPolicy:'peer-v1',executionContract:contract});
  const plain=f.store.createRun({objective:'Task facts',coordinationPolicy:'peer-v1'});
  const a=f.store.snapshot(run.id),b=f.store.snapshot(plain.id);
  // IDs differ but the decision instructions, task facts and limits do not.
  expect(mainInput(a).replaceAll(run.id,'RUN')).toBe(mainInput(b).replaceAll(plain.id,'RUN'));
  const lease=f.store.acquireLease(run.id,'owner',10000),c=f.store.schedule(lease,[],[{dedupeKey:'main',role:'main',input:mainInput(a)}])[0];
  f.store.claimCommand(lease,c.id);f.store.bindThread(lease,c.id,'thread');f.store.beginSubmission(lease,c.id);f.store.ackCommand(lease,c.id,'turn');
  const scope={runId:run.id,owner:lease.owner,epoch:lease.epoch,commandId:c.id};
  f.store.planRun(scope,{requestId:'plan',mode,reason:'task-specific decision',acceptance:'checked result',ownWork:'independent work'});
  expect(f.store.snapshot(run.id).run.strategy?.mode).toBe(mode);
  expect(()=>f.store.planRun(scope,{requestId:'change',mode:mode==='direct'?'delegated':'direct',reason:'change',acceptance:'result',ownWork:'work'})).toThrow();
  if(mode==='direct') {
    f.store.complete(scope,{requestId:'complete',report:'{}',ownContribution:'actual independent check',acceptedResultIds:[]});
    expect(finalReportDigest(f.store.snapshot(run.id))).toMatch(/^[a-f0-9]{64}$/);
  }
  f.reopen();expect(f.store.snapshot(run.id).run.executionContract).toEqual(contract);
  const raw=new DatabaseSync(f.path);try{expect(()=>raw.prepare("UPDATE runs SET body=json_set(body,'$.executionContract.requiredMode','direct') WHERE id=?").run(run.id)).toThrow(/immutable/);}finally{raw.close();}
});
it('preserves schema 11 contracts and every business row behind the migration lease fence',()=>{
  const f=fixture(),old={...contract,version:1 as const,requiredMode:'direct' as const};
  const run=f.store.createRun({objective:'old facts',coordinationPolicy:'peer-v1',executionContract:old});f.store.acquireLease(run.id,'old-controller',10000);f.store.close();
  const raw=new DatabaseSync(f.path);raw.exec('PRAGMA user_version=11');
  const tables=raw.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r=>String(r.name));
  const before=Object.fromEntries(tables.map(t=>[t,raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));raw.close();
  expect(()=>f.reopen()).toThrow(expect.objectContaining({code:'MIGRATION_LEASE_ACTIVE'}));f.advance();f.reopen();
  const check=new DatabaseSync(f.path);try{expect(check.prepare('PRAGMA user_version').get()?.user_version).toBe(17);for(const t of tables)expect(check.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()).toEqual(before[t]);}finally{check.close();}
  expect(f.store.snapshot(run.id).run.executionContract).toEqual(old);
});
it('rejects autonomous v1 contracts and all HTTP experiment controls',()=>{
  const f=fixture();
  for(const value of [{...contract,version:1},{...contract,version:3},{...contract,requiredMode:'auto'}])
    expect(()=>f.store.createRun({objective:'facts',coordinationPolicy:'peer-v1',executionContract:value as any})).toThrow();
  expect(()=>f.store.createUiRun({requestId:'inject',objective:'facts',parallelWorkers:2,executionContract:contract} as any)).toThrow();
  expect(f.store.listRunIds()).toHaveLength(0);
});
it.each(['direct','delegated'] as const)('keeps the v2 forced %s arm enforced by the store',mode=>{
  const f=fixture(),run=f.store.createRun({objective:'same facts',coordinationPolicy:'peer-v1',executionContract:{...contract,requiredMode:mode}});
  expect(mainInput(f.store.snapshot(run.id))).toContain(`MUST select mode=${mode}`);
  const lease=f.store.acquireLease(run.id,'owner',10000),c=f.store.schedule(lease,[],[{dedupeKey:'main',role:'main',input:mainInput(f.store.snapshot(run.id))}])[0];
  f.store.claimCommand(lease,c.id);f.store.bindThread(lease,c.id,'thread');f.store.beginSubmission(lease,c.id);f.store.ackCommand(lease,c.id,'turn');
  const scope={runId:run.id,owner:lease.owner,epoch:lease.epoch,commandId:c.id};
  expect(()=>f.store.planRun(scope,{requestId:'wrong',mode:mode==='direct'?'delegated':'direct',reason:'reason',acceptance:'result',ownWork:'work'})).toThrow(expect.objectContaining({code:'STRATEGY_CONSTRAINT'}));
  expect(f.store.snapshot(run.id).run.strategy).toBeUndefined();
});
