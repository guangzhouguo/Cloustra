import {z} from 'zod';
import {lodgingKey} from './trip-hotels.js';
import type {TripPlan} from './trip-plan.js';
import type {ServiceOffer} from './trip-services.js';

const value=z.number().finite().min(0).max(10000000).refine(n=>Math.round(n*100)/100===n).optional();
export const charges=z.strictObject({scope:z.string().min(1).max(8192),tax:value,baggage:value,toll:value});
export const chargeLabels={tax:'税费',baggage:'托运行李费',toll:'通行费'};
export type ChargeKind=keyof typeof chargeLabels;
export type Charges=z.infer<typeof charges>;

// Pair this with serviceKey to identify a fare within a departure. Keep a
// new price for unchanged terms, but never attach one fare's terms to another.
export function fareVariantKey(o:ServiceOffer){
  return JSON.stringify([o.source,o.seat,o.taxIncluded,o.bag,o.from,o.to,o.via,o.foreign?.currency]);
}

// Only our adapters' exact, quantified checked-bag labels count. A carry-on
// allowance, a vague mention of luggage or a zero allowance proves nothing.
export function checkedAllowance(pieces:number,kg:number){
  if(!Number.isInteger(pieces)||pieces<0||pieces>20||!Number.isInteger(kg)||kg<0||kg>200||!(pieces||kg))return;
  return '含托运'+(pieces?' '+pieces+' 件':'')+(kg?' '+kg+' 公斤':'');
}
// TripQuotes compares one 20 kg checked bag. A piece count without the
// corresponding weight limit might still require a surcharge.
export function coversCheckedBag(bag:string|undefined){
  const match=bag&&/^含托运(?: (\d{1,2}) 件)? (\d{1,3}) 公斤$/u.exec(bag);
  return !!match&&Number(match[2])>=20&&checkedAllowance(Number(match[1]??0),Number(match[2]))===bag;
}

// All amounts in a supplement are for the entire party. A zero is an
// explicit confirmation of inclusion. Absence always means unresolved.
export function chargeScope(p:TripPlan,i:number){
  const l=p.legs[i],o=l.ticket?.offer,h=l.hotel?.offer,t=l.transfer;
  return JSON.stringify([p.people,p.date,i?p.legs[i-1].to:p.origin,l.to,l.mode,l.bag,
    o&&[o.source,o.date,o.number,o.from,o.to,o.depart,o.arrive,o.seat,o.price,o.taxIncluded,o.bag,o.foreign&&[o.foreign.currency,o.foreign.amount,o.foreign.rate,o.foreign.asOf]],
    h&&[h.source,h.name,h.total,h.nightly,h.kind,h.taxIncluded,lodgingKey(l.hotel!.query)],
    t&&[t.key,t.provider,t.amount,t.toll,t.vehicles]]);
}
export function chargeItems(plan:TripPlan,i:number,pricedFlight:boolean,pricedHotel:boolean,mapped:boolean){
  const leg=plan.legs[i];
  const due:ChargeKind[]=[];
  const saved=leg.charges&&leg.charges.scope===chargeScope(plan,i)?leg.charges:undefined;
  const offer=leg.ticket?.offer;
  const includedBag=!leg.entry&&pricedFlight&&leg.mode==='飞机'&&leg.bag&&!!offer&&
    ['TourMind','同程旅行','飞猪','Google Flights'].includes(offer.source)&&coversCheckedBag(offer.bag);
  if(!leg.entry){
    if(pricedFlight&&leg.mode==='飞机'){
      if(leg.ticket?.offer.taxIncluded!==true)due.push('tax');
      if(leg.bag&&(!includedBag||saved?.baggage!==undefined))due.push('baggage');
    }
    if(pricedHotel&&leg.hotel?.offer.taxIncluded!==true)due.push('tax');
    // Only an explicit zero resolves a map toll without user input. A fixed
    // foreign reference tariff does not describe a domestic driving route.
    if(mapped&&leg.mode==='打车'&&leg.transfer&&!leg.transfer.international&&leg.transfer.toll!==0)due.push('toll');
  }
  let cents=0,unconfirmed=0;
  for(const key of due){
    const cost=saved?.[key];
    if(cost===undefined)unconfirmed++;
    else cents+=Math.round(cost*100);
  }
  return {due,unconfirmed,added:cents/100,saved,includedBag};
}
export function setCharge(p:TripPlan,i:number,kind:ChargeKind,amount:number|undefined):TripPlan{
  const l=p.legs[i];
  if(!l||l.entry||amount!==undefined&&!value.safeParse(amount).success)return p;
  const scope=chargeScope(p,i);
  const next:Charges={...(l.charges?.scope===scope?l.charges:{}),scope,[kind]:amount};
  const keep=next.tax!==undefined||next.baggage!==undefined||next.toll!==undefined;
  return {...p,legs:p.legs.map((v,j)=>j===i?{...v,charges:keep?next:undefined}:v)};
}

// Convert once on explicit confirmation. The saved amount is still the
// party total, so reopening a plan cannot multiply the supplement again.
export function partySupplement(amount:string,people:number){
  if(!/^\d{1,8}(?:\.\d{1,2})?$/u.test(amount)||!Number.isInteger(people)||people<1||people>99)return;
  const total=Math.round(Number(amount)*100)*people/100;
  if(value.safeParse(total).success)return total;
}

// Both amounts cover the entire selected fare or stay. Subtract the base,
// never the running total, which may already include a tax or baggage charge.
export function taxSupplement(total:string,base:number){
  if(!/^\d{1,9}(?:\.\d{1,2})?$/u.test(total)||!(base>0&&base<=1e8)||Math.round(base*100)/100!==base)return;
  const tax=(Math.round(Number(total)*100)-Math.round(base*100))/100;
  if(value.safeParse(tax).success)return tax;
}
