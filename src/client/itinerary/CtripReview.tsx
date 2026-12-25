import {uiText} from '../language';
import {useRef,useState} from 'react';
import type {BookedTrip} from '../../shared/itinerary';
import {captureAccessCheck,errorText} from '../api';
import {ctripBatchSize,type CtripImport} from './ctrip-orders';

export function CtripReview({batch,ready,onSave,onComplete,onClose}:{
  batch:CtripImport;ready:boolean;onSave:(items:BookedTrip[])=>Promise<void>;onComplete:()=>void;onClose:()=>void;
}){
  const [saved,setSaved]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const running=useRef(false);
  async function save(){
    if(running.current)return;
    running.current=true;setBusy(true);setError('');
    const check=captureAccessCheck();
    try{
      for(let offset=saved;offset<batch.items.length;){
        check();
        const items=batch.items.slice(offset,offset+ctripBatchSize);
        await onSave(items);check();
        offset+=items.length;setSaved(offset);
      }
      onComplete();
    }catch(reason){setError(errorText(reason));}
    finally{running.current=false;setBusy(false);}
  }
  return <section className="trip-editor trip-paper" aria-label={uiText('核对携程行程')}>
    <header className="trip-section-heading"><h2>{uiText('核对携程行程')}</h2><button className="trip-text" disabled={busy} onClick={onClose}>{uiText('关闭')}</button></header>
    <p>{uiText('共识别 ')}{batch.orders}{uiText(' 笔订单，可导入 ')}{batch.items.length}{uiText(' 条记录。')}</p>
    {batch.skipped>0&&<p role="status">{uiText('有 ')}{batch.skipped}{uiText(' 行缺少可识别的订单资料，已跳过。')}</p>}
    <ul className="trip-review-list">{batch.items.map(item=><li key={item.booking.key}>
      {item.start?<time dateTime={item.start}>{item.start}</time>:uiText('日期待核对')} {item.title} {item.booking.service} · {item.booking.validity?uiText('有效期 · '):''}{item.booking.status}
    </li>)}</ul>
    <button className="button primary" disabled={!ready||busy||!batch.items.length} onClick={()=>void save()}>{busy?uiText('正在导入…'):saved?uiText('继续导入'):uiText('导入全部行程')}</button>
    {saved>0&&<p role="status">{uiText('已保存 ')}{saved} / {batch.items.length}{uiText(' 条记录。')}</p>}
    {error&&<p role="alert">{uiText(error)}</p>}
  </section>;
}
