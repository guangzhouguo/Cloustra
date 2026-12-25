import {uiText} from '../language';
import {useState} from 'react';
import {computerStorageKey} from '../computer-scope';
import {tripPreferences,priorities,intercityModes,localModes,type TripPreferences,type ModePreferences} from '../../shared/trip-preferences';

const modes=[...intercityModes,...localModes] as const;
type Mode=typeof modes[number];
const rules=['preferred','only','excluded'] as const;
const labels={preferred:'优先',only:'仅限',excluded:'排除'};
const label=(m:Mode)=>m==='火车'?'普速':m;
const storageKey=(archive:string)=>computerStorageKey('cloustra.travel.preferences.v1.'+archive);
export function defaultsFor(archive?:string):TripPreferences|undefined{
  if(!archive)return;
  try{return tripPreferences.safeParse(JSON.parse(localStorage.getItem(storageKey(archive))??'null')).data;}catch{return;}
}
export function selectRule(p:ModePreferences,mode:Mode,rule:typeof rules[number]){
  const next={...p},already=!!p[rule]?.includes(mode);
  for(const key of rules){
    const list=(p[key]??[]).filter(x=>x!==mode);
    if(!already&&key===rule)list.push(mode);
    if(list.length)next[key]=list;else delete next[key];
  }
  return next;
}
function ModeGrid({p,onChange}:{p:ModePreferences;onChange:(p:ModePreferences)=>void}){
  const [rule,setRule]=useState<typeof rules[number]>('preferred');
  return <div className="tp-rules">
    <div className="tp-row"><b>{uiText('设置方式')}</b>{rules.map(r=><button key={r} type="button" aria-pressed={rule===r} onClick={()=>setRule(r)}>{uiText(labels[r])}</button>)}</div>
    {([intercityModes,localModes] as const).map((group,i)=><div className="tp-row" key={i}><b>{i?uiText('市内接驳'):uiText('城际交通')}</b>
      {group.map(mode=>{
        const selected=rules.find(r=>p[r]?.includes(mode));
        return <button key={mode} type="button" aria-pressed={!!selected} data-rule={selected} onClick={()=>onChange(selectRule(p,mode,rule))}>
          {selected&&uiText(labels[selected])+' · '}{uiText(label(mode))}
        </button>;
      })}
    </div>)}
    <small>{uiText('先选优先、仅限或排除，再点交通方式。再次点选可撤销。仅限按城际和市内分别生效，可多选。')}</small>
  </div>;
}
function summary(p:ModePreferences){
  return rules.flatMap(k=>p[k]?.length?[uiText(labels[k])+uiText('：')+p[k]!.map(mode=>uiText(label(mode))).join(uiText('、'))]:[]).join(' · ');
}
export function TravelPreferences({value,archive,onChange,disabled,compact}:{compact?:boolean;value?:TripPreferences;archive?:string;onChange:(p?:TripPreferences)=>void;disabled:boolean}){
  const p=value??{};
  const [message,setMessage]=useState('');
  function change(next?:TripPreferences){
    setMessage('');
    onChange(next&&Object.keys(next).some(k=>next[k as keyof TripPreferences]!=null)?next:undefined);
  }
  function store(remove=false){
    if(!archive)return;
    try{
      if(remove)localStorage.removeItem(storageKey(archive));else localStorage.setItem(storageKey(archive),JSON.stringify(p));
      setMessage(remove?'已清除本机默认偏好，当前行程不变。':'已设为本机默认偏好，只用于新行程。');
    }catch{setMessage('当前浏览器无法保存偏好，本次设置仍有效。');}
  }
  const tags=[summary(p),p.inbound&&uiText('返程单设'),p.direct&&uiText('城际直达'),p.redEyeAvoid&&uiText('不坐凌晨航班'),
    p.maxWalk!=null&&uiText('步行 ≤ {0} 米',p.maxWalk),p.maxTransfers!=null&&uiText('换乘 ≤ {0} 次',p.maxTransfers),
    p.largeBags&&uiText('{0} 件大行李',p.largeBags),p.cars&&uiText('至少 {0} 辆',p.cars),p.taxiWait!=null&&uiText('候车 {0} 分钟',p.taxiWait)].filter(Boolean);
  return <fieldset className="tp-preferences" disabled={disabled} aria-label={uiText('出行偏好')}>
    {!compact&&<div className="tp-row"><b>{uiText('出行偏好')}</b>{priorities.map(k=><button type="button" key={k} aria-pressed={(p.priority??'综合推荐')===k} onClick={()=>change({...p,priority:k})}>{k==='费用优先'?uiText('价格优先'):uiText(k)}</button>)}</div>}
    <details>
      <summary>{uiText('交通方式与限制')}{tags.length?' · '+tags.join(' · '):uiText(' · 不限')}</summary>
      <ModeGrid p={p} onChange={change}/>
      <label className="tp-check"><input type="checkbox" checked={!!p.inbound} onChange={e=>change({...p,inbound:e.target.checked?{preferred:p.preferred,only:p.only,excluded:p.excluded}:undefined})}/>{uiText('返程单独设置交通方式')}</label>
      {p.inbound&&<div className="tp-inbound"><b>{uiText('返程')}</b><ModeGrid p={p.inbound} onChange={inbound=>change({...p,inbound})}/></div>}
      <div className="tp-row">{([['direct','仅限城际直达'],['redEyeAvoid','排除凌晨起飞（00:00–05:59）']] as const).map(([k,title])=>
        <label key={k} className="tp-check"><input type="checkbox" checked={!!p[k]} onChange={e=>change({...p,[k]:e.target.checked||undefined})}/>{uiText(title)}</label>)}</div>
      <div className="tp-grid">{([['maxWalk','单段步行上限（米）',0,50000],['maxTransfers','每次接驳最多换乘',0,20],
        ['largeBags','大件行李数',0,99],['cars','最少用车数',1,99],['taxiWait','每次候车（分钟）',0,180]] as const).map(([k,name,min,max])=>
        <label key={k}>{uiText(name)}<input type="number" min={min} max={max} step={1} placeholder={k==='cars'?uiText('每 4 人 1 辆'):uiText('选填')} value={p[k]??''}
          onChange={e=>{const v=e.target.valueAsNumber;if(e.target.value===''||e.target.validity.valid)change({...p,[k]:isNaN(v)?undefined:v});}}/></label>)}</div>
      <small>{uiText('大件行李多时可增加用车数。未查到步行距离、换乘或行李容量时，请核实后出行。')}</small>
      <div className="tp-row">
        {archive&&<><button type="button" onClick={()=>store()}>{uiText('设为本机默认')}</button><button type="button" onClick={()=>store(true)}>{uiText('清除默认')}</button></>}
        <button type="button" onClick={()=>change()}>{uiText('本次不限')}</button>
        {message&&<small role="status">{uiText(message)}</small>}
      </div>
    </details>
  </fieldset>;
}
