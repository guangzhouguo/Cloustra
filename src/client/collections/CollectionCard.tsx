import {uiText} from '../language';
import {useState,type FormEvent} from 'react';
import type {CollectionChange,CollectionItem} from '../../shared/collections';
import type {TripEntry} from '../../shared/itinerary';
import {Icon} from '../icons';

export type EditCollection=Extract<CollectionChange,{kind:'edit'}>;
export function CollectionCard({item,trips,editable,busy,onEdit,onOpen,onPlan}:{onPlan?:()=>void;item:CollectionItem;trips:TripEntry[];editable:boolean;busy:boolean;onEdit:(edit:EditCollection)=>Promise<boolean>;onOpen:()=>void}){
  const [editing,setEditing]=useState(false),[city,setCity]=useState(item.city),[trip,setTrip]=useState(item.tripId);
  const edit=(fields:Partial<Omit<EditCollection,'kind'|'id'>>)=>onEdit({kind:'edit',id:item.id,...fields});
  const linked=trips.find(row=>row.id===item.tripId);
  async function save(event:FormEvent){
    event.preventDefault();
    const fields={...(city.trim()!==item.city&&{city:city.trim()}),...(trip!==item.tripId&&{tripId:trip})};
    if(!Object.keys(fields).length||await edit(fields))setEditing(false);
  }
  return <article className="cl-card" aria-label={item.title}>
    <div className="cl-card-text"><div className="cl-tags"><span>{item.topic}</span>{item.city&&<span>{item.city}</span>}{item.wantToGo&&<span>{uiText('想去')}</span>}{item.visited&&<span>{uiText('去过')}</span>}{item.seen&&<span>{uiText('已看')}</span>}</div>
      <h3><button type="button" onClick={onOpen}>{item.title}</button></h3>
      <p className="cl-meta">{[uiText(item.origin==='favorites'?'抖音收藏':'手动保存自抖音'),item.author&&'@'+item.author,item.savedDate&&uiText('收藏于 {0}', item.savedDate)].filter(Boolean).join(' · ')}</p>
      {item.evidence&&<p className="cl-evidence">{uiText('地点原文「')}{item.evidence}」</p>}
      {item.cityEdited&&item.city&&<p className="cl-evidence">{uiText('地点由你确认')}</p>}
      {linked&&<p className="cl-evidence">{uiText('关联行程 · ')}{linked.title}{linked.start&&' · '+linked.start}</p>}
    </div>
    <div className="cl-card-actions"><button className="button" type="button" onClick={onOpen}>{uiText('查看原作')}<Icon name="external" size={13}/></button>
      {onPlan&&<button type="button" className="trip-text" disabled={busy} onClick={onPlan}>{uiText('加入行程')}</button>}
      {editable&&<><button type="button" className="trip-text" disabled={busy} aria-pressed={item.later} onClick={()=>void edit({later:!item.later})}>{item.later?uiText('已加入稍后看'):uiText('稍后看')}</button>
        <button type="button" className="trip-text" disabled={busy} aria-expanded={editing} onClick={()=>{setCity(item.city);setTrip(item.tripId);setEditing(!editing);}}>{uiText('整理作品')}</button></>}
    </div>
    {editing&&editable&&<form className="cl-edit" onSubmit={save}>
      <div className="trip-actions"><button type="button" className="button" disabled={busy} aria-pressed={item.seen} onClick={()=>void edit({seen:!item.seen})}>{item.seen?uiText('撤销已看'):uiText('标记已看')}</button>
        <button type="button" className="button" disabled={busy||!item.city&&!item.wantToGo} aria-pressed={item.wantToGo} onClick={()=>void edit({wantToGo:!item.wantToGo})}>{item.wantToGo?uiText('撤销想去'):uiText('标记想去')}</button>
        <button type="button" className="button" disabled={busy||!item.city&&!item.visited} aria-pressed={item.visited} onClick={()=>void edit({visited:!item.visited})}>{item.visited?uiText('撤销去过'):uiText('标记去过')}</button></div>
      <label>{uiText('地点')}<input maxLength={50} value={city} onChange={e=>setCity(e.target.value)} placeholder={uiText('填写原文提到的城市')}/></label>
      {trips.length>0&&<label>{uiText('关联行程')}<select aria-label={uiText('关联行程')} value={trip} onChange={e=>setTrip(e.target.value)}><option value="">{uiText('未关联')}</option>
        {trips.map(t=><option key={t.id} value={t.id}>{[t.start,t.title].filter(Boolean).join(' · ')}</option>)}</select></label>}
      <div className="trip-actions"><button className="button primary" disabled={busy}>{uiText('保存整理')}</button><button type="button" className="trip-text" onClick={()=>setEditing(false)}>{uiText('收起')}</button></div>
    </form>}
  </article>;
}
