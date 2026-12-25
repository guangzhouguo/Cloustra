import type {AgentUsage,CostSummary} from '../../shared/agent-task.js';
import type {DshLeadSummary} from '../../shared/dsh-lead.js';
import type {EconomicsReport} from '../../shared/code-economics.js';
export interface CostObservation {
 key:string;provider:'dsh'|'codex'|'deepseek';inputTokens:number|null;cachedInputTokens:number|null;
 outputTokens:number|null;estimatedUsd:number|null;unknown?:boolean;
}
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
/** Receipts are the ledger. No database migration and no second billing counter. */
export function summarizeCost(observations:CostObservation[],options:{chatgpt?:boolean;budget?:CostSummary['budget']}={}):CostSummary {
 const unique=new Map<string,CostObservation>();let conflict=false;
 for(const entry of observations){const old=unique.get(entry.key);if(old&&JSON.stringify(old)!==JSON.stringify(entry))conflict=true;else unique.set(entry.key,entry);}
 const result:CostSummary={totalKnownTokens:0,totalEstimatedUsd:null,unknown:!!options.chatgpt||conflict,budget:options.budget??{kind:'none',providerHardLimit:false},...(options.chatgpt?{chatgpt:{unknown:true as const}}:{})};
 let pricedTotal=0,allPriced=unique.size>0;
 for(const provider of ['dsh','codex','deepseek'] as const){
  const entries=[...unique.values()].filter(e=>e.provider===provider);if(!entries.length)continue;
  const sum=(key:'inputTokens'|'cachedInputTokens'|'outputTokens')=>entries.every(e=>count(e[key])&&(key!=='cachedInputTokens'||count(e.inputTokens)&&e[key]!<=e.inputTokens))?entries.reduce((n,e)=>n+e[key]!,0):null;
  const known=entries.reduce((n,e)=>n+(count(e.inputTokens)?e.inputTokens:0)+(count(e.outputTokens)?e.outputTokens:0),0);
  const priced=entries.every(e=>typeof e.estimatedUsd==='number'&&Number.isFinite(e.estimatedUsd)&&e.estimatedUsd>=0);
  const usage:AgentUsage={requests:entries.length,inputTokens:sum('inputTokens'),cachedInputTokens:sum('cachedInputTokens'),outputTokens:sum('outputTokens'),totalKnownTokens:known,estimatedUsd:priced?entries.reduce((n,e)=>n+e.estimatedUsd!,0):null,unknown:conflict||!priced||entries.some(e=>e.unknown||!count(e.inputTokens)||!count(e.outputTokens))};
  result[provider]=usage;result.totalKnownTokens+=known;result.unknown ||=usage.unknown;allPriced&&=priced;pricedTotal+=usage.estimatedUsd??0;
 }
 if(allPriced&&!options.chatgpt&&!conflict)result.totalEstimatedUsd=pricedTotal;
 return result;
}
export function dshCost(id:string,lead?:DshLeadSummary):CostObservation[]{
 return lead?.rounds.flatMap((round):CostObservation[]=>round.usage.length?round.usage.map((u,index)=>{
  // DSH reports uncached input separately. Normalize once into inclusive input.
  const input=count(u.cacheReadTokens)&&count(u.cacheWriteTokens)?u.inputTokens+u.cacheReadTokens+u.cacheWriteTokens:null;
  return {key:`${id}:dsh:${round.id}:${index}`,provider:'dsh' as const,inputTokens:input,cachedInputTokens:u.cacheReadTokens,outputTokens:u.outputTokens,estimatedUsd:null,unknown:round.incompleteUsage||round.state!=='received'};
 }):[{key:`${id}:dsh:${round.id}`,provider:'dsh' as const,inputTokens:null,cachedInputTokens:null,outputTokens:null,estimatedUsd:null,unknown:true}])??[];
}
export function codeCost(id:string,report?:EconomicsReport):CostObservation[]{
 return report?.calls.filter(c=>c.state!=='denied').map(c=>({key:id+':'+c.key,provider:c.provider,inputTokens:c.inputTokens,cachedInputTokens:c.cachedInputTokens,outputTokens:c.outputTokens,estimatedUsd:c.costUsd,unknown:c.state!=='observed'}))??[];
}
