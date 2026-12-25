import {hotelChoice,hotelLabel,hotelTotal,withinCap,type HotelOffer,type HotelQuery} from '../../shared/trip-hotels';

// Preserve the branch and qualifiers. A matching display name is only a
// candidate group and never establishes that the hotels are identical.
const normalized=(value:string)=>hotelLabel(value).trim().replace(/\s+/gu,' ')
  .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han}|\()/gu,'');
export function hotelDisplayName(o:HotelOffer){return normalized(o.name);}

export function hotelTerms(o:HotelOffer){
  const t=o.terms;
  if(!t)return;
  const items:string[]=[];
  const location=t.address??t.area;
  if(location&&!o.detail?.includes(location))items.push(normalized(location));
  if(t.bed)items.push(normalized(t.bed));
  if(t.breakfasts!==undefined)items.push(t.breakfasts?'每间含 '+t.breakfasts+' 份早餐':'不含早餐');
  if(t.cancellation==='nonrefundable')items.push('不可退款');
  if(t.cancellation==='freeUnspecified')items.push('可免费取消，截止时间待核');
  if(t.cancellation==='freeBefore'&&t.deadline)items.push(t.deadline.replace('T',' ')+' 前免费取消');
  return items.join(' · ')||undefined;
}

const key=(value?:string)=>value&&normalized(value).toLowerCase();
function compare(q:HotelQuery,a:HotelOffer,b:HotelOffer){
  if(hotelDisplayName(a)!==hotelDisplayName(b))return '酒店名称不同';
  if(a.kind!=='exact'||b.kind!=='exact')return '含参考起价，整段总额和余房待核';
  const x=a.terms,y=b.terms;
  const unknown:string[]=[],different:string[]=[];
  const check=(label:string,left:unknown,right:unknown)=>{
    if(left===undefined||right===undefined)unknown.push(label);
    else if(left!==right)different.push(label);
  };
  // Area labels or same-looking numeric IDs across suppliers cannot identify a branch.
  const address=(v?:string)=>v&&/\d/u.test(v)?key(v):undefined;
  check('分店地址',address(x?.address),address(y?.address));
  check('房型',key(x?.room),key(y?.room));
  check('床型',key(x?.bed),key(y?.bed));
  check('早餐',x?.breakfasts,y?.breakfasts);
  function refund(t:HotelOffer['terms']){
    if(t?.cancellation==='nonrefundable')return 'nonrefundable';
    if(t?.cancellation==='freeBefore'&&t.deadline&&Date.parse(t.deadline)>Date.now())return Date.parse(t.deadline);
  }
  check('退改',refund(x),refund(y));
  if(a.taxIncluded!==true||b.taxIncluded!==true)unknown.push('税费');
  if(different.length)return different.join('、')+'不同';
  if(unknown.length)return unknown.join('、')+'待核';
  const checkedAt=new Date().toISOString();
  if(![a,b].every(offer=>hotelChoice.safeParse({query:q,checkedAt,offer}).success&&withinCap(q,offer)))return '整段费用待核';
}

function comparison(q:HotelQuery,offers:HotelOffer[]){
  const sorted=[...offers].sort((a,b)=>Number(b.kind==='exact')-Number(a.kind==='exact')||hotelTotal(q,a)-hotelTotal(q,b));
  let reason:string|undefined;
  for(const [i,a] of sorted.entries())for(const b of sorted.slice(i+1)){
    if(key(a.source)===key(b.source))continue;
    const problem=compare(q,a,b);
    if(problem){reason??=problem;continue;}
    const gap=Math.round((hotelTotal(q,b)-hotelTotal(q,a))*100)/100;
    const message=gap?a.source+' 比 '+b.source+' 整段低 ¥'+gap.toLocaleString('zh-CN',{maximumFractionDigits:2}):
      a.source+' 与 '+b.source+' 整段同价';
    const bySource=new Map<string,HotelOffer>();
    for(const rate of sorted){
      if(!bySource.has(rate.source)&&(rate===a||!compare(q,a,rate)))bySource.set(rate.source,rate);
    }
    return {matched:true,message:'所列条件一致 · '+message,offers:[...bySource.values()]};
  }
  return {matched:false,offers:[] as HotelOffer[],message:reason?'暂不比较差价 · '+reason:undefined};
}
export const comparableHotelRates=(q:HotelQuery,offers:HotelOffer[])=>comparison(q,offers).matched;
export const hotelComparison=(q:HotelQuery,offers:HotelOffer[])=>comparison(q,offers).message;
export const matchingHotelOffers=(q:HotelQuery,offers:HotelOffer[])=>comparison(q,offers).offers;
