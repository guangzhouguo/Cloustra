import {uiText} from '../language';
import {useEffect,useState} from 'react';
import {apiGet,apiPost,isLocalContentAccess} from '../api';
import type {OfficeAction,OfficeComponent,OfficeEngine} from '../../shared/office-components';
import './office-components.css';

const path='/api/office-components';
const labels={office:'LibreOffice',kit:'LibreOfficeKit'};
const descriptions={office:'Word、Excel、PowerPoint 转 PDF 与旧版文档预览',kit:'DeepSeek 文档渲染和表格公式重算，Mac 上也用于 Word、Excel、PPT 预览与保存'};
const size=(bytes:number)=>Math.ceil(bytes/1048576)+' MB';
const verbs={install:'安装',update:'更新',remove:'卸载'};
export function officeMatch(query:string,id:OfficeEngine){
 const key=query.toLowerCase().replace(/\s/g,'');
 return (labels[id]+' '+descriptions[id]).toLowerCase().includes(key);
}
export function OfficeComponents({query='',filter='all',prompt=false}:{query?:string;filter?:string;prompt?:boolean}){
 const [items,setItems]=useState<OfficeComponent[]>([]),[error,setError]=useState('');
 const [pending,setPending]=useState(false),[refresh,setRefresh]=useState(0),[dismissed,dismiss]=useState(false);
 const local=isLocalContentAccess();
 const [confirm,setConfirm]=useState<{id:OfficeEngine;action:OfficeAction}>();
 useEffect(()=>{
  if(!local||dismissed)return;
  const controller=new AbortController();
  let timer:number|undefined;
  async function poll(){
   try{
    const data=await apiGet<OfficeComponent[]>(path,controller.signal);
    if(controller.signal.aborted||!Array.isArray(data))return;
    setItems(data);
    if(data.some(item=>item.progress))timer=window.setTimeout(poll,900);
   }catch{if(!controller.signal.aborted)setError('暂时无法读取组件状态。');}
  }
  void poll();
  return ()=>{controller.abort();window.clearTimeout(timer);};
 },[local,refresh,dismissed]);
 async function apply(){
  if(!confirm||pending)return;
  setPending(true);setError('');
  try{setItems(await apiPost<OfficeComponent[]>(path,confirm));}
  catch{setError('操作未确认，请检查组件状态后重试。');}
  finally{setPending(false);setConfirm(undefined);setRefresh(n=>n+1);}
 }
 if(dismissed||filter==='pinned')return null;
 if(!local)return prompt?<small>{uiText('请在文件所在电脑的应用中心检查办公组件。')}</small>:null;
 const converters=items.filter(item=>item.supportsPreview??item.id==='office');
 const preferred=converters.find(item=>item.id==='kit')??converters[0];
 const ready=converters.some(item=>item.source!=='missing'&&!item.error);
 const visible=items.filter(item=>prompt?!ready&&item===preferred&&(item.source==='missing'||item.progress):
  officeMatch(query,item.id)&&(filter==='all'||(filter==='available')===(item.source==='missing')));
 if(!visible.length&&!error)return null;
 return <section className="optional-office" aria-label={uiText('办公组件')}>
  <h2>{prompt?uiText('安装文档预览组件'):uiText('办公组件')}</h2>
  {visible.map(item=>{
   const {id,source,progress,version,available}=item;
   const action:OfficeAction=source==='missing'?'install':available&&available!==version?'update':'remove';
   const external=source==='external',confirming=confirm?.id===id,button=verbs[action]+' '+labels[id];
   return <div className="optional-office-row" key={id}>
    <div><strong>{uiText(labels[id])}</strong> {version??(source==='missing'?available:'')}
     <p>{descriptions[id]}</p>
     <small>{external?uiText('本机已有 · 由外部管理')+(item.bytes?' · '+size(item.bytes):''):source==='managed'?uiText('已安装')+(item.bytes?' · '+size(item.bytes):''):!available?uiText('此系统暂不支持'):item.downloadSize?uiText('下载约 ')+size(item.downloadSize):item.installedSize?uiText('安装后约 ')+size(item.installedSize):uiText('未安装')}</small>
     {progress&&<div role="status">{progress.phase} {progress.total&&progress.phase==='正在下载'?Math.floor(progress.received*100/progress.total)+'%':progress.received?size(progress.received):''}
      <progress value={progress.phase==='正在下载'&&progress.total?progress.received:undefined} max={progress.total||1}/></div>}
     {item.error&&<p role="alert">{uiText(item.error)}</p>}
    </div>
    {!external&&!progress&&!confirming&&<div className="optional-office-buttons">
     {(available||source==='managed')&&<button type="button" aria-label={button} disabled={pending} onClick={()=>setConfirm({id,action})}>{verbs[action]}</button>}
     {action==='update'&&<button type="button" disabled={pending} onClick={()=>setConfirm({id,action:'remove'})}>{uiText('卸载')}</button>}
     {prompt&&<button type="button" onClick={()=>dismiss(true)}>{uiText('暂不安装')}</button>}
    </div>}
    {confirming&&<div className="optional-office-confirm">
     <p>{confirm.action==='remove'?uiText('仅卸载云舱管理的组件，保留原有文件。'):uiText('从 {0} 下载 {1} {2}，校验后安装到当前电脑。不会上传文档。', id==='office'?'The Document Foundation':uiText('npm 的 @deepseek-ai'), labels[id], available)}</p>
     <button type="button" disabled={pending} onClick={()=>setConfirm(undefined)}>{uiText('取消')}</button>
     <button type="button" disabled={pending} onClick={()=>void apply()}>{uiText('确认')}{verbs[confirm.action]}</button>
    </div>}
   </div>;
  })}
  {error&&<p role="alert">{uiText(error)} <button type="button" onClick={()=>{setError('');setRefresh(n=>n+1);}}>{uiText('刷新')}</button></p>}
 </section>;
}
