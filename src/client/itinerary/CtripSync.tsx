import {uiText} from '../language';
import {lazy,Suspense,useEffect,useRef,useState} from 'react';
import {captureAccessCheck,errorText,getAccessSignal} from '../api';
import {tripSources,type BookedTrip,type Itinerary} from '../../shared/itinerary';
import {newCursor,syncCtrip} from './ctrip-sync';
import {ctripBatchSize,type CtripImport} from './ctrip-orders';

const TripWebsite=lazy(()=>import('./TripWebsite'));
function summary(){
  return {orders:new Set<string>(),records:new Set<string>(),added:0,updated:0,unknown:0,skipped:0,first:'',last:''};
}
type Report=ReturnType<typeof summary>;
function reportText(r:Report){
  return '识别 '+r.orders.size+' 笔订单、'+r.records.size+' 条记录。新增 '+r.added+' 条，更新 '+r.updated+' 条，已有 '+(r.records.size-r.added-r.updated)+' 条。'
    +(r.first?' 日期范围 '+r.first+' 至 '+r.last+'。':'')+(r.unknown?' 日期待核对 '+r.unknown+' 条。':'')+(r.skipped?' 有 '+r.skipped+' 行缺少可识别来源，未导入。':'');
}
export function CtripSync({data,ready,active,onSave,onClose}:{data:Itinerary;ready:boolean;active:boolean;onSave:(items:BookedTrip[])=>Promise<Itinerary>;onClose:()=>void}){
  const [running,setRunning]=useState(false),[site,setSite]=useState(false),[status,setStatus]=useState(''),[detail,setDetail]=useState(''),[error,setError]=useState('');
  const [retry,setRetry]=useState<'web'|'export'|null>(null);
  const pending=useRef<AbortController|null>(null),cursor=useRef(newCursor()),result=useRef(summary()),latest=useRef(data);
  latest.current=data;
  useEffect(()=>{if(!ready||!active)pending.current?.abort();return ()=>pending.current?.abort();},[ready,active]);
  async function start(mode:'web'|'export'|'file',file?:File){
    if(pending.current||!ready||!active)return;
    const controller=new AbortController(),signal=AbortSignal.any([controller.signal,getAccessSignal()]);
    const check=captureAccessCheck(signal);
    pending.current=controller;setRunning(true);setStatus('');setError('');
    if(mode!==retry){cursor.current=newCursor();result.current=summary();setDetail('');}
    setRetry(null);
    async function save(batch:CtripImport){
      const r=result.current;
      for(let offset=0;offset<batch.items.length;offset+=ctripBatchSize){
        check();
        const items=batch.items.slice(offset,offset+ctripBatchSize);
        const before=new Map(latest.current.entries.map(e=>[e.booking?.key,e.updatedAt]));
        const next=await onSave(items);check();latest.current=next;
        const after=new Map(next.entries.map(e=>[e.booking?.key,e.updatedAt]));
        for(const item of items){
          const key=item.booking.key;
          if(r.records.has(key))continue;
          r.records.add(key);r.orders.add(item.booking.orderKey??key);
          if(!before.has(key))r.added++;
          else if(after.get(key)!==before.get(key))r.updated++;
          if(!item.start)r.unknown++;
          else {if(!r.first||item.start<r.first)r.first=item.start;const end=item.end||item.start;if(end>r.last)r.last=end;}
        }
        setDetail(reportText(r));
      }
      r.skipped+=batch.skipped;setDetail(reportText(r));
    }
    try{
      if(mode==='file'&&file){
        setStatus('正在核对携程官方导出表…');
        const {readCtripWorkbook}=await import('./ctrip-workbook');
        const batch=await readCtripWorkbook(file);check();await save(batch);
        setStatus('已读完所选官方导出表。覆盖范围以文件内容为准。');
      }else if(mode!=='file'){
        const text=await syncCtrip(mode,cursor.current,signal,setStatus,save);check();setStatus(text);
      }
    }catch(reason){
      if(!signal.aborted){setError(errorText(reason));setStatus('');if(mode!=='file')setRetry(mode);}
    }finally{pending.current=null;setRunning(false);}
  }
  function returnFromWebsite(){
    setSite(false);
    if(retry==='web'){
      cursor.current=newCursor();
      void start('web');
    }
  }
  if(site)return <div className="trip-sync-site"><Suspense fallback={<p>{uiText('正在打开携程网页…')}</p>}><TripWebsite active={active} ready={ready} source={tripSources[1]} readFirst={false} browseOnly initialTabId={cursor.current.tabId}
    backLabel={retry==='web'?uiText('返回并继续同步'):uiText('返回携程同步')} onBack={returnFromWebsite} onCtrip={()=>setSite(false)} onImport={()=>setSite(false)}/></Suspense></div>;
  const disabled=running||!active||!ready;
  return <section className="trip-editor trip-paper trip-sync" aria-label={uiText('同步携程订单')}>
    <header className="trip-section-heading"><h2>{uiText('同步携程订单')}</h2><button className="trip-text" disabled={running} onClick={onClose}>{uiText('返回历史记录')}</button></header>
    <div><h3>{uiText('网页订单')}</h3><p>{uiText('使用云舱里已登录的携程，读取「全部订单」列表及后续页面。')}</p>
      <button className="button primary" disabled={disabled} onClick={()=>void start('web')}>{retry==='web'?uiText('继续同步'):uiText('更新网页订单')}</button></div>
    <div><h3>{uiText('全部可导出历史')}</h3><p>{uiText('从携程下载全部预订年份的官方导出表，保存后选择该文件即可归档。')}</p>
      <button className="button" disabled={disabled} onClick={()=>void start('export')}>{retry==='export'?uiText('继续打开官方导出'):uiText('下载全部年份订单')}</button>
      <label className="trip-file">{uiText('选择携程历史订单 Excel')}<input type="file" accept=".xlsx" disabled={disabled} onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void start('file',file);}}/></label></div>
    {(status||detail)&&<div role="status" className="trip-feedback">{status&&<p>{uiText(status)}</p>}{detail&&<p>{uiText(detail)}</p>}</div>}
    {error&&<p role="alert">{uiText(error)}</p>}
    <div className="trip-actions"><button className="trip-text" disabled={disabled} onClick={()=>setSite(true)}>{uiText('在云舱查看或登录携程')}</button>
      {retry&&<button className="trip-text" disabled={disabled} onClick={()=>{cursor.current=newCursor();result.current=summary();setRetry(null);setError('');setDetail('');setStatus('');}}>{uiText('重新开始')}</button>}</div>
  </section>;
}
