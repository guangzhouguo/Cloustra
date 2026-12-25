import {interfaceLanguage, uiText} from '../language';
import {useState,useSyncExternalStore} from 'react';
import type {TripPlan,PlanLeg} from '../../shared/trip-plan';
import type {TransferQuery,TravelResponse} from '../../shared/trip-services';
import {allowed,rulesFor} from './travel-rules';
import {mapInput,pinProblem} from '../../shared/trip-map-pin';
import {changeStop,readStops,sameStop,stopKey,stopList,stopName,watchStops} from './saved-stops';
import {ForeignRide} from './ForeignRide';
import {canShareCheckout,canShareStop} from './hotel-transfer';
import {transferFor,hotelAddress} from './transfer-plans';
import {transferIssue} from './transfer-queries';

export type TransferEdit=(i:number,fields:Pick<PlanLeg,'mode'|'pickup'|'dropoff'>,lookup:boolean,includeReturn?:boolean,includeCheckout?:boolean,includePeers?:boolean)=>void;
export function canSharePickup(plan:TripPlan){
  const last=plan.legs.at(-1);
  return !!last&&plan.legs.length>1&&sameStop(last.to,plan.origin)&&canShareStop(last,'dropoff');
}
type Props={peers?:number;archive?:string;amapPins?:boolean;plan:TripPlan;i:number;reply:TravelResponse;provider?:TransferQuery['provider'];disabled:boolean;edit:TransferEdit;onEstimate:(v:number)=>void};
export function TransferEditor({peers=0,archive,amapPins,plan,i,reply,provider,disabled,edit,onEstimate}:Props){
  const leg=plan.legs[i],query=transferFor(plan,i,provider);
  const [includePeers,setIncludePeers]=useState(false);
  const [includeReturn,setIncludeReturn]=useState(false);
  const [includeCheckout,setIncludeCheckout]=useState(false);
  const [mode,setMode]=useState(leg.mode);
  const [start,setStart]=useState(leg.pickup??''),[end,setEnd]=useState(leg.dropoff??'');
  const [copied,info]=useState(''),[perCar,setPerCar]=useState('');
  const perCarValue=Number(perCar);
  const checkout=!!provider&&canShareCheckout(plan,i);
  const issue=query&&transferIssue(reply,query,!!leg.transfer,checkout?transferFor(plan,i+2,provider):undefined);
  const rules=rulesFor(plan,i),available=(['地铁','公交','机场巴士','打车'] as const).filter(m=>allowed(m,rules));
  const from=query?.from??(i?plan.legs[i-1].to:plan.origin),to=query?.to??leg.to;
  const field=(first:boolean)=><label>{first?uiText('上车点'):uiText('下车点')}
    <input maxLength={100} disabled={disabled} value={first?start:end} placeholder={first?from:to} onChange={e=>(first?setStart:setEnd)(e.target.value)}/>
  </label>;
  const fields={mode,pickup:mapInput(start),dropoff:mapInput(end)};
  const pins=provider==='高德'&&amapPins===true;
  const invalid=pinProblem(start,pins)??pinProblem(end,pins);
  const key=stopKey(archive);
  const saved=stopList(useSyncExternalStore(watchStops,()=>readStops(key),()=>null));
  const [message,notify]=useState('');
  const [manage,setManage]=useState(false);
  const previous=plan.legs[i-1],next=plan.legs[i+1];
  const originalFrom=stopName(i?previous.to:plan.origin,hotelAddress(previous));
  const originalTo=stopName(leg.to,next?.to===leg.to?hotelAddress(next):undefined);
  const share=i===0&&!!provider&&canSharePickup(plan);
  const sameLeg=share&&checkout&&i+2===plan.legs.length-1;
  const shareHotel=checkout&&includeCheckout;
  const changed=leg.mode!==mode||fields.pickup!==leg.pickup||fields.dropoff!==leg.dropoff;
  const choiceDisabled=disabled||!!invalid||changed;
  function store(name:string,place?:string){
    const ok=changeStop(archive,key,name,place);
    notify(!ok?'本机存储不可用，请核对浏览器的存储权限。':place?'已在本设备记住，之后仍由你确认使用。':'已从本设备删除，不影响已保存的行程。');
  }
  function submit(candidate:typeof fields){
    edit(i,candidate,!!provider,share&&includeReturn&&!!candidate.pickup,shareHotel&&!!candidate.dropoff,peers>0&&includePeers&&!!candidate.pickup);
  }
  function apply(first:boolean,value:string){
    if(choiceDisabled||!provider)return;
    const candidate={...fields,[first?'pickup':'dropoff']:value};
    if(pinProblem(candidate.pickup??'',pins)||pinProblem(candidate.dropoff??'',pins))return;
    submit(candidate);
  }
  function memory(first:boolean){
    const name=first?originalFrom:originalTo;
    const record=saved.find(r=>r.name===name)??saved.find(r=>sameStop(r.name,name));
    const stored=record?.place;
    const active=first?leg.pickup:leg.dropoff,role=first?'上车点':'下车点';
    if(!name||!key)return null;
    const remember=active&&active!==name&&stored!==active&&leg.transfer&&!issue?.endpoint;
    if(!remember&&!stored)return null;
    return <div className="tp-row">
      {remember&&<button type="button" className="trip-text" disabled={disabled||changed} onClick={()=>store(record?.name??name,active)}>
        {stored?uiText('更新'):uiText('记住')}{uiText('本机')}{role} · {active}</button>}
      {stored&&stored!==active&&provider&&!pinProblem(stored,pins)&&<button type="button" className="trip-text" disabled={choiceDisabled}
        onClick={()=>apply(first,stored)}>{uiText('使用常用')}{role}{uiText('并重查 · ')}{stored}</button>}
      {stored&&stored===active&&<small>{uiText('常用')}{role} · {stored}</small>}
      {record&&<button type="button" className="trip-text" disabled={disabled} onClick={()=>store(record.name)}>{uiText('忘记常用')}{role}</button>}
    </div>;
  }
  async function copy(){
    const text=(fields.pickup||from)+' → '+(fields.dropoff||to);
    try{await navigator.clipboard.writeText(text);info('已复制起终点');}catch{info(text);}
  }
  const vehicles=Math.max(plan.preferences?.cars??1,Math.ceil(plan.people/4));
  const t=leg.transfer;
  return <div className="tp-audit">
    {issue&&<small className="tp-alert">{uiText(issue.reason)}</small>}
    <ForeignRide archive={archive} plan={plan} i={i} disabled={disabled} onEstimate={onEstimate}/>
    {provider&&peers>0&&<label className="tp-check"><input type="checkbox" checked={includePeers} disabled={disabled}
      onChange={e=>setIncludePeers(e.target.checked)}/>{uiText('用此上车点补查另 ')}{peers}{uiText(' 套同起点方案')}</label>}
    {includePeers&&peers>0&&<small>{uiText('各方案按自己的时间和交通方式计价。')}{share&&includeReturn?uiText('同时补查符合条件的返程。'):''}{uiText('查不到或赶不上班次的方案保留原安排。')}</small>}
    {share&&<label className="tp-check"><input type="checkbox" checked={includeReturn} disabled={disabled}
      onChange={e=>{setIncludeReturn(e.target.checked);if(sameLeg)setIncludeCheckout(false);}}/>{uiText('同时用作返程下车点')}</label>}
    {checkout&&<label className="tp-check"><input type="checkbox" checked={includeCheckout} disabled={disabled}
      onChange={e=>{setIncludeCheckout(e.target.checked);if(sameLeg)setIncludeReturn(false);}}/>{uiText('同时用于离店接驳')}</label>}
    {shareHotel&&<small>{uiText('请选择或填写酒店下车点。第 ')}{i+3}{uiText(' 段将从这里上车，按离店时的出发时间单独查价。')}</small>}
    {memory(true)}{memory(false)}
    {message&&<small role="status">{uiText(message)}</small>}
    {provider&&issue?.endpoint&&!!issue.candidates?.length&&<div className="tc-points">
      <strong>{uiText('确认')}{issue.endpoint==='from'?uiText('上车'):uiText('下车')}{uiText('点后重查')}</strong>
      <div className="tp-row">{issue.candidates.slice(0,3).map(x=><button type="button" className="trip-text" key={x} disabled={choiceDisabled}
        onClick={()=>apply(issue.endpoint==='from',x)}>{x}</button>)}</div>
      <small>{changed?uiText('已手动调整接驳，请使用下方按钮重查，或恢复原值后再选地点。'):
        uiText('只在确认后查价。没有合适的地点时，可在下方手动填写。')}</small>
    </div>}
    {t?.provider&&<strong>{uiText(t.provider)}{uiText('地图 · ')}{t.checkedAt?new Date(t.checkedAt).toLocaleString(interfaceLanguage(),{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):uiText('参考路线')}
      {t.walkMeters!=null?uiText(' · 步行 ')+t.walkMeters+uiText(' 米'):''}{t.changes!=null?uiText(' · 换乘 ')+t.changes+uiText(' 次'):''}</strong>}
    {leg.mode==='打车'&&<small>{plan.people}{uiText(' 人 · 按 ')}{vehicles}{uiText(' 辆车估算')}{t?.amount!=null?uiText(' · 每辆约 ¥')+(t.amount/vehicles).toLocaleString(interfaceLanguage(),{maximumFractionDigits:2}):''}
      {plan.preferences?.largeBags?' · '+plan.preferences.largeBags+uiText(' 件大行李，请核实车型及容量。'):''}{uiText(' 出租车参考费用以实际结算为准。')}</small>}
    {leg.mode==='打车'&&!leg.entry&&<details>
      <summary>{uiText('按单车费用换算')}</summary>
      <div className="tp-row"><label>{uiText('每辆费用（元）')}<input type="number" min="0" max={Math.floor(10000000/vehicles)} step="0.01" placeholder={uiText('填写叫车页估价')} disabled={disabled}
        value={perCar} onChange={e=>setPerCar(e.target.value)}/></label>
        <button className="button" type="button" disabled={disabled||!perCar||!(perCarValue>=0&&perCarValue*vehicles<=10000000)||!/^\d+(?:\.\d{1,2})?$/.test(perCar)}
          onClick={()=>{onEstimate(Math.round(perCarValue*100)*vehicles/100);setPerCar('');}}>{uiText('计入 ')}{vehicles}{uiText(' 辆车费用')}</button>
      </div>
      <small>{uiText('手填金额覆盖本段地图估价。人数或车辆数量变化后请重新核对。')}</small>
    </details>}
    <details>
      <summary>{uiText('调整接驳')}{provider?uiText('与本段估价'):''}</summary>
      <div className="tp-row">{available.map(m=><button className="trip-text" key={m} type="button" disabled={disabled} aria-pressed={mode===m} onClick={()=>setMode(m)}>{mode===m?'✓ ':''}{m}</button>)}</div>
      {pins&&<small><a className="trip-text" href="https://lbs.amap.com/tools/picker" target="_blank" rel="noopener noreferrer">{uiText('打开高德地图选点')}</a>
        {' '}{uiText('选好位置后，把经度、纬度一起复制到下方上车点或下车点。打开地图不会附带地址，重查时仅向高德提交选点。')}</small>}
      <div className="tp-grid">{field(true)}{field(false)}</div>
      {invalid&&<small role="alert" className="tp-alert">{invalid}</small>}
      <small>{uiText('可补全航站楼、酒店分店或校门。')}{includePeers||shareHotel||share&&includeReturn?uiText('仅同步勾选的接驳地点。'):uiText('只用于这段接驳。')}{uiText('不改动班次与订单，换方式或地点后重新核对费用和后续时间。')}</small>
      <div className="tp-row">
        <button type="button" disabled={disabled||!!invalid||(!provider&&!changed)||shareHotel&&!fields.dropoff} className="button" onClick={()=>submit(fields)}>{provider?uiText('用')+provider+uiText('重查本段'):uiText('应用接驳调整')}</button>
        <button type="button" className="trip-text" onClick={()=>void copy()}>{uiText('复制起终点')}</button>{copied&&<small>{copied}</small>}
      </div>
      {key&&saved.length>0&&<details onToggle={e=>setManage(e.currentTarget.open)}>
        <summary>{uiText('管理本机常用地点 · ')}{saved.length}</summary>
        <small>{uiText('仅保存在此设备的当前档案。删除常用地点不会更改已保存的行程。')}</small>
        {manage&&saved.map(r=><div className="tp-row" key={r.name}><span>{r.name} → {r.place}</span>
          <button type="button" className="trip-text" disabled={disabled} onClick={()=>store(r.name)}>{uiText('删除此地点')}</button></div>)}
      </details>}
      {!provider&&<small>{uiText('可在地图中核对后填写全员估价。未开启地图查询时不会自动发送位置。')}</small>}
    </details>
  </div>;
}
