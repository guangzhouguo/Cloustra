import {z} from 'zod';
import {publicPage} from './public-page.js';

// https://frankfurter.dev/v1/ — last working day's reference rate.
// The request is constant and contains no ticket, location or account data.
const endpoint='https://api.frankfurter.dev/v1/latest?base=JPY&symbols=CNY';
const schema=z.object({amount:z.literal(1),base:z.literal('JPY'),date:z.iso.date(),
  rates:z.object({CNY:z.number().positive().max(1)})});
export type YenRate={rate:number;asOf:string};
let cached:{value:YenRate;until:number}|undefined;

export async function yenRate(signal:AbortSignal):Promise<YenRate|undefined>{
  signal.throwIfAborted();
  const now=Date.now();
  if(cached&&cached.until>now)return cached.value;
  try{
    const raw=await publicPage(endpoint,AbortSignal.any([signal,AbortSignal.timeout(3500)]));
    const {date,rates}=schema.parse(JSON.parse(raw));
    const age=now-Date.parse(date);
    // Allow weekends and public holidays. A stale or future rate cannot be
    // substituted for a current conversion, even if the response was cached.
    if(age<0||age>=7*86400000)return;
    const value={rate:rates.CNY,asOf:date};
    cached={value,until:Math.min(now+3600000,Date.parse(date)+7*86400000)};
    return value;
  }catch{
    signal.throwIfAborted();
    return;
  }
}
