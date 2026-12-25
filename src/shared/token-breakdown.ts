/** Cached input is a subset of input. These are observations, not a bill. */
export interface TokenBreakdown {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  uncachedInputTokens: number | null;
  outputTokens: number | null;
}
const keys = ['inputTokens','cachedInputTokens','uncachedInputTokens','outputTokens'] as const;
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
export function tokenBreakdown(usage?: {inputTokens:number|null;cachedInputTokens:number|null;outputTokens:number|null}|null):TokenBreakdown {
  const input = count(usage?.inputTokens) ? usage.inputTokens : null;
  const output = count(usage?.outputTokens) ? usage.outputTokens : null;
  const cached = input !== null && count(usage?.cachedInputTokens) && usage.cachedInputTokens <= input ? usage.cachedInputTokens : null;
  return {inputTokens:input,cachedInputTokens:cached,uncachedInputTokens:input!==null&&cached!==null?input-cached:null,outputTokens:output};
}
/** A missing component cannot silently turn into zero in the task total. */
export function sumTokenBreakdowns(parts:(TokenBreakdown|null|undefined)[]):TokenBreakdown {
  return Object.fromEntries(keys.map(key=>{
    const values=parts.map(p=>p?.[key]);
    const sum=values.every(count)?values.reduce((a,b)=>a+b,0):null;
    return [key,sum!==null&&Number.isSafeInteger(sum)?sum:null];
  })) as unknown as TokenBreakdown;
}
