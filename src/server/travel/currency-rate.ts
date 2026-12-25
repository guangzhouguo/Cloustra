import {currencies} from '../../shared/trip-currencies.js';
import {z} from 'zod';
import {publicPage} from './public-page.js';
import {QuoteCache} from './quote-cache.js';

export {currencies};

// https://frankfurter.dev/ — one public reference table for every destination.
// The URL does not reveal a traveller's route, dates, currency or account.
const endpoint='https://api.frankfurter.dev/v2/rates?base=CNY';
const item=z.object({date:z.iso.date(),base:z.literal('CNY'),quote:z.string().regex(/^[A-Z]{3}$/),
  rate:z.number().positive().max(1e6)});
type Rate={asOf:string;rate:number};
const table=new QuoteCache<Map<string,Rate>>(v=>v.size>0,3600000,1);

export async function currencyRate(currency:string,signal:AbortSignal):Promise<Rate|undefined>{
  signal.throwIfAborted();
  if(!currencies.includes(currency))return;
  try{
    const rates=await table.load(endpoint,signal,false,async shared=>{
      const raw=await publicPage(endpoint,AbortSignal.any([shared,AbortSignal.timeout(3500)]));
      const entries=z.array(z.unknown()).max(512).parse(JSON.parse(raw));
      const known=new Set<string>(),result=new Map<string,Rate>();
      for(const row of entries){
        const v=item.safeParse(row).data;
        if(!v||!currencies.includes(v.quote))continue;
        if(known.has(v.quote)){result.delete(v.quote);continue;}
        known.add(v.quote);
        const rate=1/v.rate;
        if(rate<=1000)result.set(v.quote,{rate,asOf:v.date});
      }
      return result;
    });
    const value=rates.get(currency);
    if(!value)return;
    const age=Date.now()-Date.parse(value.asOf);
    return age>=0&&age<7*86400000?value:undefined;
  }catch{
    signal.throwIfAborted();
    return;
  }
}
