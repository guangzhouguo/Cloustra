import {interfaceLanguage, uiText} from '../language';
import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import type {Itinerary} from '../../shared/itinerary';
import {groupableTrip} from '../../shared/trip-history';
import {planTitle,schedulePlan,type TripPlan} from '../../shared/trip-plan';
import {quoteExpired,quoteGroup,quoteLifetime,quotePrice} from '../../shared/trip-quotes';
import {Icon} from '../icons';
import {localDate} from './TripHistory';
import {serviceExpired} from '../../shared/trip-services';
import {TripAlerts} from './TripAlerts';
import {HotelInfo} from './HotelChoices';
import {TripGuides} from './TripGuides';
import {TripBooking} from './TripBooking';
import {TicketInfo} from './TripChoices';
import {transferModes} from './service-plans';
import {possibleOrders} from './planning';

const TripRouteMap=lazy(()=>import('./TripRouteMap'));
const money=(value:number)=>'¥'+value.toLocaleString(interfaceLanguage(),{maximumFractionDigits:2});
const when=(date:string,start:string)=>date?(date.slice(0,10)===start?date.slice(11):date.slice(5,10)+' '+date.slice(11)):'待定';
type Props={active:boolean;plan:TripPlan;data:Itinerary;edit:()=>void;search:()=>void;quote:(i:number)=>void;remove:()=>void;disabled:boolean;orders:()=>void};
type MapView='side'|'full'|number|null;
function tip(plan:TripPlan){
  for(const [i,l] of plan.legs.entries()){
    if(l.entry||!l.quotes.length)continue;
    const prices=l.quotes.filter(q=>q.checked&&!quoteExpired(q)&&quoteGroup(q)===quoteGroup(l.quotes[0]))
      .map(q=>({seller:q.seller,price:quotePrice(q,l.mode==='飞机'&&l.bag)}))
      .filter((q):q is {seller:string;price:number}=>q.price!==undefined).sort((a,b)=>a.price-b.price);
    if(prices.length>1&&prices[0].price<prices[1].price)return {i,message:'第 '+(i+1)+' 段选 '+prices[0].seller+'，按当前条件比另一家省 '+money(prices[1].price-prices[0].price)+'。'};
    if(!prices.length)return {i,message:'第 '+(i+1)+' 段'+(l.quotes[0].issue?'存在「'+l.quotes[0].issue+'」的情况':'的报价已过期或仍待核对')+'，请先确认原站价格与余量。'};
  }
}
export function TripBanner({plan,start}:{plan?:TripPlan;start:()=>void}){
  const [source,setSource]=useState(false);
  const today=localDate();
  const title=plan&&planTitle(plan);
  const destination=plan?.legs.findLast(l=>l.lodging)?.lodging?.city;
  const compact=plan&&destination&&plan.origin===plan.legs.at(-1)?.to?plan.origin+' ⇄ '+destination:plan&&title&&title.length>24&&plan.legs.length>1?plan.origin+' → '+plan.legs.at(-1)!.to:title;
  return <>
    <div className="tp-photo">
      <span>{plan?(plan.date>today?uiText('即将出发'):plan.date===today?uiText('今天出发'):uiText('已保存计划')):uiText('智能出行')}</span>
      <h2 title={title}>{compact||uiText('下一站，去哪里？')}</h2>
      {plan?<div>{plan.date} · {plan.people}{uiText(' 人')}{compact!==title?uiText(' · 途经 ')+(plan.legs.length-1)+uiText(' 站'):''}{plan.deadline?' · '+when(plan.deadline,plan.date)+uiText(' 前到达'):''}</div>:
        <button className="tp-start" onClick={start}><Icon name="plus" size={16}/>{uiText('规划新行程')}</button>}
      <button className="tp-info" aria-label={uiText('封面来源')} aria-expanded={source} onClick={()=>setSource(!source)}>ⓘ</button>
    </div>
    {source&&<p className="tp-help">{uiText('西湖封面 · ')}<a href="https://commons.wikimedia.org/wiki/File:West_Lake_Panorama_at_Dusk.jpg" target="_blank" rel="noopener noreferrer">West Lake Panorama at Dusk · Yinweichen</a> · <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a>{uiText(' · 按视窗比例展示局部')}</p>}
  </>;
}
export default function TripOverview({active,plan,data,edit,search,remove,quote,orders,disabled}:Props){
  const [segment,setSegment]=useState(-1);
  const [map,setMap]=useState<MapView>(null),[previous,setPrevious]=useState<MapView>(null);
  const [,refresh]=useState(0);
  useEffect(()=>{
    let timer:ReturnType<typeof setTimeout>|undefined;
    function schedule(){
      const now=Date.now();
      const next=Math.min(...plan.legs.flatMap(l=>[...l.quotes.map(q=>Date.parse(q.at)+quoteLifetime),...[l.ticket,l.hotel,l.transfer].flatMap(v=>v?.checkedAt?[Date.parse(v.checkedAt)+900000]:[])]).filter(ms=>ms>now));
      if(Number.isFinite(next))timer=setTimeout(()=>{refresh(n=>n+1);schedule();},Math.min(quoteLifetime,next-now+10));
    }
    schedule();
    return ()=>clearTimeout(timer);
  },[plan]);
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    if(map==='full'&&dialog.current&&!dialog.current.open)dialog.current.showModal();
  },[map]);
  const times=schedulePlan(plan);
  const points=[plan.origin,...plan.legs.map(l=>l.to)];
  const selected=typeof map==='number'?points.slice(map,map+3):points;
  const advice=tip(plan);
  const summary=new Map<string,number>();
  for(const [i,row] of times.rows.entries()){
    if(row.cost===null)continue;
    if(!row.baseCost)continue;
    const key=row.room!==null?(row.estimated?'住宿按起价估算':'住宿合计'):plan.legs[i].entry?'已关联费用':row.reference?'公开票面价':row.mapped?(plan.legs[i].transfer?.international?'境外接驳估算':'地图参考价'):row.metro?'地铁估价':plan.legs[i].quotes.length?'比价与估价':'手动估价';
    summary.set(key,(summary.get(key)??0)+row.baseCost);
  }
  function mapPanel(variant:'full'|'mini'|'side'){
    return <Suspense fallback={<p role="status">{uiText('正在打开地图…')}</p>}><TripRouteMap places={selected} variant={variant} initialSegment={variant==='full'?segment:-1}
      onExpand={index=>{setPrevious(map);setSegment(typeof map==='number'?map+Math.max(0,index):index);setMap('full');}} onClose={()=>{setMap(variant==='full'?previous:null);setPrevious(null);}}/></Suspense>;
  }
  if(map==='full')return <dialog ref={dialog} className="tp-big-map" aria-label={uiText('全屏地图')} onCancel={()=>{setMap(previous);setPrevious(null);}}>{mapPanel('full')}</dialog>;
  return <div className={'tp-columns'+(map==='side'?' tp-map-open':'')}>
    <section className="trip-paper tp-timeline">
      <div className="tp-head"><h2>{uiText('行程时间线')}</h2><div className="trip-actions">
        {data.serviceSearch&&<button className="button primary" disabled={disabled} onClick={search}><Icon name="spark" size={15}/>{uiText('查班次·出方案')}</button>}
        <button className="trip-text" onClick={edit}><Icon name="edit" size={15}/>{uiText('调整行程')}</button>
        <button className="button" onClick={event=>{
          if(map==='side')setMap(null);
          else{setSegment(-1);setPrevious(null);setMap((event.currentTarget.closest('.tp-columns')?.clientWidth??0)<680?'full':'side');}
        }}><Icon name="compass" size={16}/>{map==='side'?uiText('收起地图'):uiText('展开地图')}</button></div></div>
      <TripBooking key={plan.id} entries={data.access==='shared'?undefined:data.entries} orders={orders} archive={data.access==='shared'?undefined:data.archive} plan={plan} disabled={disabled} refresh={quote}/>
      <TripGuides key={plan.id+plan.version} plan={plan} disabled={disabled}/>
      <ol>{plan.legs.map((leg,i)=>{
        const row=times.rows[i],order=leg.entry&&data.entries.find(e=>e.id===leg.entry?.id);
        const mismatch=leg.entry&&(!order||order.updatedAt!==leg.entry.updatedAt||!groupableTrip(order));
        const hits=!leg.entry&&possibleOrders(plan,i,data.entries);
        const mode=leg.mode;
        return <li key={i}>
          <div className="tp-stop">
            <time>{when(row.depart,plan.date)}</time>
            <span className={'tp-kind tp-'+mode}>{mode}</span>
            <div className="tp-where"><h3>{row.from} → {leg.to}</h3>
              <small>{row.arrive?when(row.arrive,plan.date)+uiText(' 预计到达'):uiText('在途时间待确认')}{leg.buffer?uiText(' · 提前 ')+leg.buffer+uiText(' 分钟'):''}{row.metro==='included'?uiText(' · 已计入上段'):row.cost!==null?' · '+(row.mapped?(leg.transfer?.international?uiText('境外接驳估算 '):uiText('地图参考价 ')):row.metro?uiText('预估 '):'')+money(row.cost):''}</small>
              {leg.at&&<small>{leg.ticket?uiText('已选班次'):uiText('固定出发')}{row.margin!==null?uiText(' · 余量 ')+row.margin+uiText(' 分钟'):''}</small>}
              {order&&<small>{order.title} · {order.booking?.status||uiText('原单已关联')}</small>}
              {hits&&hits.length>0&&<button className="trip-text" onClick={edit}>{uiText('核对 ')}{hits.length}{uiText(' 条可能相符的订单')}</button>}
            </div>
            {leg.entry?<button className={'tp-linked'+(mismatch?' tp-alert':'')} onClick={mismatch?edit:orders}>{mismatch?uiText('待核对'):uiText('已关联')}</button>:
              transferModes.includes(mode)?<button className="trip-text" onClick={()=>{setSegment(i);setPrevious(null);setMap('full');}}>{uiText('看路线')}</button>:
              <button className="button primary tp-buy" aria-label={uiText('去比价 · 第 ')+(i+1)+uiText(' 段')} onClick={()=>quote(i)}>{uiText('去比价')}</button>}
          </div>
          {leg.ticket&&<TicketInfo ticket={leg.ticket} compact/>}
          {leg.hotel&&<HotelInfo leg={leg}/>}
          {row.metro==='through'&&<p className="tp-help">{uiText('按连续站内换乘估算，含下一段地铁，实际以进出站计费为准。')}</p>}
          {leg.detail&&<p className="tp-help">{leg.detail}</p>}
          <div className="tp-pause">
            <span>{row.stay>0?uiText('停留 ')+(row.stay>=1440?Math.floor(row.stay/1440)+uiText(' 天 '):'')+(row.stay%1440?row.stay%1440+uiText(' 分钟'):'')+(row.leave?' · '+when(row.leave,plan.date)+uiText(' 结束'):''):''}</span>
            <button className="trip-text" aria-label={uiText('小地图 · ')+leg.to} aria-expanded={map===i} onClick={()=>setMap(map===i?null:i)}><Icon name="pin" size={13}/>{map===i?uiText('收起'):uiText('小地图')}</button>
          </div>
          {map===i&&mapPanel('mini')}
        </li>;
      })}</ol>
      <div className="tp-head tp-bottom"><small>{uiText('草案时间需按实际班次复核，原订单不受调整影响。')}</small>
        <button className="trip-text" disabled={disabled} onClick={remove}>{uiText('删除计划')}</button></div>
    </section>
    {map==='side'?<aside>{mapPanel('side')}</aside>:<aside className="tp-side">
      <section className="trip-paper tp-budget">
        <div className="tp-head"><h2>{plan.legs.some(l=>l.mode==='住宿')?uiText('行程预算与费用'):uiText('交通预算与费用')}</h2><small>{plan.people}{uiText(' 人合计')}</small></div>
        <div className="tp-total"><strong>{times.missing===plan.legs.length?uiText('待核价'):(times.missing||times.unconfirmed?uiText('已知 '):times.estimated>0||times.reference||times.rows.some(r=>r.metro||r.mapped)?uiText('参考 '):'')+money(times.subtotal)}</strong>{plan.budget!==null?' / '+money(plan.budget):''}</div>
        {!!plan.budget&&<progress max={plan.budget} value={Math.min(times.subtotal,plan.budget)} aria-label={uiText('已知费用占预算比例')}/>}
        {Array.from(summary,([key,value])=><div className="tp-head" key={key}><span>{key}</span><b>{money(value)}</b></div>)}
        {times.mapCost>0&&<small>{uiText('地图估算合计 ')}{money(times.mapCost)}{uiText('，已包含在小计内，实际费用以乘车时为准。')}</small>}
        {times.rows.some(r=>r.reference)&&<small>{uiText('票面价按人数估算，未核实的行李和税费未计入。')}</small>}
        {!!times.added&&<div className="tp-head"><span>{uiText('已补录附加费用')}</span><b>{money(times.added)}</b></div>}
        {!!times.unconfirmed&&<small>{uiText('还有 ')}{times.unconfirmed}{uiText(' 项附加费用待核，未计入小计。')}</small>}
        {!!times.missing&&<small>{uiText('还有 ')}{times.missing}{uiText(' 段费用未知，未计入小计。')}</small>}
      </section>
      {data.archive&&data.access!=='shared'&&data.serviceSearch&&<TripAlerts key={data.archive+plan.id+plan.version} plan={plan} schedule={times}
        archive={data.archive} rooms={!!data.hotelSearch} active={active&&!disabled} search={search} edit={edit}/>}
      <section className="tp-advice">
        <h2><Icon name="spark" size={17}/>{uiText('小舱提示')}</h2>
        {data.serviceSearch&&plan.legs.some(l=>!l.entry&&!l.ticket&&['飞机','高铁','火车'].includes(l.mode))&&<><p>{uiText('按现有路线查询航班、车次和票面价，比较接驳与预计抵达时间。')}</p><button disabled={disabled} className="trip-text" onClick={search}>{uiText('直接生成方案 →')}</button></>}
        {times.rows.some(r=>r.stale)&&<p className="tp-alert">{uiText('接驳估价已过期或条件有变，请重新核对。')}</p>}
        {plan.legs.some(l=>l.hotel&&serviceExpired(l.hotel))&&<p className="tp-alert">{uiText('房价已过期，请重新查询住宿。')}</p>}
        {plan.legs.some(l=>l.ticket&&serviceExpired(l.ticket))&&<p className="tp-alert">{uiText('公开票价已过期，已从小计中移除。请重新查班次核价。')}</p>}
        {times.warnings.map(m=><p className="tp-alert" key={m}>{m}</p>)}
        {times.unknown&&<p>{uiText('补齐在途时间后才能检查全部衔接。')}</p>}
        {!times.unknown&&times.left!==null&&times.left>=0&&<p>{uiText('预计比最晚抵达时间早 ')}{times.left}{uiText(' 分钟。')}</p>}
        {advice?<><p>{advice.message}</p><button className="trip-text" onClick={()=>quote(advice.i)}>{uiText('查看报价 →')}</button></>:
          !times.warnings.length&&<p>{uiText('购票前请先核对相邻票段的余量、行李和退改条款。')}</p>}
        {times.warnings.length>0&&<button className="trip-text" onClick={edit}>{uiText('调整时间 →')}</button>}
      </section>
    </aside>}
  </div>;
}
