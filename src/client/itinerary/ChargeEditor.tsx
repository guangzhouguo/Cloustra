import {uiText} from '../language';
import {useState} from 'react';
import {chargeScope,partySupplement,taxSupplement,chargeLabels,type ChargeKind} from '../../shared/trip-charges';
import {serviceExpired} from '../../shared/trip-services';
import type {schedulePlan,TripPlan} from '../../shared/trip-plan';

export type ChangeCharge=(i:number,key:ChargeKind,value:number|undefined)=>void;

function explanation(kind:ChargeKind,leg:TripPlan['legs'][number],excess:boolean){
  const offer=leg.ticket?.offer;
  if(kind==='toll')return leg.transfer?.toll===undefined
    ?'地图未返回通行费，请核实是否另付。':'通行费可能已含在车费中，确认另付后再计入。';
  if(excess&&offer?.bag)return '报价'+offer.bag+'，仅填写超出额度的费用。';
  if(kind==='baggage')return offer?.bag==='不含免费托运'
    ?'票价不含免费托运，请核对另付金额。':(offer?.bag?offer.bag+'。':'')+'请核实托运 1 件 20 公斤是否需另付。';
  if(leg.hotel)return '只填写房价以外的税费及必要附加费，已计入总额的到店付款无需再填。';
  return offer?.taxIncluded===false?'票价未含全部税费，请核对另付金额。':'票价是否含税待核。';
}

function PerPerson({title,people,disabled,apply}:{title:string;people:number;disabled:boolean;apply:(total:number)=>void}){
  const [amount,setAmount]=useState('');
  const total=partySupplement(amount,people);
  return <details><summary>{uiText('按每人金额换算')}</summary>
    <div className="tc-row">
      <label className="tc-cost">{uiText('每人（元）')}<input type="number" min="0" max="10000000" step="0.01" aria-label={title+uiText('每人金额')} value={amount}
          onChange={e=>setAmount(e.currentTarget.value)} disabled={disabled}/>
      </label>
      <button type="button" className="trip-text" disabled={disabled||total===undefined} onClick={event=>{
        if(total===undefined)return;
        event.currentTarget.closest('details')!.open=false;
        setAmount('');apply(total);
      }}>{total===undefined?uiText('按 ')+people+uiText(' 人计算'):uiText('确认 ')+people+uiText(' 人合计 ¥')+total.toFixed(2)}</button>
    </div>
    <small>{uiText('每人费用相同才使用。确认后替换本项全员金额。')}</small>
  </details>;
}

function TaxTotal({leg,index,base,disabled,apply}:{leg:TripPlan['legs'][number];index:number;base:number;disabled:boolean;apply:(tax:number)=>void}){
  const [total,setTotal]=useState(''),[expired,setExpired]=useState(false);
  const flight=leg.mode==='飞机'?leg.ticket:undefined,hotel=leg.mode==='住宿'?leg.hotel:undefined;
  const choice=flight??hotel;
  // Do not derive taxes from a converted fare, a nightly estimate or a
  // discounted replacement. A separate all-in quote may still be recorded.
  if(!choice||flight?.offer.foreign||hotel&&hotel.offer.kind!=='exact')return null;
  const tax=taxSupplement(total,base);
  const scope=flight?flight.query.people+' 人同班同舱':hotel!.query.rooms+' 间全部住宿日期';
  const stale=expired||serviceExpired(choice);
  return <details>
    <summary>{uiText('按含税总价补差')}</summary>
    <small>{choice.offer.source} · {scope}{uiText(' · 原价合计 ¥')}{base.toFixed(2)}</small>
    <small>{uiText('仅限原价未变的同一报价。')}{flight?uiText('不含另购托运、选座等费用。'):uiText('按原房型填写，勿另加已含的到店付款。')}</small>
    <div className="tc-row">
      <label className="tc-cost">{uiText('含税总价（元）')}<input type="number" min={base} max={base+10000000} step="0.01" aria-label={uiText('第 ')+(index+1)+uiText(' 段全员含税总价')}
          value={total} onChange={e=>setTotal(e.currentTarget.value)} disabled={disabled||stale}/>
      </label>
      <button type="button" className="trip-text" disabled={disabled||stale||tax===undefined} onClick={event=>{
        if(serviceExpired(choice)){setExpired(true);return;}
        if(tax===undefined)return;
        event.currentTarget.closest('details')!.open=false;
        setTotal('');apply(tax);
      }}>{tax===undefined?uiText('确认税费'):uiText('确认全员税费 ¥')+tax.toFixed(2)}</button>
    </div>
    {stale?<small role="alert">{uiText('报价已过期，请重新查价。')}</small>:total&&tax===undefined&&
      <small role="alert">{Number(total)<base?uiText('总价低于原价，请核对人数、日期和优惠。'):uiText('请核对金额，最多保留两位小数。')}</small>}
  </details>;
}

export function ChargeEditor({plan,times,disabled,change}:{plan:TripPlan;times:ReturnType<typeof schedulePlan>;disabled:boolean;change:ChangeCharge}){
  const items=times.rows.flatMap(({extras,from,baseCost},i)=>{
    const kinds:ChargeKind[]=extras.includedBag&&!extras.due.includes('baggage')?[...extras.due,'baggage']:extras.due;
    return kinds.map(kind=>({extras,from,i,kind,baseCost}));
  });
  if(!items.length)return null;
  const optionalOnly=items.every(({extras})=>!extras.due.length);
  return <details className="tc-gaps tc-charges">
    <summary>{uiText('附加费用 · ')}{optionalOnly?uiText('已含托运，可补录超额费用'):times.unconfirmed?times.unconfirmed+uiText(' 项待核'):uiText('已确认')}{times.added>0?uiText(' · 已计入 ¥')+times.added:''}</summary>
    <small>{uiText('按全员合计填写人民币金额。')}{!optionalOnly&&uiText('待核项暂不计入，已含在报价中或免收的项目请选 0 元。')}</small>
    {items.map(({extras,from,i,kind,baseCost})=>{
      const leg=plan.legs[i],saved=extras.saved?.[kind],cars=leg.transfer?.vehicles??1;
      const toll=kind==='toll'&&leg.transfer?.toll?Math.round(leg.transfer.toll*cars*100)/100:undefined;
      const excess=kind==='baggage'&&extras.includedBag;
      const title=uiText('第 {0} 段 · {1}',i+1,uiText(excess?'超额托运费（选填）':chargeLabels[kind]));
      return <div key={i+kind}>
        <b>{title}</b>
        <small>{leg.ticket?.offer.number||leg.hotel?.offer.name||from+' → '+leg.to} · {explanation(kind,leg,excess)}</small>
        <div className="tc-row">
          <label className="tc-cost">{uiText('全员（元）')}<input type="number" min="0" max="10000000" step="0.01" placeholder={excess?uiText('已含额度'):uiText('待核')} disabled={disabled} aria-label={title}
              value={saved??''} onChange={e=>{
                const el=e.currentTarget;
                if(el.validity.valid)change(i,kind,el.value===''?undefined:Number(el.value));
              }}/>
          </label>
          {toll!==undefined&&<button type="button" className="trip-text" disabled={disabled} onClick={()=>change(i,kind,toll)}>{uiText('按 ')}{cars}{uiText(' 辆另计 ¥')}{toll}</button>}
          {!excess&&saved!==0&&<button type="button" className="trip-text" disabled={disabled} onClick={()=>change(i,kind,0)}>{uiText('已含或免收 · 0 元')}</button>}
          {saved!==undefined&&<button type="button" className="trip-text" disabled={disabled} onClick={()=>change(i,kind,undefined)}>{uiText('撤销确认')}</button>}
        </div>
        {plan.people>1&&leg.mode==='飞机'&&<PerPerson key={chargeScope(plan,i)+kind+saved} title={title}
          people={plan.people} disabled={disabled} apply={total=>change(i,kind,total)}/>}
        {kind==='tax'&&baseCost!==null&&<TaxTotal key={chargeScope(plan,i)+'total'+saved+(leg.ticket??leg.hotel)?.checkedAt}
          leg={leg} index={i} base={baseCost} disabled={disabled} apply={tax=>change(i,kind,tax)}/>}
      </div>;
    })}
  </details>;
}
