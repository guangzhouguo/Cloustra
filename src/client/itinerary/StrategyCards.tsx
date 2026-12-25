import {interfaceLanguage, uiText} from '../language';
import {Icon} from '../icons';
import {schedulePlan,ticketMode,type TripPlan} from '../../shared/trip-plan';
import {serviceExpired} from '../../shared/trip-services';
import {comparisonKeys} from './strategy-comparison';
import {comfortFactors,type Strategy} from './strategy-options';
import {chargeLabels} from '../../shared/trip-charges';
import {choiceStrengths,visibleStrategies,type Choice} from './service-plans';

const format=(value:number)=>'¥'+value.toLocaleString(interfaceLanguage(),{maximumFractionDigits:2});
const hours=(minutes:number|null)=>minutes===null?'用时待核':
  (minutes>=60?Math.floor(minutes/60)+'小时':'')+(minutes%60?minutes%60+'分':'')||'0分';
const letter=(i:number)=>String.fromCharCode(65+i);

export function comparisonSummary(plan:TripPlan){
  const stays=plan.legs.flatMap(l=>l.lodging?[l.lodging]:[]);
  const last=stays.at(-1);
  const leave=last&&plan.legs.slice(plan.legs.findLastIndex(l=>l.lodging)+1).some(l=>ticketMode(l.mode));
  const dates=plan.date+(last?' 出发 · '+(last.checkOut.slice(0,4)===plan.date.slice(0,4)?last.checkOut.slice(5):last.checkOut)+(leave?' 返程':' 退房'):'');
  return [dates,plan.people+' 人'+(stays.length===1&&last?' '+last.rooms+' 间'+(last.maxNight?' · 每间每晚 ≤ ¥'+last.maxNight:''):'')].filter(Boolean).join(' · ');
}

function serviceLine(p:TripPlan){
  const main=p.legs.filter(l=>ticketMode(l.mode));
  if(!main.length)return [...new Set(p.legs.map(l=>l.mode))].join(' + ');
  return main.map(l=>l.ticket?l.ticket.offer.number+' '+l.ticket.offer.depart:l.entry?'已关联':l.mode+'待查').join(' · ');
}
function cardTitle(c:Choice,i:number,goals:Strategy[],expired:boolean){
  if(expired)return '报价已过期';
  if(goals.length)return goals.join(' · ');
  if(c.adjusted)return '已调整';
  if(c.label==='需核对')return '待核方案';
  if(c.label==='已知费用较低'||c.label==='总费用较低'||c.label==='用时较短'||c.label==='费用优先'||
    c.label==='时间优先'||c.label==='舒适优先')return '其他选择';
  if(i&&c.label==='备选路线')return '备选路线';
  return c.label;
}
function facts(c:Choice){
  const p=c.draft,t=schedulePlan(p);
  const expired=p.legs.some((l,j)=>t.rows[j].stale||l.ticket&&serviceExpired(l.ticket)||l.hotel&&serviceExpired(l.hotel));
  const uncertain=p.legs.some(l=>['地铁','公交','机场巴士'].includes(l.mode)&&l.transfer?.changes===undefined);
  return {t,expired,uncertain,...comparisonKeys(p,t),...comfortFactors(p,t)};
}

// Deltas always describe this card relative to the selected card, including
// after a selection change. Different stays and outstanding fees do not mix.
type Facts=ReturnType<typeof facts>;
function tradeoff(a:Facts,b:Facts,current:number){
  if(a.expired||b.expired)return '';
  if(a.scope!==b.scope)return '行程范围不同，分开比较';
  if(a.t.warnings.length||b.t.warnings.length||a.t.unknown||b.t.unknown)return '';
  const partial=a.t.missing||a.t.unconfirmed||b.t.missing||b.t.unconfirmed;
  const cost=Math.round((a.t.subtotal-b.t.subtotal)*100)/100;
  const basis=partial?'已知小计':a.t.estimated||b.t.estimated?'估算':'参考价';
  const fare=a.startingRoom||b.startingRoom?'房费仅有起价':
    a.gaps!==b.gaps?'费用缺项不同':partial&&(!a.t.subtotal||!b.t.subtotal)?'费用待核':
    basis+(cost===0?'相同':(cost>0?'多 ':'少 ')+format(Math.abs(cost)));
  const minutes=a.t.transitMinutes===null||b.t.transitMinutes===null?null:a.t.transitMinutes-b.t.transitMinutes;
  const time=minutes===null?'':minutes===0?'用时相同':(minutes>0?'多用 ':'少用 ')+hours(Math.abs(minutes));
  const changes=a.uncertain||b.uncertain?0:a.t.changes-b.t.changes;
  const walk=a.t.walkMeters===null||b.t.walkMeters===null?0:a.t.walkMeters-b.t.walkMeters;
  const comfort=changes?(changes>0?'多':'少')+'换乘 '+Math.abs(changes)+' 次':
    b.nightTransfer&&!a.nightTransfer?'免跨夜中转':
    (b.night&&!a.night&&!a.lateRide&&!a.overnight&&!a.nightTransfer)?'避开夜间班次':
    walk?(walk>0?'多走 ':'少走 ')+Math.abs(walk)+' 米':
    a.waiting!==b.waiting?(a.waiting>b.waiting?'多等 ':'少等 ')+hours(Math.abs(a.waiting-b.waiting)):'';
  return '较 '+letter(current)+' · '+[fare,time,comfort].filter(Boolean).join(' · ');
}

function shortList(choices:Choice[],rows:Facts[]){
  if(choices.length>=3)return '';
  const skip=choices[0]?.excluded;
  const reason=[skip?.infeasible?skip.infeasible+' 个组合因班次、时间或预算限制未入选。':'',
    skip?.detours?'已略过 '+skip.detours+' 个明显更贵或更慢且缺少其他优势的组合。':''].join('');
  if(reason)return reason;
  if(choices.some(c=>c.draft.legs.some(l=>ticketMode(l.mode)&&!l.ticket&&!l.entry)))
    return '部分路段尚未匹配班次，请核对日期和出发时间。';
  if(rows.some(r=>r.t.warnings.length))return '请先核对时间与费用提醒，再调整条件重查。';
  return '按当前条件只找到 '+choices.length+' 套不同组合，可调整日期或交通限制再查。';
}

function Criteria({rows,goals}:{rows:Facts[];goals:Strategy[][]}){
  if(rows.length<2)return null;
  const winner=(name:Strategy)=>goals.findIndex(tags=>tags.includes(name));
  const price=winner('价格优先'),time=winner('时间优先'),comfort=winner('舒适优先');
  const fare=rows[price],fast=rows[time],easy=rows[comfort];
  const mixed=rows.some(r=>r.scope!==rows[0].scope);
  const gap=rows.some(r=>r.gaps!==rows[0].gaps||r.startingRoom);
  const excluded=rows.flatMap((r,i)=>fare&&(r.gaps!==fare.gaps||r.scope!==fare.scope||r.startingRoom)?[letter(i)]:[]);
  const ride=easy&&[easy.uncertain?'换乘待核':'换乘 '+easy.t.changes+' 次',easy.waiting?'中转等候 '+hours(easy.waiting):'',
    easy.nightTransfer?'含跨夜中转':easy.night||easy.lateRide?'含夜间出行':'',easy.t.walkMeters?'步行 '+easy.t.walkMeters+' 米':'',
    easy.directMinutes!==null?'在途 '+hours(easy.directMinutes):''].filter(Boolean).join(' · ');
  return <details className="tc-criteria">
    <summary>{uiText('时间、价格和舒适度怎么选？')}</summary>
    <dl>
      <dt>{uiText('时间优先')}</dt><dd>{fast?letter(time)+' · '+hours(fast.t.transitMinutes)+uiText('，含等候和接驳，扣除计划停留'):
        mixed?uiText('行程范围不同，用时分开看'):uiText('没有可确认的用时优势')}</dd>
      <dt>{uiText('价格优先')}</dt><dd>{fare?letter(price)+' · '+(fare.t.missing||fare.t.unconfirmed?uiText('已知小计 '):fare.t.estimated?uiText('估算 '):uiText('全员参考 '))+
        format(fare.t.subtotal)+(excluded.length?'，'+excluded.join('、')+uiText(' 的费用范围不同，未参与比价'):''):
        mixed||gap?uiText('住宿、行程范围或缺项不同，无法统一比价'):rows.every(r=>r.t.subtotal===rows[0].t.subtotal&&r.t.subtotal>0)?uiText('已知金额相同'):uiText('暂无足够的可比报价')}</dd>
      <dt>{uiText('舒适优先')}</dt><dd>{easy?letter(comfort)+' · '+ride:rows.some(r=>r.uncertain)?uiText('换乘信息不全，暂不判断'):uiText('换乘、夜间出行和在途负担没有明确优胜者')}</dd>
    </dl>
  </details>;
}

export function StrategyCards({choices,current,disabled,onSelect}:{choices:Choice[];current:number;disabled:boolean;onSelect:(i:number)=>void}){
  const rows=choices.map(facts);
  // Re-evaluate the displayed choices in place after a pickup, fare or fee
  // changes. Keep the selection and the card letters stable.
  const changed=choices.some(c=>c.adjusted);
  const expired=rows.some(r=>r.expired);
  const goals=expired?choices.map(():Strategy[]=>[]):changed?visibleStrategies(choices):choices.map(c=>c.strategies??[]);
  const strengths=choiceStrengths(choices);
  const partialFare=goals.some((g,i)=>g.includes('价格优先')&&(rows[i].t.missing||rows[i].t.unconfirmed));
  const price=goals.findIndex(g=>g.includes('价格优先'));
  const peers=price<0?[]:rows.flatMap((r,i)=>rows[price].scope===r.scope&&rows[price].gaps===r.gaps&&!r.startingRoom?[letter(i)]:[]);
  const scope=peers.length&&peers.length<rows.length?(peers.length>1?'本次仅比较 '+peers.join('、')+' 的费用。':'价格优势来自同条件候选，展示方案的费用范围不同。'):'';
  const message=[scope,changed?'已按调整后的方案重新比较。':shortList(choices,rows),partialFare?'价格优先仅比较相同缺项的已知小计。':'',
    goals.some(g=>g.length>1)?'多项优势由同一方案获得。':''].join('');
  const dates=choices.map(c=>comparisonSummary(c.draft));
  const mixed=new Set(dates).size>1;
  const hotels=choices.map(c=>c.draft.legs.find(l=>l.hotel)?.hotel?.offer.name);
  const differentHotels=new Set(hotels).size>1;
  const roundTrip=choices.some(c=>c.draft.legs.some(l=>l.lodging));
  const hasOvernight=choices.some(c=>c.draft.legs.some(l=>l.ticket&&l.ticket.offer.days>0));
  return <>
    {!mixed&&<small className="tc-party">{dates[0]}</small>}
    <div className="tc-cards tc-options">{choices.map((c,i)=>{
      const p=c.draft,tag=goals[i],selected=i===current;
      const {t,directMinutes,layovers,night,overnight,nightTransfer,tight,lateRide,startingRoom,uncertain,expired}=rows[i];
      const unknown=t.missing||t.unconfirmed;
      const connecting=p.legs.filter((l,j)=>l.mode==='飞机'&&l.ticket&&!l.stay&&!l.until&&
        p.legs[j+1]?.mode==='飞机'&&p.legs[j+1].ticket);
      const protection=connecting.some(l=>l.detail?.startsWith('分开购票'))?'分开购票，需核对中转保障':
        connecting.length?'联程保障待核':'';
      const due=new Set(t.rows.flatMap(r=>r.extras.due.filter(k=>r.extras.saved?.[k]===undefined)));
      const pending=[...due].map(k=>chargeLabels[k]).join('、');
      const lower=rows.filter(r=>!expired&&!r.expired&&!r.startingRoom&&!r.t.warnings.length&&
        r.scope===rows[i].scope&&r.gaps===rows[i].gaps&&r.t.subtotal>0);
      const floor=Math.min(...lower.map(r=>r.t.subtotal));
      const premium=!startingRoom&&!t.warnings.length&&t.subtotal>=2*floor&&t.subtotal-floor>=500*p.people?
        (unknown?'已知小计':'参考费用')+'是同条件最低的 '+(t.subtotal/floor).toFixed(1)+' 倍':'';
      const fees=[premium,protection,t.missing?t.missing+' 段缺价':'',pending?pending+'待核':'',
        unknown&&startingRoom?'含房费起价':unknown&&t.estimated?'含估算':''].filter(Boolean).join(' · ');
      const arrival=t.arrival?(t.arrival.startsWith(p.date)?t.arrival.slice(11):t.arrival.slice(5).replace('T',' '))+' 抵达':'';
      const comfort=tight?'换乘余量不足 20 分钟':layovers.length?'':nightTransfer?'跨夜中转':overnight?'含跨夜班次':night?'含夜间班次':lateRide?'夜间接驳':
        tag.includes('舒适优先')&&hasOvernight?'避开跨夜班次':
        t.walkMeters!==null&&t.walkMeters>0?'步行 '+t.walkMeters+' 米':'';
      const clock=roundTrip?arrival:arrival&&p.start+' 出发 · '+arrival;
      const segment=directMinutes!==null&&p.legs.length===1&&t.transitMinutes!==directMinutes?
        (p.legs[0].mode==='飞机'?'飞行 ':'乘车 ')+hours(directMinutes):'';
      const line=[serviceLine(p),segment].filter(Boolean).join(' · ');
      const title=c.option.title!=='原路线'&&!p.legs.some(l=>l.ticket)&&!c.adjusted?c.option.title:'';
      const delta=selected?'':tradeoff(rows[i],rows[current],current);
      return <button type="button" key={i} className="tc-card tc-option" title={expired?undefined:strengths[i].join(' · ')||undefined} disabled={disabled} aria-pressed={selected} onClick={()=>onSelect(i)}>
        <span className="tc-intent">{letter(i)} · {cardTitle(c,i,tag,expired)}{selected&&<Icon name="check" size={18}/>}</span>
        <strong>{t.missing&&!t.subtotal?uiText('待查价'):<>{format(t.subtotal)}<em>{unknown?uiText('已知小计'):startingRoom?uiText('含房费起价'):t.estimated?uiText('含估算'):uiText('全员参考')}</em></>}</strong>
        <b>{segment?uiText('含等待 '):''}{hours(t.transitMinutes)}{!segment||t.changes>0?' · '+(uncertain?uiText('已知'):'')+uiText('换乘 ')+t.changes+uiText(' 次'):''}</b>
        {delta&&<small className="tc-delta">{delta}</small>}
        {mixed&&<small>{dates[i]}</small>}
        <small>{title||line}</small>
        {!!layovers.length&&<small>{layovers.join(' / ')}</small>}
        {differentHotels&&hotels[i]&&<small>{hotels[i]}</small>}
        {(comfort||clock)&&<small>{[clock,comfort].filter(Boolean).join(' · ')}</small>}
        {(fees||t.warnings.length>0)&&<small className="tc-pending">{[t.warnings.length?t.warnings.length+' 项提醒':'',fees].filter(Boolean).join(' · ')}</small>}
      </button>;
    })}</div>
    {!expired&&<Criteria rows={rows} goals={goals}/>}
    {!expired&&message&&<small className="tc-explain">{uiText(message)}</small>}
  </>;
}
