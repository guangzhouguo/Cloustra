import {airportMatch,airportTerminal} from '../../shared/trip-airports';
import type {CheckedSplit} from '../../shared/trip-split';
import {coversCheckedBag} from '../../shared/trip-charges';
import {schedulePlan,validTicket,type TripPlan} from '../../shared/trip-plan';
import {fareSourceName,searchKey,serviceExpired,serviceMinutes,ticketChoice,type ServiceOffer,type TravelQuery,type TravelResult} from '../../shared/trip-services';
import {cityHubQuery,transportName} from '../../shared/trip-stop-city';
import {attachOffer,queryFor} from './service-plans';
import {splitPlan} from './split-plan';
import {permittedOffer} from './travel-rules';

export type FareGroup={key:string;offers:ServiceOffer[];selected:boolean;conflict?:string;split?:CheckedSplit;splitDraft?:TripPlan};

export {fareSourceName};
const bagCovered=(o:ServiceOffer)=>['TourMind','同程旅行','飞猪','Google Flights'].includes(o.source)&&coversCheckedBag(o.bag);
const singlePassenger=(o:ServiceOffer)=>['同程旅行','Google Flights','Trip.com','Trip.com 国际站','LCCjp'].includes(o.source)||
  /单人|1 位成人|1 人/u.test(o.policy??'');
const startingPrice=(o:ServiceOffer)=>/起价|最低价/u.test(o.seat+' '+(o.policy??''));

export function fareStatus(q:TravelQuery,o:ServiceOffer):string[]{
  const tags:string[]=[];
  if(o.historical)return ['历史参考价 · '+o.historical.seenOn,'未计入预算'];
  if(o.foreign)tags.push(o.foreign.rate?'按 '+o.foreign.asOf+' 汇率折算':'汇率待核 · 仅供参考');
  else if(o.price===null)tags.push('仅供时刻参考');
  if(o.price!==null&&startingPrice(o))tags.push('起价');
  if(q.mode==='飞机'){
    tags.push(o.taxIncluded?'含税':o.taxIncluded===false?'未含税':'税费待核');
    if(q.bag){
      if(o.bag==='不含免费托运')tags.push('托运另付');
      else tags.push(bagCovered(o)?o.bag!:'20 公斤托运费用待核');
    }
    if(o.price!==null&&q.people>1&&singlePassenger(o))tags.push('同行余票待核');
  }
  return tags;
}

// Preserve the airport even for a city-wide query. Some providers display
// the short airport name without the suffix (e.g. 长水 rather than KMG).
function endpoint(mode:TravelQuery['mode'],requested:string,actual:string){
  if(mode!=='飞机'){
    const station=transportName(actual);
    if(transportName(requested)===station)return station;
    if(!requested.endsWith('站')&&(cityHubQuery(requested,station+'站')||
      requested==='香港'&&station==='香港西九龙'))return station;
    return;
  }
  const q=airportMatch(requested),pin=airportTerminal(requested);
  if(pin&&pin!==airportTerminal(actual))return;
  const place=airportMatch(actual)??airportMatch(actual+'机场');
  if(!q)return requested.trim()===actual.trim()?requested:undefined;
  if(place?.codes.length===1&&q.codes.includes(place.codes[0]))return place.codes[0];
}
function identify(q:TravelQuery,o:ServiceOffer){
  if(o.date!==q.date)return;
  const from=endpoint(q.mode,q.from,o.from),to=endpoint(q.mode,q.to,o.to);
  if(!from||!to||from===to)return;
  let number=o.number.normalize('NFKC').toUpperCase().replace(/\s+/gu,'');
  if(q.mode==='飞机')number=number.split('+').map(n=>n.replace(/^([A-Z\d]{2})0+(?=\d{1,3}$)/u,'$1')).join('+');
  else if(q.mode==='高铁'&&!/^[GDC]\d+$/u.test(number))return;
  const via=q.mode==='飞机'&&o.via&&!/^(?:直飞|直达|不经停)$/u.test(o.via)?
    o.via.match(/^经(?:由)?\s*([A-Z]{3})\s*转机/u)?.[1]??o.via:undefined;
  return {
    service:JSON.stringify([q.mode,from,to,o.date,number,o.depart,o.arrive,o.days,via]),
    start:q.mode==='飞机'?airportTerminal(o.from):undefined,
    end:q.mode==='飞机'?airportTerminal(o.to):undefined,
    offer:o,
  };
}
type Match=NonNullable<ReturnType<typeof identify>>;

// Compare within one departure only. An unpriced schedule, an exchange-rate
// estimate or multiple sites of the same seller cannot establish savings.
export function fareComparison(q:TravelQuery,offers:readonly ServiceOffer[]){
  const rows:Array<string|undefined>=Array(offers.length).fill(undefined);
  const priced=offers.flatMap((o,i)=>o.price!==null&&o.price>0&&Number.isFinite(o.price)&&!o.historical?[i]:[]);
  const sources=new Set(priced.map(i=>fareSourceName(offers[i].source))).size;
  const none={sources,matched:0,rows,summary:undefined as string|undefined};
  if(sources<2)return none;
  const air=q.mode==='飞机',issues=new Set<string>();
  if(air&&(['from','to'] as const).some(k=>new Set(priced.map(i=>airportTerminal(offers[i][k])).filter(Boolean)).size>1))
    return {...none,summary:'航站楼不同，暂不计算价差。'};
  const groups=new Map<string,Map<string,number>>();
  for(const i of priced){
    const o=offers[i],id=identify(q,o);
    if(!id||!(serviceMinutes(o)>0))continue;
    const reasons=[];
    if(o.foreign)reasons.push('汇率折算');
    if(startingPrice(o))reasons.push('仅有起价');
    if(air){
      if(o.taxIncluded!==true)reasons.push('税费');
      if(q.bag&&!bagCovered(o))reasons.push('20 公斤托运');
      if(q.people>1&&singlePassenger(o))reasons.push('同行余票');
      if(o.policy?.includes('优惠条件'))reasons.push('优惠条件');
      if(o.number.includes('+')&&!o.via||/^(?:经停|中转|转机)$/u.test(o.via??''))reasons.push('中转信息');
      if(!/^(?:经济舱|超级经济舱|商务舱|公务舱|头等舱)$/u.test(o.seat))reasons.push('舱位');
    }else if(!/^(?:[一二]等[座卧]|商务座|特等座|优选一等座|硬座|硬卧|软卧|高级软卧|动卧|高级动卧|无座)$/u.test(o.seat))reasons.push('席别');
    if(reasons.length){
      for(const reason of reasons)issues.add(reason);
      continue;
    }
    // Connection labels also include the actual layover. A fare with the
    // same flight numbers but a different overnight stop is not equivalent.
    const key=JSON.stringify([id.service,o.seat,o.number.includes('+')?o.via:undefined]);
    const sellers=groups.get(key)??new Map<string,number>();
    const seller=fareSourceName(o.source),previous=sellers.get(seller);
    if(previous===undefined||o.price!<offers[previous].price!)sellers.set(seller,i);
    groups.set(key,sellers);
  }
  const best=[...groups.values()].filter(g=>g.size>1).sort((a,b)=>b.size-a.size)[0];
  if(!best){
    if(groups.size>1)issues.add(air?'舱位或航程不同':'席别不同');
    return {...none,summary:'暂不计算价差，请核对'+([...issues].join('、')||'班次条件')+'。'};
  }
  const indices=[...best.values()],sample=offers[indices[0]];
  const cents=indices.map(i=>Math.round(offers[i].price!*100)*q.people);
  const low=Math.min(...cents),high=Math.max(...cents);
  const money=(n:number)=>'¥'+(n/100).toLocaleString('zh-CN',{minimumFractionDigits:n%100?2:0,maximumFractionDigits:2});
  indices.forEach((i,k)=>rows[i]=cents[k]>low?'比组内最低多 '+money(cents[k]-low):high===low?'同价':'组内最低');
  const terms=sample.seat+(air?'含税'+(q.bag?'，含 20 公斤托运':'，不比行李额'):'');
  const summary=best.size+' 家可比 · '+terms+' · '+q.people+' 人'+(high===low?'同价':'参考差额 '+money(high-low));
  return {sources,matched:best.size,rows,summary};
}

const byPrice=(a:ServiceOffer,b:ServiceOffer)=>(a.price??Infinity)-(b.price??Infinity)||
  Number(!!b.taxIncluded)-Number(!!a.taxIncluded)||a.source.localeCompare(b.source)||a.seat.localeCompare(b.seat);
function reference(o:ServiceOffer){
  if(o.historical)return '历史价格仅供参考，尚未确认当日票价';
  if(o.foreign&&!o.foreign.rate)return '外币价格未折算，仅供参考';
  if(o.price===null)return '未确认票价或余票，仅供时刻参考';
}
function conflict(p:TripPlan,i:number,q:TravelQuery,checkedAt:string,o:ServiceOffer,now:number){
  const leg=p.legs[i];
  if(!permittedOffer(p,i,o)||p.preferences?.direct&&q.mode==='飞机'&&o.number.includes('+'))return '与出行方式或航班偏好不符';
  if(leg.at&&!leg.ticket&&leg.at!==o.date+'T'+o.depart)return '与固定出发时间不符';
  const t=schedulePlan(attachOffer(p,i,q,checkedAt,o));
  const current=t.rows[i];
  if(current.departAt===null||!Number.isFinite(current.departAt))return '当地出发时间待核';
  if(current.departAt*60000<=now)return '已过出发时间';
  if((current.margin??0)<0)return '早于可出发时间，预留不足 '+(-current.margin!)+' 分钟';
  if(i&&current.margin===null&&!leg.notBefore)return '前段到达时间待核，暂不能确认衔接';
  if(t.rows.slice(i).some(r=>r.stay<0||(r.margin??0)<0))return '无法衔接后续行程';
  if((t.left??0)<0)return '晚于要求的到达时间';
}

// Keep unschedulable departures visible with a reason. A new service must
// respect the current query, but a selected ticket's clock is not a lock.
export function compareTickets(p:TripPlan,i:number,result:TravelResult,now=Date.now()):FareGroup[]{
  if(!p.legs[i])return [];
  const q=queryFor(p,i);
  if(!q||serviceExpired(result,now)||searchKey(q)!==searchKey(result.query))return [];
  const services=new Map<string,Match[]>();
  for(const o of result.offers){
    if(!ticketChoice.safeParse({query:q,offer:o,checkedAt:result.checkedAt}).success||!(serviceMinutes(o)>0))continue;
    const item=identify(q,o);
    if(!item)continue;
    if(!services.has(item.service))services.set(item.service,[]);
    services.get(item.service)!.push(item);
  }
  const selected=validTicket(p,i)?identify(q,p.legs[i].ticket!.offer):undefined;
  const groups:{group:FareGroup;tier:number}[]=[];
  for(const [service,items] of services){
    // Unspecified terminals are compatible with one unambiguous pair.
    // They may never serve as a bridge between T1 and T2.
    const picked=selected?.service===service?selected:undefined;
    const records=picked?[...items,picked]:items;
    const starts=new Set(records.map(v=>v.start).filter(Boolean));
    const ends=new Set(records.map(v=>v.end).filter(Boolean));
    const id=(v:Match)=>JSON.stringify([service,starts.size>1?v.start:[...starts][0],ends.size>1?v.end:[...ends][0]]);
    const sellers=new Map<string,Map<string,ServiceOffer>>();
    for(const item of items){
      const key=id(item),o=item.offer;
      if(!sellers.has(key))sellers.set(key,new Map());
      const list=sellers.get(key)!;
      const offerId=JSON.stringify([o.source,o.seat,o.taxIncluded,o.bag,o.via]);
      const old=list.get(offerId);
      if(!old||byPrice(o,old)<0)list.set(offerId,o);
    }
    for(const [key,list] of sellers){
      const offers=[...list.values()].sort(byPrice),first=offers[0];
      const issue=conflict(p,i,q,result.checkedAt,first,now);
      const note=issue??reference(first);
      groups.push({group:{key,offers,selected:!!picked&&id(picked)===key,...note&&{conflict:note}},
        tier:Number(!!issue)*2+Number(first.price===null)});
    }
  }
  if(q.mode==='飞机'&&!p.preferences?.direct&&Array.isArray(result.splitTickets)){
    for(const pair of result.splitTickets.slice(0,36)){
      const {split,draft,conflict:issue}=splitPlan(p,i,result,pair,now);
      if(!split)continue;
      const [first,last]=split.legs;
      const key=JSON.stringify(['split',first.date,first.number,first.depart,split.hub,last.date,last.number,last.depart]);
      groups.push({group:{key,offers:split.legs,split,...draft&&{splitDraft:draft},selected:false,conflict:issue},tier:issue?2:0});
    }
  }
  return groups.sort((a,b)=>a.tier-b.tier||Number(b.group.selected)-Number(a.group.selected)||
    (a.group.split?.price??a.group.offers[0].price??Infinity)-(b.group.split?.price??b.group.offers[0].price??Infinity)||
    a.group.offers[0].depart.localeCompare(b.group.offers[0].depart)||a.group.key.localeCompare(b.group.key)).map(v=>v.group);
}
