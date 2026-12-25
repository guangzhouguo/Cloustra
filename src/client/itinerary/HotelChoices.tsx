import {interfaceLanguage, uiText} from '../language';
import {useEffect,useState} from 'react';
import {hotelTotal,hotelUrl,lodgingKey,nightsBetween,withinCap,type HotelOffer,type HotelQuery,type HotelResult} from '../../shared/trip-hotels';
import {serviceExpired} from '../../shared/trip-services';
import {validHotel,type PlanLeg} from '../../shared/trip-plan';
import {hotelComparison,hotelDisplayName,hotelTerms} from './hotel-comparison';
import {hotelCheckout} from './booking-options';
import {quoteSites} from './quote-sources';
import {TravelSources} from './TravelSources';
import {Icon} from '../icons';
import './hotel-choices.css';

type Props={leg:PlanLeg;group:HotelResult|undefined;onSelect:(offer:HotelOffer)=>void;disabled:boolean};
const money=(v:number)=>'¥'+v.toLocaleString(interfaceLanguage(),{maximumFractionDigits:2});
const checked=(at:string)=>new Date(at).toLocaleString(interfaceLanguage(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
const stay=(q:HotelQuery)=>q.checkIn+' 至 '+q.checkOut+' · '+nightsBetween(q.checkIn,q.checkOut)+' 晚 · '+q.people+' 人 '+q.rooms+' 间';

function useExpired(checkedAt?:string){
  const [,tick]=useState(0);
  useEffect(()=>{
    if(!checkedAt)return;
    const delay=Date.parse(checkedAt)+15*60000-Date.now();
    if(delay>=0&&delay<=15*60000){
      const id=setTimeout(()=>tick(n=>n+1),delay+50);
      return ()=>clearTimeout(id);
    }
  },[checkedAt]);
  return !checkedAt||serviceExpired({checkedAt});
}

type RowProps={offer:HotelOffer;query:HotelQuery;expired:boolean;selected:boolean;disabled?:boolean;onSelect?:Props['onSelect']};
function Offer({offer:o,query,expired,selected,onSelect,disabled}:RowProps){
  const full=o.kind==='exact',terms=hotelTerms(o);
  const detail=/^https:\/\/(?:hk\.trip\.com\/hotels\/detail|m\.elong\.com|router\.feizhu\.com)/u.test(o.url);
  const reset=detail&&(expired||!hotelCheckout(query,o));
  const href=reset?quoteSites('住宿','',query.city,query.checkIn,[],query)[0].url:o.url;
  return <article className={'th-offer'+(selected?' th-selected':'')} aria-label={o.source+' · '+o.name}>
    <div className="th-about">
      <div className="th-labels">
        {selected&&<b>{uiText('已选')}</b>}
        <span>{uiText(o.source)}</span>
        <span className={full?'':'th-reference'}>{full?uiText('整段报价'):uiText('参考起价')}</span>
      </div>
      <strong>{o.name}</strong>
      {terms&&<small>{terms}</small>}
    </div>
    <div className="th-price">
      {expired?<b className="th-reference">{uiText('价格已过期')}</b>:<>
        <b>{money(o.nightly)}{!full&&uiText(' 起')}</b>
        <small>{uiText('每间每晚')}{full?uiText('均价'):''}</small>
        <span>{full?uiText('合计 '):uiText('按起价估算 ')}{money(hotelTotal(query,o))}</span>
      </>}
    </div>
    {o.detail&&(selected?<small className="th-detail">{o.detail}</small>:
      <details className="th-detail"><summary>{uiText('查看房价说明')}</summary><small>{o.detail}</small></details>)}
    <div className="th-actions">
      {hotelUrl(o.url)&&<a href={href} target="_blank" rel="noopener noreferrer" title={o.source+' · '+o.name}>
        {reset?uiText('重新选酒店'):o.source==='TourMind'?uiText('去 Google 核对酒店'):expired?uiText('原站重新核价'):uiText('原站查看')} <Icon name="external" size={13}/></a>}
      {!selected&&onSelect&&<button type="button" disabled={disabled||expired} onClick={()=>onSelect(o)}>{uiText('选择这家')}</button>}
    </div>
  </article>;
}

export function HotelInfo({leg}:{leg:PlanLeg}){
  const h=leg.hotel,expired=useExpired(h?.checkedAt);
  if(!h||!validHotel(leg,h.query.people))return null;
  return <section className="th-hotels tc-compact" aria-label={uiText('已选酒店')}>
    <small>{stay(h.query)} · {checked(h.checkedAt)}{uiText(' 查询')}</small>
    <Offer query={h.query} offer={h.offer} expired={expired} selected/>
  </section>;
}

export function HotelChannels({group,offers}:{group:HotelResult;offers:HotelOffer[]}){
  const {channels,query}=group;
  if(!channels||!channels.prices.length||query.rooms!==1||serviceExpired(group))return null;
  const match=offers.find(o=>o.source==='TourMind'&&o.kind==='exact'&&o.terms?.propertyId===channels.propertyId);
  if(!match)return null;
  const {currency,prices,conversion}=channels;
  const nights=nightsBetween(query.checkIn,query.checkOut);
  const price=(v:number)=>currency+' '+v.toLocaleString(interfaceLanguage(),{maximumFractionDigits:2});
  return <details className="th-detail">
    <summary>{hotelDisplayName(match)}{uiText(' · 同店参考 · ')}{prices.length}{uiText(' 个渠道 · ')}{nights}{uiText(' 晚 ')}{price(prices[0].total)}{uiText(' 起')}</summary>
    <small>{uiText('TourMind 为你比价 · ')}{query.people}{uiText(' 人 1 间。房型、早餐、退改和税费待核，不计入预算。')}</small>
    {prices.map(p=><div key={p.source} className="th-header">
      <span>{uiText(p.source)}</span>
      <b>{price(p.total)}{conversion&&' ≈ '+money(p.total*conversion.rate)}</b>
    </div>)}
    {conversion&&<small>{uiText('人民币按 ')}{conversion.asOf}{uiText(' 参考汇率换算。')}</small>}
  </details>;
}

function Alternatives({group:g,leg,disabled,onSelect}:Props&{group:HotelResult}){
  const [source,setSource]=useState(''),[expanded,expand]=useState(false);
  const expired=useExpired(g.checkedAt),q=g.query;
  const offers=g.offers.filter(o=>hotelUrl(o.url)&&withinCap(q,o));
  const current=leg.hotel?.offer;
  const selected=offers.find(o=>o.source===current?.source&&o.url===current.url);
  const sources=[...new Set(offers.map(o=>o.source))];
  const rest=offers.filter(o=>o!==selected&&(!source||o.source===source));
  // Keep a second seller visible without expanding the entire list.
  const preview=source?rest.slice(0,2):sources.flatMap(s=>rest.find(o=>o.source===s)??[]);
  const visible=expanded?rest:preview;
  const anchor=selected??visible[0];
  const comparison=anchor&&!source&&!expired&&hotelComparison(q,offers.filter(o=>hotelDisplayName(o)===hotelDisplayName(anchor)));
  return <>
    <div className="th-header">
      <h4>{uiText('酒店比价')}</h4>
      {sources.length>1&&<select aria-label={uiText('筛选酒店来源')} value={source} onChange={e=>{setSource(e.target.value);expand(false);}}>
        <option value="">{uiText('全部来源 · ')}{offers.length}{uiText(' 条')}</option>
        {sources.map(s=><option key={s} value={s}>{s} · {offers.filter(o=>o.source===s).length}{uiText(' 条')}</option>)}
      </select>}
    </div>
    <TravelSources providers={g.providers}/>
    <small>{q.city} · {stay(q)}{q.maxNight!==null?uiText(' · 每间每晚不超过 ')+money(q.maxNight):''}</small>
    {expired?<small className="th-reference">{uiText('房价已过期，请重新查询。')}</small>:!!offers.length&&<small>{checked(g.checkedAt)}{uiText(' 查询 · 价格保留 15 分钟，选择后不会下单。')}</small>}
    {comparison&&<small>{hotelDisplayName(anchor)} · {comparison}</small>}
    <HotelChannels group={g} offers={source?offers.filter(o=>o.source===source):offers}/>
    {selected&&<Offer query={q} offer={selected} expired={expired} selected/>}
    {!!visible.length&&<div className="th-options">
      {visible.map(o=><Offer key={o.source+o.url} query={q} offer={o} selected={false} expired={expired} disabled={disabled} onSelect={onSelect}/>)}
    </div>}
    {preview.length<rest.length&&<button type="button" className="trip-text th-expand" aria-expanded={expanded}
      onClick={()=>expand(v=>!v)}>{expanded?uiText('收起报价'):uiText('展开全部报价')}</button>}
    {g.notices.map((note,i)=><small key={i}>{uiText(note)}</small>)}
    {!offers.length&&!g.notices.length&&<small>{uiText('本次没有符合条件的酒店报价，可调整日期或预算后重查。')}</small>}
  </>;
}

export function HotelChoices({leg,group,onSelect,disabled}:Props){
  if(!leg.lodging||leg.mode!=='住宿'||leg.entry)return null;
  const matches=group&&lodgingKey(group.query)===lodgingKey({...leg.lodging,people:group.query.people});
  return <section className="th-hotels" aria-label={uiText('酒店比价')}>
    {matches?<Alternatives key={lodgingKey(group.query)+group.checkedAt} group={group} leg={leg} onSelect={onSelect} disabled={disabled}/>:
      <><h4>{uiText('酒店比价')}</h4><small>{uiText('暂未取得这段住宿的报价，请核对城市和入住日期后重查。')}</small></>}
  </section>;
}
