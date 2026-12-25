import {describe,expect,it} from 'vitest';
import {compareEconomics} from '../src/shared/economics-comparison';
import type {CodeProductDetail} from '../src/shared/code-product';
import type {EconomicsReport} from '../src/shared/code-economics';

function economics(direct:boolean):EconomicsReport{
 const tokens=direct?1000:1500,cost=direct?0.01:0.02;
 return {version:1,policy:{version:1,tokenLimit:100000,maxRequests:8,elapsedMsLimit:60000,reserveTokens:{codex:20000,deepseek:10000},contextMode:'minimal',rates:[{provider:'codex',model:'main-test',currency:'USD',inputPerMillion:1,cachedInputPerMillion:0.1,outputPerMillion:2,source:'frozen-test-price',asOf:'2026-10-23'}]},calls:[{key:direct?'direct-call':'team-call',commandId:direct?'direct-command':'team-command',role:'main',provider:'codex',model:'main-test',round:1,state:'observed',reservedTokens:20000,tokens,inputTokens:tokens-100,cachedInputTokens:0,outputTokens:100,responseCount:1,costUsd:cost,inputChars:100,fullInputChars:200,inputHash:'c'.repeat(64),startedAt:1000,finishedAt:2000,reason:null}],totals:{observedTokens:tokens,heldTokens:0,chargedTokens:tokens,admittedRequests:1,unknownRequests:0,deniedRequests:0,estimatedCostUsd:cost,pricedCalls:1,wallMs:direct?10000:5000,modelElapsedSumMs:1000,inputChars:100,fullInputChars:200},quality:{version:1,score:100,coverage:100,passed:2,failed:0,unknown:0,accepted:true,checks:[{id:'host-final',source:'host',status:'pass'},{id:'operator',source:'operator',status:'pass'}]},routing:{mode:'observe',recommended:'direct',actual:direct?'direct':'delegated',reasons:['No established benefit evidence'],policyVersion:1},events:[]};
}
function task(direct:boolean):CodeProductDetail{
 const id=direct?'direct-task':'team-task',testFiles=['tests/regression.test.mjs','tests/compat.test.mjs'];
 const main={goal:'Fix the same cross-file bug',writeFiles:direct?['src/a.mjs','src/b.mjs']:['src/a.mjs'],testFiles:[...testFiles],requiredOutputFields:['implementation','verification']};
 return {id,preview:{id:`preview-${id}`,profileId:direct?'single':'team',label:'Same bug',objective:'Preserve both path normalization and link behavior',contractHash:'a'.repeat(64),contract:{baseline:'b'.repeat(40),readFiles:['src/a.mjs','src/b.mjs',...testFiles],testFiles:[...testFiles],main,workers:direct?{}:{fix:{goal:'Fix module b',writeFiles:['src/b.mjs'],testFiles:['tests/regression.test.mjs'],requiredOutputFields:['implementation']}}},workerProvider:direct?'codex':'deepseek-code',model:'main-test',workerModel:direct?null:'deepseek-flash',limits:{maxAttempts:2,maxMainTurns:8,maxSubmissions:16,maxParallelWorkers:2}},status:'completed',active:false,initializationError:null,lastError:null,commands:[],tasks:[],diffs:[],stages:[],final:{verified:true,treeHash:'d'.repeat(64),digest:'e'.repeat(64),ownFiles:main.writeFiles,integrated:direct?[]:['fix']},report:'Accepted result',ownContribution:'Main implemented and tested',acceptance:{revision:1,decision:'accept',reason:'Checked result',digest:'e'.repeat(64)},acceptanceHistory:[],pendingOperations:[],measurements:null,economics:economics(direct)};
}

describe('same-task economics comparison guards',()=>{
 it('compares accepted direct and team results with the same scope union independent of slot assignment or ordering',()=>{
  const current=task(false),baseline=task(true);baseline.preview.contract.main.writeFiles.reverse();baseline.preview.contract.main.testFiles.reverse();baseline.preview.contract.testFiles.reverse();baseline.preview.contract.main.requiredOutputFields.reverse();
  expect(compareEconomics(current,baseline)).toEqual({comparable:true,reasons:[],tokensRatio:1.5,wallRatio:0.5,costRatio:2});
 });
 it('rejects a different final main test set despite matching top-level tests, objective and baseline',()=>{
  const current=task(false),baseline=task(true);current.preview.contract.main.testFiles=['tests/regression.test.mjs'];
  const result=compareEconomics(current,baseline);expect(result.comparable).toBe(false);expect(result.reasons).toContain('最终测试或授权实现范围不一致');expect(result.tokensRatio).toBeNull();expect(result.wallRatio).toBeNull();expect(result.costRatio).toBeNull();
 });
 it('rejects a different writable scope union even if model roles and top-level test files match',()=>{
  const current=task(false),baseline=task(true);current.preview.contract.workers.fix.writeFiles.push('src/extra.mjs');
  expect(compareEconomics(current,baseline)).toMatchObject({comparable:false,tokensRatio:null,wallRatio:null,costRatio:null});
 });
 it.each(['reserved','unknown','missing-tokens'] as const)('does not compute token ratio from partial usage: %s',kind=>{
  const current=task(false),baseline=task(true),report=current.economics!;const call=report.calls[0];call.state=kind==='missing-tokens'?'observed':kind;call.tokens=null;call.costUsd=null;report.totals.estimatedCostUsd=null;report.totals.pricedCalls=0;
  // Keep the summary unknown count at zero to prove request records are checked independently.
  const result=compareEconomics(current,baseline);expect(result.comparable).toBe(true);expect(result.tokensRatio).toBeNull();expect(result.costRatio).toBeNull();expect(result.wallRatio).toBe(0.5);
 });
 it('does not compare prices from different frozen rate arrays while preserving comparable tokens and time',()=>{
  const current=task(false),baseline=task(true);current.economics!.policy.rates![0].inputPerMillion=3;
  expect(compareEconomics(current,baseline)).toEqual({comparable:true,reasons:[],tokensRatio:1.5,wallRatio:0.5,costRatio:null});
 });
});

it('does not label different contract-planning policies as a matched pair',()=>{const a=task(false),b=task(true);a.economics!.policy.planningMode='contract-v1';expect(compareEconomics(a,b)).toMatchObject({comparable:false,tokensRatio:null,reasons:['合同规划策略不同']});});
