import {interfaceLanguage, uiText} from './language';
import {useEffect,useRef,useState} from 'react';
import type {FileLibraryItem,FileLibraryPage} from '../shared/file-library';
import type {UwDocument} from '../shared/uw-documents';
import {apiGet,apiPost,ApiResponseError,errorText} from './api';
import {documentBase,validateDocument} from './uw-document-client';
import {Icon} from './icons';
import {FileSourceAddress} from './FileSourceAddress';
import {useFileActions} from './use-file-actions';
import {documentReadCache} from './document-read-cache';
import {subscribeSyncEvents} from './sync-events';
import {computerStorageKey} from './computer-scope';
interface LibrarySnapshot {at:number;page:FileLibraryPage;change?:string}
const changes=new Map<string,string>();
const changeKey=()=>computerStorageKey('butler:file-library');
// Keep invalidation alive when the panel is closed, without retaining its React state.
subscribeSyncEvents('documents','*',()=>{const key=changeKey();changes.delete(key);changes.set(key,crypto.randomUUID());while(changes.size>32)changes.delete(changes.keys().next().value!);});
const libraryPath=(thread:string,query='',offset=0)=>`${documentBase(thread)}/library?q=${encodeURIComponent(query)}&offset=${offset}`;
const recent=(snapshot:LibrarySnapshot)=>Date.now()-snapshot.at>=0&&Date.now()-snapshot.at<30_000&&snapshot.change===changes.get(changeKey());
import './file-library.css';

export function FileLibraryCard({item,currentThread,disabled,onAdd}:{item:FileLibraryItem;currentThread:string;disabled:boolean;onAdd:()=>void}){
  const [details,setDetails]=useState(false),actions=useFileActions(()=>setDetails(true));
  return <article className="file-library-card">
    <div className="file-library-file-icon" {...actions}><Icon name="file" size={22}/><span>{item.kind==='file'?uiText('文件'):item.kind==='image'?uiText('图片'):item.kind.toUpperCase()}</span></div>
    <div className="file-library-file-body" {...actions}><strong>{item.name}</strong>
      <small>{item.origin==='saved'?uiText('已保存副本'):uiText('Agent 回复中的文件')} · {item.threadId===currentThread?uiText('当前会话'):uiText('其他会话')}</small>
      {item.updatedAt&&<small>{new Date(item.updatedAt).toLocaleString(interfaceLanguage())}</small>}
      {!item.available&&<p>{uiText('原文件暂不可读')}</p>}
      <button type="button" className="file-library-source" aria-expanded={details} onClick={()=>setDetails(value=>!value)}>{uiText('文件来源')}{details?' ▴':' ▾'}</button>
    </div>
    <button type="button" className="file-library-add" disabled={disabled||!item.available} aria-label={uiText('将 {0} 加入当前空间', item.name)} onClick={onAdd}>{uiText('加入空间')}</button>
    {details&&<div className="file-library-source-detail"><p>{item.origin==='saved'?uiText('通过已保存副本调用，无需输入原路径。'):uiText('收录时将保存副本；尚未收录的文件仍需原路径可用。')}</p><FileSourceAddress path={item.sourcePath}/></div>}
  </article>;
}

export function FileLibraryPanel({threadId,ready,onAdded,onBack}:{threadId:string;ready:boolean;onAdded:(doc:UwDocument)=>void;onBack:()=>void}){
  const [query,setQuery]=useState(''),[search,setSearch]=useState(''),[page,setPage]=useState<FileLibraryPage|null>(()=>documentReadCache.peek<LibrarySnapshot>(libraryPath(threadId))?.page??null),[offset,setOffset]=useState(0);
  const [refresh,setRefresh]=useState(0),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const generation=useRef(0),adding=useRef(false);
  useEffect(()=>{generation.current++;return()=>{generation.current++;};},[threadId]);
  const force=useRef(false);
  useEffect(()=>subscribeSyncEvents('documents','*',()=>{force.current=true;setRefresh(value=>value+1);}),[]);
  useEffect(()=>{
    if(!ready){setLoading(false);return;}
    let cancelled=false;const path=libraryPath(threadId,search,offset),forced=force.current;force.current=false;
    const apply=(value:FileLibraryPage)=>{
      if(cancelled)return;
      setPage(previous=>offset&&previous?{...value,items:[...previous.items,...value.items.filter(item=>!previous.items.some(old=>old.id===item.id))]}:value);
    };
    setError('');
    void (async()=>{
      const cached=await documentReadCache.read<LibrarySnapshot>(path);
      if(cancelled)return;
      if(cached){apply(cached.page);if(!forced&&recent(cached))return;}
      setLoading(true);
      const snapshot=await documentReadCache.refresh<LibrarySnapshot>(path,async()=>{
        // The shared request survives closing the panel; reopening joins it.
        const change=changes.get(changeKey());
        const value=await apiGet<FileLibraryPage>(path,undefined,45000);
        if(!Array.isArray(value.items)||!Number.isInteger(value.total))throw Error('文件库返回格式无效，请更新主机服务后重试。');
        return {page:value,at:Date.now(),change};
      });
      apply(snapshot.page);
      if(!cancelled&&snapshot.change!==changes.get(changeKey())){force.current=true;setRefresh(value=>value+1);}
    })().catch(reason=>{if(!cancelled)setError(reason instanceof ApiResponseError&&(reason.status===404||reason.status===400)?'主机尚不支持文件库，请更新 云舱后重试。':errorText(reason));})
      .finally(()=>{if(!cancelled)setLoading(false);});
    return()=>{cancelled=true;};
  },[threadId,ready,search,offset,refresh]);
  const add=async(item:FileLibraryItem)=>{
    if(!ready||adding.current)return;adding.current=true;setBusy(true);setError('');const epoch=generation.current;
    try{
      const doc=validateDocument(await apiPost<UwDocument>(`${documentBase(threadId)}/library/add`,{id:item.id},120000),threadId);
      if(epoch===generation.current)onAdded(doc);
    }catch(reason){if(epoch===generation.current)setError(errorText(reason));}
    finally{adding.current=false;if(epoch===generation.current)setBusy(false);}
  };
  const reload=()=>{force.current=true;setOffset(0);setRefresh(value=>value+1);};
  return <section className="file-library" aria-label={uiText('Magic Space 文件库')}>
    <div className="magic-space-files-heading"><button type="button" onClick={onBack}>{uiText('‹ 返回文件空间')}</button><span>{uiText('文件库')}</span><button type="button" disabled={!ready||loading||busy} onClick={reload}>{uiText('刷新')}</button></div>
    <p className="file-library-intro">{uiText('按名称找文件，加入当前空间后即可阅读、批注或交给 Agent。')}</p>
    <form className="file-library-search" onSubmit={event=>{event.preventDefault();setOffset(0);setPage(documentReadCache.peek<LibrarySnapshot>(libraryPath(threadId,query.trim()))?.page??null);setSearch(query.trim());setRefresh(value=>value+1);}}>
      <input aria-label={uiText('搜索文件库')} placeholder={uiText('搜索文件名')} value={query} maxLength={200} onChange={event=>setQuery(event.target.value)}/><button type="submit" disabled={!ready||busy}>{uiText('搜索')}</button>
    </form>
    <div className="file-library-results">
      {error&&<p role="alert" className="magic-space-error">{uiText(error)}</p>}
      {!ready&&<p role="status">{uiText('连接主机后即可使用文件库。')}</p>}
      {busy&&<p role="status">{uiText('正在保存副本并加入当前空间…')}</p>}
      {page&&!page.discoveryAvailable&&<p className="file-library-note">{uiText('暂未能读取 Agent 文件；已保存的副本仍可使用。')}</p>}
      {page&&<p className="file-library-count">{page.total}{uiText(' 个文件 · 路径收在来源详情中')}</p>}
      {page?.items.map(item=><FileLibraryCard key={item.id} item={item} currentThread={threadId} disabled={!ready||busy} onAdd={()=>void add(item)}/>)}
      {loading&&<p role="status">{page?uiText('正在后台更新文件库…'):uiText('正在读取文件库…')}</p>}
      {!loading&&page&&!page.items.length&&<div className="file-library-empty"><Icon name="folder" size={36}/><strong>{search?uiText('没有找到匹配文件'):uiText('文件库还是空的')}</strong><p>{uiText('添加到 Magic Space 的文件，以及当前会话中 Agent 回复里的本机文件链接，会显示在这里。')}</p></div>}
      {page?.nextOffset!==null&&page?.nextOffset!==undefined&&<button type="button" className="file-library-more" disabled={loading||busy} onClick={()=>setOffset(page.nextOffset!)}>{uiText('加载更多')}</button>}
      <p className="file-library-note">{uiText('已保存文件来自各会话；Agent 文件来自当前会话最近的回复。文件收录后，原文件移动也不影响已保存副本。')}</p>
    </div>
  </section>;
}
