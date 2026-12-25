import {uiText} from './language';
import {useEffect,useState} from 'react';
import {apiGet,errorText} from './api';

export interface AgentFileChoice {id:string;name:string}
type FilePage={items:(AgentFileChoice&{available:boolean;type:string})[];nextOffset:number|null};
export function AgentFilePicker({selected,onChange,disabled}:{selected:AgentFileChoice[];onChange:(files:AgentFileChoice[])=>void;disabled:boolean}){
 const [open,setOpen]=useState(false),[query,setQuery]=useState(''),[offset,setOffset]=useState(0);
 const [page,setPage]=useState<FilePage|null>(null),[error,setError]=useState('');
 useEffect(()=>{
  if(!open)return;
  const controller=new AbortController();
  setPage(null);setError('');
  const timer=setTimeout(()=>{void apiGet<FilePage>('/api/agent-tasks/files?'+new URLSearchParams({q:query,offset:String(offset)}),controller.signal).then(result=>{
   if(!controller.signal.aborted)setPage(result);
  },e=>{if(!controller.signal.aborted)setError(errorText(e));});},150);
  return ()=>{clearTimeout(timer);controller.abort();};
 },[open,query,offset]);
 return <fieldset disabled={disabled}><legend>{uiText('任务文件')}</legend>
  <button className="button" type="button" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?uiText('收起文件管理'):uiText('从文件管理选择')}</button>
  {selected.length>0&&<ul aria-label={uiText('已共享文件')}>{selected.map(f=><li key={f.id}>{f.name} <button type="button" aria-label={uiText('移除 ')+f.name} onClick={()=>onChange(selected.filter(x=>x.id!==f.id))}>{uiText('移除')}</button></li>)}</ul>}
  {open&&<div><p>{uiText('选中的文件会以只读快照提供给本次任务的 Agent。最多 8 个，每个 512 KiB，合计 2 MiB。')}</p>
   <label>{uiText('按文件名查找')}<input value={query} maxLength={200} onChange={e=>{setQuery(e.target.value);setOffset(0);}}/></label>
   {error?<p role="alert">{uiText(error)}</p>:!page?<p role="status">{uiText('正在读取文件目录…')}</p>:<>
    {!page.items.length&&<p>{uiText('没有匹配的登记文件。')}</p>}
    {page.items.map(f=><label key={f.id}><input type="checkbox" checked={selected.some(x=>x.id===f.id)} disabled={!f.available||selected.length>=8&&!selected.some(x=>x.id===f.id)} onChange={e=>onChange(e.target.checked?[...selected,{id:f.id,name:f.name}]:selected.filter(x=>x.id!==f.id))}/>{f.name}{!f.available?uiText('（暂不可读）'):''}</label>)}
    {offset>0&&<button type="button" onClick={()=>setOffset(Math.max(0,offset-60))}>{uiText('上一页')}</button>}
    {page.nextOffset!==null&&<button type="button" onClick={()=>setOffset(page.nextOffset!)}>{uiText('下一页')}</button>}
   </>}
  </div>}
 </fieldset>;
}
