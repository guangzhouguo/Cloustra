import {interfaceLanguage, uiText} from '../language';
import {useEffect,useRef,useState} from 'react';
import {apiGet,apiPost,captureAccessCheck,errorText} from '../api';
import type {ChromeTabView} from '../../shared/chrome-browser';
import {collectionHome,collectionWork,type CollectionChange,type CollectionResult,type CollectionsPage} from '../../shared/collections';
import {controlled,syncFavorites,type SyncCursor} from './sync';
import {Icon} from '../icons';
import {readTabDocument} from '../chrome-browser/read-document';
import {openWorkSource} from './douyin-collection';

export function CollectionImport({data,onOpen,refresh}:{data:CollectionsPage;onOpen:(url:string)=>void;refresh:()=>void}){
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState('');
  const [choices,setChoices]=useState<ChromeTabView[]>([]),[showChoices,setShowChoices]=useState(false);
  const task=useRef<AbortController|null>(null),cursor=useRef<SyncCursor>({seq:0});
  useEffect(()=>()=>task.current?.abort(),[]);
  function start(){
    if(task.current)return;
    const abort=new AbortController();task.current=abort;
    setBusy(true);setMessage('');setError('');return abort;
  }
  function finish(abort:AbortController){
    if(task.current===abort){task.current=null;if(!abort.signal.aborted)setBusy(false);}
  }
  function post(change:CollectionChange,signal:AbortSignal){
    return apiPost<CollectionResult>('/api/collections',{requestId:crypto.randomUUID(),archive:data.archive,change},30000,signal);
  }
  async function sync(){
    const abort=start();if(!abort)return;
    const signal=abort.signal,check=captureAccessCheck(signal),counts={added:0,updated:0,unchanged:0};
    setShowChoices(false);setMessage('正在读取所选主机的抖音收藏页…');
    try{
      const summary=await syncFavorites(cursor.current,signal,async items=>{
        check();const result=await post({kind:'import',origin:'favorites',items},signal);check();
        counts.added+=result.added;counts.updated+=result.updated;counts.unchanged+=result.unchanged;
      },setMessage);
      check();await post({kind:'sync',...summary},signal);check();
      const detail=summary.coverage==='empty'?'原页显示收藏为空。':summary.coverage==='end'?'已读到收藏页末尾。':'已记录当前可读取的部分。';
      setMessage(detail+' 新增 '+counts.added+' 条，更新 '+counts.updated+' 条，已有 '+counts.unchanged+' 条。'+(summary.skipped?'有 '+summary.skipped+' 项缺少可核对的作品信息。':''));
      refresh();
    }catch(reason){
      if(!signal.aborted){
        const recognized=counts.added+counts.updated+counts.unchanged;
        if(recognized){try{check();await post({kind:'sync',coverage:'partial',recognized,skipped:0},signal);check();}catch{}}
        setMessage(recognized?'本次已保存或核对 '+recognized+' 条，可继续同步。':'');setError(errorText(reason));refresh();
      }
    }finally{finish(abort);}
  }
  async function opened(selected?:ChromeTabView){
    const abort=start();if(!abort)return;
    const check=captureAccessCheck(abort.signal);
    try{
      const result=await apiGet<{tabs:ChromeTabView[]}>('/api/browser/chrome/status',abort.signal);check();
      const tabs=result.tabs.filter(t=>controlled(t)&&!t.loading&&collectionWork(t.url)&&t.title.trim());
      setChoices(tabs);setShowChoices(true);
      if(!selected)return;
      const tab=tabs.find(t=>t.tabId===selected.tabId&&t.documentId===selected.documentId&&t.leaseId===selected.leaseId&&t.url===selected.url);
      if(!tab)throw Error('作品页已变化，请重新选择。');
      const doc=await readTabDocument(tab,false,apiPost,abort.signal,check);
      const source=tab.url===doc.url?openWorkSource(doc):undefined;
      if(!source)throw Error('未能核对当前作品的标题。请打开作品详情后保存。');
      const saved=await post({kind:'import',origin:'page',items:[source]},abort.signal);check();
      setMessage(saved.added?'作品已保存。':'已核对这个作品。');setShowChoices(false);refresh();
    }catch(reason){if(!abort.signal.aborted)setError(errorText(reason));}finally{finish(abort);}
  }
  const last=data.sync;
  return <section className="cl-source" aria-label={uiText('抖音收藏来源')}>
    <div className="cl-source-head"><div><h2>{uiText('抖音收藏')}</h2><p>{last?uiText('上次同步 ')+new Date(last.at).toLocaleString(interfaceLanguage())+' · '+(last.coverage==='empty'?uiText('原页为空'):last.coverage==='end'?uiText('已到页末'):uiText('部分记录'))+uiText(' · 核对 ')+last.recognized+uiText(' 条'):uiText('从所选主机已登录的「我 → 收藏 → 视频」读取作品。')}</p></div>
      <button className="button primary" disabled={busy} onClick={()=>void sync()}><Icon name="sync" size={16}/>{busy?uiText('正在处理…'):uiText('同步抖音收藏')}</button></div>
    <div className="trip-actions"><button className="trip-text" disabled={busy} onClick={()=>onOpen(collectionHome)}>{uiText('打开抖音收藏页')}</button><button className="trip-text" disabled={busy} onClick={()=>void opened()}>{uiText('保存已打开的作品')}</button></div>
    {message&&<p role="status">{uiText(message)}</p>}{error&&<p role="alert">{uiText(error)}</p>}
    {showChoices&&<div className="cl-choices">{choices.length?choices.map(t=><button key={t.tabId} className="button" disabled={busy} onClick={()=>void opened(t)}>{t.title}</button>):<p>{uiText('云舱浏览器里还没有可保存的抖音作品页。')}</p>}</div>}
  </section>;
}
