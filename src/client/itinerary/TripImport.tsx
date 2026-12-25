import {uiText} from '../language';
import {useEffect,useRef,useState,type FormEvent} from 'react';
import {emptyTrip,tripFields,type TripFields,type TripSource} from '../../shared/itinerary';
import {errorText,getAccessSignal} from '../api';
import {importFingerprint,readTripFile,readTripText} from './import';
import type {CtripImport} from './ctrip-orders';

export function TripImport({source,initialText,initialTitle,onCtrip,onCtripHistory,onSave,onClose,saving,ready}:{
  source:TripSource;initialText?:string;initialTitle?:string;saving:boolean;ready:boolean;onClose:()=>void;
  onCtrip:(batch:CtripImport)=>void;
  onCtripHistory:()=>void;
  onSave:(fields:TripFields,importKey?:string)=>Promise<void>;
}){
  const [raw,setRaw]=useState(initialText??'');
  const [fields,setFields]=useState<TripFields|null>(()=>{
    if(!initialText)return null;
    const parsed=readTripText(initialText,source.id);
    return {...parsed,title:parsed.title||initialTitle?.slice(0,160)||''};
  });
  const [loading,setLoading]=useState(false),[error,setError]=useState('');
  const pending=useRef(0),label=source.id==='rail12306'?'铁路行程信息提示':source.id==='ctrip'?'携程历史订单 Excel、预订确认单或邮件':'行程资料';
  useEffect(()=>()=>{pending.current++;},[]);
  async function load(file:File){
    const ticket=++pending.current;
    setLoading(true);setError('');
    try{
      if(source.id==='ctrip'&&/\.xlsx$/i.test(file.name)){
        const {readCtripWorkbook}=await import('./ctrip-workbook');
        const batch=await readCtripWorkbook(file);
        if(ticket===pending.current)onCtrip(batch);
        return;
      }
      const text=await readTripFile(file);
      if(ticket!==pending.current)return;
      setRaw(text);setFields(readTripText(text,source.id));
    }catch(reason){if(ticket===pending.current)setError(errorText(reason));}
    finally{if(ticket===pending.current)setLoading(false);}
  }
  async function save(event:FormEvent){
    event.preventDefault();
    const values=tripFields.safeParse(fields);
    if(!values.success){setError(values.error.issues[0]?.message??'请核对行程。');return;}
    const ticket=++pending.current;
    setLoading(true);setError('');
    try{
      const key=raw?await importFingerprint(raw,getAccessSignal()):undefined;
      if(ticket===pending.current)await onSave(values.data,key);
    }catch(reason){if(ticket===pending.current)setError(errorText(reason));}
    finally{if(ticket===pending.current)setLoading(false);}
  }
  const busy=saving||loading;
  function edit(key:keyof TripFields,value:string){setFields(previous=>previous&&({...previous,[key]:value}));}
  return <section className="trip-editor trip-paper" aria-label={uiText('导入行程')}>
    <header className="trip-section-heading"><h2>{fields?uiText('核对行程'):uiText('导入行程')}</h2><button className="trip-text" disabled={busy} onClick={onClose}>{uiText('取消')}</button></header>
    <p className="trip-hint">{fields?uiText('核对日期和地点后保存。'):source.id==='ctrip'?uiText('在携程「全部订单」点「下载历史所有订单」，选择全部预订年份，再打开下载的 Excel 文件。也可导入单份确认单。'):uiText('选择一份确认单，或粘贴一段行程文字。')}</p>
    {fields?<form onSubmit={save} className="trip-form">
      <label>{uiText('行程名称')}<input required maxLength={160} value={fields.title} placeholder={uiText('车次、酒店或活动名称')} onChange={e=>edit('title',e.target.value)}/></label>
      <div className="trip-date-fields">
        <label>{uiText('开始日期')}<input type="date" required value={fields.start} onChange={e=>edit('start',e.target.value)}/></label>
        <label>{uiText('开始时间')}<input type="time" value={fields.time} onChange={e=>edit('time',e.target.value)}/></label>
        <label>{uiText('结束日期')}<input type="date" min={fields.start||undefined} value={fields.end} onChange={e=>edit('end',e.target.value)}/></label>
      </div>
      <label>{uiText('地点或路线')}<input maxLength={240} value={fields.location} onChange={e=>edit('location',e.target.value)}/></label>
      <div className="trip-actions"><button className="button primary" disabled={busy||!ready}>{busy?uiText('正在保存…'):uiText('保存到我的行程')}</button>
        <button type="button" className="trip-text" disabled={busy} onClick={()=>{setFields(null);setError('');}}>{uiText('返回资料')}</button></div>
    </form>:<>
      {source.id==='ctrip'&&<button className="trip-text" disabled={busy||!ready} onClick={onCtripHistory}>{uiText('在云舱打开携程全部订单')}</button>}
      <label className="trip-file">{uiText(label)} <input type="file" accept={source.id==='ctrip'?'.xlsx,.pdf,.txt':'.pdf,.txt,application/pdf,text/plain'} disabled={busy} onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void load(file);}}/></label>
      <label className="trip-raw">{uiText('行程文字')}<textarea rows={5} maxLength={80000} value={raw} placeholder={uiText('粘贴车票、酒店预订或其他行程的确认内容')} onChange={e=>setRaw(e.target.value)}/></label>
      <div className="trip-actions"><button className="button primary" disabled={busy||!raw.trim()} onClick={()=>{setFields(readTripText(raw,source.id));setError('');}}>{uiText('预览行程')}</button>
        <button className="trip-text" disabled={busy} onClick={()=>{setRaw('');setFields({...emptyTrip});setError('');}}>{uiText('手动填写')}</button></div>
      {loading&&<p role="status">{uiText('正在读取确认单…')}</p>}
    </>}
    {error&&<p role="alert">{uiText(error)}</p>}
  </section>;
}
