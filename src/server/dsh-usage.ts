import type {DshLeadUsage} from '../shared/dsh-lead.js';

export function dshUsage(value:unknown):DshLeadUsage|null {
  if(!value||typeof value!=='object')return null;
  const v=value as Record<string,unknown>,count=(x:unknown)=>Number.isSafeInteger(x)&&Number(x)>=0;
  if(!count(v.inputTokens)||!count(v.outputTokens))return null;
  for(const key of ['cacheReadTokens','cacheWriteTokens','totalTokens'])if(v[key]!==undefined&&!count(v[key]))return null;
  // DSH inputTokens EXCLUDES both cache classes; reasoning is already in output.
  const total=v.totalTokens??null;
  if(total!==null&&Number(total)<Number(v.inputTokens)+Number(v.outputTokens)+Number(v.cacheReadTokens??0)+Number(v.cacheWriteTokens??0))return null;
  return {inputTokens:Number(v.inputTokens),cacheReadTokens:v.cacheReadTokens===undefined?null:Number(v.cacheReadTokens),cacheWriteTokens:v.cacheWriteTokens===undefined?null:Number(v.cacheWriteTokens),outputTokens:Number(v.outputTokens),totalTokens:total===null?null:Number(total)};
}
