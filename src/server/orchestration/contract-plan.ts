import type {ContractPlan} from '../../shared/contract-plan.js';
import type {EconomicsPolicy} from '../../shared/code-economics.js';
import {codeHash,integrationSlot,type CodeContract} from './code-contract.js';

/** Expand only enrolled slots. File separation cannot establish semantic independence.
 * No goal classification, model invocation, task creation or permission changes. */
export function buildContractPlan(contract:CodeContract,policy:EconomicsPolicy,provider:'codex'|'deepseek-code'):ContractPlan {
 const workers=Object.entries(contract.workers).sort(([a],[b])=>a.localeCompare(b,'en'));
 const count=workers.length,mainTurns=count?2:1;
 const estimatedRequests=mainTurns+count;
 const estimatedReservedTokens=mainTurns*policy.reserveTokens.codex+count*policy.reserveTokens[provider==='deepseek-code'?'deepseek':'codex'];
 const workersWithoutSeparateTests=workers.filter(([key,slot])=>{
  const shared=new Set(workers.filter(([other])=>other!==key).flatMap(([,other])=>other.testFiles));
  return !slot.testFiles.some(test=>!shared.has(test));
 }).map(([key])=>key);
 const main=contract.dispatchReviewVersion?integrationSlot(contract,[]):contract.main;
 const workerOnlyFiles=[...new Set(workers.flatMap(([,slot])=>slot.writeFiles).filter(file=>!main.writeFiles.includes(file)))];
 const fits=estimatedRequests<=policy.maxRequests&&estimatedReservedTokens<=policy.tokenLimit;
 const reasons=count?['DECLARED_SLOTS_ARE_CANDIDATES','SEMANTIC_DEPENDENCIES_REQUIRE_MAIN_REVIEW']:['NO_WORKER_SLOT'];
 if(count>1)reasons.push('PREFER_FEWEST_NECESSARY_WORKERS');
 if(!fits)reasons.push('DECLARED_TEMPLATE_EXCEEDS_ESTIMATE');
 return {version:1,mode:'advisory',contractHash:codeHash(contract),modelCalls:0,
  template:count===0?'direct-v1':count===1?'single-worker-v1':'main-review-v1',decision:count?'main-review':'direct',reasons,
  slots:[{actor:'main',key:'main',writeFiles:[...main.writeFiles],testFiles:[...main.testFiles]},...workers.map(([key,slot])=>({actor:'worker' as const,key,writeFiles:[...slot.writeFiles],testFiles:[...slot.testFiles]}))],
  comparison:{directRequests:1,additionalRequests:estimatedRequests-1,workersWithoutSeparateTests,...(workerOnlyFiles.length?{workerOnlyFiles}:{})},
  budget:{estimatedRequests,estimatedReservedTokens,fits}};
}
