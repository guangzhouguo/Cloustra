import {expect,it} from 'vitest';
import {executionObservations,parallelEvidence,pairedOrders,exactTextDelivery} from '../scripts/benchmark-ds-execution.js';
import type {AgentTask} from '../src/shared/agent-task.js';
import type {CodeProductDetail} from '../src/shared/code-product.js';

const task=(status='submitted')=>({status,cost:{unknown:true,totalEstimatedUsd:null}} as AgentTask);
const detail=(changes:Partial<CodeProductDetail>={})=>({final:{verified:true,treeHash:'final-tree'},stages:[{key:'test:main:final',state:'completed',treeHash:'final-tree',passed:true}],commands:[],tasks:[],...changes} as CodeProductDetail);
it('separates final-tree quality from old failed tests, worker resubmissions and infrastructure retries',()=>{
 const d=detail({stages:[{key:'test:main:old',state:'completed',treeHash:'old-tree',passed:false},{key:'test:main:final',state:'completed',treeHash:'final-tree',passed:true}],
  commands:[{id:'a',role:'main',attempt:2,retryOf:'old-command'},{id:'b',role:'worker',attempt:2,retryOf:null}] as any,tasks:[{attempt:2}] as any,reviews:[{decision:'reject'}] as any});
 expect(executionObservations(task(),d)).toMatchObject({deliveryPassed:true,workerResubmissions:1,workerRejections:1,infrastructureRetries:1,failedTestReceipts:1,humanRework:null,internalModelRewrites:null,cost:{totalEstimatedUsd:null}});
});
it('does not accept empty, stale, pending or failing final test evidence, or a blocked DS review',()=>{
 for(const stages of [[],[{key:'test:main:old',state:'completed',treeHash:'old-tree',passed:true}],[{key:'test:main:final',state:'pending',treeHash:'final-tree',passed:true}],[{key:'test:main:final',state:'completed',treeHash:'final-tree',passed:false}]] as CodeProductDetail['stages'][])
  expect(executionObservations(task(),detail({stages})).deliveryPassed).toBe(false);
 expect(executionObservations(task('failed'),detail())).toMatchObject({finalTestsPassed:true,deliveryPassed:false});
});
it('keeps missing execution evidence unknown and counts only dispatched controlled repairs',()=>{
 expect(executionObservations(null,null)).toMatchObject({deliveryPassed:false,workerResubmissions:null,workerRejections:null,infrastructureRetries:null,cost:null});
 expect(executionObservations(task(),detail({repairRounds:[{requestState:'not-dispatched'},{requestState:'unknown'},{requestState:'received'}] as any}))).toMatchObject({controlledRepairRequests:2});
});

it('counterbalances repeated pairs and scores held-out text answers against the complete JSON object',()=>{
 expect(pairedOrders(['a','b'],2).map(r=>r.arms.join('/'))).toEqual(['direct/ds','ds/direct','ds/direct','direct/ds']);
 const answer=(result:string)=>({...task(),result});
 expect(exactTextDelivery(answer('{"total":167}'),{total:167})).toBe(true);
 for(const result of ['{"total":142}','{"total":167,"extra":true}','{"total":167} done'])expect(exactTextDelivery(answer(result),{total:167})).toBe(false);
});

it('requires two complete worker intervals for a measured two-worker overlap',()=>{
 const commands=[{id:'main',role:'main'},{id:'w1',role:'worker'},{id:'w2',role:'worker'}] as CodeProductDetail['commands'];
 const measured=(end:number|null)=>detail({commands,measurements:{commands:[
  {commandId:'main',submittedAt:0,recordedFinishedAt:80},{commandId:'w1',submittedAt:10,recordedFinishedAt:60},
  {commandId:'w2',submittedAt:30,recordedFinishedAt:end}]}});
 expect(parallelEvidence(measured(70)).workerOverlapMs).toBe(30);
 expect(parallelEvidence(measured(null)).workerOverlapMs).toBeNull();
 expect(pairedOrders(['ledger'],2,'parallel').map(r=>r.arms)).toEqual([['direct','parallel'],['parallel','direct']]);
});
