import {interfaceLanguage, uiText} from '../language';
import {currencies as options} from '../../shared/trip-currencies';
import {useEffect,useRef,useState} from 'react';
import {apiPost} from '../api';
import {foreignFareDate,foreignMapUrl,rideContext} from '../../shared/foreign-rides';
import type {TripPlan} from '../../shared/trip-plan';
import type {TransferQuery,TravelResponse} from '../../shared/trip-services';
import {transferFor} from './transfer-plans';

type Props={plan:TripPlan;i:number;archive?:string;disabled:boolean;onEstimate:(v:number)=>void};
type Rate=NonNullable<TravelResponse['rates']>[number];
const money=(value:number)=>'¥'+value.toLocaleString(interfaceLanguage(),{maximumFractionDigits:2});

export function ForeignRide(props:Props){
  const query=transferFor(props.plan,props.i);
  const context=query&&rideContext(query);
  if(!query||!context)return null;
  // Drop any manually entered information or pending request when switching
  // hotels, selecting a new destination, or changing archives.
  return <Card key={JSON.stringify([props.archive,query,props.plan.people,props.plan.preferences?.cars])}
    {...props} query={query} context={context}/>;
}

function Card({plan,i,query,context,archive,disabled,onEstimate}:Props&{
  query:TransferQuery;context:NonNullable<ReturnType<typeof rideContext>>;
}){
  const {currency,fares}=context;
  const [unit,select]=useState(currency??'');
  const [fx,setFx]=useState<Rate>();
  const [value,setValue]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [consent,setConsent]=useState(false);
  const task=useRef<AbortController|undefined>(undefined);
  useEffect(()=>()=>task.current?.abort(),[]);
  const cars=Math.max(plan.preferences?.cars??1,Math.ceil(plan.people/4));
  const quantity=query.taxi?cars:plan.people;
  const rate=fx?.currency===unit?fx.rate:undefined;
  const amount=rate&&/^\d{1,9}(?:\.\d{1,2})?$/.test(value)?Math.round(+value*rate*quantity*100)/100:0;
  const transit=foreignMapUrl(query,'transit'),driving=foreignMapUrl(query,'driving');
  async function quote(){
    if(!unit||!archive||task.current)return;
    const controller=new AbortController();
    task.current=controller;
    setBusy(true);setNotice('');setFx(undefined);
    try{
      const r=await apiPost<TravelResponse>('/api/itinerary/services',{archive,queries:[],currencies:[unit]},9000,controller.signal);
      if(controller.signal.aborted)return;
      const current=r.rates?.find(v=>v.currency===unit&&Number.isFinite(v.rate)&&v.rate>0);
      if(current)setFx(current);
      else setNotice('暂无有效汇率，可在下方填入人民币总额。');
    }catch{
      if(!controller.signal.aborted)setNotice('汇率获取失败，可以重试或填写人民币总额。');
    }finally{
      if(!controller.signal.aborted){setBusy(false);task.current=undefined;}
    }
  }
  return <details style={{overflowWrap:'anywhere',minWidth:0}}>
    <summary>{uiText('境外接驳 · ')}{fares.length?uiText('参考费率、'):''}{uiText('路线与换算')}</summary>
    <div>{query.from} → {query.to}</div>
    {transit&&driving?<div>
      <label className="tp-check"><input type="checkbox" checked={consent} disabled={disabled}
        onChange={e=>setConsent(e.target.checked)}/>{uiText('同意在打开 Google 地图时发送上述两处地点')}</label>
      {consent&&<div className="tp-row">
        <a className="trip-text" target="_blank" rel="noopener noreferrer" href={transit}>{uiText('查公共交通')}</a>
        <a className="trip-text" target="_blank" rel="noopener noreferrer" href={driving}>{uiText('查驾车路线')}</a>
      </div>}
    </div>:<small>{uiText('请使用具体地名，境外地图无法使用高德坐标。')}</small>}
    {!!fares.length&&<div>
      <small>{uiText('官网参考费率 · ')}{foreignFareDate}{uiText(' 核对。按下列站点单程计，不含酒店接送，非实时查询。')}</small>
      {fares.map(row=>{
        const n=row.kind==='taxi'?cars:plan.people;
        return <p key={row.label}><a target="_blank" rel="noopener noreferrer" className="trip-text" href={row.url}>{row.label}</a>
          <br/>{row.fare.toLocaleString(interfaceLanguage())} {currency} × {n} {row.kind==='taxi'?uiText('辆'):uiText('人')}
          {unit===currency&&rate?' ≈ '+money(row.fare*n*rate):''}<br/><small>{row.note}</small></p>;
      })}
    </div>}
    {archive&&<div>
      <div className="tp-row">
        <label>{uiText('计价币种')}<select value={unit} disabled={disabled||busy} onChange={e=>{select(e.target.value);setNotice('');setValue('');setFx(undefined);}}>
          <option value="">{uiText('选择币种')}</option>{options.map(code=><option key={code}>{code}</option>)}
        </select></label>
        <button className="button" type="button" disabled={disabled||busy||!unit} onClick={()=>void quote()}>{busy?uiText('查询中…'):uiText('查询参考汇率')}</button>
      </div>
      {notice&&<small role="status">{uiText(notice)}</small>}
      {fx&&rate&&<>
        <small>{uiText(fx.source)} · {fx.asOf}，1 {unit} ≈ {Number(rate.toPrecision(6))}{uiText(' 元')}</small>
        <label>{uiText('核实后的本段')}{query.taxi?uiText('每车'):uiText('每人')}{uiText('费用（')}{unit}）
          <input type="number" min="0" step="0.01" inputMode="decimal" value={value} disabled={disabled}
            onChange={e=>setValue(e.target.value)}/></label>
        <button className="button" type="button" disabled={disabled||!amount||amount>10000000} onClick={()=>onEstimate(amount)}>
          {plan.legs[i].estimate!==null?uiText('覆盖本段估价'):uiText('计入本段估价')} · {quantity} {query.taxi?uiText('辆'):uiText('人')}{amount?' ≈ '+money(amount):''}
        </button>
      </>}
    </div>}
  </details>;
}
