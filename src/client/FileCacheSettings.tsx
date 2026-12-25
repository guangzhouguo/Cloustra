import {uiText} from './language';
import {useCallback,useEffect,useRef,useState} from 'react';
import {documentReadCache,type FileCacheStats} from './document-read-cache';
import {computerStorageKey} from './computer-scope';
import {bytes} from './formatting';

export function FileCacheSettings(){
 const [stats,setStats]=useState<FileCacheStats|null>(null),[pending,setPending]=useState(false),[notice,setNotice]=useState('');
 const mounted=useRef(false),busy=useRef(false),scope=computerStorageKey('butler:document-reads:v1');
 const refresh=useCallback(async(clear=false)=>{
  if(busy.current)return;busy.current=true;setPending(true);setNotice('');
  try{
   if(clear)await documentReadCache.clear();
   const value=await documentReadCache.stats();
   if(!mounted.current||computerStorageKey('butler:document-reads:v1')!==scope)return;
   setStats(value);
   if(clear)setNotice(!value.available?'已清理内存缓存，浏览器存储暂不可用，磁盘清理尚未确认。':value.scopeEntries?'仍有缓存正在写入，请稍后刷新用量。':'已清理当前电脑的读取缓存。');
  }finally{busy.current=false;if(mounted.current)setPending(false);}
 },[scope]);
 useEffect(()=>{
  mounted.current=true;setStats(null);void refresh();const focus=()=>void refresh();window.addEventListener('focus',focus);
  return()=>{mounted.current=false;window.removeEventListener('focus',focus);};
 },[refresh]);
 return <section className="content-card mobile-settings" aria-label={uiText('文件缓存')}><h3>{uiText('文件缓存')}</h3>
  <p>{uiText('已打开的图片、文档和原文件会保存在此浏览器，再次打开优先读取缓存。')}</p>
  {stats?<><p aria-label={uiText('文件缓存用量')}><strong>{bytes(stats.bytes)} / {bytes(stats.limit)}</strong> · {stats.entries}{uiText(' 项')}</p><p>{uiText('当前电脑：')}{bytes(stats.scopeBytes)} · {stats.scopeEntries}{uiText(' 项')}</p>
   {!stats.available&&<p className="mobile-access-error" role="status">{uiText('浏览器暂时无法保存缓存，关闭页面后可能需要重新加载。')}</p>}</>:<p role="status">{uiText('正在读取缓存用量…')}</p>}
  <p className="settings-explanation">{uiText('上限 2 GB，空间不足时自动清理旧缓存。清理仅移除此浏览器中当前电脑的读取副本，保留原文件、草稿和登录状态。')}</p>
  <div className="button-row"><button type="button" className="button" disabled={pending} onClick={()=>void refresh()}>{uiText('刷新缓存用量')}</button><button type="button" className="button" disabled={pending} onClick={()=>void refresh(true)}>{uiText('清理当前电脑缓存')}</button></div>
  {notice&&<p role="status" className="mobile-access-notice">{uiText(notice)}</p>}
 </section>;
}
