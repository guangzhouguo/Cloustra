import {afterEach,expect,it} from 'vitest';
import {randomUUID} from 'node:crypto';
import {readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {p13Fixture} from './helpers/p13-code.js';
import {buildContractPlan} from '../src/server/orchestration/contract-plan.js';
import {codeHash} from '../src/server/orchestration/code-contract.js';
import {minimalMainInput} from '../src/server/orchestration/economics-context.js';
import {economicsPolicySchema} from '../src/server/orchestration/economics-policy.js';
import {CodeProductService,type CodeProfile} from '../src/server/orchestration/code-product.js';
import type {EconomicsPolicy} from '../src/shared/code-economics.js';
const policy:EconomicsPolicy={version:1,tokenLimit:500,maxRequests:3,elapsedMsLimit:60000,reserveTokens:{codex:200,deepseek:40},contextMode:'minimal',planningMode:'contract-v1'};
const fixtures:ReturnType<typeof p13Fixture>[]=[];
function setup(){const f=p13Fixture();fixtures.push(f);return f;}
afterEach(()=>{for(const f of fixtures.splice(0)){f.store.close();rmSync(f.directory,{recursive:true,force:true});}});

it('reuses a frozen split without claiming semantic independence or collaboration benefit',()=>{
 const f=setup(),before=JSON.stringify(f.contract),p=buildContractPlan(f.contract,policy,'deepseek-code');
 expect(p).toMatchObject({contractHash:codeHash(f.contract),modelCalls:0,decision:'main-review',template:'single-worker-v1',budget:{estimatedRequests:3,estimatedReservedTokens:440,fits:true}});
 expect(p.comparison).toEqual({directRequests:1,additionalRequests:2,workersWithoutSeparateTests:[],workerOnlyFiles:['worker.mjs']});
 expect(p.reasons).toContain('SEMANTIC_DEPENDENCIES_REQUIRE_MAIN_REVIEW');
 expect(p.slots.map(s=>s.writeFiles)).toEqual([['main.mjs'],['worker.mjs']]);
 expect(buildContractPlan(f.contract,policy,'codex').budget).toMatchObject({estimatedReservedTokens:600,fits:false});
 expect(buildContractPlan(f.contract,{...policy,maxRequests:2},'deepseek-code').budget.fits).toBe(false);
 expect(JSON.stringify(f.contract)).toBe(before);
});

it('uses direct only for an empty Worker registry and leaves multiple slots for main review',()=>{
 const c=setup().contract;
 expect(buildContractPlan({...c,workers:{}},policy,'codex')).toMatchObject({decision:'direct',template:'direct-v1',budget:{estimatedRequests:1,estimatedReservedTokens:200,fits:true}});
 expect(buildContractPlan({...c,workers:{...c.workers,second:{...c.workers.fix,writeFiles:['other.mjs']}}},policy,'deepseek-code')).toMatchObject({decision:'main-review',template:'main-review-v1'});
 expect(economicsPolicySchema.safeParse({...policy,contextMode:'full'}).success).toBe(false);
 expect(economicsPolicySchema.safeParse({...policy,planningMode:'automatic'}).success).toBe(false);
});

it('compacts only settled prose, preserving revisions, exact evidence identities and all unfinished feedback',()=>{
 const f=setup(),snap=structuredClone(f.store.snapshot(f.run.id));
 const source={...snap.tasks[0],instruction:'original detailed instruction '.repeat(400),acceptance:'independent acceptance rules '.repeat(200),feedback:'previous failure must stay auditable'};
 snap.tasks=['accepted','cancelled','submitted','running','queued'].map((status,i)=>({...source,id:'task'+i,status:status as typeof source.status,resultId:'artifact'+i,revision:2,attempt:2}));
 const original=JSON.stringify(snap),command={...f.main,input:'fixed safety instructions\nDurable state JSON:\n'+original};
 const reduced=minimalMainInput(command,snap,policy),old=minimalMainInput(command,snap);
 const state=JSON.parse(reduced.split('Durable state JSON:\n')[1]);
 expect(reduced.length).toBeLessThan(old.length);
 expect(state.contractPlan).toBeUndefined(); // A durable strategy is already selected.
 expect(state.run.strategy).toEqual(snap.run.strategy);
 for(const [i,t] of snap.tasks.entries()){
  if(i<2){expect(state.tasks[i]).toMatchObject({id:t.id,resultId:t.resultId,revision:2,attempt:2,recordHash:codeHash(t)});expect(state.tasks[i]).not.toHaveProperty('instruction');}
  else expect(state.tasks[i]).toEqual(t);
 }
 expect(JSON.stringify(snap)).toBe(original);
 expect(minimalMainInput({...command,role:'worker'},snap,policy)).toBe(command.input);
 delete snap.run.strategy;
 expect(JSON.parse(minimalMainInput(command,snap,policy).split('Durable state JSON:\n')[1]).contractPlan.contractHash).toBe(codeHash(f.contract));
});

it('persists preview/identity, rejects changed intent replay, survives reopen and submits the opt-in context without extra calls',async()=>{
 const f=setup(),{version:_v,workspaceRoot:_w,...contract}=f.contract;
 const profile:CodeProfile={...contract,id:'known',label:'Known contract',workerProvider:'codex'};
 let calls=0,submitted='';
 const options={dataDir:join(f.directory,'product'),codexBin:process.execPath,model:'test-model',profiles:[profile],sessionOptions:()=>({adapterFactory:()=>()=>({start:async()=>{},createThread:async()=> 'unit-thread',resumeThread:async()=>{},interrupt:async()=>{},close:async()=>{},reconcile:async()=>({kind:'ambiguous' as const}),runTurn:async(r:any,ack:any)=>{calls++;submitted=r.input;await ack('unit-turn');return {threadId:r.threadId,turnId:'unit-turn',status:'failed' as const,text:null};}})})};
 let service=new CodeProductService(options);
 try{
  const input={requestId:randomUUID(),profileId:profile.id,objective:'Use the enrolled scope',economics:policy};
  const preview=service.preview(input);expect(service.preview(input)).toEqual(preview);expect(preview.planning?.contractHash).toBe(preview.contractHash);expect(calls).toBe(0);
  expect(()=>service.preview({...input,economics:{...policy,planningMode:undefined}})).toThrow('REQUEST_CONFLICT');
  const old=service.preview({...input,requestId:randomUUID(),economics:{...policy,planningMode:undefined}});expect(old.planning).toBeUndefined();
  const job=service.create({requestId:randomUUID(),previewId:preview.id,contractHash:preview.contractHash});expect(calls).toBe(0);
  await service.close();service=new CodeProductService({...options,profiles:[]});
  expect(service.detail(job.id).preview).toEqual(preview);
  expect(JSON.parse(readFileSync(join(options.dataDir,'sessions',job.id,'code-session.json'),'utf8')).economics.planningMode).toBe('contract-v1');
  await service.action(job.id,{requestId:randomUUID(),action:'execute'});
  await expect.poll(()=>service.detail(job.id).active).toBe(false);
  expect(calls).toBe(1);expect(submitted).toContain('"contextVersion":2');expect(submitted).toContain('"template":"single-worker-v1"');
  expect(service.detail(job.id).economics?.calls).toHaveLength(1);
 }finally{await service.close();}
});
