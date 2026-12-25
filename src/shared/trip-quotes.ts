import {z} from 'zod';

// Keep only a public origin. Do not persist a result page's login, order or tracking parameters.
export function quoteOrigin(value:string):string|undefined {
  const text=value.trim();
  if(!text||/[\s\\\u0000-\u001f]/u.test(text))return;
  try{
    const url=new URL(text.includes('://')?text:'https://'+text);
    if(url.protocol!=='https:'||url.username||url.password||url.port||!url.hostname.includes('.'))return;
    return url.origin;
  }catch{return;}
}

const amount=z.number().finite().min(0).max(10000000).refine(n=>Math.round(n*100)/100===n);
const label=(limit:number)=>z.string().trim().min(1).max(limit).refine(value=>!/[\u0000-\u001f]|\d{11,}|https?:\/\//i.test(value));
export const quoteIssues=['已售罄','余量不足','未开售','查询超时','需重新登录'] as const;
export const tripQuote=z.object({
  id:z.string().uuid(),seller:label(80),origin:z.string().max(260).refine(value=>quoteOrigin(value)===value).optional(),
  product:label(100),policy:label(100),people:z.number().int().positive().max(100),
  // All figures are CNY for the whole party. An unknown price never means zero.
  base:amount.nullable(),extra:amount.nullable(),baggage:amount.nullable(),
  checked:z.boolean(),at:z.string().datetime(),issue:z.enum(quoteIssues).optional(),
}).strict().refine(q=>!q.issue||!q.checked,'当前供应状态不能标记为可购。');
export type TripQuote=z.infer<typeof tripQuote>;
export const quoteLifetime=30*60*1000;
export function quoteGroup(q:TripQuote){
  return JSON.stringify([q.product,q.policy,q.people]);
}
export function quotePrice(q:TripQuote,bag:boolean){
  if(q.issue||q.base===null||q.extra===null||(bag&&q.baggage===null))return;
  return Math.round((q.base+q.extra+(bag?q.baggage??0:0))*100)/100;
}
export function quoteExpired(q:TripQuote,now=Date.now()){
  const age=now-Date.parse(q.at);
  return !Number.isFinite(age)||age<0||age>=quoteLifetime;
}
// The first quote selects the comparison group. Other products and terms stay visible separately.
export function bestQuoteTotal(quotes:TripQuote[],bag:boolean):number|undefined {
  if(!quotes.length)return;
  const key=quoteGroup(quotes[0]),now=Date.now();
  let best:number|undefined;
  for(const q of quotes){
    if(!q.checked||quoteExpired(q,now)||quoteGroup(q)!==key)continue;
    const price=quotePrice(q,bag);
    if(price!==undefined&&(best===undefined||price<best))best=price;
  }
  return best;
}
