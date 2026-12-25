import {interfaceLanguage, uiText} from '../language';
import {useState,useSyncExternalStore,type MouseEvent} from 'react';
import {computerStorageKey,isPairedRoomAccess} from '../computer-scope';
import type {TripEntry} from '../../shared/itinerary';
import {possibleOrders} from './planning';
import {Icon} from '../icons';
import type {TripPlan} from '../../shared/trip-plan';
import type {TravelResponse} from '../../shared/trip-services';
import {checkoutDelta,reservations,type Reservation} from './booking-options';
import './trip-booking.css';

const event='cloustra:reservation-marks';
function watch(refresh:()=>void){
  window.addEventListener('storage',refresh);
  window.addEventListener(event,refresh);
  return ()=>{window.removeEventListener('storage',refresh);window.removeEventListener(event,refresh);};
}
function read(key?:string){
  try{return key?localStorage.getItem(key):null;}catch{return null;}
}
function marks(value:string|null){
  if(!value||value.length>20000)return [];
  try{
    const list:unknown=JSON.parse(value);
    if(Array.isArray(list))return list.filter((v):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)).slice(0,200);
  }catch{/* Invalid local data is never an order. */}
  return [];
}
const markKey=(archive?:string)=>archive&&/^[a-f0-9]{64}$/.test(archive)&&!isPairedRoomAccess()?
  computerStorageKey('cloustra.travel.reservations.v1.'+archive):undefined;

// Markers include a segment index. Only map the very same, unedited ticket
// or hotel moved by the insertion. Commit after the host accepts the plan.
export function prepareSplitMarks(archive:string|undefined,plan:TripPlan,index:number,next:TripPlan){
  const key=markKey(archive);
  if(!key||plan.id!==next.id||plan.people!==next.people||next.legs.length!==plan.legs.length+1)return;
  const saved=marks(read(key));
  if(!saved.length)return;
  const updated=reservations(next),shift=new Map<string,string>();
  for(const item of reservations(plan)){
    const i=item.index;
    if(i<index||!item.marker||!saved.includes(item.marker))continue;
    if(i===index)throw Error('这段机票已标记为自行预订，请先到预订清单核对。');
    const prior=plan.legs[i],moved=next.legs[i+1];
    const marker=updated.find(v=>v.index===i+1)?.marker;
    if(marker&&prior.ticket===moved.ticket&&prior.hotel===moved.hotel)shift.set(item.marker,marker);
  }
  if(!shift.size)return;
  return ()=>{
    if(markKey(archive)!==key)return;
    try{
      const current=marks(read(key));
      if(current.some(v=>shift.has(v))){
        localStorage.setItem(key,JSON.stringify([...new Set(current.map(v=>shift.get(v)??v))]));
        window.dispatchEvent(new Event(event));
      }
    }catch{return '部分本机预订标记未能同步，请核对预订清单。';}
  };
}
const money=(v:number)=>'¥'+v.toLocaleString(interfaceLanguage(),{maximumFractionDigits:2});
function CheckoutCheck({item,verify}:{item:Reservation;verify:()=>boolean}){
  const [amount,edit]=useState(''),[stale,warn]=useState(false);
  if(item.expired||item.reference===null||!item.marker)return null;
  const delta=checkoutDelta(amount,item.reference);
  const label=item.mode==='住宿'?'所有房间、全部晚数':'本段全部乘客';
  const basis=item.startingRate?'房费起价':item.pendingFees?'已知小计':'本段参考价';
  return <div className="tb-verify">
    <label>{uiText('核对平台应付总额')}<input aria-label={uiText('第 ')+(item.index+1)+uiText(' 段平台应付总额')} placeholder={uiText('人民币')} inputMode="decimal" autoComplete="off"
        maxLength={10} value={amount} onChange={e=>{edit(e.target.value);warn(!verify());}}/>
    </label>
    <small>{uiText(label)}{uiText('，含税费')}{item.mode==='飞机'?uiText('和行李费'):item.mode==='住宿'?uiText('，请核对分店、房型与取消条件'):''}{uiText('。金额仅用于本页核对。')}</small>
    {amount&&<small role="status">{stale?uiText('报价已更新或过期，请重新核价。'):delta===undefined?uiText('请填写正数金额，最多两位小数。'):
      uiText('与')+basis+uiText('相比')+(delta===0?uiText('金额相同'):(delta>0?uiText('多付 '):uiText('少付 '))+money(Math.abs(delta)))+
      (item.pendingFees||item.startingRate?uiText('，原价有待核项，请核对费用明细。'):uiText('，请核对余量和退改条件。'))}</small>}
  </div>;
}

type Props={plan:TripPlan;entries?:TripEntry[];orders?:()=>void;archive?:string;market?:TravelResponse;disabled:boolean;refresh:(index:number)=>void};
export function TripBooking({plan,archive,market,disabled,refresh,entries,orders}:Props){
  const key=markKey(archive);
  const stored=marks(useSyncExternalStore(watch,()=>read(key),()=>null));
  const [checking,setChecking]=useState<string>();
  const [message,setMessage]=useState(''),[,tick]=useState(0);
  const items=reservations(plan,market);
  if(!items.length)return null;
  const marked=(item:Reservation)=>!!item.marker&&stored.includes(item.marker);
  const remaining=items.filter(v=>!marked(v)&&!v.linked&&!v.past);
  const names=[items.some(v=>v.mode!=='住宿')&&'订票',items.some(v=>v.mode==='住宿')&&'订酒店'].filter(Boolean);
  const requiresRefresh=remaining.find(v=>v.expired||!v.marker||v.reference===null);
  const tight=items.some((v,i)=>i>0&&v.mode==='飞机'&&items[i-1].mode==='飞机'&&items[i-1].index===v.index-1&&!plan.legs[v.index-1].stay);
  // Recheck on activation even if the computer was asleep across a price
  // expiry or departure. Never send the visitor to a different offer instead.
  function follow(e:MouseEvent<HTMLAnchorElement>,item:Reservation){
    const fresh=reservations(plan,market).find(x=>x.index===item.index);
    if(!fresh||fresh.past||fresh.expired!==item.expired||
      ![fresh.target,fresh.alternative].some(link=>link?.url===e.currentTarget.getAttribute('href'))){
      e.preventDefault();
      tick(n=>n+1);
      setMessage('预订条件已变，请重新核对日期和价格。');
    }
  }
  function mark(id:string,done:boolean){
    if(!key||disabled)return;
    try{
      const list=marks(read(key)).filter(k=>k!==id);
      if(done)list.unshift(id);
      if(list.length)localStorage.setItem(key,JSON.stringify(list.slice(0,200)));
      else localStorage.removeItem(key);
      window.dispatchEvent(new Event(event));
      setMessage(done?'已在本机标记。订单状态请以预订平台为准。':'已撤销本机标记，平台订单不受影响。');
    }catch{setMessage('本机无法保存标记，请在预订平台核对订单。');}
  }
  async function copy(v:Reservation){
    const text=[v.title,v.when,v.terms].join(' · ');
    try{await navigator.clipboard.writeText(text);setMessage('已复制第 '+(v.index+1)+' 段预订条件。');}
    catch{setMessage(text);}
  }
  return <details className="tb-reserve" onToggle={e=>{if(e.currentTarget.open)tick(n=>n+1);else{setMessage('');setChecking(undefined);}}}>
    <summary>{names.join('、')}<span>{remaining.length?remaining.length+uiText(' 项待办'):uiText('查看预订清单')}</span></summary>
    <div className="tb-body">
      <div className="tb-line">
        <small>{uiText('在平台确认价格、余量及退改条件后再付款。打开页面不会下单。')}</small>
        {requiresRefresh&&<button className="trip-text" type="button" disabled={disabled} onClick={()=>refresh(requiresRefresh.index)}>{uiText('重新核价')}</button>}
      </div>
      {tight&&<small className="tp-alert">{uiText('分段机票请先核对全部航段的余位、转机时间和行李直挂条件。')}</small>}
      {items.map(v=>{
        const done=marked(v);
        const hits=!v.linked&&entries?.length?possibleOrders(plan,v.index,entries):[];
        const checkId=JSON.stringify([v.marker,v.source,v.reference,v.pendingFees,v.startingRate,v.terms]);
        const canCheck=!v.past&&!v.expired&&!done&&!v.linked&&v.marker&&v.reference!==null;
        return <section key={v.index} aria-label={uiText('第 ')+(v.index+1)+uiText(' 段预订')} className="tb-line">
          <div className="tb-product">
            <b>{uiText(v.mode)} · {v.title}</b>
            <small>{v.when} · {v.terms}</small>
            {hits.length>0&&<small className="tp-alert">{uiText('已有 ')}{hits.length}{uiText(' 条可能相符的订单，付款前请先核对，避免重复预订。')}{orders&&<button type="button" className="trip-text" disabled={disabled} onClick={orders}>{uiText('核对已有订单')}</button>}</small>}
            {v.linked?<small>{uiText('已关联订单，请在原平台核对状态。')}</small>:<>
              {v.past?<small>{uiText('出行时间已过')}</small>:v.expired?<small className="tp-alert">{uiText('原报价已过期，请重新核价。')}</small>:
                <small>{v.source&&v.source+' · '}{v.reference===null?uiText('价格待核'):uiText('本段全员参考 ')+money(v.reference)}</small>}
              {!done&&v.target&&<small>{v.target.hint}</small>}
              {!done&&!v.past&&!v.target&&<small>{uiText('请先补全地点和日期，再查询。')}</small>}
            </>}
          </div>
          {!v.linked&&<div className="tb-actions">
            {!done&&!disabled&&v.target&&<a className="tb-primary" href={v.target.url} onClick={e=>follow(e,v)} target="_blank" rel="noopener noreferrer">
              {v.target.title}<Icon name="external" size={13}/></a>}
            {done&&<b>{uiText('已自行预订')}</b>}
            {!done&&!disabled&&v.alternative&&<a href={v.alternative.url} onClick={e=>follow(e,v)} target="_blank" rel="noopener noreferrer">{v.alternative.title} ↗</a>}
            {canCheck&&<button type="button" disabled={disabled} className="trip-text" aria-expanded={checking===checkId}
              onClick={()=>setChecking(checking===checkId?undefined:checkId)}>{uiText('核对总额')}</button>}
            {!done&&<button type="button" className="trip-text" onClick={()=>void copy(v)}>{uiText('复制条件')}</button>}
            {key&&v.marker&&(!v.past||done)&&<button type="button" disabled={disabled} className="trip-text" onClick={()=>mark(v.marker!,!done)}>
              {done?uiText('撤销标记'):uiText('标记为已自行预订')}</button>}
          </div>}
          {canCheck&&!disabled&&checking===checkId&&<CheckoutCheck key={checkId} item={v} verify={()=>
            reservations(plan,market).some(fresh=>fresh.marker===v.marker&&!fresh.expired&&!fresh.past&&fresh.reference===v.reference)}/>}
        </section>;
      })}
      {key&&items.some(v=>v.marker)&&<small>{uiText('预订标记仅在本机保存，不代表平台已出票或确认入住。')}</small>}
      {message&&<small role="status">{uiText(message)}</small>}
    </div>
  </details>;
}
