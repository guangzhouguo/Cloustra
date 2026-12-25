import type {EconomicsLedger} from './economics-ledger.js';
import type {RunSnapshot} from './types.js';
import type {CodeReviewRecord} from '../../shared/code-assessment.js';
import type {EconomicsReport} from '../../shared/code-economics.js';
import {evaluateQuality} from './economics/quality.mjs';
import {observeRoute} from './economics/routing.mjs';
export function economicsReport(ledger:EconomicsLedger,snapshot:RunSnapshot,reviews:CodeReviewRecord[],finalVerified:boolean,acceptance:{decision:string}|null,now=Date.now()):EconomicsReport {
 const calls=ledger.calls(),active=calls.filter(c=>c.state!=='denied');
 const checks:EconomicsReport['quality']['checks']=[{id:'final-tree-tests',source:'host',status:finalVerified?'pass':snapshot.run.status==='completed'?'fail':'unknown'},
 {id:'operator-acceptance',source:'operator',status:acceptance?.decision==='accept'?'pass':acceptance?'fail':'unknown'}];
 for(const task of snapshot.tasks.filter(t=>t.status!=='cancelled'))for(const criterion of snapshot.run.codeContract?.assessmentPolicy?.criteria.filter(c=>c.required)??[]){
  const review=reviews.filter(r=>r.taskId===task.id&&r.resultId===task.resultId&&r.attempt===task.attempt).at(-1);
  checks.push({id:`${task.taskKey}/${criterion.id}`,source:'main-model',status:review?.assessment.ratings.find(r=>r.criterionId===criterion.id)?.status??'unknown'});
 }
 const starts=active.map(c=>c.startedAt),terminalEvent=snapshot.events.find(e=>e.type==='run.completed'||e.type==='run.cancelled');
 const terminalAt=terminalEvent?Math.max(terminalEvent.createdAt,...snapshot.events.filter(e=>e.type==='command.finished').map(e=>e.createdAt),...active.map(c=>c.finishedAt??0)):null;
 const observedTokens=active.reduce((s,c)=>s+(c.tokens??0),0),heldTokens=active.filter(c=>c.state!=='observed').reduce((s,c)=>s+Math.max(c.reservedTokens-(c.tokens??0),0),0);
 const costKnown=active.length>0&&active.every(c=>c.state==='observed'&&c.costUsd!==null);
 return {version:1,policy:ledger.policy,calls,totals:{observedTokens,heldTokens,chargedTokens:observedTokens+heldTokens,admittedRequests:active.length,unknownRequests:active.filter(c=>c.state!=='observed').length,deniedRequests:calls.length-active.length,
 estimatedCostUsd:costKnown?active.reduce((s,c)=>s+c.costUsd!,0):null,pricedCalls:active.filter(c=>c.costUsd!==null).length,
 wallMs:starts.length?Math.max(0,(terminalAt??now)-Math.min(...starts)):null,
 modelElapsedSumMs:active.reduce((s,c)=>s+(c.finishedAt===null?0:Math.max(0,c.finishedAt-c.startedAt)),0),inputChars:active.reduce((s,c)=>s+c.inputChars,0),fullInputChars:active.reduce((s,c)=>s+c.fullInputChars,0)},
 quality:evaluateQuality(checks),routing:observeRoute({workerSlots:Object.keys(snapshot.run.codeContract?.workers??{}).length,actual:snapshot.run.strategy?.mode??null}),events:ledger.events()};
}
