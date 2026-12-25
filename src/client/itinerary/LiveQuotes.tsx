import {interfaceLanguage, uiText} from '../language';
import {useMemo,useState} from 'react';
import type {Itinerary} from '../../shared/itinerary';
import {airportMatch} from '../../shared/trip-airports';
import {travelToday} from '../../shared/trip-dates';
import {hotelChoice,hotelQuery,hotelTotal,lodgingKey,nightsBetween,withinCap,type HotelOffer,type HotelQuery,type HotelResult} from '../../shared/trip-hotels';
import {schedulePlan,type TripPlan} from '../../shared/trip-plan';
import {bookingUrl,isUpcoming,serviceExpired,serviceMinutes,type ServiceOffer,type TravelQuery,type TravelResult} from '../../shared/trip-services';
import {errorText} from '../api';
import {flightCheckout,hotelCheckout} from './booking-options';
import {hotelDisplayName,hotelComparison,hotelTerms,comparableHotelRates,matchingHotelOffers} from './hotel-comparison';
import {HotelChannels} from './HotelChoices';
import {compareTickets,fareComparison,fareSourceName,fareStatus,type FareGroup} from './quote-comparison';
import {hotelLocation} from '../../shared/trip-hotel-cities';
import {matchesArea,requestedArea} from './stays';
import {useQuoteLookup} from './quote-lookup';
import {quoteSites} from './quote-sources';
import {queryFor} from './service-plans';
import {splitPlan} from './split-plan';
import {TicketInfo} from './TripChoices';
import {TravelSources} from './TravelSources';
import './live-quotes.css';

type Props={plan:TripPlan;index:number;data:Itinerary;active:boolean;disabled:boolean;onSplit?:(next:TripPlan)=>Promise<void>};
type Target={url:string;title:string;hint:string};
const money=(n:number)=>'¥'+n.toLocaleString(interfaceLanguage(),{minimumFractionDigits:Number.isInteger(n)?0:2,maximumFractionDigits:2});
const duration=(n:number)=>(n>=60?Math.floor(n/60)+'小时':'')+(n%60?n%60+'分':'');
const stamp=(s:string)=>new Date(s).toLocaleTimeString(interfaceLanguage(),{hour:'2-digit',minute:'2-digit'});
const distinct=(offers:{source:string}[])=>new Set(offers.map(o=>fareSourceName(o.source))).size;
function target(q:TravelQuery,o:ServiceOffer):Target|undefined{
  if(q.mode!=='飞机')return {url:quoteSites(q.mode,q.from,q.to,q.date,[])[0].url,title:'去 12306 购票',hint:'在 12306 核对余票和席别'};
  const checkout=flightCheckout(q,o);
  if(checkout)return checkout;
  if(!bookingUrl(o.url)||new URL(o.url).pathname==='/ft/touch/book15')return;
  return {url:o.url,title:'核对航线',hint:'在原站重新核对航班、人数及票价'};
}
function Outbound({link,checkedAt}:{link?:Target;checkedAt:string}){
  if(!link)return null;
  return <a className="tq-link" target="_blank" rel="noopener noreferrer" href={link.url} title={uiText(link.hint)}
    onClick={e=>{if(serviceExpired({checkedAt}))e.preventDefault();}}>{link.title} ↗</a>;
}
function FareRow({q,o,checkedAt,past,comparison}:{comparison?:string;q:TravelQuery;o:ServiceOffer;checkedAt:string;past:boolean}){
  const tags=fareStatus(q,o);
  return <div className="tql-row">
    <div><strong>{uiText(o.source)}</strong> · {o.seat}
      {!!tags.length&&<small>{tags.join(' · ')}</small>}</div>
    <div className="tql-amount">{o.price!==null?<><b>{money(o.price)}</b>{uiText(' / 人')}{comparison&&<small className="tql-delta">{comparison}</small>}
      {q.people>1&&<small>{q.people}{uiText(' 人参考 ')}{money(Math.round(o.price*100*q.people)/100)}</small>}</>:
      o.foreign?<b>{o.foreign.currency} {o.foreign.amount}{uiText(' / 人')}</b>:uiText('票价待核')}</div>
    {!past&&<Outbound link={target(q,o)} checkedAt={checkedAt}/>}
  </div>;
}
type SplitProps=Pick<Props,'plan'|'index'|'disabled'|'onSplit'>&{g:FareGroup;r:TravelResult};
function SplitAction({plan,index,disabled,onSplit,g,r}:SplitProps){
  const [preview,setPreview]=useState<TripPlan>();
  const [error,setError]=useState('');
  if(!onSplit||g.conflict)return null;
  if(plan.preferences?.direct)return <small className="tq-note">{uiText('原行程限定直飞，调整偏好后可采用两段机票。')}</small>;
  async function apply(){
    if(disabled||!onSplit||!g.split)return;
    setError('');
    const {draft,conflict}=splitPlan(plan,index,r,g.split.legs);
    if(!draft){setPreview(undefined);setError(conflict);return;}
    if(!preview){setPreview(draft);return;}
    try{await onSplit(draft);}catch(e){setError(errorText(e));}
  }
  const times=preview&&schedulePlan(preview);
  const removed=preview&&plan.legs.some((l,i)=>i>=index&&(i===index&&l.estimate!==null||
    l.quotes.length&&!preview.legs[i+1].quotes.length||l.charges&&!preview.legs[i+1].charges||
    l.transfer&&!preview.legs[i+1].transfer));
  return <div className="tql-apply">
    {times&&<div role="status">
      <strong>{uiText('全程')}{times.missing||times.unconfirmed?uiText('已知小计'):uiText('参考合计')} {money(times.subtotal)}</strong>
      <small>{[plan.people+' 人',times.arrival?'预计 '+times.arrival.replace('T',' ')+' 抵达':'全程抵达时间待核',
        times.missing&&times.missing+' 段费用待核',times.unconfirmed&&times.unconfirmed+' 项附加费待核'].filter(Boolean).join(' · ')}</small>
      <small>{uiText('第 ')}{index+1}{uiText(' 段将拆为两张独立机票，保存不会下单。')}{removed&&uiText('受影响的旧报价、估价和附加费将移除。')}</small>
    </div>}
    {error&&<p role="alert">{uiText(error)}</p>}
    <div className="tq-actions">
      {preview&&<button type="button" className="trip-text" disabled={disabled} onClick={()=>{setPreview(undefined);setError('');}}>{uiText('取消')}</button>}
      <button type="button" className={preview?'button tq-primary':'trip-text'} disabled={disabled}
        onClick={()=>void apply()}>{preview?uiText('保存到行程'):uiText('预览行程变化')}</button>
    </div>
  </div>;
}

function SplitGroup(props:SplitProps){
  const {g,r}=props;
  const {legs,hub,wait,overnight,change,price,minutes,days}=g.split!;
  const [first,last]=legs;
  const date=(o:ServiceOffer)=>o.date.slice(5)+' '+o.depart+' → '+(o.days?('+'+o.days+'天 '):'')+o.arrive;
  return <article className="tql-item tql-split">
    <header><div><h3>{first.depart} → {days===1?uiText('次日 '):days?days+uiText('天后 '):''}{last.arrive}{uiText('　经 ')}{hub}{uiText(' 分开购票')}</h3>
      <small>{[duration(minutes),'中转 '+duration(wait),overnight&&'隔夜',change&&'换航站楼'].filter(Boolean).join(' · ')}</small></div>
      <div className="tql-amount">{uiText('两段合计 ')}<b>{money(price)}</b>{uiText(' / 人')}{r.query.people>1&&<small>{r.query.people}{uiText(' 人参考 ')}{money(Math.round(price*100*r.query.people)/100)}</small>}</div></header>
    {g.conflict&&<p className="tql-warning">{g.conflict}</p>}
    {legs.map((o,i)=>{
      const query={...r.query,from:o.from,to:o.to,date:o.date};
      const link=target(query,o);
      return <div className="tql-row" key={i}>
        <div><strong>{o.number}</strong>　{o.from} → {o.to}
          <small>{date(o)} · {uiText(o.source)} · {o.seat} · {fareStatus(query,o).join(' · ')}</small></div>
        <div className="tql-amount">{money(o.price!)}{uiText(' / 人')}</div>
        <Outbound link={link&&{...link,title:'核对第 '+(i+1)+' 段'}} checkedAt={r.checkedAt}/>
      </div>;
    })}
    <p className="tq-note">{uiText('两张独立机票，前段延误可能导致后段误机。请核实入境、行李重托和再次值机要求，再分别购票。')}</p>
    <SplitAction key={JSON.stringify([props.plan.version,r.checkedAt,legs])} {...props}/>
  </article>;
}
function TicketGroup({g,r}:{g:FareGroup;r:TravelResult}){
  const o=g.offers[0],{sources:count,summary,rows,matched}=fareComparison(r.query,g.offers);
  const day=o.days===1?'次日 ':o.days===-1?'前日 ':o.days>1?'+'+o.days+'天 ':'';
  return <article className="tql-item">
    <header><div><h3>{o.depart} → {day}{o.arrive}　{o.number}</h3>
      <small>{[o.operator,o.from+' → '+o.to,duration(serviceMinutes(o)),o.via].filter(Boolean).join(' · ')}</small></div>
      <span>{g.selected?uiText('行程已选 · '):''}{count>1?count+uiText(' 家报价'):count?uiText('单一来源'):uiText('仅时刻')}</span></header>
    {g.conflict&&<p className="tql-warning">{g.conflict}</p>}
    {summary&&<p className={'tql-comparison'+(matched&&!g.conflict?' is-match':'')}>{summary}</p>}
    {g.offers.map((v,i)=><FareRow key={i} comparison={rows[i]} past={g.conflict==='已过出发时间'} q={r.query} o={v} checkedAt={r.checkedAt}/>)}
    {g.offers.some(v=>v.policy)&&<details><summary>{o.number.includes('+')?uiText('转机详情与购票说明'):uiText('票价说明')}</summary>
      {g.offers.map((v,i)=>v.policy&&<p key={i}>{uiText(v.source)} · {v.policy}</p>)}</details>}
  </article>;
}

function stays(q?:HotelQuery,r?:HotelResult,area?:string){
  if(!q||!r||lodgingKey(r.query)!==lodgingKey(q))return [];
  const groups=new Map<string,HotelOffer[]>();
  for(const offer of [...r.offers].sort((a,b)=>Number(b.kind==='exact')-Number(a.kind==='exact')||hotelTotal(q,a)-hotelTotal(q,b))){
    if(area&&!matchesArea(offer,area))continue;
    if(!hotelChoice.safeParse({query:q,offer,checkedAt:r.checkedAt}).success||!withinCap(q,offer))continue;
    const name=hotelDisplayName(offer);
    if(!groups.has(name))groups.set(name,[]);
    groups.get(name)!.push(offer);
  }
  return Array.from(groups);
}
function StayGroup({name,offers,r,strict}:{name:string;offers:HotelOffer[];r:HotelResult;strict:boolean}){
  const q=r.query,comparison=hotelComparison(q,offers);
  return <article className="tql-item">
    <header><h3>{name}</h3><span>{distinct(offers)}{uiText(' 家报价')}</span></header>
    {comparison&&<p className={'tql-comparison'+(comparableHotelRates(q,offers)?' is-match':'')}>{comparison}</p>}
    {!strict&&<HotelChannels group={r} offers={offers}/>}
    {offers.map((o,i)=>{
      const terms=hotelTerms(o);
      const link=hotelCheckout(q,o)??(new URL(o.url).origin==='https://www.google.com'?
        {url:o.url,title:'查看房型',hint:'核对房型与入住条件'}:undefined);
      return <div key={i} className="tql-row">
        <div><strong>{uiText(o.source)}</strong> · {o.taxIncluded?uiText('含税'):o.taxIncluded===false?uiText('未含税'):uiText('税费待核')}
          <small>{o.detail||uiText('房型与退改待核')}</small>{terms&&<small>{terms}</small>}</div>
        <div className="tql-amount">{o.kind==='reference'?uiText('估算 '):uiText('合计 ')}<b>{money(hotelTotal(q,o))}</b>
          <small>{o.kind==='exact'?uiText('均价 '):uiText('起价 ')}{money(o.nightly)}{uiText(' / 间夜 × ')}{q.rooms}{uiText(' 间 × ')}{nightsBetween(q.checkIn,q.checkOut)}{uiText(' 晚')}</small></div>
        <Outbound link={link} checkedAt={r.checkedAt}/>
      </div>;
    })}
  </article>;
}

function missingFare(r?:TravelResult){
  if(!r)return '本次未取得查询结果，请重试。';
  const reason=r.notices.find(v=>v.trim());
  if(reason)return reason;
  if(r.offers.length)return r.offers.some(o=>o.price!==null)?'返回的报价未通过行程条件核对。':'已查到时刻，票价待核。';
  if(r.providers?.length===0)return '当前没有可用的查价来源。';
  if(r.providers?.every(v=>v.failed))return '查价来源暂时不可用，请稍后重试。';
  return '暂无可核对的当日票价。';
}

export function LiveQuotes({plan,index,data,active,disabled,onSplit}:Props){
  const leg=plan.legs[index],q=queryFor(plan,index);
  const lodging=leg.mode==='住宿'?leg.lodging:undefined;
  const city=lodging&&hotelLocation(lodging.city)?.city;
  const hotel=lodging&&city?hotelQuery.safeParse({...lodging,city,people:plan.people}).data:undefined;
  const area=lodging&&requestedArea(leg.to,lodging.city);
  const [citywide,setCitywide]=useState(false);
  const today=travelToday();
  const upcoming=q?isUpcoming(q,today):hotel&&hotel.checkIn>=today;
  // A temporary exception applies only in this leg's comparison. The parent
  // remounts this view on a change of archive, segment or search criteria.
  const [allowTransfer,setAllowTransfer]=useState(false);
  const comparison=useMemo(()=>allowTransfer?{...plan,preferences:{...plan.preferences,direct:false}}:plan,[allowTransfer,plan]);
  const directOnly=!!comparison.preferences?.direct;
  const search=useQuoteLookup(data,{q,hotel,plan:comparison,index,direct:directOnly},active&&!!upcoming);
  const [limit,setLimit]=useState(4),[sort,setSort]=useState('price'),[multi,setMulti]=useState(false),[strict,setStrict]=useState(false);
  const fresh=<T extends TravelResult|HotelResult,>(r?:T)=>r&&!serviceExpired(r)?r:undefined;
  const direct=fresh(search.tickets),connections=fresh(search.connections),stay=fresh(search.stay);
  const tickets=useMemo(()=>[direct,connections].flatMap(r=>r?compareTickets(comparison,index,r).map(g=>({g,r})):[]),
    [comparison,index,direct,connections]);
  if(!active)return null;
  if(!upcoming)return <p className="tq-live" role="status">{q||hotel?uiText('已过查询日期，请选择其他行程段。'):uiText('请先补全本段地点和日期。')}</p>;
  const flight=q?.mode==='飞机';
  const unit=hotel?'家酒店':!flight?'个车次':connections?.offers.length||connections?.splitTickets?.length?'个航班组合':'个航班';
  const allHotels=stays(hotel,stay);
  const nearby=area?stays(hotel,stay,area):[];
  const scoped=!citywide&&nearby.length?nearby:allHotels;
  const matchingRooms=hotel?scoped.map(([name,offers]):[string,HotelOffer[]]=>[name,matchingHotelOffers(hotel,offers)])
    .filter(([,offers])=>offers.length>1):[];
  const hotels=strict&&matchingRooms.length?matchingRooms:scoped;
  const channelIndex=stay?.channels?hotels.findIndex(([,offers])=>offers.some(o=>
    o.source==='TourMind'&&o.terms?.propertyId===stay.channels!.propertyId)):-1;
  const canExpand=area&&nearby.length>0&&allHotels.length>nearby.length;
  const allTickets=tickets.flatMap(({g})=>g.offers.filter(o=>o.price!==null));
  const sellers=distinct([...allTickets,...scoped.flatMap(([,offers])=>offers)]);
  const groups=tickets.filter(({g})=>g.offers[0].price!==null);
  const count=groups.length+scoped.length;
  const fit=groups.filter(({g})=>!g.conflict).length;
  const matches=fit<groups.length?' · '+fit+' 组符合行程条件':'';
  const same=groups.filter(({g})=>!g.split&&distinct(g.offers.filter(o=>o.price!==null))>1);
  const matching=same.flatMap(({g,r})=>{
    if(g.conflict)return [];
    const {matched,rows}=fareComparison(r.query,g.offers);
    return matched>1?[{r,g:{...g,offers:g.offers.filter((_,i)=>!!rows[i])}}]:[];
  });
  const matched=matching.length+matchingRooms.length;
  const shown=strict&&matching.length?matching:multi&&same.length?same:tickets;
  const sorted=[...shown].sort(({g:a},{g:b})=>{
    const x=a.offers[0],y=b.offers[0];
    return Number(!!a.conflict)-Number(!!b.conflict)||Number(x.price===null)-Number(y.price===null)||
      (sort==='time'?x.depart.localeCompare(y.depart):sort==='duration'?(a.split?.minutes??serviceMinutes(x))-(b.split?.minutes??serviceMinutes(y)):0)||
      (a.split?.price??x.price??Infinity)-(b.split?.price??y.price??Infinity)||(a.split?.minutes??serviceMinutes(x))-(b.split?.minutes??serviceMinutes(y));
  });
  const sources=[direct,connections,stay].filter(r=>!!r);
  const expired=!sources.length&&!!(search.tickets||search.stay||search.connections);
  const empty=!count&&!search.running&&!expired;
  const canTransfer=!!(flight&&data.connectionSearch&&airportMatch(q.from)&&airportMatch(q.to));
  const nonstopReason=empty&&flight&&(direct||!search.warning)?missingFare(direct):undefined;
  const transferReason=!empty||!flight?undefined:connections?missingFare(connections):
    search.warning?undefined:!data.connectionSearch?'当前主机未提供中转查价。':
    !canTransfer?'无法识别起降机场，未查中转。':directOnly?'行程偏好为仅直飞，未查中转。':missingFare();
  const notices=[...new Set(sources.flatMap(r=>r.notices))].filter(v=>v!==nonstopReason&&v!==transferReason);
  const more=sorted.length+hotels.length-limit;
  const viaOnly=!!connections&&groups.some(t=>t.r===connections)&&!groups.some(t=>t.r===direct);
  const viaText=!viaOnly?null:groups.every(t=>t.g.split)?
    (direct&&!search.running?'直飞和整段中转暂无报价，以下为分开购票参考':'已查到分开购票参考价'):direct&&!search.running?'直飞暂无报价，以下为中转':'已查到中转报价';
  const headline=count?count+' '+unit+' · '+sellers+' 个报价来源'+matches:search.running?'正在查价…':expired?'报价已过期，请重新查价':'暂未查到符合条件的价格';
  const pending=search.via?'正在补查中转…':search.running&&count?'仍在查询其他来源…':'';
  const label=hotel?'查酒店与房价':flight?'查航班与票价':'查车次与票价';
  return <section className="tq-live" aria-label={uiText('自动比价')}>
    <div className="tq-row"><div role="status"><strong>{headline}</strong>
      <small>{[search.previous&&!expired?'上次查询':null,allowTransfer?'仅本次比价允许中转，原行程偏好不变':viaText,
        pending,count&&sources.length?stamp(sources.filter(r=>r.offers.length||'splitTickets' in r&&r.splitTickets?.length).map(r=>r.checkedAt).sort()[0])+' 查询 · 15 分钟有效':null].filter(Boolean).join(' · ')}</small></div>
      <div className="tq-actions">{search.running&&<button className="trip-text" type="button" onClick={search.stop}>{uiText('停止查询')}</button>}
        <button type="button" className="button tq-primary" disabled={disabled||search.running} onClick={search.refresh}>{uiText(label)}</button></div></div>
    {search.warning&&!expired&&<p className="tql-warning">{uiText(search.warning)}</p>}
    {(nonstopReason||transferReason)&&<dl className="tql-empty" aria-live="polite">
      {nonstopReason&&<><dt>{nonstopReason===transferReason?uiText('直飞和中转'):uiText('直飞')}</dt><dd>{nonstopReason}</dd></>}
      {transferReason&&transferReason!==nonstopReason&&<><dt>{uiText('中转')}</dt><dd>{transferReason}
        {directOnly&&canTransfer&&<button type="button" className="trip-text" disabled={disabled}
          onClick={()=>setAllowTransfer(true)}>{uiText('本次允许中转')}</button>}</dd></>}
    </dl>}
    {flight&&count>0&&!fit&&!search.running&&<div className="tq-row">
      <small>{uiText('已查到价格，当前班次均不符合行程条件。请核对出发时间和换乘余量。')}</small>
      {directOnly&&canTransfer&&<button type="button" className="trip-text" disabled={disabled}
        onClick={()=>setAllowTransfer(true)}>{uiText('本次允许中转')}</button>}
    </div>}
    {empty&&!flight&&notices.length>0&&<p className="tq-note">{notices[0]}</p>}
    {!count&&leg.ticket&&<details><summary>{uiText('查看行程原有班次')}</summary><TicketInfo ticket={leg.ticket}/></details>}
    {(matched>0||same.length>0||scoped.some(([,offers])=>distinct(offers)>1))&&<div className="tq-row tql-sort">
      {matched>0?<label className="tq-check"><input type="checkbox" checked={strict}
        onChange={e=>{setStrict(e.target.checked);setMulti(false);setLimit(4);}}/>{uiText('只看同条件可比（')}{matched}）</label>:
        <small>{hotel?uiText('同名酒店的房型、餐食或退改条件尚未对齐。'):uiText('多平台报价中，暂无可衔接且条件一致的班次。')}</small>}
    </div>}
    {!!tickets.length&&<div className="tq-row tql-sort">
      <div className="tq-actions"><select aria-label={uiText('报价排序')} value={sort} onChange={e=>{setSort(e.target.value);setLimit(4);}}>
        <option value="price">{uiText('票价从低到高')}</option><option value="time">{uiText('出发最早')}</option><option value="duration">{uiText('用时最短')}</option></select>
        {!!same.length&&<label className="tq-check"><input type="checkbox" checked={multi} onChange={e=>{setMulti(e.target.checked);setStrict(false);setLimit(4);}}/>{uiText('仅看多平台（')}{same.length}）</label>}</div>
      <small>{uiText('可衔接班次优先')}{flight?uiText(' · 当地时间'):''}{q&&q.people>1?uiText(' · 多人总价按单价估算，余量待核'):''}</small></div>}
    {sorted.slice(0,limit).map(({g,r})=>g.split?
      <SplitGroup key={g.key} g={g} r={r} plan={plan} index={index} disabled={disabled||search.running} onSplit={onSplit}/>:
      <TicketGroup key={g.key} g={g} r={r}/>)}
    {hotel&&area&&allHotels.length>0&&<div className="tq-row">
      <small>{!nearby.length?uiText('未能核实「')+area+uiText('」附近的房源，以下为')+city+uiText('全市报价。'):
        citywide?uiText('当前显示')+city+uiText('全市报价。'):uiText('位置匹配「')+area+uiText('」，按平台提供的区域或地标筛选。')}</small>
      {canExpand&&<button type="button" className="trip-text" onClick={()=>{setCitywide(!citywide);setStrict(false);setLimit(4);}}>
        {citywide?uiText('只看')+area+'（'+nearby.length+'）':uiText('查看')+city+uiText('全市报价（')+allHotels.length+'）'}
      </button>}
    </div>}
    {stay&&hotels.length>0&&<small>{uiText('整段报价优先，同类按总房费排序。起价与整段报价分开核对。')}</small>}
    {!(strict&&matchingRooms.length)&&stay?.channels&&channelIndex>=0&&<div className="tq-row"><small>{hotels[channelIndex][0]}{uiText(' 有多渠道参考价，房型与税费请单独核对。')}</small>
      {channelIndex>=limit&&<button type="button" className="trip-text" onClick={()=>setLimit(channelIndex+1)}>{uiText('显示这家酒店')}</button>}</div>}
    {stay&&hotels.slice(0,limit).map(([name,offers])=><StayGroup strict={strict&&matchingRooms.length>0} key={name} name={name} offers={offers} r={stay}/>)}
    {more>0&&<button type="button" className="trip-text" onClick={()=>setLimit(n=>n+6)}>{uiText('查看更多（剩余 ')}{more}）</button>}
    {sources.length>0&&<details><summary>{uiText('查价来源及说明')}</summary>
      {sources.map((r,i)=><TravelSources key={i} providers={r.providers}/>)}
      {notices.map(v=><p className="tq-note" key={v}>{v}</p>)}
      <p className="tq-note">{uiText('请在原站核对价格、余量和退改条件。打开链接不会下单。')}</p>
    </details>}
  </section>;
}
