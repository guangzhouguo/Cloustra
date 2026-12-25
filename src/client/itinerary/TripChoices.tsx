import {interfaceLanguage, uiText} from '../language';
import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import {planTitle,schedulePlan,ticketMode,type TripPlan} from '../../shared/trip-plan';
import {fareVariantKey} from '../../shared/trip-charges';
import {bookingUrl,serviceExpired,serviceKey,serviceMinutes,type ServiceOffer,type TicketChoice,type TravelResponse} from '../../shared/trip-services';
import {localMinute,localStamp} from '../../shared/trip-airports';
import type {HotelOffer,HotelResult} from '../../shared/trip-hotels';
import {hotelGroup} from './stays';
import {HotelChoices} from './HotelChoices';
import {TravelSources} from './TravelSources';
import {pickupPeers} from './shared-pickup';
import {TransferEditor,type TransferEdit} from './TransferEditor';
import {permittedOffer} from './travel-rules';
import {priorities} from '../../shared/trip-preferences';
import {Icon} from '../icons';
import {transferId} from './transfer-queries';
import {TripGuides} from './TripGuides';
import {flightCheckout,sameAirport} from './booking-options';
import {TripBooking} from './TripBooking';
import {tripScope} from './strategy-comparison';
import {StrategyCards} from './StrategyCards';
import {transferFor,queryFor,type Choice,type Priority} from './service-plans';
import {quoteSites} from './quote-sources';
import {searchKey} from '../../shared/trip-services';
import {ChargeEditor,type ChangeCharge} from './ChargeEditor';
import './trip-choices.css';

const MapPanel=lazy(()=>import('./TripRouteMap'));
const money=(v:number)=>'¥'+v.toLocaleString(interfaceLanguage(),{maximumFractionDigits:2});
const duration=(m:number)=>[m>=60?Math.floor(m/60)+'小时':'',m%60?m%60+'分':''].join('')||'0分';
const time=(s:string,day:string)=>s?(s.startsWith(day)?s.slice(11):s.slice(5).replace('T',' ')):'待确认';
const clock=(s:string)=>new Date(s).toLocaleTimeString(interfaceLanguage(),{hour:'2-digit',minute:'2-digit'});
const delta=(days:number)=>days?' '+(days>0?'+':'')+days+'天 ':'';
function breakdown(plan:TripPlan,rows:ReturnType<typeof schedulePlan>['rows']){
  const parts=new Map<string,number>();
  rows.forEach((r,i)=>{
    if(r.cost===null||!r.cost)return;
    const mode=plan.legs[i].mode,key=mode==='住宿'?'住宿':mode==='门票'?'门票':ticketMode(mode)?'机票及车票':'接驳等';
    const group=mode==='住宿'&&r.estimated?'住宿按起价估算':r.estimated&&plan.legs[i].ticket?.offer.foreign?'机票按汇率估算':key;
    parts.set(group,(parts.get(group)??0)+r.cost);
  });
  return [...parts].map(([key,cost])=>key+' '+money(cost)).join(' · ');
}
function counter(plan:TripPlan){
  const t=schedulePlan(plan);
  if(t.missing&&!t.subtotal)return '待查价';
  return (t.missing||t.unconfirmed?'已知 ':t.estimated>0||t.reference||t.rows.some(r=>r.metro)?'参考 ':'')+money(t.subtotal);
}
function ServiceLink({ticket,train,expired}:{ticket:TicketChoice;train:boolean;expired:boolean}){
  const {offer,query:q}=ticket;
  const direct=offer.url.startsWith('https://m.ly.com/ft/touch/book15')||offer.url.startsWith('https://router.feizhu.com/');
  const stale=direct&&(expired||!flightCheckout(q,offer));
  const href=train||stale?quoteSites(q.mode,q.from,q.to,q.date,[])[0].url:offer.url;
  return bookingUrl(href)?<a className="trip-text" href={href} target="_blank" rel="noopener noreferrer">
    {train?uiText('去 12306'):stale?uiText('重新选航班'):offer.source==='TourMind'?uiText('去 Google 核对航线'):expired?uiText('重新核价'):offer.source.includes('Google')?uiText('查看搜索'):uiText('原站核价购票')} <Icon name="external" size={13}/></a>:null;
}
export function TicketInfo({ticket,compact=false}:{ticket:TicketChoice;compact?:boolean}){
  const {offer:o,query:q}=ticket;
  const train=q.mode!=='飞机',expired=serviceExpired(ticket);
  return <div className={'tc-ticket'+(compact?' tc-compact':'')}>
    <div className="tc-row"><b>{o.operator} · {o.number}</b>
      <strong>{expired?uiText('已过期'):o.price===null?uiText('待核价'):(o.foreign?uiText('约 '):'')+money(o.price)+(train?uiText(' 起'):'')+uiText(' / 人')}</strong></div>
    <div>{o.depart} {o.from} → {delta(o.days)}{o.arrive} {o.to} · {duration(serviceMinutes(o))}</div>
    {o.fromZone&&o.toZone&&o.fromZone!==o.toZone&&<small>{uiText('当地时间 · ')}{o.fromZone} → {o.toZone}</small>}
    <small>{o.seat}{!train&&' · '+(o.via||uiText('经停情况待核'))}{!train&&' · '+(o.taxIncluded?uiText('已含税'):o.taxIncluded===false?uiText('未含税'):uiText('税费待核'))}
      {!train&&' · '+(o.bag|| (q.bag?uiText('需托运，额度待核'):uiText('行李额度待核')))}</small>
    {o.foreign&&<small>{uiText('原价 ')}{o.foreign.amount.toLocaleString(interfaceLanguage())} {o.foreign.currency==='JPY'?uiText('日元'):o.foreign.currency}{uiText(' / 人 · ')}{o.foreign.rate?uiText('按 ')+o.foreign.asOf+uiText(' 参考汇率折算，计入估算（1 ')+o.foreign.currency+' ≈ ¥'+Number(o.foreign.rate.toPrecision(6))+'）':uiText('汇率待核，未计入全程费用')}</small>}
    {o.historical&&<small className="tp-alert">{uiText('历史参考 ')}{money(o.historical.price)}{uiText(' / 人 · 记录于 ')}{o.historical.seenOn}{uiText('，未计入本次预算，余票待核。')}</small>}
    {!compact&&<small>{o.policy||uiText('退改规则待核')}{q.people>1?' · '+q.people+uiText(' 人按单人价估算，请核实余量。'):''}</small>}
    <div className="tc-row"><small>{uiText(o.source)} · {new Date(ticket.checkedAt).toLocaleDateString(interfaceLanguage())} {clock(ticket.checkedAt)}{uiText(' 查询')}</small>
      <ServiceLink ticket={ticket} train={train} expired={expired}/></div>
  </div>;
}
type Props={archive?:string;amapPins?:boolean;onCharge?:ChangeCharge;provider?:'高德'|'百度';editTransfer:TransferEdit;onEstimate:(i:number,value:number|null)=>void;choices:Choice[];priority:Priority;onRank:(value:Priority)=>void;reply:TravelResponse;current:number;onSelect:(i:number)=>void;onSave:()=>void;
  onHotel:(i:number,group:HotelResult,offer:HotelOffer)=>void;onAsk:(text?:string)=>void;onRefresh:()=>void;disabled:boolean;onSwitch:(i:number,offer:ServiceOffer)=>void};
export function TripChoices({archive,amapPins,onCharge,choices,reply,provider,editTransfer,onEstimate,priority,onRank,current,onSelect,onSave,onAsk,onRefresh,disabled,onSwitch,onHotel}:Props){
  const panel=useRef<HTMLElement>(null);
  useEffect(()=>{panel.current?.scrollIntoView({block:'start'});},[reply.results]);
  const [showMap,setMap]=useState(false),[,advance]=useState(0);
  useEffect(()=>{
    const transfers=choices.flatMap(c=>c.draft.legs.flatMap(l=>l.transfer?.checkedAt?[{checkedAt:l.transfer.checkedAt}]:[]));
    const timers=[...new Set([...reply.results,...reply.hotels??[],...transfers].map(r=>Date.parse(r.checkedAt)+900000-Date.now()+30))].filter(t=>t>0&&t<910000)
      .map(t=>setTimeout(()=>advance(n=>n+1),t));
    return ()=>timers.forEach(clearTimeout);
  },[reply,choices]);
  const choice=choices[current];if(!choice)return null;
  const plan=choice.draft,t=schedulePlan(plan),day=plan.date;
  const weather=reply.weather;
  const scope=tripScope(plan);
  const canChooseStop=!!provider&&plan.legs.some((_,i)=>{
    const q=t.rows[i].cost===null&&transferFor(plan,i,provider,t.rows[i]);
    return q&&reply.transferIssues?.some(v=>v.endpoint&&v.candidates?.length&&transferId(v.query)===transferId(q));
  });
  const requested=new Set(plan.legs.flatMap((_,i)=>{const q=queryFor(plan,i);return q?[searchKey(q)]:[];}));
  const notices=[...new Set([...choice.notes,...reply.results.filter(r=>r.offers.length&&requested.has(searchKey(r.query))).flatMap(r=>r.notices)])];
  return <section ref={panel} className="tc-compare" aria-label={uiText('方案对比')}>
    <header className="tc-row tc-compare-heading">
      <h3>{uiText('方案对比 · ')}{choices.length}{uiText(' 套')}</h3>
      <div className="tc-row">
        {choices.length>1&&<select aria-label={uiText('筛选方案')} value={priority} disabled={disabled} onChange={e=>onRank(e.target.value as Priority)}>
          {priorities.map(k=><option key={k} value={k}>{k==='费用优先'?uiText('价格优先'):uiText(k)}</option>)}
        </select>}
        <button type="button" className="trip-text" disabled={disabled} onClick={onRefresh}>{uiText('重新查询')}</button>
      </div>
    </header>
    <StrategyCards choices={choices} current={current} onSelect={onSelect} disabled={disabled}/>
    <div className="tc-summary tc-selected">
      <header className="tc-row">
        <b>{uiText('方案 ')}{String.fromCharCode(65+current)} · {plan.start}{uiText(' 出发 → ')}{time(t.arrival,day)}{uiText(' 抵达')}</b>
        <button className="trip-text" onClick={()=>setMap(!showMap)}>{showMap?uiText('收起路线'):uiText('查看路线')}</button>
      </header>
      {t.warnings.map(w=><p key={w} className="tp-alert">{w}</p>)}
      {t.subtotal>0&&<small>{breakdown(plan,t.rows)}{plan.people>1?' · '+(t.missing||t.unconfirmed?uiText('已知部分'):'')+uiText('人均 ')+money(t.subtotal/plan.people):''}</small>}
      {plan.legs.map((leg,i)=>leg.hotel&&<small key={i}>{uiText('住宿 · ')}{leg.hotel.offer.name}</small>)}
      <TripBooking key={'book-'+current} plan={plan} market={reply} archive={archive} disabled={disabled} refresh={onRefresh}/>
      <TripGuides key={'guide-'+plan.id+'-'+scope} plan={plan} disabled={disabled} onAsk={onAsk}/>
      {onCharge&&<ChargeEditor key={'charges-'+current} plan={plan} times={t} change={onCharge} disabled={disabled}/>}
      {t.missing>0&&<details key={current} className="tc-gaps">
        <summary>{uiText('小计未含 ')}{t.missing}{uiText(' 段费用，')}{canChooseStop?uiText('选上下车点补查'):uiText('查看原因并补充')}</summary>
        {plan.legs.map((leg,i)=>{
          const row=t.rows[i];
          if(row.cost!==null)return null;
          const q=transferFor(plan,i,provider,row);
          const issue=q&&reply.transferIssues?.find(v=>transferId(v.query)===transferId(q));
          const note=choice.notes.find(n=>n.startsWith('第 '+(i+1)+' 段 · '))?.split(' · ').slice(1).join(' · ');
          const reason=issue?.reason||note||(row.stale||leg.ticket&&serviceExpired(leg.ticket)||leg.hotel&&serviceExpired(leg.hotel)
            ?'报价已过期，请重新查询。':leg.entry?'请核对关联订单金额。':leg.mode==='住宿'?'请核对入住日期、房量和每晚限价。':
            ticketMode(leg.mode)?'未查到可用票价，请核对日期、站点和班次。':
            q?'请核对上下车点并重查，或补充全员估价。':'请核实本段费用。');
          return <div key={i}>
            <button type="button" className="trip-text" onClick={()=>{
              const target=panel.current?.querySelector<HTMLElement>('[data-leg="'+i+'"]');
              target?.focus({preventScroll:true});target?.scrollIntoView({block:'start'});
            }}>{uiText('第 ')}{i+1}{uiText(' 段 · ')}{uiText(leg.mode)}　{q?.from??row.from} → {q?.to??leg.to} ↘</button>
            <small>{uiText(reason)}</small>
          </div>;
        })}
      </details>}
      {plan.legs.some(l=>l.hotel?.offer.kind==='reference')&&<small className="tp-alert">{uiText('住宿按每晚起价估算，实际总价及余房待核。')}</small>}
      <details className="tc-notices">
        <summary>{uiText('路线与查价说明')}{notices.length?' · '+notices.length+uiText(' 项提示'):''}</summary>
        <p>{planTitle(plan)}</p>
        {choice.adjusted?<small>{uiText('已按手动调整重算，请核对班次、接驳和费用。')}</small>:<p>{choice.option.reason}</p>}
        {(!t.missing||t.subtotal>0)&&<small>{uiText('查询报价及关联费用 ')}{money(t.quoted)}{uiText(' · 估算 ')}{money(t.estimated)}{t.mapCost>0?uiText('（含地图 ')+money(t.mapCost)+'）':''}{t.added?uiText(' · 补录 ')+money(t.added):''}</small>}
        <small>{uiText('用时包含换乘与候车，扣除住宿和停留。房费按全程房间数和晚数合计。舒适度考虑换乘、夜间出行、步行和中转余量。同类直达班次也会比较实际在途时间。如有缺价，价格优先只比较缺价路段相同的已知小计。')}</small>
        {notices.map(n=><p key={n} className="tp-alert">{n}</p>)}
      </details>
      {showMap&&<Suspense fallback={uiText('正在加载地图…')}><MapPanel variant="full" places={[plan.origin,...plan.legs.map(l=>l.to)]} onClose={()=>setMap(false)} onExpand={()=>{}}/></Suspense>}
      {weather&&plan.legs.some(l=>l.to.includes(weather.place)||l.to===reply.results.at(-1)?.query.to)&&weather.date===(t.arrival.slice(0,10)||day)?<small>{weather.place} · {weather.description} · {weather.low}{uiText(' 至 ')}{weather.high}℃{weather.rain!==null?uiText(' · 最高降水概率 ')+weather.rain+'%':''} · <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a></small>:
        null}
      {reply.results.some(r=>Date.now()-Date.parse(r.checkedAt)>=900000)&&<p className="tp-alert">{uiText('公开票价已过期，重新查询后可换班。')}</p>}
    </div>
    <ol className="tc-route">{plan.legs.map((leg,i)=>{
      const row=t.rows[i],q=queryFor(plan,i);
      const group=q&&reply.results.find(r=>searchKey(r.query)===searchKey(q));
      const options=group?.offers.filter(o=>permittedOffer(plan,i,o))??[],selected=leg.ticket?.offer;
      const earliest=(row.departAt??-Infinity)-(row.margin??0);
      const tooEarly=(o:ServiceOffer)=>localMinute(o.date+'T'+o.depart,row.fromZone)<earliest;
      const expired=group&&Date.now()-Date.parse(group.checkedAt)>=900000;
      const service=selected&&serviceKey(selected),variant=selected&&fareVariantKey(selected);
      const selectedIndex=options.findIndex(o=>serviceKey(o)===service&&fareVariantKey(o)===variant);
      const other=selected?options.filter(o=>serviceKey(o)===service&&fareVariantKey(o)!==variant&&
        (q?.mode==='飞机'?sameAirport(o.from,selected.from)&&sameAirport(o.to,selected.to):o.source!==selected.source)):[];
      const terms=(o:ServiceOffer)=>q?.mode==='飞机'&&o.price!==null&&!expired?
        (o.taxIncluded?' · 含税':o.taxIncluded===false?' · 未含税':' · 税费待核')+
        (o.bag?' · '+o.bag:q.bag?' · 托运待核':''):'';
      const start=row.depart&&leg.buffer?localStamp(row.departAt!-leg.buffer,row.fromZone):'';
      const airport=plan.legs[i-1]?.mode==='飞机';
      const transfer=airport&&leg.mode==='飞机'&&row.depart&&t.rows[i-1].arrive?row.departAt!-t.rows[i-1].arriveAt!:null;
      const lodging=hotelGroup(plan,i,reply);
      const terminal=(place?:string)=>place?.match(/\bT\d[A-Z]?$/i)?.[0];
      const arrivalGate=terminal(plan.legs[i-1]?.ticket?.offer.to),departureGate=terminal(selected?.from);
      return <li key={i} data-leg={i} tabIndex={-1}>
        <div className="tc-row"><b>{time(row.depart,day)}　{uiText(leg.mode)}</b><small>{leg.entry?uiText('原单已关联'):row.mapped?(leg.transfer?.international?uiText('公开费率估算 '):uiText('地图参考 '))+money(row.cost!):row.metro==='included'?uiText('已计入上段地铁'):row.metro?uiText('两段地铁估算 ')+money(row.cost!):row.room!==null&&row.estimated?uiText('按房价起价估算 ')+money(row.cost!):row.reference||row.room!==null?uiText('全员参考 ')+money(row.cost!):row.cost!==null?uiText('全员 ')+money(row.cost):uiText('费用待核')}</small></div>
        <h4>{leg.mode==='住宿'&&row.from===leg.to?leg.hotel?.offer.name??leg.to:row.from+' → '+leg.to}</h4>
        {!leg.entry&&['打车','地铁','公交','机场巴士'].includes(leg.mode)&&
          <TransferEditor peers={i===0&&provider?pickupPeers(choices,current).length:0} archive={archive} amapPins={amapPins} key={JSON.stringify([archive,current,row.from,leg.to,leg.pickup,leg.dropoff,leg.mode,plan.legs[i-1]?.hotel?.offer.name,plan.legs[i+1]?.hotel?.offer.name])} plan={plan} i={i} provider={provider} reply={reply} disabled={disabled} edit={editTransfer} onEstimate={value=>onEstimate(i,value)}/>}
        {!leg.entry&&!ticketMode(leg.mode)&&leg.mode!=='住宿'&&leg.mode!=='步行'&&(row.cost===null||leg.estimate!==null)&&
          <label className="tc-cost">{uiText('全员估价（元）')}<input type="number" min="0" max="10000000" step="0.01" placeholder={uiText('可补充')} value={leg.estimate??''} disabled={disabled}
              onChange={e=>{if(e.target.validity.valid)onEstimate(i,e.target.value===''?null:Number(e.target.value));}}/>
          </label>}
        {row.wait>0&&<small>{uiText('另计候车 ')}{row.wait}{uiText(' 分钟，已包含在到达时间内。')}</small>}
        {row.stale&&<small className="tp-alert">{uiText('地图估价已失效，请重查本段。')}</small>}
        {start&&<small>{time(start,day)}{uiText(' 开始')}{leg.mode==='飞机'?uiText('值机与安检'):airport?uiText('下机、提取行李和接驳'):ticketMode(leg.mode)?uiText('进站换乘'):uiText('接驳准备')}{uiText(' · 预留 ')}{leg.buffer}{uiText(' 分钟')}</small>}
        {transfer!==null&&transfer>=0&&<small>{uiText('转机间隔 ')}{duration(transfer)}
          {arrivalGate&&departureGate&&arrivalGate!==departureGate&&<b className="tp-alert">{uiText(' · 需换航站楼 ')}{arrivalGate} → {departureGate}</b>}
          <br/>{uiText('分段查价，未确认联程保障。请核实航站楼、行李直挂和重新值机要求。')}</small>}
        {ticketMode(leg.mode)==='高铁'&&!leg.entry&&<small>{uiText('铁路查询覆盖 G、D、C 直达车次，起价及余票以 12306 为准。')}</small>}
        {leg.mode==='火车'&&!leg.entry&&<small>{uiText('含普速和动车组列车，席位及余票以 12306 为准。')}</small>}
        {leg.ticket?<TicketInfo ticket={leg.ticket}/>:<small>{row.arrive?time(row.arrive,day)+uiText(' 预计到达 · 在途 ')+duration(leg.travel!):uiText('在途时间待确认')}{!leg.entry&&ticketMode(leg.mode)?uiText(' · 规划估时，尚未匹配班次'):''}</small>}
        {leg.lodging&&<HotelChoices leg={leg} group={lodging} disabled={disabled} onSelect={offer=>{if(lodging)onHotel(i,lodging,offer);}}/>}
        {!!row.extras.due.length&&<small>{uiText('附加费用')}{row.extras.added?uiText('已计入 ')+money(row.extras.added):''}{row.extras.unconfirmed?' · '+row.extras.unconfirmed+uiText(' 项待核'):uiText(' · 已确认')}</small>}
        {leg.detail&&<p>{leg.detail}{leg.detail.startsWith('拉萨机场大巴')&&<> <a href="https://www.xizang.gov.cn/zmhd/hygq/202602/t20260210_524341.html" target="_blank" rel="noreferrer">{uiText('出行指南')}</a></>}{leg.detail.startsWith('南京大学交通指引')&&<> <a href="https://www.lamda.nju.edu.cn/conf/mla26/map.html" target="_blank" rel="noreferrer">{uiText('来源')}</a></>}</p>}
        {row.metro==='through'&&<small>{uiText('按连续站内换乘预估 ¥12 / 人，含下一段地铁。')}<a href="https://im.nju.edu.cn/_mediafile/im/_upload/article/files/9e/d3/4fcd1c194871b2d78abe9f993ffe/652a1f07-c306-4e4a-99e7-7d1e0103442c.pdf#page=5" target="_blank" rel="noreferrer">{uiText('南京大学交通参考')}</a>{uiText(' · 实际按进出站计费。')}</small>}
        {row.stay>0&&<small>{uiText('停留 ')}{duration(row.stay)} · {time(row.leave,day)}{uiText(' 结束')}</small>}
        {row.margin!==null&&<small>{uiText('扣除预留后余量 ')}{row.margin}{uiText(' 分钟')}</small>}
        {other.map(o=><div className="tc-row" key={fareVariantKey(o)}><span>{uiText('同班 · ')}{uiText(o.source)} {expired?uiText('价格已过期'):o.price?(o.foreign?uiText('约 '):'')+money(o.price)+(q?.mode!=='飞机'?uiText(' 起'):'')+uiText('/人'):o.historical?uiText('历史 ')+money(o.historical.price)+uiText(' · 待核价'):uiText('待核价')} · {o.seat}{terms(o)}</span>
          <button disabled={disabled||expired} className="trip-text" onClick={()=>onSwitch(i,o)}>{uiText('查看这份报价')}</button></div>)}
        {options.length>0&&<label className="tc-picker">{uiText('本段可查班次与价格 · ')}{options.length}{uiText(' 条')}<select disabled={disabled||expired} aria-label={uiText('第 ')+(i+1)+uiText(' 段换班')} value={selectedIndex<0?'':String(selectedIndex)}
            onChange={e=>{if(e.target.value!=='')onSwitch(i,options[Number(e.target.value)]);}}>
            <option disabled value="">{uiText('查看其他时段')}</option>
            {options.map((o,j)=><option value={j} key={j} disabled={tooEarly(o)}>{tooEarly(o)?uiText('预留不足 · '):''}{o.depart}–{o.arrive}{delta(o.days)} · {o.number} · {expired?uiText('价格已过期'):o.price?(o.foreign?uiText('约 '):'')+money(o.price)+(q?.mode!=='飞机'?uiText(' 起'):'')+uiText('/人'):o.historical?uiText('历史 ')+money(o.historical.price)+uiText(' · 待核价'):uiText('待核价')} · {uiText(o.source)}{terms(o)}</option>)}
          </select></label>}
        {!leg.entry&&(ticketMode(leg.mode)||['住宿','门票'].includes(leg.mode))&&<details className="tc-notices">
          <summary>{uiText('查价来源与比价网站')}</summary>
          <TravelSources providers={group?.providers}/>
          <div className="tc-sites">{quoteSites(ticketMode(leg.mode)??leg.mode,row.from,leg.to,row.depart.slice(0,10),[],leg.lodging&&{...leg.lodging,people:plan.people}).map(s=><a key={s.url} href={s.url} target="_blank" rel="noopener noreferrer">{s.name} ↗</a>)}</div>
        </details>}
      </li>;
    })}</ol>
    <footer className="tc-summary">
      <div className="tc-row"><b>{plan.people}{uiText(' 人 · ')}{counter(plan)}</b>{plan.budget!==null&&<small>{uiText('预算 ')}{money(plan.budget)}</small>}</div>
      <small>{t.missing?uiText('还有 ')+t.missing+uiText(' 段费用未计入。'):''}{uiText('公开票价和房价保留 15 分钟，税费、行李、余票及接驳时间请在原站确认。保存方案不会下单。')}</small>
      <div className="tc-row"><button type="button" className="trip-text" disabled={disabled} onClick={()=>onAsk()}>{uiText('继续让小舱调整')}</button>
        <button type="button" className="button primary" onClick={onSave} disabled={disabled}>{t.warnings.length?uiText('保留冲突并保存此方案'):uiText('采用并保存此方案')}</button></div>
    </footer>
  </section>;
}
