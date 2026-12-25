import {interfaceLanguage, uiText} from '../language';
import {useEffect,useState} from 'react';
import {schedulePlan} from '../../shared/trip-plan';
import {serviceExpired,type TravelResponse} from '../../shared/trip-services';
import type {Choice,Draft,Priority} from './service-plans';

export type Preview={choices:Choice[];reply:TravelResponse;routes:Draft[];ranking:Priority};
const money=(n:number)=>'¥'+n.toLocaleString(interfaceLanguage(),{maximumFractionDigits:2});
export function PlanningPreview({value,disabled,adopt}:{value:Preview;disabled:boolean;adopt:(index:number)=>void}){
  const [,advance]=useState(0);
  const {choices,reply}=value;
  useEffect(()=>{
    const expiry=[...reply.results,...reply.hotels??[],...reply.transfers??[]]
      .flatMap(r=>r.checkedAt?[Date.parse(r.checkedAt)+900000-Date.now()]:[]).filter(ms=>ms>0&&ms<=900000);
    const timers=[...new Set(expiry)].map(ms=>setTimeout(()=>advance(i=>i+1),ms+20));
    return ()=>timers.forEach(clearTimeout);
  },[reply]);
  return <section className="tc-compare tp-preview" aria-label={uiText('查价预览')}>
    <header className="tc-row"><h3>{uiText('先看已查到的方案')}</h3><small>{uiText('其余结果返回后自动更新，未查到的费用不计入小计。')}</small></header>
    <div className="tc-cards">{choices.map(({draft:p,option},i)=>{
      const t=schedulePlan(p);
      const expired=p.legs.some(l=>l.ticket&&serviceExpired(l.ticket)||l.hotel&&serviceExpired(l.hotel));
      return <article className="tc-card" key={i}>
        <b>{option.title==='原路线'?p.origin+' → '+p.legs.at(-1)!.to:option.title}</b>
        <small>{p.date} · {p.people}{uiText(' 人 · ')}{p.start}{uiText(' 起安排')}</small>
        <small>{p.legs.flatMap(l=>l.ticket?[l.ticket.offer.number]:l.hotel?[l.hotel.offer.name]:l.transfer?[l.mode]:[]).join(' · ')}</small>
        <strong>{expired?uiText('报价已过期'):t.missing===p.legs.length?uiText('待核价'):(t.missing||t.unconfirmed?uiText('已知 '):uiText('参考 '))+money(t.subtotal)}</strong>
        <small>{t.missing?t.missing+uiText(' 段费用待核'):uiText('全员小计')}{t.unconfirmed?' · '+t.unconfirmed+uiText(' 项附加费用待核'):''}{t.warnings.length?' · '+t.warnings.length+uiText(' 项提醒'):''}</small>
        <button type="button" className="trip-text" disabled={disabled||expired} onClick={()=>adopt(i)}>{uiText('先用这套，停止补查')}</button>
      </article>;
    })}</div>
  </section>;
}
