import {checkedAllowance} from '../../shared/trip-charges.js';
import type {ServiceOffer} from '../../shared/trip-services.js';

// Read only complete clauses from the selected fare. A luggage allowance in
// a neighbouring cabin or on just one leg cannot cover this booking.
function checkedLabel(label:string){
  if(/^(?:不含免费托运(?:行李)?|无免费托运(?:行李)?额?|托运行李另收费|Checked baggage for a fee|0 checked bags? included)$/iu.test(label))
    return '不含免费托运';
  // A total allowance over several pieces is not a per-piece limit.
  const item=/^(?:含(?:免费)?|免费)托运(?:行李)?\s*([1-9]\d?)\s*件\s*[,、(]?\s*每件(?:不超过|最多)?\s*([1-9]\d{0,2})\s*(?:公斤|kg)\)?$/iu.exec(label)
    ??/^(?:含(?:免费)?|免费)托运(?:行李)?\s*([1-9]\d?)\s*件\s*\(\s*([1-9]\d{0,2})\s*(?:公斤|kg)\s*\/\s*件\s*\)$/iu.exec(label)
    ??/^([1-9]\d?) checked bags? included\s*\(\s*([1-9]\d{0,2})\s*kg each\s*\)$/iu.exec(label)
    ??/^(1) checked bag included\s*\(\s*(?:up to )?([1-9]\d{0,2})\s*kg\s*\)$/iu.exec(label)
    ??/^(1) checked bag up to ([1-9]\d{0,2})\s*kg included$/iu.exec(label)
    ??/^(?:含(?:免费)?|免费)托运(?:行李)?\s*(1)\s*件\s*\(\s*([1-9]\d{0,2})\s*(?:公斤|kg)\s*\)$/iu.exec(label);
  if(item)return checkedAllowance(Number(item[1]),Number(item[2]));
  const metric=/^(?:含(?:免费)?|免费)托运(?:行李)?(?:额)?\s*:?\s*([1-9]\d{0,2})\s*(公斤|kg|件)$/iu.exec(label);
  if(metric)return metric[2]==='件'?checkedAllowance(Number(metric[1]),0):checkedAllowance(0,Number(metric[1]));
  const weight=/^(?:含|包含)\s*([1-9]\d{0,2})\s*(?:公斤|kg)\s*(?:免费)?托运(?:行李)?(?:额)?$/iu.exec(label);
  if(weight)return checkedAllowance(0,Number(weight[1]));
  const english=/^([1-9]\d?) checked bags? included$/iu.exec(label);
  if(english)return checkedAllowance(Number(english[1]),0);
}

// Keep unknown or contradictory taxes unresolved, including a separate
// surcharge disclaimer on an otherwise tax-inclusive card.
const included=/^(?:已?(?:包含|含|包括)(?:全部|所有)?税费?|含税价|含税费总价|(?:已?含|包含)税费?及机建燃油费|(?:All )?taxes (?:and|&) fees included|Includes (?:all )?taxes (?:and|&) fees)$/iu;
const excluded=/^(?:[不未](?:包含|含)(?:税费?|机建燃油(?:费)?)|(?:税费|机建燃油(?:费)?)另(?:付|计|收)|Taxes (?:and|&) fees not included)$/iu;
const checked=/托运|checked bags?|checked baggage|bag and fare conditions/iu;
const allLegs=/^(?:全程|各航段均|每段均|两段均)\s*/u;
type Terms=Pick<ServiceOffer,'taxIncluded'|'bag'>;
export function fareTerms(labels:readonly string[],inclusive=false,connection=false):Terms{
  const tags=labels.map(s=>s.normalize('NFKC').trim().replace(/\s+/gu,' ')
    .replaceAll('稅','税').replaceAll('費','费').replaceAll('託','托').replaceAll('運','运')
    .replaceAll('額','额').replaceAll('機','机').replaceAll('價','价').replaceAll('總','总'));
  const taxes=tags.filter(s=>/税|机建|燃油|机[场場]建[设設]费|民航[发發]展基金|\btax(?:es)?\b|\bfuel surcharge|\b(?:airport|mandatory) fees?\b/iu.test(s))
    .map(s=>s.replace(allLegs,''));
  const terms:Terms={};
  if(taxes.length){
    if(taxes.every(s=>included.test(s)))terms.taxIncluded=true;
    else if(taxes.every(s=>excluded.test(s)))terms.taxIncluded=false;
  }else if(inclusive)terms.taxIncluded=true;
  const bags=new Set(tags.filter(s=>checked.test(s)).map(s=>{
    if(connection&&!allLegs.test(s))return;
    return checkedLabel(s.replace(allLegs,''));
  }));
  if(bags.size===1&&!bags.has(undefined))terms.bag=[...bags][0];
  return terms;
}
